import { describe, expect, it } from 'vitest';
import {
  markSubagentToolOutcome,
  noteSubagentToolCall,
  toolRanFailedCallIds,
  toolStepOutcome,
  withSuccessfulToolCall,
  withToolCallOutcome,
  type SubagentToolSteps,
} from '../../../src/host/agent/bashStepOutcome';
import type { BashStep, TaskProgress } from '../../../src/shared/contract/backgroundTask';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { ToolResult } from '../../../src/shared/contract/tool';
import { TaskProgressSchema } from '../../../src/shared/ipc/schemas/backgroundTask';

function progressFor(tool: string, callId = 'call-1'): TaskProgress {
  return {
    lastToolStep: {
      tool,
      target: '/workspace/weekly-figures-missing.txt',
      callId,
      at: 1,
    },
  };
}

function resultFor(overrides: Partial<ToolResult> = {}): ToolResult {
  return {
    toolCallId: 'call-1',
    success: false,
    ...overrides,
  };
}

/** toolExecutor 用户拒绝那条路的真实形状（toolExecutor.ts policy-deny 出口）：success=false + 权限层结构化字段。 */
function deniedResult(overrides: Partial<ToolResult> = {}): ToolResult {
  return resultFor({
    error: 'Permission denied by user.',
    metadata: {
      code: HostReasonCode.PermissionDeniedByUser,
      failureCode: AgentFailureCode.PermissionDenied,
      hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'Permission denied by user.' },
    },
    ...overrides,
  });
}

/** 工具真的跑了但没成（toolExecutor 的 catch 出口：success=false + executionStarted）。 */
function ranAndFailedResult(overrides: Partial<ToolResult> = {}): ToolResult {
  return resultFor({
    error: 'File does not exist: /workspace/missing-q4-ledger.csv',
    metadata: { executionStarted: true },
    ...overrides,
  });
}

describe('withToolCallOutcome lastToolStep failure outcome', () => {
  it.each(['Read', 'Write', 'Edit'] as const)('marks failed when a %s result returns success=false for the same callId', (tool) => {
    const progress = progressFor(tool);
    const outcome = withToolCallOutcome(progress, resultFor());
    expect(outcome?.lastToolStep).toMatchObject({ tool, callId: 'call-1', failed: true });
    expect(outcome?.lastToolStep?.notRun).toBeUndefined();
  });

  it.each(['Write', 'Edit', 'Append', 'ExcelAutomate'])('marks a declined %s without adding Bash history', (tool) => {
    const outcome = withToolCallOutcome(progressFor(tool), deniedResult());
    expect(outcome?.lastToolStep).toEqual({ ...progressFor(tool).lastToolStep, notRun: true });
    expect(outcome?.bashSteps).toBeUndefined();
  });

  it('leaves failed unset when the same callId succeeds', () => {
    const outcome = withToolCallOutcome(progressFor('Read'), resultFor({ success: true }));
    expect(outcome?.lastToolStep?.failed).toBeUndefined();
  });

  it('keeps a never-ran Bash call as notRun, not failed', () => {
    const outcome = withToolCallOutcome(progressFor('Bash'), resultFor({
      metadata: { skipped: true, executed: false },
    }));
    expect(outcome?.lastToolStep).toMatchObject({ notRun: true });
    expect(outcome?.lastToolStep?.failed).toBeUndefined();
  });

  it('leaves the step unchanged when the result callId does not match', () => {
    const progress = progressFor('Read', 'call-current');
    expect(withToolCallOutcome(progress, resultFor({ toolCallId: 'call-other' }))).toBe(progress);
  });
});

describe('toolStepOutcome classification', () => {
  it.each(['Read', 'Write', 'Edit', 'Bash'] as const)('%s: success → completed, ran and failed → failed', () => {
    expect(toolStepOutcome(resultFor({ success: true }))).toBe('completed');
    expect(toolStepOutcome(ranAndFailedResult())).toBe('failed');
  });

  it.each(['Read', 'Write', 'Edit', 'Bash'] as const)('%s denied by the user → notRun, never failed', () => {
    expect(toolStepOutcome(deniedResult())).toBe('notRun');
  });

  it('host-sealed and skip-after-denial shapes are notRun; a handed-off call did start', () => {
    expect(toolStepOutcome(resultFor({ metadata: { skipped: true, executed: false } }))).toBe('notRun');
    expect(toolStepOutcome(resultFor({
      metadata: { hostReason: { code: HostReasonCode.PermissionSkippedAfterUserDenial } },
    }))).toBe('notRun');
    // 交给后台任务的那次调用已经启动，不算「从未执行」
    expect(toolStepOutcome(resultFor({ metadata: { skipped: true, code: 'HANDED_OFF_TO_BACKGROUND' } }))).toBe('failed');
  });
});

