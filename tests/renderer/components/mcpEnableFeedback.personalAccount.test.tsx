// @vitest-environment jsdom
import { LostLoginCard } from '../../../src/renderer/components/features/chat/lostLoginCard';
import { localizeMcpServerError } from '../../../src/renderer/utils/connectorCardPresentation';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const mocks = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en', invokeDomain: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: mocks.language === 'en' ? en : zh, language: mocks.language }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invokeDomain: mocks.invokeDomain } }));

import { WorkbenchCapabilitySheetLite } from '../../../src/renderer/components/workbench/WorkbenchCapabilitySheetLite';
import { buildWorkbenchMcpRegistryItem } from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { WPS_PERSONAL_SIGN_IN_ERRORS } from '../../../src/shared/constants';
import { MCP_SIGN_IN_REQUIRED_ERROR_PREFIX } from '../../../src/shared/ipc/schemas/mcp';
import { McpEnableFeedback, useMcpEnable } from '../../../src/renderer/components/features/settings/tabs/McpEnableFeedback';

const onComplete = vi.fn();
function Card() {
  const { states, toggle } = useMcpEnable(onComplete);
  return (
    <>
      <button type="button" onClick={() => { void toggle('kdocs', true); }}>switch</button>
      <McpEnableFeedback state={states.kdocs} oauth onCancel={() => {}} onRetry={() => { void toggle('kdocs', true); }} />
    </>
  );
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('signing in to Kingsoft Docs with a business account', () => {
  it.each([
    ['zh', zh, '个人账号'],
    ['en', en, 'personal account'],
  ] as const)('explains it in %s and keeps the sign-in button', async (language, copy, advice) => {
    mocks.language = language;
    mocks.invokeDomain.mockResolvedValue({ success: true, status: 'personal_account_required' });
    render(<Card />);
    await act(async () => { fireEvent.click(screen.getByText('switch')); });

    const message = screen.getByRole('status').textContent;
    expect(message).toBe(copy.settings.mcpPersonalAccount.required);
    expect(message).toContain(advice);
    expect(onComplete).toHaveBeenCalledWith('kdocs', false);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.settings.mcp.management.enableSignInRetry })); });
    expect(mocks.invokeDomain).toHaveBeenCalledTimes(2);
  });
});

describe('a Reconnect that ends without a sign-in', () => {
  it.each([
    ['zh', zh, WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED, 'reconnectIncomplete'],
    ['en', en, WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED, 'reconnectIncomplete'],
    ['zh', zh, WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT, 'reconnectRequired'],
    ['en', en, WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT, 'reconnectRequired'],
  ] as const)('is explained in %s, without the internal code', (language, copy, error, key) => {
    mocks.language = language;
    const capability = buildWorkbenchMcpRegistryItem({
      kind: 'mcp', id: 'kdocs', label: 'kdocs', selected: false, enabled: true,
      transport: 'http-streamable', status: 'disconnected', toolCount: 0, resourceCount: 0,
    });
    render(<WorkbenchCapabilitySheetLite isOpen capability={capability} runningActionKey={null} actionError={error}
      onQuickAction={async () => undefined} onClose={() => undefined} />);
    expect(screen.getByRole('alert').textContent).toBe(copy.settings.mcpPersonalAccount[key]);
    expect(screen.getByRole('dialog').textContent).not.toContain('wps-sign-in');
  });
});

describe('recent actions in the Kingsoft Docs sheet', () => {
  it.each([
    ['zh', zh, '读取单元格 3x · 修改单元格 2x · 其他操作'],
    ['en', en, 'Read cells 3x · Edit cells 2x · Other action'],
  ] as const)('are named in %s instead of showing tool names', (language, copy, summary) => {
    mocks.language = language;
    const topActions = [
      { label: 'sheet.get_range_data', count: 3 }, { label: 'sheet.update_range_data', count: 1 },
      { label: 'sheet.range_data_batch_update', count: 1 }, { label: 'some.new_tool', count: 1 },
    ];
    const renderSheet = (id: string) => render(<WorkbenchCapabilitySheetLite isOpen runningActionKey={null}
      capability={buildWorkbenchMcpRegistryItem({
        kind: 'mcp', id, label: id, selected: false, enabled: true, authMode: 'oauth', hasOAuthTokens: true,
        transport: 'http-streamable', status: 'connected', toolCount: 242, resourceCount: 0,
      })}
      historyItem={{ kind: 'mcp', id, label: id, count: 6, lastUsed: 1, topActions }}
      onQuickAction={async () => undefined} onClose={() => undefined} />);

    renderSheet('kdocs');
    expect(screen.getByText(`${copy.capabilitySheet.latest}: ${summary}`)).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/sheet\.|some\.new_tool/);
    cleanup();
    // Another connector is left as it was.
    renderSheet('deepwiki');
    expect(screen.getByRole('dialog').textContent).toContain('sheet.get_range_data 3x');
  });
});

