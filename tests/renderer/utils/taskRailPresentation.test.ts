import { describe, expect, it } from 'vitest';
import { deriveTaskRailView } from '../../../src/renderer/utils/taskRailPresentation';
import type { RunUiState, TaskRecord } from '../../../src/renderer/types/runWorkbench';

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-1',
    scope: 'session',
    title: '处理当前请求',
    status: 'in_progress',
    steps: [],
    ...overrides,
  };
}

describe('deriveTaskRailView', () => {
  it('uses simple mode for one progress-only task', () => {
    const view = deriveTaskRailView(makeTask({
      title: '生成回复中',
      steps: [{ title: '生成回复中', status: 'in_progress' }],
      resumeHint: '工具：Read · 第 1/3 个工具',
    }), null, 'zh');

    expect(view.mode).toBe('simple');
    expect(view.title).toBe('生成回复中');
    expect(view.visibleSteps).toEqual([]);
    expect(view.currentAction).toBe('工具：Read · 第 1/3 个工具');
    expect(view.taskCount).toBe(1);
  });

  it('keeps checklist steps in their semantic order', () => {
    const view = deriveTaskRailView(makeTask({
      title: '实现右侧任务面板',
      steps: [
        { title: '完成一', status: 'completed' },
        { title: '完成二', status: 'completed' },
        { title: '完成三', status: 'completed' },
        { title: '完成四', status: 'completed' },
        { title: '改造任务卡展示', status: 'in_progress' },
        { title: '补 helper 单测', status: 'pending' },
        { title: '补组件测试', status: 'pending' },
        { title: '跑定向测试', status: 'pending' },
        { title: '跑 typecheck', status: 'pending' },
        { title: '回读结果', status: 'pending' },
      ],
    }), null, 'zh');

    expect(view.mode).toBe('checklist');
    expect(view.visibleSteps.map((step) => step.title)).toEqual([
      '完成一',
      '完成二',
      '完成三',
      '完成四',
      '改造任务卡展示',
      '补 helper 单测',
      '补组件测试',
      '跑定向测试',
      '跑 typecheck',
      '回读结果',
    ]);
    expect(view.hiddenCompletedCount).toBe(0);
    expect(view.hiddenPendingCount).toBe(0);
    expect(view.completed).toBe(4);
    expect(view.total).toBe(10);
    expect(view.taskCount).toBe(10);
  });

  it('shows completed checklist steps directly when the whole task is done', () => {
    const view = deriveTaskRailView(makeTask({
      title: '任务目标：验证任务面板复杂任务展示',
      status: 'completed',
      steps: [
        { title: '任务目标：验证任务面板复杂任务展示', status: 'completed' },
        { title: '检查多个子任务', status: 'completed' },
        { title: '验证完成态', status: 'completed' },
      ],
    }), null, 'zh');

    expect(view.mode).toBe('checklist');
    expect(view.status).toBe('completed');
    expect(view.title).toBe('任务目标：验证任务面板复杂任务展示');
    expect(view.visibleSteps.map((step) => step.title)).toEqual([
      '任务目标：验证任务面板复杂任务展示',
      '检查多个子任务',
      '验证完成态',
    ]);
    expect(view.hiddenCompletedCount).toBe(0);
    expect(view.completed).toBe(3);
    expect(view.total).toBe(3);
    expect(view.taskCount).toBe(3);
  });

  it('keeps blocked dependencies in task order while preserving metadata', () => {
    const view = deriveTaskRailView(makeTask({
      title: '修复任务状态',
      status: 'blocked',
      steps: [
        { title: '等待权限', status: 'blocked' },
        { title: '正在整理展示规则', status: 'in_progress' },
        { title: '待办一', status: 'pending' },
        { title: '待办二', status: 'pending' },
        { title: '待办三', status: 'pending' },
        { title: '待办四', status: 'pending' },
        { title: '待办五', status: 'pending' },
        { title: '待办六', status: 'pending' },
        { title: '已完成项', status: 'completed' },
      ],
    }), null, 'zh');

    expect(view.visibleSteps.map((step) => step.status)).toEqual([
      'blocked',
      'in_progress',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
      'completed',
    ]);
    expect(view.hiddenPendingCount).toBe(0);
    expect(view.hiddenCompletedCount).toBe(0);
  });

  it('keeps dependency metadata available for richer task rail rendering', () => {
    const view = deriveTaskRailView(makeTask({
      title: '渲染依赖关系',
      status: 'blocked',
      steps: [
        { title: '准备数据源', status: 'pending', blockedTaskTitles: ['渲染依赖状态'] },
        { title: '渲染依赖状态', status: 'blocked', blockedByTitles: ['准备数据源'] },
        { title: '验证解除阻塞', status: 'pending' },
      ],
    }), null, 'zh');

    expect(view.dependencySummary).toEqual({ waitingCount: 1, unlockingCount: 1 });
    expect(view.visibleSteps.map((step) => ({
      title: step.title,
      blockedByTitles: step.blockedByTitles,
      blockedTaskTitles: step.blockedTaskTitles,
    }))).toEqual([
      { title: '准备数据源', blockedByTitles: undefined, blockedTaskTitles: ['渲染依赖状态'] },
      { title: '渲染依赖状态', blockedByTitles: ['准备数据源'], blockedTaskTitles: undefined },
      { title: '验证解除阻塞', blockedByTitles: undefined, blockedTaskTitles: undefined },
    ]);
  });

  it('does not promote file reads, commands, searches, or tool calls into visible tasks', () => {
    const view = deriveTaskRailView(makeTask({
      title: '给出推荐结论',
      steps: [
        { title: '读取文件', status: 'completed' },
        { title: '运行命令', status: 'completed' },
        { title: '搜索信息', status: 'completed' },
        { title: '调用工具', status: 'completed' },
        { title: '给出推荐结论', status: 'in_progress' },
      ],
    }), null, 'zh');

    expect(view.mode).toBe('simple');
    expect(view.visibleSteps).toEqual([]);
    expect(view.total).toBe(1);
  });

  it('renders background (global) tasks as simple even with multiple metadata steps', () => {
    // 后台 loop 失败：steps 是 [状态标签, 时长] 等元信息，不是子任务，
    // 不能渲染成"已完成 N 个任务（共 M 个）"，且必须保留任务名。
    const view = deriveTaskRailView(makeTask({
      scope: 'global',
      title: '循环 · 只回复一句"检查中"',
      status: 'blocked',
      steps: [
        { title: '执行失败', status: 'blocked' },
        { title: '19s', status: 'blocked' },
      ],
      resumeHint: 'Unauthorized',
    }), null, 'zh');

    expect(view.mode).toBe('simple');
    expect(view.visibleSteps).toEqual([]);
    expect(view.title).toBe('循环 · 只回复一句"检查中"');
    expect(view.currentAction).toBe('Unauthorized');
  });

  it('folds cancelled steps and removes them from progress total', () => {
    const view = deriveTaskRailView(makeTask({
      title: '调整计划',
      status: 'in_progress',
      steps: [
        { title: '保留路径', status: 'completed' },
        { title: '放弃旧路径', status: 'cancelled' },
        { title: '继续验证', status: 'in_progress' },
      ],
    }), null, 'zh');

    expect(view.visibleSteps.map((step) => step.title)).toEqual(['保留路径', '放弃旧路径', '继续验证']);
    expect(view.completedSteps).toEqual([]);
    expect(view.completed).toBe(1);
    expect(view.total).toBe(2);
    expect(view.taskCount).toBe(3);
  });

  it('waiting_approval label follows UI language via the shared copy source', () => {
    const run = { identity: { sessionId: 's', turnId: 't', runId: 'r', streamRunId: null, status: 'waiting_approval' }, status: 'waiting_approval', phase: '' } as unknown as RunUiState;
    const task = makeTask({ title: '' });
    expect(deriveTaskRailView(task, run, 'zh').title).toBe('等你确认');
    expect(deriveTaskRailView(task, run, 'en').title).toBe('Needs your approval');
  });
});

