# Background command time limits and re-runs

When the latest linked background command hit its recorded time limit and none
of that delegation’s commands are running, task_status reports the stop in the
UI language. Full and repeated answers point the model to delegate_task for a
requested re-run. This supersedes any earlier “still running” result from the
helper. The status card receives a boolean and a localized label. The model
guidance and command details stay off the card.

A matching delegation goes through normal admission again. Its receipt reports
the actual new attempt or queue state. If an open helper was cancelled for the
retry, its reason names the time limit. A live replacement still deduplicates.

The button sends the existing localized user request. This changes dynamic
tool results only. The tool schema, prompt assembly, permission checks and
runtime limit are unchanged.

For the ordinary re-run request, a new draft may repeat an inaccurate absolute
workspace prefix. If it names the same simple relative executable recorded in
the current project, the helper receives the project-relative plan and a scope
reminder. This supplies no permission. Declining the command still stops it.
A retry with a different key and title still queues on a busy lane. On another
lane it can start immediately under normal limits. While that retry is queued
or running, the earlier report identifies the previous attempt and does not
start a foreground reply about the new one. A completed task's
reported deliverable can coexist with the stop of a supporting command.
