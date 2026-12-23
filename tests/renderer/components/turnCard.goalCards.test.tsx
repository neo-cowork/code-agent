// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostReasonCode, type Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

const messageActions = vi.hoisted(() => ({
  createForkFromReply: vi.fn(),
  sendPrompt: vi.fn(),
  regenerateMessage: vi.fn(() => true),
}));
vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  // 与真实 Zustand store 同一个接口形状：既能当 selector hook 用，也能 getState()。
  useMessageActionStore: Object.assign(
    (selector: (state: typeof messageActions) => unknown) => selector(messageActions),
    { getState: () => messageActions },
  ),
}));

/**
 * N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标开始卡画在开启话上方（独立一条），回执画在那一轮
 * 结论的上方。行的先后有两种来源——冷库按时间戳读、会话缓存按写入先后给——画出来相同；
 * 目标那一轮折叠或展开，回执与结论的先后也不变。
 */

const GOAL = '把项目周报.md整理成三条要点，写进 weekly-summary.md';

const startCard: Message = {
  id: 'goal-start:u-goal', role: 'system', content: '', timestamp: 1_999,
  metadata: { goalNotice: { kind: 'start', goal: GOAL } },
};
const request: Message = { id: 'u-goal', role: 'user', content: `/goal ${GOAL}`, timestamp: 2_000 };
const steps: Message[] = ['读取', '整理', '写入'].map((label, index) => ({
  id: `a-step-${index}`, role: 'assistant', content: '', timestamp: 2_100 + index * 100,
  toolCalls: [{ id: `tc-${index}`, name: index === 2 ? 'Write' : 'Read', arguments: { file_path: 'weekly-summary.md' } }],
  toolResults: [{ toolCallId: `tc-${index}`, success: true, output: `${label}完成` }],
}));
const finalText: Message = { id: 'a-final', role: 'assistant', content: '三条要点已写进 weekly-summary.md。', timestamp: 2_600 };
const receipt: Message = {
  id: 'goal-end:u-goal', role: 'system', content: '', timestamp: 2_601,
  metadata: { goalNotice: { kind: 'met', goal: GOAL, turns: 2, tokensUsed: 1_234, durationMs: 600 } },
};

const coldDatabaseOrder = [startCard, request, ...steps, finalText, receipt];
const sessionCacheOrder = [request, startCard, ...steps, finalText, receipt];

function draw(messages: Message[], isLastTurn: boolean) {
  const { turns } = projectTurns(messages, 'session-goal', false);
  const view = render(
    <>
      {turns.map((turn) => (
        <TurnCard key={turn.turnId} turn={turn} sessionId="session-goal" isLastTurn={isLastTurn} />
      ))}
    </>,
  );
  const position = (id: string) => [...view.baseElement.querySelectorAll('[data-trace-node-id]')]
    .findIndex((element) => element.getAttribute('data-trace-node-id') === id);
  const foldToggle = view.baseElement.querySelector(
    'button[title="展开本轮"], button[title="折叠本轮"], button[title="Expand this turn"], button[title="Collapse this turn"]',
  );
  return { view, position, foldToggle, turns };
}

describe('TurnCard 目标卡片的落位', () => {
  afterEach(cleanup);

  it.each([
    ['冷库按时间戳读', coldDatabaseOrder],
    ['会话缓存按写入先后给', sessionCacheOrder],
  ] as const)('开始卡在开启话上方，回执在结论上方（%s）', (_label, messages) => {
    const { position, foldToggle } = draw(messages, true);
    const drawn = ['goal-start:u-goal', 'u-goal', 'goal-end:u-goal', 'a-final-text'].map(position);

    expect(drawn.every((at) => at >= 0)).toBe(true);
    expect(drawn).toEqual([...drawn].sort((left, right) => left - right));
    // 开始卡自己是一条：没有用户气泡，也没有「用时」折叠开关。
    expect(foldToggle).toBeNull();
  });

  it('目标那一轮折起来时回执随步骤一起收在「用时」里（与直播时一致），展开后回执在结论上方', () => {
    const folded = draw(coldDatabaseOrder, false);
    expect(folded.foldToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(folded.position('goal-end:u-goal')).toBe(-1);
    expect(folded.position('a-final-text')).toBeGreaterThan(folded.position('u-goal'));
    // 开始卡是独立一条，不随目标那一轮折叠。
    expect(folded.position('goal-start:u-goal')).toBe(0);

    fireEvent.click(folded.foldToggle!);

    expect(folded.foldToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(folded.position('goal-end:u-goal')).toBeGreaterThan(folded.position('u-goal'));
    expect(folded.position('goal-end:u-goal')).toBeLessThan(folded.position('a-final-text'));
  });

  it('两张卡画的是落库卡片里的内容，不是空的 System 段', () => {
    const { view } = draw(coldDatabaseOrder, true);
    const text = view.baseElement.textContent ?? '';
    expect(text.split(GOAL).length - 1).toBeGreaterThanOrEqual(2);
    expect(text).not.toMatch(/\bsystem\b/i);
  });

  it('中止回执上的「重试」把回执行 id 交给消息动作 store 的 regenerateMessage', () => {
    const aborted: Message = {
      id: 'goal-end:u-goal', role: 'system', content: '', timestamp: 2_601,
      metadata: { goalNotice: { kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit } },
    };
    const { view } = draw([startCard, request, finalText, aborted], true);
    const retry = [...view.baseElement.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('重试'));

    expect(retry).toBeTruthy();
    fireEvent.click(retry!);
    expect(messageActions.regenerateMessage).toHaveBeenCalledWith('goal-end:u-goal');
  });
});
