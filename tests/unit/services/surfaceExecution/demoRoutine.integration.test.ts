import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { Route } from 'playwright';
import { vi, expect, it, beforeEach, afterEach } from 'vitest';
import { demoRoutes } from '../../../../src/host/ipc/workspaceDemo.ipc';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import { generateDraftSkillMd } from '../../../../src/host/services/skills/skillDraftQueue';
import { demoBody, synthesizeDemo } from '../../../../src/host/services/surfaceExecution/demoDraft';
import type { RoutinePreview } from '../../../../src/shared/contract/demoRun';
import type { CronJobDefinition } from '../../../../src/shared/contract/cron';
import { getCronService } from '../../../../src/host/cron/cronService';
import { takeUnattendedApprovalDenials } from '../../../../src/host/agent/unattendedApprovalTerminal';
import { INTERACTION_TIMEOUTS } from '../../../../src/shared/constants/timeouts';
import { getBrowserService } from '../../../../src/host/services/infra/browserPool';

const flags = vi.hoisted(() => ({ role: true, blocked: false, login: false, rows: 15 }));
vi.mock('../../../../src/host/services/roleAssets/roleAssetService', () => ({ isPersistentRole: async () => flags.role }));
vi.mock('../../../../src/host/services/roleAssets/rolePersonalization', () => ({ isExternalSendingBlockedForRole: () => flags.blocked }));
vi.mock('../../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => ({ id: 'demo-session', origin: { kind: 'cron' } }),
}));
vi.mock('../../../../src/host/cron/cronAgentExpertThreadReceipt', () => ({ appendCronAgentExpertThreadReceipt: vi.fn(async () => ({})) }));
vi.mock('../../../../src/host/services/infra/browserPool', () => ({ getBrowserService: vi.fn(), browserPool: { touch: vi.fn() } }));
const cron = getCronService();
const contextOptions = vi.fn();
const cookieQuery = vi.fn(async (_url: string) => [{ domain: '.example', name: 'login' }]);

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
  getSessionManager: () => ({ addMessageToSession: vi.fn(), getSession: async () => ({ workingDirectory: config.dir }) }),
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
    notifyTaskComplete: vi.fn(),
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
let job: CronJobDefinition;
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const routine = (op: string, args: object = {}) => demoRoutes.demoRoutine(ctx, {
  ...payload, op, skillId: skill, roleId: 'reports', answers: [], expression: '0 9 * * 1', ...args,
});
async function save(args: object = {}) {
  const preview = await routine('preview', args) as RoutinePreview;
  return await routine('save', { ...args, revision: preview.revision }) as CronJobDefinition;
}

beforeEach(async () => {
  Object.assign(flags, { role: true, blocked: false, login: false, rows: 15 });
  sent.mockClear();
  contextOptions.mockClear();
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
  const draft = synthesizeDemo([{ kind: 'click', name: 'Export', role: 'button', region: 'main' },
    { kind: 'download', name: 'report.csv' }, { kind: 'click', name: 'Send', role: 'button', region: 'main' }], 'en');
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
  job = await save();
});

