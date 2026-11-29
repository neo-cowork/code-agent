// @vitest-environment jsdom
// ============================================================================
// ExternalMcpSyncSection renderer 测试（N-EXTHISTORY-IMPORT-SYNC-CONTENT-REST2）
// ============================================================================

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { McpSyncConfirmResult, McpSyncMode, McpSyncState } from '../../../../src/shared/contract/externalImport';
import { IPC_DOMAINS } from '../../../../src/shared/ipc/domains';

const invokeDomain = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/renderer/services/ipcService', () => ({
  default: {
    isAvailable: () => false,
    invoke: vi.fn(),
    invokeDomain,
    on: () => () => {},
    off: vi.fn(),
  },
}));

import { ExternalMcpSyncSection } from '../../../../src/renderer/components/features/settings/tabs/ExternalMcpSyncSection';
import { useAppStore } from '../../../../src/renderer/stores/appStore';

beforeEach(() => {
  invokeDomain.mockReset();
  useAppStore.setState({ language: 'zh' });
});

afterEach(cleanup);

function pendingState(overrides: Partial<McpSyncState> = {}): McpSyncState {
  return {
    mode: 'on',
    available: true,
    pending: [
      {
        itemId: 'hash-nonce',
        sourceId: 'cursor',
        name: 'nonce-srv',
        kind: 'stdio',
        commandSummary: 'node /opt/nonce.mjs',
        neededEnvKeys: [],
      },
      {
        itemId: 'hash-secret',
        sourceId: 'cursor',
        name: 'secret-probe',
        kind: 'stdio',
        commandSummary: 'node /opt/probe.mjs',
        neededEnvKeys: ['PROBE_API_TOKEN'],
      },
    ],
    lastRun: { at: 1, pending: 2, keptNeo: 0 },
    ...overrides,
  };
}

describe('ExternalMcpSyncSection', () => {
  it('② renders unavailable before first MCP import (zh and en)', async () => {
    invokeDomain.mockResolvedValue({ mode: 'off', available: false, pending: [] } satisfies McpSyncState);
    render(<ExternalMcpSyncSection />);

    const status = await screen.findByTestId('external-mcp-sync-status');
    expect(status.textContent).toBe('先导入一次 MCP 服务器才能打开');
    const toggle = screen.getByRole('switch', { name: '保持 MCP 服务器同步' });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    cleanup();
    useAppStore.setState({ language: 'en' });
    render(<ExternalMcpSyncSection />);
    const enStatus = await screen.findByTestId('external-mcp-sync-status');
    expect(enStatus.textContent).toBe('Import MCP servers once before turning this on');
    const enToggle = screen.getByRole('switch', { name: 'Keep MCP servers in sync' });
    expect((enToggle as HTMLButtonElement).disabled).toBe(true);
  });

  it('② turning switch off transitions to paused state', async () => {
    invokeDomain.mockImplementation(async (_domain: string, action: string, payload?: { mode?: McpSyncMode }) => {
      if (action === 'getMcpSync') return pendingState({ pending: [] });
      if (action === 'setMcpSync') {
        return { mode: payload?.mode ?? 'off', available: true, pending: [] } satisfies McpSyncState;
      }
      return [];
    });

    render(<ExternalMcpSyncSection />);
    await waitFor(() => {
      expect(screen.getByTestId('external-mcp-sync-status').textContent).toBe('已开启，没有新 MCP 服务器');
    });

    fireEvent.click(screen.getByRole('switch', { name: '保持 MCP 服务器同步' }));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.AGENT_ENGINE, 'setMcpSync', { mode: 'paused' });
      expect(screen.getByTestId('external-mcp-sync-status').textContent).toBe('已暂停，已经添加的服务器保留');
    });
  });

  it('③ lists pending servers, shows command confirm dialog, confirms enabled and needs-key rows, and dismisses', async () => {
    invokeDomain.mockImplementation(async (_domain: string, action: string, payload?: { itemId?: string }) => {
      if (action === 'getMcpSync') {
        return pendingState({ lastRun: { at: 1, pending: 2, keptNeo: 1 } });
      }
      if (action === 'confirmMcpSyncItem') {
        if (payload?.itemId === 'hash-nonce') {
          return {
            added: true,
            enabled: true,
            neededEnvKeys: [],
            state: pendingState({ pending: pendingState().pending.slice(1) }),
          } satisfies McpSyncConfirmResult;
        }
        return {
          added: true,
          enabled: false,
          neededEnvKeys: ['PROBE_API_TOKEN'],
          state: pendingState({ pending: [] }),
        } satisfies McpSyncConfirmResult;
      }
      if (action === 'dismissMcpSyncItem') {
        return pendingState({ pending: [] });
      }
      return [];
    });

    render(<ExternalMcpSyncSection />);
    await screen.findByTestId('external-mcp-sync-list');
    expect(screen.getByTestId('external-mcp-sync-kept-neo').textContent).toContain('保留了 Neo 的设置');

    // Click "添加并启用" on nonce-srv -> confirm dialog shows full command
    const nonceRow = screen.getByTestId('external-mcp-sync-row-cursor-nonce-srv');
    const addButtons = screen.getAllByRole('button', { name: '添加并启用' });
    fireEvent.click(addButtons[0]);

    const dialogContent = await screen.findByTestId('external-mcp-sync-confirm-content');
    expect(dialogContent.textContent).toContain('node /opt/nonce.mjs');
    expect(screen.getByText('在电脑上运行这个命令？')).toBeTruthy();

    // Confirm once -> calls confirmMcpSyncItem (no second dialog)
    const confirmBtns = screen.getAllByRole('button', { name: '添加并启用' });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.AGENT_ENGINE, 'confirmMcpSyncItem', { itemId: 'hash-nonce' });
      expect(nonceRow.textContent).toContain('已添加并启用');
    });

    // Click "添加并启用" on secret-probe -> shows PROBE_API_TOKEN warning in dialog and after confirm
    const secretRow = screen.getByTestId('external-mcp-sync-row-cursor-secret-probe');
    fireEvent.click(screen.getByRole('button', { name: '添加并启用' }));
    const secretDialog = await screen.findByTestId('external-mcp-sync-confirm-content');
    expect(secretDialog.textContent).toContain('PROBE_API_TOKEN');

    const confirmBtns2 = screen.getAllByRole('button', { name: '添加并启用' });
    fireEvent.click(confirmBtns2[confirmBtns2.length - 1]);

    await waitFor(() => {
      expect(secretRow.textContent).toContain('已添加（未启用），需要先补 PROBE_API_TOKEN');
    });
  });

  it('dismisses a pending server with "Not now" without opening confirm dialog', async () => {
    invokeDomain.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'getMcpSync') return pendingState({ pending: [pendingState().pending[0]] });
      if (action === 'dismissMcpSyncItem') return pendingState({ pending: [] });
      return [];
    });

    render(<ExternalMcpSyncSection />);
    await screen.findByTestId('external-mcp-sync-list');

    fireEvent.click(screen.getByRole('button', { name: '暂不添加' }));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.AGENT_ENGINE, 'dismissMcpSyncItem', { itemId: 'hash-nonce' });
      expect(screen.getByTestId('external-mcp-sync-row-cursor-nonce-srv').textContent).toContain('已忽略');
    });
  });
});
