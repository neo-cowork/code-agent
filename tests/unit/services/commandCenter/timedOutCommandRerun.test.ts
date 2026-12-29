import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../../src/shared/contract';
import type { ToolContext } from '../../../../src/host/protocol/tools';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { getSessionCommandCenter, SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createForegroundWake } from '../../../../src/host/services/commandCenter/foregroundWake';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { installBackgroundTaskEventAdapters, resetBackgroundTaskEventAdaptersForTest } from '../../../../src/host/task/backgroundTaskSnapshotAdapters';
import { executeDelegateTask, executeTaskStatus } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { cleanupCompletedTasks, getBackgroundTask, killBackgroundTask, startBackgroundTask } from '../../../../src/host/tools/shell/backgroundTasks';
import { promptUserInChat } from '../../../../src/host/tools/utils/userQuestionPrompt';
import { turnJudgeReady, readTurnSignals } from '../../../../src/host/model/jevTurnSignals';

vi.mock('../../../../src/host/services/commandCenter/sessionCommandCenter', async (original) => ({
  ...await original<typeof import('../../../../src/host/services/commandCenter/sessionCommandCenter')>(),
  getSessionCommandCenter: vi.fn(),
}));
vi.mock('../../../../src/host/tools/utils/userQuestionPrompt', () => ({ promptUserInChat: vi.fn() }));
vi.mock('../../../../src/host/model/jevTurnSignals', () => ({ turnJudgeReady: vi.fn(), readTurnSignals: vi.fn() }));
let language: 'zh' | 'en';
vi.mock('../../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({
  resolveSessionTaskResultLocale: () => language,
}));

class Manager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents(handler: (session: string, event: AgentEvent, id: string) => void) {
    this.on('agent', handler);
    return () => this.off('agent', handler);
  }
}

const allow = async () => ({ allow: true });
const projected = vi.fn();
const wakeLog = vi.fn();
const sendMessage = vi.fn();
const wakeFailure = vi.fn();
let manager: Manager;
let center: SessionCommandCenter;
let dataDir: string;
let workspace: string;
let sessionId: string;
const shells: string[] = [];
function context() {
  return { sessionId, workspace, abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } } as unknown as ToolContext;
}
async function delegate(key = 'backup', title = 'Weekly backup', lane = 'files', prompt = 'Archive weekly reports') {
  const result = await executeDelegateTask({
    submission_key: key, title, lane_key: lane, prompt, short_name: 'Backup',
  }, context(), allow);
  if (!result.ok) throw new Error(result.error);
  return result.meta?.sessionTask;
}
async function query() {
  const result = await executeTaskStatus({}, { ...context(), sourceMessageId: 'one-turn' }, allow);
  if (!result.ok) throw new Error(result.error);
  return result;
}
function tool(id: string, shellId?: string) {
  const call = crypto.randomUUID();
  manager.emit('agent', sessionId, { type: 'tool_call_start', data: { id: call, name: 'Bash', arguments: {} } }, id);
  manager.emit('agent', sessionId, { type: 'tool_call_end', data: { toolCallId: call, success: true, output: 'ok',
    ...(shellId ? { metadata: { background: true, taskId: shellId } } : {}) } }, id);
}
function launch(id: string, limit = 180, command = 'sleep 20') {
  const shell = startBackgroundTask(command, workspace, limit, { sessionId });
  if (!shell.taskId) throw new Error(shell.error);
  shells.push(shell.taskId);
  tool(id, shell.taskId);
  return shell.taskId;
}
async function expired(shell: string) {
  await vi.waitFor(() => expect(getBackgroundTask(shell)).toMatchObject({ status: 'failed', timedOut: true }));
}
function complete(taskId: string) {
  manager.emit('task_completed', { type: 'task_completed', sessionId, data: { taskId, conclusion: 'Archive started.' } });
}
function first() {
  return center.list(sessionId)[0];
}