afterEach(async () => {
  vi.useRealTimers();
  await cron.shutdown();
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
    const csv = 'a,b\r\n' + '1,2\r\n'.repeat(rows);
    const bytes = Buffer.from('--demo\r\nContent-Disposition: form-data; name="file"; filename="report.csv"\r\n' +
      'Content-Type: text/csv\r\n\r\n' + csv + '\r\n--demo--\r\n');
    void route({
      request: () => ({ url: () => 'https://finance.example/send', method: () => 'POST',
        headers: () => ({ 'content-type': 'multipart/form-data; boundary=demo' }),
        postDataBuffer: () => bytes, frame: () => ({ page: () => page }) }),
      fetch: async (options: unknown) => {
        await sent(options, bytes);

        return { status: () => 200, dispose: vi.fn() };
      },
      abort: async () => undefined, fulfill: async () => undefined,
    } as unknown as Route);
  };
  let exported = false;
  const page = Object.assign(new EventEmitter(), {
    url: () => origin + '/', isClosed: () => false, goto: vi.fn(), context: () => context,
    locator: () => ({ count: async () => Number(flags.login) }),
    evaluate: async (fn: () => unknown) => String(fn).includes('querySelectorAll') ? flags.rows : false,
    evaluateHandle: async () => ({
      dispose: vi.fn(), evaluate: async () => 1,
      evaluateHandle: async () => ({ dispose: vi.fn(), click: async () => {
        if (exported) post(flags.rows);
        else {
          exported = true;
          page.emit('download', { suggestedFilename: () => 'report.csv',
            saveAs: (file: string) => fs.writeFile(file, 'a,b\n' + '1,2\n'.repeat(flags.rows)) });
        }
      } }),
    }),
    route: async (_: string, fn: typeof route) => { route = fn; }, unroute: vi.fn(),
  });
  const active = Object.assign(new EventEmitter(), {
    url: page.url, isClosed: page.isClosed, mouse: { wheel: vi.fn() }, viewportSize: () => null,
    context: () => ({ cookies: cookieQuery, storageState: async () => ({
      cookies: [{ domain: 'other.test' }], origins: [{ origin, localStorage: [] }, { origin: 'https://other.test' }],
    }), browser: () => ({
      newContext: async (options: unknown) => {
        contextOptions(options);
        exported = false;
        return Object.assign(context, { newPage: async () => page });
      },
    }) }),
  });
  const browser = { isRunning: () => true, getActiveTab: () => ({ id: 'tab', page: active }), isUrlAllowed: () => true,
    noteUserActivity: vi.fn(), onSessionChanged: () => () => undefined,
    getSessionState: () => ({ profileMode: 'persistent', viewport: { width: 800, height: 600 } }) };
  vi.mocked(getBrowserService).mockReturnValue(browser as never);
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
const trigger = () => cron.triggerJob(job.id);
const tick = () => cron['runScheduledJob'](job.id);
const files = async () => (await fs.readdir(dataDir)).filter(name => name.endsWith('.csv'));

it('binds local only, refuses generic writes, delivers fresh files before individual decisions', async () => {
  expect(job).toMatchObject({ runsOn: 'local', maxRetries: 0, scheduleType: 'cron' });
  await expect(cron.createJob(job)).rejects.toThrow('DEMO_REQUIRED');
  await expect(cron.updateJob(job.id, { name: 'edited' })).rejects.toThrow('DEMO_REQUIRED');
  const first = trigger();
  const pending = await card();
  expect(await run()).toMatchObject({ error: 'DEMO_BUSY' });
  const [file] = await files();
  const bytes = await fs.readFile(path.join(dataDir, file));
  expect(bytes.toString().trim().split('\n')).toHaveLength(16);
  expect(cookieQuery).toHaveBeenCalledWith(origin + '/');
  expect(contextOptions.mock.calls[0][0].storageState).toEqual({
    cookies: [{ domain: '.example', name: 'login' }], origins: [{ origin, localStorage: [] }],
  });
  orchestrator.handlePermissionResponse(pending.id, 'deny');
  expect(await first).toMatchObject({ result: { digest: { notDone: true, artifacts: [file] } } });
  expect(sent).not.toHaveBeenCalled();
  const { notificationService } = await import('../../../../src/host/services/infra/notificationService');
  expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
    expect.objectContaining({ summary: expect.stringMatching(/Not sent|未发送/) }), expect.anything());
  flags.rows = 17;
  await cron.disableJob(job.id);
  await cron.enableJob(job.id);
  const resumed = cron.getJob(job.id);
  const second = trigger();
  const secondCard = await card();
  cron['isInitialized'] = true;
  await cron['reconcileJobsFromDatabase']();
  expect(cron.getJob(job.id)?.action).not.toBe(resumed?.action);
  orchestrator.handlePermissionResponse(secondCard.id, 'allow');
  expect(await second).toMatchObject({ result: { digest: { summary: expect.stringContaining('17') } } });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(await files()).toHaveLength(2);
  expect(await fs.readFile(path.join(dataDir, file))).toEqual(bytes);
});

it('reports an already dispatched send even when access is revoked in flight', async () => {
  sent.mockImplementationOnce(() => routine('revoke', { jobId: job.id }));
  const result = trigger();
  orchestrator.handlePermissionResponse((await card()).id, 'allow');
  const execution = await result;
  expect(sent).toHaveBeenCalledTimes(1);
  expect(execution?.result).toMatchObject({ digest: { notDone: true, summary: expect.stringMatching(/Sent\.|已发送/) } });
  expect(cron.getJob(job.id)?.enabled).toBe(false);
});

