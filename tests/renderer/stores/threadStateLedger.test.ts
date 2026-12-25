import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import {
  __resetThreadStateLedgerForTests,
  addTombstone,
  applyCacheMetadata,
  applyVanishGuard,
  bindMessageSendKey,
  clearPendingReplacement,
  clearSessionLedger,
  computeStableRowKeys,
  decideSnapshotApplication,
  findIllegitimatelyLostMessages,
  getLiveWriteTime,
  getMessageSendKey,
  isActiveNewSessionHandshake,
  isFreshSnapshotFetch,
  isGenuineSnapshotFetch,
  isPathDropped,
  isPendingReplacement,
  isTombstoned,
  markLiveWrite,
  markPathDropped,
  markPendingReplacement,
  preserveMessageSendKey,
  reconcileSnapshotMessages,
  restoreLostMessages,
  type MessageWithSendKey,
  type SnapshotApplication,
  type VanishGuardEvent,
} from '../../../src/renderer/stores/threadStateLedger';
import {
  isResetBroadcast,
  isTurnCompletionTransition,
} from '../../../src/renderer/stores/foreignTurnLiveStateGuard';
import {
  isResetTerminalSignal,
  useTerminalRunGuardStore,
} from '../../../src/renderer/stores/terminalRunGuardStore';
import { closeFinishedRunState } from '../../../src/renderer/stores/closeFinishedRunState';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';

const msg = (
  id: string,
  role: Message['role'] = 'assistant',
  overrides: Partial<MessageWithSendKey> = {},
): Message => ({
  id,
  role,
  content: `text-${id}`,
  timestamp: 1_000,
  ...overrides,
} as Message);

