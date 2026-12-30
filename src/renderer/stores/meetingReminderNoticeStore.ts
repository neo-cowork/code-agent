// ============================================================================
// meetingReminderNoticeStore - 会议提醒独立槽位状态（与短反馈 Toast 彻底分槽）
//
// 当原生系统通知不可用时，会前提醒（会议即将开始）不得混入右上角短反馈 Toast 堆栈，
// 改走本 store 驱动的独立会议提醒槽位（MeetingReminderSlot）。
// ============================================================================

import { create } from 'zustand';
import { MEETING_SESSION_LIMITS } from '@shared/constants';
import { useMeetingSessionStore } from './meetingSessionStore';

interface MeetingReminderAction {
  label: string;
  onClick: () => void;
}

interface MeetingReminderNotice {
  id: string;
  title: string;
  body: string;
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

// 前台回落与后台待展示共用一次有效期。宿主最早在开始前 LEAD 提醒，开始后 LEAD 撤下。
export const useMeetingReminderNoticeStore = create<MeetingReminderNoticeState>((set, get) => {
  let pending: MeetingReminderNotice | null = null;
  let revealOnReturn = false;
  let expiresAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;

  const clear = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(timer);
    pending = null;
    revealOnReturn = false;
    if (get().notice) set({ notice: null });
  };
  const reveal = () => {
    const status = useMeetingSessionStore.getState().status;
    if (status?.current || Date.now() >= expiresAt) {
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
    expiresAt = receivedAt + 2 * lead;
    const scheduleExpiry = (startAtMs?: number) => {
      if (startAtMs !== undefined) expiresAt = Math.min(expiresAt, startAtMs + lead);
      clearTimeout(timer);
      timer = setTimeout(clear, Math.max(0, expiresAt - Date.now()));
    };
    if (initial?.current) return () => false;
    pending = notice;
    revealOnReturn = onReturn;
    scheduleExpiry(initial?.upcoming?.startAtMs);
    // 通知可先于下一次日历轮询到达。旧的空快照不能吞掉新提醒，之后返回的空快照则有效。
    unsubscribe = useMeetingSessionStore.subscribe(({ status }, previous) => {
      if (!status || status === previous.status) return;
      const endedAt = status.lastEnded?.endedAtMs;
      if (status.current || status.upcoming === null || (endedAt != null && endedAt >= receivedAt)
        || (previous.status?.upcoming && status.upcoming && previous.status.upcoming.id !== status.upcoming.id)) {
        clear();
      } else if (status.upcoming && status.upcoming.startAtMs + lead < expiresAt) {
        scheduleExpiry(status.upcoming.startAtMs);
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
