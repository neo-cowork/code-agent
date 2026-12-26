# Task status reports awaiting approval

`task_status` now reports `等待用户确认` (en: `waiting for user approval`) instead of `进行中` (`in progress`) for running `delegate_task` background tasks and `spawn_agent` background helpers that are currently blocked on an open user approval card.

The awaiting-approval state is also included in the `task_status` deduplication signature so transitions between `running`, `awaiting_approval`, and `running` within a single user turn are never collapsed into the "unchanged" short hint. No tool schemas, permissions, or system prompts changed.

`cancel_task` and `steer_task` also accept the exact `short_name` that was written in `delegate_task`, not only the shortened name shown to the user (for example `删除旧草稿` for a task shown as `删除旧`). A name that merely shortens to the same key is not a match, so naming `删除草稿2` leaves a running `删除草稿1` alone. Existing title and short-name matching is unchanged.
