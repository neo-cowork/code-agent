# Mail and Reminders awaiting macOS permission

An unanswered macOS dialog now returns `awaiting_permission` rather than a timeout when the passive check still reports an undecided answer. The tool result tells the model what did not happen and asks the user to answer the dialog before asking again. Write failures still prohibit working around the connector with scripts. If permission was decided by the time of the second check, the existing uncertainty about a timed-out write is preserved. The authorization card does not park or resume the run.

Updating or deleting a reminder looks it up before the approval card. If that lookup meets the unanswered dialog, the call ends there with the same text as the tool itself. `get_status` tells the model that Neo is waiting for the user to allow the app, instead of the timeout guidance it shared before.

No tool schemas or system prompts change.

The same `awaiting_permission` text now also covers the second macOS dialog for Reminders, the one for the reminders themselves, when Automation is already allowed. No permission card is added for it. Stopping a run while a write still waits behind a dialog ends that script, and the model receives the usual cancelled tool result.
