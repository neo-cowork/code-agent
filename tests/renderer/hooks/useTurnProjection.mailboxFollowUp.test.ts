import { describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { hasFoldHiddenMiddle } from '../../../src/renderer/components/features/chat/turnFoldVisibility';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { groupAdjacentToolCalls } from '../../../src/renderer/utils/toolStepGrouping';
import { getTurnFinalTextNode } from '../../../src/renderer/utils/turnRailItems';

const receipts: Message[] = ['dated', 'undated', 'closed'].map((id, index) => ({
  id: `mail-follow-up:${id}:tracking`,
  role: 'assistant',
  source: 'automation',
  content: `Follow-up for ${id}`,
  timestamp: 60000 * (index + 1),
  metadata: { mailboxFollowUp: { id, kind: 'tracking' } },
}));

const reply: Message = {
  id: 'mail-follow-up:closed:reply',
  role: 'assistant',
  source: 'automation',
  content: 'A reply arrived.',
  timestamp: 1320000,
  metadata: { mailboxFollowUp: { id: 'closed', kind: 'reply' } },
};

describe('projectTurns mailbox follow-up receipts', () => {
  it('projects three visible card nodes and the reply line as separate non-foldable entries', () => {
    const messages = [...receipts, reply];
    const { turns, activeTurnIndex } = projectTurns(messages, 'expert', false);
    expect(activeTurnIndex).toBe(-1);
    expect(turns).toHaveLength(4);
    expect(turns.flatMap((turn) => turn.nodes).filter((node) => node.metadata?.mailboxFollowUp?.kind === 'tracking')).toHaveLength(3);
    for (const [index, turn] of turns.entries()) {
      const message = messages[index];
      expect(turn).toMatchObject({
        standalone: true,
        status: 'completed',
        startTime: message.timestamp,
        endTime: message.timestamp,
        nodes: [{ messageId: message.id, type: 'assistant_text', metadata: message.metadata, feedbackEligible: false }],
      });
      expect(turn.nodes).toHaveLength(1);
      expect(hasFoldHiddenMiddle(groupAdjacentToolCalls(turn.nodes), null, getTurnFinalTextNode(turn, false))).toBe(false);
    }
  });

  it.each([false, true])('keeps receipts outside the preceding conversation (isProcessing=%s)', (isProcessing) => {
    const user: Message = { id: 'question', role: 'user', content: 'Summarize the invoices.', timestamp: 1 };
    const assistant: Message = { id: 'answer', role: 'assistant', content: 'Here is the summary.', timestamp: 2 };
    const { turns, activeTurnIndex } = projectTurns([user, assistant, ...receipts, reply], 'expert', isProcessing);
    expect(activeTurnIndex).toBe(isProcessing ? 0 : -1);
    expect(turns[0].nodes).toMatchObject([{ id: user.id, type: 'user' }, { messageId: assistant.id, type: 'assistant_text' }]);
    expect(turns[0]).toEqual(projectTurns([user, assistant], 'expert', isProcessing).turns[0]);
    expect(turns.slice(1).map((turn) => turn.nodes[0]?.messageId)).toEqual([...receipts, reply].map((message) => message.id));
  });
});
