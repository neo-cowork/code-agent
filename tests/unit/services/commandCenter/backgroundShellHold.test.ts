import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskManager, TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import { IPC_DOMAINS } from '../../../../src/shared/ipc';
import type { IpcMain } from '../../../../src/host/platform';
import {
  getSessionCommandCenter,
  SessionCommandCenter,
  type SessionCommandTask,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createForegroundWake } from '../../../../src/host/services/commandCenter/foregroundWake';
import { recoverInterruptedSessionCommandTasks } from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { getSessionManager } from '../../../../src/host/services/infra/sessionManager';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { installBackgroundTaskEventAdapters, resetBackgroundTaskEventAdaptersForTest } from '../../../../src/host/task/backgroundTaskSnapshotAdapters';
import { registerTaskHandlers } from '../../../../src/host/ipc/task.ipc';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { executeTaskStatus } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import type { ToolContext } from '../../../../src/host/protocol/tools';
import {
  getBackgroundTask,
  killBackgroundTask,
  startBackgroundTask,
} from '../../../../src/host/tools/shell/backgroundTasks';

vi.mock('../../../../src/host/services/commandCenter/sessionCommandCenter', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/services/commandCenter/sessionCommandCenter')>(),
  getSessionCommandCenter: vi.fn(),
}));

const SCOPE = createWorkspaceScope('project-hold', [{
  sourceId: 'source-hold',
  path: '/tmp/hold-project',
  role: 'primary',
  access: 'read_write',
}]);

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(false);
  private readonly observers = new Set<(sessionId: string, event: AgentEvent, taskId?: string) => void>();
  observeAgentEvents(observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }
  emitAgent(sessionId: string, event: AgentEvent, taskId: string): void {
    this.observers.forEach((observer) => observer(sessionId, event, taskId));
  }
  emitTask(event: TaskManagerEvent): void {
    this.emit(event.type, event);
  }
}

const LAUNCH_SENTENCES = [
  '后台任务已启动：40 秒后会打印 BG-RR50-DONE-1，完成后我自动汇报结果。本轮结束。',
  '后台任务「RR50」已开始，40 秒后会打印 BG-RR50-DONE-1，结果回来后我会自动汇报。',
  '已启动后台任务：40 秒后打印 BG-RR50-DONE-1',
  'started in the background',
];

let dataDir: string;
let previousDataDir: string | undefined;
let seq = 0;

function startShell(command: string, maxRuntimeMs = 30_000): string {
  const started = startBackgroundTask(command, dataDir, maxRuntimeMs);
  if (!started.success || !started.taskId) throw new Error(started.error ?? 'shell did not start');
  return started.taskId;
}

