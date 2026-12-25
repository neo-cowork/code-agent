import { EventEmitter } from 'node:events';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_EVENT_TRIGGER as limits } from '../../../src/shared/constants/cronEventTrigger';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { IpcMain } from '../../../src/host/platform';

vi.unmock('better-sqlite3');

const ACCOUNT = 'Test account';
const MAILBOX = 'INBOX';
const NOW = Date.UTC(2026, 0, 1, 12);
const platform = process.platform;
const FIRST_TICK = limits.MAIL_POLL_TICK_MS;
const POLL_MS = limits.DEFAULT_POLL_INTERVAL_SEC * 1_000;
const BATCH_MS = limits.DEFAULT_BATCH_WINDOW_SEC * 1_000;
const WAITING_ID = 2;
const BODY = 'The fixture delivery arrives on Friday.';
const REPLY = 'The delivery arrives on Friday.\nNo action is needed.';

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  inbox: [] as Array<{ id: number; row: string }>,
  scripts: [] as string[],
  opens: [] as string[][],
  pollInfo: [] as string[],
  status: 0,
  deny: false,
  clickStarted: false,
  orchestrator: {
    setExecutionTopology: vi.fn(),
    sendMessage: vi.fn(),
    getMessages: vi.fn(),
  },
}));

vi.mock('child_process', async (original) => ({
  ...await original<typeof import('child_process')>(),
  // Never spawn a process, including on macOS. Unrecognized scripts fail closed.
  execFile(cmd: string, args: string[], _options: object, done: (error: Error | null, result?: { stdout: string; stderr: string }) => void) {
    if (cmd === '/usr/bin/open') {
      state.opens.push(args);
      done(null);
    } else if (cmd === 'osascript') {
      const script = args.join('\n');
      state.scripts.push(script);
      const scan = /set scanLimit to (\d+)/.exec(script);
      const read = /first message of targetMailbox whose id is (\d+)/.exec(script);
      const message = read && state.inbox.find(({ id }) => id === Number(read[1]));
      if (scan) {
        done(null, { stdout: state.inbox.slice(0, Number(scan[1])).map(({ row }) => row).join('\n'), stderr: '' });
      } else if (message && script.includes('content of msgRef')) {
        done(null, { stdout: `${message.row}|${BODY}|0|`, stderr: '' });
      } else if (state.clickStarted && script.includes('repeat with acc in every account')) {
        // Model the OS granting access only when the foreground probe reaches AppleScript.
        state.status = 0;
        done(null, { stdout: ACCOUNT, stderr: '' });
      } else {
        done(new Error('Unexpected Mail script in polling fixture'));
      }
    } else {
      done(new Error(`Unexpected command in polling fixture: ${cmd}`));
    }
    return {};
  },
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (original) => ({
  ...await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>(),
  resolveShellBridgeClientFromEnv: () => ({
    async post(path: string, body: unknown) {
      expect(path).toBe('/v1/passive/automation');
      expect(body).toEqual({ targetBundleId: 'com.apple.mail' });
      return { code: state.status };
    },
  }),
}));
vi.mock('../../../src/host/services/infra/devFaultLoader', async (original) => ({
  ...await original<typeof import('../../../src/host/services/infra/devFaultLoader')>(),
  isAutomationDenialOverridden: (id: string) => state.deny && id === 'mail',
}));

// Same peripheral seams as the seed-only CronService harness. The connector and
// its route, permission checks, polling, trigger, and execution ledger are real.
vi.mock('../../../src/host/platform', () => ({ ipcHost: { handle: vi.fn() } }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => Object.assign(new EventEmitter(), { getAccount: () => undefined }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const createLogger = (lane: string) => ({
    info: (message: string) => { if (lane === 'CronMailPoller') state.pollInfo.push(message); },
    warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
  });
  const logger = createLogger('default');
  return { createLogger, logger, default: logger };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'en' } }),
  }),
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => true),
    getBySourceRef: () => null,
    upsert: vi.fn(),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => ({ onJobCompleted: vi.fn(async () => undefined), onEvent: vi.fn(async () => undefined) }),
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (_definition: unknown, _action: unknown, executionId: string) => {
    const id = `session-${executionId}`;
    const now = Date.now();
    db().prepare(`INSERT INTO sessions
      (id, title, model_provider, model_name, read_only, created_at, updated_at)
      VALUES (?, 'Mail permission test', 'scripted', 'scripted', 1, ?, ?)`)
      .run(id, now, now);
    return { id };
  },
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => state.orchestrator,
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { getCronService } from '../../../src/host/cron/cronService';
import { registerConnectorHandlers } from '../../../src/host/ipc/connector.ipc';
import { installDomainRoutes } from '../../../src/host/ipc/domainRoutes/registry';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';

