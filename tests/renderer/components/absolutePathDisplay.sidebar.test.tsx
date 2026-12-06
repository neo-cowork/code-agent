// @vitest-environment jsdom
// 侧栏项目抽屉与真实侧栏会话列表：会话标题、副标题与 hover title 不露内部任务目录名、绝对路径与英文调度前缀。
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../src/shared/contract';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const host = vi.hoisted(() => ({
  sessions: [] as Session[],
  domainCalls: [] as Array<{ domain: string; action: string; payload: unknown }>,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn(async () => undefined),
    invokeDomain: vi.fn(async (domain: string, action: string, payload?: unknown) => {
      host.domainCalls.push({ domain, action, payload });
      if (domain === IPC_DOMAINS.SESSION && action === 'list') return host.sessions;
      return [];
    }),
    on: () => () => {},
  },
}));

import { Sidebar } from '../../../src/renderer/components/Sidebar';
import { SidebarProjectDrawer } from '../../../src/renderer/components/features/sidebar/SidebarProjectDrawer';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { resetSessionListLoadState } from '../../../src/renderer/stores/sessionListPagination';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSessionUIStore } from '../../../src/renderer/stores/sessionUIStore';
import { getDisplaySessionTitle } from '../../../src/renderer/utils/sessionPresentation';

function renderDrawer(): string {
  return renderToStaticMarkup(
    <SidebarProjectDrawer
      title="foo"
      summaryLine="foo"
      paths={['/Users/alice/work/foo', '/Users/alice/Documents/notes']}
      onClose={vi.fn()}
      onOpenSession={vi.fn()}
      onOpenWorkspaceAssets={vi.fn()}
      onNewSession={vi.fn()}
      onRenameProject={vi.fn()}
      onSetProjectDescription={vi.fn()}
      onSetProjectStatus={vi.fn()}
      onOpenArtifactSession={vi.fn()}
      onStartGoal={vi.fn()}
      onOpenGoalSession={vi.fn()}
      summary={{
        displayName: 'foo', sessionCount: 1, unfinishedCount: 0, needsInputCount: 0, pendingApprovalCount: 0,
        attentionCount: 0, runningCount: 0, reviewIssueCount: 0, artifactCount: 0, goalCount: 0, latestActivityAt: 1700000000000,
      } as never}
      meta={{ name: 'foo', status: 'active', goalCount: 0, goals: [], roleCount: 0, roleIds: [], artifactCount: 0, recentArtifacts: [], sessionCount: 1, updatedAt: 1 } as never}
      sessions={[{
        id: 'session-1',
        title: '整理周报',
        statusLabel: '空闲',
        statusToneClassName: 'text-zinc-400',
        showStatusBadge: false,
        typeLabel: '对话',
        lastActiveTitle: '2026/7/27 16:00:00',
        workingDirectory: '/Users/alice/work/foo',
        isCurrent: false,
        messageCount: 3,
        turnCount: 1,
        hasDeliverySignals: false,
        replayEvidenceCount: 0,
        pendingReviewCount: 0,
      } as never]}
    />,
  );
}

describe.each(['zh', 'en'] as const)('SidebarProjectDrawer 路径展示 (%s)', (language) => {
  it('会话副标题（无 summary 时回落到工作目录）与工作区列表显示 ~/ 短形式，不含 /Users/', () => {
    useAppStore.setState({ language });
    const html = renderDrawer();
    expect(html).not.toContain('/Users/');
    expect(html).toContain('~/work/foo');
    expect(html).toContain('~/Documents/notes');
  });
});

