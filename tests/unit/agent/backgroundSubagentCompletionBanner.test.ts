import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../src/shared/contract';
import { NOTIFICATION_BUDGET } from '../../../src/shared/constants';
import { scheduleBackgroundSubagentIdleWake } from '../../../src/host/agent/backgroundSubagentIdleWake';
import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import type { SubagentCompletionRecord } from '../../../src/host/agent/subagentCompletionNotification';
import type { SubagentResult } from '../../../src/host/agent/subagentExecutorTypes';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../src/host/app/applicationRunRegistry';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { settleBackgroundOnTaskComplete } from '../../../src/host/task/backgroundTaskTerminal';
import { backgroundChildAdmitted, backgroundChildSettled, settleOrHoldBackgroundRun, withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager, resetBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { getTaskManager } from '../../../src/host/task/TaskManager';
import { createForegroundWake } from '../../../src/host/services/commandCenter/foregroundWake';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';
import { createLogger } from '../../../src/host/services/infra/logger';

const sessionManagerHarness = vi.hoisted(() => ({
  messages: [] as Array<{ sessionId: string; id: string; content: string; timestamp: number }>,
  getSession: vi.fn(),
  addMessageToSession: vi.fn(),
  updateMessage: vi.fn(),
  updateSession: vi.fn(),
}));

const loggerHarness = vi.hoisted(() => ({
  entries: [] as Array<{ tag: string; level: string; message: unknown; meta?: unknown }>,
}));

const orchestration = vi.hoisted(() => ({
  send: vi.fn<(sessionId: string, onEvent: (event: AgentEvent) => Promise<void>, content: string) => Promise<void>>(),
}));

const wakeNoteHarness = vi.hoisted(() => ({
  recordWithRetry: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const make = (tag: string) => ({
    info: (message: unknown, meta?: unknown) => {
      loggerHarness.entries.push({ tag, level: 'info', message, meta });
    },
    warn: (message: unknown, meta?: unknown) => {
      loggerHarness.entries.push({ tag, level: 'warn', message, meta });
    },
    error: (message: unknown, meta?: unknown) => {
      loggerHarness.entries.push({ tag, level: 'error', message, meta });
    },
    debug: (message: unknown, meta?: unknown) => {
      loggerHarness.entries.push({ tag, level: 'debug', message, meta });
    },
  });
  return {
    createLogger: (tag: string) => make(tag),
    logger: make('root'),
  };
});

vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: 'en' } }),
  }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: false,
    getSession: () => null,
    updateSession: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services', async () => ({
  notificationService: (await import('../../../src/host/services/infra/notificationService')).notificationService,
  getSessionManager: () => sessionManagerHarness,
}));

vi.mock('../../../src/host/services/roleAssets/wakeRunGuard', () => ({
  isRoleWakeRunActive: () => false,
}));

vi.mock('../../../src/host/services/commandCenter/backgroundWakeNoteRetry', () => ({
  recordBackgroundWakeFailureNoteWithOwnerRetry: wakeNoteHarness.recordWithRetry,
}));

vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    private sessionId = '';

    constructor(private readonly config: { onEvent: (event: AgentEvent) => Promise<void> }) {}

    setSessionId(sessionId: string) {
      this.sessionId = sessionId;
    }

    setMessages(): void {}

    setWorkingDirectory(): void {}

    isProcessing(): boolean { return false; }

    sendMessage(content: string) {
      return orchestration.send(this.sessionId, this.config.onEvent, content);
    }
  },
}));

function completionOutput(agentId: string): SubagentResult {
  return {
    success: true,
    output: `${agentId} finished reading the files`,
    toolsUsed: ['Read'],
    iterations: 1,
  };
}

async function seedUserVisibleCompletion(agentId: string, sessionId: string): Promise<void> {
  const registry = getBackgroundSubagentRegistry();
  registry.spawn(async () => completionOutput(agentId), {
    agentId,
    sessionId,
    role: 'coder',
    title: 'Read three text files',
    completionKind: 'user_visible',
    onComplete: scheduleBackgroundSubagentIdleWake,
  });
  await registry.await(agentId);
}

function registerWakeRun(sessionId: string): () => void {
  const registry = getApplicationRunRegistry();
  const run = registry.start({
    sessionId,
    runId: `wake-run-${sessionId}`,
    workspace: process.cwd(),
  });
  return () => {
    registry.unregister(run.context.runId, run);
  };
}

