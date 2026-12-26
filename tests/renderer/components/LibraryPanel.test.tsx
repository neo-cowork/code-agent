// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIBRARY_ITEM_KINDS, type LibraryItem } from '../../../src/shared/contract/library';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { STANDING_REFRESH_FAILURE } from '../../../src/shared/artifactStandingRefresh';
import type { BrandContract, BrandMeta } from '../../../src/shared/contract/brandContract';

const listLibraryItems = vi.fn<() => Promise<LibraryItem[]>>();
const deleteLibraryItem = vi.fn().mockResolvedValue(undefined);
const importLibraryFiles = vi.fn().mockResolvedValue({ items: [], errors: [] });
const updateLibraryItem = vi.fn();
const retryLibraryLearn = vi.fn();
const listBrands = vi.fn<() => Promise<{ brands: BrandMeta[]; activeId?: string }>>();
const readBrand = vi.fn<() => Promise<BrandContract | null>>();
const saveBrand = vi.fn<() => Promise<string | null>>();
const deleteBrand = vi.fn().mockResolvedValue(true);
const setActiveBrand = vi.fn().mockResolvedValue(true);
const extractBrandFromImage = vi.fn();
const invokeDomain = vi.fn();

vi.mock('../../../src/renderer/services/libraryClient', () => ({
  listLibraryItems: (...args: unknown[]) => listLibraryItems(...(args as [])),
  deleteLibraryItem: (...args: unknown[]) => deleteLibraryItem(...(args as [])),
  importLibraryFiles: (...args: unknown[]) => importLibraryFiles(...(args as [])),
  updateLibraryItem: (...args: unknown[]) => updateLibraryItem(...(args as [])),
  retryLibraryLearn: (...args: unknown[]) => retryLibraryLearn(...(args as [])),
}));

vi.mock('../../../src/renderer/services/projectClient', () => ({
  listProjects: vi.fn().mockResolvedValue([{ id: 'proj_1', name: '示例项目', status: 'active', createdAt: 1, updatedAt: 1 }]),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (...args: unknown[]) => invokeDomain(...args),
    getPathForFile: vi.fn(),
  },
}));

vi.mock('../../../src/renderer/components/design/designFiles', () => ({
  listBrands: (...args: unknown[]) => listBrands(...(args as [])),
  readBrand: (...args: unknown[]) => readBrand(...(args as [])),
  saveBrand: (...args: unknown[]) => saveBrand(...(args as [])),
  deleteBrand: (...args: unknown[]) => deleteBrand(...(args as [])),
  setActiveBrand: (...args: unknown[]) => setActiveBrand(...(args as [])),
  extractBrandFromImage: (...args: unknown[]) => extractBrandFromImage(...(args as [])),
}));

import { LibraryPanel } from '../../../src/renderer/components/features/knowledge/LibraryPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { zh } from '../../../src/renderer/i18n/zh';
import ipcService from '../../../src/renderer/services/ipcService';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { fireEvent } from '@testing-library/react';

function makeItem(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 'lib_1',
    projectId: null,
    title: 'Brief.pdf',
    kind: 'upload',
    pathOrUri: '/data/library/global/Brief.pdf',
    tags: ['素材'],
    // 默认带来源会话，按推导口径落入「AI 生成」tab（默认 tab），减少各用例的先置点击
    sourceSessionId: 'session_default',
    learnStatus: 'ready',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSessionStore.setState({ sessions: [] });
});

beforeEach(() => {
  listBrands.mockResolvedValue({ brands: [] });
  readBrand.mockResolvedValue(null);
  saveBrand.mockResolvedValue('brand-new');
  invokeDomain.mockResolvedValue({ publishState: { kind: 'draft' }, publishedVersions: [] });
});

