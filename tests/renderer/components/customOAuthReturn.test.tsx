// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaaSConnectorsSection } from '../../../src/renderer/components/features/settings/sections/SaaSConnectorsSection';
import { OAUTH_LOOPBACK_REDIRECT } from '../../../src/shared/constants/oauthLoopback';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const invokeDomain = vi.hoisted(() => vi.fn());
const useInChat = vi.hoisted(() => vi.fn());
const uiLang = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: uiLang.value === 'en' ? en : zh, language: uiLang.value }),
}));

vi.mock('../../../src/renderer/hooks/useConnectorInChat', () => ({
  useConnectorInChat: () => useInChat,
}));

const engineeringWords = /\b(connectors?|hosts?|tokens?|mcp|saas|native|loopback|http_request)\b|连接器/i;

beforeEach(() => {
  window.localStorage.clear();
  uiLang.value = 'zh';
  let saved: string | undefined;
  invokeDomain.mockImplementation(async (_domain: string, action: string, input) => {
    if (action === 'oauthSaveDescriptor') saved = input.loopbackRedirectUriSupport;
    if (action !== 'oauthStatus' || !saved) return [];
    return [{
      id: 'custom-oauth',
      displayName: 'accounts.example.com',
      clientIdConfigured: true,
      requiresClientSecret: false,
      clientSecretConfigured: false,
      connected: false,
      authMode: 'oauth',
      loopbackRedirectUriSupport: saved,
    }];
  });
});

afterEach(cleanup);

async function openForm() {
  render(<SaaSConnectorsSection />);
  fireEvent.click(await screen.findByTestId('saas-custom-oauth-toggle'));
  return screen.getByTestId('saas-custom-loopback-support') as HTMLSelectElement;
}

describe('custom sign-in return', () => {
  it.each(['zh', 'en'] as const)('starts unconfirmed and explains the registered address in %s', async (lang) => {
    uiLang.value = lang;
    const select = await openForm();
    expect(select.value).toBe('pending-verification');
    const help = screen.getByTestId('saas-custom-loopback-help');
    expect(select.getAttribute('aria-describedby')).toBe(help.id);
    expect(help.querySelector('code')?.textContent).toBe(OAUTH_LOOPBACK_REDIRECT.address());
    expect(help.textContent).toContain('http://127.0.0.1/callback');
    expect(help.textContent).toContain('http://127.0.0.1:51234/callback');
    expect(help.textContent).toMatch(lang === 'zh' ? /桌面应用.*任意端口.*固定端口.*不能/ : /desktop app.*any port.*No.*fixed port/);
    expect(help.textContent).not.toMatch(engineeringWords);
  });

  it.each([false, true])('offers connection only with explicit confirmation (confirmed=%s)', async (confirmed) => {
    const select = await openForm();
    fireEvent.change(screen.getByTestId('saas-custom-authorize-url'), {
      target: { value: 'https://accounts.example.com/authorize' },
    });
    fireEvent.change(screen.getByTestId('saas-custom-token-url'), {
      target: { value: 'https://accounts.example.com/credentials' },
    });
    fireEvent.change(screen.getByTestId('saas-custom-client-id'), { target: { value: 'example-app' } });
    if (confirmed) fireEvent.change(select, { target: { value: 'confirmed' } });
    fireEvent.click(screen.getByTestId('saas-custom-save'));

    const detail = await screen.findByTestId('saas-detail-custom-oauth');
    const connect = screen.queryByTestId('saas-connect-custom-oauth');
    if (confirmed) {
      expect(connect).toBeTruthy();
    } else {
      const text = zh.settings.saasConnectors;
      expect(screen.getByTestId('saas-connector-custom-oauth').textContent).toContain(text.badges.unavailable);
      expect(detail.textContent).toContain(text.details.signInReturnUnconfirmed);
      expect(connect).toBeNull();
    }
  });
});
