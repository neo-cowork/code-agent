# Declined file writes in background task results

When the user declines a file step in a background task, the result text now states what the tool receipts show instead of the helper's own account. For example: Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.

The main conversation sees it in two cases. A completed task gets the saved files, other finished actions such as a calendar event, and the declined file. A partly done or failed task gets the same facts after its failure sentence, or in its details when the host already has a more specific verdict. Files the host skipped after the decline are named as skipped.

When some other step failed or was declined as well, the helper's account is checked sentence by sentence. A sentence stays only if the receipts agree with every file it names, or if it names no file and only says what went wrong, such as “The disk is full.” A sentence that says a finished read was declined, or that a declined file was saved, is left out of the closing text, the reason and the details. Any failed or declined step that is then left without an explanation is named from its receipt, for example: “c.md” could not be saved.

Before this, the helper's account could claim that everything was saved, or that a read was declined. An unrelated failure was enough to bring such a claim back.

No system prompt, tool schema or approval rule changes.