describe('LibraryPanel', () => {
  it('rate-limited upload toast = importFailed + the plain message, no status code', async () => {
    listLibraryItems.mockResolvedValue([]);
    const plain = '上传太频繁了，请约 20 秒后再试。';
    vi.mocked(ipcService.getPathForFile).mockRejectedValueOnce(new Error(plain));
    useToastStore.setState({ toasts: [] });
    const { container } = render(<LibraryPanel />);
    await screen.findByTestId('library-upload');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['# n'], 'weekly.md')] } });
    await waitFor(() => expect(useToastStore.getState().toasts.length).toBe(1));
    expect(useToastStore.getState().toasts[0].message).toBe(`${zh.library.importFailed}: ${plain}`);
    expect(useToastStore.getState().toasts[0].message).not.toMatch(/429|Upload failed/);
  });

  it('keeps the single-line header actions compact and the upload label unbroken', async () => {
    listLibraryItems.mockResolvedValue([]);
    render(<LibraryPanel />);

    const search = await screen.findByTestId('library-search');
    const upload = screen.getByTestId('library-upload');

    expect(search.classList.contains('w-56')).toBe(true);
    expect(search.classList.contains('min-w-0')).toBe(true);
    expect(upload.classList.contains('shrink-0')).toBe(true);
    expect(upload.classList.contains('whitespace-nowrap')).toBe(true);
    expect(upload.textContent).toBe('上传文件');
  });

  // FB-210b：搜索框加宽到 w-56，截断占位符用 title 兜底完整文案
  it('搜索框加宽到 w-56 且 title 等于完整占位符', async () => {
    listLibraryItems.mockResolvedValue([]);
    render(<LibraryPanel />);

    const search = await screen.findByTestId('library-search');
    expect(search.classList.contains('w-40')).toBe(false);
    expect(search.classList.contains('w-56')).toBe(true);
    expect(search.getAttribute('title')).toBe(zh.library.searchPlaceholder);
  });

  it('空库渲染空态文案', async () => {
    listLibraryItems.mockResolvedValue([]);
    render(<LibraryPanel />);
    await waitFor(() => {
      expect(screen.getByText(/资料库还没有条目/)).toBeTruthy();
    });
    expect(listLibraryItems).toHaveBeenCalledWith({ projectId: null });
    expect(screen.getByTestId('library-empty-published-hint').textContent).toMatch(/「版本」.*归档到资料库/);
  });

  it('渲染条目标题/标签，切换作用域按项目重新加载', async () => {
    listLibraryItems.mockResolvedValue([makeItem()]);
    render(<LibraryPanel />);
    await waitFor(() => {
      expect(screen.getByText('Brief.pdf')).toBeTruthy();
    });
    expect(screen.getByText('素材')).toBeTruthy();

    const select = await screen.findByTestId('library-scope-select') as HTMLSelectElement;
    await waitFor(() => {
      expect(select.querySelectorAll('option').length).toBe(2);
    });
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(select, { target: { value: 'proj_1' } });
    await waitFor(() => {
      expect(listLibraryItems).toHaveBeenCalledWith({ projectId: 'proj_1' });
    });
  });

  it('显示发布徽记并展开只读版本列表', async () => {
    listLibraryItems.mockResolvedValue([makeItem({
      id: 'lib_published',
      title: 'Growth.md',
      kind: 'artifact',
      pathOrUri: '/data/Growth.md',
    })]);
    invokeDomain.mockResolvedValue({
      publishState: { kind: 'published-dirty', version: 2, publishedAt: 200 },
      publishedVersions: [
        { version: 2, publishedAt: 200, snapshotPath: '/data/.doc-snapshots/Growth.published-v2.md', note: '客户版' },
        { version: 1, publishedAt: 100, snapshotPath: '/data/.doc-snapshots/Growth.published-v1.md' },
      ],
    });
    render(<LibraryPanel />);

    await screen.findByText('Growth.md');
    expect(screen.getByText('已发布 v2')).toBeTruthy();
    expect(screen.getByText('有未发布改动')).toBeTruthy();
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(screen.getByRole('button', { name: '版本' }));
    expect(screen.getByTestId('library-versions-lib_published')).toBeTruthy();
    expect(screen.getByText('客户版')).toBeTruthy();
    expect(screen.getAllByText('查看')).toHaveLength(3);
    expect(screen.getByText('分享发布版')).toBeTruthy();
  });

  describe.each([
    {
      language: 'zh' as const,
      frequency: '自动更新 · 每天',
      lastUpdated: /^上次更新 · /,
      failureLabel: '更新失败 · 已保留上一版',
      detailsLabel: '自动更新详情',
      editLabel: '编辑更新指令',
      instructionLabel: '更新指令',
      saveLabel: '保存',
      disableLabel: '关闭自动更新',
    },
    {
      language: 'en' as const,
      frequency: 'Auto-update · Daily',
      lastUpdated: /^Last updated · /,
      failureLabel: 'Update failed · previous version kept',
      detailsLabel: 'Auto-update details',
      editLabel: 'Edit update instruction',
      instructionLabel: 'Refresh instruction',
      saveLabel: 'Save',
      disableLabel: 'Disable auto-update',
    },
  ])('standing refresh ($language)', ({
    language, frequency, lastUpdated, failureLabel, detailsLabel, editLabel, instructionLabel, saveLabel, disableLabel,
  }) => {
    const active = makeItem({ id: 'active', title: 'Active.html', pathOrUri: '/data/active.html', kind: 'artifact' });
    const failed = makeItem({ id: 'failed', title: 'Failed.html', pathOrUri: '/data/failed.html', kind: 'artifact' });
    const ordinary = makeItem({ id: 'ordinary', title: 'Ordinary.html', pathOrUri: '/data/ordinary.html', kind: 'artifact' });
    const timestamp = Date.UTC(2026, 1, 3, 12, 30);
    let previousLanguage: 'zh' | 'en';
    let previousOpenPreview: ReturnType<typeof useAppStore.getState>['openPreview'];
    const openPreview = vi.fn();
    let enabled: boolean;
    let instruction: string;

    beforeEach(() => {
      const previousState = useAppStore.getState();
      previousLanguage = previousState.language;
      previousOpenPreview = previousState.openPreview;
      useAppStore.setState({ language, openPreview });
      enabled = true;
      instruction = 'Summarize the latest metrics';
      listLibraryItems.mockResolvedValue([active, failed, ordinary]);
      invokeDomain.mockImplementation((_domain, _action, payload) => Promise.resolve({
        publishState: { kind: 'draft' },
        publishedVersions: [],
        ...(payload.filePath === ordinary.pathOrUri ? {} : {
          standingRefresh: {
            jobId: payload.filePath,
            enabled: payload.filePath === failed.pathOrUri ? enabled : true,
            cadence: 'daily',
            instruction,
            lastRunAt: timestamp,
            ...(payload.filePath === failed.pathOrUri ? {
              lastRefreshFailed: { at: timestamp, reason: STANDING_REFRESH_FAILURE.fileMissing },
            } : {}),
          },
        }),
      }));
    });

    afterEach(() => {
      cleanup();
      useAppStore.setState({ language: previousLanguage, openPreview: previousOpenPreview });
      vi.unstubAllGlobals();
    });

    it('shows frequency and the refresh timestamp in the list and expanded details', async () => {
      render(<LibraryPanel />);
      const row = (await screen.findByText(active.title)).closest('tr')!;
      expect(within(row).getByText(frequency)).toBeTruthy();
      expect(within(row).getByText(lastUpdated).getAttribute('datetime')).toBe(new Date(timestamp).toISOString());
      fireEvent.click(within(row).getByRole('button', { name: detailsLabel }));
      const detail = within(screen.getByTestId('library-versions-active'));
      expect(detail.getByText(frequency)).toBeTruthy();
      expect(detail.getByText(lastUpdated).getAttribute('datetime')).toBe(new Date(timestamp).toISOString());
    });

    it('surfaces rollback, opens the restored path, and edits or disables the refresh job', async () => {
      const cronInvoke = vi.fn((_domain, action, payload) => {
        if (action === 'saveArtifactRefresh') instruction = payload.instruction;
        if (action === 'updateJob') enabled = payload.updates.enabled;
        return Promise.resolve({ success: true, data: {} });
      });
      vi.stubGlobal('domainAPI', { invoke: cronInvoke });
      render(<LibraryPanel />);
      const row = (await screen.findByText(failed.title)).closest('tr')!;
      expect(within(row).getByText(failureLabel)).toBeTruthy();
      fireEvent.click(within(row).getByRole('button', { name: failed.title }));
      expect(openPreview).toHaveBeenCalledWith(failed.pathOrUri);
      fireEvent.click(within(row).getByRole('button', { name: detailsLabel }));
      const detail = within(screen.getByTestId('library-versions-failed'));
      expect(detail.getByText(failureLabel)).toBeTruthy();
      fireEvent.click(detail.getByRole('button', { name: editLabel }));
      const input = detail.getByRole('textbox', { name: instructionLabel });
      expect(input).toHaveProperty('value', instruction);
      fireEvent.change(input, { target: { value: '  Include month-over-month totals  ' } });
      fireEvent.click(detail.getByRole('button', { name: saveLabel }));
      expect(cronInvoke).toHaveBeenCalledWith(IPC_DOMAINS.CRON, 'saveArtifactRefresh', {
        filePath: failed.pathOrUri, jobId: failed.pathOrUri, instruction: 'Include month-over-month totals', language,
      });
      fireEvent.click(await screen.findByRole('button', { name: disableLabel }));
      expect(cronInvoke).toHaveBeenCalledWith(IPC_DOMAINS.CRON, 'updateJob', {
        jobId: failed.pathOrUri, updates: { enabled: false },
      });
      await screen.findByText(failed.title);
      expect(screen.queryByText(failureLabel)).toBeNull();
      expect(screen.queryByRole('button', { name: disableLabel })).toBeNull();
    });

    it('leaves ordinary artifacts with their existing preview, edit and delete actions', async () => {
      render(<LibraryPanel />);
      const row = within((await screen.findByText(ordinary.title)).closest('tr')!);
      expect(row.queryByText(frequency)).toBeNull();
      expect(row.queryByText(failureLabel)).toBeNull();
      expect(row.getAllByRole('button')).toHaveLength(4);
      expect(row.getByTestId('library-edit-ordinary')).toBeTruthy();
      expect(row.getByTestId('library-delete-ordinary')).toBeTruthy();
      fireEvent.click(row.getByTestId('library-preview-ordinary'));
      expect(openPreview).toHaveBeenCalledWith(ordinary.pathOrUri);
    });
  });

  it('按会话标题分组，找不到会话标题时归入未分组而不暴露会话 id', async () => {
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'lib_alpha', title: 'Alpha', sourceSessionId: 'session_alpha' }),
      makeItem({ id: 'lib_beta', title: 'Beta', sourceSessionId: 'session_beta' }),
      makeItem({ id: 'lib_missing', title: 'Missing', sourceSessionId: 'session_missing' }),
    ]);
    useSessionStore.setState({ sessions: [
      { id: 'session_alpha', title: '需求梳理' },
      { id: 'session_beta', title: '交付复盘' },
    ] as never });
    render(<LibraryPanel />);

    await screen.findByText('需求梳理');
    expect(screen.getByTestId('library-group-session_alpha')).toBeTruthy();
    expect(screen.getByTestId('library-group-session_beta')).toBeTruthy();
    expect(screen.getByTestId('library-group-ungrouped')).toBeTruthy();
    expect(screen.getByText('未分组')).toBeTruthy();
    expect(screen.queryByText('session_missing')).toBeNull();
  });

  it('类型 chips 按 contract 推导，点击后只显示对应条目', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'upload', kind: 'upload', title: '上传条目' }),
      makeItem({ id: 'artifact', kind: 'artifact', title: '产物条目' }),
    ]);
    render(<LibraryPanel />);
    await screen.findByText('上传条目');
    // chips 数量 = 全部 + LIBRARY_ITEM_KINDS
    expect(screen.getByTestId('library-kind-chip-all')).toBeTruthy();
    for (const kind of LIBRARY_ITEM_KINDS) {
      expect(screen.getByTestId(`library-kind-chip-${kind}`)).toBeTruthy();
    }
    fireEvent.click(screen.getByTestId('library-kind-chip-artifact'));
    await screen.findByText('产物条目');
    expect(document.querySelector('[data-library-item="artifact"]')).toBeTruthy();
    expect(document.querySelector('[data-library-item="upload"]')).toBeNull();
  });

  it('单行工具条：不再有来源 tab，类型 chips 与搜索/品牌套件同行（2026-07-27 拍板：两行 tab 太复杂）', async () => {
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'lib_ai', title: '会话产物', kind: 'artifact', sourceSessionId: 'session_a' }),
      makeItem({ id: 'lib_manual', title: '手动上传.pdf', kind: 'upload', sourceSessionId: undefined }),
    ]);
    render(<LibraryPanel />);

    // 来源 tab 整行已删：两类条目现在同屏可见，不再被「AI 生成」默认档挡住
    await screen.findByText('会话产物');
    await screen.findByText('手动上传.pdf');
    expect(screen.queryByTestId('library-source-ai')).toBeNull();
    expect(screen.queryByTestId('library-source-uploads')).toBeNull();
    expect(screen.queryByTestId('library-source-favorites')).toBeNull();

    // 类型 chips / 搜索 / 品牌套件在同一条工具行里
    const toolbar = screen.getByTestId('library-toolbar');
    expect(toolbar.querySelector('[data-testid="library-kind-chips"]')).not.toBeNull();
    expect(toolbar.querySelector('[data-testid="library-search"]')).not.toBeNull();
    expect(toolbar.querySelector('[data-testid="library-brands-entry"]')).not.toBeNull();
  });

  // 2026-07-27 审美关：「记忆」从资料库撤走（记忆偏个人设置），家在设置 → 记忆。
  // 2026-08-02 整窗页 KnowledgeMemoryPanel 退役，资料库不该再有第二个入口。
  it('不再有「记忆」tab', async () => {
    listLibraryItems.mockResolvedValue([makeItem()]);
    render(<LibraryPanel />);
    await screen.findByText('Brief.pdf');

    expect(screen.queryByTestId('library-tab-memory')).toBeNull();
  });

  it('品牌套件从右侧次级入口进入，列出真实品牌且不改变资料条目筛选和计数', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([makeItem()]);
    listBrands.mockResolvedValue({
      brands: [{ id: 'porsche-digital', name: 'Porsche 数字品牌', updatedAt: 200 }],
      activeId: 'porsche-digital',
    });
    render(<LibraryPanel />);

    await screen.findByText('Brief.pdf');
    expect(screen.getByTestId('library-kind-chip-artifact')).toBeTruthy();
    expect(screen.getByText('1 条')).toBeTruthy();

    fireEvent.click(screen.getByTestId('library-brands-entry'));
    expect(await screen.findByText('Porsche 数字品牌')).toBeTruthy();
    expect(listBrands).toHaveBeenCalledTimes(1);
    expect(listLibraryItems).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('library-brands-back'));
    expect(await screen.findByText('Brief.pdf')).toBeTruthy();
    expect(screen.getByTestId('library-kind-chip-artifact')).toBeTruthy();
    expect(screen.getByText('1 条')).toBeTruthy();
  });

  it('从品牌套件入口新建品牌仍调用 saveBrand 契约', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([]);
    render(<LibraryPanel />);

    fireEvent.click(screen.getByTestId('library-brands-entry'));
    await waitFor(() => expect(listBrands).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '新建品牌' }));
    fireEvent.change(screen.getByLabelText('品牌名称'), { target: { value: '资料库新品牌' } });
    fireEvent.click(screen.getByRole('button', { name: '保存品牌' }));

    await waitFor(() => {
      expect(saveBrand).toHaveBeenCalledWith(expect.objectContaining({
        id: '',
        name: '资料库新品牌',
        source: 'manual',
      }));
    });
  });

  it('搜索可按摘要和标签命中', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'summary', title: '方案', summary: '包含发布节奏', tags: ['设计'] }),
      makeItem({ id: 'tag', title: '素材', tags: ['关键证据'] }),
    ]);
    render(<LibraryPanel />);
    const search = await screen.findByTestId('library-search');
    fireEvent.change(search, { target: { value: '发布节奏' } });
    expect(await screen.findByText('方案')).toBeTruthy();
    expect(screen.queryByText('素材')).toBeNull();
    fireEvent.change(search, { target: { value: '关键证据' } });
    expect(await screen.findByText('素材')).toBeTruthy();
    expect(screen.queryByText('方案')).toBeNull();
  });

  // N-FIX-LIBRARY-PANEL-ITEM-INTERNAL-PATH-FALLBACK：摘要为空/空白时第二行整行不渲染，
  // 绝不回退内部绝对路径（pathOrUri 只进动作不进展示），同 atMentionPanelModel libraryRowSubtitle 口径。
  it('无摘要条目不渲染第二行也不暴露内部路径；有摘要仍显示；点标题仍用原始 pathOrUri 预览', async () => {
    const { fireEvent } = await import('@testing-library/react');
    const openPreview = vi.fn();
    const originalOpenPreview = useAppStore.getState().openPreview;
    useAppStore.setState({ openPreview });
    const hiddenPath = '/Users/x/.code-agent-dev/library/proj_1/Brief.pdf';
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'lib_nosummary', title: '无摘要.pdf', summary: undefined, pathOrUri: hiddenPath }),
      makeItem({ id: 'lib_blank', title: '空白摘要.md', summary: '   ', pathOrUri: '/Users/x/.code-agent-dev/library/proj_1/Notes.md' }),
      makeItem({ id: 'lib_summary', title: '有摘要.md', summary: '季度发布节奏', pathOrUri: '/Users/x/.code-agent-dev/library/proj_1/Plan.md' }),
    ]);
    const { container } = render(<LibraryPanel />);
    await screen.findByText('无摘要.pdf');

    // 页面文本与所有 title 属性都不含内部路径 / .code-agent
    expect(container.textContent).not.toContain(hiddenPath);
    expect(container.textContent).not.toContain('.code-agent');
    for (const el of container.querySelectorAll('[title]')) {
      const title = el.getAttribute('title') ?? '';
      expect(title).not.toContain(hiddenPath);
      expect(title).not.toContain('.code-agent');
    }

    // 第二行整行不渲染：无摘要 / 空白摘要的行里没有摘要行元素（也没有空 div）
    expect(document.querySelector('[data-library-item="lib_nosummary"] [class*="text-[11px] text-zinc-500"]')).toBeNull();
    expect(document.querySelector('[data-library-item="lib_blank"] [class*="text-[11px] text-zinc-500"]')).toBeNull();
    // 有摘要的条目仍把摘要渲染成灰色第二行
    const summaryLine = document.querySelector('[data-library-item="lib_summary"] [class*="text-[11px] text-zinc-500"]');
    expect(summaryLine?.textContent).toBe('季度发布节奏');

    // 点标题仍走预览，参数是原始 pathOrUri（动作路径不变）
    fireEvent.click(screen.getByText('无摘要.pdf'));
    expect(openPreview).toHaveBeenCalledWith(hiddenPath);

    useAppStore.setState({ openPreview: originalOpenPreview });
  });

  it('删除是两段式：第一次点进入确认态，第二次才真删', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([makeItem()]);
    render(<LibraryPanel />);
    const button = await screen.findByTestId('library-delete-lib_1');

    fireEvent.click(button);
    await waitFor(() => {
      expect(button.getAttribute('title')).toBe('再点一次确认删除');
    });
    expect(deleteLibraryItem).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => {
      expect(deleteLibraryItem).toHaveBeenCalledWith('lib_1');
    });
  });

  it.each([
    { tags: ['定稿'], editCopy: 'Final' },
    { tags: ['定稿', 'Final'], editCopy: '定稿, Final' },
    { tags: ['Final'], editCopy: 'Final' },
  ])('finds the Final tag in English and round-trips $tags', async ({ tags, editCopy }) => {
    const { language } = useAppStore.getState();
    useAppStore.setState({ language: 'en' });
    try {
      const item = makeItem({ tags });
      listLibraryItems.mockResolvedValue([item]);
      updateLibraryItem.mockResolvedValue({ ...item, title: 'Revised brief' });
      render(<LibraryPanel />);
      await screen.findByTestId('library-edit-lib_1');
      fireEvent.change(screen.getByTestId('library-search'), { target: { value: 'Final' } });
      fireEvent.click(screen.getByTestId('library-edit-lib_1'));
      expect(screen.getByTestId('library-edit-tags')).toHaveProperty('value', editCopy);
      fireEvent.change(screen.getByTestId('library-edit-title'), { target: { value: 'Revised brief' } });
      fireEvent.click(screen.getByTestId('library-edit-save'));
      await waitFor(() => expect(updateLibraryItem).toHaveBeenCalledWith(item.id, expect.objectContaining({ tags })));
    } finally {
      cleanup();
      useAppStore.setState({ language });
    }
  });

  it('编辑标题和标签后保存，列表原地显示返回的新条目', async () => {
    const { fireEvent } = await import('@testing-library/react');
    const original = makeItem();
    const updated = makeItem({ title: '更新后的 Brief', tags: ['需求', '定稿'], summary: '新的摘要' });
    listLibraryItems.mockResolvedValue([original]);
    updateLibraryItem.mockResolvedValue(updated);
    render(<LibraryPanel />);

    fireEvent.click(await screen.findByTestId('library-edit-lib_1'));
    fireEvent.change(screen.getByTestId('library-edit-title'), { target: { value: '更新后的 Brief' } });
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '需求， 定稿,  ' } });
    fireEvent.click(screen.getByTestId('library-edit-save'));

    await waitFor(() => {
      expect(updateLibraryItem).toHaveBeenCalledWith('lib_1', {
        title: '更新后的 Brief',
        tags: ['需求', '定稿'],
        summary: '',
      });
    });
    await waitFor(() => {
      expect(screen.getByText('更新后的 Brief')).toBeTruthy();
    });
  });

  it('标题清空时保存按钮禁用', async () => {
    const { fireEvent } = await import('@testing-library/react');
    listLibraryItems.mockResolvedValue([makeItem()]);
    render(<LibraryPanel />);

    fireEvent.click(await screen.findByTestId('library-edit-lib_1'));
    fireEvent.change(screen.getByTestId('library-edit-title'), { target: { value: '' } });
    expect(screen.getByTestId('library-edit-save')).toHaveProperty('disabled', true);
  });

  // 批 C：资料库改 inline 二级页（侧栏常驻，右侧内容区渲染），
  // 返回语义从「返回应用」按钮改为侧栏直接切换，页内不再画返回按钮。
  it('是 inline 二级页：不接管整窗、不画「返回应用」按钮', async () => {
    listLibraryItems.mockResolvedValue([]);
    useAppStore.getState().setShowLibraryPanel(true);
    render(<LibraryPanel />);
    await waitFor(() => {
      expect(screen.getByTestId('library-panel')).toBeTruthy();
    });
    expect(screen.getByTestId('library-panel').getAttribute('data-page-variant')).toBe('inline');
    expect(screen.queryByTestId('full-screen-page-back')).toBeNull();
    // 返回靠 appStore 的统一让位动作（switchSession/新建会话经它收口）
    useAppStore.getState().closeSecondaryPages();
    expect(useAppStore.getState().showLibraryPanel).toBe(false);
  });

  it('学习状态列：ready 显示可用；failed 显示失败可重试；缺 learnStatus 不得显示可用', async () => {
    const { fireEvent } = await import('@testing-library/react');
    retryLibraryLearn.mockResolvedValue(makeItem({ id: 'lib_fail', learnStatus: 'ready', title: '坏文件.bin' }));
    listLibraryItems.mockResolvedValue([
      makeItem({ id: 'lib_ok', title: '可用稿.md', learnStatus: 'ready' }),
      makeItem({ id: 'lib_fail', title: '坏文件.bin', learnStatus: 'failed', learnError: '不支持抽取文本的格式' }),
      makeItem({ id: 'lib_old', title: '旧条目.md', learnStatus: undefined as unknown as 'pending' }),
    ]);
    render(<LibraryPanel />);
    await screen.findByText('可用稿.md');
    expect(screen.getByText('可用')).toBeTruthy();
    expect(screen.getByText('失败')).toBeTruthy();
    expect(screen.getByText('不支持抽取文本的格式')).toBeTruthy();
    expect(screen.getByText('待处理')).toBeTruthy();
    fireEvent.click(screen.getByTestId('library-retry-lib_fail'));
    await waitFor(() => {
      expect(retryLibraryLearn).toHaveBeenCalledWith('lib_fail');
    });
    fireEvent.click(screen.getByTestId('library-retry-lib_old'));
    await waitFor(() => {
      expect(retryLibraryLearn).toHaveBeenCalledWith('lib_old');
    });
  });

});
