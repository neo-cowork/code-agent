// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { CronMailboxDigestFields } from '../../../src/renderer/components/features/cron/CronMailboxDigestFields';
import { CronMailboxDigestResultSection } from '../../../src/renderer/components/features/cron/CronMailboxDigestResultSection';
import {
  buildCronJobInput,
  buildDraftFromJob,
  createDefaultCronJobDraft,
  type CronJobDraft,
} from '../../../src/renderer/components/features/cron/types';
import { buildSavedRoutineRestateRows } from '../../../src/renderer/components/features/cron/savedRoutineRows';

const invokeDomainMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: invokeDomainMock,
  },
}));

function FieldsHarness({ initial, runsOn = 'local' }: { initial?: Partial<CronJobDraft>; runsOn?: CronJobDraft['runsOn'] }) {
  const [draft, setDraft] = useState<CronJobDraft>(() => ({
    ...createDefaultCronJobDraft(),
    actionType: 'agent',
    agentPrompt: 'Morning report',
    name: 'Morning report',
    scheduleType: 'cron',
    cronExpression: '30 8 * * *',
    ...initial,
  }));
  return (
    <CronMailboxDigestFields
      draft={draft}
      runsOn={runsOn}
      setField={(key, value) => setDraft((prev) => ({ ...prev, [key]: value }))}
    />
  );
}

afterEach(() => {
  cleanup();
  invokeDomainMock.mockReset();
  useAppStore.setState({ language: 'zh' });
});

describe('CronMailboxDigest renderer components and round trips', () => {
  it('defaults off, reads mailbox connector status, binds connected account, shows scope preview, and turns off cleanly', async () => {
    invokeDomainMock.mockResolvedValue({
      configured: true,
      connected: true,
      needsReconnect: false,
      address: 'Self@163.com',
    });

    render(<FieldsHarness />);
    const toggle = screen.getByTestId('cron-mailbox-digest-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByTestId('cron-mailbox-digest-sender')).toBeNull();

    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'mailboxGet'));
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(screen.getByTestId('cron-mailbox-digest-status').textContent).toContain('Self@163.com');

    fireEvent.change(screen.getByTestId('cron-mailbox-digest-sender'), { target: { value: 'Bulletin@Library.org' } });
    fireEvent.change(screen.getByTestId('cron-mailbox-digest-prefix'), { target: { value: '[Library bulletin]' } });

    const scope = screen.getByTestId('cron-mailbox-digest-scope');
    expect(scope.textContent).toContain('self@163.com');
    expect(scope.textContent).toContain('bulletin@library.org');
    expect(scope.textContent).toContain('[Library bulletin]');

    fireEvent.click(screen.getByTestId('cron-mailbox-digest-cancel'));
    expect(toggle.checked).toBe(false);
    expect(screen.queryByTestId('cron-mailbox-digest-sender')).toBeNull();
  });

  it('round-trips create/edit draft through buildCronJobInput and buildDraftFromJob and includes restate confirmation scope', () => {
    const draft: CronJobDraft = {
      ...createDefaultCronJobDraft(),
      name: '晨间分诊',
      scheduleType: 'cron',
      cronExpression: '30 8 * * 1-5',
      actionType: 'agent',
      agentType: 'default',
      agentPrompt: '汇总晨间信息',
      mailboxDigestEnabled: true,
      mailboxDigestAccountId: 'User@163.com',
      mailboxDigestSender: 'News@Library.org',
      mailboxDigestSubjectPrefix: '  [Library bulletin]  ',
    };

    const input = buildCronJobInput(draft);
    expect(input.action.type).toBe('agent');
    if (input.action.type === 'agent') {
      expect(input.action.mailboxDigest).toEqual({
        enabled: true,
        accountId: 'user@163.com',
        senderAddress: 'news@library.org',
        subjectPrefix: '[Library bulletin]',
      });
    }

    const persisted: CronJobDefinition = {
      ...input,
      id: 'job-1',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const rebuilt = buildDraftFromJob(persisted);
    expect(rebuilt.mailboxDigestEnabled).toBe(true);
    expect(rebuilt.mailboxDigestAccountId).toBe('user@163.com');
    expect(rebuilt.mailboxDigestSender).toBe('news@library.org');
    expect(rebuilt.mailboxDigestSubjectPrefix).toBe('[Library bulletin]');

    const rowsEn = buildSavedRoutineRestateRows({
      job: input,
      channelLabel: '',
      labels: {
        what: 'What',
        when: 'When',
        notifyWhen: 'Notify when',
        fallbackNotifyWhen: 'Always',
        result: 'Result',
        fallbackWhat: 'Task',
        reviewInbox: 'Review inbox',
        savedWhenEvent: 'On event',
        savedRolePrefix: 'By {role}: ',
        savedStatusLabel: 'Status',
        savedStatusPaused: 'Paused',
        archiveLabel: 'Archive',
        archiveUnknown: 'Unknown',
      },
      lang: 'en',
      notifyWhenRow: true,
    });
    const digestRow = rowsEn.find((row) => row.key === 'mailboxDigest');
    expect(digestRow?.label).toBe('Mailbox subscription');
    expect(digestRow?.value).toContain('user@163.com');
    expect(digestRow?.value).toContain('news@library.org');
    expect(digestRow?.value).toContain('[Library bulletin]');
  });

  it.each(['zh', 'en'] as const)('renders matched items, empty state, and read failure distinctly (%s)', (language) => {
    useAppStore.setState({ language });
    const withItems: CronJobExecution['result'] = {
      mailboxDigest: {
        status: 'items',
        entries: [{
          itemKey: 'self@163.com|INBOX|101:2',
          uidValidity: 101,
          uid: 2,
          senderAddress: 'news@library.org',
          source: 'Library <news@library.org>',
          subject: '[Library bulletin] Weekly events',
          summary: 'Reading club meets Thursday at 6 PM.',
        }],
      },
    };
    const { rerender } = render(<CronMailboxDigestResultSection result={withItems} />);
    expect(screen.getByTestId('cron-mailbox-digest-result-heading').textContent).toBe(
      language === 'zh' ? '订阅更新' : 'Subscription updates',
    );
    expect(screen.getByTestId('cron-mailbox-digest-item-subject').textContent).toBe('[Library bulletin] Weekly events');
    expect(screen.getByTestId('cron-mailbox-digest-item-summary').textContent).toBe('Reading club meets Thursday at 6 PM.');
    expect(screen.getByTestId('cron-mailbox-digest-item-source').textContent).toContain('Library <news@library.org>');

    rerender(<CronMailboxDigestResultSection result={{ mailboxDigest: { status: 'empty', entries: [] } }} />);
    expect(screen.getByTestId('cron-mailbox-digest-result-empty')).toBeTruthy();
    expect(screen.queryByTestId('cron-mailbox-digest-result-error')).toBeNull();

    rerender(<CronMailboxDigestResultSection result={{ mailboxDigest: { status: 'read_failed', entries: [], errorCode: 'network' } }} />);
    expect(screen.getByTestId('cron-mailbox-digest-result-error')).toBeTruthy();
    expect(screen.queryByTestId('cron-mailbox-digest-result-empty')).toBeNull();
  });
});
