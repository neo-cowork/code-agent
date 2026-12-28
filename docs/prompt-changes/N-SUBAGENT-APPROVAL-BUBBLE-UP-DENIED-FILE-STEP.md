# Declined file writes in background task results

When the user declines a file step in a background task, the result text now states what the tool receipts show instead of the helper's own account. For example: Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.

The main conversation sees it in two cases. A completed task gets the saved files, other finished actions such as a calendar event, and the declined file. A partly done or failed task gets the same facts after its failure sentence. The helper's account is still passed on when some other step failed as well, because only the helper can explain that failure. Files the host skipped after the decline are named as skipped.

Before this, the helper's account could claim that everything was saved, or that a read was declined.

No system prompt, tool schema or approval rule changes.
