// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { pngData, stubImage } from './imageUploadFixture';
import { useFileUpload } from '../../../src/renderer/components/features/chat/ChatInput/useFileUpload';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const { show, getPathForFile } = vi.hoisted(() => ({ show: vi.fn(), getPathForFile: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { show } }));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { getPathForFile } }));

function upload(bytes: string, name = 'photo.png', type = 'image/png') {
  const file = new File([Uint8Array.from(bytes, c => c.charCodeAt(0))], name, { type });
  return renderHook(useFileUpload).result.current.processFile(file);
}

describe('processFile image validation', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'en' });
    getPathForFile.mockResolvedValue('/uploads/photo.png');
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects text renamed to PNG before decoding or uploading', async () => {
    const decode = stubImage();
    expect(await upload('plain text')).toBeNull();
    expect(decode).not.toHaveBeenCalled();
    expect(getPathForFile).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('error', expect.stringMatching(/photo.png.*damaged.*extension/));
  });

  it('rejects prose mentioning an SVG tag in notes.png without uploading', async () => {
    stubImage();
    expect(await upload('Use <svg> for icons.', 'notes.png')).toBeNull();
    expect(show).toHaveBeenCalledWith('error', expect.stringMatching(/notes.png.*damaged.*extension/));
    expect(getPathForFile).not.toHaveBeenCalled();
  });

  it('decodes SVG even after a long XML comment', async () => {
    const decode = stubImage().mockReturnValue(true);
    const svg = '<!--' + 'x'.repeat(4096) + '--><svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(await upload(svg, 'icon.svg', 'image/svg+xml')).toMatchObject({ type: 'image' });
    expect(decode).toHaveBeenCalledOnce();
  });

  it('checks browser decoding for ICO', async () => {
    const decode = stubImage().mockReturnValue(true);
    expect(await upload('\0\0\x01\0\x01\0', 'favicon.ico', 'image/x-icon')).toMatchObject({ type: 'image' });
    expect(decode).toHaveBeenCalledOnce();
  });

  it('rejects a truncated PNG despite its signature', async () => {
    const decode = stubImage();
    expect(await upload(atob(pngData).slice(0, 10))).toBeNull();
    expect(decode).toHaveBeenCalledOnce();
    expect(getPathForFile).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('error', expect.stringContaining('damaged'));
  });

  it('attaches the decoded PNG', async () => {
    const decode = stubImage();
    const data = 'data:image/png;base64,' + pngData;
    expect(await upload(atob(pngData))).toMatchObject({ type: 'image', data, thumbnail: data, path: '/uploads/photo.png' });
    expect(decode).toHaveBeenCalledWith(data);
    expect(show).not.toHaveBeenCalled();
  });

  it('keeps the read error distinct', async () => {
    vi.stubGlobal('FileReader', class {
      onerror: ((event: ProgressEvent) => void) | null = null;
      readAsDataURL() { this.onerror?.(new ProgressEvent('error')); }
    });
    expect(await upload('')).toBeNull();
    expect(getPathForFile).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('error', expect.stringContaining('could not read the image'));
  });

  it.each([
    ['jp2', 'image/jp2', '\0\0\0\x0cjP  \r\n\x87\n'],
    ['cr3', 'image/x-canon-cr3', '\0\0\0\x10ftypcrx \0\0\0\0'],
    ['raf', 'image/x-fuji-raf', 'FUJIFILMCCD-RAW '],
    ['orf', 'image/x-olympus-orf', 'IIRO\x08\0\0\0'],
    ['rw2', 'image/x-panasonic-rw2', 'IIU\0\x18\0\0\0'],
    ['tga', 'image/x-tga', '\0\0\x02' + '\0'.repeat(9) + '\x01\0\x01\0\x18\0\xff\0\0'],
    ['exr', 'image/x-exr', '\x76\x2f\x31\x01\x02\0\0\0'],
  ])('preserves %s outside the supported validators', async (ext, type, bytes) => {
    const decode = stubImage();
    const name = 'camera.' + ext;
    expect(await upload(bytes, name, type)).toMatchObject({
      name, type: 'image', mimeType: type, data: 'data:' + type + ';base64,' + btoa(bytes),
    });
    expect(getPathForFile).toHaveBeenCalledOnce();
    expect(decode).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it.each([
    ['notes.png', 'image/x-unknown'],
    ['notes.bin', 'image/png'],
    ['notes.heic', 'image/heic'],
    ['notes.tif', 'image/tiff'],
  ])('keeps checking %s even when only the name or MIME identifies it', async (name, type) => {
    expect(await upload('not an image', name, type)).toBeNull();
    expect(getPathForFile).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('error', expect.stringContaining('damaged'));
  });

  it.each([['heic', '\0\0\0\x10ftypheic\0\0\0\0'], ['tiff', 'II*\0']])('accepts %s without browser support', async (ext, bytes) => {
    const decode = stubImage();
    expect(await upload(bytes, 'photo.' + ext, 'image/' + ext)).toMatchObject({ type: 'image' });
    expect(decode).not.toHaveBeenCalled();
  });
});
