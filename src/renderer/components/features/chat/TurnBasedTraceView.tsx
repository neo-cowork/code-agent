// ============================================================================
// TurnBasedTraceView - Main container for turn-based trace display
// Uses react-virtuoso for virtual scrolling to handle 100+ turn sessions
// ============================================================================

import { useRoleLabels } from '../../../stores/roleLabelsStore';
import { TurnBrowserActivity } from '../surfaceExecution/TurnBrowserActivity';
import React, { useRef, useEffect, useLayoutEffect, useCallback, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ArrowDown } from 'lucide-react';
import { Virtuoso, type ListRange, type VirtuosoHandle } from 'react-virtuoso';
import type { TraceProjection, TraceTurn } from '@shared/contract/trace';
import type { SearchMatch } from './ChatSearchBar';
import { TurnCard } from './TurnCard';
import { getActiveConversationTurnIndex, getLastConversationTurnIndex, getPreviousConversationTurn } from '../../../utils/conversationTurns';
import { TurnRail } from './TurnRail';
import { useTurnRailJump } from './useTurnRailJump';
import { useLaunchCardReveal } from './useLaunchCardReveal';
import { startSearchMatchSettlement } from './searchMatchSettlement';
import { findSearchToolRevealElement, SearchToolRevealProvider } from './searchToolReveal';
import { searchMatchKey, turnSearchMatchFlags } from './searchMatchIdentity';
import { isScrollerNearBottom, revealTurnEnd, scheduleAfterLayout, startBottomSettlement, isContentHiddenBelow, useListResizeFollow, useScrollGeometryChange, useSessionEntryScroll, useToastReserveBottomKeep } from './useSessionEntryScroll';
export { isScrollerNearBottom } from './useSessionEntryScroll';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useTaskStore } from '../../../stores/taskStore';
import { recordStreamingPerformanceCounter } from '../../../utils/streamingPerformanceMetrics';
import { useI18n } from '../../../hooks/useI18n';
import { useScrollEdgeFade } from '../../../hooks/useScrollEdgeFade';
import { SessionModelsContext } from './sessionModelsContext';
import { hasIncompleteStreamSnapshot } from '../../../utils/streamingStatePresentation';
import { isTurnVisibleInRange } from '../../../utils/turnVisibility';
import { useWorkDetailPolicy } from '../../../utils/workDetailPolicy';
import { buildTurnRailItems, TURN_RAIL_MIN_TURNS } from '../../../utils/turnRailItems';
import {
  ConversationTurnTailSlot,
  ConversationTurnTailSlotHost,
} from '../../../slots/productSlotHosts';

interface TurnBasedTraceViewProps {
  projection: TraceProjection;
  hasOlderMessages?: boolean;
  isLoadingOlder?: boolean;
  onLoadOlder?: () => void;
  searchMatches?: SearchMatch[];
  activeMatchIndex?: number;
  onRewindUserPrompt?: (messageId: string, content: string) => void;
  /** 注入到第一条 turn 用户消息上方（分叉子会话的来源提示） */
  beforeFirstUserMessage?: React.ReactNode;
  /** 注入到第一条 turn 用户消息下方（定时任务运行记录的状态行） */
  afterFirstUserMessage?: React.ReactNode;
  /** Virtuoso 可见范围是否覆盖流式中断所在 turn，供追赶条做视口双门。 */
  onInterruptionPointVisibilityChange?: (visible: boolean) => void;
  /** ChatView 的发送阶段占位可见时，活动 turn 不再另画一条忙信号。 */
  suppressActiveBusySignal?: boolean;
  /** 用户这次点发送的时刻（ChatView 发送反馈的 startedAt）；每变一次就立刻落底。 */
  userSendAt?: number | null;
}

export const ACTIVE_DISPLAY_SCROLL_INTERVAL_MS = 80;
export const USER_SCROLL_PROGRAMMATIC_PAUSE_MS = 280;
// 跟随恢复（followOutput 重新钉底）的抑制窗口，比普通程序滚动抑制长。
// 真机证据（2026-07-28 用户反馈）：触控板惯性拉到最底、手停后页面快速抖几下——
// 280ms 一到期，惯性/橡皮筋的最后几帧还在微沉降，followOutput='auto' 抢先钉底，
// 与沉降尾巴对抢形成抖动。拉长到 800ms，沉降干净后再钉；流式期间用户上翻后
// 回底的跟随恢复最多晚半秒，可接受。
export const USER_SCROLL_FOLLOW_REENGAGE_PAUSE_MS = 800;

export function getFocusedTurnIndex(projection: TraceProjection): number {
  if (projection.turns.length === 0) return -1;
  const activeIndex = getActiveConversationTurnIndex(projection);
  if (activeIndex >= 0) return activeIndex;
  return getLastConversationTurnIndex(projection.turns);
}

export function isProgrammaticScrollSuppressed(suppressionUntil: number, now: number): boolean {
  return suppressionUntil > now;
}

export function getUserScrollSuppressionUntil(
  now: number,
  pauseMs = USER_SCROLL_PROGRAMMATIC_PAUSE_MS,
): number {
  return now + pauseMs;
}

export function shouldStopFollowingForWheel(deltaY: number): boolean {
  return deltaY < 0;
}

export function shouldStopFollowingForTouchMove(
  startY: number | null,
  currentY: number,
  threshold = 2,
): boolean {
  return startY !== null && currentY > startY + threshold;
}

export function shouldStopFollowingForKeyboardScroll(key: string, shiftKey = false): boolean {
  return key === 'ArrowUp'
    || key === 'PageUp'
    || key === 'Home'
    || (key === ' ' && shiftKey)
    || (key === 'Space' && shiftKey);
}

export function shouldFollowTurnOutput(
  isAtBottom: boolean,
  keepActiveOutputVisible = false,
  userScrollSuppressed = false,
): 'auto' | false {
  if (userScrollSuppressed) return false;
  if (keepActiveOutputVisible) return 'auto';
  return isAtBottom ? 'auto' : false;
}

export function getOutputFollowTurnIndex(
  projection: TraceProjection,
  followedTurnId: string | null,
  keepOutputVisible: boolean,
): number {
  const activeIndex = getActiveConversationTurnIndex(projection);
  if (activeIndex >= 0) return activeIndex;

  if (!keepOutputVisible || !followedTurnId) return -1;
  return projection.turns.findIndex((turn) => !turn.standalone && turn.turnId === followedTurnId);
}

export interface TurnOutputRevisionOptions {
  includeAssistantContentLength?: boolean;
  includeThinkingLength?: boolean;
}

export function getTurnOutputRevision(
  turn: TraceTurn | undefined,
  options: TurnOutputRevisionOptions = {},
): string | null {
  if (!turn) return null;

  const includeAssistantContentLength = options.includeAssistantContentLength ?? true;
  const includeThinkingLength = options.includeThinkingLength ?? true;
  const outputNodes = turn.nodes
    .filter((node) => (
      node.type === 'assistant_text'
      || node.type === 'tool_call'
      || node.type === 'turn_timeline'
      || Boolean(node.reasoning)
      || Boolean(node.thinking)
    ))
    .map((node) => [
      node.id,
      node.type,
      node.type === 'assistant_text' && !includeAssistantContentLength
        ? 0
        : node.content?.length ?? 0,
      includeThinkingLength ? node.reasoning?.length ?? 0 : 0,
      includeThinkingLength ? node.thinking?.length ?? 0 : 0,
      node.toolCall?.result?.length ?? 0,
      node.toolCall?._streaming ? 1 : 0,
    ].join(':'));

  return `${turn.turnId}:${turn.status}:${outputNodes.join('|')}`;
}

