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

The terminal ledger and persisted result now share the public action receipt
for failed delegated tasks. When the model service is unavailable, the result
explains the interruption in the UI language and retains saved paths and any
check-first reminder. The wake still receives the original diagnostic. For a
file-only idle stop, the public receipt retains the existing elapsed time and
adds the saved paths. These are changes to task history, with no new instruction
or tool schema.

If the stream stalls after the first output, the saved-file receipt now says
the task stopped while waiting for the remaining response. The raw watchdog
error stays in the diagnostic and wake input. Previously it could be copied
into the public task history before the file list.

A desktop batch is now listed step by step. Previously a batch that clicked and
pressed Return appeared in the result and the failed wake as one generic
"desktop action batch", and a batch whose later step failed was not listed at
all, so the main chat could not say that the submit key had been sent. The list
now names each delivered step in order (`点击、按下 Return 键` / `click, pressed
Return`). It leaves out failed and unattempted steps, plain pointer moves, and
typed values. The check-first rule is unchanged and still depends on a click,
key press or typing.

When a batch step is rejected by the system, the tool error now reads
`batch failed at index N (<step>): <reason>` instead of `Action failed: <reason>`,
the same form other failed steps already used. No tool schema changed.
