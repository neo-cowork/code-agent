// 会话内搜索命中的稳定身份（PR#4136 I1）。
// 前两版都拿投影里的位置认命中：先是 turnIndex + nodeIndex，后是 projectTurns 的 turnId——普通轮的
// turnId 是位置序号 `turn-N`，向上加载更早的消息后整轮重编号。这里只用持久化下来的东西：
// 消息 id（node.messageId）+ 节点 id（projectTurns 用消息 id 拼出的消息内键：工具输出
// `${msg.id}-tc-${toolCall.id}`，正文 `${msg.id}-text[-块序号]`，用户/系统消息就是 msg.id）+ 节点内 offset。
// 用到命中的地方一律按这个身份在当前这一版投影里现查位置。
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import type { SearchMatch } from './ChatSearchBar';

export function createSearchMatch(
  node: TraceNode,
  turnIndex: number,
  nodeIndex: number,
  offset: number,
  length?: number,
): SearchMatch {
  return {
    turnIndex,
    nodeIndex,
    messageId: node.messageId ?? '',
    nodeId: node.id,
    offset,
    ...(length !== undefined ? { length } : {}),
  };
}

export function searchMatchKey(match: SearchMatch): string {
  return `${match.messageId}\n${match.nodeId}\n${match.offset}`;
}

function nodeKey(messageId: string | undefined, nodeId: string): string {
  return `${messageId ?? ''}\n${nodeId}`;
}

function isMatchNode(node: TraceNode, match: SearchMatch): boolean {
  return node.id === match.nodeId && (node.messageId ?? '') === match.messageId;
}

/** 命中节点在当前这一版投影里的位置；null = 这个节点已经不在投影里。 */
export function locateSearchMatch(
  turns: readonly TraceTurn[],
  match: SearchMatch,
): { turnIndex: number; node: TraceNode } | null {
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const node = turns[turnIndex].nodes.find((candidate) => isMatchNode(candidate, match));
    if (node) return { turnIndex, node };
  }
  return null;
}

const matchedNodeKeysByList = new WeakMap<SearchMatch[], Set<string>>();

function matchedNodeKeys(matches: SearchMatch[]): Set<string> {
  const cached = matchedNodeKeysByList.get(matches);
  if (cached) return cached;
  const keys = new Set(matches.map((match) => nodeKey(match.messageId, match.nodeId)));
  matchedNodeKeysByList.set(matches, keys);
  return keys;
}

/** 轮卡片的两个搜索标记：这一轮有没有命中、是不是激活命中所在的轮（按身份查节点，不看轮 id 和下标）。 */
export function turnSearchMatchFlags(
  turn: TraceTurn,
  matches: SearchMatch[],
  activeIndex: number,
): { hasSearchMatch: boolean; isActiveMatchTurn: boolean } {
  if (matches.length === 0) return { hasSearchMatch: false, isActiveMatchTurn: false };
  const keys = matchedNodeKeys(matches);
  const active = matches[activeIndex];
  return {
    hasSearchMatch: turn.nodes.some((node) => keys.has(nodeKey(node.messageId, node.id))),
    isActiveMatchTurn: Boolean(active) && turn.nodes.some((node) => isMatchNode(node, active)),
  };
}

/**
 * 匹配列表重算后，激活命中落在新列表的哪一处：
 * 1. 同一身份（消息 id + 节点 id + offset）还在，就是它——前插更早的消息只让位置后移，身份不变；
 * 2. 节点还在、offset 变了（内容重渲），留在这个节点：offset 之后最近的一处，没有就取节点里最后一处；
 * 3. 节点已不在（消息被撤回/删除，或不再含这个词）且给了上一版列表：落到它原来位置之后最近的那一处——
 *    上一版里它前面最近一处仍在的命中的下一处；前面的都不在了就取它后面最近一处仍在的命中；
 *    新列表在那之后已经没有命中时，停在前面最近的那一处。不会因此回到第 1 处。
 * 返回 -1 表示没找到（只在没给上一版列表时出现，例如侧栏跳转的种子对不上）。
 */
export function resolveActiveMatchIndex(
  next: SearchMatch[],
  target: SearchMatch,
  previous?: { matches: SearchMatch[]; activeIndex: number },
): number {
  if (next.length === 0) return -1;
  const indexByKey = new Map<string, number>();
  next.forEach((match, index) => {
    const key = searchMatchKey(match);
    if (!indexByKey.has(key)) indexByKey.set(key, index);
  });
  const exact = indexByKey.get(searchMatchKey(target));
  if (exact !== undefined) return exact;

  let lastInNode = -1;
  for (let index = 0; index < next.length; index += 1) {
    const match = next[index];
    if (match.messageId !== target.messageId || match.nodeId !== target.nodeId) continue;
    if (match.offset >= target.offset) return index;
    lastInNode = index;
  }
  if (lastInNode >= 0) return lastInNode;
  if (!previous) return -1;

  const survivorOf = (index: number) => indexByKey.get(searchMatchKey(previous.matches[index]));
  for (let index = previous.activeIndex - 1; index >= 0; index -= 1) {
    const kept = survivorOf(index);
    if (kept !== undefined) return Math.min(kept + 1, next.length - 1);
  }
  for (let index = previous.activeIndex + 1; index < previous.matches.length; index += 1) {
    const kept = survivorOf(index);
    if (kept !== undefined) return kept;
  }
  return Math.min(previous.activeIndex, next.length - 1);
}
