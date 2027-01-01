// @vitest-environment jsdom
// A background CUA hand-back ends with a host-written receipt ("you paid yourself, Neo did not click").
// The host stores it and announces it to open windows. That announcement must land as its own chat
// row: it is not the commit of whatever model turn the window is showing, so it must not overwrite an
// earlier reply or the draft being streamed, and it must not end or start the foreground running state.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { SystemEventMessageMetadata } from '../../../src/shared/contract/systemEventRegistry';
import { formatCuaSensitiveStepReport } from '../../../src/shared/constants/cuaSensitiveStep';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { buildSensitiveStepTaskReply } from '../../../src/host/services/commandCenter/taskResultHandback';
import { INVOICE_LINE, PASSWORD_RECEIPT } from '../../unit/task/handbackReceiptClaims';
import { TaskManager } from '../../../src/host/task/TaskManager';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { initializeSessionStore, useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const SESSION_ID = 'handback-receipt-session';
const RECEIPT = formatCuaSensitiveStepReport('zh', 'payment', 'done_by_user');
const CHECKOUT_SESSION: SessionWithMeta = {
  id: SESSION_ID, title: 'checkout', modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
  createdAt: 1, updatedAt: 1, status: 'idle', messageCount: 0, turnCount: 0,
};

const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockDomainInvoke = vi.fn();

function installBridge(): void {
  const on = (channel: string, callback: (payload: unknown) => void) => {
    const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
    bucket.add(callback);
    ipcListeners.set(channel, bucket);
    return () => bucket.delete(callback);
  };
  const bridge = { invoke: vi.fn(async () => undefined), on, off: () => undefined };
  Object.assign(window, { domainAPI: { invoke: mockDomainInvoke }, codeAgentAPI: bridge, electronAPI: bridge });
}

// ipcService drops repeated or out-of-order sequence numbers per session.
let agentSeq = 0;
function deliverToWindow(sessionId: string, event: AgentEvent | { type: string; data: unknown }): void {
  agentSeq += 1;
  act(() => {
    for (const callback of ipcListeners.get('agent:event') ?? []) {
      callback({ streamEpoch: 'http:test', seq: agentSeq, sessionId, ...event });
    }
  });
}

/** The production host broadcaster, wired to the window the way createAgentRuntime does. */
function hostTaskManager(): TaskManager {
  const manager = new TaskManager({ maxConcurrentTasks: 1 });
  manager.initialize({ configService: {} as never, onAgentEvent: (sessionId, event) => deliverToWindow(sessionId, event) });
  return manager;
}

function announceReceipt(manager: TaskManager, status: 'completed' | 'failed' = 'completed'): Message {
  const reply = buildSensitiveStepTaskReply('work-1', RECEIPT, status, 'zh');
  manager.broadcastPersistedMessage(SESSION_ID, reply);
  return reply;
}

function mountEffects(): void {
  const noop = () => undefined;
  const props: AgentEffectsProps = {
    addMessage: (message) => useSessionStore.getState().addMessage(message),
    appendStreamingMessageDelta: (id, delta) => {
      const target = useSessionStore.getState().messages.find((message) => message.id === id);
      if (target) useSessionStore.getState().updateMessage(id, { content: `${target.content}${delta.content ?? ''}` });
    },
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
  renderHook(() => {
    useConversationStreamEffects(props);
    useSessionLifecycleEffects(props);
  });
}

function resetWindow(messages: Message[] = []): void {
  useTerminalRunGuardStore.setState({ terminalBySession: new Map(), unendedRuns: new Set() });
  useAppStore.setState({ processingSessionIds: new Set(), isProcessing: false });
  useTaskStore.setState({ sessionStates: {} });
  useSessionStore.setState({
    currentSessionId: SESSION_ID,
    sessions: [CHECKOUT_SESSION],
    messages,
    todos: [],
    sessionTasks: [],
    streamSnapshot: null,
    isLoading: false,
    isHydratingSession: false,
    error: null,
  });
}

const messageById = (id: string) => useSessionStore.getState().messages.find((message) => message.id === id);
const isRunning = () => useAppStore.getState().processingSessionIds.has(SESSION_ID)
  && useTaskStore.getState().sessionStates[SESSION_ID]?.status === 'running';

function startForegroundTurn(turnId: string, text: string): void {
  deliverToWindow(SESSION_ID, { type: 'turn_start', data: { turnId } });
  deliverToWindow(SESSION_ID, { type: 'stream_chunk', data: { content: text, turnId } });
}

describe('background hand-back receipt reaches the open chat as its own row', () => {
  beforeAll(async () => {
    installBridge();
    mockDomainInvoke.mockResolvedValue({ success: true, data: [] });
    await initializeSessionStore();
  });

  beforeEach(() => {
    installBridge();
    resetWindow();
    mountEffects();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('clears the foreground goal without a failure or success notice when a wake takes over', () => {
    useAppStore.getState().startGoalRun(SESSION_ID, { goal: 'watch' });
    expect(useAppStore.getState().goalRuns[SESSION_ID]?.status).toBe('running');
    deliverToWindow(SESSION_ID, {
      type: 'goal_iteration',
      data: { goalStatus: 'parked', turn: 4, maxTurns: 20, tokensUsed: 15, tokenBudget: 100000 },
    });
    expect(useAppStore.getState().goalRuns[SESSION_ID]).toBeUndefined();
    expect(useSessionStore.getState().messages).toEqual([]);
  });

  it('leaves the foreground draft and its running state alone while the receipt is announced', () => {
    startForegroundTurn('foreground-turn', '正在整理第二份报告');
    expect(isRunning()).toBe(true);

    const reply = announceReceipt(hostTaskManager());

    expect(messageById('foreground-turn')?.content).toBe('正在整理第二份报告');
    expect(messageById(reply.id)).toMatchObject({ role: 'assistant', content: RECEIPT });
    expect(isRunning()).toBe(true);

    deliverToWindow(SESSION_ID, { type: 'stream_chunk', data: { content: '，快好了。', turnId: 'foreground-turn' } });
    expect(messageById('foreground-turn')?.content).toBe('正在整理第二份报告，快好了。');
    expect(messageById(reply.id)?.content).toBe(RECEIPT);
  });

  it('preserves a streaming foreground draft across a background meta message and receipt', () => {
    startForegroundTurn('foreground-turn', '正在整理第二份报告');
    deliverToWindow(SESSION_ID, {
      type: 'message',
      data: {
        id: 'background-meta', role: 'assistant', isMeta: true, content: '后台任务的内部回复', timestamp: 2,
        metadata: { correlation: { traceId: 'background-trace', turnId: 'background-turn' } },
      },
    });
    const reply = announceReceipt(hostTaskManager());

    expect(messageById('foreground-turn')?.content).toBe('正在整理第二份报告');
    expect(messageById('background-meta')).toBeUndefined();
    expect(messageById(reply.id)?.content).toBe(RECEIPT);
    expect(isRunning()).toBe(true);

    deliverToWindow(SESSION_ID, { type: 'stream_chunk', data: { turnId: 'foreground-turn', content: '，快好了。' } });
    expect(messageById('foreground-turn')?.content).toBe('正在整理第二份报告，快好了。');
    deliverToWindow(SESSION_ID, {
      type: 'message',
      data: { role: 'assistant', turnId: 'foreground-turn', content: '正在整理第二份报告，快好了。已完成。' },
    });
    deliverToWindow(SESSION_ID, { type: 'turn_end', data: { turnId: 'foreground-turn' } });
    deliverToWindow(SESSION_ID, { type: 'agent_complete', data: null });

    expect(messageById('foreground-turn')?.content).toBe('正在整理第二份报告，快好了。已完成。');
    expect(messageById(reply.id)?.content).toBe(RECEIPT);
    expect(isRunning()).toBe(false);
  });

  it('keeps a foreground run restored by session.load running until its terminal event', async () => {
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => (action === 'load'
      ? { success: true, data: { ...CHECKOUT_SESSION, status: 'running', activeRun: true, messages: [
        { id: 'foreground-user', role: 'user', content: '整理报告', timestamp: 1 },
      ] } }
      : { success: true, data: [] }));
    await act(async () => { await useSessionStore.getState().switchSession(SESSION_ID, { force: true }); });
    expect(isRunning()).toBe(true);
    expect(useTerminalRunGuardStore.getState().hasUnendedRun(SESSION_ID)).toBe(false);

    const reply = announceReceipt(hostTaskManager());

    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(true);
    expect(isRunning()).toBe(true);
    expect(messageById(reply.id)?.content).toBe(RECEIPT);

    deliverToWindow(SESSION_ID, { type: 'turn_end', data: { turnId: 'foreground-turn' } });
    deliverToWindow(SESSION_ID, { type: 'agent_complete', data: null });
    expect(isRunning()).toBe(false);
  });

  it('keeps an earlier completed reply intact and adds the receipt once', () => {
    startForegroundTurn('earlier-turn', '我已经把耳机加入收藏。');
    deliverToWindow(SESSION_ID, { type: 'agent_complete', data: null });
    expect(isRunning()).toBe(false);

    const manager = hostTaskManager();
    const reply = announceReceipt(manager);
    announceReceipt(manager);

    expect(messageById('earlier-turn')?.content).toBe('我已经把耳机加入收藏。');
    expect(useSessionStore.getState().messages.filter((message) => message.id === reply.id)).toHaveLength(1);
    expect(messageById(reply.id)?.content).toBe(RECEIPT);
    expect(isRunning()).toBe(false);
  });

  it('shows the receipt after a reload even when the latest row is not a Neo reply, without lighting the run', () => {
    cleanup();
    resetWindow([{ id: 'user-1', role: 'user', content: '帮我付款', timestamp: 1 }]);
    mountEffects();

    const reply = announceReceipt(hostTaskManager(), 'failed');

    expect(messageById('user-1')?.content).toBe('帮我付款');
    expect(messageById(reply.id)?.content).toBe(`${RECEIPT}\n\n这项请求尚未全部完成。`);
    expect(useAppStore.getState().processingSessionIds.has(SESSION_ID)).toBe(false);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status ?? 'idle').not.toBe('running');
  });

  it('does not end a running foreground turn for a host note announced outside it', () => {
    startForegroundTurn('foreground-turn', '还在处理');
    const note: Message = {
      id: 'session-wake-deferred-1', role: 'system', content: '后台任务已结束，等当前步骤做完再汇报。', timestamp: 2,
      metadata: { backgroundWakeDeferred: { taskId: 'work-2', outcome: 'completed' } } satisfies SystemEventMessageMetadata,
    };
    deliverToWindow(SESSION_ID, { type: 'message', data: note });

    expect(isRunning()).toBe(true);
    expect(messageById('foreground-turn')?.content).toBe('还在处理');
    expect(messageById(note.id)?.content).toBe(note.content);
  });

  // Slot-1 run: while only the background task ran, reloads reported the session as running and lit Stop.
  it('lets the host terminal status settle background-only processing after the receipt arrives', async () => {
    startForegroundTurn('earlier-turn', '我把这件事交给后台任务去做。');
    deliverToWindow(SESSION_ID, { type: 'agent_complete', data: null });
    const shown = useSessionStore.getState().messages;
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => (action === 'load'
      ? { success: true, data: { ...CHECKOUT_SESSION, status: 'running', activeRun: true, messages: shown } }
      : { success: true, data: [] }));
    await act(async () => { await useSessionStore.getState().switchSession(SESSION_ID, { force: true }); });
    expect(isRunning()).toBe(true);

    const reply = announceReceipt(hostTaskManager());
    expect(isRunning()).toBe(true);

    act(() => {
      for (const callback of ipcListeners.get(IPC_CHANNELS.SESSION_UPDATED) ?? []) {
        callback({ sessionId: SESSION_ID, updates: { status: 'completed', updatedAt: 2 } });
      }
    });

    expect(isRunning()).toBe(false);
    expect(messageById('earlier-turn')?.content).toBe('我把这件事交给后台任务去做。');
    expect(messageById(reply.id)?.content).toBe(RECEIPT);
  });

  it('shows the full Return submission and same-window result receipt in the live row', () => {
    const fullReceipt = '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「口令未通过」。';
    const reply = buildSensitiveStepTaskReply('work-return-1', fullReceipt, 'failed', 'zh');
    hostTaskManager().broadcastPersistedMessage(SESSION_ID, reply);

    expect(messageById(reply.id)).toMatchObject({
      role: 'assistant',
      content: `${fullReceipt}\n\n这项请求尚未全部完成。`,
    });
  });

  it.each(['zh', 'en'] as const)('shows the receipt with the host-written invoice line in the live row (%s)', (locale) => {
    const report = `${PASSWORD_RECEIPT[locale]}\n\n${INVOICE_LINE[locale]}`;
    const reply = buildSensitiveStepTaskReply('work-invoice-1', report, 'completed', locale);
    hostTaskManager().broadcastPersistedMessage(SESSION_ID, reply);

    expect(messageById(reply.id)).toMatchObject({ role: 'assistant', content: report });
  });
});
