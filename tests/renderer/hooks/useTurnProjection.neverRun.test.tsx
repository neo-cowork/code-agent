// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const calls: ToolCall[] = [
  { id: 'call_g', name: 'Glob', arguments: { pattern: '成品/*' }, shortDescription: 'Find files matching 成品/*' },
  { id: 'call_b', name: 'Bash', arguments: { command: 'ls -la 成品/' }, shortDescription: 'Run: ls -la 成品/' },
];
const skipped = { skipped: true, bounced: true, code: 'TOOL_BATCH_SKIPPED' };

function reopen(toolCalls: ToolCall[], toolResults: ToolResult[]) {
  const messages: Message[] = [
    { id: 'u', role: 'user', content: '检查成品目录', timestamp: 1 },
    { id: 'a', role: 'assistant', content: '', timestamp: 2, toolCalls },
    { id: 't', role: 'tool', content: '', timestamp: 3, toolResults },
    { id: 'answer', role: 'assistant', content: '请确认目录。', timestamp: 4 },
  ];
  const hydrated = hydrateToolCallResults(messages);
  const { result } = renderHook(() => useTurnProjection(hydrated, 'session', false));
  const nodes = result.current.turns.flatMap(turn => turn.nodes).filter(node => node.toolCall);
  render(<ToolStepGroup nodes={nodes} sessionId="session" />);
  const head = screen.getByTestId('tool-group-head-label');
  const button = head.closest('button')!;
  if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  const rows = screen.getAllByTestId(/^tool-call-row-/);
  expect(rows).toHaveLength(toolCalls.length);
  const summary = head.textContent;
  const titles = rows.map(row => row.textContent);
  process.stdout.write(JSON.stringify({ language: useAppStore.getState().language, summary, titles }) + '\n');
  return { nodes, summary, titles, rows };
}

