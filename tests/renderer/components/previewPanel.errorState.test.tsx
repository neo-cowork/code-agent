// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import { PreviewPanel, PreviewErrorState } from '../../../src/renderer/components/PreviewPanel';
import { toPreviewErrorState } from '../../../src/renderer/components/previewPanelModel';
import { previewWorkspaceEn, previewWorkspaceZh } from '../../../src/renderer/i18n/previewWorkspace';
import { ArtifactStandingRefresh } from '../../../src/renderer/components/ArtifactStandingRefresh';
import { buildStandingRefreshJobInput } from '@shared/artifactStandingRefresh';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useArtifactFollowStore } from '../../../src/renderer/stores/artifactFollowStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../../..');

function readSource(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}


const domainInvoke = vi.hoisted(() => vi.fn());
const cronCalls = vi.hoisted(() => ({
  createJob: vi.fn().mockResolvedValue({ id: 'job-new' }),
  updateJob: vi.fn().mockResolvedValue({ id: 'job-existing' }),
  saveArtifactRefresh: vi.fn().mockResolvedValue({ id: 'job-html' }),
}));

vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: cronCalls }));

function publishInfoResponse(data: Record<string, unknown>) {
  return { success: true, data };
}

function mockPublishInfo(standingRefresh?: Record<string, unknown>) {
  domainInvoke.mockImplementation(async (_domain: string, action: string) => {
    if (action === 'getPublishInfo') {
      return publishInfoResponse({
        publishState: { kind: 'draft' },
        publishedVersions: [],
        ...(standingRefresh ? { standingRefresh } : {}),
      });
    }
    throw new Error(`unexpected workspace action: ${action}`);
  });
}

beforeEach(() => {
  (window as unknown as { domainAPI: unknown }).domainAPI = { invoke: domainInvoke };
  mockPublishInfo();
});

afterEach(() => {
  delete (window as unknown as { domainAPI?: unknown }).domainAPI;
  domainInvoke.mockReset();
  cronCalls.createJob.mockClear();
  cronCalls.updateJob.mockClear();
  cronCalls.saveArtifactRefresh.mockClear();
  cleanup();
});

// 原 bug 形状：loadContent/handleSave 的 catch 块把三元表达式写反了——
// `err instanceof Error ? err.message : pv.xxxFailed`，导致最常见的 Error
// 实例分支反而裸露原始异常文本，只有非 Error 的冷门分支才走人话 fallback。
// toPreviewErrorState 把这个决策收口成一个函数：message 永远是调用方传入
// 的人话 fallback，不管 err 是不是 Error 实例；detail 才装原始文本。
describe('toPreviewErrorState — message 永远人话，detail 才装原始异常文本', () => {
  it('Error 实例：message 仍是人话 fallback，不是 err.message', () => {
    const err = new Error("ENOENT: no such file or directory, open '/tmp/x.md'");
    const result = toPreviewErrorState(err, '加载文件失败');
    expect(result.message).toBe('加载文件失败');
    expect(result.detail).toBe("ENOENT: no such file or directory, open '/tmp/x.md'");
  });

  it('非 Error 拒绝值：message 依旧是人话 fallback，detail 兜底转字符串', () => {
    const result = toPreviewErrorState('raw string rejection', '保存失败');
    expect(result.message).toBe('保存失败');
    expect(result.detail).toBe('raw string rejection');
  });

  it('文件不存在（ENOENT 消息或 code）返回未生成提示，其它读取失败保留 loadFileFailedNamed（zh / en）', () => {
    const zhFallback = previewWorkspaceZh.previewWorkspace.preview.loadFileFailedNamed.replace('{name}', 'summary-zh.md');
    const zhNotFound = previewWorkspaceZh.previewWorkspace.preview.fileNotFoundNamed.replace('{name}', 'summary-zh.md');
    const enFallback = previewWorkspaceEn.previewWorkspace.preview.loadFileFailedNamed.replace('{name}', 'summary-en.md');
    const enNotFound = previewWorkspaceEn.previewWorkspace.preview.fileNotFoundNamed.replace('{name}', 'summary-en.md');

    const ipcMissing = new Error("ENOENT: no such file or directory, open '/tmp/summary-zh.md'");
    expect(toPreviewErrorState(ipcMissing, zhFallback, zhNotFound)).toEqual({
      message: 'summary-zh.md 还没有生成，或已被移动、删除',
      detail: "ENOENT: no such file or directory, open '/tmp/summary-zh.md'",
    });

    const codedMissing = Object.assign(new Error('missing file'), { code: 'ENOENT' });
    expect(toPreviewErrorState(codedMissing, enFallback, enNotFound)).toEqual({
      message: 'summary-en.md has not been created yet, or it was moved or deleted',
      detail: 'missing file',
    });

    const permissionErr = new Error("EACCES: permission denied, open '/tmp/summary-zh.md'");
    expect(toPreviewErrorState(permissionErr, zhFallback, zhNotFound)).toEqual({
      message: '加载文件失败：summary-zh.md',
      detail: "EACCES: permission denied, open '/tmp/summary-zh.md'",
    });
  });
});

