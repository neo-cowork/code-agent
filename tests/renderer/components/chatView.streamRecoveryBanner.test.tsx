// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, StreamRecoverySnapshot } from '../../../src/shared/contract';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { IPC_CHANNELS, type IpcEventHandlers } from '../../../src/shared/ipc';

import { ChatView, deriveRetryTurnMessage } from '../../../src/renderer/components/ChatView';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { deriveStreamInterruptionDecision } from '../../../src/renderer/utils/streamInterruptionDecision';
import { buildStreamRecoveryMessage } from '../../../src/renderer/utils/streamRecoveryMessage';

type AgentEventListener = IpcEventHandlers[typeof IPC_CHANNELS.AGENT_EVENT];
const transport = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeDomain: vi.fn(async (_domain: string, action: string) => {
    if (action === 'getTree') return null;
    if (action === 'replayConversationBranch') return { openRewindIds: [] };
    return [];
  }),
  agentListeners: new Set<AgentEventListener>(),
}));

vi.mock('react-virtuoso', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    Virtuoso: forwardRef(function List({ data, firstItemIndex, itemContent }: {
      data: TraceTurn[];
      firstItemIndex: number;
      itemContent: (index: number, turn: TraceTurn) => React.ReactNode;
    }, ref) {
      useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn(), autoscrollToBottom: vi.fn() }));
      return <div role="log">{data.map((turn, index) => (
        <React.Fragment key={turn.turnId}>{itemContent(firstItemIndex + index, turn)}</React.Fragment>
      ))}</div>;
    }),
  };
});

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const on = (channel: string, listener: AgentEventListener) => {
    if (channel === IPC_CHANNELS.AGENT_EVENT) transport.agentListeners.add(listener);
    return () => { transport.agentListeners.delete(listener); };
  };
  return {
    ...original,
    default: { ...original.default, invoke: transport.invoke, invokeDomain: transport.invokeDomain, on },
  };
});

function makeSnapshot(overrides: Partial<StreamRecoverySnapshot> = {}): StreamRecoverySnapshot {
  return {
    sessionId: 'session-1',
    turnId: 'turn-abc',
    content: '部分回复内容',
    reasoning: '',
    toolCalls: [],
    estimatedTokens: 10,
    timestamp: Date.now(),
    isFinal: false,
    streamStatus: 'incomplete',
    stableForExecution: false,
    incompleteToolCallIds: [],
    ...overrides,
  };
}

function makeUserMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-user-1',
    role: 'user',
    content: '帮我写个函数',
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeAssistantMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-assistant-1',
    role: 'assistant',
    content: '好的，我来写',
    timestamp: Date.now(),
    ...overrides,
  };
}

// D-1：streamSnapshot 没有任何字段指回触发它的用户消息（turnId 是每轮现铸的 UUID，
// 与消息 id 无关联）。锚点靠结构性推导——只要 snapshot 还在，addMessage 必然还没被
// 调用过（它无条件清空 snapshot）。正常 recovery 消息和 host 为取消落下的终止 partial
// 都要跳过，剩下的末位才是触发这轮的用户消息。deriveRetryTurnMessage 是这条推导本身，
// 不许再让它裸奔在 ChatView 函数体里靠喂 Banner props 间接测。
describe('deriveRetryTurnMessage — 锚点推导', () => {
  it('末位是 user 消息：返回该消息', () => {
    const userMsg = makeUserMessage();
    expect(deriveRetryTurnMessage(makeSnapshot(), [makeAssistantMessage({ id: 'old' }), userMsg])).toBe(userMsg);
  });

  it('末位不是 user 消息（是 assistant）：返回 null，不许瞎重发助手消息', () => {
    const messages = [makeUserMessage(), makeAssistantMessage()];
    expect(deriveRetryTurnMessage(makeSnapshot(), messages)).toBeNull();
  });

  it.each([
    '[cancelled]',
    '[未完成 — 切换会话中断]',
  ])('跳过 host 落库终止标记 %s，仍返回触发轮的 user 消息', (marker) => {
    const user = makeUserMessage();
    const interruptedPartial = makeAssistantMessage({
      content: `部分回复\n\n${marker}`,
    });
    expect(deriveRetryTurnMessage(makeSnapshot(), [user, interruptedPartial])).toBe(user);
  });

  it('messages 为空：返回 null', () => {
    expect(deriveRetryTurnMessage(makeSnapshot(), [])).toBeNull();
  });

  it('streamSnapshot 为 null：返回 null（即便 messages 末位是 user）', () => {
    expect(deriveRetryTurnMessage(null, [makeUserMessage()])).toBeNull();
  });
});

