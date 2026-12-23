// @vitest-environment jsdom
// Evidence class: hermetic-protocol. The real connectors page, catalog dialog, add dialog and status hooks; only the
// host is faked. Follows a user from the Kingsoft Docs card to its switch without leaving the page.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const host = vi.hoisted(() => ({ states: [] as unknown[] }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: () => () => undefined,
    invokeDomain: vi.fn(async (_domain: string, action: string) => (
      action === 'getServerStates' ? [...host.states] : action.startsWith('list') ? [] : null
    )),
  },
}));
vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode: () => false }));
vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({ WebModeBanner: () => null }));
vi.mock('../../../src/renderer/components/features/settings/sections/localBridge', () => ({ LocalBridgeSection: () => null }));
vi.mock('../../../src/renderer/components/features/settings/sections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/components/features/settings/sections')>()),
  SaaSConnectorsSection: () => null,
  NativeConnectorsSection: () => null,
}));

import { MCPSettings } from '../../../src/renderer/components/features/settings/tabs/MCPSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const scrollIntoView = vi.fn(function (this: HTMLElement) { return this.dataset.testid; });

beforeEach(() => {
  host.states = [];
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  window.domainAPI = {
    invoke: vi.fn(async (_domain: string, action: string, payload?: { config: { name: string } }) => {
      if (action !== 'addServer') return { success: false };
      host.states = [{
        config: { name: payload!.config.name, type: 'http-streamable', enabled: false },
        status: 'disconnected', toolCount: 0, resourceCount: 0, authMode: 'oauth', hasOAuthTokens: false,
      }];
      return { success: true, data: {} };
    }),
  } as unknown as typeof window.domainAPI;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('adding Kingsoft Docs from the catalog', () => {
  it.each([['zh', zh, '金山文档'], ['en', en, 'Kingsoft Docs']] as const)(
    'in %s: the add dialog replaces the details, and Save shows the new card with its switch',
    async (language, copy, name) => {
      useAppStore.setState({ language, settingsCapabilityFocus: null });
      render(<MCPSettings />);
      fireEvent.click(await screen.findByTestId('mcp-discover-card-kdocs'));
      fireEvent.click(screen.getByTestId('mcp-discover-add-kdocs'));

      // One dialog only: nothing is left on top of the Save button.
      const editor = screen.getByRole('dialog');
      expect(within(editor).getByText(copy.settings.mcp.editor.title)).toBeTruthy();
      fireEvent.click(within(editor).getByRole('button', { name: copy.settings.mcp.editor.save }));

      const card = await screen.findByTestId('mcp-connector-card-kdocs');
      expect(within(card).getByText(name)).toBeTruthy();
      expect(within(card).getByRole('switch').getAttribute('aria-checked')).toBe('false');
      expect(screen.queryByTestId('mcp-discover-card-kdocs')).toBeNull();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(scrollIntoView.mock.results.map(({ value }) => value as string)).toContain('mcp-connector-card-kdocs');
      expect(screen.getByRole('status').textContent).toContain(name);
    },
  );
});
