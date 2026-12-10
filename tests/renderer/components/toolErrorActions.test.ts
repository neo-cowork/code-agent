import { describe, expect, it } from 'vitest';
import { buildToolErrorActions } from '../../../src/renderer/utils/toolExecutionPresentation';
import type { ToolCall } from '../../../src/shared/contract';
import { zh } from '../../../src/renderer/i18n/zh';

function toolCall(over: Partial<ToolCall>): ToolCall {
  return { id: 't1', name: 'Bash', arguments: {}, ...over };
}

describe('buildToolErrorActions', () => {
  it('hides actions for a successful tool result', () => {
    const state = buildToolErrorActions(
      toolCall({ result: { toolCallId: 't1', success: true, output: 'ok' } }),
      'msg-1',
      zh,
    );
    expect(state.show).toBe(false);
    expect(state.canRetry).toBe(false);
  });

  it('shows copy + retry for a failed result with a known messageId', () => {
    const state = buildToolErrorActions(
      toolCall({ result: { toolCallId: 't1', success: false, error: 'boom: ENOENT' } }),
      'msg-1',
      zh,
    );
    expect(state.show).toBe(true);
    expect(state.errorText).toBe('boom: ENOENT');
    expect(state.canRetry).toBe(true);
  });

  it('shows copy but not retry when the messageId is missing', () => {
    const state = buildToolErrorActions(
      toolCall({ result: { toolCallId: 't1', success: false, error: 'boom' } }),
      undefined,
      zh,
    );
    expect(state.show).toBe(true);
    expect(state.canRetry).toBe(false);
  });

  it.each([
    ['superseded before execution', { staleIntent: true, denialSource: 'cancelled', executionStarted: false }, false],
    ['superseded after execution started', { staleIntent: true, executionStarted: true }, true],
    ['superseded with no execution marker', { staleIntent: true }, true],
    ['denied by the user', { denialSource: 'user', executionStarted: false }, true],
    ['denied by the user in a steered batch', { staleIntent: true, denialSource: 'user', executionStarted: false }, true],
    ['cancelled by Stop', { denialSource: 'cancelled', executionStarted: false }, true],
  ] as const)('keeps copy and applies the retry rule for a step %s', (_label, metadata, canRetry) => {
    const state = buildToolErrorActions(
      toolCall({ result: { toolCallId: 't1', success: false, error: 'boom', metadata } }),
      'msg-1',
      zh,
    );
    expect(state).toEqual({ show: true, errorText: 'boom', canRetry });
  });

  it('falls back to string output when error text is absent', () => {
    const state = buildToolErrorActions(
      toolCall({ result: { toolCallId: 't1', success: false, output: 'stderr dump' } }),
      'msg-1',
      zh,
    );
    expect(state.errorText).toBe('stderr dump');
  });

  it('treats a result with no result object as non-failing', () => {
    const state = buildToolErrorActions(toolCall({}), 'msg-1', zh);
    expect(state.show).toBe(false);
  });
});
