// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { normalizeScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/scheduleConfirm';
import { UndoToast } from '../../../src/renderer/components/primitives/UndoToast';
import { SessionContextMenu } from '../../../src/renderer/components/features/sidebar/SessionContextMenu';
import { SidebarProjectDrawer } from '../../../src/renderer/components/features/sidebar/SidebarProjectDrawer';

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

it('portals UndoToast, SessionContextMenu, and SidebarProjectDrawer to document.body outside collapsed inert sidebar', () => {
  const onUndo = vi.fn();
  const onMenuAction = vi.fn();
  const onCloseDrawer = vi.fn();

  const { container } = render(
    <div data-testid="collapsed-sidebar" aria-hidden="true" inert>
      <UndoToast message="已删除 1 个会话" onUndo={onUndo} onDismiss={vi.fn()} />
      <SessionContextMenu
        x={20}
        y={40}
        items={[{ label: '归档会话', icon: <span>A</span>, onClick: onMenuAction }]}
        onClose={vi.fn()}
      />
      <SidebarProjectDrawer
        title="code-agent"
        summaryLine="repo/code-agent"
        paths={['/tmp/wt']}
        onClose={onCloseDrawer}
        onOpenSession={vi.fn()}
        summary={{
          displayName: 'code-agent',
          sessionCount: 1,
          unfinishedCount: 0,
          needsInputCount: 0,
          pendingApprovalCount: 0,
          attentionCount: 0,
          runningCount: 0,
          reviewIssueCount: 0,
          artifactCount: 0,
          goalCount: 0,
          latestActivityAt: 0,
        }}
        sessions={[]}
      />
    </div>,
  );

  const inertSidebar = container.querySelector('[data-testid="collapsed-sidebar"]')!;
  expect(inertSidebar.children.length).toBe(0);

  const undoBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '撤销');
  const menuBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('归档会话'));
  const drawer = Array.from(document.body.querySelectorAll('aside')).find((el) => el.textContent?.includes('code-agent'));

  expect(undoBtn).toBeTruthy();
  expect(menuBtn).toBeTruthy();
  expect(drawer).toBeTruthy();
  expect(inertSidebar.contains(undoBtn!)).toBe(false);
  expect(inertSidebar.contains(menuBtn!)).toBe(false);
  expect(inertSidebar.contains(drawer!)).toBe(false);

  fireEvent.click(undoBtn!);
  fireEvent.click(menuBtn!);
  expect(onUndo).toHaveBeenCalledTimes(1);
  expect(onMenuAction).toHaveBeenCalledTimes(1);
});
