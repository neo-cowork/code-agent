// @vitest-environment jsdom
// ============================================================================
// 侧栏逐行终态的数据源（PR#4613 返修 r3）：
// - loadSessionExecutions 把 host 按会话查到的执行记录写进 executionsBySessionId（查过没有记 null）；
//   会话先落定、执行行稍后才收尾：查到 running/pending 就隔 SETTLE_RECHECK_INTERVAL 补查，次数有上限。
// - useSidebarCronRunOutcomes 只为结束了的定时运行会话发请求，同一会话状态和更新时间不变不重复查。
// ============================================================================
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import ipcService from '../../../src/renderer/services/ipcService';
import { CRON_RUN_OUTCOME_TIMEOUTS } from '../../../src/shared/constants';
import type { CronJobExecution } from '../../../src/shared/contract';

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    getExecutionsForSessions: vi.fn(),
  },
}));

import { cronClient } from '../../../src/renderer/services/cronClient';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useSidebarCronRunOutcomes } from '../../../src/renderer/components/features/sidebar/useSidebarCronRunOutcomes';

function execution(id: string, sessionId: string | undefined, status: CronJobExecution['status']): CronJobExecution {
  return { id, jobId: 'job-1', sessionId, status, scheduledAt: 1, startedAt: 1, retryAttempt: 0 };
}

function runSession(id: string, status: SessionWithMeta['status'], updatedAt = 10): SessionWithMeta {
  return {
    id,
    title: '[Schedule] 周会行动项',
    type: 'schedule',
    status,
    createdAt: 1,
    updatedAt,
    messageCount: 2,
    turnCount: 1,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    origin: { kind: 'cron', id: 'job-1' },
  } as SessionWithMeta;
}

const lookup = vi.mocked(cronClient.getExecutionsForSessions);

beforeEach(() => {
  vi.useFakeTimers();
  lookup.mockReset();
  useCronStore.setState(useCronStore.getInitialState());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('cronStore.loadSessionExecutions', () => {
  it('stores each session its own record, marks missing ones null, and rechecks a run that has not settled yet', async () => {
    lookup
      .mockResolvedValueOnce({
        'run-settling': execution('exec-settling', undefined, 'running'),
        'run-done': execution('exec-done', 'run-done', 'completed'),
      })
      .mockResolvedValueOnce({ 'run-settling': execution('exec-settling', 'run-settling', 'completed') });

    await useCronStore.getState().loadSessionExecutions(['run-settling', 'run-done', 'run-none', 'run-done']);

    expect(lookup).toHaveBeenNthCalledWith(1, ['run-settling', 'run-done', 'run-none']);
    expect(useCronStore.getState().executionsBySessionId).toEqual({
      'run-settling': execution('exec-settling', undefined, 'running'),
      'run-done': execution('exec-done', 'run-done', 'completed'),
      'run-none': null,
    });

    await vi.advanceTimersByTimeAsync(CRON_RUN_OUTCOME_TIMEOUTS.SETTLE_RECHECK_INTERVAL);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenNthCalledWith(2, ['run-settling']);
    expect(useCronStore.getState().executionsBySessionId['run-settling']?.status).toBe('completed');
    expect(useCronStore.getState().executionsBySessionId['run-done']?.status).toBe('completed');

    await vi.advanceTimersByTimeAsync(CRON_RUN_OUTCOME_TIMEOUTS.SETTLE_RECHECK_INTERVAL * 3);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('stops rechecking after the limit when the run never settles', async () => {
    lookup.mockResolvedValue({ 'run-stuck': execution('exec-stuck', undefined, 'running') });

    await useCronStore.getState().loadSessionExecutions(['run-stuck']);
    await vi.advanceTimersByTimeAsync(
      CRON_RUN_OUTCOME_TIMEOUTS.SETTLE_RECHECK_INTERVAL * (CRON_RUN_OUTCOME_TIMEOUTS.SETTLE_RECHECK_LIMIT + 3),
    );

    expect(lookup).toHaveBeenCalledTimes(1 + CRON_RUN_OUTCOME_TIMEOUTS.SETTLE_RECHECK_LIMIT);
  });

  it('keeps the previous records when the host lookup fails', async () => {
    useCronStore.setState({ executionsBySessionId: { 'run-done': execution('exec-done', 'run-done', 'completed') } });
    lookup.mockRejectedValueOnce(new Error('cron:getExecutionsForSessions failed'));

    await expect(useCronStore.getState().loadSessionExecutions(['run-done', 'run-other'])).resolves.toBeUndefined();

    expect(useCronStore.getState().executionsBySessionId).toEqual({
      'run-done': execution('exec-done', 'run-done', 'completed'),
    });
  });
});

describe('useSidebarCronRunOutcomes', () => {
  it('asks only for finished scheduled runs and repeats a session only after its status or update time changes', async () => {
    lookup.mockResolvedValue({});
    const manual = { ...runSession('chat-done', 'completed'), type: 'chat', origin: { kind: 'manual' } } as SessionWithMeta;
    const initial = [
      runSession('run-done', 'completed'),
      runSession('run-live', 'running'),
      runSession('run-failed', 'error'),
      runSession('run-unknown', undefined),
      manual,
    ];
    const { rerender } = renderHook(({ sessions }) => useSidebarCronRunOutcomes(sessions, []), {
      initialProps: { sessions: initial },
    });
    await vi.runOnlyPendingTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenLastCalledWith(['run-done', 'run-unknown']);

    // 同样的会话换了个数组引用：不重复查。
    rerender({ sessions: [...initial] });
    await vi.runOnlyPendingTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(1);

    // 运行中的那次落定了：只查它。
    rerender({ sessions: initial.map((session) => (session.id === 'run-live' ? runSession('run-live', 'completed', 20) : session)) });
    await vi.runOnlyPendingTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenLastCalledWith(['run-live']);

    // 离开列表（删除 / 归档）后不再占着键：同一会话再出现时重新查一次。
    rerender({ sessions: [] });
    await vi.runOnlyPendingTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(2);
    rerender({ sessions: [runSession('run-done', 'completed')] });
    await vi.runOnlyPendingTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup).toHaveBeenLastCalledWith(['run-done']);
  });
});

it('refreshes a matching remote run once and ignores unrelated or removed sessions', async () => {
  const unsubscribe = vi.fn();
  const on = vi.spyOn(ipcService, 'on').mockReturnValue(unsubscribe);
  const remote = runSession('remote', 'completed');
  const local = [runSession('live', 'running'), { ...remote, id: 'manual', type: 'chat' as const, origin: undefined }];
  lookup.mockResolvedValue({});
  const { unmount } = renderHook(() => useSidebarCronRunOutcomes(local, [remote]));
  const [channel, notify] = on.mock.calls[0];
  expect(channel).toBe(IPC_CHANNELS.CRON_EXECUTION_SETTLED);
  const emit = notify as (event: { sessionId: string; executionId: string; status: 'failed' }) => void;
  lookup.mockResolvedValue({ remote: execution('exec', 'remote', 'failed') });
  for (const sessionId of ['manual', 'live', 'removed', 'remote']) {
    emit({ sessionId, executionId: 'exec', status: 'failed' });
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenLastCalledWith(['remote']);
  expect(useCronStore.getState().executionsBySessionId.remote?.status).toBe('failed');
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
