// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import { ProjectSourceTrustError } from '../../../src/host/services/project/projectSourceTrustError';
import { cronFailureSourceText } from '../../../src/shared/utils/cronFailureClassification';

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
  },
}));

import { CronJobList } from '../../../src/renderer/components/features/cron/CronJobList';
import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { MEMORY_CONSOLIDATION } from '../../../src/shared/constants/memory';

function makeJob(overrides: Partial<CronJobDefinition>): CronJobDefinition {
  return {
    id: 'job-1',
    runsOn: 'local',
    name: '英语单词',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '30 8 * * *' },
    action: { type: 'agent', agentType: 'default', prompt: '每天推荐 5 个英语单词' },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  useCronStore.setState({
    jobs: [],
    stats: null,
    latestExecutions: {},
    executionsByJobId: {},
    selectedJobId: null,
    filterMode: 'all',
    locationFilter: 'all',
    searchQuery: '',
    isLoading: false,
    isEditorOpen: false,
    editingJobId: null,
    copyingJobId: null,
    error: null,
  });
});

afterEach(() => {
  cleanup();
});

describe('CronJobList 人话副标题 + 触发源 chip', () => {
  it('replaces the enabled badge with a warning when Mail access is lost', () => {
    const job = makeJob({
      scheduleType: 'event',
      schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: 'iCloud', eventName: 'message' },
      mailSourceIssue: 'not-authorized',
    });
    useCronStore.setState({ jobs: [job] });
    render(<CronJobList />);
    const badge = screen.getByText('邮件授权已失效');
    expect(badge.className).toContain('text-badge-warning');
    expect(badge.closest('button')).not.toBeNull();
    expect(screen.queryByText('启用')).toBeNull();
    expect(screen.queryByRole('button', { name: '打开系统设置' })).toBeNull();
    act(() => useCronStore.setState({ jobs: [{ ...job, mailSourceIssue: undefined }] }));
    expect(screen.getByText('启用')).toBeTruthy();
  });

  it.each([
    ['zh', 'authorization-pending', '等你允许读取邮件'],
    ['en', 'authorization-pending', 'Waiting for Mail access'],
    ['en', 'not-authorized', 'Mail access lost'],
  ] as const)('shows the %s warning badge for %s', (language, mailSourceIssue, label) => {
    const initialLanguage = useAppStore.getState().language;
    useAppStore.setState({ language });
    try {
      useCronStore.setState({ jobs: [makeJob({
        scheduleType: 'event',
        schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: 'iCloud', eventName: 'message' },
        mailSourceIssue,
      })] });
      render(<CronJobList />);
      expect(screen.getByText(label).className).toContain('text-badge-warning');
      expect(screen.queryByRole('button', { name: /^(Allow reading Mail|允许读取邮件|Open System Settings|打开系统设置)$/ })).toBeNull();
    } finally {
      act(() => useAppStore.setState({ language: initialLanguage }));
    }
  });

  it('cron 表达式副标题翻成「每天 08:30」，chip 显示定时', () => {
    useCronStore.setState({ jobs: [makeJob({})] });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('每天 08:30');
    expect(screen.getByTestId('cron-job-trigger-kind').textContent).toBe('定时');
  });

  it('工作日形态：0 15 * * 1-5 → 工作日 15:00', () => {
    useCronStore.setState({
      jobs: [makeJob({ schedule: { type: 'cron', expression: '0 15 * * 1-5' } })],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('工作日 15:00');
  });

  it('覆盖不了的 cron 形态回退「自定义时间 · 原表达式」', () => {
    useCronStore.setState({
      jobs: [makeJob({ schedule: { type: 'cron', expression: '0 9 * * 1,3,5' } })],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('自定义时间 · 0 9 * * 1,3,5');
  });

  it('任务时区不同于本机时，计划与下次运行都按任务时区并标出时区名', () => {
    const initialTz = process.env.TZ;
    const initialLanguage = useAppStore.getState().language;
    process.env.TZ = 'America/Los_Angeles';
    useAppStore.setState({ language: 'zh' });
    try {
      useCronStore.setState({
        jobs: [makeJob({
          name: '每日前瞻',
          schedule: { type: 'cron', expression: '0 15 * * 1-5', timezone: 'Asia/Shanghai' },
          nextRunAt: Date.parse('2026-11-09T07:00:00Z'),
        })],
      });
      render(<CronJobList />);
      expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('工作日 15:00（中国标准时间）');
      expect(screen.getByTestId('cron-job-next-run').textContent).toContain('下次 2026/11/09 15:00（中国标准时间）');
    } finally {
      if (initialTz === undefined) delete process.env.TZ;
      else process.env.TZ = initialTz;
      useAppStore.setState({ language: initialLanguage });
    }
  });

  it('同区、空区和无效区都不追加时区后缀，并在无效区回退本机时间', () => {
    const initialTz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const nextRunAt = Date.parse('2026-11-09T07:00:00Z');
      const { rerender } = render(<CronJobList />);
      const renderJob = (timezone: string | undefined) => {
        useCronStore.setState({
          jobs: [makeJob({
            schedule: { type: 'cron', expression: '0 15 * * 1-5', timezone },
            nextRunAt,
          })],
        });
        rerender(<CronJobList />);
      };

      renderJob('America/Los_Angeles');
      expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('工作日 15:00');
      expect(screen.getByTestId('cron-job-next-run').textContent).toContain('下次 2026/11/08 23:00');
      expect(screen.getByTestId('cron-job-next-run').textContent).not.toContain('（');

      renderJob(undefined);
      expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('工作日 15:00');
      expect(screen.getByTestId('cron-job-next-run').textContent).toContain('下次 2026/11/08 23:00');

      renderJob('Not/AZone');
      expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('工作日 15:00');
      expect(screen.getByTestId('cron-job-next-run').textContent).toContain('下次 2026/11/08 23:00');
    } finally {
      if (initialTz === undefined) delete process.env.TZ;
      else process.env.TZ = initialTz;
    }
  });

  it('every 调度：每 2 小时 + 循环 chip', () => {
    useCronStore.setState({
      jobs: [makeJob({
        scheduleType: 'every',
        schedule: { type: 'every', interval: 2, unit: 'hours' },
      })],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-schedule-summary').textContent).toBe('每 2 小时');
    expect(screen.getByTestId('cron-job-trigger-kind').textContent).toBe('循环');
  });

  it('心跳任务 chip 显示心跳（agent.context.heartbeatTask）', () => {
    useCronStore.setState({
      jobs: [makeJob({
        action: { type: 'agent', agentType: 'default', prompt: '巡检', context: { heartbeatTask: true } },
      })],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-trigger-kind').textContent).toBe('心跳');
  });

  it('事件监听任务 chip 显示事件（agent.context.externalWatch）', () => {
    useCronStore.setState({
      jobs: [makeJob({
        action: {
          type: 'agent',
          agentType: 'default',
          prompt: '盯日历',
          context: { externalWatch: { source: 'feishu-calendar', calendarId: 'cal-1' } },
        },
      })],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-job-trigger-kind').textContent).toBe('事件');
  });

  it('任务名右侧显示图标文字位置 pill，并可按全部/本地/云端分段筛选', () => {
    useCronStore.setState({
      jobs: [
        makeJob({ id: 'local-job', name: '本地任务', runsOn: 'local' }),
        makeJob({ id: 'cloud-job', name: '云端任务', runsOn: 'cloud' }),
      ],
    });
    render(<CronJobList />);
    expect(screen.getByTestId('cron-runs-on-pill-local').textContent).toContain('本地');
    expect(screen.getByTestId('cron-runs-on-pill-cloud').textContent).toContain('云端');

    fireEvent.click(screen.getByTestId('cron-location-filter-cloud'));
    expect(screen.queryByText('本地任务')).toBeNull();
    expect(screen.getByText('云端任务')).toBeTruthy();
  });

  // FB-211：pill 不可被压缩、不可竖排折行（挨着 truncate 的任务名时）
  it('本地/云端 pill 都带 shrink-0 与 whitespace-nowrap', () => {
    useCronStore.setState({
      jobs: [
        makeJob({ id: 'local-job', name: '本地任务', runsOn: 'local' }),
        makeJob({ id: 'cloud-job', name: '云端任务', runsOn: 'cloud' }),
      ],
    });
    render(<CronJobList />);
    for (const runsOn of ['local', 'cloud'] as const) {
      const pill = screen.getByTestId(`cron-runs-on-pill-${runsOn}`);
      expect(pill.classList.contains('shrink-0')).toBe(true);
      expect(pill.classList.contains('whitespace-nowrap')).toBe(true);
    }
  });
});

describe('CronJobList 等你确认 badge（N-CRON-UNATTENDED-BASH-PARK-STUCK-VISIBLE）', () => {
  it('map 命中的 job 显示 amber badge，未命中的 job 保持原状态 chip；map 清空后 badge 消失', () => {
    useCronStore.setState({
      jobs: [makeJob({ id: 'job-1', name: '每日晨报' }), makeJob({ id: 'job-2', name: '周报盘点' })],
    });
    const { rerender } = render(<CronJobList awaitingByJobId={new Map([['job-1', { jobId: 'job-1' }]])} />);

    const badges = screen.getAllByTestId('cron-job-awaiting-approval');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe('等你确认');
    expect(badges[0].classList.contains('text-badge-warning')).toBe(true);
    expect(badges[0].closest('button')!.textContent).toContain('每日晨报');

    const otherRow = screen.getByText('周报盘点').closest('button')!;
    expect(otherRow.querySelector('[data-testid="cron-job-awaiting-approval"]')).toBeNull();

    rerender(<CronJobList awaitingByJobId={new Map()} />);
    expect(screen.queryByTestId('cron-job-awaiting-approval')).toBeNull();
  });
});

describe('CronJobList 内置维护任务本地化展示（N-FIX-BUILTIN-CRON-JOB-ENGLISH-COPY）', () => {
  const initialLanguage = useAppStore.getState().language;
  afterEach(() => {
    useAppStore.setState({ language: initialLanguage });
  });

  const builtinMemoryJob = makeJob({
    id: 'builtin-mem',
    name: '[Maintenance] Light Memory consolidation',
    description: 'Compress ~/.code-agent/memory without losing information (quick model).',
    action: { type: 'memory-consolidation', dryRun: true },
    tags: [MEMORY_CONSOLIDATION.JOB_TAG],
  });

  const userJob = makeJob({
    id: 'user-job',
    name: '每日英语单词',
    description: '每天早上背 5 个单词',
    action: { type: 'agent', agentType: 'default', prompt: '推荐 5 个单词' },
    tags: ['study'],
  });

  it('中文界面下内置记忆任务显示「记忆整理」与中文描述，不含 [Maintenance] 或路径；普通用户任务原样渲染', () => {
    useAppStore.setState({ language: 'zh' });
    useCronStore.setState({ jobs: [builtinMemoryJob, userJob] });
    const { container } = render(<CronJobList />);
    fireEvent.click(screen.getByTestId('cron-builtin-group-toggle'));

    expect(screen.getByText('记忆整理')).toBeTruthy();
    expect(screen.getByText('定期整理你的记忆文件，合并重复内容，不会丢失信息。')).toBeTruthy();
    expect(container.textContent).not.toContain('[Maintenance]');
    expect(container.textContent).not.toContain('Light Memory consolidation');
    expect(container.textContent).not.toContain('~/.code-agent/memory');

    expect(screen.getByText('每日英语单词')).toBeTruthy();
    expect(screen.getByText('每天早上背 5 个单词')).toBeTruthy();
  });

  it('英文界面下内置记忆任务使用用户文案，普通用户任务原样渲染', () => {
    useAppStore.setState({ language: 'en' });
    useCronStore.setState({ jobs: [builtinMemoryJob, userJob] });
    render(<CronJobList />);
    fireEvent.click(screen.getByTestId('cron-builtin-group-toggle'));

    expect(screen.getByText('Memory cleanup')).toBeTruthy();
    expect(screen.getByText('Regularly tidies your memory files and merges duplicates without losing information.')).toBeTruthy();
    expect(screen.getByText('每日英语单词')).toBeTruthy();
  });

  it('搜索同时匹配存储原名与本地化显示名/描述', () => {
    useAppStore.setState({ language: 'zh' });
    useCronStore.setState({ jobs: [builtinMemoryJob, userJob], searchQuery: '记忆整理' });
    const { rerender } = render(<CronJobList />);
    expect(screen.getByText('记忆整理')).toBeTruthy();
    expect(screen.queryByText('每日英语单词')).toBeNull();

    act(() => {
      useCronStore.setState({ searchQuery: 'Light Memory' });
    });
    rerender(<CronJobList />);
    expect(screen.getByText('记忆整理')).toBeTruthy();
  });

  it('默认视图：用户任务在前，内置维护任务收在折叠分组里，展开前不可见', () => {
    useAppStore.setState({ language: 'zh' });
    useCronStore.setState({ jobs: [builtinMemoryJob, userJob] });
    const { container } = render(<CronJobList />);

    const rows = container.querySelectorAll('[data-testid="cron-job-schedule-summary"]');
    expect(rows).toHaveLength(1);
    expect(container.textContent).toContain('每日英语单词');
    expect(container.textContent).not.toContain('记忆整理');
    expect(screen.getByTestId('cron-builtin-group-toggle').textContent).toBe('系统自动维护（1）');
    expect(screen.getByTestId('cron-builtin-group-toggle').getAttribute('aria-expanded')).toBe('false');
  });

  it('展开分组后三类内置任务都可达；英文标题带数量', () => {
    useAppStore.setState({ language: 'en' });
    const dream = makeJob({ id: 'b-dream', name: '[Maintenance] Dream', tags: ['dream-memory-consolidation'] });
    const distill = makeJob({ id: 'b-distill', name: '[Maintenance] Distill', tags: ['distill-workflow-packaging'] });
    useCronStore.setState({ jobs: [builtinMemoryJob, dream, distill, userJob] });
    render(<CronJobList />);

    const toggle = screen.getByTestId('cron-builtin-group-toggle');
    expect(toggle.textContent).toBe('System maintenance (3)');
    fireEvent.click(toggle);
    expect(screen.getByText('Memory cleanup')).toBeTruthy();
    expect(screen.getByText('Conversation review')).toBeTruthy();
    expect(screen.getByText('Workflow refinement')).toBeTruthy();
  });

  it('搜索内置任务名时分组自动展开并命中', () => {
    useAppStore.setState({ language: 'zh' });
    useCronStore.setState({ jobs: [builtinMemoryJob, userJob], searchQuery: '记忆' });
    render(<CronJobList />);
    expect(screen.getByText('记忆整理')).toBeTruthy();
    expect(screen.getByTestId('cron-builtin-group-toggle').getAttribute('aria-expanded')).toBe('true');
  });

  it('只有内置任务时显示「还没有自动化任务」，且不自动选中内置任务', () => {
    useAppStore.setState({ language: 'zh' });
    useCronStore.setState({ jobs: [builtinMemoryJob] });
    render(<CronJobList />);
    expect(screen.getByText('还没有自动化任务')).toBeTruthy();
    expect(screen.getByTestId('cron-builtin-group')).toBeTruthy();
    expect(screen.queryByText('记忆整理')).toBeNull();
  });
});

describe('CronJobList / CronExecutionList 项目文件夹信任失败原因', () => {
  const failedExec = (error: string): CronJobExecution => ({
    id: 'exec-trust-1',
    jobId: 'job-1',
    status: 'failed',
    scheduledAt: Date.parse('2026-11-25T08:00:00Z'),
    startedAt: Date.parse('2026-11-25T08:00:01Z'),
    completedAt: Date.parse('2026-11-25T08:00:02Z'),
    duration: 1000,
    retryAttempt: 0,
    error,
  });

  const trustCases = [
    {
      label: 'identity_changed',
      error: cronFailureSourceText(new ProjectSourceTrustError('identity_changed', '/Users/someone/work/notes-proj')),
      zh: '项目文件夹“notes-proj”已被替换，请重新选择并确认。',
      en: 'Project folder “notes-proj” has been replaced. Re-select and confirm it.',
    },
    {
      label: 'source_missing',
      error: cronFailureSourceText(new ProjectSourceTrustError('source_missing', '/Users/someone/work/notes-proj')),
      zh: '找不到项目文件夹“notes-proj”。它可能已被移动或删除。',
      en: 'Cannot find project folder “notes-proj”. It may have been moved or deleted.',
    },
    {
      label: 'not_trusted',
      error: cronFailureSourceText(new ProjectSourceTrustError('not_trusted', '/Users/someone/work/notes-proj')),
      zh: '项目文件夹“notes-proj”尚未获得信任，请在「编辑空间」中确认。',
      en: 'Project folder “notes-proj” is not trusted. Confirm it in “Edit space”.',
    },
    {
      label: 'legacy identity_changed',
      error: 'Project Source trust identity changed: /Users/x/proj',
      zh: '项目文件夹“proj”已被替换，请重新选择并确认。',
      en: 'Project folder “proj” has been replaced. Re-select and confirm it.',
    },
  ] as const;

  it.each(trustCases.flatMap((c) => (['zh', 'en'] as const).map((language) => ({ ...c, language }))))(
    '$label 在 $language 任务列表和运行记录列表都直接展示文件夹名与具体原因',
    ({ error, zh, en, language }) => {
      const expected = language === 'zh' ? zh : en;
      const exec = failedExec(error);
      useAppStore.setState({ language });
      useCronStore.setState({
        jobs: [makeJob({ id: 'job-1', name: '每日笔记晨报' })],
        latestExecutions: { 'job-1': exec },
      });

      const listView = render(<CronJobList />);
      expect(screen.getByTestId('cron-job-failure-reason').textContent).toBe(expected);
      expect(listView.container.textContent).not.toMatch(/\/Users\/|Project Source|PROJECT_SOURCE_TRUST/);
      listView.unmount();

      const execView = render(
        <CronExecutionList
          executions={[exec]}
          selectedExecutionId={null}
          onSelectExecution={() => undefined}
          jobNameById={{ 'job-1': '每日笔记晨报' }}
        />,
      );
      expect(screen.getByTestId('cron-execution-failure-reason').textContent).toBe(expected);
      expect(execView.container.textContent).not.toMatch(/\/Users\/|Project Source|PROJECT_SOURCE_TRUST/);
    },
  );

  it('最近运行成功或正在等确认时，任务列表不显示失败原因行', () => {
    useAppStore.setState({ language: 'zh' });
    const exec = failedExec(cronFailureSourceText(new ProjectSourceTrustError('identity_changed', '/Users/someone/work/notes-proj')));
    useCronStore.setState({
      jobs: [makeJob({ id: 'job-1', name: '每日笔记晨报' })],
      latestExecutions: { 'job-1': exec },
    });
    const { rerender } = render(<CronJobList awaitingByJobId={new Map([['job-1', {}]])} />);
    expect(screen.queryByTestId('cron-job-failure-reason')).toBeNull();

    useCronStore.setState({
      latestExecutions: { 'job-1': { ...exec, status: 'completed', error: undefined } },
    });
    rerender(<CronJobList />);
    expect(screen.queryByTestId('cron-job-failure-reason')).toBeNull();
  });
});
