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
import { trackPendingSessionTitle } from '../../../src/host/session/pendingSessionTitle';
import { getTaskManager } from '../../../src/host/task/TaskManager';
import { createForegroundWake } from '../../../src/host/services/commandCenter/foregroundWake';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';
import { BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS } from '../../../src/shared/constants/sessionCommandCenter';
import { createLogger } from '../../../src/host/services/infra/logger';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';

const sessionManagerHarness = vi.hoisted(() => ({
  messages: [] as Array<{ sessionId: string; id: string; content: string; timestamp: number }>,
  storedMessages: new Map<string, unknown[]>(),
  getSession: vi.fn(),
  getMessages: vi.fn(async (sessionId: string) => sessionManagerHarness.storedMessages.get(sessionId) ?? []),
  addMessageToSession: vi.fn(),
  updateMessage: vi.fn(),
  updateSession: vi.fn(),
}));

const loggerHarness = vi.hoisted(() => ({
  entries: [] as Array<{ tag: string; level: string; message: unknown; meta?: unknown }>,
}));

const orchestration = vi.hoisted(() => ({
  send: vi.fn<(
    sessionId: string,
    onEvent: (event: AgentEvent) => Promise<void>,
    content: string,
    turn: { messages: Array<{ id: string; role: string; content: string; timestamp: number }> },
  ) => Promise<void>>(),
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

const ui = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui }),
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

    setWorkspaceScopeAuthority(): void {}

    isProcessing(): boolean { return false; }

    private readonly runMessages: Array<{ id: string; role: string; content: string; timestamp: number }> = [];

    getMessages() {
      return this.runMessages;
    }

    sendMessage(content: string) {
      return orchestration.send(this.sessionId, this.config.onEvent, content, { messages: this.runMessages });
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

const CHILD_PROMPT = 'Read the three text files and summarise them';

type ChildRun = { conclusion?: string; wake: 'report' | 'silent' | 'error' };

/** Real command center, TaskManager, wake and notification service; only the model turns are scripted. */
async function runCommandCenterChild(sessionId: string, run: ChildRun) {
  const session = {
    ...await sessionManagerHarness.getSession(sessionId),
    type: 'chat', modelConfig: { provider: 'openai', model: 'test' },
    createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0, todos: [],
  };
  const recordWakeFailureNote = vi.fn().mockResolvedValue(undefined);
  const wake = createForegroundWake({
    getTaskManager,
    loadSession: async () => session,
    hasQueuedUserInput: () => false,
    isVoiceSession: () => false,
    recordWakeFailureNote,
    recordWakeDeferredNote: vi.fn().mockResolvedValue(undefined),
    setTimeout,
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    logger: createLogger('ForegroundWake'),
  });
  const center = new SessionCommandCenter(getTaskManager(), { projectTerminalResult: async () => undefined, wakeForegroundBrain: wake });
  const seen = { atChildEnd: -1, atWakeStart: -1, turns: 0 };
  orchestration.send.mockImplementation(async (sid, onEvent, content, turn) => {
    seen.turns += 1;
    if (content === CHILD_PROMPT) {
      if (run.conclusion) {
        const message = { id: `child-report-${sid}`, role: 'assistant' as const, content: run.conclusion, timestamp: Date.now() };
        turn.messages.push(message);
        await onEvent({ type: 'message', data: message });
      }
      await onEvent({ type: 'task_complete', data: { turnId: `child-turn-${sid}`, duration: 2_000, toolsUsed: ['Read'] } });
      seen.atChildEnd = completionNotifications(sid).length;
      return;
    }
    seen.atWakeStart = completionNotifications(sid).length;
    vi.setSystemTime(Date.now() + 1_000);
    if (run.wake === 'error') throw new Error('model unavailable');
    if (run.wake === 'silent') {
      await onEvent({
        type: 'message',
        data: {
          id: `silent-${sid}`, role: 'assistant', content: '', isMeta: true, timestamp: Date.now(),
          toolCalls: [{ id: 'noop-call', name: WAKE_NOOP_TOOL_NAME, arguments: {} }],
        },
      });
      await onEvent({ type: 'turn_end', data: { turnId: `silent-turn-${sid}` } });
      return;
    }
    const timestamp = Date.now();
    await onEvent({
      type: 'message',
      data: { id: `wake-report-${sid}`, role: 'assistant', content: 'The files hold a shopping list, a meeting note and a travel plan.', timestamp },
    });
    vi.setSystemTime(timestamp + 1);
    await onEvent({ type: 'task_complete', data: { turnId: `wake-turn-${sid}`, duration: 1_000, toolsUsed: [] } });
  });
  try {
    const spawned = await center.spawn({
      sessionId,
      title: 'Read three text files',
      shortName: 'File summaries',
      laneKey: 'read',
      submissionKey: `submission-${sessionId}`,
      prompt: CHILD_PROMPT,
      workspaceScope: createWorkspaceScope('wake-project', [{
        sourceId: 'wake-source', path: process.cwd(), role: 'primary', access: 'read_write',
      }]),
      parentRunId: `parent-${sessionId}`,
    });
    if (spawned.outcome !== 'started') throw new Error(`unexpected spawn outcome ${spawned.outcome}`);
    const taskId = spawned.task.id;
    // Bounded wait for the chain to close; the assertions in each test decide what it produced.
    await vi.waitFor(() => expect(loggerHarness.entries.some((entry) => (
      entry.message === 'Background wake completion fallback banner' || entry.message === 'Background wake completion notice already sent'
    ) && (entry.meta as { taskId?: unknown } | undefined)?.taskId === taskId)).toBe(true)).catch(() => undefined);
    return { taskId, seen, recordWakeFailureNote };
  } finally {
    center.dispose();
  }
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
    ui.language = 'en';
    clockNow += 10_000;
    vi.useFakeTimers({ now: clockNow });
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    resetApplicationRunRegistryForTests();
    loggerHarness.entries.length = 0;
    orchestration.send.mockReset();
    wakeNoteHarness.recordWithRetry.mockReset();
    wakeNoteHarness.recordWithRetry.mockResolvedValue(undefined);
    sessionManagerHarness.messages.length = 0;
    sessionManagerHarness.storedMessages.clear();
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

  it.each(['before', 'after'])('holds both helpers while the manual parent stays immediate (%s helpers)', async (order) => {
    const sessionId = 'late-manual';
    const registry = getBackgroundSubagentRegistry();
    const agentId = registry.spawn(async () => completionOutput('risks'), {
      sessionId, displayName: 'Risks', title: 'Review the risks section',
    });
    await registry.await(agentId);
    notificationService.notifyTaskComplete({ sessionId: 'ordinary', sessionTitle: 'Daily', toolsUsed: [] });
    if (order === 'before') await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    await settleBackgroundOnTaskComplete(sessionId, 'progress', { subTaskName: 'Progress' });
    await settleBackgroundOnTaskComplete(sessionId, agentId, {});

    if (order === 'after') {
      expect(notificationService.getRecentNotifications()).toHaveLength(1);
      await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    }
    expect(loggerIncludes('Foreground completion notice processed', { sessionId, userInitiated: true })).toBe(true);
    const title = 'Task completed - Three text file summaries';
    expect(notificationService.getRecentNotifications().map(item => item.title)).toEqual([
      'Task completed - Daily', title,
    ]);
    expect(loggerIncludes('Foreground completion notice processed', { sessionId, subTask: true, userInitiated: false })).toBe(true);
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const notices = notificationService.getRecentNotifications();
    expect(notices).toHaveLength(3);
    expect(notices[2]).toMatchObject({
      type: 'digest', title: '2 more notifications',
      body: '2 notifications:\nTask completed - Three text…·Progress\nTask completed - Three text fil…·Risks',
    });
  });

  it('opens the window with a registry title and holds an unnamed child without changing its title', async () => {
    const sessionId = 'late-unnamed';
    const registry = getBackgroundSubagentRegistry();
    const agentId = registry.spawn(async () => completionOutput('plan'), { sessionId, title: 'Plan' });
    await registry.await(agentId);
    await settleBackgroundOnTaskComplete(sessionId, agentId, {});
    await settleBackgroundOnTaskComplete(sessionId, 'unnamed', {});
    const title = 'Task completed - Three text file summaries';
    expect(notificationService.getRecentNotifications().map(item => item.title)).toEqual([`${title}·Plan`]);
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().map(item => item.title)).toEqual([`${title}·Plan`, title]);
  });

  it('counts all held notifications and groups repeated helper titles', () => {
    ui.language = 'zh';
    for (const [index, subTaskName] of ['进展', '风险', '计划', '风险'].entries()) {
      notificationService.notifyTaskComplete({
        sessionId: `weekly-${index}`, sessionTitle: '周报', subTaskName, toolsUsed: [],
      });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const notices = notificationService.getRecentNotifications();
    expect(notices).toHaveLength(2);
    expect(notices[0].title).toBe('任务完成 - 周报·进展');
    expect(notices[1]).toMatchObject({
      type: 'digest', title: '另有 3 条通知',
      body: '共 3 条通知：\n任务完成 - 周报·风险 ×2\n任务完成 - 周报·计划',
      sessionIds: ['weekly-1', 'weekly-2', 'weekly-3'],
    });
    expect(loggerIncludes('Notification folded into digest', { count: 3 })).toBe(true);
  });

  it('budgets the report wake and counts six helpers under a long shared title', async () => {
    const sessionId = 'weekly-wake';
    const title = 'Weekly'.repeat(10);
    sessionManagerHarness.getSession.mockResolvedValue({ id: sessionId, title, origin: { kind: 'manual' }, messages: [] });
    mockSuccessfulWake('Weekly report ready.');
    await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    const registry = getBackgroundSubagentRegistry();
    const names = ['Progress', 'Risks', 'Plan', 'Events', 'Costs', 'Owners', 'Dates'];
    for (const displayName of names) {
      const agentId = registry.spawn(async () => completionOutput(displayName), {
        sessionId, title: 'Read the weekly report', displayName, completionKind: 'user_visible',
        onComplete: scheduleBackgroundSubagentIdleWake,
      });
      await registry.await(agentId);
      await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(notificationService.getRecentNotifications().map(item => item.title)).toEqual([
      `Task completed - ${title}`, `Task completed - ${title}·Progress`,
    ]);
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const digest = notificationService.getRecentNotifications().at(-1);
    expect(digest).toMatchObject({ type: 'digest', title: '6 more notifications', sessionIds: [sessionId] });
    expect(digest?.body.length).toBeLessThanOrEqual(320);
    const rows = digest?.body.split('\n') ?? [];
    expect(rows[0]).toBe('3 notifications (3 more not shown):');
    expect(rows.slice(1).map(row => row.split('·').at(-1))).toEqual(names.slice(1, 4));
    expect(loggerIncludes('Notification folded into digest', { count: 6 })).toBe(true);
  });

  it('keeps the short name within the immediate title limit', async () => {
    sessionManagerHarness.getSession.mockResolvedValue({ id: 'long', title: 'Weekly'.repeat(30), origin: { kind: 'manual' } });
    await settleBackgroundOnTaskComplete('long', 'helper', { subTaskName: 'Risks' });
    const [notice] = notificationService.getRecentNotifications();
    expect(notice.title.length).toBeLessThanOrEqual(120);
    expect(notice.title.endsWith('·Risks')).toBe(true);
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
    expect(loggerIncludes('Background wake completion notice already sent', { sessionId, reason: 'wake_no_report' })).toBe(true);
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId })).toBe(false);
  });

  it('still sends one banner when the wake start clears a background row whose notice was never sent', async () => {
    const sessionId = 'banner-abandoned-settlement-notice';
    const agentId = 'helper-abandoned-settlement-notice';
    const backgroundManager = getBackgroundTaskManager();
    expect(await backgroundManager.moveToBackground(sessionId)).toBe(true);
    let finishHelper: (result: SubagentResult) => void = () => undefined;
    getBackgroundSubagentRegistry().spawn(() => new Promise<SubagentResult>((resolve) => { finishHelper = resolve; }), {
      agentId,
      sessionId,
      role: 'coder',
      title: 'Read three text files',
      completionKind: 'user_visible',
      onComplete: scheduleBackgroundSubagentIdleWake,
    });
    let finishTitle: () => void = () => undefined;
    trackPendingSessionTitle(sessionId, new Promise<void>((resolve) => { finishTitle = resolve; }));
    await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    expect(backgroundManager.isInBackground(sessionId) && !backgroundManager.isTaskRunning(sessionId)).toBe(true);
    orchestration.send.mockImplementation(async (sid) => {
      const unregister = registerWakeRun(sid);
      unregister();
    });

    finishHelper(completionOutput(agentId));
    await getBackgroundSubagentRegistry().await(agentId);
    await vi.advanceTimersByTimeAsync(50);
    expect(orchestration.send).toHaveBeenCalledTimes(1);
    expect(backgroundManager.isInBackground(sessionId)).toBe(false);
    finishTitle();
    await vi.advanceTimersByTimeAsync(50);

    expect(completionNotifications(sessionId)).toHaveLength(1);
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId, reason: 'wake_no_report' })).toBe(true);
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

  it.each([
    { registration: 'spawn', reason: 'wake_no_report' },
    { registration: 'spawn', reason: 'wake_failed' },
    { registration: 'adopt', reason: 'wake_no_report' },
    { registration: 'adopt', reason: 'wake_failed' },
  ] as const)(
    'emits the fallback banner after an earlier parent notice when a $registration helper ends and wake stops with $reason',
    async ({ registration, reason }) => {
      const sessionId = `banner-after-parent-${registration}-${reason}`;
      const agentId = `helper-after-parent-${registration}-${reason}`;
      const registry = getBackgroundSubagentRegistry();
      let finishHelper: (result: SubagentResult) => void = () => undefined;
      const pending = new Promise<SubagentResult>((resolve) => { finishHelper = resolve; });
      const options = {
        agentId,
        sessionId,
        role: 'coder',
        title: 'Read three text files',
        completionKind: 'user_visible' as const,
        onComplete: scheduleBackgroundSubagentIdleWake,
      };
      if (registration === 'spawn') {
        registry.spawn(() => pending, options);
      } else {
        registry.adopt(pending, options);
      }

      await settleBackgroundOnTaskComplete(sessionId, sessionId, {
        summary: 'Parent turn finished while helper continues in background',
        duration: 1_000,
      });
      expect(completionNotifications(sessionId)).toHaveLength(1);

      vi.setSystemTime(Date.now() + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1);
      const afterDedupeWindow = Date.now();
      orchestration.send.mockImplementation(async (sid, onEvent) => {
        const unregister = registerWakeRun(sid);
        try {
          if (reason === 'wake_failed') {
            await onEvent({ type: 'error', data: { message: 'model unavailable' } });
          }
        } finally {
          unregister();
        }
      });

      await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);
      expect(completionNotifications(sessionId)).toHaveLength(1);
      expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: agentId })).toBe(true);

      finishHelper(completionOutput(agentId));
      await registry.await(agentId);
      const handle = registry.getStatus(agentId);
      expect(handle).toBeDefined();
      expect(handle).not.toHaveProperty('parentWakeOwnsNotice');
      expect(handle).not.toHaveProperty('parentWakeNoticeMark');
      await vi.advanceTimersByTimeAsync(50);

      const notifications = completionNotifications(sessionId);
      expect(notifications).toHaveLength(2);
      expect(notifications[1]).toMatchObject({
        title: 'Task completed - Three text file summaries',
        body: '',
        delivery: 'dry_run',
      });
      expect(notifications[1]?.createdAt).toBeGreaterThanOrEqual(afterDedupeWindow);
      expect(loggerIncludes('Background wake completion fallback banner', { sessionId, reason })).toBe(true);
    },
  );

  it.each(['spawn', 'adopt'] as const)(
    'captures the completion-time watermark in recordCompletion when a %s helper settles without a task_complete yield',
    async (registration) => {
      const sessionId = `banner-record-only-${registration}`;
      const agentId = `helper-record-only-${registration}`;
      const registry = getBackgroundSubagentRegistry();
      let finishHelper: (result: SubagentResult) => void = () => undefined;
      const pending = new Promise<SubagentResult>((resolve) => { finishHelper = resolve; });
      const options = {
        agentId,
        sessionId,
        role: 'coder',
        title: 'Read three text files',
        completionKind: 'user_visible' as const,
        onComplete: scheduleBackgroundSubagentIdleWake,
      };
      if (registration === 'spawn') {
        registry.spawn(() => pending, options);
      } else {
        registry.adopt(pending, options);
      }

      await settleBackgroundOnTaskComplete(sessionId, sessionId, { duration: 1_000 });
      expect(completionNotifications(sessionId)).toHaveLength(1);

      vi.setSystemTime(Date.now() + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1);
      orchestration.send.mockImplementation(async (sid) => {
        const unregister = registerWakeRun(sid);
        unregister();
      });

      finishHelper(completionOutput(agentId));
      await registry.await(agentId);
      await vi.advanceTimersByTimeAsync(50);

      expect(completionNotifications(sessionId)).toHaveLength(2);
      expect(loggerIncludes('Background wake completion fallback banner', {
        sessionId,
        reason: 'wake_no_report',
      })).toBe(true);
    },
  );

  it('defers an admitted command-center child whose terminal wake owns the report', async () => {
    const sessionId = 'banner-command-child';
    const agentId = 'helper-command-child';
    backgroundChildAdmitted({ id: agentId, sessionId });

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => false);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: agentId })).toBe(true);
  });

  async function testForegroundWake(sessionId: string, hasQueuedUserInput = () => false) {
    const session = {
      ...await sessionManagerHarness.getSession(sessionId),
      type: 'chat', modelConfig: { provider: 'openai', model: 'test' },
      createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0, todos: [],
    };
    return createForegroundWake({
      getTaskManager,
      loadSession: async () => session,
      hasQueuedUserInput,
      isVoiceSession: () => false,
      recordWakeFailureNote: vi.fn().mockResolvedValue(undefined),
      recordWakeDeferredNote: vi.fn().mockResolvedValue(undefined),
      setTimeout,
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      logger: createLogger('ForegroundWake'),
    });
  }

  it.each(['wake_noop', 'report', 'background wake_noop'] as const)('records exactly one command-center banner after %s', async (outcome) => {
    const sessionId = `banner-command-${outcome}`;
    const taskId = `helper-command-${outcome}`;
    const wake = await testForegroundWake(sessionId);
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
    expect(loggerIncludes('Background wake completion notice already sent', { sessionId, taskId })).toBe(outcome === 'report');
  });

  it('lets a background settlement notice that is still reading the title cover the wake', async () => {
    const sessionId = 'banner-command-title-wait';
    const taskId = 'helper-command-title-wait';
    const backgroundManager = getBackgroundTaskManager();
    expect(await backgroundManager.moveToBackground(sessionId)).toBe(true);
    let finishTitle: () => void = () => undefined;
    trackPendingSessionTitle(sessionId, new Promise<void>((resolve) => { finishTitle = resolve; }));
    await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    backgroundChildAdmitted({ id: taskId, sessionId, parentRunId: `parent-${sessionId}` });
    await settleBackgroundOnTaskComplete(sessionId, taskId, {}, () => false);
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: taskId })).toBe(true);
    orchestration.send.mockImplementation(async (_sid, onEvent) => {
      await onEvent({ type: 'turn_end', data: { turnId: 'silent-wake-turn' } });
    });
    const wake = await testForegroundWake(sessionId);

    const woke = wake({
      id: taskId, sessionId, title: 'Read three text files', shortName: 'File summaries',
      laneKey: 'read', submissionKey: taskId, prompt: 'Read three text files',
      workspaceScope: createWorkspaceScope('wake-project', [{
        sourceId: 'wake-source', path: process.cwd(), role: 'primary', access: 'read_write',
      }]),
      status: 'completed', attempt: 1, createdAt: Date.now(), updatedAt: Date.now(),
    }, 'completed');
    await vi.advanceTimersByTimeAsync(0);
    expect(orchestration.send).toHaveBeenCalledTimes(1);
    expect(completionNotifications(sessionId)).toHaveLength(0);
    vi.setSystemTime(Date.now() + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1);
    finishTitle();
    await woke;

    expect(completionNotifications(sessionId)).toHaveLength(1);
    expect(loggerIncludes('Background wake completion notice already sent', { sessionId, taskId, reason: 'wake_no_report' })).toBe(true);
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId })).toBe(false);
  });

  it('sends the fallback when a settled background row swallows the wake report notice', async () => {
    const sessionId = 'banner-command-terminal-row';
    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
    await settleBackgroundOnTaskComplete(sessionId, sessionId, {});
    expect(completionNotifications(sessionId)).toHaveLength(1);
    vi.setSystemTime(Date.now() + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS + 1);
    const childFinishedAt = Date.now();

    const { taskId, seen } = await runCommandCenterChild(sessionId, { conclusion: 'Three short notes.', wake: 'report' });

    expect(seen).toEqual({ atChildEnd: 1, atWakeStart: 1, turns: 2 });
    const afterChild = completionNotifications(sessionId).filter((notification) => notification.createdAt >= childFinishedAt);
    expect(afterChild).toHaveLength(1);
    const report = sessionManagerHarness.messages.find((message) => message.id === `wake-report-${sessionId}`);
    expect(afterChild[0]?.createdAt).toBeGreaterThan(Number(report?.timestamp));
    expect(loggerIncludes('Background wake completion fallback banner', {
      sessionId, taskId, reason: 'wake_reported',
    })).toBe(true);
  });

  it('hands a withheld banner to the newer wake that replaces its deferred wake', async () => {
    const sessionId = 'banner-command-superseded';
    const scope = createWorkspaceScope('wake-project', [{
      sourceId: 'wake-source', path: process.cwd(), role: 'primary', access: 'read_write',
    }]);
    const task = (id: string, status: 'completed' | 'failed') => ({
      id, sessionId, title: 'Read three text files', shortName: 'File summaries',
      laneKey: id, submissionKey: id, prompt: 'Read three text files', workspaceScope: scope,
      status, attempt: 1, createdAt: Date.now(), updatedAt: Date.now(),
    });
    backgroundChildAdmitted({ id: 'helper-first', sessionId, parentRunId: `parent-${sessionId}` });
    await settleBackgroundOnTaskComplete(sessionId, 'helper-first', {}, () => false);
    let queuedInput = true;
    orchestration.send.mockImplementation(async (_sid, onEvent) => {
      await onEvent({ type: 'turn_end', data: { turnId: 'silent-wake-turn' } });
    });
    const wake = await testForegroundWake(sessionId, () => queuedInput);

    await wake(task('helper-first', 'completed'), 'completed');
    await wake(task('helper-second', 'failed'), 'failed');
    expect(orchestration.send).not.toHaveBeenCalled();
    expect(completionNotifications(sessionId)).toHaveLength(0);
    queuedInput = false;
    await vi.advanceTimersByTimeAsync(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS + 50);

    expect(orchestration.send).toHaveBeenCalledTimes(1);
    expect(completionNotifications(sessionId)).toHaveLength(1);
    expect(loggerIncludes('Background wake completion fallback banner', {
      sessionId, taskId: 'helper-second', reason: 'wake_no_report',
    })).toBe(true);
  });

  it.each(['replacement', 'parallel'])('budgets both successful helpers once for %s wakes', async (mode) => {
    const sessionId = `${mode}-report`;
    const parentRunId = `wake-run-${sessionId}`;
    let queued = mode === 'replacement';
    const wake = await testForegroundWake(sessionId, () => queued);
    mockSuccessfulWake('The weekly report is ready.');
    notificationService.notifyTaskComplete({ sessionId: 'ordinary', sessionTitle: 'Daily', toolsUsed: [] });
    const source = { sourceId: 'wake-source', path: process.cwd(), role: 'primary', access: 'read_write' } as const;
    const workspaceScope = createWorkspaceScope('wake-project', [source]);
    const children = ['华东·风险', '华南·风险'].map(shortName => ({
      id: `review-${shortName}`, shortName, sessionId, parentRunId,
    }));
    if (!queued) await withBackgroundPrimaryRun(sessionId, parentRunId, async () => children.forEach(backgroundChildAdmitted));
    for (const child of children) {
      const { id, shortName } = child;
      if (queued) backgroundChildAdmitted(child);
      await settleBackgroundOnTaskComplete(sessionId, id, {}, () => false);
      expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: id })).toBe(true);
      backgroundChildSettled(child, 'completed');
      await wake({
        ...child, title: shortName, laneKey: id, submissionKey: id, prompt: 'Review weekly risks',
        workspaceScope, status: 'completed', attempt: 1, createdAt: Date.now(), updatedAt: Date.now(),
      }, 'completed');
    }
    if (queued) expect(orchestration.send).not.toHaveBeenCalled();
    queued = false;
    await vi.advanceTimersByTimeAsync(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS + 50);
    expect(orchestration.send).toHaveBeenCalledTimes(mode === 'replacement' ? 1 : 2);
    expect(notificationService.getRecentNotifications()).toHaveLength(1);
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const notices = notificationService.getRecentNotifications();
    expect(notices).toHaveLength(2);
    expect(notices[1]).toMatchObject({
      type: 'digest', title: '2 more notifications', sessionIds: [sessionId],
      body: '2 notifications:\nTask completed - Three text…·华东·风险\nTask completed - Three text…·华南·风险',
    });
    expect(loggerHarness.entries.filter(entry => entry.message === 'Notification held by budget')).toHaveLength(2);
    for (const subTaskId of ['review-华东·风险', 'review-华南·风险']) {
      expect(loggerIncludes('Foreground completion notice processed', {
        sessionId, subTaskId, subTask: true, userInitiated: false,
      })).toBe(true);
    }
  });

  it('keeps the helper completion silent while the primary run is active', async () => {
    const sessionId = 'banner-primary-active';
    const agentId = 'helper-primary-active';

    await settleBackgroundOnTaskComplete(sessionId, agentId, {}, () => true);

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('sub-task completion banner skipped: primary run active', { sessionId, eventKey: agentId })).toBe(true);
  });

  it('sends the delegated child banner only after the wake reports', async () => {
    const sessionId = 'banner-command-chain-report';
    const { taskId, seen } = await runCommandCenterChild(sessionId, { conclusion: 'Three short notes.', wake: 'report' });

    expect(seen).toEqual({ atChildEnd: 0, atWakeStart: 0, turns: 2 });
    const notifications = completionNotifications(sessionId);
    expect(notifications).toHaveLength(1);
    const report = sessionManagerHarness.messages.find((message) => message.id === `wake-report-${sessionId}`);
    expect(notifications[0]?.createdAt).toBeGreaterThan(Number(report?.timestamp));
    expect(notifications[0]?.body).toBe('');
    expect(loggerIncludes('sub-task completion banner deferred to parent wake', { sessionId, eventKey: taskId })).toBe(true);
    expect(loggerIncludes('Background wake completion notice already sent', { sessionId, taskId })).toBe(true);
  });

  it.each([
    { label: 'the wake stays silent', run: { conclusion: 'Three short notes.', wake: 'silent' }, reason: 'wake_no_report', turns: 2 },
    { label: 'the wake turn fails', run: { conclusion: 'Three short notes.', wake: 'error' }, reason: 'wake_failed', turns: 2 },
    { label: 'no wake follows a missing conclusion', run: { wake: 'report' }, reason: 'wake_skipped_stop_note_delivered', turns: 1 },
  ] satisfies Array<{ label: string; run: ChildRun; reason: string; turns: number }>)('sends one fallback for a delegated child when $label', async ({ label, run, reason, turns }) => {
    const sessionId = `banner-command-fallback-${label.replaceAll(' ', '-')}`;
    const { taskId, seen, recordWakeFailureNote } = await runCommandCenterChild(sessionId, run);

    expect(seen.atChildEnd).toBe(0);
    expect(seen.turns).toBe(turns);
    const notifications = completionNotifications(sessionId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ title: 'Task completed - Three text file summaries', body: '', delivery: 'dry_run' });
    expect(loggerIncludes('Background wake completion fallback banner', { sessionId, taskId, reason })).toBe(true);
    expect(recordWakeFailureNote).toHaveBeenCalledTimes(run.wake === 'error' ? 1 : 0);
  });

  it('skips top-level foreground completion banner while an admitted background task is still running', async () => {
    const sessionId = 'banner-active-background-child';
    backgroundChildAdmitted({ id: 'bg-garden', sessionId, parentRunId: 'parent-1' });
    try {
      // Foreground handoff turn finishes while bg-garden is still running
      await settleBackgroundOnTaskComplete(sessionId, sessionId, { duration: 1_000 });
      // An internal child subagent (not the admitted command-center task) also finishes while bg-garden is still running
      await settleBackgroundOnTaskComplete(sessionId, 'subagent-qinghe', { subTaskName: '青禾' }, () => false);

      expect(completionNotifications(sessionId)).toHaveLength(0);
    } finally {
      backgroundChildSettled({ id: 'bg-garden', sessionId, parentRunId: 'parent-1' }, 'completed');
    }
  });

  it('skips top-level foreground completion banner for a foreground delegate_task handoff turn', async () => {
    const sessionId = 'banner-foreground-delegate-handoff';
    sessionManagerHarness.storedMessages.set(sessionId, [
      { id: 'u1', role: 'user', content: '请完善 TextEdit 里的园艺文稿', timestamp: 1_000 },
      {
        id: 'a1',
        role: 'assistant',
        content: '我先把这项任务交给后台执行，完成后回到这里交付结果。',
        timestamp: 1_001,
        metadata: { backgroundTaskPreannounce: { text: '我先把这项任务交给后台执行，完成后回到这里交付结果。', toolCallId: 'del-1' } },
        toolCalls: [{ id: 'del-1', name: 'delegate_task', arguments: { short_name: '园艺录入' } }],
      },
      {
        id: 't1',
        role: 'tool',
        content: '',
        timestamp: 1_002,
        toolResults: [{
          toolCallId: 'del-1',
          success: true,
          output: '已交给后台任务「园艺录入」处理。',
          metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'bg-garden', shortName: '园艺录入', status: 'running' }] } },
        }],
      },
    ]);

    await settleBackgroundOnTaskComplete(sessionId, sessionId, { duration: 1_000 });

    expect(completionNotifications(sessionId)).toHaveLength(0);
    expect(loggerIncludes('Foreground completion notice skipped', { sessionId, reason: 'delegate-handoff' })).toBe(true);
  });
});