describe.each(['zh', 'en'] as const)('never-run calls after reload (%s)', language => {
  const zh = language === 'zh';
  const prefix = zh ? '未执行 · ' : 'Not run · ';
  const count = (n: number) => zh ? `${n} 条未执行` : `${n} not run`;
  beforeEach(() => useAppStore.setState({ language }));
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it.each([true, false])('hides the completion step without hiding its skipped sibling (live=%s)', (live) => {
    const completion: ToolCall = { id: 'done', name: 'attempt_completion', arguments: { summary: 'Done' } };
    const sibling: ToolCall = { id: 'write', name: 'Write', arguments: { file_path: 'ideas.md' } };
    const metadata = { skipped: true, bounced: true, code: 'GOAL_COMPLETION_BATCH_SKIPPED' };
    const project = (toolCalls: ToolCall[]) => {
      const toolResults = toolCalls.map(({ id }) => ({ toolCallId: id, success: false, error: 'raw model-facing explanation', metadata }));
      const messages: Message[] = [
        { id: 'u', role: 'user', content: 'Write ideas to ideas.md', timestamp: 1 },
        { id: 'a', role: 'assistant', content: '', timestamp: 2,
          toolCalls: live ? toolCalls.map(call => ({ ...call, result: toolResults.find(result => result.toolCallId === call.id) })) : toolCalls },
        ...(live ? [] : [{ id: 't', role: 'tool' as const, content: '', timestamp: 3, toolResults }]),
        { id: 'answer', role: 'assistant', content: 'Here is the response.', timestamp: 4 },
      ];
      const { result } = renderHook(() => useTurnProjection(live ? messages : hydrateToolCallResults(messages), 'session', live));
      const nodes = result.current.turns.flatMap(turn => turn.nodes).filter(node => node.toolCall);
      return { nodes, ...render(<ToolStepGroup nodes={nodes} sessionId="session" isStreamingTurn={live} defaultExpanded />) };
    };
    const alone = project([completion]);
    expect(alone.nodes).toHaveLength(0);
    expect(alone.container.textContent).toBe('');
    cleanup();
    const mixed = project([completion, sibling]);
    expect(mixed.nodes.map(node => node.toolCall?.name)).toEqual(['Write']);
    expect(screen.getAllByTestId(/^tool-call-row-/)).toHaveLength(1);
    expect(screen.getByTestId('tool-group-head-label').textContent).toContain(prefix);
    expect(mixed.container.textContent).toContain(zh ? '还没确认目标已达成' : 'the goal was not yet confirmed complete');
    expect(mixed.container.textContent).not.toMatch(/attempt_completion|请求执行工具操作|暂无失败原因摘要|No failure summary is available/);
  });

  it('keeps the skipped search visible when the answer had no later read', () => {
    const { summary, titles, nodes } = reopen(calls, calls.map(({ id }, index) => ({
      toolCallId: id, success: false, duration: 0, error: '<inability guidance>',
      userMessage: '命令没有运行，相关内容没有改动。我可以先帮你查看要处理的内容，或交给后台任务，操作前会先问你。',
      metadata: { ...skipped, code: index ? 'TOOL_DISABLED_FOR_RUN' : skipped.code, backgroundWake: true },
    })));
    expect(nodes.every(node => node.toolCall?.recovered)).toBe(true);
    expect(summary).toBe(count(2));
    expect(titles[0]).toContain(prefix);
    expect(titles[1]).toContain(zh ? '有一条命令没有执行' : 'A command did not run');
    expect(titles.join(' ')).not.toMatch(/已查看|搜索了|查找了|已搜索|searched|viewed|Find files matching/i);
  });

  it('distinguishes a single skipped search from a completed search', () => {
    const search = [calls[0]];
    const sealed = reopen(search, [{ toolCallId: 'call_g', success: false, error: 'blocked', metadata: { skipped: true } }]);
    expect(sealed.summary).toContain(prefix);
    expect(sealed.titles[0]).toContain(prefix);
    cleanup();
    const done = reopen(search, [{ toolCallId: 'call_g', success: true, output: 'report.md' }]);
    expect(done.summary).not.toContain(prefix);
    expect(done.titles[0]).not.toContain(prefix);
    expect(done.rows[0].querySelector('span')?.className).toContain('--cc-success');
  });

  it('separates skipped siblings without userMessage from real outcomes', () => {
    const siblings = ['Read', 'ListDirectory', 'Grep', 'Write'];
    const names = [...siblings, 'Read', 'Edit', 'Bash'];
    const { summary, titles } = reopen(names.map((name, i) => ({
      id: String(i), name, arguments: { file_path: 'report.md', path: 'reports', pattern: 'total' },
    })), [
      ...siblings.map((_, i) => ({ toolCallId: String(i), success: false, error: 'blocked', metadata: skipped })),
      { toolCallId: '4', success: true, output: 'total' },
      { toolCallId: '5', success: false, error: 'missing target', metadata: { executionStarted: true } },
      { toolCallId: '6', success: false, error: 'handoff', metadata: { ...skipped, code: 'HANDED_OFF_TO_BACKGROUND' } },
    ]);
    expect(summary).toContain(count(4));
    expect(summary).toContain(zh ? '这一步已交给后台任务去做' : 'Handed to a background task');
    expect(summary).not.toMatch(/运行了|Ran .*command/i);
    expect(summary).toContain(zh ? '查看了 1 次内容' : 'Looked at content 1 time');
    expect(summary).toContain(zh ? '查看 1 次内容未成功' : 'Could not inspect content 1 time');
    for (const title of titles.slice(0, 4)) expect(title).toContain(prefix);
    expect(titles[4]).toContain(zh ? '读取了' : 'Read ');
    expect(titles[5]).toContain(zh ? '未成功' : 'Could not edit');
    expect(titles[6]).toContain(zh ? '这一步已交给后台任务去做' : 'Handed to a background task');
  });

  it('excludes a refused command and an unfinished write from completed steps', () => {
    const { summary, titles, rows } = reopen([calls[1], { id: 'w', name: 'Write', arguments: { file_path: 'report.md' } }], [
      { toolCallId: 'call_b', success: false, error: 'denied', metadata: {
        executionStarted: false, failureCode: AgentFailureCode.PermissionDenied, recovered: true,
      } },
      { toolCallId: 'w', success: false, error: 'blocked', metadata: { bounced: true } },
    ]);
    expect(summary).toBe(count(2));
    expect(titles[0]).toMatch(zh ? /未执行|没有执行/ : /not executed|did not run/i);
    expect(titles[1]).toContain(prefix);
    for (const row of rows) expect(row.querySelector('span')?.className).not.toContain('--cc-success');
  });
});