describe('deriveStreamInterruptionDecision — 活流式不得误报中断', () => {
  it('真流式 run（incomplete snapshot + 正在出正文 + 活轮）不生成中断决策', () => {
    const user = makeUserMessage({
      id: 'user-live',
      content: '国庆去旧金山和洛杉矶如何',
    });
    const liveSnapshot = makeSnapshot({
      turnId: 'turn-live-stream',
      content: '旧金山秋季适合步行，洛杉矶',
      isFinal: false,
      streamStatus: 'incomplete',
    });
    const streamingRecovery: Message = {
      id: 'turn-live-stream',
      role: 'assistant',
      content: liveSnapshot.content,
      timestamp: Date.now(),
      metadata: { streamRecovery: { turnId: 'turn-live-stream' } },
    };

    expect(deriveStreamInterruptionDecision(
      liveSnapshot,
      deriveRetryTurnMessage(liveSnapshot, [user, streamingRecovery]),
      true,
      [user, streamingRecovery],
    )).toBeNull();
  });

  it('同一份 incomplete snapshot 在活轮结束后才成为中断决策', () => {
    const user = makeUserMessage({
      id: 'user-live',
      content: '国庆去旧金山和洛杉矶如何',
    });
    const interruptedSnapshot = makeSnapshot({
      turnId: 'turn-live-stream',
      content: '旧金山秋季适合步行，洛杉矶',
      isFinal: false,
      streamStatus: 'incomplete',
      interruptionReason: 'user',
    });

    const decision = deriveStreamInterruptionDecision(
      interruptedSnapshot,
      deriveRetryTurnMessage(interruptedSnapshot, [user]),
      false,
      [user],
    );
    expect(decision?.retryMessage).toBe(user);
    expect(decision?.snapshot.interruptionReason).toBe('user');
  });
});

describe('ChatView — 中断入口收进 DecisionSlot', () => {
  it('不再挂顶部 StreamRecoveryBanner，唯一动作入口交给 DecisionSlot', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/ChatView.tsx'),
      'utf8',
    );
    expect(source).not.toContain('<StreamRecoveryBanner');
    expect(source).not.toContain('export const StreamRecoveryBanner');
    expect(source).not.toContain('data-testid="stream-recovery-banner"');
    expect(source).toContain('<DecisionSlot');
    expect(source).toContain('streamInterruption={streamInterruptionDecision}');
    expect(source).toContain('deriveStreamInterruptionDecision');
    expect(source).toContain('effectiveIsProcessing');
  });

  it('durable Continue/auto-resume/queued projections suppress the legacy interruption control', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/ChatView.tsx'),
      'utf8',
    );
    expect(source).toContain('suppressLegacyInterruptionDecision');
  });
});