function scheduleAfterDelayAndLayout(callback: () => void, delayMs: number): () => void {
  if (delayMs <= 0) {
    return scheduleAfterLayout(callback);
  }

  let cancelLayout: (() => void) | null = null;
  const timer = setTimeout(() => {
    cancelLayout = scheduleAfterLayout(callback);
  }, delayMs);

  return () => {
    clearTimeout(timer);
    cancelLayout?.();
  };
}

export function getActiveDisplayScrollDelay(
  lastScrollAt: number,
  now: number,
  intervalMs = ACTIVE_DISPLAY_SCROLL_INTERVAL_MS,
): number {
  if (lastScrollAt <= 0) return 0;
  return Math.max(0, intervalMs - (now - lastScrollAt));
}

export function shouldShowTurnTimeSeparator(previousTurn: { startTime: number } | null, currentTurn: { startTime: number }): boolean {
  if (!previousTurn) return true;
  const gapMs = currentTurn.startTime - previousTurn.startTime;
  return gapMs >= 5 * 60 * 1000;
}

function escapeAttributeSelector(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function getTraceNodeSelector(nodeId: string, nodeType: string): string {
  return `[data-trace-node-id="${escapeAttributeSelector(nodeId)}"][data-trace-node-type="${escapeAttributeSelector(nodeType)}"]`;
}

const TRACE_TURN_ANCHOR_SELECTOR = '[data-trace-turn-id]';
/** 轮次导航判「当前轮」的顶边容差：盖住列表 pt-3 的 12px 内边距，让顶对齐跳转后的目标轮算作已到顶 */
const RAIL_ACTIVE_EDGE_PX = 16;

// 默认值必须是模块级常量：写成 `searchMatches = []` 的话，调用方不传时每次渲染
// 都是新数组，itemContent 跟着换身份，等于每渲染往 virtuoso store 发布一次新 props。
const NO_SEARCH_MATCHES: SearchMatch[] = [];

export function getTraceTurnSelector(turnId: string): string {
  return `[data-trace-turn-id="${escapeAttributeSelector(turnId)}"]`;
}

export function getPrependedTurnCount(previousFirstTurnId: string | null, turns: TraceTurn[]): number {
  if (!previousFirstTurnId || turns[0]?.turnId === previousFirstTurnId) return 0;
  const previousFirstIndex = turns.findIndex((turn) => turn.turnId === previousFirstTurnId);
  return previousFirstIndex > 0 ? previousFirstIndex : 0;
}

interface PrependViewportAnchor {
  sessionId: string;
  turnId: string;
  offsetTop: number;
}

interface PendingPrependAnchorRestore {
  sessionId: string;
  firstItemIndex: number;
  anchor: PrependViewportAnchor;
  location: { index: number; align: 'start'; behavior: 'auto'; offset: number };
}

export function getPrependAnchorScrollLocation(
  anchor: PrependViewportAnchor | null,
  sessionId: string,
  turns: TraceTurn[],
): { index: number; align: 'start'; behavior: 'auto'; offset: number } | null {
  if (anchor?.sessionId !== sessionId) return null;
  const index = turns.findIndex((turn) => turn.turnId === anchor.turnId);
  if (index < 0) return null;
  return { index, align: 'start', behavior: 'auto', offset: -anchor.offsetTop };
}

export function getPrependAnchorScrollCorrection(expectedOffsetTop: number, actualOffsetTop: number): number {
  return actualOffsetTop - expectedOffsetTop;
}

export function getActiveAssistantTextAnchor(projection: TraceProjection): {
  turnIndex: number;
  nodeId: string;
  nodeType: 'assistant_text';
} | null {
  const turnIndex = getFocusedTurnIndex(projection);
  if (turnIndex < 0) return null;

  const turn = projection.turns[turnIndex];
  if (!turn) return null;

  const node = turn.nodes.find((candidate) => (
    candidate.type === 'assistant_text'
    && Boolean(candidate.content?.trim())
  ));
  if (!node) return null;

  return {
    turnIndex,
    nodeId: node.id,
    nodeType: 'assistant_text',
  };
}

export const TurnBasedTraceView: React.FC<TurnBasedTraceViewProps> = ({
  projection,
  hasOlderMessages,
  isLoadingOlder,
  onLoadOlder,
  searchMatches = NO_SEARCH_MATCHES,
  activeMatchIndex = 0,
  onRewindUserPrompt,
  beforeFirstUserMessage,
  afterFirstUserMessage,
  onInterruptionPointVisibilityChange,
  suppressActiveBusySignal,
  userSendAt = null,
}) => {
  const { t, language } = useI18n();
  const workDetailPolicy = useWorkDetailPolicy();
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const scrollerElementRef = useRef<HTMLElement | null>(null);
  const [scrollerElement, setScrollerElement] = useState<HTMLElement | null>(null);
  const prevActiveMatchRef = useRef('');
  // 在途命中滚动 settlement 的取消函数；清空搜索时按所有权取消在途滚动（见下方 effect）。
  const searchSettlementCancelRef = useRef<(() => void) | null>(null);
  const prevFocusedTurnRef = useRef<string | null>(null);
  const prevAssistantAnchorRef = useRef<string | null>(null);
  // 进入落点由 Virtuoso 初始定位与 useSessionEntryScroll 测量结算共同负责；
  // focus/anchor 两个 effect 在进入瞬间不得再把 focused turn 钉到视口顶部
  // （末轮长于一屏时会落在中段）。
  const prevFocusSessionRef = useRef<string | null>(null);
  const prevAnchorSessionRef = useRef<string | null>(null);
  const historyListRef = useRef<{ sessionId: string; firstTurnId: string | null; firstItemIndex: number }>({
    sessionId: projection.sessionId,
    firstTurnId: projection.turns[0]?.turnId ?? null,
    firstItemIndex: 1_000_000,
  });
  const projectionTurnsRef = useRef(projection.turns);
  projectionTurnsRef.current = projection.turns;
  const activeDisplayScrollCancelRef = useRef<(() => void) | null>(null);
  const activeDisplayScrollLastAtRef = useRef(0);
  const userScrollSuppressUntilRef = useRef(0);
  const userScrollLastInteractionAtRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const keepActiveOutputVisibleRef = useRef(false);
  const historyPrependInProgressRef = useRef(false);
  const prependViewportAnchorRef = useRef<PrependViewportAnchor | null>(null);
  const pendingPrependAnchorRestoreRef = useRef<PendingPrependAnchorRestore | null>(null);
  const prependAnchorRestoreCancelRef = useRef<(() => void) | null>(null);
  const followedOutputSessionIdRef = useRef<string | null>(null);
  const followedOutputTurnIdRef = useRef<string | null>(null);
  const [followedOutputTurnId, setFollowedOutputTurnId] = useState<string | null>(null);
  // 用户上滚离开底部时浮出「回到底部」按钮（贴底时隐藏）
  // 「回到底部」只用一个状态：Virtuoso 的在底部（96px 阈值）与末尾是否真被挡取并集。
  // 两路各自建状态会各多一次 React commit（perf-journey 棘轮），所以在底部只记 ref、并集才进状态。
  const isAtBottomRef = useRef(true);
  const entryHiddenRef = useRef(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const sessionEntrySettlingRef = useRef(false);
  // 轮次导航（N-TURNRAIL）：当前轮 = 视口顶部那一轮，由 Virtuoso 的可见范围回报驱动；
  // 宽/窄两态由容器查询（外层 @container）切换。历史整段加载，跳转直接 scrollToIndex。
  const roleLabels = useRoleLabels();
  const railItems = useMemo(() => buildTurnRailItems(projection.turns, t.roleEditReceipt.userPrompt, roleLabels, language), [projection.turns, t.roleEditReceipt.userPrompt, roleLabels, language]);
  const [railActiveTurnId, setRailActiveTurnId] = useState<string | null>(null);
  // Virtuoso 的可见范围含预渲染余量（overscan / increaseViewportBy），顶部那项不等于视口里最上面那轮；
  // 有真实布局时以 DOM 位置为准（滚动监听里顺手算），范围回报只在 DOM 还没判过时兜底（jsdom）。
  const railActiveFromDomRef = useRef(false);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const streamSnapshot = useSessionStore((state) => state.streamSnapshot);
  const processingSessionIds = useAppStore((state) => state.processingSessionIds);
  const sessionStatus = useTaskStore((state) => state.sessionStates[projection.sessionId]?.status ?? null);
  const isProjectionSessionProcessing = processingSessionIds.has(projection.sessionId)
    || sessionStatus === 'running'
    || sessionStatus === 'queued'
    || sessionStatus === 'cancelling';
  const projectionStreamSnapshot = currentSessionId === projection.sessionId
    ? streamSnapshot
    : null;
  const interruptionTurnIndex = useMemo(() => (
    projectionStreamSnapshot
      ? projection.turns.findIndex((turn) => hasIncompleteStreamSnapshot(projectionStreamSnapshot, turn))
      : -1
  ), [projection.turns, projectionStreamSnapshot]);
  const focusedTurnIndex = getFocusedTurnIndex(projection);
  const focusedTurnId =
    focusedTurnIndex >= 0 ? projection.turns[focusedTurnIndex]?.turnId : undefined;
  const activeTurn = projection.turns[getActiveConversationTurnIndex(projection)];
  const outputFollowTurnIndex = getOutputFollowTurnIndex(
    projection,
    followedOutputTurnId,
    keepActiveOutputVisibleRef.current,
  );
  const outputFollowTurn = outputFollowTurnIndex >= 0
    ? projection.turns[outputFollowTurnIndex]
    : undefined;
  // 流式跟随窗口（跟随开启 + 跟随 turn 正在流式）内，吸底只由 Virtuoso followOutput
  // 驱动（测量帧内执行，时序最正确）；scheduleActiveDisplayScroll / outputFollowRevision
  // 两路 scrollToIndex 在该窗口内禁用，避免多驱动交替抢滚动造成上移-回弹抖动。
  const outputFollowStreamingRef = useRef(false);
  outputFollowStreamingRef.current = outputFollowTurn?.status === 'streaming';
  // 流式贴底跟随、入场结算期间差距是暂时的，不据此出「回到底部」。
  const syncJumpToBottom = useCallback(() => {
    const scroller = scrollerElementRef.current;
    const paused = sessionEntrySettlingRef.current || entryHiddenRef.current
      || (outputFollowStreamingRef.current && keepActiveOutputVisibleRef.current);
    const hiddenBelow = !paused && Boolean(scroller && isContentHiddenBelow(scroller));
    setShowJumpToBottom(!isAtBottomRef.current || hiddenBelow);
  }, []);
  const setIsAtBottom = useCallback<Dispatch<SetStateAction<boolean>>>((value) => {
    isAtBottomRef.current = typeof value === 'function' ? value(isAtBottomRef.current) : value;
    syncJumpToBottom();
  }, [syncJumpToBottom]);
  const { revealing: revealingLaunch, expandRequest: launchExpansion } = useLaunchCardReveal({ sessionId: projection.sessionId, turns: projection.turns, turnsRef: projectionTurnsRef, virtuosoRef,
    scrollerRef: scrollerElementRef, followRef: keepActiveOutputVisibleRef, cancelRef: activeDisplayScrollCancelRef });
  const { noteRange: noteSessionEntryRange, entryHidden } = useSessionEntryScroll({
    sessionId: projection.sessionId,
    turns: projection.turns,
    projectionTurnsRef,
    virtuosoRef,
    scrollerElementRef,
    outputFollowStreamingRef,
    keepActiveOutputVisibleRef,
    activeDisplayScrollCancelRef,
    sessionEntrySettlingRef,
    userScrollLastInteractionAtRef,
    setIsAtBottom,
    searchLandingActive: searchMatches.length > 0 || revealingLaunch,
  });
  entryHiddenRef.current = entryHidden;
  useScrollGeometryChange(scrollerElement, syncJumpToBottom);
  useEffect(syncJumpToBottom, [entryHidden, outputFollowTurn?.status, syncJumpToBottom]);
  const outputFollowRevision = useMemo(
    () => getTurnOutputRevision(outputFollowTurn, {
      includeAssistantContentLength: outputFollowTurn?.status !== 'streaming',
      includeThinkingLength: outputFollowTurn?.status !== 'streaming',
    }),
    [outputFollowTurn],
  );
  const hasOutputFollowTurnOutput = outputFollowTurnIndex >= 0 && Boolean(outputFollowRevision);

  const firstTurnId = projection.turns[0]?.turnId ?? null;

  // 会话内各轮实际使用过的模型集合（TurnQualityStrip 据此判断徽标是否在重复
  // 全会话唯一的模型名——单模型会话里每轮印同一个名字是纯噪音，直接隐藏）。
  const sessionModels = useMemo(() => {
    const models = new Set<string>();
    for (const turn of projection.turns) {
      for (const node of turn.nodes) {
        const strategy = node.metadata?.turnQuality?.strategy;
        const model = strategy?.model || strategy?.requestedModel;
        if (model) models.add(model);
      }
    }
    return models;
  }, [projection.turns]);
  const previousHistoryList = historyListRef.current;
  const prependedTurnCount = previousHistoryList.sessionId === projection.sessionId
    ? getPrependedTurnCount(previousHistoryList.firstTurnId, projection.turns)
    : 0;
  if (prependedTurnCount > 0) historyPrependInProgressRef.current = true;
  const firstItemIndex = previousHistoryList.sessionId === projection.sessionId
    ? previousHistoryList.firstItemIndex - prependedTurnCount
    : 1_000_000;
  historyListRef.current = { sessionId: projection.sessionId, firstTurnId, firstItemIndex };
  const visibleRangeRef = useRef<ListRange | null>(null);
  const reportVisibleRange = useCallback((range: ListRange) => {
    visibleRangeRef.current = range;
    const topTurnId = projectionTurnsRef.current.slice(range.startIndex - firstItemIndex).find((turn) => !turn.standalone)?.turnId ?? null;
    if (topTurnId && !railActiveFromDomRef.current && !sessionEntrySettlingRef.current) {
      setRailActiveTurnId((current) => (current === topTurnId ? current : topTurnId));
    }
    noteSessionEntryRange();
    onInterruptionPointVisibilityChange?.(
      isTurnVisibleInRange(range, interruptionTurnIndex, firstItemIndex),
    );
  }, [firstItemIndex, interruptionTurnIndex, noteSessionEntryRange, onInterruptionPointVisibilityChange]);

  useEffect(() => {
    if (!onInterruptionPointVisibilityChange) return;
    const range = visibleRangeRef.current;
    onInterruptionPointVisibilityChange(
      range ? isTurnVisibleInRange(range, interruptionTurnIndex, firstItemIndex) : false,
    );
  }, [firstItemIndex, interruptionTurnIndex, onInterruptionPointVisibilityChange]);

  if (prependedTurnCount > 0) {
    const anchor = prependViewportAnchorRef.current;
    const location = getPrependAnchorScrollLocation(
      anchor,
      projection.sessionId,
      projection.turns,
    );
    pendingPrependAnchorRestoreRef.current = anchor && location
      ? { sessionId: projection.sessionId, firstItemIndex, anchor, location }
      : null;
  }

  useLayoutEffect(() => {
    prependAnchorRestoreCancelRef.current?.();
    prependAnchorRestoreCancelRef.current = null;
    const pending = pendingPrependAnchorRestoreRef.current;
    if (
      pending?.sessionId !== projection.sessionId
      || pending.firstItemIndex !== firstItemIndex
    ) {
      pendingPrependAnchorRestoreRef.current = null;
      return;
    }

    let cancelled = false;
    let cancelCorrection: (() => void) | null = null;
    const cancelPosition = scheduleAfterLayout(() => {
      if (cancelled) return;
      virtuosoRef.current?.scrollToIndex(pending.location);
      cancelCorrection = scheduleAfterLayout(() => {
        if (cancelled) return;
        try {
          const scroller = scrollerElementRef.current;
          const anchoredTurn = scroller?.querySelector<HTMLElement>(getTraceTurnSelector(pending.anchor.turnId));
          if (!scroller || !anchoredTurn) return;
          const actualOffsetTop = anchoredTurn.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          scroller.scrollTop += getPrependAnchorScrollCorrection(pending.anchor.offsetTop, actualOffsetTop);
        } finally {
          if (pendingPrependAnchorRestoreRef.current === pending) {
            pendingPrependAnchorRestoreRef.current = null;
          }
          if (prependAnchorRestoreCancelRef.current === cancelRestore) {
            prependAnchorRestoreCancelRef.current = null;
          }
        }
      });
    });
    const cancelRestore = () => {
      cancelled = true;
      cancelPosition();
      cancelCorrection?.();
    };
    prependAnchorRestoreCancelRef.current = cancelRestore;
  }, [firstItemIndex, projection.sessionId]);

  useLayoutEffect(() => () => {
    prependAnchorRestoreCancelRef.current?.();
    prependAnchorRestoreCancelRef.current = null;
    pendingPrependAnchorRestoreRef.current = null;
  }, []);

  useEffect(() => {
    if (!historyPrependInProgressRef.current) return;
    let cancelSecond: (() => void) | null = null;
    const cancelFirst = scheduleAfterLayout(() => {
      cancelSecond = scheduleAfterLayout(() => {
        historyPrependInProgressRef.current = false;
      });
    });
    return () => {
      cancelFirst();
      cancelSecond?.();
    };
  }, [firstItemIndex]);
  const setScrollEdgeFade = useScrollEdgeFade();
  // 让滚动条在两侧各占一半空间：否则 macOS scrollbar 吃掉父容器右边 6px，message 区 max-w-3xl 居中后比
  // ChatInput 区偏左 3px，跟 ChatInput 卡片左缘对不齐
  const handleScrollerRef = useCallback((el: HTMLElement | Window | null) => {
    setScrollEdgeFade(el instanceof HTMLElement ? el : null);
    if (el instanceof HTMLElement) {
      scrollerElementRef.current = el;
      setScrollerElement(el);
      el.style.scrollbarGutter = 'stable both-edges';
      el.style.overscrollBehaviorY = 'contain';
    } else {
      scrollerElementRef.current = null;
      setScrollerElement(null);
    }
  }, [setScrollEdgeFade]);
  useEffect(() => {
    return () => {
      activeDisplayScrollCancelRef.current?.();
      activeDisplayScrollCancelRef.current = null;
    };
  }, []);

  const updateFollowedOutputTurnId = useCallback((turnId: string | null) => {
    followedOutputTurnIdRef.current = turnId;
    setFollowedOutputTurnId((current) => current === turnId ? current : turnId);
  }, []);

  const isUserScrollSuppressed = useCallback(() => (
    isProgrammaticScrollSuppressed(userScrollSuppressUntilRef.current, Date.now())
  ), []);

  // 跟随恢复专用：窗口比普通程序滚动抑制长（USER_SCROLL_FOLLOW_REENGAGE_PAUSE_MS），
  // 让惯性/橡皮筋沉降干净后才允许 followOutput 重新钉底，防底部抖动。
  const isFollowReengageSuppressed = useCallback(() => (
    isProgrammaticScrollSuppressed(
      getUserScrollSuppressionUntil(userScrollLastInteractionAtRef.current, USER_SCROLL_FOLLOW_REENGAGE_PAUSE_MS),
      Date.now(),
    )
  ), []);

  const markUserScrollInteraction = useCallback((now = Date.now()) => {
    userScrollLastInteractionAtRef.current = now;
    userScrollSuppressUntilRef.current = getUserScrollSuppressionUntil(now);
    activeDisplayScrollCancelRef.current?.();
    activeDisplayScrollCancelRef.current = null;
  }, []);

  useEffect(() => {
    if (followedOutputSessionIdRef.current !== projection.sessionId) {
      followedOutputSessionIdRef.current = projection.sessionId;
      updateFollowedOutputTurnId(null);
    }

    if (projection.activeTurnIndex >= 0 && activeTurn?.turnId) {
      updateFollowedOutputTurnId(activeTurn.turnId);
    }
  }, [activeTurn?.turnId, projection.activeTurnIndex, projection.sessionId, updateFollowedOutputTurnId]);

  useEffect(() => {
    const scroller = scrollerElement;
    if (!scroller) return;

    const capturePrependAnchor = () => {
      const scrollerRect = scroller.getBoundingClientRect();
      const measuredTurns = Array.from(scroller.querySelectorAll<HTMLElement>(TRACE_TURN_ANCHOR_SELECTOR))
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
        .sort((left, right) => left.rect.top - right.rect.top);
      // 轮次导航的当前轮 = 最后一个「顶边已越过视口顶边」的轮（文档大纲的定式；同一次扫描，不另起观察器）。
      // 容差盖住列表顶部内边距：顶对齐跳转后目标轮顶边在顶边下方 12px，上一轮不能因为露出这 12px 被算成当前轮。
      // rect 全 0 是 jsdom，跳过；视口顶部之上没有任何轮时取第一轮。
      const laidOutTurns = measuredTurns.filter(({ rect, element }) => rect.height > 0 && !projectionTurnsRef.current.find((turn) => turn.turnId === element.dataset.traceTurnId)?.standalone);
      const railTurnId = (
        [...laidOutTurns].reverse().find(({ rect }) => rect.top <= scrollerRect.top + RAIL_ACTIVE_EDGE_PX)
        ?? laidOutTurns[0]
      )?.element.dataset.traceTurnId;
      if (railTurnId) {
        railActiveFromDomRef.current = true;
        setRailActiveTurnId((current) => (current === railTurnId ? current : railTurnId));
      }
      const visibleTurn = measuredTurns
        .find(({ rect }) => rect.bottom >= scrollerRect.top && rect.top <= scrollerRect.bottom);
      if (!visibleTurn?.element.dataset.traceTurnId) return;
      prependViewportAnchorRef.current = {
        sessionId: projection.sessionId,
        turnId: visibleTurn.element.dataset.traceTurnId,
        offsetTop: visibleTurn.rect.top - scrollerRect.top,
      };
    };
    let captureFrame: number | null = null;
    const schedulePrependAnchorCapture = () => {
      if (captureFrame !== null) cancelAnimationFrame(captureFrame);
      captureFrame = requestAnimationFrame(() => {
        captureFrame = null;
        capturePrependAnchor();
      });
    };

    const stopFollowing = () => {
      keepActiveOutputVisibleRef.current = false;
    };
    const handleWheel = (event: WheelEvent) => {
      markUserScrollInteraction();
      if (shouldStopFollowingForWheel(event.deltaY)) stopFollowing();
    };
    const handleTouchStart = (event: TouchEvent) => {
      touchStartYRef.current = event.touches[0]?.clientY ?? null;
    };
    const handleTouchMove = (event: TouchEvent) => {
      markUserScrollInteraction();
      const currentY = event.touches[0]?.clientY;
      if (typeof currentY === 'number' && shouldStopFollowingForTouchMove(touchStartYRef.current, currentY)) {
        stopFollowing();
      }
    };
    const handleTouchEnd = () => {
      touchStartYRef.current = null;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Space'].includes(event.key)) {
        return;
      }
      markUserScrollInteraction();
      if (shouldStopFollowingForKeyboardScroll(event.key, event.shiftKey)) {
        stopFollowing();
      }
    };

    scroller.addEventListener('wheel', handleWheel, { passive: true });
    scroller.addEventListener('touchstart', handleTouchStart, { passive: true });
    scroller.addEventListener('touchmove', handleTouchMove, { passive: true });
    scroller.addEventListener('touchend', handleTouchEnd, { passive: true });
    scroller.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    scroller.addEventListener('keydown', handleKeyDown);
    scroller.addEventListener('scroll', schedulePrependAnchorCapture, { passive: true });
    schedulePrependAnchorCapture();

    return () => {
      if (captureFrame !== null) cancelAnimationFrame(captureFrame);
      scroller.removeEventListener('wheel', handleWheel);
      scroller.removeEventListener('touchstart', handleTouchStart);
      scroller.removeEventListener('touchmove', handleTouchMove);
      scroller.removeEventListener('touchend', handleTouchEnd);
      scroller.removeEventListener('touchcancel', handleTouchEnd);
      scroller.removeEventListener('keydown', handleKeyDown);
      scroller.removeEventListener('scroll', schedulePrependAnchorCapture);
    };
  }, [markUserScrollInteraction, projection.sessionId, scrollerElement]);

  useEffect(() => {
    const scroller = scrollerElement;
    if (!scroller) return;

    const handleClickCapture = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      if (!isScrollerNearBottom(scroller)) return;

      const turnElement = event.target.closest<HTMLElement>(TRACE_TURN_ANCHOR_SELECTOR);
      const turnId = turnElement?.dataset.traceTurnId;
      if (!turnId) return;

      const latestTurn = projection.turns[getLastConversationTurnIndex(projection.turns)];
      if (turnId !== latestTurn?.turnId && turnId !== followedOutputTurnIdRef.current) return;

      keepActiveOutputVisibleRef.current = true;
      updateFollowedOutputTurnId(turnId);
    };

    scroller.addEventListener('click', handleClickCapture, true);
    return () => scroller.removeEventListener('click', handleClickCapture, true);
  }, [projection.turns, scrollerElement, updateFollowedOutputTurnId]);

  // Scroll to active search match when it changes.
  // 以命中的稳定身份（消息 id + 节点 id + offset，见 searchMatchIdentity）判重：搜索栏带词打开时会用同一命中的新数组回写，
  // 不能因此取消在途 settlement（也不能重发——命中没变）；前插更早的消息只让下标、轮 id 重排，也不算换命中。
  // 取消只发生在命中换了（activeDisplayScrollCancelRef 先取消旧的）或组件卸载时。
  // Clearing the match list resets the cursor: the same match must scroll again
  // after search is re-armed, instead of being swallowed as a duplicate.
  useEffect(() => {
    if (searchMatches.length === 0) {
      prevActiveMatchRef.current = '';
      // 清空/关闭搜索时取消仍在途的命中滚动，否则用户移开视线会被拉回命中轮（90 帧窗口内）。
      // 滚动槽已换主人（跳底/rail/跟随输出）时不动它。
      if (activeDisplayScrollCancelRef.current === searchSettlementCancelRef.current) {
        activeDisplayScrollCancelRef.current?.();
        activeDisplayScrollCancelRef.current = null;
      }
      searchSettlementCancelRef.current = null;
      return;
    }
    const activeMatch = searchMatches[activeMatchIndex];
    if (!activeMatch) return;
    const activeKey = searchMatchKey(activeMatch);
    if (activeKey === prevActiveMatchRef.current) return;
    prevActiveMatchRef.current = activeKey;
    keepActiveOutputVisibleRef.current = false;
    activeDisplayScrollCancelRef.current?.();
    activeDisplayScrollCancelRef.current = null;

    // N-MEM-JOURNAL-SOURCEJUMP r3：落点滚动用 settlement（跨帧重发，见
    // searchMatchSettlement 的头注释与真跑证据），不再是一次性 scrollToIndex。
    searchSettlementCancelRef.current = startSearchMatchSettlement({
      activeMatch,
      turns: projectionTurnsRef.current,
      readTurns: () => projectionTurnsRef.current,
      virtuosoRef,
      scrollerElementRef,
      followFlagRef: keepActiveOutputVisibleRef,
      cancelSlotRef: activeDisplayScrollCancelRef,
      findTurnElement: (scroller, turnId) =>
        scroller.querySelector<HTMLElement>(getTraceTurnSelector(turnId)),
      findRevealElement: (scroller) => findSearchToolRevealElement(scroller, projectionTurnsRef.current, activeMatch),
    });
  }, [activeMatchIndex, searchMatches]);

  useEffect(() => () => {
    activeDisplayScrollCancelRef.current?.();
    activeDisplayScrollCancelRef.current = null;
  }, []);

  useEffect(() => {
    if (focusedTurnIndex < 0 || !focusedTurnId) return;

    const isSessionEntry = prevFocusSessionRef.current !== projection.sessionId;
    prevFocusSessionRef.current = projection.sessionId;

    const focusKey = `${projection.sessionId}:${focusedTurnId}`;
    if (prevFocusedTurnRef.current === focusKey) return;
    prevFocusedTurnRef.current = focusKey;
    keepActiveOutputVisibleRef.current = projection.activeTurnIndex === focusedTurnIndex;

    // 会话进入/切换：落点交给 Virtuoso 重挂载后的 initialTopMostItemIndex
    // （末条 align:'end'，首帧即底部），这里只同步跟随状态，不再把 focused turn
    // 钉到视口顶部。同一会话内 focused turn 变化（新轮开始）仍维持顶置。
    if (isSessionEntry) return;

    const scroll = () => {
      virtuosoRef.current?.scrollToIndex({
        index: focusedTurnIndex,
        align: 'start',
        behavior: 'auto',
      });
    };

    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(scroll);
      return () => cancelAnimationFrame(frame);
    }

    const timer = setTimeout(scroll, 0);
    return () => clearTimeout(timer);
  }, [projection.sessionId, focusedTurnId, focusedTurnIndex]);

  const activeAssistantAnchor = useMemo(() => (
    getActiveAssistantTextAnchor(projection)
  ), [projection]);

  useEffect(() => {
    const isSessionEntry = prevAnchorSessionRef.current !== projection.sessionId;
    prevAnchorSessionRef.current = projection.sessionId;

    if (!activeAssistantAnchor || !focusedTurnId) return;

    // focusKey 只到 turn 粒度，不带 anchorNodeId：流式 overlay 的临时节点
    // （-content-live/-reasoning-live）在工具边界/turn 完成时 id 翻转，若 key 含
    // 节点 id，每次翻转都重新触发顶置 → 整页上拉（真机证据：未跟随流式期间
    // 每个工具边界一次 scrollTop → 0）。turn 粒度 key 保证每个 turn 至多顶置一次。
    const focusKey = `${projection.sessionId}:${focusedTurnId}`;
    if (prevAssistantAnchorRef.current === focusKey) return;
    prevAssistantAnchorRef.current = focusKey;

    // 跟随期间吸底只由 followOutput 驱动、新消息顶置由 latestUserNodeId effect 负责，
    // 跟随中直接跳过。
    if (keepActiveOutputVisibleRef.current) return;

    keepActiveOutputVisibleRef.current = projection.activeTurnIndex === activeAssistantAnchor.turnIndex;

    // 会话进入/切换：落点由底部对齐负责，不把 assistant 锚点顶到视口上方。
    if (isSessionEntry) return;

    const scroll = () => {
      virtuosoRef.current?.scrollToIndex({
        index: activeAssistantAnchor.turnIndex,
        align: 'start',
        behavior: 'auto',
      });
    };

    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(scroll);
      return () => cancelAnimationFrame(frame);
    }

    const timer = setTimeout(scroll, 0);
    return () => clearTimeout(timer);
  }, [activeAssistantAnchor, focusedTurnId, projection.sessionId]);

  // 用户发新消息时，把这条 user msg 顶到视图上方（让下面的 streaming 内容有空间展开）
  // 现有 L76 effect 只 react to turnId 变化，supplement 模式（in-flight 追加 user msg
  // 到当前 turn）turnId 不变，不会触发 scroll。加这个 effect 监听最新 user node id：
  // - 新开 turn：latestUserNodeId 变（同时 turnId 也变，跟 L76 重复但 prev ref 防止重 scroll）
  // - supplement 追加：latestUserNodeId 变，但 turnId 不变 — 这是关键修复
  const latestUserNodeId = useMemo(() => {
    for (let i = projection.turns.length - 1; i >= 0; i--) {
      const nodes = projection.turns[i].nodes;
      for (let j = nodes.length - 1; j >= 0; j--) {
        if (nodes[j].type === 'user') return nodes[j].id;
      }
    }
    return null;
  }, [projection.turns]);

  const prevLatestUserIdRef = useRef<string | null>(null);
  const prevSessionIdForUserScrollRef = useRef<string | null>(null);

  useEffect(() => {
    // 切换会话：只 sync prev ref，不主动滚动（避免历史会话被强行 jump）
    if (prevSessionIdForUserScrollRef.current !== projection.sessionId) {
      prevSessionIdForUserScrollRef.current = projection.sessionId;
      prevLatestUserIdRef.current = latestUserNodeId;
      return;
    }
    if (!latestUserNodeId) return;
    if (prevLatestUserIdRef.current === latestUserNodeId) return;
    prevLatestUserIdRef.current = latestUserNodeId;
    keepActiveOutputVisibleRef.current = true;

    // 找到包含这条 user msg 的 turn index
    let targetIndex = -1;
    for (let i = projection.turns.length - 1; i >= 0; i--) {
      if (projection.turns[i].nodes.some((n) => n.id === latestUserNodeId)) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex < 0) return;

    // 下一帧 scroll，让 Virtuoso 先 render 新 item 再定位
    const frame = requestAnimationFrame(() => {
      virtuosoRef.current?.scrollToIndex({
        index: targetIndex,
        align: 'start',
        behavior: 'auto',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [latestUserNodeId, projection.sessionId, projection.turns]);

  useEffect(() => {
    if (!outputFollowRevision) return;
    if (outputFollowTurnIndex < 0) return;
    if (!keepActiveOutputVisibleRef.current) return;
    // 流式期间吸底只由 followOutput 驱动，这里再 scrollToIndex 会与之交替抢滚动；
    // 流式结束后的首次 revision 变化（status 翻转）仍走这里做 settle。
    if (outputFollowTurn?.status === 'streaming') return;
    if (isUserScrollSuppressed()) return;

    return scheduleAfterLayout(() => {
      if (isUserScrollSuppressed()) return;
      revealTurnEnd(virtuosoRef.current, scrollerElementRef.current, outputFollowTurnIndex, projectionTurnsRef.current.length);
    });
  }, [isUserScrollSuppressed, outputFollowRevision, outputFollowTurn?.status, outputFollowTurnIndex]);

  const scheduleActiveDisplayScroll = useCallback((turnIndex: number) => {
    if (!keepActiveOutputVisibleRef.current) return;
    // 流式跟随期间禁用：吸底只由 followOutput 驱动，80ms 节流的 scrollToIndex
    // 不再参与，避免与测量帧内吸底交替抢滚动
    if (outputFollowStreamingRef.current) return;
    if (isUserScrollSuppressed()) return;
    if (turnIndex !== outputFollowTurnIndex) return;
    if (activeDisplayScrollCancelRef.current) return;

    const delay = getActiveDisplayScrollDelay(
      activeDisplayScrollLastAtRef.current,
      Date.now(),
    );

    activeDisplayScrollCancelRef.current = scheduleAfterDelayAndLayout(
      () => {
        activeDisplayScrollCancelRef.current = null;
        if (!keepActiveOutputVisibleRef.current) return;
        if (outputFollowStreamingRef.current) return;
        if (isUserScrollSuppressed()) return;
        if (turnIndex !== outputFollowTurnIndex) return;
        activeDisplayScrollLastAtRef.current = Date.now();
        recordStreamingPerformanceCounter('stream.active_display_scroll');
        revealTurnEnd(virtuosoRef.current, scrollerElementRef.current, turnIndex, projectionTurnsRef.current.length);
      },
      delay,
    );
  }, [isUserScrollSuppressed, outputFollowTurnIndex]);

  useEffect(() => {
    const scroller = scrollerElement;
    const turnId = outputFollowTurn?.turnId;
    if (!scroller || !turnId || outputFollowTurnIndex < 0) return;
    if (typeof ResizeObserver !== 'function') return;

    // 只观察跟随中的活动 turn：其他已挂载 turn 的 resize 不应触发吸底调度。
    // 新追加的 turn 在本 effect 运行时 Virtuoso 还没把它渲染出来（先测量后挂载），滚出再滚回
    // 也会换成新元素——只查一次会让观察器整轮挂不上，停车后才长出来的授权卡按钮、错误卡、
    // 停住行就没人跟，下半截落在输入框后面（N-FIX-CHAT-BOTTOM-CARD-HIDDEN-UNDER-COMPOSER）。
    // 所以列表子项一变就重新对准当前那个元素。
    let target: HTMLElement | null = null;
    let lastHeight = 0;
    const observer = new ResizeObserver((entries) => {
      const nextHeight = entries[0]?.contentRect.height;
      if (nextHeight === undefined || nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (outputFollowStreamingRef.current) {
        if (keepActiveOutputVisibleRef.current && !isFollowReengageSuppressed()) {
          virtuosoRef.current?.autoscrollToBottom();
        }
        return;
      }
      scheduleActiveDisplayScroll(outputFollowTurnIndex);
    });
    const attach = () => {
      const next = scroller.querySelector<HTMLElement>(getTraceTurnSelector(turnId));
      if (next === target) return;
      if (target) observer.unobserve(target);
      target = next;
      if (!target) return;
      lastHeight = target.getBoundingClientRect().height;
      observer.observe(target);
    };
    attach();
    const itemList = scroller.querySelector('[data-testid="virtuoso-item-list"]');
    const remount = new MutationObserver(attach);
    if (itemList) remount.observe(itemList, { childList: true });
    return () => {
      remount.disconnect();
      observer.disconnect();
    };
  }, [isFollowReengageSuppressed, outputFollowTurn?.turnId, outputFollowTurnIndex, scheduleActiveDisplayScroll, scrollerElement]);

  useListResizeFollow({
    scroller: scrollerElement, virtuosoRef, projectionTurnsRef, keepActiveOutputVisibleRef,
    outputFollowStreamingRef, sessionEntrySettlingRef, historyPrependInProgressRef, isUserScrollSuppressed,
  });
  // toast 让位带长出时贴底列表同帧钉底（Virtuoso 不会因 Footer 变高自己滚），见该钩子注释。
  useToastReserveBottomKeep(scrollerElement);

  // 输入框变高（多行草稿、附件条、待决卡槽）会把消息区压矮：原本贴底的就重新落到底，
  // 末张卡不被吃掉；用户已上滚阅读（离底超出阈值+压缩量）时不动。
  useEffect(() => {
    const scroller = scrollerElement;
    if (!scroller || typeof ResizeObserver !== 'function') return;
    let lastHeight = scroller.clientHeight;
    const observer = new ResizeObserver(() => {
      const shrink = lastHeight - scroller.clientHeight;
      lastHeight = scroller.clientHeight;
      if (shrink <= 0 || !keepActiveOutputVisibleRef.current || isUserScrollSuppressed()) return;
      if (sessionEntrySettlingRef.current || historyPrependInProgressRef.current) return;
      if (!isScrollerNearBottom(scroller, 96 + shrink)) return;
      scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [isUserScrollSuppressed, scrollerElement]);

  // F3：活动流式 turn 的只增 min-height 锁。流式 overlay 的 live 节点在工具边界
  // 换 id 重挂载，turn 内部高度瞬时塌陷 → virtuoso 重测量把列表总高压到视口高、
  // scrollTop 被钳到 0，下一帧 followOutput 再拉回——这就是真机证据里每个工具边界
  // 一次 scrollTop→0 闪跳（f3-heightlog：scrollHeight 2795→602→2764 的瞬时塌陷）。
  // 锁定期间内部重挂载不再引起总高塌陷；turn 离开 streaming 即释放（折叠等正常
  // 收缩不受影响）。
  useEffect(() => {
    const scroller = scrollerElement;
    const turnId = outputFollowTurn?.turnId;
    if (!scroller || !turnId || outputFollowTurn?.status !== 'streaming') return;
    if (typeof ResizeObserver !== 'function') return;
    const el = scroller.querySelector<HTMLElement>(getTraceTurnSelector(turnId));
    if (!el) return;

    let lockedHeight = 0;
    const growLock = () => {
      const height = el.getBoundingClientRect().height;
      if (height > lockedHeight) {
        lockedHeight = height;
        el.style.minHeight = `${height}px`;
      }
    };
    growLock();
    const lockObserver = new ResizeObserver(growLock);
    lockObserver.observe(el);
    return () => {
      lockObserver.disconnect();
      el.style.minHeight = '';
    };
  }, [outputFollowTurn?.turnId, outputFollowTurn?.status, scrollerElement]);

  // Load older messages when scrolling to top
  const handleStartReached = useCallback(() => {
    if (!hasOlderMessages || isLoadingOlder || !onLoadOlder) return;
    onLoadOlder();
  }, [hasOlderMessages, isLoadingOlder, onLoadOlder]);

  // Keep bottom-follow opt-in; active/latest turns get their own top alignment.
  const followOutput = useCallback(
    (isAtBottom: boolean) => {
      if (historyPrependInProgressRef.current) return false;
      return shouldFollowTurnOutput(
        isAtBottom,
        hasOutputFollowTurnOutput && keepActiveOutputVisibleRef.current,
        isFollowReengageSuppressed(),
      );
    },
    [hasOutputFollowTurnOutput, isFollowReengageSuppressed],
  );

  // 一键回到底部并恢复跟随；抵达底部后 atBottomStateChange 会重新置位 keepActiveOutputVisible
  const handleJumpToBottom = useCallback(() => {
    const lastIndex = projection.turns.length - 1;
    if (lastIndex < 0) return;
    userScrollSuppressUntilRef.current = 0;
    userScrollLastInteractionAtRef.current = 0;
    keepActiveOutputVisibleRef.current = true;
    virtuosoRef.current?.scrollToIndex({ index: lastIndex, align: 'end', behavior: 'auto' });
    virtuosoRef.current?.autoscrollToBottom();
    activeDisplayScrollCancelRef.current?.();
    startBottomSettlement({
      turnsAtJump: projection.turns,
      projectionTurnsRef,
      scrollerElementRef,
      keepActiveOutputVisibleRef,
      activeDisplayScrollCancelRef,
    });
  }, [projection.turns]);

  // 用户点发送：不管停在哪、会话是否刚打开，都立刻落底，让刚发的消息和「正在发送」行可见。
  // 用户消息要等后端接收才进投影（停车中再发、发送卡住时会晚很久），下面 latestUserNodeId
  // 的顶置管不到发送这一刻（N-FIX-CHAT-BOTTOM-CARD-HIDDEN-UNDER-COMPOSER 真机返修）。
  const lastUserSendAtRef = useRef(userSendAt);
  useEffect(() => {
    if (userSendAt === null || userSendAt === lastUserSendAtRef.current) return;
    lastUserSendAtRef.current = userSendAt;
    handleJumpToBottom();
  }, [handleJumpToBottom, userSendAt]);

  const { handleRailJump, handleRailNodeJump, expansionRequest } = useTurnRailJump({
    sessionId: projection.sessionId, turnsRef: projectionTurnsRef, virtuosoRef,
    scrollerRef: scrollerElementRef, followRef: keepActiveOutputVisibleRef,
    cancelRef: activeDisplayScrollCancelRef, nodeSelector: getTraceNodeSelector,
  });

  const firstConversationTurnIndex = useMemo(
    () => projection.turns.findIndex((turn) => !turn.standalone),
    [projection.turns],
  );
  const itemContent = useCallback(
    (virtuosoIndex: number, turn: TraceTurn) => {
      const index = virtuosoIndex - firstItemIndex;
      if (!turn) return null;

      const isLast = index === getLastConversationTurnIndex(projection.turns);
      const isStreaming = !turn.standalone && index === projection.activeTurnIndex;
      const shouldFollowOutput = index === outputFollowTurnIndex;
      const { hasSearchMatch, isActiveMatchTurn } = turnSearchMatchFlags(turn, searchMatches, activeMatchIndex);
      const exposesSessionRuntime = isLast || isStreaming;
      const previousTurn = getPreviousConversationTurn(projection.turns, index);

      return (
        <div className="w-full chat-col-pad" data-trace-turn-id={turn.turnId}>
          <div className="max-w-3xl mx-auto">
            <TurnCard
              key={turn.turnId}
              turn={turn}
              sessionId={projection.sessionId}
              defaultExpanded={isStreaming || (isLast && workDetailPolicy.keepLastTurnOpen)}
              forceExpanded={hasSearchMatch}
              expandRequest={[launchExpansion, expansionRequest].find((request) => request?.turnId === turn.turnId)}
              highlightActive={isActiveMatchTurn}
              isActiveTurn={isStreaming}
              isLastTurn={isLast}
              nextTurnStartTime={isLast ? undefined : projection.turns.slice(index + 1).find((next) => !next.standalone)?.startTime}
              sessionStatus={exposesSessionRuntime ? sessionStatus : null}
              isSessionProcessing={exposesSessionRuntime ? isProjectionSessionProcessing : false}
              streamSnapshot={projectionStreamSnapshot}
              showSeparator={!turn.standalone && shouldShowTurnTimeSeparator(previousTurn, turn)}
              onStreamingDisplayUpdate={
                shouldFollowOutput ? () => scheduleActiveDisplayScroll(index) : undefined
              }
              onRewindUserPrompt={onRewindUserPrompt}
              beforeUserMessage={index === 0 ? beforeFirstUserMessage : undefined}
              afterUserMessage={index === firstConversationTurnIndex ? afterFirstUserMessage : undefined}
              suppressBusySignal={isStreaming && suppressActiveBusySignal}
            />
            {!turn.standalone && <TurnBrowserActivity conversationId={projection.sessionId} turn={turn} turns={projection.turns} />}
            {!turn.standalone && <ConversationTurnTailSlot
              sessionId={projection.sessionId}
              turnId={turn.turnId}
            />}
          </div>
        </div>
      );
    },
    [activeMatchIndex, afterFirstUserMessage, beforeFirstUserMessage, expansionRequest, firstConversationTurnIndex, firstItemIndex, isProjectionSessionProcessing, launchExpansion, onRewindUserPrompt, outputFollowTurnIndex, projection.activeTurnIndex, projection.sessionId, projection.turns, projectionStreamSnapshot, scheduleActiveDisplayScroll, searchMatches, sessionStatus, suppressActiveBusySignal, workDetailPolicy],
  );

  // Header: load-older indicator
  const Header = useCallback(() => {
    if (!hasOlderMessages) return null;
    return (
      <div className="flex justify-center py-3 text-zinc-500 text-sm">
        {isLoadingOlder ? t.traceView.loadingOlder : t.traceView.scrollToLoadMore}
      </div>
    );
  }, [hasOlderMessages, isLoadingOlder, t]);

  // Footer 只保留呼吸间距；待决权限在 DecisionSlot，已决结果归属到对应工具步骤旁。
  // 高度另吃 --toast-reserve（ToastContainer 发布，无 toast 时 0px）：toast 显示期间
  // 把末条消息的操作行顶到 toast 上缘之上，不被底部居中的全局 toast 盖住。
  const Footer = useCallback(() => (
    <div aria-hidden="true" style={{ height: 'calc(1.5rem + var(--toast-reserve, 0px))' }} />
  ), []);

  return (
    <SessionModelsContext.Provider value={sessionModels}>
    <SearchToolRevealProvider turns={projection.turns} activeMatch={searchMatches[activeMatchIndex]}>
    <ConversationTurnTailSlotHost />
    <div className="relative h-full min-h-0 @container" data-virtuoso-first-item-index={firstItemIndex}>
      <Virtuoso
        // key=sessionId：切换会话时重挂载，使 initialTopMostItemIndex 对每个会话都生效
        ref={virtuosoRef}
        key={projection.sessionId}
        role="log"
        aria-live="polite"
        aria-label={t.traceView.conversationLog}
        // 入场隐藏只藏内容（opacity-0 + 子层 invisible），滚动容器本身仍可命中：容器若 visibility:hidden，
        // 列表显示前的滚轮/触摸落到外层 div，入场取消监听收不到、原生滚动也滚不到它，上翻被吞、揭示后停在底部。
        className={`h-full min-h-0 pt-3 pb-0 overflow-x-hidden chat-scroll-fade${railItems.length >= TURN_RAIL_MIN_TURNS ? ' @min-[640px]:[scrollbar-width:none] @min-[640px]:[&::-webkit-scrollbar]:hidden' : ''}${entryHidden ? ' opacity-0 [&>*]:invisible' : ' [&_[data-testid="virtuoso-item-list"]]:!visible'}`}
        scrollerRef={handleScrollerRef}
        data={projection.turns}
        firstItemIndex={firstItemIndex}
        itemContent={itemContent}
        // 有激活的搜索命中时不跟随：followOutput 只要不是 false，Virtuoso 就会在列表变高时自行
        // 落底（不经我们的回调，真跑：命中居中后 100ms 被它拉到底），停在命中上直到搜索清空。
        followOutput={searchMatches.length > 0 || revealingLaunch ? false : followOutput}
        atBottomStateChange={(atBottom) => {
          const scroller = scrollerElementRef.current;
          const atBottomOrFits = atBottom || Boolean(
            scroller && scroller.scrollHeight > 0
            && (scroller.scrollHeight <= scroller.clientHeight || isScrollerNearBottom(scroller)),
          );
          if (!sessionEntrySettlingRef.current) setIsAtBottom(atBottomOrFits);
          if (atBottom && !historyPrependInProgressRef.current && !isUserScrollSuppressed()) {
            keepActiveOutputVisibleRef.current = true;
            const turnId = outputFollowTurn?.turnId ?? projection.turns[getLastConversationTurnIndex(projection.turns)]?.turnId;
            if (turnId && !sessionEntrySettlingRef.current) updateFollowedOutputTurnId(turnId);
          }
        }}
        atBottomThreshold={96}
        rangeChanged={reportVisibleRange}
        // 进入/切换会话首帧即底部：定位到最后一条内容的末尾（而非 focused turn
        // 的顶部——末轮长于一屏时顶置会让用户落在中段）。behavior:'auto' 无动画。
        initialTopMostItemIndex={projection.turns.length > 0
          ? { index: 'LAST' as const, align: 'end' as const, behavior: 'auto' as const }
          : undefined}
        // B1-R·R4：不开 alignToBottom。它给列表容器 marginTop:auto，把不满一屏的
        // 短内容整体压到底部（紧贴 composer、上方大片空白）；去掉后短内容自然顶对齐。
        // 长会话再由 useSessionEntryScroll 结算后续测量漂移；短内容保持顶对齐。
        startReached={handleStartReached}
        overscan={300}
        increaseViewportBy={{ top: 600, bottom: 200 }}
        defaultItemHeight={80}
        components={{
          Header,
          Footer,
        }}
      />
      {showJumpToBottom && projection.turns.length > 0 && (
        <button
          type="button"
          onClick={handleJumpToBottom}
          aria-label={t.traceView.jumpToBottom}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex items-center justify-center w-9 h-9 rounded-full bg-zinc-800/80 hover:bg-zinc-700/90 border border-zinc-600/50 text-zinc-200 shadow-lg backdrop-blur-sm transition-colors animate-fade-in"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}
      <TurnRail items={railItems} activeTurnId={railActiveTurnId} onJump={handleRailJump} onJumpToNode={handleRailNodeJump} />
    </div>
    </SearchToolRevealProvider>
    </SessionModelsContext.Provider>
  );
};
