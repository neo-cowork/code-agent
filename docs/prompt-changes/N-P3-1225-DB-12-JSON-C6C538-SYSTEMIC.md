# Background wake task names

The shared foreground-wake reply rule now asks the model to refer to a task using the user's own wording or a familiar phrase in the selected reply language. It tells the model to avoid internal task labels and invented abbreviations. The rule covers both wake result branches, including when the stored short name or result text is English and the user request is Chinese.

The task-scoped language precedence from #5352 remains in effect. The scheduled summary prompt already explicitly selects the summary language from the task and is byte-identical.
