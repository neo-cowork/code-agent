# N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS

No model-visible prompt text, tool schema, choice labels or version changed. After an explicit Queue answer, an external session freeing capacity can now start the original voice request. The executor receives the stored prompt and session through the existing launch path. The coordinator ignores answers for disposed bindings.

The existing prompt receipt path resolved with `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`. Receipt generation remains with the queue.
