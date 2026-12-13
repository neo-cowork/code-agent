// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { summarizeTool } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/summarizers';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';

function call(output: string, metadata?: Record<string, unknown>): ToolCall {
  return {
    id: 'tc-ls',
    name: 'ListDirectory',
    arguments: { path: '交接材料' },
    result: { toolCallId: 'tc-ls', success: true, output, metadata },
  } as ToolCall;
}

function namedCall(
  name: string,
  arguments_: Record<string, unknown>,
  result: { toolCallId: string; success: boolean; output?: unknown; metadata?: Record<string, unknown> },
): ToolCall {
  // summarizeDefault reads object output (count). The contract types output as string.
  return { id: `tc-${name}`, name, arguments: arguments_, result } as ToolCall;
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('summarizeTool ListDirectory', () => {
  it('does not count the nextOffset footer or empty placeholders', () => {
    expect(summarizeTool(call('(empty page)\n\nnextOffset: null'), zh)).toBe('0 项');
    expect(summarizeTool(call('(empty — this folder has no files yet)\n\nnextOffset: null'), zh)).toBe('0 项');
    expect(summarizeTool(call('a.txt\n\nnextOffset: null'), zh)).toBe('1 项');
    expect(summarizeTool(call('(empty page)\n\nnextOffset: null'), en)).toBe('0 items');
    expect(summarizeTool(call('(empty — this folder has no files yet)\n\nnextOffset: null'), en)).toBe('0 items');
    expect(summarizeTool(call('a.txt\n\nnextOffset: null'), en)).toBe('1 item');
    expect(summarizeTool(call('a.txt\n\nnextOffset: null'), en)).not.toBe('1 items');
  });

  it('prefers metadata.entryCount when present', () => {
    expect(summarizeTool(call('a.txt\nb.txt\n\nnextOffset: 2', { entryCount: 5 }), en)).toBe('5 items');
    expect(summarizeTool(call('周一纪要.md\n客户名单.xlsx\n待办清单.txt'), zh)).toBe('3 项');
  });

  it('says the folder is empty when there is no output', () => {
    expect(summarizeTool(call(''), zh)).toBe('空');
    expect(summarizeTool(call(''), en)).toBe('Empty');
  });
});

describe('summarizeTool Bash ls item count', () => {
  const files = ['周一纪要.md', '客户名单.xlsx', '待办清单.txt', '会议录音.txt', '报销单.pdf', '交接说明.md'].join('\n');

  it('localizes a listing longer than five lines', () => {
    const toolCall = namedCall('Bash', { command: 'ls', description: '列出本周交接文件' }, {
      toolCallId: 'tc-Bash', success: true, output: files,
    });
    expect(summarizeTool(toolCall, zh)).toBe('6 项');
    expect(summarizeTool(toolCall, en)).toBe('6 items');
    expect(summarizeTool(toolCall, en)).not.toContain('1 items');
  });

  it('does not count host cwd, stderr, guidance, or clamp lines as files', () => {
    const five = ['周一纪要.md', '客户名单.xlsx', '待办清单.txt', '会议录音.txt', '报销单.pdf'];
    const fiveCall = namedCall('Bash', { command: 'ls', description: '列出本周交接文件' }, {
      toolCallId: 'tc-Bash-cwd',
      success: true,
      output: ['[cwd: /tmp/handover]', ...five].join('\n'),
    });
    expect(summarizeTool(fiveCall, zh)).toBe(five.join(', '));
    expect(summarizeTool(fiveCall, zh)).not.toBe('6 项');

    const six = [...five, '交接说明.md'];
    const sixCall = namedCall('Bash', { command: 'ls' }, {
      toolCallId: 'tc-Bash-chrome',
      success: true,
      output: [
        '[cwd: /tmp/handover]',
        ...six,
        '[stderr]: ls: cannot access extra: No such file or directory',
        '[Guidance: Output was 9000 chars, truncated to 8000.]',
        '[note] output clamped',
      ].join('\n'),
    });
    expect(summarizeTool(sixCall, zh)).toBe('6 项');
    expect(summarizeTool(sixCall, en)).toBe('6 items');
  });
});

describe('summarizeTool default count', () => {
  it.each([
    [0, '0 项', '0 items'],
    [1, '1 项', '1 item'],
    [3, '3 项', '3 items'],
  ] as const)('pluralizes count %s', (count, expectedZh, expectedEn) => {
    const toolCall = namedCall('archive_lookup', {}, {
      toolCallId: 'tc-archive_lookup', success: true, output: { count },
    });
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);
    if (count === 1) expect(summarizeTool(toolCall, en)).not.toBe('1 items');
  });
});

describe('summarizeTool task and todo_write', () => {
  it('localizes a finished task and a one-of-three todo list', () => {
    const task = namedCall('task', { description: '整理本周交接' }, {
      toolCallId: 'tc-task', success: true, output: '交接说明已写好',
    });
    expect(summarizeTool(task, zh)).toBe('已完成');
    expect(summarizeTool(task, en)).toBe('Completed');

    const todos = namedCall('todo_write', {
      todos: [
        { content: '清点交接文件', status: 'completed' },
        { content: '归类附件', status: 'pending' },
        { content: '写交接说明', status: 'pending' },
      ],
    }, { toolCallId: 'tc-todo_write', success: true, output: 'updated' });
    expect(summarizeTool(todos, zh)).toBe('已完成 1/3 项');
    expect(summarizeTool(todos, zh)).toContain('1/3 项');
    expect(summarizeTool(todos, en)).toBe('1/3 done');
  });
});

describe('ToolCallDisplay workflow stage duration', () => {
  function workflowCall(): ToolCall {
    return namedCall('workflow_orchestrate', { goal: '整理本周交接' }, {
      toolCallId: 'tc-workflow_orchestrate',
      success: true,
      output: '交接材料已分两步整理好',
      metadata: {
        stages: [
          { name: '清点文件', success: true, duration: 6 },
          { name: '归类附件', success: true, duration: 1500 },
        ],
      },
    });
  }

  it('renders Chinese and English stage durations through the production row', () => {
    useAppStore.setState({ language: 'zh' });
    const zhView = render(React.createElement(ToolCallDisplay, { toolCall: workflowCall(), index: 0, total: 1 }));
    const zhText = zhView.container.textContent ?? '';
    expect(zhText).toContain('6 毫秒');
    expect(zhText).toContain('1.5 秒');
    expect(zhText).not.toContain('6ms');
    expect(zhText).not.toContain('1.5s');

    cleanup();
    useAppStore.setState({ language: 'en' });
    const enView = render(React.createElement(ToolCallDisplay, { toolCall: workflowCall(), index: 0, total: 1 }));
    const enText = enView.container.textContent ?? '';
    expect(enText).toContain('6ms');
    expect(enText).toContain('1.5s');
  });
});
