// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { CRON_LOGIN_WALL_PAUSED_CODE, withCronLoginWallPauseMetadata } from '../../../src/shared/utils/cronLoginWallPause';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { toast } from '../../../src/renderer/hooks/useToast';

const clientMocks = vi.hoisted(() => ({
  listJobs: vi.fn<() => Promise<CronJobDefinition[]>>().mockResolvedValue([]),
  getStats: vi.fn().mockResolvedValue(null),
  getExecutions: vi.fn().mockResolvedValue([]),
  grantLoginPassThrough: vi.fn().mockResolvedValue(null),
  resumeJob: vi.fn<(jobId: string) => Promise<CronJobDefinition | null>>().mockResolvedValue(null),
  getGroupListenCheck: vi.fn().mockResolvedValue(null),
  startGroupListenCheck: vi.fn(),
  triggerJob: vi.fn(),
  grantWriteScope: vi.fn(),
  revokeWriteScope: vi.fn(),
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: clientMocks,
  default: clientMocks,
}));

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    countPendingReview: vi.fn().mockResolvedValue(0),
    listAwaitingApprovalRuns: vi.fn().mockResolvedValue([]),
    listPendingReview: vi.fn().mockResolvedValue([]),
    listParkedApprovals: vi.fn().mockResolvedValue([]),
    listOutboundDrafts: vi.fn().mockResolvedValue([]),
  },
}));

import { ipcService } from '../../../src/renderer/services/ipcService';

import { CronJobList } from '../../../src/renderer/components/features/cron/CronJobList';
import { CronJobDetail } from '../../../src/renderer/components/features/cron/CronJobDetail';
import { translateCronOsNotification } from '../../../src/renderer/components/features/cron/cronFailureNotice';
import { cronCenterEn, cronCenterZh } from '../../../src/renderer/i18n/cronCenter';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

const SITE_ORIGIN = 'http://127.0.0.1:43210';

