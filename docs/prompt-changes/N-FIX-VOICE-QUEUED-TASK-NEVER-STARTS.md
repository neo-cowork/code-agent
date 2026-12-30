# N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS

No model-visible prompt text, tool schema, choice labels or version changed. After an explicit Queue answer, an external session freeing capacity can now start the original voice request. The executor receives the stored prompt and session through the existing launch path. The coordinator ignores answers for disposed bindings.

The existing prompt receipt path resolved with `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`. Receipt generation remains with the queue.

## 2026-12-30

The `[任务结果]` / `[Task result]` row of a finished voice job now carries the cleaned full report, up to 1,500 characters, the same limit as text jobs. It used to carry the 120-character spoken version, so the chat and later model turns lost everything after the cut. Prompt text, tool schemas and speech text are unchanged.

The delivery check no longer treats status words such as “待补测” as an unfilled “待补” placeholder. Its repair message to the model is unchanged and is sent less often.