describe.each([
  {
    language: 'en' as const,
    partial: 'The last reply was cancelled partway; what it wrote is above. You can continue',
    zero: 'The last reply was cancelled before it wrote anything; you can continue',
  },
  {
    language: 'zh' as const,
    partial: '上次回复已取消，已写出的部分保留在上方，可以继续',
    zero: '上次回复已取消，还没写出内容，可以继续',
  },
])('ChatView Stop recovery ($language)', ({ language, partial, zero }) => {
  const appState = useAppStore.getState();
  const sessionState = useSessionStore.getState();
  const taskState = useTaskStore.getState();
  const terminalState = useTerminalRunGuardStore.getState();
  const accumulator = useStreamingMessageAccumulatorStore.getState();
  const text = '1. Juniper Café\n2. Lantern Coffee';

  afterEach(() => {
    cleanup();
    transport.invoke.mockReset();
    accumulator.consumeAll();
    useSessionStore.setState(sessionState, true);
    useAppStore.setState(appState, true);
    useTaskStore.setState(taskState, true);
    useTerminalRunGuardStore.setState(terminalState, true);
    window.localStorage.clear();
  });

  it.each([
    { name: 'empty stale snapshot after visible body, before stopped message', body: text },
    { name: 'genuine zero body with reasoning, previous answer and later marker', body: '' },
  ])('$name', async ({ body }) => {
    const snapshot = makeSnapshot({ content: '', reasoning: 'Considering possible names', runId: 'run-1' });
    const user = makeUserMessage({ content: 'Suggest café names', timestamp: snapshot.timestamp - 1 });
    const priorUser = makeUserMessage({ id: 'prior-user', timestamp: user.timestamp - 2 });
    const priorAnswer = makeAssistantMessage({ id: 'prior-answer', content: 'An earlier answer', timestamp: user.timestamp - 1 });
    const draft = buildStreamRecoveryMessage(snapshot, null);
    const settled = Promise.withResolvers<{ message: string; runId: string; sessionId: string }>();
    transport.invoke.mockImplementation((channel: string) => (
      channel === IPC_CHANNELS.AGENT_CANCEL ? settled.promise : Promise.resolve(undefined)
    ));

    useAppStore.setState({ language });
    useAppStore.getState().setSessionProcessing(snapshot.sessionId, true);
    useTaskStore.getState().updateSessionState(snapshot.sessionId, { status: 'running' });
    useSessionStore.setState({
      currentSessionId: snapshot.sessionId,
      messages: [priorUser, priorAnswer, user, draft],
      streamSnapshot: snapshot,
      sessions: [{
        id: snapshot.sessionId, title: 'Café names', messageCount: 4, turnCount: 2,
        createdAt: 1, updatedAt: 1, modelConfig: { provider: 'openai', model: 'test' },
      }],
    });
    if (body) {
      const entries = {
        [draft.id]: { contentDelta: body, reasoningDelta: '', updatedAt: snapshot.timestamp },
      };
      useStreamingMessageAccumulatorStore.setState({ entries, visibleEntries: entries });
    }
    render(<ChatView />);
    const expectVisibleReply = () => {
      const replies = screen.getByRole('log').querySelectorAll('[data-trace-node-type="assistant_text"] .prose');
      const reply = replies[replies.length - 1];
      expect(reply?.textContent).toContain('Juniper Café');
      expect(reply?.textContent).toContain('Lantern Coffee');
      expect(isInaccessible(reply)).toBe(false);
    };
    if (body) await waitFor(expectVisibleReply);
    expect(screen.queryByTestId('stream-interruption-decision')).toBeNull();
    fireEvent.click(screen.getByTestId('composer-stop-button'));
    expect(transport.invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_CANCEL, { sessionId: snapshot.sessionId, runId: snapshot.runId });
    expect(useTaskStore.getState().sessionStates[snapshot.sessionId]?.status).toBe('cancelling');

    await act(async () => {
      useSessionStore.setState({ streamSnapshot: { ...snapshot, interruptionReason: 'user' } });
      settled.resolve({ message: 'Cancelled', runId: 'run-1', sessionId: snapshot.sessionId });
    });
    const firstDecision = await screen.findByTestId('stream-interruption-decision');
    expect(firstDecision.textContent).toContain(body ? partial : zero);
    expect(firstDecision.textContent).not.toContain(body ? zero : partial);
    if (body) expectVisibleReply();
    expect(useSessionStore.getState().streamSnapshot?.content).toBe('');

    const stoppedContent = body ? `${body}\n\n[cancelled]` : '[cancelled]';
    act(() => {
      accumulator.clear(draft.id);
      transport.agentListeners.forEach((listener) => listener({
        type: 'message',
        sessionId: snapshot.sessionId,
        streamEpoch: 'web-stop-test',
        seq: 1,
        data: makeAssistantMessage({
          content: stoppedContent,
          metadata: { correlation: { turnId: snapshot.turnId } },
        }),
      }));
    });
    expect(useSessionStore.getState().messages.at(-1)).toMatchObject({
      id: snapshot.turnId, content: stoppedContent,
    });
    await waitFor(() => {
      const summary = screen.getByTestId('stream-interruption-decision').textContent;
      expect(summary).toContain(body ? partial : zero);
      expect(summary).not.toContain(body ? zero : partial);
      if (body) expectVisibleReply();
    });
  });
});