function makePausedJob(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
  return {
    id: 'job-paused',
    runsOn: 'local',
    name: 'Payment migration check',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '*/5 * * * *' },
    action: { type: 'agent', agentType: 'default', prompt: `Check ${SITE_ORIGIN}/` },
    enabled: true,
    metadata: withCronLoginWallPauseMetadata(undefined, {
      reason: 'login_wall',
      siteOrigin: SITE_ORIGIN,
      pausedAt: 1_700_000_000_000,
      executionId: 'exec-3',
    }),
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function makeDisabledControlJob(): CronJobDefinition {
  return {
    id: 'job-disabled',
    runsOn: 'local',
    name: 'Disabled control task',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 12, unit: 'hours' },
    action: { type: 'agent', agentType: 'default', prompt: 'Control task' },
    enabled: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

let ipcInvokeDomain: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  ipcInvokeDomain = vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue(undefined as never);
  useAppStore.setState({ language: 'zh' });
  useCronStore.setState({
    jobs: [],
    allJobs: [],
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
  ipcInvokeDomain.mockRestore();
  cleanup();
});

describe('CronJobList + CronJobDetail login-wall pause presentation & actions', () => {
  it('renders localized zh Paused badge distinct from Disabled, opens Neo persistent browser with explicit consent, and resumes via store', async () => {
    const pausedJob = makePausedJob();
    const disabledJob = makeDisabledControlJob();
    const resumedJob: CronJobDefinition = {
      ...pausedJob,
      metadata: undefined,
      nextRunAt: Date.now() + 60_000,
    };
    clientMocks.resumeJob.mockResolvedValueOnce(resumedJob);
    clientMocks.listJobs.mockResolvedValue([resumedJob, disabledJob]);

    useCronStore.setState({
      jobs: [pausedJob, disabledJob],
      allJobs: [pausedJob, disabledJob],
      selectedJobId: pausedJob.id,
    });

    render(<CronJobList />);

    const pausedBadge = screen.getByTestId('cron-job-login-wall-paused');
    expect(pausedBadge.textContent).toBe(`已暂停：需要登录 ${SITE_ORIGIN}`);
    expect(pausedBadge.className).toContain('text-badge-warning');
    expect(screen.getByText('停用')).toBeTruthy();

    fireEvent.click(screen.getByTestId('cron-job-row-login-wall-open'));
    expect(clientMocks.grantLoginPassThrough).toHaveBeenCalledWith(pausedJob.id, SITE_ORIGIN);
    expect(ipcInvokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.DESKTOP,
      'openManagedBrowserUrl',
      { url: SITE_ORIGIN, mode: 'visible', profileMode: 'persistent' },
    );

    fireEvent.click(screen.getByTestId('cron-job-row-login-wall-resume'));
    await waitFor(() => expect(clientMocks.resumeJob).toHaveBeenCalledWith(pausedJob.id));
    await waitFor(() => expect(screen.queryByTestId('cron-job-login-wall-paused')).toBeNull());
    expect(screen.getByText('启用')).toBeTruthy();
  });

  it('renders localized en Paused badge and detail recovery banner with Login and Resume buttons', async () => {
    useAppStore.setState({ language: 'en' });
    const pausedJob = makePausedJob();
    const disabledJob = makeDisabledControlJob();
    const resumedJob: CronJobDefinition = {
      ...pausedJob,
      metadata: undefined,
      nextRunAt: Date.now() + 60_000,
    };
    clientMocks.resumeJob.mockResolvedValueOnce(resumedJob);
    clientMocks.listJobs.mockResolvedValue([resumedJob, disabledJob]);

    useCronStore.setState({
      jobs: [pausedJob, disabledJob],
      allJobs: [pausedJob, disabledJob],
      selectedJobId: pausedJob.id,
    });

    render(
      <>
        <CronJobList />
        <CronJobDetail job={pausedJob} />
      </>,
    );

    expect(screen.getByTestId('cron-job-login-wall-paused').textContent).toBe(`Paused: Sign in to ${SITE_ORIGIN}`);
    expect(screen.getByText('Disabled')).toBeTruthy();
    expect(screen.getByTestId('cron-detail-enabled-state').textContent).toContain(`Paused: Sign in to ${SITE_ORIGIN}`);
    expect(screen.getByTestId('cron-detail-next-run').textContent).toContain('—');

    const banner = screen.getByTestId('cron-detail-login-wall-pause');
    expect(banner.textContent).toContain('Log in using Neo browser');
    expect(banner.textContent).toContain('Resume');

    fireEvent.click(screen.getByTestId('cron-detail-login-wall-open'));
    expect(clientMocks.grantLoginPassThrough).toHaveBeenCalledWith(pausedJob.id, SITE_ORIGIN);
    expect(ipcInvokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.DESKTOP,
      'openManagedBrowserUrl',
      { url: SITE_ORIGIN, mode: 'visible', profileMode: 'persistent' },
    );

    fireEvent.click(screen.getByTestId('cron-detail-login-wall-resume'));
    await waitFor(() => expect(clientMocks.resumeJob).toHaveBeenCalledWith(pausedJob.id));
  });

  it('translates CRON_LOGIN_WALL_PAUSED notifications in both zh and en', () => {
    const zh = translateCronOsNotification(
      { code: CRON_LOGIN_WALL_PAUSED_CODE, siteOrigin: SITE_ORIGIN, title: 'raw', body: 'raw' },
      cronCenterZh.cronCenter,
      'zh',
    );
    expect(zh.title).toBe(`已暂停：需要登录 ${SITE_ORIGIN}`);
    expect(zh.body).toContain(SITE_ORIGIN);
    expect(zh.body).toContain('恢复');

    const en = translateCronOsNotification(
      { code: CRON_LOGIN_WALL_PAUSED_CODE, siteOrigin: SITE_ORIGIN, title: 'raw', body: 'raw' },
      cronCenterEn.cronCenter,
      'en',
    );
    expect(en.title).toBe(`Paused: Sign in to ${SITE_ORIGIN}`);
    expect(en.body).toContain(SITE_ORIGIN);
    expect(en.body).toContain('Resume');
  });

  it('surfaces a user error toast when resuming from the list row rejects', async () => {
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('toast-id');
    try {
      const pausedJob = makePausedJob();
      clientMocks.resumeJob.mockRejectedValueOnce(new Error('Resume RPC failed'));
      useCronStore.setState({ jobs: [pausedJob], allJobs: [pausedJob], selectedJobId: pausedJob.id });

      render(<CronJobList />);
      fireEvent.click(screen.getByTestId('cron-job-row-login-wall-resume'));

      await waitFor(() => expect(toastError).toHaveBeenCalledWith('Resume RPC failed'));
    } finally {
      toastError.mockRestore();
    }
  });

  it('live-refreshes open CronCenterPanel when CRON_EXECUTION_SETTLED broadcasts a pause transition', async () => {
    const initialJob: CronJobDefinition = {
      ...makePausedJob(),
      metadata: undefined,
      nextRunAt: Date.now() + 60_000,
    };
    const pausedJob = makePausedJob();
    let settledListener: ((payload: { sessionId: string; executionId: string; status: string }) => void) | undefined;
    const onSpy = vi.spyOn(ipcService, 'on').mockImplementation((channel, cb) => {
      if (channel === IPC_CHANNELS.CRON_EXECUTION_SETTLED) {
        settledListener = cb as typeof settledListener;
      }
      return () => undefined;
    });
    clientMocks.listJobs.mockResolvedValue([initialJob]);

    try {
      const { CronCenterPanel } = await import('../../../src/renderer/components/features/cron/CronCenterPanel');
      render(<CronCenterPanel onClose={vi.fn()} />);

      await waitFor(() => expect(screen.getAllByText('启用').length).toBeGreaterThan(0));
      expect(screen.queryByTestId('cron-job-login-wall-paused')).toBeNull();
      expect(settledListener).toBeDefined();

      // Host settles round 3 and broadcasts pause transition while panel stays open.
      clientMocks.listJobs.mockResolvedValue([pausedJob]);
      settledListener!({ sessionId: 's3', executionId: 'exec-3', status: 'paused' });

      await waitFor(() => expect(screen.getByTestId('cron-job-login-wall-paused').textContent)
        .toBe(`已暂停：需要登录 ${SITE_ORIGIN}`));
      expect(screen.getByTestId('cron-job-row-login-wall-resume')).toBeTruthy();
    } finally {
      onSpy.mockRestore();
    }
  });

  it('live-refreshes open CronCenterPanel on CRON_JOBS_CHANGED unless the editor is open', async () => {
    const initialJob: CronJobDefinition = {
      ...makePausedJob(),
      id: 'job-existing',
      name: '每日晨报',
      metadata: undefined,
      nextRunAt: Date.now() + 60_000,
    };
    const createdJob: CronJobDefinition = {
      ...initialJob,
      id: 'job-created-in-chat',
      name: '每周三页周报汇总',
    };
    let jobsChangedListener: (() => void) | undefined;
    const onSpy = vi.spyOn(ipcService, 'on').mockImplementation((channel, cb) => {
      if (channel === IPC_CHANNELS.CRON_JOBS_CHANGED) {
        jobsChangedListener = cb as () => void;
      }
      return () => undefined;
    });
    clientMocks.listJobs.mockResolvedValue([initialJob]);

    try {
      const { CronCenterPanel } = await import('../../../src/renderer/components/features/cron/CronCenterPanel');
      render(<CronCenterPanel onClose={vi.fn()} />);

      await waitFor(() => expect(screen.getAllByText('每日晨报').length).toBeGreaterThan(0));
      expect(jobsChangedListener).toBeDefined();

      // While editor is open, CRON_JOBS_CHANGED must not clobber the form.
      useCronStore.setState({ isEditorOpen: true });
      const callsBefore = clientMocks.listJobs.mock.calls.length;
      jobsChangedListener!();
      expect(clientMocks.listJobs.mock.calls.length).toBe(callsBefore);

      // Once editor is closed, CRON_JOBS_CHANGED refreshes newly created jobs live.
      useCronStore.setState({ isEditorOpen: false });
      clientMocks.listJobs.mockResolvedValue([initialJob, createdJob]);
      jobsChangedListener!();
      await waitFor(() => expect(screen.getAllByText('每周三页周报汇总').length).toBeGreaterThan(0));
    } finally {
      useCronStore.setState({ isEditorOpen: false });
      onSpy.mockRestore();
    }
  });
});
