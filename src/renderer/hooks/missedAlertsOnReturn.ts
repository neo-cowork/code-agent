// ============================================================================
// 合并通知口径状态机（纯状态：不碰 DOM、store 与通知 API，由 useCronOsNotification 接线）
//
// 已拍板产品真源（App 内 B + 系统通知 A）：
//   - Policy B（App 内回前台短提示，createMissedAlertQueue）：
//       离开期间到达的 urgent 提醒合并成一条一次性短摘要，回到前台看过即清；
//       即使部分事项仍未决，后续再离焦回前台也不会重复弹已看过的摘要，
//       剩余未决项交由侧栏「等你确认」角标常驻。
//       事项解决/撤回时会释放对应可复用 dedupeKey，避免后续同键新事件被永久静默。
//   - Policy A（macOS 系统通知中心横幅，createOsPendingNotificationTracker）：
//       按真实未决数 4→3→2→1→0 持续待办；点通知回前台被 macOS 收走后，若仍有未决项，
//       在切后台或未决数更新时用「同 ID」重推剩余计数，直至未决数归 0 撤回横幅。
//       未决登记与原生投递解耦：仅在实际投递成功（markDelivered）后才同步 deliveredCount；
//       前台抑制或原生投递失败均保持 deliveredCount=null，切后台时自动用同 ID 重试。
// ============================================================================

import type { NotificationShowEvent } from '@shared/ipc';

const SEEN_CACHE_LIMIT = 500;

function rememberCapped(set: Set<string>, value: string): void {
  if (set.has(value)) return;
  set.add(value);
  if (set.size > SEEN_CACHE_LIMIT) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

export interface MissedAlertToastSpec {
  type: 'error' | 'warning';
  count: number;
  /** 最近一条仍有效的事件：单条时展示它，多条时「查看」打开它。 */
  latest: NotificationShowEvent;
}

/**
 * Policy B（App 内回前台短提示）：
 * 一次性摘要，看过即清。已 flush 过的事件（按 id 与未决中的 dedupeKey）记入已看集合，
 * 后续若无新到达的未看提醒，再次离焦回前台或同事件重投都不再重复弹 Toast；
 * 事项解决/撤回时释放该 dedupeKey，允许后续复用同一 dedupeKey 的新事件正常提醒。
 */
export function createMissedAlertQueue() {
  const queue: NotificationShowEvent[] = [];
  const seenIds = new Set<string>();
  const seenDedupeKeys = new Set<string>();
  const seenDedupeKeySession = new Map<string, string>();

  return {
    record(event: NotificationShowEvent, attended: boolean): void {
      if (event.urgent !== true || attended) return;
      if (seenIds.has(event.id)) return;
      if (event.dedupeKey && seenDedupeKeys.has(event.dedupeKey)) return;
      if (queue.some((e) => e.id === event.id)) return;
      if (event.dedupeKey && queue.some((e) => e.dedupeKey === event.dedupeKey)) return;
      queue.push(event);
    },
    /** 审批裁决后撤回：按 dedupeKey 移除未弹条目，并释放已看 dedupeKey 供未来同键新事件使用。 */
    remove(dedupeKey: string | undefined): void {
      if (!dedupeKey) return;
      seenDedupeKeys.delete(dedupeKey);
      seenDedupeKeySession.delete(dedupeKey);
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i].dedupeKey === dedupeKey) queue.splice(i, 1);
      }
    },
    /** 会话结束/取消/失败时清理该会话残留的待审批/待输入提醒并释放其 dedupeKey（NEO-033）。 */
    removeNeedsInputForSession(sessionId: string | undefined, keep?: ReadonlySet<string>): void {
      if (!sessionId) return;
      for (const [key, ownerSession] of seenDedupeKeySession) {
        if (ownerSession === sessionId && !keep?.has(key)) {
          seenDedupeKeys.delete(key);
          seenDedupeKeySession.delete(key);
        }
      }
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        const entry = queue[i];
        if (entry.dedupeKey && keep?.has(entry.dedupeKey)) continue;
        if (entry.sessionId === sessionId && entry.urgent === true && entry.failure !== true) {
          queue.splice(i, 1);
        }
      }
    },
    /** 一次性清空队列并标记为「已看过」；回来时已经在看的会话不再提醒，也不再重弹。 */
    flush(currentSessionId: string | null): MissedAlertToastSpec | null {
      const drained = queue.splice(0);
      for (const entry of drained) {
        rememberCapped(seenIds, entry.id);
        if (entry.dedupeKey) {
          rememberCapped(seenDedupeKeys, entry.dedupeKey);
          if (entry.sessionId) seenDedupeKeySession.set(entry.dedupeKey, entry.sessionId);
        }
      }
      const pending = drained.filter((e) => !e.sessionId || e.sessionId !== currentSessionId);
      if (pending.length === 0) return null;
      return {
        type: pending.some((e) => e.failure === true) ? 'error' : 'warning',
        count: pending.length,
        latest: pending[pending.length - 1],
      };
    },
    /** 查询当前尚未看过的队列条数（便于单测与调试）。 */
    pendingUnseenCount(): number {
      return queue.length;
    },
  };
}

