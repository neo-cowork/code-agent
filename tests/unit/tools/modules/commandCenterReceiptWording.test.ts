import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import type { TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import type { AgentEvent } from '../../../../src/shared/contract';
import { resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import {
  executeCancelTask,
  executeDelegateTask,
  executeSteerTask,
} from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { serializeToolResultsForModel } from '../../../../src/host/tools/toolResultMessageContent';

// FB-740：steer_task / cancel_task 的回执是模型读到的工具结果，原文「终态回流」被模型转述给了用户。
// 回执保留「完成/停下要以后台结果为准」的约束，只换成日常说法。

const persistMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ addMessageToSession: persistMessage }) }));

const singletonTaskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => singletonTaskManagerHolder.manager,
}));

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockImplementation(async (taskId: string) => {
    this.emit('task_cancelled', { type: 'task_cancelled', sessionId: 'session-receipts', data: { taskId } } satisfies TaskManagerEvent);
    return true;
  });

  observeAgentEvents(_observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    return () => {};
  }
}

const WORKSPACE_SCOPE = createWorkspaceScope('project-receipts', [{
  sourceId: 'source-receipts',
  path: '/tmp/receipts-project',
  role: 'primary',
  access: 'read_write',
}]);

function toolContext(sessionId: string): ToolContext {
  return {
    sessionId,
    workingDir: WORKSPACE_SCOPE.primaryRoot,
    workspace: WORKSPACE_SCOPE.primaryRoot,
    workspaceScope: WORKSPACE_SCOPE,
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
  };
}

const allow: CanUseToolFn = vi.fn().mockResolvedValue({ allow: true });
const JARGON = /终态|回流|accepted|槽/;

describe('steer_task / cancel_task receipts in plain words', () => {
  beforeEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    singletonTaskManagerHolder.manager = new FakeTaskManager();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it('says the new requirement reached the task and completion still waits for the background result', async () => {
    const session = 'session-receipts';
    await executeDelegateTask({
      title: '把 3 份会议笔记整理成本周待办清单',
      short_name: '待办',
      lane_key: 'todo-list',
      submission_key: 'sub-todo',
      prompt: '整理本周待办清单',
    }, toolContext(session), allow);

    const steered = await executeSteerTask({ instruction: '把截止日期改成周五', target: '待办' }, toolContext(session), allow);

    expect(steered).toEqual({ ok: true, output: '已把新要求投递给「待办」；它是否完成仍以后台结果回来为准。' });
    expect(steered.ok ? steered.output : '').not.toMatch(JARGON);
  });

  // 交接说明是模型读完派活回执才写的，审批卡出没出由后台那次调用决定（没有项目文件夹的对话里
  // request_directory 不出卡）。真跑里交接说明连着三跑让用户「等审批卡确认」，卡从未出现。
  it('tells the model, outside the stored receipt, not to make the user wait for an approval card that has not appeared', async () => {
    const session = 'session-receipts';
    const receipt = await executeDelegateTask({
      title: '把 3 份会议笔记整理成本周待办清单',
      short_name: '待办',
      lane_key: 'todo-list',
      submission_key: 'sub-receipt-guidance',
      prompt: '整理本周待办清单',
    }, toolContext(session), allow);
    if (!receipt.ok) throw new Error(`delegate_task was refused: ${receipt.error}`);

    const guidance = '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：不要让用户去等或确认一张还没出现的审批卡。';
    // 用户可见的回执原文只有事实；指引走 meta.modelGuidance，模型侧拼接时领在回执前面。
    expect(receipt.meta?.modelGuidance).toBe(guidance);
    expect(receipt.output).not.toContain(guidance);
    expect(receipt.meta?.sessionTask).toEqual({
      outcome: 'accepted',
      tasks: [{ shortName: '待办', status: 'running' }],
    });
    // 落进工具消息的是执行器整理过的形状（meta → metadata），模型读的是它的序列化结果。
    const [modelVisible] = JSON.parse(serializeToolResultsForModel([
      { toolCallId: 'call-receipt-guidance', success: true, output: receipt.output, metadata: receipt.meta },
    ]));
    expect(modelVisible.output).toBe(`${guidance}\n\n${receipt.output}`);
    expect(modelVisible.metadata).not.toHaveProperty('modelGuidance');
  });

  it('says the task is being stopped and only the background result confirms it stopped', async () => {
    const session = 'session-receipts';
    await executeDelegateTask({
      title: '把 3 份会议笔记整理成本周待办清单',
      short_name: '待办',
      lane_key: 'todo-list',
      submission_key: 'sub-todo',
      prompt: '整理本周待办清单',
    }, toolContext(session), allow);

    const cancelled = await executeCancelTask({ target: '待办' }, toolContext(session), allow);

    const output = cancelled.ok ? cancelled.output : '';
    expect(output).toMatch(/^(?:已取消|正在取消)「待办」；只有后台结果回来后才能说它已经停下。$/);
    expect(output).not.toMatch(JARGON);
  });
});