function mockSuccessfulWake(report: string): void {
  orchestration.send.mockImplementation(async (sessionId, onEvent) => {
    const unregister = registerWakeRun(sessionId);
    try {
      const timestamp = Date.now();
      await onEvent({
        type: 'message',
        data: {
          id: `report-${sessionId}`,
          role: 'assistant',
          content: report,
          timestamp,
        },
      });
      vi.setSystemTime(timestamp + 1);
      await onEvent({
        type: 'task_complete',
        data: { turnId: `wake-turn-${sessionId}`, duration: 1_000, toolsUsed: [] },
      });
    } finally {
      unregister();
    }
  });
}

async function runDeferredSuccessScenario(label: string): Promise<void> {
  const sessionId = `banner-success-${label}`;
  const agentId = `helper-${label}`;
  mockSuccessfulWake('The three files contain a shopping list, a meeting note, and a travel plan.');
  await seedUserVisibleCompletion(agentId, sessionId);

  await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
  await vi.advanceTimersByTimeAsync(50);
}

function completionNotifications(sessionId: string) {
  return notificationService.getRecentNotifications()
    .filter((notification) => notification.type === 'task_complete' && notification.sessionId === sessionId);
}

function loggerIncludes(message: string, meta: Record<string, unknown>): boolean {
  return loggerHarness.entries.some((entry) => entry.message === message
    && Object.entries(meta).every(([key, value]) => (entry.meta as Record<string, unknown> | undefined)?.[key] === value));
}

