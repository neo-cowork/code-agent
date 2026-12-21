import { expect, it } from 'vitest';
import type { TraceTurn } from '@shared/contract/trace';
import { ASK_USER_QUESTION_UNANSWERED_PREFIX } from '@shared/contract/askUserQuestion';
import { getTurnThinkingSegments } from '../../../src/renderer/components/features/chat/ThinkingDigestBanner';
import { cronRunResultView } from '../../../src/renderer/components/features/cron/cronRunResultView';

it('localizes reasoning after an undelivered question only', () => {
  const reasoning = "No reply (CLI mode cannot interact). No answer (CLI mode, can't interact).";
  const turn: TraceTurn = {
    turnNumber: 1, turnId: 'turn', startTime: 1, status: 'completed',
    nodes: [
      { id: 'before', timestamp: 1, type: 'assistant_text', content: '', reasoning },
      { id: 'ask', timestamp: 2, type: 'tool_call', content: '', toolCall: {
        id: 'q', name: 'AskUserQuestion', args: {}, success: true, result: ASK_USER_QUESTION_UNANSWERED_PREFIX,
      } },
      { id: 'after', timestamp: 3, type: 'assistant_text', content: '', reasoning },
    ],
  };
  expect(getTurnThinkingSegments(turn, '未能向你提问').map(segment => segment.text)).toEqual([
    reasoning, 'No reply (未能向你提问). No answer (未能向你提问).',
  ]);
  expect(turn.nodes[2].reasoning).toBe(reasoning);
});

it('keeps the declared chip while hiding inline tiers in automation results and alerts', () => {
  const result = {
    agentType: 'default', prompt: 'Report', sessionId: 'run',
    digest: { fullSummary: 'urgency: can_wait\nReady; **urgency: can_wait**.' },
    alertReason: 'Review. Urgency: must_today.',
  };
  expect(cronRunResultView(result)).toMatchObject({ urgency: 'can_wait', summaryText: 'Ready.', alertReason: 'Review.' });
  expect(result.alertReason).toBe('Review. Urgency: must_today.');
});
