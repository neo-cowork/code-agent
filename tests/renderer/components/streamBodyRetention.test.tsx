// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { applyConversationStreamEvent } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { mergeStreamSnapshotIntoMessages } from '../../../src/renderer/utils/streamRecoveryMessage';
import { applyStreamingMessageDeltasToProjection } from '../../../src/renderer/utils/streamingProjectionOverlay';

afterEach(() => {
  cleanup();
  useStreamingMessageAccumulatorStore.getState().consumeAll();
});

it('renders one streamed sentence when an active snapshot races the first content batch', async () => {
  const sentence = '我先把四个页面依次抓下来，再逐页总结。';
  const user: Message = { id: 'u', role: 'user', content: '抓四个页面做汇总', timestamp: 1 };
  let messages = [user];
  const state: Parameters<typeof applyConversationStreamEvent>[1] = {
    currentTurnMessageId: null, committedAssistantMessageIds: new Set(),
    lastDeltaSeqByTurn: new Map(), segmentRedirectByTurn: new Map(),
  };
  const emit = (type: string, data: unknown) => applyConversationStreamEvent({ type, data, sessionId: 's' }, state, {
    getMessages: () => messages,
    setMessages: next => { messages = next; },
    addMessage: message => { messages.push(message); },
    updateMessage: (id, changes) => {
      messages = messages.map(m => m.id === id ? { ...m, ...changes } : m);
    },
    queueUpdate: () => { throw new Error('expected accumulator'); },
    appendStreamingMessageDelta: useStreamingMessageAccumulatorStore.getState().appendDelta,
  });
  emit('turn_start', { turnId: 't' });
  const loaded = mergeStreamSnapshotIntoMessages([user], {
    sessionId: 's', turnId: 't', content: '\n\n我先把四个页面依次抓下来，再', reasoning: '',
    toolCalls: [], timestamp: 2, estimatedTokens: 5, isFinal: false, streamStatus: 'incomplete',
    stableForExecution: false, incompleteToolCallIds: [],
  }, true);
  messages = mergeSnapshotWithLiveTail(loaded, messages).messages;
  const delta = { role: 'assistant', path: 'content', op: 'append', messageId: 't', turnId: 't' };
  emit('message_delta', { ...delta, text: '\n\n' + sentence, deltaSeq: 74 });
  emit('message_delta', { ...delta, text: '\n\n', deltaSeq: 75 });
  const projection = applyStreamingMessageDeltasToProjection(
    projectTurns(messages, 's', true), messages, useStreamingMessageAccumulatorStore.getState().entries,
  );
  await act(async () => { render(<TurnCard turn={projection.turns[0]} sessionId="s" isLastTurn />); });
  const bodies = document.querySelectorAll('[data-trace-node-type="assistant_text"] .select-text');
  expect(bodies).toHaveLength(1);
  const body = bodies[0].cloneNode(true) as Element;
  body.querySelectorAll('.sr-only').forEach(n => n.remove());
  expect(body.textContent?.replace(/\s+/g, ' ').trim()).toBe(sentence);
});
