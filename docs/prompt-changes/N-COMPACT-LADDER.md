# What the model sees after a context overflow

When a conversation no longer fits, Neo now shrinks the history in up to three levels and retries. Before this change it compacted once and then paused. The system prompt, tool descriptions and requests that fit are unchanged.

| Level | Recent messages kept | Longest tool result | Finished tool rounds collapsed from |
|---|---|---|---|
| 0 | 10 | 2000 tokens | 3 messages |
| 1 | 6 | 800 tokens | 2 messages |
| 2 | 3 | 400 tokens | 2 messages |

The values live in `CONTEXT_SHRINK_LEVELS` in `src/shared/constants/agent.ts`.

In a shrunk request the model can see:

- **Shortened tool results.** Older results keep their start, their end and any error lines. If the full text was archived, the notice with its reference stays, so the model can read it back.
- **Collapsed tool rounds.** A finished run of tool calls becomes one short extract taken from the original text. No model writes it, so it costs nothing and adds no claims of its own.
- **Excerpts of older turns** from level 1 on.
- **Missing oldest messages** at level 2 only, and only outside the 3 most recent messages.
- **A `[Context Handoff]` summary** in place of older stored history. This is the existing compaction, now also run when the provider rejects a request as too long. Without it, every later request would overflow again.

The model never sees a tool call without its result. The current request, fresh tool results, pinned messages and evidence stay in full.

The provider's rejection starts the ladder on both model engines. The default engine reports it as a plain API error, which is now recognized when it states both the requested size and the limit.

Ordinary requests are byte for byte the same as before. The replay corpus was recorded on the base commit and on this branch, and all 8 sessions (17 turns) match. The shrunk requests are covered by `tests/unit/context/contextShrinkLadder.test.ts` and `tests/unit/agent/inferenceOverflowCompaction.test.ts`.
