// ============================================================================
// meetingReminderNoticeStore - 会议提醒独立槽位状态（与短反馈 Toast 彻底分槽）
//
// 当原生系统通知不可用时，会前提醒（会议即将开始）不得混入右上角短反馈 Toast 堆栈，
// 改走本 store 驱动的独立会议提醒槽位（MeetingReminderSlot）。
// ============================================================================

import { create } from 'zustand';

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
  dismiss: (id?: string) => void;
  clear: () => void;
}

export const useMeetingReminderNoticeStore = create<MeetingReminderNoticeState>((set) => ({
  notice: null,
  show: (notice) => set({ notice }),
  dismiss: (id) =>
    set((state) => {
      if (!state.notice) return state;
      if (id && state.notice.id !== id) return state;
      return { notice: null };
    }),
  clear: () => set({ notice: null }),
}));
