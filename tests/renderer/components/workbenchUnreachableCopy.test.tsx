// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CaptureItem } from '../../../src/shared/contract/capture';

const captureStoreState = vi.hoisted(() => ({
  items: [] as CaptureItem[],
  searchResults: [] as Array<{ item: CaptureItem }>,
  stats: { total: 2 },
  isLoading: false,
  searchQuery: '',
  filterSource: 'all' as const,
  selectedItemId: null as string | null,
  isImporting: false,
  isAddDialogOpen: true,
  setSearchQuery: vi.fn(),
  setFilterSource: vi.fn(),
  setSelectedItemId: vi.fn(),
  setAddDialogOpen: vi.fn(),
  loadItems: vi.fn(),
  searchItems: vi.fn(),
  deleteItem: vi.fn(),
  loadStats: vi.fn(),
  importFiles: vi.fn(),
  captureItem: vi.fn(async () => true),
}));

vi.mock('../../../src/renderer/stores/captureStore', () => ({
  useCaptureStore: () => captureStoreState,
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => ({
    mode: 'none',
    managedSession: { running: false, tabCount: 0, activeTab: null },
    computerSurface: null,
    preview: null,
    readinessItems: [],
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    actionError: null,
    ownedByCurrentSession: true,
    browserSurfaceSessionId: null,
    browserSurfaceTitle: null,
    browserSurfaceOrigin: null,
    managedTabIsOther: false,
    refresh: vi.fn(async () => undefined),
    probePermissions: vi.fn(async () => undefined),
    runRepairAction: vi.fn(async () => undefined),
  }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: vi.fn(async () => ({ turns: [], events: [], manifests: [] })),
    on: vi.fn(() => () => undefined),
  },
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector?: (state: { currentSessionId: string; sessions: never[] }) => unknown) => {
    const state = { currentSessionId: 'session_inspector_test', sessions: [] };
    return selector ? selector(state) : state;
  },
}));

vi.mock('../../../src/renderer/services/traceLedgerClient', () => ({
  fetchSessionTrace: vi.fn(async () => ({
    state: 'ok',
    cursor: 1,
    skippedLines: 0,
    events: [
      {
        ts: 1000,
        sessionId: 'session_inspector_test',
        turnIndex: 1,
        type: 'request_manifest',
        data: {
          requestId: 'req-1',
          model: 'claude',
          toolNames: ['bash', 'read_file'],
          segments: [{ kind: 'system_prompt', charCount: 100 }],
        },
      },
    ],
  })),
  tailSessionTrace: vi.fn(async () => null),
}));

import { useAppStore } from '../../../src/renderer/stores/appStore';
import { CapturePanel } from '../../../src/renderer/components/features/capture/CapturePanel';
import { CaptureAddDialog } from '../../../src/renderer/components/features/capture/CaptureAddDialog';
import { WorkbenchReferenceRow } from '../../../src/renderer/components/workbench/WorkbenchPrimitives';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import { SessionInspector } from '../../../src/renderer/components/TaskPanel/SessionInspector';
import { TurnDevtools } from '../../../src/renderer/components/TaskPanel/SessionInspector/turnDevtools';
import type { TurnSegment } from '../../../src/renderer/components/TaskPanel/SessionInspector/model';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

function assertNoCjkInDom(root: HTMLElement): void {
  expect(root.textContent ?? '').not.toMatch(CJK);
  for (const el of root.querySelectorAll('*')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      const value = el.getAttribute(attr);
      if (value) expect(value, `attribute ${attr}="${value}"`).not.toMatch(CJK);
    }
  }
}

beforeEach(() => {
  captureStoreState.items = [];
  captureStoreState.isAddDialogOpen = false;
  captureStoreState.isImporting = false;
  useAppStore.setState({
    language: 'zh',
    workbenchTabs: ['preview:/repo/notes.md'],
    activeWorkbenchTab: 'preview:/repo/notes.md',
    previewTabs: [
      { path: '/repo/notes.md', title: 'notes.md', kind: 'file', content: 'orig', savedContent: 'orig' },
    ],
  } as never);
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh', workbenchTabs: [], activeWorkbenchTab: null, previewTabs: [] } as never);
});