function bashProgress(...steps: Array<{ callId: string; command: string }>): TaskProgress {
  const last = steps[steps.length - 1];
  return {
    ...(last ? { lastToolStep: { tool: 'Bash', target: last.command, callId: last.callId, at: 2 } } : {}),
    bashSteps: steps.map((step): BashStep => ({ command: step.command, description: 'Check the quarterly ledger', callId: step.callId })),
  };
}

describe('withToolCallOutcome bashSteps outcome', () => {
  const failedC1 = () => ranAndFailedResult({ toolCallId: 'c1' });
  const deniedC1 = () => deniedResult({ toolCallId: 'c1' });

  it('marks the Bash step of a call that ran and failed as failed', () => {
    const outcome = withToolCallOutcome(bashProgress({ callId: 'c1', command: 'wc -l ledger.csv' }), failedC1());
    expect(outcome?.bashSteps).toEqual([
      { command: 'wc -l ledger.csv', description: 'Check the quarterly ledger', callId: 'c1', failed: true },
    ]);
    expect(outcome?.lastToolStep).toMatchObject({ callId: 'c1', failed: true });
  });

  it('keeps a denied Bash step as notRun without failed', () => {
    const outcome = withToolCallOutcome(bashProgress({ callId: 'c1', command: 'rm -rf build' }), deniedC1());
    expect(outcome?.bashSteps).toEqual([
      { command: 'rm -rf build', description: 'Check the quarterly ledger', callId: 'c1', notRun: true },
    ]);
  });

  it('only marks the step with the same callId (identical command text is not identity)', () => {
    const progress = bashProgress({ callId: 'c1', command: 'ls' }, { callId: 'c2', command: 'ls' });
    const outcome = withToolCallOutcome(progress, deniedResult({ toolCallId: 'c2' }));
    expect(outcome?.bashSteps?.map((step) => [step.callId, step.notRun ?? false, step.failed ?? false]))
      .toEqual([['c1', false, false], ['c2', true, false]]);
  });

  it('marks succeeded only for a successful Bash call with the same callId, never matching by command text', () => {
    const progress = bashProgress({ callId: 'c1', command: 'ls' }, { callId: 'c2', command: 'ls' });
    expect(withToolCallOutcome(progress, ranAndFailedResult({ toolCallId: 'other' }))).toBe(progress);
    const outcome = withToolCallOutcome(progress, { toolCallId: 'c2', success: true, output: 'ok' });
    expect(outcome?.bashSteps).toEqual([
      { command: 'ls', description: 'Check the quarterly ledger', callId: 'c1' },
      { command: 'ls', description: 'Check the quarterly ledger', callId: 'c2', succeeded: true },
    ]);
    expect(outcome?.lastToolStep).toMatchObject({ callId: 'c2', succeeded: true });
    expect(outcome?.lastToolStep?.notRun).toBeUndefined();
    expect(outcome?.lastToolStep?.failed).toBeUndefined();
  });

  it('failed and succeeded survive the IPC schema the renderer reads tasks through', () => {
    const failedOutcome = withToolCallOutcome(bashProgress({ callId: 'c1', command: 'wc -l ledger.csv' }), failedC1());
    expect(TaskProgressSchema.parse(failedOutcome).bashSteps).toEqual([
      { command: 'wc -l ledger.csv', description: 'Check the quarterly ledger', callId: 'c1', failed: true },
    ]);
    const okOutcome = withToolCallOutcome(
      bashProgress({ callId: 'c1', command: 'python3 -c "print(23+56)"' }),
      { toolCallId: 'c1', success: true, output: '79' },
    );
    const parsed = TaskProgressSchema.parse(okOutcome);
    expect(parsed.lastToolStep).toMatchObject({ callId: 'c1', succeeded: true });
    expect(parsed.bashSteps).toEqual([
      { command: 'python3 -c "print(23+56)"', description: 'Check the quarterly ledger', callId: 'c1', succeeded: true },
    ]);
  });
});