describe('a connector whose browser sign-in is gone', () => {
  it.each([['zh', zh], ['en', en]] as const)('offers a new sign-in in %s and hides the internal error', async (language, copy) => {
    mocks.language = language;
    useAppStore.setState({ language });
    const onQuickAction = vi.fn(async () => undefined);
    const capability = buildWorkbenchMcpRegistryItem({
      kind: 'mcp', id: 'kdocs', label: 'kdocs', selected: false, enabled: true, authMode: 'oauth', hasOAuthTokens: false,
      configuredAuth: 'wps-personal',
      transport: 'http-streamable', status: 'error', toolCount: 0, resourceCount: 0,
      error: `${MCP_SIGN_IN_REQUIRED_ERROR_PREFIX}: Unauthorized`,
    });
    render(<WorkbenchCapabilitySheetLite isOpen capability={capability} runningActionKey={null}
      onQuickAction={onQuickAction} onClose={() => undefined} />);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/oauth-authorization-required|Unauthorized/);
    fireEvent.click(screen.getByRole('button', { name: copy.capabilitySheet.quick.authorize }));
    expect(onQuickAction).toHaveBeenCalledWith(capability, expect.objectContaining({ kind: 'retry_mcp' }));
  });
});

describe('browser sign-in recovery', () => {
  it('keeps standard OAuth on the settings path even if the server is named kdocs', () => {
    mocks.language = 'en';
    useAppStore.setState({ language: 'en' });
    const onQuickAction = vi.fn(async () => undefined);
    const capability = buildWorkbenchMcpRegistryItem({
      kind: 'mcp', id: 'kdocs', label: 'kdocs', selected: false, enabled: true,
      authMode: 'oauth', configuredAuth: 'oauth', transport: 'http-streamable',
      status: 'error', toolCount: 0, resourceCount: 0, error: `${MCP_SIGN_IN_REQUIRED_ERROR_PREFIX}: Unauthorized`,
    });
    render(<WorkbenchCapabilitySheetLite isOpen capability={capability} runningActionKey={null}
      onQuickAction={onQuickAction} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: en.capabilitySheet.quick.authorize }));
    expect(onQuickAction).toHaveBeenCalledWith(capability, expect.objectContaining({ kind: 'open_mcp_settings' }));
  });

  it('keeps untranslated Chinese reconnect details out of the English card', () => {
    mocks.language = 'en';
    render(<LostLoginCard name="Kingsoft Docs" entry={{
      sessionId: 'session', connectorId: 'kdocs', source: 'selected', reason: 'lost_login', status: 'pending',
      gaveUp: false, polls: 0, lostCode: 'mcp_oauth_authorization_required',
      reauth: { state: 'failed', error: '用户取消了授权' },
    }} />);
    expect(screen.getByTestId('connector-required-reauth-error').textContent).toBe(en.connectorRequired.reconnectFailed);
  });

  it.each([['zh', zh], ['en', en]] as const)('explains failed reauthorization in chat and settings in %s', (language, copy) => {
    mocks.language = language;
    render(<LostLoginCard name="Kingsoft Docs" entry={{
      sessionId: 'session', connectorId: 'kdocs', source: 'selected', reason: 'lost_login', status: 'pending',
      gaveUp: false, polls: 0, lostCode: 'mcp_oauth_authorization_required',
      reauth: { state: 'failed', error: WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT },
    }} />);
    expect(screen.getByTestId('connector-required-reauth-error').textContent).toBe(copy.settings.mcpPersonalAccount.reconnectRequired);
    const labels = copy.settings.mcp.grid.cardStatus;
    expect(localizeMcpServerError(`${MCP_SIGN_IN_REQUIRED_ERROR_PREFIX}: Unauthorized`, labels)).toBe(labels.signInRequired);
  });
});
