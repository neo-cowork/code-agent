import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { PreMountEntryWheel, WHEEL_LINE_PX } from './preMountEntryWheel';
import type { VirtuosoHandle } from 'react-virtuoso';
import { useEntryWheelGap } from './useEntryWheelGap';
import type { TraceTurn } from '@shared/contract/trace';
import { readToastReserve, subscribeToastReserveChange } from '../../toastReserve';

export function scheduleAfterLayout(callback: () => void): () => void {
  if (typeof requestAnimationFrame !== 'function') {
    const timer = setTimeout(callback, 0);
    return () => clearTimeout(timer);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(callback, 0);
  });

  return () => {
    cancelAnimationFrame(frame);
    if (timer !== null) clearTimeout(timer);
  };
}

export function isScrollerNearBottom(
  scroller: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
  threshold = 96,
): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= threshold;
}

/**
 * 把跟随中的 turn 末尾露出来。它是列表最后一项时直接落到真实底部（含 Footer 呼吸间距）：
 * scrollToIndex(align:'end') 按 Virtuoso 自己量的项高对齐，末张卡的外边距和 Footer 落在视口外，
 * 停车后的授权卡按钮露半截又不到「回到底部」的阈值（N-FIX-CHAT-BOTTOM-CARD-HIDDEN-UNDER-COMPOSER）。
 */
export function revealTurnEnd(
  virtuoso: Pick<VirtuosoHandle, 'scrollToIndex'> | null,
  scroller: Pick<HTMLElement, 'scrollTop' | 'scrollHeight'> | null,
  turnIndex: number,
  turnCount: number,
): void {
  if (scroller && turnIndex === turnCount - 1) {
    scroller.scrollTop = scroller.scrollHeight;
    return;
  }
  virtuoso?.scrollToIndex({ index: turnIndex, align: 'end', behavior: 'auto' });
}

/**
 * 结束 Virtuoso 在途的 scrollToIndex 重试：初始定位（initialTopMostItemIndex）和落底结算开头那次 scrollToIndex
 * 在列表尺寸刷新后 150ms 内会重滚到目标，用户入场期刚上翻的位置被拽回底部。Virtuoso 没有取消接口；对当前
 * scrollTop 发一次 smooth scrollToIndex（第 0 项起点恒为 0，偏移扣掉 Virtuoso 按 Math.round(rect.height) 量的
 * Header 高），目标等于当前位置时它当场判到达、清掉在途重试，不留新的粘滞目标。
 */
function releaseVirtuosoScrollTarget(
  virtuoso: Pick<VirtuosoHandle, 'scrollToIndex'> | null,
  scroller: HTMLElement,
): void {
  const header = scroller.querySelector('[data-testid="virtuoso-item-list"]')?.previousElementSibling;
  const headerHeight = header ? Math.round(header.getBoundingClientRect().height) : 0;
  virtuoso?.scrollToIndex({ index: 0, align: 'start', offset: scroller.scrollTop - headerHeight, behavior: 'smooth' });
}

// 末尾内容超出 Footer 呼吸带（h-6）再多 8px 被挡在可视区下方，就算「下面还有」。
const HIDDEN_BELOW_TOLERANCE_PX = 32;

/**
 * 末尾内容是否真被挡在可视区下方。Virtuoso 的 96px「在底部」阈值会把几十像素的差距藏起来：
 * 卡底和按钮被裁，却不出「回到底部」，用户不知道下面还有东西（真机第二轮）。
 */
export function isContentHiddenBelow(
  scroller: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > HIDDEN_BELOW_TOLERANCE_PX;
}

