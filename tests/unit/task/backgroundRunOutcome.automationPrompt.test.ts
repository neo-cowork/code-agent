import { describe, expect, it } from 'vitest';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { getSystemPromptHint } from '../../../src/shared/i18n/sessionTaskSlot';
import type { Message } from '../../../src/shared/contract';

function makeProcessFailureMessage(automationPromptLikely?: boolean): Message {
  return {
    id: 'msg-tool-1',
    role: 'tool',
    content: '',
    timestamp: 1000,
    toolResults: [
      {
        toolCallId: 'call-proc-1',
        success: true,
        output: '=== Task t1 ===\nStatus: failed\nExit code: 1\n',
        metadata: {
          action: 'output',
          taskId: 't1',
          status: 'failed',
          ...(automationPromptLikely ? { automationPromptLikely: true } : {}),
        },
      },
    ],
  };
}

describe('resolveBackgroundRunTerminal automation prompt parent reason', () => {
  it('prepends the dismiss instruction in zh and en when a failed child shell has trusted automationPromptLikely', () => {
    for (const locale of ['zh', 'en'] as const) {
      const terminal = resolveBackgroundRunTerminal({
        messages: [makeProcessFailureMessage(true)],
        finalText: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"Notes did not respond"}\nCould not count notes.',
        artifactCount: 0,
        workingDirectory: '/tmp/ws',
        locale,
      });

      expect(terminal.type).toBe('task_error');
      if (terminal.type === 'task_error') {
        expect(terminal.data.error.startsWith(getSystemPromptHint(locale))).toBe(true);
      }
    }
  });

  it('does not add the dismiss instruction for ordinary failures or freeform model wording without trusted metadata', () => {
    const terminal = resolveBackgroundRunTerminal({
      messages: [makeProcessFailureMessage(false)],
      finalText: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"Maybe a system permission prompt timed out (-1712)"}\nFolder missing.',
      artifactCount: 0,
      workingDirectory: '/tmp/ws',
      locale: 'zh',
    });

    expect(terminal.type).toBe('task_error');
    if (terminal.type === 'task_error') {
      expect(terminal.data.error).not.toContain(getSystemPromptHint('zh'));
      expect(terminal.data.error).not.toContain(getSystemPromptHint('en'));
    }
  });

  it('does not inherit an earlier automation timeout after later successful work completes', () => {
    const laterCompleted: Message = {
      id: 'msg-tool-2',
      role: 'tool',
      content: '',
      timestamp: 2000,
      toolResults: [
        {
          toolCallId: 'call-proc-2',
          success: true,
          output: '=== Task t2 ===\nStatus: completed\nExit code: 0\n',
          metadata: {
            action: 'output',
            taskId: 't2',
            status: 'completed',
          },
        },
      ],
    };

    const terminal = resolveBackgroundRunTerminal({
      messages: [makeProcessFailureMessage(true), laterCompleted],
      finalText: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"Later step failed"}\nLater step failed.',
      artifactCount: 0,
      workingDirectory: '/tmp/ws',
      locale: 'en',
    });

    expect(terminal.type).toBe('task_error');
    if (terminal.type === 'task_error') {
      expect(terminal.data.error).not.toContain(getSystemPromptHint('en'));
    }
  });
});
