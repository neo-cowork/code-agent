# Scope a refused foreground Bash handoff to one file

The host now asks two independent turn questions about deleting [TARGET] and deleting other files. It replaces literal paths before classification and retains sole responsibility for selecting the path from the request and the refused command. Missing answers allow a conservative local check. Explicit contraindications preserve the full request.

A scoped child sees a deletion-only plan with the resolved file and a verification step. The wording distinguishes ordinary files from drafts. The full request remains available as context for subsequent deliverables. Approval rules are unchanged.

In r1 the two questions, marked input and plan templates stay unchanged. When either answer is missing, an ambiguous list or a negation separated from the verb now keeps the full request in the ordinary handoff. This avoids telling the child to delete just one file in those cases.

The real runs of 2026-12-27 showed a correct deletion whose fixed one-sentence receipt ended the whole request. A third question (`otherWork`) now asks, after a host-scoped deletion ends, whether the message holds a second request that is still open. Only a clear "no" keeps the fixed receipt. The same question is asked when the deletion was refused or failed, and the contract then also says not to retry it and not to do work that depends on it. Otherwise the hidden wake turn gets its own contract: report the deletion in one sentence, then answer the rest from read-only tools or call `delegate_task` once. It is not used for tasks the host did not narrow, and a user who declined background work never gets it.

The wake turn's run prompt is wrapped in turn context, so the tool filter did not recognize it and read the host's own "do not tell the user it is still running in the background" as the user declining background work. `delegate_task` was removed from every continuation wake. The wake text is now recognized inside the wrapper. A wake turn never triggers the host's own same-turn handoff, because its prompt is a task report and not a request.

A path that ends in a question mark is now read as that path, provided the refused command names the same file. Chinese text touching a path ends the name only when it is the request's own deletion verb, as in `把~/a.txt删掉`. Any other touching text, such as `~/a.txt副本`, may belong to the name, so the request keeps the ordinary handoff and the classifier is not asked. The same applies when the words after a path complete a longer file name. The host checks the disk for any longer name up to the file name limit. Without one, a target that has no extension must end its clause, and no later word in the clause may look like a file name unless `then` or `然后` comes first.

When the classifier gives no answer, the local fallback accepts only a whole sentence that orders this one deletion. Questions, reports of past deletions, exceptions and alternatives keep the ordinary handoff.

Text printed by `echo` and output sent to `/dev/null` are no longer read as file targets. A read-only look such as `ls` at another file that the request names does not make the target ambiguous. Two real runs with the original wordings had lost the deletion-only plan that way.
