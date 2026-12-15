// @vitest-environment jsdom
// ============================================================================
// N-FIX-COMPUTERUSE-TARGET-APP-LEASE-FU1：host 生产链路捕获的原始 tool_call_start
// （tests/fixtures/cuaRunningAppEvents.ts，tests/unit/agent/cuaRunningApp.test.ts 钉住）
// 回放进生产渲染消费者：applyToolExecutionEvent（直播事件处理器）→ projectTurns
// （时间线投影）→ ToolStepGroup（折叠行 / 展开行）与 ToolHeader。
//
// 现场缺陷：审批卡点名「备忘录」，直播行却是通用的「正在操作电脑」。
// 现场复现图：docs/zcode-1024/realrun200/01-N-COMPUTERUSE-TARGET-APP-LEASE-FU1 的
// 11-background-current.png。
// ============================================================================
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { NOTES_TYPE_TEXT, RAW_TOOL_CALL_START, RAW_TYPE_TEXT_START, type RawToolCallStartEvent } from '../../fixtures/cuaRunningAppEvents';
import { applyConversationStreamEvent } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import type { ConversationStreamEventActions } from '../../../src/renderer/hooks/agent/effects/streamEventTypes';
import {
  applyToolExecutionEvent,
  type ToolExecutionEventDeps,
} from '../../../src/renderer/hooks/agent/effects/useToolExecutionEffects';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolHeader } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolHeader';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { languages } from '../../../src/renderer/i18n';

const SESSION = 'session-notes-totals';
const NOW = 1_794_742_898_104;
const USER_MESSAGE: Message = {
  id: 'user-1',
  role: 'user',
  content: '核对我会议记录里的合计',
  timestamp: NOW,
};

type LiveCall = ToolCall & { turnId: string; targetContext?: ToolCall['targetContext'] };

function liveCall(event: RawToolCallStartEvent): LiveCall {
  return event.data as LiveCall;
}

/**
 * 直播链路原样回放：新一轮开始 → host 落库的 assistant 消息（带这条调用）→ 引擎的
 * tool_call_start → 回复一直没到。返回投影出的那一步，与直播时喂给 ToolStepGroup 的同形。
 */
function replay(event: RawToolCallStartEvent, success?: boolean): { node: TraceNode; nodes: TraceNode[] } {
  const call = liveCall(event);
  let current: Message[] = [USER_MESSAGE];
  const getMessages = () => current;
  const setMessages = (next: Message[]) => { current = next; };
  const updateMessage = (id: string, updates: Partial<Message>) => {
    setMessages(current.map((message) => (message.id === id ? { ...message, ...updates } : message)));
  };
  const state = {
    currentTurnMessageId: null as string | null,
    committedAssistantMessageIds: new Set<string>(),
    lastDeltaSeqByTurn: new Map<string, number>(),
    segmentRedirectByTurn: new Map<string, { segmentId: string; splitAtAttempt: number }>(),
  };
  const actions: ConversationStreamEventActions = {
    addMessage: (message) => setMessages([...current, message]),
    updateMessage,
    appendStreamingMessageDelta: () => {},
    setMessages,
    getMessages,
    queueUpdate: () => {},
    now: () => NOW,
  };
  const deps: ToolExecutionEventDeps = {
    clearAgentPointers: () => {},
    debug: () => {},
    dispatchBridgeToolCall: () => {},
    getCurrentSessionId: () => SESSION,
    getCurrentTurnMessageId: () => state.currentTurnMessageId,
    getMessages,
    isDev: false,
    now: () => NOW,
    queueUpdate: () => {},
    recordAgentPointer: () => {},
    setActiveToolProgress: () => {},
    setCapabilityGapNotice: () => {},
    setLastEventAt: () => {},
    setToolTimeoutWarning: () => {},
    updateMessage,
    warn: () => {},
  };

  applyConversationStreamEvent(
    { type: 'turn_start', sessionId: SESSION, data: { turnId: call.turnId } },
    state,
    actions,
  );
  applyConversationStreamEvent({
    type: 'message',
    sessionId: SESSION,
    data: {
      id: call.turnId,
      turnId: call.turnId,
      content: '',
      toolCalls: [{
        id: call.id,
        name: call.name,
        arguments: call.arguments,
        targetContext: call.targetContext,
        guiTakeoverDisclosure: call.guiTakeoverDisclosure,
      }],
    },
  }, state, actions);
  applyToolExecutionEvent({ ...event, sessionId: SESSION }, deps);

  if (success !== undefined) {
    applyToolExecutionEvent({
      type: 'tool_call_end',
      sessionId: SESSION,
      data: { toolCallId: call.id, success, output: success ? 'ok' : 'failed' },
    }, deps);
  }

  const { turns } = projectTurns(current, SESSION, true);
  const nodes = turns.flatMap((turn) => turn.nodes);
  const node = nodes.find((candidate) => candidate.toolCall?.id === call.id);
  if (!node) throw new Error(`live step ${call.id} was not projected`);
  return { node, nodes };
}