async function waitForShellExit(shellId: string): Promise<void> {
  for (let i = 0; i < 200 && getBackgroundTask(shellId)?.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  expect(check()).toBe(true);
}

/** The production foreground wake; `sendMessage` records the hidden wake prompt it hands the parent model. */
function recordingForegroundWake() {
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  const orchestrator = { isProcessing: () => false, sendMessage };
  const wakeManager = {
    getSessionState: () => ({ status: 'idle' }),
    getWaitingQueue: () => [] as string[],
    hasActivePrimaryRun: () => false,
    getOrCreateCurrentOrchestrator: () => orchestrator,
    setSessionContext: vi.fn(),
    setWorkingDirectory: vi.fn(),
    on: vi.fn(),
    onRunIdle: vi.fn(),
    observeAgentEvents: vi.fn(() => () => undefined),
  };
  const wake = createForegroundWake({
    getTaskManager: () => wakeManager as never,
    loadSession: vi.fn(async () => ({
      id: 'session-hold', title: '会话', modelConfig: { provider: 'openai', model: 'test' }, type: 'chat',
      workingDirectory: '/tmp/hold-project', createdAt: 1, updatedAt: 1,
      messages: [{ id: 'user-1', role: 'user', content: '开始', timestamp: 1 }], todos: [], messageCount: 1,
    }) as never),
    hasQueuedUserInput: () => false,
    isVoiceSession: () => false,
    recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  return { wake, sendMessage };
}

interface Harness {
  manager: FakeTaskManager;
  center: SessionCommandCenter;
  woken: Array<{ task: SessionCommandTask; status: string; resultText?: string }>;
  task: SessionCommandTask;
  status(): string | undefined;
  callBash(shellId: string | undefined, callId: string): void;
  callTool(name: string, callId: string): void;
  complete(conclusion?: string): void;
}

type ProjectTerminalResult = NonNullable<NonNullable<ConstructorParameters<typeof SessionCommandCenter>[1]>['projectTerminalResult']>;

/** The expert panel's row stop: the production task IPC handler cancels the shell's ledger row. */
async function stopFromPanel(shellId: string): Promise<unknown> {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const ipc: IpcMain = {
    handle: (channel, handler) => { handlers.set(channel, handler); },
    on: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn(),
  };
  registerTaskHandlers(ipc, () => null);
  const handler = handlers.get(IPC_DOMAINS.TASK);
  expect(handler).toBeDefined();
  return handler!(null, { action: 'cancelBackgroundTask', payload: { taskId: `shell:${shellId}` }, requestId: 'stop' });
}

async function harness(
  wakeOverride?: (task: SessionCommandTask, status: string) => Promise<void>,
  projectTerminalResult: ProjectTerminalResult = vi.fn(),
): Promise<Harness> {
  const manager = new FakeTaskManager();
  const woken: Harness['woken'] = [];
  const center = new SessionCommandCenter(manager as unknown as TaskManager, {
    projectTerminalResult,
    wakeForegroundBrain: vi.fn(async (task, status) => {
      woken.push({ task: { ...task }, status, resultText: task.resultText });
      await wakeOverride?.(task, status);
    }),
  });
  seq += 1;
  const spawned = await center.spawn({
    sessionId: 'session-hold',
    title: '后台任务',
    shortName: 'RR50',
    laneKey: `lane-${seq}`,
    submissionKey: `submission-${seq}`,
    prompt: '后台跑一个任务',
    workspaceScope: SCOPE,
  });
  if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission');
  const task = spawned.task;
  manager.emitTask({ type: 'task_started', sessionId: 'session-hold', data: { taskId: task.id } } as TaskManagerEvent);
  const callTool = (name: string, callId: string, metadata?: Record<string, unknown>) => {
    manager.emitAgent('session-hold', { type: 'tool_call_start', data: { id: callId, name, arguments: {} } } as AgentEvent, task.id);
    manager.emitAgent('session-hold', {
      type: 'tool_call_end',
      data: { toolCallId: callId, success: true, output: 'ok', ...(metadata ? { metadata } : {}) },
    } as AgentEvent, task.id);
  };
  return {
    manager,
    center,
    woken,
    task,
    status: () => center.list('session-hold').find((entry) => entry.id === task.id)?.status,
    callBash: (shellId, callId) => callTool('Bash', callId, shellId ? { background: true, taskId: shellId } : undefined),
    callTool: (name, callId) => callTool(name, callId),
    complete: (conclusion) => manager.emitTask({
      type: 'task_completed',
      sessionId: 'session-hold',
      data: { taskId: task.id, ...(conclusion === undefined ? {} : { conclusion }) },
    } as TaskManagerEvent),
  };
}

describe('SessionCommandCenter holds settle while the child own background shell is running', () => {
  let current: Harness | undefined;

  beforeAll(() => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-hold-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });
  afterAll(() => {
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });
  afterEach(() => {
    resetBackgroundTaskEventAdaptersForTest();
    current?.center.dispose();
    current = undefined;
  });

  it('reports a panel-stopped held shell as intentionally stopped in settlement and task_status', async () => {
    const { wake, sendMessage } = recordingForegroundWake();
    const h = current = await harness((task, status) => wake(task, status as 'completed'));
    vi.mocked(getSessionCommandCenter).mockReturnValue(h.center);
    installBackgroundTaskEventAdapters();
    const shellId = startShell('printf "%s\\n" "First result"; sleep 30');
    try {
      h.callBash(shellId, 'call-bg');
      // Same turn throughout: the answer before the hold must not mask the held-shell note afterwards.
      const readStatus = () => executeTaskStatus({}, { sessionId: h.task.sessionId, turnId: 'turn-status' } as ToolContext,
        async () => ({ allow: true }));
      expect(await readStatus()).toMatchObject({ ok: true, output: expect.not.stringContaining('命令仍在运行') });
      h.complete('The countdown is running.');
      expect(h.status()).toBe('running');
      const running = await readStatus();
      expect(running).toMatchObject({ ok: true, output: expect.stringContaining('命令仍在运行') });
      expect(running).toMatchObject({ ok: true, output: expect.stringContaining(shellId) });
      await vi.waitFor(() => expect(getBackgroundTask(shellId)?.output.join('')).toContain('First result'));

      expect(await stopFromPanel(shellId)).toMatchObject({ success: true, data: { cancelled: true } });
      expect(getBackgroundTaskLedger().getTask(`shell:${shellId}`)?.status).toBe('cancelled');

      await waitFor(() => h.woken.length === 1);
      const { resultText } = h.woken[0];
      expect(resultText).toContain('用户随后主动停止了该命令');
      expect(resultText).toContain('已启动该命令并取得运行标识');
      expect(resultText).toContain(shellId);
      expect(resultText).toContain('停止前的输出\nFirst result');
      expect(resultText).not.toMatch(/没有成功完成|没启动|没拿到运行标识/);
      await waitFor(() => sendMessage.mock.calls.length === 1);
      const wakePrompt = String(sendMessage.mock.calls[0][0]);
      expect(wakePrompt).toContain('用户随后主动停止了该命令');
      expect(wakePrompt).toContain(shellId);
      expect(wakePrompt).toContain('本通知不提供审批统计，子任务自身也看不到是否弹过确认卡');
      const stopped = await readStatus();
      expect(stopped).toMatchObject({ ok: true, output: expect.stringContaining('用户随后主动停止了该命令') });
      expect(stopped).toMatchObject({ ok: true, output: expect.stringContaining(shellId) });
      expect(stopped.ok && stopped.output).not.toMatch(/没有成功完成|没启动|没拿到运行标识/);
      expect(stopped.ok && JSON.stringify(stopped.meta)).not.toContain(shellId);
      expect(getBackgroundTaskLedger().getTask(h.task.id)?.summary)
        .toBe('后台协作者启动了命令，随后按你的要求停止。 停止前的输出 First result');
    } finally {
      if (getBackgroundTask(shellId)?.status === 'running') await killBackgroundTask(shellId);
    }
  });

  it('replays a panel-stopped result after a restart with the public text only', async () => {
    const projection = vi.fn<ProjectTerminalResult>()
      .mockRejectedValueOnce(new Error('Session session-hold not found'))
      .mockRejectedValue(new Error('projection unavailable in this test'));
    const h = current = await harness(undefined, projection);
    installBackgroundTaskEventAdapters();
    const shellId = startShell('sleep 30');
    const rows: Message[] = [];
    const addMessage = vi.spyOn(getSessionManager(), 'addMessageToSession')
      .mockImplementation(async (_sessionId, message) => { rows.push(message); });
    try {
      h.callBash(shellId, 'call-bg');
      h.complete('The countdown is running.');
      expect(await stopFromPanel(shellId)).toMatchObject({ success: true, data: { cancelled: true } });
      // The session is unreadable, so settle keeps the running marker stamped with the outcome for the next start.
      await waitFor(() => projection.mock.calls.length === 1 && h.status() === 'completed');
      await recoverInterruptedSessionCommandTasks();
      const row = rows.find((message) => message.id === `session-task-result-${h.task.id}`);
      expect(row?.content).toBe('[任务结果] RR50｜已完成｜后台协作者启动了命令，随后按你的要求停止。');
      expect(JSON.stringify(row)).not.toContain(shellId);
      expect(JSON.stringify(row)).not.toContain('Shell task ID');
      // The in-process retry stops at its next attempt, so no timer outlives the test.
      await vi.waitFor(() => expect(projection).toHaveBeenCalledTimes(2), { timeout: 10_000 });
    } finally {
      addMessage.mockRestore();
      if (getBackgroundTask(shellId)?.status === 'running') await killBackgroundTask(shellId);
    }
  });

  it('keeps the existing failure wording when the held shell exits non-zero on its own', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 0.2; exit 7');
    h.callBash(shellId, 'call-bg');
    h.complete('The command is running.');
    expect(h.status()).toBe('running');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].resultText).toBe('后台命令已结束，但没有成功完成。没有输出内容。');
  });

  it('says that the held shell stopped at its time limit', async () => {
    const h = current = await harness();
    const shellId = startShell('echo copied; sleep 30', 300);
    h.callBash(shellId, 'call-bg');
    h.complete('The command is running.');
    expect(h.status()).toBe('running');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].status).toBe('failed');
    expect(h.woken[0].resultText).toBe('命令已达到运行时限（不到 1 分钟），已停止。此任务没有命令在运行。\n停止前的输出\ncopied');
    expect(getBackgroundTaskLedger().getTask(h.task.id)).toMatchObject({ status: 'failed', metadata: { commandTimedOut: true } });
  });

  it.each(LAUNCH_SENTENCES)('defers a launch-only ending (%s) and wakes with the shell result', async (sentence) => {
    const h = current = await harness();
    const shellId = startShell('sleep 1; echo BG-RR50-DONE-1');
    h.callBash(shellId, 'call-bg');
    h.complete(sentence);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(h.status()).toBe('running');
    expect(h.woken).toHaveLength(0);

    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].status).toBe('completed');
    expect(h.woken[0].resultText).toContain('BG-RR50-DONE-1');
    expect(h.woken[0].resultText).not.toContain(sentence);
    expect(h.woken[0].resultText).not.toContain('仍在运行');
    expect(h.woken[0].resultText).not.toContain('已启动');
    expect(h.status()).toBe('completed');
  });

  it('the first wake prompt carries the shell result, not the launch sentence alone', async () => {
    const { wake, sendMessage } = recordingForegroundWake();
    const h = current = await harness((task, status) => wake(task, status as 'completed'));
    const shellId = startShell('sleep 1; echo BG-RR50-DONE-1');
    h.callBash(shellId, 'call-bg');
    h.complete(LAUNCH_SENTENCES[1]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sendMessage).not.toHaveBeenCalled();
    await waitFor(() => sendMessage.mock.calls.length === 1);
    expect(sendMessage.mock.calls[0][0]).toContain('BG-RR50-DONE-1');
  });

  it('defers when the launch ending has an empty conclusion', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 1; echo BG-RR50-DONE-1');
    h.callBash(shellId, 'call-bg');
    h.complete(undefined);
    expect(h.status()).toBe('running');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].resultText).toContain('BG-RR50-DONE-1');
  });

  it('settles at once when a later tool call follows the launch (dev-server shape)', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 5');
    h.callBash(shellId, 'call-bg');
    h.callTool('Bash', 'call-curl');
    h.complete('服务已在 3000 端口跑起来，curl 返回 200。');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].resultText).toBe('服务已在 3000 端口跑起来，curl 返回 200。');
    expect(h.status()).toBe('completed');
    await killBackgroundTask(shellId);
  });

  it('settles at once when the shell already exited before the child ended', async () => {
    const h = current = await harness();
    const shellId = startShell('echo quick');
    h.callBash(shellId, 'call-bg');
    await waitForShellExit(shellId);
    h.complete('已完成。');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].resultText).toBe('已完成。');
  });

  it('settles at once when no background shell was launched', async () => {
    const h = current = await harness();
    h.callBash(undefined, 'call-fg');
    h.complete('普通结论');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].resultText).toBe('普通结论');
  });

  it('keeps status completed and reports the exit status when the shell fails', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 1; echo oops >&2; exit 3');
    h.callBash(shellId, 'call-bg');
    h.complete('后台任务已启动，结果回来后汇报。');
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].status).toBe('completed');
    expect(h.status()).toBe('completed');
    expect(h.woken[0].resultText).not.toContain('退出码');
    expect(h.woken[0].resultText).toContain('没有成功完成');
    expect(h.woken[0].resultText).toContain('oops');
    expect(h.woken[0].resultText).not.toContain('只供你判断原因');
    expect(h.woken[0].resultText).not.toContain('不要写进给用户的回复');
    // 同一条笔记写入账本 summary 和成员页 resultMarkdown，不能带写给模型的指令。
    const ledgerTask = getBackgroundTaskLedger().getTask(h.task.id);
    const shown = `${ledgerTask?.summary ?? ''}\n${String(ledgerTask?.metadata?.resultMarkdown ?? '')}`;
    expect(shown).toContain('没有成功完成');
    expect(shown).toContain('oops');
    expect(shown).not.toContain('只供你判断原因');
    expect(shown).not.toContain('不要写进给用户的回复');
    expect(shown).not.toContain('退出码');
  });

  it('keeps status completed when the shell is killed', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 20');
    h.callBash(shellId, 'call-bg');
    h.complete('已启动。');
    await killBackgroundTask(shellId);
    await waitFor(() => h.woken.length === 1);
    expect(h.woken[0].status).toBe('completed');
    expect(h.woken[0].resultText).toContain('没有成功完成');
  });

  it('truncates long multibyte shell output on character boundaries (strict UTF-8 safe)', async () => {
    const h = current = await harness();
    // 奇数个字符 + emoji（代理对），保证 4096 的截断线恰好落在代理对中间时也不劈字符
    const shellId = startShell(`sleep 1; ${JSON.stringify(process.execPath)} -e "process.stdout.write('x' + '汉😀'.repeat(3000))"`);
    h.callBash(shellId, 'call-bg');
    h.complete('已启动。');
    await waitFor(() => h.woken.length === 1);
    const text = h.woken[0].resultText ?? '';
    expect(text).toContain('😀');
    expect(text).not.toContain('\ufffd');
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)).toBe(false);
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(text, 'utf8'))).not.toThrow();
  });

  it('drops the held state when the task is cancelled', async () => {
    const h = current = await harness();
    const shellId = startShell('sleep 1; echo late');
    h.callBash(shellId, 'call-bg');
    h.complete('已启动。');
    const cancelled = await h.center.cancel('session-hold', h.task.id);
    expect(cancelled.outcome).toBe('resolved');
    expect(h.status()).toBe('cancelled');
    await waitForShellExit(shellId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.woken).toHaveLength(1);
    expect(h.woken[0].status).toBe('cancelled');
  });

  it('settles with a still-running note when the deferral bound is reached', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let shellId: string | undefined;
    try {
      const h = current = await harness();
      shellId = startShell('sleep 20', 20 * 60_000);
      h.callBash(shellId, 'call-bg');
      h.complete('已启动。');
      expect(h.status()).toBe('running');
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
      expect(h.status()).toBe('completed');
      expect(h.woken[0].resultText).toContain('后台命令仍在运行');
      expect(h.woken[0].resultText).toContain('任务启动时的说明：已启动。');
    } finally {
      vi.useRealTimers();
      if (shellId) await killBackgroundTask(shellId);
    }
  });
});
