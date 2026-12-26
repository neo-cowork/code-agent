// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';

vi.mock('../../../src/renderer/components/features/chat/MessageBubble/MessageContent', () => ({
  MessageContent: ({ content }: { content: string }) => <p data-testid="reply-text">{content}</p>,
}));
vi.mock('../../../src/renderer/hooks/useSmoothStreamingText', () => ({
  useSmoothStreamingText: ({ content }: { content: string }) => ({ displayContent: content, isAnimating: false, tailStartIndex: content.length }),
}));

const initialLanguage = useAppStore.getState().language;
beforeEach(() => useAppStore.setState({ language: 'zh' }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ language: initialLanguage });
});

interface Box { left: number; top: number; right: number; bottom: number }

// 选区复制按钮占的位置按 32×30 预留（与 getSelectionCopyState 一致）
const BUTTON_WIDTH = 32;
const BUTTON_HEIGHT = 30;
const REPLY = '报名成功，确认码是 BD-2026-088，旧工单 JIRA-42 已关闭。';

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
  left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
});
const intersects = (a: Box, b: Box) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);

function dragSelect(rootRect: DOMRect, selectionRect: DOMRect, label = '复制选中文本') {
  render(<TraceNodeRenderer node={{ id: 'sel-copy', type: 'assistant_text', timestamp: 1, content: REPLY } satisfies TraceNode} />);
  const paragraph = screen.getByTestId('reply-text');
  const textNode = paragraph.firstChild as Node;
  const root = paragraph.closest('[aria-label]') as HTMLElement;
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rootRect);
  vi.spyOn(window, 'getSelection').mockReturnValue({
    rangeCount: 1,
    anchorNode: textNode,
    focusNode: textNode,
    toString: () => 'BD-2026-088',
    getRangeAt: () => ({ getBoundingClientRect: () => selectionRect }),
  } as unknown as Selection);
  fireEvent.mouseUp(root);

  const button = screen.getByRole('button', { name: label });
  const wrapper = button.parentElement as HTMLElement;
  const left = parseFloat(wrapper.style.left);
  const top = parseFloat(wrapper.style.top);
  return {
    button,
    control: { left, top, right: left + BUTTON_WIDTH, bottom: top + BUTTON_HEIGHT },
    selection: {
      left: selectionRect.left - rootRect.left,
      top: selectionRect.top - rootRect.top,
      right: selectionRect.right - rootRect.left,
      bottom: selectionRect.bottom - rootRect.top,
    },
  };
}

describe('assistant reply selection copy control', () => {
  it('localizes the selection control title and accessible name in English', () => {
    useAppStore.setState({ language: 'en' });
    const { button } = dragSelect(rect(472, 206.25, 736, 22.98), rect(587.47, 209.25, 88.3, 16), 'Copy selected text');
    expect(button.getAttribute('title')).toBe('Copy selected text');
    expect(button.getAttribute('aria-label')).toBe('Copy selected text');
  });

  it.each([['en', 'Generating response'], ['zh', '正在生成']] as const)(
    'announces a streaming reply in %s', (language, announcement) => {
      useAppStore.setState({ language });
      render(<TraceNodeRenderer isStreaming node={{ id: 'streaming', type: 'assistant_text', timestamp: 1, content: 'Partial reply' }} />);
      expect(screen.getByText(announcement).classList.contains('sr-only')).toBe(true);
    },
  );

  it.each([
    // 真跑测得的一行回复：消息高 22.98，选中 BD-2026-088 在行尾一侧
    ['one-line reply, code on the right part', rect(472, 206.25, 736, 22.98), rect(587.47, 209.25, 88.3, 16)],
    ['two-line reply, selection on the first line', rect(472, 200, 736, 46), rect(700, 203, 88, 16)],
    ['one-line reply, narrow selection at the line start', rect(472, 200, 736, 24), rect(472, 204, 18, 16)],
  ])('keeps the control off the selected text when there is no room above: %s', (_label, rootRect, selectionRect) => {
    const { control, selection } = dragSelect(rootRect, selectionRect);
    expect(intersects(control, selection), JSON.stringify({ control, selection })).toBe(false);
    expect(control.top).toBeGreaterThanOrEqual(selection.bottom);
  });

  it('still places the control above the selection when the message has room above it', () => {
    const { control, selection } = dragSelect(rect(472, 200, 736, 120), rect(600, 272, 88, 16));
    expect(intersects(control, selection), JSON.stringify({ control, selection })).toBe(false);
    expect(control.bottom).toBeLessThanOrEqual(selection.top);
    expect(control.left).toBe(selection.right - BUTTON_WIDTH);
  });

  it('keeps the selection on mouse down and copies the selected text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { button } = dragSelect(rect(472, 206.25, 736, 22.98), rect(587.47, 209.25, 88.3, 16));
    expect(fireEvent.mouseDown(button)).toBe(false);
    fireEvent.click(button);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('BD-2026-088'));
  });
});
