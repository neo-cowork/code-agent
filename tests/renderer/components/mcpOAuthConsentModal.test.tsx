// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { MCPConfigScope } from '../../../src/host/mcp/types';
import type { MCPOAuthConsentRequest } from '../../../src/shared/contract';
import { MCPOAuthConsentModal } from '../../../src/renderer/components/MCPOAuthConsentModal';
import { listOAuthProviderDescriptors } from '../../../src/host/connectors/oauth/providerRegistry';
import { useAppStore } from '../../../src/renderer/stores/appStore';

// Use the built-in registry without reading a user's saved custom service.
vi.mock('../../../src/host/connectors/oauth/connectorOAuthStore', () => ({
  ConnectorOAuthStore: class {
    descriptor() { return undefined; }
  },
}));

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

  describe.each(['zh', 'en'] as const)('%s consent', (language) => {
    const zh = language === 'zh';
    const separator = zh ? '、' : ', ';
    const title = zh ? '授权连接服务' : 'Authorize a connected service';
    const labels = zh
      ? ['服务', '服务地址', '来源', '要的权限', '登录服务', '登录后返回的地址']
      : ['Service', 'Service address', 'Added from', 'Access requested', 'Sign-in service', 'Returns to after sign-in'];
    const read = zh ? '查看内容' : 'View content';
    const write = zh ? '修改内容' : 'Change content';
    const other = zh ? '其他来源' : 'Other source';
    const otherPermissions = zh ? '服务方要求的其他权限' : 'Other permissions requested by the service';
    const defaultAccess = zh ? '服务方默认权限' : "The service's default access";

    function values(overrides: Partial<MCPOAuthConsentRequest>) {
      useAppStore.setState({ language });
      render(<MCPOAuthConsentModal request={makeRequest(overrides)} onClose={vi.fn()} />);
      const dialog = screen.getByRole('dialog');
      if (overrides.kind !== 'connector') {
        expect(within(dialog).getByText(title)).toBeTruthy();
        expect(Array.from(dialog.querySelectorAll('dt'), node => node.textContent)).toEqual(labels);
      }
      return Array.from(dialog.querySelectorAll('dd'), node => node.textContent);
    }

    it.each(['127.0.0.1:49152', 'localhost', 'localhost:8080', '::1', '[::1]', '[::1]:5000'])(
      'identifies this computer and preserves the return address %s',
      (redirectHost) => {
        expect(values({ redirectHost })[5]).toBe(zh ? `这台电脑（${redirectHost}）` : `This computer (${redirectHost})`);
      },
    );

    it('identifies this computer for connector return address 127.0.0.1', () => {
      expect(values({ kind: 'connector', redirectHost: '127.0.0.1' })[5])
        .toBe(zh ? '这台电脑（127.0.0.1）' : 'This computer (127.0.0.1)');
    });

    it('shows the look-alike 127.0.0.1.evil.example unchanged', () => {
      expect(values({ redirectHost: '127.0.0.1.evil.example' })[5]).toBe('127.0.0.1.evil.example');
    });

    const expectedSources = {
      user: zh ? '你自己添加（所有项目可用）' : 'Added by you (all projects)',
      project: zh ? '当前项目文件夹里的设置（可能来自他人共享）' : "This project folder's settings (may come from someone else)",
      builtin: zh ? 'Neo 自带' : 'Built into Neo',
      cloud: zh ? 'Neo 推荐' : 'Recommended by Neo',
      local: zh ? '你在当前项目里的私人设置' : 'Your private settings for this project',
      runtime: zh ? '刚在设置里添加' : 'Just added in Settings',
    } satisfies Record<MCPConfigScope, string>;

    function expectSourceRows(configSource: string, expected: string) {
      expect(values({ configSource, scope: 'read write' })).toEqual([
        'GitHub MCP', 'https://mcp.example.com/mcp', expected, [read, write].join(separator),
        'https://github.com', zh ? '这台电脑（127.0.0.1:49152）' : 'This computer (127.0.0.1:49152)',
      ]);
    }

    it.each(Object.entries(expectedSources))(
      'shows six exact rows for %s and read write without internal labels',
      expectSourceRows,
    );

    it('shows six exact rows with a generic label for unknown-source', () => {
      expectSourceRows('unknown-source', other);
    });

    it('shows generic permission text for unknown scope read:jira-work without leaking raw token', () => {
      const ddValues = values({ scope: 'read:jira-work' });
      expect(ddValues[3]).toBe(otherPermissions);
      expect(screen.getByRole('dialog').textContent).not.toContain('read:jira-work');
    });

    it('groups account scopes, deduplicates phrases and collapses unknown tokens into generic text', () => {
      const ddValues = values({ scope: 'repo  openid\tprofile email read read\nuser:email $& constructor' });
      expect(ddValues[3]).toBe([
        zh ? '你的账号名称和邮箱' : 'Your account name and email', read,
        otherPermissions,
      ].join(separator));
      const dialogText = screen.getByRole('dialog').textContent ?? '';
      for (const raw of ['repo', 'user:email', '$&', 'constructor']) {
        expect(dialogText).not.toContain(raw);
      }
    });

    it('shows generic source and default access for missing source and empty scope', () => {
      expect(values({ configSource: undefined, scope: '' }).slice(2, 4)).toEqual([other, defaultAccess]);
    });

    it('uses generic connector action and default access for blank scope', () => {
      expect(values({ kind: 'connector', configSource: 'unknown.action', scope: '  ' }).slice(2, 4))
        .toEqual([zh ? '连接这项服务' : 'Connect this service', defaultAccess]);
    });

    it('uses generic connector action and generic permission text for unknown connector scope', () => {
      const ddValues = values({ kind: 'connector', configSource: 'unknown.action', scope: 'read:jira-work' });
      expect(ddValues.slice(2, 4)).toEqual([zh ? '连接这项服务' : 'Connect this service', otherPermissions]);
      const dialogText = screen.getByRole('dialog').textContent ?? '';
      expect(dialogText).not.toContain('unknown.action');
      expect(dialogText).not.toContain('read:jira-work');
    });

    const calendar = zh ? '查看和管理日历日程' : 'View and manage calendar events';
    const meeting = zh ? '创建会议' : 'Create meetings';
    const send = zh ? '以你的身份发消息' : 'Send messages as you';
    const actions = new Map([
      ['calendar.events', calendar], ['meeting.create', meeting], ['message.send-as-user', send],
      ['http.request', zh ? '访问这项服务' : 'Access this service'],
    ]);
    const permissions = new Map([
      ['https://www.googleapis.com/auth/calendar.events', calendar], ['meeting', meeting],
      ['im:message.send_as_user', send], ['im:message', zh ? '收发消息' : 'Read and send messages'],
      ['offline_access', zh ? '保持登录' : 'Stay signed in'],
    ]);
    const cases = listOAuthProviderDescriptors().flatMap(provider => {
      const entries = Object.entries(provider.scopes);
      if (provider.httpRequestScope !== undefined) entries.push(['http.request', provider.httpRequestScope]);
      return entries;
    });
    cases.push(['http.request', '']);
    it.each(cases)('maps connector action %s and every descriptor permission [%s]', (configSource, scope) => {
      expect(actions.has(configSource)).toBe(true);
      const phrases = (scope.match(/\S+/g) ?? []).map(token => {
        expect(permissions.has(token), token).toBe(true);
        return permissions.get(token);
      });
      expect(values({ kind: 'connector', configSource, scope }).slice(2, 4)).toEqual([
        actions.get(configSource), [...new Set(phrases)].join(separator) || defaultAccess,
      ]);
    });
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
    expect(screen.getByText("The service's default access")).toBeTruthy();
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
    const address = within(dialog).getByText(
      language === 'zh' ? '这台电脑（127.0.0.1:49152）' : 'This computer (127.0.0.1:49152)',
      { selector: 'dd' },
    );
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
