import { expect, it } from 'vitest';
import { ASK_USER_QUESTION_UNANSWERED_PREFIX } from '@shared/contract/askUserQuestion';
import { prettyJson } from '../../../src/renderer/components/features/cron/types';
import { buildSidebarMessageSearchHitMap } from '../../../src/renderer/utils/sidebarMessageSearch';

it('keeps the result structure and original bytes when expanding run details', () => {
  const value = {
    urgency: 'can_wait', prompt: 'Explain urgency: fyi',
    digest: { summary: 'Checked.\nurgency: can_wait\nNo files.', fullSummary: 'urgency: fyi\nReady.' },
    alertReason: 'Review. Urgency: must_today.',
  };
  const original = JSON.stringify(value);
  expect(JSON.parse(prettyJson(value))).toEqual({
    ...value, digest: { summary: 'Checked.\nNo files.', fullSummary: 'Ready.' }, alertReason: 'Review.',
  });
  expect(JSON.stringify(value)).toBe(original);
});

it('cleans scheduled and undelivered tool snippets without moving the hit or rewriting a user', () => {
  const hit = { sessionId: 'run', sessionTitle: '[Schedule] Report', messageId: 'reply', timestamp: 1,
    matchOffset: 20, matchCount: 1, relevance: 1 };
  const show = (role: 'assistant' | 'tool' | 'user', snippet: string) =>
    buildSidebarMessageSearchHitMap([{ ...hit, role, snippet }]).run;
  expect(show('assistant', '...still unconfirmed; ****urgency**: can_wait**.\n<cron_summary>\n**urgency**: fyi\nRead the report...'))
    .toMatchObject({ snippet: '...still unconfirmed. Read the report...', messageId: 'reply', matchOffset: 20 });
  expect(show('tool', ASK_USER_QUESTION_UNANSWERED_PREFIX + ' Q').snippet).toBe('未能向你提问');
  expect(show('user', 'urgency: fyi').snippet).toBe('urgency: fyi');
  expect(show('user', ASK_USER_QUESTION_UNANSWERED_PREFIX).snippet).toBe(ASK_USER_QUESTION_UNANSWERED_PREFIX);
  expect(show('user', '...artifact: <path>。摘要的第一行可以标注紧急程度，格式为 **urgency**: must_today|can_wait|fyi（...').snippet)
    .toBe('定时任务自动运行');
});

it('localizes the highlighted tool prefix and leaves the search target unchanged', () => {
  const item = {
    sessionId: 'ask', messageId: 'q', role: 'tool' as const, timestamp: 1, relevance: 1, matchCount: 1,
    snippet: '[用户未响应 - **CLI 模式**无法交互] [Format] How would you like the summary?',
  };
  expect(buildSidebarMessageSearchHitMap([item], undefined, 'en').ask)
    .toMatchObject({ messageId: 'q', snippet: 'Question could not be delivered' });
});
