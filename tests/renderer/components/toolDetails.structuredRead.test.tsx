// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { longReadObservation, READ_PDF_TEXT_RESULT } from '../../fixtures/toolResultDisplayText';

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('expanded structured read results', () => {
  it.each([['zh', zh], ['en', en]] as const)('shows the %s long-read notice and keeps the file link', (language, copy) => {
    useAppStore.setState({ language });
    const result = longReadObservation();
    const citation = { id: 'c1', type: 'file' as const, source: '合同要点.md', location: '1', label: '合同要点.md:1', toolCallId: 'read-long', timestamp: 1 };
    const { container } = render(
      <ToolDetails
        toolCall={{
          id: 'read-long',
          name: 'Read',
          arguments: { file_path: '合同要点.md' },
          result: { ...result, metadata: { ...result.metadata, citations: [citation] } },
        }}
      />,
    );
    expect(screen.getByText(copy.rendererHumanPipe.toolDetails.longFileReadPreview)).toBeTruthy();
    expect(screen.getByRole('button', { name: /合同要点\.md:1/ })).toBeTruthy();
    for (const internal of ['artifact-repair', 'Target file read', 'Output omitted', 'anchors']) {
      expect(container.textContent).not.toContain(internal);
    }
  });

  it('shows an English PDF header above the original Chinese text', () => {
    useAppStore.setState({ language: 'en' });
    const { container } = render(
      <ToolDetails
        toolCall={{
          id: 'pdf-read',
          name: 'ReadDocument',
          arguments: { file_path: '合同/合同.pdf' },
          result: { toolCallId: 'pdf-read', success: true, ...READ_PDF_TEXT_RESULT },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Show \d+ more lines?$/ }));
    const text = container.textContent ?? '';
    expect(text).toContain('PDF reading result');
    expect(text).toContain('Pages: 1');
    expect(text).toContain('Method: local text extraction');
    expect(text).toContain('Below is all the selectable text in the document; text inside images is not included.');
    expect(text).toContain('全年 12480 元');
    for (const generated of ['PDF 分析结果', '页数', '处理方式', '本地文本抽取', '说明', '无需核对页数', '可选中', '扫描件']) {
      expect(text).not.toContain(generated);
    }
  });
});
