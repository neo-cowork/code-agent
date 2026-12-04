import { describe, expect, it } from 'vitest';
import { withToolCallOutcome } from '../../../src/host/agent/bashStepOutcome';
import type { TaskProgress } from '../../../src/shared/contract/backgroundTask';
import type { ToolResult } from '../../../src/shared/contract/tool';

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

describe('withToolCallOutcome lastToolStep failure outcome', () => {
  it.each(['Read', 'Write', 'Edit'] as const)('marks failed when a %s result returns success=false for the same callId', (tool) => {
    const progress = progressFor(tool);
    const outcome = withToolCallOutcome(progress, resultFor());
    expect(outcome?.lastToolStep).toMatchObject({ tool, callId: 'call-1', failed: true });
    expect(outcome?.lastToolStep?.notRun).toBeUndefined();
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
