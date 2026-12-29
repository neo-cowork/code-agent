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

function positionStack(stack: HTMLElement) {
  const gap = 8;
  const width = stack.offsetWidth;
  let top = 56;
  let right = 16;
  const controls = Array.from(document.querySelectorAll(
    'button, [role="button"], input, textarea, [contenteditable="true"], [data-testid="decision-slot"]',
  )).filter(node => !stack.contains(node)).map(node => node.getBoundingClientRect())
    .filter(box => box.width && box.height && box.bottom > 0 && box.left < innerWidth
      && box.right > innerWidth - width - right && box.top < innerHeight / 2)
    .sort((a, b) => a.top - b.top);
  // Clear the header first, then leave a lane for compact right-edge list actions.
  let bottom = innerHeight / 2;
  for (const box of controls) {
    if (box.right <= innerWidth - right - width - gap || box.left >= innerWidth - right + gap) continue;
    if (box.top < Math.max(112, top + gap) && box.bottom < innerHeight / 4) {
      top = Math.max(top, box.bottom + gap);
    } else if (box.left > Math.max(width + 24, innerWidth * 0.75)) {
      right = Math.max(right, innerWidth - box.left + gap);
    } else if (box.bottom > top) {
      bottom = Math.min(bottom, box.top - gap);
    }
  }
  stack.style.top = top + 'px';
  stack.style.right = right + 'px';
  stack.style.maxHeight = Math.max(48, bottom - top) + 'px';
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
    const changes = new MutationObserver(records => {
      if (frame || records.every(record => target.contains(record.target))) return;
      if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches('header, button') || node.querySelector('header, button')),
      ))) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    });
    changes.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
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
    return () => setToastReserve(0);
  }, []);
  if (!toasts.length) return null;

  const ordered = [...toasts].sort((a, b) =>
    Number(a.dedupeKey === DENIED_NOTICE_KEY) - Number(b.dedupeKey === DENIED_NOTICE_KEY));
  return (
    <ToastStack>
      {ordered.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto shrink-0 flex items-start gap-2 px-3 py-2.5 elevation-l3 popover-enter rounded-2xl ${COLOR_MAP[t.type]}`}
          role="alert"
        >
          <span className="text-sm font-bold shrink-0 mt-0.5">{ICON_MAP[t.type]}</span>
          {/* 高度上限（现象 11）：超长错误原文（如几十条 lineage findings）超出滚动，
              不许一条 toast 占满半个屏幕。 */}
          <span className="text-sm text-zinc-200 break-words max-h-40 overflow-y-auto"><HumanizedText text={t.message} /></span>
          {t.action && (
            <button /* ds-allow:button: toast 内的描边小动作钮（不再提示），Button primitive 的主按钮语义不符 */
              onClick={() => {
                t.action!.onClick();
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
    </ToastStack>
  );
};
