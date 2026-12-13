// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const { mockInvokeDomain, testLocale } = vi.hoisted(() => ({
  mockInvokeDomain: vi.fn(),
  testLocale: { value: 'zh' as 'zh' | 'en' },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => testLocale.value === 'zh' ? { t: zh, language: 'zh' } : { t: en, language: 'en' },
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: mockInvokeDomain },
}));

import { MailboxConnectorCard } from '../../../src/renderer/components/features/settings/sections/MailboxConnectorCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const CJK = /[㐀-鿿]/;
const ADDRESS = 'self@163.com';

interface ForwardState {
  connectedAddress: string | null;
  enabled: boolean;
  allowedSenders: string[];
  defaultRoleId: string | null;
  replyWithResult: boolean;
  sendCapableRoleIds?: string[];
}

function serve(forward: ForwardState, card: { connected: boolean } = { connected: true }, userRoleIds: string[] = []) {
  let current = { sendCapableRoleIds: ['持衡'], ...forward };
  mockInvokeDomain.mockImplementation((domain: string, action: string, payload?: Omit<ForwardState, 'connectedAddress'>) => {
    if (action === 'mailboxGet') {
      return Promise.resolve({
        configured: true, connected: card.connected, needsReconnect: !card.connected, address: ADDRESS, inboxCount: 3,
      });
    }
    if (action === 'mailboxForwardGet') return Promise.resolve(current);
    if (action === 'mailboxForwardSave' && payload) {
      current = { ...current, ...payload, defaultRoleId: payload.defaultRoleId || null };
      return Promise.resolve({ ok: true, state: current });
    }
    if (domain === IPC_DOMAINS.ROLES && action === 'list') {
      return Promise.resolve([
        { roleId: '持衡', displayName: '持衡', profession: '合同审查顾问', description: '', source: 'builtin', memoryCount: 0, lastWork: null },
        { roleId: 'writer', displayName: 'writer', description: '', source: 'user', memoryCount: 0, lastWork: null },
        ...userRoleIds.map((roleId) => ({ roleId, description: '', source: 'user', memoryCount: 0, lastWork: null })),
      ]);
    }
    return Promise.resolve(undefined);
  });
}

function saves() {
  return mockInvokeDomain.mock.calls.filter((call) => call[1] === 'mailboxForwardSave').map((call) => call[2]);
}

