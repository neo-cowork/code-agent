// N-FIX-CONTINUE-AFTER-STOP-DUPLICATE-PARTIAL-LIST：停止后点「继续」，同一条用户消息重跑
// （同 runId、不新增用户轮）。停止时已落库的半截回答在续跑吐出第一段正文后让位给新回答——
// 直播（流事件 → 渲染层 reducer → 投影）与重载（库里的消息行 → 同一投影）必须得到同一份内容。
import { describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { applyConversationStreamEvent } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { mergeStreamSnapshotIntoMessages } from '../../../src/renderer/utils/streamRecoveryMessage';

const SOURCE: Message = {
  id: 'user-1',
  role: 'user',
  content: 'Write the text of notes.txt as item 1 in bold, then a 30-item list of weekend community activities, item 2 named Story Swap Sunday. Answer in chat.',
  timestamp: 1_000,
  attachments: [{ id: 'att-1', type: 'file', category: 'text', name: 'notes.txt', size: 42, mimeType: 'text/plain', data: 'Neighbourhood weekend plan' }],
};

const PARTIAL = '1. **Neighbourhood weekend plan**\n2. Story Swap Sunday';
const FULL = [
  '1. **Neighbourhood weekend plan**',
  '2. Story Swap Sunday',
  ...Array.from({ length: 28 }, (_, index) => `${index + 3}. Community activity ${index + 3}`),
].join('\n');
const CANCELLED_ROW_CONTENT = `${PARTIAL}\n\n[cancelled]`;

type StreamState = Parameters<typeof applyConversationStreamEvent>[1];
type StreamActions = Parameters<typeof applyConversationStreamEvent>[2];

/** 用生产 reducer 驱动一份内存消息列表；append 与 useConversationStreamEffects 的累加口径一致（纯追加）。 */
function createLiveSession(initial: Message[]) {
  let messages = initial;
  let clock = 2_000;
  const state: StreamState = {
    currentTurnMessageId: null,
    committedAssistantMessageIds: new Set(),
    lastDeltaSeqByTurn: new Map(),
    segmentRedirectByTurn: new Map(),
  };
  const actions: StreamActions = {
    getMessages: () => messages,
    addMessage: (message) => { messages = [...messages, message]; },
    updateMessage: (id, updates) => {
      messages = messages.map((message) => (message.id === id ? { ...message, ...updates } : message));
    },
    setMessages: (next) => { messages = next; },
    queueUpdate: () => {},
    appendStreamingMessageDelta: (id, delta) => {
      messages = messages.map((message) => (
        message.id === id ? { ...message, content: `${message.content}${delta.content ?? ''}` } : message
      ));
    },
    now: () => (clock += 10),
  };
  return {
    emit: (type: string, data?: unknown) => applyConversationStreamEvent({ type, data, sessionId: 'session-1' }, state, actions),
    get messages() { return messages; },
  };
}

/** 停止：宿主 preserveStreamedPartial 把半截正文 + [cancelled] 落库并以 message 事件广播，随后 agent_cancelled。 */
function stopFirstAttempt(live: ReturnType<typeof createLiveSession>): void {
  live.emit('turn_start', { turnId: 'turn-A' });
  live.emit('stream_chunk', { turnId: 'turn-A', content: PARTIAL });
  live.emit('message', { id: 'msg-partial', role: 'assistant', content: CANCELLED_ROW_CONTENT, timestamp: 2_500 });
  live.emit('agent_cancelled', { reason: 'user' });
}

/** 继续：continueParkedDurableRun → resumeExistingDurableRun 重跑同一条源消息，只开新 turn，不新增用户消息。 */
function continueWithFullAnswer(live: ReturnType<typeof createLiveSession>): void {
  live.emit('turn_start', { turnId: 'turn-B' });
  live.emit('stream_chunk', { turnId: 'turn-B', content: FULL });
  live.emit('message', { id: 'msg-final', role: 'assistant', content: FULL, turnId: 'turn-B' });
  live.emit('turn_end', { turnId: 'turn-B' });
  live.emit('agent_complete', {});
}

function visibleTexts(messages: Message[]): string[] {
  const { turns } = projectTurns(messages, 'session-1', false);
  expect(turns).toHaveLength(1);
  return turns[0].nodes
    .filter((node) => node.type === 'assistant_text' && node.content.trim())
    .map((node) => node.content);
}

/** 一段正文里有几个以「1.」起头的编号列表。 */
function numberedListStarts(texts: string[]): number {
  return texts.reduce((count, text) => count + (text.match(/^1\.\s/gmu)?.length ?? 0), 0);
}

// 宿主落库形状：停止行由 preserveStreamedPartial 生成（无 turn 元数据）；续跑终稿带本轮关联键。
const PERSISTED_PARTIAL: Message = { id: 'msg-partial', role: 'assistant', content: CANCELLED_ROW_CONTENT, timestamp: 2_500 };
const PERSISTED_FINAL: Message = {
  id: 'msg-final',
  role: 'assistant',
  content: FULL,
  timestamp: 4_000,
  metadata: { correlation: { turnId: 'turn-B', traceId: '0123456789abcdef0123456789abcdef' } },
};

describe('Stop → Continue on the same source message', () => {
  it('shows the partial at Stop, then exactly one full list after Continue, and reload projects the same content', () => {
    const live = createLiveSession([SOURCE]);
    stopFirstAttempt(live);
    const atStop = visibleTexts(live.messages);
    expect(atStop).toEqual([PARTIAL]);

    continueWithFullAnswer(live);
    const liveAfterContinue = visibleTexts(live.messages);
    expect(numberedListStarts(liveAfterContinue)).toBe(1);
    expect(liveAfterContinue).toEqual([FULL]);

    const reloaded = visibleTexts([SOURCE, PERSISTED_PARTIAL, PERSISTED_FINAL]);
    expect(reloaded).toEqual(liveAfterContinue);
  });

  it('reload agrees when the stop row carries the stopped turn correlation', () => {
    const stampedPartial: Message = { ...PERSISTED_PARTIAL, metadata: { correlation: { turnId: 'turn-A' } } };
    expect(visibleTexts([SOURCE, stampedPartial, PERSISTED_FINAL])).toEqual([FULL]);
  });

  it('reload of the real-run row shape (attachment read, stop row, resumed answer) projects one list', () => {
    // 形状照 realrun-baseline2 的 messages 表：先读附件的空正文工具行 + tool 结果行，停止行带前导空行与本轮关联键，
    // 续跑终稿另起 turnId、正文同时在 content_parts 里。
    const readCall: Message = {
      id: 'msg-read', role: 'assistant', content: '', timestamp: 1_100,
      toolCalls: [{ id: 'call-read', name: 'Read', arguments: { file_path: 'notes.txt' } }],
      contentParts: [{ type: 'text', text: '' }, { type: 'tool_call', toolCallId: 'call-read' }],
      metadata: { correlation: { turnId: 'turn-0' } },
    };
    const readResult: Message = {
      id: 'msg-read-result', role: 'tool', content: '', timestamp: 1_200,
      toolResults: [{ toolCallId: 'call-read', success: true, output: 'Neighbourhood weekend plan' }],
    };
    const stopRow: Message = {
      id: 'msg-partial', role: 'assistant', content: `\n\n${CANCELLED_ROW_CONTENT}`, timestamp: 2_500,
      metadata: { memoryTainted: true, correlation: { turnId: 'turn-A' } },
    };
    const finalRow: Message = {
      ...PERSISTED_FINAL,
      contentParts: [{ type: 'text', text: FULL }],
      metadata: { memoryTainted: true, correlation: { turnId: 'turn-B' } },
    };
    const atStop = visibleTexts([SOURCE, readCall, readResult, stopRow]);
    expect(atStop).toEqual([`\n\n${PARTIAL}`]);
    const reloaded = visibleTexts([SOURCE, readCall, readResult, stopRow, finalRow]);
    expect(numberedListStarts(reloaded)).toBe(1);
    expect(reloaded).toEqual([FULL]);
  });

  it('reload while the resumed run is still streaming shows only the resumed text (snapshot path agrees)', () => {
    // 刷新撞在重跑途中：宿主把重跑那一轮的流快照回填成 recovery 行（同 runId 的快照会沿用停止时记下的原因）。
    const resumedSnapshot = {
      sessionId: 'session-1', runId: 'run-1', turnId: 'turn-B', content: '1. **Neighbourhood weekend plan**\n2. Story Swap Sunday\n3. Community',
      reasoning: '', toolCalls: [], estimatedTokens: 12, timestamp: 3_000, isFinal: false,
      streamStatus: 'incomplete' as const, stableForExecution: false, incompleteToolCallIds: [], interruptionReason: 'user' as const,
    };
    const reloaded = mergeStreamSnapshotIntoMessages([SOURCE, PERSISTED_PARTIAL], resumedSnapshot, true);
    expect(visibleTexts(reloaded)).toEqual([resumedSnapshot.content]);
  });

  it('keeps the partial on screen until the resumed run streams its first text (no blank gap)', () => {
    const live = createLiveSession([SOURCE]);
    stopFirstAttempt(live);
    live.emit('turn_start', { turnId: 'turn-B' });
    expect(visibleTexts(live.messages)).toEqual([PARTIAL]);

    live.emit('stream_chunk', { turnId: 'turn-B', content: '1. **Neighbourhood' });
    expect(visibleTexts(live.messages)).toEqual(['1. **Neighbourhood']);
  });

  it('keeps the partial when the resumed run is stopped again before any text', () => {
    const live = createLiveSession([SOURCE]);
    stopFirstAttempt(live);
    live.emit('turn_start', { turnId: 'turn-B' });
    live.emit('message', { id: 'msg-second-stop', role: 'assistant', content: '[cancelled]', timestamp: 3_000 });
    live.emit('agent_cancelled', { reason: 'user' });
    expect(visibleTexts(live.messages)).toEqual([PARTIAL]);

    const secondStopRow: Message = { id: 'msg-second-stop', role: 'assistant', content: '[cancelled]', timestamp: 3_000 };
    expect(visibleTexts([SOURCE, PERSISTED_PARTIAL, secondStopRow])).toEqual([PARTIAL]);
  });

  it('keeps only the latest partial when the resumed run is stopped again after some text', () => {
    const secondPartial = '1. **Neighbourhood weekend plan**\n2. Story Swap Sunday\n3. Community activity 3';
    const live = createLiveSession([SOURCE]);
    stopFirstAttempt(live);
    live.emit('turn_start', { turnId: 'turn-B' });
    live.emit('stream_chunk', { turnId: 'turn-B', content: secondPartial });
    live.emit('message', { id: 'msg-second-stop', role: 'assistant', content: `${secondPartial}\n\n[cancelled]`, timestamp: 3_000 });
    expect(visibleTexts(live.messages)).toEqual([secondPartial]);

    const secondStopRow: Message = { id: 'msg-second-stop', role: 'assistant', content: `${secondPartial}\n\n[cancelled]`, timestamp: 3_000 };
    expect(visibleTexts([SOURCE, PERSISTED_PARTIAL, secondStopRow])).toEqual([secondPartial]);
  });

  it('does not let a reply that follows a hidden (meta) user message replace the stopped partial', () => {
    const wakeUser: Message = { id: 'wake-1', role: 'user', content: 'scheduled check-in', timestamp: 3_000, isMeta: true };
    const wakeReply: Message = { id: 'wake-reply', role: 'assistant', content: 'Reminder: the market opens at 9.', timestamp: 3_100 };
    expect(visibleTexts([SOURCE, PERSISTED_PARTIAL, wakeUser, wakeReply]))
      .toEqual([PARTIAL, 'Reminder: the market opens at 9.']);
  });

  it('does not let a host notice row (non-agent producer) replace the stopped partial', () => {
    const automationReceipt: Message = {
      id: 'receipt-1', role: 'assistant', source: 'automation', content: 'Weekly digest delivered.', timestamp: 3_000,
    };
    expect(visibleTexts([SOURCE, PERSISTED_PARTIAL, automationReceipt])).toEqual([PARTIAL, 'Weekly digest delivered.']);
  });
});
