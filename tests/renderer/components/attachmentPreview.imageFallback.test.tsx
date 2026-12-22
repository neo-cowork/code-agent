// @vitest-environment jsdom
// N-ATTACH-PREVIEW-403：会话内图片附件经 /api/workspace/file 加载失败（如 403）时，
// 不许裸奔浏览器破图——给「无法预览」说明 + 重试按钮；重试加 cache-busting 重新拉取。
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const invoke = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  return { ...actual, default: { ...actual.default, invoke } };
});

import { AttachmentDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/AttachmentPreview';
import type { MessageAttachment } from '../../../src/shared/contract/message';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const brokenImage: MessageAttachment = {
  id: 'att-broken-1',
  type: 'image',
  category: 'image',
  name: '截图-报错.png',
  size: 69,
  mimeType: 'image/png',
  path: '/ws/cw-edge-image/资料/截图-报错.png',
} as MessageAttachment;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
  useAppStore.setState({ language: 'zh' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AttachmentDisplay 图片加载失败兜底（N-ATTACH-PREVIEW-403）', () => {
  it('img onError 后显示「无法预览」与重试，点重试重新渲染 img 并加 cache-busting', () => {
    const { container } = render(<AttachmentDisplay attachments={[brokenImage]} />);

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img!.src).toContain('/api/workspace/file');

    fireEvent.error(img!);
    expect(screen.getByText('无法预览此图片')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    const retriedImg = container.querySelector('img');
    expect(retriedImg).not.toBeNull();
    expect(retriedImg!.src).toContain('_r=1');
  });

  // ai-review PR#2030 Important：渠道媒体重试成功更新 displayAttachment 后，
  // 必须清掉 imageLoadFailed 占位，否则恢复的图片仍被「无法预览」挡住。
  it('渠道媒体重试成功后清除失败占位，恢复后的图片重新渲染', async () => {
    const channelImage = {
      ...brokenImage,
      id: 'att-channel-1',
      mediaState: 'failed',
      metadata: { accountId: 'acc-1', platformFileKey: 'pfk-1' },
    } as MessageAttachment;
    invoke.mockResolvedValue({
      success: true,
      attachment: {
        id: 'att-channel-1',
        type: 'image',
        name: '截图-报错.png',
        mimeType: 'image/png',
        size: 69,
        localPath: '/ws/cw-edge-image/资料/截图-报错.png',
        mediaState: 'ready',
        metadata: { accountId: 'acc-1' },
      },
    });

    const { container } = render(<AttachmentDisplay attachments={[channelImage]} />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByText('无法预览此图片')).toBeTruthy();

    // 「处理失败」徽标里的重试（渠道路径），与兜底卡上的重试区分开
    const badge = screen.getByText('处理失败').closest('span')!;
    fireEvent.click(badge.querySelector('button')!);

    await waitFor(() => {
      expect(container.querySelector('img')).not.toBeNull();
    });
    expect(container.querySelector('img')!.src).toContain('_r=1');
    expect(screen.queryByText('无法预览此图片')).toBeNull();
  });
});

describe('image failure cause', () => {
  const unavailable = '文件可能已被移动或暂时没有访问权限';
  const corrupt = /图片可能已损坏/;

  it('reports corrupt inline bytes on both attempts without fetching', () => {
    const { container } = render(<AttachmentDisplay attachments={[{
      ...brokenImage, path: undefined, data: 'data:image/png;base64,YmFk',
    }]} />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByText(corrupt)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByText(corrupt)).toBeTruthy();
    expect(screen.queryByText(unavailable)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('classifies each failed attempt by its own response, including a later deletion', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('broken'))
      .mockResolvedValueOnce(new Response('broken'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const { container } = render(<AttachmentDisplay attachments={[brokenImage]} />);
    for (const hint of [corrupt, corrupt, unavailable]) {
      const img = container.querySelector('img')!;
      fireEvent.error(img);
      expect(screen.queryByText(unavailable)).toBeNull();
      expect(await screen.findByText(hint)).toBeTruthy();
      expect(fetch).toHaveBeenLastCalledWith(img.src, expect.objectContaining({ mode: 'same-origin' }));
      fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(['forbidden', 'offline'])('keeps access guidance when %s', async (error) => {
    if (error === 'offline') vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'));
    const { container } = render(<AttachmentDisplay attachments={[brokenImage]} />);
    fireEvent.error(container.querySelector('img')!);
    expect(await screen.findByText(unavailable)).toBeTruthy();
    expect(screen.queryByText(corrupt)).toBeNull();
  });
});