const headText = () => (screen.getByTestId('tool-group-head-label').textContent ?? '').replace(/\s+/g, ' ').trim();
const rowText = (name: string) => (screen.getByTestId(`tool-call-row-${name}`).textContent ?? '').replace(/\s+/g, ' ').trim();

function goLive(language: 'zh' | 'en', streamingTurn = false) {
  useAppStore.setState({ language, processingSessionIds: new Set([SESSION]), isProcessing: true });
  useSessionStore.setState({ currentSessionId: SESSION });
  return { sessionId: SESSION, isStreamingTurn: streamingTurn } as const;
}

describe('cua-driver 运行行回放 host 原始 tool_call_start', () => {
  beforeEach(() => {
    useAppStore.setState({ processingSessionIds: new Set<string>(), isProcessing: false });
  });
  afterEach(() => {
    cleanup();
    useAppStore.setState({ processingSessionIds: new Set<string>(), isProcessing: false });
    useSessionStore.setState({ currentSessionId: null });
  });

  describe.each([
    ['zh', '正在操作：备忘录', '运行中 · ', '正在操作电脑'],
    ['en', 'Operating: Notes', 'In progress · ', 'Controlling the computer'],
  ] as const)('界面语言 %s', (language, named, runningPrefix, generic) => {
    it('type_text 运行时折叠组头和展开行都显示目标应用', () => {
      const { node } = replay(RAW_TYPE_TEXT_START[language]);
      const view = render(<ToolStepGroup nodes={[node]} {...goLive(language)} />);
      expect(headText()).toBe(`${runningPrefix}${named}`);
      view.unmount();

      render(<ToolStepGroup nodes={[node]} {...goLive(language)} defaultExpanded />);
      const text = rowText(NOTES_TYPE_TEXT.name);
      expect(text).toContain(named);
      process.stdout.write(`CUA_LIVE_ROW ${language} type_text ${text}\n`);
    });

    it('type_text ToolHeader pending 显示目标应用', () => {
      goLive(language);
      const { container } = render(<ToolHeader toolCall={liveCall(RAW_TYPE_TEXT_START[language])} status="pending" />);
      expect(container.textContent).toContain(named);
    });

    it('type_text ToolHeader awaitingApproval 不显示运行句', () => {
      goLive(language);
      const { container } = render(<ToolHeader toolCall={liveCall(RAW_TYPE_TEXT_START[language])} status="pending" awaitingApproval />);
      expect(container.textContent).not.toContain(named);
    });

    it.each([
      ['completed', '操作了电脑', 'Controlled the computer'],
      ['failed', '操作电脑未成功', 'Could not control the computer'],
    ] as const)('type_text %s 使用通用结果文案，不显示运行句', (status, zh, en) => {
      const event = RAW_TYPE_TEXT_START[language];
      const success = status === 'completed';
      const { node } = replay(event, success);
      const expected = language === 'zh' ? zh : en;
      render(<ToolStepGroup nodes={[node]} {...goLive(language)} defaultExpanded />);
      const text = rowText(NOTES_TYPE_TEXT.name);
      expect(text).toContain(expected);
      expect(text).not.toContain(named);

      const header = render(<ToolHeader toolCall={liveCall(event)} status={success ? 'success' : 'error'} />);
      expect(header.container.textContent).toContain(expected);
      expect(header.container.textContent).not.toContain(named);
    });

    it('折叠行说出应用；展开后的步骤行、直播中间档同一句', () => {
      const { node } = replay(RAW_TOOL_CALL_START[language]);
      // 原始事件的调用 id 与投影出的那一步一一对应。
      expect(node.toolCall?.id).toBe(RAW_TOOL_CALL_START[language].data?.id);

      const view = render(<ToolStepGroup nodes={[node]} {...goLive(language)} />);
      expect(headText()).toBe(`${runningPrefix}${named}`);
      process.stdout.write(`CUA_LIVE_ROW ${language} collapsed ${headText()}\n`);
      view.unmount();

      render(<ToolStepGroup nodes={[node]} {...goLive(language)} defaultExpanded />);
      expect(headText()).toBe(`${runningPrefix}${named}`);
      expect(rowText('mcp__cua-driver__click')).toContain(named);
      process.stdout.write(`CUA_LIVE_ROW ${language} expanded-row ${rowText('mcp__cua-driver__click')}\n`);
      cleanup();

      render(<ToolStepGroup nodes={[node]} {...goLive(language, true)} />);
      expect(headText()).toBe(`${runningPrefix}${named}`);
      expect(rowText('mcp__cua-driver__click')).toContain(named);
    });

    it('没有应用身份的步骤（整桌面截图）保持通用文案', () => {
      const { node } = replay(RAW_TOOL_CALL_START.noContext);
      render(<ToolStepGroup nodes={[node]} {...goLive(language)} />);
      expect(headText()).toBe(`${runningPrefix}${generic}`);
      expect(headText()).not.toContain(language === 'zh' ? '：' : ':');
      process.stdout.write(`CUA_LIVE_ROW ${language} noContext-collapsed ${headText()}\n`);
    });
  });

  it('同一组里只有这条 cua-driver 调用带应用名，别的步骤不被牵连', () => {
    const { node } = replay(RAW_TOOL_CALL_START.zh);
    const read: TraceNode = {
      id: 'read-node', type: 'tool_call', content: '', timestamp: NOW,
      toolCall: { id: 'read-1', name: 'Read', args: { file_path: '/tmp/会议记录.md' }, success: true, result: '# 会议记录\n合计 1280' },
    } as TraceNode;
    const { container } = render(<ToolStepGroup nodes={[read, node]} {...goLive('zh')} defaultExpanded />);
    expect(rowText('Read')).not.toContain('备忘录');
    expect(rowText('mcp__cua-driver__click')).toContain('正在操作：备忘录');
    expect(container.textContent).not.toContain('com.apple.Notes');
    expect(container.textContent).not.toContain('cua-driver');
  });

  it.each([
    ['入参里的名字（模型给的启动名）', { id: 'launch', name: 'mcp__cua-driver__launch_app', arguments: { name: '备忘录' } }],
    ['入参里的目标应用', { id: 'raw-target', name: 'mcp__cua-driver__click', arguments: { pid: 4321, targetApp: '备忘录' } }],
    ['只有 bundle id 的应用身份', { id: 'bundle', name: 'mcp__cua-driver__click', arguments: { pid: 4321, x: 1, y: 2 }, targetContext: { kind: 'app' as const, iconHint: 'com.apple.Notes' } }],
    ['非电脑操作工具的应用身份', { id: 'other-mcp', name: 'mcp__other-server__run', arguments: {}, targetContext: { kind: 'app' as const, label: '备忘录' } }],
  ])('%s不成应用名：运行行保持通用', (_shape, toolCall) => {
    const node: TraceNode = {
      id: `node-${toolCall.id}`, type: 'tool_call', content: '', timestamp: NOW, toolCall: {
        id: toolCall.id, name: toolCall.name, args: toolCall.arguments, targetContext: 'targetContext' in toolCall ? toolCall.targetContext : undefined,
      },
    } as TraceNode;
    const { container } = render(<ToolStepGroup nodes={[node]} {...goLive('zh')} defaultExpanded />);
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).not.toContain('备忘录');
    expect(text).not.toContain('com.apple.Notes');
  });

  it('ToolHeader：cua-driver 与旧 computer_use 读同一处 host 应用名', () => {
    useAppStore.setState({ language: 'zh' });
    const call = liveCall(RAW_TOOL_CALL_START.zh);
    const view = render(<ToolHeader toolCall={{ id: call.id, name: call.name, arguments: call.arguments, targetContext: call.targetContext }} status="pending" />);
    expect(view.container.textContent).toContain('正在操作：备忘录');
    view.unmount();

    const legacy = render(<ToolHeader toolCall={{ id: 'legacy', name: 'computer_use', arguments: { action: 'type', text: '合计' }, targetContext: { kind: 'app', label: '备忘录' } }} status="pending" />);
    expect(legacy.container.textContent).toContain('正在操作：备忘录');
  });

  it.each(['zh', 'en'] as const)('组头状态词（%s）来自 i18n，不是裸英文状态', (language) => {
    const { node } = replay(RAW_TOOL_CALL_START[language]);
    render(<ToolStepGroup nodes={[node]} {...goLive(language)} />);
    expect(headText()).toBe(`${languages[language].toolGroup.statusRunning} · ${language === 'zh' ? '正在操作：备忘录' : 'Operating: Notes'}`);
  });
});
