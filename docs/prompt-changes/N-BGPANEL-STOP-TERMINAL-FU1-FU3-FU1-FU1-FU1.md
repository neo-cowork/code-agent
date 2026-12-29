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
