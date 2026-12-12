import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { resolveRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';
import type { Message } from '../../../src/shared/contract';

function result(taskId: string, status: 'failed' | 'completed'): Message {
  return { id: randomUUID(), role: 'system', content: '', timestamp: Date.now(), metadata: {
    backgroundTaskResult: { source: 'agent-result', taskId, shortName: 'Budget', status, summary: 'Budget report' },
  } };
}

function relay(taskId: string, source: 'background-wake' | 'delegated-task'): Message {
  return { id: randomUUID(), role: 'user', content: 'Report', isMeta: true, timestamp: Date.now(),
    metadata: { relayedInput: { source, taskId } } };
}

const reply: Message = { id: randomUUID(), role: 'assistant', content: 'Report received.', timestamp: Date.now() };
const start = [result('original', 'failed'), relay('original', 'background-wake')];

it('reads the matching failure before the wake even without a marker', () => {
  expect(resolveRunTerminalConclusion([...start, reply])).toMatchObject({ status: 'error', code: 'outcome_not_done' });
});

it('allows a successful new delegation in the reporting turn', () => {
  expect(resolveRunTerminalConclusion([
    ...start, relay('retry', 'delegated-task'), result('retry', 'completed'), reply,
  ], { ignoreDelegatedTaskTurns: true })).toEqual({ status: 'completed' });
});

it('does not count a sibling success as a retry or taint another wake', () => {
  expect(resolveRunTerminalConclusion([...start, result('other', 'completed'), reply]).status).toBe('error');
  expect(resolveRunTerminalConclusion([...start, relay('other', 'background-wake'), reply]).status).toBe('completed');
});

it('matches the accepted task receipt when delegated messages are hidden', () => {
  const receipt: Message = {
    id: randomUUID(), role: 'tool', content: '', timestamp: Date.now(),
    toolResults: [{ toolCallId: 'delegate', success: true, output: '', metadata: {
      sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'retry' }] },
    } }],
  };
  expect(resolveRunTerminalConclusion([...start, receipt, result('retry', 'completed'), reply]).status).toBe('completed');
  expect(resolveRunTerminalConclusion([...start, receipt, result('other', 'completed'), reply]).status).toBe('error');
});
