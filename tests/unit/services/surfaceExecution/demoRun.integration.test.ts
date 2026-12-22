import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { Route } from 'playwright';
import { vi, expect, it, beforeEach, afterEach } from 'vitest';
import { demoRoutes } from '../../../../src/host/ipc/workspaceDemo.ipc';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import { generateDraftSkillMd } from '../../../../src/host/services/skills/skillDraftQueue';
import { demoBody, synthesizeDemo } from '../../../../src/host/services/surfaceExecution/demoDraft';
import type { DemoSkill } from '../../../../src/shared/contract/demoRun';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
vi.unmock('better-sqlite3');

const SESSION_ID = 'demo-session';
const skill = 'browser-steps-example';
const origin = 'https://report.example';
const payload = { conversationId: SESSION_ID, skill };
const config = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../../../src/host/config/configPaths', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/host/config/configPaths')>(),
  getUserConfigDir: () => config.dir,
  getSkillsDir: () => ({ user: { new: config.dir } }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => ({ workingDirectory: config.dir }) }),
}));
const state = vi.hoisted(() => ({ db: null as Database.Database | null }));

// The production lazy require bypasses Vitest module mocks. Supply only the SQLite port.
vi.mock('../../../../src/host/agent/agentOrchestrator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/agent/agentOrchestrator')>();
  const { PendingApprovalRepository } = await import('../../../../src/host/services/core/repositories/PendingApprovalRepository');
  return {
    ...actual,
    AgentOrchestrator: class extends actual.AgentOrchestrator {
      constructor(config: ConstructorParameters<typeof actual.AgentOrchestrator>[0]) {
        if (!state.db) throw new Error('Missing demo test database');
        super({ ...config, pendingApprovalRepo: new PendingApprovalRepository(state.db) });
      }
    },
  };
});

vi.mock('../../../../src/host/services/core/databaseService', async () => {
  const { SessionRepository } = await import('../../../../src/host/services/core/repositories/SessionRepository');
  return {
    getDatabase: () => ({
      getDb: () => state.db,
      getSession: (id: string, options?: { includeDeleted?: boolean; userId?: string | null }) =>
        new SessionRepository(state.db!).getSession(id, options),
    }),
  };
});
vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));
vi.mock('../../../../src/host/services/infra/notificationService', () => ({
  notificationService: {
    notifyTaskComplete: () => undefined,
    notifyNeedsInput: () => undefined,
    retractNeedsInput: () => undefined,
    notifyMailboxFollowUpDue: () => undefined,
  },
}));
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { createLogger } from '../../../../src/host/services/infra/logger';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../../src/host/task';
import type { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';

let orchestrator: AgentOrchestrator;
let dataDir: string;
let dir: string;
let service: UserBrowserLinkService;
const ctx = { getUserBrowserLinks: () => service };
const sent = vi.fn();
let omitFile = false;
let extra = false;
let status = 200;
let pause: Promise<void> | undefined;
let release: (() => void) | undefined;
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

beforeEach(async () => {
  omitFile = false;
  extra = false;
  status = 200;
  pause = undefined;
  release = undefined;
  sent.mockClear();
  dataDir = config.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'demo-run-'));
  vi.stubEnv('CODE_AGENT_HOME', dataDir);
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  applySchema(state.db, createLogger('DemoRunTest'));
  const now = 1_700_000_000_000;
  state.db.prepare(`INSERT INTO sessions
    (id, title, model_provider, model_name, working_directory, origin, read_only, created_at, updated_at)
    VALUES (?, 'quote', 'xiaomi', 'fixture', ?, 'desktop', 0, ?, ?)`).run(SESSION_ID, dataDir, now, now);
  const taskManager = initTaskManager();
  taskManager.initialize({
    configService: {
      getSettings: () => ({
        permissions: {
          autoApprove: { read: false, write: true, execute: false, network: true },
          devModeAutoApprove: true,
        },
        models: { default: 'xiaomi', providers: {} },
      }),
      getApiKey: () => '',
      isDevModeAutoApproveEnabled: () => true,
    } as never,
    onAgentEvent: () => {},
  });
  const current = getTaskManager().getOrCreateCurrentOrchestrator(SESSION_ID);
  if (!current) throw new Error('orchestrator was not created');
  orchestrator = current;

  dir = path.join(dataDir, skill);
  await fs.mkdir(dir);
  const draft = synthesizeDemo([{ kind: 'click', name: 'Send', role: 'button', region: 'main' }], 'en');
  draft.siteOrigin = origin;
  draft.success = 'Sent  \n';
  const raw = JSON.stringify(draft);
  await fs.writeFile(path.join(dir, 'steps.json'), raw);
  await fs.writeFile(path.join(dir, 'version.json'), JSON.stringify({ hash: hash(raw), revision: 1, version: 1 }));
  await fs.writeFile(path.join(dir, 'SKILL.md'), generateDraftSkillMd({
    name: skill, description: 'Report', origin: 'demonstration', sessionId: SESSION_ID,
    createdAt: now, body: demoBody(draft),
  }));
  service = await connect();
});

