import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { summarizeTool } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/summarizers';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import type { ToolCall } from '../../../src/shared/contract';
import { renderToStaticMarkupAsync } from './renderToStaticMarkupAsync';

const locale = vi.hoisted(() => ({ language: 'en' as 'en' | 'zh' }));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (state: object) => unknown) => selector({ openPreview: vi.fn(), openSettingsTab: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: locale.language === 'en' ? en : zh, language: locale.language }),
}));

const statusCall: ToolCall = {
  id: 'status',
  name: 'task_status',
  arguments: {},
  result: {
    toolCallId: 'status',
    success: true,
    output: 'Background task completed',
    metadata: {
      sessionTask: {
        outcome: 'status',
        tasks: [{
          shortName: 'Pricing V2',
          status: 'completed',
          detail: 'Done.\n\n**Deliverable:** `pricing-v2.html`\n\n**Plans covered: 4**',
        }],
      },
    },
  },
};

describe('background task progress details', () => {
  it.each(['en', 'zh'] as const)('renders the report as markdown in %s', async (language) => {
    locale.language = language;
    const html = await renderToStaticMarkupAsync(<ToolDetails toolCall={statusCall} />);
    expect(html).not.toContain('**');
    expect(html).toMatch(/<strong\b[^>]*>Deliverable:<\/strong>/);
  });

  it('keeps the words and removes paired emphasis in the collapsed summary', () => {
    const summary = summarizeTool(statusCall, en);
    expect(summary).not.toContain('**');
    expect(summary).toContain('Deliverable:');
  });

  it('preserves literal markdown in shell output', async () => {
    const bash: ToolCall = {
      id: 'bash',
      name: 'Bash',
      arguments: { command: 'cat report.txt' },
      result: { toolCallId: 'bash', success: true, output: '**Deliverable:** pricing-v2.html' },
    };
    expect(await renderToStaticMarkupAsync(<ToolDetails toolCall={bash} />))
      .toMatch(/<pre[^>]*>\*\*Deliverable:\*\* pricing-v2\.html<\/pre>/);
  });
});
