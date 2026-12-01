import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { build, type BuildOptions } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STARTUP_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import type { AuthStatus } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const repo = path.resolve(import.meta.dirname, '../../..');
const budget = STARTUP_TIMEOUTS.SLOW_START_NOTICE_MS;
const prompt = '帮我把下载文件夹里的照片按日期改名';
const reply = '可以，我会先查看照片的拍摄日期。';
const cachedUser = { id: 'legacy-project-test-user', email: 'project-trust@example.invalid' };
const model = { provider: 'custom', model: 'stub-project-trust' };
let bundleRoot: string;

beforeAll(async () => {
  bundleRoot = mkdtempSync(path.join(os.tmpdir(), 'neo-project-trust-bundle-'));
  const options: BuildOptions = {
    absWorkingDir: repo, bundle: true, platform: 'node', format: 'cjs', target: 'node24',
    logOverride: { 'empty-import-meta': 'silent' },
    alias: { electron: './src/web/electronMock.ts', pdfkit: 'pdfkit/js/pdfkit.standalone.js' },
    external: ['better-sqlite3', 'keytar', 'playwright', 'playwright-core', 'chromium-bidi',
      'sharp', 'node-pty', '@ui-tars/sdk', 'onnxruntime-node'],
  };
  const results = await Promise.allSettled([
    build({ ...options, entryPoints: ['src/web/webServer.ts'], outfile: path.join(bundleRoot, 'webServer.cjs') }),
    build({
      ...options,
      stdin: {
        resolveDir: repo,
        contents: `
          const { getSecureStorage } = require('./src/host/services/core/secureStorage');
          const user = JSON.parse(process.argv[2]);
          const storage = getSecureStorage();
          storage.set('auth.user', JSON.stringify(user));
          // Restore a synthetic, unexpired session from disk. No remote auth service is required.
          const expires_at = Math.floor(Date.now() / 1000) + 3600;
          const claims = Buffer.from(JSON.stringify({ sub: user.id, exp: expires_at })).toString('base64url');
          const access_token = 'eyJhbGciOiJIUzI1NiJ9.' + claims + '.dGVzdA';
          async function seedSession() {
            await storage.setItem('sb-127-auth-token', JSON.stringify({
              user, access_token, refresh_token: 'synthetic-refresh-token', expires_at,
            }));
          }
          seedSession().catch((error) => { console.error(error); process.exitCode = 1; });
        `,
      },
      outfile: path.join(bundleRoot, 'seed-auth.cjs'),
    }),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}, budget * 6);

afterAll(() => { if (bundleRoot) rmSync(bundleRoot, { recursive: true, force: true }); });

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

function seedSession(db: Database.Database, projectId: string, userId: string | null, workspace: string): string {
  const id = randomUUID();
  const now = Date.now();
  db.prepare(`INSERT INTO sessions
    (id, user_id, title, model_provider, model_name, working_directory, project_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, userId, 'Photo dates', model.provider, model.model, workspace, projectId, now, now);
  return id;
}

// The server supplies the real schema and migrations. SQL constructs the pre-snapshot legacy row.
function seedLegacyProject(db: Database.Database, workspace: string): string {
  const projectId = randomUUID();
  const now = Date.now();
  db.transaction(() => {
    db.prepare(`INSERT INTO projects (id, name, workspace_path, workspace_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(projectId, 'Photo dates', workspace, workspace, now, now);
    db.prepare(`INSERT INTO project_sources
      (id, project_id, path, canonical_path, role, access, trust_state,
       identity_dev, identity_ino, identity_birthtime_ns, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'primary', 'read_write', 'trusted', NULL, NULL, NULL, ?, ?)`)
      .run(randomUUID(), projectId, workspace, workspace, now, now);
  })();
  return projectId;
}

describe('legacy Project Source trust recovery through the web server', () => {
  it.each([
    { variant: 'signed-in', user: cachedUser },
    { variant: 'signed-out', user: null },
  ])('$variant confirms and resends the original message, then sends in a new session', async ({ variant, user }) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'neo-project-trust-'));
    const home = path.join(root, 'home');
    const data = path.join(home, '.code-agent');
    const workspace = path.join(root, 'Photos');
    let serverLog = '';
    let child: ChildProcess | undefined;
    let db: Database.Database | undefined;
    let modelRequests = 0;
    const requests = new AbortController();
    const provider = createServer((request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as {
          stream?: boolean; messages: { role: string; content: unknown }[];
        };
        if (!payload.messages.some((message) => message.role === 'user' && message.content === prompt)) {
          response.writeHead(400).end('Expected the original photo request');
          return;
        }
        modelRequests++;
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
    const artifacts = process.env.NEO_PROJECT_TRUST_TEST_OUTPUT;
    const evidence = (label: string, value: string): void => {
      if (artifacts) {
        process.stdout.write(`[${variant}] ${label}\n${value}\n`);
      }
    };

    try {
      mkdirSync(data, { recursive: true });
      mkdirSync(workspace);
      for (const name of ['DSC_001.jpg', 'DSC_002.jpg', 'DSC_003.jpg']) {
        writeFileSync(path.join(workspace, name), '');
      }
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
      if (user) {
        execFileSync(process.execPath, [path.join(bundleRoot, 'seed-auth.cjs'), JSON.stringify(user)], {
          cwd: root, env, timeout: budget * 2, stdio: 'pipe',
        });
      }
      child = spawn(process.execPath, [path.join(bundleRoot, 'webServer.cjs')], {
        cwd: root, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk: Buffer) => { serverLog += String(chunk); });
      child.stderr?.on('data', (chunk: Buffer) => { serverLog += String(chunk); });

      const base = `http://127.0.0.1:${port}/api`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const post = async (route: string, body: unknown): Promise<Response> => fetch(base + route, {
        method: 'POST', headers, body: JSON.stringify(body),
        signal: AbortSignal.any([requests.signal, AbortSignal.timeout(budget * 6)]),
      });
      await vi.waitFor(async () => {
        const response = await fetch(base + '/health', { headers, signal: AbortSignal.timeout(budget) });
        expect(response.ok).toBe(true);
      }, { timeout: budget * 6 });

      const assertAuth = async (): Promise<void> => {
        const response = await post('/domain/auth/getStatus', {});
        const raw = await response.text();
        expect(response.status, raw).toBe(200);
        const { success, data: status } = JSON.parse(raw) as { success: boolean; data: AuthStatus };
        expect(success, raw).toBe(true);
        expect(status.isAuthenticated, raw).toBe(user !== null);
        expect(status.user?.id ?? null, raw).toBe(user?.id ?? null);
        evidence('POST /api/domain/auth/getStatus', raw);
      };
      await assertAuth();
      const cachedUserLine = serverLog.match(/[^\n]*\[AuthService\] +Loaded cached user[^\n]*/)?.[0];
      if (user) {
        expect(cachedUserLine).toBeDefined();
        evidence('server cache restore log', cachedUserLine!);
      }
      const database = db = new Database(path.join(data, 'code-agent.db'), { fileMustExist: true });
      const projectId = seedLegacyProject(database, folder);
      const sessionId = seedSession(database, projectId, user?.id ?? null, folder);
      const identity = database.prepare(`SELECT trust_state, identity_dev, identity_ino, identity_birthtime_ns
        FROM project_sources WHERE project_id = ?`);
      const before = identity.get(projectId);
      evidence('project_sources before', JSON.stringify(before));
      expect(before).toEqual({
        trust_state: 'trusted', identity_dev: null, identity_ino: null, identity_birthtime_ns: null,
      });

      // HTTP mapping of the renderer's agent:send-message IPC. The card regenerates with
      // the existing optimistic user message's content and clientMessageId.
      const original = { sessionId, prompt, clientMessageId: randomUUID() };
      const rejected = await post('/run', original);
      const rejection = await rejected.text();
      evidence(`POST /api/run HTTP ${rejected.status}`, rejection);
      expect(rejected.status, rejection).toBe(422);
      expect(rejected.headers.get('content-type')).toMatch(/^application\/json\b/);
      expect(JSON.parse(rejection)).toEqual({
        error: expect.any(String), code: 'PROJECT_SOURCE_TRUST', kind: 'identity_changed', folderName: 'Photos',
      });
      expect(rejection).not.toMatch(/<\/?[a-z!]|\\n\s+at |stack|cloud[\s_-]*proxy|reply generated/i);
      expect(modelRequests).toBe(0);
      const trustLog = /[^\n]*run rejected by Project Source trust gate[^\n]*\{[^}]+\}/;
      await vi.waitFor(() => {
        expect(serverLog.match(trustLog)?.[0]).toContain("kind: 'identity_changed'");
      });
      evidence('server trust gate log', serverLog.match(trustLog)![0]);

      const confirmation = await post('/project/confirm-source-trust', { sessionId });
      const confirmed = await confirmation.text();
      evidence(`POST /api/project/confirm-source-trust HTTP ${confirmation.status}`, confirmed);
      expect(confirmation.status, confirmed).toBe(200);
      expect(JSON.parse(confirmed)).toEqual({ confirmed: true, sources: 1 });
      const after = identity.get(projectId);
      evidence('project_sources after', JSON.stringify(after));
      expect(after).toEqual({
        trust_state: 'trusted', identity_dev: expect.stringMatching(/^\d+$/),
        identity_ino: expect.stringMatching(/^\d+$/), identity_birthtime_ns: expect.stringMatching(/^\d+$/),
      });

      async function expectReply(body: typeof original, label: string): Promise<void> {
        const sent = await post('/run', body);
        const stream = await sent.text();
        evidence(label, `HTTP ${sent.status} ${sent.headers.get('content-type')}`);
        expect(sent.status, stream).toBe(200);
        expect(sent.headers.get('content-type'), stream).toMatch(/^text\/event-stream\b/);
        expect(stream).toContain('event: agent_complete');
        expect(stream).not.toMatch(/^event: (?:error|agent_cancelled)$/m);
        expect(stream).toContain(reply);
        const rows = database.prepare(`SELECT id, session_id, role, content FROM messages
          WHERE session_id = ? AND role IN ('user', 'assistant') ORDER BY rowid`).all(body.sessionId);
        evidence('messages', JSON.stringify(rows));
        expect(rows).toEqual([
          { id: body.clientMessageId, session_id: body.sessionId, role: 'user', content: prompt },
          { id: expect.any(String), session_id: body.sessionId, role: 'assistant', content: reply },
        ]);
      }
      await expectReply(original, 'same client message ID resend');
      expect(modelRequests).toBe(1);

      const secondSessionId = seedSession(database, projectId, user?.id ?? null, folder);
      await expectReply({ ...original, sessionId: secondSessionId, clientMessageId: randomUUID() }, 'new session send');
      expect(modelRequests).toBe(2);
      await assertAuth();
    } finally {
      requests.abort();
      db?.close();
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        process.kill(-child.pid, 'SIGKILL');
        await exited;
      }
      await close(provider);
      try {
        if (artifacts) {
          mkdirSync(artifacts, { recursive: true });
          writeFileSync(path.join(artifacts, `${variant}-server.log`), serverLog);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, budget * 20);
});
