// N-FIX-CRON-START-ORCHESTRATOR-NOT-READY：启动期补跑的 cron agent 运行先等运行时就绪，再建会话。
// 真 TaskManager 单例 + 真 executeCronAgentAction；只有会话创建与 orchestrator 被脚本化。
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import { CRON_GUARDRAILS } from '../../../src/shared/constants';
import { classifyCronFailure } from '../../../src/shared/utils/cronFailureClassification';
import {
  CRON_RUNTIME_NOT_READY_MESSAGE_EN,
  isCronRuntimeNotReadyError,
} from '../../../src/shared/utils/cronRuntimeNotReady';

const state = vi.hoisted(() => ({
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: state.createSession,
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({ buildCronAgentRunOptions: async () => ({}) }));
vi.mock('../../../src/host/cron/cronConnectorLost', () => ({
  precheckLostCliConnectors: () => [],
  recordCronConnectorLost: async () => undefined,
  scanLostMcpConnectors: () => [],
  refreshLostCoreCliConnectors: async () => ({ kind: 'none' }),
}));

import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';

const action: AgentAction = { type: 'agent', agentType: 'default', prompt: 'summarize notes.txt' };
const definition: CronJobDefinition = {
  id: 'job-runtime-ready',
  runsOn: 'local',
  name: 'Notes summary',
  scheduleType: 'every',
  schedule: { type: 'every', interval: 1, unit: 'minutes' },
  action,
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};
const host = {
  loadJob: () => definition,
  updateJob: vi.fn(async () => undefined),
  deliverCronResult: vi.fn(async () => undefined),
  recordSessionId: vi.fn(async () => undefined),
};

function initializeRuntime() {
  getTaskManager().initialize({
    configService: {} as never,
    onAgentEvent: () => undefined,
  });
}

// 预热 executeCronAgentAction 里的动态 import('../task')：之后它只走微任务，假时钟下的「未建会话」断言才真有区分力。
beforeAll(async () => {
  await import('../../../src/host/task');
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetTaskManager();
  initTaskManager();
  state.createSession.mockResolvedValue({ id: 'cron-session-1', workingDirectory: undefined });
  state.sendMessage.mockResolvedValue(undefined);
  vi.spyOn(getTaskManager(), 'getOrCreateCurrentOrchestrator').mockReturnValue({
    setExecutionTopology: vi.fn(),
    sendMessage: state.sendMessage,
    cancel: state.cancel,
    getMessages: () => [{ id: 'a1', role: 'assistant', content: 'done', timestamp: 2 }],
  } as never);
});

afterEach(() => {
  resetTaskManager();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('executeCronAgentAction 等待运行时就绪', () => {
  it('(a) 未就绪时不建会话，50ms 后 initialize() 才开跑并完成', async () => {
    const run = executeCronAgentAction(host, definition, action, 'exec-1');
    await vi.advanceTimersByTimeAsync(49);
    expect(state.createSession).not.toHaveBeenCalled();
    initializeRuntime();
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(state.createSession).toHaveBeenCalledTimes(1);
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('(b) 一直不就绪：到上限抛固定句、归新分类、不留孤儿会话', async () => {
    const run = executeCronAgentAction(host, definition, action, 'exec-2');
    const settled = run.then(() => null, (error: Error) => error);
    await vi.advanceTimersByTimeAsync(CRON_GUARDRAILS.RUNTIME_READY_WAIT_MS);
    const error = await settled;
    expect(error?.message).toBe(CRON_RUNTIME_NOT_READY_MESSAGE_EN);
    expect(isCronRuntimeNotReadyError(error!.message)).toBe(true);
    expect(classifyCronFailure(error!.message).kind).toBe('runtime_starting');
    expect(error!.message).not.toMatch(/orchestrator|TaskManager/i);
    expect(state.createSession).not.toHaveBeenCalled();
    expect(host.recordSessionId).not.toHaveBeenCalled();
  });

  it('(c) 已就绪：不加等待，同一轮微任务内就建会话', async () => {
    initializeRuntime();
    const run = executeCronAgentAction(host, definition, action, 'exec-3');
    await vi.advanceTimersByTimeAsync(0);
    expect(state.createSession).toHaveBeenCalledTimes(1);
    await run;
  });
});

describe('scheduled runs in TaskManager', () => {
  it.each(['success', 'failure'])('releases the published running state after %s without persisting it', async (outcome) => {
    initializeRuntime();
    const tm = getTaskManager();
    const previousStats = tm.getStats();
    const previousStates = tm.getAllStates();
    const changes = vi.fn();
    tm.on('state_change', changes);
    const db = getDatabase();
    vi.spyOn(db, 'isReady', 'get').mockReturnValue(true);
    const updateSession = vi.spyOn(db, 'updateSession').mockImplementation(() => undefined);
    const cleanup = tm.cleanup.bind(tm);
    const beforeCleanup = vi.fn();
    vi.spyOn(tm, 'cleanup').mockImplementation((sessionId) => {
      beforeCleanup(tm.getAllStates(), updateSession.mock.calls.length);
      cleanup(sessionId);
    });
    const send = Promise.withResolvers<void>();
    state.sendMessage.mockReturnValue(send.promise);

    const run = executeCronAgentAction(host, definition, action, 'exec-tracked');
    const error = new Error('scripted send failure');
    const settled = outcome === 'failure' ? expect(run).rejects.toThrow(error.message) : expect(run).resolves.toBeDefined();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(state.sendMessage).toHaveBeenCalledOnce();
      expect(tm.getStats()).toEqual({ ...previousStats, running: previousStats.running + 1 });
      const runningState = { status: 'running', startTime: Date.now() };
      expect(tm.getAllStates().get('cron-session-1')).toEqual(runningState);
      expect(tm.getSessionState('cron-session-1')).toEqual(runningState);
      expect(changes).toHaveBeenNthCalledWith(1, {
        type: 'state_change', sessionId: 'cron-session-1', data: runningState,
      });
    } finally {
      if (outcome === 'failure') send.reject(error);
      else send.resolve();
      await settled;
    }

    expect(tm.getStats()).toEqual(previousStats);
    // Existing cron cleanup records idle after the tracker has released its state.
    expect(beforeCleanup).toHaveBeenCalledExactlyOnceWith(previousStates, 0);
    expect(tm.getAllStates()).toEqual(new Map([...previousStates, ['cron-session-1', { status: 'idle' }]]));
    expect(tm.getSessionState('cron-session-1')).toEqual({ status: 'idle' });
    expect(changes).toHaveBeenNthCalledWith(2, {
      type: 'state_change', sessionId: 'cron-session-1', data: { status: 'idle' },
    });
    expect(changes).toHaveBeenCalledTimes(3);
    expect(updateSession).toHaveBeenCalledTimes(1);
  });

  it('keeps chat Stop routed to the scheduled run orchestrator', async () => {
    initializeRuntime();
    const tm = getTaskManager();
    const app = new AgentAppServiceImpl(getTaskManager, () => null, () => null, vi.fn());
    const send = Promise.withResolvers<void>();
    state.sendMessage.mockReturnValue(send.promise);
    state.cancel.mockImplementationOnce(async () => send.resolve());

    const sessionId = 'cron-session-1';
    const run = executeCronAgentAction(host, definition, action, 'exec-stop');
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(tm.getSessionState(sessionId).status).toBe('running');
      await app.cancel(sessionId);
      expect(state.cancel).toHaveBeenCalledExactlyOnceWith('user');
    } finally {
      send.resolve();
      await run;
    }
    expect(tm.getStats().running).toBe(0);
  });
});
