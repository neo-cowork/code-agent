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
    send: 'Send', edit: 'Edit', sent: 'Sent in the original exchange.',
    expert: 'This expert cannot send email. You can copy the draft and send it yourself.',
    sendFailed: 'Nothing was sent. You can try again.',
  },
  {
    locale: 'zh', copy: '复制', copied: '已复制', received: '已收到',
    promise: '新版报价单', party: '供应商',
    nudgeDraft: '您好，想跟进原定 2026-12-08 提供的新版报价单。\n\n谢谢！',
    missing: '这次没能写出催办草稿，你可以直接联系对方。',
    closed: '已标记为收到，不再跟进。',
    send: '发送', edit: '改一改', sent: '已在原来的邮件往来里发出。',
    expert: '这位专家不能发邮件。你可以复制草稿，自己发出去。',
    sendFailed: '没有发出。你可以再试一次。',
  },
])('mailbox due card in $locale', ({ locale, copy, copied, received, promise, party, nudgeDraft, missing, closed, send, edit, sent, expert, sendFailed }) => {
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
    expect(screen.queryByRole('button', { name: send })).toBeNull();
    expect(screen.queryByRole('button', { name: edit })).toBeNull();
  });

  it('sends the stored draft and can edit one sentence before sending', async () => {
    const sentItem = { ...item, canSend: false, nudgeSent: true, expertCannotSend: false };
    state.invoke.mockResolvedValueOnce({ ...item, canSend: true, expertCannotSend: false, nudgeSent: false })
      .mockResolvedValueOnce(sentItem);
    const first = renderCard();
    fireEvent.click(await screen.findByRole('button', { name: send }));
    await waitFor(() => expect(state.invoke).toHaveBeenLastCalledWith(
      'domain:connector', 'mailboxFollowUpSend', expect.objectContaining({ id, sessionId }),
    ));
    const sendPayload = state.invoke.mock.calls.at(-1)?.[2] as { content?: string };
    expect(sendPayload.content).toBeUndefined();
    expect(await screen.findByText(sent)).toBeDefined();
    expect(screen.queryByRole('button', { name: send })).toBeNull();
    expect(screen.queryByRole('button', { name: edit })).toBeNull();
    expect(screen.getByRole('button', { name: copy })).toBeDefined();
    expect(screen.getByRole('button', { name: received })).toBeDefined();
    first.unmount();

    state.invoke.mockReset().mockResolvedValueOnce({ ...item, canSend: true, expertCannotSend: false, nudgeSent: false });
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: edit }));
    const editor = screen.getByRole('textbox', { name: edit });
    const edited = nudgeDraft.replace(/\n\n[\s\S]*$/, '\n\nUpdated.');
    fireEvent.change(editor, { target: { value: edited } });
    state.invoke.mockResolvedValueOnce(sentItem);
    fireEvent.click(screen.getByRole('button', { name: send }));
    await waitFor(() => expect(state.invoke).toHaveBeenLastCalledWith(
      'domain:connector', 'mailboxFollowUpSend', expect.objectContaining({ id, sessionId, content: edited }),
    ));
  });

  it('shows the full draft without Send or Edit when this expert cannot send', async () => {
    state.invoke.mockResolvedValue({ ...item, canSend: false, expertCannotSend: true, nudgeSent: false });
    renderCard();
    expect((await screen.findByTestId('mailbox-follow-up-draft')).textContent).toBe(nudgeDraft);
    expect(screen.getByText(expert)).toBeDefined();
    expect(screen.getByRole('button', { name: copy })).toBeDefined();
    expect(screen.getByRole('button', { name: received })).toBeDefined();
    expect(screen.queryByRole('button', { name: send })).toBeNull();
    expect(screen.queryByRole('button', { name: edit })).toBeNull();
  });

  it('replaces Send and Edit with the sent status', async () => {
    state.invoke.mockResolvedValue({ ...item, canSend: false, expertCannotSend: false, nudgeSent: true });
    renderCard();
    expect(await screen.findByText(sent)).toBeDefined();
    expect(screen.getByTestId('mailbox-follow-up-draft').textContent).toBe(nudgeDraft);
    expect(screen.queryByRole('button', { name: send })).toBeNull();
    expect(screen.queryByRole('button', { name: edit })).toBeNull();
    expect(screen.getByRole('button', { name: received })).toBeDefined();
  });

  it('says nothing was sent when the send is cancelled', async () => {
    state.invoke.mockResolvedValueOnce({ ...item, canSend: true, expertCannotSend: false, nudgeSent: false })
      .mockResolvedValueOnce(null);
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: send }));
    expect(await screen.findByText(sendFailed)).toBeDefined();
    expect(screen.getByRole('button', { name: send })).toBeDefined();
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
