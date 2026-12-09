// Headless group-listen harness adapted from cronObserveModeFeishuListen.integration.test.ts.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type BetterSqlite3 from 'better-sqlite3';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  source: null as EventEmitter | null,
  orchestrator: null as unknown,
  automationEvent: vi.fn(async () => true),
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
    recordCreated: vi.fn(async () => undefined), recordEvent: state.automationEvent,
    getBySourceRef: () => null, upsert: vi.fn(),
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
    state.db!.prepare(`INSERT INTO sessions
      (id, title, model_provider, model_name, read_only, created_at, updated_at)
      VALUES (?, 'scripted listener', 'scripted', 'scripted', 1, ?, ?)`)
      .run(id, Date.now(), Date.now());
    return { id, workingDirectory: undefined };
  },
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => state.orchestrator,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

import * as agentAction from '../../../src/host/cron/cronAgentAction';
import { CronService } from '../../../src/host/cron/cronService';
import { createLogger } from '../../../src/host/services/infra/logger';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { localizeDecisionText } from '../../../src/shared/cronEventDecisionText';

const RULE = 'Act on messages that contain LISTENER-PING';
const CONTENT = 'LISTENER-PING group message';
const MESSAGE_ID = 'om_cron_fallback_0123456789abcdef';
const UNRELATED_ID = 'om_zzz_unrelated';
const SELECT_DECISIONS = 'SELECT event_id, decision, reason FROM cron_event_decisions WHERE job_id = ?';
const realExecuteAgent = agentAction.executeCronAgentAction;
const logger = createLogger('CronEventDecisionFallbackReasonsTest');

interface DecisionRow {
  event_id: string;
  decision: string;
  reason: string;
}

let service: CronService;
let executeAgent: MockInstance<typeof agentAction.executeCronAgentAction>;

beforeEach(async () => {
  resetPermissionModeManager();
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  applySchema(state.db, logger);
  state.source = Object.assign(new EventEmitter(), {
    getActiveChannel: () => undefined,
    getAccount: (id: string) => id === 'feishu-test' ? { name: 'Feishu A' } : undefined,
  });
  state.automationEvent.mockClear();
  executeAgent = vi.spyOn(agentAction, 'executeCronAgentAction');
  service = new CronService();
  await service.initialize();
});

afterEach(async () => {
  vi.useRealTimers();
  await service?.shutdown();
  vi.restoreAllMocks();
  resetPermissionModeManager();
  state.db?.close();
  state.db = null;
  state.source = null;
  state.orchestrator = null;
});

function decisionTag(id: string) {
  return `<cron_event_decision id="${id}" action="act">Message matched the rule</cron_event_decision>`;
}

async function runListener(label: string, assistantText: string, mode: 'observe' | 'auto' = 'observe') {
  const chatId = `oc_fallback_${label}`;
  const job = await service.createJob({
    name: `Group listener ${label}`, scheduleType: 'event',
    schedule: { type: 'event', source: 'channel', accountId: 'feishu-test', chatId, eventName: 'message', batchWindowSec: 1 },
    action: { type: 'agent', agentType: 'default', prompt: RULE },
    maxRunBudget: 0.5, enabled: true,
  });
  const configured = mode === 'auto' ? await service.setEventActionMode(job.id, mode) : job;
  expect(configured?.actionMode).toBe(mode);

  const messages: Array<{ role: string; content: string }> = [];
  const sendMessage = vi.fn(async (prompt: string) => {
    expect(prompt).toContain(RULE);
    expect(prompt).toContain(CONTENT);
    expect(prompt).toContain(MESSAGE_ID);
    messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: assistantText });
  });
  state.orchestrator = {
    setExecutionTopology: (topology: string) => expect(topology).toBe('async_agent'),
    getMessages: () => messages,
    sendMessage,
  };
  const handlers = state.source!.listeners('listen_message');
  expect(handlers.map((handler) => handler.name)).toEqual(['handleChannelListenMessage']);
  const message: ChannelMessage = {
    id: MESSAGE_ID, channelId: 'feishu', sender: { id: 'sender-test', name: 'Test member' },
    context: { chatId, chatType: 'group' },
    content: CONTENT, timestamp: Date.now(), ingressAuth: 'guest',
  };
  executeAgent.mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    expect(state.source!.emit('listen_message', 'feishu-test', message)).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
  } finally {
    vi.useRealTimers();
  }

  const select = state.db!.prepare<[string], DecisionRow>(SELECT_DECISIONS);
  await vi.waitFor(() => expect(select.get(job.id)).toBeDefined());
  const rows = select.all(job.id);
  expect(rows).toEqual([{ event_id: MESSAGE_ID, decision: expect.any(String), reason: expect.any(String) }]);
  const executions = service.getJobExecutions(job.id);
  expect(executions).toEqual([expect.objectContaining({
    status: 'completed', trigger: expect.objectContaining({ listen: true, eventIds: [MESSAGE_ID], eventCount: 1 }),
  })]);
  expect(executeAgent).toHaveBeenCalledExactlyOnceWith(
    expect.any(Object), expect.objectContaining({ id: job.id }), job.action,
    executions[0].id, expect.stringContaining(MESSAGE_ID), undefined, executions[0].trigger,
  );
  expect(sendMessage).toHaveBeenCalledOnce();

  process.stdout.write(`[PATH] ${label} listen_message -> ${handlers[0].name} -> CronService event host executeEventJob (executeJob) -> executeCronAgentAction -> SQLite message=${MESSAGE_ID} mode=${mode}\n`);
  process.stdout.write(`[SQL ${label}] ${SELECT_DECISIONS} ${JSON.stringify(rows)}\n`);
  return { row: rows[0], result: executions[0].result };
}