describe('Sidebar 会话标题内部路径与前缀隔离', () => {
  const originalDomainAPI = window.domainAPI;

  beforeEach(() => {
    host.sessions = [];
    host.domainCalls = [];
    window.domainAPI = {
      ...originalDomainAPI,
      invoke: vi.fn(async (domain: string, action: string, payload?: unknown) => {
        host.domainCalls.push({ domain, action, payload });
        if (domain === IPC_DOMAINS.SESSION && action === 'list') {
          return { success: true, data: host.sessions };
        }
        if (domain === IPC_DOMAINS.SESSION && action === 'create') {
          return {
            success: true,
            data: { id: 's-blank', title: '新对话', createdAt: 1, updatedAt: 1, modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL } },
          };
        }
        return { success: true, data: [] };
      }) as unknown as NonNullable<typeof window.domainAPI>['invoke'],
    };
    useSessionStore.setState(useSessionStore.getInitialState());
    useSessionUIStore.setState(useSessionUIStore.getInitialState());
    useAppStore.setState({ language: 'zh' });
    resetSessionListLoadState();
  });

  afterEach(() => {
    cleanup();
    window.domainAPI = originalDomainAPI;
    useAppStore.setState({ language: 'zh' });
  });

  it('存储的旧路径标题仅在展示层改写为文件名，不回写数据库，重命名框仍显示原始标题', async () => {
    const rawTitle = '分析文件 /Users/example/work/report.pdf';
    expect(getDisplaySessionTitle(rawTitle, 'zh')).toBe('分析文件 report.pdf');

    host.sessions = [{
      id: 's-stored-path',
      title: rawTitle,
      createdAt: 100,
      updatedAt: 200,
      status: 'idle',
      modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    } as unknown as Session];

    const view = render(<Sidebar />);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    const row = screen.getByTestId('sidebar-session-s-stored-path');
    expect(row.textContent).toContain('分析文件 report.pdf');
    expect(row.textContent).not.toContain('/Users/');

    // 仅展示层改写：store 与持久化层未收到任何 update 回写。
    expect(useSessionStore.getState().sessions.find((s) => s.id === 's-stored-path')?.title).toBe(rawTitle);
    expect(host.domainCalls.filter((c) => c.domain === IPC_DOMAINS.SESSION && c.action === 'update')).toEqual([]);

    // 双击进入重命名：输入框仍显示原始标题，未改动失焦不回写。
    const titleSpan = view.container.querySelector('[data-testid="sidebar-session-s-stored-path"] span.truncate');
    expect(titleSpan).not.toBeNull();
    if (!titleSpan) throw new Error('missing titleSpan');
    await act(async () => {
      fireEvent.doubleClick(titleSpan);
    });
    const input = view.container.querySelector('[data-testid="sidebar-session-s-stored-path"] input');
    expect(input).toBeInstanceOf(HTMLInputElement);
    if (!(input instanceof HTMLInputElement)) throw new Error('missing rename input');
    expect(input.value).toBe(rawTitle);

    await act(async () => {
      fireEvent.blur(input);
    });
    expect(host.domainCalls.filter((c) => c.domain === IPC_DOMAINS.SESSION && c.action === 'update')).toEqual([]);
    expect(useSessionStore.getState().sessions.find((s) => s.id === 's-stored-path')?.title).toBe(rawTitle);

    // 右键菜单「重命名」同样预填原始标题，失焦不回写。
    await act(async () => {
      fireEvent.contextMenu(row);
    });
    const renameMenuButton = screen.getByText(zh.sessionMenu.rename);
    await act(async () => {
      fireEvent.click(renameMenuButton);
    });
    const menuInput = view.container.querySelector('[data-testid="sidebar-session-s-stored-path"] input');
    expect(menuInput).toBeInstanceOf(HTMLInputElement);
    if (!(menuInput instanceof HTMLInputElement)) throw new Error('missing context menu rename input');
    expect(menuInput.value).toBe(rawTitle);
    await act(async () => {
      fireEvent.blur(menuInput);
    });
    expect(host.domainCalls.filter((c) => c.domain === IPC_DOMAINS.SESSION && c.action === 'update')).toEqual([]);
  });

  it('中文界面同一侧栏同时渲染三类会话：可见文本与所有 title 悬停属性均不含 任务_、Task_、/Users/、[Schedule]', async () => {
    host.sessions = [
      {
        id: 's-task-dir',
        title: '创建销售顾问角色',
        workingDirectory: '/Users/example/Neo/任务_1101_create-role',
        createdAt: 100,
        updatedAt: 300,
        status: 'idle',
        modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
      } as unknown as Session,
      {
        id: 's-abs-path',
        title: '分析文件 /Users/example/work/q3/report.pdf',
        workingDirectory: '/Users/example/work/q3',
        createdAt: 100,
        updatedAt: 200,
        status: 'idle',
        modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
      } as unknown as Session,
      {
        id: 's-schedule',
        title: '[Schedule] 周报',
        createdAt: 100,
        updatedAt: 100,
        status: 'idle',
        modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
      } as unknown as Session,
    ];

    const view = render(<Sidebar />);
    await act(async () => {
      await useSessionStore.getState().loadSessions();
    });

    expect(screen.getByTestId('sidebar-session-s-task-dir')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-s-abs-path')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-s-schedule')).toBeTruthy();

    const visibleText = view.container.textContent ?? '';
    expect(visibleText).toContain('创建销售顾问角色');
    expect(visibleText).toContain('分析文件 report.pdf');
    expect(visibleText).toContain('[定时]');
    expect(visibleText).toContain('周报');

    const hoverTitles = Array.from(view.container.querySelectorAll('[title]'))
      .map((el) => el.getAttribute('title') ?? '');
    expect(hoverTitles.length).toBeGreaterThan(0);

    for (const forbidden of ['任务_', 'Task_', '/Users/', '[Schedule]']) {
      expect(visibleText).not.toContain(forbidden);
      for (const hoverTitle of hoverTitles) {
        expect(hoverTitle).not.toContain(forbidden);
      }
    }
  });
});