describe('MailboxForwardSection on the mailbox card', () => {
  afterEach(() => {
    cleanup();
    mockInvokeDomain.mockReset();
    testLocale.value = 'zh';
    act(() => useAppStore.setState({ language: 'zh' }));
  });

  it('is off by default; turning it on saves the connected address as the only sender', async () => {
    serve({ connectedAddress: ADDRESS, enabled: false, allowedSenders: [ADDRESS], defaultRoleId: null, replyWithResult: false });
    render(React.createElement(MailboxConnectorCard));
    const section = await screen.findByTestId('mailbox-forward');
    const copy = zh.settings.mailboxConnector.forward;
    expect(section.textContent).toContain(copy.title);
    expect(section.textContent).toContain(copy.lead);
    expect(screen.queryByTestId('mailbox-forward-senders')).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: copy.title }));
    await screen.findByTestId('mailbox-forward-senders');
    expect(saves()).toEqual([{ enabled: true, allowedSenders: [ADDRESS], defaultRoleId: '', replyWithResult: false }]);
    expect(screen.getByTestId('mailbox-forward-senders').textContent).toContain(ADDRESS);
    expect(section.textContent).toContain(copy.howTo);
    const picker = screen.getByTestId('mailbox-forward-default-expert') as HTMLSelectElement;
    await waitFor(() => expect([...picker.options].map((option) => option.textContent)).toEqual(['Neo', '持衡', 'writer']));
  });

  it('adds and removes senders, rejects a non-address, and saves the default expert and reply choice', async () => {
    serve({ connectedAddress: ADDRESS, enabled: true, allowedSenders: [ADDRESS], defaultRoleId: null, replyWithResult: false });
    render(React.createElement(MailboxConnectorCard));
    const copy = zh.settings.mailboxConnector.forward;
    const input = await screen.findByTestId('mailbox-forward-sender-input');
    expect(screen.getByText(copy.replyWithResultHint)).toBeTruthy();

    fireEvent.change(input, { target: { value: 'not an address' } });
    fireEvent.click(screen.getByRole('button', { name: copy.addSender }));
    expect((await screen.findByTestId('mailbox-forward-problem')).textContent).toBe(copy.invalidSender);
    expect(saves()).toEqual([]);

    fireEvent.change(input, { target: { value: 'Phone@Example.com' } });
    fireEvent.click(screen.getByRole('button', { name: copy.addSender }));
    await waitFor(() => expect(screen.getByTestId('mailbox-forward-senders').textContent).toContain('phone@example.com'));

    fireEvent.click(screen.getByRole('button', { name: copy.removeSender.replace('{address}', ADDRESS) }));
    await waitFor(() => expect(screen.getByTestId('mailbox-forward-senders').textContent).not.toContain(ADDRESS));

    const picker = screen.getByTestId('mailbox-forward-default-expert') as HTMLSelectElement;
    await waitFor(() => expect(picker.options).toHaveLength(3));
    fireEvent.change(picker, { target: { value: '持衡' } });
    await waitFor(() => expect(picker.value).toBe('持衡'));
    fireEvent.click(screen.getByRole('switch', { name: copy.replyWithResult }));
    await waitFor(() => expect(saves()).toHaveLength(4));
    expect(saves()).toEqual([
      { enabled: true, allowedSenders: [ADDRESS, 'phone@example.com'], defaultRoleId: '', replyWithResult: false },
      { enabled: true, allowedSenders: ['phone@example.com'], defaultRoleId: '', replyWithResult: false },
      { enabled: true, allowedSenders: ['phone@example.com'], defaultRoleId: '持衡', replyWithResult: false },
      { enabled: true, allowedSenders: ['phone@example.com'], defaultRoleId: '持衡', replyWithResult: true },
    ]);
  });

  it('English: every word of the section is English, built-in experts included', async () => {
    testLocale.value = 'en';
    act(() => useAppStore.setState({ language: 'en' }));
    serve({ connectedAddress: ADDRESS, enabled: true, allowedSenders: [ADDRESS], defaultRoleId: '持衡', replyWithResult: true });
    render(React.createElement(MailboxConnectorCard));
    const section = await screen.findByTestId('mailbox-forward');
    const picker = screen.getByTestId('mailbox-forward-default-expert') as HTMLSelectElement;
    await waitFor(() => expect([...picker.options].map((option) => option.textContent)).toEqual(['Neo', 'Chiheng', 'writer']));
    const copy = en.settings.mailboxConnector.forward;
    for (const text of [copy.title, copy.lead, copy.howTo, copy.allowedSenders, copy.defaultExpert, copy.replyWithResult, copy.replyWithResultHint]) {
      expect(section.textContent).toContain(text);
    }
    expect(section.textContent).not.toMatch(CJK);
  });

  it.each(['zh', 'en'] as const)('%s: explains an expert without reply access and saves each immediate fix', async (locale) => {
    testLocale.value = locale;
    act(() => useAppStore.setState({ language: locale }));
    const config = { connectedAddress: ADDRESS, enabled: true, allowedSenders: [ADDRESS], defaultRoleId: 'writer', replyWithResult: true };
    const copy = (locale === 'zh' ? zh : en).settings.mailboxConnector.forward;
    const warning = copy.replyExpertWarning.replace('{expert}', 'writer');
    for (const choice of ['neo', 'expert', 'off']) {
      serve(config);
      const mounted = render(<MailboxConnectorCard />);
      expect(await screen.findByText(warning)).toBeTruthy();
      const select = screen.getByRole<HTMLSelectElement>('combobox', { name: copy.switchReplyExpert });
      expect(Array.from(select.options, (option) => option.textContent)).toEqual([
        copy.switchReplyExpert, copy.defaultExpertNone, locale === 'zh' ? '持衡' : 'Chiheng',
      ]);
      const off = screen.getByRole('button', { name: copy.turnOffReplies });
      if (choice === 'off') fireEvent.click(off);
      else fireEvent.change(select, { target: { value: choice === 'neo' ? 'role:' : 'role:持衡' } });
      await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
      expect(screen.queryByRole('combobox', { name: copy.switchReplyExpert })).toBeNull();
      expect(saves().at(-1)).toEqual({
        enabled: true, allowedSenders: [ADDRESS],
        defaultRoleId: choice === 'neo' ? '' : choice === 'expert' ? '持衡' : 'writer',
        replyWithResult: choice !== 'off',
      });
      mounted.unmount();
    }
  });

  it('shows 周报秘书 without displayName in both default and reply expert pickers', async () => {
    serve({
      connectedAddress: ADDRESS, enabled: true, allowedSenders: [ADDRESS],
      defaultRoleId: '持衡', replyWithResult: true, sendCapableRoleIds: ['周报秘书'],
    }, { connected: true }, ['周报秘书']);
    render(<MailboxConnectorCard />);
    const copy = zh.settings.mailboxConnector.forward;
    const reply = await screen.findByRole<HTMLSelectElement>('combobox', { name: copy.switchReplyExpert });
    const defaultExpert = screen.getByTestId<HTMLSelectElement>('mailbox-forward-default-expert');
    for (const picker of [reply, defaultExpert]) {
      await waitFor(() => {
        const labels = Array.from(picker.options, (option) => option.label);
        expect(labels).toContain('周报秘书');
        expect(labels).not.toContain(copy.expertNameUnavailable);
      });
    }
  });

  it('cannot be turned on while the mailbox needs connecting again', async () => {
    serve({ connectedAddress: ADDRESS, enabled: false, allowedSenders: [ADDRESS], defaultRoleId: null, replyWithResult: false }, { connected: false });
    render(React.createElement(MailboxConnectorCard));
    const section = await screen.findByTestId('mailbox-forward');
    const copy = zh.settings.mailboxConnector.forward;
    expect(section.textContent).toContain(copy.needsMailbox);
    expect((screen.getByRole('switch', { name: copy.title }) as HTMLButtonElement).disabled).toBe(true);
  });
});
