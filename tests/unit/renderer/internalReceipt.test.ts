import { expect, it } from 'vitest';
import { deliveryExperienceEn, deliveryExperienceZh } from '../../../src/renderer/i18n/deliveryExperience';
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

it('covers Chinese host echoes including a standalone refusal, without rewriting other turns', () => {
  const refusal = '当前运行环境没有可投递的交互界面，用户问题已按无头规则安全拒绝。';
  const echo = ASK_USER_QUESTION_UNANSWERED_PREFIX + '\n' + refusal;
  const turn: TraceTurn = {
    turnNumber: 1, turnId: 'turn', startTime: 1, status: 'completed',
    nodes: [
      { id: 'prompt', timestamp: 1, type: 'user', content: echo },
      { id: 'q', timestamp: 2, type: 'tool_call', content: '', toolCall: {
        id: 'q', name: 'AskUserQuestion', args: {}, success: true, result: ASK_USER_QUESTION_UNANSWERED_PREFIX,
      } },
      { id: 'a', timestamp: 3, type: 'assistant_text', content: '', thinking: echo },
      { id: 'b', timestamp: 4, type: 'assistant_text', content: '', thinking: refusal },
      { id: 'c', timestamp: 5, type: 'assistant_text', content: '', thinking: 'Compare CLI mode options.' },
    ],
  };
  const label = 'Question could not be delivered';
  const before = JSON.stringify(turn);
  expect(getTurnThinkingSegments(turn, label).map(s => s.text)).toEqual([label, label, 'Compare CLI mode options.']);
  expect(JSON.stringify(turn)).toBe(before);
  expect(getTurnThinkingSegments({ ...turn, nodes: turn.nodes.slice(2) }, label)[0].text).toBe(echo);
});

it('preserves unrelated refusals alongside an undelivered question in the same reasoning segment', () => {
  const otherReasons = [
    '当前运行环境没有可投递的交互界面，确认操作已按无头规则安全拒绝。',
    '当前运行环境没有可投递的交互界面，MCP 输入请求已按无头规则安全拒绝。',
    '当前运行环境没有可投递的交互界面，MCP OAuth 授权已按无头规则安全拒绝。',
    '当前运行环境没有可投递的交互界面，SaaS 连接器 OAuth 授权已按无头规则安全拒绝。',
    '等待用户决定超时，已按无头规则安全拒绝。',
  ].join('\n');
  const turn: TraceTurn = {
    turnNumber: 1, turnId: 'turn', startTime: 1, status: 'completed',
    nodes: [
      { id: 'ask', timestamp: 1, type: 'tool_call', content: '', toolCall: {
        id: 'q', name: 'AskUserQuestion', args: {}, success: true, result: ASK_USER_QUESTION_UNANSWERED_PREFIX,
      } },
      { id: 'after', timestamp: 2, type: 'assistant_text', content: '',
        reasoning: `用户问题已按无头规则安全拒绝。\n${otherReasons}` },
    ],
  };
  for (const label of ['未能向你提问', 'Question could not be delivered']) {
    expect(getTurnThinkingSegments(turn, label).map(s => s.text)).toEqual([`${label}\n${otherReasons}`]);
  }
});

it.each([
  [deliveryExperienceZh, '未能向你提问', '等待你的决定超时，已拒绝请求。'],
  [deliveryExperienceEn, 'Question could not be delivered', 'The request was denied because the response timed out.'],
] as const)('distinguishes a decision timeout from a missed question (#%#)', (locale, question, timeout) => {
  const turn: TraceTurn = {
    turnNumber: 1, turnId: 'turn', startTime: 1, status: 'completed',
    nodes: [
      { id: 'ask', timestamp: 1, type: 'tool_call', content: '', toolCall: {
        id: 'q', name: 'AskUserQuestion', args: {}, success: true, result: ASK_USER_QUESTION_UNANSWERED_PREFIX,
      } },
      { id: 'after', timestamp: 2, type: 'assistant_text', content: '',
        reasoning: '用户问题已按无头规则安全拒绝。\n等待用户决定超时，已按无头规则安全拒绝。' },
    ],
  };
  const copy = locale.deliveryExperience;
  const [segment] = getTurnThinkingSegments(turn, copy.questionUnavailable, copy.decisionTimeout);
  expect(segment.text).toBe(`${question}\n${timeout}`);
  expect(segment.text).not.toMatch(/CLI 模式|无头规则/);
});

it.each([
  [deliveryExperienceZh, [
    '无法向你请求确认，已拒绝此操作。',
    '无法联系你，已拒绝工具的输入请求。',
    '无法联系你，已拒绝工具的授权请求。',
    '无法联系你，已拒绝连接器的授权请求。',
  ]],
  [deliveryExperienceEn, [
    'The action was denied because confirmation could not be requested.',
    'The tool’s input request was denied because you could not be reached.',
    'The tool’s authorization request was denied because you could not be reached.',
    'The connector’s authorization request was denied because you could not be reached.',
  ]],
] as const)('keeps each denied action distinct in expanded reasoning (#%#)', (locale, expected) => {
  const copy = locale.deliveryExperience;
  const reasoning = [
    '当前运行环境没有可投递的交互界面，用户问题已按无头规则安全拒绝。',
    '当前运行环境没有可投递的交互界面，确认操作已按无头规则安全拒绝。',
    'MCP 输入请求已按无头规则安全拒绝。',
    '当前运行环境没有可投递的交互界面，MCP OAuth 授权已按无头规则安全拒绝。',
    'SaaS 连接器 OAuth 授权已按无头规则安全拒绝。',
    '等待用户决定超时，已按无头规则安全拒绝。',
    'Other request denied.',
  ].join('\n');
  const turn: TraceTurn = {
    turnNumber: 1, turnId: 'turn', startTime: 1, status: 'completed',
    nodes: [
      { id: 'ask', timestamp: 1, type: 'tool_call', content: '', toolCall: {
        id: 'q', name: 'AskUserQuestion', args: {}, success: true, result: ASK_USER_QUESTION_UNANSWERED_PREFIX,
      } },
      { id: 'after', timestamp: 2, type: 'assistant_text', content: '', reasoning },
    ],
  };
  const [segment] = getTurnThinkingSegments(turn, copy.questionUnavailable, copy.decisionTimeout, copy.deniedRequests);
  expect(segment.text.split('\n')).toEqual([
    copy.questionUnavailable, ...expected, copy.decisionTimeout, 'Other request denied.',
  ]);
  expect(segment.text).not.toMatch(/CLI 模式|无头规则/);
  expect(turn.nodes[1].reasoning).toBe(reasoning);
});