describe('Acceptance ⑥: CapturePanel, CaptureAddDialog, WorkbenchReferenceRow, WorkbenchTabs, SessionInspector', () => {
  it('CapturePanel has no CJK in English (text/title/aria-label/placeholder) and matches pre-change Chinese', () => {
    useAppStore.setState({ language: 'en' });
    const { container: enContainer, unmount } = render(<CapturePanel />);
    assertNoCjkInDom(enContainer);
    expect(enContainer.textContent).toContain('Knowledge Library');
    expect(enContainer.textContent).toContain('2 items');
    expect(enContainer.textContent).toContain('No saved items yet');
    unmount();

    useAppStore.setState({ language: 'zh' });
    const { container: zhContainer } = render(<CapturePanel />);
    expect(zhContainer.textContent).toContain('知识库');
    expect(zhContainer.textContent).toContain('2 项');
    expect(zhContainer.textContent).toContain('暂无采集内容');
    expect(zhContainer.textContent).toContain('选择一项查看详情');
    expect(zhContainer.querySelector('input')?.getAttribute('placeholder')).toBe('搜索采集内容…');
  });

  it('CaptureAddDialog has no CJK in English and matches pre-change Chinese', () => {
    captureStoreState.isAddDialogOpen = true;
    useAppStore.setState({ language: 'en' });
    const { unmount } = render(<CaptureAddDialog />);
    assertNoCjkInDom(document.body);
    expect(document.body.textContent).toContain('Add knowledge item');
    expect(document.body.textContent).toContain('Title *');
    expect(document.body.textContent).toContain('Cancel');
    unmount();

    useAppStore.setState({ language: 'zh' });
    render(<CaptureAddDialog />);
    expect(document.body.textContent).toContain('添加知识条目');
    expect(document.body.textContent).toContain('标题 *');
    expect(document.body.textContent).toContain('内容 *');
    expect(document.body.textContent).toContain('标签（逗号分隔）');
    expect(document.body.textContent).toContain('URL（可选）');
    expect(document.body.textContent).toContain('取消');
  });

  it('WorkbenchReferenceRow has no CJK in English and matches pre-change Chinese across mcp, connector, skill', () => {
    const refs = [
      {
        kind: 'mcp' as const,
        id: 'github',
        label: 'github',
        selected: true,
        status: 'connected' as const,
        enabled: true,
        transport: 'stdio' as const,
        toolCount: 3,
        resourceCount: 0,
        invoked: true,
      },
      {
        kind: 'connector' as const,
        id: 'mail',
        label: 'Mail',
        selected: true,
        connected: false,
        capabilities: ['list_messages'],
        invoked: true,
      },
      {
        kind: 'skill' as const,
        id: 'review',
        label: 'review',
        selected: false,
        mounted: false,
        installState: 'available' as const,
        invoked: true,
      },
    ];

    useAppStore.setState({ language: 'en' });
    const { container: enContainer, unmount } = render(
      <div>
        {refs.map((ref) => (
          <WorkbenchReferenceRow key={ref.id} reference={ref} locale="en" onOpenDetails={() => undefined} />
        ))}
      </div>,
    );
    assertNoCjkInDom(enContainer);
    expect(enContainer.textContent).toContain('used this turn · currently connected · stdio');
    expect(enContainer.textContent).toContain('used this turn · currently disconnected');
    expect(enContainer.textContent).toContain('used this turn · currently not mounted');
    unmount();

    useAppStore.setState({ language: 'zh' });
    const { container: zhContainer } = render(
      <div>
        {refs.map((ref) => (
          <WorkbenchReferenceRow key={ref.id} reference={ref} locale="zh" onOpenDetails={() => undefined} />
        ))}
      </div>,
    );
    expect(zhContainer.textContent).toContain('本轮调用 · 当前状态：已连接 · stdio');
    expect(zhContainer.textContent).toContain('本轮调用 · 当前状态：未连接');
    expect(zhContainer.textContent).toContain('本轮调用 · 当前状态：未挂载');
  });

  it('WorkbenchTabs unsaved-file dialog has no CJK in English and matches pre-change Chinese', () => {
    for (const language of ['en', 'zh'] as const) {
      useAppStore.setState({
        language,
        workbenchTabs: ['preview:/repo/notes.md'],
        activeWorkbenchTab: 'preview:/repo/notes.md',
        previewTabs: [
          { path: '/repo/notes.md', title: 'notes.md', kind: 'file', content: 'edited', savedContent: 'orig' },
        ],
      } as never);

      render(<WorkbenchTabs><div>body</div></WorkbenchTabs>);
      const tab = screen.getByTestId('workbench-tab-preview:/repo/notes.md');
      const closeBtn = tab.querySelector('button[aria-label]');
      expect(closeBtn).toBeTruthy();
      fireEvent.click(closeBtn!);

      const dialog = screen.getByRole('dialog');
      if (language === 'en') {
        assertNoCjkInDom(dialog);
        expect(dialog.textContent).toContain('Close unsaved file?');
        expect(dialog.textContent).toContain('notes.md');
        expect(dialog.textContent).toContain('Close without saving');
      } else {
        expect(dialog.textContent).toContain('关闭未保存的文件？');
        expect(dialog.textContent).toContain('notes.md 的修改尚未保存，关闭后这些修改会丢失。');
        expect(dialog.textContent).toContain('关闭且不保存');
      }
      cleanup();
    }
  });

  it('SessionInspector TurnDevtools uses localized punctuation colon with no CJK in English', () => {
    const segment: TurnSegment = {
      turnId: 'turn-1',
      turnIndex: 1,
      startedAt: 1000,
      settled: true,
      outcome: 'verified',
      userPrompt: 'hello',
      assistantSummary: 'done',
      manifests: [],
      inferenceCalls: [
        {
          callId: 'call-1',
          callIndex: 1,
          ts: 1000,
          durationMs: 120,
          finishReason: 'stop',
          truncated: false,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          tools: [
            { toolName: 'bash', success: false, error: 'exit 1', fromCache: false, durationMs: 50 },
          ],
        },
      ],
      orphanToolDispatches: [
        { toolName: 'read_file', success: false, error: 'ENOENT', fromCache: false, durationMs: 20 },
      ],
      toolDispatches: [
        { toolName: 'read_file', success: false, error: 'ENOENT', fromCache: false, durationMs: 20 },
      ],
      decisions: [],
      readPaths: [],
      writtenPaths: [],
      warnings: [],
    } as unknown as TurnSegment;

    useAppStore.setState({ language: 'en' });
    const { container: enContainer, unmount } = render(<TurnDevtools segment={segment} />);
    assertNoCjkInDom(enContainer);
    expect(enContainer.textContent).toContain(': exit 1');
    expect(enContainer.textContent).toContain(': ENOENT');
    unmount();

    useAppStore.setState({ language: 'zh' });
    const { container: zhContainer } = render(<TurnDevtools segment={segment} />);
    expect(zhContainer.textContent).toContain('：exit 1');
    expect(zhContainer.textContent).toContain('：ENOENT');
  });

  it('SessionInspector AssemblyPanel uses localized punctuation colon with no CJK in English', async () => {
    for (const language of ['en', 'zh'] as const) {
      useAppStore.setState({ language });
      const { container } = render(<SessionInspector />);
      const inspector = await screen.findByTestId('session-inspector');
      const toggle = inspector.querySelector('button');
      if (toggle) fireEvent.click(toggle);

      const text = container.textContent ?? '';
      if (language === 'en') {
        assertNoCjkInDom(inspector);
        expect(text).toContain(': bash, read_file');
      } else {
        expect(text).toContain('：bash, read_file');
      }
      cleanup();
    }
  });
});
