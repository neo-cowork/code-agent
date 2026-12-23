# Note after the user takes the computer back

The user can now stop Neo from operating the computer by pressing Esc twice in any app, or by moving the real mouse while Neo holds the pointer. The run ends like an ordinary Stop, so the next request would only show a cut-off turn. The model could then resume the desktop task by itself, which is exactly what the user stopped.

After such a stop, the next request carries a short `<computer_use_stopped>` block. It says that the user stopped Neo, that the task is unfinished, and that Neo must not retry or continue on its own but ask what to do next. The block goes away once the user has replied. An ordinary Stop adds nothing.

No tool schema, permission or base prompt changes.
