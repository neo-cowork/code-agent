// @vitest-environment jsdom
// N-FIX-ROLE-WAKE-CADENCE-NO-RECORD r1 & N-FIX-EN-UI-CADENCE-AND-TASK-FOLDER-BUILTIN-ROLE-ZH：
// 专家定时醒来任务页与列表不露内部名，并随 UI 语言双向本地化内置专家名称与出厂描述。
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    getGroupListenCheck: vi.fn().mockResolvedValue({ status: 'idle' }),
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
  },
}));

import { CronJobDetail } from '../../../src/renderer/components/features/cron/CronJobDetail';
import { CronJobList } from '../../../src/renderer/components/features/cron/CronJobList';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

function setLanguage(language: 'zh' | 'en') { useAppStore.setState({ language }); }
function makeJob(overrides: Partial<CronJobDefinition>): CronJobDefinition {
  return {
    id: 'job-1', runsOn: 'local', name: 'Morning news', scheduleType: 'cron',
    schedule: { type: 'cron', expression: '30 8 * * *' },
    action: { type: 'agent', agentType: 'general', prompt: 'Summarize three news pages' },
    enabled: true, maxRetries: 3, createdAt: 1, updatedAt: 1, ...overrides,
  };
}
afterEach(() => {
  cleanup();
  useCronStore.setState({ jobs: [], selectedJobId: null, searchQuery: '', locationFilter: 'all' });
  setLanguage('zh');
});

const roleWakeJob = () => makeJob({
  name: '[Cadence] 周报小助手',
  description: '角色主动性：周报小助手 定时醒来巡检（内部文档）',
  action: { type: 'role-wake', roleId: '周报小助手' } as CronJobDefinition['action'],
  tags: ['role-cadence'],
});

const builtinMuzhiZhStored = () => makeJob({
  id: 'job-muzhi-zh',
  name: '[Cadence] 牧之',
  description: '牧之 定时醒来巡检，有值得你知道的事再告诉你',
  action: { type: 'role-wake', roleId: '牧之' } as CronJobDefinition['action'],
  tags: ['role-cadence'],
});

const builtinMuzhiEnStored = () => makeJob({
  id: 'job-muzhi-en',
  name: '[Cadence] Muzhi',
  description: 'Muzhi checks in on schedule and tells you when something is worth knowing',
  action: { type: 'role-wake', roleId: '牧之' } as CronJobDefinition['action'],
  tags: ['role-cadence'],
});

