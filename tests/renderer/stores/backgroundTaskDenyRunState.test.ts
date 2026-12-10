// @vitest-environment jsdom
// F06 点「暂不」：脱离后台回合没有 turn_start。主回合 agent_complete 清掉
// processing 之后，session:status:update status=running 留下的 runningSessionIds
// 仍让作曲栏停在停止键，直到 idle。任务抽屉秒表则被一条没有 result 的工具调用
// 判成 using_tools，一直走到刷新。事件顺序裁自 2026-12-06 F06-a1.sse。
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../src/shared/contract';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { isSessionTurnActiveNow } from '../../../src/renderer/hooks/useSessionTurnActive';
import { initializeSessionStore, useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';
import { buildOverviewRunHeaderModel } from '../../../src/renderer/utils/overviewRunHeader';
import { buildRunUiState } from '../../../src/renderer/utils/runWorkbenchProjection';

const SESSION_ID = 'session_f06_deny';

const ipcListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockDomainInvoke = vi.fn();
const mockInvoke = vi.fn(async () => undefined);

let agentSeq = 0;

function recordOn(channel: string, callback: (payload: unknown) => void): () => void {
  const bucket = ipcListeners.get(channel) ?? new Set<(payload: unknown) => void>();
  bucket.add(callback);
  ipcListeners.set(channel, bucket);
  return () => bucket.delete(callback);
}

function installBridge(): void {
  const bridge = { invoke: mockInvoke, on: recordOn, off: () => undefined };
  Object.assign(window, {
    domainAPI: { invoke: mockDomainInvoke },
    codeAgentAPI: bridge,
    electronAPI: bridge,
  });
}

function baseSession(): Session {
  return {
    id: SESSION_ID,
    title: '网页内容抓取与本地保存',
    modelConfig: { provider: 'xiaomi', model: 'mimo' },
    createdAt: 1,
    updatedAt: 1,
    status: 'running',
    messageCount: 1,
    turnCount: 1,
  } as Session;
}

function emit(channel: string, payload: unknown): void {
  const bucket = ipcListeners.get(channel);
  if (!bucket || bucket.size === 0) throw new Error(`no ${channel} listener`);
  for (const callback of bucket) callback(payload);
}

function emitAgent(event: Record<string, unknown>): void {
  agentSeq += 1;
  act(() => {
    emit('agent:event', {
      streamEpoch: 'http:f06-deny',
      seq: agentSeq,
      sessionId: SESSION_ID,
      ...event,
    });
  });
}

function emitRuntime(status: 'running' | 'idle', activeAgentCount: number): void {
  act(() => {
    emit(IPC_CHANNELS.SESSION_STATUS_UPDATE, {
      sessionId: SESSION_ID,
      status,
      activeAgentCount,
      contextHealth: null,
    });
  });
}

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

/** 主回合把 curl 交给后台：running 记上，agent_complete 收前台但不收 runningSessionIds。 */
function handOffToBackground(): void {
  emitAgent({ type: 'turn_start', data: { turnId: 'turn-main' } });
  emitRuntime('running', 1);
  emitAgent({ type: 'agent_complete', data: null });
}

function expectTurnInactive(): void {
  expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
  expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status ?? 'idle').not.toBe('running');
  expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);
}

