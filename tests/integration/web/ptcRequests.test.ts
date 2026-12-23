import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { build, type BuildOptions } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { STARTUP_TIMEOUTS } from '../../../src/shared/constants/timeouts';

vi.unmock('better-sqlite3');

const repo = path.resolve(import.meta.dirname, '../../..');
const budget = STARTUP_TIMEOUTS.SLOW_START_NOTICE_MS;
async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback listener unavailable');
  return address.port;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

const model = { provider: 'custom', model: 'stub-history' };
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const prompt = 'Summarize the weekly review.';

it.each(['desktop', 'web', 'chat', 'run', 'role', 'strict', 'guest', 'background'])(
  'preserves the closed %s request byte for byte at HTTP egress in shadow mode',
  async (surface) => {
    const root = process.env.PTC_CAPTURE_ROOT
      ? path.join(process.env.PTC_CAPTURE_ROOT, 'isolated-' + surface)
      : mkdtempSync(path.join(os.tmpdir(), 'ptc-'));
    if (process.env.PTC_CAPTURE_ROOT) mkdirSync(root);
    const home = path.join(root, 'home');
    const data = path.join(home, '.code-agent');
    const workspace = path.join(root, 'workspace');
    let decisions = '';
    let child: ChildProcess | undefined;

    const requests = new AbortController();
    const captures: Buffer[] = [];
    const reply = 'Review received.';
    const provider = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as {
          tools?: { function: { name: string } }[];
          stream?: boolean;
          messages: { role: string; content: unknown }[];
        };

        if (JSON.stringify(payload.messages).includes(prompt) && payload.tools?.length)
          captures.push(Buffer.concat(chunks));
        if (payload.stream) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.write(
            `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: reply } }] })}\n\n`,
          );
          response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          response.end('data: [DONE]\n\n');
        } else {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
            }),
          );
        }
      })().catch(() => {
        response.writeHead(500).end();
      });
    });
    async function stop() {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }

    try {
      const bundle = path.join(root, 'webServer.cjs');
      const options: BuildOptions = {
        absWorkingDir: repo,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node24',
        logOverride: { 'empty-import-meta': 'silent' },
        alias: { electron: './src/web/electronMock.ts', pdfkit: 'pdfkit/js/pdfkit.standalone.js' },
        external: [
          'better-sqlite3',
          'keytar',
          'playwright',
          'playwright-core',
          'chromium-bidi',
          'sharp',
          'node-pty',
          'onnxruntime-node',
        ],
      };

      const desktop = `
      import {AgentAppServiceImpl} from './src/host/app/agentAppService';
      import {initTaskManager} from './src/host/task/TaskManager';
      import {initConfigService} from './src/host/services/core/configService';
      import {initDatabase} from './src/host/services/core/databaseService';
      import {getSessionManager} from './src/host/services';
      async function main() {
        const configService = initConfigService();
        await configService.initialize();
        await initDatabase();
        const tm = initTaskManager();
        tm.initialize({configService,onAgentEvent: (_id,event)=>observe(event)});
        const workingDirectory=process.env.CODE_AGENT_WORKING_DIR;
        const {id}=await getSessionManager().createSession({workingDirectory,modelConfig:${JSON.stringify(model)}});
        const app = new AgentAppServiceImpl(()=>tm,()=>configService,()=>id,()=>{});
        await app.sendMessage({sessionId:id,content:process.env.TEST_PROMPT,context:{workingDirectory}});
      }`;
      const scoped = `
      import { AgentLoop } from './src/host/agent/agentLoop';
      import { ToolExecutor } from './src/host/tools/toolExecutor';
      import { initConfigService } from './src/host/services/core/configService';
      import { initDatabase } from './src/host/services/core/databaseService';
      import { getProtocolRegistry } from './src/host/tools/protocolRegistry';
      async function main() {
        const service = initConfigService();
        await service.initialize();
        await initDatabase();
        getProtocolRegistry();
        const { SURFACE, TEST_PROMPT, CODE_AGENT_WORKING_DIR: workingDirectory } = process.env;
        const loop = new AgentLoop({
          sessionId: 'ptc-scope', workingDirectory, onEvent: observe,
          modelConfig: { ...${JSON.stringify(model)}, ...service.getSettings().models.providers.custom },
          toolExecutor: new ToolExecutor({ workingDirectory, requestPermission: async () => false }),
          messages: [{ id:'user-1', role:'user', content:TEST_PROMPT, timestamp:Date.now() }],
          enableToolDeferredLoading: true,
          agentId: SURFACE === 'role' ? 'explore' : undefined,
          unattendedTurn: SURFACE === 'background',
          ...(SURFACE === 'guest' ? {channelGuest:{senderId:'test-guest'}, allowedToolNames:['Read']} : {}),
        });
        loop.ctx.turn.beginRun(TEST_PROMPT);
        loop.ctx.turn.beginTurn('iteration-1','span-1');
        if (SURFACE === 'strict') loop.ctx.turn.setSkillToolBoundary({
          skillName:'fixture', strict:true, allowedTools:['Read','Glob'],
        });
        await loop.contextAssembly.inference();
        const manifest=loop.ctx.turnTrace.getEvents().find(event=>event.type==='request_manifest');
        console.log('SCOPE',manifest?.data.programmatic?.mode,manifest?.data.programmatic?.offReason);
      }`;
      const isScoped = ['role','strict','guest','background'].includes(surface);
      const cli = `
      import {initializeCLIServices} from './src/cli/bootstrap';
      import {createCLIAgent} from './src/cli/adapter';
      async function main() {
        const chat=process.env.SURFACE==='chat';
        await initializeCLIServices(chat?{permissionMode:'auto'}:{});
        const agent=await createCLIAgent({project:process.env.CODE_AGENT_WORKING_DIR,...(chat?{}:{originKind:'headless'})});
        await agent.initSession();
        await agent.run(process.env.TEST_PROMPT);
      }`;
      const entry =
        surface === 'web'
          ? { entryPoints: ['src/web/webServer.ts'] }
          : {
              stdin: {
                resolveDir: repo,
                contents:
                  (surface === 'desktop' ? desktop : isScoped ? scoped : cli) +
                  `
      function observe(event) {
        const strategy=event.data?.modelDecision?.toolStrategy;
        if (strategy) console.log('STRATEGY',strategy.programmaticToolCalling,strategy.programmaticToolCount,strategy.programmaticEvidence?.workflowExperiment);
      }
      main().catch(e=>{console.error(e);process.exit(1)});`,
              },
            };
      await build({
        ...options,
        ...entry,
        outfile: bundle,
        banner: { js: "require('node:test').mock.timers.enable({apis:['Date'],now:1797552000000});" },
      });
      const providerUrl = `http://127.0.0.1:${await listen(provider)}`;
      const portProbe = createServer();
      const port = await listen(portProbe);
      await close(portProbe);

      let baseline: Buffer | undefined;
      for (const mode of [undefined, '0', 'shadow']) {
        captures.length = 0;
        decisions = '';
        mkdirSync(data, { recursive: true });
        mkdirSync(workspace);
        const folder = realpathSync(workspace);
        writeFileSync(
          path.join(data, 'config.json'),
          JSON.stringify({
            models: {
              default: model.provider,
              defaultProvider: model.provider,
              providers: {
                custom: {
                  enabled: true,
                  apiKey: 'local-test-key',
                  model: model.model,
                  baseUrl: `${providerUrl}/v1`,
                },
              },
              routing: { code: model, fast: model, vision: model },
              taskStrategy: {
                mode: 'manual',
                defaultProfile: 'main',
                profiles: { main: model },
                fallback: { enabled: false, allowCrossProvider: false },
              },
            },
            cloud: { enabled: false, warmupOnInit: false },
            cloudApi: { url: providerUrl },
            connectors: { enabledNative: [] },
            // Override the default remote MCPs so their availability cannot delay run startup.
            mcp: {
              servers: ['deepwiki', 'context7', 'firecrawl'].map((name) => ({
                name,
                enabled: false,
                type: 'http-streamable',
                serverUrl: providerUrl,
              })),
            },
          }),
        );
        writeFileSync(path.join(data, '.env'), '');
        for (const name of ['.last-db-backup', '.last-integrity-check', '.last-vacuum']) {
          writeFileSync(path.join(data, name), String(Date.now()));
        }
        const token = randomUUID();
        writeFileSync(path.join(root, '.dev-token'), token, { mode: 0o600 });
        const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SURFACE: surface, TEST_PROMPT: prompt };
        Object.assign(env, {
          HOME: home,
          CODE_AGENT_HOME: home,
          CODE_AGENT_DATA_DIR: data,
          CODE_AGENT_WORKING_DIR: folder,
          NODE_PATH: path.join(repo, 'node_modules'),
          AGENT_NEO_BUNDLED_RUNTIME_ROOT: repo,
          NODE_ENV: 'development',
          VITEST: 'false',
          CODE_AGENT_E2E: '0',
          CODE_AGENT_E2E_LOCAL_AGENT_MODEL: '0',
          CODE_AGENT_CLI_MODE: 'true',
          CODE_AGENT_WEB_MODE: surface === 'web' ? 'true' : 'false',
          CODE_AGENT_BOOT_SMOKE: '1',
          CODE_AGENT_NOTIFICATION_DRY_RUN: '1',
          CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE: '1',
          // Use the shell-spawn path so the test server never kills an existing port holder.
          CODE_AGENT_SERVICE_MODE: '0',
          CODE_AGENT_TAURI_BOOT_TOKEN: randomUUID(),
          WEB_HOST: '127.0.0.1',
          WEB_PORT: String(port),
          CUSTOM_PROVIDER_API_KEY: 'local-test-key',
          SUPABASE_URL: 'http://127.0.0.1:1',
          SUPABASE_ANON_KEY: 'local-test-anon',
          NEO_DISABLE_TELEMETRY: '1',
        });
        const base = `http://127.0.0.1:${port}/api`;
        const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
        const post = async (route: string, body: unknown): Promise<Response> =>
          fetch(base + route, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.any([requests.signal, AbortSignal.timeout(budget * 6)]),
          });
        async function start() {
          child = spawn(process.execPath, [bundle], {
            cwd: root,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          child.stdout?.on('data', (chunk: Buffer) => {
            decisions += String(chunk);
          });
          child.stderr?.resume();

          if (surface !== 'web') return;
          await vi.waitFor(
            async () => {
              const response = await fetch(base + '/health', { headers, signal: AbortSignal.timeout(budget) });
              expect(response.ok).toBe(true);
            },
            { timeout: budget * 6 },
          );
        }

        if (mode) env.CODE_AGENT_PTC_ENABLED = mode;
        await start();
        if (surface === 'web') {
          const response = await post('/run', { sessionId: randomUUID(), prompt, disableAutoAgent: true });
          expect(response.status).toBe(200);
          const events = await response.text();
          expect(events.includes('event: agent_complete')).toBe(true);
          expect(events.includes('"programmaticToolCalling":"unavailable","programmaticToolCount":0,"programmaticEvidence":{"workflowExperiment":false}')).toBe(true);
        }
        await vi.waitFor(
          () => {
            if (child?.exitCode) return;
            expect(captures.length).toBeGreaterThan(0);
            if (isScoped) expect(decisions.includes('SCOPE ' + (mode === 'shadow'
              ? 'shadow ' + (surface === 'guest' || surface === 'background' ? 'scope' : 'parent')
              : 'off configuration'))).toBe(true);
            if (surface === 'desktop') expect(decisions.includes('STRATEGY unavailable 0 false')).toBe(true);
          },
          { timeout: budget * 4 },
        );
        if (child?.exitCode) throw new Error('isolated host failed');
        await stop();
        const raw = captures[0];
        expect(captures).toHaveLength(1);
        if (baseline) expect(raw.equals(baseline)).toBe(true);
        expect(raw.includes('run_code') || raw.includes('ReadPage') || raw.includes('GlobPage')).toBe(false);
        baseline = raw;
        const body = JSON.parse(raw.toString());
        const tools = body.tools.map((t: { function: { name: string } }) => t.function.name);
        expect(tools).toContain('Read');
        expect(tools).not.toContain('run_code');
        expect(tools).not.toContain('workflow');
        if (surface === 'guest') expect(tools).toEqual(['Read']);
        if (surface === 'strict') expect(tools).toEqual(['Glob','Read']);
        if (surface === 'role') expect(tools).not.toContain('Write');
        if (surface === 'background') expect(tools).not.toContain('AskUserQuestion');
        if (surface === 'chat') expect(tools).toContain('AskUserQuestion');
        if (surface === 'run') expect(tools).not.toContain('AskUserQuestion');
        const summary = {
          surface,
          bytes: raw.length,
          sha256: digest(raw),
          tools,
          toolHash: digest(JSON.stringify(body.tools)),
          cacheFields: [...new Set([...raw.toString().matchAll(/"(\w*cache\w*)":/gi)].map((m) => m[1]))],
        };
        if (process.env.PTC_CAPTURE_ROOT && !mode)
          writeFileSync(path.join(process.env.PTC_CAPTURE_ROOT, surface + '.json'), JSON.stringify(summary) + '\n');
        rmSync(home, { recursive: true, force: true, maxRetries: 5 });
        rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
      }
    } finally {
      requests.abort();
      await stop();
      await close(provider);
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  budget * 12,
);