/** 滚动或列表/视口尺寸变化后（每帧至多一次）回调，供「回到底部」按真实几何重算。 */
export function useScrollGeometryChange(scroller: HTMLElement | null, onChange: () => void): void {
  useEffect(() => {
    if (!scroller) return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(() => { frame = null; onChange(); });
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(scroller);
    const itemList = scroller.querySelector('[data-testid="virtuoso-item-list"]');
    if (itemList) observer?.observe(itemList);
    scroller.addEventListener('scroll', schedule, { passive: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      scroller.removeEventListener('scroll', schedule);
    };
  }, [onChange, scroller]);
}

// 用户在列表里按过指针（展开/折叠、拖滚动条）后这段时间内，列表变高变矮都不追底，免得点开的内容被顶走。
const LIST_GROWTH_AFTER_POINTER_PAUSE_MS = 1000;

interface ListResizeFollowOptions {
  scroller: HTMLElement | null;
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  projectionTurnsRef: RefObject<TraceTurn[]>;
  keepActiveOutputVisibleRef: RefObject<boolean>;
  outputFollowStreamingRef: RefObject<boolean>;
  sessionEntrySettlingRef: RefObject<boolean>;
  historyPrependInProgressRef: RefObject<boolean>;
  isUserScrollSuppressed: () => boolean;
}

/**
 * 非流式贴底跟随时，列表里任何一轮晚到的高度变化（会话首开后授权卡按钮、content-visibility
 * 落定的真实排版、图片/代码块）都要重新落底：只盯跟随轮会让会话首开停在中间，列表变矮时
 * Virtuoso 的补偿也可能把视口留在离底一两百像素处。流式期间不参与（仍只盯活动轮，防抖动）；
 * 用户按着/刚松开指针（展开折叠、拖滚动条）或本来就离底很远时不动。
 * 不经跟随轮登记（会话首开时它为空，补登记要多一次 React commit，perf-journey 棘轮不收）。
 */
export function useListResizeFollow({
  scroller, virtuosoRef, projectionTurnsRef, keepActiveOutputVisibleRef,
  outputFollowStreamingRef, sessionEntrySettlingRef, historyPrependInProgressRef, isUserScrollSuppressed,
}: ListResizeFollowOptions): void {
  useEffect(() => {
    const itemList = scroller?.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
    if (!scroller || !itemList || typeof ResizeObserver !== 'function') return;
    let lastHeight = itemList.getBoundingClientRect().height;
    let pointerDown = false;
    let pointerUpAt = 0;
    let cancelReveal: (() => void) | null = null;
    const onPointerDown = () => { pointerDown = true; };
    const onPointerUp = () => { pointerDown = false; pointerUpAt = Date.now(); };
    const observer = new ResizeObserver(() => {
      const height = itemList.getBoundingClientRect().height;
      const delta = Math.abs(height - lastHeight);
      lastHeight = height;
      if (delta === 0 || outputFollowStreamingRef.current) return;
      if (!keepActiveOutputVisibleRef.current || isUserScrollSuppressed()) return;
      if (!isScrollerNearBottom(scroller, 96 + delta)) return;
      if (cancelReveal) return;
      // 等 Virtuoso 这一轮测量补偿做完再落底，否则补偿会把视口又挪走。
      cancelReveal = scheduleAfterLayout(() => {
        cancelReveal = null;
        if (pointerDown || Date.now() - pointerUpAt < LIST_GROWTH_AFTER_POINTER_PAUSE_MS) return;
        if (!keepActiveOutputVisibleRef.current || isUserScrollSuppressed()) return;
        // 入场结算/历史前插期间由它们自己定位，这里不插手。
        if (sessionEntrySettlingRef.current || historyPrependInProgressRef.current) return;
        const turns = projectionTurnsRef.current;
        revealTurnEnd(virtuosoRef.current, scroller, turns.length - 1, turns.length);
      });
    });
    observer.observe(itemList);
    scroller.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    return () => {
      cancelReveal?.();
      observer.disconnect();
      scroller.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
    };
  }, [historyPrependInProgressRef, isUserScrollSuppressed, keepActiveOutputVisibleRef, outputFollowStreamingRef,
    projectionTurnsRef, scroller, sessionEntrySettlingRef, virtuosoRef]);
}

// 亚像素容差：贴底距离比较吸收换行/缩放的小数残差。
const TOAST_RESERVE_SUBPIXEL_TOLERANCE_PX = 8;
// 钉底帧循环上限，与 startBottomSettlement 的 60 帧同档。
const TOAST_RESERVE_PIN_MAX_FRAMES = 60;

/**
 * toast 让位钉底：--toast-reserve 增长（全局 toast 出现/叠高）时，贴底跟随中的
 * 列表要把长出的 Footer 让位带滚出视口，末条消息的操作行才不会被 toast 盖住。
 * Virtuoso 只在条目数变化时经 followOutput 重新钉底，Footer 变高既不触发它的
 * 重新钉底、也不在 item-list 里（useListResizeFollow 的 ResizeObserver 看不见），
 * 不主动滚列表就停原地。事件与变量写入同帧到达，此刻读 scroller.scrollHeight
 * 已含新 Footer 高（同步重排），先同步落底一次；但 Virtuoso 随后几帧的测量补偿
 * 会把视口再挪回去（useListResizeFollow 注释里的同类坑），所以还要逐帧落底直到
 * 几何稳定（同 startBottomSettlement 的思路）。贴底判据 = 离底距离 ≤ 本次增量
 * （增量前贴底）+ 同拍视口收缩 + 亚像素容差：toast 到来常与 composer 变高同拍
 * （如上传失败 chip），视口变矮会让距离叠上收缩量，不吃进去会被误判成「用户已
 * 上滚」而放弃钉底。用户真上滚（离底更远）仍不动；帧循环里发现视口被拽离底部
 * 也立即停。回落（toast 消失）反向同理：浏览器钳底后 Virtuoso 对 Footer 变矮的
 * 补偿会把视口上挪，仍贴底时同样逐帧守底；用户已上滚则不拽回。
 */
export function useToastReserveBottomKeep(scroller: HTMLElement | null): void {
  const prevReserveRef = useRef(0);
  useEffect(() => {
    if (!scroller) return;
    // 列表可能在 toast 已显示时才挂上（切会话/空会话刚出消息）：delta 要从当前占位起算。
    prevReserveRef.current = readToastReserve();
    // 持续记着最近一次已知的视口高：ResizeObserver 回调在变化发生后才送达，
    // 事件到达的同一帧里它还握着收缩前的值，恰好就是「同拍收缩量」的来源。
    const lastClientHeightRef = { current: scroller.clientHeight };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        lastClientHeightRef.current = scroller.clientHeight;
      });
      observer.observe(scroller);
    }
    const unsubscribe = subscribeToastReserveChange((reserve) => {
      const delta = reserve - prevReserveRef.current;
      const viewportShrink = Math.max(0, lastClientHeightRef.current - scroller.clientHeight);
      prevReserveRef.current = reserve;
      if (delta === 0) return;
      if (delta > 0) {
        if (!isScrollerNearBottom(
          scroller,
          delta + viewportShrink + TOAST_RESERVE_SUBPIXEL_TOLERANCE_PX,
        )) return;
        scroller.scrollTop = scroller.scrollHeight;
      } else {
        // 回落（toast 消失）：浏览器会把 scrollTop 钳到新底，但 Virtuoso 对 Footer
        // 变矮的测量补偿随后又把视口上挪，末条内容被留在底缘之下。只在确实还
        //贴底（钳过之后）时逐帧守底；用户已上滚阅读（离底超出容差）不拽回。
        if (!isScrollerNearBottom(scroller, viewportShrink + TOAST_RESERVE_SUBPIXEL_TOLERANCE_PX)) return;
      }
      if (typeof requestAnimationFrame !== 'function') return;
      let frames = 0;
      let stableFrames = 0;
      let lastScrollHeight = -1;
      const pin = () => {
        scroller.scrollTop = scroller.scrollHeight;
        const settled = scroller.scrollHeight === lastScrollHeight
          && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
        stableFrames = settled ? stableFrames + 1 : 0;
        lastScrollHeight = scroller.scrollHeight;
        frames += 1;
        const movedAway = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
          > TOAST_RESERVE_SUBPIXEL_TOLERANCE_PX;
        if (movedAway || frames >= TOAST_RESERVE_PIN_MAX_FRAMES || stableFrames >= SETTLE_STABLE_FRAMES) return;
        requestAnimationFrame(pin);
      };
      requestAnimationFrame(pin);
    });
    return () => {
      unsubscribe();
      observer?.disconnect();
    };
  }, [scroller]);
}

