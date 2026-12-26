import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import {
  clearSessionLedger,
  getLiveWriteTime,
  getMessageSendKey,
  isPendingReplacement,
  isTombstoned,
  noteLiveMessageWritten,
  preserveMessageSendKey,
  reconcileHydrationSnapshot,
  type VanishGuardEvent,
} from '../../../src/renderer/stores/threadStateLedger';
import { isTurnCompletionTransition } from '../../../src/renderer/stores/foreignTurnLiveStateGuard';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';
import { closeFinishedRunState } from '../../../src/renderer/stores/closeFinishedRunState';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';

let seq = 0;
function nextSessionId(prefix = 's-ledger'): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

const msg = (
  id: string,
  role: Message['role'] = 'assistant',
  overrides: Partial<Message> & { metadata?: Record<string, unknown> } = {},
): Message => ({
  id,
  role,
  content: `body-${id}`,
  timestamp: 100,
  ...overrides,
} as unknown as Message);

beforeEach(() => {
  useTerminalRunGuardStore.setState({
    terminalBySession: new Map(),
    unendedRuns: new Set(),
  });
  useAppStore.setState({ isProcessing: false, processingSessionIds: new Set() });
  useTaskStore.setState({ sessionStates: {} });
  useSessionStore.setState({
    runningSessionIds: new Set(),
    sessionRuntimes: new Map(),
  });
});

