// 后台交接（session-work）收口任务卡，并且同一份产物还在做时不再另开一份。
// 从生产入口进：executeDelegateTask 派活，TaskManager 的 task_completed / task_error 收口。
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import type { TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import type { AgentEvent } from '../../../../src/shared/contract';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { clearTasks, createTask, getTask, updateTask } from '../../../../src/host/services/planning/taskStore';

const singletonTaskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => singletonTaskManagerHolder.manager,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: vi.fn().mockResolvedValue([]),
    addMessageToSession: vi.fn().mockResolvedValue(undefined),
  }),
}));

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents(_observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    return () => {};
  }
}

const SCOPE = createWorkspaceScope('handoff-close', [{
  sourceId: 'handoff-close-root',
  path: '/tmp/handoff-close-project',
  role: 'primary',
  access: 'read_write',
}]);

const allow: CanUseToolFn = async () => ({ allow: true });

function toolContext(sessionId: string): ToolContext {
  return {
    sessionId,
    workingDir: SCOPE.primaryRoot,
    workspace: SCOPE.primaryRoot,
    workspaceScope: SCOPE,
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
  };
}

function pptArgs(lane: string, title: string, prompt: string): Record<string, unknown> {
  return {
    title,
    short_name: '汇报',
    lane_key: lane,
    submission_key: lane,
    prompt,
  };
}

