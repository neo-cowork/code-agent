import { EventEmitter } from 'node:events';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_EVENT_TRIGGER } from '../../../src/shared/constants/cronEventTrigger';
import type { IPCRequest, IPCResponse } from '../../../src/shared/ipc';

vi.unmock('better-sqlite3');

interface FakeMail { id: number; subject: string; sender: string; receivedAtMs: number; read: boolean }

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  inbox: [] as FakeMail[],
  bodies: new Map<number, string>(),
  connectorCalls: [] as Array<{ action: string; args: Record<string, unknown> }>,
  orchestrator: {
    setExecutionTopology: vi.fn(),
    sendMessage: vi.fn(),
    getMessages: vi.fn(),
  },
}));

// Only the Mail connector itself is faked. createDefaultMailReader, CronMailPoller,
// CronEventTrigger and CronService are all production code.
vi.mock('../../../src/host/connectors/registry', () => ({
  getConnectorRegistry: () => ({
    get: (id: string) => id !== 'mail' ? undefined : {
      getCachedStatus: () => ({ readiness: 'ready' }),
      execute: async (action: string, args: Record<string, unknown>) => {
        state.connectorCalls.push({ action, args });
        if (action === 'list_messages') {
          return { data: state.inbox.slice(0, Number(args.limit)).map((mail) => ({ ...mail })) };
        }
        if (action === 'read_message') {
          return { data: { content: state.bodies.get(Number(args.message_id)) ?? '' } };
        }
        throw new Error(`unexpected mail action ${action}`);
      },
    },
  }),
}));
vi.mock('../../../src/host/platform', () => ({
  ipcHost: {
    handle: (_channel: string, _handler: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) => undefined,
  },
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => new EventEmitter(),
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
      VALUES (?, 'mail seed-only', 'scripted', 'scripted', 1, ?, ?)`)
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
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';

const ACCOUNT_ID = 'acct-test';
const MAILBOX = 'INBOX';
const POLL_INTERVAL_SEC = CRON_EVENT_TRIGGER.MIN_POLL_INTERVAL_SEC;
const BATCH_WINDOW_SEC = 5;
const OLD_COUNT = 3;
const TAG = CRON_EVENT_TRIGGER.UNTRUSTED_BLOCK_TAG;

const SELECT_WATERMARK = 'SELECT job_id, binding, seen_keys FROM cron_mail_watermarks WHERE job_id = ?';
const SELECT_EXECUTIONS = 'SELECT * FROM cron_executions WHERE job_id = ?';

let jobId: string;
const keyOf = (id: number) => `${ACCOUNT_ID}|${MAILBOX}|${id}`;
const mail = (id: number, subject: string): FakeMail => ({
  id, subject, sender: `sender${id}@example.com`, receivedAtMs: Date.now(), read: false,
});
const listCalls = () => state.connectorCalls.filter((call) => call.action === 'list_messages');

beforeEach(async () => {
  // Poller tick, batch flush and cron settlement all run on these timers.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  applySchema(state.db, createLogger('CronMailSeedOnlyTest'));
  state.connectorCalls = [];
  state.bodies.clear();
  state.inbox = Array.from({ length: OLD_COUNT }, (_unused, index) => mail(index + 1, `old subject ${index + 1}`));
  state.orchestrator.sendMessage.mockReset();
  state.orchestrator.getMessages.mockImplementation(() => {
    const prompt = String(state.orchestrator.sendMessage.mock.calls[0]?.[0] ?? '');
    const ids = [...prompt.matchAll(/id=(\S+)/g)].map((match) => match[1]);
    return [{
      role: 'assistant',
      content: ids.map((id) => `<cron_event_decision id="${id}" action="ignore">Test receipt recorded</cron_event_decision>`).join('\n'),
    }];
  });
  const service = getCronService();
  await service.initialize();
  const job = await service.createJob({
    name: 'mail seed-only',
    scheduleType: 'event',
    schedule: {
      type: 'event', source: 'connector', connector: 'mail', accountId: ACCOUNT_ID, mailbox: MAILBOX,
      eventName: 'message', pollIntervalSec: POLL_INTERVAL_SEC, batchWindowSec: BATCH_WINDOW_SEC,
      minRunIntervalSec: 30,
    },
    action: { type: 'agent', agentType: 'default', prompt: 'Record the test receipt.' },
    maxRunBudget: 0.5,
    enabled: true,
  });
  jobId = job.id;
});

afterEach(async () => {
  await getCronService().shutdown();
  vi.useRealTimers();
  state.db?.close();
  state.db = null;
});

describe('mail trigger seed-only first poll through CronService', () => {
  it('seeds N old unread mails with 0 runs, then one new mail yields exactly one run holding only that mail', async () => {
    const db = state.db!;
    state.bodies.set(OLD_COUNT + 1, 'new body text');

    // First poll: tick fires after MAIL_POLL_TICK_MS.
    await vi.advanceTimersByTimeAsync(CRON_EVENT_TRIGGER.MAIL_POLL_TICK_MS);
    await vi.waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(listCalls()[0].args).toEqual({ account: ACCOUNT_ID, mailbox: MAILBOX, limit: CRON_EVENT_TRIGGER.MAIL_POLL_LIST_LIMIT });
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_SEC * 1000 + 1);

    const watermark = db.prepare(SELECT_WATERMARK).all(jobId) as Array<{ seen_keys: string }>;
    const executionsAfterSeed = db.prepare(SELECT_EXECUTIONS).all(jobId);
    process.stdout.write(`[SEED WATERMARK] ${JSON.stringify(watermark)}\n`);
    process.stdout.write(`[SEED EXECUTIONS] ${JSON.stringify(executionsAfterSeed)} count=${executionsAfterSeed.length}\n`);
    expect(watermark).toHaveLength(1);
    expect(JSON.parse(watermark[0].seen_keys)).toEqual([keyOf(1), keyOf(2), keyOf(3)]);
    expect(executionsAfterSeed).toEqual([]);
    expect(state.orchestrator.sendMessage).not.toHaveBeenCalled();

    // One new unread mail, then the next poll + batch window.
    state.inbox = [mail(OLD_COUNT + 1, 'new subject 4'), ...state.inbox];
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_SEC * 1000 + CRON_EVENT_TRIGGER.MAIL_POLL_TICK_MS);
    await vi.waitFor(() => expect(listCalls()).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_SEC * 1000);
    await vi.waitFor(() => expect(state.orchestrator.sendMessage).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      const rows = db.prepare(SELECT_EXECUTIONS).all(jobId) as Array<{ status: string }>;
      expect(rows.map((row) => row.status)).toEqual(['completed']);
    });

    const executions = db.prepare(SELECT_EXECUTIONS).all(jobId);
    const prompt = String(state.orchestrator.sendMessage.mock.calls[0][0]);
    // The preamble also mentions the tag; the data block is the last opening tag.
    const blockStart = prompt.lastIndexOf(`<${TAG}>`);
    const block = prompt.slice(blockStart, prompt.indexOf(`</${TAG}>`) + TAG.length + 3);
    process.stdout.write(`[RUN EXECUTIONS] ${JSON.stringify(executions)} count=${executions.length}\n`);
    process.stdout.write(`[RUN EVENT BLOCK]\n${block}\n`);
    expect(executions).toHaveLength(1);
    expect(JSON.parse((executions[0] as { trigger_json: string }).trigger_json)).toMatchObject({
      eventCount: 1, eventIds: [keyOf(OLD_COUNT + 1)],
    });
    expect(blockStart).toBeGreaterThanOrEqual(0);
    expect(block).toContain(keyOf(OLD_COUNT + 1));
    expect(block).toContain('new subject 4');
    for (let id = 1; id <= OLD_COUNT; id += 1) {
      expect(prompt).not.toContain(`old subject ${id}`);
      expect(prompt).not.toContain(keyOf(id));
    }
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_SEC * 1000 * 2);
    expect(db.prepare(SELECT_EXECUTIONS).all(jobId)).toHaveLength(1);
  });
});
