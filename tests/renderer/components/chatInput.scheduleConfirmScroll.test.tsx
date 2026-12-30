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

  const card = container.querySelector('[data-schedule-confirm]');
  const body = container.querySelector('[data-schedule-confirm-body]');
  const footer = container.querySelector('[data-schedule-confirm-footer]');
  const toggle = container.querySelector('[role="switch"]');
  const submit = container.querySelector('[data-schedule-confirm-submit]');
  const cancel = container.querySelector('[data-schedule-confirm-cancel]');
  await waitFor(() => expect(body?.querySelector('#cron-event-mail-account')).not.toBeNull());
  expect(Array.from(card?.classList ?? [])).toEqual(
    expect.arrayContaining(['flex', 'flex-col', 'overflow-y-auto', 'max-h-[max(8.75rem,calc(100dvh-280px))]']),
  );
  expect(Array.from(body?.classList ?? [])).toEqual(
    expect.arrayContaining(['flex-1', 'min-h-[5.5rem]', 'overflow-y-auto', 'max-h-[40dvh]']),
  );
  expect(footer).not.toBeNull();
  expect(toggle).not.toBeNull();
  expect(submit).not.toBeNull();
  expect(cancel).not.toBeNull();
  expect(body?.contains(toggle)).toBe(false);
  expect(body?.contains(submit)).toBe(false);
  expect(body?.contains(cancel)).toBe(false);
  expect(footer?.contains(toggle)).toBe(true);
  expect(footer?.contains(submit)).toBe(true);
  expect(footer?.contains(cancel)).toBe(true);
});
