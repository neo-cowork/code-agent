import { HumanizedText } from './HumanizedText';
// ============================================================================
// Toast - Global short-feedback toast notification component
//
// 语义分流规范（Wave 1 #9）：
//   - 仅承载 3 秒短反馈，永久锚定右上角安全区（top-14 right-4），绝不再飘在正中
//     （left-1/2 -translate-x-1/2 / bottom-32），不遮挡聊天内容、输入发送区、底部决策卡，
//     并与输入框上方的 MeetingBar 及独立 MeetingReminderSlot 彻底分槽不堆叠。
//   - 通过 useTopBannerClearance 实时响应顶部 0/1/2 条状态条的异步挂载/卸载/缩放，
//     绝不压住顶部状态条的「去开启」「去接入」「×」按钮。
//   - 环境故障（如系统通知被关闭）由 NotificationEnvStatusBar + NotificationSettingsDot 承载，
//     不进入本组件。
// ============================================================================

import React from 'react';
import { useMeetingReminderNoticeStore } from '../stores/meetingReminderNoticeStore';
import { useWorkbenchFocusStore } from '../stores/workbenchFocusStore';
import { Check, X, Info, AlertTriangle } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { useToastStore, type ToastType } from '../hooks/useToast';
import { BASE_CORNER_TOP_OFFSET_PX, registerTopBanner, useTopBannerClearance } from '../hooks/useTopBannerClearance';
import { Z_LAYERS } from '../styles/zLayers';
import { setToastReserve, useToastSurface } from './toastReserve';

const ICON_MAP: Record<ToastType, React.ReactNode> = {
  success: <Check className="h-3.5 w-3.5" />,
  error: <X className="h-3.5 w-3.5" />,
  info: <Info className="h-3.5 w-3.5" />,
  warning: <AlertTriangle className="h-3.5 w-3.5" />,
};

const COLOR_MAP: Record<ToastType, string> = {
  success: 'border-badge-success/40 text-badge-success',
  error: 'border-red-500/40 text-badge-danger',
  info: 'border-badge-info/40 text-badge-info',
  warning: 'border-badge-warning/40 text-badge-warning',
};

function isInteractiveVisible(node: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return true;
  const style = window.getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  const opacity = Number.parseFloat(style.opacity);
  return !Number.isFinite(opacity) || opacity > 0;
}