// PreviewPanel 加载/保存失败此前把 IPC 原始报错（invokeWorkspace 抛出的
// response.error.message，通常是英文异常文本）直接当 error 状态渲染。现在
// error 永远是人话摘要（loadFileFailed/saveFailed 等既有键），原始文本只
// 挂进 title tooltip——回归钉子：断言原始 detail 文本不会作为可见文本节点
// 出现，只能出现在 title="..." 属性里。
describe('PreviewErrorState — 加载/保存失败人话化', () => {
  it('展示人话摘要，原始错误文本只进 title tooltip 不裸露成可见文案', () => {
    const raw = "ENOENT: no such file or directory, open '/Users/x/broken.md'";
    const html = renderToStaticMarkup(
      <PreviewErrorState message="加载文件失败" detail={raw} onRetry={vi.fn()} />,
    );

    expect(html).toContain('加载文件失败');
    expect(html).toContain(`title="${raw.replace(/'/g, '&#x27;')}"`);
    // 原文只应该出现一次——即 title 属性里那一次，可见文本节点里不能再出现一遍
    const visibleText = html.replace(/title="[^"]*"/, '');
    expect(visibleText).not.toContain(raw);
  });

  it('没有 detail 时不渲染 title 属性', () => {
    const html = renderToStaticMarkup(
      <PreviewErrorState message="保存失败" onRetry={vi.fn()} />,
    );

    expect(html).toContain('保存失败');
    expect(html).not.toContain('title=');
  });
});

// 接线钉子：只单测 toPreviewErrorState/PreviewErrorState 本身，钉不住调用点是否
// 真的接了它们——把 loadContent/handleSave 的 catch 块改回旧 bug 形状
// （`setErrorState(err instanceof Error ? err.message : pv.xxxFailed)`）不会让
// 上面两个 describe 变红。读源文件断言调用点真实形状（先例：mainTaskModelCopy.test.ts）。
describe('PreviewPanel 接线钉子 — catch 块真的走 toPreviewErrorState', () => {
  it('loadContent/handleSave 的 catch 调用 toPreviewErrorState，不退回把 err.message 直接当主文案的旧形状', () => {
    const source = readSource('src/renderer/components/PreviewPanel.tsx');

    expect(source).toContain('const displayName = errorScreenshotName ?? basename(filePath);');
    expect(source).toContain("toPreviewErrorState(err, pv.loadFileFailedNamed.replace('{name}', displayName), pv.fileNotFoundNamed.replace('{name}', displayName))");
    expect(source).toContain('toPreviewErrorState(err, pv.saveFailed)');
    expect(source).not.toContain('err instanceof Error ? err.message : pv.loadFileFailed');
    expect(source).not.toContain('err instanceof Error ? err.message : pv.saveFailed');
  });
});

describe('PreviewPanel 文件头收敛', () => {
  it('路径置顶且可复制，直接动作只留外部打开与更多，底部路径栏已删除', () => {
    const source = readSource('src/renderer/components/PreviewPanel.tsx');
    const header = source.slice(
      source.indexOf('{/* Single header:'),
      source.indexOf('{/* Content */}'),
    );

    expect(header).toContain('aria-label={pv.copyPath}');
    expect(source).toContain('const copyPathTitle = previewFilePath ? formatPathForDisplay(previewFilePath) : activeTab.title;');
    expect(header).toContain('title={screenshotLabel ? pv.copyPath : copyPathTitle}');
    expect(header.match(/<ExternalLink/g)).toHaveLength(1);
    expect(header.match(/<MoreHorizontal/g)).toHaveLength(1);
    expect(source).not.toContain('Footer - File path');
  });
});

