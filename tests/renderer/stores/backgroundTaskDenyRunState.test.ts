// @vitest-environment jsdom
// F06 点「暂不」：脱离后台回合没有 turn_start。主回合 agent_complete 清掉
// processing 之后，session:status:update status=running 留下的 runningSessionIds
// 仍让作曲栏停在停止键，直到 idle。任务抽屉秒表则被一条没有 result 的工具调用
// 判成 using_tools，一直走到刷新。事件顺序裁自 2026-12-06 F06-a1.sse。
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBridge } from '../../../src/host/services/eventing/bridge';
import { BackgroundTaskLedger } from '../../../src/host/task/backgroundTaskLedger';
import type { Session } from '../../../src/shared/contract';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { isTerminalTaskStatus } from '../../../src/shared/contract/backgroundTask';
import { RENDERER_POLLING } from '../../../src/shared/constants';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { useConversationStreamEffects } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { useSessionLifecycleEffects } from '../../../src/renderer/hooks/agent/effects/useSessionLifecycleEffects';
import { useBackgroundTaskSync } from '../../../src/renderer/hooks/useBackgroundTaskSync';
import { isSessionTurnActiveNow } from '../../../src/renderer/hooks/useSessionTurnActive';
import { resolveComposerCoreActions } from '../../../src/renderer/components/features/chat/ChatInput';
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

