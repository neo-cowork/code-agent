// ============================================================================
// 前台把 ExcelAutomate 的写操作交给后台任务后，主对话里那一行在任务做完、而且记下了这个工作簿
// 作为产出时说「写入 <文件>」；没做完或没写这个文件时仍说「交给后台任务」。
// 解析链与 ToolStepGroup / ToolCallDisplay 一致：resolveToolCallTerminalState 取交接任务行，再交给 humanizeToolStep。
// ============================================================================
import { describe, expect, it } from 'vitest';
import type { ToolCall } from '../../../src/shared/contract';
import type { Task, TaskStatus } from '../../../src/shared/contract/backgroundTask';
import { humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';
import { resolveToolCallTerminalState } from '../../../src/renderer/utils/toolCallTerminalState';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const SESSION = 'web-session-1';
const HANDOFF_ID = 'host-handoff:turn-1';

function handedOffCall(name: string, args: Record<string, unknown>): ToolCall {
  return {
    id: 'call-1',
    name,
    arguments: args,
    result: {
      toolCallId: 'call-1',
      success: false,
      error: 'HANDED_OFF_TO_BACKGROUND',
      duration: 0,
      metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: HANDOFF_ID },
    },
  };
}

function task(status: TaskStatus, outputPaths: string[]): Task {
  return {
    id: 'session-work-1',
    sessionId: SESSION,
    toolCallId: HANDOFF_ID,
    source: 'agent' as Task['source'],
    title: 'Read sales.xlsx and tell',
    status,
    createdAt: 1,
    updatedAt: 2,
    events: [],
    outputRefs: outputPaths.map((outputPath, index) => ({
      id: `session-work-1:output:${index + 1}`, taskId: 'session-work-1', type: 'file', path: outputPath, createdAt: 2,
    })),
  };
}

function rowLabel(toolCall: ToolCall, tasks: Task[], t: typeof zh): string {
  const terminal = resolveToolCallTerminalState({ toolCall, sessionId: SESSION, tasks });
  return humanizeToolStep(toolCall.name, toolCall.arguments as Record<string, unknown>, t, undefined, terminal.stepStatus, undefined, {
    handedOff: terminal.handedOff, handoffTask: terminal.handoffTask,
  });
}

const EDIT = handedOffCall('ExcelAutomate', { action: 'edit', file_path: '/ws/sales.xlsx', operations: [] });

describe('交给后台任务的 Excel 写入步骤', () => {
  it('任务完成且产出里有这个工作簿：说「写入 sales.xlsx」/ "Write sales.xlsx"', () => {
    const tasks = [task('completed', ['/ws/sales.xlsx'])];
    expect(rowLabel(EDIT, tasks, zh)).toBe('写入 sales.xlsx');
    expect(rowLabel(EDIT, tasks, en)).toBe('Write sales.xlsx');
  });

  it('generate 按保存位置的文件名说', () => {
    const generate = handedOffCall('ExcelAutomate', { action: 'generate', output_path: '/ws/汇总.xlsx', file_path: '/ws/source.xlsx' });
    expect(rowLabel(generate, [task('completed', ['/ws/汇总.xlsx'])], zh)).toBe('写入 汇总.xlsx');
  });

  it.each([
    ['还在跑', task('running', [])],
    ['完成但没写这个工作簿', task('completed', ['/ws/other.xlsx'])],
    ['失败', task('failed', ['/ws/sales.xlsx'])],
  ] as const)('%s：仍说交给了后台任务', (_label, handoffTask) => {
    expect(rowLabel(EDIT, [handoffTask], zh)).toBe(zh.toolStepHumanize.handedOffStep);
  });

  it('找不到任务行时不猜', () => {
    expect(rowLabel(EDIT, [], zh)).toBe(zh.toolStepHumanize.handedOffStep);
  });

  it('交给后台的 Bash 不借用任务产出改名', () => {
    const bash = handedOffCall('Bash', { command: 'python3 edit.py sales.xlsx' });
    expect(rowLabel(bash, [task('completed', ['/ws/sales.xlsx'])], zh)).toBe(zh.toolStepHumanize.handedOffStep);
  });
});
