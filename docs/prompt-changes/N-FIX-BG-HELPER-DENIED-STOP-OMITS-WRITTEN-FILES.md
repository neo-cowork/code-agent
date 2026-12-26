# Partial results after a background helper stops

The completion reminder lists surviving files relative to the helper’s working directory. It shows up to 20 paths and reports the total when truncated. A user denial adds the approval description or its target, limited to 240 characters.

Both inline and wake instructions ask the parent to name the files already written and explain the unapproved step in plain language. Without a file list, the parent should make no file claim. This leaves approval decisions, wake scheduling and notification titles unchanged.

For relative paths in an isolated worktree, the reminder distinguishes isolated writes from files in the parent folder. If cleanup has already removed the worktree, the parent must explain that the files were written there and subsequently removed.

A preserved branch requires a merge. A denied step can be reported even when the notification carries no approval counts.

## Actions already sent before an abnormal stop

When background work fails or is cancelled after a click, key press or typing went through, the parent is now told to say that the action was already sent and its result is unconfirmed, to ask the user to check the target window or page first, and only then to offer to continue. This applies to delegated tasks (the executed-action note in the result text) and to background helpers (`executed_actions` and `executed_actions_note` in the notification).

A step counts only when the tool really ran. One that observe mode only logged, or that was handed back to the user, is left out.

The stop note shown in the chat follows the same order. Runs that sent nothing, or only scrolled or opened an app, keep their previous wording, as do denied steps and written files.

The wake turn for such a failure no longer offers `wake_noop`, because that call hides the whole turn and with it the warning. Other wake turns are unchanged.

## More than 20 written files

Past the limit of 20 paths the reminder still shows the first 20 and the total. It now also carries `files_written_archive`, the archive id of the complete list, and `files_written_note`, which asks the parent to say the total and that the full list is available on request. Reminders with 20 files or fewer are unchanged.

The turn that reports the result cannot call tools, and its reminder is not part of later turns. `collect_agent` therefore returns the complete list for a finished helper, including one that was denied, timed out or was cancelled.
