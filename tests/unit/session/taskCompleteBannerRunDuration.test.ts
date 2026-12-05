import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../src/shared/contract';
import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import {
  getBackgroundTaskManager,
  resetBackgroundTaskManager,
} from '../../../src/host/session/backgroundTaskManager';
import { settleOrHoldBackgroundRun } from '../../../src/host/session/backgroundSettlementHold';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { settleBackgroundOnTaskComplete } from '../../../src/host/task/backgroundTaskTerminal';

const state = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: state.language } }) }),
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services', async () => ({
  notificationService: (await import('../../../src/host/services/infra/notificationService')).notificationService,
  getSessionManager: () => ({
    getSession: async (sessionId: string) => ({ id: sessionId, title: 'Weekly research' }),
    getSessionTitle: () => 'Weekly research',
  }),
}));
vi.mock('../../../src/host/services/roleAssets/wakeRunGuard', () => ({ isRoleWakeRunActive: () => false }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn() },
}));

const BACKGROUND_AT_MS = 60_000;
const FINAL_ITERATION_AT_MS = 70_000;
const COMPLETE_AT_MS = 73_000;
const toolNames = ['Bash', 'Write', 'Read', 'spawn_agent'];
const bareToolName = new RegExp(`\\b(?:${toolNames.join('|')})\\b`, 'i');
const pathToken = /(?:^|[\s"'`([])[/~]/;

function recordedBody(sessionId: string): string {
  const notification = notificationService.getRecentNotifications().at(-1);
  expect(notification).toMatchObject({ sessionId, type: 'task_complete', delivery: 'dry_run' });
  if (!notification) throw new Error('Expected a recorded completion banner');
  console.info(`Banner body (${state.language}):\n${notification.body}`);
  return notification.body;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  state.language = 'zh';
  resetBackgroundTaskManager();
  notificationService.clearRecentNotifications();
});

afterEach(() => {
  vi.restoreAllMocks();
  notificationService.clearRecentNotifications();
  resetBackgroundTaskManager();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('task-complete banner run duration', () => {
  it.each([
    { variant: 'A (background)', background: true, language: 'zh' },
    { variant: 'B (foreground)', background: false, language: 'zh' },
    { variant: 'A (background)', background: true, language: 'en' },
    { variant: 'B (foreground)', background: false, language: 'en' },
  ] as const)('$variant uses the panel clock in $language', async ({ background, language }) => {
    state.language = language;
    const sessionId = background ? 'background-run' : 'foreground-run';
    const runId = 'primary-run';
    const manager = getBackgroundTaskManager();
    const markCompleted = vi.spyOn(manager, 'markCompleted');
    const notifyTaskComplete = vi.spyOn(notificationService, 'notifyTaskComplete');
    const stats = new RunStatsState();
    const turn = new TurnState();
    const events: AgentEvent[] = [];
    const ctx = {
      stats,
      turn,
      onEvent: (event) => { events.push(event); },
    } satisfies Pick<RuntimeContext, 'stats' | 'turn' | 'onEvent'>;
    const finalizer = new RunFinalizer(ctx as RuntimeContext);

    const panelStartMs = Date.now();
    stats.beginRun();
    turn.markTurnStart();
    vi.setSystemTime(30_000);
    turn.markTurnStart();
    vi.setSystemTime(BACKGROUND_AT_MS);
    expect(manager.isInBackground(sessionId)).toBe(false);
    if (background) {
      expect(await manager.moveToBackground(sessionId)).toBe(true);
    }
    vi.setSystemTime(FINAL_ITERATION_AT_MS);
    turn.beginTurn('final-turn', 'final-iteration');
    turn.markTurnStart();
    toolNames.forEach((name) => turn.recordToolUse(name));

    vi.setSystemTime(COMPLETE_AT_MS);
    const panelDurationSeconds = (Date.now() - panelStartMs) / 1000;
    finalizer.emitTaskComplete();
    const event = events.at(-1);
    if (event?.type !== 'task_complete' || !event.data) {
      throw new Error('Expected a task_complete event from RunFinalizer');
    }
    expect(event.data.toolsUsed).toEqual(toolNames);
    await settleBackgroundOnTaskComplete(sessionId, sessionId, event.data, undefined, runId);

    if (background) {
      expect(markCompleted).toHaveBeenCalledExactlyOnceWith(sessionId, undefined, event.data.duration);
      expect(notifyTaskComplete).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId }), { force: true },
      );
    } else {
      expect(markCompleted).not.toHaveBeenCalled();
      expect(notifyTaskComplete).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId, toolsUsed: toolNames }),
      );
    }

    const body = recordedBody(sessionId);
    expect(body).not.toMatch(bareToolName);
    expect(body).not.toMatch(pathToken);
    console.info('Body assertions passed: no bare tool names and no / or ~ path tokens');

    // The recorded body collapses the duration's preceding newline into a space.
    const durationLine = language === 'zh'
      ? /(?:^|\s)耗时: (?:(\d+) 分 )?(\d+) 秒$/
      : /(?:^|\s)Duration: (?:(\d+) min )?(\d+) sec$/;
    const duration = durationLine.exec(body);
    if (!duration) throw new Error('Expected a duration line in the completion banner');
    const bannerDurationSeconds = Number(duration[1] ?? 0) * 60 + Number(duration[2]);
    const difference = Math.abs(bannerDurationSeconds - panelDurationSeconds);
    console.info(`Banner=${bannerDurationSeconds}s panel=${panelDurationSeconds}s absolute difference=${difference}s`);
    expect(difference).toBeLessThanOrEqual(2);
  });

  it('omits the duration when the web terminal path settles without completion data', async () => {
    const sessionId = 'web-background-run';
    const manager = getBackgroundTaskManager();
    vi.setSystemTime(BACKGROUND_AT_MS);
    expect(await manager.moveToBackground(sessionId)).toBe(true);
    vi.setSystemTime(COMPLETE_AT_MS);

    await settleOrHoldBackgroundRun(manager, sessionId, 'web-primary-run', { status: 'completed' });

    expect(recordedBody(sessionId)).not.toMatch(/(?:耗时|Duration):/);
  });
});