describe('background subagent completion banner timing', () => {
  let clockNow = Date.UTC(2026, 0, 1);

  beforeEach(() => {
    clockNow += 10_000;
    vi.useFakeTimers({ now: clockNow });
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    resetApplicationRunRegistryForTests();
    loggerHarness.entries.length = 0;
    orchestration.send.mockReset();
    wakeNoteHarness.recordWithRetry.mockReset();
    wakeNoteHarness.recordWithRetry.mockResolvedValue(undefined);
    sessionManagerHarness.messages.length = 0;
    sessionManagerHarness.getSession.mockReset();
    sessionManagerHarness.addMessageToSession.mockReset();
    sessionManagerHarness.updateMessage.mockReset();
    sessionManagerHarness.updateSession.mockReset();
    sessionManagerHarness.getSession.mockImplementation(async (sessionId: string) => ({
      id: sessionId,
      title: 'Three text file summaries',
      origin: { kind: 'manual' },
      messages: [],
    }));
    sessionManagerHarness.addMessageToSession.mockImplementation(async (
      sessionId: string,
      message: { id?: unknown; content?: unknown; timestamp?: unknown },
    ) => {
      sessionManagerHarness.messages.push({
        sessionId,
        id: String(message.id),
        content: String(message.content),
        timestamp: Number(message.timestamp),
      });
    });
    notificationService.clearRecentNotifications();
    resetBackgroundTaskManager();
    getTaskManager().initialize({
      configService: {} as never,
      runRegistry: getApplicationRunRegistry(),
      onAgentEvent: vi.fn(),
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    notificationService.clearRecentNotifications();
    resetApplicationRunRegistryForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('defers the helper banner and records the wake completion after the wake report', async () => {
    await runDeferredSuccessScenario('ordering');

    const notifications = completionNotifications('banner-success-ordering');
    expect(notifications).toHaveLength(1);
    const report = sessionManagerHarness.messages.find((message) => message.sessionId === 'banner-success-ordering');
    expect(report).toBeDefined();
    expect(notifications[0]?.createdAt).toBeGreaterThan(Number(report?.timestamp));
    expect(notifications[0]?.delivery).toBe('dry_run');
  });

  it('does not drop the wake completion as a duplicate inside the five-second completion window', async () => {
    await runDeferredSuccessScenario('dedupe');

    expect(completionNotifications('banner-success-dedupe')).toHaveLength(1);
    expect(loggerHarness.entries.some((entry) => entry.message === 'Notification dropped'
      && (entry.meta as { reason?: unknown } | undefined)?.reason === 'completion-duplicate')).toBe(false);
  });

  it('omits the report-only wake runtime from the completion banner', async () => {
    await runDeferredSuccessScenario('duration');

    const notifications = completionNotifications('banner-success-duration');
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.body).toBe('');
  });

  it('keeps the duration on an ordinary primary completion banner', async () => {
    const sessionId = 'banner-primary-duration';

    await settleBackgroundOnTaskComplete(sessionId, sessionId, { duration: 1_000 });

    const notifications = completionNotifications(sessionId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.body).toBe('Duration: 1 sec');
  });

  it('emits exactly one fallback completion notice with wake_failed when the wake turn reports an error', async () => {
    const sessionId = 'banner-wake-failed';
    const agentId = 'helper-wake-failed';
    orchestration.send.mockImplementation(async (sid, onEvent) => {
      const unregister = registerWakeRun(sid);
      try {
        await onEvent({ type: 'error', data: { message: 'model unavailable' } });
      } finally {
        unregister();
      }
    });
    await seedUserVisibleCompletion(agentId, sessionId);

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
    await vi.advanceTimersByTimeAsync(50);

    expect(completionNotifications(sessionId)).toHaveLength(1);
    expect(completionNotifications(sessionId)[0]?.body).toBe('');
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId, reason: 'wake_failed' })).toBe(true);
    expect(wakeNoteHarness.recordWithRetry).toHaveBeenCalledWith(expect.objectContaining({
      sessionId,
      taskId: agentId,
      reason: 'wake_failed',
    }));
  });

  it('emits the fallback completion notice with wake_no_report when the wake turn has no assistant report', async () => {
    const sessionId = 'banner-no-report';
    const agentId = 'helper-no-report';
    orchestration.send.mockImplementation(async (sid) => {
      const unregister = registerWakeRun(sid);
      unregister();
    });
    await seedUserVisibleCompletion(agentId, sessionId);

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
    await vi.advanceTimersByTimeAsync(50);

    expect(completionNotifications(sessionId)).toHaveLength(1);
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId, reason: 'wake_no_report' })).toBe(true);
    expect(wakeNoteHarness.recordWithRetry).toHaveBeenCalledWith(expect.objectContaining({
      sessionId,
      taskId: agentId,
      reason: 'wake_failed',
    }));
  });

  it('leaves the spawn wake fallback to a settled background row', async () => {
    const sessionId = 'banner-spawn-background-owned';
    const agentId = 'helper-spawn-background-owned';
    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
    orchestration.send.mockResolvedValue(undefined);
    await seedUserVisibleCompletion(agentId, sessionId);
    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
    await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    const settlementNotices = completionNotifications(sessionId);
    expect(settlementNotices).toHaveLength(1);

    vi.setSystemTime(Date.now() + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1);
    await vi.advanceTimersByTimeAsync(50);

    expect(orchestration.send).toHaveBeenCalledTimes(1);
    expect(getBackgroundTaskManager().isInBackground(sessionId)).toBe(false);
    expect(completionNotifications(sessionId)).toEqual(settlementNotices);
    expect(loggerIncludes('Background wake completion fallback suppressed: background settlement owns notice', {
      sessionId, reason: 'wake_no_report',
    })).toBe(true);
  });

  it('stays silent when the drain is empty because another consumer already owns the report', async () => {
    const sessionId = 'banner-empty-wake';
    scheduleBackgroundSubagentIdleWake({
      agentId: 'helper-empty-wake',
      sessionId,
    } as SubagentCompletionRecord);

    await vi.advanceTimersByTimeAsync(50);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('Background subagent completion wake skipped: no unconsumed completion records', { sessionId })).toBe(true);
  });

  it('defers a registered background subagent even when its task_complete arrives before the completion record is queued', async () => {
    const sessionId = 'banner-registry-race';
    const agentId = 'helper-registry-race';
    getBackgroundSubagentRegistry().spawn(() => new Promise<SubagentResult>(() => {}), {
      agentId,
      sessionId,
      title: 'Read three text files',
      completionKind: 'user_visible',
      onComplete: scheduleBackgroundSubagentIdleWake,
    });

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: agentId })).toBe(true);
  });

  it('defers an admitted command-center child whose terminal wake owns the report', async () => {
    const sessionId = 'banner-command-child';
    const agentId = 'helper-command-child';
    backgroundChildAdmitted({ id: agentId, sessionId });

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: agentId })).toBe(true);
  });

  it.each(['wake_noop', 'report', 'background wake_noop'] as const)('records exactly one command-center banner after %s', async (outcome) => {
    const sessionId = `banner-command-${outcome}`;
    const taskId = `helper-command-${outcome}`;
    const session = {
      ...await sessionManagerHarness.getSession(sessionId),
      type: 'chat',
      modelConfig: { provider: 'openai', model: 'test' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messageCount: 0,
      todos: [],
    };
    const wake = createForegroundWake({
      getTaskManager,
      loadSession: async () => session,
      hasQueuedUserInput: () => false,
      isVoiceSession: () => false,
      recordWakeFailureNote: vi.fn(),
      recordWakeDeferredNote: vi.fn(),
      setTimeout,
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      logger: createLogger('ForegroundWake'),
    });
    const backgroundOwned = outcome === 'background wake_noop';
    const wakeFinishedAt = Date.now() + (backgroundOwned ? NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1 : 1);
    if (outcome !== 'report') {
      orchestration.send.mockImplementation(async (_sid, onEvent) => {
        await onEvent({
          type: 'message',
          data: {
            id: 'silent-wake-message', role: 'assistant', content: '', isMeta: true, timestamp: Date.now(),
            toolCalls: [{ id: 'noop-call', name: WAKE_NOOP_TOOL_NAME, arguments: {} }],
          },
        });
        expect(completionNotifications(sessionId)).toHaveLength(backgroundOwned ? 1 : 0);
        await vi.advanceTimersByTimeAsync(wakeFinishedAt - Date.now());
        await onEvent({ type: 'turn_end', data: { turnId: 'silent-wake-turn' } });
      });
    } else {
      mockSuccessfulWake('The shopping list, meeting notes, and travel plan are ready.');
    }
    const parentRunId = `parent-${sessionId}`;
    const child = { id: taskId, sessionId, parentRunId };
    const backgroundManager = getBackgroundTaskManager();
    if (backgroundOwned) {
      await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
        expect(await backgroundManager.moveToBackground(sessionId)).toBe(true);
        backgroundChildAdmitted(child);
        await settleOrHoldBackgroundRun(backgroundManager, sessionId, parentRunId, { status: 'completed' });
      });
      expect(loggerIncludes('BACKGROUND_SETTLEMENT_HELD', { sessionId, runId: parentRunId })).toBe(true);
    } else {
      backgroundChildAdmitted(child);
    }
    await settleBackgroundOnTaskComplete(sessionId, taskId, {}, () => false);
    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: taskId })).toBe(!backgroundOwned);
    expect(backgroundChildSettled(child)).toBe(backgroundOwned);
    await vi.advanceTimersByTimeAsync(0);
    const settlementNotice = completionNotifications(sessionId)[0];
    if (backgroundOwned) expect(settlementNotice?.createdAt).toBeLessThan(wakeFinishedAt - NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS);

    await wake({
      id: taskId, sessionId, title: 'Read three text files', shortName: 'File summaries',
      laneKey: 'read', submissionKey: taskId, prompt: 'Read three text files',
      workspaceScope: createWorkspaceScope('wake-project', [{
        sourceId: 'wake-source', path: process.cwd(), role: 'primary', access: 'read_write',
      }]),
      status: 'completed', attempt: 1, createdAt: Date.now(), updatedAt: Date.now(),
      parentRunId,
    }, 'completed');

    const notifications = completionNotifications(sessionId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ delivery: 'dry_run' });
    if (backgroundOwned) {
      expect(notifications[0]).toEqual(settlementNotice);
    } else {
      expect(notifications[0]?.body).toBe('');
      expect(notifications[0]?.createdAt).toBeGreaterThanOrEqual(wakeFinishedAt);
    }
    expect(loggerIncludes('Background wake completion fallback banner', {
      sessionId, taskId, reason: 'wake_no_report',
    })).toBe(outcome === 'wake_noop');
    expect(loggerIncludes('Background wake completion fallback suppressed: background settlement owns notice', {
      sessionId, taskId, reason: 'wake_no_report',
    })).toBe(backgroundOwned);
  });

  it('keeps the helper completion silent while the primary run is active', async () => {
    const sessionId = 'banner-primary-active';
    const agentId = 'helper-primary-active';

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => true);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner skipped: primary run active', { sessionId, eventKey: agentId })).toBe(true);
  });
});
