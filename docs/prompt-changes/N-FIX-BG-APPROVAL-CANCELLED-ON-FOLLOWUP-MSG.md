# Task status reports awaiting approval

`task_status` now reports `等待用户确认` (en: `waiting for user approval`) instead of `进行中` (`in progress`) for running `delegate_task` background tasks and `spawn_agent` background helpers that are currently blocked on an open user approval card.

The awaiting-approval state is also included in the `task_status` deduplication signature so transitions between `running`, `awaiting_approval`, and `running` within a single user turn are never collapsed into the "unchanged" short hint. No tool schemas, permissions, or system prompts changed.
