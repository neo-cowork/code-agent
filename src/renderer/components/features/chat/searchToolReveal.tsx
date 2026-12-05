import React, { createContext, useContext, useMemo } from 'react';
import type { TraceTurn } from '@shared/contract/trace';
import { getTraceNodeSearchText } from '../../../utils/sessionSearchJump';
import type { SearchMatch } from './ChatSearchBar';
import { locateSearchMatch } from './searchMatchIdentity';

interface SearchToolReveal {
  toolCallId: string;
  text: string;
}

const SearchToolRevealContext = createContext<SearchToolReveal | null>(null);

function resolveSearchToolReveal(
  turns: TraceTurn[],
  activeMatch: SearchMatch | undefined,
): SearchToolReveal | null {
  if (!activeMatch) return null;
  // 按稳定身份（消息 id + 节点 id）在当前投影里找节点：matches 可能还是上一版投影扫出来的，
  // 前插更早的消息后下标与轮 id（turn-N）都已重排，按它们找会揭示到别的卡
  const node = locateSearchMatch(turns, activeMatch)?.node;
  const toolCallId = node?.toolCall?.id;
  if (!toolCallId) return null;
  const length = typeof activeMatch.length === 'number' && activeMatch.length > 0 ? activeMatch.length : 0;
  const text = length > 0
    ? getTraceNodeSearchText(node).slice(activeMatch.offset, activeMatch.offset + length)
    : '';
  return { toolCallId, text };
}

export function SearchToolRevealProvider({
  turns,
  activeMatch,
  children,
}: {
  turns: TraceTurn[];
  activeMatch: SearchMatch | undefined;
  children: React.ReactNode;
}) {
  const resolved = resolveSearchToolReveal(turns, activeMatch);
  const toolCallId = resolved?.toolCallId ?? null;
  const text = resolved?.text ?? '';
  const value = useMemo<SearchToolReveal | null>(
    () => (toolCallId ? { toolCallId, text } : null),
    [toolCallId, text],
  );
  return (
    <SearchToolRevealContext.Provider value={value}>
      {children}
    </SearchToolRevealContext.Provider>
  );
}

export function useSearchToolReveal(): SearchToolReveal | null {
  return useContext(SearchToolRevealContext);
}

export function renderSearchHighlightedText(text: string, needle: string): React.ReactNode {
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  if (!lowerNeedle) return text;
  let matchIdx = lowerText.indexOf(lowerNeedle, 0);
  if (matchIdx === -1) return text;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  while (matchIdx !== -1) {
    if (matchIdx > cursor) nodes.push(text.slice(cursor, matchIdx));
    const end = matchIdx + lowerNeedle.length;
    nodes.push(
      <mark
        key={matchIdx}
        data-search-hit=""
        className="rounded-sm bg-amber-400/30 px-0.5 text-zinc-100"
      >
        {text.slice(matchIdx, end)}
      </mark>,
    );
    cursor = end;
    matchIdx = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

export function findSearchToolRevealElement(
  scroller: HTMLElement,
  turns: TraceTurn[],
  activeMatch: SearchMatch | undefined,
): HTMLElement | null {
  const toolCallId = resolveSearchToolReveal(turns, activeMatch)?.toolCallId;
  if (!toolCallId) return null;
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(toolCallId)
    : toolCallId.replace(/["\\]/g, '\\$&');
  const card = scroller.querySelector<HTMLElement>(`[data-search-reveal-tool-id="${escaped}"]`);
  if (!card) return null;
  return card.querySelector<HTMLElement>('mark[data-search-hit]') ?? card;
}
