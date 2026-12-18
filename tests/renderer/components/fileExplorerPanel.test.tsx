// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { FileInfo } from '../../../src/shared/contract';
import { FileExplorerPanel } from '../../../src/renderer/components/features/explorer/FileExplorerPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useExplorerStore } from '../../../src/renderer/stores/explorerStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { act } from '@testing-library/react';

const openPreview = vi.fn();
const domainInvoke = vi.fn();
const originalDomainAPI = window.domainAPI;
const originalOpenPreview = useAppStore.getState().openPreview;
const originalWorkingDirectory = useAppStore.getState().workingDirectory;

const files: FileInfo[] = [
  { name: 'README.md', path: '/repo/README.md', isDirectory: false, size: 128 },
  { name: 'archive.bin', path: '/repo/archive.bin', isDirectory: false, size: 256 },
  { name: 'notes', path: '/repo/notes', isDirectory: false, size: 32 },
];

beforeEach(() => {
  openPreview.mockReset();
  domainInvoke.mockReset();
  domainInvoke.mockResolvedValue({ success: true });
  Object.defineProperty(window, 'domainAPI', {
    configurable: true,
    value: { invoke: domainInvoke },
  });
  useAppStore.setState({
    workingDirectory: '/repo',
    openPreview,
  });
  useExplorerStore.setState({
    tabs: [{ id: 'tab-work', rootPath: '/repo', label: 'work' }],
    activeTabId: 'tab-work',
    dirContents: { '/repo': files },
    expandedPaths: new Set(),
    loadingPaths: new Set(),
    selectedPaths: [],
    pendingCreate: null,
  });
});

afterEach(() => {
  cleanup();
  useExplorerStore.getState().reset();
  useAppStore.setState({
    workingDirectory: originalWorkingDirectory,
    openPreview: originalOpenPreview,
  });
  Object.defineProperty(window, 'domainAPI', {
    configurable: true,
    value: originalDomainAPI,
  });
});

describe('FileExplorerPanel', () => {
  it('uses the tab row as the only file chrome and keeps its file operations', () => {
    render(<FileExplorerPanel onClose={vi.fn()} />);

    expect(screen.queryByRole('heading', { level: 3, name: '文件' })).toBeNull();
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    expect(screen.getByText('work')).not.toBeNull();
    expect(screen.getByRole('button', { name: '新建文件' })).not.toBeNull();
    expect(screen.getByRole('button', { name: '新建文件夹' })).not.toBeNull();
    expect(screen.getByRole('button', { name: '刷新' })).not.toBeNull();
  });

  it('opens previewable files in-app without invoking the system opener', () => {
    render(<FileExplorerPanel onClose={vi.fn()} />);

    const fileName = screen.getByText('README.md');
    fireEvent.click(fileName);

    expect(openPreview).toHaveBeenCalledWith('/repo/README.md');
    expect(domainInvoke).not.toHaveBeenCalledWith(
      IPC_DOMAINS.WORKSPACE,
      'openPath',
      { filePath: '/repo/README.md' },
    );
    expect(fileName.closest('[title]')).toBeNull();
  });

  it('falls back to the system opener for files the preview cannot render', async () => {
    render(<FileExplorerPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('archive.bin'));

    expect(openPreview).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(domainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.WORKSPACE,
        'openPath',
        { filePath: '/repo/archive.bin' },
      );
    });
  });

  it('opens sniffed text in the side panel', async () => {
    domainInvoke.mockImplementation(async (_domain: string, action: string, payload?: { filePath?: string }) => {
      if (action === 'classifyPreviewFile' && payload?.filePath === '/repo/notes') {
        return { success: true, data: { classification: 'text', filePath: payload.filePath } };
      }
      return { success: true, data: { classification: 'binary' } };
    });
    render(<FileExplorerPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('notes'));

    await waitFor(() => {
      expect(openPreview).toHaveBeenCalledWith('/repo/notes');
    });
    expect(domainInvoke).not.toHaveBeenCalledWith(
      IPC_DOMAINS.WORKSPACE,
      'openPath',
      { filePath: '/repo/notes' },
    );
  });
});

describe('FileExplorerPanel follows the current session', () => {
  afterEach(() => {
    delete (window as unknown as { __CODE_AGENT_TOKEN__?: unknown }).__CODE_AGENT_TOKEN__;
    useSessionStore.setState({ currentSessionId: null });
    useToastStore.setState({ toasts: [] });
  });

  it('does not show the previous session folder in a new session without one (FB-5623)', () => {
    useSessionStore.setState({ currentSessionId: 'session-a' });
    render(<FileExplorerPanel onClose={vi.fn()} />);
    expect(screen.getByText('README.md')).not.toBeNull();

    act(() => {
      useAppStore.setState({ workingDirectory: null });
      useSessionStore.setState({ currentSessionId: 'session-b' });
    });

    expect(screen.queryByText('README.md')).toBeNull();
    expect(screen.queryByRole('button', { name: '新建文件' })).toBeNull();
    expect(screen.getByText('暂无打开的目录')).not.toBeNull();
  });

  it('explains why a browser tab cannot pick a folder instead of doing nothing (FB-5624)', () => {
    (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__ = 'web-token';
    useSessionStore.setState({ currentSessionId: 'session-a' });
    render(<FileExplorerPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '打开目录' }));
    expect(useToastStore.getState().toasts).toHaveLength(1);

    act(() => {
      useAppStore.setState({ workingDirectory: null });
      useSessionStore.setState({ currentSessionId: 'session-b' });
      useToastStore.setState({ toasts: [] });
    });
    fireEvent.click(screen.getByRole('button', { name: '打开项目目录' }));

    const messages = useToastStore.getState().toasts.map((t) => t.message);
    expect(messages).toEqual(['网页版没法选这台电脑上的文件夹，请在桌面版里重新选择这个文件夹。']);
    expect(domainInvoke).not.toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'selectDirectory', undefined);
  });
});