describe('ArtifactStandingRefresh 弹窗保存', () => {
  it('无既有任务：保存调 createJob，payload 等于 buildStandingRefreshJobInput 的输出', async () => {
    render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-report.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));

    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    const textarea = await screen.findByPlaceholderText(/汇总本周进展/);
    fireEvent.change(textarea, { target: { value: 'Refresh weekly numbers' } });
    fireEvent.click(screen.getByText('每周'));
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => expect(cronCalls.createJob).toHaveBeenCalledTimes(1));
    expect(cronCalls.updateJob).not.toHaveBeenCalled();
    const input = cronCalls.createJob.mock.calls[0][0];
    expect(input).toEqual(
      buildStandingRefreshJobInput(
        { path: '/tmp/wt/weekly-report.json', instruction: 'Refresh weekly numbers', cadence: 'weekly' },
        '/tmp/wt',
      ),
    );
    // 关键字段直接核一遍，读测试不需要反推 builder
    expect(input.metadata.artifactRefresh.path).toBe('/tmp/wt/weekly-report.json');
    expect(input.schedule).toEqual({ type: 'cron', expression: '0 9 * * 1' });
    expect(input.tags).toContain('artifact-refresh');
  });

  it.each(['md', 'html'])('passes only the artifact tab’s source in %s refresh setup', async extension => {
    const filePath = `/tmp/wt/weekly-report.${extension}`;
    render(<ArtifactStandingRefresh filePath={filePath} groupingSourceSessionId="artifact-chat" />);
    fireEvent.click(await screen.findByTestId('artifact-standing-refresh-chip'));
    fireEvent.change(await screen.findByPlaceholderText(/汇总本周进展/), { target: { value: 'Refresh weekly numbers' } });
    fireEvent.click(screen.getByText('保存'));
    if (extension === 'html') {
      expect(cronCalls.saveArtifactRefresh).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filePath, groupingSourceSessionId: 'artifact-chat' }));
      expect(cronCalls.createJob).not.toHaveBeenCalled();
    } else {
      expect(cronCalls.createJob).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        metadata: expect.objectContaining({ groupingSourceSessionId: 'artifact-chat' }),
      }));
      expect(cronCalls.saveArtifactRefresh).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(screen.queryByPlaceholderText(/汇总本周进展/)).toBeNull());
  });

  it('已有任务（standingRefresh.jobId）：保存改走 updateJob 并带回原 jobId', async () => {
    mockPublishInfo({
      jobId: 'job-existing',
      enabled: true,
      cadence: 'daily',
      instruction: '旧指令',
      lastRunAt: 111,
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-report.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));

    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    // 编辑态回填旧指令
    await waitFor(() => screen.getByDisplayValue('旧指令'));
    fireEvent.change(screen.getByDisplayValue('旧指令'), { target: { value: '新指令' } });
    fireEvent.click(screen.getByText('每小时'));
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => expect(cronCalls.updateJob).toHaveBeenCalledTimes(1));
    expect(cronCalls.createJob).not.toHaveBeenCalled();
    expect(cronCalls.updateJob.mock.calls[0][0]).toBe('job-existing');
    expect(cronCalls.updateJob.mock.calls[0][1].metadata.artifactRefresh).toMatchObject({
      path: '/tmp/wt/weekly-report.json',
      instruction: '新指令',
      cadence: 'hourly',
    });
  });

  it('既有任务已被删除：updateJob 返回 null 时保留弹窗并显示保存失败', async () => {
    cronCalls.updateJob.mockResolvedValueOnce(null);
    mockPublishInfo({
      jobId: 'job-deleted-before-save',
      enabled: true,
      cadence: 'daily',
      instruction: '旧指令',
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-report.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));

    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    await waitFor(() => screen.getByDisplayValue('旧指令'));
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => screen.getByTestId('standing-refresh-save-error'));
    expect(cronCalls.updateJob).toHaveBeenCalledWith(
      'job-deleted-before-save',
      expect.any(Object),
    );
    expect(screen.getByPlaceholderText(/汇总本周进展/)).not.toBeNull();
    expect(screen.getByTestId('standing-refresh-save-error').textContent).toBe('保存自动更新设置失败');
  });

  it('保存失败：显示人话错误，不抛原始 IPC 文本', async () => {
    cronCalls.createJob.mockRejectedValueOnce(new Error('IPC blew up with raw stack'));
    render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-report.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));

    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    fireEvent.change(await screen.findByPlaceholderText(/汇总本周进展/), { target: { value: 'do it' } });
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => screen.getByTestId('standing-refresh-save-error'));
    expect(screen.getByTestId('standing-refresh-save-error').textContent).not.toContain('IPC blew up');
  });
});

