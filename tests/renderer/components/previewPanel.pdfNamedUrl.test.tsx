// @vitest-environment jsdom
// PDF 预览能走同源地址时用带文件名的地址（Chrome 查看器标题栏显示文件名，FB-5622 后续），被文件接口拒绝时退回 data: 地址。
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewPanel } from '../../../src/renderer/components/PreviewPanel';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const PDF = '/work/合同 v2.pdf';
let invoke: ReturnType<typeof vi.fn>;

beforeEach(() => {
  invoke = vi.fn(async (_d: string, action: string) => {
    if (action === 'readBinary') return { success: true, data: { base64: 'JVBERi0=', mimeType: 'application/pdf' } };
    if (action === 'getPublishInfo') return { success: true, data: { publishState: { kind: 'draft' }, publishedVersions: [] } };
    return { success: true, data: null };
  });
  (window as unknown as { domainAPI: unknown }).domainAPI = { invoke };
  useAppStore.setState({ previewTabs: [], workbenchTabs: [], activePreviewTabId: null, language: 'zh' } as never);
});
afterEach(() => {
  delete (window as unknown as { domainAPI?: unknown }).domainAPI;
  vi.unstubAllGlobals();
  cleanup();
});

const embedSrc = async (container: HTMLElement) => {
  await waitFor(() => expect(container.querySelector('embed[type="application/pdf"]')).not.toBeNull());
  return container.querySelector('embed[type="application/pdf"]')!.getAttribute('src') ?? '';
};

describe('PreviewPanel PDF source', () => {
  it('uses the named same-origin URL and skips reading base64 when the file route serves it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    useAppStore.getState().openPreview(PDF);
    const { container } = render(<PreviewPanel />);
    const src = await embedSrc(container);
    expect(src.split('?')[0]).toBe(`/api/workspace/file/${encodeURIComponent('合同 v2.pdf')}`);
    expect(new URLSearchParams(src.split('?')[1]).get('path')).toBe(PDF);
    expect(invoke.mock.calls.some(([, action]) => action === 'readBinary')).toBe(false);
  });

  it('falls back to a data: URL when the file route refuses the file', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
    useAppStore.getState().openPreview(PDF);
    const { container } = render(<PreviewPanel />);
    expect(await embedSrc(container)).toBe('data:application/pdf;base64,JVBERi0=');
  });
});
