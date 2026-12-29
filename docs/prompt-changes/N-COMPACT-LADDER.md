# What the model sees after a context overflow

When a conversation no longer fits, Neo now shrinks the history in up to three levels. Before this change it compacted once and then paused. The system prompt, tool descriptions and requests that fit are unchanged.

There are two ways in: the provider rejects a request as too long, or Neo's own estimate is over its summary threshold. Both walk the levels in the same place, `stepShrinkLevels` in `compression.ts`. After each level it recounts the history that is left (`postTokens`) and compares it with the target. If that fits, it stops. If not, it goes to the next level. A request that Neo already estimates to be too long is sent only at the last level, because the estimate can be wrong.

- **After a provider rejection** the target is the window the provider named, less the reply reserve and the prompt, and never above the summary threshold. If the provider rejects the shrunk request too, the next walk starts one level higher. After the last level the turn ends, so there are at most three retries, and usually one.
- **From Neo's own estimate** the target is the summary threshold. The first level keeps the number of recent messages set in the settings (10 by default).

The recount measures what the request will carry. Repeated Read results count as receipts, and older images over the provider's image budget do not count, because the request leaves both out. Counting them in full made Neo go one level further than needed, which cost an extra summary and dropped recent messages the model could have kept. The estimate and the request use the same function, `projectRequestEntries` in `transcriptProjection.ts`. Estimating changes nothing in the stored history and shows the user no notice.

Each level first compacts the stored history with its own count, then recounts. Each level pays for at most one summary. After a summary that failed or saved too little, the rest of the walk is free and only shrinks the request.

| Level | Recent messages kept | Longest tool result | Finished tool rounds collapsed from |
|---|---|---|---|
| 0 | 10 | 2000 tokens | 3 messages |
| 1 | 6 | 800 tokens | 2 messages |
| 2 | 3 | 400 tokens | 2 messages |

The values live in `CONTEXT_SHRINK_LEVELS` in `src/shared/constants/agent.ts`. The longest tool result includes the archive notice.

In a shrunk request the model can see:

- **Shortened tool results.** Older results keep their start, their end and any error lines. If the full text was archived, the notice with its reference stays, so the model can read it back.
- **Collapsed tool rounds.** A finished run of tool calls becomes one short extract taken from the original text. No model writes it, so it costs nothing and adds no claims of its own. A round is collapsed only when the call and all its results sit together. If a system note separates parallel results, that round stays as it is. This rule is in the shared collapse layer, so it also applies to ordinary compression.
- **Excerpts of older turns** from level 1 on.
- **Missing oldest messages** at level 2 only, and only outside the 3 most recent messages.
- **A `[Context Handoff]` summary** in place of older stored history. This is the existing compaction, now also run when the provider rejects a request as too long, and run again with a smaller count when the history is still over the target. Without it, every later request would overflow again. A summary or a checkpoint rebuild replaces only messages older than the ones the level keeps. If fewer than two are older, the stored history stays as it is. After two paid summaries in a row that leave the stored history over Neo's own summary threshold, the remaining levels run without paying for another. If the provider's window is much smaller than the one Neo has configured, the history can be under that threshold and still not fit. Then one overflow can pay for up to three summaries, one per level.
- **A `<context-window-too-small>` note**, at most once per run, when Neo's own estimate stays over the threshold after level 2. The old note came after repeated summaries and only gave advice. The new one first says how many recent rounds were kept, with the real number, and then asks the model to narrow the task. It follows the interface language. The request is still sent, because the threshold is well below what the model accepts. Automatic compaction then stays off for the rest of the run.

If the provider rejects the request after the last level, the turn ends with the error card and the model is not called again.

The model never sees a tool call without its result. The current request, fresh tool results, pinned messages and evidence stay in full.

The provider's rejection starts the ladder on both model engines. The default engine reports it as a plain API error, which is now recognized in two cases: when it states both the requested size and the limit, and when an HTTP 400 without usable sizes says `prompt is too long`, `input is too long`, `maximum context length` or `context_length_exceeded`. Quota, authentication and image errors do not start the ladder.

Ordinary requests are byte for byte the same as before. The replay corpus was recorded on the base commit and on this branch, and all 8 sessions (17 turns) match. It contains no system note between parallel results. That case is covered by `tests/unit/context/layers/contextCollapse.test.ts`. The shrunk requests are covered by `tests/unit/context/contextShrinkLadder.test.ts` and `tests/unit/agent/inferenceOverflowCompaction.test.ts`.

## Why this touches shared layers, and what was checked again

The ladder reuses three layers that ordinary requests also pass through, so each change there is limited to the ladder's own calls:

- **Tool result budget** (`toolResultBudget.ts`): the ladder passes its own function that fits text and notice into the cap. Without that function the text is built exactly as before.
- **Checkpoint rebuild and summary compaction** (`checkpoint/tail.ts`, `compactionService.ts`): the first message to protect is an optional argument. Only a retry after a provider rejection sets it.
- **Context collapse** (`contextCollapse.ts`): the complete-round rule applies everywhere, as described above.

Checked again: the unit tests in `tests/unit/context`, the inference and compression tests in `tests/unit/agent`, the error card and turn projection tests, and the request replay corpus.
