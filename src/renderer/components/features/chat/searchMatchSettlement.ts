// 搜索/跳转命中的滚动 settlement（N-MEM-JOURNAL-SOURCEJUMP r3 从 TurnBasedTraceView
// 抽出）。一次 scrollToIndex 在「会话切换/设置页返回」的挂载测量窗口里会被首帧
// 锚定与测量沉降顶掉（真跑：目标轮短暂居中后一路沉降回底部），这里跨帧重发直到
// 滚动稳定且目标轮居中。
import type { RefObject } from 'react';
import type { VirtuosoHandle } from 'react-virtuoso';
import type { TraceTurn } from '@shared/contract/trace';
import type { SearchMatch } from './ChatSearchBar';
import { locateSearchMatch } from './searchMatchIdentity';

export interface SearchMatchSettlementArgs {
  activeMatch: SearchMatch;
  /** settlement 起始时的 turns 快照（作废判据的基准）。 */
  turns: TraceTurn[];
  /** 读当前 turns（挂载窗口里投影引用每帧都在换，作废判据用「长度 + 首尾 turnId」签名）。 */
  readTurns: () => TraceTurn[];
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  scrollerElementRef: RefObject<HTMLElement | null>;
  /** 跟随开关：在途按帧重压 false——瞬时触底会让 atBottomStateChange 重新武装吸底。 */
  followFlagRef: RefObject<boolean>;
  /** settlement 的取消槽（与其他程序滚动互斥）。 */
  cancelSlotRef: RefObject<(() => void) | null>;
  /** 由调用方传入的 turn DOM 定位器（避免与 TurnBasedTraceView 循环 import）。 */
  findTurnElement: (scroller: HTMLElement, turnId: string) => HTMLElement | null;
  /** 命中在工具卡片内时，定位揭示元素（优先 mark[data-search-hit]，否则卡片本身）。 */
  findRevealElement?: (scroller: HTMLElement) => HTMLElement | null;
  /** 落定、作废或被取消时都会调用（可能多次）。 */
  onEnd?: () => void;
}

function turnsSignature(turns: TraceTurn[]): string {
  return `${turns.length}:${turns[0]?.turnId ?? ''}:${turns[turns.length - 1]?.turnId ?? ''}`;
}

// 目标居中且「同一元素、位置与 scrollTop 都没动」连续这么多帧才算落定：挂载窗口里
// Virtuoso 的初始定位在尺寸测出后再等 4 帧才滚（skipFrames(4)），只比一帧会在它之前收工。
const SETTLED_STILL_FRAMES = 8;
// 目标轮还没挂上 DOM 时（冷启动懒加载块，headless 实测 1.2s）只等不计入结算帧预算。
const MOUNT_WAIT_FRAMES = 240;

/**
 * 启动命中滚动 settlement：目标挂上前反复重发 scrollToIndex(center)，挂上后最多 90 帧内
 * 居中目标（揭示元素优先，否则目标轮），居中且静止 SETTLED_STILL_FRAMES 帧（目标轮长于
 * 视口时整体铺满也算居中）才停；turns 首尾签名变化（翻页/新消息）时作废。返回取消函数。
 */
export function startSearchMatchSettlement(args: SearchMatchSettlementArgs): () => void {
  const { activeMatch, turns, readTurns, virtuosoRef, scrollerElementRef } = args;
  const signatureAtStart = turnsSignature(turns);
  // 目标轮按命中的稳定身份（消息 id + 节点 id）在起始快照里现查：命中可能是上一版投影扫出来的，前插更早的
  // 消息后下标与轮 id（turn-N）都已重排。快照内的轮 id 只在本次 settlement 里用，投影一变签名就作废。
  const targetTurnIndex = locateSearchMatch(turns, activeMatch)?.turnIndex ?? -1;
  if (targetTurnIndex < 0) return () => undefined;
  const targetTurnId = turns[targetTurnIndex].turnId;
  let remainingFrames = 90;
  let mountWaitFrames = MOUNT_WAIT_FRAMES;
  let stillFrames = 0;
  let lastTarget: HTMLElement | null = null;
  let lastTargetTop = Number.NaN;
  let lastScrollTop = -1;
  let frame: number | ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (frame !== null) {
      if (typeof requestAnimationFrame === 'function' && typeof frame === 'number') {
        cancelAnimationFrame(frame);
      } else {
        clearTimeout(frame);
      }
    }
    frame = null;
    if (args.cancelSlotRef.current === cancel) args.cancelSlotRef.current = null;
    args.onEnd?.();
  };

  const elementCentered = (el: HTMLElement, scroller: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (rect.top <= view.top && rect.bottom >= view.bottom) return true;
    return Math.abs((rect.top + rect.bottom) / 2 - (view.top + view.bottom) / 2) <= view.height * 0.25;
  };

  const settle = () => {
    frame = null;
    if (turnsSignature(readTurns()) !== signatureAtStart) {
      cancel();
      return;
    }
    args.followFlagRef.current = false;
    const scroller = scrollerElementRef.current;
    const revealEl = scroller ? args.findRevealElement?.(scroller) ?? null : null;
    const targetEl = revealEl ?? (scroller ? args.findTurnElement(scroller, targetTurnId) : null);
    if (scroller && targetEl) {
      const targetTop = targetEl.getBoundingClientRect().top;
      const still = targetEl === lastTarget
        && Math.abs(targetTop - lastTargetTop) < 1
        && Math.abs(scroller.scrollTop - lastScrollTop) < 1;
      lastTarget = targetEl;
      lastTargetTop = targetTop;
      lastScrollTop = scroller.scrollTop;
      stillFrames = still && elementCentered(targetEl, scroller) ? stillFrames + 1 : 0;
      if (stillFrames >= SETTLED_STILL_FRAMES) {
        cancel();
        return;
      }
    } else {
      // 居中后又被虚拟化卸载：从头计静止，并重发滚动把目标轮拉回来。
      stillFrames = 0;
      lastTarget = null;
    }
    // 已居中且静止时只等它再静止几帧，不重发滚动。
    if (stillFrames === 0 && revealEl) {
      revealEl.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    } else if (stillFrames === 0) {
      // Search is exact navigation. Long virtualized jumps can be dropped or
      // left unfinished when animated across hundreds of unmounted items.
      virtuosoRef.current?.scrollToIndex({
        index: targetTurnIndex,
        align: 'center',
        behavior: 'auto',
      });
    }
    if (targetEl) remainingFrames -= 1;
    else mountWaitFrames -= 1;
    if (remainingFrames <= 0 || mountWaitFrames <= 0) {
      cancel();
      return;
    }
    frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(settle)
      : setTimeout(settle, 16);
  };

  args.cancelSlotRef.current = cancel;
  settle();
  return cancel;
}