// scroller 还没量出尺寸时无从判断，返回 null 表示保持现状，不要硬猜。
function computeScrollerAtBottom(
  scroller: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'> | null,
): boolean | null {
  if (!scroller || scroller.scrollHeight <= 0) return null;
  return scroller.scrollHeight <= scroller.clientHeight || isScrollerNearBottom(scroller);
}

const SETTLE_STABLE_FRAMES = 16;
/** 兜底：入场结算任何路径都没走到揭示时，最迟这么久后强制显示列表，避免空白。 */
const ENTRY_REVEAL_FAILSAFE_MS = 2000;

interface BottomSettlementOptions {
  turnsAtJump: TraceTurn[];
  projectionTurnsRef: RefObject<TraceTurn[]>;
  scrollerElementRef: RefObject<HTMLElement | null>;
  keepActiveOutputVisibleRef: RefObject<boolean>;
  activeDisplayScrollCancelRef: RefObject<(() => void) | null>;
  shouldContinue?: () => boolean;
  onSettled?: () => void;
  onCancel?: () => void;
}

/**
 * 落底结算只在「轮」真的变了（新增/减少一轮、末轮换了）时让位。冷启动水合会把同样内容的
 * 投影重建好几次（新数组引用），按引用比会把结算半路掐断，会话首开停在离底几十到一两百像素
 * 处（N-FIX-CHAT-BOTTOM-CARD-HIDDEN-UNDER-COMPOSER 真机第二轮）。
 */
