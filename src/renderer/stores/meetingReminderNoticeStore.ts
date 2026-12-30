// ============================================================================
// meetingReminderNoticeStore - 会议提醒独立槽位状态（与短反馈 Toast 彻底分槽）
//
// 当原生系统通知不可用时，会前提醒（会议即将开始）不得混入右上角短反馈 Toast 堆栈，
// 改走本 store 驱动的独立会议提醒槽位（MeetingReminderSlot）。
// ============================================================================

import { create } from 'zustand';
import { MEETING_SESSION_LIMITS } from '@shared/constants';
import type { MeetingUpcoming } from '@shared/contract/audioCapture';
import { useMeetingSessionStore } from './meetingSessionStore';

interface MeetingReminderAction {
  label: string;
  onClick: () => void;
}

interface MeetingReminderNotice {
  id: string;
  title: string;
  body: string;
  meetingId?: string;
  startAtMs?: number;
  action?: MeetingReminderAction;
}

interface MeetingReminderNoticeState {
  notice: MeetingReminderNotice | null;
  show: (notice: MeetingReminderNotice) => void;
  prepare: (notice: MeetingReminderNotice, onReturn: boolean) => () => boolean;
  onReturn: () => void;
  dismiss: (id?: string) => void;
  clear: () => void;
}

type ParsedReminderSubject =
  | { kind: 'titled'; subject: string }
  | { kind: 'untitled' }
  | null;

function parseReminderSubject(title: string): ParsedReminderSubject {
  const trimmed = title.trim();
  if (
    trimmed === '「日历上的会」快开始了'
    || /^"A meeting on your calendar" is starting soon$/i.test(trimmed)
  ) {
    return { kind: 'untitled' };
  }
  const zhMatch = /^「(.+)」快开始了$/u.exec(trimmed);
  if (zhMatch?.[1]) {
    return { kind: 'titled', subject: zhMatch[1].trim() };
  }
  const enMatch = /^"(.+)" is starting soon$/iu.exec(trimmed);
  if (enMatch?.[1]) {
    return { kind: 'titled', subject: enMatch[1].trim() };
  }
  return null;
}

function matchesUpcomingFallbackTitle(parsed: ParsedReminderSubject, upcoming: MeetingUpcoming): boolean {
  if (!parsed) return true;
  const upcomingTitle = upcoming.title.trim();
  if (parsed.kind === 'untitled') {
    return (
      upcomingTitle.length === 0
      || upcomingTitle === '日历上的会'
      || upcomingTitle.toLowerCase() === 'a meeting on your calendar'
    );
  }
  return upcomingTitle === parsed.subject;
}

// 前台回落与后台待展示共用一次有效期。宿主最早在开始前 LEAD 提醒，开始后 LEAD 撤下。
export const useMeetingReminderNoticeStore = create<MeetingReminderNoticeState>((set, get) => {
  let pending: MeetingReminderNotice | null = null;
  let revealOnReturn = false;
  let expiresAt = 0;
  let matchedMeetingId: string | null = null;
  let seenMatchedSnapshot = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;

  const clear = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(timer);
    pending = null;
    revealOnReturn = false;
    matchedMeetingId = null;
    seenMatchedSnapshot = false;
    if (get().notice) set({ notice: null });
  };
  const reveal = () => {
    const status = useMeetingSessionStore.getState().status;
    if (
      status?.current
      || Date.now() >= expiresAt
      || (seenMatchedSnapshot && matchedMeetingId !== null && status?.upcoming?.id !== matchedMeetingId)
    ) {
      clear();
      return false;
    }
    if (pending) {
      const notice = pending;
      pending = null;
      set({ notice });
    }
    return true;
  };
  const prepare = (notice: MeetingReminderNotice, onReturn: boolean) => {
    clear();
    const initial = useMeetingSessionStore.getState().status;
    const receivedAt = Date.now();
    const lead = MEETING_SESSION_LIMITS.CALENDAR_LEAD_MS;
    const explicitMeetingId = notice.meetingId?.trim() || null;
    const parsed = explicitMeetingId ? null : parseReminderSubject(notice.title);
    expiresAt = receivedAt + 2 * lead;
    const scheduleExpiry = (startAtMs?: number) => {
      if (startAtMs !== undefined) expiresAt = Math.min(expiresAt, startAtMs + lead);
      clearTimeout(timer);
      timer = setTimeout(clear, Math.max(0, expiresAt - Date.now()));
    };
    if (initial?.current) return () => false;
    pending = notice;
    revealOnReturn = onReturn;

    if (explicitMeetingId !== null) {
      matchedMeetingId = explicitMeetingId;
      if (initial?.upcoming?.id === explicitMeetingId) {
        seenMatchedSnapshot = true;
        scheduleExpiry(notice.startAtMs ?? initial.upcoming.startAtMs);
      } else {
        scheduleExpiry(notice.startAtMs);
      }
    } else if (initial?.upcoming && matchesUpcomingFallbackTitle(parsed, initial.upcoming)) {
      matchedMeetingId = initial.upcoming.id;
      seenMatchedSnapshot = true;
      scheduleExpiry(notice.startAtMs ?? initial.upcoming.startAtMs);
    } else {
      scheduleExpiry(notice.startAtMs);
    }

    // 优先按宿主传入的 EventKit meetingId 与 startAtMs 精确关联：即使前后两场会议同名或标题互为前缀，
    // 上一场会议 A 的缓存快照也不会污染或误清抢先到达的下一场会议 B 提醒。
    unsubscribe = useMeetingSessionStore.subscribe(({ status }, previous) => {
      if (!status || status === previous.status) return;
      const endedAt = status.lastEnded?.endedAtMs;
      if (status.current || status.upcoming === null || (endedAt != null && endedAt >= receivedAt)) {
        clear();
        return;
      }
      const upcoming = status.upcoming;
      if (!upcoming) return;

      if (explicitMeetingId !== null) {
        if (upcoming.id === explicitMeetingId) {
          seenMatchedSnapshot = true;
          scheduleExpiry(upcoming.startAtMs);
        } else if (
          seenMatchedSnapshot
          || (notice.startAtMs !== undefined && upcoming.startAtMs > notice.startAtMs)
          || (previous.status?.upcoming && previous.status.upcoming.id !== upcoming.id)
        ) {
          clear();
        }
        return;
      }

      if (matchedMeetingId !== null) {
        if (upcoming.id !== matchedMeetingId) {
          clear();
        } else if (upcoming.startAtMs + lead < expiresAt) {
          scheduleExpiry(upcoming.startAtMs);
        }
        return;
      }
      if (matchesUpcomingFallbackTitle(parsed, upcoming)) {
        matchedMeetingId = upcoming.id;
        seenMatchedSnapshot = true;
        scheduleExpiry(upcoming.startAtMs);
      } else if (previous.status?.upcoming && previous.status.upcoming.id !== upcoming.id) {
        clear();
      }
    });
    // 投递等待期间可能已开始、关闭或收到新会议，旧回调不能重新挂出提醒。
    return () => pending === notice && reveal();
  };
  return {
    notice: null,
    show: (notice) => { prepare(notice, false)(); },
    prepare,
    onReturn: () => {
      if (revealOnReturn || get().notice) reveal();
    },
    dismiss: (id) => {
      if (!id || (get().notice ?? pending)?.id === id) clear();
    },
    clear,
  };
});