// The host shows a shortened name (删除旧草稿 → 删除旧), but the model keeps using the name it wrote in delegate_task.
// Shortening loses characters, so a match on the shortened form cannot tell 删除草稿1 from 删除草稿2.
describe('steer_task / cancel_task find a task by the short_name it was delegated with', () => {
  const session = 'session-receipts';
  let manager: FakeTaskManager;

  beforeEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    manager = new FakeTaskManager();
    singletonTaskManagerHolder.manager = manager;
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  async function delegate(shortName: string, title: string): Promise<string> {
    const receipt = await executeDelegateTask({
      title, short_name: shortName, lane_key: title, submission_key: title, prompt: title,
    }, toolContext(session), allow);
    if (!receipt.ok) throw new Error(`delegate_task was refused: ${receipt.error}`);
    return manager.startBackgroundTask.mock.calls.at(-1)![0] as string;
  }

  it('leaves the running task alone when another task is named that shortens to the same key', async () => {
    await delegate('删除草稿1', '删除 草稿1.md');

    const cancelled = await executeCancelTask({ target: '删除草稿2' }, toolContext(session), allow);
    const steered = await executeSteerTask({ target: '删除草稿2', instruction: '改成归档' }, toolContext(session), allow);

    const unchanged = { ok: true, output: expect.stringContaining('什么都没改'), meta: { sessionTask: { outcome: 'missing', tasks: [] } } };
    expect(cancelled).toMatchObject(unchanged);
    expect(steered).toMatchObject(unchanged);
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(manager.interruptBackgroundTask).not.toHaveBeenCalled();
  });

  it('accepts the full name the task was delegated with', async () => {
    const taskId = await delegate('删除旧草稿', '清理桌面上的文件');

    const steered = await executeSteerTask({ target: '删除旧草稿', instruction: '改成归档' }, toolContext(session), allow);
    const cancelled = await executeCancelTask({ target: '删除旧草稿' }, toolContext(session), allow);

    expect(steered).toMatchObject({ ok: true, output: expect.stringContaining('投递给「删除旧」') });
    expect(manager.interruptBackgroundTask.mock.calls[0]?.[0]).toBe(taskId);
    expect(cancelled).toMatchObject({ ok: true, output: expect.stringMatching(/取消「删除旧」/) });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledExactlyOnceWith(taskId);
  });

  it('picks the named one of two tasks that share a shortened key', async () => {
    await delegate('删除旧草稿1', '清理第一份文件');
    const second = await delegate('删除旧草稿2', '清理第二份文件');

    await executeCancelTask({ target: '删除旧草稿2' }, toolContext(session), allow);

    expect(manager.cancelBackgroundTask).toHaveBeenCalledExactlyOnceWith(second);
  });

  it('asks which one when two tasks were delegated with the same name', async () => {
    await delegate('删除旧草稿', '清理第一份文件');
    await delegate('删除旧草稿', '清理第二份文件');

    const cancelled = await executeCancelTask({ target: '删除旧草稿' }, toolContext(session), allow);

    expect(cancelled).toMatchObject({ ok: true, output: expect.stringMatching(/目标不唯一，什么都没改.*第1个「删除旧」、第2个「删除旧」/) });
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  });
});