function isSameTurnList(current: readonly TraceTurn[], atJump: readonly TraceTurn[]): boolean {
  return current === atJump
    || (current.length === atJump.length && current.at(-1)?.turnId === atJump.at(-1)?.turnId);
}

export function startBottomSettlement({
  turnsAtJump,
  projectionTurnsRef,
  scrollerElementRef,
  keepActiveOutputVisibleRef,
  activeDisplayScrollCancelRef,
  shouldContinue = () => true,
  onSettled = () => undefined,
  onCancel = () => undefined,
}: BottomSettlementOptions): void {
  let remainingFrames = 60;
  let stableFrames = 0;
  let lastScrollHeight = -1;
  let settled = false;
  let frame: number | ReturnType<typeof setTimeout> | null = null;
  const cancelSettlement = () => {
    if (frame !== null) {
      if (typeof cancelAnimationFrame === 'function' && typeof frame === 'number') {
        cancelAnimationFrame(frame);
      } else {
        clearTimeout(frame);
      }
    }
    frame = null;
    if (activeDisplayScrollCancelRef.current === cancelSettlement) {
      activeDisplayScrollCancelRef.current = null;
    }
    if (!settled) onCancel();
  };
  const settleBottom = () => {
    frame = null;
    if (
      !isSameTurnList(projectionTurnsRef.current, turnsAtJump)
      || !keepActiveOutputVisibleRef.current
      || !shouldContinue()
    ) {
      cancelSettlement();
      return;
    }
    const scroller = scrollerElementRef.current;
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      const atBottom = scroller.scrollHeight === lastScrollHeight
        && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
      stableFrames = atBottom ? stableFrames + 1 : 0;
      lastScrollHeight = scroller.scrollHeight;
    }
    remainingFrames -= 1;
    if (remainingFrames <= 0 || stableFrames >= SETTLE_STABLE_FRAMES) {
      settled = true;
      onSettled();
      cancelSettlement();
      return;
    }
    frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(settleBottom)
      : setTimeout(settleBottom, 16);
  };
  activeDisplayScrollCancelRef.current = cancelSettlement;
  frame = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(settleBottom)
    : setTimeout(settleBottom, 16);
}

