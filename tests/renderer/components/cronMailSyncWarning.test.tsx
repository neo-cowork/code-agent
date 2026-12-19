// @vitest-environment jsdom
// N-FIX-CRON-MORNING-TRIAGE-MAIL-STALE-CACHE-NOTICE: a run whose result carries mailSyncFailed shows the
// mailbox warning at the top of the run detail, with "Sync again" (reruns the task) and
// "Set up direct mailbox" (opens the connectors page, where the direct mailbox card lives).
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobExecution } from '../../../src/shared/contract/cron';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(), invokeDomain: vi.fn() },
}));
vi.mock('../../../src/renderer/services/cronClient', () => {
  const mocked = {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getRecentExecutions: vi.fn().mockResolvedValue([]),
    triggerJob: vi.fn(),
  };
  return { cronClient: mocked, default: mocked };
});
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { switchSession: () => Promise<void>; sessions: unknown[] }) => unknown) =>
    selector({ switchSession: vi.fn(), sessions: [] }),
}));

import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import {
  CRON_MAIL_SYNC_FAILED_NOTICE,
  CRON_MAIL_SYNC_FAILED_NOTICE_EN,
  CRON_MAIL_SYNC_STALE_NOTICE,
  CRON_MAIL_SYNC_STALE_NOTICE_EN,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN,
} from '../../../src/host/cron/cronAgentPrompt';

const NOW = new Date(2026, 11, 5, 8, 30).getTime();
const originalTriggerJob = useCronStore.getState().triggerJob;
const originalOpenSettingsTab = useAppStore.getState().openSettingsTab;

type SyncKind = 'failed' | 'stale' | 'unconfirmed';
const NOTICES: Record<SyncKind, Record<'zh' | 'en', string>> = {
  failed: { zh: CRON_MAIL_SYNC_FAILED_NOTICE, en: CRON_MAIL_SYNC_FAILED_NOTICE_EN },
  stale: { zh: CRON_MAIL_SYNC_STALE_NOTICE, en: CRON_MAIL_SYNC_STALE_NOTICE_EN },
  unconfirmed: { zh: CRON_MAIL_SYNC_UNCONFIRMED_NOTICE, en: CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN },
};

function staleRun(language: 'zh' | 'en', mailSyncFailed: boolean, kind: SyncKind = 'failed'): CronJobExecution {
  const notice = NOTICES[kind][language];
  return {
    id: 'exec-stale',
    jobId: 'job-morning-triage',
    runsOn: 'local',
    status: 'completed',
    scheduledAt: NOW,
    startedAt: NOW,
    completedAt: NOW + 30_000,
    duration: 30_000,
    retryAttempt: 0,
    sessionId: 'cron-session-stale',
    result: {
      agentType: 'default',
      prompt: 'morning triage',
      sessionId: 'cron-session-stale',
      urgency: 'can_wait',
      digest: { summary: `urgency: can_wait\n${notice}\n今天必须处理：签合同。`, artifacts: [] },
      ...(mailSyncFailed ? { mailSyncFailed: true } : {}),
      ...(kind === 'stale' ? { mailSyncStale: true } : {}),
      ...(kind === 'unconfirmed' ? { mailSyncUnconfirmed: true } : {}),
    },
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh', openSettingsTab: originalOpenSettingsTab });
  useCronStore.setState({ triggerJob: originalTriggerJob });
});

describe('run detail: mailbox could not sync', () => {
  it.each([
    ['zh', 'failed', CRON_MAIL_SYNC_FAILED_NOTICE, '重新同步', '去设置直连邮箱'],
    ['en', 'failed', CRON_MAIL_SYNC_FAILED_NOTICE_EN, 'Sync again', 'Set up direct mailbox'],
    ['zh', 'stale', CRON_MAIL_SYNC_STALE_NOTICE, '重新同步', '去设置直连邮箱'],
    ['en', 'stale', CRON_MAIL_SYNC_STALE_NOTICE_EN, 'Sync again', 'Set up direct mailbox'],
    ['zh', 'unconfirmed', '邮箱可能没有同步：这次没能确认这台电脑上的“邮件”连上了邮件服务器，下面的邮件来自本机的副本，可能已经不在收件箱里了。', '重新同步', '去设置直连邮箱'],
    ['en', 'unconfirmed', 'Your mailbox may not have synced: this run couldn\'t confirm that Mail on this Mac reached your mail server, so the emails below come from the copy on this Mac and may no longer be in your inbox.', 'Sync again', 'Set up direct mailbox'],
  ] as const)('%s (%s): the same sentence the host wrote, then "Sync again" reruns and the other button opens connectors', async (language, kind, sentence, again, settings) => {
    useAppStore.setState({ language });
    const triggerJob = vi.fn().mockResolvedValue(null);
    const openSettingsTab = vi.fn();
    useCronStore.setState({ triggerJob });
    useAppStore.setState({ openSettingsTab });
    render(<CronExecutionDetail execution={staleRun(language, true, kind)} jobName="晨间分诊" />);
    expect(sentence).toBe(NOTICES[kind][language]);

    const warning = screen.getByTestId('cron-mail-sync-warning');
    expect(screen.getByTestId('cron-mail-sync-warning-sentence').textContent).toBe(sentence);
    expect(screen.getByTestId('cron-mail-sync-again').textContent).toBe(again);
    expect(screen.getByTestId('cron-mail-sync-open-settings').textContent).toBe(settings);
    // At the top: before the run facts and the result.
    expect(warning.compareDocumentPosition(screen.getByTestId('cron-result')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByTestId('cron-mail-sync-again'));
    await waitFor(() => expect(triggerJob).toHaveBeenCalledWith('job-morning-triage'));
    fireEvent.click(screen.getByTestId('cron-mail-sync-open-settings'));
    expect(openSettingsTab).toHaveBeenCalledWith('mcp');
  });

  it('runs without the marker show no warning', () => {
    render(<CronExecutionDetail execution={staleRun('zh', false)} jobName="晨间分诊" />);
    expect(screen.queryByTestId('cron-mail-sync-warning')).toBeNull();
  });
});