function installDefaultDomainMock(): void {
  mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
    if (action === 'list') return { success: true, data: [baseSession()] };
    if (action === 'load') return { success: true, data: baseSession() };
    if (action === 'getSessionTasks') return { success: true, data: [] };
    if (action === 'drainNotifications') return { success: true, data: [] };
    return { success: true, data: null };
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

/** EventBridge 的生产载荷原样进 ipcService 分发器，不补 streamEpoch/seq。 */
function emitBridgePayload(payload: unknown): void {
  act(() => {
    emit('agent:event', payload);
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
    installDefaultDomainMock();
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
    useBackgroundTaskStore.setState({
      tasks: [],
      settledByTaskId: {},
      readFailure: null,
      consecutiveReadFailures: 0,
      error: null,
    });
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

  it('keeps the run while the host still reports running and the ledger only holds an earlier round\'s ended task', async () => {
    const ledgerRow = (id: string, at: number) => ({
      id,
      kind: 'session_command_task',
      source: 'session_command_center',
      title: '抓取网页',
      status: 'cancelled',
      sessionId: SESSION_ID,
      createdAt: at,
      updatedAt: at,
      completedAt: at,
      events: [],
      outputRefs: [],
    });
    const listTasksReturns = (rows: unknown[]) => mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'listTasks') return { success: true, data: rows };
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') return { success: true, data: baseSession() };
      if (action === 'getSessionTasks') return { success: true, data: [] };
      return { success: true, data: null };
    });
    const earlier = ledgerRow('session-work-earlier', 1_000);
    useBackgroundTaskStore.setState({ tasks: [earlier] as unknown as Task[] });
    handOffToBackground();
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    // 这一轮的后台线还没入账本：刷新只读到上一轮遗留的终态任务，宿主仍报 running(1)，停止键不能先没了。
    listTasksReturns([earlier]);
    await act(async () => {
      await useBackgroundTaskStore.getState().refreshTasks();
    });
    expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);

    // 这一轮的任务在账本里收口后，宿主的 idle 广播即使没到也照常收口。
    listTasksReturns([earlier, ledgerRow('session-work-current', 3_000)]);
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

  function commandCenterTask(status: Task['status'], updatedAt: number): Task {
    return {
      id: 'session-work-deny',
      sessionId: SESSION_ID,
      runId: 'session-work-deny',
      source: 'session_command_center',
      title: '网页抓取',
      status,
      createdAt: 1,
      updatedAt,
      events: [],
      outputRefs: [],
    };
  }

  /** 与 ChatView 里喂给停止键的判断同一份：指挥台任务还没终态，主按钮就是停止。 */
  function composerPrimary(): string {
    const hasStoppableBackgroundWork = useBackgroundTaskStore.getState().tasks.some((task) => (
      task.sessionId === SESSION_ID
      && task.source === 'session_command_center'
      && !isTerminalTaskStatus(task.status)
    ));
    const actions = resolveComposerCoreActions({
      hasContent: false,
      isProcessing: isSessionTurnActiveNow(SESSION_ID),
      hasStoppableBackgroundWork,
      sessionId: SESSION_ID,
      enabled: false,
      phase: 'idle',
      hasMessages: true,
      hadLiveVoice: false,
      configured: true,
    });
    return actions[actions.length - 1] ?? 'send';
  }

  async function settleAgainstStaleRunningList(message: Record<string, unknown>): Promise<void> {
    const running = commandCenterTask('running', 1_000);
    let release: (tasks: Task[]) => void = () => undefined;
    const gate = new Promise<Task[]>((resolve) => {
      release = resolve;
    });
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'list') return { success: true, data: [baseSession()] };
      if (action === 'load') return { success: true, data: baseSession() };
      if (action === 'getSessionTasks') return { success: true, data: [] };
      if (action === 'listTasks') return { success: true, data: await gate };
      if (action === 'drainNotifications') return { success: true, data: [] };
      return { success: true, data: null };
    });
    useBackgroundTaskStore.setState({ tasks: [running] });
    const view = renderHook(() => useBackgroundTaskSync());
    try {
      emitAgent({ type: 'message', data: message });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).not.toBe('running');
      release([running]);
      await act(async () => {
        await gate;
      });
      for (let i = 0; i < 20 && useBackgroundTaskStore.getState().isLoading; i += 1) {
        await act(async () => {
          await Promise.resolve();
        });
      }
      // 更早发出的 listTasks 带着同一份 running 落地，也不能把停止键重新点亮。
      expect(useBackgroundTaskStore.getState().isLoading).toBe(false);
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).not.toBe('running');
    } finally {
      view.unmount();
      installDefaultDomainMock();
    }
  }

  it('deny: the stop note clears the command-center task even when listTasks still says running', async () => {
    handOffToBackground();
    emitAgent({ type: 'task_complete', data: { turnId: 'turn-detached', duration: 10583, toolsUsed: [] } });
    emitRuntime('idle', 0);
    expectTurnInactive();

    await settleAgainstStaleRunningList({
      id: 'background-task-stopped-session-work-deny',
      role: 'system',
      content: '抓取网页的操作已跳过。',
      timestamp: 5_000,
      metadata: { backgroundTaskStopped: { taskId: 'session-work-deny', kind: 'cancelled' } },
    });

    expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('cancelled');
    expect(isTerminalTaskStatus('cancelled')).toBe(true);
    expect(composerPrimary()).toBe('send');
  });

  it('failed: a stop note with kind error settles the task so the stop button leaves', async () => {
    handOffToBackground();
    emitAgent({ type: 'error', data: { message: 'background failed', terminal: true } });
    expectTurnInactive();
    await settleAgainstStaleRunningList({
      id: 'background-task-stopped-session-work-deny',
      role: 'system',
      content: '这次没有做完。',
      timestamp: 5_000,
      metadata: { backgroundTaskStopped: { taskId: 'session-work-deny', kind: 'error' } },
    });
    expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('failed');
    expect(composerPrimary()).toBe('send');
  });

  async function settleFromHostLedger(
    status: 'completed' | 'failed',
    afterSettled?: () => Promise<void>,
  ): Promise<void> {
    handOffToBackground();
    emitAgent({ type: 'agent_complete', data: null });
    expectTurnInactive();
    emitRuntime('idle', 0);
    const running = commandCenterTask('running', 1_000);
    useBackgroundTaskStore.setState({
      tasks: [running],
      settledByTaskId: {},
      consecutiveReadFailures: RENDERER_POLLING.BACKGROUND_TASK_READ_FAILURE_THRESHOLD - 1,
      readFailure: null,
    });
    const listTasks = vi.fn(async () => {
      throw new Error('ledger unavailable');
    });
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'listTasks') return listTasks();
      return { success: true, data: [] };
    });
    // 生产转发：EventBridge 的载荷没有 streamEpoch/seq，原样进 ipcService 的有序分发器。
    // 不手造 backgroundTaskResult 消息，也不在测试里补序号。
    const bridge = new EventBridge(() => null, (channel, payload) => {
      if (channel !== 'agent:event') return;
      emitBridgePayload(payload);
    });
    bridge.start();
    vi.useFakeTimers();
    const view = renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    try {
      await act(async () => {});
      expect(listTasks).toHaveBeenCalledTimes(1);
      expect(useBackgroundTaskStore.getState().readFailure?.message).toContain('ledger unavailable');
      expect(composerPrimary()).toBe('stop');

      const ledger = new BackgroundTaskLedger();
      act(() => {
        ledger.upsertTask({
          id: running.id,
          sessionId: SESSION_ID,
          source: 'session_command_center',
          title: '网页抓取',
          status: 'running',
          updatedAt: 2_000,
        });
      });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('running');
      expect(composerPrimary()).toBe('stop');

      act(() => {
        ledger.upsertTask({ id: running.id, status, updatedAt: 5_000 });
      });
      // 推送本身带终态。后面那次 listTasks 仍然失败，也不能把停止键留住。
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe(status);
      expect(composerPrimary()).toBe('send');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RENDERER_POLLING.BACKGROUND_TASK_INVALIDATION_DEBOUNCE);
      });
      expect(listTasks.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(useBackgroundTaskStore.getState().readFailure?.message).toContain('ledger unavailable');
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe(status);
      expect(composerPrimary()).toBe('send');
      if (afterSettled) await afterSettled();
      // 缺序号的台账事件不得占掉序列账，否则下一条真回合起不来。
      emitAgent({ type: 'turn_start', data: { turnId: 'turn-after-ledger' } });
      expect(isSessionTurnActiveNow(SESSION_ID)).toBe(true);
    } finally {
      view.unmount();
      bridge.stop();
      vi.useRealTimers();
      installDefaultDomainMock();
    }
  }

  it('completed: the host ledger push clears Stop even while listTasks keeps failing', async () => {
    await settleFromHostLedger('completed', async () => {
      // 后来又启动：updatedAt 比终态事实新，行回到 running，停止键回来。
      const restarted = commandCenterTask('running', 8_000);
      mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
        if (action === 'listTasks') return { success: true, data: [restarted] };
        return { success: true, data: [] };
      });
      await act(async () => {
        await useBackgroundTaskStore.getState().refreshTasks();
      });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('running');
      expect(composerPrimary()).toBe('stop');

      // 更旧的 running 快照不能把已经收口的行再点亮。
      const stale = commandCenterTask('running', 1_000);
      mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
        if (action === 'listTasks') return { success: true, data: [stale] };
        return { success: true, data: [] };
      });
      await act(async () => {
        await useBackgroundTaskStore.getState().refreshTasks();
      });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('completed');
      expect(composerPrimary()).toBe('send');
    });
  });

  it('failed: the host ledger push clears Stop even while listTasks keeps failing', async () => {
    await settleFromHostLedger('failed');
  });

  it('cancelled: a user stop note settles the task so the stop button leaves', async () => {
    handOffToBackground();
    emitAgent({ type: 'agent_cancelled', data: { reason: 'user_cancelled' } });
    expectTurnInactive();
    await settleAgainstStaleRunningList({
      id: 'background-task-stopped-session-work-deny',
      role: 'system',
      content: '你停止了这次执行。',
      timestamp: 5_000,
      metadata: { backgroundTaskStopped: { taskId: 'session-work-deny', kind: 'cancelled' } },
    });
    expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('cancelled');
    expect(composerPrimary()).toBe('send');
  });

  it('an older listTasks cannot put a running row back over a newer terminal snapshot', async () => {
    const running = commandCenterTask('running', 1_000);
    const cancelled = commandCenterTask('cancelled', 5_000);
    let releaseFirst: (tasks: Task[]) => void = () => undefined;
    let releaseSecond: (tasks: Task[]) => void = () => undefined;
    const first = new Promise<Task[]>((resolve) => { releaseFirst = resolve; });
    const second = new Promise<Task[]>((resolve) => { releaseSecond = resolve; });
    let calls = 0;
    mockDomainInvoke.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'listTasks') {
        calls += 1;
        return { success: true, data: await (calls === 1 ? first : second) };
      }
      if (action === 'drainNotifications') return { success: true, data: [] };
      return { success: true, data: null };
    });
    try {
      const older = useBackgroundTaskStore.getState().refreshTasks();
      const newer = useBackgroundTaskStore.getState().refreshTasks();
      releaseSecond([cancelled]);
      await act(async () => {
        await newer;
      });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('cancelled');
      releaseFirst([running]);
      await act(async () => {
        await older;
      });
      expect(useBackgroundTaskStore.getState().tasks[0]?.status).toBe('cancelled');
      expect(composerPrimary()).toBe('send');
    } finally {
      installDefaultDomainMock();
    }
  });
});
