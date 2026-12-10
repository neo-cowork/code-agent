import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@shared/contract';
import type { TraceNode } from '@shared/contract/trace';
import { foldSessionTaskStatus } from '../../../src/renderer/utils/foldSessionTaskStatus';
import { groupAdjacentToolCalls } from '../../../src/renderer/utils/toolStepGrouping';

let seq = 0;

function statusToolCall(status = 'running', detail?: string, outcome = 'status'): ToolCall {
  const id = String(++seq);
  return {
    id: `call-${id}`,
    name: 'task_status',
    arguments: {},
    result: {
      toolCallId: `call-${id}`,
      success: true,
      output: `task-${id} [${status}]`,
      metadata: {
        sessionTask: {
          outcome,
          tasks: [{ shortName: '整理周报', status, ...(detail ? { detail } : {}) }],
        },
      },
    },
  };
}

function otherToolCall(name: string): ToolCall {
  const id = String(++seq);
  return {
    id: `call-${id}`,
    name,
    arguments: {},
    result: { toolCallId: `call-${id}`, success: true, output: `${name} ok` },
  };
}

function statusNode(status = 'running', detail?: string, outcome = 'status'): TraceNode {
  const id = String(++seq);
  return {
    id: `node-${id}`,
    type: 'tool_call',
    content: '',
    timestamp: seq,
    toolCall: {
      id: `call-${id}`,
      name: 'task_status',
      args: {},
      success: true,
      result: `task-${id} [${status}]`,
      metadata: {
        sessionTask: {
          outcome,
          tasks: [{ shortName: '整理周报', status, ...(detail ? { detail } : {}) }],
        },
      },
    },
  };
}

function toolNode(name: string): TraceNode {
  const id = String(++seq);
  return {
    id: `node-${id}`,
    type: 'tool_call',
    content: '',
    timestamp: seq,
    toolCall: { id: `call-${id}`, name, args: {}, success: true, result: `${name} ok` },
  };
}

function proseNode(content: string): TraceNode {
  const id = String(++seq);
  return { id: `prose-${id}`, type: 'assistant_text', content, timestamp: seq };
}

describe('foldSessionTaskStatus — folds across non-status tools while respecting status boundaries', () => {
  it('folds unchanged task_status calls across ListDirectory, Bash, and Read without reordering them', () => {
    const first = statusToolCall('running');
    const listDir = otherToolCall('ListDirectory');
    const bash = otherToolCall('Bash');
    const read = otherToolCall('Read');
    const folded = foldSessionTaskStatus([
      first,
      listDir,
      statusToolCall('running'),
      bash,
      read,
      statusToolCall('running'),
    ]);

    expect(folded.map((entry) => [entry.toolCall.name, entry.count])).toEqual([
      ['task_status', 3],
      ['ListDirectory', 1],
      ['Bash', 1],
      ['Read', 1],
    ]);
    expect(folded[0].toolCall.id).toBe(first.id);
  });

  it('starts a new row on status change, failed/unfinished/invalid task_status, or non-status outcome', () => {
    const failed = statusToolCall('running');
    failed.result!.success = false;
    const unfinished = statusToolCall('running');
    unfinished.result = undefined;
    const accepted = statusToolCall('running', undefined, 'accepted');

    const folded = foldSessionTaskStatus([
      statusToolCall('running'),
      otherToolCall('Bash'),
      statusToolCall('running'),
      statusToolCall('completed'),
      otherToolCall('Read'),
      statusToolCall('completed'),
      failed,
      statusToolCall('completed'),
      unfinished,
      statusToolCall('completed'),
      accepted,
      statusToolCall('completed'),
    ]);

    expect(folded.map((entry) => [entry.toolCall.name, entry.count])).toEqual([
      ['task_status', 2],
      ['Bash', 1],
      ['task_status', 2],
      ['Read', 1],
      ['task_status', 1],
      ['task_status', 1],
      ['task_status', 1],
      ['task_status', 1],
      ['task_status', 1],
      ['task_status', 1],
    ]);
  });
});

describe('groupAdjacentToolCalls — turn-level unchanged task_status poll folding', () => {
  it('absorbs later unchanged polls across assistant prose and diff-owned tools without emitting empty groups', () => {
    const first = statusNode('running');
    const p1 = proseNode('任务还在运行。');
    const edit = toolNode('Edit');
    const p2 = proseNode('再确认一次目录。');
    const listDir = toolNode('ListDirectory');

    const display = groupAdjacentToolCalls([
      first,
      p1,
      statusNode('running'),
      edit,
      statusNode('running'),
      p2,
      listDir,
      statusNode('running'),
    ]);

    expect(display.map((item) => (item.kind === 'tool_group' ? item.tools.map((n) => n.toolCall?.name) : item.node.id))).toEqual([
      ['task_status'],
      p1.id,
      edit.id,
      p2.id,
      ['ListDirectory'],
    ]);
  });

  it('starts a new tool group when status changes or a poll fails, and never shares state across turns', () => {
    const turnOneFirst = statusNode('running');
    const completed = statusNode('completed');
    const failed = statusNode('running');
    failed.toolCall!.success = false;

    const turnOne = groupAdjacentToolCalls([
      turnOneFirst,
      proseNode('仍在执行。'),
      statusNode('running'),
      proseNode('已完成。'),
      completed,
      proseNode('再查失败。'),
      failed,
    ]);
    const turnTwo = groupAdjacentToolCalls([statusNode('running'), proseNode('新一轮查询。')]);

    expect(turnOne.filter((item) => item.kind === 'tool_group').map((item) => item.tools.map((n) => n.id))).toEqual([
      [turnOneFirst.id],
      [completed.id],
      [failed.id],
    ]);
    expect(turnTwo.filter((item) => item.kind === 'tool_group')).toHaveLength(1);
  });
});
