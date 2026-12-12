// @vitest-environment jsdom
// QuotaWaitNotice 的「取消」走 deliverAgentCancel，不走「放弃」的乐观清投影。
// 会话 updatedAt 不变时，真 loadSessions 的 preserveParkedContinueOnRefresh 会把
// 可继续投影刷回来。额度等待必须先清掉，普通 user_stop 停靠仍交给那道守卫。
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamRecoverySnapshot } from '../../../src/shared/contract';
import { takeTransportFailure } from '../../../src/renderer/api/transportFailures';
import { deliverAgentCancel } from '../../../src/renderer/hooks/agent/usePendingStopReplay';
import { useAgent } from '../../../src/renderer/hooks/useAgent';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { usePendingStopStore } from '../../../src/renderer/stores/pendingStopStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const ipcInvoke = vi.fn(async (
  _channel: string,
  _payload?: { sessionId?: string; runId?: string; abandonParked?: boolean },
): Promise<unknown> => ({ message: 'Cancelled' }));

const SESSION_ID = 'session-quota-cancel';
const UPDATED_AT = 1_000;
const row = { id: SESSION_ID, title: 'notes', updatedAt: UPDATED_AT, createdAt: UPDATED_AT, status: 'interrupted' as const };

function resume(cause: 'quota_wait' | 'user_stop', runId: string) {
  return {
    runId,
    mode: 'continue' as const,
    interruptCause: cause,
    autoResumeCount: 0,
    maxAutoResumeCount: 3,
    canContinue: true,
    ...(cause === 'quota_wait' ? { quotaWait: { dueAt: UPDATED_AT + 60_000, duePassed: false } } : {}),
  };
}

function snapshot(runId: string): StreamRecoverySnapshot {
  return {
    sessionId: SESSION_ID,
    runId,
    turnId: 'assistant-turn',
    content: '',
    reasoning: '',
    toolCalls: [],
    estimatedTokens: 1,
    timestamp: UPDATED_AT,
    isFinal: false,
    streamStatus: 'incomplete',
    stableForExecution: false,
    incompleteToolCallIds: [],
  };
}

