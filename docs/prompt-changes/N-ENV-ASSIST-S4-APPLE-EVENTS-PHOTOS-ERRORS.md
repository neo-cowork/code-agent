# Photos album export failure results

`photo_archive` now returns a short, localized failure reason instead of subprocess output. The model receives `awaiting_permission`, `not_authorized`, `timeout`, or `not_found` when the reason is known; other export failures still return `ARCHIVE_FAILED`. The message tells the model what the user can do next without exposing the script or its temporary paths. Tool inputs, success output, skill instructions, and approval rules are unchanged.