describe('background task title localisation', () => {
  const bg = (id: string, title: string, source: TaskRecord['source'] = 'delegate_task'): TaskRecord =>
    makeTask({ id, title, source, scope: 'global', steps: [{ title: '运行中', status: 'in_progress' }] });

  it('zh: English delegate_task title becomes 助手 in simple mode and checklist mode', () => {
    const task = bg('a', 'Summarize contract_q3.pdf into a weekly report');
    expect(deriveTaskRailView(task, null, 'zh').title).toBe('助手');
    const checklist = makeTask({
      title: 'Summarize contract_q3.pdf into a report', source: 'delegate_task', scope: 'session',
      steps: [{ title: 's1', status: 'pending' }, { title: 's2', status: 'pending' }],
    });
    const view = deriveTaskRailView(checklist, null, 'zh');
    expect(view.mode).toBe('checklist');
    expect(view.title).toBe('助手');
  });

  it('zh: a ledger-numbered displayTitle wins; a lone task is plain 助手', () => {
    expect(deriveTaskRailView({ ...bg('a', 'Summarize the first report now'), displayTitle: '助手 2' }, null, 'zh').title).toBe('助手 2');
    expect(deriveTaskRailView(bg('a', 'Summarize the first report now'), null, 'zh').title).toBe('助手');
  });

  it('en: Chinese delegate_task title becomes Background assistant; other sources keep title', () => {
    expect(deriveTaskRailView(bg('a', '提炼合同关键条款'), null, 'en').title).toBe('Background assistant');
    expect(deriveTaskRailView(bg('a', 'Summarize the report now', 'user'), null, 'zh').title).toBe('Summarize the report now');
    expect(deriveTaskRailView(bg('a', '提炼合同关键条款', 'user'), null, 'en').title).toBe('提炼合同关键条款');
  });

  it('suppresses tautological cancel reasons while preserving informative cancel reasons', () => {
    for (const tautology of ['任务已取消。', '已取消', '这个后台任务已取消。', 'Task cancelled.', 'This background task was cancelled.']) {
      const view = deriveTaskRailView(makeTask({
        scope: 'global',
        title: '补分工',
        status: 'cancelled',
        resumeHint: tautology,
      }), null, 'zh');
      expect(view.currentAction, tautology).toBeUndefined();
    }

    const denied = deriveTaskRailView(makeTask({
      scope: 'global',
      title: '抓取网页',
      status: 'cancelled',
      resumeHint: '你拒绝了这一步，任务已停止。',
    }), null, 'zh');
    expect(denied.currentAction).toBe('你拒绝了这一步，任务已停止。');
  });
});
