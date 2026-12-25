// @vitest-environment jsdom
// Fence suite locking Alma Workstream A invariants in Agent Neo:
//   1. Stale snapshot (fetchRequestedAt <= liveWriteAt) cannot clobber live writes.
//   2. Tombstone proof is required to delete; tombstoned messages never resurrect.
//   3. VanishGuard restores illegitimately lost recent live messages + emits warning.
//   4. SendKey survives optimistic -> persisted swaps (stable row keys).
//   5. VanishGuard runs before outbox pruning so DB-accepted failed-send error cards stay removed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import {
  __resetThreadStateLedgerForTests,
  addTombstone,
  applyCacheMetadata,
  applyVanishGuard,
  computeStableRowKeys,
  findIllegitimatelyLostMessages,
  getMessageSendKey,
  markLiveWrite,
  markPendingReplacement,
  reconcileHydrationSnapshot,
  reconcileSnapshotMessages,
  type MessageWithSendKey,
} from '../../../src/renderer/stores/threadStateLedger';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { bindInitializedSessionBroadcasts } from '../../../src/renderer/stores/sessionStoreBroadcasts';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const mockDomainInvoke = vi.fn();
const mockInvoke = vi.fn();
const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();

function onChannel(channel: string, handler: (payload: unknown) => void): () => void {
  const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
  bucket.add(handler);
  ipcListeners.set(channel, bucket);
  return () => bucket.delete(handler);
}

function emitChannel(channel: string, payload: unknown): void {
  const bucket = ipcListeners.get(channel);
  if (!bucket || bucket.size === 0) throw new Error(`missing listener for ${channel}`);
  for (const handler of bucket) handler(payload);
}

const msg = (
  id: string,
  role: Message['role'] = 'assistant',
  overrides: Partial<MessageWithSendKey> = {},
): Message => ({
  id,
  role,
  content: `body-${id}`,
  timestamp: 100,
  ...overrides,
} as Message);

const makeSession = (id: string, status: Session['status'] = 'idle'): SessionWithMeta => ({
  id,
  title: id,
  status,
  createdAt: 1,
  updatedAt: 10,
  messageCount: 0,
  turnCount: 0,
} as unknown as SessionWithMeta);

