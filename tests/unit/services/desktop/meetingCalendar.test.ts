import { beforeEach, describe, expect, it, vi } from 'vitest';

const warnSpy = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createLogger: () => ({ warn: warnSpy, debug: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));

import { MeetingCalendarReminder } from '../../../../src/host/services/desktop/meetingCalendar';
import { MEETING_SESSION_LIMITS as L } from '../../../../src/shared/constants';
import type { MeetingUpcoming } from '../../../../src/shared/contract/audioCapture';

const MIN = 60_000;

function setup(opts: { enabled?: boolean; granted?: boolean; events?: MeetingUpcoming[]; active?: boolean } = {}) {
  let now = 1_000_000;
  const deps = {
    enabled: vi.fn(() => opts.enabled ?? true),
    granted: vi.fn(async () => opts.granted ?? true),
    upcoming: vi.fn(async () => opts.events ?? []),
    isMeetingActive: () => opts.active ?? false,
    notify: vi.fn(),
    now: () => now,
  };
  return { r: new MeetingCalendarReminder(deps), deps, setNow: (ms: number) => { now = ms; } };
}

describe('会前提醒（只提醒，不自动开录）', () => {
  beforeEach(() => { warnSpy.mockClear(); });

  it('开关关着：不读授权、不读日历、不提醒', async () => {
    const t = setup({ enabled: false, events: [{ id: 'a', title: '周会', startAtMs: 1_060_000 }] });
    await t.r.tick();
    expect(t.deps.granted).not.toHaveBeenCalled();
    expect(t.deps.upcoming).not.toHaveBeenCalled();
    expect(t.deps.notify).not.toHaveBeenCalled();
  });

  it('没拿到日历完全访问：不读日程、不提醒', async () => {
    const t = setup({ granted: false, events: [{ id: 'a', title: '周会', startAtMs: 1_060_000 }] });
    await t.r.tick();
    expect(t.deps.upcoming).not.toHaveBeenCalled();
    expect(t.deps.notify).not.toHaveBeenCalled();
  });

  it('会快开始：提醒一次，同一场（按日程 id）不重复；录制条挂着提示，开始后 2 分钟自动收起', async () => {
    const ev = { id: 'ek-1', title: '产品周会', startAtMs: 1_000_000 + MIN };
    const t = setup({ events: [ev] });
    await t.r.tick();
    await t.r.tick();
    expect(t.deps.notify).toHaveBeenCalledTimes(1);
    expect(t.deps.notify).toHaveBeenCalledWith(ev);
    expect(t.deps.upcoming).toHaveBeenCalledWith(1_000_000, 1_000_000 + L.CALENDAR_LEAD_MS);
    expect(await t.r.upcoming()).toEqual(ev);
    t.setNow(ev.startAtMs + L.CALENDAR_LEAD_MS);
    expect(await t.r.upcoming()).toBeNull();
  });

  it('关掉开关：录制条上的「快开始了」立刻收起，不等下一分钟巡检、更不挂到开会后', async () => {
    const ev = { id: 'ek-1', title: '产品周会', startAtMs: 1_000_000 + MIN };
    const t = setup({ events: [ev] });
    await t.r.tick();
    expect(await t.r.upcoming()).toEqual(ev);
    t.deps.enabled.mockReturnValue(false);
    expect(await t.r.upcoming()).toBeNull();
    t.deps.enabled.mockReturnValue(true); // 重新打开也不会把已收起的那条翻出来（同一场只提醒一次）
    expect(await t.r.upcoming()).toBeNull();
  });

  it('同名的两场会按 id 区分，各提醒一次', async () => {
    const t = setup();
    t.deps.upcoming.mockResolvedValueOnce([{ id: 'a', title: '站会', startAtMs: 1_060_000 }]);
    await t.r.tick();
    t.deps.upcoming.mockResolvedValueOnce([{ id: 'b', title: '站会', startAtMs: 1_060_000 }]);
    await t.r.tick();
    expect(t.deps.notify).toHaveBeenCalledTimes(2);
  });

  it('巡检中途失权：停止读日程、不提醒、不抛（不刷屏）', async () => {
    const t = setup({ events: [{ id: 'a', title: '周会', startAtMs: 1_060_000 }] });
    t.deps.granted.mockResolvedValue(false);
    for (let i = 0; i < 5; i++) await expect(t.r.tick()).resolves.toBeUndefined();
    expect(t.deps.granted).toHaveBeenCalledTimes(5);
    expect(t.deps.upcoming).not.toHaveBeenCalled();
    expect(t.deps.notify).not.toHaveBeenCalled();
  });

  it('已经在记录：不提醒', async () => {
    const t = setup({ active: true, events: [{ id: 'a', title: '周会', startAtMs: 1_060_000 }] });
    await t.r.tick();
    expect(t.deps.notify).not.toHaveBeenCalled();
  });

  it('读日历出错：这一轮安静跳过，不抛', async () => {
    const t = setup();
    t.deps.upcoming.mockRejectedValueOnce(new Error('env_assist_bridge:bridge_http_403'));
    await expect(t.r.tick()).resolves.toBeUndefined();
    expect(t.deps.notify).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith('[meeting-reminder] upcoming_failed', {
      reason: 'upcoming_failed',
      error: 'env_assist_bridge:bridge_http_403',
    });
  });

  it('同因在节流窗口内只记一次 warn，不同原因立即记，过窗口后再记', async () => {
    const t = setup();
    t.deps.granted.mockResolvedValue(false);
    for (let i = 0; i < 5; i++) {
      await t.r.tick();
      t.setNow(1_000_000 + (i + 1) * MIN);
    }
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('[meeting-reminder] not_granted', { reason: 'not_granted' });

    // Different reason inside the same window logs immediately
    t.deps.granted.mockRejectedValueOnce(new Error('probe_boom'));
    await t.r.tick();
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenLastCalledWith('[meeting-reminder] granted_failed', { reason: 'granted_failed', error: 'probe_boom' });

    // After throttle window passes, same reason logs again
    t.setNow(1_000_000 + L.CALENDAR_WARN_THROTTLE_MS);
    await t.r.tick();
    expect(warnSpy).toHaveBeenCalledTimes(3);
  });

  it('enabled 抛错不逃逸 tick，且记 enabled_failed', async () => {
    const t = setup();
    t.deps.enabled.mockImplementation(() => { throw new Error('cfg_read_err'); });
    await expect(t.r.tick()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('[meeting-reminder] enabled_failed', { reason: 'enabled_failed', error: 'cfg_read_err' });
  });

  it('I4: 提醒自然过期、关闭设置开关或失权时触发 onUpcomingChange 撤回广播', async () => {
    let now = 1_000_000;
    const onUpcomingChange = vi.fn();
    const ev = { id: 'ek-expire', title: '评审会', startAtMs: now + MIN };
    const enabled = vi.fn(() => true);
    const granted = vi.fn(async () => true);
    const upcoming = vi.fn(async () => [ev]);
    const r = new MeetingCalendarReminder({
      enabled,
      granted,
      upcoming,
      isMeetingActive: () => false,
      notify: vi.fn(),
      onUpcomingChange,
      now: () => now,
    });

    // 1. New reminder appears -> 1st callback
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(1);

    // 2. Natural expiration on next tick -> 2nd callback (clears upcoming)
    now = ev.startAtMs + L.CALENDAR_LEAD_MS;
    upcoming.mockResolvedValueOnce([]);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(2);
    expect(await r.upcoming()).toBeNull();

    // 3. Another reminder appears -> 3rd callback, then user turns switch off -> 4th callback
    const ev2 = { id: 'ek-toggle', title: '站会', startAtMs: now + MIN };
    upcoming.mockResolvedValueOnce([ev2]);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(3);

    enabled.mockReturnValue(false);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(4);
    expect(await r.upcoming()).toBeNull();

    // 4. Expired reminder clears and broadcasts even if enabled()/granted() throws
    enabled.mockReturnValue(true);
    const ev3 = { id: 'ek-err-expire', title: '故障演练', startAtMs: now + MIN };
    upcoming.mockResolvedValueOnce([ev3]);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(5);

    now = ev3.startAtMs + L.CALENDAR_LEAD_MS;
    granted.mockRejectedValueOnce(new Error('probe_boom'));
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(6);

    // 5. Concurrent dismiss() while upcoming() awaits enabled() must not resurrect reminder or double-broadcast
    const ev4 = { id: 'ek-race', title: '并发验证', startAtMs: now + MIN };
    let resolveEnabled!: (v: boolean) => void;
    upcoming.mockResolvedValueOnce([ev4]);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(7);

    enabled.mockImplementationOnce(() => new Promise<boolean>((res) => { resolveEnabled = res; }) as unknown as boolean);
    const pendingUpcoming = r.upcoming();
    r.dismiss(); // 8th callback (withdraw)
    expect(onUpcomingChange).toHaveBeenCalledTimes(8);
    resolveEnabled(true);
    expect(await pendingUpcoming).toBeNull();
    expect(onUpcomingChange).toHaveBeenCalledTimes(8); // NO duplicate withdrawal!

    // 6. enabled() throwing inside upcoming() also calls onUpcomingChange to keep version consistent
    const ev5 = { id: 'ek-err-up', title: '异常验证', startAtMs: now + MIN };
    upcoming.mockResolvedValueOnce([ev5]);
    await r.tick();
    expect(onUpcomingChange).toHaveBeenCalledTimes(9);
    enabled.mockImplementationOnce(() => { throw new Error('cfg_boom'); });
    expect(await r.upcoming()).toBeNull();
    expect(onUpcomingChange).toHaveBeenCalledTimes(10);
  });
});
