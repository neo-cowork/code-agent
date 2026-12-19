import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hasNativeBridge: vi.fn(),
}));

vi.mock('../../../src/renderer/api/transport', () => ({
  hasNativeBridge: mocks.hasNativeBridge,
}));

vi.mock('../../../src/renderer/stores/localBridgeStore', () => ({
  useLocalBridgeStore: {
    getState: () => ({ connected: false, enabled: false }),
  },
}));

import { namedPdfPreviewUrl, resolveFileUrl, resolveScreenshotUrl } from '../../../src/renderer/utils/resolveFileUrl';
import { createHttpCodeAgentAPI, createHttpDomainAPI } from '../../../src/renderer/api/httpTransport';
import { WEB_SERVER_SERVICE } from '../../../src/shared/constants/webServer';

function stubWindow(protocol: string, token?: string, dataDir?: string | null) {
  vi.stubGlobal('window', {
    location: { protocol },
    __CODE_AGENT_TOKEN__: token,
    __CODE_AGENT_DATA_DIR__: dataDir,
  });
}

describe('resolveFileUrl', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    mocks.hasNativeBridge.mockReset();
  });

  it('adds the browser auth token when resolving workspace files in web mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const resolved = resolveFileUrl('/tmp/Design Deck/slide 1.jpg');
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
    expect(params.get('path')).toBe('/tmp/Design Deck/slide 1.jpg');
    expect(params.get('token')).toBe('test-token');
  });

  it('omits the token query param when none is available', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:');

    const resolved = resolveFileUrl('/tmp/slide.jpg');
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(params.get('path')).toBe('/tmp/slide.jpg');
    expect(params.has('token')).toBe(false);
  });

  it('routes browser screenshots under the config dir to /api/screenshot in web mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const resolved = resolveFileUrl('/tmp/.code-agent/screenshots/screenshot_123.png');
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe('/tmp/.code-agent/screenshots/screenshot_123.png');
    // /api/screenshot 不再豁免鉴权，URL 必须带 token
    expect(params.get('token')).toBe('test-token');
  });

  it('routes chat upload copies (any type) under the config dir to /api/workspace/file, not the image-only screenshot route', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');
    for (const dir of ['.code-agent', '.code-agent-dev', '.code-agent-dev2']) {
      const target = `/tmp/${dir}/uploads/11111111-1111-1111-1111-111111111111/tool-screenshots/clip.mp4`;
      const resolved = resolveFileUrl(target);
      expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
      expect(new URLSearchParams(resolved.split('?')[1]).get('path')).toBe(target);
    }
  });

  it.each([
    '/tmp/neo-data/work/clip.mp4',
    '/tmp/.code-agent-dev2/work/clip.mp4',
    '/tmp/.code-agent-dev9/work/audio.m4a',
    '/tmp/.code-agent-dev2/uploads/copy.png',
    '/tmp/neo-data/uploads/copy.jpg',
  ])('keeps non-image media and uploaded images on the workspace route (%s)', (filePath) => {
    stubWindow('http:', 'test-token', '/tmp/neo-data');

    const url = new URL(resolveFileUrl(filePath), 'http://localhost');
    expect(url.pathname).toBe('/api/workspace/file');
    expect(url.searchParams.get('path')).toBe(filePath);
    expect(url.searchParams.get('token')).toBe('test-token');
  });

  it('routes dev-channel config dir (.code-agent-dev) images to /api/screenshot in web mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const cachePath = '/tmp/.code-agent-dev/cache/presentation-page-previews/rev123/pages/deck-01.jpg';
    const resolved = resolveFileUrl(cachePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(cachePath);
    expect(params.get('token')).toBe('test-token');
  });

  it.each([
    '/tmp/.code-agent-dev2/cache/preview-formats/heic/heic-01.jpg',
    '/tmp/.code-agent-dev3/cache/preview-formats/office/pages/page-01.jpg',
  ])('routes dev-slot data-dir images to /api/screenshot in web mode (%s)', (filePath) => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it('routes images under the injected custom data dir to /api/screenshot in web mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token', '/tmp/neo-data');

    const filePath = '/tmp/neo-data/cache/preview-formats/heic/heic-01.jpg';
    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it('does not treat a sibling whose name only extends the injected data dir as inside it', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token', '/tmp/neo-data');

    const filePath = '/tmp/neo-data2/cache/preview-formats/heic/heic-01.jpg';
    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it('routes chat upload copies under the injected custom data dir to /api/workspace/file', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token', '/tmp/neo-data');

    const filePath = '/tmp/neo-data/uploads/11111111-1111-1111-1111-111111111111/tool-screenshots/clip.mp4';
    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it.each([
    '/custom-data/uploads/11111111-1111-1111-1111-111111111111/tool-screenshots/clip.mp4',
    '/workspace/proj/tool-screenshots/diagram.png',
  ])('keeps ordinary media under a tool-screenshots folder on the workspace route (%s)', (filePath) => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const url = new URL(resolveFileUrl(filePath), 'http://localhost');
    expect(url.pathname).toBe('/api/workspace/file');
    expect(url.searchParams.get('path')).toBe(filePath);
    expect(url.searchParams.get('token')).toBe('test-token');
  });

  it('builds authed screenshot URLs via resolveScreenshotUrl', () => {
    stubWindow('http:', 'test-token');

    const url = resolveScreenshotUrl('/tmp/.code-agent/native-desktop/screenshots/a.png');
    const params = new URLSearchParams(url.split('?')[1]);

    expect(url.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('token')).toBe('test-token');
  });

  it('routes config-dir screenshots using Windows backslash separators to /api/screenshot', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:');

    const winPath = 'C:\\tmp\\.code-agent\\screenshots\\screenshot_123.png';
    const resolved = resolveFileUrl(winPath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(winPath);
  });

  it('keeps native desktop file paths as file URLs', () => {
    mocks.hasNativeBridge.mockReturnValue(true);
    stubWindow('tauri:', 'test-token');

    expect(resolveFileUrl('/tmp/slide.jpg')).toBe('file:///tmp/slide.jpg');
  });

  it('learns a custom data dir from authenticated domain responses in service mode where HTML injected null', async () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'service-token', null);

    const previewPath = '/tmp/neo-data/cache/preview-formats/heic/heic-01.jpg';
    expect(resolveFileUrl(previewPath).startsWith('/api/workspace/file?')).toBe(true);

    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({
        success: true,
        data: { filePath: '/tmp/samples/photo.heic', state: 'ready', imagePath: previewPath },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          [WEB_SERVER_SERVICE.DATA_DIR_HEADER]: encodeURIComponent('/tmp/neo-data'),
        },
      },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const domainApi = createHttpDomainAPI('http://127.0.0.1:8180');
    const response = await domainApi.invoke<{ imagePath: string }>('workspace', 'previewHeic', {
      filePath: '/tmp/samples/photo.heic',
    });

    expect(response.success).toBe(true);
    const resolved = resolveFileUrl(previewPath);
    const params = new URLSearchParams(resolved.split('?')[1]);
    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(previewPath);
    expect(params.get('token')).toBe('service-token');

    expect(resolveFileUrl('/tmp/neo-data2/cache/preview-formats/heic/heic-01.jpg').startsWith('/api/workspace/file?')).toBe(true);
    expect(resolveFileUrl('/tmp/neo-data/uploads/copy.jpg').startsWith('/api/workspace/file?')).toBe(true);
    expect(resolveFileUrl('/tmp/neo-data/work/clip.mp4').startsWith('/api/workspace/file?')).toBe(true);
  });

  it('learns a custom data dir from the authenticated SSE connected frame in service mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'service-token', null);

    class FakeEventSource {
      static latest: FakeEventSource | null = null;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string; lastEventId?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public url: string) {
        FakeEventSource.latest = this;
      }
      close() {
        this.readyState = 2;
      }
    }
    vi.stubGlobal('EventSource', FakeEventSource);

    const api = createHttpCodeAgentAPI('http://127.0.0.1:8180');
    const unsubscribe = api.on('agent:event', () => {});
    try {
      FakeEventSource.latest?.onmessage?.({
        lastEventId: '1',
        data: JSON.stringify({
          channel: 'connected',
          args: {
            streamEpoch: 'epoch-1',
            sessionId: '__sse__',
            seq: 1,
            dataDir: '/tmp/neo-data',
            requiresSnapshot: false,
            reason: 'initial_snapshot',
          },
        }),
      });

      const previewPath = '/tmp/neo-data/cache/preview-formats/office/pages/page-01.png';
      expect(resolveFileUrl(previewPath).startsWith('/api/screenshot?')).toBe(true);
    } finally {
      unsubscribe();
    }
  });
});

describe('namedPdfPreviewUrl', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    mocks.hasNativeBridge.mockReset();
  });

  it('puts the file name last so the PDF viewer title shows it, keeping path and token', async () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const url = await namedPdfPreviewUrl('/tmp/项目 A/合同 v2.pdf');

    expect(url?.split('?')[0]).toBe(`/api/workspace/file/${encodeURIComponent('合同 v2.pdf')}`);
    const params = new URLSearchParams(url?.split('?')[1]);
    expect(params.get('path')).toBe('/tmp/项目 A/合同 v2.pdf');
    expect(params.get('token')).toBe('test-token');
    expect(fetchMock).toHaveBeenCalledWith(url, { method: 'HEAD' });
  });

  it('returns null when the file route refuses the file, so the caller falls back to data:', async () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
    expect(await namedPdfPreviewUrl('/Users/me/Downloads/report.pdf')).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await namedPdfPreviewUrl('/Users/me/Downloads/report.pdf')).toBeNull();
  });

  it('does not probe outside web mode', async () => {
    mocks.hasNativeBridge.mockReturnValue(true);
    stubWindow('tauri:', 'test-token');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await namedPdfPreviewUrl('/tmp/a.pdf')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
