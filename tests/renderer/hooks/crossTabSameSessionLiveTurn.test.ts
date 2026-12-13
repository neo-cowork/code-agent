// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import ipcService from '../../../src/renderer/services/ipcService';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { isSessionTurnActiveNow } from '../../../src/renderer/hooks/useSessionTurnActive';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { initializeSessionStore, useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const SESSION_ID = 'session-cross-tab-1';
const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockDomainInvoke = vi.fn();

function installBridge(): void {
  ipcListeners.clear();
  const on = vi.fn((channel: string, callback: (payload: unknown) => void) => {
    const bucket = ipcListeners.get(channel) ?? new Set();
    bucket.add(callback);
    ipcListeners.set(channel, bucket);
    return () => {
      bucket.delete(callback);
    };
  });
  Object.defineProperty(window, 'domainAPI', {
    value: { invoke: mockDomainInvoke },
    writable: true,
    configurable: true,
  });
  Object.defineProperty(window, 'electronAPI', {
    value: { invoke: vi.fn(async () => undefined), on, off: vi.fn() },
    writable: true,
    configurable: true,
  });
  Object.defineProperty(window, 'codeAgentAPI', {
    value: undefined,
    writable: true,
    configurable: true,
  });
}

function baseSession(overrides: Record<string, unknown> = {}): Session {
  return {
    id: SESSION_ID,
    title: 'Paper boat has arrived',
    modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
    createdAt: 100,
    updatedAt: 200,
    status: 'idle',
    messageCount: 2,
    turnCount: 1,
    ...overrides,
  } as Session;
}

const finishedTurnMessages = (): Message[] => [
  {
    id: 'user-1',
    role: 'user',
    content: 'Reply with exactly: Paper boat has arrived. Do not call any tools.',
    timestamp: 100,
  },
  {
    id: 'assistant-1',
    role: 'assistant',
    content: 'Paper boat has arrived.',
    timestamp: 200,
  },
];

function emit(channel: string, payload: unknown): void {
  const bucket = ipcListeners.get(channel);
  if (!bucket || bucket.size === 0) {
    throw new Error(`no ${channel} listener`);
  }
  for (const callback of bucket) callback(payload);
}

let seq = 0;
function emitAgentEvent(event: Record<string, unknown>, epoch = 'http:cross-tab-test'): void {
  seq += 1;
  act(() => {
    emit('agent:event', {
      streamEpoch: epoch,
      seq,
      sessionId: SESSION_ID,
      ...event,
    });
  });
}

function makeEffectsProps(): AgentEffectsProps {
  const noop = () => undefined;
  return {
    addMessage: (message) => useSessionStore.getState().addMessage(message),
    appendStreamingMessageDelta: noop,
    currentSessionId: SESSION_ID,
    currentTurnMessageIdRef: { current: null },
    enqueuePermissionRequest: useAppStore.getState().enqueuePermissionRequest,
    flushRef: { current: noop },
    flushStreamingMessages: noop,
    lastEventAtRef: { current: Date.now() },
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queueUpdate: noop,
    setActiveToolProgress: noop,
    setIsInterrupting: noop,
    setIsProcessing: useAppStore.getState().setIsProcessing,
    setPendingPermissionRequest: useAppStore.getState().setPendingPermissionRequest,
    setResearchDetected: noop,
    setSessionTaskComplete: useAppStore.getState().setSessionTaskComplete,
    setSessionTaskProgress: useAppStore.getState().setSessionTaskProgress,
    setSessionTasks: useSessionStore.getState().setSessionTasks,
    setTodos: useSessionStore.getState().setTodos,
    setToolTimeoutWarning: noop,
    shiftQueuedPermissionRequest: useAppStore.getState().shiftQueuedPermissionRequest,
    updateMessage: (id, updates) => useSessionStore.getState().updateMessage(id, updates),
  };
}

