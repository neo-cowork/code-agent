// ============================================================================
// Parked Approval Store - 落库停车审批的渲染端镜像
// ============================================================================
// 重开的会话没有内存里的 pendingPermissionRequest，审批只活在 pending_approvals 表。
// 这里统一拉 listParkedApprovals，保留卡片详情与会话级 toolCallId 集合，
// 供 isToolCallAwaitingApproval 做精确对号。全局只有一个定时器：有组件登记
// 「本会话有未完成调用」才轮询，全部撤销即停。

import { create } from 'zustand';
import { useEffect } from 'react';
import type { ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import { IPC_CHANNELS } from '@shared/ipc';
import { sessionAutomationClient } from '../services/sessionAutomationClient';
import ipcService from '../services/ipcService';
import { useSessionStore } from './sessionStore';

const POLL_INTERVAL_MS = 2000;

type ParkedSets = Record<string, ReadonlySet<string> | undefined>;

interface ParkedApprovalState {
  bySession: ParkedSets;
  items: ParkedApprovalInboxItem[];
}

const useParkedApprovalStore = create<ParkedApprovalState>(() => ({ bySession: {}, items: [] }));

const watchers = new Map<symbol, string>();
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<void> | null = null;
let stopResolvedSync: (() => void) | undefined;
// 另一窗口已经答完的 id。正在飞的那一拍轮询可能还带回 pending，不能把卡装回来。
const settledIds = new Set<string>();

function sameSets(a: ParkedSets, b: ParkedSets): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => {
    const x = a[k];
    const y = b[k];
    if (!x || !y) return false;
    return x.size === y.size && [...x].every((id) => y.has(id));
  });
}

function indexPending(items: readonly ParkedApprovalInboxItem[]): ParkedSets {
  const next: ParkedSets = {};
  for (const item of items) {
    if (item.status !== 'pending' || !item.sessionId || !item.toolCallId) continue;
    const set = (next[item.sessionId] ??= new Set<string>()) as Set<string>;
    set.add(item.toolCallId);
  }
  return next;
}

function withoutSettled(raw: readonly ParkedApprovalInboxItem[]): ParkedApprovalInboxItem[] {
  return raw.filter((item) => !(item.status === 'pending' && settledIds.has(item.id)));
}

function publish(items: ParkedApprovalInboxItem[]): void {
  const next = indexPending(items);
  const previous = useParkedApprovalStore.getState();
  if (!sameSets(previous.bySession, next) || JSON.stringify(previous.items) !== JSON.stringify(items)) {
    useParkedApprovalStore.setState({ bySession: next, items });
  }
}

function dropSettled(id: string): void {
  settledIds.add(id);
  publish(withoutSettled(useParkedApprovalStore.getState().items));
}

function ensureResolvedListener(): void {
  if (stopResolvedSync) return;
  const off = ipcService.on?.(IPC_CHANNELS.PERMISSION_SYNC, ({ request }) => {
    if (request?.resolved !== true || request.decision !== undefined || !request.id) return;
    dropSettled(request.id);
    // 重读宿主投影。不要在本地清掉 durableWaitingInput：同会话还有别的待批时宿主仍标着等确认。
    void useSessionStore.getState().loadSessions?.({ silent: true });
  });
  if (typeof off === 'function') stopResolvedSync = off;
}

export async function refreshParkedApprovals(): Promise<void> {
  // A response may arrive while a poll still contains the old pending row.
  // Queue the refresh behind it rather than dropping the post-response read.
  if (inflight) {
    await inflight;
    return refreshParkedApprovals();
  }
  inflight = (async () => {
    try {
      const raw = await sessionAutomationClient.listParkedApprovals() ?? [];
      const stillPending = new Set(raw.filter((item) => item.status === 'pending').map((item) => item.id));
      for (const id of settledIds) {
        if (!stillPending.has(id)) settledIds.delete(id);
      }
      publish(withoutSettled(raw));
    } catch {
      // 拉不到就停在上一拍的真实值，不编状态。
    }
  })();
  try { await inflight; } finally { inflight = null; }
}

function sync(): void {
  if (watchers.size > 0) {
    ensureResolvedListener();
    if (!timer) {
      void refreshParkedApprovals();
      timer = setInterval(() => { void refreshParkedApprovals(); }, POLL_INTERVAL_MS);
    }
  } else {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    // 没有会话在看停车卡时卸掉监听，避免之后每次薄收口都重拉会话列表。
    stopResolvedSync?.();
    stopResolvedSync = undefined;
  }
}

/** 登记「该会话渲染着无 result 的调用」；返回会话级 parked 集合（供 permissionState 使用）。 */
function useParkedApprovalWatch(sessionId: string | null | undefined, active: boolean) {
  useEffect(() => {
    if (!sessionId || !active) return undefined;
    const key = Symbol('parked-watch');
    watchers.set(key, sessionId);
    sync();
    return () => {
      watchers.delete(key);
      sync();
    };
  }, [sessionId, active]);
}

export function useParkedToolCallIds(sessionId: string | null | undefined, hasUnfinishedCall: boolean) {
  useParkedApprovalWatch(sessionId, hasUnfinishedCall);
  return useParkedApprovalStore((state) => state.bySession);
}

/** Opening a session also watches approvals when its transcript has no tool rows yet. */
export function useParkedApprovals(sessionId: string | null | undefined) {
  useParkedApprovalWatch(sessionId, Boolean(sessionId));
  return useParkedApprovalStore((state) => state.items);
}
