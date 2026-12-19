// @vitest-environment jsdom
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, Session, StreamRecoverySnapshot } from '../../../src/shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { getApplicationRunRegistry } from '../../../src/host/app/applicationRunRegistry';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { STREAM_BREAK_SEGMENT_MARKER, persistStreamedPartialBeforeResend } from '../../../src/host/agent/runtime/contextAssembly/systemContextStack';
import { loadStreamSnapshot, saveStreamSnapshot } from '../../../src/host/session/streamSnapshot';
import { createTurnStreamSnapshotCapture } from '../../../src/host/session/turnStreamSnapshotCapture';
import { BackgroundRunEventFilter } from '../../../src/host/task/backgroundRunEventFilter';
import { createAgentRunSSEBatcher, resetAgentRunSSESequencesForTests } from '../../../src/web/helpers/agentRunSSEBatcher';
import { createHealthRouter } from '../../../src/web/routes/health';
import { broadcastSSE } from '../../../src/web/helpers/sse';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { getTurnThinkingSegments } from '../../../src/renderer/components/features/chat/ThinkingDigestBanner';
import { applyConversationStreamEvent } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { createStreamSnapshotRequiredHandler } from '../../../src/renderer/hooks/agent/streamSnapshotRehydrate';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { ipcService } from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { acceptTurnDeltaSeq, clearAllTurnSequencedDeltaBuffers, recordTurnSequencedDelta, useTurnWatermarks } from '../../../src/renderer/stores/streamTurnWatermark';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { mergeStreamSnapshotIntoMessages } from '../../../src/renderer/utils/streamRecoveryMessage';
import { applyStreamingMessageDeltasToProjection } from '../../../src/renderer/utils/streamingProjectionOverlay';

function makeSessionPayload(
  sessionId: string,
  user: Message,
  streamSnapshot: StreamRecoverySnapshot | null,
): Session & { messages: Message[]; activeRun: boolean } {
  return {
    id: sessionId,
    title: '流式恢复测试会话',
    modelConfig: {
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      apiKey: '',
      maxTokens: 8192,
    },
    createdAt: 1,
    updatedAt: 2,
    status: 'running',
    activeRun: true,
    messages: [user],
    ...(streamSnapshot ? { streamSnapshot } : {}),
  };
}

function projectedAssistantText(messages: Message[], sessionId: string): string {
  const projection = applyStreamingMessageDeltasToProjection(
    projectTurns(messages, sessionId, true),
    messages,
    useStreamingMessageAccumulatorStore.getState().entries,
  );
  return projection.turns[0]?.nodes
    .filter((node) => node.type === 'assistant_text')
    .map((node) => node.content)
    .join('') ?? '';
}

function projectedReasoningText(messages: Message[], sessionId: string): string {
  const projection = applyStreamingMessageDeltasToProjection(
    projectTurns(messages, sessionId, true),
    messages,
    useStreamingMessageAccumulatorStore.getState().entries,
  );
  const turn = projection.turns[0];
  return turn ? getTurnThinkingSegments(turn).map((segment) => segment.text).join('') : '';
}

