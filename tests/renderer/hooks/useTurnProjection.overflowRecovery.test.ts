import { describe, expect, it } from 'vitest';
import type { ContextCompressionSignalData, Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import {
  buildContextCompressionSignalMessage,
  parseContextCompressionSignal,
} from '../../../src/renderer/components/features/chat/contextCompressionSignal';

const user = (id: string, timestamp: number): Message => ({ id, role: 'user', content: 'Summarize this meeting', timestamp });
const strip = (code: ContextCompressionSignalData['code'], timestamp: number): Message => buildContextCompressionSignalMessage({
  signalId: `signal-${timestamp}`, code, surface: 'conversation', retryable: true, timestamp,
  kind: code === 'overflow-recovery-started' ? 'overflow-recovery' : 'failure',
});
const failed = (timestamp: number): Message => ({
  id: `failed-${timestamp}`, role: 'assistant', content: '', timestamp,
  metadata: { agentError: { category: 'context_length', rawMessage: 'too long', timestamp, retainedRounds: 1 } },
});

/** Codes of the compression strips and the error cards, in the order the conversation shows them. */
function shown(messages: Message[], running = false): string[] {
  return projectTurns(messages, 'session-1', running).turns.flatMap((turn) => turn.nodes).flatMap((node) => {
    if (node.metadata?.agentError) return ['error-card'];
    const signal = node.subtype === 'context_compression_signal' ? parseContextCompressionSignal(node.content) : null;
    return signal ? [signal.code] : [];
  });
}

describe('the strip that says Neo is cleaning up before it continues', () => {
  it('is shown while the retries run', () => {
    expect(shown([user('ask', 1), strip('overflow-recovery-started', 2)], true)).toEqual(['overflow-recovery-started']);
  });

  it('is gone once the same turn ended with the error card', () => {
    expect(shown([user('ask', 1), strip('overflow-recovery-started', 2), failed(3)])).toEqual(['error-card']);
  });

  it('stays when the turn recovered, and other strips stay beside an error card', () => {
    const reply: Message = { id: 'reply', role: 'assistant', content: 'Here is the summary.', timestamp: 3 };
    expect(shown([
      user('first', 1), strip('overflow-recovery-started', 2), reply,
      user('second', 4), strip('summary-validation-failed', 5), failed(6),
    ])).toEqual(['overflow-recovery-started', 'summary-validation-failed', 'error-card']);
  });

  it('is shown again when a retry after the failure overflows', () => {
    expect(shown([
      user('ask', 1), strip('overflow-recovery-started', 2), failed(3), strip('overflow-recovery-started', 4),
    ], true)).toEqual(['error-card', 'overflow-recovery-started']);
  });
});
