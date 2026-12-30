import { describe, expect, it } from 'vitest';
import {
  createMissedAlertQueue,
  createOsPendingNotificationTracker,
} from '../../../src/renderer/hooks/missedAlertsOnReturn';

const ev = (id: string, sessionId: string, extra: Record<string, unknown> = {}) =>
  ({ id, title: 't', body: 'b', sessionId, urgent: true, ...extra }) as never;

describe('Policy B — missedAlertsOnReturn queue (App 内回前台短提示：一次性摘要，看过即清)', () => {
  it('records unattended urgent and flushes once', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1', { failure: true }), false);
    expect(q.flush('other')).toMatchObject({ type: 'error', count: 1 });
    expect(q.flush('other')).toBeNull();
  });

  it('ignores attended, non-urgent', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1'), true);
    q.record({ id: '2', title: 't', body: 'b', sessionId: 's' }, false);
    expect(q.flush(null)).toBeNull();
  });

  it('dedupes identical ids without a dedupeKey before and after flush', () => {
    const q = createMissedAlertQueue();
    q.record(ev('same', 's1', { dedupeKey: undefined }), false);
    q.record(ev('same', 's1', { dedupeKey: undefined }), false);
    expect(q.flush(null)?.count).toBe(1);
    q.record(ev('same', 's1', { dedupeKey: undefined }), false);
    expect(q.flush(null)).toBeNull();
    q.record(ev('new', 's1', { dedupeKey: undefined }), false);
    expect(q.flush(null)?.latest.id).toBe('new');
  });

  it('dedupes by id and dedupeKey', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1', { dedupeKey: 'k1' }), false);
    q.record(ev('1', 's1', { dedupeKey: 'k1' }), false);
    q.record(ev('2', 's1', { dedupeKey: 'k1' }), false);
    expect(q.flush(null)?.count).toBe(1);
  });

  it('drops current-session events', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 'cur', { failure: true }), false);
    expect(q.flush('cur')).toBeNull();
  });

  it('merges several: latest wins, needs-input only => warning', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 'a'), false);
    q.record(ev('2', 'b'), false);
    const spec = q.flush(null)!;
    expect(spec).toMatchObject({ type: 'warning', count: 2 });
    expect(spec.latest.sessionId).toBe('b');
  });

  it('看过即清：已 flush 过的未决项即使被重投也不会在下次离焦回前台再次弹摘要', () => {
    const q = createMissedAlertQueue();
    q.record(ev('n1', 's1', { dedupeKey: 'perm-1' }), false);
    q.record(ev('n2', 's1', { dedupeKey: 'perm-2' }), false);
    q.record(ev('n3', 's1', { dedupeKey: 'perm-3' }), false);
    q.record(ev('n4', 's1', { dedupeKey: 'perm-4' }), false);

    // 首次回前台：一次性摘要 4 条
    expect(q.flush('other')).toMatchObject({ type: 'warning', count: 4 });
    expect(q.pendingUnseenCount()).toBe(0);

    // 用户未全部裁决就再次切走并回来，即便同 id / 同 dedupeKey 重投也绝不重弹
    q.record(ev('n2', 's1', { dedupeKey: 'perm-2' }), false);
    q.record(ev('n2-repush', 's1', { dedupeKey: 'perm-2' }), false);
    expect(q.flush('other')).toBeNull();

    // 仅当真正出现新的未看提醒时才发一次新摘要（且只算新到达的 1 条）
    q.record(ev('n5', 's1', { dedupeKey: 'perm-5' }), false);
    expect(q.flush('other')).toMatchObject({ type: 'warning', count: 1 });
    expect(q.flush('other')).toBeNull();
  });

  it('可复用 dedupeKey 解决/撤回后释放：后续复用同一 dedupeKey 的新事件不会被永久静默', () => {
    const q = createMissedAlertQueue();
    q.record(ev('takeover-1', 's1', { dedupeKey: 'browser-takeover' }), false);
    expect(q.flush('other')).toMatchObject({ count: 1, latest: { id: 'takeover-1' } });
    // 未撤回前不重弹
    q.record(ev('takeover-1-dup', 's1', { dedupeKey: 'browser-takeover' }), false);
    expect(q.flush('other')).toBeNull();

    // 原事项解决撤回后释放 dedupeKey
    q.remove('browser-takeover');
    q.record(ev('takeover-2', 's1', { dedupeKey: 'browser-takeover' }), false);
    expect(q.flush('other')).toMatchObject({ count: 1, latest: { id: 'takeover-2' } });
  });

  it('remove 按 dedupeKey 撤回已入队的 needs-input：flush 不再补提醒', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1', { dedupeKey: 'perm-1' }), false);
    q.remove('perm-1');
    expect(q.flush('other')).toBeNull();
  });

  it('remove 只撤那一条：其它仍待提醒的事件保留', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1', { dedupeKey: 'perm-1' }), false);
    q.record(ev('2', 's2', { failure: true }), false);
    q.remove('perm-1');
    const spec = q.flush('other')!;
    expect(spec.count).toBe(1);
    expect(spec.latest.id).toBe('2');
    expect(spec.type).toBe('error');
  });

  it('remove 未入队或无键的 dedupeKey 是 no-op', () => {
    const q = createMissedAlertQueue();
    q.record(ev('1', 's1', { dedupeKey: 'perm-1' }), false);
    q.remove('perm-other');
    q.remove(undefined);
    expect(q.flush('other')?.count).toBe(1);
  });
});