describe('threadStateLedger public API', () => {
  it('records live writes and clears them cleanly per session without leaking across sessions', () => {
    const s1 = nextSessionId();
    const s2 = nextSessionId();
    noteLiveMessageWritten(s1, msg('u1', 'user'), 1_000);
    noteLiveMessageWritten(s2, msg('u2', 'user'), 2_000);

    expect(getLiveWriteTime(s1, 'u1')).toBe(1_000);
    expect(getLiveWriteTime(s2, 'u2')).toBe(2_000);
    expect(isTombstoned(s1, 'u1')).toBe(false);
    expect(isPendingReplacement(s1, 'u1')).toBe(false);

    clearSessionLedger(s1);
    expect(getLiveWriteTime(s1, 'u1')).toBeUndefined();
    expect(getLiveWriteTime(s2, 'u2')).toBe(2_000);
    clearSessionLedger(s2);
  });

  it('derives stable SendKey in preference order and ignores retryClientMessageId', () => {
    expect(getMessageSendKey(msg('m1', 'user', {
      metadata: { optimisticId: 'opt-1', clientMessageId: 'cli-1', sendKey: 'sk-1' },
    }))).toBe('opt-1');
    expect(getMessageSendKey(msg('m2', 'user', {
      metadata: { clientMessageId: 'cli-2', sendKey: 'sk-2' },
    }))).toBe('cli-2');
    expect(getMessageSendKey(msg('m3', 'user', {
      metadata: { sendKey: 'sk-3' },
    }))).toBe('sk-3');
    expect(getMessageSendKey(msg('err-1', 'assistant', {
      metadata: { retryClientMessageId: 'failed-user-1' },
    }))).toBe('err-1');
  });

  it('preserves SendKey across optimistic -> persisted id swaps', () => {
    const existing = msg('client-uuid-99', 'user', { content: 'hi' });
    const incoming = msg('db-row-99', 'user', { content: 'hi' });

    const swapped = preserveMessageSendKey(existing, incoming);
    expect(swapped.id).toBe('db-row-99');
    expect(getMessageSendKey(swapped)).toBe('client-uuid-99');
    // Subsequent lookups by the persisted id stay bound to the original sendKey.
    expect(getMessageSendKey(msg('db-row-99', 'user'))).toBe('client-uuid-99');
  });

  it('VanishGuard restores illegitimately dropped recent live messages via reconcileHydrationSnapshot', () => {
    const sid = nextSessionId();
    const now = Date.now();
    const u1 = msg('u1', 'user');
    const a1 = msg('a1', 'assistant');
    const u2 = msg('u2', 'user');
    noteLiveMessageWritten(sid, a1, now - 100);

    const events: VanishGuardEvent[] = [];
    const result = reconcileHydrationSnapshot({
      sessionId: sid,
      snapshotMessages: [u1, u2],
      liveMessages: [u1, a1, u2],
      mergeLiveTail: true,
      fetchRequestedAt: now - 50,
      mergeWithLiveTail: (snap) => ({ messages: snap, hasLiveTail: false }),
      hydrateFallback: (snap) => snap,
      mergeOutbox: (_s, messages) => messages,
      persistedMessages: [u1, u2],
      onVanishGuardRestore: (event) => events.push(event),
    });

    expect(result.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
    expect(events).toHaveLength(1);
    expect(events[0].messageIds).toEqual(['a1']);
    clearSessionLedger(sid);
  });

  it('does not invoke VanishGuard when mergeLiveTail is false', () => {
    const sid = nextSessionId();
    const now = Date.now();
    const a1 = msg('a1', 'assistant');
    noteLiveMessageWritten(sid, a1, now - 100);
    const onRestore = vi.fn();

    const result = reconcileHydrationSnapshot({
      sessionId: sid,
      snapshotMessages: [],
      liveMessages: [a1],
      mergeLiveTail: false,
      fetchRequestedAt: now - 50,
      mergeWithLiveTail: (snap) => ({ messages: snap, hasLiveTail: false }),
      hydrateFallback: (snap) => snap,
      mergeOutbox: (_s, messages) => messages,
      persistedMessages: [],
      onVanishGuardRestore: onRestore,
    });

    expect(result.messages).toEqual([]);
    expect(onRestore).not.toHaveBeenCalled();
    clearSessionLedger(sid);
  });
});

describe('turn completion guards (foreignTurnLiveStateGuard / terminalRunGuardStore / closeFinishedRunState)', () => {
  it('distinguishes running/start signals from genuine turn completion transitions', () => {
    expect(isTurnCompletionTransition({ generating: true })).toBe(false);
    expect(isTurnCompletionTransition({ status: 'running' })).toBe(false);
    expect(isTurnCompletionTransition({ type: 'turn_start' })).toBe(false);
    expect(isTurnCompletionTransition({ type: 'task_start' })).toBe(false);

    expect(isTurnCompletionTransition({ type: 'agent_complete' })).toBe(true);
    expect(isTurnCompletionTransition({ status: 'idle' })).toBe(true);
    expect(isTurnCompletionTransition({ generating: false })).toBe(true);
  });

  it('tracks terminal vs rearm transitions in terminalRunGuardStore', () => {
    const sid = nextSessionId('s-guard');
    const guard = useTerminalRunGuardStore.getState();
    guard.markTerminal(sid, 500);
    expect(useTerminalRunGuardStore.getState().hasTerminal(sid)).toBe(true);

    guard.rearmForNewRun(sid);
    expect(useTerminalRunGuardStore.getState().hasTerminal(sid)).toBe(false);
    expect(useTerminalRunGuardStore.getState().hasUnendedRun(sid)).toBe(true);
  });

  it('closeFinishedRunState keeps unendedRun open until hostSettledIdle after terminal', () => {
    const sid = nextSessionId('s-close');
    useTerminalRunGuardStore.getState().rearmForNewRun(sid);
    useAppStore.getState().setSessionProcessing(sid, true);
    useTaskStore.getState().updateSessionState(sid, { status: 'running' });
    useSessionStore.setState({
      runningSessionIds: new Set([sid]),
      sessionRuntimes: new Map([[sid, { sessionId: sid, status: 'running', activeAgentCount: 1, contextHealth: null, lastActivityAt: 1 }]]),
    });

    closeFinishedRunState(sid, { hostSettledIdle: true });
    expect(useTerminalRunGuardStore.getState().hasUnendedRun(sid)).toBe(true);
    expect(useAppStore.getState().isSessionProcessing(sid)).toBe(true);

    useTerminalRunGuardStore.getState().markTerminal(sid, 500);
    closeFinishedRunState(sid, { hostSettledIdle: true });
    expect(useAppStore.getState().isSessionProcessing(sid)).toBe(false);
    expect(useTaskStore.getState().sessionStates[sid]?.status).toBe('idle');
    expect(useSessionStore.getState().runningSessionIds.has(sid)).toBe(false);
    expect(useTerminalRunGuardStore.getState().hasUnendedRun(sid)).toBe(false);
  });
});
