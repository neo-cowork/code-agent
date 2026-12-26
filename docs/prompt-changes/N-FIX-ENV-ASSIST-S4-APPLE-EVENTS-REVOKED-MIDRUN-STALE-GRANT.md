# Calendar answers need a fresh read in the same chat

When a foreground chat has used the calendar, an agenda follow-up exposes the read-only Calendar tool even when the wording does not mention a calendar. The `<calendar_fresh_read>` turn rule tells the model to list events for the requested period again instead of treating an earlier reply as current. It also applies to a repeated explicit calendar read. If the read fails, the model must neither repeat earlier events nor infer that the calendar is empty. The tag is internal turn scaffolding and is stripped from displayed user text.

This does not grant system access, change Calendar writes, or add background permission probes. A tool refusal still goes through the existing permission-card path. Focused tests cover foreground and deferred tool exposure, unrelated intervening turns, connector scope, scaffold stripping, and a granted → revoked → granted sequence with the same session and a fake Calendar bridge.