describe('Policy A — createOsPendingNotificationTracker (macOS 系统通知中心 4→3→2→1→0 持续待办)', () => {
  it('按真实未决数 4→3→2→1→0 沿同一 bannerId 连续更新，归 0 撤回', () => {
    const tracker = createOsPendingNotificationTracker();
    const batch = [
      ev('n1', 'S2', { dedupeKey: 'perm-1', tool: 'Write' }),
      ev('n2', 'S2', { dedupeKey: 'perm-2', tool: 'Edit' }),
      ev('n3', 'S2', { dedupeKey: 'perm-3', tool: 'Bash' }),
      ev('n4', 'S2', { dedupeKey: 'perm-4', tool: 'Write' }),
    ];

    const initial = tracker.registerBatch(batch);
    expect(initial).toMatchObject({
      kind: 'upsert',
      bannerId: 'n1',
      sessionId: 'S2',
      count: 4,
      reason: 'initial',
    });
    expect(tracker.getPendingCount('S2')).toBe(4);
    expect(tracker.hasActiveBannerId('n1')).toBe(true);

    // 4 → 3（同 ID）
    const r3 = tracker.resolve('perm-1');
    expect(r3).toMatchObject({
      tracked: true,
      command: {
        kind: 'upsert',
        bannerId: 'n1',
        sessionId: 'S2',
        count: 3,
        events: [batch[1], batch[2], batch[3]],
        reason: 'count-changed',
      },
    });
    expect(tracker.getPendingCount('S2')).toBe(3);

    // 尾随重复 retract('perm-1') 必须被 settledKeys 拦截（tracked=true, command=null），绝不误撤活跃 bannerId
    expect(tracker.resolve('perm-1')).toEqual({ tracked: true, command: null });
    expect(tracker.hasActiveBannerId('n1')).toBe(true);

    // 3 → 2（同 ID）
    const r2 = tracker.resolve('perm-2');
    expect(r2.command).toMatchObject({
      kind: 'upsert',
      bannerId: 'n1',
      count: 2,
      reason: 'count-changed',
    });
    expect(tracker.getPendingCount('S2')).toBe(2);

    // 2 → 1（同 ID）
    const r1 = tracker.resolve('perm-3');
    expect(r1.command).toMatchObject({
      kind: 'upsert',
      bannerId: 'n1',
      count: 1,
      reason: 'count-changed',
    });
    expect(tracker.getPendingCount('S2')).toBe(1);

    // 1 → 0（同 ID 撤回）
    const r0 = tracker.resolve('perm-4');
    expect(r0).toEqual({
      tracked: true,
      command: {
        kind: 'retract',
        bannerId: 'n1',
        sessionId: 'S2',
      },
    });
    expect(tracker.getPendingCount('S2')).toBe(0);
    expect(tracker.hasActiveBannerId('n1')).toBe(false);
    expect(tracker.getBannerId('S2')).toBeUndefined();
    expect(tracker.onAppBackground()).toEqual([]);
  });

  it('点通知回前台被 macOS 收走后，若仍有未决项，切后台时用同 ID 重推剩余计数', () => {
    const tracker = createOsPendingNotificationTracker();
    const batch = [
      ev('n1', 'S2', { dedupeKey: 'perm-1' }),
      ev('n2', 'S2', { dedupeKey: 'perm-2' }),
      ev('n3', 'S2', { dedupeKey: 'perm-3' }),
      ev('n4', 'S2', { dedupeKey: 'perm-4' }),
    ];
    const initCmd = tracker.registerBatch(batch)!;
    expect(initCmd.kind).toBe('upsert');
    if (initCmd.kind === 'upsert') tracker.markDelivered(initCmd.bannerId, initCmd.count, initCmd.deliverySeq);

    // 已确认送达且未点横幅：切后台不重复推
    expect(tracker.onAppBackground()).toEqual([]);

    // 用户点击横幅回前台 → macOS 自动收走通知中心横幅
    tracker.onBannerClicked('n1');

    // 用户未处理完（仍剩 4 项）就切回后台 → 用同 ID 重推 4
    const bg4 = tracker.onAppBackground();
    expect(bg4).toMatchObject([
      {
        kind: 'upsert',
        bannerId: 'n1',
        sessionId: 'S2',
        count: 4,
        events: batch,
        reason: 'repush-on-background',
      },
    ]);
    // 确认送达后再次切后台不会无故重复推
    if (bg4[0].kind === 'upsert') tracker.markDelivered(bg4[0].bannerId, bg4[0].count, bg4[0].deliverySeq);
    expect(tracker.onAppBackground()).toEqual([]);

    // 再次点击横幅回前台，在会话内处理掉 1 条（前台查看该会话导致当场 upsert 被抑制）→ 剩 3 条
    tracker.onBannerClicked('n1');
    const r3 = tracker.resolve('perm-1');
    expect(r3.command).toMatchObject({ kind: 'upsert', bannerId: 'n1', count: 3 });
    tracker.markDeliverySuppressed('n1');

    // 用户停在剩 3 条时切回后台 → 用同 ID 重推剩余计数 3
    expect(tracker.onAppBackground()).toMatchObject([
      {
        kind: 'upsert',
        bannerId: 'n1',
        sessionId: 'S2',
        count: 3,
        events: [batch[1], batch[2], batch[3]],
        reason: 'repush-on-background',
      },
    ]);
  });

  it('点通知回前台被收走后，同条数在途合流不重复推；确认失败/抑制后切后台可重试，确认送达后不再重复推', () => {
    const tracker = createOsPendingNotificationTracker();
    const init = tracker.registerBatch([
      ev('n1', 'S2', { dedupeKey: 'perm-1' }),
      ev('n2', 'S2', { dedupeKey: 'perm-2' }),
    ])!;
    if (init.kind === 'upsert') tracker.markDelivered(init.bannerId, init.count, init.deliverySeq);
    tracker.onBannerClicked('n1');

    const update = tracker.resolve('perm-1');
    expect(update.command).toMatchObject({
      kind: 'upsert',
      bannerId: 'n1',
      count: 1,
      reason: 'count-changed',
    });
    // 在途期间连续切后台（blur + visibilitychange）合流跳过
    expect(tracker.onAppBackground()).toEqual([]);

    // 确认该次投递失败/抑制后，切后台自动重试（且重试在途期间再次触发仍合流跳过）
    if (update.command?.kind === 'upsert') {
      tracker.markDeliverySuppressed(update.command.bannerId, update.command.deliverySeq);
    }
    const retryCmds = tracker.onAppBackground();
    expect(retryCmds).toMatchObject([{ kind: 'upsert', bannerId: 'n1', count: 1 }]);
    expect(tracker.onAppBackground()).toEqual([]);

    // 一旦确认送达，切后台不再重复推
    const retryCmd = retryCmds[0];
    if (retryCmd.kind === 'upsert') {
      expect(tracker.markDelivered(retryCmd.bannerId, retryCmd.count, retryCmd.deliverySeq)).toBe(true);
    }
    expect(tracker.onAppBackground()).toEqual([]);
  });

  it('已有活跃横幅的会话再到达新未决项：沿用同 bannerId 向上累加计数', () => {
    const tracker = createOsPendingNotificationTracker();
    tracker.registerBatch([
      ev('n1', 'S2', { dedupeKey: 'perm-1' }),
      ev('n2', 'S2', { dedupeKey: 'perm-2' }),
    ]);
    const appended = tracker.registerBatch([ev('n3', 'S2', { dedupeKey: 'perm-3' })]);
    expect(appended).toMatchObject({
      kind: 'upsert',
      bannerId: 'n1',
      sessionId: 'S2',
      count: 3,
      reason: 'count-changed',
    });
    expect(tracker.getPendingCount('S2')).toBe(3);
  });

  it('recordSuppressedPending：前台查看该会话期间新增第 5 项，切后台时同 ID 重推 5（不丢计数）', () => {
    const tracker = createOsPendingNotificationTracker();
    const batch = [
      ev('n1', 'S2', { dedupeKey: 'perm-1' }),
      ev('n2', 'S2', { dedupeKey: 'perm-2' }),
      ev('n3', 'S2', { dedupeKey: 'perm-3' }),
      ev('n4', 'S2', { dedupeKey: 'perm-4' }),
    ];
    const init = tracker.registerBatch(batch)!;
    if (init.kind === 'upsert') tracker.markDelivered(init.bannerId, init.count, init.deliverySeq);
    tracker.onBannerClicked('n1');

    const fifth = ev('n5', 'S2', { dedupeKey: 'perm-5' });
    tracker.recordSuppressedPending(fifth);
    expect(tracker.getPendingCount('S2')).toBe(5);

    expect(tracker.onAppBackground()).toMatchObject([
      {
        kind: 'upsert',
        bannerId: 'n1',
        sessionId: 'S2',
        count: 5,
        events: [...batch, fifth],
        reason: 'repush-on-background',
      },
    ]);
  });

  it('多会话独立维护 bannerId，resolveSession 仅撤回目标会话', () => {
    const tracker = createOsPendingNotificationTracker();
    tracker.registerBatch([ev('a1', 'S2', { dedupeKey: 'k-a1' }), ev('a2', 'S2', { dedupeKey: 'k-a2' })]);
    tracker.registerBatch([ev('b1', 'S3', { dedupeKey: 'k-b1' })]);

    expect(tracker.getPendingCount()).toBe(3);
    expect(tracker.resolveSession('S2')).toEqual({ kind: 'retract', bannerId: 'a1', sessionId: 'S2' });
    expect(tracker.getPendingCount('S2')).toBe(0);
    expect(tracker.getPendingCount('S3')).toBe(1);
    expect(tracker.eventForClick('b1')?.sessionId).toBe('S3');
  });
});