describe('ArtifactStandingRefresh chip 状态', () => {
  it('无任务时是设置入口；有任务时显示节奏', async () => {
    const { unmount } = render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toContain('设置自动更新'));
    unmount();

    mockPublishInfo({ jobId: 'job-1', enabled: true, cadence: 'daily', instruction: 'x' });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toContain('自动更新'));
    expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toContain('每天');
  });

  it('lastRefreshFailed 在场：chip 只显示短状态「已保留上一版」，时间/原因进 title，label 无 truncate', async () => {
    const at = new Date(2026, 9, 4, 1, 2, 3).getTime();
    mockPublishInfo({
      jobId: 'job-1',
      enabled: true,
      cadence: 'daily',
      instruction: 'x',
      lastRefreshFailed: { at, reason: 'agent run failed: boom' },
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);

    // 等 failure 态渲染出来（初始是 setup 态）
    const chip = await waitFor(() => {
      const el = screen.getByTestId('artifact-standing-refresh-chip');
      expect(el.textContent).toContain('更新失败·已保留上一版');
      return el;
    });
    // 「已保留上一版」常显完整：失败 label 元素不得带 truncate（textContent 断言
    // 抓不住视觉截断，旧形状长标签 + truncate 会把它截成「已…」只剩 hover 可见）
    const label = chip.querySelector('span');
    expect(label).not.toBeNull();
    expect(label?.className).not.toContain('truncate');
    // 失败态 chip 本身也不设 max-w 上限，短状态任何宽度都放得下
    expect(chip.className).not.toContain('max-w-');
    // 可见文案不含时间（旧形状把时间塞进 label 后被截断）
    expect(chip.textContent).not.toMatch(/\d{1,2}:\d{2}/);
    // 原因属工程细节：进 tooltip，不进可见文案
    expect(chip.textContent).not.toContain('boom');
    const title = chip.getAttribute('title') ?? '';
    expect(title).toContain('原因：运行出错，详情见这个定时任务的运行记录');
    expect(title).not.toContain('boom');
    // 时间包含本地年月日与时分，且 zh 界面不出 AM/PM
    expect(title).toMatch(/(?<!\d)2026\/10\/0?4 01:02(?::03)?(?!\d)/);
    expect(title).not.toMatch(/\b[AP]M\b/);
  });

  it.each([
    ['zh', 'agent run ended without any reply or change', '这次运行没有回复，也没有改动文件'],
    ['zh', 'agent run failed: 429 {"code":"1308","message":"usage limit"}', '模型额度/余额用完了。恢复时间以服务商为准'],
    ['zh', 'agent run failed: Cron job run exceeded its 900s time limit.', '这次运行超时被停了'],
    ['zh', 'refreshed file is missing', '更新后找不到这份文件'],
    ['zh', 'refreshed file is empty', '更新后的文件是空的'],
    ['zh', 'refreshed json does not parse: Unexpected end of JSON input', '更新后的文件已损坏，打不开'],
    ['zh', 'refreshed office file does not start with the zip magic bytes', '更新后的文件已损坏，打不开'],
    ['zh', 'refreshed file is empty; pre-run snapshot restore also failed', '更新后的文件是空的；上一版也没能恢复'],
    ['zh', 'agent run ended without any reply, but the file changed during the run', '这次运行没有回复，但期间文件有改动，可能只改了一半'],
    ['zh', 'some future reason', '运行出错，详情见这个定时任务的运行记录'],
    ['en', 'agent run ended without any reply or change', 'The run ended without a reply or any change to the file'],
    ['en', 'agent run failed: Cron job run exceeded its 900s time limit.; pre-run snapshot restore also failed', 'This run was stopped because it timed out. The previous version could not be restored either'],
  ] as const)('失败原因跟随界面语言（%s）：%s', async (language, reason, expected) => {
    mockPublishInfo({ jobId: 'job-1', enabled: true, cadence: 'daily', instruction: 'x', lastRefreshFailed: { at: 1, reason } });
    useAppStore.getState().setLanguage(language);
    try {
      render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
      const label = language === 'zh' ? '原因：' : 'Reason: ';
      await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').getAttribute('title')?.split(label)[1]).toBe(expected));
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });

  it.each([
    ['agent run ended without any reply or change', '更新失败·已保留上一版', '文件保持上一版本'],
    ['agent run ended without any reply, but the file changed during the run', '更新没做完·请检查文件', '请检查文件内容'],
    ['refreshed file is empty; pre-run snapshot restore also failed', '更新没做完·请检查文件', '请检查文件内容'],
  ])('文件没停在上一版时，不说「已保留上一版」：%s', async (reason, label, detail) => {
    mockPublishInfo({ jobId: 'job-1', enabled: true, cadence: 'daily', instruction: 'x', lastRefreshFailed: { at: 1, reason } });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);

    const chip = screen.getByTestId('artifact-standing-refresh-chip');
    await waitFor(() => expect(chip.textContent).toBe(label));
    expect(chip.getAttribute('title')).toContain(detail);
  });

  it('en 语言：失败 chip 是英文短状态，title 用 en-US 格式化时间', async () => {
    const at = new Date(2026, 9, 4, 1, 2, 3).getTime();
    mockPublishInfo({
      jobId: 'job-1',
      enabled: true,
      cadence: 'daily',
      instruction: 'x',
      lastRefreshFailed: { at, reason: 'agent run failed: boom' },
    });
    useAppStore.getState().setLanguage('en');
    try {
      render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);

      const chip = await waitFor(() => {
        const el = screen.getByTestId('artifact-standing-refresh-chip');
        expect(el.textContent).toContain('Refresh failed · previous version kept');
        return el;
      });
      expect(chip.textContent).not.toMatch(/\d{1,2}:\d{2}/);
      const label = chip.querySelector('span');
      expect(label?.className).not.toContain('truncate');
      const title = chip.getAttribute('title') ?? '';
      // main: en-US toLocaleString（12h AM/PM）；MIXED 后: 共享 formatDateTime(at,'en')。
      // 二者择一即可，但 en 误走 zh-CN 路径（2026/10/04 …）两者都不满足。
      const accepted = [new Date(at).toLocaleString('en-US'), formatDateTime(at, 'en')];
      expect(accepted.some((t) => title.includes(t))).toBe(true);
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });
});

