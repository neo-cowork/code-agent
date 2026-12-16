import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hasNativeBridge: vi.fn(),
}));

vi.mock('../../../src/renderer/api/transport', () => ({
  hasNativeBridge: mocks.hasNativeBridge,
}));

import { resolveFileUrl, resolveScreenshotUrl } from '../../../src/renderer/utils/resolveFileUrl';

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

    const resolved = resolveFileUrl('/Users/linchen/.code-agent/screenshots/screenshot_123.png');
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe('/Users/linchen/.code-agent/screenshots/screenshot_123.png');
    // /api/screenshot 不再豁免鉴权，URL 必须带 token
    expect(params.get('token')).toBe('test-token');
  });

  it('routes chat upload copies (any type) under the config dir to /api/workspace/file, not the image-only screenshot route', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');
    for (const dir of ['.code-agent', '.code-agent-dev', '.code-agent-dev2']) {
      const target = `/Users/linchen/${dir}/uploads/11111111-1111-1111-1111-111111111111/tool-screenshots/clip.mp4`;
      const resolved = resolveFileUrl(target);
      expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
      expect(new URLSearchParams(resolved.split('?')[1]).get('path')).toBe(target);
    }
  });

  it('routes dev-channel config dir (.code-agent-dev) images to /api/screenshot in web mode', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token');

    const cachePath = '/Users/linchen/.code-agent-dev/cache/presentation-page-previews/rev123/pages/deck-01.jpg';
    const resolved = resolveFileUrl(cachePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(cachePath);
    expect(params.get('token')).toBe('test-token');
  });

  it.each([
    '/Users/linchen/.code-agent-dev2/cache/preview-formats/heic/heic-01.jpg',
    '/Users/linchen/.code-agent-dev3/cache/preview-formats/office/pages/page-01.jpg',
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
    stubWindow('http:', 'test-token', '/Users/linchen/neo-data');

    const filePath = '/Users/linchen/neo-data/cache/preview-formats/heic/heic-01.jpg';
    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it('does not treat a sibling whose name only extends the injected data dir as inside it', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token', '/Users/linchen/neo-data');

    const filePath = '/Users/linchen/neo-data2/cache/preview-formats/heic/heic-01.jpg';
    const resolved = resolveFileUrl(filePath);
    const params = new URLSearchParams(resolved.split('?')[1]);

    expect(resolved.startsWith('/api/workspace/file?')).toBe(true);
    expect(params.get('path')).toBe(filePath);
    expect(params.get('token')).toBe('test-token');
  });

  it('routes chat upload copies under the injected custom data dir to /api/workspace/file', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:', 'test-token', '/Users/linchen/neo-data');

    const filePath = '/Users/linchen/neo-data/uploads/11111111-1111-1111-1111-111111111111/tool-screenshots/clip.mp4';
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

    const url = resolveScreenshotUrl('/Users/linchen/.code-agent/native-desktop/screenshots/a.png');
    const params = new URLSearchParams(url.split('?')[1]);

    expect(url.startsWith('/api/screenshot?')).toBe(true);
    expect(params.get('token')).toBe('test-token');
  });

  it('routes config-dir screenshots using Windows backslash separators to /api/screenshot', () => {
    mocks.hasNativeBridge.mockReturnValue(false);
    stubWindow('http:');

    const winPath = 'C:\\Users\\lin\\.code-agent\\screenshots\\screenshot_123.png';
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
});
