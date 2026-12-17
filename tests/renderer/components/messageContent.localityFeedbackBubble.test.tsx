// @vitest-environment jsdom
// 英文网页定点反馈：气泡只显示选区摘要和用户诉求。模型载荷仍是完整消息。
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { buildLocalityFeedbackMessage } from '../../../src/shared/livePreview/localityFeedback';

const ANCHOR = {
  kind: 'html' as const,
  filePath: '/tmp/project/workspace/bakery.html',
  displayName: 'bakery.html',
  selector: 'html > body > main > h1',
  tag: 'h1',
  text: 'Bread that waits for the sunrise.',
};
const REQUEST = 'Make this heading dark blue';

function bubbleText(content: string): string {
  render(<MessageContent content={content} isUser messageId="locality-bubble" />);
  return screen.getByTestId('user-message-content').textContent ?? '';
}

describe('MessageContent HTML locality feedback bubble', () => {
  afterEach(() => cleanup());

  it('shows the request and a selection summary, and hides the model payload', () => {
    const payload = buildLocalityFeedbackMessage(ANCHOR, REQUEST, 'en');
    const shown = bubbleText(payload);
    expect(shown).toBe('Selected "Bread that waits for the sunrise." in bakery.html\nMake this heading dark blue');
    expect(shown).not.toContain(ANCHOR.filePath);
    expect(shown).not.toContain('<user-data>');
    expect(shown).not.toContain('CSS selector');
    expect(shown).not.toContain('Edit the HTML file');
    expect(payload).toContain(ANCHOR.filePath);
    expect(payload).toContain('<user-data>');
    expect(payload).toContain(ANCHOR.selector);
    expect(payload).toContain('Edit the HTML file above.');
  });

  it('keeps the Chinese template on screen, byte for byte', () => {
    const payload = buildLocalityFeedbackMessage(ANCHOR, '把标题改成深蓝', 'zh');
    expect(bubbleText(payload)).toBe(payload);
    expect(payload.startsWith('[网页定点反馈]')).toBe(true);
  });
});
