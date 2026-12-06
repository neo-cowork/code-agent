// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailboxFollowUpCard } from '../../../src/renderer/components/features/chat/MailboxFollowUpCard';

const state = vi.hoisted(() => ({
  language: 'en',
  invoke: vi.fn(),
  writeText: vi.fn(),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ language: state.language }) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: state.invoke, on: () => () => undefined },
}));

const id = 'follow-up-id';
const sessionId = 'mail-session';
const renderCard = () => render(<MailboxFollowUpCard receipt={{ id, kind: 'due' }} sessionId={sessionId} />);

describe.each([
  {
    locale: 'en', copy: 'Copy', copied: 'Copied', received: 'Received',
    promise: 'the revised quote', party: 'Supplier',
    nudgeDraft: 'Hello, could you send the revised quote promised for 2026-12-08?\n\nThank you.',
    missing: "I couldn't write a nudge draft this time. You can contact them directly.",
    closed: 'Marked as received. No more follow-up.',
  },
  {
    locale: 'zh', copy: '复制', copied: '已复制', received: '已收到',
    promise: '新版报价单', party: '供应商',
    nudgeDraft: '您好，想跟进原定 2026-12-08 提供的新版报价单。\n\n谢谢！',
    missing: '这次没能写出催办草稿，你可以直接联系对方。',
    closed: '已标记为收到，不再跟进。',
  },
])('mailbox due card in $locale', ({ locale, copy, copied, received, promise, party, nudgeDraft, missing, closed }) => {
  const item = { dueDate: '2026-12-08', counterparty: party, promise, status: 'open', nudgeDraft, reminded: true };

  beforeEach(() => {
    state.language = locale;
    state.invoke.mockReset().mockResolvedValue(item);
    state.writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText: state.writeText } } }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows and copies the entire draft', async () => {
    renderCard();
    expect((await screen.findByTestId('mailbox-follow-up-draft')).textContent).toBe(nudgeDraft);
    expect(screen.getByRole('button', { name: received })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: copy }));
    expect(await screen.findByText(copied)).toBeDefined();
    expect(state.writeText).toHaveBeenCalledWith(nudgeDraft);
  });

  it('offers Received when drafting failed', async () => {
    state.invoke.mockResolvedValue({ ...item, nudgeDraft: null });
    renderCard();
    expect(await screen.findByText(missing)).toBeDefined();
    expect(screen.queryByRole('button', { name: copy })).toBeNull();
    expect(screen.getByRole('button', { name: received })).toBeDefined();
  });

  it('keeps the tracked date fixed once the one reminder has been issued', async () => {
    render(<MailboxFollowUpCard receipt={{ id, kind: 'tracking' }} sessionId={sessionId} />);
    expect(await screen.findByText(locale === 'zh' ? '已发出到期提醒。' : 'Reminder sent.')).toBeDefined();
    expect(screen.queryByRole('button', { name: locale === 'zh' ? '修改日期' : 'Change date' })).toBeNull();
    expect(screen.getByRole('button', { name: locale === 'zh' ? '停止跟进' : 'Stop tracking' })).toBeDefined();
  });

  it('shows the closed state after Received', async () => {
    state.invoke.mockResolvedValueOnce(item).mockResolvedValueOnce({ ...item, status: 'closed' });
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: received }));
    await waitFor(() => expect(state.invoke).toHaveBeenLastCalledWith(
      'domain:connector', 'mailboxFollowUpReceived', expect.objectContaining({ id, sessionId }),
    ));
    expect(await screen.findByText(closed)).toBeDefined();
    expect(screen.queryByTestId('mailbox-follow-up-draft')).toBeNull();
    expect(screen.queryByRole('button', { name: received })).toBeNull();
  });
});