describe('delegated shell time limit', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    language = 'en';
    workspace = mkdtempSync(join(tmpdir(), 'backup-rerun-'));
    dataDir = mkdtempSync(join(tmpdir(), 'rerun-data-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    sessionId = crypto.randomUUID();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    installBackgroundTaskEventAdapters();
    manager = new Manager();
    center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: projected,
      wakeForegroundBrain: createForegroundWake({
        getTaskManager: () => ({ getOrCreateCurrentOrchestrator: () => ({ sendMessage, isProcessing: () => false }),
          emitAgentEventForSession: vi.fn(), on: vi.fn(), onRunIdle: vi.fn(), observeAgentEvents: vi.fn(),
          getSessionState: () => ({ status: 'idle' }), hasActivePrimaryRun: () => false, getWaitingQueue: () => [],
        }) as never,
        loadSession: async () => null,
        hasQueuedUserInput: () => false, isVoiceSession: () => false,
        recordWakeFailureNote: wakeFailure, recordWakeDeferredNote: wakeFailure,
        setTimeout, clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        logger: { info: wakeLog, warn: vi.fn() },
      }),
    });
    vi.mocked(getSessionCommandCenter).mockReturnValue(center);
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
  });
  afterEach(async () => {
    center.dispose();
    for (const shell of shells.splice(0)) {
      const state = getBackgroundTask(shell);
      if (state?.status === 'running') await killBackgroundTask(shell);
      if (state?.outputStream && !state.outputStream.closed) {
        await new Promise<void>((resolve) => state.outputStream!.once('close', resolve));
      }
    }
    resetBackgroundTaskEventAdaptersForTest();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  it('same key while helper open cancels once without another notice, wake or failure banner', async () => {
    const id = first().id;
    const shell = launch(id);
    tool(id);
    await expired(shell);
    const ledger = getBackgroundTaskLedger();
    expect(ledger.drainNotifications(sessionId)).toMatchObject([{ payload: { reason: 'timeout' } }]);
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(id, 'idle-reaped');
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    expect(first()).toMatchObject({ status: 'cancelled', detail: expect.stringContaining('time limit') });
    expect(ledger.getTask(id)).toMatchObject({ status: 'cancelled' });
    expect(ledger.getTask(id)?.failure).toBeUndefined();
    expect(ledger.drainNotifications(sessionId)).toEqual([]);
    expect(projected).not.toHaveBeenCalled();
    expect(wakeLog).toHaveBeenCalledWith('Foreground wake skipped: task cancelled', { sessionId, taskId: id });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(wakeFailure).not.toHaveBeenCalled();
    expect(center.active(sessionId)).toMatchObject([{ attempt: 2, status: 'running' }]);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it.each(['zh', 'en'] as const)('status %s changes within one turn and repeats the true state', async (locale) => {
    language = locale;
    const shell = launch(first().id, 450);
    expect((await query()).output).toContain('进行中');
    await expired(shell);
    const after = await query();
    const repeat = await query();
    expect(after.output).not.toContain(locale === 'zh' ? '状态没有变化' : 'Status unchanged');
    expect(repeat.output).toContain(locale === 'zh' ? '状态没有变化' : 'Status unchanged');
    for (const row of [after, repeat]) {
      expect(row.output).toContain(locale === 'zh' ? '运行时限（不到 1 分钟）' : 'time limit (under 1 minute)');
      expect(row.output).toContain(locale === 'zh' ? '没有命令在运行' : 'Nothing is running');
      expect(row.output).toContain('delegate_task');
      expect(row.output).not.toMatch(/进行中|in progress/);
      expect(row.meta).toMatchObject({ sessionTask: { tasks: [{ commandTimedOut: true }] } });
      for (const hidden of [workspace, shell, 'sleep 20']) expect(JSON.stringify(row)).not.toContain(hidden);
    }
  });

  it('same key after helper settled as completed discards stale result and starts another attempt', async () => {
    const shell = launch(first().id, 350);
    tool(first().id);
    complete(first().id);
    expect(first().status).toBe('completed');
    await expired(shell);
    cleanupCompletedTasks();
    expect(getBackgroundTask(shell)).toBeUndefined();
    expect((await query()).output).toContain('Nothing is running');
    expect(await delegate()).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId)).toMatchObject([{ attempt: 2 }]);
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it('new key with same title replaces the stopped helper ahead of queued work', async () => {
    const shell = launch(first().id);
    expect(await delegate('other', 'Budget review')).toMatchObject({ outcome: 'queued' });
    await expired(shell);
    expect(await delegate('fresh')).toMatchObject({ outcome: 'accepted' });
    expect(center.active(sessionId)).toMatchObject([{ status: 'queued' }, { status: 'running', submissionKey: 'fresh' }]);
  });

  it('keeps a running command reused and a new key for that deliverable already running', async () => {
    launch(first().id, 20_000);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect(await delegate('fresh')).toMatchObject({ outcome: 'reused' });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it.each([true, false])('any live command prevents retry, helper relaunched last = %s', async (last) => {
    const id = first().id;
    if (!last) launch(id, 20_000);
    await expired(launch(id));
    if (last) launch(id, 20_000);
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    expect((await query()).output).not.toContain('delegate_task');
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
  });

  it('a newer successful command supersedes an earlier timeout', async () => {
    await expired(launch(first().id));
    const shell = launch(first().id, 5000, 'true');
    await vi.waitFor(() => expect(getBackgroundTask(shell)?.status).toBe('completed'));
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
    complete(first().id);
    expect(first().status).toBe('completed');
    expect(await delegate()).toMatchObject({ outcome: 'reused' });
  });

  it('waits for the final result check before same-key admission', async () => {
    let finish!: () => void;
    const check = new Promise<Record<string, boolean>>((resolve) => { finish = () => resolve({}); });
    vi.mocked(turnJudgeReady).mockReturnValueOnce(true);
    vi.mocked(readTurnSignals).mockReturnValueOnce(check);
    await expired(launch(first().id));
    complete(first().id);
    expect(readTurnSignals).toHaveBeenCalledOnce();
    const retry = delegate();
    await new Promise((resolve) => setImmediate(resolve));
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(1);
    finish();
    expect(await retry).toMatchObject({ outcome: 'accepted' });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });

  it('session full of other live tasks still requires a choice and never starts a third', async () => {
    const shell = launch(first().id);
    tool(first().id);
    complete(first().id);
    await expired(shell);
    for (const key of ['accounting', 'review']) {
      expect(await delegate(key, key, key)).toMatchObject({ outcome: 'accepted' });
      launch(center.active(sessionId).at(-1)!.id, 20_000);
    }
    vi.mocked(promptUserInChat).mockImplementationOnce(async ([card]) => ({
      status: 'answered', response: { requestId: 'capacity', answers: { [card.header]: card.options!.at(-1)!.label } },
    }));
    expect(await delegate()).toMatchObject({ outcome: 'declined' });
    expect(promptUserInChat).toHaveBeenCalledOnce();
    expect(center.active(sessionId).filter((task) => task.status === 'running')).toHaveLength(2);
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(3);
  });
});