describe('detached background run leaves the composer when the host says it ended', () => {
  beforeAll(async () => {
    installBridge();
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') return { success: true, data: baseSession() };
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    await initializeSessionStore();
  });

  beforeEach(() => {
    installBridge();
    agentSeq = 0;
    useTerminalRunGuardStore.setState({ terminalBySession: new Map(), unendedRuns: new Set() });
    useAppStore.setState({
      processingSessionIds: new Set(),
      isProcessing: false,
      sessionTaskProgress: {},
      sessionTaskComplete: {},
    });
    useTaskStore.setState({ sessionStates: {} });
    useSessionStore.setState({
      currentSessionId: SESSION_ID,
      sessions: [baseSession()] as ReturnType<typeof useSessionStore.getState>['sessions'],
      messages: [],
      runningSessionIds: new Set(),
      sessionRuntimes: new Map(),
      isLoading: false,
      isHydratingSession: false,
      error: null,
    });
    const props = makeEffectsProps();
    renderHook(() => {
      useConversationStreamEffects(props);
      useSessionLifecycleEffects(props);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('deny: task_complete then idle both leave processing and the task row down', () => {
    handOffToBackground();
    // 后台代理还在等审批：停止键必须还在。点亮它的是 runningSessionIds，不是 processing。
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    // F06-a1：用户点「暂不」后的脱离回合终局（sse 里 task_complete 在 idle 之前）。
    emitAgent({ type: 'task_complete', data: { turnId: 'turn-detached', duration: 10583, toolsUsed: [] } });
    expectTurnInactive();
    expect(useSessionStore.getState().sessionRuntimes.get(SESSION_ID)?.activeAgentCount).toBe(0);

    // 宿主随后广播 session:status:update status=idle activeAgentCount=0。
    emitRuntime('idle', 0);
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status ?? 'idle').not.toBe('running');
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);
  });

  it('completed session:updated before the handoff agent_complete keeps the stop button', () => {
    emitAgent({ type: 'turn_start', data: { turnId: 'turn-main' } });
    emitRuntime('running', 1);
    act(() => {
      emit(IPC_CHANNELS.SESSION_UPDATED, {
        sessionId: SESSION_ID,
        updates: { status: 'completed', updatedAt: 5_000 },
      });
    });
    emitAgent({ type: 'agent_complete', data: null });
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    emitAgent({ type: 'task_complete', data: { turnId: 'turn-detached', duration: 1, toolsUsed: [] } });
    expectTurnInactive();
  });

  it('completed: a second agent_complete (no task_complete) clears the run', () => {
    handOffToBackground();
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    emitAgent({ type: 'agent_complete', data: null });
    expectTurnInactive();
  });

  it('failed: a terminal error clears the run when task_complete never arrives', () => {
    handOffToBackground();
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    emitAgent({ type: 'error', data: { message: 'background failed', terminal: true } });
    expectTurnInactive();
  });

  it('cancelled: agent_cancelled from Stop clears the run', () => {
    handOffToBackground();
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    emitAgent({ type: 'agent_cancelled', data: { reason: 'user_cancelled' } });
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(false);
    expect(useTaskStore.getState().sessionStates[SESSION_ID]?.status).not.toBe('running');
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(false);
  });

  it('a real new turn_start stays lit when a stale task_complete arrives', () => {
    handOffToBackground();
    emitAgent({ type: 'task_complete', data: { turnId: 'turn-detached', duration: 1, toolsUsed: [] } });
    expectTurnInactive();

    emitAgent({ type: 'turn_start', data: { turnId: 'turn-next' } });
    emitRuntime('running', 1);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    emitAgent({ type: 'task_complete', data: { turnId: 'turn-detached-late', duration: 1, toolsUsed: [] } });
    expect(useAppStore.getState().isSessionProcessing(SESSION_ID)).toBe(true);
    expect(useSessionStore.getState().runningSessionIds.has(SESSION_ID)).toBe(true);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
  });

  it('clears the run when /api/events background traffic overtakes foreground agent_complete on /api/run', () => {
    emitAgent({ seq: 1, type: 'turn_start', data: { turnId: 'turn-main' } });
    emitRuntime('running', 1);
    // Background lane event on /api/events arrives with seq=132 before /api/run delivers seq=130..131.
    emitAgent({ seq: 132, type: 'stream_chunk', data: { content: 'delegated', turnId: 'turn-bg' } });
    emitAgent({ seq: 130, type: 'turn_end', data: { turnId: 'turn-main' } });
    emitAgent({ seq: 131, type: 'agent_complete', data: null });

    expect(useTerminalRunGuardStore.getState().hasUnendedRun(SESSION_ID)).toBe(false);
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    // User clicks "暂不": detached background task stops and emits task_complete + unsequenced ledger change + idle.
    emitAgent({ seq: 140, type: 'task_complete', data: { turnId: 'turn-bg', duration: 1500, toolsUsed: [] } });
    act(() => {
      emit('agent:event', {
        type: 'background_task_ledger_changed',
        sessionId: SESSION_ID,
        data: { taskId: 'bg-1', sessionId: SESSION_ID },
      });
    });
    emitRuntime('idle', 0);

    expectTurnInactive();
  });

  it('settles via host idle(0) after session completed even if foreground agent_complete was completely lost', () => {
    emitAgent({ type: 'turn_start', data: { turnId: 'turn-main' } });
    emitRuntime('running', 1);
    expect(useTerminalRunGuardStore.getState().hasUnendedRun(SESSION_ID)).toBe(true);

    // Session row transitions to completed (marks hasTerminal=true), while agent_complete never arrived.
    act(() => {
      emit(IPC_CHANNELS.SESSION_UPDATED, {
        sessionId: SESSION_ID,
        updates: { status: 'completed', updatedAt: 6_000 },
      });
    });
    // Detached background lane finishes and host broadcasts authoritative idle + 0 active agents.
    emitRuntime('idle', 0);

    expect(useTerminalRunGuardStore.getState().hasUnendedRun(SESSION_ID)).toBe(false);
    expectTurnInactive();
  });

  it('does not re-light processing on neutral background_task_ledger_changed when no turn is running', () => {
    act(() => {
      emit('agent:event', {
        type: 'background_task_ledger_changed',
        sessionId: SESSION_ID,
        data: { taskId: 'bg-idle-1', sessionId: SESSION_ID },
      });
    });
    expectTurnInactive();
  });

  it('reconciles stuck runningSessionIds via switchSession({ force: true }) even when a stopped-task system notice sits in liveMessages', async () => {
    handOffToBackground();
    useSessionStore.getState().addMessage({
      id: 'background-task-stopped-bg-1',
      role: 'system',
      content: '「用 curl 抓取 example.org 网页…」：抓取操作未被允许，已跳过。',
      timestamp: 8_000,
    });
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'load') {
        return {
          success: true,
          data: { ...baseSession(), status: 'completed', activeRun: false, updatedAt: 9_000, messages: [] },
        };
      }
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    // Simulate SSE dropping task_complete and session:status:update(idle, 0) while runningSessionIds remained set.
    useSessionStore.setState({ sessionRuntimes: new Map() });

    await act(async () => {
      await useSessionStore.getState().switchSession(SESSION_ID, { force: true });
    });

    expectTurnInactive();
  });

  it('reconciles stuck runningSessionIds when backgroundTaskStore.refreshTasks observes all session tasks terminal', async () => {
    handOffToBackground();
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'listTasks') {
        return {
          success: true,
          data: [{
            id: 'session-work-1',
            kind: 'session_command_task',
            source: 'session_command_center',
            title: '抓取网页',
            status: 'cancelled',
            sessionId: SESSION_ID,
            createdAt: 1_000,
            updatedAt: 2_000,
            completedAt: 2_000,
            events: [],
            outputRefs: [],
          }],
        };
      }
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') return { success: true, data: baseSession() };
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });

    await act(async () => {
      await useBackgroundTaskStore.getState().refreshTasks();
    });

    expectTurnInactive();
  });

  it('drawer clock stops on a completed turn whose detached tool never got a result', () => {
    const startedAt = 1_000;
    const endedAt = 12_000;
    const now = startedAt + (4 * 60 + 22) * 1000;
    const projection = {
      sessionId: SESSION_ID,
      activeTurnIndex: -1,
      turns: [{
        turnNumber: 1,
        turnId: 'turn-main',
        status: 'completed',
        startTime: startedAt,
        endTime: endedAt,
        nodes: [{
          id: 'tool-1',
          type: 'tool_call',
          content: '',
          timestamp: startedAt + 500,
          toolCall: { id: 'call-bash', name: 'Bash', args: { command: 'curl' } },
        }],
      }],
    } as TraceProjection;
    const run = buildRunUiState({
      projection,
      sessionId: SESSION_ID,
      sessionStatus: 'idle',
      taskProgress: null,
    });
    // 投影仍把没写上 result 的工具当成 using_tools，这样前台还在写的调用不会提前出终态词。
    // 秒表停在表头：runtime 已 idle、回合有结束时间、代理树上没有活着的后台子节点。
    // 点「暂不」之后的后台行是已取消，取消节点不进 live 计数，所以这里是 0。
    const header = buildOverviewRunHeaderModel({ run, now, backgroundChildren: 0, runtimeSettledIdle: true });
    expect(run.status).toBe('using_tools');
    expect(header?.status).toBe('completed');
    expect(header?.live).toBe(false);
    expect(header?.elapsedMs).toBe(endedAt - startedAt);
    // 前台已经 idle 时，代理树上仍在跑的后台子节点必须让表头继续走秒表。
    const stillDelegated = buildOverviewRunHeaderModel({ run, now, backgroundChildren: 1, runtimeSettledIdle: true });
    expect(stillDelegated?.status).toBe('running');
    expect(stillDelegated?.live).toBe(true);
    expect(stillDelegated?.elapsedMs).toBe(now - startedAt);

    const stillRunning = buildRunUiState({
      projection: {
        ...projection,
        turns: [{ ...projection.turns[0], status: 'streaming', endTime: undefined }],
      },
      sessionId: SESSION_ID,
      sessionStatus: 'running',
      taskProgress: null,
    });
    expect(stillRunning.status).toBe('using_tools');
    expect(buildOverviewRunHeaderModel({ run: stillRunning, now, backgroundChildren: 0 })?.live).toBe(true);
  });
});
