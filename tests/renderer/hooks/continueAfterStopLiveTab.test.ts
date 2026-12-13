// @vitest-environment jsdom
// N-FIX-RESUME-AFTER-STOP-DUPLICATE-PARTIAL-AND-STALE-TAB:
// Drives the production renderer `agent:event` subscription (`useConversationStreamEffects`
// + `useSessionLifecycleEffects` + `useSessionStore.switchSession`) with the real event sequence
// captured from Stop -> parked -> Continue rerun on `xiaomi/neohorse-1.5-flash-preview`.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { StreamRecoverySnapshot } from '../../../src/shared/contract/session';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { projectContinuedChat } from '../../../src/renderer/utils/continuedListProjection';
import { applyStreamingMessageDeltasToProjection } from '../../../src/renderer/utils/streamingProjectionOverlay';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const SESSION_ID = 'session_1797115166108_f8dab947';
const RUN_ID = 'run-bd75eef8-1383-4b65-b606-f0029481d3bd';
const STOPPED_TURN_ID = '042c474d-7ee9-40d3-8e9c-e15d4878bf35';
const RERUN_TURN_ID = '56258bf1-15d8-4f4e-a76e-4a04af928055';
const USER_MSG_ID = '876c49c7-b25a-4dd4-aa86-193e54b402d2';
const PARTIAL_MSG_ID = 'b96afeb2-2967-4182-b5cc-ef433416d10c';
const FINAL_MSG_ID = 'd1cf99dc-8947-4171-bd9c-a3b05cf1ec6b';
const STREAM_EPOCH = 'http:d63b20e9-5564-4512-8d0e-6b513b8936db';

const PROMPT = 'Write a checklist of 60 numbered items for preparing a book club meeting, one item per line, each at least 20 words. Do not call any tools and do not create files.';

const STOPPED_ITEMS = Array.from(
  { length: 9 },
  (_, index) => `${index + 1}. Confirm book club preparation step ${index + 1} with every member well ahead of the scheduled meeting date.`,
).join('\n');
const PARTIAL_STREAMED = `\n\n${STOPPED_ITEMS}`;
const PARTIAL_DB_CONTENT = `${PARTIAL_STREAMED}\n\n[cancelled]`;

const RERUN_CHUNK_1 = '1. Read the entire assigned book carefully, highlighting passages that surprised or challenged you before the meeting.';
const RERUN_CHUNK_2 = '\n2. Prepare a concise five-sentence summary of the central premise without spoiling the ending for slower readers.';
const RERUN_REST = Array.from(
  { length: 58 },
  (_, index) => `\n${index + 3}. Prepare discussion and logistics checkpoint ${index + 3} so every attendee can participate comfortably and stay engaged.`,
).join('');
const FULL_RERUN_CONTENT = `${RERUN_CHUNK_1}${RERUN_CHUNK_2}${RERUN_REST}`;
const RERUN_THINKING = 'The partial list is in context; deliver one complete 60-item checklist cleanly from item 1 to item 60.';

const SOURCE_USER_MESSAGE: Message = {
  id: USER_MSG_ID,
  role: 'user',
  content: PROMPT,
  timestamp: 1_000,
};

const DB_STOPPED_PARTIAL: Message = {
  id: PARTIAL_MSG_ID,
  role: 'assistant',
  content: PARTIAL_DB_CONTENT,
  timestamp: 2_500,
  metadata: { correlation: { turnId: STOPPED_TURN_ID } },
};

const DB_FINAL_REPLY: Message = {
  id: FINAL_MSG_ID,
  role: 'assistant',
  content: FULL_RERUN_CONTENT,
  timestamp: 4_000,
  thinking: RERUN_THINKING,
  contentParts: [{ type: 'text', text: FULL_RERUN_CONTENT }],
  metadata: { correlation: { turnId: RERUN_TURN_ID } },
};

const BASE_SESSION: SessionWithMeta = {
  id: SESSION_ID,
  title: 'Book Club Meeting Preparation Checklist',
  modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
  createdAt: 1_000,
  updatedAt: 1_000,
  status: 'idle',
  messageCount: 1,
  turnCount: 1,
};