export type OsPendingBannerCommand =
  | {
      kind: 'upsert';
      bannerId: string;
      sessionId: string;
      count: number;
      deliverySeq: number;
      events: readonly NotificationShowEvent[];
      reason: 'initial' | 'count-changed' | 'repush-on-background';
      hasNewItems: boolean;
    }
  | {
      kind: 'retract';
      bannerId: string;
      sessionId: string;
    };

interface ActivePendingBannerGroup {
  bannerId: string;
  sessionId: string;
  /** 首次投递时的锚点事件（即使第一条先被裁决，点击仍可路由回同一会话）。 */
  anchor: NotificationShowEvent;
  /** 当前仍未决的事件列表（按到达顺序）。 */
  events: NotificationShowEvent[];
  /** 最近一次确认成功投递给系统通知中心的未决计数；未投递/被点走/抑制/失败时为 null。 */
  deliveredCount: number | null;
  /** 正在原生异步投递中的未决计数；同条数在途时自动合流 blur + visibilitychange 双触发。 */
  inFlightCount: number | null;
  /** 用户点击系统横幅回前台后，macOS 会把该横幅从通知中心收走。 */
  clearedByClick: boolean;
  /** 单调投递序号：防止旧的在途回调覆盖较新的点击或状态变更。 */
  deliverySeq: number;
  /** 已确认至少成功送达过一次的待审批键集合（供不支持同 ID 替换的旧插件区分新增请求 vs 纯计数同步）。 */
  deliveredKeys: Set<string>;
  /** 当前在途 deliverySeq 对应的待审批键快照。 */
  inFlightKeys: Set<string> | null;
}

function eventPendingKey(event: NotificationShowEvent): string {
  return event.dedupeKey ?? event.id;
}

/**
 * Policy A（macOS 系统通知中心横幅持续待办状态机）：
 * - 按会话维护稳定 bannerId（同一批未决项始终复用首次 bannerId）
 * - 未决计数变化（如 4→3→2→1 或追加新项）→ 同 ID 发出 `upsert`
 * - 仅在调用方确认原生投递成功（markDelivered）后才写入 deliveredCount，
 *   前台抑制或原生投递失败均保持未同步（deliveredCount=null），切后台时自动重试
 * - 已单条结算的 dedupeKey 记入 settledKeys，吞掉紧随其后的尾随 retract，
 *   防止误从 recentEventsRef 捞出仍在活跃的合并 bannerId 把剩余未决横幅整条撤走；
 *   当新非 retract 同键事件到达时清除 settledKeys 以保留可复用键能力
 */
