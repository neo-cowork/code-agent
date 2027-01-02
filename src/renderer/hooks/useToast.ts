// ============================================================================
// useToast - Global toast notification hook
// ============================================================================

import { create } from 'zustand';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

/** 固定角落短反馈 Toast 的标准驻留时长（3 秒）。环境故障与待办计数不得进此槽位。 */
import { SHORT_FEEDBACK_TOAST_MS } from '../components/toastReserve';

export interface ToastAction {
  label: string;
  onClick: () => void;
  /** The action owns dismissal (e.g. it may have to keep the notice for another session). */
  keepOpen?: boolean;
}

/**
 * 'chat': a row in the chat column that takes its own space, for a notice the user may leave open.
 * Without a chat column on screen it falls back to the corner, where every other toast goes.
 */
type ToastPlacement = 'chat';

export interface Toast {
  id: string;
  type: ToastType;
  message: string;
  duration?: number;
  /** 可选动作按钮（如「不再提示」）；点击后默认立即关闭 */
  action?: ToastAction;
  /** 可选去重键：相同 dedupeKey 的新提示会原地替换旧提示并重置计时，避免叠加重复警告 */
  dedupeKey?: string;
  placement?: ToastPlacement;
}

interface ToastStore {
  toasts: Toast[];
  /** True while the chat column shows its notice row (see ChatNoticeRow in components/Toast.tsx). */
  chatRowMounted: boolean;
  addToast: (
    type: ToastType, message: string, duration?: number, action?: ToastAction, dedupeKey?: string, placement?: ToastPlacement,
  ) => string;
  removeToast: (id: string) => void;
}

let nextId = 0;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearToastTimer(id: string): void {
  const timer = toastTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
}

/**
 * 同一条 finding 重复几十遍的折叠（现象 11 渲染侧收敛）：
 * host 侧 `BRANCH_QUARANTINED: … has unresolved lineage findings: CODE, CODE, CODE …`
 * 会把同一个 code 按 issue 个数原样 join 进来，toast 一展开就是几十行一模一样的字。
 * 逐行按 ", " 切段，相邻同键段折叠成 `段 ×N`；段的键取「最后一个 `: ` 之后」的尾段，
 * 这样 `findings: CODE, CODE, …` 的第一段（带前缀）也能并进同一组。
 * 正常消息没有相邻同键段，原样通过。
 * 注意：这是症状治理——重复产生的根因在 host 侧（不归渲染改）。
 */
export function dedupeRepeatedListItems(message: string): string {
  const keyOf = (part: string): string => {
    const idx = part.lastIndexOf(': ');
    return idx >= 0 ? part.slice(idx + 2) : part;
  };
  return message
    .split('\n')
    .map((line) => {
      const parts = line.split(', ');
      const out: string[] = [];
      let i = 0;
      while (i < parts.length) {
        const key = keyOf(parts[i]);
        let j = i + 1;
        while (j < parts.length && keyOf(parts[j]) === key) j += 1;
        const count = j - i;
        out.push(count > 1 ? `${parts[i]} ×${count}` : parts[i]);
        i = j;
      }
      return out.join(', ');
    })
    .join('\n');
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  chatRowMounted: false,
  addToast: (type, message, duration = SHORT_FEEDBACK_TOAST_MS, action, dedupeKey, placement) => {
    const normalizedMessage = dedupeRepeatedListItems(message);
    let resolvedId = `toast-${++nextId}`;
    set((state) => {
      if (dedupeKey) {
        const existingIndex = state.toasts.findIndex((t) => t.dedupeKey === dedupeKey);
        if (existingIndex >= 0) {
          const existing = state.toasts[existingIndex];
          clearToastTimer(existing.id);
          resolvedId = existing.id;
          const next = [...state.toasts];
          next[existingIndex] = { id: resolvedId, type, message: normalizedMessage, duration, action, dedupeKey, placement };
          return { toasts: next };
        }
      }
      return {
        toasts: [
          ...state.toasts,
          { id: resolvedId, type, message: normalizedMessage, duration, action, ...(dedupeKey ? { dedupeKey } : {}), ...(placement ? { placement } : {}) },
        ],
      };
    });
    // duration <= 0 keeps the toast until the caller removes it.
    if (duration > 0) {
      const idToRemove = resolvedId;
      const timer = setTimeout(() => {
        toastTimers.delete(idToRemove);
        set((state) => ({
          toasts: state.toasts.filter((t) => t.id !== idToRemove),
        }));
      }, duration);
      toastTimers.set(idToRemove, timer);
    }
    return resolvedId;
  },
  removeToast: (id) => {
    clearToastTimer(id);
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },
}));

/** Convenience function for showing toasts (can be called from non-React code) */
export const toast = {
  success: (msg: string, duration = SHORT_FEEDBACK_TOAST_MS, action?: ToastAction, dedupeKey?: string) =>
    useToastStore.getState().addToast('success', msg, duration, action, dedupeKey),
  // action 可选：信任门这类「原地可修」的失败给一个动作按钮，别让用户跑到别处去解决
  error: (
    msg: string, action?: ToastAction, duration = SHORT_FEEDBACK_TOAST_MS, dedupeKey?: string, placement?: ToastPlacement,
  ) => useToastStore.getState().addToast('error', msg, duration, action, dedupeKey, placement),
  info: (msg: string, duration = SHORT_FEEDBACK_TOAST_MS, dedupeKey?: string, placement?: ToastPlacement) =>
    useToastStore.getState().addToast('info', msg, duration, undefined, dedupeKey, placement),
  warning: (msg: string, action?: ToastAction, duration = SHORT_FEEDBACK_TOAST_MS, dedupeKey?: string) =>
    useToastStore.getState().addToast('warning', msg, duration, action, dedupeKey),
  /** Typed entry used by the old uiStore.showToast call shape. Renders here, not in uiStore. */
  show: (type: ToastType, message: string, duration = SHORT_FEEDBACK_TOAST_MS): string => {
    if (type === 'error') return toast.error(message, undefined, duration);
    if (type === 'warning') return toast.warning(message, undefined, duration);
    if (type === 'info') return toast.info(message, duration);
    return toast.success(message, duration);
  },
};
