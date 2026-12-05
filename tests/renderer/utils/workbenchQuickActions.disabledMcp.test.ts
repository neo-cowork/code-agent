import { describe, expect, it } from 'vitest';
import { buildWorkbenchMcpRegistryItem, getWorkbenchCapabilityBlockedState } from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import { getWorkbenchCapabilityQuickActions } from '../../../src/renderer/utils/workbenchQuickActions';

const disconnectedServer = {
  kind: 'mcp',
  id: 'github',
  label: 'GitHub',
  status: 'disconnected',
  transport: 'stdio',
  toolCount: 0,
  resourceCount: 0,
} as const;

const openSettings = { kind: 'open_mcp_settings', label: '打开设置', emphasis: 'primary' };

describe.each([
  { entry: 'selected capability', selected: true, options: undefined },
  { entry: 'unselected detail sheet', selected: false, options: { includeUnselected: true } },
])('MCP quick actions for a $entry', ({ selected, options }) => {
  it('offers only settings for a disabled server with mcp_disconnected', () => {
    const item = buildWorkbenchMcpRegistryItem({ ...disconnectedServer, selected, enabled: false });

    expect(getWorkbenchCapabilityBlockedState(item)?.code).toBe('mcp_disconnected');
    expect(getWorkbenchCapabilityQuickActions(item, options)).toEqual([openSettings]);
  });

  it('offers only settings for a disabled server with mcp_error', () => {
    const item = buildWorkbenchMcpRegistryItem({ ...disconnectedServer, selected, enabled: false });

    expect(getWorkbenchCapabilityQuickActions({
      ...item,
      blockedReason: { code: 'mcp_error', detail: 'Connection closed', hint: 'Open settings', severity: 'error' },
    }, options)).toEqual([openSettings]);
  });

  it('keeps reconnect and settings for an enabled disconnected server', () => {
    const item = buildWorkbenchMcpRegistryItem({ ...disconnectedServer, selected, enabled: true });

    expect(getWorkbenchCapabilityQuickActions(item, options).map((action) => action.kind))
      .toEqual(['retry_mcp', 'open_mcp_settings']);
  });

  it('keeps OAuth sign-out and offers settings instead of reauthorization when disabled', () => {
    const item = buildWorkbenchMcpRegistryItem({
      ...disconnectedServer, selected, enabled: false, status: 'error',
      authMode: 'oauth', hasOAuthTokens: true, error: 'Authentication failed: invalid_token',
    });

    expect(getWorkbenchCapabilityQuickActions(item, options)).toEqual([
      openSettings,
      { kind: 'sign_out_mcp', label: '退出授权', emphasis: 'secondary' },
    ]);
  });
});
