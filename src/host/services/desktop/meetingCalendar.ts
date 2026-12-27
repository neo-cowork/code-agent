// ============================================================================
// 会前提醒：日历上的会快开始时提醒「记这场会」（N-MEETING-CALENDAR-REMINDER）
//
// 授权状态与日程都走原生桥的 EventKit（ADR-090 perm_calendars）：不打开「日历」app、主机不起任何 AppleScript 子进程、
// 巡检永不弹框（弹框只在设置开关的点击里，经 envAssist 统一出口）。
// 只提醒，绝不自动开录：自动拉起 ScreenCaptureKit 会被 macOS 标成屏幕共享。
// ============================================================================

import { MEETING_SESSION_LIMITS } from '../../../shared/constants';
import type { MeetingUpcoming } from '../../../shared/contract/audioCapture';
import { createLogger } from '../infra/logger';
import type { notificationService } from '../infra/notificationService';

type NotifyOutcome = ReturnType<typeof notificationService.notifyMeetingStarting> | void;

const logger = createLogger('MeetingCalendarReminder');

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CalendarReminderDeps {
  enabled: () => boolean | Promise<boolean>;
  /** 被动读授权（不弹框），完全访问才读日程 */
  granted: () => Promise<boolean | string>;
  upcoming: (fromMs: number, toMs: number) => Promise<MeetingUpcoming[]>;
  isMeetingActive: () => boolean;
  notify: (event: MeetingUpcoming) => NotifyOutcome | Promise<NotifyOutcome>;
  now?: () => number;
}

/** 每分钟看一次：会开始前 LEAD 内提醒一次（同一场只提醒一次），已在记录就不提醒 */
export class MeetingCalendarReminder {
  private reminded = new Set<string>();
  private current: MeetingUpcoming | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastLogAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly deps: CalendarReminderDeps) {
    this.now = deps.now ?? Date.now;
  }

  private logThrottled(level: 'info' | 'warn', reason: string, detail?: Record<string, unknown>): void {
    const now = this.now();
    const prev = this.lastLogAt.get(reason);
    if (prev !== undefined && now - prev < MEETING_SESSION_LIMITS.CALENDAR_WARN_THROTTLE_MS) return;
    this.lastLogAt.set(reason, now);
    logger[level](`[meeting-reminder] ${reason}`, detail ? { reason, ...detail } : { reason });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, MEETING_SESSION_LIMITS.CALENDAR_POLL_MS);
    this.timer.unref?.(); // 不因为这个巡检拖住进程退出
  }

  /** 录制条上显示的「XX 快开始了」：开关关了立刻不挂；开始后过了 LEAD 也不再挂着 */
  async upcoming(): Promise<MeetingUpcoming | null> {
    const cur = this.current;
    if (!cur || this.deps.isMeetingActive()) return null;
    try {
      if (!(await this.deps.enabled())) {
        this.current = null;
        return null;
      }
    } catch (error) {
      this.logThrottled('warn', 'enabled_failed', { error: errMsg(error) });
      return null;
    }
    return this.now() - cur.startAtMs < MEETING_SESSION_LIMITS.CALENDAR_LEAD_MS ? cur : null;
  }

  dismiss(): void {
    this.current = null;
  }

  async tick(): Promise<void> {
    if (this.deps.isMeetingActive()) return;
    let isEnabled: boolean;
    try {
      isEnabled = Boolean(await this.deps.enabled());
    } catch (error) {
      this.logThrottled('warn', 'enabled_failed', { error: errMsg(error) });
      return;
    }
    if (!isEnabled) return;

    let access: boolean | string;
    try {
      access = await this.deps.granted();
    } catch (error) {
      this.logThrottled('warn', 'granted_failed', { error: errMsg(error) });
      return;
    }
    if (access !== true && access !== 'granted') {
      this.logThrottled('warn', 'not_granted', typeof access === 'string' ? { status: access } : undefined);
      return;
    }

    let events: MeetingUpcoming[];
    try {
      const now = this.now();
      events = await this.deps.upcoming(now, now + MEETING_SESSION_LIMITS.CALENDAR_LEAD_MS);
    } catch (error) {
      this.logThrottled('warn', 'upcoming_failed', { error: errMsg(error) });
      return;
    }

    if (events.length === 0) this.logThrottled('info', 'events_empty');

    for (const e of events) {
      if (this.reminded.has(e.id)) continue;
      this.reminded.add(e.id);
      this.current = e;
      try {
        const outcome = await this.deps.notify(e);
        if (outcome === 'intent-blocked-by-policy') {
          this.logThrottled('warn', 'notify_blocked_by_policy');
        } else {
          logger.info('[meeting-reminder] notify_handed_off', { reason: 'notify_handed_off', outcome });
        }
      } catch (error) {
        this.logThrottled('warn', 'notify_failed', { error: errMsg(error) });
      }
      break; // 同时有几场只提醒最早那场（原生层已按开始时间排好）
    }
  }
}