interface SessionEntryScrollState {
  sessionId: string;
  hasTurns: boolean;
  pending: boolean;
  resetBottom: boolean;
  interactionAt: number;
  /** 列表隐藏期吸收的滚轮净位移（px，负为往上），落底收敛后相对底部补上。 */
  deferredScrollPx: number;
}

export interface SessionEntryScroll {
  noteRange: () => void;
  /** 入场结算收敛前为 true，调用方据此隐藏列表。 */
  entryHidden: boolean;
}

interface SessionEntryScrollOptions {
  sessionId: string;
  turns: TraceTurn[];
  projectionTurnsRef: RefObject<TraceTurn[]>;
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  scrollerElementRef: RefObject<HTMLElement | null>;
  outputFollowStreamingRef: RefObject<boolean>;
  keepActiveOutputVisibleRef: RefObject<boolean>;
  activeDisplayScrollCancelRef: RefObject<(() => void) | null>;
  sessionEntrySettlingRef: RefObject<boolean>;
  userScrollLastInteractionAtRef: RefObject<number>;
  setIsAtBottom: Dispatch<SetStateAction<boolean>>;
  /** 有激活的搜索命中（侧栏/跨会话命中跳转进会话）：入场不落底，落点归命中 settlement。 */
  searchLandingActive: boolean;
}