describe('streamBodyRetention — sequence-watermarked snapshot recovery and gap healing', () => {
  const originalWindow = globalThis.window;
  let workspaceDir: string;
  let dataDir: string;
  let priorDataDir: string | undefined;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    workspaceDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-retention-ws-')));
    dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-retention-data-')));
    priorDataDir = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    clearAllTurnSequencedDeltaBuffers();
    useStreamingMessageAccumulatorStore.getState().consumeAll();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = originalWindow;
    cleanup();
    useStreamingMessageAccumulatorStore.getState().consumeAll();
    clearAllTurnSequencedDeltaBuffers();
    resetAgentRunSSESequencesForTests();
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    if (priorDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = priorDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('renders one streamed sentence when an active snapshot races the first content batch via production batching and retains legitimate repeated text at newer sequences', async () => {
    const sentence = '我先把四个页面依次抓下来，再逐页总结。';
    const user: Message = { id: 'u', role: 'user', content: '抓四个页面做汇总', timestamp: 1 };
    let messages = [user];
    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: renderHook(useTurnWatermarks).result.current.current,
      segmentRedirectByTurn: new Map(),
    };
    const emit = (type: string, data: unknown) => applyConversationStreamEvent(
      { type, data, sessionId: 's' } as AgentEvent,
      state,
      {
        getMessages: () => messages,
        setMessages: (next) => { messages = next; },
        addMessage: (message) => { messages.push(message); },
        updateMessage: (id, changes) => {
          messages = messages.map((m) => (m.id === id ? { ...m, ...changes } : m));
        },
        queueUpdate: () => { throw new Error('expected accumulator'); },
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
      },
    );

    // Produce real coalesced batches through production EventBatcher + saveStreamSnapshot/loadStreamSnapshot
    const registry = getApplicationRunRegistry();
    const runHandle = registry.start({ sessionId: 's', workspace: workspaceDir });
    cleanups.push(() => registry.unregister(runHandle.context.runId, runHandle));

    const batchedWireEvents: Array<{ type: string; data: unknown }> = [];
    const sseBatcher = createAgentRunSSEBatcher((type, data) => {
      batchedWireEvents.push({ type, data });
    }, 's');
    cleanups.push(() => sseBatcher.destroy());

    const baseDelta = { role: 'assistant' as const, path: 'content' as const, op: 'append' as const, messageId: 't', turnId: 't' };
    sseBatcher.emit({ type: 'message_delta', data: { ...baseDelta, text: '\n\n', deltaSeq: 72 } });
    sseBatcher.emit({ type: 'message_delta', data: { ...baseDelta, text: '我先把四个页面依次抓下来，', deltaSeq: 73 } });
    sseBatcher.emit({ type: 'message_delta', data: { ...baseDelta, text: '再', deltaSeq: 74 } });

    // Snapshot captured at seq 74 seals the pending batch at seq 74 so seq 75 cannot straddle it.
    saveStreamSnapshot({
      content: '\n\n我先把四个页面依次抓下来，再',
      reasoning: '',
      deltaSeq: 74,
      toolCalls: [],
      estimatedTokens: 5,
      timestamp: 2,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId: 's',
      runId: runHandle.context.runId,
      turnId: 't',
    });

    sseBatcher.emit({ type: 'message_delta', data: { ...baseDelta, text: '逐页总结。', deltaSeq: 75 } });
    sseBatcher.emit({ type: 'message_delta', data: { ...baseDelta, text: '\n\n', deltaSeq: 76 } });

    const sequenceTrace: string[] = [];
    emit('turn_start', { turnId: 't' });
    sequenceTrace.push(`before-read:wire=${String(batchedWireEvents.length)}:lastSeq=${String(state.lastDeltaSeqByTurn.get('t'))}`);

    const persistedSnapshot = loadStreamSnapshot({ workingDir: workspaceDir, sessionId: 's' });
    expect(persistedSnapshot?.deltaSeq).toBe(74);
    expect(batchedWireEvents).toHaveLength(2);
    sequenceTrace.push(
      `on-read:flushed=[${batchedWireEvents.map((e) => String((e.data as { deltaSeq?: number }).deltaSeq)).join(',')}]:snapshotSeq=${String(persistedSnapshot?.deltaSeq)}`,
    );

    const loaded = mergeStreamSnapshotIntoMessages([user], persistedSnapshot, true);
    messages = mergeSnapshotWithLiveTail(loaded, messages).messages;
    expect(state.lastDeltaSeqByTurn.get('t')).toBe(74);

    // Snapshot-ahead race: all batched increments (including seq 74 prefix and seq 75..76 suffix) arrive after hydration.
    for (const wireEvent of batchedWireEvents) {
      emit(wireEvent.type, wireEvent.data);
      sequenceTrace.push(
        `after-emit:${String((wireEvent.data as { deltaSeq?: number }).deltaSeq)}->lastSeq=${String(state.lastDeltaSeqByTurn.get('t'))}`,
      );
    }

    expect(sequenceTrace).toEqual([
      'before-read:wire=0:lastSeq=undefined',
      'on-read:flushed=[74,76]:snapshotSeq=74',
      'after-emit:74->lastSeq=74',
      'after-emit:76->lastSeq=76',
    ]);

    const projection = applyStreamingMessageDeltasToProjection(
      projectTurns(messages, 's', true),
      messages,
      useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={projection.turns[0]} sessionId="s" isLastTurn />);
    });
    const bodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
    expect(bodies).toHaveLength(1);
    const body = bodies[0].cloneNode(true) as Element;
    body.querySelectorAll('.sr-only').forEach((n) => n.remove());
    expect(body.textContent?.replace(/\s+/g, ' ').trim()).toBe(sentence);

    // Cover a legitimate repeated text chunk at a newer sequence (seq 77 > 76): must NOT be dropped.
    cleanup();
    emit('message_delta', { ...baseDelta, text: sentence, deltaSeq: 77 });
    const repeatedProjection = applyStreamingMessageDeltasToProjection(
      projectTurns(messages, 's', true),
      messages,
      useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={repeatedProjection.turns[0]} sessionId="s" isLastTurn />);
    });
    const repeatedBodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
    expect(repeatedBodies).toHaveLength(1);
    const repeatedBody = repeatedBodies[0].cloneNode(true) as Element;
    repeatedBody.querySelectorAll('.sr-only').forEach((n) => n.remove());
    expect(repeatedBody.textContent?.replace(/\s+/g, ' ').trim()).toBe(`${sentence} ${sentence}`);
  });

  it('seeds a late listener from hydration and never lowers its higher live sequence', () => {
    const user: Message = { id: 'u', role: 'user', content: 'test', timestamp: 1 };
    const loaded = mergeStreamSnapshotIntoMessages([user], {
      sessionId: 's', turnId: 't', deltaSeq: 74, content: 'A', reasoning: '',
      streamStatus: 'incomplete', stableForExecution: false, incompleteToolCallIds: [],
      toolCalls: [], estimatedTokens: 1, timestamp: 2, isFinal: false,
    }, true);
    const messages = mergeSnapshotWithLiveTail(loaded, [user]).messages;
    const live = renderHook(useTurnWatermarks).result.current.current;
    expect(live.get('t')).toBe(74);
    expect(acceptTurnDeltaSeq(live, 't', 75)).toBe(true);
    mergeSnapshotWithLiveTail(loaded, messages);
    expect(live.get('t')).toBe(75);
  });

  it('fills a missing increment on sequence_gap and appends subsequent live deltas without a hole before final-message replacement', async () => {
    const sessionId = 'session-seq-gap';
    const turnId = 'turn-seq-gap';
    const user: Message = { id: 'u-gap', role: 'user', content: '解释24条工作流', timestamp: 1 };

    saveStreamSnapshot({
      content: '第一段，缺失的第二段，',
      reasoning: '思考一，思考二，',
      deltaSeq: 2,
      toolCalls: [],
      estimatedTokens: 10,
      timestamp: 100,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: 'run-seq-gap',
      turnId,
    });

    const agentEventListeners: Array<(event: unknown) => void> = [];
    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });

    Object.assign(globalThis.window as unknown as Record<string, unknown>, {
      domainAPI: { invoke: mockDomainInvoke },
      codeAgentAPI: {
        invoke: vi.fn(async () => null),
        on: vi.fn((channel: string, cb: (event: unknown) => void) => {
          if (channel === IPC_CHANNELS.AGENT_EVENT) agentEventListeners.push(cb);
          return () => {};
        }),
        off: vi.fn(),
      },
    });

    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const streamState: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    const observedGapReasons: string[] = [];
    let pendingRehydrate: Promise<void> = Promise.resolve();
    const rehydrateHandler = createStreamSnapshotRequiredHandler({
      getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
      reloadSession: (id) => useSessionStore.getState().switchSession(id, { force: true }),
      now: () => 1_000,
      schedule: () => {},
    });

    const unsubEvents = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      applyConversationStreamEvent(event, streamState, {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      });
    });
    const unsubGap = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (signal) => {
      observedGapReasons.push(signal.reason);
      pendingRehydrate = rehydrateHandler(signal);
    });
    cleanups.push(() => {
      unsubEvents?.();
      unsubGap?.();
    });

    const emitTransportFrame = (frame: Record<string, unknown>) => {
      for (const listener of [...agentEventListeners]) listener(frame);
    };
    const epoch = 'http:seq-gap-epoch';

    // Transport seq 1: turn_start; seq 2: deltaSeq 1 ("第一段，") + reasoning;
    // Transport seq 3 (deltaSeq 2: "缺失的第二段，") is DROPPED;
    // Transport seq 4 (deltaSeq 3: "第三段，") triggers sequence_gap AND delivers synchronously before switchSession resolves!
    emitTransportFrame({ type: 'turn_start', streamEpoch: epoch, sessionId, seq: 1, data: { turnId } });
    emitTransportFrame({
      type: 'message_delta',
      streamEpoch: epoch,
      sessionId,
      seq: 2,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第一段，', turnId, messageId: turnId, deltaSeq: 1 },
    });
    emitTransportFrame({
      type: 'message_delta',
      streamEpoch: epoch,
      sessionId,
      seq: 4,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第三段，', turnId, messageId: turnId, deltaSeq: 3 },
    });

    expect(observedGapReasons).toEqual(['sequence_gap']);
    await pendingRehydrate;

    // Subsequent deltaSeq 4 appends seamlessly without a hole, and replayed deltaSeq <= 3 is dropped.
    emitTransportFrame({
      type: 'message_delta',
      streamEpoch: epoch,
      sessionId,
      seq: 5,
      data: { role: 'assistant', path: 'content', op: 'append', text: '缺失的第二段，', turnId, messageId: turnId, deltaSeq: 2 },
    });
    emitTransportFrame({
      type: 'message_delta',
      streamEpoch: epoch,
      sessionId,
      seq: 6,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第四段。', turnId, messageId: turnId, deltaSeq: 4 },
    });

    // Exact partial text BEFORE any final 'message' commit event:
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId))
      .toBe('第一段，缺失的第二段，第三段，第四段。');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId))
      .toBe('思考一，思考二，');
  });

  it('does not keep a second pre-recovery draft when deltas 1 and 3 arrive, 2 is lost, and the snapshot already covers 3', async () => {
    const sessionId = 'session-seq-gap-through-3';
    const turnId = 'turn-seq-gap-through-3';
    const user: Message = { id: 'u-gap-3', role: 'user', content: '解释24条工作流', timestamp: 1 };
    const covered = '第一段，缺失的第二段，第三段，';

    saveStreamSnapshot({
      content: covered,
      reasoning: '思考一，思考二，思考三，',
      deltaSeq: 3,
      toolCalls: [],
      estimatedTokens: 12,
      timestamp: 100,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: 'run-seq-gap-through-3',
      turnId,
    });

    const agentEventListeners: Array<(event: unknown) => void> = [];
    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    Object.assign(globalThis.window as unknown as Record<string, unknown>, {
      domainAPI: { invoke: mockDomainInvoke },
      codeAgentAPI: {
        invoke: vi.fn(async () => null),
        on: vi.fn((channel: string, cb: (event: unknown) => void) => {
          if (channel === IPC_CHANNELS.AGENT_EVENT) agentEventListeners.push(cb);
          return () => {};
        }),
        off: vi.fn(),
      },
    });
    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const streamState: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    let pendingRehydrate: Promise<void> = Promise.resolve();
    const rehydrateHandler = createStreamSnapshotRequiredHandler({
      getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
      reloadSession: (id) => useSessionStore.getState().switchSession(id, { force: true }),
      now: () => 1_000,
      schedule: () => {},
    });
    const unsubEvents = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      applyConversationStreamEvent(event, streamState, {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      });
    });
    const unsubGap = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (signal) => {
      pendingRehydrate = rehydrateHandler(signal);
    });
    cleanups.push(() => {
      unsubEvents?.();
      unsubGap?.();
    });
    const emitTransportFrame = (frame: Record<string, unknown>) => {
      for (const listener of [...agentEventListeners]) listener(frame);
    };
    const epoch = 'http:seq-gap-through-3';

    emitTransportFrame({ type: 'turn_start', streamEpoch: epoch, sessionId, seq: 1, data: { turnId } });
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 2,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第一段，', turnId, messageId: turnId, deltaSeq: 1 },
    });
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 4,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第三段，', turnId, messageId: turnId, deltaSeq: 3 },
    });
    await pendingRehydrate;
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 5,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第三段，', turnId, messageId: turnId, deltaSeq: 3 },
    });
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 6,
      data: { role: 'assistant', path: 'content', op: 'append', text: '第四段。', turnId, messageId: turnId, deltaSeq: 4 },
    });

    const messages = useSessionStore.getState().messages;
    const assistants = messages.filter((message) => message.role === 'assistant');
    expect(assistants.map((message) => message.id)).toEqual([turnId]);
    expect(assistants.some((message) => message.id.includes('pre-recovery'))).toBe(false);
    expect(projectedAssistantText(messages, sessionId)).toBe(`${covered}第四段。`);
    expect(projectedReasoningText(messages, sessionId)).toBe('思考一，思考二，思考三，');

    const projection = applyStreamingMessageDeltasToProjection(
      projectTurns(messages, sessionId, true),
      messages,
      useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={projection.turns[0]} sessionId={sessionId} isLastTurn />);
    });
    const bodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
    expect(bodies).toHaveLength(1);
    const body = bodies[0].cloneNode(true) as Element;
    body.querySelectorAll('.sr-only').forEach((node) => node.remove());
    expect(body.textContent?.replace(/\s+/g, ' ').trim()).toBe(`${covered}第四段。`);
  });

  it.each([
    ['while the session load is still in flight', 'load'],
    ['after the load returns but before the forced reload finishes', 'tasks'],
  ] as const)('renders one body when the next live delta lands %s after a replay gap', async (_label, gateAt) => {
    const sessionId = `session-gap-inflight-${gateAt}`;
    const turnId = `turn-gap-inflight-${gateAt}`;
    const user: Message = { id: `u-gap-inflight-${gateAt}`, role: 'user', content: '解释24条工作流', timestamp: 1 };
    const covered = '第一段，缺失的第二段，第三段，';

    saveStreamSnapshot({
      content: covered,
      reasoning: '',
      deltaSeq: 3,
      toolCalls: [],
      estimatedTokens: 12,
      timestamp: 100,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: `run-gap-inflight-${gateAt}`,
      turnId,
    });

    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    const agentEventListeners: Array<(event: unknown) => void> = [];
    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        if (gateAt === 'load') await gate;
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        if (gateAt === 'tasks') await gate;
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    Object.assign(globalThis.window as unknown as Record<string, unknown>, {
      domainAPI: { invoke: mockDomainInvoke },
      codeAgentAPI: {
        invoke: vi.fn(async () => null),
        on: vi.fn((channel: string, cb: (event: unknown) => void) => {
          if (channel === IPC_CHANNELS.AGENT_EVENT) agentEventListeners.push(cb);
          return () => {};
        }),
        off: vi.fn(),
      },
    });
    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const streamState: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    let pendingRehydrate: Promise<void> = Promise.resolve();
    const rehydrateHandler = createStreamSnapshotRequiredHandler({
      getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
      reloadSession: (id) => useSessionStore.getState().switchSession(id, { force: true }),
      now: () => 1_000,
      schedule: () => {},
    });
    const unsubEvents = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      applyConversationStreamEvent(event, streamState, {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      });
    });
    const unsubGap = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (signal) => {
      pendingRehydrate = rehydrateHandler(signal);
    });
    cleanups.push(() => {
      unsubEvents?.();
      unsubGap?.();
    });
    const epoch = `http:gap-inflight-${gateAt}`;
    const emitDelta = (seq: number, deltaSeq: number, text: string) => {
      for (const listener of [...agentEventListeners]) {
        listener({
          type: 'message_delta', streamEpoch: epoch, sessionId, seq,
          data: { role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq },
        });
      }
    };
    const renderedBodies = async (): Promise<string[]> => {
      cleanup();
      const messages = useSessionStore.getState().messages;
      const projection = applyStreamingMessageDeltasToProjection(
        projectTurns(messages, sessionId, true),
        messages,
        useStreamingMessageAccumulatorStore.getState().entries,
      );
      await act(async () => {
        render(<TurnCard turn={projection.turns[0]} sessionId={sessionId} isLastTurn />);
      });
      return Array.from(document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text')).map((node) => {
        const body = node.cloneNode(true) as Element;
        body.querySelectorAll('.sr-only').forEach((child) => child.remove());
        return body.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      });
    };

    for (const listener of [...agentEventListeners]) listener({ type: 'turn_start', streamEpoch: epoch, sessionId, seq: 1, data: { turnId } });
    emitDelta(2, 1, '第一段，');
    emitDelta(4, 3, '第三段，');
    await vi.waitFor(() => expect(mockDomainInvoke.mock.calls.some(([, action]) => action === (gateAt === 'load' ? 'load' : 'getSessionTasks'))).toBe(true));
    emitDelta(5, 4, '第四段，');
    const whileHydrating = await renderedBodies();
    openGate();
    await pendingRehydrate;
    const afterHydration = await renderedBodies();
    emitDelta(6, 5, '第五段。');
    const afterNextDelta = await renderedBodies();

    // Until the snapshot lands the hole is still visible, but never as a second body.
    expect({ whileHydrating, afterHydration, afterNextDelta }).toEqual({
      whileHydrating: ['第一段，第三段，第四段，'],
      afterHydration: [`${covered}第四段，`],
      afterNextDelta: [`${covered}第四段，第五段。`],
    });
  });

  it('merges a fresh renderer hydrated through 1 that loses 2, receives 3, force-recovers through 3, replays 3, and appends 4 without duplicating or regressing hydrated base', async () => {
    const sessionId = 'session-hydrated-base-gap-3';
    const turnId = 'turn-hydrated-base-gap-3';
    const runId = 'run-hydrated-base-gap-3';
    const user: Message = { id: 'u-hydrated-gap-3', role: 'user', content: '按序号恢复流式正文', timestamp: 1 };

    // Snapshot #1 on disk covers deltaSeq 1 ("甲，"): fresh renderer hydrates from snapshot #1
    // without ever seeing delta 1 as a live message_delta event.
    saveStreamSnapshot({
      content: '甲，',
      reasoning: '思甲，',
      deltaSeq: 1,
      streamSegment: 0,
      segmentBaseDeltaSeq: 0,
      toolCalls: [],
      estimatedTokens: 4,
      timestamp: 100,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId,
      turnId,
    });

    let overrideSnapshot: StreamRecoverySnapshot | undefined;
    const agentEventListeners: Array<(event: unknown) => void> = [];
    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        const snap = overrideSnapshot ?? loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    Object.assign(globalThis.window as unknown as Record<string, unknown>, {
      domainAPI: { invoke: mockDomainInvoke },
      codeAgentAPI: {
        invoke: vi.fn(async () => null),
        on: vi.fn((channel: string, cb: (event: unknown) => void) => {
          if (channel === IPC_CHANNELS.AGENT_EVENT) agentEventListeners.push(cb);
          return () => {};
        }),
        off: vi.fn(),
      },
    });
    useSessionStore.setState({
      sessions: [],
      currentSessionId: null,
      messages: [],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const streamState: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    let pendingRehydrate: Promise<void> = Promise.resolve();
    const rehydrateHandler = createStreamSnapshotRequiredHandler({
      getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
      reloadSession: (id) => useSessionStore.getState().switchSession(id, { force: true }),
      now: () => 2_000,
      schedule: () => {},
    });
    const unsubEvents = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      applyConversationStreamEvent(event, streamState, {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      });
    });
    const unsubGap = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, (signal) => {
      pendingRehydrate = rehydrateHandler(signal);
    });
    cleanups.push(() => {
      unsubEvents?.();
      unsubGap?.();
    });
    const emitTransportFrame = (frame: Record<string, unknown>) => {
      for (const listener of [...agentEventListeners]) listener(frame);
    };
    const epoch = 'http:hydrated-base-gap-3';

    // 1. Fresh renderer hydrates through deltaSeq 1 ("甲，"):
    await useSessionStore.getState().switchSession(sessionId);
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId)).toBe('甲，');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId)).toBe('思甲，');

    // Establish transport sequence cursor at seq 1 (replayed deltaSeq 1 is dropped by hydrated watermark 1):
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 1,
      data: { role: 'assistant', path: 'content', op: 'append', text: '甲，', turnId, messageId: turnId, deltaSeq: 1 },
    });

    // Host persists cumulative snapshot through deltaSeq 3 ("甲，乙，丙，"):
    saveStreamSnapshot({
      content: '甲，乙，丙，',
      reasoning: '思甲，思乙，思丙，',
      deltaSeq: 3,
      streamSegment: 0,
      segmentBaseDeltaSeq: 0,
      toolCalls: [],
      estimatedTokens: 12,
      timestamp: 200,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId,
      turnId,
    });

    // 2. Lose delta 2 (transport seq 2), receive delta 3 ("丙，", transport seq 3 -> sequence_gap)
    // and force recovery through 3:
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 3,
      data: { role: 'assistant', path: 'content', op: 'append', text: '丙，', turnId, messageId: turnId, deltaSeq: 3 },
    });
    await pendingRehydrate;

    // 3. Replay delta 3 (must drop) and append delta 4 ("丁。"):
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 4,
      data: { role: 'assistant', path: 'content', op: 'append', text: '丙，', turnId, messageId: turnId, deltaSeq: 3 },
    });
    emitTransportFrame({
      type: 'message_delta', streamEpoch: epoch, sessionId, seq: 5,
      data: { role: 'assistant', path: 'content', op: 'append', text: '丁。', turnId, messageId: turnId, deltaSeq: 4 },
    });

    const messagesAfterAppend4 = useSessionStore.getState().messages;
    const assistantsAfterAppend4 = messagesAfterAppend4.filter((message) => message.role === 'assistant');
    expect(assistantsAfterAppend4.map((message) => message.id)).toEqual([turnId]);
    expect(assistantsAfterAppend4.some((message) => message.id.includes('pre-recovery'))).toBe(false);
    expect(projectedAssistantText(messagesAfterAppend4, sessionId)).toBe('甲，乙，丙，丁。');
    expect(projectedReasoningText(messagesAfterAppend4, sessionId)).toBe('思甲，思乙，思丙，');

    const projection = applyStreamingMessageDeltasToProjection(
      projectTurns(messagesAfterAppend4, sessionId, true),
      messagesAfterAppend4,
      useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={projection.turns[0]} sessionId={sessionId} isLastTurn />);
    });
    const bodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
    expect(bodies).toHaveLength(1);
    const body = bodies[0].cloneNode(true) as Element;
    body.querySelectorAll('.sr-only').forEach((node) => node.remove());
    expect(body.textContent?.replace(/\s+/g, ' ').trim()).toBe('甲，乙，丙，丁。');

    // 4. Repeated recovery with an older snapshot (deltaSeq 1) keeps the hydrated base through 3 plus delta 4:
    const latestSnap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId })!;
    overrideSnapshot = { ...latestSnap, content: '甲，', reasoning: '思甲，', deltaSeq: 1 };
    await useSessionStore.getState().switchSession(sessionId, { force: true });
    overrideSnapshot = undefined;

    const messages = useSessionStore.getState().messages;
    expect(messages.filter((message) => message.role === 'assistant').map((message) => message.id)).toEqual([turnId]);
    expect(projectedAssistantText(messages, sessionId)).toBe('甲，乙，丙，丁。');
    expect(projectedReasoningText(messages, sessionId)).toBe('思甲，思乙，思丙，');
  });

  it('keeps a B2 pre-break segment by segment identity even when the numbered continuation snapshot contains the earlier chunk inside a longer sentence', async () => {
    const sessionId = 'session-b2-buffer';
    const turnId = 'turn-b2-buffer';
    const user: Message = { id: 'u-b2-buffer', role: 'user', content: '续写', timestamp: 1 };
    recordTurnSequencedDelta(turnId, 1, { content: '断点前半截正文。' });
    const snapshot = mergeStreamSnapshotIntoMessages([user], {
      sessionId,
      turnId,
      content: '续答第一句。',
      reasoning: '',
      deltaSeq: 8,
      streamSegment: 1,
      segmentBaseDeltaSeq: 1,
      toolCalls: [],
      estimatedTokens: 4,
      timestamp: 30,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    }, true);
    const merged = mergeSnapshotWithLiveTail(snapshot, [
      user,
      {
        id: turnId,
        role: 'assistant',
        content: '断点前半截正文。',
        timestamp: 20,
        metadata: { correlation: { turnId } },
      },
    ]).messages;
    expect(merged.filter((message) => message.role === 'assistant').map((message) => message.content)).toEqual([
      '断点前半截正文。',
      '续答第一句。',
    ]);

    // Extended B2 case through real host TurnState + createTurnStreamSnapshotCapture:
    // Continuation contains the exact pre-break chunk ("断点前半截正文。") inside a longer sentence.
    const overlapSessionId = 'session-b2-overlap';
    const overlapTurnId = 'turn-b2-overlap';
    const hostTurn = new TurnState();
    hostTurn.beginRun('续写');
    hostTurn.beginTurn(overlapTurnId, 'span-b2-overlap');
    const capture = createTurnStreamSnapshotCapture({
      sessionId: overlapSessionId,
      runId: 'run-b2-overlap',
      workingDirectory: workspaceDir,
      turn: hostTurn,
    });
    cleanups.push(() => capture.dispose());

    // Pre-break segment 0 emits deltaSeq 1 ("断点前半截正文。") to both host and renderer:
    const preBreakSeq = hostTurn.recordEmittedMessageDelta('content', '断点前半截正文。');
    expect(preBreakSeq).toBe(1);
    recordTurnSequencedDelta(overlapTurnId, preBreakSeq, { content: '断点前半截正文。' });

    // Host hits B2 break (persistStreamedPartialBeforeResend -> resetStreamedContent) while browser missed stream_reconnecting:
    hostTurn.resetStreamedContent();
    for (const chunk of ['补', '充', '说', '明', '：', '断点', '前半截正文。']) {
      hostTurn.recordEmittedMessageDelta('content', chunk);
    }
    expect(hostTurn.messageDeltaSeq).toBe(8);
    capture.onSnapshot({
      content: '补充说明：断点前半截正文。',
      reasoning: '',
      toolCalls: [],
      estimatedTokens: 10,
      timestamp: 40,
      isFinal: false,
    });

    const capturedOverlapSnapshot = loadStreamSnapshot({
      workingDir: workspaceDir,
      sessionId: overlapSessionId,
    });
    expect(capturedOverlapSnapshot).toMatchObject({
      turnId: overlapTurnId,
      content: '补充说明：断点前半截正文。',
      deltaSeq: 8,
      streamSegment: 1,
      segmentBaseDeltaSeq: 1,
    });

    const overlapRecovery = mergeStreamSnapshotIntoMessages([user], capturedOverlapSnapshot, true);
    const overlapMerged = mergeSnapshotWithLiveTail(overlapRecovery, [
      user,
      {
        id: overlapTurnId,
        role: 'assistant',
        content: '断点前半截正文。',
        timestamp: 20,
        metadata: { correlation: { turnId: overlapTurnId } },
      },
    ]).messages;
    expect(overlapMerged.filter((message) => message.role === 'assistant').map((message) => message.content)).toEqual([
      '断点前半截正文。',
      '补充说明：断点前半截正文。',
    ]);

    const overlapProjection = applyStreamingMessageDeltasToProjection(
      projectTurns(overlapMerged, overlapSessionId, true),
      overlapMerged,
      useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={overlapProjection.turns[0]} sessionId={overlapSessionId} isLastTurn />);
    });
    const renderedSegments = Array.from(
      document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text'),
    ).map((el) => {
      const clone = el.cloneNode(true) as Element;
      clone.querySelectorAll('.sr-only').forEach((n) => n.remove());
      return clone.textContent?.replace(/\s+/g, ' ').trim();
    });
    expect(renderedSegments).toEqual([
      '断点前半截正文。',
      '补充说明：断点前半截正文。',
    ]);
  });

  it.each([
    { hydrated: false, persisted: false },
    { hydrated: true, persisted: false },
    { hydrated: true, persisted: true },
  ])('splits a missed B2 redirect during forced reload ($hydrated, $persisted)', async ({ hydrated, persisted }) => {
    const sessionId = 'session-missed-b2';
    const turnId = 'turn-missed-b2';
    const user: Message = { id: 'u', role: 'user', content: '续写', timestamp: 1 };
    const first = '断点前半截正文。';
    const continuation = '补充说明：断点前半截正文。';
    const snapshot: StreamRecoverySnapshot = {
      streamStatus: 'incomplete', stableForExecution: false, incompleteToolCallIds: [],
      sessionId, turnId, runId: 'run-b2', content: continuation, reasoning: '', deltaSeq: 8,
      streamSegment: 1, segmentBaseDeltaSeq: 1, isFinal: false, timestamp: 30,
      toolCalls: [], estimatedTokens: 10,
    };
    const base = hydrated ? {
      ...snapshot, streamSegment: 0, segmentBaseDeltaSeq: 0, content: first, reasoning: '思', deltaSeq: 1,
    } : null;
    let release!: () => void;
    let notify!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const requested = new Promise<void>(resolve => { notify = resolve; });
    let reload = false;
    Object.assign(window, { domainAPI: { invoke: async (domain: string, action: string) => {
      if (domain !== IPC_DOMAINS.SESSION || action !== 'load') return { success: true, data: [] };
      if (reload) {
        notify();
        await pending;
      }
      const data = makeSessionPayload(sessionId, user, reload ? snapshot : base);
      if (reload && persisted) data.messages.push({
        id: 'db-partial', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 },
        content: first + '\n\n[连接中断 — 部分回答已保留]',
      });
      return { success: true, data };
    } } });
    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [], streamSnapshot: null });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    const store = useSessionStore.getState;
    await store().switchSession(sessionId);
    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: turnId, committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(), segmentRedirectByTurn: new Map(),
    };
    const emit = (deltaSeq: number, text: string, path = 'content') => applyConversationStreamEvent({
      type: 'message_delta', sessionId,
      data: { role: 'assistant', path, op: 'append', text, turnId, messageId: turnId, deltaSeq },
    } as AgentEvent, state, {
      addMessage: store().addMessage, updateMessage: store().updateMessage,
      appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
      setMessages: store().setMessages, getMessages: () => store().messages, queueUpdate: () => {},
    });
    if (!hydrated) store().addMessage({ id: turnId, role: 'assistant', content: '', timestamp: 2 });
    emit(1, first);
    reload = true;
    const loading = store().switchSession(sessionId, { force: true });
    await requested;
    emit(2, '补');
    expect(projectedAssistantText(store().messages, sessionId)).toBe(first + '补');
    if (hydrated) {
      emit(9, '补');
      emit(10, '思', 'reasoning');
    }
    release();
    await loading;
    emit(8, '前半截正文。');
    emit(9, '补');
    const messages = store().messages;
    const projection = applyStreamingMessageDeltasToProjection(
      projectTurns(messages, sessionId, true), messages, useStreamingMessageAccumulatorStore.getState().entries,
    );
    await act(async () => {
      render(<TurnCard turn={projection.turns[0]} sessionId={sessionId} isLastTurn />);
    });
    const bodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
    expect(Array.from(bodies, el => {
      const clone = el.cloneNode(true) as Element;
      clone.querySelectorAll('.sr-only').forEach(node => node.remove());
      return clone.textContent?.trim();
    })).toEqual([first, continuation + '补']);
    if (persisted) expect(messages.filter(m => m.role === 'assistant').map(m => m.id)).toEqual(['db-partial', turnId]);
    if (hydrated) expect(messages.filter(m => m.role === 'assistant').map(m => m.reasoning)).toEqual(['思', '思']);
  });

  describe('host segment identity through forced recovery', () => {
    const renderTurnBodies = async (sessionId: string): Promise<string[]> => {
      cleanup();
      const messages = useSessionStore.getState().messages;
      const projection = applyStreamingMessageDeltasToProjection(
        projectTurns(messages, sessionId, true),
        messages,
        useStreamingMessageAccumulatorStore.getState().entries,
      );
      await act(async () => {
        render(<TurnCard turn={projection.turns[0]} sessionId={sessionId} isLastTurn />);
      });
      return Array.from(document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text'), (node) => {
        const clone = node.cloneNode(true) as Element;
        clone.querySelectorAll('.sr-only').forEach((child) => child.remove());
        return clone.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      });
    };

    const setUpRenderer = (sessionId: string, user: Message, loadPayload: () => Promise<unknown>) => {
      Object.assign(window, {
        domainAPI: {
          invoke: async (domain: string, action: string) => (
            domain === IPC_DOMAINS.SESSION && action === 'load'
              ? { success: true, data: await loadPayload() }
              : { success: true, data: [] }
          ),
        },
      });
      useSessionStore.setState({
        sessions: [],
        currentSessionId: sessionId,
        messages: [user],
        todos: [],
        sessionTasks: [],
        streamSnapshot: null,
        isLoading: false,
        isHydratingSession: false,
        error: null,
      });
      useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
      useTaskStore.setState({ sessionStates: {} });
      const state: Parameters<typeof applyConversationStreamEvent>[1] = {
        currentTurnMessageId: null,
        committedAssistantMessageIds: new Set(),
        lastDeltaSeqByTurn: new Map(),
        segmentRedirectByTurn: new Map(),
      };
      let segmentCounter = 0;
      const store = useSessionStore.getState;
      const emit = (type: string, data: unknown) => applyConversationStreamEvent({ type, data, sessionId } as AgentEvent, state, {
        addMessage: (m) => store().addMessage(m),
        updateMessage: (id, u) => store().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => store().setMessages(m),
        getMessages: () => store().messages,
        queueUpdate: () => {},
        generateId: () => `seg-${String(++segmentCounter)}`,
      });
      // Same flush the production hook runs before stream_reconnecting.
      const flush = (id: string) => {
        const buffered = useStreamingMessageAccumulatorStore.getState().consumeDelta(id);
        if (!buffered) return;
        const message = store().messages.find((m) => m.id === id);
        store().updateMessage(id, {
          content: (message?.content || '') + buffered.contentDelta,
          ...(buffered.reasoningDelta ? { reasoning: (message?.reasoning || '') + buffered.reasoningDelta } : {}),
        });
      };
      return { state, emit, flush, store };
    };

    it('keeps a newer live delta when a thinking-only retry leaves segment 0 with a nonzero base', async () => {
      const sessionId = 'session-seg0-retry-base';
      const turnId = 'turn-seg0-retry-base';
      const user: Message = { id: 'u-seg0', role: 'user', content: '写交接', timestamp: 1 };
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-seg0');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-seg0', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());

      // Thinking only, then a retry: no body was shown, so the host stays on segment 0 and only moves its base.
      hostTurn.recordEmittedMessageDelta('reasoning', '想一');
      hostTurn.recordEmittedMessageDelta('reasoning', '想二');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', 'A段。');
      capture.onSnapshot({ content: 'A段。', reasoning: '', toolCalls: [], estimatedTokens: 3, timestamp: 40, isFinal: false });
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({
        turnId, deltaSeq: 3, streamSegment: 0, segmentBaseDeltaSeq: 2, content: 'A段。',
      });

      let snapshotRead!: () => void;
      const read = new Promise<void>((resolve) => { snapshotRead = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { emit } = setUpRenderer(sessionId, user, async () => {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        snapshotRead();
        await gate;
        return makeSessionPayload(sessionId, user, snap);
      });
      const delta = (deltaSeq: number, text: string, path = 'content') => emit('message_delta', {
        role: 'assistant', path, op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });

      emit('turn_start', { turnId });
      delta(1, '想一', 'reasoning');
      delta(2, '想二', 'reasoning');
      delta(3, 'A段。');
      const loading = useSessionStore.getState().switchSession(sessionId, { force: true });
      await read;
      hostTurn.recordEmittedMessageDelta('content', 'B段。');
      delta(4, 'B段。');
      release();
      await loading;

      expect(await renderTurnBodies(sessionId)).toEqual(['A段。B段。']);
      delta(4, 'B段。');
      delta(5, 'C段。');
      expect(await renderTurnBodies(sessionId)).toEqual(['A段。B段。C段。']);
    });

    it('pairs the current continuation draft by its own segment after two persisted B2 breaks', async () => {
      const sessionId = 'session-double-b2';
      const turnId = 'turn-double-b2';
      const user: Message = { id: 'u-double-b2', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-double-b2');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-double-b2', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());

      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '乙段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '丙段');
      capture.onSnapshot({ content: '丙段', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({
        turnId, deltaSeq: 3, streamSegment: 2, segmentBaseDeltaSeq: 2, content: '丙段',
      });

      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        data.messages.push(
          { id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 }, content: `甲段。${marker}` },
          { id: 'db-partial-1', role: 'assistant', timestamp: 21, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 2 }, content: `乙段。${marker}` },
        );
        return data;
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });

      emit('turn_start', { turnId });
      delta(1, '甲段。');
      flush(turnId);
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      delta(2, '乙段。');
      flush('seg-1');
      emit('stream_reconnecting', { turnId, attempt: 2, maxReconnects: 3, segment: 'b2' });
      delta(3, '丙段');
      expect(store().messages.filter((m) => m.role === 'assistant').map((m) => m.id)).toEqual([turnId, 'seg-1', 'seg-2']);

      await store().switchSession(sessionId, { force: true });
      delta(4, '续。');

      expect(store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content])).toEqual([
        ['db-partial-0', `甲段。${marker}`],
        ['db-partial-1', `乙段。${marker}`],
        ['seg-2', '丙段'],
      ]);
      // Fold the pending delta in, as the hook's flush tick does, before reading the settled bodies.
      flush('seg-2');
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。', '丙段续。']);
    });

    it('freezes a B2 draft at the host boundary when only the second split was missed', async () => {
      const sessionId = 'session-missed-second-b2';
      const turnId = 'turn-missed-second-b2';
      const user: Message = { id: 'u-missed-second-b2', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-missed-second-b2');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-missed-second-b2', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());

      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '乙段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '丙段');
      capture.onSnapshot({ content: '丙段', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });

      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        data.messages.push(
          { id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 }, content: `甲段。${marker}` },
          { id: 'db-partial-1', role: 'assistant', timestamp: 21, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 2 }, content: `乙段。${marker}` },
        );
        return data;
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });
      const assistants = () => store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content]);

      emit('turn_start', { turnId });
      delta(1, '甲段。');
      flush(turnId);
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      delta(2, '乙段。');
      // The second stream_reconnecting never arrives, so seq 3 still lands in seg-1.
      delta(3, '丙段');
      flush('seg-1');
      expect(assistants()).toEqual([[turnId, '甲段。'], ['seg-1', '乙段。丙段']]);

      await store().switchSession(sessionId, { force: true });
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。', '丙段']);
      const afterFirstLoad = [
        ['db-partial-0', `甲段。${marker}`],
        ['db-partial-1', `乙段。${marker}`],
        ['seg-1', '丙段'],
      ];
      expect(assistants()).toEqual(afterFirstLoad);

      // The same active snapshot is force-loaded again: seg-1 already holds host segment 2
      // and carries no streamResumeNote, so the second load must still hand the body back to seg-1.
      await store().switchSession(sessionId, { force: true });
      expect(assistants()).toEqual(afterFirstLoad);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。', '丙段']);

      delta(3, '丙段');
      delta(4, '续。');
      flush('seg-1');
      expect(assistants()).toEqual([
        ['db-partial-0', `甲段。${marker}`],
        ['db-partial-1', `乙段。${marker}`],
        ['seg-1', '丙段续。'],
      ]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。', '丙段续。']);
    });

    it('keeps a split that lands during the forced reload as its own segment and stops the snapshot segment at the split', async () => {
      const sessionId = 'session-split-during-load';
      const turnId = 'turn-split-during-load';
      const user: Message = { id: 'u-split-during-load', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-split-during-load');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-split-during-load', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());
      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '乙段。');
      capture.onSnapshot({ content: '乙段。', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });

      let snapshotRead!: () => void;
      const read = new Promise<void>((resolve) => { snapshotRead = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        data.messages.push({ id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 }, content: `甲段。${marker}` });
        snapshotRead();
        await gate;
        return data;
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });
      const assistants = () => store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content]);

      emit('turn_start', { turnId });
      delta(1, '甲段。');
      flush(turnId);
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      delta(2, '乙段。');
      const loading = store().switchSession(sessionId, { force: true });
      await read;
      // After the host read: segment 1 grows, then breaks again into segment 2.
      delta(3, '乙续。');
      flush('seg-1');
      emit('stream_reconnecting', { turnId, attempt: 2, maxReconnects: 3, segment: 'b2' });
      delta(4, '丙段。');
      release();
      await loading;

      flush('seg-1');
      flush('seg-2');
      expect(assistants()).toEqual([
        ['db-partial-0', `甲段。${marker}`],
        ['seg-1', '乙段。乙续。'],
        ['seg-2', '丙段。'],
      ]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。', '丙段。']);

      delta(4, '丙段。');
      delta(5, '丙续。');
      flush('seg-2');
      expect(assistants()).toEqual([
        ['db-partial-0', `甲段。${marker}`],
        ['seg-1', '乙段。乙续。'],
        ['seg-2', '丙段。丙续。'],
      ]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。', '丙段。丙续。']);
    });

    it('keeps an earlier segment whose break row is not saved yet, then yields it to the saved row on the next load', async () => {
      const sessionId = 'session-break-not-saved';
      const turnId = 'turn-break-not-saved';
      const user: Message = { id: 'u-break-not-saved', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-break-not-saved');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-break-not-saved', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());
      hostTurn.recordEmittedMessageDelta('reasoning', '先想。');
      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      hostTurn.resetStreamedContent();
      hostTurn.recordEmittedMessageDelta('content', '乙段。');
      capture.onSnapshot({ content: '乙段。', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });

      let breakSaved = false;
      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        if (breakSaved) data.messages.push({ id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 2 }, content: `甲段。${marker}` });
        return data;
      });
      const delta = (deltaSeq: number, text: string, path = 'content') => emit('message_delta', {
        role: 'assistant', path, op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });
      const assistants = () => store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content, m.reasoning ?? '']);

      emit('turn_start', { turnId });
      delta(1, '先想。', 'reasoning');
      delta(2, '甲段。');
      flush(turnId);
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      delta(3, '乙段。');
      flush('seg-1');

      // The load read the messages before the break row was written: segment 0 stays as the page's draft.
      await store().switchSession(sessionId, { force: true });
      expect(assistants()).toEqual([[turnId, '甲段。', '先想。'], ['seg-1', '乙段。', '']]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。']);

      breakSaved = true;
      await store().switchSession(sessionId, { force: true });
      delta(4, '乙续。');
      flush('seg-1');
      expect(assistants()).toEqual([
        ['db-partial-0', `甲段。${marker}`, '先想。'],
        ['seg-1', '乙段。乙续。', ''],
      ]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。']);
    });

    it('starts the next segment after a saved break when the snapshot file still describes the broken segment', async () => {
      const sessionId = 'session-stale-segment';
      const turnId = 'turn-stale-segment';
      const user: Message = { id: 'u-stale-segment', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-stale-segment');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-stale-segment', workingDirectory: workspaceDir, turn: hostTurn });
      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      capture.onSnapshot({ content: '甲段。', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });
      // Loop-level network retry: the failed call's capture is gone and the break row is saved
      // before the retried call writes its first snapshot.
      capture.dispose();
      hostTurn.resetStreamedContent();
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({ turnId, deltaSeq: 1, streamSegment: 0 });

      let snapshotRead!: () => void;
      const read = new Promise<void>((resolve) => { snapshotRead = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        data.messages.push({ id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 }, content: `甲段。${marker}` });
        snapshotRead();
        await gate;
        return data;
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });
      const assistants = () => store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content]);

      emit('turn_start', { turnId });
      delta(1, '甲段。');
      flush(turnId);
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      const loading = store().switchSession(sessionId, { force: true });
      await read;
      delta(2, '乙段。');
      release();
      await loading;

      flush('seg-1');
      expect(assistants()).toEqual([['db-partial-0', `甲段。${marker}`], ['seg-1', '乙段。']]);
      delta(1, '甲段。');
      delta(3, '乙续。');
      flush('seg-1');
      expect(assistants()).toEqual([['db-partial-0', `甲段。${marker}`], ['seg-1', '乙段。乙续。']]);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。']);
    });

    it('keeps the continuation after a saved break when the split event was missed and the snapshot file still describes the broken segment', async () => {
      const sessionId = 'session-stale-missed-split';
      const turnId = 'turn-stale-missed-split';
      const user: Message = { id: 'u-stale-missed-split', role: 'user', content: '写交接', timestamp: 1 };
      const marker = '\n\n[连接中断 — 部分回答已保留]';
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-stale-missed-split');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-stale-missed-split', workingDirectory: workspaceDir, turn: hostTurn });
      hostTurn.recordEmittedMessageDelta('content', '甲段。');
      capture.onSnapshot({ content: '甲段。', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });
      // The failed call's capture is gone; the break row (through seq 1) is saved before the retried call writes a snapshot.
      capture.dispose();
      hostTurn.resetStreamedContent();
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({ turnId, deltaSeq: 1, streamSegment: 0 });

      let snapshotRead!: () => void;
      const read = new Promise<void>((resolve) => { snapshotRead = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        data.messages.push({ id: 'db-partial-0', role: 'assistant', timestamp: 20, metadata: { correlation: { turnId }, streamBreakDeltaSeq: 1 }, content: `甲段。${marker}` });
        snapshotRead();
        await gate;
        return data;
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });

      emit('turn_start', { turnId });
      delta(1, '甲段。');
      flush(turnId);
      // stream_reconnecting never arrives: seq 2 still lands in the original draft.
      const loading = store().switchSession(sessionId, { force: true });
      await read;
      delta(2, '乙段。');
      release();
      await loading;

      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。']);
      delta(2, '乙段。');
      delta(3, '乙续。');
      // Read before the hook's flush tick too: the saved segment stays on screen while the continuation streams.
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。']);
      flush(turnId);
      expect(await renderTurnBodies(sessionId)).toEqual(['甲段。', '乙段。乙续。']);
    });

    it('keeps the continuation when a break saves a half sentence that never reached the page and the host segment stays at 0', async () => {
      const sessionId = 'session-half-sentence-break';
      const turnId = 'turn-half-sentence-break';
      const user: Message = { id: 'u-half-sentence-break', role: 'user', content: '写交接', timestamp: 1 };
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-half-sentence-break');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-half-sentence-break', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());
      hostTurn.recordEmittedMessageDelta('reasoning', '先想。');
      // The first sentence is still in the narration hold: the provider text exists, nothing was emitted.
      hostTurn.appendStreamedContent('首句还没说完');
      const saved: Message[] = [];
      await persistStreamedPartialBeforeResend({
        runtime: { turn: hostTurn, sessionId, persistMessage: async (message: Message) => { saved.push(message); } },
        generateId: () => 'db-partial-0',
      } as unknown as ContextAssemblyCtx, STREAM_BREAK_SEGMENT_MARKER, '断流续接：test');
      expect(saved).toMatchObject([{ id: 'db-partial-0', metadata: { streamBreakDeltaSeq: 1 } }]);
      expect(hostTurn.streamSegment).toBe(0);
      hostTurn.recordEmittedMessageDelta('content', '续答第一句。');
      capture.onSnapshot({ content: '续答第一句。', reasoning: '', toolCalls: [], estimatedTokens: 3, timestamp: 40, isFinal: false });
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({
        turnId, deltaSeq: 2, streamSegment: 0, segmentBaseDeltaSeq: 1, content: '续答第一句。',
      });

      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const data = makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }));
        // The session store stamps the turn's correlation on persisted assistant rows.
        data.messages.push({ ...saved[0], metadata: { ...saved[0].metadata, correlation: { turnId } } });
        return data;
      });
      const delta = (deltaSeq: number, text: string, path = 'content') => emit('message_delta', {
        role: 'assistant', path, op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });
      const assistants = () => store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content, m.reasoning ?? '']);

      emit('turn_start', { turnId });
      delta(1, '先想。', 'reasoning');
      // The draft has no body yet, so the page does not split on this signal.
      emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 3, segment: 'b2' });
      delta(2, '续答第一句。');
      flush(turnId);
      expect(assistants()).toEqual([[turnId, '续答第一句。', '先想。']]);

      await store().switchSession(sessionId, { force: true });
      expect(assistants()).toEqual([
        ['db-partial-0', `首句还没说完${STREAM_BREAK_SEGMENT_MARKER}`, '先想。'],
        [turnId, '续答第一句。', ''],
      ]);
      expect(await renderTurnBodies(sessionId)).toEqual(['首句还没说完', '续答第一句。']);

      delta(2, '续答第一句。');
      delta(3, '续答第二句。');
      flush(turnId);
      expect(await renderTurnBodies(sessionId)).toEqual(['首句还没说完', '续答第一句。续答第二句。']);
    });

    it('keeps the tool calls of a snapshot that has no body delta yet', async () => {
      const sessionId = 'session-tool-only-snapshot';
      const turnId = 'turn-tool-only-snapshot';
      const user: Message = { id: 'u-tool-only-snapshot', role: 'user', content: '读周报', timestamp: 1 };
      const hostTurn = new TurnState();
      hostTurn.beginRun('读周报');
      hostTurn.beginTurn(turnId, 'span-tool-only-snapshot');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-tool-only-snapshot', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());
      // Only the tool call's arguments have streamed: no message_delta was sent yet.
      capture.onSnapshot({
        content: '', reasoning: '', estimatedTokens: 4, timestamp: 40, isFinal: false,
        toolCalls: [{ id: 'call-read-1', name: 'Read', arguments: '{"file_path":"项目周报.md"' }],
      });
      expect(loadStreamSnapshot({ workingDir: workspaceDir, sessionId })).toMatchObject({
        turnId, deltaSeq: 0, segmentBaseDeltaSeq: 0, toolCalls: [{ id: 'call-read-1', name: 'Read' }],
      });

      const { emit, store } = setUpRenderer(sessionId, user, async () => (
        makeSessionPayload(sessionId, user, loadStreamSnapshot({ workingDir: workspaceDir, sessionId }))
      ));
      const toolRows = () => store().messages.filter((m) => m.role === 'assistant')
        .map((m) => [m.id, (m.toolCalls ?? []).map((call) => [call.id, call.name, call.arguments])]);

      emit('turn_start', { turnId });
      await store().switchSession(sessionId, { force: true });
      expect(toolRows()).toEqual([[turnId, [['call-read-1', 'Read', { file_path: '项目周报.md' }]]]]);

      // A page opened fresh on the running session gets the same tool row.
      useSessionStore.setState({ currentSessionId: null, messages: [] });
      await store().switchSession(sessionId);
      expect(toolRows()).toEqual([[turnId, [['call-read-1', 'Read', { file_path: '项目周报.md' }]]]]);
    });

    it('drops a stale numbered snapshot when the same turn reply is committed during the forced reload', async () => {
      const sessionId = 'session-commit-during-reload';
      const turnId = 'turn-commit-during-reload';
      const user: Message = { id: 'u-commit-during-reload', role: 'user', content: '写交接', timestamp: 1 };
      const hostTurn = new TurnState();
      hostTurn.beginRun('写交接');
      hostTurn.beginTurn(turnId, 'span-commit-during-reload');
      const capture = createTurnStreamSnapshotCapture({ sessionId, runId: 'run-commit-during-reload', workingDirectory: workspaceDir, turn: hostTurn });
      cleanups.push(() => capture.dispose());
      hostTurn.recordEmittedMessageDelta('content', 'A段。');
      capture.onSnapshot({ content: 'A段。', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 40, isFinal: false });

      let snapshotRead!: () => void;
      const read = new Promise<void>((resolve) => { snapshotRead = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const { emit, flush, store } = setUpRenderer(sessionId, user, async () => {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        snapshotRead();
        await gate;
        return makeSessionPayload(sessionId, user, snap);
      });
      const delta = (deltaSeq: number, text: string) => emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      });

      emit('turn_start', { turnId });
      delta(1, 'A段。');
      delta(2, 'B段。');
      const loading = store().switchSession(sessionId, { force: true });
      await read;
      flush(turnId);
      emit('message', {
        id: 'db-final', role: 'assistant', content: 'A段。B段。', timestamp: 50, turnId,
        metadata: { correlation: { turnId } },
      });
      expect(store().messages.filter((m) => m.role === 'assistant').map((m) => m.id)).toEqual(['db-final']);
      release();
      await loading;

      expect(store().messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content])).toEqual([['db-final', 'A段。B段。']]);
      expect(await renderTurnBodies(sessionId)).toEqual(['A段。B段。']);
    });
  });

  it('fills a missing increment on replay_gap via real /api/events SSE reconnect and appends subsequent text without a hole before final-message replacement', async () => {
    const sessionId = 'session-replay-gap';
    const turnId = 'turn-replay-gap';
    const user: Message = { id: 'u-replay', role: 'user', content: '输出两项上线前提', timestamp: 1 };

    const app = express();
    app.use('/api', createHealthRouter({
      handlers: new Map(),
      getBuildInfo: () => null,
      getPersistenceHealth: () => ({ status: 'ready', mode: 'sqlite' }) as never,
      getDurableRunReady: () => true,
    }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => { server.close(); });
    const port = (server.address() as { port: number }).port;

    const readFirstConnectedFrame = async (query: string): Promise<{ channel: string; args: Record<string, unknown> }> => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/events${query}`, { signal: controller.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const dataLine = buffer.split('\n').find((line) => line.startsWith('data: '));
          if (dataLine) {
            return JSON.parse(dataLine.slice('data: '.length)) as { channel: string; args: Record<string, unknown> };
          }
        }
      } finally {
        controller.abort();
      }
      throw new Error('missing connected SSE frame');
    };

    const initialConnected = await readFirstConnectedFrame('');
    const streamEpoch = String(initialConnected.args.streamEpoch);
    const staleCursor = Number(initialConnected.args.seq);

    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: { invoke: vi.fn(async () => null), on: vi.fn(() => () => {}), off: vi.fn() },
    };

    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const streamState: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    const emit = (type: string, data: unknown) => applyConversationStreamEvent(
      { type, data, sessionId } as AgentEvent,
      streamState,
      {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      },
    );

    emit('turn_start', { turnId });
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '前提一：鉴权灰度和',
      turnId,
      messageId: turnId,
      deltaSeq: 1,
    });

    // While client SSE is disconnected, host emits deltaSeq 2 & 3, writes snapshot up to deltaSeq 3,
    // and broadcasts enough global frames to evict staleCursor so reconnect hits real replay_gap.
    saveStreamSnapshot({
      content: '前提一：鉴权灰度和回滚预案；前提二：值班巡检',
      reasoning: '',
      deltaSeq: 3,
      toolCalls: [],
      estimatedTokens: 16,
      timestamp: 200,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: 'run-replay-gap',
      turnId,
    });
    for (let i = 0; i < 270; i++) {
      broadcastSSE('status:tick', { tick: i });
    }

    const reconnectFrame = await readFirstConnectedFrame(
      `?lastEventId=${String(staleCursor)}&streamEpoch=${encodeURIComponent(streamEpoch)}`,
    );
    expect(reconnectFrame).toMatchObject({
      channel: 'connected',
      args: {
        streamEpoch,
        sessionId: '__sse__',
        requiresSnapshot: true,
        reason: 'replay_gap',
      },
    });

    const rehydrate = createStreamSnapshotRequiredHandler({
      getCurrentSessionId: () => useSessionStore.getState().currentSessionId,
      reloadSession: (id) => useSessionStore.getState().switchSession(id, { force: true }),
      now: () => 2_000,
      schedule: () => {},
    });
    await rehydrate({});

    // Replayed deltaSeq 3 is dropped; subsequent live deltaSeq 4 appends seamlessly without a hole.
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '前提二：值班巡检',
      turnId,
      messageId: turnId,
      deltaSeq: 3,
    });
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '已完成签署。',
      turnId,
      messageId: turnId,
      deltaSeq: 4,
    });

    // Assert exact partial text BEFORE any final-message replacement:
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId))
      .toBe('前提一：鉴权灰度和回滚预案；前提二：值班巡检已完成签署。');
  });

  it('preserves existing longer-body behavior for older snapshots without deltaSeq across both content and reasoning', () => {
    const user: Message = { id: 'u-legacy', role: 'user', content: '旧快照兼容验证', timestamp: 1 };
    let messages: Message[] = [user];
    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: renderHook(useTurnWatermarks).result.current.current,
      segmentRedirectByTurn: new Map(),
    };
    const emit = (type: string, data: unknown) => applyConversationStreamEvent(
      { type, data, sessionId: 's-legacy' } as AgentEvent,
      state,
      {
        getMessages: () => messages,
        setMessages: (next) => { messages = next; },
        addMessage: (message) => { messages.push(message); },
        updateMessage: (id, changes) => {
          messages = messages.map((m) => (m.id === id ? { ...m, ...changes } : m));
        },
        queueUpdate: () => {},
        appendStreamingMessageDelta: (messageId, delta) => {
          messages = messages.map((m) => (m.id === messageId
            ? {
                ...m,
                ...(delta.content ? { content: (m.content || '') + delta.content } : {}),
                ...(delta.reasoning ? { reasoning: (m.reasoning || '') + delta.reasoning } : {}),
              }
            : m));
        },
      },
    );

    emit('turn_start', { turnId: 't-legacy' });
    // Live draft initially shorter than unnumbered legacy snapshot: longer snapshot wins for both content and reasoning,
    // and because deltaSeq is absent on the legacy snapshot, incoming deltas are still retained rather than dropped.
    messages = messages.map((m) => (
      m.id === 't-legacy'
        ? { ...m, content: '短正文', reasoning: '短思考' }
        : m
    ));
    const legacySnapshot: StreamRecoverySnapshot = {
      sessionId: 's-legacy',
      turnId: 't-legacy',
      content: '更长的旧快照正文前缀',
      reasoning: '更长的旧快照思考前缀',
      toolCalls: [],
      estimatedTokens: 8,
      timestamp: 10,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    };
    const loadedFromLegacy = mergeStreamSnapshotIntoMessages([user], legacySnapshot, true);
    messages = mergeSnapshotWithLiveTail(loadedFromLegacy, messages).messages;
    expect(messages[1].content).toBe('更长的旧快照正文前缀');
    expect(messages[1].reasoning).toBe('更长的旧快照思考前缀');
    expect(state.lastDeltaSeqByTurn.get('t-legacy')).toBeUndefined();

    // Unnumbered legacy snapshot favors retaining incoming text/reasoning even if an overlapping prefix repeats:
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '更长的旧快照正文前缀与后续尾巴',
      turnId: 't-legacy',
      messageId: 't-legacy',
      deltaSeq: 5,
    });
    emit('message_delta', {
      role: 'assistant',
      path: 'reasoning',
      op: 'append',
      text: '更长的旧快照思考前缀与思考尾巴',
      turnId: 't-legacy',
      messageId: 't-legacy',
      deltaSeq: 6,
    });
    expect(messages[1].content).toBe('更长的旧快照正文前缀更长的旧快照正文前缀与后续尾巴');
    expect(messages[1].reasoning).toBe('更长的旧快照思考前缀更长的旧快照思考前缀与思考尾巴');

    // Conversely, when live content and reasoning are already longer than an unnumbered legacy snapshot, longer live wins:
    const shorterLegacy = mergeStreamSnapshotIntoMessages([user], {
      ...legacySnapshot,
      content: '较短快照正文',
      reasoning: '较短快照思考',
    }, true);
    const mergedLongerLive = mergeSnapshotWithLiveTail(shorterLegacy, messages).messages;
    expect(mergedLongerLive[1].content).toBe('更长的旧快照正文前缀更长的旧快照正文前缀与后续尾巴');
    expect(mergedLongerLive[1].reasoning).toBe('更长的旧快照思考前缀更长的旧快照思考前缀与思考尾巴');
  });

  it('retains newer buffered live output at hydration and preserves forwards-only per-turn watermark across post-redirect B2 delivery', async () => {
    const sessionId = 'session-live-ahead';
    const turnId = 'turn-live-ahead';
    const user: Message = { id: 'u-live', role: 'user', content: '继续汇总', timestamp: 1 };

    // Snapshot on disk lags at deltaSeq 2 while live renderer has already buffered deltaSeq 1..4 in accumulator!
    const laggingSnapshot: StreamRecoverySnapshot = {
      sessionId,
      turnId,
      content: 'A段。B段。',
      reasoning: '想1。',
      deltaSeq: 2,
      toolCalls: [],
      estimatedTokens: 6,
      timestamp: 50,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    };
    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return { success: true, data: makeSessionPayload(sessionId, user, laggingSnapshot) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: { invoke: vi.fn(async () => null), on: vi.fn(() => () => {}), off: vi.fn() },
    };

    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    let nextSegmentCounter = 0;
    const emit = (type: string, data: unknown) => applyConversationStreamEvent(
      { type, data, sessionId } as AgentEvent,
      state,
      {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
        generateId: () => `seg-${String(++nextSegmentCounter)}`,
      },
    );

    emit('turn_start', { turnId });
    emit('message_delta', { role: 'assistant', path: 'reasoning', op: 'append', text: '想1。', turnId, messageId: turnId, deltaSeq: 1 });
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: 'A段。B段。', turnId, messageId: turnId, deltaSeq: 2 });
    emit('message_delta', { role: 'assistant', path: 'reasoning', op: 'append', text: '想2。', turnId, messageId: turnId, deltaSeq: 3 });
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: 'C段。', turnId, messageId: turnId, deltaSeq: 4 });

    // Force-reload hydrates laggingSnapshot (deltaSeq 2) while deltaSeq 3 & 4 sit buffered in accumulatorStore.
    await useSessionStore.getState().switchSession(sessionId, { force: true });
    expect(state.lastDeltaSeqByTurn.get(turnId)).toBe(4);
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId)).toBe('A段。B段。C段。');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId)).toBe('想1。想2。');

    // Replay of deltaSeq 4 is dropped (watermark stayed at 4, never regressed to 2); deltaSeq 5 appends.
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: 'C段。', turnId, messageId: turnId, deltaSeq: 4 });
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: 'D段。', turnId, messageId: turnId, deltaSeq: 5 });
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId)).toBe('A段。B段。C段。D段。');

    // Flush accumulator into message content before B2 stream_reconnecting (matching useConversationStreamEffects).
    const buffered = useStreamingMessageAccumulatorStore.getState().consumeDelta(turnId);
    if (buffered) {
      const msg = useSessionStore.getState().messages.find((m) => m.id === turnId);
      useSessionStore.getState().updateMessage(turnId, {
        content: (msg?.content || '') + buffered.contentDelta,
        ...(buffered.reasoningDelta ? { reasoning: (msg?.reasoning || '') + buffered.reasoningDelta } : {}),
      });
    }

    // B2 redirect creates seg-1; turn watermark (5) must remain forwards-only per turn across redirect!
    emit('stream_reconnecting', { turnId, attempt: 1, maxReconnects: 2, segment: 'b2' });
    expect(state.segmentRedirectByTurn.get(turnId)?.segmentId).toBe('seg-1');

    // Pre-redirect replay (deltaSeq 5) must NOT leak into seg-1; post-redirect deltaSeq 6 lands in seg-1!
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: 'D段。', turnId, messageId: turnId, deltaSeq: 5 });
    emit('message_delta', { role: 'assistant', path: 'content', op: 'append', text: '续接E段。', turnId, messageId: turnId, deltaSeq: 6 });

    const segDelta = useStreamingMessageAccumulatorStore.getState().entries['seg-1'];
    expect(segDelta?.contentDelta).toBe('续接E段。');
    expect(state.lastDeltaSeqByTurn.get(turnId)).toBe(6);
  });

  it('uses numbered snapshots strictly through their watermark when no newer sequence entries exist, retains an identical newer delta once, and preserves diverged live messages', async () => {
    const sessionId = 'session-numbered-no-prefix-keep';
    const turnId = 'turn-numbered-no-prefix-keep';
    const user: Message = { id: 'u-numbered', role: 'user', content: '核对两项上线前提', timestamp: 1 };

    const numberedSnapshot: StreamRecoverySnapshot = {
      sessionId,
      turnId,
      content: '已确认前两项检查通过。',
      reasoning: '已核对日志与回滚预案。',
      deltaSeq: 10,
      toolCalls: [],
      estimatedTokens: 12,
      timestamp: 40,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    };

    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return { success: true, data: makeSessionPayload(sessionId, user, numberedSnapshot) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: { invoke: vi.fn(async () => null), on: vi.fn(() => () => {}), off: vi.fn() },
    };

    // Seed a longer live draft starting with the numbered snapshot text on both content and reasoning,
    // with NO newer sequence entries in the per-turn delta buffer.
    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [
        user,
        {
          id: turnId,
          role: 'assistant',
          content: '已确认前两项检查通过。未经序号证明的猜测尾巴。',
          reasoning: '已核对日志与回滚预案。未经序号证明的思考尾巴。',
          timestamp: 10,
          toolCalls: [],
          metadata: { correlation: { turnId } },
        },
      ],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: turnId,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    const emit = (type: string, data: unknown) => applyConversationStreamEvent(
      { type, data, sessionId } as AgentEvent,
      state,
      {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      },
    );

    await useSessionStore.getState().switchSession(sessionId, { force: true });

    // Both content and reasoning use the snapshot strictly through watermark 10 (dropping unsequenced tails)
    // BEFORE any final-message replacement:
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId)).toBe('已确认前两项检查通过。');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId)).toBe('已核对日志与回滚预案。');

    // Replayed delta at watermark 10 is dropped; identical newer deltas at 11 and 12 are each retained once:
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '已确认前两项检查通过。',
      turnId,
      messageId: turnId,
      deltaSeq: 10,
    });
    emit('message_delta', {
      role: 'assistant',
      path: 'content',
      op: 'append',
      text: '已确认前两项检查通过。',
      turnId,
      messageId: turnId,
      deltaSeq: 11,
    });
    emit('message_delta', {
      role: 'assistant',
      path: 'reasoning',
      op: 'append',
      text: '已核对日志与回滚预案。',
      turnId,
      messageId: turnId,
      deltaSeq: 12,
    });

    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId))
      .toBe('已确认前两项检查通过。已确认前两项检查通过。');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId))
      .toBe('已核对日志与回滚预案。已核对日志与回滚预案。');

    // Cross-id diverged assistant message (e.g. tool reply vs final reply) is never overwritten or deleted:
    const divergedSnapshot = mergeStreamSnapshotIntoMessages([user], {
      ...numberedSnapshot,
      turnId: 'turn-diverged',
      content: '早期工具前文快照。',
      deltaSeq: 3,
    }, true);
    const divergedMerged = mergeSnapshotWithLiveTail(divergedSnapshot, [
      user,
      {
        id: 'assistant-final-committed',
        role: 'assistant',
        content: '已上屏的终稿正文，与早期快照已分叉。',
        timestamp: 45,
        metadata: { correlation: { turnId: 'turn-diverged' } },
      },
    ]).messages;
    expect(divergedMerged.map((m) => m.content)).toContain('已上屏的终稿正文，与早期快照已分叉。');

    // B2 continuation split: pre-break draft (id === turnId) is preserved and post-break snapshot merges into seg-1 once:
    const b2Snapshot = mergeStreamSnapshotIntoMessages([user], {
      ...numberedSnapshot,
      turnId: 'turn-b2-split',
      content: '续答第一句。',
      reasoning: '',
      deltaSeq: 8,
    }, true);
    const b2Merged = mergeSnapshotWithLiveTail(b2Snapshot, [
      user,
      {
        id: 'turn-b2-split',
        role: 'assistant',
        content: '断点前半截正文。',
        timestamp: 20,
        metadata: { correlation: { turnId: 'turn-b2-split' } },
      },
      {
        id: 'seg-b2-1',
        role: 'assistant',
        content: '续答第一句。',
        timestamp: 30,
        metadata: {
          correlation: { turnId: 'turn-b2-split' },
          streamResumeNote: { attempt: 1, maxReconnects: 2 },
        },
      },
    ]).messages;
    expect(b2Merged.filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual([
      '断点前半截正文。',
      '续答第一句。',
    ]);
  });

  it('preserves trailing underscore outcome-marker flush fragments (foo_ / bar__) emitted without deltaSeq across rehydration', async () => {
    const sessionId = 'session-outcome-tail';
    const turnId = 'turn-outcome-tail';
    const user: Message = { id: 'u-tail', role: 'user', content: '返回下划线变量名', timestamp: 1 };
    const registry = getApplicationRunRegistry();
    const runHandle = registry.start({ sessionId, workspace: workspaceDir });
    cleanups.push(() => registry.unregister(runHandle.context.runId, runHandle));

    // Persist non-final snapshot through production saveStreamSnapshot (which runs stripStreamingTaskOutcomeMarker(..., false),
    // stripping trailing '_' / '__' on disk at deltaSeq 2).
    saveStreamSnapshot({
      content: '输出变量 foo_',
      reasoning: '思考变量 bar__',
      deltaSeq: 2,
      toolCalls: [],
      estimatedTokens: 8,
      timestamp: 50,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: runHandle.context.runId,
      turnId,
    });

    const mockDomainInvoke = vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        const snap = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
        return { success: true, data: makeSessionPayload(sessionId, user, snap) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') return { success: true, data: [] };
      return { success: false, error: { message: `unexpected ${domain}:${action}` } };
    });
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: { invoke: vi.fn(async () => null), on: vi.fn(() => () => {}), off: vi.fn() },
    };
    useSessionStore.setState({
      sessions: [],
      currentSessionId: sessionId,
      messages: [user],
      todos: [],
      sessionTasks: [],
      streamSnapshot: null,
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    useAppStore.setState({ isProcessing: true, processingSessionIds: new Set([sessionId]) });
    useTaskStore.setState({ sessionStates: {} });

    const state: Parameters<typeof applyConversationStreamEvent>[1] = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    const wireEvents: AgentEvent[] = [];
    const batcher = createAgentRunSSEBatcher((type, data) => {
      wireEvents.push({ type, data, sessionId } as AgentEvent);
    }, sessionId);
    cleanups.push(() => batcher.destroy());
    const filter = new BackgroundRunEventFilter();

    for (const raw of [
      { type: 'turn_start', data: { turnId } } as AgentEvent,
      { type: 'message_delta', data: { role: 'assistant', path: 'reasoning', op: 'append', text: '思考变量 bar__', turnId, messageId: turnId, deltaSeq: 1 } } as AgentEvent,
      { type: 'message_delta', data: { role: 'assistant', path: 'content', op: 'append', text: '输出变量 foo_', turnId, messageId: turnId, deltaSeq: 2 } } as AgentEvent,
      { type: 'turn_end', data: { turnId } } as AgentEvent,
    ]) {
      for (const filtered of filter.apply(sessionId, raw)) batcher.emit(filtered);
    }
    batcher.flush();

    for (const ev of wireEvents) {
      applyConversationStreamEvent(ev, state, {
        addMessage: (m) => useSessionStore.getState().addMessage(m),
        updateMessage: (id, u) => useSessionStore.getState().updateMessage(id, u),
        appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
        setMessages: (m) => useSessionStore.getState().setMessages(m),
        getMessages: () => useSessionStore.getState().messages,
        queueUpdate: () => {},
      });
    }

    await useSessionStore.getState().switchSession(sessionId, { force: true });
    expect(projectedAssistantText(useSessionStore.getState().messages, sessionId)).toBe('输出变量 foo_');
    expect(projectedReasoningText(useSessionStore.getState().messages, sessionId)).toBe('思考变量 bar__');
  });
});