describe('专家定时醒来任务页（旧任务存的描述也不露内部名）', () => {
  it.each(['zh', 'en'] as const)('%s：不出现 role-wake / role-cadence / 内部文档', (language) => {
    setLanguage(language);
    render(<CronJobDetail job={roleWakeJob()} />);
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('role-wake');
    expect(text).not.toContain('role-cadence');
    expect(text).not.toContain('内部文档');
    expect(text).not.toContain('角色主动性');
    expect(screen.getByTestId('cron-detail-action').textContent).toContain(language === 'zh' ? '专家定时醒来' : 'Expert check-in');
  });

  it('用户自己改过的描述原样保留', () => {
    setLanguage('zh');
    render(<CronJobDetail job={{ ...roleWakeJob(), description: '每天早上看一眼周报' }} />);
    expect(document.body.textContent).toContain('每天早上看一眼周报');
  });

  it.each([
    ['stored zh', builtinMuzhiZhStored],
    ['stored en', builtinMuzhiEnStored],
  ] as const)(
    'CronJobList and CronJobDetail project built-in cadence job (%s) across live en <-> zh switches',
    (_label, makeMuzhiJob) => {
      const job = makeMuzhiJob();
      setLanguage('en');
      useCronStore.setState({ jobs: [job], selectedJobId: job.id });

      render(
        <div>
          <div data-testid="list-wrap"><CronJobList /></div>
          <div data-testid="detail-wrap"><CronJobDetail job={job} /></div>
        </div>,
      );

      for (const containerId of ['list-wrap', 'detail-wrap'] as const) {
        const text = screen.getByTestId(containerId).textContent ?? '';
        expect(text).toContain('Scheduled wake-up · Muzhi');
        expect(text).toContain('Muzhi checks in on schedule and tells you when something is worth knowing');
        expect(text).not.toContain('牧之');
        expect(text).not.toContain('定时醒来巡检');
        expect(text).not.toContain('[Cadence]');
      }

      act(() => { setLanguage('zh'); });

      for (const containerId of ['list-wrap', 'detail-wrap'] as const) {
        const text = screen.getByTestId(containerId).textContent ?? '';
        expect(text).toContain('定时唤醒 · 牧之');
        expect(text).toContain('牧之 定时醒来巡检，有值得你知道的事再告诉你');
        expect(text).not.toContain('Muzhi');
        expect(text).not.toContain('checks in on schedule');
      }
    },
  );

  it.each([
    ['zh', builtinMuzhiEnStored, '牧之', '定时唤醒 · 牧之', '值得你知道的事'],
    ['en', builtinMuzhiZhStored, 'muzhi', 'Scheduled wake-up · Muzhi', 'worth knowing'],
  ] as const)('finds cadence jobs by visible name and description after switching to %s', (language, makeStoredJob, nickname, title, description) => {
    const job = makeStoredJob();
    setLanguage(language === 'zh' ? 'en' : 'zh');
    useCronStore.setState({ jobs: [makeJob({ id: 'other' }), job] });
    render(<CronJobList />);
    act(() => { setLanguage(language); });

    const search = screen.getByRole('textbox');
    for (const query of [nickname, title, description]) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.queryByTestId('cron-job-row-title')?.textContent, query).toBe(title);
      expect(useCronStore.getState().selectedJobId).toBe(job.id);
    }
  });

  it('preserves custom user-edited description on built-in cadence job in both en and zh across CronJobList and CronJobDetail', () => {
    const customDesc = 'Only report launch blockers before 10am';
    const job = { ...builtinMuzhiZhStored(), description: customDesc };
    setLanguage('en');
    useCronStore.setState({ jobs: [job], selectedJobId: job.id });

    render(
      <div>
        <div data-testid="list-wrap"><CronJobList /></div>
        <div data-testid="detail-wrap"><CronJobDetail job={job} /></div>
      </div>,
    );

    for (const containerId of ['list-wrap', 'detail-wrap'] as const) {
      const text = screen.getByTestId(containerId).textContent ?? '';
      expect(text).toContain('Scheduled wake-up · Muzhi');
      expect(text).toContain(customDesc);
      expect(text).not.toContain('checks in on schedule');
    }

    act(() => { setLanguage('zh'); });

    for (const containerId of ['list-wrap', 'detail-wrap'] as const) {
      const text = screen.getByTestId(containerId).textContent ?? '';
      expect(text).toContain('定时唤醒 · 牧之');
      expect(text).toContain(customDesc);
      expect(text).not.toContain('定时醒来巡检');
    }
  });

  it('does not alias a custom role named Researcher to the built-in 研究员 in zh UI', () => {
    const customResearcherJob = makeJob({
      id: 'job-custom-researcher',
      name: '[Cadence] Researcher',
      description: 'Researcher 定时醒来巡检，有值得你知道的事再告诉你',
      action: { type: 'role-wake', roleId: 'Researcher' } as CronJobDefinition['action'],
      tags: ['role-cadence'],
    });
    setLanguage('zh');
    useCronStore.setState({ jobs: [customResearcherJob], selectedJobId: customResearcherJob.id });

    render(
      <div>
        <div data-testid="list-wrap"><CronJobList /></div>
        <div data-testid="detail-wrap"><CronJobDetail job={customResearcherJob} /></div>
      </div>,
    );

    for (const containerId of ['list-wrap', 'detail-wrap'] as const) {
      const text = screen.getByTestId(containerId).textContent ?? '';
      expect(text).toContain('定时唤醒 · Researcher');
      expect(text).not.toContain('定时唤醒 · 研究员');
    }
  });

  it('stacks location and enabled badges in the right column so the cadence title line is not crowded by CronRunsOnPill', () => {
    const job = builtinMuzhiEnStored();
    setLanguage('en');
    useCronStore.setState({ jobs: [job], selectedJobId: job.id });

    render(<CronJobList />);

    const titleEl = screen.getByTestId('cron-job-row-title');
    const runsOnPill = screen.getByTestId('cron-runs-on-pill-local');
    const enabledBadge = screen.getByText('Enabled');

    expect(titleEl.textContent).toBe('Scheduled wake-up · Muzhi');
    // Location pill shares the right-hand badge stack with the enabled pill rather than the title's flex column.
    expect(runsOnPill.parentElement).toBe(enabledBadge.parentElement);
    expect(titleEl.parentElement).not.toBe(runsOnPill.parentElement);
  });
});

