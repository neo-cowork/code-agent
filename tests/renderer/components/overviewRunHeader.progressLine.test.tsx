// @vitest-environment jsdom
//
// 概览四模块 · 模块一「任务」：细进度线三态 + 步骤计数（spec §1 模块一）。
// 状态点替代色块 badge：进行中蓝点呼吸 / 等你确认黄点 / 已完成绿点 / 异常红点；
// 步骤计数只在有 TODO 时出现，完成态显示实际完成数，异常态出人话结局。

import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildOverviewRunHeaderModel,
  deriveRunOverviewTone,
} from '../../../src/renderer/utils/overviewRunHeader';
import type { RunUiState, RunUiStatus } from '../../../src/renderer/types/runWorkbench';
import { buildRunUiState } from '../../../src/renderer/utils/runWorkbenchProjection';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { Message } from '../../../src/shared/contract';
import { getHeldBackgroundShellCopy } from '../../../src/shared/i18n/heldBackgroundShell';

const runModel = vi.hoisted(() => ({ current: null as unknown, language: 'zh' }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ language: runModel.language, t: runModel.language === 'zh' ? zh : en }) };
});
vi.mock('../../../src/renderer/hooks/useRunWorkbenchModel', () => ({
  useRunWorkbenchModel: () => runModel.current,
}));

import { OverviewRunHeader } from '../../../src/renderer/components/TaskPanel/OverviewRunHeader';
import { TaskDashboardSummary } from '../../../src/renderer/components/TaskPanel/RunWorkbenchCards';
import { useRunControlStore } from '../../../src/renderer/stores/runControlStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

const START = 1_700_000_000_000;

function run(overrides: Partial<RunUiState> & { status: RunUiStatus }): RunUiState {
  return {
    identity: {
      sessionId: 'session-a',
      turnId: 'turn-1',
      runId: 'run-1',
      streamRunId: null,
      status: overrides.status,
    },
    phase: '调用工具',
    ...overrides,
  } as RunUiState;
}

function setRun(state: RunUiState, tasks: unknown[] = []): void {
  runModel.current = {
    run: state,
    loopDecisions: [],
    tools: [],
    tasks,
    subagents: [],
    memoryActivities: [],
    outputs: [],
  };
}

function sessionTask(steps: Array<{ title: string; status: string }>) {
  return [{
    id: 'session:todos',
    scope: 'session',
    title: '写周报',
    status: 'in_progress',
    steps,
    ownerRunId: null,
    sourceThreadId: 'session-a',
  }];
}

afterEach(() => {
  cleanup();
  runModel.language = 'zh';
});

it.each([
  ['zh', 0, '已完成 0/3 步'],
  ['zh', 1, '已完成 1/3 步'],
  ['zh', 3, '已完成 · 共 3 步'],
  ['en', 0, '0/3 steps done'],
  ['en', 1, '1/3 steps done'],
  ['en', 3, 'Done · 3 steps'],
] as const)('shows actual completed steps in %s at %i/3', (language, done, label) => {
  runModel.language = language;
  setRun(run({ status: 'completed' }), sessionTask(['A', 'B', 'C'].map((title, i) => ({
    title, status: i < done ? 'completed' : 'pending',
  }))));
  render(<OverviewRunHeader />);
  expect(screen.getByTestId('overview-run-header-steps').textContent).toBe(label);
});

it('shows browser takeover copy, switches to running on Continue and still reports a failure', () => {
  setRun(run({ status: 'completed', delegatedTerminal: 'waiting-user-action' }));
  const component = render(<OverviewRunHeader />);
  expect(screen.getByTestId('overview-run-header').getAttribute('data-tone')).toBe('waiting');
  expect(screen.getByText('等待你操作 · 浏览器已交给你，完成后点「继续」')).toBeTruthy();
  setRun(run({ status: 'running', phase: '进行中' }));
  component.rerender(<OverviewRunHeader />);
  expect(screen.getByTestId('overview-run-header').getAttribute('data-tone')).toBe('live');
  expect(screen.queryByText('等待你操作 · 浏览器已交给你，完成后点「继续」')).toBeNull();
  setRun(run({ status: 'completed', delegatedTerminal: 'failed-unknown' }));
  component.rerender(<OverviewRunHeader />);
  expect(screen.getByText('执行失败 · 执行过程中发生错误')).toBeTruthy();
});

