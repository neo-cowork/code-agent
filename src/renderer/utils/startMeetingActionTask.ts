// ============================================================================
// startMeetingActionTask — 会议页行动项「交给 Neo」（N-MEETING-PAGE ③）
//
// 关掉资料库 → 新建会话 → 写入待发种子消息（ChatView 的 pendingRoleChatSeed 通道自动发出）。
// 爸 11-15 定：首句不能只有事项本身，要带会议名、这条事项的原话出处，再加一句「可用 meeting_records
// 查这场会」，新会话才有上下文。用户自己点的、可撤回，不加确认框。
// ============================================================================

import type { MeetingActionItem, MeetingSummaryRecord } from '@shared/contract/audioCapture';
import { defaultLanguage, type Language } from '../i18n';
import { MEETING_ACTION_TASK_COPY } from '../i18n/rendererUtilsCopy';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';

const TITLE_MAX = 40;

function meetingDate(ms: number, language: Language): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return MEETING_ACTION_TASK_COPY[language].formatDate(d, pad);
}

function buildMeetingActionSeed(
  meeting: Pick<MeetingSummaryRecord, 'id' | 'title' | 'startedAtMs'>,
  item: MeetingActionItem,
  language: Language,
): string {
  return MEETING_ACTION_TASK_COPY[language]
    .buildSeed(meeting, item, meetingDate(meeting.startedAtMs, language))
    .join('\n');
}

export async function startMeetingActionTask(
  meeting: MeetingSummaryRecord,
  item: MeetingActionItem,
  language: Language = defaultLanguage,
): Promise<void> {
  const app = useAppStore.getState();
  app.setShowLibraryPanel(false);
  const title = item.text.length > TITLE_MAX ? `${item.text.slice(0, TITLE_MAX)}…` : item.text;
  const session = await useSessionStore.getState().createSession(title);
  if (!session) return;
  app.setPendingRoleChatSeed(buildMeetingActionSeed(meeting, item, language));
}
