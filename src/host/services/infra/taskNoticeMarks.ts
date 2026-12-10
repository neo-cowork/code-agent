// Counts the task notices (completed, failed, stopped) handed to the notification service
// per session. A background helper's report is covered once this count moves past the mark
// taken when the parent stopped accounting for that helper.
const issuedBySession = new Map<string, number>();

export function recordTaskNotice(sessionId: string): void {
  issuedBySession.set(sessionId, (issuedBySession.get(sessionId) ?? 0) + 1);
}

export function taskNoticeMark(sessionId: string): number {
  return issuedBySession.get(sessionId) ?? 0;
}