// FU1（N-ARTIFACT-STANDING-REFRESH-REALRUN-FU1）：chip 必须展示任务真实调度——
// 用户在 Cron 中心把任务改成每 5 分钟后，metadata cadence 不变（还是 daily），
// chip 不能再按 cadence 显示「每天」。非预设节奏的弹窗不按任何节奏按钮，
// 不另选就保存则保留现调度（update payload 不带 scheduleType/schedule）。
describe('ArtifactStandingRefresh 真实调度展示', () => {
  const EVERY_FIVE_MINUTES = { type: 'every', interval: 5, unit: 'minutes' } as const;

  it('任务被改成每 5 分钟：chip 显示「自动更新·每 5 分钟」（zh）', async () => {
    mockPublishInfo({
      jobId: 'job-5min', enabled: true, cadence: 'daily', instruction: 'x',
      schedule: EVERY_FIVE_MINUTES,
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toBe('自动更新·每 5 分钟'));
  });

  it('en 语言：同一任务 chip 是 Auto refresh · Every 5 minutes', async () => {
    mockPublishInfo({
      jobId: 'job-5min', enabled: true, cadence: 'daily', instruction: 'x',
      schedule: EVERY_FIVE_MINUTES,
    });
    useAppStore.getState().setLanguage('en');
    try {
      render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
      await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toBe('Auto refresh · Every 5 minutes'));
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });

  it('cron 表达式型非预设调度同样人话化（*/5 * * * * → 每 5 分钟）', async () => {
    mockPublishInfo({
      jobId: 'job-cron5', enabled: true, cadence: 'daily', instruction: 'x',
      schedule: { type: 'cron', expression: '*/5 * * * *' },
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toBe('自动更新·每 5 分钟'));
  });

  it('预设调度仍用节奏词：hourly 预设（every 1 hours）→ 每小时', async () => {
    mockPublishInfo({
      jobId: 'job-h', enabled: true, cadence: 'hourly', instruction: 'x',
      schedule: { type: 'every', interval: 1, unit: 'hours' },
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toBe('自动更新·每小时'));
  });

  it('旧载荷（无 schedule 键）回退 cadence 词：chip 每天且弹窗仍预按「每天」', async () => {
    mockPublishInfo({ jobId: 'job-old', enabled: true, cadence: 'daily', instruction: '旧指令' });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => expect(screen.getByTestId('artifact-standing-refresh-chip').textContent).toBe('自动更新·每天'));

    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    await waitFor(() => screen.getByDisplayValue('旧指令'));
    expect(screen.getByRole('button', { name: '每天' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('standing-refresh-current-schedule')).toBeNull();
  });

  it('非预设节奏弹窗：三个节奏按钮都不按，并展示当前节奏行', async () => {
    mockPublishInfo({
      jobId: 'job-5min', enabled: true, cadence: 'daily', instruction: 'x',
      schedule: EVERY_FIVE_MINUTES,
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));
    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));

    for (const name of ['每小时', '每天', '每周']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByTestId('standing-refresh-current-schedule').textContent).toBe('当前节奏：每 5 分钟（不另选则保持）');
  });

  it('不另选节奏就保存：updateJob 不带 scheduleType/schedule，metadata cadence 原样保留', async () => {
    mockPublishInfo({
      jobId: 'job-5min', enabled: true, cadence: 'daily', instruction: '旧指令',
      schedule: EVERY_FIVE_MINUTES,
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));
    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    fireEvent.change(await screen.findByDisplayValue('旧指令'), { target: { value: '新指令' } });
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => expect(cronCalls.updateJob).toHaveBeenCalledTimes(1));
    expect(cronCalls.createJob).not.toHaveBeenCalled();
    const updates = cronCalls.updateJob.mock.calls[0][1] as Record<string, unknown>;
    expect('scheduleType' in updates).toBe(false);
    expect('schedule' in updates).toBe(false);
    expect((updates.metadata as { artifactRefresh: { cadence: string; instruction: string } }).artifactRefresh)
      .toMatchObject({ cadence: 'daily', instruction: '新指令' });
  });

  it('另选节奏按钮后保存：照常带该预设的 scheduleType/schedule', async () => {
    mockPublishInfo({
      jobId: 'job-5min', enabled: true, cadence: 'daily', instruction: '旧指令',
      schedule: EVERY_FIVE_MINUTES,
    });
    render(<ArtifactStandingRefresh filePath="/tmp/wt/a.json" />);
    await waitFor(() => screen.getByTestId('artifact-standing-refresh-chip'));
    fireEvent.click(screen.getByTestId('artifact-standing-refresh-chip'));
    await screen.findByDisplayValue('旧指令');
    fireEvent.click(screen.getByRole('button', { name: '每周' }));
    fireEvent.click(screen.getByText('保存'));

    await waitFor(() => expect(cronCalls.updateJob).toHaveBeenCalledTimes(1));
    const updates = cronCalls.updateJob.mock.calls[0][1] as Record<string, unknown>;
    expect(updates.scheduleType).toBe('cron');
    expect(updates.schedule).toEqual({ type: 'cron', expression: '0 9 * * 1' });
    expect((updates.metadata as { artifactRefresh: { cadence: string } }).artifactRefresh.cadence).toBe('weekly');
  });

  function mockMachineTimeZone(timeZone: string) {
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    return vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...original.call(this), timeZone };
    });
  }

  it('异地时区自定义 cron（Pacific/Auckland 看 Asia/Shanghai）：zh chip、title 与弹窗当前节奏均带时区后缀', async () => {
    const tzSpy = mockMachineTimeZone('Pacific/Auckland');
    try {
      mockPublishInfo({
        jobId: 'job-tz-zh',
        enabled: true,
        cadence: 'daily',
        instruction: '每周五汇总进展',
        schedule: { type: 'cron', expression: '0 21 * * *', timezone: 'Asia/Shanghai' },
      });
      render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-notes.md" />);
      const chip = await waitFor(() => {
        const el = screen.getByTestId('artifact-standing-refresh-chip');
        expect(el.textContent).toBe('自动更新·每天 21:00（中国标准时间）');
        return el;
      });
      expect(chip.getAttribute('title')).toBe('自动更新·每天 21:00（中国标准时间）');

      fireEvent.click(chip);
      expect(await screen.findByTestId('standing-refresh-current-schedule')).toBeTruthy();
      expect(screen.getByTestId('standing-refresh-current-schedule').textContent)
        .toBe('当前节奏：每天 21:00（中国标准时间）（不另选则保持）');
    } finally {
      tzSpy.mockRestore();
    }
  });

  it('异地时区自定义 cron（Pacific/Auckland 看 Asia/Shanghai）：en chip、title 与弹窗当前节奏均带时区后缀', async () => {
    const tzSpy = mockMachineTimeZone('Pacific/Auckland');
    useAppStore.getState().setLanguage('en');
    try {
      mockPublishInfo({
        jobId: 'job-tz-en',
        enabled: true,
        cadence: 'daily',
        instruction: 'Summarize weekly updates',
        schedule: { type: 'cron', expression: '0 21 * * *', timezone: 'Asia/Shanghai' },
      });
      render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-notes.md" />);
      const chip = await waitFor(() => {
        const el = screen.getByTestId('artifact-standing-refresh-chip');
        expect(el.textContent).toBe('Auto refresh · Daily at 21:00 (China Standard Time)');
        return el;
      });
      expect(chip.getAttribute('title')).toBe('Auto refresh · Daily at 21:00 (China Standard Time)');

      fireEvent.click(chip);
      expect(await screen.findByTestId('standing-refresh-current-schedule')).toBeTruthy();
      expect(screen.getByTestId('standing-refresh-current-schedule').textContent)
        .toBe('Current schedule: Daily at 21:00 (China Standard Time) (kept unless you choose one)');
    } finally {
      useAppStore.getState().setLanguage('zh');
      tzSpy.mockRestore();
    }
  });

  it('同本地时区自定义 cron（Asia/Shanghai 看 Asia/Shanghai）：zh/en chip 与弹窗均不带多余时区后缀', async () => {
    const tzSpy = mockMachineTimeZone('Asia/Shanghai');
    try {
      mockPublishInfo({
        jobId: 'job-tz-same',
        enabled: true,
        cadence: 'daily',
        instruction: '汇总本周进展',
        schedule: { type: 'cron', expression: '0 21 * * *', timezone: 'Asia/Shanghai' },
      });
      const { unmount } = render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-notes.md" />);
      const zhChip = await waitFor(() => {
        const el = screen.getByTestId('artifact-standing-refresh-chip');
        expect(el.textContent).toBe('自动更新·每天 21:00');
        return el;
      });
      expect(zhChip.getAttribute('title')).toBe('自动更新·每天 21:00');
      fireEvent.click(zhChip);
      expect((await screen.findByTestId('standing-refresh-current-schedule')).textContent)
        .toBe('当前节奏：每天 21:00（不另选则保持）');
      unmount();

      useAppStore.getState().setLanguage('en');
      render(<ArtifactStandingRefresh filePath="/tmp/wt/weekly-notes.md" />);
      const enChip = await waitFor(() => {
        const el = screen.getByTestId('artifact-standing-refresh-chip');
        expect(el.textContent).toBe('Auto refresh · Daily at 21:00');
        return el;
      });
      expect(enChip.getAttribute('title')).toBe('Auto refresh · Daily at 21:00');
      fireEvent.click(enChip);
      expect((await screen.findByTestId('standing-refresh-current-schedule')).textContent)
        .toBe('Current schedule: Daily at 21:00 (kept unless you choose one)');
    } finally {
      useAppStore.getState().setLanguage('zh');
      tzSpy.mockRestore();
    }
  });
});

