// @vitest-environment jsdom
// ============================================================================
// PR#4339 ai-review I1：卡住提示的「重试」要重问**卡住的这一问**。
// 模型首字前卡住（model_waiting）时，这一轮在时间线上可能没有助手消息：
//   - 开轮前（装配期）就卡住：还没有 turn_start，停止时宿主 currentTurnId 为空，不广播 [cancelled]；
//   - 开轮后空草稿没收到停止标记：agent_cancelled 经 removeUncommittedAssistantDraft 把空草稿清掉。
// 两种都让时间线以这一问收尾。按「最后一条助手消息」倒推会落到上一轮，把已经答完的问题重发一遍
// （首轮则什么都不发）。这里不手搓停止后的时间线：用生产的流事件 / 生命周期 effect（真实 store、
// 真实 ipcService 桥）按宿主停止时的事件序列塑出来，再走 StallNoticeLine 的「重试」。
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { StallNoticeLine } from '../../../src/renderer/components/features/chat/StallNoticeLine';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { initializeSessionStore, useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const SESSION_ID = 'session-stall-retry-question';
const Q1 = 'What time is it on the server?';
const A1 = 'Server time is 17:27 UTC.';
const Q2 = 'Convert it to London and New York so I can pick a meeting slot for all three.';

const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockInvoke = vi.fn(async (..._args: unknown[]) => undefined);
const mockDomainInvoke = vi.fn();
const send = vi.fn();

function recordOn(channel: string, callback: (payload: unknown) => void): () => void {
  const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
  bucket.add(callback);
  ipcListeners.set(channel, bucket);
  return () => bucket.delete(callback);
}

function installBridge(): void {
  const bridge = { invoke: mockInvoke, on: recordOn, off: () => undefined };
  Object.assign(window, { domainAPI: { invoke: mockDomainInvoke }, codeAgentAPI: bridge, electronAPI: bridge });
}

function emit(channel: string, payload: unknown): void {
  const bucket = ipcListeners.get(channel);
  if (!bucket || bucket.size === 0) throw new Error(`no ${channel} listener`);
  act(() => { for (const callback of bucket) callback(payload); });
}

// ipcService 对 agent 事件按会话 seq 去重，序号必须递增。
let agentSeq = 0;
function emitAgentEvent(event: Record<string, unknown>): void {
  agentSeq += 1;
  emit('agent:event', { streamEpoch: 'http:test', seq: agentSeq, sessionId: SESSION_ID, ...event });
}

function emitRuntimeStatus(status: 'running' | 'idle'): void {
  emit(IPC_CHANNELS.SESSION_STATUS_UPDATE, { sessionId: SESSION_ID, status, activeAgentCount: status === 'running' ? 1 : 0 });
}

const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

function baseSession(): Session {
  return {
    id: SESSION_ID, title: 'stall retry', modelConfig: { provider: 'xiaomi', model: 'test-model' },
    createdAt: 1, updatedAt: 1, status: 'running', messageCount: 3, turnCount: 2,
  } as Session;
}

/** 与 terminalStickyRunState 同形：事件动作落到真实 store，React 局部状态用 noop。 */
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

const user = (id: string, content: string, timestamp: number): Message => ({ id, role: 'user', content, timestamp });

/** 一问已经发出、这一轮在跑：渲染层运行态三处（processing / runtime running / task running）都亮着。 */
function startRun(history: Message[]): void {
  useTerminalRunGuardStore.setState({ terminalBySession: new Map() });
  useAppStore.setState({ processingSessionIds: new Set(), isProcessing: false });
  useTaskStore.setState({ sessionStates: {} });
  useSessionStore.setState({
    currentSessionId: SESSION_ID,
    sessions: [baseSession()] as ReturnType<typeof useSessionStore.getState>['sessions'],
    messages: history,
    runningSessionIds: new Set(),
    todos: [],
    sessionTasks: [],
    streamSnapshot: null,
    isLoading: false,
    isHydratingSession: false,
    error: null,
  });
  // ChatView 注册的取消息口读的就是会话 store 的 messages。
  useMessageActionStore.getState().register(send, () => useSessionStore.getState().messages);
  const props = makeEffectsProps();
  renderHook(() => {
    useConversationStreamEffects(props);
    useSessionLifecycleEffects(props);
  });
  render(<StallNoticeLine />);
  useAppStore.getState().setSessionProcessing(SESSION_ID, true);
  useTaskStore.getState().updateSessionState(SESSION_ID, { status: 'running' });
  emitRuntimeStatus('running');
}

/** 首字前卡住 → 提示 → 点「重试」；宿主随后按 hostStopEvents 回放停止那一刻的事件，再报空闲。 */
async function retryFromWaitingNotice(hostStopEvents: Array<Record<string, unknown>>): Promise<{ afterStop: string[]; resent: unknown[][] }> {
  emit(IPC_CHANNELS.STALL_NOTICE, { sessionId: SESSION_ID, level: 'hint', phase: 'model', detail: 'model_waiting' });
  fireEvent.click(screen.getByTestId('stall-notice-retry'));
  expect(mockInvoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_CANCEL, { sessionId: SESSION_ID });
  await flush();
  expect(send).not.toHaveBeenCalled();
  for (const event of hostStopEvents) emitAgentEvent(event);
  emitRuntimeStatus('idle');
  await flush();
  return {
    afterStop: useSessionStore.getState().messages.map((message) => `${message.role}:${message.id}`),
    resent: send.mock.calls,
  };
}

const report = (scenario: string, result: { afterStop: string[]; resent: unknown[][] }) => {
  process.stdout.write(`[stall-retry-question] ${JSON.stringify({ scenario, ...result })}\n`);
};

describe('卡住提示「重试」重问卡住的这一问（PR#4339 I1）', () => {
  beforeAll(async () => {
    installBridge();
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') return { success: true, data: { ...baseSession(), messages: [], todos: [] } };
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    await initializeSessionStore();
  });

  beforeEach(() => {
    installBridge();
    mockInvoke.mockClear();
    send.mockClear();
  });

  afterEach(() => {
    cleanup();
    useMessageActionStore.getState().unregister();
  });

  it('second question stuck before its turn opened: Retry re-asks it, not the answered first question', async () => {
    startRun([user('u-1', Q1, 1), { id: 'a-1', role: 'assistant', content: A1, timestamp: 2 }, user('u-2', Q2, 3)]);
    // 宿主：currentTurnId 为空 → 不广播 [cancelled]，只有 agent_cancelled。
    const result = await retryFromWaitingNotice([{ type: 'agent_cancelled', data: null }]);
    report('pre-turn, 2nd question', result);
    expect(result.afterStop).toEqual(['user:u-1', 'assistant:a-1', 'user:u-2']);
    expect(result.resent).toEqual([[Q2]]);
  });

  it('second question stuck on its first inference, empty draft cleared at stop: Retry re-asks it', async () => {
    startRun([user('u-1', Q1, 1), { id: 'a-1', role: 'assistant', content: A1, timestamp: 2 }, user('u-2', Q2, 3)]);
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'turn-q2' } });
    expect(useSessionStore.getState().messages.map((message) => message.id)).toContain('turn-q2');
    const result = await retryFromWaitingNotice([{ type: 'agent_cancelled', data: null }]);
    report('first inference, draft cleared, 2nd question', result);
    expect(result.afterStop).toEqual(['user:u-1', 'assistant:a-1', 'user:u-2']);
    expect(result.resent).toEqual([[Q2]]);
  });

  it('first question stuck before its turn opened: Retry re-asks it instead of sending nothing', async () => {
    startRun([user('u-1', Q1, 1)]);
    const result = await retryFromWaitingNotice([{ type: 'agent_cancelled', data: null }]);
    report('pre-turn, 1st question', result);
    expect(result.afterStop).toEqual(['user:u-1']);
    expect(result.resent).toEqual([[Q1]]);
  });

  it('stop marker reaches the live timeline (host broadcast [cancelled] after turn_start): still re-asks the stuck question', async () => {
    startRun([user('u-1', Q1, 1), { id: 'a-1', role: 'assistant', content: A1, timestamp: 2 }, user('u-2', Q2, 3)]);
    emitAgentEvent({ type: 'turn_start', data: { turnId: 'turn-q2' } });
    const result = await retryFromWaitingNotice([
      { type: 'message', data: { id: 'msg-stop', role: 'assistant', content: '[cancelled]', timestamp: 4 } },
      { type: 'agent_cancelled', data: null },
    ]);
    report('first inference, [cancelled] broadcast, 2nd question', result);
    expect(result.afterStop).toEqual(['user:u-1', 'assistant:a-1', 'user:u-2', 'assistant:turn-q2']);
    expect(result.resent).toEqual([[Q2]]);
  });
});
