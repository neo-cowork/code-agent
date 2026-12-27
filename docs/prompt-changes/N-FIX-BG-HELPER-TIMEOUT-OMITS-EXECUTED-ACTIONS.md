# N-FIX-BG-HELPER-TIMEOUT-OMITS-EXECUTED-ACTIONS — model-visible changes

No system prompt, tool schema or PROMPT_VERSION surface changed.

The only model-visible change is data inside an existing note. When a delegated background task ends failed or
cancelled, `ExecutedTaskActionsTracker` (`src/host/services/commandCenter/executedTaskActions.ts`) already appended
"停下前已执行的操作：…" / "Actions already executed before stopping: …" to the task result and the failed wake prompt
listed `task.executedActions`. Those lists now also contain files the task really wrote with Write / Edit / Append,
as `已保存文件 <path>` / `saved file <path>`, where the path is relative to the task folder or only the file name.
Failed, denied and `executionStarted: false` calls are not listed; a written file does not trigger the
"check the target window first" rule, which stays limited to clicks, key presses and typing.

When the user completes a sensitive step before another action is sent, the failed
wake includes the existing hand-back sentence separately from Neo's actions.
The persisted timeout result uses the human-readable stop notice. It contains
the saved paths or the sent input labels without echoing the provider error.

The failed wake distinguishes a recorded write from the background task's final
delivery checks. A later read can establish specific observations but cannot
retroactively finish those checks. The footer on the main chat's reply names
the outstanding check. If the report itself fails, the host keeps its existing
standalone warning for each unverified file.

When a task becomes idle after sending input, the wake now carries the same
elapsed time, sent actions and check-first advice as the task card. This removes
the unconditional retry suggestion that could trigger a second submission.
Approval waits, system permission prompts and idle tasks without sent input
retain their previous wording.
