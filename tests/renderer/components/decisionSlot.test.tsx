// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  Message,
  PermissionRequest,
  PlanApprovalRecord,
  StreamRecoverySnapshot,
  UserQuestionRequest,
} from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const normalRequest: PermissionRequest = {
  id: 'normal-request',
  sessionId: 'session-current',
  tool: 'Write',
  type: 'file_write',
  details: { path: '/workspace/report.md' },
  timestamp: 1,
};

const secondNormalRequest: PermissionRequest = {
  id: 'second-normal-request',
  sessionId: 'session-current',
  tool: 'Read',
  type: 'file_read',
  details: { path: '/workspace/source.md' },
  timestamp: 2,
};

const dangerousRequest: PermissionRequest = {
  id: 'dangerous-request',
  sessionId: 'session-current',
  tool: 'Bash',
  type: 'dangerous_command',
  details: { command: 'rm -rf /workspace/dist' },
  timestamp: 3,
};

const writebackRequest = {
  id: 'writeback-request',
  sessionId: 'session-current',
  tool: 'mail_send',
  type: 'mcp',
  details: {
    to: ['team@example.com'],
    subject: 'Q3 复盘',
    content: '正文',
  },
  timestamp: 4,
} as unknown as PermissionRequest;

const userQuestion: UserQuestionRequest = {
  id: 'question-1',
  sessionId: 'session-current',
  questions: [{
    question: '选哪个方案？',
    header: '方案',
    options: [
      { label: '方案 A (推荐)', description: '更快交付' },
      { label: '方案 B', description: '覆盖更全' },
    ],
  }],
  timestamp: 5,
};

const planApproval: PlanApprovalRecord = {
  status: 'pending',
  originalPlan: '1. 改槽位\n2. 跑测试',
  steps: [
    { id: 'step-1', content: '改槽位', originalContent: '改槽位' },
    { id: 'step-2', content: '跑测试', originalContent: '跑测试' },
  ],
};

const planTarget = {
  sessionId: 'session-current',
  messageId: 'plan-message',
  toolCallId: 'plan-tool',
  approval: planApproval,
};

const storeState = vi.hoisted(() => ({
  pendingPermissionRequest: null as PermissionRequest | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, PermissionRequest[]>,
  setPendingPermissionRequest: vi.fn(),
  recordPermissionDecision: vi.fn(),
}));
const currentSession = vi.hoisted(() => ({ id: 'session-current' as string | null }));
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const stallListeners = vi.hoisted(() => new Set<(payload: unknown) => void>());

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: typeof storeState) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: () => storeState },
  ),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: { currentSessionId: string | null; messages: Message[]; sessions: never[] }) => unknown) => (
      selector({ currentSessionId: currentSession.id, messages: [], sessions: [] })
    ),
    { getState: () => ({ currentSessionId: currentSession.id, messages: [], sessions: [] }) },
  ),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
// 代理行成员数据会顺带读一次 swarm 账本（与审批无关），不计入审批 invoke 的调用断言
const approvalInvoke = vi.hoisted(() => (channel: string, ...args: unknown[]) => (
  channel === 'swarm:list-trace-runs' ? Promise.resolve([]) : invoke(channel, ...args)
));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: approvalInvoke },
  ipcService: {
    invoke: approvalInvoke,
    on: (_channel: string, callback: (payload: unknown) => void) => {
      stallListeners.add(callback);
      return () => { stallListeners.delete(callback); };
    },
  },
}));

import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';
import { useRunControlStore } from '../../../src/renderer/stores/runControlStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

