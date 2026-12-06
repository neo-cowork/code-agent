// PR#4136 I1：会话内搜索命中按持久化身份（消息 id + 节点 id + offset）认，不按投影位置认。
// projectTurns 给普通轮的 turnId 是位置序号 turn-N，向上加载更早的消息后整轮重编号——这里的投影都由
// projectTurns 从真实消息形状算出，不手写稳定的轮 id。
import { describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import {
  createSearchMatch,
  locateSearchMatch,
  resolveActiveMatchIndex,
  turnSearchMatchFlags,
} from '../../../src/renderer/components/features/chat/searchMatchIdentity';
import type { SearchMatch } from '../../../src/renderer/components/features/chat/ChatSearchBar';

const SESSION = 'session-identity';
const RESULT = 'Line 1: vendor\nLine 8: Supplier code: ZK-4471-QUARTZ';

function readRound(key: string, at: number): Message[] {
  return [
    { id: `u-${key}`, role: 'user', content: `Read vendor notes ${key}`, timestamp: at },
    {
      id: `a-${key}`,
      role: 'assistant',
      content: '',
      timestamp: at + 1,
      toolCalls: [{ id: `call-${key}`, name: 'Read', arguments: {}, result: { toolCallId: `call-${key}`, success: true, output: RESULT } }],
    },
  ];
}

const loadedMessages = [...readRound('a', 1_000), ...readRound('b', 2_000)];
const olderMessages: Message[] = [
  { id: 'u-old-1', role: 'user', content: 'Earlier question 1', timestamp: 100 },
  { id: 'a-old-1', role: 'assistant', content: 'Earlier answer 1', timestamp: 101 },
  { id: 'u-old-2', role: 'user', content: 'Earlier question 2', timestamp: 110 },
  { id: 'a-old-2', role: 'assistant', content: 'Earlier answer 2', timestamp: 111 },
];

function match(messageId: string, nodeId: string, offset: number): SearchMatch {
  return { turnIndex: 0, nodeIndex: 0, messageId, nodeId, offset };
}

describe('searchMatchIdentity — identity survives loading older messages', () => {
  it('locates the same tool node after projectTurns renumbers every turn', () => {
    const before = projectTurns(loadedMessages, SESSION, false);
    const after = projectTurns([...olderMessages, ...loadedMessages], SESSION, false);
    const bTool = before.turns[1].nodes[1];
    const hit = createSearchMatch(bTool, 1, 1, 9, 14);
    expect(hit).toEqual({ turnIndex: 1, nodeIndex: 1, messageId: 'a-b', nodeId: 'a-b-tc-call-b', offset: 9, length: 14 });

    // 轮 id 是位置：B 原来是 turn-2，前插后 turn-2 指的是前插进来的第二轮，B 成了 turn-4
    expect(before.turns[1].turnId).toBe('turn-2');
    expect(after.turns[1].turnId).toBe('turn-2');
    expect(after.turns[1].nodes.map((node) => node.id)).toEqual(['u-old-2', 'a-old-2-text']);
    const located = locateSearchMatch(after.turns, hit);
    expect(located?.turnIndex).toBe(3);
    expect(after.turns[3].turnId).toBe('turn-4');
    expect(located?.node.toolCall?.id).toBe('call-b');
  });

  it('turn flags follow the identity, so a stale scan position never tints or force-opens another turn', () => {
    const after = projectTurns([...olderMessages, ...loadedMessages], SESSION, false);
    const hits = [match('a-a', 'a-a-tc-call-a', 9), match('a-b', 'a-b-tc-call-b', 9)];
    expect(after.turns.map((turn) => turnSearchMatchFlags(turn, hits, 1))).toEqual([
      { hasSearchMatch: false, isActiveMatchTurn: false },
      { hasSearchMatch: false, isActiveMatchTurn: false },
      { hasSearchMatch: true, isActiveMatchTurn: false },
      { hasSearchMatch: true, isActiveMatchTurn: true },
    ]);
    expect(turnSearchMatchFlags(after.turns[3], [], 0)).toEqual({ hasSearchMatch: false, isActiveMatchTurn: false });
  });

  it('projectTurns stamps the persisted message id on user, supplement and compaction nodes', () => {
    const turns = projectTurns([
      { id: 'u-1', role: 'user', content: 'Start', timestamp: 1 },
      {
        id: 'u-2', role: 'user', content: 'Also this', timestamp: 2,
        metadata: { workbench: { runtimeInputMode: 'supplement' } },
      },
      {
        id: 'c-1', role: 'assistant', content: '', timestamp: 3,
        compaction: { type: 'compaction', content: 'Summary so far', timestamp: 3, compactedMessageCount: 4, compactedTokenCount: 100 },
      },
    ], SESSION, false).turns;
    expect(turns[0].nodes.map((node) => [node.id, node.messageId])).toEqual([
      ['u-1', 'u-1'],
      ['u-2', 'u-2'],
      ['c-1-compaction', 'c-1'],
    ]);
  });
});

describe('searchMatchIdentity — resolveActiveMatchIndex', () => {
  const p0 = match('m-p0', 'm-p0-text', 0);
  const p1 = match('m-p1', 'm-p1-text', 0);
  const x = match('m-x', 'm-x-tc-call-x', 9);
  const f1 = match('m-f1', 'm-f1-text', 0);
  const older = match('m-old', 'm-old-text', 0);
  const older2 = match('m-old2', 'm-old2-text', 0);

  it('keeps the exact hit when older hits are prepended ahead of it', () => {
    expect(resolveActiveMatchIndex([older, p0, x, f1], x, { matches: [p0, x, f1], activeIndex: 1 })).toBe(2);
  });

  it('stays in the same node when its offset moved: the next hit in that node, else its last one', () => {
    const moved = match('m-x', 'm-x-tc-call-x', 30);
    const earlier = match('m-x', 'm-x-tc-call-x', 4);
    expect(resolveActiveMatchIndex([p0, earlier, moved, f1], x, { matches: [p0, x, f1], activeIndex: 1 })).toBe(2);
    expect(resolveActiveMatchIndex([p0, earlier, f1], x, { matches: [p0, x, f1], activeIndex: 1 })).toBe(1);
  });

  it('when the message is gone, lands on the nearest following hit instead of the first one', () => {
    // 前面那处还在：落在它的下一处
    expect(resolveActiveMatchIndex([p0, p1, f1], x, { matches: [p0, p1, x, f1], activeIndex: 2 })).toBe(2);
    // 原位置被同文的新消息顶替：顶替的那处就是它后面最近的一处
    const replacement = match('m-x2', 'm-x2-tc-call-x', 9);
    expect(resolveActiveMatchIndex([p0, replacement, f1], x, { matches: [p0, x, f1], activeIndex: 1 })).toBe(1);
    // 前面的都不在了（同时前插了更早的命中）：取它后面最近一处仍在的命中，不是第 1 处
    expect(resolveActiveMatchIndex([older, older2, f1], x, { matches: [x, f1], activeIndex: 0 })).toBe(2);
    // 后面已经没有命中：停在前面最近的那一处
    expect(resolveActiveMatchIndex([p0, p1], x, { matches: [p0, p1, x], activeIndex: 2 })).toBe(1);
  });

  it('a sidebar seed without a previous list reports -1 when it is not in the list', () => {
    expect(resolveActiveMatchIndex([p0, x], x)).toBe(1);
    expect(resolveActiveMatchIndex([p0, f1], x)).toBe(-1);
    expect(resolveActiveMatchIndex([], x)).toBe(-1);
  });
});