function positionStack(stack: HTMLElement, topOffset: number) {
  const gap = 8;
  stack.style.maxWidth = '';
  const width = stack.offsetWidth || 384;
  let top = topOffset;
  let right = 16;
  const modals = Array.from(document.querySelectorAll('[aria-modal="true"]'))
    .filter((node) => !stack.contains(node) && isInteractiveVisible(node));
  const scopeRoot: ParentNode = modals.length > 0 ? modals[modals.length - 1] : document;
  // In Automations the tabs end above the subtitle. The collapsed meeting
  // moves that text into the right corner, so clear its last line as well.
  const subtitle = scopeRoot.querySelector('[data-testid="cron-center-panel"] header p');
  if (subtitle && document.querySelector('[data-slot="meeting-reminder"][data-anchor="top-left"]')) {
    top = Math.max(top, subtitle.getBoundingClientRect().bottom);
  }
  const controls = Array.from(scopeRoot.querySelectorAll(
    'button, [role="button"], input, textarea, [contenteditable="true"]',
  )).filter((node) => !stack.contains(node) && isInteractiveVisible(node))
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width && box.height && box.bottom > 0 && box.left < innerWidth
      && box.right > 0 && box.top < innerHeight / 2)
    .sort((a, b) => a.top - b.top);
  // Clear top header controls first, then leave a horizontal lane for compact right-edge actions
  // that actually intersect the stack's vertical span.
  // Never let wide mid-page inputs/textareas crush the upper stack below readable multi-card height.
  const stackSpan = Math.max(stack.scrollHeight, 160);
  // A sideways move can expose a wider neighbor already scanned, and moving
  // below that row can reach the next action. Each move strictly advances to
  // a control edge, so rescan until the final lane is stable.
  let moved: boolean;
  do {
    moved = false;
    for (const box of controls) {
      const edge = innerWidth - right;
      if (box.right <= edge - width - gap || innerWidth - box.left + gap <= right
        || box.top >= top + stackSpan + gap || box.bottom + gap <= top) continue;
      if (box.bottom < innerHeight / 4 && (box.top < Math.max(112, top + gap) || right > 16)) {
        top = box.bottom + gap;
      } else if (box.left > Math.max(width + 24, innerWidth * 0.75)) {
        right = innerWidth - box.left + gap;
      } else {
        continue;
      }
      moved = true;
    }
  } while (moved);
  // Keep clickable table rows (e.g. Run history rows) unobstructed across scroll and resize.
  const rowBand = Math.max(stack.scrollHeight, 190);
  const clickableRows = Array.from(scopeRoot.querySelectorAll('tbody tr.cursor-pointer'))
    .filter((node) => !stack.contains(node) && isInteractiveVisible(node))
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0 && box.bottom > top - gap && box.top < top + rowBand + gap);
  if (clickableRows.length > 0) {
    const maxRowRight = Math.max(...clickableRows.map((box) => box.right));
    if (innerWidth - right - width < maxRowRight + gap) {
      const rightEdgeLane = Math.floor(innerWidth - 16 - maxRowRight - gap);
      if (right > 16 && rightEdgeLane >= width) {
        right = 16;
      } else {
        const laneWidth = Math.floor(innerWidth - right - maxRowRight - gap);
        if (laneWidth >= 280) {
          stack.style.maxWidth = `${laneWidth}px`;
        }
      }
    }
  }
  let bottom = Math.min(innerHeight - 16, Math.max(top + 200, Math.floor(innerHeight / 2)));
  const bottomBlockers = Array.from(document.querySelectorAll(
    '[data-testid="decision-slot"], [data-chat-input]',
  )).filter((node) => !stack.contains(node) && isInteractiveVisible(node))
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0
      && box.right > innerWidth - right - width - gap && box.left < innerWidth - right + gap
      && box.top > top);
  for (const blocker of bottomBlockers) {
    bottom = Math.min(bottom, blocker.top - gap);
  }
  stack.style.top = top > BASE_CORNER_TOP_OFFSET_PX ? top + 'px' : '';
  stack.style.right = right + 'px';
  stack.style.maxHeight = Math.max(160, bottom - top) + 'px';
}

// The app owns one corner. Independently mounted settings panels can portal
// their feedback here without inheriting a transformed ancestor's coordinates.
function attachSurface(target: HTMLDivElement | null) {
  useToastSurface.setState({ target });
}

function useSurfacePlacement(target: HTMLDivElement | null, topOffset: number) {
  React.useLayoutEffect(() => {
    if (!target) return;
    const update = () => {
      if (target.childElementCount) positionStack(target, topOffset);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(target);
    // A sticky fallback can outlive the page that produced it.
    let frame = 0;
    const scheduleUpdate = () => {
      if (frame || !target.childElementCount) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    const changes = new MutationObserver(records => {
      if (frame || !target.childElementCount) return;
      if (records.every(record => target.contains(record.target))) return;
      if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (
          node.matches('header, button, tr, [data-testid="decision-slot"], [data-chat-input]')
          || node.querySelector('header, button, tr, [data-testid="decision-slot"], [data-chat-input]')
        ),
      ))) return;
      scheduleUpdate();
    });
    // Do not observe the whole page while the surface is empty.
    const syncContent = () => {
      changes.disconnect();
      if (target.childElementCount) {
        changes.observe(document.body, { childList: true, subtree: true });
        update();
      }
    };
    const content = new MutationObserver(syncContent);
    content.observe(target, { childList: true });
    syncContent();
    window.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      changes.disconnect();
      content.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate, { capture: true });
      window.removeEventListener('resize', update);
    };
  }, [target, topOffset]);
}

