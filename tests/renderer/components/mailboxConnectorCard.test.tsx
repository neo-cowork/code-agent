// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

const CJK = /[\u3400-\u9fff]/;

function cardCopy() {
  return testLocale.value === 'zh' ? zh.settings.mailboxConnector : en.settings.mailboxConnector;
}

function mount() {
  render(React.createElement(MailboxConnectorCard));
}

describe('MailboxConnectorCard', () => {
  afterEach(() => {
    cleanup();
    mockInvokeDomain.mockReset();
    testLocale.value = 'zh';
  });

  it('shows the direct-mailbox explanation before anything is connected', async () => {
    mockInvokeDomain.mockResolvedValue({
      configured: false,
      connected: false,
      needsReconnect: false,
      address: null,
      inboxCount: null,
    });
    mount();
    const card = await screen.findByTestId('mailbox-connector-card');
    expect(card.textContent).toContain(zh.settings.mailboxConnector.title);
    expect(card.textContent).toContain(zh.settings.mailboxConnector.lead);
    expect(card.textContent).toContain(zh.settings.mailboxConnector.hint);
    expect(card.textContent).toContain(zh.settings.mailboxConnector.address);
    expect(card.textContent).toContain(zh.settings.mailboxConnector.authCode);
    expect((screen.getByTestId('mailbox-address') as HTMLInputElement).placeholder).toBe(zh.settings.mailboxConnector.address);
    expect((screen.getByTestId('mailbox-auth-code') as HTMLInputElement).placeholder).toBe(zh.settings.mailboxConnector.authCode);
    expect(screen.queryByTestId('mailbox-status')).toBeNull();
    expect(screen.queryByTestId('mailbox-imap-host')).toBeNull();
  });

  it('hides preset servers, shows other domains, and clears the code after a failure', async () => {
    mockInvokeDomain.mockImplementation((_domain: string, action: string) => {
      if (action === 'mailboxGet') {
        return Promise.resolve({
          configured: false,
          connected: false,
          needsReconnect: false,
          address: null,
          inboxCount: null,
        });
      }
      if (action === 'mailboxConnect') {
        return Promise.resolve({ ok: false, code: 'auth_failed' });
      }
      return Promise.resolve(undefined);
    });
    mount();
    const address = await screen.findByTestId('mailbox-address');
    fireEvent.change(address, { target: { value: 'self@163.com' } });
    expect(screen.queryByTestId('mailbox-imap-host')).toBeNull();
    fireEvent.change(address, { target: { value: 'self@example.com' } });
    expect((screen.getByTestId('mailbox-imap-host') as HTMLInputElement).value).toBe('imap.example.com');
    expect((screen.getByTestId('mailbox-smtp-host') as HTMLInputElement).value).toBe('smtp.example.com');
    expect(screen.getByTestId('mailbox-connector-card').textContent).toContain(zh.settings.mailboxConnector.imapHost);
    expect(screen.getByTestId('mailbox-connector-card').textContent).toContain(zh.settings.mailboxConnector.smtpHost);
    expect((screen.getByTestId('mailbox-imap-host') as HTMLInputElement).placeholder).toBe(zh.settings.mailboxConnector.imapHost);
    expect((screen.getByTestId('mailbox-smtp-host') as HTMLInputElement).placeholder).toBe(zh.settings.mailboxConnector.smtpHost);
    fireEvent.change(address, { target: { value: 'self@163.com' } });
    fireEvent.change(screen.getByTestId('mailbox-auth-code'), { target: { value: 'not-a-login-password' } });
    fireEvent.click(screen.getByTestId('mailbox-connect'));
    const status = await screen.findByTestId('mailbox-status');
    expect(status.textContent).toBe(zh.settings.mailboxConnector.auth_failed);
    expect((screen.getByTestId('mailbox-address') as HTMLInputElement).value).toBe('self@163.com');
    expect((screen.getByTestId('mailbox-auth-code') as HTMLInputElement).value).toBe('');
    expect(status.textContent).not.toMatch(/auth_failed|imapflow|NO \[|\/Users\//);
  });

  it('shows the connected sentence and the English card has no Chinese', async () => {
    mockInvokeDomain.mockImplementation((_domain: string, action: string) => {
      if (action === 'mailboxConnect') {
        return Promise.resolve({ ok: true, messageCount: 12, address: 'self@163.com' });
      }
      return Promise.resolve({
        configured: false,
        connected: false,
        needsReconnect: false,
        address: null,
        inboxCount: null,
      });
    });
    mount();
    fireEvent.change(await screen.findByTestId('mailbox-address'), { target: { value: 'self@163.com' } });
    fireEvent.change(screen.getByTestId('mailbox-auth-code'), { target: { value: 'not-a-login-password' } });
    fireEvent.click(screen.getByTestId('mailbox-connect'));
    const status = await screen.findByTestId('mailbox-status');
    expect(status.textContent).toBe('已连接 · 收件箱 12 封');
    expect(screen.queryByTestId('mailbox-auth-code')).toBeNull();

    cleanup();
    testLocale.value = 'en';
    mockInvokeDomain.mockResolvedValue({
      configured: true,
      connected: true,
      needsReconnect: false,
      address: 'self@163.com',
      inboxCount: 12,
    });
    mount();
    const card = await screen.findByTestId('mailbox-connector-card');
    expect(card.textContent).toContain(en.settings.mailboxConnector.title);
    expect(card.textContent).toContain(en.settings.mailboxConnector.address);
    expect((screen.getByTestId('mailbox-address') as HTMLInputElement).placeholder).toBe(en.settings.mailboxConnector.address);
    expect(card.textContent).toContain('Connected · 12 messages in inbox');
    expect(card.textContent).not.toMatch(CJK);
    expect(card.textContent).toContain(cardCopy().hint);
  });

  it.each([
    ['en', 0, 'Connected · 0 messages in inbox'],
    ['en', 1, 'Connected · 1 message in inbox'],
    ['zh', 1, '已连接 · 收件箱 1 封'],
  ] as const)('counts inbox messages in %s for %i', async (locale, inboxCount, expected) => {
    testLocale.value = locale;
    mockInvokeDomain.mockResolvedValue({
      configured: true,
      connected: true,
      needsReconnect: false,
      address: 'self@163.com',
      inboxCount,
    });
    mount();
    expect((await screen.findByTestId('mailbox-status')).textContent).toBe(expected);
  });

  it('shows needs reconnect when the saved code no longer works', async () => {
    mockInvokeDomain.mockResolvedValue({
      configured: true,
      connected: false,
      needsReconnect: true,
      address: 'self@163.com',
      inboxCount: 12,
    });
    mount();
    const status = await screen.findByTestId('mailbox-status');
    expect(status.textContent).toBe(zh.settings.mailboxConnector.needsReconnect);
    expect((screen.getByTestId('mailbox-address') as HTMLInputElement).value).toBe('self@163.com');
    expect(screen.getByTestId('mailbox-auth-code')).toBeTruthy();
  });
});