describe('N-FIX-CROSS-TAB-SAME-SESSION-STALE-REPLAY: peer tab live turn sync without stale reply streaming', () => {
  beforeAll(async () => {
    installBridge();
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') {
        return {
          success: true,
          data: baseSession({ messages: finishedTurnMessages(), todos: [] }),
        };
      }
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    await initializeSessionStore();
  });

  beforeEach(() => {
    seq = 0;
    installBridge();
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') {
        return {
          success: true,
          data: baseSession({ messages: finishedTurnMessages(), todos: [] }),
        };
      }
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    // Re-bind sessionStoreBroadcasts onto the fresh window bridge
    useTerminalRunGuardStore.setState({ terminalBySession: new Map(), unendedRuns: new Set() });
    useAppStore.setState({ processingSessionIds: new Set(), isProcessing: false });
    useTaskStore.setState({ sessionStates: {} });
    useSessionStore.setState({
      currentSessionId: SESSION_ID,
      sessions: [baseSession()] as ReturnType<typeof useSessionStore.getState>['sessions'],
      messages: finishedTurnMessages(),
      runningSessionIds: new Set(),
      sessionRuntimes: new Map(),
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the finished old reply completed during pre-turn running signals, then lights Turn 2 on mirrored user message and streams reply idempotently', async () => {
    const { bindInitializedSessionBroadcasts } = await import('../../../src/renderer/stores/sessionStoreBroadcasts');
    await bindInitializedSessionBroadcasts((s) => ({
      ...s,
      messageCount: s.messageCount ?? 0,
      turnCount: s.turnCount ?? 0,
    }));
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });

    // Simulate Turn 1 having previously settled in this tab (terminal-sticky armed),
    // AND simulate a force-reload hydration in flight (sequence_gap triggered by task_start)
    // when session:updated(running) arrives 0.2ms later.
    useTerminalRunGuardStore.getState().markTerminal(SESSION_ID, 200);
    useSessionStore.setState({ isHydratingSession: true });

    // 1. Pre-turn kickoff signals from Tab A arrive before user message / turn_start:
    emitAgentEvent({
      type: 'task_start',
      data: { taskId: 'task-2', prompt: 'Second sync check', sessionId: SESSION_ID, clientMessageId: 'user-2' },
    });
    act(() => {
      emit(IPC_CHANNELS.SESSION_UPDATED, {
        sessionId: SESSION_ID,
        updates: { status: 'running', updatedAt: 250 },
      });
      emit(IPC_CHANNELS.SESSION_STATUS_UPDATE, {
        sessionId: SESSION_ID,
        status: 'running',
        activeAgentCount: 1,
        contextHealth: null,
      });
    });

    // Tab B must NOT mark the finished old reply as generating or light Stop before the new turn arrives
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);
    expect(useSessionStore.getState().runningSessionIds.has(SESSION_ID)).toBe(false);
    const preTurnProjection = projectTurns(
      useSessionStore.getState().messages,
      SESSION_ID,
      isSessionTurnActiveNow(SESSION_ID),
    );
    expect(preTurnProjection.turns).toHaveLength(1);
    expect(preTurnProjection.activeTurnIndex).toBe(-1);
    expect(preTurnProjection.turns[0].status).toBe('completed');

    // 2. Mirrored user message (with attachment) arrives on Tab B:
    emitAgentEvent({
      type: 'message',
      data: {
        id: 'user-2',
        role: 'user',
        content: "Second sync check: reply with exactly 'Kite is flying'.",
        timestamp: 300,
        attachments: [{ id: 'att-1', type: 'file', category: 'text', name: 'note.txt', path: '/tmp/note.txt' }],
      },
    });

    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    expect(useSessionStore.getState().runningSessionIds.has(SESSION_ID)).toBe(true);
    const userArrivedProjection = projectTurns(
      useSessionStore.getState().messages,
      SESSION_ID,
      isSessionTurnActiveNow(SESSION_ID),
    );
    expect(userArrivedProjection.turns).toHaveLength(2);
    expect(userArrivedProjection.turns[0].status).toBe('completed');
    expect(userArrivedProjection.turns[1].status).toBe('streaming');
    expect(userArrivedProjection.activeTurnIndex).toBe(1);
    expect(userArrivedProjection.turns[1].nodes[0].attachments).toHaveLength(1);

    // Duplicate user message replay with same id stays idempotent
    emitAgentEvent({
      type: 'message',
      data: {
        id: 'user-2',
        role: 'user',
        content: "Second sync check: reply with exactly 'Kite is flying'.",
        timestamp: 300,
        attachments: [{ id: 'att-1', type: 'file', category: 'text', name: 'note.txt', path: '/tmp/note.txt' }],
      },
    });
    expect(useSessionStore.getState().messages.filter((m) => m.id === 'user-2')).toHaveLength(1);

    // 3. turn_start + assistant commit + completion settle Turn 2 cleanly
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'turn-2', iteration: 1 } });
    emitAgentEvent({
      type: 'message',
      data: { id: 'assistant-2', role: 'assistant', content: 'Kite is flying', turnId: 'turn-2', timestamp: 380 },
    });
    emitAgentEvent({ type: 'agent_complete', data: null });
    act(() => {
      emit(IPC_CHANNELS.SESSION_UPDATED, {
        sessionId: SESSION_ID,
        updates: { status: 'completed', updatedAt: 400 },
      });
      emit(IPC_CHANNELS.SESSION_STATUS_UPDATE, {
        sessionId: SESSION_ID,
        status: 'idle',
        activeAgentCount: 0,
        contextHealth: null,
      });
    });

    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);
    const finalProjection = projectTurns(
      useSessionStore.getState().messages,
      SESSION_ID,
      isSessionTurnActiveNow(SESSION_ID),
    );
    expect(finalProjection.turns).toHaveLength(2);
    expect(finalProjection.activeTurnIndex).toBe(-1);
    expect(finalProjection.turns[0].status).toBe('completed');
    expect(finalProjection.turns[1].status).toBe('completed');
    expect(finalProjection.turns[1].nodes.some((n) => n.content === 'Kite is flying')).toBe(true);
  });

  it('never puts the previous finished reply into streaming state even if turn_start arrives without a user message', () => {
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });

    emitAgentEvent({ type: 'turn_start', data: { turnId: 'turn-orphan-2', iteration: 1 } });
    const projection = projectTurns(
      useSessionStore.getState().messages,
      SESSION_ID,
      isSessionTurnActiveNow(SESSION_ID),
    );
    expect(projection.turns).toHaveLength(1);
    expect(projection.turns[0].status).toBe('completed');
    expect(projection.activeTurnIndex).toBe(-1);
  });

  it('keeps an active multi-step tool turn streaming across iteration 2+ turn_start empty drafts', () => {
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });

    // Turn 2 is active and has completed iteration 1 tool execution; iteration 2 emits turn_start
    emitAgentEvent({
      type: 'message',
      data: { id: 'user-2', role: 'user', content: 'Read file and summarize', timestamp: 300 },
    });
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'iter-1', iteration: 1 } });
    useSessionStore.getState().updateMessage('iter-1', {
      toolCalls: [{
        id: 'tc-read-1',
        name: 'Read',
        arguments: { file_path: 'note.txt' },
        result: { toolCallId: 'tc-read-1', success: true, output: 'hello', duration: 5 },
      }],
    });
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'iter-2', iteration: 2 } });

    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    const projection = projectTurns(
      useSessionStore.getState().messages,
      SESSION_ID,
      isSessionTurnActiveNow(SESSION_ID),
    );
    expect(projection.turns).toHaveLength(2);
    expect(projection.turns[0].status).toBe('completed');
    expect(projection.turns[1].status).toBe('streaming');
    expect(projection.activeTurnIndex).toBe(1);
  });

  it('lights running state and flushes deferred runtime status on hidden meta turn_start (plan approval / loop)', async () => {
    const { bindInitializedSessionBroadcasts } = await import('../../../src/renderer/stores/sessionStoreBroadcasts');
    await bindInitializedSessionBroadcasts((s) => ({
      ...s,
      messageCount: s.messageCount ?? 0,
      turnCount: s.turnCount ?? 0,
    }));
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });

    useTerminalRunGuardStore.getState().markTerminal(SESSION_ID, 200);
    act(() => {
      emit(IPC_CHANNELS.SESSION_STATUS_UPDATE, {
        sessionId: SESSION_ID,
        status: 'running',
        activeAgentCount: 1,
        contextHealth: null,
      });
    });
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);

    // Hidden meta user prompt is turn-neutral, then isMeta turn_start lights the run immediately
    emitAgentEvent({
      type: 'message',
      data: { id: 'meta-user-1', role: 'user', content: 'Execute approved plan', isMeta: true, timestamp: 310 },
    });
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'meta-turn-1', iteration: 1, isMeta: true } });

    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    expect(useSessionStore.getState().runningSessionIds.has(SESSION_ID)).toBe(true);
  });

  it('defers sequence_gap snapshot reload past pre-persist task_start until the persisted user message arrives', () => {
    const snapshotSignals: Array<{ watermark: number; reason: string }> = [];
    const unsubSnapshot = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (signal) => {
      snapshotSignals.push({ watermark: signal.watermark, reason: signal.reason });
    });
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });

    // Turn 1 finished at seq=1; a post-turn background hook consumed seq=2 on the server.
    emitAgentEvent({ type: 'agent_complete', data: null });
    seq = 2; // next emitAgentEvent sends seq=3 (gap!)

    // Pre-persist task_start arrives at seq=3: must NOT trigger AGENT_STREAM_SNAPSHOT_REQUIRED yet
    emitAgentEvent({
      type: 'task_start',
      data: { taskId: 'task-gap', prompt: 'Next turn', sessionId: SESSION_ID, clientMessageId: 'u-gap' },
    });
    expect(snapshotSignals).toEqual([]);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);

    // Persisted user message arrives at seq=4: now snapshot reload fires AND Turn 2 lights cleanly
    emitAgentEvent({
      type: 'message',
      data: { id: 'u-gap', role: 'user', content: 'Next turn', timestamp: 500 },
    });
    expect(snapshotSignals).toEqual([{ watermark: 4, reason: 'sequence_gap' }]);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    unsubSnapshot?.();
  });
});