export function createOsPendingNotificationTracker() {
  const bySession = new Map<string, ActivePendingBannerGroup>();
  const byBannerId = new Map<string, ActivePendingBannerGroup>();
  /** 已通过单条解决/撤回结算过的 dedupeKey：拦截同键尾随 retract，收到新非 retract 同键事件时清掉。 */
  const settledKeys = new Set<string>();

  // 一次终态可能结算多条请求，只投递一次最终计数。
  const settle = (
    group: ActivePendingBannerGroup,
    keep: (event: NotificationShowEvent) => boolean,
  ): OsPendingBannerCommand | null => {
    const remaining = group.events.filter((event) => {
      if (keep(event)) return true;
      group.deliveredKeys.delete(eventPendingKey(event));
      if (event.dedupeKey) rememberCapped(settledKeys, event.dedupeKey);
      return false;
    });
    if (remaining.length === group.events.length) return null;
    group.events = remaining;
    const { bannerId, sessionId } = group;
    if (!remaining.length) {
      bySession.delete(sessionId);
      byBannerId.delete(bannerId);
      return { kind: 'retract', bannerId, sessionId };
    }
    const nextKeys = new Set(remaining.map(eventPendingKey));
    const hasNewItems = remaining.some((e) => !group.deliveredKeys.has(eventPendingKey(e)));
    group.deliveredCount = null;
    group.inFlightCount = remaining.length;
    group.inFlightKeys = nextKeys;
    group.deliverySeq += 1;
    return {
      kind: 'upsert', bannerId, sessionId, count: remaining.length,
      deliverySeq: group.deliverySeq, events: [...remaining], reason: 'count-changed',
      hasNewItems,
    };
  };

  return {
    registerBatch(events: readonly NotificationShowEvent[]): OsPendingBannerCommand | null {
      if (events.length === 0) return null;
      const [first] = events;
      const sessionId = first.sessionId;
      if (!sessionId) return null;

      const existing = bySession.get(sessionId);
      if (existing) {
        let added = false;
        for (const item of events) {
          if (item.dedupeKey) settledKeys.delete(item.dedupeKey);
          const key = eventPendingKey(item);
          if (existing.events.some((e) => eventPendingKey(e) === key)) continue;
          existing.events.push(item);
          added = true;
        }
        if (!added && (existing.inFlightCount === existing.events.length || (!existing.clearedByClick && existing.deliveredCount === existing.events.length))) {
          return null;
        }
        // 不乐观假定送达：记入 inFlightCount 合流并发重推，待原生投递成功后由 markDelivered 写入 deliveredCount。
        const nextKeys = new Set(existing.events.map(eventPendingKey));
        const hasNewItems = existing.events.some((e) => !existing.deliveredKeys.has(eventPendingKey(e)));
        existing.deliveredCount = null;
        existing.inFlightCount = existing.events.length;
        existing.inFlightKeys = nextKeys;
        existing.deliverySeq += 1;
        return {
          kind: 'upsert',
          bannerId: existing.bannerId,
          sessionId,
          count: existing.events.length,
          deliverySeq: existing.deliverySeq,
          events: [...existing.events],
          reason: 'count-changed',
          hasNewItems,
        };
      }

      const uniqueEvents: NotificationShowEvent[] = [];
      for (const item of events) {
        if (item.dedupeKey) settledKeys.delete(item.dedupeKey);
        const key = eventPendingKey(item);
        if (uniqueEvents.some((e) => eventPendingKey(e) === key)) continue;
        uniqueEvents.push(item);
      }

      const group: ActivePendingBannerGroup = {
        bannerId: first.id,
        sessionId,
        anchor: first,
        events: uniqueEvents,
        deliveredCount: null,
        inFlightCount: uniqueEvents.length,
        clearedByClick: false,
        deliverySeq: 1,
        deliveredKeys: new Set(),
        inFlightKeys: new Set(uniqueEvents.map(eventPendingKey)),
      };
      bySession.set(sessionId, group);
      byBannerId.set(group.bannerId, group);
      return {
        kind: 'upsert',
        bannerId: group.bannerId,
        sessionId,
        count: group.events.length,
        deliverySeq: group.deliverySeq,
        events: [...group.events],
        reason: 'initial',
        hasNewItems: true,
      };
    },

    /**
     * 前台查看该会话期间到达的未决项：立即记入真实未决列表但不当场弹横幅，
     * 保持 `deliveredCount = null` 以便切后台时用同 ID 重推最新总数（如 4 → 5）。
     */
    recordSuppressedPending(event: NotificationShowEvent): void {
      const sessionId = event.sessionId;
      if (!sessionId) return;
      if (event.dedupeKey) settledKeys.delete(event.dedupeKey);
      const key = eventPendingKey(event);
      const existing = bySession.get(sessionId);
      if (existing) {
        if (!existing.events.some((e) => eventPendingKey(e) === key)) {
          existing.events.push(event);
        }
        existing.deliveredCount = null;
        existing.inFlightCount = null;
        existing.inFlightKeys = null;
        existing.deliverySeq += 1;
        return;
      }
      const group: ActivePendingBannerGroup = {
        bannerId: event.id,
        sessionId,
        anchor: event,
        events: [event],
        deliveredCount: null,
        inFlightCount: null,
        clearedByClick: false,
        deliverySeq: 1,
        deliveredKeys: new Set(),
        inFlightKeys: null,
      };
      bySession.set(sessionId, group);
      byBannerId.set(group.bannerId, group);
    },

    hasActiveBannerForSession(sessionId: string | undefined): boolean {
      return Boolean(sessionId && (bySession.get(sessionId)?.events.length ?? 0) > 0);
    },

    /** 检查指定 bannerId 是否仍对应一个有未决项（count > 0）的活跃合并横幅。 */
    hasActiveBannerId(bannerId: string | undefined): boolean {
      return Boolean(bannerId && (byBannerId.get(bannerId)?.events.length ?? 0) > 0);
    },

    resolve(dedupeKey: string | undefined): { command: OsPendingBannerCommand | null; tracked: boolean } {
      if (!dedupeKey) return { command: null, tracked: false };
      for (const group of bySession.values()) {
        const command = settle(group, (e) => e.dedupeKey !== dedupeKey);
        if (command) return { command, tracked: true };
      }
      // 已被单条结算（如先到 PERMISSION_SYNC 后到尾随 NOTIFICATION_SHOW retract）：
      // 返回 tracked=true 阻断穿透到 recentEventsRef 误撤仍在活跃的合并 bannerId。
      if (settledKeys.has(dedupeKey)) {
        return { command: null, tracked: true };
      }
      return { command: null, tracked: false };
    },

    resolveSession(sessionId: string | undefined, keep?: ReadonlySet<string>): OsPendingBannerCommand | null {
      if (!sessionId) return null;
      const group = bySession.get(sessionId);
      if (!group) return null;
      return settle(group, (e) => keep?.has(eventPendingKey(e)) === true);
    },

    /** 仅在原生通知实际送达成功（outcome === 'dispatched'）时调用，同步已送达计数。返回是否生效（防陈旧回调）。 */
    markDelivered(bannerId: string, count: number, deliverySeq?: number): boolean {
      const group = byBannerId.get(bannerId);
      if (!group) return false;
      if (deliverySeq !== undefined && group.deliverySeq !== deliverySeq) return false;
      group.deliveredCount = count;
      for (const k of group.inFlightKeys ?? group.events.map(eventPendingKey)) {
        group.deliveredKeys.add(k);
      }
      group.inFlightCount = null;
      group.inFlightKeys = null;
      group.clearedByClick = false;
      return true;
    },

    onBannerClicked(bannerId: string): void {
      const group = byBannerId.get(bannerId);
      if (!group) return;
      group.clearedByClick = true;
      group.deliveredCount = null;
      group.inFlightCount = null;
      group.inFlightKeys = null;
      group.deliverySeq += 1;
    },

    markDeliverySuppressed(bannerId: string, deliverySeq?: number): void {
      const group = byBannerId.get(bannerId);
      if (!group) return;
      if (deliverySeq !== undefined && group.deliverySeq !== deliverySeq) return;
      group.deliveredCount = null;
      group.inFlightCount = null;
      group.inFlightKeys = null;
    },

    /** 收到同 dedupeKey 的新非 retract 事件时清除旧结算标记，确保可复用键后续仍可正常撤回。 */
    unmarkSettled(dedupeKey: string | undefined): void {
      if (dedupeKey) settledKeys.delete(dedupeKey);
    },

    onAppBackground(onlyBannerId?: string): OsPendingBannerCommand[] {
      const commands: OsPendingBannerCommand[] = [];
      for (const group of bySession.values()) {
        if (onlyBannerId !== undefined && group.bannerId !== onlyBannerId) continue;
        const count = group.events.length;
        if (count === 0) continue;
        // 同条数已在途（如 blur + visibilitychange 连续双触发）时合流跳过，避免重复投递并作废首个在途 deliverySeq。
        if (group.inFlightCount === count) continue;
        if (!group.clearedByClick && group.deliveredCount === count) continue;
        const hasNewItems = group.events.some((e) => !group.deliveredKeys.has(eventPendingKey(e)));
        group.inFlightCount = count;
        group.inFlightKeys = new Set(group.events.map(eventPendingKey));
        group.deliverySeq += 1;
        commands.push({
          kind: 'upsert',
          bannerId: group.bannerId,
          sessionId: group.sessionId,
          count,
          deliverySeq: group.deliverySeq,
          events: [...group.events],
          reason: 'repush-on-background',
          hasNewItems,
        });
      }
      return commands;
    },

    eventForClick(bannerId: string): NotificationShowEvent | undefined {
      const group = byBannerId.get(bannerId);
      if (!group) return undefined;
      return group.events[0] ?? group.anchor;
    },

    getPendingCount(sessionId?: string): number {
      if (sessionId !== undefined) return bySession.get(sessionId)?.events.length ?? 0;
      let total = 0;
      for (const group of bySession.values()) total += group.events.length;
      return total;
    },

    getBannerId(sessionId: string): string | undefined {
      return bySession.get(sessionId)?.bannerId;
    },

    clear(): void {
      bySession.clear();
      byBannerId.clear();
      settledKeys.clear();
    },
  };
}
