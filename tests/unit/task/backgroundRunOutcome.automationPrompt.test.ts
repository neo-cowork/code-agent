import { describe, expect, it } from 'vitest';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { getSystemPromptHint } from '../../../src/shared/i18n/sessionTaskSlot';
import type { Message, ToolResult } from '../../../src/shared/contract';

function toolExchange(name: string, metadata: ToolResult['metadata'], success = true): Message[] {
  const callId = [name, metadata?.taskId, metadata?.status].join(':');
  return [
    { id: `assistant:${callId}`, role: 'assistant', content: '', timestamp: 1,
      toolCalls: [{ id: callId, name, arguments: {} }] },
    { id: `tool:${callId}`, role: 'tool', content: '', timestamp: 2,
      toolResults: [{ toolCallId: callId, success, output: '', metadata }] },
  ];
}

const launch = (taskId: string) => toolExchange('Bash', { taskId, background: true });
const timeout = toolExchange('Process', { action: 'output', taskId: 'notes', status: 'failed', automationPromptLikely: true });
const ordinaryFailure = toolExchange('task_output', { taskId: 'materials', status: 'failed' });
const completed = (taskId: string) => toolExchange('Process', { action: 'output', taskId, status: 'completed' });

function failedParent(messages: Message[], locale: 'zh' | 'en' = 'en') {
  const terminal = resolveBackgroundRunTerminal({
    messages,
    finalText: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"The script reported -1712 and might have waited for a prompt"}\nThe step did not finish.',
    artifactCount: 0,
    workingDirectory: '/tmp/ws',
    locale,
  });
  expect(terminal.type).toBe('task_error');
  return terminal.type === 'task_error' ? terminal.data.error : '';
}

describe('resolveBackgroundRunTerminal automation prompt parent reason', () => {
  it.each(['zh', 'en'] as const)('prepends the dismiss instruction in %s for the relevant failed child', (locale) => {
    expect(failedParent([...launch('notes'), ...timeout], locale).startsWith(getSystemPromptHint(locale))).toBe(true);
  });

  it('does not add the dismiss instruction for ordinary failures or unrecognized tool metadata', () => {
    const unrecognized = toolExchange('OtherTool', { taskId: 'notes', status: 'failed', automationPromptLikely: true });
    expect(failedParent([...ordinaryFailure, ...unrecognized])).not.toContain(getSystemPromptHint('en'));
  });

  it('ignores terminal status for a command this background run did not launch', () => {
    expect(failedParent([...launch('materials'), ...ordinaryFailure, ...timeout])).not.toContain(getSystemPromptHint('en'));
  });

  it('does not inherit the earlier timeout after an unrelated ordinary child fails', () => {
    expect(failedParent([...launch('notes'), ...timeout, ...launch('materials'), ...ordinaryFailure]))
      .not.toContain(getSystemPromptHint('en'));
  });

  it('keeps the relevant timeout when another child is read as completed', () => {
    expect(failedParent([...launch('notes'), ...launch('materials'), ...timeout, ...completed('materials')]))
      .toContain(getSystemPromptHint('en'));
  });

  it('does not revive the earlier timeout when its output is read after a newer child failure', () => {
    expect(failedParent([...launch('notes'), ...launch('materials'), ...ordinaryFailure, ...timeout]))
      .not.toContain(getSystemPromptHint('en'));
  });

  it('clears the relevant timeout if the same child is observed as completed', () => {
    expect(failedParent([...launch('notes'), ...timeout, ...completed('notes')])).not.toContain(getSystemPromptHint('en'));
  });

  it('keeps the sensitive-step handback receipt and its separate unfinished-work reason', () => {
    const handback = toolExchange('mcp__cua-driver__click', {
      code: 'SENSITIVE_STEP_HANDBACK', outcome: 'done_by_user', executionStarted: false, sensitiveStepKind: 'payment',
    });
    const terminal = resolveBackgroundRunTerminal({
      messages: [...handback, ...launch('notes'), ...timeout],
      finalText: '__NEO_TASK_OUTCOME__{"status":"partial","remainingWork":true,"reason":"Notes were unavailable"}\nPayment done.',
      artifactCount: 0,
      workingDirectory: undefined,
      locale: 'en',
    });
    expect(terminal.type).toBe('task_error');
    if (terminal.type === 'task_error') {
      expect(terminal.data.error).toContain(getSystemPromptHint('en'));
      // The receipt is the host's. The unfinished work is stated by the fixed sentence, not in the helper's words.
      expect(terminal.data.sensitiveStepReport).toBe('You completed the payment yourself. Neo did not click the payment button.');
      expect(terminal.data.error).toContain('The full request is still unfinished.');
      expect(JSON.stringify(terminal)).not.toMatch(/Notes were unavailable|Payment done/);
      expect(terminal.data.rawDetail ?? '').not.toContain(terminal.data.sensitiveStepReport);
    }
  });

  it('does not add the dismiss instruction to later successful parent work', () => {
    expect(resolveBackgroundRunTerminal({
      messages: [...launch('notes'), ...timeout, ...launch('materials'), ...completed('materials')],
      finalText: '__NEO_TASK_OUTCOME__{"status":"done"}\nThe notes report is ready.',
      artifactCount: 0,
      workingDirectory: undefined,
      locale: 'en',
    })).toEqual({ type: 'task_completed', data: { conclusion: 'The notes report is ready.', outcome: { status: 'done' } } });
  });
});