describe('createOsPendingNotificationTracker hasNewItems distinction for legacy plugin', () => {
  it('marks cross-window added approval as hasNewItems=true while decreasing count updates are hasNewItems=false', () => {
    const tracker = createOsPendingNotificationTracker();
    const first = tracker.registerBatch([
      { id: 'req-a', dedupeKey: 'perm:a', sessionId: 's1', title: 'A', body: 'approve A', urgent: true },
    ]);
    expect(first).toMatchObject({ kind: 'upsert', bannerId: 'req-a', count: 1, hasNewItems: true });
    if (!first || first.kind !== 'upsert') throw new Error('expected upsert');
    expect(tracker.markDelivered('req-a', 1, first.deliverySeq)).toBe(true);

    // Cross-window new approval B while A is still unresolved -> hasNewItems MUST be true
    const second = tracker.registerBatch([
      { id: 'req-b', dedupeKey: 'perm:b', sessionId: 's1', title: 'B', body: 'approve B', urgent: true },
    ]);
    expect(second).toMatchObject({ kind: 'upsert', bannerId: 'req-a', count: 2, hasNewItems: true });
    if (!second || second.kind !== 'upsert') throw new Error('expected upsert');
    expect(tracker.markDelivered('req-a', 2, second.deliverySeq)).toBe(true);

    // Settling A (2 -> 1) -> pure count decrement, hasNewItems MUST be false
    const settled = tracker.resolve('perm:a');
    expect(settled.command).toMatchObject({ kind: 'upsert', bannerId: 'req-a', count: 1, hasNewItems: false });

    // Re-appearing reusable dedupeKey perm:a while perm:b is still unresolved MUST be recognized as hasNewItems=true
    const reused = tracker.registerBatch([
      { id: 'req-a-2', dedupeKey: 'perm:a', sessionId: 's1', title: 'A again', body: 'takeover again', urgent: true },
    ]);
    expect(reused).toMatchObject({ kind: 'upsert', bannerId: 'req-a', count: 2, hasNewItems: true });
  });
});