describe('deliverAgentCancel quota wait projection', () => {
  const realLoadSessions = useSessionStore.getState().loadSessions;

  beforeEach(() => {
    takeTransportFailure('agent:cancel');
    ipcInvoke.mockReset().mockResolvedValue({ message: 'Cancelled' });
    const bridge = {
      invoke: ipcInvoke,
      on: () => () => undefined,
      off: () => undefined,
    };
    Object.assign(window, {
      codeAgentAPI: bridge,
      electronAPI: bridge,
    });
    usePendingStopStore.getState().clear(SESSION_ID);
    useTerminalRunGuardStore.setState({
      terminalBySession: new Map(),
      unendedRuns: new Set(),
    });
    useAppStore.setState({
      isProcessing: false,
      processingSessionIds: new Set(),
    });
    useTaskStore.setState({ sessionStates: {} });
    useSessionStore.setState({
      loadSessions: realLoadSessions,
      currentSessionId: SESSION_ID,
      messages: [],
      streamSnapshot: null,
      isHydratingSession: false,
      isLoading: false,
      runningSessionIds: new Set(),
    });
  });

  afterEach(() => {
    cleanup();
    takeTransportFailure('agent:cancel');
    delete (window as unknown as { codeAgentAPI?: unknown }).codeAgentAPI;
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    delete (window as unknown as { domainAPI?: unknown }).domainAPI;
  });

  async function cancelAndRefresh(runId?: string): Promise<void> {
    await deliverAgentCancel({ sessionId: SESSION_ID, runId, setSessionProcessing: () => undefined });
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions.find((session) => session.id === SESSION_ID)?.title).toBe('refreshed');
    });
  }

  it('clears a quotaWait projection before the stale list refresh can restore it', async () => {
    useSessionStore.setState({
      sessions: [{ ...row, durableResume: resume('quota_wait', 'run-quota') }] as never,
      streamSnapshot: snapshot('run-quota'),
    });
    window.domainAPI = {
      invoke: vi.fn(async () => ({ success: true, data: [{ ...row, title: 'refreshed' }] })),
    } as never;

    await cancelAndRefresh();

    expect(ipcInvoke).toHaveBeenCalledWith('agent:cancel', { sessionId: SESSION_ID, runId: 'run-quota' });
    expect(ipcInvoke.mock.calls[0]?.[1]).not.toHaveProperty('abandonParked');
    expect(useSessionStore.getState().sessions.find((session) => session.id === SESSION_ID)?.durableResume).toBeUndefined();
    expect(useSessionStore.getState().streamSnapshot).toBeNull();
  });

  it('clears a first-turn quotaWait projection without streamSnapshot when cancelling by session', async () => {
    useSessionStore.setState({
      sessions: [{ ...row, durableResume: resume('quota_wait', 'run-quota-first-turn') }] as never,
      streamSnapshot: null,
    });
    window.domainAPI = {
      invoke: vi.fn(async () => ({ success: true, data: [{ ...row, title: 'refreshed' }] })),
    } as never;

    await cancelAndRefresh();

    expect(ipcInvoke).toHaveBeenCalledWith('agent:cancel', { sessionId: SESSION_ID });
    expect(useSessionStore.getState().sessions.find((session) => session.id === SESSION_ID)?.durableResume).toBeUndefined();
  });

  it('preserves a different quota wait when the requested run has already settled', async () => {
    const newer = resume('quota_wait', 'run-new');
    useSessionStore.setState({
      sessions: [{ ...row, durableResume: newer }] as never,
      streamSnapshot: snapshot('run-new'),
    });
    window.domainAPI = {
      invoke: vi.fn(async () => ({ success: true, data: [{ ...row, title: 'refreshed' }] })),
    } as never;

    await cancelAndRefresh('run-old');

    expect(ipcInvoke).toHaveBeenCalledWith('agent:cancel', { sessionId: SESSION_ID, runId: 'run-old' });
    expect(useSessionStore.getState().sessions[0]?.durableResume).toEqual(newer);
    expect(useSessionStore.getState().streamSnapshot?.runId).toBe('run-new');
  });

  it('leaves a user_stop park for the stale-list guard to keep', async () => {
    const parked = resume('user_stop', 'run-stop');
    useSessionStore.setState({
      sessions: [{ ...row, durableResume: parked }] as never,
      streamSnapshot: snapshot('run-stop'),
    });
    window.domainAPI = {
      invoke: vi.fn(async () => ({ success: true, data: [{ ...row, title: 'refreshed' }] })),
    } as never;

    await cancelAndRefresh();

    expect(useSessionStore.getState().sessions.find((session) => session.id === SESSION_ID)?.durableResume).toEqual(parked);
    expect(useSessionStore.getState().streamSnapshot?.runId).toBe('run-stop');
  });

  it('stops a newly sent run by session instead of targeting the stale quotaWait runId before list refresh', async () => {
    useSessionStore.setState({
      sessions: [{ ...row, durableResume: resume('quota_wait', 'run-old') }] as never,
      streamSnapshot: snapshot('run-old'),
    });
    window.domainAPI = {
      invoke: vi.fn(async () => ({ success: true, data: [{ ...row, title: 'refreshed' }] })),
    } as never;

    let activeRunId: string | null = null;
    let cancelledRunId: string | null = null;
    ipcInvoke.mockImplementation(async (channel: string, payload?: { sessionId?: string; runId?: string }) => {
      if (channel === 'agent:send-message') {
        // Host supersedes waiting run-old and registers active run-new.
        activeRunId = 'run-new';
        return undefined;
      }
      if (channel === 'agent:cancel') {
        if (payload?.runId && payload.runId !== activeRunId) {
          // Matches registerAgentCancelRoute readNoTargetCancelCode when a newer run is active on the session.
          return { message: 'No active agent to cancel', code: 'RUN_STILL_ACTIVE' };
        }
        if (activeRunId && payload?.sessionId === SESSION_ID) {
          cancelledRunId = activeRunId;
          activeRunId = null;
          return { message: 'Cancelled', runId: cancelledRunId, sessionId: SESSION_ID };
        }
        return { message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' };
      }
      return undefined;
    });

    const hook = renderHook(() => useAgent());
    await act(async () => {
      await hook.result.current.sendMessage({
        sessionId: SESSION_ID,
        clientMessageId: 'user-after-quota-wait',
        content: 'Summarize weekly meeting notes into three action items',
      });
    });

    // Session list refresh has not replaced durableResume yet when the user clicks Stop.
    expect(useSessionStore.getState().sessions[0]?.durableResume?.runId).toBe('run-old');
    expect(activeRunId).toBe('run-new');

    await act(async () => {
      await hook.result.current.cancel();
    });

    const cancelCalls = ipcInvoke.mock.calls.filter((call) => call[0] === 'agent:cancel');
    expect(cancelledRunId).toBe('run-new');
    expect(activeRunId).toBeNull();
    expect(cancelCalls).toEqual([['agent:cancel', { sessionId: SESSION_ID }]]);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).toBe('cancelled');
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions.find((session) => session.id === SESSION_ID)?.durableResume).toBeUndefined();
    });
  });

  it('replays latched stop against the new run by session when Stop is clicked while send-message is in flight over a stale quotaWait projection', async () => {
    const staleQuotaRow = { ...row, durableResume: resume('quota_wait', 'run-old') };
    useSessionStore.setState({
      sessions: [staleQuotaRow] as never,
      streamSnapshot: null,
    });
    let listReturnedPostSupersede = false;
    window.domainAPI = {
      invoke: vi.fn(async () => ({
        success: true,
        data: [listReturnedPostSupersede ? { ...row, title: 'refreshed' } : staleQuotaRow],
      })),
    } as never;

    let activeRunId: string | null = null;
    let cancelledRunId: string | null = null;
    let releaseSend: (() => void) | undefined;
    ipcInvoke.mockImplementation((channel: string, payload?: { sessionId?: string; runId?: string }) => {
      if (channel === 'agent:send-message') {
        activeRunId = 'run-new';
        return new Promise<undefined>((resolve) => {
          releaseSend = () => {
            listReturnedPostSupersede = true;
            resolve(undefined);
          };
        });
      }
      if (channel === 'agent:cancel') {
        if (payload?.runId && payload.runId !== activeRunId) {
          return Promise.resolve({ message: 'No active agent to cancel', code: 'RUN_STILL_ACTIVE' });
        }
        if (activeRunId && payload?.sessionId === SESSION_ID) {
          cancelledRunId = activeRunId;
          activeRunId = null;
          return Promise.resolve({ message: 'Cancelled', runId: cancelledRunId, sessionId: SESSION_ID });
        }
        return Promise.resolve({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
      }
      return Promise.resolve(undefined);
    });

    const hook = renderHook(() => useAgent());
    let sendPromise!: Promise<unknown>;
    act(() => {
      sendPromise = hook.result.current.sendMessage({
        sessionId: SESSION_ID,
        clientMessageId: 'user-inflight-after-quota-wait',
        content: 'Draft quarterly customer review agenda',
      });
    });

    await vi.waitFor(() => {
      expect(ipcInvoke.mock.calls.filter((call) => call[0] === 'agent:send-message')).toHaveLength(1);
    });

    await act(async () => {
      await hook.result.current.cancel();
    });

    await act(async () => {
      releaseSend?.();
      await sendPromise;
    });

    const cancelCalls = ipcInvoke.mock.calls.filter((call) => call[0] === 'agent:cancel');
    expect(cancelledRunId).toBe('run-new');
    expect(activeRunId).toBeNull();
    expect(cancelCalls.length).toBeGreaterThanOrEqual(1);
    for (const [, payload] of cancelCalls) {
      expect(payload).toEqual({ sessionId: SESSION_ID });
    }
  });
});
