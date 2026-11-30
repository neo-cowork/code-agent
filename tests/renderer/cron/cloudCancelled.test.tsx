// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CronJobExecution } from '@shared/contract';
import { CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR } from '@shared/constants/cronErrors';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';

function cancelledExecution(): CronJobExecution {
  return {
    id: 'exec-cloud-cancelled-1',
    jobId: 'job-cloud-at-1',
    runsOn: 'cloud',
    status: 'cancelled',
    scheduledAt: 1795880186707,
    startedAt: 1795880186707,
    completedAt: 1795880188711,
    duration: 2004,
    error: CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR,
    retryAttempt: 0,
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('CronExecutionDetail cloud operator cancellation copy', () => {
  it('renders plain-language reason in Chinese under neutral heading without error heading, raw code, or raw English', () => {
    useAppStore.setState({ language: 'zh' });
    render(<CronExecutionDetail execution={cancelledExecution()} jobName="早报汇总" runsOn="cloud" />);

    expect(screen.getByText('已取消')).toBeTruthy();
    expect(screen.getByText('原因')).toBeTruthy();
    expect(screen.queryByText('错误')).toBeNull();
    expect(screen.getByText('任务在运行中被关闭，这次没有跑完。')).toBeTruthy();
    expect(screen.queryByText(CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR)).toBeNull();
    expect(screen.queryByText(/Cron job disabled by operator/i)).toBeNull();
    expect(screen.queryByTestId('cron-failure-plain')).toBeNull();
  });

  it('renders plain-language reason in English under neutral heading without error heading, raw code, or raw OpenClaw string', () => {
    useAppStore.setState({ language: 'en' });
    render(<CronExecutionDetail execution={cancelledExecution()} jobName="Morning Brief" runsOn="cloud" />);

    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.getByText('Reason')).toBeTruthy();
    expect(screen.queryByText(/^Error$/i)).toBeNull();
    expect(screen.getByText('The task was turned off while running, so this run did not finish.')).toBeTruthy();
    expect(screen.queryByText(CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR)).toBeNull();
    expect(screen.queryByText(/Cron job disabled by operator/i)).toBeNull();
    expect(screen.queryByTestId('cron-failure-plain')).toBeNull();
  });

  it('renders cloud run summary text instead of no-text fallback', () => {
    useAppStore.setState({ language: 'en' });
    render(
      <CronExecutionDetail
        execution={{
          id: 'exec-cloud-ok-1',
          jobId: 'job-cloud-at-1',
          runsOn: 'cloud',
          status: 'completed',
          scheduledAt: 1795880186707,
          startedAt: 1795880186707,
          completedAt: 1795880193913,
          duration: 7206,
          result: { summary: 'Stand-up at 10. Design review at 3. Ship notes by 6.' },
          retryAttempt: 0,
        }}
        jobName="Morning Team Note"
        runsOn="cloud"
      />,
    );

    expect(screen.getByTestId('cron-result-summary').textContent).toContain('Stand-up at 10.');
  });
});
