# Bind a chat schedule to the file it updates

- `schedule_task` takes an optional `targetArtifactPath`. The model fills it in only when a recurring request updates a specific file that already exists in the conversation's folder.
- The description tells the model to leave it out for reminders, read-only checks, one-time tasks and requests with no concrete file. Those requests produce the same draft as before.
- The host checks that the path is a real file inside the folder before the card appears. An invalid path returns an error the model can correct, and no card or task is created.
- The user still confirms on the card, which names the file.
