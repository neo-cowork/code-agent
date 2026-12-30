// ============================================================================
// MeetingReminderSlot - 会议提醒独立槽位（与右上角短反馈 Toast 彻底分槽不堆叠）
//
// 布局避让规则（覆盖 960×640 / 1200×800 及侧栏展开/收起全态）：
//   - 侧栏展开时（240px 宽）：锚定侧栏底部安全区 `bottom-14 left-2 w-[224px]`（x=8..232，
//     完全落在侧栏内部，绝不侵入聊天列与 ChatInput 输入框）。
//   - 侧栏收起时（含 960×640 自动收起与 1200×800 手动收起）：改锚定左上角顶栏/状态条下方
//     `top-14 left-4 w-[280px] max-w-[calc(50vw-24px)]`（动态避让顶部状态条），
//     与底部 ChatInput/.composer-elevated 及右上角 Toast 彻底零重叠。
// ============================================================================

import React from 'react';
import { CalendarClock, X } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { BASE_CORNER_TOP_OFFSET_PX, useTopBannerClearance } from '../hooks/useTopBannerClearance';
import { useAppStore } from '../stores/appStore';
import { useMeetingReminderNoticeStore } from '../stores/meetingReminderNoticeStore';
import { Z_LAYERS } from '../styles/zLayers';
import { HumanizedText } from './HumanizedText';

export const MeetingReminderSlot: React.FC = () => {
  const notice = useMeetingReminderNoticeStore((state) => state.notice);
  const dismiss = useMeetingReminderNoticeStore((state) => state.dismiss);
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed);
  const { t } = useI18n();
  const useTopLeftAnchor = sidebarCollapsed;
  const topOffset = useTopBannerClearance(Boolean(notice) && useTopLeftAnchor);

  if (!notice) return null;

  const anchorClass = useTopLeftAnchor
    ? 'pointer-events-auto fixed top-14 left-4 w-[280px] max-w-[calc(50vw-24px)] rounded-xl border border-badge-info/40 bg-zinc-900 px-3 py-2.5 elevation-l3 popover-enter text-badge-info'
    : 'pointer-events-auto fixed bottom-14 left-2 w-[224px] rounded-xl border border-badge-info/40 bg-zinc-900 px-3 py-2.5 elevation-l3 popover-enter text-badge-info';

  return (
    <div
      data-testid="meeting-reminder-slot"
      data-slot="meeting-reminder"
      data-anchor={useTopLeftAnchor ? 'top-left' : 'sidebar-bottom'}
      role="status"
      className={anchorClass}
      style={{
        zIndex: Z_LAYERS.toast,
        ...(useTopLeftAnchor && topOffset > BASE_CORNER_TOP_OFFSET_PX ? { top: `${topOffset}px` } : {}),
      }}
    >
      <div className="flex items-start gap-2">
        <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-xs font-medium text-zinc-200 break-words">
            <HumanizedText text={notice.title} />
          </div>
          {notice.body ? (
            <div className="text-xs text-zinc-400 break-words">
              <HumanizedText text={notice.body} />
            </div>
          ) : null}
          {notice.action ? (
            <button
              type="button"
              onClick={() => {
                notice.action?.onClick();
                dismiss(notice.id);
              }}
              className="mt-1 shrink-0 whitespace-nowrap rounded border border-zinc-600 px-2 py-0.5 text-xs text-zinc-300 hover:border-zinc-400 hover:text-zinc-100"
            >
              <HumanizedText text={notice.action.label} />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={t.common.close}
          onClick={() => dismiss(notice.id)}
          className="shrink-0 text-zinc-500 hover:text-zinc-300"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
