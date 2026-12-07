// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MermaidDiagram } from '../../../src/renderer/components/features/chat/MessageBubble/MermaidDiagram';

vi.mock('../../../src/renderer/components/features/chat/MessageBubble/mermaidLoader', () => ({
  loadMermaid: vi.fn().mockRejectedValue(new Error('import failed on old WebKit')),
}));

afterEach(() => {
  cleanup();
});

describe('MermaidDiagram fallback', () => {
  it('falls back to the plain CodeBlock when the mermaid chunk cannot load', async () => {
    const { container } = render(React.createElement(MermaidDiagram, {
      code: 'flowchart TD\nA[Submit] --> B[Review]',
    }));

    await waitFor(() => {
      expect(container.querySelector('[data-code-block-lines="2"]')).not.toBeNull();
    });
    expect(container.querySelector('svg[id^="mermaid"]')).toBeNull();
    expect(container.textContent).toContain('Mermaid');
  });
});
