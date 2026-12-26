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
