// @vitest-environment jsdom
import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { normalizeScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/scheduleConfirm';

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    listMailSources: vi.fn().mockResolvedValue({ ok: true, accounts: [], mailboxesByAccount: {} }),
  },
}));

it('keeps the mail confirmation actions outside the viewport-bounded body', async () => {
  const normalized = normalizeScheduleDraft({
    name: '新邮件变待办',
    description: '有新邮件就整理成待办',
    enabled: true,
    scheduleType: 'event',
    schedule: { type: 'event', source: 'connector', connector: 'mail', eventName: 'message' },
    action: { type: 'agent', agentType: 'default', prompt: '把新邮件整理成待办清单' },
  });
  if (!normalized) throw new Error('Mail draft should normalize');

  const { container } = render(
    <ScheduleConfirmCard
      draft={{ ...normalized, description: '有新邮件就整理成待办', sourceSessionId: 'session-1' }}
      confirming={false}
      onConfirm={vi.fn()}
      onDismiss={vi.fn()}
      onDraftChange={vi.fn()}
    />,
  );

  const body = container.querySelector('[data-schedule-confirm-body]');
  const submit = container.querySelector('[data-schedule-confirm-submit]');
  const cancel = container.querySelector('[data-schedule-confirm-cancel]');
  await waitFor(() => expect(body?.querySelector('#cron-event-mail-account')).not.toBeNull());
  expect(Array.from(body?.classList ?? [])).toEqual(
    expect.arrayContaining(['min-h-0', 'overflow-y-auto', 'max-h-[40dvh]']),
  );
  expect(submit).not.toBeNull();
  expect(cancel).not.toBeNull();
  expect(body?.contains(submit)).toBe(false);
  expect(body?.contains(cancel)).toBe(false);
});
