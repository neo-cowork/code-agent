// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeDomainMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  invokeDomain: invokeDomainMock,
  ipcService: { invoke: vi.fn(), on: vi.fn(() => () => {}) },
  default: { invoke: vi.fn(), on: vi.fn(() => () => {}) },
}));

const readWorkspaceImageAsDataUrlMock = vi.hoisted(() => vi.fn());
const exportImagePdfMock = vi.hoisted(() =>
  vi.fn<typeof import('../../../src/renderer/components/design/designFiles').exportImagePdf>(),
);
const exportCanvasPptxMock = vi.hoisted(() =>
  vi.fn<typeof import('../../../src/renderer/components/design/designFiles').exportCanvasPptx>(),
);
vi.mock('../../../src/renderer/components/design/designFiles', () => ({
  readWorkspaceImageAsDataUrl: readWorkspaceImageAsDataUrlMock,
  exportImagePdf: exportImagePdfMock,
  exportCanvasPptx: exportCanvasPptxMock,
}));

import { LivePreviewFrame } from '../../../src/renderer/components/LivePreview/LivePreviewFrame';
import { TweakPanel } from '../../../src/renderer/components/LivePreview/TweakPanel';
import { useAppStore, type LivePreviewSelectedElement } from '../../../src/renderer/stores/appStore';
import {
  formatCanvasError,
  useDesignCanvasStore,
} from '../../../src/renderer/components/design/designCanvasStore';
import { useDesignCanvasExports } from '../../../src/renderer/components/design/useDesignCanvasExports';
import {
  computeResizeExpandPlan,
  RESIZE_RATIO_PRESETS,
} from '../../../src/renderer/components/design/designCanvasResizeRatio';
import { DesignImageToolbar } from '../../../src/renderer/components/design/DesignImageToolbar';
import { languages } from '../../../src/renderer/i18n';
import type { CanvasImageNode } from '../../../src/renderer/components/design/designCanvasTypes';
import { useI18n } from '../../../src/renderer/hooks/useI18n';

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

const SAMPLE_SELECTED: LivePreviewSelectedElement = {
  file: '/repo/src/App.jsx',
  relativeFile: 'src/App.jsx',
  line: 12,
  column: 4,
  tag: 'h1',
  text: 'Corner Bakery',
  rect: { x: 0, y: 0, width: 320, height: 48 },
  className: 'text-2xl font-bold',
};

function setupDevServerTab(url = 'http://localhost:4173', selected: LivePreviewSelectedElement | null = SAMPLE_SELECTED) {
  useAppStore.setState({
    previewTabs: [],
    activePreviewTabId: null,
    workbenchTabs: [],
    activeWorkbenchTab: null,
  });
  useAppStore.getState().openLivePreview(url, 'dev-session-1');
  const tabId = useAppStore.getState().activePreviewTabId!;
  if (selected) {
    useAppStore.getState().setSelectedElement(tabId, selected);
  }
  return tabId;
}

function assertNoCjk(el: HTMLElement): void {
  expect(CJK_RE.test(el.textContent ?? ''), `Unexpected CJK in text: ${el.textContent}`).toBe(false);
  for (const attr of ['title', 'aria-label', 'placeholder'] as const) {
    for (const node of el.querySelectorAll(`[${attr}]`)) {
      const val = node.getAttribute(attr) ?? '';
      expect(CJK_RE.test(val), `Unexpected CJK in ${attr}: ${val}`).toBe(false);
    }
  }
}

