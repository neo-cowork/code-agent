// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AttachmentDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/AttachmentPreview';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { MessageAttachment } from '../../../src/shared/contract/message';

const invokeDomain = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  return { ...actual, default: { ...actual.default, invokeDomain } };
});

const photo: MessageAttachment = {
  id: 'photo', type: 'image', category: 'image', size: 300,
  name: 'blue.heic', path: '/uploads/blue.heic', mimeType: 'image/heic',
  data: 'data:image/heic;base64,YmFk',
};
const ready = { state: 'ready', imagePath: '/cache/blue.jpg' };
const unsupported = '这里无法预览该格式';
const failImage = () => fireEvent.error(screen.getByRole('img'));

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
  invokeDomain.mockReset().mockResolvedValue({ state: 'error', code: 'heic-failed' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bytes')));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['inline', { ...photo, name: 'blue.HEIC', mimeType: '', path: '/uploads/blue' }],
  ['path', { ...photo, data: undefined, name: 'photo', mimeType: '', path: '/uploads/photo.heif' }],
  ['MIME', { ...photo, name: 'photo', path: '/uploads/photo', mimeType: 'image/heif' }],
] as const)('converts %s only after native failure and shows JPEG in both views', async (route, attachment) => {
  const pending = Promise.withResolvers<typeof ready>();
  invokeDomain.mockReturnValue(pending.promise);
  render(<AttachmentDisplay attachments={[attachment]} />);
  expect(screen.getByRole('img').getAttribute('src')).toContain(route === 'path' ? '/api/workspace/file' : 'data:');
  expect(invokeDomain).not.toHaveBeenCalled();
  failImage();
  expect(invokeDomain).toHaveBeenCalledWith('domain:workspace', 'previewHeic', { filePath: attachment.path });
  expect(screen.getByRole('status')).toBeTruthy();
  expect(screen.queryByText(/无法|损坏/)).toBeNull();
  await act(async () => pending.resolve(ready));
  const thumb = screen.getByRole('img');
  expect(thumb.getAttribute('src')).toContain('blue.jpg');
  fireEvent.click(thumb);
  const images = screen.getAllByRole('img');
  expect(images).toHaveLength(2);
  expect(images[1].getAttribute('src')).toBe(thumb.getAttribute('src'));
  expect(screen.getByTitle(attachment.name)).toBeTruthy();
  expect(screen.getByRole('dialog').parentElement).toBe(document.body);
  fireEvent.click(screen.getByTitle('关闭'));
  expect(screen.getAllByRole('img')).toHaveLength(1);
});

it.each(['heic-failed', 'throw', 'missing path', 'JPEG failure'])('reports unsupported on %s', async mode => {
  if (mode === 'throw') invokeDomain.mockRejectedValueOnce(new Error('offline'));
  if (mode === 'JPEG failure') invokeDomain.mockResolvedValueOnce(ready);
  render(<AttachmentDisplay attachments={[mode === 'missing path' ? { ...photo, path: undefined } : photo]} />);
  failImage();
  if (mode === 'JPEG failure') fireEvent.error(await screen.findByRole('img'));
  expect(await screen.findByText(unsupported)).toBeTruthy();
  expect(screen.getByText('可以在电脑上打开原图查看，或转成 JPEG、PNG 后重新发送。')).toBeTruthy();
  expect(screen.queryByText(/损坏|扩展名/)).toBeNull();
  fireEvent.click(screen.getByTestId('media-asset-overflow-more'));
  expect(screen.queryByTestId('media-asset-overflow-lightbox')).toBeNull();
  expect(invokeDomain).toHaveBeenCalledTimes(mode === 'missing path' ? 0 : 1);
});

it('retries conversion after a readable HEIC path failed to decode', async () => {
  render(<AttachmentDisplay attachments={[{ ...photo, data: undefined }]} />);
  failImage();
  expect(await screen.findByText(unsupported)).toBeTruthy();
  fireEvent.click(screen.getByText('重试'));
  invokeDomain.mockResolvedValueOnce(ready);
  failImage();
  expect((await screen.findByRole('img')).getAttribute('src')).toContain('blue.jpg');
  expect(invokeDomain).toHaveBeenCalledTimes(2);
});

it('keeps access guidance on a 404 for the original HEIC', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
  render(<AttachmentDisplay attachments={[{ ...photo, data: undefined }]} />);
  failImage();
  expect(await screen.findByText('文件可能已被移动或暂时没有访问权限')).toBeTruthy();
  expect(screen.getByText('无法预览此图片')).toBeTruthy();
  expect(screen.queryByText(unsupported)).toBeNull();
});

const png = { ...photo, name: 'broken.png', path: undefined, mimeType: 'image/png', data: 'data:image/png;base64,YmFk' };

it('keeps the damaged PNG message', () => {
  render(<AttachmentDisplay attachments={[png]} />);
  failImage();
  expect(screen.getByText('无法解析此图片')).toBeTruthy();
  expect(screen.getByText('图片可能已损坏，或内容与扩展名不符。请检查原图后重新发送。')).toBeTruthy();
  expect(invokeDomain).not.toHaveBeenCalled();
});

it('ignores a stale JPEG after replacement with the same attachment id', async () => {
  const pending = Promise.withResolvers<typeof ready>();
  invokeDomain.mockReturnValue(pending.promise);
  const view = render(<AttachmentDisplay attachments={[photo]} />);
  failImage();
  view.rerender(<AttachmentDisplay attachments={[png]} />);
  await act(async () => pending.resolve(ready));
  expect(screen.getByRole('img').getAttribute('src')).toBe(png.data);
  expect(invokeDomain).toHaveBeenCalledTimes(1);
});