beforeEach(() => {
  vi.clearAllMocks();
  ipcListeners.clear();
  __resetThreadStateLedgerForTests();
  useTerminalRunGuardStore.setState({
    terminalBySession: new Map(),
    unendedRuns: new Set(),
  });
  useAppStore.setState({ isProcessing: false, processingSessionIds: new Set() });
  useTaskStore.setState({ sessionStates: {} });
  useSessionStore.setState({
    sessions: [makeSession('s-fence')],
    currentSessionId: null,
    messages: [],
    todos: [],
    sessionTasks: [],
    streamSnapshot: null,
    isLoading: false,
    isHydratingSession: false,
    runningSessionIds: new Set(),
    sessionRuntimes: new Map(),
  });
  const bridge = { invoke: mockInvoke, on: onChannel, off: vi.fn() };
  Object.assign(window, {
    domainAPI: { invoke: mockDomainInvoke },
    codeAgentAPI: bridge,
    electronAPI: bridge,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Fence 1: stale snapshot cannot clobber live writes (fetchRequestedAt captured BEFORE fetch)', () => {
  it('reconcileSnapshotMessages preserves live content and live-only messages when fetchRequestedAt <= liveWriteAt', () => {
    const fetchRequestedAt = 1_000;
    markLiveWrite('s-fence', 'a1', 1_050);
    markLiveWrite('s-fence', 'a2', 1_080);
    const prev = [
      msg('u1', 'user'),
      msg('a1', 'assistant', { content: 'fresh live stream' }),
      msg('a2', 'assistant', { content: 'brand new live reply' }),
    ];
    const staleSnapshot = [
      msg('u1', 'user'),
      msg('a1', 'assistant', { content: 'older db row' }),
    ];

    const result = reconcileSnapshotMessages({
      sessionId: 's-fence',
      prev,
      snapshot: staleSnapshot,
      fetchRequestedAt,
    });

    expect(result.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'a2']);
    expect(result.messages[1].content).toBe('fresh live stream');
    expect(result.dropped).toEqual([]);
  });

  it('real sessionStore.switchSession captures fetchRequestedAt BEFORE IPC resolves so mid-fetch live writes survive', async () => {
    let resolveLoad: (value: unknown) => void = () => {};
    mockDomainInvoke.mockImplementation((_domain: string, action: string) => {
      if (action === 'load') {
        return new Promise((resolve) => {
          resolveLoad = resolve;
        });
      }
      return Promise.resolve({ success: true, data: [] });
    });

    useSessionStore.setState({
      currentSessionId: 's-fence',
      messages: [msg('u1', 'user', { content: 'prompt' })],
    });

    const hydration = useSessionStore.getState().switchSession('s-fence', { force: true });
    // Live message arrives while IPC snapshot load is in flight (liveWriteAt >= fetchRequestedAt).
    useSessionStore.getState().addMessage(msg('a-live', 'assistant', { content: 'streamed during load' }));

    resolveLoad({
      success: true,
      data: {
        ...makeSession('s-fence', 'idle'),
        messages: [msg('u1', 'user', { content: 'prompt' })],
        todos: [],
      },
    });
    await hydration;

    expect(useSessionStore.getState().messages.map((m) => m.id)).toEqual(['u1', 'a-live']);
  });

  it('cache metadata patches never touch the live message array', () => {
    const live = [msg('u1', 'user'), msg('a1', 'assistant')];
    const cached = [msg('u1', 'user')];
    const patched = applyCacheMetadata(
      { id: 's-fence', status: 'running' },
      live,
      { id: 's-fence', status: 'idle' },
      cached,
    );
    expect(patched.session.status).toBe('idle');
    expect(patched.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
  });
});

describe('Fence 2: tombstone proof required to delete & tombstoned rows never resurrect', () => {
  it('blocks resurrection across reconcileSnapshotMessages, mergeSnapshotWithLiveTail, applyCacheMetadata, and VanishGuard', () => {
    markLiveWrite('s-fence', 'deleted-1');
    addTombstone('s-fence', 'deleted-1');

    const prev = [msg('u1', 'user'), msg('deleted-1', 'assistant')];
    const snapWithDeleted = [msg('u1', 'user'), msg('deleted-1', 'assistant')];

    expect(reconcileSnapshotMessages({
      sessionId: 's-fence',
      prev,
      snapshot: snapWithDeleted,
      fetchRequestedAt: Date.now() + 1000,
    }).messages.map((m) => m.id)).toEqual(['u1']);

    expect(mergeSnapshotWithLiveTail(snapWithDeleted, prev, {
      sessionId: 's-fence',
      fetchRequestedAt: Date.now() + 1000,
    }).messages.map((m) => m.id)).toEqual(['u1']);

    expect(applyCacheMetadata(null, [], { id: 's-fence' }, snapWithDeleted).messages.map((m) => m.id)).toEqual(['u1']);
    expect(findIllegitimatelyLostMessages('s-fence', prev, [msg('u1', 'user')])).toEqual([]);
  });
});

describe('Fence 3: VanishGuard restores illegally lost recent live messages & exempts legitimate removals', () => {
  it('restores a vanished recent live message in its original slot and reports diagnostics', () => {
    const now = 100_000;
    markLiveWrite('s-fence', 'a-mid', now - 500);
    const prev = [msg('u1', 'user'), msg('a-mid', 'assistant'), msg('u2', 'user')];
    const next = [msg('u1', 'user'), msg('u2', 'user')];
    const reported: string[][] = [];

    const healed = applyVanishGuard('s-fence', prev, next, (evt) => reported.push(evt.messageIds), now);
    expect(healed.map((m) => m.id)).toEqual(['u1', 'a-mid', 'u2']);
    expect(reported).toEqual([['a-mid']]);
  });

  it('exempts tombstone, optimistic, pending replacement, SendKey swap, and same correlation.turnId', () => {
    const now = 100_000;
    markLiveWrite('s-fence', 'dead', now);
    addTombstone('s-fence', 'dead', now);
    markLiveWrite('s-fence', 'regen', now);
    markPendingReplacement('s-fence', 'regen', now);
    markLiveWrite('s-fence', 'draft-1', now);
    markLiveWrite('s-fence', 'opt-user', now);

    const prev = [
      msg('dead', 'assistant'),
      msg('optimistic-1', 'user'),
      msg('regen', 'assistant'),
      msg('draft-1', 'assistant', { metadata: { correlation: { turnId: 'turn-1' } } }),
      msg('opt-user', 'user', { metadata: { optimisticId: 'send-key-9' } }),
    ];
    const next = [
      msg('db-turn-1', 'assistant', { metadata: { correlation: { turnId: 'turn-1' } } }),
      msg('db-user-9', 'user', { metadata: { optimisticId: 'send-key-9' } }),
    ];

    expect(findIllegitimatelyLostMessages('s-fence', prev, next, now)).toEqual([]);
  });
});

describe('Fence 4: SendKey survives optimistic -> persisted swap', () => {
  it('keeps identical SendKey and row key across optimistic -> persisted mergeSnapshotWithLiveTail swap', () => {
    const optimistic = msg('optimistic-77', 'user', { content: 'hello' });
    const persisted = msg('db-user-77', 'user', {
      content: 'hello',
      metadata: { optimisticId: 'optimistic-77' },
    });
    const keysBefore = computeStableRowKeys([optimistic]);

    const merged = mergeSnapshotWithLiveTail([persisted], [optimistic], {
      sessionId: 's-fence',
      fetchRequestedAt: Date.now() + 10,
    }).messages;

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('db-user-77');
    expect(getMessageSendKey(merged[0])).toBe('optimistic-77');
    expect(computeStableRowKeys(merged)).toEqual(keysBefore);
  });

  it('keeps SendKey when live assistant draft swaps to persisted interrupted id', () => {
    const liveDraft = msg('turn-live-9', 'assistant', {
      content: 'partial answer',
      metadata: { correlation: { turnId: 'turn-live-9' } },
    });
    const persistedInterrupted = msg('db-interrupted-9', 'assistant', {
      content: 'partial answer\n\n[cancelled]',
      metadata: {
        correlation: { turnId: 'turn-live-9' },
        streamInterruptionReason: 'user',
      },
    });

    const merged = mergeSnapshotWithLiveTail([persistedInterrupted], [liveDraft], {
      sessionId: 's-fence',
      fetchRequestedAt: Date.now() + 10,
    }).messages;

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('db-interrupted-9');
    expect(getMessageSendKey(merged[0])).toBe('turn-live-9');
  });
});

describe('Fence 5: VanishGuard respects legitimate failed-send outbox pruning', () => {
  it('does not resurrect a live-written error card deleted by mergeFailedSendOutbox when DB accepted the user message', () => {
    const now = Date.now();
    const userMsg = msg('client-uuid-42', 'user', { content: 'send me', timestamp: 100 });
    const errMsg = msg('err-card-42', 'assistant', { content: 'network error', timestamp: 101 });
    markLiveWrite('s-fence', userMsg.id, now);
    markLiveWrite('s-fence', errMsg.id, now);

    const onRestore = vi.fn();
    const result = reconcileHydrationSnapshot({
      sessionId: 's-fence',
      snapshotMessages: [userMsg],
      liveMessages: [userMsg, errMsg],
      mergeLiveTail: true,
      fetchRequestedAt: now - 10,
      mergeWithLiveTail: (_snap, live) => ({ messages: live, hasLiveTail: true }),
      hydrateFallback: (snap) => snap,
      mergeOutbox: (_sid, messages, persisted) => (
        persisted.some((m) => m.id === userMsg.id)
          ? messages.filter((m) => m.id !== errMsg.id)
          : messages
      ),
      persistedMessages: [userMsg],
      onVanishGuardRestore: onRestore,
    });

    expect(result.messages.map((m) => m.id)).toEqual(['client-uuid-42']);
    expect(onRestore).not.toHaveBeenCalled();
  });

  it('still clears UI running flags on terminal SESSION_UPDATED broadcast', async () => {
    vi.useFakeTimers();
    mockInvoke.mockResolvedValue(undefined);
    mockDomainInvoke.mockResolvedValue({ success: true, data: makeSession('s-fence', 'idle') });

    await bindInitializedSessionBroadcasts((session) => ({
      ...session,
      messageCount: 0,
      turnCount: 0,
    } as SessionWithMeta));

    useSessionStore.setState({
      currentSessionId: 's-fence',
      sessions: [makeSession('s-fence', 'running')],
      messages: [msg('u1', 'user', { content: 'still waiting' })],
    });
    useAppStore.getState().setSessionProcessing('s-fence', true);
    useTaskStore.getState().updateSessionState('s-fence', { status: 'running' });
    useTerminalRunGuardStore.getState().rearmForNewRun('s-fence');

    emitChannel(IPC_CHANNELS.SESSION_UPDATED, {
      sessionId: 's-fence',
      updates: { status: 'idle', updatedAt: 500 },
    });

    expect(useAppStore.getState().isSessionProcessing('s-fence')).toBe(false);
    expect(useTaskStore.getState().sessionStates['s-fence']?.status).toBe('idle');
    expect(useTerminalRunGuardStore.getState().hasTerminal('s-fence')).toBe(true);
  });
});
