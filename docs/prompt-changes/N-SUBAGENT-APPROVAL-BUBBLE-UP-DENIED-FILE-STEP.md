# Declined file writes in background task results

The result text of a background task can now carry one host sentence about a file step the user declined, for example: You declined the request to write “b.md”. That step did not run, so it wrote nothing.

The main conversation sees it in two cases. A partly done or failed task that saved an earlier file gets the sentence after its failure text. A completed task whose helper reported no open step gets the saved and declined files in place of the helper's account, which could claim that everything was saved. If the task also delivered something that is not a file, such as a calendar event, the helper's account follows the sentence.

No system prompt, tool schema or approval rule changes.