// In focused preview the mode strip spans the window. Register it with the
// shared clearance hook so both corners follow its height and unmount.
function useMeetingClearance() {
  const focused = useWorkbenchFocusStore(state => state.workbenchFocused);
  const hasMeeting = useMeetingReminderNoticeStore(state => Boolean(state.notice));
  React.useLayoutEffect(() => {
    if (!focused && !hasMeeting) return;
    let toolbar: HTMLElement | null = null;
    let unregister: (() => void) | undefined;
    let pane: HTMLElement | null = null;
    let originalMargin = '';
    const restorePane = () => {
      if (pane) pane.style.marginLeft = originalMargin;
      pane = null;
    };
    let slot: HTMLElement | null = null;
    const sync = (resize = false) => {
      const next = focused ? document.querySelector<HTMLElement>('[data-testid="artifact-follow-complete"]') : null;
      if (toolbar !== next) {
        unregister?.();
        toolbar = next;
        unregister = toolbar ? registerTopBanner(toolbar) : undefined;
      }
      // PreviewPanel places the scrollable source/editor/preview immediately
      // after the mode strip. Keep its first column outside the collapsed slot.
      const meeting = document.querySelector<HTMLElement>('[data-slot="meeting-reminder"][data-anchor="top-left"]');
      // Reserve the same lane for the whole scroll surface. Moving just the
      // title would let the summary or the next row scroll under the card.
      const content = meeting && (focused
        ? toolbar?.nextElementSibling
        : document.querySelector('[data-testid="cron-center-panel"], [data-testid="chat-welcome"], [data-virtuoso-first-item-index]'));
      if (!resize && pane === content && meeting === slot) return;
      slot = meeting;
      if (pane !== content) {
        restorePane();
        if (content instanceof HTMLElement) {
          pane = content;
          originalMargin = pane.style.marginLeft;
        }
      }
      if (pane && meeting) {
        const edge = meeting.offsetLeft + meeting.offsetWidth;
        const origin = (toolbar ?? pane.parentElement)?.getBoundingClientRect().left ?? 0;
        const inset = Math.max(0, edge + 16 - origin);
        pane.style.marginLeft = `${inset}px`;
      }
    };
    sync();
    const changes = new MutationObserver(() => sync());
    const resize = () => sync(true);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-anchor'] });
    window.addEventListener('resize', resize);
    return () => {
      changes.disconnect();
      window.removeEventListener('resize', resize);
      restorePane();
      unregister?.();
    };
  }, [focused, hasMeeting]);
}

const CORNER_ANCHOR_CLASS =
  'pointer-events-none fixed top-14 right-4 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain';

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useToastStore();
  const { t: copy } = useI18n();
  const target = useToastSurface(state => state.target);
  const topOffset = useTopBannerClearance(true);
  useMeetingClearance();
  useSurfacePlacement(target, topOffset);

  // Toast 已迁移至右上角固定槽位，不再压在会话列表底缘；保持 --toast-reserve 契约归零，
  // 避免历史消费方（TurnBasedTraceView Footer）无故留白。
  React.useLayoutEffect(() => {
    setToastReserve(0);
  }, [toasts.length]);

  React.useEffect(() => () => {
    setToastReserve(0);
  }, []);

  return (
    <div
      ref={attachSurface}
      data-testid={toasts.length ? 'toast-container' : undefined}
      data-toast-slot="corner"
      className={CORNER_ANCHOR_CLASS}
      style={{
        zIndex: Z_LAYERS.toast,
        ...(topOffset > BASE_CORNER_TOP_OFFSET_PX ? { top: `${topOffset}px` } : {}),
      }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto shrink-0 flex items-start gap-2 px-3 py-2.5 elevation-l3 animate-fade-in rounded-2xl ${COLOR_MAP[t.type]}`}
          role="alert"
        >
          <span className="text-sm font-bold shrink-0 mt-0.5">{ICON_MAP[t.type]}</span>
          {/* 高度上限（现象 11）：超长错误原文（如几十条 lineage findings）超出滚动，
              不许一条 toast 占满半个屏幕。 */}
          <span className="text-sm text-zinc-200 break-words max-h-40 overflow-y-auto"><HumanizedText text={t.message} /></span>
          {t.action && (
            <button /* ds-allow:button: toast 内的描边小动作钮（不再提示），Button primitive 的主按钮语义不符 */
              onClick={() => {
                t.action?.onClick();
                removeToast(t.id);
              }}
              className="shrink-0 rounded border border-zinc-600 px-2 py-0.5 text-xs text-zinc-300 hover:border-zinc-400 hover:text-zinc-100"
            >
              <HumanizedText text={t.action.label} />
            </button>
          )}
          <button
            aria-label={copy.common.close}
            onClick={() => removeToast(t.id)}
            className="ml-auto text-zinc-500 hover:text-zinc-300 shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
