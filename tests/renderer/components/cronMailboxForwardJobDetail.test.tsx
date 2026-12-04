// @vitest-environment jsdom
// The host-managed mail-forward automation in the automation list and detail
// (N-CONNECTOR-AGENTMAIL-FORWARD-TASK rework r2): no "pick a working folder" step it does not
// need, and its name / description / action follow the current UI language.
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';

vi.mock('../../../src/renderer/services/cronClient', () => {
  const client = {
    getGroupListenCheck: vi.fn().mockResolvedValue({ status: 'idle' }),
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getEventDecisions: vi.fn().mockResolvedValue([]),
    getEventStats: vi.fn().mockResolvedValue(null),
    getEventActionModeChange: vi.fn().mockResolvedValue(null),
    grantWriteScope: vi.fn(),
    revokeWriteScope: vi.fn(),
  };
  return { cronClient: client, default: client };
});

import { CronJobDetail } from '../../../src/renderer/components/features/cron/CronJobDetail';
import { getJobDisplayName } from '../../../src/renderer/components/features/cron/builtinJobDisplay';
import { formatActionSummary } from '../../../src/renderer/components/features/cron/types';
import { mailboxForwardCopy } from '../../../src/shared/i18n/mailboxForward';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const CJK = /[㐀-鿿]/;

/** As the host creates it while the UI is Chinese: name and prompt stored in Chinese. */
function forwardJob(): CronJobDefinition {
  return {
    id: 'mail-forward-job',
    runsOn: 'local',
    name: mailboxForwardCopy.zh.jobName,
    scheduleType: 'event',
    schedule: {
      type: 'event', source: 'connector', connector: 'mailbox', accountId: 'self@example.com', mailbox: 'INBOX', eventName: 'message',
    },
    action: { type: 'agent', agentType: 'default', prompt: mailboxForwardCopy.zh.prompt },
    maxRunBudget: 0.5,
    actionMode: 'auto',
    enabled: true,
    metadata: { mailboxForward: true },
    createdAt: 1,
    updatedAt: 1,
  };
}

afterEach(() => {
  cleanup();
  act(() => useAppStore.setState({ language: 'zh' }));
});

describe('managed mail-forward automation detail', () => {
  it('Chinese: says each mail gets its own folder instead of asking to pick one', () => {
    render(<CronJobDetail job={forwardJob()} />);
    const folder = screen.getByTestId('cron-job-working-folder');
    expect(folder.textContent).toContain(zh.cronWorkingFolder.perMail);
    expect(folder.textContent).toContain(zh.cronWorkingFolder.perMailHint);
    expect(screen.getByTestId('cron-write-scope-panel').textContent).toContain(zh.cronWorkingFolder.perMailWriteScope);
    const page = document.body.textContent ?? '';
    for (const stale of [zh.cronWorkingFolder.detailMissing, zh.cronWorkingFolder.detailMissingHint, zh.cronCenter.writeScope.noFolderHint]) {
      expect(page).not.toContain(stale);
    }
    expect(screen.queryByTestId('cron-write-scope-allow')).toBeNull();
    expect(screen.getByTestId('cron-detail-action').textContent).toContain(mailboxForwardCopy.zh.actionLabel);
  });

  it('English: name, description, action and folder lines are English though the job was stored in Chinese', () => {
    act(() => useAppStore.setState({ language: 'en' }));
    render(<CronJobDetail job={forwardJob()} />);
    const page = document.body.textContent ?? '';
    expect(page).toContain(mailboxForwardCopy.en.jobName);
    expect(page).toContain(mailboxForwardCopy.en.description);
    expect(screen.getByTestId('cron-detail-action').textContent).toContain(mailboxForwardCopy.en.actionLabel);
    expect(screen.getByTestId('cron-job-working-folder').textContent).toContain(en.cronWorkingFolder.perMail);
    expect(screen.getByTestId('cron-write-scope-panel').textContent).toContain(en.cronWorkingFolder.perMailWriteScope);
    expect(page).not.toContain(mailboxForwardCopy.zh.jobName);
    expect(page).not.toContain(en.cronWorkingFolder.detailMissing);
    expect(page).not.toContain(en.cronCenter.writeScope.noFolderHint);
    expect(screen.getByTestId('cron-detail-action').textContent).not.toMatch(CJK);
  });

  it('list and other job pickers use the same localized name and action', () => {
    expect(getJobDisplayName(forwardJob(), 'en')).toBe(mailboxForwardCopy.en.jobName);
    expect(getJobDisplayName(forwardJob(), 'zh')).toBe(mailboxForwardCopy.zh.jobName);
    expect(formatActionSummary(forwardJob(), 'en')).toBe(mailboxForwardCopy.en.actionLabel);
    // A user job that happens to have the same name is not the managed one.
    const lookalike = { ...forwardJob(), metadata: undefined };
    expect(getJobDisplayName(lookalike, 'en')).toBe(mailboxForwardCopy.zh.jobName);
  });
});