describe('group-listen event decision fallback reasons', () => {
  it('stores and localizes three distinct observe-mode fallbacks', async () => {
    const missingReason = await runListener('a-observe', 'This message needs no action.');
    expect(missingReason.result).toEqual(expect.any(Object));
    expect(missingReason.result).not.toHaveProperty('eventDecisions');

    const mismatch = await runListener('b-observe', decisionTag(UNRELATED_ID));
    expect(mismatch.result).toHaveProperty('eventDecisions', [expect.objectContaining({ eventId: UNRELATED_ID, action: 'act' })]);

    // Let the real action finish and corrupt only its returned decision field.
    executeAgent.mockImplementationOnce(async (...args) => ({
      ...(await realExecuteAgent(...args) as object),
      eventDecisions: 'garbled',
    }));
    const missingDecisions = await runListener('c-observe', 'The action finished.');
    expect(missingDecisions.result).toHaveProperty('eventDecisions', 'garbled');

    const cases = [
      { row: missingReason.row, stored: 'no per-event reason stated', zh: '模型没有说明每个事件的原因' },
      { row: mismatch.row, stored: 'stated ids: om_zzz_unrelated', zh: '模型给出的事件编号与这个事件不匹配' },
      { row: missingDecisions.row, stored: 'run result carried no eventDecisions field', zh: '运行结果里没有逐事件判断' },
    ];
    const localizedReasons = cases.map(({ row }) => localizeDecisionText(row.reason, 'zh'));
    process.stdout.write(`[ZH observe] ${JSON.stringify(localizedReasons)}\n`);
    cases.forEach(({ row, stored, zh }, index) => {
      expect(row.decision).toBe('ignored');
      expect(row.reason).toContain('no outbound action attempted');
      expect.soft(row.reason).toContain(stored);
      expect.soft(localizedReasons[index]).toContain(zh);
      expect(localizedReasons[index]).not.toContain(MESSAGE_ID);
      expect(localizedReasons[index]).not.toContain(UNRELATED_ID);
    });
    expect.soft(new Set(cases.map(({ row }) => row.reason)).size).toBe(3);
    expect.soft(new Set(localizedReasons).size).toBe(3);
  });

  it('reports an unmatched tag as acted in auto mode', async () => {
    const { row } = await runListener('b-auto', decisionTag(UNRELATED_ID), 'auto');
    expect(row.decision).toBe('acted');
    expect(row.reason).toContain('run completed and reported');
    expect(row.reason).toContain('stated ids: om_zzz_unrelated');
  });

  it('matches a tag with an extra trailing character in observe mode', async () => {
    const { row } = await runListener('prefix-control', decisionTag(`${MESSAGE_ID}x`));
    expect(row.decision).toBe('would_act');
    expect(row.reason).toContain('Message matched the rule');
  });
});
