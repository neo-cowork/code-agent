import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { getTurnThinkingSegments, ThinkingDigestBanner } from '../../../src/renderer/components/features/chat/ThinkingDigestBanner';

const locale = vi.hoisted(() => ({ language: 'zh' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: locale.language === 'zh' ? zh : en, language: locale.language }) };
});

// FB-4301 run-1.sse. Paths and IDs normalized, HTML and model instructions excerpted.
// The disabled lookup arrived as message.toolCalls / toolResults, not tool_call_end.
const write = { id: 'write', name: 'Write', arguments: { file_path: 'checkin.html', content: '<button>加入签到</button>' } };
const writeEnd = {
  toolCallId: write.id, success: true, duration: 53,
  output: 'Created file: /workspace/checkin.html (14435 chars)\nAccepted large generated artifact in one complete Write (14435 chars).\n\n'
    + 'This page has 8 interactive element(s). Do not report it as done on the strength of the source alone — '
    + 'load the validator and drive the key interactions: ToolSearch {"query":"select:validate_html_in_app"}, '
    + 'then call validate_html_in_app with htmlPath="/workspace/checkin.html" and one step per interaction you promised the user.',
};
const assistant = {
  role: 'assistant', content: '\n\n',
  toolCalls: [{ id: 'lookup', name: 'ToolSearch', arguments: { query: 'select:validate_html_in_app', max_results: '3' } }],
  thinking: 'The user asked "做完打开预览给我看" (open the preview and show me when done).\n'
    + 'Let me call ToolSearch with query "select:validate_html_in_app". Interactions promised: name input + 加入签到 (check in) button adds to the list; 全屏查看 (fullscreen view) button toggles fullscreen. For validation, I should provide one step per promised interaction.',
};
const [lookup] = assistant.toolCalls;
const result = {
  toolCallId: lookup.id, success: false, duration: 0,
  error: '未执行的动作请遵守以下五条回复规则，使用用户正在使用的语言：',
  userMessage: '这个操作没有执行，相关内容没有改动。',
  metadata: { skipped: true, bounced: true, code: 'TOOL_DISABLED_FOR_RUN' },
};
const forbidden = /ToolSearch|tool_search|select:|validate_html_in_app|query|htmlPath/i;

