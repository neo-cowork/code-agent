import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { build, type BuildOptions } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { STARTUP_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import type { CompactionBlock } from '../../../src/shared/contract';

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
  return new Promise((resolve) => { server.close(() => resolve()); });
}

const model = { provider: 'custom', model: 'stub-history' };
const handoff = '[Context Handoff] Another language model worked on this task and produced the following summary. Use this to build on the work already done.\nAmber handoff';
const marker: CompactionBlock = {
  type: 'compaction', source: 'auto_threshold', content: handoff, timestamp: Date.now(),
  compactedMessageIds: ['original'], compactedMessageCount: 1, compactedTokenCount: 12,
};

it('createAgentRouter /run retains handoff and tail without compacted prefix after terminal refresh and restart', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'neo-history-'));
  const home = path.join(root, 'home');
  const data = path.join(home, '.code-agent');
  const workspace = path.join(root, 'workspace');
  let serverLog = '';
  let child: ChildProcess | undefined;
  let db: Database.Database | undefined;
  let publishMarker: (() => void) | undefined;
  const requests = new AbortController();
  const captures: { history: string; recall: boolean }[] = [];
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
        stream?: boolean; messages: { role: string; content: unknown }[];
      };
      const history = JSON.stringify(payload.messages);
      captures.push({ history, recall: payload.tools?.some(tool => tool.function.name === 'EpisodicRecall') ?? false });
      if (history.includes('Summarize the weekly review.')) publishMarker?.();
      if (payload.stream) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: reply } }] })}\n\n`);
        response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }));
      }
    })().catch(() => { response.writeHead(500).end(); });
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
      absWorkingDir: repo, bundle: true, platform: 'node', format: 'cjs', target: 'node24',
      logOverride: { 'empty-import-meta': 'silent' },
      alias: { electron: './src/web/electronMock.ts', pdfkit: 'pdfkit/js/pdfkit.standalone.js' },
      external: ['better-sqlite3', 'keytar', 'playwright', 'playwright-core', 'chromium-bidi',
        'sharp', 'node-pty', 'onnxruntime-node'],
    };
    await build({ ...options, entryPoints: ['src/web/webServer.ts'], outfile: bundle });
    mkdirSync(data, { recursive: true });
    mkdirSync(workspace);
    const folder = realpathSync(workspace);
    const providerUrl = `http://127.0.0.1:${await listen(provider)}`;
    const portProbe = createServer();
    const port = await listen(portProbe);
    await close(portProbe);

    writeFileSync(path.join(data, 'config.json'), JSON.stringify({
      models: {
        default: model.provider, defaultProvider: model.provider,
        providers: { custom: { enabled: true, apiKey: 'local-test-key', model: model.model, baseUrl: `${providerUrl}/v1` } },
        routing: { code: model, fast: model, vision: model },
        taskStrategy: { mode: 'manual', defaultProfile: 'main', profiles: { main: model },
          fallback: { enabled: false, allowCrossProvider: false } },
      },
      cloud: { enabled: false, warmupOnInit: false },
      cloudApi: { url: providerUrl },
      connectors: { enabledNative: [] },
      // Override the default remote MCPs so their availability cannot delay run startup.
      mcp: { servers: ['deepwiki', 'context7', 'firecrawl'].map((name) => ({
        name, enabled: false, type: 'http-streamable', serverUrl: providerUrl,
      })) },
    }));
    writeFileSync(path.join(data, '.env'), '');
    for (const name of ['.last-db-backup', '.last-integrity-check', '.last-vacuum']) {
      writeFileSync(path.join(data, name), String(Date.now()));
    }
    const token = randomUUID();
    writeFileSync(path.join(root, '.dev-token'), token, { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) {
      if (/_(API_KEY|TOKEN)$|^(http|https|all)_proxy$/i.test(name)) delete env[name];
    }
    Object.assign(env, {
      HOME: home, CODE_AGENT_HOME: home, CODE_AGENT_DATA_DIR: data, CODE_AGENT_WORKING_DIR: folder,
      NODE_PATH: path.join(repo, 'node_modules'), AGENT_NEO_BUNDLED_RUNTIME_ROOT: repo,
      NODE_ENV: 'development', VITEST: 'false',
      CODE_AGENT_E2E: '0', CODE_AGENT_E2E_LOCAL_AGENT_MODEL: '0',
      CODE_AGENT_CLI_MODE: 'true', CODE_AGENT_WEB_MODE: 'true', CODE_AGENT_BOOT_SMOKE: '1',
      CODE_AGENT_NOTIFICATION_DRY_RUN: '1', CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE: '1',
      // Use the shell-spawn path so the test server never kills an existing port holder.
      CODE_AGENT_SERVICE_MODE: '0', CODE_AGENT_TAURI_BOOT_TOKEN: randomUUID(),
      WEB_HOST: '127.0.0.1', WEB_PORT: String(port), CUSTOM_PROVIDER_API_KEY: 'local-test-key',
      SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_ANON_KEY: 'local-test-anon',
      NEO_DISABLE_TELEMETRY: '1',
    });
    const base = `http://127.0.0.1:${port}/api`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const post = async (route: string, body: unknown): Promise<Response> => fetch(base + route, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.any([requests.signal, AbortSignal.timeout(budget * 6)]),
    });
    async function start() {
      child = spawn(process.execPath, [bundle], {
        cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk: Buffer) => { serverLog += String(chunk); });
      child.stderr?.on('data', (chunk: Buffer) => { serverLog += String(chunk); });

      await vi.waitFor(async () => {
        const response = await fetch(base + '/health', { headers, signal: AbortSignal.timeout(budget) });
        expect(response.ok).toBe(true);
      }, { timeout: budget * 6 });
    }
    const sessionId = randomUUID();
    async function run(prompt: string) {
      const index = captures.length;
      const response = await post('/run', {
        sessionId, prompt, disableAutoAgent: true,
        goal: { goal: prompt, review: 'Check the weekly review', maxTurns: 2, allowSwarm: false },
      });
      const body = await response.text();
      expect(response.status, body).toBe(200);
      expect(body).toContain('event: agent_complete');
      const wire = captures.slice(index).find(request => request.history.includes(prompt));
      expect(wire).toBeDefined();
      return wire!;
    }
    await start();
    db = new Database(path.join(data, 'code-agent.db'), { fileMustExist: true });
    const now = Date.now() - 10000;
    db.prepare('INSERT INTO sessions(id,title,model_provider,model_name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(sessionId, 'Weekly review', model.provider, model.model, now, now);
    const insert = db.prepare('INSERT INTO messages(id,session_id,role,content,timestamp,compaction) VALUES(?,?,?,?,?,?)');
    db.prepare("INSERT INTO messages(id,session_id,role,content,timestamp,visibility) VALUES(?,?,'user',?,?,'rewound')")
      .run('rewound', sessionId, 'rewound text C345', now - 1);
    insert.run('original', sessionId, 'user', 'compacted prefix A129', now, null);
    insert.run('tail', sessionId, 'assistant', 'retained tail B237', now + 1, null);
    // Persist while the first request is in flight, before commitTurn refreshes the cache.
    publishMarker = () => {
      insert.run('marker', sessionId, 'system', handoff, now + 2, JSON.stringify(marker));
      publishMarker = undefined;
    };
    const initial = await run('Summarize the weekly review.');
    expect(initial.recall).toBe(false);
    expect(initial.history).toContain('compacted prefix A129');
    for (const phase of ['warm', 'cold']) {
      if (phase === 'cold') {
        await stop();
        await start();
      }
      const { history: wire, recall } = await run('Describe the ' + phase + ' review.');
      expect(wire).not.toContain('rewound text C345');
      const observation = {
        recall,
        handoff: wire.includes('Amber handoff'),
        reminder: wire.includes('MUST search this session'),
        prefix: wire.includes('compacted prefix A129'),
        tail: wire.includes('retained tail B237'),
      };
      process.stdout.write(JSON.stringify({ phase, ...observation }) + '\n');
      expect.soft(observation).toEqual({ recall: true, handoff: true, reminder: true, prefix: false, tail: true });
    }
    expect(db.prepare('SELECT content FROM messages WHERE id=?').get('original')).toEqual({ content: 'compacted prefix A129' });
    expect(db.prepare('SELECT compaction FROM messages WHERE id=?').get('marker')).toEqual({ compaction: JSON.stringify(marker) });
  } catch (error) {
    throw new Error(serverLog.slice(-1500), { cause: error });
  } finally {
    requests.abort();
    db?.close();
    await stop();
    await close(provider);
    rmSync(root, { recursive: true, force: true });
  }
}, budget * 20);