describe('DecisionSlot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSession.id = 'session-current';
    storeState.pendingPermissionRequest = null;
    storeState.pendingPermissionSessionId = null;
    storeState.queuedPermissionRequests = {};
    window.localStorage.clear();
    useTaskStore.setState({ sessionStates: {} });
    useRunControlStore.getState().publishActions(null);
    useToastStore.setState({ toasts: [] });
    stallListeners.clear();
  });

  afterEach(() => {
    cleanup();
    useRunControlStore.getState().publishActions(null);
    useToastStore.setState({ toasts: [] });
    for (const request of [normalRequest, secondNormalRequest, dangerousRequest, writebackRequest]) {
      releaseApprovalResponse(request.id);
    }
  });

  it('挂在 PinnedTodoBar 之下、输入区相邻位置，时间线 Footer 不再渲染已决权限卡', () => {
    const chatSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/ChatView.tsx'),
      'utf8',
    );
    const traceSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/features/chat/TurnBasedTraceView.tsx'),
      'utf8',
    );
    const pinned = chatSource.indexOf('<PinnedTodoBar');
    const slot = chatSource.indexOf('<DecisionSlot');
    const workflow = chatSource.indexOf('<WorkflowLaunchCard />');

    expect(pinned).toBeGreaterThan(0);
    expect(slot).toBeGreaterThan(pinned);
    expect(workflow).toBeGreaterThan(slot);
    expect(traceSource).not.toContain('PermissionCard');
    expect(traceSource).not.toContain('resolvedPermissionRequests');
    expect(traceSource).toContain('calc(1.5rem + var(--toast-reserve, 0px))');
  });

  it('reviews and resolves a non-head approval without losing the other cards', async () => {
    const session = 'session-current';
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = session;
    storeState.queuedPermissionRequests = {
      [session]: [secondNormalRequest, dangerousRequest],
      foreign: [{ ...normalRequest, id: 'foreign', sessionId: 'foreign', details: { path: '/private/other.md' } }],
    };
    const { rerender } = render(<DecisionSlot />);
    const slot = screen.getByTestId('decision-slot');
    const active = () => slot.getAttribute('data-permission-request-id');
    const list = within(slot).getByRole('list', { name: '待你决定' });
    expect(within(list).getAllByRole('button')).toHaveLength(3);
    expect(list.textContent).not.toMatch(/other.md|workspace|rm -rf|Bash/);
    expect(active()).toBe(dangerousRequest.id);
    fireEvent.click(within(list).getByRole('button', { name: /读取文件 · source.md/ }));
    expect(active()).toBe(secondNormalRequest.id);
    expect(screen.getByTestId('permission-card').textContent).toContain('source.md');
    storeState.queuedPermissionRequests[session].push(writebackRequest);
    rerender(<DecisionSlot />);
    expect(active()).toBe(secondNormalRequest.id);
    expect(screen.getAllByTestId('permission-card')).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'y' });
    await waitFor(() => expect(storeState.recordPermissionDecision).toHaveBeenCalledWith(
      secondNormalRequest, 'once', session,
    ));
    expect(invoke.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE))
      .toEqual([[IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, secondNormalRequest.id, 'allow', session]]);
    storeState.queuedPermissionRequests[session] = [dangerousRequest, writebackRequest];
    rerender(<DecisionSlot />);
    expect(active()).toBe(dangerousRequest.id);
    expect(list.textContent).not.toContain('source.md');
    fireEvent.click(within(list).getByRole('button', { name: /report.md/ }));
    expect(active()).toBe(normalRequest.id);
  });

  it('resets a global selection when switching chats and hides the list for one approval', () => {
    storeState.queuedPermissionRequests = {
      'session-current': [dangerousRequest],
      global: [{ ...normalRequest, sessionId: undefined }],
      next: [{ ...dangerousRequest, id: 'next-danger', sessionId: 'next' }],
    };
    const { rerender } = render(<DecisionSlot />);
    fireEvent.click(screen.getByRole('button', { name: /report.md/ }));
    expect(screen.getByTestId('decision-slot').getAttribute('data-permission-request-id')).toBe(normalRequest.id);
    currentSession.id = 'next';
    rerender(<DecisionSlot />);
    expect(screen.getByTestId('decision-slot').getAttribute('data-permission-request-id')).toBe('next-danger');
    currentSession.id = 'empty';
    rerender(<DecisionSlot />);
    expect(screen.queryByRole('list', { name: '待你决定' })).toBeNull();
    expect(screen.getByTestId('permission-card').textContent).toContain('report.md');
  });

  it('三张请求只展示危险卡，卡头显示剩余两项，并按展示请求 id 裁决', async () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    storeState.queuedPermissionRequests = {
      'session-current': [secondNormalRequest, dangerousRequest],
    };

    render(<DecisionSlot />);

    const slot = screen.getByTestId('decision-slot');
    expect(slot.getAttribute('aria-label')).toBe('待你决定');
    expect(slot.className).toContain('chat-col-pad');
    expect(slot.className).not.toContain('overflow-y-auto');
    expect(screen.getByText('运行命令')).toBeTruthy();
    expect(screen.getAllByText('危险')).toHaveLength(1);
    expect(screen.getByTestId('permission-card').firstElementChild?.className).toContain('border-red-500');
    expect(screen.getByText('还有 2 项')).toBeTruthy();
    expect(screen.queryByText('写入文件')).toBeNull();
    expect(within(screen.getByTestId('permission-card')).getAllByRole('button').map((button) => button.textContent)).toEqual(['允许', '不允许']);
    expect(screen.getByTestId('permission-card-details-scroll').className).toContain('overflow-y-auto');
    // 超出卡高时底边渐隐，不硬切。
    expect(screen.getByTestId('permission-card-details-scroll').className).toContain('chat-scroll-fade');
    expect(screen.queryByTestId('permission-card-actions')).toBeNull();
    expect(screen.getByTestId('permission-card').className).not.toContain('px-4');
    expect(screen.getByTestId('permission-card').firstElementChild?.className).toContain(
      'max-h-[60vh]',
    );
    expect(screen.getByTestId('permission-card').firstElementChild?.className).toContain('shadow-md');
    expect(screen.getByTestId('permission-card').firstElementChild?.className).toContain('dark:shadow-2xl');

    fireEvent.click(screen.getByRole('button', { name: /^允许$/u }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE,
        dangerousRequest.id,
        'allow',
        dangerousRequest.sessionId,
      );
      expect(storeState.recordPermissionDecision).toHaveBeenCalledWith(
        dangerousRequest,
        'once',
        'session-current',
      );
    });
  });

  it('写回请求排在常规权限前，同级仍保持原队列顺序', () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    storeState.queuedPermissionRequests = {
      'session-current': [writebackRequest, secondNormalRequest],
    };

    render(<DecisionSlot />);

    expect(screen.getByText('发送邮件')).toBeTruthy();
    expect(screen.getByText('还有 2 项')).toBeTruthy();
    expect(screen.queryByText('写入文件')).toBeNull();
  });

  it('常规权限卡默认高亮主按钮，Enter = 允许一次', async () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    render(<DecisionSlot />);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^允许$/ }));
    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE,
        normalRequest.id,
        'allow',
        normalRequest.sessionId,
      );
    });
  });

  it('危险卡与写回卡的 Enter 均无效', () => {
    storeState.pendingPermissionRequest = dangerousRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    const view = render(<DecisionSlot />);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^不允许$/ }));
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(invoke).not.toHaveBeenCalled();

    view.unmount();
    storeState.pendingPermissionRequest = writebackRequest;
    render(<DecisionSlot />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^发送/ }));
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('Esc 只收起，迷你条点击或再按 Esc 展开，全程不发裁决 IPC', () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    render(<DecisionSlot />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('decision-slot-collapsed')).toBeTruthy();
    const alignmentContainer = screen.getByTestId('decision-slot-collapsed-container').parentElement;
    expect(alignmentContainer?.className).toContain('max-w-3xl');
    expect(alignmentContainer?.className).toContain('mx-auto');
    expect(alignmentContainer?.className).toContain('justify-end');
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('decision-slot-collapsed'));
    expect(screen.getByTestId('permission-card')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('permission-card')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('新请求到达时自动展开，不让新卡藏在迷你条后', () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    const view = render(<DecisionSlot />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('decision-slot-collapsed')).toBeTruthy();

    storeState.queuedPermissionRequests = { 'session-current': [secondNormalRequest] };
    view.rerender(<DecisionSlot />);

    expect(screen.getByTestId('permission-card')).toBeTruthy();
    expect(screen.queryByTestId('decision-slot-collapsed')).toBeNull();
  });

  it('当前会话没有待决请求时不渲染槽位', () => {
    storeState.queuedPermissionRequests = {
      'session-other': [dangerousRequest],
    };

    const view = render(<DecisionSlot />);

    expect(view.container.innerHTML).toBe('');
  });

  it('没有待决卡时，卡住提示挂在这个槽位并使用用户可见工具名', () => {
    render(<DecisionSlot />);
    expect(screen.queryByTestId('stall-notice')).toBeNull();
    act(() => {
      for (const listener of stallListeners) {
        listener({ sessionId: 'session-current', level: 'hint', phase: 'tool', detail: 'spawn_agent' });
      }
    });
    const text = screen.getByTestId('stall-notice').textContent ?? '';
    expect(text).toContain('卡住了：正在启动代理');
    expect(text).not.toContain('spawn_agent');
    expect(screen.getByRole('button', { name: '先停下' })).toBeTruthy();
  });

  it('有待决卡时不挂卡住提示', () => {
    storeState.pendingPermissionRequest = normalRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    render(<DecisionSlot />);
    act(() => {
      for (const listener of stallListeners) {
        listener({ sessionId: 'session-current', level: 'escalated', phase: 'tool', detail: 'Bash' });
      }
    });
    expect(screen.queryByTestId('stall-notice')).toBeNull();
    expect(screen.getByTestId('decision-slot')).toBeTruthy();
  });

  // 视图里按钮发起的审批（outsideAgentTurn）不挡这一轮，host 不停表：卡在等时主轮仍可能想了很久没回答。
  it('视图审批卡在等时卡住提示照常显示；先到的提示不因视图卡出现而丢；挡这一轮的卡出现才收起', () => {
    const viewRequest: PermissionRequest = {
      id: 'view-request', sessionId: 'session-current', tool: 'mcp__clock__get-time', type: 'network',
      details: {}, timestamp: 6, outsideAgentTurn: true,
    };
    const emit = (payload: unknown) => act(() => { for (const listener of stallListeners) listener(payload); });
    const { rerender } = render(<DecisionSlot />);
    emit({ sessionId: 'session-current', level: 'hint', phase: 'model', detail: 'model_thinking' });
    expect(screen.getByTestId('stall-notice').textContent).toContain('想了很久还没开始回答');

    storeState.pendingPermissionRequest = viewRequest;
    storeState.pendingPermissionSessionId = 'session-current';
    rerender(<DecisionSlot />);
    expect(screen.getByTestId('decision-slot')).toBeTruthy();
    expect(screen.getByTestId('stall-notice').textContent).toContain('想了很久还没开始回答');

    emit({ sessionId: 'session-current', level: 'hint', phase: 'model', detail: 'model_waiting' });
    expect(screen.getByTestId('stall-notice').textContent).toContain('卡住了：等模型回响');

    storeState.queuedPermissionRequests = { 'session-current': [normalRequest] };
    rerender(<DecisionSlot />);
    expect(screen.queryByTestId('stall-notice')).toBeNull();
    emit({ sessionId: 'session-current', level: 'escalated', phase: 'model', detail: 'model_thinking' });
    expect(screen.queryByTestId('stall-notice')).toBeNull();
  });

  it('流式中断收成一行槽位；继续复用原消息动作，成功后槽位消失', async () => {
    const snapshot: StreamRecoverySnapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-turn-1',
      content: '部分回复',
      reasoning: '',
      toolCalls: [{ id: 'write-1', name: 'Write', arguments: '{"file_path":"/workspace/report.md"}' }],
      estimatedTokens: 10,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    };
    const retryMessage: Message = {
      id: 'user-before-interrupt',
      role: 'user',
      content: '写一篇长文',
      timestamp: 0,
    };
    const onContinue = vi.fn().mockResolvedValue(true);

    render(<DecisionSlot streamInterruption={{ snapshot, retryMessage, onContinue }} />);

    const row = screen.getByTestId('stream-interruption-decision');
    expect(row.textContent).toContain('上次回复已中断，写入 report.md 未执行');
    expect(screen.queryByTestId('permission-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /继续/u }));

    await waitFor(() => expect(onContinue).toHaveBeenCalledWith(retryMessage));
    await waitFor(() => expect(screen.queryByTestId('decision-slot')).toBeNull());
  });

  it('空周期快照也走完整句：说清还没写出内容，不回显原请求，不消费光秃版文案', () => {
    const snapshot: StreamRecoverySnapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-empty-snapshot',
      content: '',
      reasoning: '',
      toolCalls: [],
      estimatedTokens: 0,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    };
    const retryMessage: Message = {
      id: 'user-empty-snapshot',
      role: 'user',
      content: '写入 reload-proof.md',
      timestamp: 0,
    };

    render(<DecisionSlot streamInterruption={{
      snapshot,
      retryMessage,
      onContinue: vi.fn().mockResolvedValue(true),
    }} />);

    const text = screen.getByTestId('stream-interruption-decision').textContent ?? '';
    expect(text).toContain('上次回复已中断，还没写出内容，可以继续');
    expect(text).not.toContain('reload-proof.md');
  });

  it('半截 Write 参数仍从快照恢复文件名并走完整版', () => {
    const snapshot: StreamRecoverySnapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-partial-write',
      content: '',
      reasoning: '',
      toolCalls: [{
        id: 'write-partial',
        name: 'Write',
        arguments: '{"file_path":"/workspace/reload-proof.md","content":"未完成',
      }],
      estimatedTokens: 2,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: ['write-partial'],
    };

    render(<DecisionSlot streamInterruption={{
      snapshot,
      retryMessage: { id: 'u-partial', role: 'user', content: '写文件', timestamp: 0 },
      onContinue: vi.fn().mockResolvedValue(true),
    }} />);

    expect(screen.getByTestId('stream-interruption-decision').textContent)
      .toContain('上次回复已中断，写入 reload-proof.md 未执行');
  });

  it('Enter 触发同一继续 handler；放弃走真实取消，成功后清掉当前中断槽位', async () => {
    const snapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-turn-2',
      content: '',
      reasoning: '',
      toolCalls: [{ id: 'write-2', name: 'Write', arguments: '{}' }],
      estimatedTokens: 0,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    } as StreamRecoverySnapshot;
    const retryMessage = { id: 'u-2', role: 'user', content: '继续写', timestamp: 0 } as Message;
    const onContinue = vi.fn().mockResolvedValue(true);
    const first = render(<DecisionSlot streamInterruption={{ snapshot, retryMessage, onContinue }} />);

    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith(retryMessage));
    first.unmount();

    // 放弃现在必须走真实取消（useAgent().cancel）：宿主把 waiting 的 durable run 终态化
    // 后任务状态落到 cancelled，本地水位与槽位收尾都发生在确认之后。
    useRunControlStore.getState().publishActions({
      interrupt: async () => {
        useTaskStore.getState().updateSessionState('session-current', { status: 'cancelled' });
      },
    });
    const abandonedSnapshot = { ...snapshot, turnId: 'interrupted-turn-3' };
    render(<DecisionSlot streamInterruption={{ snapshot: abandonedSnapshot, retryMessage, onContinue }} />);
    fireEvent.click(screen.getByRole('button', { name: '放弃' }));
    await waitFor(() => expect(screen.queryByTestId('decision-slot')).toBeNull());
    expect(window.localStorage.getItem('neo:interrupt:resolved:session-current:interrupted-turn-3')).toBe('abandoned');
  });

  it('放弃时取消未结算：槽位保留、不写本地水位、toast 给出可见反馈', async () => {
    const snapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-turn-unsettled',
      content: '',
      reasoning: '',
      toolCalls: [{ id: 'write-u', name: 'Write', arguments: '{}' }],
      estimatedTokens: 0,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    } as StreamRecoverySnapshot;
    useRunControlStore.getState().publishActions({
      interrupt: async () => {
        // 取止停在了 'cancelling'（/api/cancel 202 未结算 / IPC 抛错被 useAgent 吞掉）。
        useTaskStore.getState().updateSessionState('session-current', { status: 'cancelling' });
      },
    });
    render(<DecisionSlot streamInterruption={{
      snapshot,
      retryMessage: { id: 'u-unsettled', role: 'user', content: '写', timestamp: 0 } as Message,
      onContinue: vi.fn().mockResolvedValue(true),
    }} />);

    fireEvent.click(screen.getByRole('button', { name: '放弃' }));

    await waitFor(() => expect(useToastStore.getState().toasts.some(toast => toast.type === 'error')).toBe(true));
    expect(screen.getByTestId('stream-interruption-decision')).toBeTruthy();
    expect(window.localStorage.getItem('neo:interrupt:resolved:session-current:interrupted-turn-unsettled')).toBeNull();
  });

  it('放弃时聊天运行时未挂载：同样给可见反馈而不是静默', async () => {
    const snapshot = {
      sessionId: 'session-current',
      turnId: 'interrupted-turn-no-control',
      content: '',
      reasoning: '',
      toolCalls: [],
      estimatedTokens: 0,
      timestamp: 1,
      isFinal: false,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds: [],
    } as StreamRecoverySnapshot;
    render(<DecisionSlot streamInterruption={{
      snapshot,
      retryMessage: { id: 'u-no-control', role: 'user', content: '写', timestamp: 0 } as Message,
      onContinue: vi.fn().mockResolvedValue(true),
    }} />);

    fireEvent.click(screen.getByRole('button', { name: '放弃' }));

    await waitFor(() => expect(useToastStore.getState().toasts.some(toast => toast.type === 'error')).toBe(true));
    expect(screen.getByTestId('stream-interruption-decision')).toBeTruthy();
  });

  it('仅有 pending 权限请求时不把右栏内容信号置为 true', () => {
    const appSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/App.tsx'),
      'utf8',
    );
    const signalStart = appSource.indexOf('const hasTaskWorkbenchContent = (');
    const effectStart = appSource.indexOf('useEffect(() => {', signalStart);
    const activitySignal = appSource.slice(signalStart, effectStart);

    expect(signalStart).toBeGreaterThan(0);
    expect(effectStart).toBeGreaterThan(signalStart);
    expect(activitySignal).not.toMatch(/PermissionRequest|queuedPermissionRequests/u);
    expect(appSource).toContain('syncTaskWorkbenchForActivity(currentSessionId, taskWorkbenchActivityKey)');
  });

  it('只有提问卡时数字键选中第二项', () => {
    render(<DecisionSlot userQuestion={userQuestion} />);

    expect(screen.getByTestId('user-question-card')).toBeTruthy();
    expect(screen.queryByTestId('permission-card')).toBeNull();
    expect(screen.queryByTestId('plan-approval-card')).toBeNull();
    expect(screen.getByTestId('user-question-key-hint').textContent).toContain('1-3');

    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByRole('button', { name: /方案 B/ }).className).toContain('ring-1');
  });

  it('提问卡和计划卡进入同一槽位：提问优先，Esc 迷你条汇总数量且保留已选状态', () => {
    render(
      <DecisionSlot
        userQuestion={userQuestion}
        userQuestionCount={2}
        planApproval={planTarget}
      />,
    );

    expect(screen.getByTestId('user-question-card')).toBeTruthy();
    expect(screen.queryByTestId('plan-approval-card')).toBeNull();
    const option = screen.getByRole('button', { name: /方案 A.*推荐.*更快交付/u });
    fireEvent.click(option);
    expect(option.className).toContain('ring-1');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('decision-slot-collapsed')).toBeTruthy();
    expect(screen.getByLabelText('待你决定 (3) · 展开')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('user-question-card')).toBeTruthy();
    expect(screen.getByRole('button', { name: /方案 A.*推荐.*更快交付/u }).className).toContain('ring-1');
  });

  it('计划卡没有更高优先级请求时默认展开，主次按钮固定在卡底', () => {
    render(<DecisionSlot planApproval={planTarget} />);

    const card = screen.getByTestId('plan-approval-card');
    expect(card.getAttribute('data-view-mode')).toBe('expanded');
    expect(screen.getByTestId('plan-step-list')).toBeTruthy();
    expect(screen.getByTestId('plan-approve-button')).toBeTruthy();
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
  });
});