describe.each(['zh', 'en'])('HTML preview process (%s)', (language) => {
  it('keeps ordinary reasoning and removes echoed lookups from the digest', () => {
    locale.language = language;
    const turn: TraceTurn = {
      turnId: 'preview', turnNumber: 1, status: 'completed', startTime: 1, endTime: 4,
      nodes: [
        { id: 'a', type: 'assistant_text', content: assistant.content, timestamp: 2, thinking: assistant.thinking },
        { id: 'b', type: 'assistant_text', content: '', timestamp: 3,
          reasoning: 'Let me look at the tools available this turn: AskUserQuestion, Edit, Glob, Grep, ListDirectory, Read, Write, cancel_task.\n'
            + 'Then I tried ToolSearch for validate_html_in_app, but it wasn’t executed.\ntool_search\n{"query":"select:other_tool"}' },
      ],
    };
    const html = renderToStaticMarkup(<ThinkingDigestBanner segments={getTurnThinkingSegments(turn)}
      activeSegmentId={null} hasNonThinkingContentAfterThinking turnEndTime={turn.endTime} />);
    expect(html).toContain('做完打开预览给我看');
    expect(html).not.toContain('ListDirectory');
    expect(html).not.toMatch(forbidden);
  });

  it('omits internal preview plans without losing ordinary prose or changing the action', () => {
    locale.language = language;
    const content = '[打开预览](!preview:checkin.html)';
    const thinking = [
      'Read the instructions carefully.',
      'After writing, Read to verify.',
      'The Write tool creates the file.',
      'Also, the task is simple enough that no task_create is needed.',
      'Path: workspace-relative checkin.html → /workspace/checkin.html.',
      'I should just say the page is ready with an [打开预览](!preview:checkin.html) link.',
      'I provide the !preview link.',
      '3. Delegate_task for browser smoke validation.',
      'Careful: the copy_format rule is about poster/notice previews.',
      'Keep it short.',
    ].join('\n');
    const turn: TraceTurn = {
      turnId: 'page', turnNumber: 1, status: 'completed', startTime: 1, endTime: 4,
      nodes: [{ id: 'plan', type: 'assistant_text', timestamp: 2, content, thinking }],
    };
    const html = renderToStaticMarkup(<ThinkingDigestBanner segments={getTurnThinkingSegments(turn)}
      activeSegmentId={null} hasNonThinkingContentAfterThinking turnEndTime={turn.endTime} />);
    expect(html).toContain('Read the instructions carefully.');
    expect(html).toContain('Keep it short.');
    expect(html).not.toMatch(/!preview|task_create|Delegate_task|copy_format|After writing, Read|Write tool|\/workspace\//);
    expect(turn.nodes[0]).toMatchObject({ content, thinking });
  });

  it('removes the quoted validation receipt and standalone status from the r3 digest', () => {
    locale.language = language;
    const thinking = [
      "```",
      "<artifact-validation-passed kind=\"interactive_artifact\">",
      "1. detected interactive_app artifact with interactive delivery surface",
      "2. html document looks complete",
      "3. user input entry detected",
      "4. interactive runtime smoke probe detected",
      "5. light playability smoke passed: page loaded and accepted keyboard input without runtime errors",
      "</artifact-validation-passed>",
      "```",
      "For safety and honesty, I could just deliver the preview. The validation block says \"light playability smoke passed\". But that was pre-edit. My edits were purely color values, no structural change. I'll mention the preview.",
      'But the system-injected validation block says a light smoke test passed.',
      'Let me keep the response short: done, preview link.',
    ].join('\n');
    const turn: TraceTurn = {
      turnId: 'receipt', turnNumber: 1, status: 'completed', startTime: 1, endTime: 4,
      nodes: [{ id: 'reply', type: 'assistant_text', timestamp: 2, content: '', thinking }],
    };
    const html = renderToStaticMarkup(<ThinkingDigestBanner segments={getTurnThinkingSegments(turn)}
      activeSegmentId={null} hasNonThinkingContentAfterThinking turnEndTime={turn.endTime} />);
    expect(html).toContain('Let me keep the response short: done, preview link.');
    expect(html).not.toMatch(/artifact-validation|light playability smoke|user input entry detected|smoke probe|html document looks complete|validation block/);
    expect(html).not.toMatch(forbidden);
    expect(turn.nodes[0].thinking).toBe(thinking);
  });

  it('keeps HTML verification expressions out of both search headings', () => {
    locale.language = language;
    const pattern = '加入签到|全屏查看|<input|id="nameInput"|requestFullscreen';
    const nodes: TraceNode[] = [{
      id: 'check', type: 'tool_call', content: '', timestamp: 4, toolCall: {
        id: 'check', name: 'Grep', success: true, result: 'checkin.html',
        args: { pattern, path: '/workspace/checkin.html', before_context: 1, after_context: 2 },
      },
    }];
    for (const expanded of [false, true]) {
      const html = renderToStaticMarkup(<ToolStepGroup nodes={nodes} defaultExpanded={expanded} />);
      expect(html).toContain(language === 'zh' ? '搜索了内容' : 'Searched');
      expect(html).not.toMatch(/requestFullscreen|nameInput/);
    }
  });

  it('keeps the file and excludes lookup rows even in an expanded mixed group', () => {
    locale.language = language;
    const nodes: TraceNode[] = [
      { id: 'w', type: 'tool_call', content: '', timestamp: 1, toolCall: {
        id: writeEnd.toolCallId, name: write.name, args: write.arguments, success: writeEnd.success, result: writeEnd.output,
      } },
      { id: 's', type: 'tool_call', content: '', timestamp: 2, toolCall: {
        id: result.toolCallId, name: lookup.name, args: lookup.arguments, success: result.success,
        result: result.error, metadata: result.metadata, userMessage: result.userMessage,
      } },
    ];
    const details = renderToStaticMarkup(<ToolDetails toolCall={{ ...write, result: writeEnd }} />);
    expect(details).toContain('checkin.html');
    expect(details).not.toMatch(forbidden);
    for (const expanded of [false, true]) {
      const html = renderToStaticMarkup(<ToolStepGroup nodes={nodes} defaultExpanded={expanded} />);
      if (expanded) expect(html).toContain('tool-call-row-Write');
      expect(html).not.toMatch(forbidden);
    }
  });
});