afterEach(async () => {
  release?.();
  service?.demoRunStop(SESSION_ID);
  await vi.waitFor(() => expect(service?.demoRunState(SESSION_ID)?.status).not.toBe('running'));
  resetTaskManager();
  state.db?.close();
  state.db = null;
  vi.unstubAllEnvs();
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function connect() {
  let route: (r: Route) => Promise<void>;
  const context = Object.assign(new EventEmitter(), {
    newCDPSession: async () => Object.assign(new EventEmitter(), { send: vi.fn(), detach: vi.fn() }),
    route: vi.fn(), routeWebSocket: vi.fn(), close: vi.fn(),
  });
  const post = (rows: number) => {
    const csv = omitFile ? '' : 'a,b\r\n' + '1,2\r\n'.repeat(rows);
    const bytes = Buffer.from('--demo\r\nContent-Disposition: form-data; name="file"; filename="report.csv"\r\n' +
      'Content-Type: text/csv\r\n\r\n' + csv + '\r\n--demo--\r\n');
    void route({
      request: () => ({ url: () => 'https://finance.example/send', method: () => 'POST',
        headers: () => ({ 'content-type': 'multipart/form-data; boundary=demo' }),
        postDataBuffer: () => bytes, frame: () => ({ page: () => page }) }),
      fetch: async (options: unknown) => {
        sent(options, bytes);
        await pause;
        return { status: () => status, dispose: vi.fn() };
      },
      abort: async () => undefined, fulfill: async () => undefined,
    } as unknown as Route);
  };
  const page = Object.assign(new EventEmitter(), {
    url: () => origin, isClosed: () => false, goto: vi.fn(), context: () => context,
    evaluate: async () => false,
    evaluateHandle: async () => ({
      dispose: vi.fn(), evaluate: async () => 1,
      evaluateHandle: async () => ({ dispose: vi.fn(), click: async () => {
        post(12);
        if (extra) post(13);
      } }),
    }),
    route: async (_: string, fn: typeof route) => { route = fn; }, unroute: vi.fn(),
  });
  const active = Object.assign(new EventEmitter(), {
    url: page.url, isClosed: page.isClosed, mouse: { wheel: vi.fn() }, viewportSize: () => null,
    context: () => ({ storageState: async () => ({}), browser: () => ({
      newContext: async () => Object.assign(context, { newPage: async () => page }),
    }) }),
  });
  const browser = { getActiveTab: () => ({ id: 'tab', page: active }), isUrlAllowed: () => true,
    noteUserActivity: vi.fn(), onSessionChanged: () => () => undefined,
    getSessionState: () => ({ viewport: { width: 800, height: 600 } }) };
  const adapter = {
    execute: ({ executeProvider }: { executeProvider: (s: AbortSignal, b: typeof browser) => Promise<unknown> }) =>
      executeProvider(new AbortController().signal, browser),
  } as unknown as Pick<ManagedBrowserProviderAdapter, 'execute'>;
  const links = new UserBrowserLinkService(new RunRegistry(), { endRun: vi.fn(), snapshotConversation: vi.fn() }, adapter);
  await links.dispatchUserInput({ conversationId: SESSION_ID, workspace: dataDir, input: { kind: 'wheel', deltaX: 0, deltaY: 1 } });
  return links;
}

const run = () => demoRoutes.demoRun(ctx, payload);
const history = async () => JSON.parse(await fs.readFile(path.join(dir, 'runs.json'), 'utf8'));
async function card() {
  await vi.waitFor(() => expect(orchestrator.getPendingPermissionRequests()).toHaveLength(1), { timeout: 15000 });
  const [request] = orchestrator.getPendingPermissionRequests();
  expect(request).toMatchObject({ forceConfirm: true, outsideAgentTurn: true, riskClass: 'external' });
  expect(request.runId).toBeUndefined();
  expect(request.sourceMessageId).toBeUndefined();
  expect(state.db!.prepare('select status,payload_json as payload from pending_approvals where id=?').get(request.id))
    .toMatchObject({ status: 'pending', payload: expect.stringContaining('"riskClass":"external"') });
  return request;
}
async function done() {
  await vi.waitFor(() => expect(service.demoRunState(SESSION_ID)?.status).not.toBe('running'));
  return service.demoRunState(SESSION_ID);
}

it('matches the installed Markdown after trimming trailing whitespace but rejects changed success text', async () => {
  expect((await service.demoSkills(SESSION_ID))[0].draft?.success).toBe('Sent  \n');
  const file = path.join(dir, 'SKILL.md');
  const markdown = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, markdown.replace('Sent', 'Cancelled'));
  expect(await run()).toMatchObject({ error: 'DEMO_CHANGED' });
  expect(sent).not.toHaveBeenCalled();
});

it('asks even with auto approval, forgets a refusal and sends only the held bytes once', async () => {
  expect(await run()).toMatchObject({ status: 'running' });
  const first = await card();
  expect(await run()).toMatchObject({ error: 'DEMO_BUSY' });
  orchestrator.handlePermissionResponse(first.id, 'deny');
  expect(await done()).toMatchObject({ status: 'denied' });
  expect((await history())[0].claims).toEqual([]);
  expect(await run()).toMatchObject({ status: 'running' });
  const next = await card();
  expect(next.id).not.toBe(first.id);
  expect(sent).not.toHaveBeenCalled();
  orchestrator.handlePermissionResponse(next.id, 'allow');
  expect(await done()).toMatchObject({ status: 'completed', delivery: 'sent' });
  expect(sent).toHaveBeenCalledExactlyOnceWith({ maxRedirects: 0, postData: sent.mock.calls[0][1] }, sent.mock.calls[0][1]);
  expect((await history())[1].claims[0].parts).toEqual([hash('a,b\r\n' + '1,2\r\n'.repeat(12))]);
});

it('asks again for a changed attachment during the same click', async () => {
  extra = true;
  expect(await run()).toMatchObject({ status: 'running' });
  const first = await card();
  expect(first.details.demoSend?.attachments[0].rows).toBe(12);
  orchestrator.handlePermissionResponse(first.id, 'allow');
  const second = await card();
  expect(second.id).not.toBe(first.id);
  expect(second.details.demoSend?.attachments[0].rows).toBe(13);
  orchestrator.handlePermissionResponse(second.id, 'deny');
  expect(await done()).toMatchObject({ status: 'denied', delivery: 'sent' });
  expect(sent).toHaveBeenCalledTimes(1);
});

it('restart during fetch sees a durable unknown claim and never sends automatically', async () => {
  pause = new Promise(resolve => { release = resolve; });
  expect(await run()).toMatchObject({ status: 'running' });
  orchestrator.handlePermissionResponse((await card()).id, 'allow');
  await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  const fresh = await connect();
  const [skill] = await fresh.demoSkills(SESSION_ID);
  expect(skill.last?.delivery).toBe('unknown');
  expect((await history())[0].claims[0].result).toBeUndefined();
  expect(sent).toHaveBeenCalledTimes(1);
  release?.();
  await done();
});

it('restart pending reads interrupted, stop withdraws and tampering prevents execution', async () => {
  extra = true;
  expect(await run()).toMatchObject({ status: 'running' });
  const first = await card();
  const fresh = await connect();
  expect((await fresh.demoSkills(SESSION_ID))[0].last?.status).toBe('interrupted');
  demoRoutes.demoRunStop(ctx, payload);
  await done();
  expect(orchestrator.getPendingPermissionRequests()).toHaveLength(0);
  orchestrator.handlePermissionResponse(first.id, 'allow');
  await fs.appendFile(path.join(dir, 'steps.json'), ' ');
  const list = await demoRoutes.demoSkills(ctx, payload) as DemoSkill[];
  expect(list[0].draft).toBeUndefined();
  expect(await run()).toMatchObject({ error: 'DEMO_CHANGED' });
  expect(sent).not.toHaveBeenCalled();
});

it('refuses delivery if saving the claim fails', async () => {
  expect(await run()).toMatchObject({ status: 'running' });
  const request = await card();
  await fs.rename(dir, dir + '-moved');
  orchestrator.handlePermissionResponse(request.id, 'allow');
  expect(await done()).toMatchObject({ status: 'failed' });
  expect(sent).not.toHaveBeenCalled();
});

it('treats 5xx as unknown and warns on the next manual attempt', async () => {
  status = 500;
  expect(await run()).toMatchObject({ status: 'running' });
  orchestrator.handlePermissionResponse((await card()).id, 'allow');
  expect((await done())?.delivery).toBe('unknown');
  expect(await run()).toMatchObject({ status: 'running' });
  const retry = await card();
  expect(retry.details.demoSend?.prior).toBe('unknown');
  orchestrator.handlePermissionResponse(retry.id, 'deny');
  await done();
  expect(sent).toHaveBeenCalledTimes(1);
});

it('aborts a missing file segment even when the MIME envelope still parses and no length is available', async () => {
  omitFile = true;
  expect(await run()).toMatchObject({ status: 'running' });
  expect((await done())?.status).toBe('failed');
  expect(orchestrator.getPendingPermissionRequests()).toHaveLength(0);
  expect((await history())[0].claims).toEqual([]);
  expect(sent).not.toHaveBeenCalled();
});

it('records a redirect as sent without following it and flags the need to verify receipt', async () => {
  status = 307;
  expect(await run()).toMatchObject({ status: 'running' });
  orchestrator.handlePermissionResponse((await card()).id, 'allow');
  expect(await done()).toMatchObject({ delivery: 'sent', redirected: true });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0][0]).toMatchObject({ maxRedirects: 0 });
});
