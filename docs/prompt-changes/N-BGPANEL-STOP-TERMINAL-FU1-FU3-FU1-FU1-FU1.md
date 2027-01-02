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

The button sends the existing localized user request. Only the dynamic tool
results and the matched retry prompt change. The tool schema, permission
checks and runtime limit are unchanged.

Two sentences were added after a real run. Neo was still answering "is it
running?" when the click arrived. It checked the status, started nothing and
said that a fresh run had begun. The guidance now adds that Neo may say it has
started only after the delegate_task receipt. When the current request is the
click itself, the status result also says that nothing has been started yet
unless delegate_task was already called in this turn. Other questions do not
get that sentence.

For the ordinary re-run request, a new draft may repeat an inaccurate absolute
workspace prefix. If it names the same simple relative executable recorded in
the current project, the helper receives the project-relative plan and a scope
reminder. This supplies no permission. Declining the command still stops it.
When a clicked re-run matches the stopped command, that command's leftover
helper ends first, whatever key, title or lane the draft chose. The re-run then
takes the freed slot under the normal limits, so its receipt says "started
again" instead of "set to run again" unless other live work holds the lane or
the pool. A second draft of the same click gets the existing reuse receipt.
The helper's run is stopped before its task is closed. If the stop fails, the
call fails, the old task keeps its slot and status, and nothing queued behind
it starts.
A completed task's reported deliverable can coexist with the stop of a
supporting command.

When the old helper finishes during the re-run turn, publish its result and
free its slot immediately. Wait for that turn to end before deciding whether
to ask the foreground model to report the old result. A matching queued or
running retry already owns the reply. An unrelated delegation or a turn
without a retry still gets the original report.

For a matched retry of a simple relative executable, rebuild the helper plan
from the recorded command and the ordinary re-run request. Use Bash with
run_in_background enabled and the existing runtime limit. A generated draft
proposing a detached process or its own approval cannot override that method.
The existing workspace, tool scope and approval policy still apply. Use the
localized request as both the visible plan and the saved display text. Append
the tracked execution instructions outside the plan so extracting the plan
for history cannot expose the script, its arguments or the helper instructions.

Status checks distinguish a helper doing foreground work from one polling
for progress. The full response retains terminal results. Both full and
repeated answers identify an outstanding approval alongside the command
timeout. Cards use structured outcome flags to keep command details private.
Reading a log with "wc -l < file", quoted text with a separator in it and a
read-only tool still in flight count as looking, not as foreground work.
So do printing lines with "sed -n", listing with find or rg, reading git
history and a loop that only waits and looks. The arguments decide, not the
program: "sed -n 'w file'", "find -delete", "git branch -D" or any command the
shell parser cannot read with certainty still count as work.
Typing into another program or ending it through Process counts as work. The
status answer and the task row read the same record of calls in flight, so
they never disagree about whether only the wrap-up is left.

The host compares a queued or running retry against the draft's original
output targets, even when the displayed plan only contains the user's
re-run request. A duplicate writer gets the existing reuse receipt. This
comparison does not add draft text to the model prompt or the public card.
Ordinary duplicate calls cannot restart a delivered task or interrupt edits
between foreground calls just because a supporting command timed out. An
explicit re-run still goes through normal admission and approval. Status
queries keep the completed helper's result alongside the time-limit fact
even when no structured outcome was returned.

A finished read-only size check leaves the timeout eligible for retry.
Successful actions with possible side effects remain protected after
settlement. A protected duplicate reports the command timeout and the
helper's state together instead of claiming that a new attempt started.
For a tracked retry the original assignment supplies any remaining
deliverables after success. It is private context, cannot authorize new
actions, and cannot replace the tracked launch with another method.

The status row and the protected receipt state only facts: the stop, its
recorded limit and that nothing is running. The instruction to use
delegate_task for a requested re-run, in the UI language, is in the result's
modelGuidance. The model reads it ahead of the rows in full and repeated
answers. The CLI prints a tool result as is, so the instruction and the tool
name no longer reach its users or the saved result text.

A re-run draft is matched to the stopped script by its file name, with or
without "./" and even when the draft misremembers the folder. The helper then
gets the recorded command instead of the draft's spelling. A script whose
output was sent to a log is matched as well and keeps that log. A path to another
existing script, a longer file name or an extensionless bare word does not
match. Two stopped scripts in one draft are not resolved by guessing.
Approval of the recorded command and denial work as before.

The receipt for a matched re-run says that it has started again or is set to
run again, and that the previous command stopped and is not running. The
ordinary receipt was relayed as "will start once the earlier task finishes"
and "still running", although only the old helper was wrapping up. Receipts for
other queued or started work are unchanged.

A helper that watched the command used to read only "Status: failed", so it
reported an unexplained failure and Neo suggested finding out why the script
exits. When the time limit ended a command, every Process and task_output
result that shows its status now adds a "Reason:" line next to it: output,
poll, log and the lists. The sentence is the one task_status already uses, in
the UI language, and the minutes come from the command's own record. A command
that failed by itself, was stopped by the user or is still running reads as
before.

A helper may call such a run "done", because it ran the command and reported
how it ended. If running that command was its whole assignment, the limit is
now the result: the task ends as failed, and the text that reaches the main
conversation opens with the limit, followed by the helper's own report. The
same applies when the host settles the task because the helper left the command
running. A helper that delivered files, did other work, or answered beside a
command its assignment never named keeps its own result. Reading a log with
Blob or task_output counts as looking, not as foreground work.
In a status answer about such a finished task the limit appears once, in the
row, and the helper's report follows it.

A helper may also go on after its command was stopped, for example by starting
the same script again. Its task is then simply "in progress", and in a real run
Neo answered a click on Re-run with "it is still running and was not stopped".
The status row, the short repeated answer and the reuse receipt now add that
the earlier command stopped at its limit, and either that the helper has
started it again and this is the new run, or that the helper is working on
other steps. The model guidance says not to call the earlier command running
and, when it was started again, not to start another one. A click whose draft
names the same script finds that run, whatever key, title or lane the draft
chose. "The same script" is the recorded script and folder, with or without a
log file. Nothing changes for a task none of whose commands hit a limit.

The old helper can end just before the click. Neo is then already answering the
notice that the task did not finish, and the click joins that turn. In two real
runs Neo started the backup again and, in the same turn, read out the old notice
and asked whether to run it again. The receipt of a matched re-run now carries
model guidance: such a notice is about the previous run, so do not report it
separately or ask again, but say that the previous run stopped at its limit,
that it has been started again or is queued, and that the result will follow.
Receipts of other work do not get it.

In a third real run Neo answered the click with "Handed off, the backup run has
been restarted" and called nothing, so the backup never ran again. The words of
a reply cannot be trusted here, so the host now checks the turn itself. If a
click is answered while the command is still stopped, delegate_task was not
called and no task was created since the click, the reply is taken back once and
Neo is told that nothing has been started and to call delegate_task now. If the
next reply starts nothing either, it reaches the user with one sentence in front
of it that says so. Other questions, helper turns, and a click that found the
command already running again are not affected.

The reason was in the notice that wakes the main conversation, but the helper's
own report followed it. In two rehearsals the helper wrote that the backup
"stopped on its own" or "ended abnormally", and Neo repeated that and offered to
find out where the script hangs. For a task that its command's time limit ended,
the notice now closes with one more rule in the reply language: the reason is
known, give it in the first sentence, do not offer to look into the cause, and
mention that the task can be run again. Notices of other tasks are unchanged.
