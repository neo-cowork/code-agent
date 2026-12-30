import { HumanizedText } from './HumanizedText';
// ============================================================================
// Toast - Global toast notification component
// ============================================================================

import React from 'react';
import { createPortal } from 'react-dom';
import { Check, X, Info, AlertTriangle } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { useToastStore, type ToastType } from '../hooks/useToast';
import { Z_LAYERS } from '../styles/zLayers';
import {
  DENIED_NOTICE_KEY,
  hasToastBottomObstruction,
  isDeniedNoticeExposed,
  reportDeniedNoticeExposure,
  setToastReserve,
  subscribeToastBottomObstruction,
} from './toastReserve';
import { useWorkbenchFocusStore } from '../stores/workbenchFocusStore';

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

// Both producers can mount independently (including inside transformed settings panels).
// One body portal lets flex layout measure wrapped cards and maintain the gap.
let host: HTMLDivElement | undefined;
let owners = 0;

function isInteractiveVisible(node: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return true;
  const style = window.getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  const opacity = Number.parseFloat(style.opacity);
  return !Number.isFinite(opacity) || opacity > 0;
}

function measureDeniedExposure(stack: HTMLElement): void {
  const card = stack.querySelector<HTMLElement>(`[data-toast-key="${DENIED_NOTICE_KEY}"]`);
  const stackRect = stack.getBoundingClientRect();
  if (!card) {
    // If a denied warning timed out while clipped, emit true once space frees up so
    // osNotification can restore it without waiting for a focus/blur event.
    if (!isDeniedNoticeExposed()) {
      // An auto-height stack shrinks to its remaining cards. Only the applied
      // max-height tells us whether another row (including its gap) can fit.
      const limit = Number.parseFloat(stack.style.maxHeight);
      const gap = Number.parseFloat(window.getComputedStyle(stack).rowGap) || 8;
      const minActionRowHeight = 44;
      if (limit - stack.scrollHeight >= gap + minActionRowHeight) {
        reportDeniedNoticeExposure(true);
      }
    } else {
      reportDeniedNoticeExposure(null);
    }
    return;
  }
  const cardRect = card.getBoundingClientRect();
  // Headless jsdom without mocked layout yields zero boxes; do not treat that as clipped.
  if (cardRect.height <= 0 && stackRect.height <= 0) {
    reportDeniedNoticeExposure(null);
    return;
  }
  const visibleTop = Math.max(cardRect.top, stackRect.top, 0);
  const visibleBottom = Math.min(cardRect.bottom, stackRect.bottom, innerHeight);
  const visibleLeft = Math.max(cardRect.left, stackRect.left, 0);
  const visibleRight = Math.min(cardRect.right, stackRect.right, innerWidth);
  const exposed =
    visibleBottom - visibleTop >= Math.min(cardRect.height, 24)
    && visibleRight - visibleLeft >= Math.min(cardRect.width, 48);
  reportDeniedNoticeExposure(exposed);
}

function positionStack(stack: HTMLElement) {
  const gap = 8;
  stack.style.maxWidth = '';
  const width = stack.offsetWidth || 384;
  let top = 56;
  let right = 16;
  const modals = Array.from(document.querySelectorAll('[aria-modal="true"]'))
    .filter((node) => !stack.contains(node) && isInteractiveVisible(node));
  const scopeRoot: ParentNode = modals.length > 0 ? modals[modals.length - 1] : document;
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
  stack.style.top = top + 'px';
  stack.style.right = right + 'px';
  stack.style.maxHeight = Math.max(160, bottom - top) + 'px';
  measureDeniedExposure(stack);
}

export function ToastStack({ children }: React.PropsWithChildren) {
  const [target, setTarget] = React.useState<HTMLDivElement>();
  React.useLayoutEffect(() => {
    if (!host) {
      host = document.createElement('div');
      host.className = 'pointer-events-none fixed top-14 right-4 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain';
      host.style.zIndex = String(Z_LAYERS.toast);
      document.body.appendChild(host);
    }
    ++owners;
    setTarget(host);
    return () => {
      if (--owners === 0) {
        host?.remove();
        host = undefined;
      }
    };
  }, []);
  React.useLayoutEffect(() => {
    if (!target) return;
    const update = () => positionStack(target);
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(target);
    // A sticky fallback can outlive the page that produced it.
    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    const changes = new MutationObserver(records => {
      if (frame || records.every(record => target.contains(record.target))) return;
      if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (
          node.matches('header, button, tr, [data-testid="decision-slot"], [data-chat-input]')
          || node.querySelector('header, button, tr, [data-testid="decision-slot"], [data-chat-input]')
        ),
      ))) return;
      scheduleUpdate();
    });
    changes.observe(document.body, { childList: true, subtree: true });
    const onScroll = () => measureDeniedExposure(target);
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', scheduleUpdate, { capture: true });
      window.removeEventListener('resize', update);
    };
  }, [target, children]);
  return target ? createPortal(children, target) : null;
}

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useToastStore();
  const { t: copy } = useI18n();
  // Re-measure when the preview or decision controls change.
  useWorkbenchFocusStore((s) => s.workbenchFocused);
  React.useSyncExternalStore(
    subscribeToastBottomObstruction, hasToastBottomObstruction, () => false,
  );
  // An upper stack never occupies chat footer space.
  React.useLayoutEffect(() => {
    setToastReserve(0);
    return () => {
      setToastReserve(0);
      reportDeniedNoticeExposure(null);
    };
  }, []);
  React.useLayoutEffect(() => {
    if (toasts.length === 0 && !isDeniedNoticeExposed()) {
      reportDeniedNoticeExposure(true);
    }
  }, [toasts.length]);
  if (!toasts.length) return null;

  const ordered = [...toasts].sort((a, b) =>
    Number(a.dedupeKey === DENIED_NOTICE_KEY) - Number(b.dedupeKey === DENIED_NOTICE_KEY));
  return (
    <ToastStack>
      {ordered.map((t) => {
        const { action } = t;
        return (
        <div
          key={t.id}
          data-toast-key={t.dedupeKey}
          className={`pointer-events-auto shrink-0 flex items-start gap-2 px-3 py-2.5 elevation-l3 popover-enter rounded-2xl ${COLOR_MAP[t.type]}`}
          role="alert"
        >
          <span className="text-sm font-bold shrink-0 mt-0.5">{ICON_MAP[t.type]}</span>
          {/* 高度上限（现象 11）：超长错误原文（如几十条 lineage findings）超出滚动，
              不许一条 toast 占满半个屏幕。 */}
          <span className="text-sm text-zinc-200 break-words max-h-40 overflow-y-auto"><HumanizedText text={t.message} /></span>
          {action && (
            <button /* ds-allow:button: toast 内的描边小动作钮（不再提示），Button primitive 的主按钮语义不符 */
              onClick={() => {
                action.onClick();
                removeToast(t.id);
              }}
              className="shrink-0 rounded border border-zinc-600 px-2 py-0.5 text-xs text-zinc-300 hover:border-zinc-400 hover:text-zinc-100"
            >
              <HumanizedText text={action.label} />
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
        );
      })}
    </ToastStack>
  );
};