describe('session-work handoff closes the planning row and refuses a second copy', () => {
  let manager: FakeTaskManager;
  const sessions = new Set<string>();

  beforeEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    manager = new FakeTaskManager();
    singletonTaskManagerHolder.manager = manager;
  });

  afterEach(() => {
    for (const sessionId of sessions) clearTasks(sessionId);
    sessions.clear();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it('does not start a second background job for the same deliverable while the first is still running', async () => {
    const sessionId = 'session-same-pptx';
    sessions.add(sessionId);
    const first = await executeDelegateTask(pptArgs(
      'fg-handoff:session-same-pptx:turn-1',
      '生成10页门店销售汇报PPT',
      '输出 门店销售汇报-2026Q3.pptx，数据来自 资料/门店销售-2026Q3.xlsx。',
    ), toolContext(sessionId), allow);
    const planning = createTask(sessionId, {
      subject: '生成10页门店销售汇报PPT',
      description: '输出文件 门店销售汇报-2026Q3.pptx，数据来自 资料/门店销售-2026Q3.xlsx。',
      activeForm: '正在后台生成销售汇报PPT',
    });
    updateTask(sessionId, planning.id, { status: 'in_progress', activeForm: '正在后台生成销售汇报PPT' });
    const second = await executeDelegateTask(pptArgs(
      'ppt-sales-2026q3',
      '确认生成10页门店销售汇报PPT',
      '再写一次 门店销售汇报-2026Q3.pptx，数据来自 资料/门店销售-2026Q3.xlsx。',
    ), toolContext(sessionId), allow);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const jobs = getSessionCommandCenter().list(sessionId);
    expect(jobs).toHaveLength(1);
    expect(second.ok && second.output).toContain('还在做');
    expect(second.ok && second.output).not.toContain('已开始');
    expect(getTask(sessionId, planning.id)?.metadata.sessionWorkTaskId).toBe(jobs[0].id);

    manager.emit('task_completed', {
      type: 'task_completed',
      sessionId,
      data: { taskId: jobs[0].id, conclusion: '10 页汇报已经写好' },
    } satisfies TaskManagerEvent);
    await vi.waitFor(() => {
      expect(getTask(sessionId, planning.id)?.status).toBe('completed');
    });
  });

  it('still starts another deck from the same sheet when the output file and title differ', async () => {
    const sessionId = 'session-two-decks';
    sessions.add(sessionId);
    const full = await executeDelegateTask(pptArgs(
      'lane-full-deck',
      '生成10页门店销售汇报PPT',
      '把资料/门店销售-2026Q3.xlsx做成 门店销售汇报-2026Q3.pptx。',
    ), toolContext(sessionId), allow);
    const boss = await executeDelegateTask(pptArgs(
      'lane-boss-deck',
      '做一份给老板的3页门店销售简报',
      '同一张 资料/门店销售-2026Q3.xlsx，另做 门店销售-给老板-3页.pptx，只要3页。',
    ), toolContext(sessionId), allow);

    expect(full.ok).toBe(true);
    expect(boss.ok).toBe(true);
    expect(getSessionCommandCenter().list(sessionId)).toHaveLength(2);
    expect(boss.ok && boss.output).not.toContain('还在做');
  });

  it('still starts a markdown plan from the same docx while a deck is running', async () => {
    const sessionId = 'session-docx-source';
    sessions.add(sessionId);
    await executeDelegateTask(pptArgs(
      'lane-deck-from-docx',
      '把需求说明做成项目汇报',
      '把 需求说明.docx 做成 项目汇报.pptx。',
    ), toolContext(sessionId), allow);
    const plan = await executeDelegateTask({
      title: '根据需求说明写测试计划',
      short_name: '测试计划',
      lane_key: 'lane-test-plan',
      submission_key: 'lane-test-plan',
      prompt: '根据 需求说明.docx 写 测试计划.md。',
    }, toolContext(sessionId), allow);

    expect(plan.ok).toBe(true);
    expect(getSessionCommandCenter().list(sessionId)).toHaveLength(2);
    expect(plan.ok && plan.output).not.toContain('还在做');
  });

  it('still starts a Xiaomi deck while an Apple deck is running', async () => {
    const sessionId = 'session-two-brands';
    sessions.add(sessionId);
    await executeDelegateTask(pptArgs(
      'lane-apple',
      'Apple 品牌汇报 PPT',
      '做一份 Apple 品牌汇报 PPT。',
    ), toolContext(sessionId), allow);
    const xiaomi = await executeDelegateTask(pptArgs(
      'lane-xiaomi',
      'Xiaomi 品牌汇报 PPT',
      '做一份 Xiaomi 品牌汇报 PPT。',
    ), toolContext(sessionId), allow);

    expect(xiaomi.ok).toBe(true);
    expect(getSessionCommandCenter().list(sessionId)).toHaveLength(2);
    expect(xiaomi.ok && xiaomi.output).not.toContain('还在做');
  });

  it('still starts a different deliverable in the same session', async () => {
    const sessionId = 'session-two-deliverables';
    sessions.add(sessionId);
    await executeDelegateTask(pptArgs(
      'lane-ppt',
      '生成10页门店销售汇报PPT',
      '把资料/门店销售-2026Q3.xlsx做成 门店销售-2026Q3-汇报.pptx。',
    ), toolContext(sessionId), allow);
    await executeDelegateTask({
      title: '整理周例会纪要',
      short_name: '纪要',
      lane_key: 'lane-minutes',
      submission_key: 'lane-minutes',
      prompt: '把资料/周例会逐字稿-1127.txt写成 周例会会议纪要-1127.md。',
    }, toolContext(sessionId), allow);

    expect(getSessionCommandCenter().list(sessionId)).toHaveLength(2);
  });

  it('closes the planning row when the background job it was created for finishes', async () => {
    const sessionId = 'session-close-completed';
    sessions.add(sessionId);
    const planning = createTask(sessionId, {
      subject: '生成10页门店销售汇报PPT',
      description: '基于 资料/门店销售-2026Q3.xlsx 生成 10 页 pptx，保存在工作区。',
      activeForm: '正在后台生成销售汇报PPT',
    });
    updateTask(sessionId, planning.id, { status: 'in_progress', activeForm: '正在后台生成销售汇报PPT' });
    createTask(sessionId, {
      subject: '整理周例会纪要',
      description: '把资料/周例会逐字稿-1127.txt写成纪要。',
      activeForm: '正在整理纪要',
    });

    const started = await executeDelegateTask(pptArgs(
      'ppt-sales-2026q3',
      '生成10页门店销售汇报PPT',
      '输出 门店销售-2026Q3-汇报.pptx，数据只来自 资料/门店销售-2026Q3.xlsx。',
    ), toolContext(sessionId), allow);
    expect(started.ok).toBe(true);
    const job = getSessionCommandCenter().list(sessionId)[0];
    expect(job).toBeTruthy();

    manager.emit('task_completed', {
      type: 'task_completed',
      sessionId,
      data: { taskId: job.id, conclusion: '10 页汇报已经写好' },
    } satisfies TaskManagerEvent);

    await vi.waitFor(() => {
      expect(getTask(sessionId, planning.id)?.status).toBe('completed');
    });
    expect(getTask(sessionId, planning.id)?.status).not.toBe('in_progress');
    const minutes = getSessionCommandCenter().list(sessionId);
    expect(minutes).toHaveLength(1);
    const other = (await Promise.resolve(getTask(sessionId, '2')));
    expect(other?.subject).toBe('整理周例会纪要');
    expect(other?.status).toBe('pending');
  });

  it('closes the planning row as failed when the background job fails', async () => {
    const sessionId = 'session-close-failed';
    sessions.add(sessionId);
    const planning = createTask(sessionId, {
      subject: '生成10页门店销售汇报PPT',
      description: '基于 资料/门店销售-2026Q3.xlsx 生成 pptx。',
      activeForm: '正在后台生成销售汇报PPT',
    });
    updateTask(sessionId, planning.id, { status: 'in_progress' });
    await executeDelegateTask(pptArgs(
      'ppt-sales-fail',
      '生成10页门店销售汇报PPT',
      '输出 门店销售汇报.pptx，读取 资料/门店销售-2026Q3.xlsx。',
    ), toolContext(sessionId), allow);
    const job = getSessionCommandCenter().list(sessionId)[0];

    manager.emit('task_error', {
      type: 'task_error',
      sessionId,
      data: { taskId: job.id, error: '写文件失败' },
    } satisfies TaskManagerEvent);

    await vi.waitFor(() => {
      expect(getTask(sessionId, planning.id)?.status).toBe('failed');
    });
    expect(getTask(sessionId, planning.id)?.status).not.toBe('in_progress');
  });
});
