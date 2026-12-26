// @vitest-environment jsdom
// Fence suite locking Alma Workstream A invariants via real production exports:
//   1. Stale snapshot (fetchRequestedAt <= liveWriteAt) cannot clobber live writes.
//   2. VanishGuard restores illegitimately lost recent live messages + emits warning.
//   3. SendKey survives optimistic -> persisted swaps via mergeSnapshotWithLiveTail.
//   4. VanishGuard runs before outbox pruning so DB-accepted failed-send error cards stay removed.
//   5. Terminal SESSION_UPDATED broadcast clears UI running flags cleanly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import {
  clearSessionLedger,
  getMessageSendKey,
  noteLiveMessageWritten,
  reconcileHydrationSnapshot,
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

let seq = 0;
function nextSessionId(prefix = 's-fence'): string {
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
  useTerminalRunGuardStore.setState({
    terminalBySession: new Map(),
    unendedRuns: new Set(),
  });
  useAppStore.setState({ isProcessing: false, processingSessionIds: new Set() });
  useTaskStore.setState({ sessionStates: {} });
  useSessionStore.setState({
    sessions: [],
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

describe('Fence 1: Stale snapshot cannot clobber newer live writes', () => {
  it('preserves live messages written at or after fetchRequestedAt during mergeSnapshotWithLiveTail', () => {
    const sid = nextSessionId();
    const u1 = msg('u1', 'user', { content: 'old' });
    const a1 = msg('a1', 'assistant', { content: 'old reply' });
    const liveNew = msg('client-live-2', 'user', { content: 'in-flight prompt' });
    noteLiveMessageWritten(sid, liveNew, 2_000);

    const merged = mergeSnapshotWithLiveTail([u1, a1], [u1, a1, liveNew], {
      sessionId: sid,
      fetchRequestedAt: 1_500,
    }).messages;

    expect(merged.map((m) => m.id)).toEqual(['u1', 'a1', 'client-live-2']);
    clearSessionLedger(sid);
  });
});

describe('Fence 2: SendKey survives optimistic -> persisted swaps', () => {
  it('keeps identical SendKey across client -> persisted mergeSnapshotWithLiveTail swap', () => {
    const sid = nextSessionId();
    const optimistic = msg('client-uuid-77', 'user', { content: 'hello' });
    const persisted = msg('db-user-77', 'user', {
      content: 'hello',
      metadata: { optimisticId: 'client-uuid-77' },
    });

    const merged = mergeSnapshotWithLiveTail([persisted], [optimistic], {
      sessionId: sid,
      fetchRequestedAt: Date.now() + 10,
    }).messages;

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('db-user-77');
    expect(getMessageSendKey(merged[0])).toBe('client-uuid-77');
    clearSessionLedger(sid);
  });

  it('keeps SendKey when live assistant draft swaps to persisted interrupted id', () => {
    const sid = nextSessionId();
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
      sessionId: sid,
      fetchRequestedAt: Date.now() + 10,
    }).messages;

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('db-interrupted-9');
    expect(getMessageSendKey(merged[0])).toBe('turn-live-9');
    clearSessionLedger(sid);
  });
});

describe('Fence 3: VanishGuard respects legitimate failed-send outbox pruning & terminal broadcast', () => {
  it('does not resurrect a live-written error card deleted by mergeFailedSendOutbox when DB accepted the user message', () => {
    const sid = nextSessionId();
    const now = Date.now();
    const userMsg = msg('client-uuid-42', 'user', { content: 'send me', timestamp: 100 });
    const errMsg = msg('err-card-42', 'assistant', { content: 'network error', timestamp: 101 });
    noteLiveMessageWritten(sid, userMsg, now);
    noteLiveMessageWritten(sid, errMsg, now);

    const onRestore = vi.fn();
    const result = reconcileHydrationSnapshot({
      sessionId: sid,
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
    clearSessionLedger(sid);
  });

  it('restores a dropped live-written assistant message via VanishGuard when no turn continuity exists', () => {
    const sid = nextSessionId();
    const now = Date.now();
    const userMsg = msg('u-1', 'user', { content: 'hi' });
    const droppedAssistant = msg('a-lost', 'assistant', { content: 'live reply' });
    noteLiveMessageWritten(sid, droppedAssistant, now - 100);

    const onRestore = vi.fn();
    const result = reconcileHydrationSnapshot({
      sessionId: sid,
      snapshotMessages: [userMsg],
      liveMessages: [userMsg, droppedAssistant],
      mergeLiveTail: true,
      fetchRequestedAt: now - 50,
      mergeWithLiveTail: (snap) => ({ messages: snap, hasLiveTail: false }),
      hydrateFallback: (snap) => snap,
      mergeOutbox: (_sid, messages) => messages,
      persistedMessages: [userMsg],
      onVanishGuardRestore: onRestore,
    });

    expect(result.messages.map((m) => m.id)).toEqual(['u-1', 'a-lost']);
    expect(onRestore).toHaveBeenCalledTimes(1);
    clearSessionLedger(sid);
  });

  it('still clears UI running flags on terminal SESSION_UPDATED broadcast', async () => {
    const sid = nextSessionId();
    vi.useFakeTimers();
    mockInvoke.mockResolvedValue(undefined);
    mockDomainInvoke.mockResolvedValue({ success: true, data: makeSession(sid, 'idle') });

    await bindInitializedSessionBroadcasts((session) => ({
      ...session,
      messageCount: 0,
      turnCount: 0,
    } as SessionWithMeta));

    useSessionStore.setState({
      currentSessionId: sid,
      sessions: [makeSession(sid, 'running')],
      messages: [msg('u1', 'user', { content: 'still waiting' })],
    });
    useAppStore.getState().setSessionProcessing(sid, true);
    useTaskStore.getState().updateSessionState(sid, { status: 'running' });
    useTerminalRunGuardStore.getState().rearmForNewRun(sid);

    emitChannel(IPC_CHANNELS.SESSION_UPDATED, {
      sessionId: sid,
      updates: { status: 'idle', updatedAt: 500 },
    });

    expect(useAppStore.getState().isSessionProcessing(sid)).toBe(false);
    expect(useTaskStore.getState().sessionStates[sid]?.status).toBe('idle');
    expect(useTerminalRunGuardStore.getState().hasTerminal(sid)).toBe(true);
  });
});
