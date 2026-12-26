// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { resolveFileUrl } from '../../../src/renderer/utils/resolveFileUrl';

afterEach(cleanup);

it('shows collapsed delegated previews again after reloading persisted tool metadata', () => {
  const path = '/workspace/chart.png';
  const toolCall: ToolCall = {
    id: 'chart-call', name: 'Task', arguments: {},
    result: {
      toolCallId: 'chart-call', success: true, duration: 1, output: 'Chart ready',
      metadata: { images: [{ path, mimeType: 'image/png', alt: 'Sales chart' }] },
    },
  };
  const first = render(<ToolCallDisplay toolCall={toolCall} index={0} total={1} />);
  expect(first.getByAltText('Sales chart').getAttribute('src')).toBe(resolveFileUrl(path));
  first.unmount();
  const restored: ToolCall = JSON.parse(JSON.stringify(toolCall));
  const second = render(<ToolCallDisplay toolCall={restored} index={0} total={1} />);
  expect(second.getByAltText('Sales chart').getAttribute('src')).toBe(resolveFileUrl(path));
});

it('shows a persisted automatic report image once across split text nodes', async () => {
  const { BackgroundReportImages } = await import('../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/SubagentImagePreviews');
  const path = '/workspace/sales.png';
  const nodes = ['first', 'second'].map(id => ({
    id, type: 'assistant_text', content: 'Sales rose.', timestamp: 1,
    metadata: { subagentImages: [{ path, mimeType: 'image/png', alt: 'Monthly sales' }] },
  }));
  const view = render(<BackgroundReportImages nodes={JSON.parse(JSON.stringify(nodes))} />);
  expect(view.getByAltText('Monthly sales').getAttribute('src')).toBe(resolveFileUrl(path));
});

it('keeps image references on live assistant reports before history is loaded', async () => {
  const { normalizeAssistantMessagePayload } = await import('../../../src/renderer/hooks/agent/effects/streamEventNormalizers');
  const image = { path: '/workspace/sales.png', mimeType: 'image/png', alt: 'Monthly sales' };
  const report = (subagentImages: unknown) => normalizeAssistantMessagePayload({
    role: 'assistant', content: 'Sales rose.', metadata: { subagentImages },
  });
  expect(report([image, image])?.metadata?.subagentImages).toEqual([image]);
  expect(report([{ ...image, path: 'relative.png' }])?.metadata).toBeUndefined();
  expect(report([])?.metadata).toBeUndefined();
});