describe('withSuccessfulToolCall (the success branch of SessionCommandCenter.applyToolCallEnd)', () => {
  const failure = { tool: 'Bash', code: 'MUSIC_SERVICE_UNAVAILABLE', at: 3 };
  const ok = (toolCallId: string): ToolResult => ({ toolCallId, success: true, output: '79' });

  it('marks the Bash call succeeded and clears the failure recorded for the same tool, in one object', () => {
    const progress = {
      ...bashProgress({ callId: 'c1', command: 'python3 -c "print(23+56)"' }),
      lastToolFailure: failure,
      failedToolCalls: 1,
    };
    const outcome = withSuccessfulToolCall(progress, ok('c1'), 'Bash');
    expect(outcome).not.toBe(progress);
    expect(progress.lastToolFailure).toEqual(failure);
    expect(outcome?.lastToolFailure).toBeUndefined();
    expect(outcome?.failedToolCalls).toBe(1);
    const parsed = TaskProgressSchema.parse(outcome);
    expect(parsed.lastToolStep).toMatchObject({ callId: 'c1', succeeded: true });
    expect(parsed.bashSteps?.[0]).toMatchObject({ callId: 'c1', succeeded: true });
  });

  it('keeps the failure of another tool', () => {
    const progress = { ...bashProgress({ callId: 'c1', command: 'ls' }), lastToolFailure: failure };
    const outcome = withSuccessfulToolCall(progress, ok('c1'), 'Read');
    expect(outcome?.lastToolFailure).toEqual(failure);
    expect(outcome?.lastToolStep).toMatchObject({ callId: 'c1', succeeded: true });
  });

  it('returns the same object when there is nothing to mark or clear', () => {
    const progress = bashProgress({ callId: 'c1', command: 'ls' });
    expect(withSuccessfulToolCall(progress, ok('other'), 'Bash')).toBe(progress);
    expect(withSuccessfulToolCall(progress, ok('other'), undefined)).toBe(progress);
  });

  it('writes no empty progress when the task has none and the tool name is unknown', () => {
    expect(withSuccessfulToolCall(undefined, ok('c1'), undefined)).toBeUndefined();
  });
});

describe('subagent executor step ledger', () => {
  const empty = (): SubagentToolSteps => ({ bashSteps: [], toolSteps: [] });

  it('registers every call with its callId and a Bash step for Bash calls only', () => {
    let steps = empty();
    steps = noteSubagentToolCall(steps, { id: 'r1', name: 'Read', arguments: { file_path: '/w/missing-q4-ledger.csv' } });
    steps = noteSubagentToolCall(steps, { id: 'b1', name: 'Bash', arguments: { command: 'wc -l missing-q4-ledger.csv', description: 'Count the ledger rows' } });
    expect(steps.toolSteps).toEqual([{ tool: 'Read', callId: 'r1' }, { tool: 'Bash', callId: 'b1' }]);
    expect(steps.bashSteps).toEqual([{ command: 'wc -l missing-q4-ledger.csv', description: 'Count the ledger rows', callId: 'b1' }]);
  });

  it.each([
    ['Read', 'ran-and-failed', 'failed'],
    ['Write', 'ran-and-failed', 'failed'],
    ['Edit', 'ran-and-failed', 'failed'],
    ['Read', 'denied', 'notRun'],
    ['Write', 'denied', 'notRun'],
    ['Edit', 'denied', 'notRun'],
    ['Bash', 'denied', 'notRun'],
    ['Bash', 'ran-and-failed', 'failed'],
    ['Bash', 'threw', 'failed'],
    ['Read', 'succeeded', 'completed'],
    ['Bash', 'succeeded', 'completed'],
  ] as const)('%s %s → toolSteps status %s', (tool, shape, expected) => {
    const id = 'call-1';
    const started = noteSubagentToolCall(empty(), { id, name: tool, arguments: { command: 'ls', description: 'List the folder' } });
    const outcome = shape === 'threw' ? 'failed' : toolStepOutcome(
      shape === 'denied' ? deniedResult() : shape === 'succeeded' ? { toolCallId: id, success: true } : ranAndFailedResult(),
    );
    const marked = markSubagentToolOutcome(started, id, outcome);
    expect(marked.toolSteps).toEqual([{ tool, callId: id, status: expected }]);
    // 只有 Bash 调用有步骤；未执行优先于失败
    const bashFlag = expected === 'notRun' ? [true, false] : expected === 'failed' ? [false, true] : [false, false];
    expect(marked.bashSteps.map((step) => [step.notRun ?? false, step.failed ?? false]))
      .toEqual(tool === 'Bash' ? [bashFlag] : []);
  });

  it('leaves the ledger untouched when the callId was never registered', () => {
    const started = noteSubagentToolCall(empty(), { id: 'c1', name: 'Bash', arguments: { command: 'ls' } });
    expect(markSubagentToolOutcome(started, 'unknown', 'failed')).toBe(started);
  });
});

describe('toolRanFailedCallIds', () => {
  it('collects snapshot steps marked failed and structured results that ran, excluding never-ran and successful calls', () => {
    const snapshotSteps: BashStep[] = [
      { command: 'a', callId: 's-failed', failed: true },
      { command: 'b', callId: 's-never-ran', notRun: true },
      { command: 'c', callId: 's-plain' },
    ];
    const messages = [
      { toolResults: [{ toolCallId: 'r-failed', success: false, error: 'boom' }] },
      { toolResults: [deniedResult({ toolCallId: 'r-denied' })] },
      { toolResults: [{ toolCallId: 'r-ok', success: true }] },
    ];
    expect([...toolRanFailedCallIds(messages, snapshotSteps)].sort()).toEqual(['r-failed', 's-failed']);
  });
});
