# Calendar answers need a fresh read in the same chat

When a foreground chat has used the calendar, a question about the agenda exposes the read-only Calendar tool even when the wording does not mention a calendar. The `<calendar_fresh_read>` turn rule tells the model to list events for the requested period again instead of treating an earlier reply as current. It also applies to a repeated explicit calendar read. If the read fails, the model must neither repeat earlier events nor infer that the calendar is empty. The tag is internal turn scaffolding and is stripped from displayed user text.

Agenda questions are recognised by the words they are made of (`src/host/connectors/calendarAgendaIntent.ts`), not by a list of sentence shapes. Three decisions are kept apart so that a missing word fails in its harmless direction:

- The read tool is added whenever the turn asks about the agenda. A bare day ("那周五呢？") counts only when the previous request was a calendar read.
- Write tools are left out only when the turn is a complete question and nothing more. A bare day, anything said after the question, or any unknown word keeps the tools the turn already had, and it does not hide a dated agenda question either ("大后天有什么重要的会议？").
- The rule is attached unless the turn may also change the calendar.

This does not change write approvals, grant system access or add background permission probes. A tool refusal still goes through the existing permission-card path. Focused tests cover foreground and deferred tool exposure, unrelated intervening turns, connector scope, scaffold stripping, and a granted → revoked → granted sequence with the same session and a fake Calendar bridge.
