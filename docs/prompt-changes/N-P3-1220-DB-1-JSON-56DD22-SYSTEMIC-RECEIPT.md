# FB-4653 — Refresh the foreground reply after a delegation ends

A background task can end while the foreground model is answering another part of the request. The completion receipt waits for the foreground run to finish. A model using only the earlier hand-off can therefore describe finished work as pending.

Immediately before persistence, the visible foreground run checks this user turn’s delegation IDs against the session command center. If any task has completed, failed or been cancelled, the host retracts the draft and gives the model one English note (`settled-delegate-guard`) before it answers again. The note lists each matching task’s short name and live status, says that an ended task is not running, queued, pending or waiting for approval, tells the model to leave out the hand-off sentence and not to promise a later report because the result is posted separately, and preserves the rest of the request.

There is one retry per run, even if the next answer repeats the claim. Forced final passes, auxiliary runs and hidden history are excluded. The wake prompt and receipt stay unchanged.

## Why the note sits at the end of the request (rework r4)

The first version stored the note as a runtime system message. The request builder moves every such message above the conversation, so the last thing the model read was still the hand-off receipt saying the task “has started and is not finished yet”. In real runs on that build the check fired and the retried reply repeated the stale claim in 2 of 3 races (a declined deletion in English, a failed one in Chinese); the model’s own reasoning never mentioned the note.

The note now uses the per-turn end-of-request slot (`settled-delegate`, the same channel as the goal checkpoint). It is rendered after the history on every later inference of the same run and cleared when the next run starts, so it is not stored in the conversation and does not change earlier request bytes. The wording also states that it is newer than the tool result it corrects.

The race tests in `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts` cover a companion read, text before delegation and a task stopped by a declined card, and fail if the status is delivered as a stored system message again.
