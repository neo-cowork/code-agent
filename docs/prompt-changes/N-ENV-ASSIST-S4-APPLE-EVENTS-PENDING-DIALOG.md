# Mail and Reminders awaiting macOS permission

An unanswered macOS dialog now returns `awaiting_permission` rather than a timeout when the passive check still reports an undecided answer. The tool result tells the model what did not happen and asks the user to answer the dialog before asking again. Write failures still prohibit working around the connector with scripts. If permission was decided by the time of the second check, the existing uncertainty about a timed-out write is preserved. The authorization card does not park or resume the run.

No tool schemas or system prompts change.