const keyOf = (id: number) => `${ACCOUNT}|${MAILBOX}|${id}`;
const advance = vi.advanceTimersByTimeAsync;

function db(): Database.Database {
  if (!state.db) throw new Error('Missing fixture database');
  return state.db;
}

function addUnread(id: number, when: number): void {
  const local = when - new Date(when).getTimezoneOffset() * 60_000;
  const arrived = new Date(local).toISOString().slice(0, 19);
  state.inbox.unshift({ id, row: `${id}|Subject ${id}|sender@example.com|${arrived}|false` });
}

function executions(jobId: string) {
  return db().prepare('SELECT id, job_id, status, trigger_json, result FROM cron_executions WHERE job_id = ?').all(jobId) as
    Array<{ id: string; job_id: string; status: string; trigger_json: string; result: string }>;
}

function watermark(jobId: string): unknown[] {
  return db().prepare('SELECT job_id, seen_keys FROM cron_mail_watermarks WHERE job_id = ?').all(jobId);
}

beforeEach(() => {
  // Load the real binding on the host OS before simulating macOS for Mail.
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW);
  state.inbox = [];
  state.scripts = [];
  state.opens = [];
  state.pollInfo = [];
  state.status = 0;
  state.deny = false;
  state.clickStarted = false;
  state.orchestrator.sendMessage.mockReset();
  state.orchestrator.getMessages.mockReturnValue([{ role: 'assistant', content: `<cron_summary>\n${REPLY}\n</cron_summary>` }]);
  resetMailConnectorReadiness();
  getConnectorRegistry().register(mailConnector);
  applySchema(db(), createLogger('CronMailAccessServiceTest'));
});

afterEach(async () => {
  try {
    await getCronService().shutdown();
  } finally {
    getConnectorRegistry().unregister('mail');
    resetMailConnectorReadiness();
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: platform });
    state.db?.close();
    state.db = null;
  }
});

async function startJob() {
  const service = getCronService();
  await service.initialize();
  return service.createJob({
    name: 'Summarize new Mail',
    scheduleType: 'event',
    schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: ACCOUNT, mailbox: MAILBOX, eventName: 'message' },
    action: { type: 'agent', agentType: 'default', prompt: 'When a new email arrives, write a two-line summary of it' },
    maxRunBudget: 0.5,
    enabled: true,
  });
}

async function expectFiveQuietCycles(jobId: string, issue: 'not-authorized' | 'authorization-pending') {
  const startScripts = state.scripts.length;
  const startOpens = state.opens.length;
  const startInfo = state.pollInfo.length;
  const issues: string[] = [];
  for (let cycle = 1; cycle <= 5; cycle++) {
    // The arrival is halfway into the interval between the first and second checks.
    if (cycle === 2) {
      await advance(POLL_MS / 2);
      addUnread(WAITING_ID, Date.now());
      await advance(POLL_MS / 2);
    } else {
      await advance(cycle === 1 ? FIRST_TICK : POLL_MS);
    }
    expect(state.scripts.length - startScripts, `${issue}: osascript calls in quiet window through cycle ${cycle}`).toBe(0);
    expect(state.opens.length - startOpens, `${issue}: /usr/bin/open calls through cycle ${cycle}`).toBe(0);
    const currentIssue = getCronService().getJob(jobId)?.mailSourceIssue;
    expect(currentIssue).toBe(issue);
    issues.push(String(currentIssue));
    expect(executions(jobId)).toEqual([]);
  }
  const skips = state.pollInfo.slice(startInfo)
    .filter((message) => message.includes('Mail poll skipped') && message.includes('no script was run'));
  expect(skips).toEqual(Array.from({ length: 5 }, () => `Mail poll skipped job=${jobId} cause=${issue}; no script was run`));
  process.stdout.write(`${skips.join('\n')}\n`);
  process.stdout.write(`[QUIET ${issue}] ${JSON.stringify({ issues, osascript: state.scripts.length - startScripts, open: state.opens.length - startOpens, executionRows: executions(jobId).length })}\n`);
}

