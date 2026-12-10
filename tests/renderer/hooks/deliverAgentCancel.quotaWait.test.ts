// @vitest-environment jsdom
// QuotaWaitNotice 的「取消」走 deliverAgentCancel，不走「放弃」的乐观清投影。
// 会话 updatedAt 不变时，真 loadSessions 的 preserveParkedContinueOnRefresh 会把
// 可继续投影刷回来。额度等待必须先清掉，普通 user_stop 停靠仍交给那道守卫。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamRecoverySnapshot } from '../../../src/shared/contract';

const ipcInvoke = vi.hoisted(() => vi.fn(async (
  _channel: string,
  _payload?: { sessionId?: string; runId?: string; abandonParked?: boolean },
) => ({ message: 'Cancelled' })));
vi.mock('../../../src/renderer/services/ipcService', () => {
  const ipcService = { invoke: ipcInvoke, invokeDomain: vi.fn(async () => undefined), on: () => () => undefined };
  return { default: ipcService, ipcService, invoke: ipcInvoke };
});

import { deliverAgentCancel } from '../../../src/renderer/hooks/agent/usePendingStopReplay';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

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
    ipcInvoke.mockClear().mockResolvedValue({ message: 'Cancelled' });
    useSessionStore.setState({ loadSessions: realLoadSessions, currentSessionId: SESSION_ID, messages: [] });
  });

  afterEach(() => {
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
});
