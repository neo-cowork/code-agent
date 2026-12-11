// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { IPC_CHANNELS } from '@shared/ipc';
import type { AuthUser } from '@shared/contract/auth';
import type { StructuredReplay } from '@shared/contract/evaluation';
import { buildSessionTraceIdentity } from '@shared/contract/reviewQueue';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../src/renderer/stores/authStore';

const invokeDomain = vi.hoisted(() => vi.fn());
const invokeCommand = vi.fn();
const showToast = vi.hoisted(() => vi.fn());
const setWorkingDirectory = vi.hoisted(() => vi.fn());

const sessionState = {
  currentSessionId: 'session-1',
  sessions: [{
    id: 'session-1',
    title: '当前会话',
    workingDirectory: '/repo/project',
    messageCount: 2,
    turnCount: 1,
  }],
  sessionRuntimes: new Map([
    ['session-1', { sessionId: 'session-1', status: 'paused', activeAgentCount: 0, lastActivityAt: Date.now() }],
  ]),
  backgroundSessions: [],
  moveToBackground: vi.fn(),
};
const taskState = { sessionStates: { 'session-1': { status: 'idle' } } };

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
}));
vi.mock('../../../src/renderer/stores/taskStore', () => ({
  useTaskStore: (selector: (state: typeof taskState) => unknown) => selector(taskState),
}));
vi.mock('../../../src/renderer/stores/workflowStore', () => ({
  useWorkflowStore: (selector: (state: { runs: object }) => unknown) => selector({ runs: {} }),
}));
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: unknown[] }) => unknown) => selector({ tasks: [] }),
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { show: (...args: unknown[]) => showToast(...args) },
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

import { SessionActionsMenu } from '../../../src/renderer/components/SessionActionsMenu';

function openMenu() {
  render(<SessionActionsMenu />);
  fireEvent.click(screen.getByRole('button', { name: '会话动作' }));
}

describe('SessionActionsMenu async action feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ workingDirectory: '/repo/other', setWorkingDirectory });
    vi.stubGlobal('domainAPI', { invoke: invokeDomain });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:markdown'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState(useAppStore.getInitialState(), true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('恢复执行失败时提示错误', async () => {
    invokeDomain.mockRejectedValueOnce(new Error('连接中断'));
    openMenu();

    fireEvent.click(screen.getByText('恢复执行'));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', '恢复执行失败：连接中断'));
  });

  it('导出 Markdown 失败时提示错误', async () => {
    invokeDomain.mockRejectedValueOnce(new Error('磁盘不可写'));
    openMenu();

    fireEvent.click(screen.getByText('导出 Markdown'));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', '导出 Markdown 失败：磁盘不可写'));
  });

  it('导出 Markdown 成功时提示成功', async () => {
    invokeDomain.mockResolvedValueOnce({
      success: true,
      data: { markdown: '# 会话', suggestedFileName: 'session.md' },
    });
    openMenu();

    fireEvent.click(screen.getByText('导出 Markdown'));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', 'Markdown 已导出'));
  });

  it('恢复工作区失败时提示错误且不更新本地目录', async () => {
    invokeDomain.mockRejectedValueOnce(new Error('目录不存在'));
    openMenu();

    fireEvent.click(screen.getByText('恢复工作区'));

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', '恢复工作区失败：目录不存在'));
    expect(setWorkingDirectory).not.toHaveBeenCalled();
  });
});

const ordinaryUser: AuthUser = { id: 'user-1', email: 'user@example.test', isAdmin: false };
const replay: StructuredReplay = {
  sessionId: sessionState.currentSessionId,
  traceIdentity: buildSessionTraceIdentity(sessionState.currentSessionId),
  traceSource: 'session_replay',
  dataSource: 'telemetry',
  turns: [],
  summary: {
    totalTurns: 0,
    toolDistribution: { Read: 0, Edit: 0, Write: 0, Bash: 0, Search: 0, Web: 0, Agent: 0, Skill: 0, Other: 0 },
    thinkingRatio: 0,
    selfRepairChains: 0,
    totalDurationMs: 0,
  },
};