beforeEach(() => {
  __resetThreadStateLedgerForTests();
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

afterEach(() => {
  vi.useRealTimers();
});

describe('threadStateLedger: liveWrites / tombstones / replacements', () => {
  it('tracks live writes scoped per session and clears pathDropped on re-write', () => {
    markPathDropped('s1', 'm1', 100);
    expect(isPathDropped('s1', 'm1')).toBe(true);

    markLiveWrite('s1', 'm1', 200);
    expect(getLiveWriteTime('s1', 'm1')).toBe(200);
    expect(getLiveWriteTime('s2', 'm1')).toBeUndefined();
    expect(isPathDropped('s1', 'm1')).toBe(false);
  });

  it('bounds maps to prevent unbounded growth', () => {
    for (let i = 0; i < 1050; i += 1) {
      markLiveWrite('s1', `m-${i}`, i);
    }
    expect(getLiveWriteTime('s1', 'm-0')).toBeUndefined();
    expect(getLiveWriteTime('s1', 'm-1049')).toBe(1049);
  });

  it('clears a single session ledger without affecting other sessions', () => {
    markLiveWrite('s1', 'm1', 100);
    addTombstone('s1', 'm2', 100);
    markLiveWrite('s2', 'm1', 100);

    clearSessionLedger('s1');

    expect(getLiveWriteTime('s1', 'm1')).toBeUndefined();
    expect(isTombstoned('s1', 'm2')).toBe(false);
    expect(getLiveWriteTime('s2', 'm1')).toBe(100);
  });

  it('expires pending replacements after TTL and clears explicitly', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    markPendingReplacement('s1', 'm1');
    expect(isPendingReplacement('s1', 'm1')).toBe(true);

    vi.setSystemTime(10_000 + 5 * 60 * 1000 + 1);
    expect(isPendingReplacement('s1', 'm1')).toBe(false);

    markPendingReplacement('s1', 'm2');
    clearPendingReplacement('s1', 'm2');
    expect(isPendingReplacement('s1', 'm2')).toBe(false);
  });
});

describe('getMessageSendKey / preserveMessageSendKey / computeStableRowKeys', () => {
  it('prefers optimisticId > clientMessageId > sendKey > bound key > id', () => {
    expect(getMessageSendKey(msg('persisted-1', 'user', {
      metadata: { optimisticId: 'opt-1', clientMessageId: 'cli-1', sendKey: 'sk-1' },
    }))).toBe('opt-1');

    expect(getMessageSendKey(msg('persisted-2', 'user', {
      metadata: { clientMessageId: 'cli-2', sendKey: 'sk-2' },
    }))).toBe('cli-2');

    expect(getMessageSendKey(msg('persisted-3', 'user', {
      metadata: { sendKey: 'sk-3' },
    }))).toBe('sk-3');

    bindMessageSendKey('persisted-4', 'bound-4');
    expect(getMessageSendKey(msg('persisted-4', 'user'))).toBe('bound-4');
    expect(getMessageSendKey(msg('plain-5', 'user'))).toBe('plain-5');
  });

  it('ignores retryClientMessageId so error assistant cards never collide with failed user bubbles', () => {
    const errorCard = msg('err-1', 'assistant', {
      metadata: { retryClientMessageId: 'user-failed-1' },
    });
    expect(getMessageSendKey(errorCard)).toBe('err-1');
  });

  it('preserves optimistic send identity across optimistic -> persisted swaps', () => {
    const optimistic = msg('optimistic-42', 'user');
    const persisted = msg('db-row-99', 'user');

    const swapped = preserveMessageSendKey(optimistic, persisted);
    expect(swapped.id).toBe('db-row-99');
    expect(getMessageSendKey(swapped)).toBe('optimistic-42');
    // Subsequent lookup by id alone also resolves to the preserved sendKey.
    expect(getMessageSendKey(msg('db-row-99', 'user'))).toBe('optimistic-42');
  });

  it('produces duplicate-free stable row keys even if two messages share a sendKey', () => {
    const keys = computeStableRowKeys([
      msg('optimistic-1', 'user'),
      msg('db-1', 'user', { metadata: { optimisticId: 'optimistic-1' } }),
      msg('db-2', 'user', { metadata: { optimisticId: 'opt-2' } }),
    ]);
    expect(keys).toEqual(['optimistic-1', 'db-1', 'opt-2']);
    expect(new Set(keys).size).toBe(3);

    const dupIds = computeStableRowKeys([msg('same', 'user'), msg('same', 'user')]);
    expect(dupIds).toEqual(['same', 'same#1']);
  });
});

describe('snapshot fetch fence & decideSnapshotApplication', () => {
  it('validates fresh and genuine snapshot fetches', () => {
    expect(isFreshSnapshotFetch('s1', 's1', 201, 200)).toBe(true);
    expect(isFreshSnapshotFetch('s1', 's1', 200, 200)).toBe(false);
    expect(isFreshSnapshotFetch('s1', 's1', 199, 200)).toBe(false);
    expect(isFreshSnapshotFetch('other', 's1', 201, 200)).toBe(false);
    expect(isFreshSnapshotFetch('s1', 's1', undefined, 200)).toBe(false);

    expect(isGenuineSnapshotFetch('s1', 's1', 201, 200, undefined)).toBe(true);
    expect(isGenuineSnapshotFetch('s1', 's1', 201, 200, 201)).toBe(false);
  });

  it('follows the exhaustive three-way precedence table', () => {
    const cases: Array<[boolean, boolean, boolean, SnapshotApplication]> = [
      [true, true, true, 'reconcile'],
      [true, true, false, 'reconcile'],
      [true, false, true, 'reconcile'],
      [true, false, false, 'reconcile'],
      [false, true, true, 'cache-metadata'],
      [false, true, false, 'cache-metadata'],
      [false, false, true, 'cache-metadata'],
      [false, false, false, 'block'],
    ];
    for (const [isGenuineFetch, hasLiveState, isNewSessionHandshake, expected] of cases) {
      expect(decideSnapshotApplication({ isGenuineFetch, hasLiveState, isNewSessionHandshake })).toBe(expected);
    }
  });

  it('grants the new-session handshake exemption only to the navigation that claimed it', () => {
    const prewarm = [msg('optimistic-1', 'user', { metadata: { fromNewChatPreview: true } })];
    expect(isActiveNewSessionHandshake('s1', 1000, prewarm)).toBe(true);
    expect(isActiveNewSessionHandshake('s1', 1000, prewarm)).toBe(true);
    expect(isActiveNewSessionHandshake('s1', 2000, prewarm)).toBe(false);
    // Releasing on real data allows a later handshake to claim afresh.
    expect(isActiveNewSessionHandshake('s1', 2000, [msg('u1', 'user')])).toBe(false);
    expect(isActiveNewSessionHandshake('s1', 3000, prewarm)).toBe(true);
  });

  it('applyCacheMetadata updates metadata only and never clobbers live messages', () => {
    const liveSession = { id: 's1', title: 'Old', isGenerating: true };
    const cachedSession = { id: 's1', title: 'New', isGenerating: false };
    const liveMessages = [msg('u1', 'user'), msg('a1', 'assistant')];
    const staleCacheMessages = [msg('u1', 'user')];

    const result = applyCacheMetadata(liveSession, liveMessages, cachedSession, staleCacheMessages);
    expect(result.session).toEqual(cachedSession);
    expect(result.messages.map((m) => m.id)).toEqual(['u1', 'a1']);

    // Initial mount (no live session) adopts cache minus tombstones.
    addTombstone('s1', 'deleted-1');
    const mounted = applyCacheMetadata(null, [], cachedSession, [msg('u1', 'user'), msg('deleted-1', 'assistant')]);
    expect(mounted.messages.map((m) => m.id)).toEqual(['u1']);
  });
});

describe('reconcileSnapshotMessages & VanishGuard', () => {
  it('keeps live messages written at or after fetchRequestedAt and preserves position', () => {
    markLiveWrite('s1', 'u2', 1_000);
    const prev = [msg('u1', 'user'), msg('a1', 'assistant'), msg('u2', 'user'), msg('a2', 'assistant')];
    const snapshot = [msg('u1', 'user'), msg('a1', 'assistant'), msg('a2', 'assistant')];

    const exact = reconcileSnapshotMessages({ sessionId: 's1', prev, snapshot, fetchRequestedAt: 1_000 });
    expect(exact.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
    expect(exact.preservedLive).toEqual(['u2']);
    expect(exact.dropped).toEqual([]);
  });

  it('drops live messages only when fetchRequestedAt > liveWriteAt and marks them pathDropped', () => {
    markLiveWrite('s1', 'a1-v1', 1_000);
    const prev = [msg('u1', 'user'), msg('a1-v1', 'assistant')];
    const snapshot = [msg('u1', 'user'), msg('a1-v2', 'assistant')];

    const result = reconcileSnapshotMessages({ sessionId: 's1', prev, snapshot, fetchRequestedAt: 1_001 });
    expect(result.messages.map((m) => m.id)).toEqual(['u1', 'a1-v2']);
    expect(result.dropped).toEqual(['a1-v1']);
    expect(isPathDropped('s1', 'a1-v1')).toBe(true);
    expect(findIllegitimatelyLostMessages('s1', prev, result.messages)).toEqual([]);
  });

  it('VanishGuard restores illegitimately dropped recent live messages and emits diagnostic event', () => {
    const now = 50_000;
    markLiveWrite('s1', 'a1', now - 100);
    const prev = [msg('u1', 'user'), msg('a1', 'assistant'), msg('u2', 'user')];
    const next = [msg('u1', 'user'), msg('u2', 'user')];
    const events: VanishGuardEvent[] = [];

    const restored = applyVanishGuard('s1', prev, next, (event) => events.push(event), now);
    expect(restored.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
    expect(events).toEqual([{
      sessionId: 's1',
      messageIds: ['a1'],
      count: 1,
      detectedAt: now,
    }]);

    // Pure restore helper keeps order even without prev fallback.
    expect(restoreLostMessages([msg('u1', 'user')], [msg('a1', 'assistant')]).map((m) => m.id)).toEqual(['u1', 'a1']);
  });
});

describe('reset broadcast guards (foreignTurnLiveStateGuard / terminalRunGuardStore / closeFinishedRunState)', () => {
  it('distinguishes reset broadcasts from genuine turn completion transitions', () => {
    expect(isResetBroadcast({ reason: 'reset' })).toBe(true);
    expect(isResetBroadcast({ type: 'agent_complete', data: { reason: 'reset' } })).toBe(true);
    expect(isResetBroadcast({ type: 'agent_complete' })).toBe(false);

    expect(isTurnCompletionTransition({ type: 'agent_complete', reason: 'reset' })).toBe(false);
    expect(isTurnCompletionTransition({ type: 'agent_complete', data: { reason: 'reset' } })).toBe(false);
    expect(isTurnCompletionTransition({ status: 'idle', reason: 'reset' })).toBe(false);
    expect(isTurnCompletionTransition({ generating: true })).toBe(false);
    expect(isTurnCompletionTransition({ status: 'running' })).toBe(false);
    expect(isTurnCompletionTransition({ type: 'turn_start' })).toBe(false);
    expect(isTurnCompletionTransition({ type: 'task_start' })).toBe(false);

    expect(isTurnCompletionTransition({ type: 'agent_complete' })).toBe(true);
    expect(isTurnCompletionTransition({ status: 'idle' })).toBe(true);
    expect(isTurnCompletionTransition({ generating: false })).toBe(true);
  });

  it('tracks reset vs completion in terminalRunGuardStore without breaking unstuck flag sync', () => {
    expect(isResetTerminalSignal({ reason: 'reset' })).toBe(true);
    expect(isResetTerminalSignal(undefined)).toBe(false);

    const guard = useTerminalRunGuardStore.getState();
    guard.markTerminal('s1', 500, { reason: 'reset' });
    expect(useTerminalRunGuardStore.getState().hasTerminal('s1')).toBe(true);
    expect(useTerminalRunGuardStore.getState().isLastTerminalReset('s1')).toBe(true);

    guard.markTerminal('s1', 600);
    expect(useTerminalRunGuardStore.getState().isLastTerminalReset('s1')).toBe(false);

    guard.rearmForNewRun('s1');
    expect(useTerminalRunGuardStore.getState().hasTerminal('s1')).toBe(false);
    expect(useTerminalRunGuardStore.getState().isLastTerminalReset('s1')).toBe(false);
  });

  it('closeFinishedRunState with reason reset clears UI running flags without closing unendedRuns', () => {
    useTerminalRunGuardStore.getState().rearmForNewRun('s1');
    useAppStore.getState().setSessionProcessing('s1', true);
    useTaskStore.getState().updateSessionState('s1', { status: 'running' });
    useSessionStore.setState({
      runningSessionIds: new Set(['s1']),
      sessionRuntimes: new Map([['s1', { sessionId: 's1', status: 'running', activeAgentCount: 1, contextHealth: null, lastActivityAt: 1 }]]),
    });

    closeFinishedRunState('s1', { hostSettledIdle: true, reason: 'reset' });

    expect(useAppStore.getState().isSessionProcessing('s1')).toBe(false);
    expect(useTaskStore.getState().sessionStates.s1?.status).toBe('idle');
    expect(useSessionStore.getState().runningSessionIds.has('s1')).toBe(false);
    // Unended run remains open because reset is NOT proof of completion!
    expect(useTerminalRunGuardStore.getState().hasUnendedRun('s1')).toBe(true);
  });
});
