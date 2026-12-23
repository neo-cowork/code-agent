# Partial results after a background helper stops

The completion reminder lists surviving files relative to the helper’s working directory. It shows up to 20 paths and reports the total when truncated. A user denial adds the approval description or its target, limited to 240 characters.

Both inline and wake instructions ask the parent to name the files already written and explain the unapproved step in plain language. Without a file list, the parent should make no file claim. This leaves approval decisions, wake scheduling and notification titles unchanged.

For relative paths in an isolated worktree, the reminder distinguishes temporary writes from files in the parent folder. If cleanup has already removed the worktree, the parent must explain that the files were written there and subsequently removed.
