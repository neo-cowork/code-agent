// @vitest-environment jsdom
// 工作区内的 Read 步骤：行 title 第二行和预览 aria-label 折成 ./相对路径，不露出账户名。
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ToolCall } from '../../../src/shared/contract';

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});
vi.mock('../../../src/renderer/utils/featureFlags', () => ({
  isSemanticToolUIEnabled: () => false,
}));

import { ToolHeader } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolHeader';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const WORKSPACE = '/Users/alice/proj';
const FILE = '/Users/alice/proj/docs/report.md';

function readCall(): ToolCall {
  return {
    id: 'read-report',
    name: 'Read',
    arguments: { file_path: FILE },
    result: { toolCallId: 'read-report', success: true, output: 'weekly note' },
  } as ToolCall;
}

beforeEach(() => {
  useAppStore.setState({ workingDirectory: WORKSPACE });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ workingDirectory: null });
});

describe('ToolHeader workspace path hover', () => {
  it('row title and preview aria-label omit the account path', () => {
    render(<ToolHeader toolCall={readCall()} status="success" />);
    const row = screen.getByTestId('tool-header-open-preview');
    const title = row.getAttribute('title') ?? '';
    const aria = row.getAttribute('aria-label') ?? '';
    expect(title).toContain('./docs/report.md');
    expect(aria).toContain('./docs/report.md');
    expect(title).not.toContain('/Users/alice');
    expect(aria).not.toContain('/Users/alice');
  });
});
