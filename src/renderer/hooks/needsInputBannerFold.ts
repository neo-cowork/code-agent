// 同一会话一阵到达的 needs-input 系统横幅折成一条。ADR-083 常驻后渲染端一直活着，
// host 原生折叠分支（quit intent = background）在生产里走不到，横幅全经这里发出。
// 纯状态：不碰 DOM、store 与通知 API，由 useCronOsNotification 接线发送与撤回。

import { NEEDS_INPUT_NATIVE_FALLBACK } from '@shared/constants';
import type { NotificationShowEvent } from '@shared/ipc';

const DELIVERED_FOLD_LIMIT = 50;

type Batch = { events: NotificationShowEvent[]; timer: ReturnType<typeof setTimeout> };
/** 已送达的折叠横幅：members 是折进来的事件 id；keys 为 null 表示含无键项，永远等不齐撤回。 */
type DeliveredFold = { members: Set<string>; keys: Set<string> | null };

export function createNeedsInputBannerFold(deliver: (events: readonly NotificationShowEvent[]) => void) {
  const batches = new Map<string, Batch>();
  const delivered = new Map<string, DeliveredFold>();

  const flush = (sessionId: string, batch: Batch) => {
    if (batches.get(sessionId) !== batch) return;
    batches.delete(sessionId);
    if (batch.events.length > 1) {
      const keys = batch.events.every((e) => e.dedupeKey)
        ? new Set(batch.events.map((e) => e.dedupeKey as string))
        : null;
      delivered.set(batch.events[0].id, { members: new Set(batch.events.map((e) => e.id)), keys });
      if (delivered.size > DELIVERED_FOLD_LIMIT) delivered.delete(delivered.keys().next().value as string);
    }
    deliver(batch.events);
  };

  return {
    /** 按 sessionId 攒 FOLD_WINDOW_MS（自该会话第一条起算）；窗尾一条照常发，多条折成一条。 */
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
    retract(dedupeKey: string | undefined, matchedIds: readonly string[]): { ids: string[]; folded: boolean } {
      const unsent = new Set<string>();
      if (dedupeKey) {
        for (const [sessionId, batch] of batches) {
          for (const e of batch.events) if (e.dedupeKey === dedupeKey) unsent.add(e.id);
          batch.events = batch.events.filter((e) => e.dedupeKey !== dedupeKey);
          if (batch.events.length > 0) continue;
          clearTimeout(batch.timer);
          batches.delete(sessionId);
        }
      }
      let folded = unsent.size > 0;
      const ids: string[] = [];
      for (const id of matchedIds) {
        if (unsent.has(id)) continue;
        const fold = [...delivered].find(([, entry]) => entry.members.has(id));
        if (!fold) {
          ids.push(id);
          continue;
        }
        folded = true;
        const [bannerId, entry] = fold;
        if (!dedupeKey || !entry.keys?.delete(dedupeKey) || entry.keys.size > 0) continue;
        delivered.delete(bannerId);
        ids.push(bannerId);
      }
      return { ids, folded };
    },
    dispose(): void {
      for (const batch of batches.values()) clearTimeout(batch.timer);
      batches.clear();
      delivered.clear();
    },
  };
}
