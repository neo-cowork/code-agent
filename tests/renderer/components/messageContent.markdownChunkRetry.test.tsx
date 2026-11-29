// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const corePath = '../../../src/renderer/components/features/chat/MessageBubble/MarkdownCore';
const warning = '[MarkdownCore] chunk load failed, using plain text';
const recovery = '[MarkdownCore] chunk loaded after retry';
const reply = '1. **Story Swap Sunday** — neighbours swap books.\n2. **Reading Nook Open Mic** — once a month.';

afterEach(() => {
  cleanup();
  vi.doUnmock(corePath);
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('MessageContent MarkdownCore retry', () => {
  it.each(['online', 'event stream reconnect', 'server recovery', 'content update'] as const)(
    'upgrades the mounted bubble after %s',
    async (signal) => {
      const error = new Error('Markdown download interrupted');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.doMock(corePath, () => Promise.reject(error));
      const { MessageContent } = await import(
        '../../../src/renderer/components/features/chat/MessageBubble/MessageContent'
      );
      const { useServerConnectionStore } = await import(
        '../../../src/renderer/stores/serverConnectionStore'
      );
      if (signal === 'server recovery') useServerConnectionStore.getState().setStatus('recovering');
      const { container, rerender } = render(
        <MessageContent content={reply} isUser={false} messageId="assistant" />,
      );
      const bubble = container.firstElementChild;
      await waitFor(() => expect(warn).toHaveBeenCalledWith(warning, expect.any(Error)));
      expect(bubble?.textContent).toContain('**Story Swap Sunday**');
      expect(bubble?.querySelector('strong')).toBeNull();

      vi.doUnmock(corePath);
      await act(async () => {
        if (signal === 'online') window.dispatchEvent(new Event('online'));
        if (signal === 'event stream reconnect') useServerConnectionStore.getState().markEventStreamConnected();
        if (signal === 'server recovery') useServerConnectionStore.getState().setStatus('ok');
        if (signal === 'content update') {
          rerender(<MessageContent content={reply + ' All readers are welcome.'} isUser={false} messageId="assistant" />);
        }
      });

      await waitFor(() => expect(bubble?.querySelectorAll('ol strong')).toHaveLength(2));
      expect(container.firstElementChild).toBe(bubble);
      expect(bubble?.textContent).not.toContain('**');
      expect(info).toHaveBeenCalledExactlyOnceWith(recovery);
    },
  );
});

it('renders every streaming prefix without exposing completed bold markers', async () => {
  const { MarkdownRenderer } = await import(
    '../../../src/renderer/components/features/chat/MessageBubble/messageContentParts'
  );
  const components = {};
  const { container, rerender } = render(
    <MarkdownRenderer content={reply} components={components} isStreaming />,
  );
  await waitFor(() => expect(container.querySelectorAll('ol strong')).toHaveLength(2));

  for (let length = 0; length <= reply.length; length += 1) {
    const prefix = reply.slice(0, length);
    rerender(<MarkdownRenderer content={prefix} components={components} isStreaming />);
    expect(container.textContent, JSON.stringify(prefix)).not.toMatch(/\*\*[^*\n]+\*\*/);
    // Every closed pair, plus an open pair that already has text (remend closes it), is real bold.
    const parts = prefix.split('**');
    const openWithText = parts.length % 2 === 0 && parts[parts.length - 1].trim() !== '' ? 1 : 0;
    expect(container.querySelectorAll('ol strong'), JSON.stringify(prefix)).toHaveLength(
      Math.floor((parts.length - 1) / 2) + openWithText,
    );
  }
});
