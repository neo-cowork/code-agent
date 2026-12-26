# N-COMPACT-LADDER evidence

The acceptance baseline is the `origin/main` commit fetched at the start of the run, `b981235e38af72d19d49979ce1bca08815a0c57d`. The delivery branch is `mq/compact-ladder`.

## Acceptance

> ① Context overflow or post-compression threshold overrun progresses through multiple ordered shrink tiers instead of failing/pausing after a single boolean retry.

The initial model request uses ordinary projection. On a provider overflow, inference asks the pipeline to reproject history with one additional tier per retry. A summary attempt also queues a projected token-budget check for the next request. That path applies successive tiers until the estimate fits or the ladder is exhausted, before dispatching the request.

> ② Each tier preserves valid message/tool-call pairing and strictly reduces context size or advances to the next tier; exhausting all tiers terminates cleanly with `shouldPause` (zero infinite retry loops).

Tier 1 shortens consumed, unprotected tool outputs. Tier 2 retains bounded excerpts from older middle turns and removes completed exchanges as units. Tier 3 drops eligible history oldest first, including completed tool steps earlier in a long active request. The system messages, active user request, fresh tool results, pending exchanges, evidence, and pinned or retained messages are protected. Provider recovery caps dispatch at the original request plus three retries. A proactive budget overrun sets `shouldPause` if the projected view still exceeds the target after Tier 3. Both exhaustion paths terminate through the normal run error finalizer with localized guidance to narrow the request or reduce attachments.

> ③ A subsequent successful inference turn resets the ladder state so later overflows start from Tier 1 again.

The inference test observes request depths `0, 1, 0, 0, 1` across recovery, an ordinary successful turn, and a later overflow. A retry that fails for another reason propagates that failure and clears the retry depth.

> ④ Automated tests cover Tier 1 recovery, multi-tier escalation through Tier 3, ladder exhaustion pause, reset on success, and JEV protection parity. Reverse mutation: short-circuit the ladder back to single-step pause on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The targeted cases exercise the real compression pipeline and inference orchestration with a deterministic provider fixture. The existing JEV protection suite exercises the fresh and user-pinned protection set. The new pipeline tests additionally exercise evidence and cross-turn pairing during ladder recovery.

> ⑤ Expected gain: Long sessions recover smoothly from context overflow across progressive shrink tiers instead of prematurely pausing and asking the user to abandon the conversation, proven by deterministic compression pipeline and inference recovery tests.

The provider fixture accepts a Tier 1 retry in one case and only accepts the Tier 3 request in another. Persistent overflow exercises the cap. The proactive exhaustion test verifies that the runtime pauses without sending an oversized request.

## Implementation decisions

- Recovery changes the model-facing projection. The stored transcript remains available for display and recall. Tier 2 uses extractive excerpts to avoid another paid summary call during recovery.
- Tier 3 preserves the latest assistant step and can remove earlier completed exchanges within the current user turn. Cross-turn exchanges and tool messages with an absent partner stay intact.
- The old model-facing pause injection was removed. The attention-budget inventory and exact call-count baseline decreased by one. Token ceilings stayed at 86 for unconditional static injections and 103 for voice.
- `inference.ts` decreased from 1,027 to 968 lines. The ladder and its inference adapter both stay under 300 lines. There are no renderer or interaction changes requiring Playwright.

## Local checks

`npm run typecheck` exited 0.

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
```

`npx eslint <24 changed TypeScript files>` exited 0 with no diagnostics. `git diff --check origin/main` exited 0.

`node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs` exited 0.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

Targeted Vitest exited 0. The run used `npx vitest run --maxWorkers=2` with `compressionPipeline.test.ts`, `compressionPipelineJevProtection.test.ts`, `compressionState.test.ts`, `contextShrinkLadder.test.ts`, and all 12 affected agent test files.

```text
 Test Files  16 passed (16)
      Tests  283 passed (283)
   Duration  158.44s (import 57%, transform 33%, tests 9%, setup 1%)
```

The fast gate reached its input check and stopped because the private evaluation answer archive is absent. It looks for `code-agent-private-archive/eval` in a sibling directory or for an override at `NEO_EVAL_ANSWERS_DIR`. Later fast-gate steps were never reached. This is the documented Cloud exception for draft delivery.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=87bb1c08-b268-4365-846b-8583234ea83b
```

## Reverse mutation

In a detached worktree at `9ea23640c`, the ladder source was backed up, then its ordered tier list was reduced to `['truncate']`. Ran `npx vitest run --maxWorkers=2 tests/unit/context/contextShrinkLadder.test.ts tests/unit/agent/inference.streamResumeB2.test.ts`. Exit code 1 and the raw failing assertions follow.

```text
 FAIL  tests/unit/agent/inference.streamResumeB2.test.ts > inference context shrink retries > succeeds against the provider on the Tier 3 request
AssertionError: promise rejected "Error: 此轮已暂停。精简对话后，继续处理当前请求所需的内容仍超过可用容量。请…" instead of resolving
 FAIL  tests/unit/agent/inference.streamResumeB2.test.ts > inference context shrink retries > ends the turn once all three retries overflow
AssertionError: expected [ +0, 1 ] to deeply equal [ +0, 1, 2, 3 ]
 FAIL  tests/unit/agent/inference.streamResumeB2.test.ts > inference context shrink retries > pauses before dispatch when all tiers leave the projected request over the summary threshold
AssertionError: expected [ 'truncate' ] to deeply equal [ 'truncate', 'compact', 'drop' ]
 FAIL  tests/unit/context/contextShrinkLadder.test.ts > context shrink ladder after normal compression > compacts the middle atomically then drops oldest turns to the strict target
AssertionError: expected [ 'truncate' ] to deeply equal [ 'truncate', 'compact' ]
 FAIL  tests/unit/context/contextShrinkLadder.test.ts > context shrink ladder after normal compression > protects evidence, user interventions, and cross-turn exchanges even when no tier can fit
AssertionError: expected [ 'truncate' ] to deeply equal [ 'truncate', 'compact', 'drop' ]
 Test Files  2 failed (2)
      Tests  5 failed | 29 passed (34)
```

Restored the source from backup, confirmed a clean tracked diff, and reran the same command. Exit code 0.

```text
 Test Files  2 passed (2)
      Tests  34 passed (34)
```

证据档位：static-contract + hermetic-protocol + fault-injection
