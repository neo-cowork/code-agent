// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

import { buildConfigScopeSummary } from '../../../src/host/ipc/workspaceConfigScope';
import { getProjectConfigDir } from '../../../src/host/config/configPaths';

const fault = vi.hoisted(() => ({ unreadable: '', attempts: 0 }));
vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === fault.unreadable) {
        fault.attempts += 1;
        throw Object.assign(new Error('access denied'), { code: 'EACCES' });
      }
      return fs.readFile(...args);
    },
  };
});

const invokeDomain = vi.hoisted(() => vi.fn());
const pickWorkingDirectory = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));
vi.mock('../../../src/renderer/services/workingDirectoryPicker', () => ({
  pickWorkingDirectory,
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => ({
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    runRepairAction: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/utils/platform', () => ({
  getDesktopShellLabel: () => 'Tauri',
  isWebMode: () => false,
}));

import { WorkspaceSettings } from '../../../src/renderer/components/features/settings/tabs/WorkspaceSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const folder = '/project/a';
const next = '/project/b';
const clean = /The current project config did not match/;
const success = 'No obvious sharing risk found';

function summary(scannedFiles: number, status = 'clear') {
  return {
    layers: [], writeRecommendations: [],
    safetyScan: {
      status, targets: [{ scannedFiles }], findings: [],
      totalFindings: 0, criticalCount: 0, warningCount: 0,
    },
  };
}

const scan = vi.fn();
beforeEach(() => {
  useAppStore.setState({ language: 'en', workingDirectory: folder });
  scan.mockResolvedValue(summary(1));
  invokeDomain.mockImplementation(async (domain, action, payload) => {
    if (domain !== IPC_DOMAINS.WORKSPACE) return null;
    if (action === 'listRecent') return [next];
    if (action === 'getConfigScope') return scan(payload);
    return null;
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function expectFolder(workingDirectory: string) {
  expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'getConfigScope', { workingDirectory });
}

describe('WorkspaceSettings config scope', () => {
  it('scans the store folder when the host has none and shows green only after scanning files', async () => {
    render(<WorkspaceSettings />);
    expect(await screen.findByText(clean)).toBeTruthy();
    expectFolder(folder);
    expect(screen.getByText(success).className).toContain('text-badge-success');
  });

  it('refetches on store changes and ignores the late previous scan', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof summary>>();
    scan.mockReturnValueOnce(pending.promise).mockResolvedValue(summary(0));
    render(<WorkspaceSettings />);
    await waitFor(() => expectFolder(folder));
    act(() => useAppStore.setState({ workingDirectory: next }));
    await screen.findByText('No files');
    expectFolder(next);
    await act(async () => { pending.resolve(summary(2)); });
    expect(screen.getByText('No files')).toBeTruthy();
    expect(screen.queryByText(clean)).toBeNull();
  });

  it('checks the selected folder after switching, picking and refreshing', async () => {
    pickWorkingDirectory.mockResolvedValue('/picked');
    render(<WorkspaceSettings />);
    await screen.findByText(clean);
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    await waitFor(() => expectFolder(next));
    fireEvent.click(screen.getByRole('button', { name: 'Choose directory' }));
    await waitFor(() => expectFolder('/picked'));
    scan.mockResolvedValue(summary(0));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('No files');
  });

  it.each([
    ['no_workspace', 'No workspace selected', 'Choose a working folder first.'],
    ['clear', 'No files', 'There are no project config files to check yet.'],
  ])('uses a neutral badge for %s with no scanned files', async (status, badge, line) => {
    if (status === 'no_workspace') useAppStore.setState({ workingDirectory: null });
    scan.mockResolvedValue(summary(0, status));
    render(<WorkspaceSettings />);
    await screen.findByText(line);
    expect(screen.getByText(badge).className).toContain('text-zinc-400');
    expect(screen.queryByText(success)).toBeNull();
    expect(screen.queryByText(clean)).toBeNull();
  });

  it('rejects a stat-able but unreadable mcp.json and recovers after a successful read', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scope-read-'));
    try {
      const config = getProjectConfigDir(root);
      mkdirSync(config);
      fault.attempts = 0;
      fault.unreadable = path.join(config, 'mcp.json');
      writeFileSync(fault.unreadable, '{}');
      expect(statSync(fault.unreadable).isFile()).toBe(true);
      useAppStore.setState({ workingDirectory: root });
      scan.mockImplementation(({ workingDirectory }) => buildConfigScopeSummary(workingDirectory, {
        userDataDir: root, userConfigDir: root,
      }));
      render(<WorkspaceSettings />);
      await screen.findByText(/Could not check the project settings/);
      expect(fault.attempts).toBeGreaterThan(0);
      expect(screen.queryByText(success)).toBeNull();
      expect(screen.queryByText(clean)).toBeNull();
      fault.unreadable = '';
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await screen.findByText(clean);
      expect(screen.getByText(success).className).toContain('text-badge-success');
      expect(screen.getByText('Scanned files').previousElementSibling?.textContent).toBe('1');
    } finally {
      fault.unreadable = '';
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a failed check without a safe conclusion', async () => {
    scan.mockRejectedValue(new Error('offline'));
    render(<WorkspaceSettings />);
    await screen.findByText(/Could not check the project settings/);
    expect(screen.getAllByText(folder).length).toBeGreaterThan(0);
    expect(screen.queryByText(success)).toBeNull();
    expect(screen.queryByText(clean)).toBeNull();
  });
});
