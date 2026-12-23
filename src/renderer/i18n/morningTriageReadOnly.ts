export const MORNING_TRIAGE_READ_ONLY_ZH =
  '这次运行只读不写：不要替我发信，不要把草稿存进邮箱，也不要新建、改动或删除任何日程；草稿只写在这份晨报里。';
export const MORNING_TRIAGE_READ_ONLY_EN =
  'This run is read-only: do not send anything from my mailbox, do not save drafts there, and do not create, change, or delete any calendar event; drafts live only in this morning brief.';

const LEGACY_READ_ONLY_ZH =
  '不要调用 mail_send 或 mail_draft，也不要调用 calendar_create_event、calendar_update_event、calendar_delete_event，以及任何会新建、修改或删除日程的工具；草稿只写在这份晨报里，不要发出去。';
const LEGACY_READ_ONLY_EN =
  'Do not call mail_send or mail_draft, do not call calendar_create_event, calendar_update_event, calendar_delete_event, or any tool that would create, modify, or delete calendar events; drafts live only in this morning brief and must not be sent out.';

/** Present the exact shipped sentence in plain language without migrating saved prompts. */
export function presentMorningTriageReadOnly(text: string): string {
  return text
    .replaceAll(LEGACY_READ_ONLY_ZH, MORNING_TRIAGE_READ_ONLY_ZH)
    .replaceAll(LEGACY_READ_ONLY_EN, MORNING_TRIAGE_READ_ONLY_EN);
}