describe('LivePreviewFrame selection bar and diagnostics i18n', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeDomainMock.mockReset();
    document.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').forEach((m) => m.remove());
    useAppStore.setState({ language: 'zh' });
  });

  afterEach(() => {
    cleanup();
    document.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').forEach((m) => m.remove());
    useAppStore.setState({ language: 'zh' });
    vi.useRealTimers();
  });

  it('renders selection bar in zh (matching old strings) and switches cleanly to en with no CJK', () => {
    const tabId = setupDevServerTab('http://localhost:4173', null);
    render(<LivePreviewFrame tabId={tabId} devServerUrl="http://localhost:4173" />);
    act(() => useAppStore.getState().setSelectedElement(tabId, SAMPLE_SELECTED));

    const bar = screen.getByTestId('live-preview-selection-bar');
    expect(bar.textContent).toContain('selected');
    expect(bar.textContent).toContain('跳转源码');
    expect(bar.textContent).toContain('清除');
    expect(bar.textContent).toContain('发送');
    expect(
      screen.getByPlaceholderText('这里改成…（针对选中元素的反馈，回车发送）'),
    ).toBeTruthy();
    expect(
      screen.getByTitle('在编辑器打开并跳转到该行（需 workingDirectory 设为项目根）'),
    ).toBeTruthy();
    expect(screen.getByTitle('把反馈发给 agent，针对选中元素定向修改')).toBeTruthy();

    act(() => useAppStore.getState().setLanguage('en'));

    expect(bar.textContent).toContain('Open source code');
    expect(bar.textContent).toContain('Clear');
    expect(bar.textContent).toContain('Send');
    assertNoCjk(bar);
  });

  it('renders every diagnostic reason and CSP fallback in zh and updates live on language switch to en', async () => {
    // 1) iframeLoadedNoBridge + noMetaCsp
    const tabId1 = setupDevServerTab('http://localhost:4173', null);
    const { container, unmount } = render(
      <LivePreviewFrame tabId={tabId1} devServerUrl="http://localhost:4173" />,
    );
    fireEvent.load(screen.getByTitle('Live Preview'));
    act(() => vi.advanceTimersByTime(6_000));
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(container.textContent).toContain(
      'iframe 加载完成但 bridge 未报 ready —— 可能 spike-app 未装 vite-plugin-code-agent-bridge，或 bridge runtime 未注入',
    );
    expect(container.textContent).toContain('meta CSP 未注入（可能通过 HTTP header）');

    // Switch language while diagnostic is already on screen
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(container);
    expect(container.textContent).toContain('No meta CSP found');
    unmount();

    // 2) frameNotLoaded + missing frame-src in meta CSP
    const meta = document.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', "default-src 'self'");
    document.head.appendChild(meta);

    useAppStore.setState({ language: 'zh' });
    const tabId2 = setupDevServerTab('http://localhost:4173', null);
    const r2 = render(<LivePreviewFrame tabId={tabId2} devServerUrl="http://localhost:4173" />);
    act(() => vi.advanceTimersByTime(6_000));
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(r2.container.textContent).toContain(
      'iframe 未能加载 —— 检查：1) spike-app dev server 在否 2) Tauri CSP frame-src 是否允许 localhost 3) 端口是否正确',
    );
    expect(r2.container.textContent).toContain('frame-src 未在 meta CSP 中');
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(r2.container);
    r2.unmount();

    // 3) iframeError (onError)
    useAppStore.setState({ language: 'zh' });
    const tabId3 = setupDevServerTab('http://localhost:4173', null);
    const r3 = render(<LivePreviewFrame tabId={tabId3} devServerUrl="http://localhost:4173" />);
    const iframe3 = screen.getByTitle('Live Preview');
    const reactPropsKey = Object.keys(iframe3).find((k) => k.startsWith('__reactProps'));
    const reactProps = reactPropsKey ? (iframe3 as unknown as Record<string, { onError?: () => void }>)[reactPropsKey] : undefined;
    act(() => {
      reactProps?.onError?.();
    });
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(r3.container.textContent).toContain(
      'iframe onError 触发（可能 CSP 拒绝、URL 错误、或跨域阻塞）',
    );
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(r3.container);
    r3.unmount();

    // 4) invalidUrl via ping button
    useAppStore.setState({ language: 'zh' });
    const tabId4 = setupDevServerTab('not-a-valid-url', null);
    const r4 = render(<LivePreviewFrame tabId={tabId4} devServerUrl="not-a-valid-url" />);
    fireEvent.click(screen.getByTestId('live-preview-element-tools'));
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(r4.container.textContent).toContain('dev server URL 无效，无法发送 bridge ping');
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(r4.container);
    r4.unmount();

    // 5) sourceNotFound & 6) sourceDenied via vg:select postMessage
    vi.useRealTimers();
    useAppStore.setState({ language: 'zh' });
    const tabId5 = setupDevServerTab('http://localhost:4173', null);
    invokeDomainMock.mockResolvedValueOnce({ exists: false, relative: 'src/$&.tsx', absolute: '' });
    const r5 = render(<LivePreviewFrame tabId={tabId5} devServerUrl="http://localhost:4173" />);
    const iframeEl = screen.getByTitle('Live Preview') as HTMLIFrameElement;
    Object.defineProperty(iframeEl, 'contentWindow', { value: window, configurable: true });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://localhost:4173',
          source: window,
          data: {
            source: 'visual-grounding-bridge',
            version: '0.3.0',
            type: 'vg:select',
            payload: {
              tag: 'h1',
              text: 'Hi',
              rect: { x: 0, y: 0, width: 10, height: 10 },
              location: { file: 'src/$&.tsx', line: 1, column: 1 },
            },
          },
        }),
      );
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '查看详情' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(r5.container.textContent).toContain('bridge 源码定位失败：src/$&.tsx 不存在');
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(r5.container);
    expect(r5.container.textContent).toContain('src/$&.tsx');
    expect(r5.container.textContent).not.toContain('{relative}');

    // Now trigger sourceDenied
    act(() => useAppStore.getState().setLanguage('zh'));
    invokeDomainMock.mockRejectedValueOnce(new Error('path outside root'));
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://localhost:4173',
          source: window,
          data: {
            source: 'visual-grounding-bridge',
            version: '0.3.0',
            type: 'vg:select',
            payload: {
              tag: 'h1',
              text: 'Hi',
              rect: { x: 0, y: 0, width: 10, height: 10 },
              location: { file: '../secret.ts', line: 1, column: 1 },
            },
          },
        }),
      );
    });
    await waitFor(() =>
      expect(r5.container.textContent).toContain('bridge 源码定位被拒绝：path outside root'),
    );
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(r5.container);
    expect(r5.container.textContent).toContain('path outside root');
    r5.unmount();
  });
});