async function expectOneCompletedRun(jobId: string, path: string) {
  expect(getCronService().getJob(jobId)?.mailSourceIssue).toBeUndefined();
  await advance(BATCH_MS);
  const rows = executions(jobId);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('completed');
  expect(JSON.parse(rows[0].trigger_json)).toMatchObject({ eventCount: 1, eventIds: [keyOf(WAITING_ID)] });
  expect(JSON.parse(rows[0].result)).toMatchObject({ digest: { summary: REPLY } });
  expect(state.orchestrator.sendMessage).toHaveBeenCalledTimes(1);
  expect(state.orchestrator.sendMessage.mock.calls[0][0]).toContain(BODY);
  process.stdout.write(`[COMPLETED ${path}] ${JSON.stringify(rows[0])}\n`);

  const listsBefore = state.scripts.filter((script) => script.includes('set scanLimit to ')).length;
  for (let cycle = 0; cycle < 3; cycle++) {
    await advance(POLL_MS);
    expect(executions(jobId)).toEqual(rows);
    expect(getCronService().getJob(jobId)?.mailSourceIssue).toBeUndefined();
  }
  const extraPolls = state.scripts.filter((script) => script.includes('set scanLimit to ')).length - listsBefore;
  expect(extraPolls).toBe(3);
  expect(state.orchestrator.sendMessage).toHaveBeenCalledTimes(1);
  process.stdout.write(`[FOLLOW-UP ${path}] polls=${extraPolls} executionRows=${executions(jobId).length}\n`);
}

async function clickAllowMail() {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  // Install the same connector-domain route table, without starting the unrelated status watcher.
  installDomainRoutes({ handle: (channel, handler) => { handlers.set(channel, handler); } },
    registerConnectorHandlers.routes, { getConfigService: () => null, broadcast: async () => undefined });
  const invoke = handlers.get(IPC_DOMAINS.CONNECTOR);
  if (!invoke) throw new Error('Connector domain was not registered');
  state.clickStarted = true;
  const response = await invoke({}, { action: 'probe', payload: { connectorId: 'mail' } });
  expect(response).toMatchObject({ success: true, data: [{ id: 'mail', readiness: 'ready' }] });
}

describe('background Mail permission through CronService', () => {
  it('denied: stays quiet after reinitializing and catches up exactly once after the override is removed', async () => {
    addUnread(1, NOW - 1_000);
    const { id } = await startJob();
    const service = getCronService();
    await advance(FIRST_TICK);
    const seeded = watermark(id);
    expect(seeded).toEqual([{ job_id: id, seen_keys: JSON.stringify([keyOf(1)]) }]);
    expect(state.scripts.length).toBeGreaterThan(0);
    expect(executions(id)).toEqual([]);
    process.stdout.write(`[GRANTED SEED] osascript=${state.scripts.length} watermark=${JSON.stringify(seeded)}\n`);

    await service.shutdown();
    state.deny = true;
    await service.initialize();
    await expectFiveQuietCycles(id, 'not-authorized');
    expect(watermark(id)).toEqual(seeded);

    await service.shutdown();
    state.deny = false;
    await service.initialize();
    await advance(FIRST_TICK);
    await expectOneCompletedRun(id, 'denied');
  });

  it('undecided: stays quiet until the connector probe, then catches up exactly once on the next poll', async () => {
    state.status = -1744;
    const { id } = await startJob();
    await expectFiveQuietCycles(id, 'authorization-pending');
    expect(watermark(id)).toEqual([]);
    expect(state.scripts).toEqual([]);

    await clickAllowMail();
    expect(state.scripts).toHaveLength(1);
    expect(state.scripts[0]).toContain('repeat with acc in every account');
    expect(state.status).toBe(0);
    expect(getCronService().getJob(id)?.mailSourceIssue).toBe('authorization-pending');
    expect(executions(id)).toEqual([]);
    const beforeGrantPoll = state.scripts.length;
    await advance(POLL_MS);
    expect(state.scripts.length).toBeGreaterThan(beforeGrantPoll);
    expect(getCronService().getJob(id)?.mailSourceIssue).toBeUndefined();
    process.stdout.write(`[GRANTED AFTER CLICK] probeScripts=${beforeGrantPoll} pollScripts=${state.scripts.length - beforeGrantPoll} issue=cleared\n`);
    await expectOneCompletedRun(id, 'undecided');
  });
});