export function useSessionEntryScroll({
  sessionId,
  turns,
  projectionTurnsRef,
  virtuosoRef,
  scrollerElementRef,
  outputFollowStreamingRef,
  keepActiveOutputVisibleRef,
  activeDisplayScrollCancelRef,
  sessionEntrySettlingRef,
  userScrollLastInteractionAtRef,
  setIsAtBottom,
  searchLandingActive,
}: SessionEntryScrollOptions): SessionEntryScroll {
  // 命中 settlement 落定后入场的 range 回报才到（真跑：命中已居中，6ms 后落底把它推出视口），
  // 所以按回报时刻的实况判，不按启动顺序。
  const searchLandingRef = useRef(searchLandingActive);
  searchLandingRef.current = searchLandingActive;
  // 长会话首帧由 Virtuoso 按预估高度（defaultItemHeight）定位，真实行高测出后才收敛到底部，
  // 期间用户会看到中段内容再滑到底。入场结算收敛前把列表隐藏（仍参与布局与测量），收敛/取消后揭示。
  // 单轮会话（例如新会话刚发出第一条消息或刚点停止）只有 1 项，不存在多轮高度估算跳动，不得隐藏。
  const [revealedSessionId, setRevealedSessionId] = useState<string | null>(null);
  const entryHidden = turns.length > 1 && revealedSessionId !== sessionId;
  const reveal = useCallback(() => setRevealedSessionId(sessionId), [sessionId]);
  useEffect(() => {
    if (!entryHidden) return;
    const timer = setTimeout(reveal, ENTRY_REVEAL_FAILSAFE_MS);
    return () => clearTimeout(timer);
  }, [entryHidden, reveal]);

  const entryRef = useRef<SessionEntryScrollState>({
    sessionId,
    hasTurns: turns.length > 0,
    pending: turns.length > 0,
    resetBottom: false,
    interactionAt: userScrollLastInteractionAtRef.current,
    deferredScrollPx: 0,
  });
  const entry = entryRef.current;
  if (entry.sessionId !== sessionId) {
    entryRef.current = {
      sessionId,
      hasTurns: turns.length > 0,
      pending: turns.length > 0,
      resetBottom: false,
      interactionAt: userScrollLastInteractionAtRef.current,
      deferredScrollPx: 0,
    };
  } else if (!entry.hasTurns && turns.length > 0) {
    entry.hasTurns = true;
    entry.pending = true;
    entry.resetBottom = true;
    entry.deferredScrollPx = 0;
  }
  const currentEntry = entryRef.current;
  const wheel = useContext(PreMountEntryWheel);
  const hasTurns = turns.length > 0;
  // Consume only on commit so a discarded render cannot lose the input.
  useLayoutEffect(() => {
    if (!hasTurns || wheel?.sessionId !== sessionId) return;
    currentEntry.deferredScrollPx += wheel.pixels;
    wheel.pixels = 0;
  }, [currentEntry, hasTurns, sessionId, wheel]);
  if (turns.length === 0) {
    currentEntry.pending = false;
    currentEntry.resetBottom = false;
    sessionEntrySettlingRef.current = false;
  } else if (currentEntry.pending) {
    sessionEntrySettlingRef.current = true;
  }

  // 入场 pending 期间 sessionEntrySettlingRef 屏蔽了 Virtuoso 的 atBottomStateChange，
  // 而它只在状态变化时发出——被吞掉的 false 不会重发。凡 pending/结算结束却没落到底部
  // 的路径都必须按 scroller 实况重算一次，否则 isAtBottom 卡在过期的 true，按钮消失。
  const setIsAtBottomFromScroller = useCallback(() => {
    const atBottom = computeScrollerAtBottom(scrollerElementRef.current);
    if (atBottom !== null) setIsAtBottom(atBottom);
  }, [scrollerElementRef, setIsAtBottom]);

  const scrollerElement = scrollerElementRef.current;
  const trackDeferredGap = useEntryWheelGap(scrollerElement, outputFollowStreamingRef);
  // 列表隐藏、落底还没收敛时，打在滚动容器上的滚轮和触摸先不交给后面的监听：那些监听把任何 wheel / touchmove
  // 当成用户接管，取消尚未收敛的落底并关掉跟随（本钩子的 cancelPending，以及 TurnBasedTraceView 的
  // handleWheel / handleTouchMove）。落底帧循环一停，晚到的高度不再补落底，末条就停在离底几十到一两百像素。
  // 纵向滚轮记下净位移，收敛后相对底部补上（见 onSettled）；ctrl 是缩放、deltaY 为 0 是纯水平滚轮、触摸
  // 不是可见内容上的阅读，只截住、不记位移，落底照常收敛、跟随保持开。capture 保证先跑。脚本派发的事件
  // （isTrusted 为 false）不吸收，照旧算接管。
  useEffect(() => {
    if (!entryHidden || !scrollerElement) return;
    const absorbWheel = (event: WheelEvent) => {
      if (!event.isTrusted || !sessionEntrySettlingRef.current) return;
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
      if (event.ctrlKey || event.deltaY === 0) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scrollerElement.clientHeight : 1;
      entryRef.current.deferredScrollPx += event.deltaY * unit;
    };
    const absorbTouchMove = (event: TouchEvent) => {
      if (!event.isTrusted || !sessionEntrySettlingRef.current) return;
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
    };
    scrollerElement.addEventListener('wheel', absorbWheel, { capture: true, passive: false });
    scrollerElement.addEventListener('touchmove', absorbTouchMove, { capture: true, passive: false });
    return () => {
      scrollerElement.removeEventListener('wheel', absorbWheel, { capture: true });
      scrollerElement.removeEventListener('touchmove', absorbTouchMove, { capture: true });
    };
  }, [entryHidden, scrollerElement, sessionEntrySettlingRef]);

  useEffect(() => {
    if (!currentEntry.pending || !scrollerElement) return;
    const cancelPending = () => {
      // pending 结束后监听器可能仍挂着（deps 不含 pending），这里挡掉，避免干扰结算期状态。
      if (!currentEntry.pending) return;
      currentEntry.pending = false;
      currentEntry.resetBottom = false;
      sessionEntrySettlingRef.current = false;
      setIsAtBottomFromScroller();
      reveal();
    };
    scrollerElement.addEventListener('wheel', cancelPending, { passive: true });
    scrollerElement.addEventListener('touchmove', cancelPending, { passive: true });
    scrollerElement.addEventListener('keydown', cancelPending);
    return () => {
      scrollerElement.removeEventListener('wheel', cancelPending);
      scrollerElement.removeEventListener('touchmove', cancelPending);
      scrollerElement.removeEventListener('keydown', cancelPending);
    };
  }, [currentEntry, reveal, scrollerElement, sessionEntrySettlingRef, setIsAtBottomFromScroller, turns.length]);

  const previousSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) return;
    previousSessionIdRef.current = sessionId;
    setIsAtBottom(true);
  }, [sessionId, setIsAtBottom]);

  const noteRange = useCallback(() => {
    const entry = entryRef.current;
    if (!entry.pending || entry.sessionId !== sessionId) return;
    entry.pending = false;
    sessionEntrySettlingRef.current = false;
    // 先按 scroller 实况重算：下面的早退路径（流式跟随、用户已滚动、投影还没建好）
    // 不再强置 true，用户在 pending 期间的滚动不会被过期 isAtBottom 吞掉。
    setIsAtBottomFromScroller();
    if (projectionTurnsRef.current.length === 0) {
      reveal();
      return;
    }
    entry.resetBottom = false;
    if (outputFollowStreamingRef.current || searchLandingRef.current || userScrollLastInteractionAtRef.current !== entry.interactionAt) {
      reveal();
      return;
    }
    const lastIndex = projectionTurnsRef.current.length - 1;
    if (lastIndex < 0) {
      reveal();
      return;
    }
    sessionEntrySettlingRef.current = true;
    // 结算期间 atBottomStateChange 被屏蔽；入场前 Virtuoso 可能已报过“不在底部”，
    // 这里先置位，避免估算高度阶段闪出“回到底部”按钮。用户滚动取消时由 onCancel 重算。
    setIsAtBottom(true);

    scheduleAfterLayout(() => {
      // 会话已切换：settling 归新会话的渲染入口管，过期的帧不许碰它。
      if (entryRef.current !== entry) return;
      if (outputFollowStreamingRef.current || searchLandingRef.current || userScrollLastInteractionAtRef.current !== entry.interactionAt) {
        sessionEntrySettlingRef.current = false;
        setIsAtBottomFromScroller();
        reveal();
        return;
      }
      keepActiveOutputVisibleRef.current = true;
      virtuosoRef.current?.scrollToIndex({ index: lastIndex, align: 'end', behavior: 'auto' });
      activeDisplayScrollCancelRef.current?.();
      startBottomSettlement({
        turnsAtJump: projectionTurnsRef.current,
        projectionTurnsRef,
        scrollerElementRef,
        keepActiveOutputVisibleRef,
        activeDisplayScrollCancelRef,
        shouldContinue: () => (
          entryRef.current === entry
          && !outputFollowStreamingRef.current
          && userScrollLastInteractionAtRef.current === entry.interactionAt
        ),
        onSettled: () => {
          sessionEntrySettlingRef.current = false;
          // 隐藏期吸收的上翻在这里补上：相对真实底部上移并停止跟随，否则晚到的高度变化又把它拽回底部。
          const scroller = scrollerElementRef.current;
          const deferred = entry.deferredScrollPx;
          entry.deferredScrollPx = 0;
          if (scroller && deferred < 0) {
            releaseVirtuosoScrollTarget(virtuosoRef.current, scroller);
            keepActiveOutputVisibleRef.current = false;
            scroller.scrollTop = Math.max(0, scroller.scrollTop + deferred);
            trackDeferredGap.current?.();
            setIsAtBottomFromScroller();
          } else {
            setIsAtBottom(true);
          }
          reveal();
        },
        onCancel: () => {
          sessionEntrySettlingRef.current = false;
          setIsAtBottomFromScroller();
          reveal();
        },
      });
    });
  }, [trackDeferredGap, reveal, projectionTurnsRef, sessionId, setIsAtBottom, setIsAtBottomFromScroller, userScrollLastInteractionAtRef, outputFollowStreamingRef, keepActiveOutputVisibleRef, virtuosoRef, scrollerElementRef, activeDisplayScrollCancelRef, sessionEntrySettlingRef]);
  return { noteRange, entryHidden };
}
