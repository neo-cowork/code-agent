import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: mocks.initialize,
    render: mocks.render,
  },
}));

beforeEach(() => {
  vi.resetModules();
  mocks.initialize.mockClear();
  mocks.render.mockClear();
});

describe('loadMermaid mermaid 12 compatibility', () => {
  it('pins legacy dagre layout and classic look while preserving the existing theme mapping', async () => {
    const { loadMermaid } = await import('../../../src/renderer/components/features/chat/MessageBubble/mermaidLoader');

    await loadMermaid('dark');

    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    expect(mocks.initialize).toHaveBeenCalledWith(expect.objectContaining({
      startOnLoad: false,
      suppressErrorRendering: true,
      layout: 'dagre',
      look: 'classic',
      flowchart: {
        wrappingWidth: 200,
        minNodeWidth: 0,
      },
      theme: 'dark',
    }));
  });
});