describe('TweakPanel i18n and reactive error language switch', () => {
  beforeEach(() => {
    invokeDomainMock.mockReset();
    useAppStore.setState({ language: 'zh' });
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it('renders collapsed button, no-className guidance, and expression error in zh and switches live to en', async () => {
    // Collapsed button
    const rCollapsed = render(
      <TweakPanel selected={SAMPLE_SELECTED} collapsed={true} onToggleCollapsed={() => {}} />,
    );
    expect(screen.getByTitle('展开 Tweak 面板')).toBeTruthy();
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(rCollapsed.container);
    rCollapsed.unmount();

    // No className guidance
    useAppStore.setState({ language: 'zh' });
    const noClassSel: LivePreviewSelectedElement = { ...SAMPLE_SELECTED, className: undefined };
    const rNoClass = render(
      <TweakPanel selected={noClassSel} collapsed={false} onToggleCollapsed={() => {}} />,
    );
    expect(rNoClass.container.textContent).toContain('收起');
    expect(rNoClass.container.textContent).toContain(
      '元素无 className 属性。Tweak 面板只能在已有 className 字面量的元素上工作。 先给元素加 className="" 后再选中。',
    );
    expect(rNoClass.container.querySelector('code')?.textContent).toBe('className=""');
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(rNoClass.container);
    expect(rNoClass.container.textContent).toContain('className="text-base"');
    expect(rNoClass.container.querySelector('code')?.textContent).toBe('className="text-base"');
    rNoClass.unmount();

    // Expression error live language switch
    useAppStore.setState({ language: 'zh' });
    invokeDomainMock.mockResolvedValueOnce({ ok: false, reason: 'expression' });
    const rErr = render(
      <TweakPanel selected={SAMPLE_SELECTED} collapsed={false} onToggleCollapsed={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'xs' }));
    await waitFor(() =>
      expect(rErr.container.textContent).toContain('className 是表达式（cn/三元等），需走 visual_edit'),
    );
    act(() => useAppStore.getState().setLanguage('en'));
    assertNoCjk(rErr.container);
    expect(rErr.container.textContent).not.toContain('visual_edit');
    expect(rErr.container.textContent).toContain('feedback box');
    rErr.unmount();
  });
});

const SAMPLE_NODE: CanvasImageNode = {
  id: 'img-1',
  src: 'assets/sample.png',
  x: 0,
  y: 0,
  width: 800,
  height: 600,
  createdAt: 1,
  createdBy: 'user',
};

const ExportErrorHarness: React.FC<{ onReady: (api: ReturnType<typeof useDesignCanvasExports>) => void }> = ({
  onReady,
}) => {
  const { t } = useI18n();
  const api = useDesignCanvasExports();
  const error = useDesignCanvasStore((s) => s.error);
  const errorDetail = useDesignCanvasStore((s) => s.errorDetail);
  const displayError = errorDetail ? formatCanvasError(errorDetail, t.designCanvas) : error;
  React.useEffect(() => {
    onReady(api);
  }, [api, onReady]);
  return <div data-testid="canvas-error-mirror">{displayError ?? ''}</div>;
};

describe('Design Canvas export failures, reactive error banner, and resize limits', () => {
  beforeEach(() => {
    readWorkspaceImageAsDataUrlMock.mockReset();
    exportImagePdfMock.mockReset();
    exportCanvasPptxMock.mockReset();
    useAppStore.setState({ language: 'zh' });
    useDesignCanvasStore.setState({
      runDir: '/tmp/design-run',
      nodes: [SAMPLE_NODE],
      error: null,
      errorDetail: null,
    });
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
    useDesignCanvasStore.setState({ error: null, errorDetail: null, nodes: [], runDir: null });
  });

  it('renders every export failure in zh (matching old sentence) and en (no CJK) and switches live on screen', async () => {
    let api!: ReturnType<typeof useDesignCanvasExports>;
    render(<ExportErrorHarness onReady={(a) => { api = a; }} />);
    const mirror = screen.getByTestId('canvas-error-mirror');

    // 1) Image missing
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce(null);
    await act(async () => { await api.exportImage(SAMPLE_NODE); });
    expect(mirror.textContent).toBe('图片导出失败，请确认原图仍在工作区后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);
    expect(mirror.textContent).toContain('Image export failed');

    // 2) Image threw
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockRejectedValueOnce(new Error('boom'));
    await act(async () => { await api.exportImage(SAMPLE_NODE); });
    expect(mirror.textContent).toBe('图片导出失败，请稍后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);

    // 3) PDF missing
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce(null);
    await act(async () => { await api.exportImagePdf(SAMPLE_NODE); });
    expect(mirror.textContent).toBe('PDF 导出失败，请确认原图仍在工作区后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);

    // 4) PDF host reason appended unchanged (including literal $& sequences)
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce('data:image/png;base64,AA==');
    exportImagePdfMock.mockResolvedValueOnce({ filePath: null, error: 'ENOSPC $&' });
    await act(async () => { await api.exportImagePdf(SAMPLE_NODE); });
    expect(mirror.textContent).toBe('PDF 导出失败：ENOSPC $&');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(mirror.textContent).toBe('PDF export failed: ENOSPC $&');

    // 5) PDF generic failure
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce('data:image/png;base64,AA==');
    exportImagePdfMock.mockResolvedValueOnce({ filePath: null });
    await act(async () => { await api.exportImagePdf(SAMPLE_NODE); });
    expect(mirror.textContent).toBe('PDF 导出失败，请稍后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);

    // 6) PPTX missing
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce(null);
    await act(async () => { await api.exportCanvasPptx(); });
    expect(mirror.textContent).toBe('PPTX 导出失败，请确认画布中的原图仍在工作区后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);

    // 7) PPTX host reason appended unchanged (including literal $& sequences)
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce('data:image/png;base64,AA==');
    exportCanvasPptxMock.mockResolvedValueOnce({ filePath: null, error: 'EACCES $&' });
    await act(async () => { await api.exportCanvasPptx(); });
    expect(mirror.textContent).toBe('PPTX 导出失败：EACCES $&');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(mirror.textContent).toBe('PPTX export failed: EACCES $&');

    // 8) PPTX generic failure
    act(() => useAppStore.getState().setLanguage('zh'));
    readWorkspaceImageAsDataUrlMock.mockResolvedValueOnce('data:image/png;base64,AA==');
    exportCanvasPptxMock.mockResolvedValueOnce({ filePath: null });
    await act(async () => { await api.exportCanvasPptx(); });
    expect(mirror.textContent).toBe('PPTX 导出失败，请稍后重试。');
    act(() => useAppStore.getState().setLanguage('en'));
    expect(CJK_RE.test(mirror.textContent ?? '')).toBe(false);
  });

  it('renders both resize limits in zh (matching old sentences) and en (no CJK) in DesignImageToolbar', () => {
    const narrowZh = computeResizeExpandPlan(900, 1600, RESIZE_RATIO_PRESETS['16:9'], languages.zh.designCanvas);
    expect(narrowZh).toEqual({
      feasible: false,
      reason: '这张图太窄，变成横版需要把宽度从 900px 补到 2844px（约 3.2 倍），超出能力',
    });
    const narrowEn = computeResizeExpandPlan(900, 1600, RESIZE_RATIO_PRESETS['16:9'], languages.en.designCanvas);
    expect(narrowEn.feasible).toBe(false);
    if (!narrowEn.feasible) {
      expect(CJK_RE.test(narrowEn.reason)).toBe(false);
      expect(narrowEn.reason).toContain('900px');
      expect(narrowEn.reason).toContain('2844px');
    }

    const flatZh = computeResizeExpandPlan(1600, 900, RESIZE_RATIO_PRESETS['9:16'], languages.zh.designCanvas);
    expect(flatZh).toEqual({
      feasible: false,
      reason: '这张图太扁，变成竖版需要把高度从 900px 补到 2844px（约 3.2 倍），超出能力',
    });
    const flatEn = computeResizeExpandPlan(1600, 900, RESIZE_RATIO_PRESETS['9:16'], languages.en.designCanvas);
    expect(flatEn.feasible).toBe(false);
    if (!flatEn.feasible) {
      expect(CJK_RE.test(flatEn.reason)).toBe(false);
      expect(flatEn.reason).toContain('900px');
      expect(flatEn.reason).toContain('2844px');
    }

    const { container } = render(
      <DesignImageToolbar
        t={languages.en}
        generating={false}
        imageWidth={100}
        imageHeight={1000}
        annotating={false}
        setAnnotating={() => {}}
        annotationCount={2}
        onClearAnnotations={() => {}}
        instruction=""
        setInstruction={() => {}}
        onRepaint={() => {}}
        onExportImage={() => {}}
        onGenerateVideo={() => {}}
        onExportPdf={() => {}}
        onExportCanvasPptx={() => {}}
        exportingPptx={false}
        expandDirection="all"
        expandRatio={1.5}
        onExpandDirectionChange={() => {}}
        onExpandRatioChange={() => {}}
        onExpand={() => {}}
        onRemoveWatermark={() => {}}
        onResizePreset={() => {}}
        annotMode={false}
        setAnnotMode={() => {}}
        annotTool="rect"
        setAnnotTool={() => {}}
        annotModelUnavailable={false}
        annotInstruction=""
        setAnnotInstruction={() => {}}
        annotShapeCount={0}
        onAnnotRedraw={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('design-toolbar-resize'));
    assertNoCjk(container);
    expect(screen.getByTestId('design-resize-menu').textContent).toContain('too narrow');

    fireEvent.click(screen.getByTestId('design-toolbar-repaint'));
    assertNoCjk(container);
    expect(screen.getByTestId('design-repaint-popover').textContent).toContain('Clear marks (2)');
  });
});