it('revokes a pending card and rejects stale responses and re-enable', async () => {
  const result = trigger();
  const request = await card();
  await routine('revoke', { jobId: job.id });
  expect(orchestrator.getPendingPermissionRequests()).toHaveLength(0);
  orchestrator.handlePermissionResponse(request.id, 'allow');
  await result;
  expect(sent).not.toHaveBeenCalled();
  await expect(cron.enableJob(job.id)).rejects.toThrow();
});

it('checks authority after approval, before sending', async () => {
  const result = trigger();
  const request = await card();
  flags.role = false;
  orchestrator.handlePermissionResponse(request.id, 'allow');
  await result;
  expect(sent).not.toHaveBeenCalled();
  expect(cron.getJob(job.id)?.enabled).toBe(false);
});

it('checks the pinned hash even if a new valid version replaces the old one', async () => {
  const file = path.join(dir, 'steps.json');
  await fs.appendFile(file, ' ');
  await fs.writeFile(path.join(dir, 'version.json'), JSON.stringify({
    version: 1, revision: 1, hash: hash(await fs.readFile(file, 'utf8')),
  }));
  flags.blocked = true;
  await tick();
  expect(cron.getJob(job.id)).toMatchObject({ enabled: false, action: { stop: 'changed' } });
  expect(contextOptions).not.toHaveBeenCalled();
});

it('keeps blocked sends local, refuses duplicate ticks after a reload and preserves the occurrence', async () => {
  flags.blocked = true;
  await tick();
  expect(await files()).toHaveLength(1);
  expect(orchestrator.getPendingPermissionRequests()).toHaveLength(0);
  expect((await history())[0].occurrence).toContain(job.id);
  await cron.shutdown();
  await cron['loadJobsFromDatabase']();
  await tick();
  expect(contextOptions).toHaveBeenCalledTimes(1);
  expect(sent).not.toHaveBeenCalled();
});

it('pauses on login and resumes only with authority', async () => {
  flags.login = true;
  await trigger();
  expect(await files()).toHaveLength(0);
  await expect(trigger()).rejects.toThrow('DEMO_STOPPED');
  flags.role = false;
  await expect(cron.resumeJob(job.id)).rejects.toThrow();
  flags.role = true;
  flags.login = false;
  flags.blocked = true;
  await cron.resumeJob(job.id);
  await trigger();
  expect(await files()).toHaveLength(1);
});

it('consumes the unattended timeout without exposing replay', async () => {
  const original = globalThis.setTimeout;
  const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number, ...args: unknown[]) =>
    original(fn, ms === INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE ? 100 : ms, ...args)) as typeof setTimeout);
  try {
    const result = await trigger();
    expect(result?.result).toMatchObject({ digest: { notDone: true } });
    expect(result?.result).not.toHaveProperty('unattendedApprovalDenials');
    expect(takeUnattendedApprovalDenials(SESSION_ID)).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(await files()).toHaveLength(1);
  } finally { timer.mockRestore(); }
});

it('replaces the binding in place and stops when the new installation disappears', async () => {
  const replacement = skill + '-new';
  const root = path.join(dataDir, replacement);
  await fs.cp(dir, root, { recursive: true });
  const updated = await save({ skillId: replacement });
  expect(updated.id).toBe(job.id);
  expect(cron.listJobs()).toHaveLength(1);
  await fs.rename(root, path.join(dataDir, 'removed'));
  await tick();
  expect(cron.getJob(job.id)).toMatchObject({ enabled: false, action: { stop: 'disabled' } });
  expect(contextOptions).not.toHaveBeenCalled();
});

it('checks the expert at the tick and reports no records on an empty table', async () => {
  flags.rows = 0;
  flags.blocked = true;
  expect(await trigger()).toMatchObject({ result: { digest: { notDone: true, summary: expect.stringMatching(/no records|没有记录/) } } });
  flags.role = false;
  await tick();
  expect(cron.getJob(job.id)).toMatchObject({ enabled: false, action: { stop: 'expert' } });
  expect(contextOptions).toHaveBeenCalledTimes(1);
});
