# Retry Mail and Reminders while macOS permission is undecided

When an enabled native connector reports `failed` with `awaiting_permission`, a matching request can again expose its write tools in both the foreground list and deferred preload. The model can retry the requested action after the user answers late, including while access to Reminders data is still undecided.

The tool runner still checks permission before execution. A refusal or a Mail timeout still limits native access to the read tool. Connector scope, read continuations, prompts and tool schemas are unchanged.
