// @vitest-environment jsdom
// F4：生成中切会话再回来，已渲染的流式内容消失。
// 全链路回归（真实 sessionStore + 真实 projectTurns 投影 + 真实 streaming overlay +
// 真实 applyConversationStreamEvent，不 mock 投影/model 层）：
//   重水化（DB 消息 + 非 final streamSnapshot）→ partial 上屏 → 后续流式事件按 turnId
//   寻址接上 → 'message' 提交事件落账不重复。
import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session, StreamRecoverySnapshot } from '../../../src/shared/contract';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useStreamingMessageAccumulatorStore } from '../../../src/renderer/stores/streamingMessageAccumulatorStore';
import { projectTurns, useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { applyStreamingMessageDeltasToProjection } from '../../../src/renderer/utils/streamingProjectionOverlay';
import { applyConversationStreamEvent } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import type { ConversationStreamEventActions } from '../../../src/renderer/hooks/agent/effects/streamEventTypes';
import { hasIncompleteStreamSnapshot } from '../../../src/renderer/utils/streamingStatePresentation';
import { getTurnThinkingSegments } from '../../../src/renderer/components/features/chat/ThinkingDigestBanner';
import { deriveRetryTurnMessage } from '../../../src/renderer/components/ChatView';

const mockDomainInvoke = vi.fn();
const mockInvoke = vi.fn();

const SNAPSHOT_TURN_ID = 'host-turn-uuid-9';

function makeSnapshot(overrides: Partial<StreamRecoverySnapshot> = {}): StreamRecoverySnapshot {
  return {
    sessionId: 'session-1',
    turnId: SNAPSHOT_TURN_ID,
    content: '已经生成的部分',
    reasoning: '思考了一半',
    toolCalls: [],
    estimatedTokens: 12,
    timestamp: 3_000,
    isFinal: false,
    streamStatus: 'incomplete',
    stableForExecution: false,
    incompleteToolCallIds: [],
    ...overrides,
  };
}

function makeSession(
  snapshot: StreamRecoverySnapshot | null,
  overrides: Partial<Session & { messages: Message[]; activeRun: boolean }> = {},
): Session & { messages: Message[]; activeRun: boolean } {
  return {
    id: 'session-1',
    title: '历史会话',
    modelConfig: { provider: 'xiaomi', model: 'mimo-v2.5-pro', apiKey: '', maxTokens: 16384 },
    createdAt: 1,
    updatedAt: 2,
    status: 'running',
    activeRun: true,
    messages: [
      { id: 'u-1', role: 'user', content: '第一个问题', timestamp: 1 },
      { id: 'a-1', role: 'assistant', content: '第一个回答', timestamp: 2 },
      { id: 'u-2', role: 'user', content: '帮我写个函数', timestamp: 2_500 },
    ],
    ...(snapshot ? { streamSnapshot: snapshot } : {}),
    ...overrides,
  };
}

/** 与 useConversationStreamEffects 生产接线一致：事件动作落到真实 store。 */
function makeRealActions(): ConversationStreamEventActions {
  return {
    addMessage: (message) => useSessionStore.getState().addMessage(message),
    updateMessage: (id, updates) => useSessionStore.getState().updateMessage(id, updates),
    appendStreamingMessageDelta: (messageId, delta) =>
      useStreamingMessageAccumulatorStore.getState().appendDelta(messageId, delta),
    setMessages: (messages) => useSessionStore.getState().setMessages(messages),
    getMessages: () => useSessionStore.getState().messages,
    queueUpdate: () => {},
    now: () => 4_000,
  };
}

/** 模拟 hook 重挂载后的最坏情况：currentTurnMessageId 已丢，只能靠事件里的 turnId 寻址。 */
function makeRemountedStreamState() {
  return {
    currentTurnMessageId: null as string | null,
    committedAssistantMessageIds: new Set<string>(),
    lastDeltaSeqByTurn: new Map<string, number>(),
      segmentRedirectByTurn: new Map<string, { segmentId: string; splitAtAttempt: number }>(),
  };
}

function turnText(turn: TraceTurn): string {
  return turn.nodes
    .filter((node) => node.type === 'assistant_text')
    .map((node) => node.content)
    .join('');
}

describe('F4 切回重水化：streamSnapshot partial 合入与流式续接', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: {
        invoke: mockInvoke,
        on: vi.fn(() => () => {}),
        off: vi.fn(),
      },
    };
    useSessionStore.setState({
      sessions: [],
      currentSessionId: null,
      messages: [],
      todos: [],
      streamSnapshot: null,
      isLoading: false,
      error: null,
      unreadSessionIds: new Set<string>(),
      runningSessionIds: new Set<string>(),
      sessionRuntimes: new Map(),
      backgroundSessions: [],
      hasOlderMessages: false,
      isLoadingOlder: false,
    });
    useStreamingMessageAccumulatorStore.setState({ entries: {}, visibleEntries: {} });
    useAppStore.setState({ isProcessing: false, processingSessionIds: new Set<string>() });
    useTaskStore.setState({ sessionStates: {} });
    useBackgroundTaskStore.setState({ tasks: [] });

    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return { success: true, data: makeSession(makeSnapshot()) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected domain call: ${action}` } };
    });
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.CONTEXT_HEALTH_GET) return null;
      return null;
    });
  });

  it.each([undefined, 'app-restart'] as const)(
    'renders a background session-work snapshot on reload (reason: %s)',
    async (interruptionReason) => {
      const session = makeSession(makeSnapshot({
        runId: 'session-work-test',
        content: '',
        reasoning: '',
        toolCalls: [{ id: 'write-1', name: 'Write', arguments: '{' }],
        interruptionReason,
      }), { activeRun: false, status: 'running' });
      mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({
        success: true,
        data: action === 'load' ? session : [],
      }));

      await useSessionStore.getState().switchSession(session.id);
      const { messages } = useSessionStore.getState();
      const turn = projectTurns(messages, session.id, false).turns.at(-1);
      expect(turn).toBeDefined();
      if (!turn) throw new Error('Expected the recovered turn');
      const node = turn.nodes.find((candidate) => candidate.toolCall?.id === 'write-1');
      expect(node?.metadata?.streamRecovery).toBeDefined();
      expect(node?.toolCall?.success).toBeUndefined();
      const view = render(<TurnCard turn={turn} sessionId={session.id} isLastTurn />);
      try {
        if (interruptionReason) {
          expect(view.getByTestId('interrupt-timeline-step').textContent).toContain('应用重启时中断');
        } else {
          expect(view.queryByTestId('interrupt-timeline-step')).toBeNull();
          expect(view.container.textContent).toContain('写入中…');
          expect(useAppStore.getState().processingSessionIds.has(session.id)).toBe(true);
        }
      } finally {
        view.unmount();
      }
    },
  );

  // Real run: the page refreshed while only the helper of a stopped backup was left. Its own unfinished
  // status check came back as "running 1 command" and stayed for a minute and a half.
  it('drops the restored step of a helper once its command hit the limit or the helper ended', async () => {
    const helper = (args: string, extra: Partial<StreamRecoverySnapshot> = {}) => makeSession(makeSnapshot({
      runId: 'session-work-backup', content: '', reasoning: '', deltaSeq: 12, streamSegment: 0, segmentBaseDeltaSeq: 0,
      toolCalls: [{ id: 'poll-1', name: 'Bash', arguments: args }], ...extra,
    }), { activeRun: false, status: 'running' });
    let session = helper('{"comm');
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({ success: true, data: action === 'load' ? session : [] }));
    const report = (status: string, commandTimedOut?: true) => act(() => useBackgroundTaskStore.setState({
      tasks: [{ id: 'session-work-backup', sessionId: 'session-1', status, metadata: { commandTimedOut } }] as never,
    }));
    // The other inputs stay the same, as on the page, so only the task report can bring the change.
    const none: never[] = [];
    const page = renderHook(() => useTurnProjection(useSessionStore((state) => state.messages), 'session-1', true, none, none));
    const steps = () => page.result.current.turns.flatMap((turn) => turn.nodes.flatMap((node) => node.toolCall?.id ?? []));
    const reload = () => act(() => useSessionStore.getState().switchSession('session-1', { force: true }));
    const reopen = () => {
      useSessionStore.setState({ currentSessionId: null, messages: [] });
      return act(() => useSessionStore.getState().switchSession('session-1'));
    };

    report('running');
    await reopen();
    expect(steps()).toEqual(['poll-1']);
    // The command stops while the restored step is on screen.
    report('running', true);
    expect(steps()).toEqual([]);
    expect(page.result.current.turns).toHaveLength(2);
    // Another refresh brings the same step back, further along. A sent message clears the stored snapshot.
    session = helper('{"command":"sleep 180"}', { deltaSeq: 20 });
    await reload();
    expect(steps()).toEqual([]);
    act(() => useSessionStore.getState().addMessage({ id: 'u-3', role: 'user', content: '再跑一次', timestamp: 9_000 }));
    expect(steps()).toEqual([]);
    // The helper started the command again: its step is real work.
    report('running');
    expect(steps()).toEqual(['poll-1']);
    report('completed');
    expect(steps()).toEqual([]);
    // A step the restart cut off keeps saying so, whatever became of the helper.
    session = helper('{"command":"sleep 180"}', { interruptionReason: 'app-restart' });
    await reopen();
    expect(steps()).toEqual(['poll-1']);
    // Steps of the conversation itself have no background task.
    session = helper('{"command":"ls"}', { runId: 'run-foreground' });
    await reopen();
    expect(steps()).toEqual(['poll-1']);
  });

  it('重水化把非 final snapshot 合入为 streaming assistant 消息，partial 经真实投影上屏，后续流式事件无缝接上', async () => {
    await useSessionStore.getState().switchSession('session-1');

    // 1) partial 合入：messages 末尾多了以 snapshot.turnId 为 id 的 assistant 消息；
    //    snapshot 本体留在 store（不走 addMessage，不被无条件清掉）。
    const { messages, streamSnapshot } = useSessionStore.getState();
    expect(streamSnapshot?.turnId).toBe(SNAPSHOT_TURN_ID);
    const recoveryMessage = messages.find((message) => message.id === SNAPSHOT_TURN_ID);
    expect(recoveryMessage?.role).toBe('assistant');
    expect(recoveryMessage?.content).toBe('已经生成的部分');
    expect(recoveryMessage?.reasoning).toBe('思考了一半');

    // 2) 真实投影：末轮是 streaming 活动轮，partial 正文可见。
    const baseProjection = projectTurns(messages, 'session-1', true);
    const activeTurn = baseProjection.turns[baseProjection.activeTurnIndex];
    expect(activeTurn.status).toBe('streaming');
    expect(turnText(activeTurn)).toContain('已经生成的部分');

    // 3) 后续流式事件到达：hook 已重挂载（currentTurnMessageId 丢失），
    //    只能按事件里的 turnId 寻址——合入的消息 id 就是 snapshot.turnId，自然命中。
    applyConversationStreamEvent(
      { type: 'stream_chunk', sessionId: 'session-1', data: { turnId: SNAPSHOT_TURN_ID, content: '，切走期间的后续' } },
      makeRemountedStreamState(),
      makeRealActions(),
    );
    const entries = useStreamingMessageAccumulatorStore.getState().entries;
    expect(entries[SNAPSHOT_TURN_ID]?.contentDelta).toBe('，切走期间的后续');

    // 4) overlay 叠加后：用户看到 partial + 新增量连成一段。
    const overlaid = applyStreamingMessageDeltasToProjection(
      projectTurns(useSessionStore.getState().messages, 'session-1', true),
      useSessionStore.getState().messages,
      entries,
    );
    const overlaidTurn = overlaid.turns[overlaid.turns.length - 1];
    expect(turnText(overlaidTurn)).toBe('已经生成的部分，切走期间的后续');

    // 5) 提交按 turnId 找到草稿，用落库 id 替换它；accumulator 被消费后投影内容不翻倍。
    useStreamingMessageAccumulatorStore.getState().consumeDelta(SNAPSHOT_TURN_ID);
    applyConversationStreamEvent(
      {
        type: 'message',
        sessionId: 'session-1',
        data: {
          turnId: SNAPSHOT_TURN_ID,
          id: 'host-msg-1',
          content: '已经生成的部分，切走期间的后续',
          reasoning: '思考了一半',
        },
      },
      makeRemountedStreamState(),
      makeRealActions(),
    );
    const committed = useSessionStore.getState().messages;
    expect(committed.map((message) => message.id)).toEqual(['u-1', 'a-1', 'u-2', 'host-msg-1']);
    expect(committed.find((message) => message.id === 'host-msg-1')?.content)
      .toBe('已经生成的部分，切走期间的后续');

    const finalProjection = projectTurns(committed, 'session-1', false);
    expect(turnText(finalProjection.turns[finalProjection.turns.length - 1]))
      .toBe('已经生成的部分，切走期间的后续');
  });

  it('banner 匹配：按节点归属命中被中断的轮，不误伤其它轮；会话仍在跑时不盖过 drafting', async () => {
    await useSessionStore.getState().switchSession('session-1');
    const snapshot = useSessionStore.getState().streamSnapshot;
    expect(snapshot).not.toBeNull();

    const projection = projectTurns(useSessionStore.getState().messages, 'session-1', true);
    const [firstTurn, interruptedTurn] = projection.turns;

    // 快照 turnId 是 host 现铸的 UUID，投影 turnId 是位置序号 turn-N —— 按 turnId 相等
    // 匹配恒 false（旧 bug）；节点归属匹配能命中真正被中断的那一轮。
    expect(interruptedTurn.turnId).not.toBe(SNAPSHOT_TURN_ID);
    expect(hasIncompleteStreamSnapshot(snapshot, interruptedTurn)).toBe(true);
    expect(hasIncompleteStreamSnapshot(snapshot, firstTurn)).toBe(false);
  });

  it('snapshot 里的在途 toolCalls 随 partial 一起投影成工具节点', async () => {
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return {
          success: true,
          data: makeSession(makeSnapshot({
            content: '',
            reasoning: '',
            toolCalls: [{ id: 'tc-1', name: 'Bash', arguments: '{"command":"ls"}' }],
            incompleteToolCallIds: ['tc-1'],
          })),
        };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected domain call: ${action}` } };
    });

    await useSessionStore.getState().switchSession('session-1');
    const projection = projectTurns(useSessionStore.getState().messages, 'session-1', true);
    const toolNode = projection.turns[projection.turns.length - 1].nodes
      .find((node) => node.type === 'tool_call');
    expect(toolNode?.toolCall?.id).toBe('tc-1');
    expect(toolNode?.toolCall?.name).toBe('Bash');
  });

  it('reload 尾窗里 interrupted 终态否决 activeRun 残影，时间线与侧栏都不复活运行态', async () => {
    const interruptedSnapshot = makeSnapshot({
      content: '',
      reasoning: '',
      toolCalls: [{
        id: 'write-reload',
        name: 'Write',
        arguments: '{"file_path":"/workspace/reload-proof.md","content":"not executed"}',
      }],
    });
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return {
          success: true,
          data: makeSession(interruptedSnapshot, {
            status: 'interrupted',
            activeRun: true,
            messages: [
              { id: 'u-reload', role: 'user', content: '写入 reload-proof.md', timestamp: 1 },
              { id: 'a-cancelled', role: 'assistant', content: '[cancelled]', timestamp: 2 },
            ],
          }),
        };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected domain call: ${action}` } };
    });

    await useSessionStore.getState().switchSession('session-1');

    expect(useAppStore.getState().processingSessionIds.has('session-1')).toBe(false);
    expect(useTaskStore.getState().sessionStates['session-1']?.status).toBe('idle');
    const projection = projectTurns(useSessionStore.getState().messages, 'session-1', false);
    expect(projection.activeTurnIndex).toBe(-1);
    expect(projection.turns.at(-1)?.status).toBe('completed');
    const recoveryTool = projection.turns.at(-1)?.nodes.find((node) => node.type === 'tool_call');
    expect(recoveryTool?.metadata?.streamInterruptionReason).toBe('user');
    expect(recoveryTool?.toolCall?.args).toMatchObject({ file_path: '/workspace/reload-proof.md' });
  });

  it('重试锚点不回归：合入 recovery 消息后 deriveRetryTurnMessage 仍锁定触发的用户消息', async () => {
    await useSessionStore.getState().switchSession('session-1');
    const { messages, streamSnapshot } = useSessionStore.getState();
    // 末位已是合入的 assistant partial，但锚点要跳过它拿到 u-2。
    expect(messages[messages.length - 1].id).toBe(SNAPSHOT_TURN_ID);
    expect(deriveRetryTurnMessage(streamSnapshot, messages)?.id).toBe('u-2');
  });

  it('two Stops before the second reply keep the recovery snapshot and Continue on the first prompt', async () => {
    const firstPrompt = { id: 'u-tea', role: 'user', content: '100 afternoon-tea ideas', timestamp: 1_000 } as const;
    const secondPrompt = { id: 'u-desk', role: 'user', content: '100 desk-tidying tips', timestamp: 4_000 } as const;
    const snapshot = makeSnapshot({
      content: 'Tea marker: scones and lemon cakes',
      reasoning: 'Plan the afternoon-tea list',
      timestamp: 4_002,
      interruptionReason: 'user',
    });
    const persistedMessages: Message[] = [
      firstPrompt,
      {
        id: 'first-stop', role: 'assistant', content: snapshot.content + '\n\n[cancelled]', timestamp: 3_001,
        metadata: { correlation: { turnId: snapshot.turnId } },
      },
      secondPrompt,
      { id: 'second-stop', role: 'assistant', content: '[cancelled]', timestamp: 4_001 },
    ];
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({
      success: true,
      data: action === 'load'
        ? makeSession(snapshot, { status: 'interrupted', activeRun: false, messages: persistedMessages })
        : [],
    }));

    await useSessionStore.getState().switchSession('session-1');
    const { messages, streamSnapshot } = useSessionStore.getState();
    expect(messages.map((message) => message.id)).toEqual([
      firstPrompt.id, 'first-stop', snapshot.turnId, secondPrompt.id, 'second-stop',
    ]);
    const [first, second] = projectTurns(messages, 'session-1', false).turns;
    expect(hasIncompleteStreamSnapshot(streamSnapshot, second)).toBe(false);
    expect(hasIncompleteStreamSnapshot(streamSnapshot, first)).toBe(true);
    expect(turnText(first)).toBe(snapshot.content);
    expect(turnText(second)).toBe('');
    expect(getTurnThinkingSegments(second)).toEqual([]);
    expect(deriveRetryTurnMessage(streamSnapshot, messages)?.id).toBe(firstPrompt.id);

    applyConversationStreamEvent(
      { type: 'message', sessionId: 'session-1', data: {
        turnId: snapshot.turnId, id: 'first-stop', content: persistedMessages[1].content,
      } },
      makeRemountedStreamState(),
      makeRealActions(),
    );
    await useSessionStore.getState().switchSession('session-1', { force: true });
    const { turns } = projectTurns(useSessionStore.getState().messages, 'session-1', false);
    expect(turnText(turns[0])).toBe(snapshot.content);
    expect(turnText(turns[1])).toBe('');
  });

  it('a late delta from the first stopped draft stays with its own prompt during the second Stop', async () => {
    const firstPrompt = { id: 'u-tea', role: 'user', content: 'Afternoon tea ideas', timestamp: 1_000 } as const;
    const secondPrompt = { id: 'u-desk', role: 'user', content: 'Desk-tidying tips', timestamp: 5_000 } as const;
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({
      success: true,
      data: action === 'load'
        ? makeSession(null, { status: 'interrupted', activeRun: false, messages: [firstPrompt] })
        : [],
    }));
    await useSessionStore.getState().switchSession('session-1');
    const actions = makeRealActions();
    const streamState = makeRemountedStreamState();
    applyConversationStreamEvent(
      { type: 'turn_start', sessionId: 'session-1', data: { turnId: SNAPSHOT_TURN_ID } },
      streamState,
      actions,
    );
    applyConversationStreamEvent(
      { type: 'stream_reasoning', sessionId: 'session-1', data: { turnId: SNAPSHOT_TURN_ID, content: 'Plan the tea list' } },
      streamState,
      actions,
    );
    applyConversationStreamEvent(
      { type: 'stream_chunk', sessionId: 'session-1', data: { turnId: SNAPSHOT_TURN_ID, content: 'Scones and cakes' } },
      streamState,
      actions,
    );
    actions.addMessage(secondPrompt);

    const expectSeparatedTurns = () => {
      const { messages } = useSessionStore.getState();
      const { entries } = useStreamingMessageAccumulatorStore.getState();
      const [first, second] = applyStreamingMessageDeltasToProjection(
        projectTurns(messages, 'session-1', false), messages, entries,
      ).turns;
      expect(turnText(second)).toBe('');
      expect(getTurnThinkingSegments(second)).toEqual([]);
      expect(turnText(first)).toBe('Scones and cakes');
      expect(getTurnThinkingSegments(first).map((segment) => segment.text)).toEqual(['Plan the tea list']);
    };
    expectSeparatedTurns();

    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({
      success: true,
      data: action === 'load' ? makeSession(null, {
        status: 'interrupted',
        activeRun: false,
        messages: [firstPrompt, secondPrompt, {
          id: 'second-stop', role: 'assistant', content: '[cancelled]', timestamp: 5_001,
        }],
      }) : [],
    }));
    await useSessionStore.getState().switchSession('session-1', { force: true });
    expectSeparatedTurns();
  });

  it('a later user row does not mark an active recovered reply as interrupted', async () => {
    const snapshot = makeSnapshot();
    const session = makeSession(snapshot);
    session.messages.push({
      id: 'redirect',
      role: 'user',
      content: 'Change the request',
      timestamp: snapshot.timestamp + 1,
      metadata: { runtimeSteer: true },
    });
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => ({
      success: true,
      data: action === 'load' ? session : [],
    }));

    await useSessionStore.getState().switchSession('session-1');
    const { messages } = useSessionStore.getState();
    const [, original, redirected] = projectTurns(messages, 'session-1', true).turns;
    expect(turnText(original)).toBe(snapshot.content);
    expect(getTurnThinkingSegments(original).map((segment) => segment.text)).toEqual([snapshot.reasoning]);
    expect(turnText(redirected)).toBe('');
    expect(messages.find((message) => message.id === snapshot.turnId)?.metadata?.streamInterruptionReason)
      .toBeUndefined();
  });

  it('final snapshot 不合入（流已完整落库，DB 消息才是权威）', async () => {
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SESSION && action === 'load') {
        return { success: true, data: makeSession(makeSnapshot({ isFinal: true, streamStatus: 'complete' })) };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') {
        return { success: true, data: [] };
      }
      return { success: false, error: { message: `unexpected domain call: ${action}` } };
    });

    await useSessionStore.getState().switchSession('session-1');
    expect(useSessionStore.getState().messages.some((message) => message.id === SNAPSHOT_TURN_ID)).toBe(false);
  });
});
