// 同一会话一阵到达的 needs-input 系统横幅折成一条。ADR-083 常驻后渲染端一直活着，
// host 原生折叠分支（quit intent = background）在生产里走不到，横幅全经这里发出。
// 纯状态：不碰 DOM、store 与通知 API，由 useCronOsNotification 接线发送与撤回。

import { NEEDS_INPUT_NATIVE_FALLBACK } from '@shared/constants';
import type { NotificationShowEvent } from '@shared/ipc';

type Batch = { events: NotificationShowEvent[]; timer: ReturnType<typeof setTimeout> };
type DeliveredFold = { first: NotificationShowEvent; keys: Set<string> };

export function createNeedsInputBannerFold(deliver: (events: readonly NotificationShowEvent[]) => void) {
  const batches = new Map<string, Batch>();
  // Pending approvals own the fold lifetime even after recent history drops their events.
  const delivered = new Map<string, DeliveredFold>();
  // Keep recent-history retracts from treating absorbed events as standalone banners.
  const absorbedEvents = new WeakSet<NotificationShowEvent>();

  const flush = (sessionId: string, batch: Batch) => {
    if (batches.get(sessionId) !== batch) return;
    batches.delete(sessionId);
    if (batch.events.length > 1) {
      const [first] = batch.events;
      const keys = new Set<string>();
      for (const event of batch.events) {
        if (event.dedupeKey) keys.add(event.dedupeKey);
        absorbedEvents.add(event);
      }
      delivered.set(first.id, { first, keys });
    }
    deliver(batch.events);
  };

  return {
    eventForClick(id: string): NotificationShowEvent | undefined {
      return delivered.get(id)?.first;
    },
    /** 只收带 dedupeKey 的审批；按 sessionId 攒 FOLD_WINDOW_MS（自该会话第一条起算），窗尾一条照常发，多条折成一条。 */
    add(event: NotificationShowEvent): void {
      const existing = batches.get(event.sessionId);
      if (existing) {
        if (!existing.events.some((e) => e.id === event.id)) existing.events.push(event);
        return;
      }
      const batch: Batch = { events: [event], timer: setTimeout(() => flush(event.sessionId, batch), NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS) };
      batches.set(event.sessionId, batch);
    },
    /**
     * 审批已裁决：还在攒的项直接移出（攒空则窗尾什么都不发）；已送达的折叠横幅要等它所有
     * dedupeKey 都撤回才撤。返回真要撤的横幅 id，以及这个键是否落在折叠里（攒着或已折叠送达）。
     */
    retract(dedupeKey: string | undefined, recentMatches: readonly NotificationShowEvent[]): { ids: string[]; folded: boolean } {
      let folded = false;
      const ids: string[] = [];
      if (dedupeKey) {
        for (const [sessionId, batch] of batches) {
          batch.events = batch.events.filter((event) => {
            if (event.dedupeKey !== dedupeKey) return true;
            folded = true;
            absorbedEvents.add(event);
            return false;
          });
          if (batch.events.length > 0) continue;
          clearTimeout(batch.timer);
          batches.delete(sessionId);
        }
        for (const [bannerId, entry] of delivered) {
          if (!entry.keys.delete(dedupeKey)) continue;
          folded = true;
          if (entry.keys.size > 0) continue;
          delivered.delete(bannerId);
          ids.push(bannerId);
        }
      }
      for (const event of recentMatches) {
        if (absorbedEvents.has(event)) folded = true;
        else ids.push(event.id);
      }
      return { ids, folded };
    },
    /** 会话结束/取消/异常时取消挂起的折叠定时器并清理该会话历史折叠引用（NEO-033）。 */
    clearSession(sessionId: string | undefined, keep?: ReadonlySet<string>): void {
      if (!sessionId) return;
      const batch = batches.get(sessionId);
      if (batch) {
        batch.events = batch.events.filter((event) => {
          if (event.dedupeKey && keep?.has(event.dedupeKey)) return true;
          absorbedEvents.add(event);
          return false;
        });
        if (!batch.events.length) {
          clearTimeout(batch.timer);
          batches.delete(sessionId);
        }
      }
      for (const [bannerId, entry] of delivered) {
        if (entry.first.sessionId === sessionId) {
          for (const key of entry.keys) if (!keep?.has(key)) entry.keys.delete(key);
          if (!entry.keys.size) delivered.delete(bannerId);
        }
      }
    },
    dispose(): void {
      for (const batch of batches.values()) clearTimeout(batch.timer);
      batches.clear();
      delivered.clear();
    },
  };
}
