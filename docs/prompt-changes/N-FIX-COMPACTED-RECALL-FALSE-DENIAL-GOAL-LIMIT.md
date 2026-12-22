# Verify earlier messages after automatic compaction

A summary can omit a pasted error even when it says no errors occurred.
The handoff now directs the model to search the current session before
quoting earlier messages or claiming they are absent. When the lookup
is already available, the model can call it directly. The summary prompt
also distinguishes missing summary details from missing conversation history.

Goal review receives excerpts from successful lookups, including empty
results, so it can check both quotations and reports of unsuccessful searches.

File tasks still require workspace verification, even after a successful lookup.
