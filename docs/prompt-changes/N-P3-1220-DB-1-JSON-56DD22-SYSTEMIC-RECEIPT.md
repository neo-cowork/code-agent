# FB-4653 — Refresh the foreground reply after a delegation ends

A background task can end while the foreground model is answering another part of the request. The completion receipt waits for the foreground run to finish. A model using only the earlier handoff can therefore describe finished work as pending.

Immediately before persistence, the visible foreground run checks this user turn’s delegation IDs against the session command center. If any task has completed, failed or been cancelled, the host retracts the draft and injects one English system reminder (`settled-delegate-guard`). It lists each matching task’s short name and live status, tells the model that ended tasks must not be described as pending and that results follow separately, and preserves the rest of the request.

There is one retry per run, even if the next answer repeats the claim. Forced final passes, auxiliary runs and hidden history are excluded. The wake prompt and receipt stay unchanged. The race tests in `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts` cover both a companion read and text before delegation.