describe('deriveRunOverviewTone', () => {
  it('进行中系 → live；waiting_approval 单列 waiting；completed → done；cancelled → cancelled；blocked → error', () => {
    expect(deriveRunOverviewTone('planning')).toBe('live');
    expect(deriveRunOverviewTone('running')).toBe('live');
    expect(deriveRunOverviewTone('using_tools')).toBe('live');
    expect(deriveRunOverviewTone('verifying')).toBe('live');
    expect(deriveRunOverviewTone('waiting_approval')).toBe('waiting');
    expect(deriveRunOverviewTone('completed')).toBe('done');
    expect(deriveRunOverviewTone('blocked')).toBe('error');
    expect(deriveRunOverviewTone('cancelled')).toBe('cancelled');
  });
});

describe('buildOverviewRunHeaderModel 步骤计数与结局', () => {
  it('会话标题是主名，本轮用户指令降为副标题', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', title: '第二轮任务' }),
      sessionTitle: '第一轮会话标题',
      now: START,
    });

    expect(model?.title).toBe('第一轮会话标题');
    expect(model?.subtitle).toBe('第二轮任务');
  });

  it('会话标题为空 → 回落本轮指令作主名，无副标题；指令也空则回落 phase', () => {
    const withRun = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', title: '第二轮任务' }),
      sessionTitle: '  ',
      now: START,
    });
    expect(withRun).toMatchObject({ title: '第二轮任务', subtitle: null });

    const phaseOnly = buildOverviewRunHeaderModel({ run: run({ status: 'completed' }), sessionTitle: null, now: START });
    expect(phaseOnly).toMatchObject({ title: '调用工具', subtitle: null });
  });

  it('指令与会话标题相同时不重复出副标题', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', title: '写周报' }),
      sessionTitle: '写周报',
      now: START,
    });
    expect(model).toMatchObject({ title: '写周报', subtitle: null });
  });

  it('定时会话标题分支不变：仍是本地化的 [定时] 名，指令作副标题', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', title: '执行巡检' }),
      sessionTitle: '[Schedule] 日报',
      language: 'zh',
      now: START,
    });
    expect(model?.title).toBe('[定时] 日报');
    expect(model?.subtitle).toBe('执行巡检');
  });

  it('进行中且有 TODO：steps = 当前步/总步（当前步 = 已完成 + 1）', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'using_tools', startedAt: START }),
      sessionTitle: '写周报',
      now: START + 1_000,
      todoProgress: { completed: 1, total: 5 },
    });

    expect(model).toMatchObject({ tone: 'live', steps: { current: 2, total: 5 } });
  });

  it('无 TODO 时不出现步骤段', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'running', startedAt: START }),
      sessionTitle: '写周报',
      now: START,
      todoProgress: { completed: 0, total: 0 },
    });

    expect(model?.steps).toBeNull();
  });

  it('完成态：steps 定格总步数，当前动作句消失', () => {
    const model = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', phase: '已完成', startedAt: START, endedAt: START + 5_000 }),
      sessionTitle: '写周报',
      now: START + 9_000,
      todoProgress: { completed: 5, total: 5 },
    });

    expect(model).toMatchObject({ tone: 'done', steps: { current: 5, total: 5 }, phase: null });
  });

  it('异常态：outcome 人话结局，不暴露内部状态名', () => {
    const cancelled = buildOverviewRunHeaderModel({
      run: run({ status: 'cancelled', startedAt: START, endedAt: START + 2_000 }),
      sessionTitle: '写周报',
      now: START + 3_000,
    });
    const blocked = buildOverviewRunHeaderModel({
      run: run({ status: 'blocked', startedAt: START, endedAt: START + 2_000 }),
      sessionTitle: '写周报',
      now: START + 3_000,
    });

    expect(cancelled).toMatchObject({ tone: 'cancelled', terminal: 'cancelled-by-user', phase: null });
    expect(blocked).toMatchObject({ tone: 'error', terminal: 'failed-unknown', phase: null });
  });

  it('终态词跟生效状态走：后台子代理仍在跑/主请求失败时，不并出「已完成」终态词（与 #3225 合并缝）', () => {
    // run 本身 completed，但后台子代理仍在跑 → 生效状态 running，终态词必须为 null
    const withLiveChild = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', startedAt: START, endedAt: START + 5_000 }),
      primaryFailed: true,
      backgroundChildren: 1,
      now: START + 6_000,
    });
    expect(withLiveChild).toMatchObject({ tone: 'live', status: 'running', terminal: null });

    // 子代理结束后主请求失败 → 生效状态 blocked，终态词是失败词而不是「已完成」
    const childEnded = buildOverviewRunHeaderModel({
      run: run({ status: 'completed', startedAt: START, endedAt: START + 5_000 }),
      primaryFailed: true,
      backgroundChildren: 0,
      now: START + 9_000,
    });
    expect(childEnded).toMatchObject({ tone: 'error', status: 'blocked', terminal: 'failed-unknown' });
  });
});