describe('SessionActionsMenu replay access', () => {
  const onReplay = vi.fn();
  const replayEvent = 'app:openSessionReplay';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('codeAgentAPI', { invoke: invokeCommand });
    window.addEventListener(replayEvent, onReplay);
  });

  afterEach(() => {
    cleanup();
    window.removeEventListener(replayEvent, onReplay);
    useAuthStore.setState({ user: null });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { account: 'signed-out user', user: null },
    { account: 'ordinary non-admin user', user: ordinaryUser },
  ])('keeps the replay restriction inert for a $account', ({ user }) => {
    useAuthStore.setState({ user });
    const openWorkbenchTab = vi.spyOn(useAppStore.getState(), 'openWorkbenchTab');
    openMenu();
    const menu = within(screen.getByRole('menu', { name: '会话动作' }));
    const hint = menu.getByRole('menuitem', { name: '回放过程（仅管理员可用）' });

    expect(hint.hasAttribute('disabled')).toBe(true);
    expect(menu.queryByRole('menuitem', { name: '查看执行记录' })).toBeNull();
    expect(menu.queryByRole('menuitem', { name: '回放过程', exact: true })).toBeNull();

    hint.click();
    hint.focus();
    expect(document.activeElement).not.toBe(hint);
    const preview = menu.getByRole('menuitem', { name: '实时预览…' });
    const markdown = menu.getByRole('menuitem', { name: '导出 Markdown' });
    const diagnostics = menu.getByRole('menuitem', { name: '导出会话诊断' });
    const resume = menu.getByRole('menuitem', { name: '恢复执行' });
    expect(document.activeElement).toBe(resume);
    fireEvent.keyDown(resume, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(preview);
    fireEvent.keyDown(preview, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(markdown);
    fireEvent.keyDown(markdown, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(diagnostics);
    const reopen = menu.getByRole('menuitem', { name: '恢复工作区' });
    fireEvent.keyDown(diagnostics, { key: 'End' });
    expect(document.activeElement).toBe(reopen);
    fireEvent.keyDown(reopen, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '会话动作' }));

    expect(openWorkbenchTab).not.toHaveBeenCalled();
    expect(onReplay).not.toHaveBeenCalled();
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each([
    { entry: '回放过程', deepLinks: 0 },
    { entry: '查看执行记录', deepLinks: 1 },
  ])('opens the current session replay via $entry for an admin', async ({ entry, deepLinks }) => {
    useAuthStore.setState({ user: { ...ordinaryUser, isAdmin: true } });
    invokeCommand.mockResolvedValueOnce(replay);
    const openWorkbenchTab = vi.spyOn(useAppStore.getState(), 'openWorkbenchTab');
    openMenu();
    const menu = within(screen.getByRole('menu', { name: '会话动作' }));

    expect(menu.getByRole('menuitem', { name: '回放过程', exact: true }).hasAttribute('disabled')).toBe(false);
    expect(menu.getByRole('menuitem', { name: '查看执行记录' }).hasAttribute('disabled')).toBe(false);
    expect(menu.queryByRole('menuitem', { name: '回放过程（仅管理员可用）' })).toBeNull();
    fireEvent.click(menu.getByRole('menuitem', { name: entry, exact: true }));

    const dialog = await screen.findByRole('dialog', { name: '当前会话' });
    expect(within(dialog).getByText(replay.traceIdentity.replayKey)).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(openWorkbenchTab.mock.calls).toEqual(deepLinks ? [['audit']] : []);
    expect(onReplay).toHaveBeenCalledTimes(deepLinks);
    expect(invokeCommand.mock.calls).toEqual([[IPC_CHANNELS.REPLAY_GET_STRUCTURED_DATA, sessionState.currentSessionId]]);
    expect(showToast).not.toHaveBeenCalled();
  });
});
