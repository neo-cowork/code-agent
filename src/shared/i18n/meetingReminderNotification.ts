// ============================================================================
// 会前提醒系统通知文案（zh/en，N-MEETING-CALENDAR-REMINDER）
// locale 由通知服务从 configService 的 ui.language 读入（与 durableResumeNotification 同一机制）。
// ============================================================================
export type MeetingReminderNotificationLocale = 'zh' | 'en';

const messages: Record<MeetingReminderNotificationLocale, { untitled: string; title: (t: string) => string; body: string }> = {
  zh: {
    untitled: '日历上的会',
    title: (t) => `「${t}」快开始了`,
    body: '要记这场会吗？打开 Neo，在输入框上方点「记这场会」。记得先征得参会人同意。',
  },
  en: {
    untitled: 'A meeting on your calendar',
    title: (t) => `"${t}" is starting soon`,
    body: 'Want to record it? Open Neo and click "Record this meeting" above the input box. Ask attendees for consent first.',
  },
};

export function getMeetingReminderNotificationText(
  locale: MeetingReminderNotificationLocale,
  meetingTitle: string,
): { title: string; body: string } {
  const m = messages[locale];
  return { title: m.title(meetingTitle.trim() || m.untitled), body: m.body };
}

/** 识别会前提醒标题（中英两套真源 + 历史「会议即将开始」形态），供渲染端分槽使用。 */
export function isMeetingReminderNotificationTitle(title: string): boolean {
  const trimmed = title.trim();
  return (
    trimmed.includes('会议即将开始')
    || trimmed.endsWith('快开始了')
    || /is starting soon$/i.test(trimmed)
    || /meeting starting soon/i.test(trimmed)
  );
}

export type ParsedMeetingReminderSubject =
  | { kind: 'titled'; subject: string }
  | { kind: 'untitled' }
  | null;

export function parseMeetingReminderSubject(title: string): ParsedMeetingReminderSubject {
  const trimmed = title.trim();
  if (
    trimmed === messages.zh.title(messages.zh.untitled)
    || trimmed.toLowerCase() === messages.en.title(messages.en.untitled).toLowerCase()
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

export function matchesMeetingReminderFallbackTitle(
  parsed: ParsedMeetingReminderSubject,
  upcomingTitle: string,
): boolean {
  if (!parsed) return true;
  const trimmed = upcomingTitle.trim();
  if (parsed.kind === 'untitled') {
    return (
      trimmed.length === 0
      || trimmed === messages.zh.untitled
      || trimmed.toLowerCase() === messages.en.untitled.toLowerCase()
    );
  }
  return trimmed === parsed.subject;
}
