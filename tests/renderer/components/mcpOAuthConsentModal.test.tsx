// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { MCPOAuthConsentRequest } from '../../../src/shared/contract';
import { MCPOAuthConsentModal } from '../../../src/renderer/components/MCPOAuthConsentModal';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const { invokeMock, invokeDomainMock } = vi.hoisted(() => ({
  invokeMock: vi.fn().mockResolvedValue(undefined),
  invokeDomainMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: invokeMock,
    invokeDomain: invokeDomainMock,
  },
  invokeDomain: invokeDomainMock,
}));

function makeRequest(overrides: Partial<MCPOAuthConsentRequest> = {}): MCPOAuthConsentRequest {
  return {
    requestId: 'consent-123',
    serverName: 'GitHub MCP',
    serverUrl: 'https://mcp.example.com/mcp',
    configSource: 'project',
    scope: 'repo user:email',
    authorizationServer: 'https://github.com',
    redirectHost: '127.0.0.1:49152',
    ...overrides,
  };
}

describe('MCPOAuthConsentModal', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'en' });
    invokeMock.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders the MCP consent field labels in zh', () => {
    useAppStore.setState({ language: 'zh' });
    render(<MCPOAuthConsentModal request={makeRequest()} onClose={vi.fn()} />);

    const fields = zh.settings.mcp.oauthConsent.fields;
    expect(fields.serverUrl).toBe('服务器地址');
    expect(fields.scope).toBe('授权范围');
    expect(screen.getByText('服务器地址')).toBeTruthy();
    expect(screen.getByText('授权范围')).toBeTruthy();
    expect(screen.getByText(fields.serverUrl)).toBeTruthy();
    expect(screen.getByText(fields.scope)).toBeTruthy();
    expect(screen.getByText('https://mcp.example.com/mcp')).toBeTruthy();
    expect(screen.getByText('repo user:email')).toBeTruthy();
  });

  it('renders the six required consent fields with literal values', () => {
    render(<MCPOAuthConsentModal request={makeRequest()} onClose={vi.fn()} />);

    expect(screen.getByText('Server')).toBeTruthy();
    expect(screen.getByText('Canonical URL')).toBeTruthy();
    expect(screen.getByText('Config source')).toBeTruthy();
    expect(screen.getByText('Scope')).toBeTruthy();
    expect(screen.getByText('Authorization server')).toBeTruthy();
    expect(screen.getByText('Redirect address')).toBeTruthy();
    expect(screen.getByText('GitHub MCP')).toBeTruthy();
    expect(screen.getByText('https://mcp.example.com/mcp')).toBeTruthy();
    expect(screen.getByText('project')).toBeTruthy();
    expect(screen.getByText('repo user:email')).toBeTruthy();
    expect(screen.getByText('https://github.com')).toBeTruthy();
    expect(screen.getByText('127.0.0.1:49152')).toBeTruthy();
  });

  it('keeps empty configSource and scope rows visible with placeholders', () => {
    render(
      <MCPOAuthConsentModal
        request={makeRequest({ configSource: undefined, scope: '' })}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('Config source')).toBeTruthy();
    expect(screen.getByText('Scope')).toBeTruthy();
    expect(screen.getAllByText('-')).toHaveLength(2);
  });

  it('reuses the same consent modal shape for a SaaS connector before browser authorization', () => {
    render(<MCPOAuthConsentModal request={makeRequest({
      kind: 'connector',
      serverName: 'accounts.example.com',
      serverUrl: 'https://accounts.example.com/oauth/authorize',
      configSource: 'http.request',
      scope: '',
    })} onClose={vi.fn()} />);

    expect(screen.getByText('Confirm sign-in')).toBeTruthy();
    expect(screen.getByText('Service')).toBeTruthy();
    expect(screen.getByText('Provider default scope')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm and open browser' })).toBeTruthy();
  });

  it.each([
    ['zh', '登录后返回的地址'],
    ['en', 'Address to return to after sign-in'],
  ] as const)('labels the online-service sign-in return address in %s', (language, label) => {
    useAppStore.setState({ language });
    render(<MCPOAuthConsentModal request={makeRequest({
      kind: 'connector',
      serverName: 'Example service',
      serverUrl: 'https://accounts.example.com/sign-in',
      configSource: 'Send a message',
    })} onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    const address = within(dialog).getByText('127.0.0.1:49152', { selector: 'dd' });
    expect(address.previousElementSibling?.textContent).toBe(label);
    expect(dialog.textContent).not.toMatch(/\b(?:connectors?|hosts?|tokens?|MCP|SaaS|Loopback)\b|连接器/i);
  });

  it('invokes authorize consent payload and closes', async () => {
    const onClose = vi.fn();
    render(<MCPOAuthConsentModal request={makeRequest()} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        IPC_CHANNELS.MCP_OAUTH_CONSENT_RESPONSE,
        { requestId: 'consent-123', action: 'authorize' },
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('invokes decline consent payload and closes', async () => {
    const onClose = vi.fn();
    render(<MCPOAuthConsentModal request={makeRequest()} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        IPC_CHANNELS.MCP_OAUTH_CONSENT_RESPONSE,
        { requestId: 'consent-123', action: 'decline' },
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('closes connector consent with a timeout response after two minutes', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<MCPOAuthConsentModal request={makeRequest({ kind: 'connector' })} onClose={onClose} />);

    await vi.advanceTimersByTimeAsync(120_000);

    expect(invokeMock).toHaveBeenCalledWith(
      IPC_CHANNELS.MCP_OAUTH_CONSENT_RESPONSE,
      { requestId: 'consent-123', action: 'timeout' },
    );
    await vi.runAllTicks();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
