import { describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

describe('mailbox receipts on session reload', () => {
  it.each(['stopped', 'expired'] as const)('replaces only the %s wait', (kind) => {
    const messages: Message[] = [
      { id: 'one-waiting', role: 'assistant', timestamp: 1, isMeta: true, content: 'Waiting', metadata: { mailboxWait: { id: 'one', kind: 'waiting' } } },
      { id: 'two-waiting', role: 'assistant', timestamp: 2, isMeta: true, content: 'Waiting', metadata: { mailboxWait: { id: 'two', kind: 'waiting' } } },
      { id: 'one-ended', role: 'assistant', timestamp: 3, isMeta: true, content: 'Ended', metadata: { mailboxWait: { id: 'one', kind } } },
    ];
    const { turns } = projectTurns(messages, 'inquiry', false);
    expect(turns.flatMap(turn => turn.nodes.map(node => node.metadata?.mailboxWait))).toEqual([
      { id: 'two', kind: 'waiting' }, { id: 'one', kind },
    ]);
  });
});
