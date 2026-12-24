import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../src/shared/contract/trace';

vi.mock('../../../src/renderer/components/features/chat/TraceNodeRenderer', () => ({
  TraceNodeRenderer: ({ node }: { node: { type: string; content?: string } }) => (
    React.createElement('div', null, node.content || node.type)
  ),
}));

vi.mock('../../../src/renderer/components/features/chat/StreamingIndicator', () => ({
  StreamingIndicator: () => null,
  getRunningToolStartTime: () => null,
  getRunningSubagentCount: () => 0,
  getStreamingWaitingReason: () => undefined,
}));

vi.mock('../../../src/renderer/components/features/chat/MessageBubble/TurnDiffSummary', () => ({
  TurnDiffSummary: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ToolStepGroup', () => ({
  ToolStepGroup: () => React.createElement('div', null, 'tool group'),
}));

import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

describe('TurnCard hook activity', () => {
  it('hides normal tool execution status around the command list', () => {
    const turn: TraceTurn = {
      turnNumber: 2,
      turnId: 'turn-2',
      status: 'streaming',
      startTime: 200,
      nodes: [
        {
          id: 'user-2',
          type: 'user',
          content: '继续查一下',
          timestamp: 200,
        },
        {
          id: 'assistant-2-tc-tool-1',
          type: 'tool_call',
          content: '',
          timestamp: 240,
          toolCall: {
            id: 'tool-1',
            name: 'Read',
            args: {},
          },
        },
      ],
    };

    const html = renderToStaticMarkup(React.createElement(TurnCard, {
      turn,
      isActiveTurn: true,
      sessionStatus: 'running',
    }));

    expect(html).toContain('继续查一下');
    expect(html).toContain('tool group');
    expect(html).not.toContain('using_tools');
    expect(html).not.toContain('waiting_tool');
    expect(html).not.toContain('正在使用工具');
    expect(html).not.toContain('工具调用已开始');
    expect(html).not.toContain('text-amber-300');
    expect(html).not.toContain('text-badge-warning');
    expect(html).not.toContain('bg-amber-500/10');
  });

  it('stays quiet when all hooks passed normally without intervention or error', () => {
    const turn: TraceTurn = {
      turnNumber: 1,
      turnId: 'turn-1',
      status: 'completed',
      startTime: 100,
      endTime: 220,
      nodes: [
        {
          id: 'user-1',
          type: 'user',
          content: '你是谁',
          timestamp: 100,
        },
        {
          id: 'turn-1-hook-activity',
          type: 'turn_timeline',
          content: '',
          timestamp: 120,
          turnTimeline: {
            id: 'turn-1-hook-activity',
            kind: 'hook_activity',
            timestamp: 120,
            tone: 'success',
            hookActivity: {
              summary: '2 个阶段 · 2 次检查',
              items: [
                {
                  timestamp: 110,
                  event: 'UserPromptSubmit',
                  action: 'allow',
                  hookCount: 1,
                  durationMs: 4,
                  sources: ['global'],
                  hookType: 'observer',
                  names: ['注入人格', '记忆索引'],
                },
                {
                  timestamp: 120,
                  event: 'SessionStart',
                  action: 'allow',
                  hookCount: 1,
                  durationMs: 8,
                  sources: ['project'],
                  hookType: 'decision',
                  matcher: 'Bash',
                },
              ],
            },
          },
        },
        {
          id: 'assistant-1',
          type: 'assistant_text',
          content: '我是艾克斯。',
          timestamp: 220,
        },
      ],
    };

    const html = renderToStaticMarkup(React.createElement(TurnCard, { turn }));

    expect(html).not.toContain('自动规则');
    expect(html).not.toContain('已通过');
    expect(html).not.toContain('2 个阶段 · 2 次检查');
  });

  it('shows hook counts in the collapsed turn banner when a hook intervenes', () => {
    const turn: TraceTurn = {
      turnNumber: 1,
      turnId: 'turn-1',
      status: 'completed',
      startTime: 100,
      endTime: 220,
      nodes: [
        {
          id: 'user-1',
          type: 'user',
          content: '你是谁',
          timestamp: 100,
        },
        {
          id: 'turn-1-hook-activity',
          type: 'turn_timeline',
          content: '',
          timestamp: 120,
          turnTimeline: {
            id: 'turn-1-hook-activity',
            kind: 'hook_activity',
            timestamp: 120,
            tone: 'info',
            hookActivity: {
              summary: '2 个阶段 · 2 次检查',
              items: [
                {
                  timestamp: 110,
                  event: 'UserPromptSubmit',
                  action: 'allow',
                  hookCount: 1,
                  durationMs: 4,
                  sources: ['global'],
                  hookType: 'observer',
                  names: ['注入人格', '记忆索引'],
                },
                {
                  timestamp: 120,
                  event: 'PreToolUse',
                  action: 'allow',
                  modified: true,
                  hookCount: 1,
                  durationMs: 8,
                  sources: ['project'],
                  hookType: 'decision',
                  matcher: 'Bash',
                },
              ],
            },
          },
        },
        {
          id: 'assistant-1',
          type: 'assistant_text',
          content: '我是艾克斯。',
          timestamp: 220,
        },
      ],
    };

    const html = renderToStaticMarkup(React.createElement(TurnCard, { turn }));

    expect(html).toContain('自动规则');
    expect(html).toContain('2 个阶段 · 2 次检查');
    expect(html).toContain('text-xs leading-5');
    expect(html).not.toContain('注入人格');
    expect(html).not.toContain('记忆索引');
    expect(html).toContain('aria-expanded="false"');
    // 来源(全局/项目)与可干预/仅观察是机制黑话，对非程序员是纯噪音
    expect(html).not.toContain('全局+项目');
    expect(html).not.toContain('可干预');
    expect(html).not.toContain('仅观察');
    expect(html).not.toContain('已放行');
  });
});