const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockDomainInvoke = vi.fn();
let agentSeq = 0;

function installBridge(): void {
  ipcListeners.clear();
  const on = (channel: string, callback: (payload: unknown) => void) => {
    const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
    bucket.add(callback);
    ipcListeners.set(channel, bucket);
    return () => bucket.delete(callback);
  };
  const bridge = { invoke: vi.fn(async () => undefined), on, off: () => undefined };
  Object.assign(window, {
    domainAPI: { invoke: mockDomainInvoke },
    codeAgentDomainAPI: { invoke: mockDomainInvoke },
    codeAgentAPI: bridge,
    electronAPI: bridge,
  });
}

function emitAgentEvent(event: AgentEvent | { type: string; data: unknown }): void {
  agentSeq += 1;
  const envelope = { streamEpoch: STREAM_EPOCH, seq: agentSeq, sessionId: SESSION_ID, ...event };
  act(() => {
    for (const callback of ipcListeners.get(IPC_CHANNELS.AGENT_EVENT) ?? []) {
      callback(envelope);
    }
  });
}

function emitAgentEventBatch(events: Array<AgentEvent | { type: string; data: unknown }>): void {
  const batch = events.map((event) => {
    agentSeq += 1;
    return { streamEpoch: STREAM_EPOCH, seq: agentSeq, sessionId: SESSION_ID, ...event };
  });
  act(() => {
    for (const callback of ipcListeners.get(IPC_CHANNELS.AGENT_EVENT_BATCH) ?? []) {
      callback(batch);
    }
  });
}

function emitStreamEnd(): void {
  act(() => {
    for (const callback of ipcListeners.get(IPC_CHANNELS.AGENT_EVENT) ?? []) {
      callback({
        type: 'stream_end',
        data: { sessionId: SESSION_ID },
        streamEpoch: STREAM_EPOCH,
        sessionId: SESSION_ID,
        seq: agentSeq + 1,
      });
    }
  });
}

function flushAccumulatorToStore(): void {
  const entries = useStreamingMessageAccumulatorStore.getState().entries;
  if (Object.keys(entries).length === 0) return;
  useStreamingMessageAccumulatorStore.getState().consumeAll();
  for (const [messageId, entry] of Object.entries(entries)) {
    const target = useSessionStore.getState().messages.find((message) => message.id === messageId);
    if (target?.role !== 'assistant') continue;
    useSessionStore.getState().updateMessage(messageId, {
      ...(entry.contentDelta ? { content: `${target.content || ''}${entry.contentDelta}` } : {}),
      ...(entry.reasoningDelta ? { reasoning: `${target.reasoning || ''}${entry.reasoningDelta}` } : {}),
    });
  }
}

function mountProductionStreamEffects(): { currentTurnMessageIdRef: { current: string | null } } {
  const noop = () => undefined;
  const currentTurnMessageIdRef = { current: null as string | null };
  const props: AgentEffectsProps = {
    addMessage: (message) => useSessionStore.getState().addMessage(message),
    appendStreamingMessageDelta: (id, delta) => {
      // Mirrors useAgent.appendStreamingMessageDelta: buffers into streamingMessageAccumulatorStore
      // before the 150ms flush timer lands in sessionStore.messages.
      useStreamingMessageAccumulatorStore.getState().appendDelta(id, delta);
    },
    currentSessionId: SESSION_ID,
    currentTurnMessageIdRef,
    enqueuePermissionRequest: useAppStore.getState().enqueuePermissionRequest,
    flushRef: { current: noop },
    flushStreamingMessages: flushAccumulatorToStore,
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
  renderHook(() => {
    useConversationStreamEffects(props);
    useSessionLifecycleEffects(props);
  });
  return { currentTurnMessageIdRef };
}

function visibleAssistantTexts(messages: Message[], isStreaming: boolean): string[] {
  const base = projectTurns(messages, SESSION_ID, isStreaming);
  const overlaid = applyStreamingMessageDeltasToProjection(
    base,
    messages,
    useStreamingMessageAccumulatorStore.getState().entries,
  );
  expect(overlaid.turns).toHaveLength(1);
  return overlaid.turns[0].nodes
    .filter((node) => node.type === 'assistant_text' && node.content.trim().length > 0)
    .map((node) => node.content.trim());
}

function comparableMessages(messages: Message[]) {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    turnId: message.metadata?.correlation?.turnId ?? null,
    contentParts: message.contentParts ?? null,
  }));
}

