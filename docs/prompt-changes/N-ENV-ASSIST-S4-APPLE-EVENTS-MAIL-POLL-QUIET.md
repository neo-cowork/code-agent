# Scheduled task inventory distinguishes Mail permission states

`list_scheduled_tasks` reports `mailAccessPending: true` on enabled tasks waiting for their first Mail permission decision. This lets Neo explain that the user can allow Mail access from the task detail and that the background task will resume on its own. `mailAccessLost: true` still describes a denial; the recovery action for that state is in System Settings. Neither field changes the task's enabled setting.