describe('OverviewRunHeader 细进度线', () => {
  beforeEach(() => {
    useRunControlStore.setState({ actions: null });
    useSessionStore.setState({ currentSessionId: 'session-a', sessions: [
      { id: 'session-a', title: '写周报' },
    ] as never });
  });

  it('主名与侧栏同为会话标题，副标题显示本轮指令', () => {
    setRun(run({ status: 'running', startedAt: START, title: '帮我看看服务合同.pdf' }));
    render(<OverviewRunHeader />);

    expect(screen.getByTestId('overview-run-header-title').textContent).toBe('写周报');
    expect(screen.getByTestId('overview-run-header-subtitle').textContent).toBe('帮我看看服务合同.pdf');
  });

  it('不再是带边框的卡片容器', () => {
    setRun(run({ status: 'running', startedAt: START }));
    render(<OverviewRunHeader />);

    const header = screen.getByTestId('overview-run-header');
    expect(header.className).not.toContain('border');
  });

  it('状态点替代状态 badge：live 蓝点，waiting_approval 黄点，done 绿点，error 红点', () => {
    const cases: Array<[RunUiStatus, string]> = [
      ['running', 'live'],
      ['waiting_approval', 'waiting'],
      ['completed', 'done'],
      ['blocked', 'error'],
    ];
    for (const [status, tone] of cases) {
      cleanup();
      setRun(run({ status, startedAt: START, endedAt: START + 1_000 }));
      render(<OverviewRunHeader />);
      expect(screen.getByTestId('overview-run-header-dot').getAttribute('data-tone')).toBe(tone);
      // 旧色块 badge 不再出现
      expect(screen.queryByTestId('overview-run-header-status')).toBeNull();
    }
  });

  it('进行中显示「第 N 步 / 共 M 步」，无 TODO 不显示步骤段', () => {
    setRun(
      run({ status: 'using_tools', startedAt: START }),
      sessionTask([
        { title: '收集资料', status: 'completed' },
        { title: '整理成文', status: 'in_progress' },
        { title: '校对导出', status: 'pending' },
      ]),
    );
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('第 2 步 / 共 3 步');

    cleanup();
    setRun(run({ status: 'using_tools', startedAt: START }));
    render(<OverviewRunHeader />);
    expect(screen.queryByTestId('overview-run-header-steps')).toBeNull();
  });

  it('waiting_approval 当前动作句显示「等你确认」', () => {
    setRun(run({ status: 'waiting_approval', startedAt: START }));
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('等你确认');
  });

  it('完成态不显示当前动作句', () => {
    setRun(run({ status: 'completed', phase: '已完成', startedAt: START, endedAt: START + 5_000 }));
    render(<OverviewRunHeader />);
    expect(screen.queryByTestId('overview-run-header-phase')).toBeNull();
  });

  it('shows the linked incomplete cron verdict even for an error session', () => {
    const { sessions } = useSessionStore.getState();
    const { executionsByJobId } = useCronStore.getState();
    try {
      useSessionStore.setState({
        sessions: [{ id: 'session-a', status: 'error', sourceRunId: 'execution-a', origin: { kind: 'cron', id: 'job-a' } }] as never,
      });
      useCronStore.setState({ executionsByJobId: { 'job-a': [{
        id: 'execution-a', jobId: 'job-a', sessionId: 'session-a', status: 'incomplete',
        error: 'cron_not_done', scheduledAt: START, retryAttempt: 0,
      }] } });
      setRun(run({ status: 'completed' }), sessionTask([{ title: '整理成文', status: 'completed' }]));
      render(<OverviewRunHeader />);
      expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('未完成');
      expect(screen.getByTestId('overview-run-header-dot').getAttribute('aria-label')).toContain('未完成');
    } finally {
      cleanup();
      useCronStore.setState({ executionsByJobId });
      useSessionStore.setState({ sessions });
    }
  });

  it('updates the completed-looking steps when the current cron execution reports failure', () => {
    const { sessions } = useSessionStore.getState();
    const { executionsByJobId } = useCronStore.getState();
    useSessionStore.setState({
      sessions: [{ id: 'session-a', status: 'idle', sourceRunId: 'execution-a', origin: { kind: 'cron', id: 'job-a' } }] as never,
    });
    useCronStore.setState({ executionsByJobId: {} });
    const loadExecutions = vi.spyOn(useCronStore.getState(), 'loadExecutions').mockResolvedValue(undefined);
    setRun(run({ status: 'completed' }), sessionTask([{ title: '整理成文', status: 'completed' }]));
    render(<OverviewRunHeader />);
    try {
      expect(loadExecutions).toHaveBeenCalledExactlyOnceWith('job-a');
      expect(screen.getByTestId('overview-run-header-steps').textContent).toContain('已完成');
      const failed = { id: 'execution-other', jobId: 'job-a', sessionId: 'session-other', status: 'failed', scheduledAt: START, retryAttempt: 0 } as const;
      act(() => useCronStore.setState({ executionsByJobId: { 'job-a': [failed] } }));
      expect(screen.getByTestId('overview-run-header-steps').textContent).toContain('已完成');
      act(() => useCronStore.setState({
        executionsByJobId: { 'job-a': [failed, { ...failed, id: 'execution-a', sessionId: 'session-a' }] },
      }));
      expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('blocked');
      expect(screen.getByTestId('overview-run-header').textContent).not.toContain('已完成');
      expect(screen.getByTestId('overview-run-header-dot').getAttribute('data-tone')).toBe('error');
    } finally {
      cleanup();
      loadExecutions.mockRestore();
      useCronStore.setState({ executionsByJobId });
      useSessionStore.setState({ sessions });
    }
  });

  it('工具阶段旧式 step「执行 calendar」渲染成人话，不外露工具 id', () => {
    const live = buildRunUiState({
      projection: { sessionId: 'session-a', turns: [], activeTurnIndex: -1 },
      sessionId: 'session-a',
      language: 'zh',
      taskProgress: { turnId: 'turn-1', phase: 'tool_running', step: '执行 calendar', tool: 'calendar' },
    });
    // 空 projection 没有 turnId，头部不渲染；phase 仍是真实 builder 产出，只补身份。
    setRun({ ...live, identity: { ...live.identity, turnId: 'turn-1', runId: 'run-1' }, startedAt: START });
    render(<OverviewRunHeader />);
    const header = screen.getByTestId('overview-run-header');
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('正在查看日历');
    expect(header.textContent).not.toMatch(/calendar|tool_running/);
  });

  it('取消态使用中性灰点与中性文案，不再标红，也不出现 error/blocked 字样', () => {
    setRun(run({ status: 'cancelled', startedAt: START, endedAt: START + 2_000 }));
    render(<OverviewRunHeader />);
    const dot = screen.getByTestId('overview-run-header-dot');
    const phase = screen.getByTestId('overview-run-header-phase');
    expect(dot.getAttribute('data-tone')).toBe('cancelled');
    expect(dot.className).toContain('bg-mark-neutral');
    expect(dot.className).not.toContain('bg-mark-danger');
    expect(phase.className).toContain('text-zinc-400');
    expect(phase.className).not.toContain('text-badge-danger');
    expect(phase.textContent).toBe('已取消 · 任务已停止');
    expect(screen.getByTestId('overview-run-header').textContent).not.toMatch(/cancelled|blocked|error|你停止了/i);
  });
  it('停止后：徽章步骤后缀、第二行中性灰字同属「已取消」，不再并出「已完成」', () => {
    setRun(
      run({ status: 'cancelled', startedAt: START, endedAt: START + 2_000 }),
      sessionTask([
        { title: '收集资料', status: 'completed' },
        { title: '整理成文', status: 'in_progress' },
      ]),
    );
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('cancelled');
    expect(screen.getByTestId('overview-run-header').getAttribute('data-tone')).toBe('cancelled');
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('已取消');
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('已取消 · 任务已停止');
    expect(screen.getByTestId('overview-run-header').textContent).not.toContain('已完成');
  });

  it('唯一一步失败：不显示「已完成」，徽章与第二行都是失败词', () => {
    setRun(
      run({ status: 'completed', startedAt: START, endedAt: START + 2_000, toolStepOutcome: { failed: 1, total: 1 } }),
      sessionTask([{ title: '复制文件', status: 'completed' }]),
    );
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('执行失败');
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('执行失败 · 工具没有完成这一步');
    expect(screen.getByTestId('overview-run-header').textContent).not.toContain('已完成');
  });

  it('部分步骤失败：显示「已完成，有提醒」而不是干净的已完成', () => {
    setRun(
      run({ status: 'completed', startedAt: START, endedAt: START + 2_000, toolStepOutcome: { failed: 1, total: 3 } }),
      sessionTask([{ title: '整理', status: 'completed' }]),
    );
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('已完成，有提醒');
  });

  it('批准后继续跑完且无失败步骤：仍是干净的「已完成 · 共 N 步」', () => {
    setRun(
      run({ status: 'completed', startedAt: START, endedAt: START + 2_000, toolStepOutcome: { failed: 0, total: 2 } }),
      sessionTask([{ title: '整理', status: 'completed' }]),
    );
    render(<OverviewRunHeader />);
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('已完成 · 共 1 步');
  });

  it('本轮交给后台的删除没成功：表头与后台行都是「未完成」+ 同一原因，任何地方都没有「已完成」', async () => {
    const { buildLedgerTaskRecords } = await vi.importActual<typeof import('../../../src/renderer/hooks/useRunWorkbenchModel')>(
      '../../../src/renderer/hooks/useRunWorkbenchModel',
    );
    const ledgerTask: Task = {
      id: 'session-work-1', kind: 'session_command_task', source: 'session_command_center', sessionId: 'session-a',
      toolCallId: 'call_1', runId: 'session-work-1', title: '删除旧报告草稿', status: 'failed', summary: '删除没有成功，文件还在',
      failure: { message: '删除没有成功，文件还在', reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
      createdAt: START, updatedAt: START + 22_000, events: [], outputRefs: [],
    };
    const state = buildRunUiState({
      projection: { sessionId: 'session-a', activeTurnIndex: -1, turns: [{
        turnId: 'turn-1', turnNumber: 1, status: 'completed', startTime: START, endTime: START + 22_000,
        nodes: [
          { id: 'u-1', type: 'user', content: '帮我在后台删掉这个没用的旧文件，删完告诉我结果', timestamp: START },
          { id: 'n-1', type: 'tool_call', content: '', timestamp: START + 1_000, toolCall: {
            id: 'call_1', name: 'delegate_task', args: { title: '删除旧报告草稿', prompt: '删除 old-report-draft.txt' }, success: true, result: '已交给后台任务',
          } },
        ],
      }] },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
      backgroundTasks: [ledgerTask],
    });
    const tasks = buildLedgerTaskRecords([ledgerTask], 'session-a', 'zh');
    setRun(state, tasks);
    render(<><OverviewRunHeader /><TaskDashboardSummary tasks={tasks} run={state} /></>);

    const header = screen.getByTestId('overview-run-header');
    expect(header.textContent).toContain('未完成');
    expect(header.textContent).toContain('删除没有成功，文件还在');
    expect(header.textContent).not.toContain('已完成');
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('未完成');
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('未完成 · 删除没有成功，文件还在');
    expect(screen.getByTestId('overview-run-header-dot').getAttribute('data-tone')).toBe('error');
    expect(screen.getByTestId('task-record-status').textContent).toBe('未完成');
    expect(screen.getByTestId('task-record-row').textContent).toContain('删除没有成功，文件还在');
    expect(document.body.textContent).not.toContain('已完成');
  });

  describe.each(['zh', 'en'] as const)('a helper whose background command was stopped by the time limit (%s)', (language) => {
    const words = {
      zh: { limit: '执行失败 · 已达到运行时限，已停止', unknown: '执行失败 · 执行过程中发生错误', next: '下一步', reason: '命令已达到运行时限（30 分钟）' },
      en: { limit: 'Execution failed · Stopped at the time limit', unknown: 'Execution failed · An error occurred during the run', next: 'Next step', reason: 'The command stopped at the time limit (30 minutes)' },
    }[language];
    const helper = (index: number, overrides: Partial<Task> = {}): Task => ({
      id: `session-work-${index}`, kind: 'session_command_task', source: 'session_command_center', sessionId: 'session-a',
      toolCallId: `call_${index}`, runId: `session-work-${index}`, title: `Backup ${index}`, status: 'failed',
      createdAt: START, updatedAt: START + 22_000, events: [], outputRefs: [],
      failure: { message: getHeldBackgroundShellCopy(language).timeout(30) }, metadata: { commandTimedOut: true }, ...overrides,
    });
    const ownFailure = { failure: { message: 'rsync: disk full' }, metadata: {} };

    // The host marks the session as failed after such a stop, in the live task state and in the stored session.
    let sessionStatus: 'idle' | 'error' = 'idle';
    let storedStatus: 'completed' | 'error' = 'completed';
    let messages: Message[] = [];
    let skippedStep = false;
    let handedOver = false;
    beforeEach(() => {
      handedOver = false;
      sessionStatus = 'idle';
      storedStatus = 'completed';
      messages = [];
      skippedStep = false;
    });
    afterEach(() => useSessionStore.setState({ currentSessionId: null, sessions: [], messages: [] }));

    async function show(...helpers: Task[]) {
      useSessionStore.setState({
        currentSessionId: 'session-a', messages,
        sessions: [{ id: 'session-a', title: 'Weekly backup', status: storedStatus } as never],
      });
      const { buildLedgerTaskRecords } = await vi.importActual<typeof import('../../../src/renderer/hooks/useRunWorkbenchModel')>(
        '../../../src/renderer/hooks/useRunWorkbenchModel',
      );
      runModel.language = language;
      const state = buildRunUiState({
        projection: { sessionId: 'session-a', activeTurnIndex: -1, turns: [{
          turnId: 'turn-1', turnNumber: 1, status: 'completed', startTime: START, endTime: START + 22_000,
          nodes: [
            { id: 'u-1', type: 'user', content: 'Back up the project files', timestamp: START },
            ...helpers.map((task, index) => ({ id: `n-${index}`, type: 'tool_call' as const, content: '', timestamp: START + 1_000 + index, toolCall: handedOver ? {
              // The host stopped Neo's own command and gave the work to a helper. That step never starts, so the live page keeps its streaming mark.
              id: `own_${index}`, name: 'Bash', args: { command: './backup.sh' }, success: false, result: 'HANDED_OFF_TO_BACKGROUND', _streaming: true,
              metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: task.toolCallId },
            } : {
              id: task.toolCallId!, name: 'delegate_task', args: { title: task.title, prompt: 'Run ./backup.sh' }, success: true, result: 'Handed over',
            } })),
            // The host skips a look at the files while Neo reports. The page keeps such a step as unfinished.
            ...(skippedStep ? [{ id: 'n-skipped', type: 'tool_call' as const, content: '', timestamp: START + 21_000, toolCall: {
              id: 'call_look', name: 'Bash', args: { command: 'ls backup' }, success: false, result: 'Not run', _streaming: true,
            } }] : []),
          ],
        }] },
        sessionId: 'session-a', sessionStatus, language, backgroundTasks: helpers,
      });
      const tasks = buildLedgerTaskRecords(helpers, 'session-a', language);
      setRun(state, tasks);
      render(<><OverviewRunHeader /><TaskDashboardSummary tasks={tasks} run={state} /></>);
      return screen.queryByTestId('overview-run-header-phase')?.textContent;
    }

    it('gives the time limit in the header and on the row, with no next step meant for unknown errors', async () => {
      expect(await show(helper(1))).toBe(words.limit);
      expect(screen.getByTestId('overview-run-header-dot').getAttribute('data-tone')).toBe('error');
      const row = screen.getByTestId('task-record-row').textContent;
      expect(row).toContain(words.reason);
      expect(row).not.toContain(words.next);
    });

    it('keeps the general words and the next step when the helper failed for another reason', async () => {
      expect(await show(helper(1, ownFailure))).toBe(words.unknown);
      expect(screen.getByTestId('task-record-row').textContent).toContain(words.next);
    });

    it('does not blame the time limit when another helper of the same request failed by itself', async () => {
      expect(await show(helper(1), helper(2, ownFailure))).toBe(words.unknown);
    });

    it('gives the time limit when the other helper of the same request finished', async () => {
      expect(await show(helper(1), helper(2, { status: 'completed', failure: undefined, metadata: {} }))).toBe(words.limit);
    });

    describe('when the host moved the step to the background, before any reload', () => {
      beforeEach(() => { handedOver = true; });

      it.each(['completed', 'error'] as const)('gives the time limit (session %s)', async (status) => {
        storedStatus = status;
        sessionStatus = status === 'error' ? 'error' : 'idle';
        expect(await show(helper(1))).toBe(words.limit);
        expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('blocked');
      });

      it('keeps the general words when the helper failed for another reason', async () => {
        expect(await show(helper(1, ownFailure))).toBe(words.unknown);
      });

      it('stays live, with no outcome, while the helper works', async () => {
        await show(helper(1, { status: 'running', failure: undefined, metadata: {} }));
        expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('running');
        expect(screen.getByTestId('overview-run-header').textContent).not.toContain(words.limit);
      });
    });

    describe('once the host has marked the session as failed', () => {
      beforeEach(() => { sessionStatus = storedStatus = 'error'; });

      it('still gives the time limit, with the tone of a failure', async () => {
        expect(await show(helper(1))).toBe(words.limit);
        expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('blocked');
        expect(screen.getByTestId('overview-run-header-dot').getAttribute('data-tone')).toBe('error');
      });

      it.each(['idle', 'error'] as const)('still gives it when Neo skipped a step while reporting (live state %s)', async (live) => {
        sessionStatus = live;
        skippedStep = true;
        expect(await show(helper(1))).toBe(words.limit);
        expect(screen.getByTestId('overview-run-header').getAttribute('data-run-status')).toBe('blocked');
      });

      it('gives it before the stored session has caught up with the live state', async () => {
        storedStatus = 'completed';
        expect(await show(helper(1))).toBe(words.limit);
      });

      it('keeps the general words when the helper failed for another reason', async () => {
        expect(await show(helper(1, ownFailure))).toBe(words.unknown);
      });

      it('keeps the general words when the helper finished and the session failed by itself', async () => {
        expect(await show(helper(1, { status: 'completed', failure: undefined, metadata: {} }))).toBe(words.unknown);
      });

      it('keeps the general words when the request itself failed', async () => {
        messages = [
          { id: 'u-1', role: 'user', content: 'Back up the project files', timestamp: START },
          { id: 'a-1', role: 'assistant', content: 'The request failed', timestamp: START + 1, metadata: { agentError: { category: 'generic', rawMessage: 'offline', timestamp: START + 1 } } },
        ];
        expect(await show(helper(1))).toBe(words.unknown);
      });
    });
  });

  // N-FIX-TASKLIST-BLOCKED-STEP-SHOWS-COMPLETED
  it.each([
    ['Write failure', 'Write', { file_path: '/nonexistent/archive/report.docx' }],
    ['Read failure', 'Read', { file_path: 'missing-report.docx' }],
  ] as const)('1-step blocked task list with %s renders red error dot and failed-tool copy (never completed with warnings)', (_label, failedTool, failedArgs) => {
    const state = buildRunUiState({
      projection: {
        sessionId: 'session-a',
        activeTurnIndex: -1,
        turns: [{
          turnId: 'turn-blocked',
          turnNumber: 1,
          status: 'completed',
          startTime: START,
          endTime: START + 3_000,
          nodes: [
            { id: 'u-1', type: 'user', content: '归档 report.docx', timestamp: START },
            { id: 'n-1', type: 'tool_call', content: '', timestamp: START + 500, toolCall: { id: 'c1', name: 'task_create', args: { subject: '归档 report.docx' }, success: true, result: 'Task #1 created' } },
            { id: 'n-2', type: 'tool_call', content: '', timestamp: START + 1_500, toolCall: { id: 'c2', name: failedTool, args: failedArgs, success: false, result: 'ENOENT' } },
            { id: 'n-3', type: 'tool_call', content: '', timestamp: START + 2_500, toolCall: { id: 'c3', name: 'task_update', args: { taskId: '1', status: 'blocked' }, success: true, result: 'Task #1 updated' } },
          ],
        }],
      },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
    });

    expect(state.toolStepOutcome).toEqual({ failed: 1, total: 1 });
    const headerModel = buildOverviewRunHeaderModel({
      run: state,
      now: START + 3_000,
      todoProgress: { completed: 0, total: 1 },
    });
    expect(headerModel?.terminal).toBe('failed-tool');
    expect(headerModel?.tone).toBe('error');

    setRun(state, sessionTask([{ title: '归档 report.docx', status: 'blocked' }]));
    render(<OverviewRunHeader />);
    const dot = screen.getByTestId('overview-run-header-dot');
    expect(dot.getAttribute('data-tone')).toBe('error');
    expect(dot.className).toContain('bg-mark-danger');
    expect(dot.className).not.toContain('bg-mark-success');
    expect(screen.getByTestId('overview-run-header-steps').textContent).toBe('执行失败');
    expect(screen.getByTestId('overview-run-header-phase').textContent).toBe('执行失败 · 工具没有完成这一步');
    expect(screen.getByTestId('overview-run-header').textContent).not.toContain('已完成');
  });

  it('clean checklist-only session still resolves to completed with green done dot, while space_create counts as a real step', () => {
    const checklistOnly = buildRunUiState({
      projection: {
        sessionId: 'session-a',
        activeTurnIndex: -1,
        turns: [{
          turnId: 'turn-plan-only',
          turnNumber: 1,
          status: 'completed',
          startTime: START,
          endTime: START + 1_000,
          nodes: [
            { id: 'u-1', type: 'user', content: '列一下任务清单', timestamp: START },
            { id: 'n-1', type: 'tool_call', content: '', timestamp: START + 200, toolCall: { id: 'c1', name: 'task_create', args: { subject: '步骤一' }, success: true, result: 'ok' } },
            { id: 'n-2', type: 'tool_call', content: '', timestamp: START + 600, toolCall: { id: 'c2', name: 'task_update', args: { taskId: '1', status: 'completed' }, success: true, result: 'ok' } },
          ],
        }],
      },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
    });
    expect(checklistOnly.toolStepOutcome).toBeUndefined();
    const cleanModel = buildOverviewRunHeaderModel({
      run: checklistOnly,
      now: START + 1_000,
      todoProgress: { completed: 1, total: 1 },
    });
    expect(cleanModel?.terminal).toBe('completed');
    expect(cleanModel?.tone).toBe('done');

    const withSpaceCreate = buildRunUiState({
      projection: {
        sessionId: 'session-a',
        activeTurnIndex: -1,
        turns: [{
          turnId: 'turn-space',
          turnNumber: 1,
          status: 'completed',
          startTime: START,
          endTime: START + 1_000,
          nodes: [
            { id: 'u-1', type: 'user', content: '建空间并归档', timestamp: START },
            { id: 'n-1', type: 'tool_call', content: '', timestamp: START + 200, toolCall: { id: 'c1', name: 'space_create', args: { name: 'Archive' }, success: true, result: 'ok' } },
            { id: 'n-2', type: 'tool_call', content: '', timestamp: START + 600, toolCall: { id: 'c2', name: 'Write', args: { file_path: '/nonexistent/a.txt' }, success: false, result: 'ENOENT' } },
          ],
        }],
      },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
    });
    expect(withSpaceCreate.toolStepOutcome).toEqual({ failed: 1, total: 2 });
    const spaceModel = buildOverviewRunHeaderModel({ run: withSpaceCreate, now: START + 1_000 });
    expect(spaceModel?.terminal).toBe('completed-with-warnings');
    expect(spaceModel?.tone).toBe('done');
  });

  it('excludes all write-level planning meta-tools from buildRunUiState toolStepOutcome denominator', () => {
    const planningTools = [
      'task_create', 'task_update', 'TaskManager', 'enter_plan_mode', 'exit_plan_mode',
      'plan_update', 'Plan', 'PlanMode', 'findings_write', 'sleep_until', 'wake_on', 'wake_on_event',
    ];
    const state = buildRunUiState({
      projection: {
        sessionId: 'session-a',
        activeTurnIndex: -1,
        turns: [{
          turnId: 'turn-all-planning',
          turnNumber: 1,
          status: 'completed',
          startTime: START,
          endTime: START + 2_000,
          nodes: [
            { id: 'u-1', type: 'user', content: '执行任务', timestamp: START },
            ...planningTools.map((name, index) => ({
              id: `p-${index}`,
              type: 'tool_call' as const,
              content: '',
              timestamp: START + index * 50,
              toolCall: { id: `pc-${index}`, name, args: {}, success: true, result: 'ok' },
            })),
            { id: 'w-fail', type: 'tool_call', content: '', timestamp: START + 1_500, toolCall: { id: 'wf-1', name: 'Write', args: { file_path: '/nonexistent/x.md' }, success: false, result: 'ENOENT' } },
          ],
        }],
      },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
    });

    expect(state.toolStepOutcome).toEqual({ failed: 1, total: 1 });
  });

  it('failed checklist-only edit turn still resolves to failed-tool with error tone (not completed)', () => {
    const failedChecklistOnly = buildRunUiState({
      projection: {
        sessionId: 'session-a',
        activeTurnIndex: -1,
        turns: [{
          turnId: 'turn-plan-fail',
          turnNumber: 1,
          status: 'completed',
          startTime: START,
          endTime: START + 1_000,
          nodes: [
            { id: 'u-1', type: 'user', content: '把任务 #999 改成已完成', timestamp: START },
            { id: 'n-1', type: 'tool_call', content: '', timestamp: START + 300, toolCall: { id: 'c1', name: 'task_update', args: { taskId: '999', status: 'completed' }, success: false, result: 'Task #999 not found' } },
          ],
        }],
      },
      sessionId: 'session-a',
      sessionStatus: 'idle',
      language: 'zh',
    });

    expect(failedChecklistOnly.toolStepOutcome).toEqual({ failed: 1, total: 1 });
    const model = buildOverviewRunHeaderModel({ run: failedChecklistOnly, now: START + 1_000 });
    expect(model?.terminal).toBe('failed-tool');
    expect(model?.tone).toBe('error');
  });
});