describe('session preview selection', () => {
  const a = '出行清单.md';
  const b = '集合提醒.md';
  const failure = '加载文件失败：出行清单.md';
  const body = '八点东门见';
  const store = useAppStore.getState();

  beforeEach(() => {
    useAppStore.setState({
      language: 'zh', previewTabs: [], activePreviewTabId: null,
      workbenchTabs: [], activeWorkbenchTab: null, workbenchBySession: {}, workbenchSessionKey: null,
    });
    domainInvoke.mockImplementation(async (_domain, action, payload) => {
      if (action !== 'readFile') return { success: false };
      if (payload.filePath === '/tmp/' + a) throw new Error('EACCES');
      if (payload.filePath === '/tmp/' + b) return { success: true, data: body };
      throw new Error('unexpected file');
    });
    store.syncWorkbenchForSession('A');
    store.openPreview('/tmp/' + a);
  });

  it('opens a missing delivery from the reply and names it in the preview panel', async () => {
    domainInvoke.mockImplementation(async (_domain, action, payload) => {
      if (action === 'readFile' && payload.filePath.endsWith('missing.html')) throw new Error('ENOENT');
      return { success: false };
    });
    render(<><MessageContent content="[打开预览](!preview missing.html)" isUser={false} /><PreviewPanel /></>);
    fireEvent.click(await screen.findByRole('button', { name: '打开预览' }));
    const message = previewWorkspaceZh.previewWorkspace.preview.fileNotFoundNamed.replace('{name}', 'missing.html');
    expect(await screen.findByText(message)).toBeTruthy();
  });

  async function checkPreview(name: string, expected: string) {
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain(name);
    expect(screen.getByLabelText('复制文件路径').textContent).toBe(name + ' · 当前文件');
    await waitFor(() => expect(document.body.textContent).toContain(expected), { timeout: 5000 });
    expect(screen.queryByText(expected === body ? failure : body)).toBeNull();
    expect(screen.queryByText('加载中…')).toBeNull();
  }

  it('A→B→A→B keeps selected tab, header and failed or cached body aligned', async () => {
    render(<><WorkbenchTabs /><PreviewPanel /></>);
    await checkPreview(a, failure);
    act(() => {
      store.syncWorkbenchForSession('B');
      store.openPreview('/tmp/' + b);
    });
    await checkPreview(b, body);
    act(() => store.syncWorkbenchForSession('A'));
    await checkPreview(a, failure);
    act(() => store.syncWorkbenchForSession('B'));
    await checkPreview(b, body);
  });

  afterEach(() => {
    cleanup();
    useArtifactFollowStore.getState().reset();
    useSessionStore.setState({ currentSessionId: null });
  });

  it.each(['refresh', 'resume follow', 'published version'])(
    'restarts interrupted %s on return to a loaded tab',
    async (action) => {
      const file = '/tmp/' + b;
      const snapshotPath = '/tmp/reminder.published-v1.md';
      const target = action === 'published version' ? snapshotPath : file;
      const first = Promise.withResolvers<unknown>();
      const retry = Promise.withResolvers<unknown>();
      const reads: string[] = [];
      const invoke = domainInvoke.getMockImplementation()!;
      domainInvoke.mockImplementation((domain, op, payload) => {
        if (op === 'getPublishInfo' && payload.filePath === file) {
          return publishInfoResponse({
            publishState: { kind: 'draft' },
            publishedVersions: [{ version: 1, publishedAt: 1, snapshotPath }],
          });
        }
        if (op === 'readFile' && payload.filePath !== '/tmp/' + a) {
          reads.push(payload.filePath);
          if (reads.length > 1) return reads.length === 2 ? first.promise : retry.promise;
        }
        return invoke(domain, op, payload);
      });
      store.syncWorkbenchForSession('B');
      store.openPreview(file);
      if (action === 'resume follow') {
        useSessionStore.setState({ currentSessionId: 'B' });
        const follow = useArtifactFollowStore.getState();
        follow.start({ sessionId: 'B', path: file, attention: true });
        follow.setSessionPaused('B', true);
      }
      render(<><WorkbenchTabs /><PreviewPanel /></>);
      await checkPreview(b, body);
      if (action === 'published version') {
        fireEvent.click(await screen.findByRole('button', { name: '版本' }));
        fireEvent.click(screen.getByText(/^v1 /));
      } else if (action === 'resume follow') {
        fireEvent.click(screen.getByText('恢复跟随'));
      } else {
        fireEvent.click(screen.getByLabelText('更多操作'));
        fireEvent.click(screen.getByText('刷新'));
      }
      await waitFor(() => expect(reads).toEqual([file, target]));
      act(() => store.syncWorkbenchForSession('A'));
      await checkPreview(a, failure);
      act(() => store.syncWorkbenchForSession('B'));
      await waitFor(() => expect(reads).toEqual([file, target, target]));
      await act(async () => first.resolve({ success: true, data: '过期结果' }));
      expect(screen.getByText('加载中…')).toBeTruthy();
      expect(screen.queryByText(body)).toBeNull();
      await act(async () => retry.resolve({ success: true, data: '九点西门见' }));
      await checkPreview(b, '九点西门见');
      expect(screen.queryByText('过期结果')).toBeNull();
    },
  );

  it.each(['success', 'failure'])('drops late A read %s after switching to cached B', async (result) => {
    const pending = Promise.withResolvers<unknown>();
    const invoke = domainInvoke.getMockImplementation()!;
    domainInvoke.mockImplementation((domain, action, payload) =>
      action === 'readFile' && payload.filePath === '/tmp/' + a ? pending.promise : invoke(domain, action, payload));
    store.syncWorkbenchForSession('B');
    store.openPreview('/tmp/' + b);
    render(<><WorkbenchTabs /><PreviewPanel /></>);
    await checkPreview(b, body);
    act(() => store.syncWorkbenchForSession('A'));
    await screen.findByText('加载中…');
    expect(screen.queryByText(body)).toBeNull();
    act(() => store.syncWorkbenchForSession('B'));
    await checkPreview(b, body);
    await act(async () => {
      if (result === 'failure') pending.reject(new Error('late failure'));
      else pending.resolve({ success: true, data: 'late content' });
    });
    await checkPreview(b, body);
    expect(useAppStore.getState().previewTabs.find(tab => tab.path === '/tmp/' + a)?.isLoaded).toBe(false);
  });
});
