# Declined file writes in background task results

When the user declines a file step in a background task, the result text now states what the tool receipts show instead of the helper's own account. For example: Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.

The main conversation sees it in two cases. A completed task gets the saved files, other finished actions such as a calendar event, and the declined file. A partly done or failed task gets the same facts after its failure sentence, or in its details when the host already has a more specific verdict. Files the host skipped after the decline are named as skipped.

The helper's own wording is not interpreted. One of its sentences is passed on only if all of it is one of a few fixed statements and a tool receipt proves it: a file was saved, a file could not be saved, a read was declined, the disk is full, or a page did not load. “The disk is full.” needs a failed step whose error says so. Everything else it says about files, approvals or causes is left out of the closing text, the reason and the details. This also applies when a payment or another sensitive step was handed back to the user in the same task.

Any other step that failed or was declined is then named from its receipt, for example: “c.md” could not be saved. A step that was handed back to the user, taken over by the user on the approval card, or only recorded for them never ran, so it counts neither as finished work nor as a successful retry. A declined read or action stays named until that same step went through.

Before this, the helper's account could claim that everything was saved, or that a read was declined. An unrelated failure was enough to bring such a claim back.

No system prompt, tool schema or approval rule changes.
