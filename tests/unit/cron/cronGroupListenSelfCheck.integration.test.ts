import { EventEmitter } from 'node:events';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_EVENT_TRIGGER } from '../../../src/shared/constants/cronEventTrigger';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

vi.unmock('better-sqlite3');

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  source: null as EventEmitter | null,
  handlers: new Map<string, (event: unknown, request: IPCRequest) => Promise<IPCResponse>>(),
  orchestrator: {
    setExecutionTopology: vi.fn(),
    sendMessage: vi.fn(),
    getMessages: vi.fn(),
  },
}));

vi.mock('../../../src/host/platform', () => ({
  ipcHost: {
    handle: (channel: string, handler: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) =>
      state.handlers.set(channel, handler),
  },
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => state.source,
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { createLogger: () => logger, logger, default: logger };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'zh' } }),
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
// Script only the agent session and model turn. Cron still executes and settles the batch.
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (_definition: unknown, _action: unknown, executionId: string) => {
    const id = `session-${executionId}`;
    state.db!.prepare(`INSERT INTO sessions
      (id, title, model_provider, model_name, read_only, created_at, updated_at)
      VALUES (?, 'group listen self-check', 'scripted', 'scripted', 1, ?, ?)`)
      .run(id, Date.now(), Date.now());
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

import { getCronService } from '../../../src/host/cron/cronService';
import { sqliteCronEventDecisionStore } from '../../../src/host/cron/cronEventDecisionLedger';
import { registerCronHandlers } from '../../../src/host/ipc/cron.ipc';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';

const ACCOUNT_ID = 'feishu-test';
const CHAT_ID = 'group-self-check';
const MESSAGE_ID = 'message-self-check';
const BATCH_WINDOW_SEC = 1;
const CHECK_WINDOW_MS = CRON_EVENT_TRIGGER.GROUP_LISTEN_CHECK_MINUTES * 60_000;
const SELECT_DECISIONS = 'SELECT * FROM cron_event_decisions WHERE job_id = ?';
const SELECT_EXECUTIONS = 'SELECT * FROM cron_executions WHERE job_id = ?';

let jobId: string;

const call = (action: 'startGroupListenCheck' | 'getGroupListenCheck', payload: { jobId: string }) =>
  state.handlers.get(IPC_DOMAINS.CRON)!(null, { action, payload } as IPCRequest);

function checkResponse(status: 'waiting' | 'connected' | 'timed_out', startedAt: number) {
  return { success: true, data: { status, startedAt, deadlineAt: startedAt + CHECK_WINDOW_MS } };
}

async function startCheck() {
  const startedAt = Date.now();
  const response = await call('startGroupListenCheck', { jobId });
  expect(response).toEqual(checkResponse('waiting', startedAt));
  process.stdout.write(`[START CHECK] ${JSON.stringify(response)}\n`);
  return startedAt;
}

function emitListenMessage(overrides: Partial<ChannelMessage> = {}) {
  const message: ChannelMessage = {
    id: MESSAGE_ID,
    channelId: 'feishu',
    sender: { id: 'human-sender', name: 'Test member', isBot: false },
    context: { chatId: CHAT_ID, chatType: 'group' },
    content: 'Group listen test',
    mentions: [],
    timestamp: Date.now(),
    ingressAuth: 'guest',
    ...overrides,
  };
  expect(state.source!.emit('listen_message', ACCOUNT_ID, message)).toBe(true);
}

function verifyQueryControls(db: Database.Database) {
  // Probe the same queries and job binding, then roll back the fixtures so any
  // later rows must come from the production run.
  db.exec('SAVEPOINT query_controls');
  try {
    db.prepare(`INSERT INTO cron_executions (id, job_id, status, scheduled_at)
      VALUES (?, ?, 'completed', ?)`).run('query-control-run', jobId, Date.now());
    sqliteCronEventDecisionStore.record([{
      jobId, kind: 'event', eventId: 'query-control', decision: 'ignored', reason: 'Query control',
    }]);
    const executions = db.prepare(SELECT_EXECUTIONS).all(jobId);
    const decisions = db.prepare(SELECT_DECISIONS).all(jobId);
    expect(executions).toEqual([expect.objectContaining({ job_id: jobId, id: 'query-control-run' })]);
    expect(decisions).toEqual([expect.objectContaining({ job_id: jobId, event_id: 'query-control' })]);
    process.stdout.write(`[QUERY CONTROL] ${JSON.stringify({ executions, decisions })}\n`);
  } finally {
    db.exec('ROLLBACK TO query_controls; RELEASE query_controls');
  }
}

beforeEach(async () => {
  // CronEventTrigger captures Date.now at initialization.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  applySchema(state.db, createLogger('CronGroupListenSelfCheckTest'));
  state.source = Object.assign(new EventEmitter(), {
    getAccount: (id: string) => id === ACCOUNT_ID ? { type: 'feishu', name: 'Feishu test account' } : undefined,
    getActiveChannel: () => undefined,
  });
  state.orchestrator.getMessages.mockReturnValue([{
    role: 'assistant',
    content: `<cron_event_decision id="${MESSAGE_ID}" action="ignore">Test receipt recorded</cron_event_decision>`,
  }]);
  const service = getCronService();
  await service.initialize();
  const job = await service.createJob({
    name: 'Feishu group listen self-check',
    scheduleType: 'event',
    schedule: {
      type: 'event', source: 'channel', eventName: 'message',
      accountId: ACCOUNT_ID, chatId: CHAT_ID, batchWindowSec: BATCH_WINDOW_SEC,
    },
    action: { type: 'agent', agentType: 'default', prompt: 'Record the test receipt.' },
    maxRunBudget: 0.5,
    enabled: true,
  });
  jobId = job.id;
  registerCronHandlers();
});

afterEach(async () => {
  await getCronService().shutdown();
  vi.useRealTimers();
  state.handlers.clear();
  state.db?.close();
  state.db = null;
  state.source = null;
});

describe('Feishu group-listen self-check through cron IPC', () => {
  it('connects on a same-chat non-@ group message and settles exactly one decision', async () => {
    const db = state.db!;
    verifyQueryControls(db);
    const decisions = db.prepare(SELECT_DECISIONS);
    expect(decisions.all(jobId)).toEqual([]);

    const startedAt = await startCheck();
    await vi.advanceTimersByTimeAsync(1);
    emitListenMessage();
    const connected = await vi.waitFor(async () => {
      const response = await call('getGroupListenCheck', { jobId });
      expect(response).toEqual(checkResponse('connected', startedAt));
      return response;
    }, { timeout: BATCH_WINDOW_SEC * 1000 });
    expect(Date.now()).toBeLessThan(startedAt + CHECK_WINDOW_MS);
    process.stdout.write(`[CONNECTED] ${JSON.stringify({ now: Date.now(), response: connected })}\n`);

    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_SEC * 1000);
    await vi.waitFor(() => expect(decisions.all(jobId)).toHaveLength(1));
    const executions = db.prepare(SELECT_EXECUTIONS).all(jobId);
    expect(executions).toEqual([expect.objectContaining({ status: 'completed' })]);
    expect(state.orchestrator.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining(MESSAGE_ID), undefined, expect.any(Object), { memoryTainted: true },
    );
    const rows = decisions.all(jobId);
    expect(rows).toEqual([expect.objectContaining({
      job_id: jobId, event_id: MESSAGE_ID, kind: 'event', decision: 'ignored',
      reason: 'Test receipt recorded', run_id: (executions[0] as { id: string }).id,
    })]);
    process.stdout.write(`[SETTLED DECISIONS] ${JSON.stringify(rows)}\n`);
  });

  it('times out after the deadline with no message, execution or decision', async () => {
    const db = state.db!;
    verifyQueryControls(db);
    const startedAt = await startCheck();
    await vi.advanceTimersByTimeAsync(CHECK_WINDOW_MS - 1);
    expect(await call('getGroupListenCheck', { jobId })).toEqual(checkResponse('waiting', startedAt));
    await vi.advanceTimersByTimeAsync(2);
    const timedOut = await call('getGroupListenCheck', { jobId });
    expect(timedOut).toEqual(checkResponse('timed_out', startedAt));
    process.stdout.write(`[TIMED OUT] ${JSON.stringify({ now: Date.now(), response: timedOut })}\n`);

    const executions = db.prepare(SELECT_EXECUTIONS).all(jobId);
    const decisions = db.prepare(SELECT_DECISIONS).all(jobId);
    expect(executions).toEqual([]);
    expect(decisions).toEqual([]);
    process.stdout.write(`[TIMEOUT ROWS] ${JSON.stringify({ executions, decisions })}\n`);
  });

  it.each([
    ['a message from another chat', () => ({ context: { chatId: 'other-chat', chatType: 'group' } } as const)],
    ['a bot sender', () => ({ sender: { id: 'bot-sender', name: 'Test bot', isBot: true } })],
    ['a message older than the check', (startedAt: number) => ({ timestamp: startedAt - 1 })],
  ] as const)('stays waiting for %s', async (_name, overrides) => {
    const startedAt = await startCheck();
    emitListenMessage(overrides(startedAt));
    expect(await call('getGroupListenCheck', { jobId })).toEqual(checkResponse('waiting', startedAt));
  });
});