function comparableProjectedNodes(messages: Message[]) {
  const { turns } = projectTurns(messages, SESSION_ID, false);
  return turns.map((turn) => ({
    turnId: turn.turnId,
    status: turn.status,
    nodes: turn.nodes.map((node) => ({
      id: node.id,
      messageId: node.messageId,
      type: node.type,
      content: node.content,
      thinking: node.thinking ?? node.reasoning ?? null,
      turnId: node.metadata?.correlation?.turnId ?? null,
    })),
  }));
}

describe('Stop mid-stream -> parked -> Continue rerun in the live tab', () => {
  beforeEach(() => {
    agentSeq = 0;
    mockDomainInvoke.mockReset();
    installBridge();
    useStreamingMessageAccumulatorStore.getState().consumeAll();
    useTerminalRunGuardStore.setState({ terminalBySession: new Map(), unendedRuns: new Set() });
    useAppStore.setState({ processingSessionIds: new Set(), isProcessing: false });
    useTaskStore.setState({ sessionStates: {} });
    useSessionStore.setState({
      currentSessionId: SESSION_ID,
      sessions: [BASE_SESSION],
      messages: [SOURCE_USER_MESSAGE],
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
  });

  it('never duplicates the stopped fragment across +1s/+10s snapshot rehydrations and matches reloaded DB state on completion', async () => {
    mountProductionStreamEffects();

    // 1. Initial run streams items 1..9 and is stopped by the user.
    emitAgentEvent({ type: 'turn_start', data: { turnId: STOPPED_TURN_ID, iteration: 1 } });
    emitAgentEvent({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'reasoning',
        op: 'append',
        text: 'Drafting the 60-item book club checklist.',
        turnId: STOPPED_TURN_ID,
        messageId: STOPPED_TURN_ID,
        deltaSeq: 1,
      },
    });
    emitAgentEvent({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'content',
        op: 'append',
        text: PARTIAL_STREAMED,
        turnId: STOPPED_TURN_ID,
        messageId: STOPPED_TURN_ID,
        deltaSeq: 2,
      },
    });
    emitAgentEvent({
      type: 'message',
      data: {
        id: PARTIAL_MSG_ID,
        role: 'assistant',
        content: PARTIAL_DB_CONTENT,
        timestamp: 2_500,
        metadata: { correlation: { turnId: STOPPED_TURN_ID } },
      },
    });
    emitAgentEvent({
      type: 'message_snapshot',
      data: {
        role: 'assistant',
        turnId: STOPPED_TURN_ID,
        messageId: PARTIAL_MSG_ID,
        content: PARTIAL_DB_CONTENT,
        reasoning: 'Drafting the 60-item book club checklist.',
      },
    });
    emitAgentEvent({ type: 'agent_cancelled', data: { reason: 'user' } });
    emitStreamEnd();
    useTerminalRunGuardStore.getState().markTerminal(SESSION_ID, 2_600);

    expect(visibleAssistantTexts(useSessionStore.getState().messages, false)).toEqual([STOPPED_ITEMS]);
    expect(useSessionStore.getState().messages.map((m) => m.id)).toEqual([USER_MSG_ID, STOPPED_TURN_ID]);

    // 2. User clicks Continue (same runId, no new user row). Before turn-B writes any content snapshot,
    //    the on-disk streamSnapshot still points to the stopped turn-A while session.status is 'running'.
    const staleStoppedSnapshot: StreamRecoverySnapshot = {
      sessionId: SESSION_ID,
      runId: RUN_ID,
      turnId: STOPPED_TURN_ID,
      content: PARTIAL_STREAMED,
      reasoning: 'Drafting the 60-item book club checklist.',
      toolCalls: [],
      estimatedTokens: 180,
      timestamp: 2_450,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
      interruptionReason: 'user',
    };
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return {
          success: true,
          data: {
            ...BASE_SESSION,
            status: 'running',
            activeRun: true,
            updatedAt: 3_000,
            messages: [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL],
            todos: [],
            streamSnapshot: staleStoppedSnapshot,
          },
        };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: true, data: null };
    });

    emitAgentEvent({
      type: 'routing_resolved',
      data: {
        mode: 'auto',
        agentId: 'default',
        agentName: 'default',
        reason: { code: 'ROUTING_NO_MATCH_FALLBACK', metadata: { agentName: 'default' }, message: 'default' },
        score: 1,
      },
    });

    // +0.82s / +1s snapshot rehydration while Continue has started but turn-B has not emitted text yet.
    await act(async () => {
      await useSessionStore.getState().switchSession(SESSION_ID, { force: true });
    });
    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([STOPPED_ITEMS]);
    expect(useSessionStore.getState().messages.map((m) => m.id)).toEqual([USER_MSG_ID, PARTIAL_MSG_ID]);

    // 3. Rerun turn-B starts and streams reasoning (+10s window while staleStoppedSnapshot is still on disk).
    emitAgentEvent({ type: 'turn_start', data: { turnId: RERUN_TURN_ID, iteration: 1 } });
    emitAgentEvent({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'reasoning',
        op: 'append',
        text: 'The user wants 60 book club preparation items. ',
        turnId: RERUN_TURN_ID,
        messageId: RERUN_TURN_ID,
        deltaSeq: 2,
      },
    });

    await act(async () => {
      await useSessionStore.getState().switchSession(SESSION_ID, { force: true });
    });
    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([STOPPED_ITEMS]);

    // 4. Batched transition from reasoning to first visible content (matches captured eventId 1121),
    //    followed by progressive content deltas. The stopped partial yields immediately and never duplicates.
    emitAgentEventBatch([
      {
        type: 'message_delta',
        data: {
          role: 'assistant',
          path: 'reasoning',
          op: 'append',
          text: RERUN_THINKING,
          turnId: RERUN_TURN_ID,
          messageId: RERUN_TURN_ID,
          deltaSeq: 3,
        },
      },
      {
        type: 'message_delta',
        data: {
          role: 'assistant',
          path: 'content',
          op: 'append',
          text: RERUN_CHUNK_1,
          turnId: RERUN_TURN_ID,
          messageId: RERUN_TURN_ID,
          deltaSeq: 4,
        },
      },
    ]);
    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([RERUN_CHUNK_1]);

    emitAgentEvent({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'content',
        op: 'append',
        text: RERUN_CHUNK_2,
        turnId: RERUN_TURN_ID,
        messageId: RERUN_TURN_ID,
        deltaSeq: 5,
      },
    });
    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([`${RERUN_CHUNK_1}${RERUN_CHUNK_2}`]);

    emitAgentEvent({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'content',
        op: 'append',
        text: RERUN_REST,
        turnId: RERUN_TURN_ID,
        messageId: RERUN_TURN_ID,
        deltaSeq: 6,
      },
    });
    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([FULL_RERUN_CONTENT]);

    // 5. Terminal commit (production shape: turnId only inside metadata.correlation.turnId, no traceId).
    emitAgentEvent({
      type: 'message',
      data: {
        id: FINAL_MSG_ID,
        role: 'assistant',
        content: FULL_RERUN_CONTENT,
        timestamp: 4_000,
        thinking: RERUN_THINKING,
        contentParts: [{ type: 'text', text: FULL_RERUN_CONTENT }],
        metadata: { correlation: { turnId: RERUN_TURN_ID } },
      },
    });
    emitAgentEvent({
      type: 'message_snapshot',
      data: {
        role: 'assistant',
        turnId: RERUN_TURN_ID,
        messageId: FINAL_MSG_ID,
        content: FULL_RERUN_CONTENT,
        reasoning: RERUN_THINKING,
      },
    });
    emitAgentEvent({ type: 'turn_end', data: { turnId: RERUN_TURN_ID } });
    emitAgentEvent({ type: 'agent_complete', data: null });

    const liveMessages = useSessionStore.getState().messages;
    const reloadedDbMessages: Message[] = [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL, DB_FINAL_REPLY];

    expect(comparableMessages(liveMessages)).toEqual(comparableMessages(reloadedDbMessages));
    expect(comparableProjectedNodes(liveMessages)).toEqual(comparableProjectedNodes(reloadedDbMessages));
    expect(visibleAssistantTexts(liveMessages, false)).toEqual([FULL_RERUN_CONTENT]);
  });

  it('still commits the rerun reply in the live tab if the rerun draft was wiped before commit', () => {
    const { currentTurnMessageIdRef } = mountProductionStreamEffects();
    useSessionStore.setState({ messages: [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL] });
    currentTurnMessageIdRef.current = RERUN_TURN_ID;

    emitAgentEvent({
      type: 'message',
      data: {
        id: FINAL_MSG_ID,
        role: 'assistant',
        content: FULL_RERUN_CONTENT,
        timestamp: 4_000,
        thinking: RERUN_THINKING,
        contentParts: [{ type: 'text', text: FULL_RERUN_CONTENT }],
        metadata: { correlation: { turnId: RERUN_TURN_ID } },
      },
    });
    emitAgentEvent({ type: 'turn_end', data: { turnId: RERUN_TURN_ID } });
    emitAgentEvent({ type: 'agent_complete', data: null });

    const liveMessages = useSessionStore.getState().messages;
    const reloadedDbMessages: Message[] = [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL, DB_FINAL_REPLY];
    expect(comparableMessages(liveMessages)).toEqual(comparableMessages(reloadedDbMessages));
    expect(visibleAssistantTexts(liveMessages, false)).toEqual([FULL_RERUN_CONTENT]);
  });

  it('does not duplicate the stopped fragment in the transcript when Continue rehydrates while the stopped turn snapshot is still on disk', async () => {
    const staleStoppedSnapshot: StreamRecoverySnapshot = {
      sessionId: SESSION_ID,
      runId: RUN_ID,
      turnId: STOPPED_TURN_ID,
      content: PARTIAL_STREAMED,
      reasoning: 'Drafting the 60-item book club checklist.',
      toolCalls: [],
      estimatedTokens: 180,
      timestamp: 2_450,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
      interruptionReason: 'user',
    };
    useSessionStore.setState({ messages: [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL] });
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return {
          success: true,
          data: {
            ...BASE_SESSION,
            status: 'running',
            activeRun: true,
            updatedAt: 3_000,
            messages: [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL],
            todos: [],
            streamSnapshot: staleStoppedSnapshot,
          },
        };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: true, data: null };
    });

    await act(async () => {
      await useSessionStore.getState().switchSession(SESSION_ID, { force: true });
    });

    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([STOPPED_ITEMS]);
    expect(useSessionStore.getState().messages.map((m) => m.id)).toEqual([USER_MSG_ID, PARTIAL_MSG_ID]);
  });

  it('yields the stopped fragment in the live streaming overlay before the 150ms accumulator flush timer fires', () => {
    const emptyRerunDraft: Message = {
      id: RERUN_TURN_ID,
      role: 'assistant',
      content: '',
      reasoning: RERUN_THINKING,
      timestamp: 3_500,
      metadata: { correlation: { turnId: RERUN_TURN_ID } },
    };
    useSessionStore.setState({
      messages: [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL, emptyRerunDraft],
    });
    useStreamingMessageAccumulatorStore.getState().appendDelta(RERUN_TURN_ID, {
      content: RERUN_CHUNK_1,
    });

    expect(visibleAssistantTexts(useSessionStore.getState().messages, true)).toEqual([RERUN_CHUNK_1]);
  });

  it('keeps all twelve parked items through replay, including the first 1. delta and accumulator flush', () => {
    mountProductionStreamEffects();
    // CDP content frames 1868 onward, shortened after catch-up. Stop split the number 13.
    const chunks = [
      '\n\n1.',
      " Confirm the current month's book title, author, and edition so every member reads the same text and page numbers align during discussion.\n",
      '2.',
      ' Set a realistic reading schedule with weekly chapter targets and share it two weeks early so busy members can plan ahead.\n3.',
      ' Poll members on meeting date and time using a shared availability tool, then lock the date and send a calendar invite.\n4.',
      ' Choose a rotating host or confirm the venue, making sure parking, transit access, and restroom availability work for everyone attending.\n5.',
      ' Check the venue for noise, lighting, and seating capacity, and arrange chairs in a circle so every voice carries clearly.\n6.',
      ' Ask members to RSVP with headcount so you can plan seating, snacks, and printed handouts for the right number of people.',
      '\n7. Send a reminder message three days before, including address, time, doorbell or entry instructions, and the exact chapter range covered.\n8. Follow up with quieter members personally, since a private nudge often turns someone who reads but never speaks into an active participant.\n9. Draft ten to fifteen open-ended discussion questions and email them in advance so members can annotate their books with thoughts.\n',
      '10.',
      ' Include at least one question about craft, such as point of view, structure, or prose style, alongside plot and character prompts.\n11.',
      " Add a question connecting the book to members' own lives, because personal stories make the conversation memorable and welcoming to newcomers.\n12.",
      ' Prepare background context on the author and the era the book was written, ready to share when the group gets curious.\n',
      '13.',
      ' Plan the opening five minutes with a brief welcome, housekeeping notes, and a quick round of one-word reactions to the book.\n14.',
      ' Decide on a facilitator for the evening and share the role in advance, so the conversation never stalls in awkward silence.\n15.',
    ];
    const stopped = chunks.slice(0, 13).join('') + '1';
    const final = chunks.join('');
    const partial = { ...DB_STOPPED_PARTIAL, content: stopped + '\n\n[cancelled]' };
    const reply = { ...DB_FINAL_REPLY, content: final, contentParts: [{ type: 'text' as const, text: final }] };
    function displayed(messages: Message[], live: boolean) {
      const projection = projectContinuedChat(projectTurns(messages, SESSION_ID, live), messages,
        live ? useStreamingMessageAccumulatorStore.getState().entries : {});
      return projection.turns.flatMap(turn => turn.nodes)
        .filter(node => node.type === 'assistant_text' && node.content.trim())
        .map(node => node.content.trim());
    }
    function delta(turnId: string, text: string, deltaSeq: number) {
      emitAgentEvent({ type: 'message_delta', data: {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      } });
    }
    emitAgentEvent({ type: 'turn_start', data: { turnId: STOPPED_TURN_ID, iteration: 1 } });
    delta(STOPPED_TURN_ID, stopped, 1);
    emitAgentEvent({ type: 'message', data: partial });
    emitAgentEvent({ type: 'agent_cancelled', data: { reason: 'user' } });
    emitStreamEnd();
    expect(displayed(useSessionStore.getState().messages, false)).toEqual([stopped.trim()]);
    // The silent session load adopts the persisted stop id (covered above).
    useSessionStore.setState({ messages: [SOURCE_USER_MESSAGE, partial] });
    emitAgentEvent({ type: 'routing_resolved', data: { mode: 'auto', agentId: 'default' } });
    emitAgentEvent({ type: 'turn_start', data: { turnId: RERUN_TURN_ID, iteration: 1 } });
    let replay = '';
    for (const [index, chunk] of chunks.entries()) {
      delta(RERUN_TURN_ID, chunk, 1868 + index);
      replay += chunk;
      const expected = replay.length < stopped.length ? stopped : replay;
      expect(displayed(useSessionStore.getState().messages, true)).toEqual([expected.trim()]);
      act(flushAccumulatorToStore);
      expect(displayed(useSessionStore.getState().messages, true)).toEqual([expected.trim()]);
    }
    emitAgentEvent({ type: 'message', data: reply });
    emitAgentEvent({ type: 'turn_end', data: { turnId: RERUN_TURN_ID } });
    emitAgentEvent({ type: 'agent_complete', data: null });
    const live = useSessionStore.getState().messages;
    const reloaded = [SOURCE_USER_MESSAGE, partial, reply];
    expect(comparableMessages(live)).toEqual(comparableMessages(reloaded));
    expect(displayed(live, false)).toEqual([final.trim()]);
    expect(displayed(live, false)).toEqual(displayed(reloaded, false));
  });

  it.each([
    ['exact shorter prefix', '1. Read\n2. Plan\n3. Ask', '1. Read\n2. Plan'],
    ['fewer revised items', '1. Read\n2. Plan\n3. Ask', '1. Review\n2. Invite'],
    ['partial ordinal', '1. Read\n2. Plan\n3', '1. Read\n2. Plan'],
    ['revised cut line', '1. Read\n2. Prepa', '1. Read\n2. Invite members'],
    ['revised cut line with tail', '1. Read\n2. Prepa', '1. Read\n2. Invite members\n3. Discuss'],
  ])('shows the saved reply after completion and reload (%s)', (_, stopped, content) => {
    mountProductionStreamEffects();
    const partial = { ...DB_STOPPED_PARTIAL, content: stopped + '\n\n[cancelled]' };
    const reply = { ...DB_FINAL_REPLY, content, contentParts: [{ type: 'text' as const, text: content }] };
    useSessionStore.setState({ messages: [SOURCE_USER_MESSAGE, partial] });
    emitAgentEvent({ type: 'turn_start', data: { turnId: RERUN_TURN_ID, iteration: 1 } });
    emitAgentEvent({ type: 'message_delta', data: {
      role: 'assistant', path: 'content', op: 'append', text: '1.', turnId: RERUN_TURN_ID,
      messageId: RERUN_TURN_ID, deltaSeq: 1868,
    } });
    const display = (messages: Message[], live: boolean) => projectContinuedChat(
      projectTurns(messages, SESSION_ID, live), messages, useStreamingMessageAccumulatorStore.getState().entries,
    ).turns.flatMap(turn => turn.nodes)
      .filter(node => node.type === 'assistant_text' && node.content.trim())
      .map(node => node.content);
    expect(display(useSessionStore.getState().messages, true)).toEqual([stopped]);
    emitAgentEvent({ type: 'message', data: reply });
    emitAgentEvent({ type: 'turn_end', data: { turnId: RERUN_TURN_ID } });
    emitAgentEvent({ type: 'agent_complete', data: null });
    expect(display(useSessionStore.getState().messages, false)).toEqual([content]);
    expect(display([SOURCE_USER_MESSAGE, partial, reply], false)).toEqual([content]);
  });

  it('retains wording only during active replay and never crosses a new prompt', () => {
    const messages = [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL, DB_FINAL_REPLY];
    const projection = projectContinuedChat(projectTurns(messages, SESSION_ID, true), messages, {});
    const answer = projection.turns[0].nodes.filter(node => node.type === 'assistant_text');
    expect(answer).toHaveLength(1);
    expect(answer[0].messageId).toBe(FINAL_MSG_ID);
    expect(answer[0].content).toBe([STOPPED_ITEMS, ...FULL_RERUN_CONTENT.split('\n').slice(9)].join('\n'));
    const later = [...messages, { ...SOURCE_USER_MESSAGE, id: 'next' }];
    const active = projectTurns(later, SESSION_ID, true);
    const projected = projectContinuedChat(active, later, {});
    expect(projected.turns[1]).toBe(active.turns[1]);
    const saved = projected.turns[0].nodes.filter(node => node.type === 'assistant_text');
    expect(saved.map(node => [node.id, node.messageId, node.content]))
      .toEqual([[`${PARTIAL_MSG_ID}-text`, FINAL_MSG_ID, FULL_RERUN_CONTENT]]);
    const separate = [...messages.slice(0, 2), { ...SOURCE_USER_MESSAGE, id: 'new' }, DB_FINAL_REPLY];
    const base = projectTurns(separate, SESSION_ID, true);
    expect(projectContinuedChat(base, separate, {})).toBe(base);
  });

  it('does not show a buffered replay item below the retained list when a timeline follows the draft', () => {
    const draft = { ...DB_FINAL_REPLY, content: '1. Read the book.\n2.', contentParts: undefined };
    const messages = [SOURCE_USER_MESSAGE, DB_STOPPED_PARTIAL, draft];
    const base = projectTurns(messages, SESSION_ID, true);
    base.turns[0].nodes.push({ type: 'turn_timeline', id: 'timeline', content: '', timestamp: 4100 });
    const result = projectContinuedChat(base, messages, {
      [draft.id]: { contentDelta: ' Prepare notes.\n3. Bring copies.', reasoningDelta: '', updatedAt: 4101 },
    });
    const texts = result.turns[0].nodes.filter(node => node.type === 'assistant_text');
    expect(texts.map(node => node.content)).toEqual([STOPPED_ITEMS]);
    expect(texts[0].id).toBe(`${PARTIAL_MSG_ID}-text`);
    expect(texts[0].messageId).toBe(draft.id);
    expect(result.turns[0].nodes.at(-1)?.id).toBe('timeline');
  });

  it.each([
    ['titled checklist', '\n', '\n', '## Book Club Meeting Checklist\n\n'],
    ['same heading, revised first item', '\n\n', '\n', '## Book Club Meeting Checklist\n\n', ' Review discussion topic 1'],
    ['loose stop', '\n\n', '\n'],
    ['loose replay', '\n', '\n\n'],
    ['both loose', '\n \n', '\n\n'],
  ])('keeps all ten items and original separators through catch-up and reload (%s)', (_, stopGap, gap, heading = '', firstItem = '') => {
    mountProductionStreamEffects();
    const items = Array.from({ length: 12 }, (__, i) => `${i + 1}. Prepare discussion topic ${i + 1}`);
    const stopped = heading + items.slice(0, 10).join(stopGap);
    const partial = { ...DB_STOPPED_PARTIAL, content: stopped + '\n\n[cancelled]' };
    const display = (messages: Message[], live: boolean) => projectContinuedChat(
      projectTurns(messages, SESSION_ID, live), messages,
      live ? useStreamingMessageAccumulatorStore.getState().entries : {},
    ).turns.flatMap(turn => turn.nodes)
      .filter(node => node.type === 'assistant_text' && node.content.trim())
      .map(node => node.content.trim());
    const delta = (turnId: string, text: string, deltaSeq: number) => emitAgentEvent({
      type: 'message_delta', data: {
        role: 'assistant', path: 'content', op: 'append', text, turnId, messageId: turnId, deltaSeq,
      },
    });
    emitAgentEvent({ type: 'turn_start', data: { turnId: STOPPED_TURN_ID, iteration: 1 } });
    delta(STOPPED_TURN_ID, stopped, 1);
    emitAgentEvent({ type: 'message', data: partial });
    emitAgentEvent({ type: 'agent_cancelled', data: { reason: 'user' } });
    emitStreamEnd();
    expect(display(useSessionStore.getState().messages, false)).toEqual([stopped]);
    useSessionStore.setState({ messages: [SOURCE_USER_MESSAGE, partial] });
    emitAgentEvent({ type: 'routing_resolved', data: { mode: 'auto', agentId: 'default' } });
    emitAgentEvent({ type: 'turn_start', data: { turnId: RERUN_TURN_ID, iteration: 1 } });
    const opening = heading ? ['## Book', ' Club Meeting', ' Checklist\n\n'] : [];
    const chunks = [...opening, '1.', firstItem || items[0].slice(2), ...items.slice(1).map(item => gap + item)];
    chunks[0] = '\n\n' + chunks[0];
    for (const [i, chunk] of chunks.entries()) {
      delta(RERUN_TURN_ID, chunk, 1868 + i);
      const expected = [stopped, ...items.slice(10, Math.max(10, i - opening.length))].join(gap);
      expect(display(useSessionStore.getState().messages, true)).toEqual([expected]);
      act(flushAccumulatorToStore);
      expect(display(useSessionStore.getState().messages, true)).toEqual([expected]);
    }
    const content = chunks.join('');
    const reply = { ...DB_FINAL_REPLY, content, contentParts: [{ type: 'text' as const, text: content }] };
    emitAgentEvent({ type: 'message', data: reply });
    emitAgentEvent({ type: 'turn_end', data: { turnId: RERUN_TURN_ID } });
    emitAgentEvent({ type: 'agent_complete', data: null });
    const live = useSessionStore.getState().messages;
    const reloaded = [SOURCE_USER_MESSAGE, partial, reply];
    expect(comparableMessages(live)).toEqual(comparableMessages(reloaded));
    expect(display(live, true)).toEqual([[stopped, ...items.slice(10)].join(gap)]);
    expect(display(live, false)).toEqual([content.trim()]);
    expect(display(live, false)).toEqual(display(reloaded, false));
  });
});
