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

## Rework r1 (2026-12-26)

Started at PR #5403 tip `b7a325397999fb271d2e015bc3b385a75c6bc9d3`. Fetched `origin/main` at `9e125c91a2b3ff9340c52b7e68ba8d9c748b0287`. No merge needed. The merge base remains `b981235e3`.

I1 accepted in `df5675d35`. Provider exhaustion preserves the final ContextLengthExceededError. Proactive exhaustion captures the projected count and target before dispatch. Both keep localized guidance. RunFinalizer previously emitted RUN_FAILED unconditionally. It now passes the context code and requested/max details to the card classifier while retaining RUN_FAILED for other failures.

I2 accepted in `16617cf66`. Ran `npm run acceptance:snapshot-replay:record` at the merge base and `df5675d35` in separate worktrees. Both self-verified. `diff -qr` between recordings exited 0 across 78 files. Compared with checked-in fixtures, all 17 canonical requests matched after accounting for calendar, OS, shell, time zone and availability of the Jev-dependent decide tool. Restored the fixtures from backup and recorded the comparison in the request-replay README per RC-10. The corpus does not exercise overflow.

## 验收条件对照

> ① Context overflow or post-compression threshold overrun progresses through multiple ordered shrink tiers instead of failing/pausing after a single boolean retry.

Passed in the targeted Vitest run below. Pipeline and inference exercise truncate, compact and drop, including proactive escalation.

> ② Each tier preserves valid message/tool-call pairing and strictly reduces context size or advances to the next tier; exhausting all tiers terminates cleanly with `shouldPause` (zero infinite retry loops).

Passed in the targeted Vitest run below. The ladder tests cover paired exchanges and protected content. Inference stops after four provider calls or before dispatch on proactive exhaustion. The finalizer test checks card classification and counts.

> ③ A subsequent successful inference turn resets the ladder state so later overflows start from Tier 1 again.

Passed in the targeted Vitest run below. The same inference fixture succeeds and starts a later overflow at Tier 1.

> ④ Automated tests cover Tier 1 recovery, multi-tier escalation through Tier 3, ladder exhaustion pause, reset on success, and JEV protection parity. Reverse mutation: short-circuit the ladder back to single-step pause on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed in the targeted Vitest run below. The original single-tier mutation above failed five tests and passed 34 after restoration. The fresh run includes JEV protection.

> ⑤ Expected gain: Long sessions recover smoothly from context overflow across progressive shrink tiers instead of prematurely pausing and asking the user to abandon the conversation, proven by deterministic compression pipeline and inference recovery tests.

Passed in the targeted Vitest run below. The real pipeline and deterministic provider fixture complete long requests on Tier 1 and Tier 3. No live provider was used.

## 反向变异

The original ladder mutation remains under Reverse mutation above. For I1, backed up inferenceContextRecovery.ts and runFinalizer.ts, added regression assertions and ran `npx vitest run --maxWorkers=2 tests/unit/agent/inference.streamResumeB2.test.ts tests/unit/agent/runtime/runFinalizer.failedModel.test.ts` before the fix. Restored both source copies before applying the fix. The same tests passed in the seven-file run below.

```text
 FAIL  tests/unit/agent/inference.streamResumeB2.test.ts > inference context shrink retries > ends the turn once all three retries overflow
AssertionError: expected Error: 此轮已暂停。精简对话后，继续处理当前请求所需的内容仍超过可用容量。请… to match object { …(4) }
 FAIL  tests/unit/agent/inference.streamResumeB2.test.ts > inference context shrink retries > pauses before dispatch when all tiers leave the projected request over the summary threshold
AssertionError: expected Error: 此轮已暂停。精简对话后，继续处理当前请求所需的内容仍超过可用容量。请… to match object { …(3) }
 FAIL  tests/unit/agent/runtime/runFinalizer.failedModel.test.ts > RunFinalizer 失败事件 > preserves context limits for the error card
AssertionError: expected { code: 'RUN_FAILED', …(8) } to match object { category: 'context_length', …(2) }
 Test Files  2 failed (2)
      Tests  3 failed | 52 passed (55)
```

For I2, ran `node scripts/ci/snapshot-replay-sync-gate.mjs` with the backed-up corpus restored before adding the confirmation, then repeated with the confirmation.

```text
[snapshot-replay-sync-gate] ✗ 改了模型可见行为面但没同 PR 重录 request-replay 快照。敏感变更：src/host/agent/runtime/contextAssembly/compression.ts, src/host/agent/runtime/contextAssembly/inference.ts, src/host/agent/runtime/contextAssembly/inferenceContextRecovery.ts, src/host/agent/runtime/contextAssembly/messageBuild.ts, src/host/agent/runtime/contextAssembly/shared.ts。请跑 npm run acceptance:snapshot-replay:record 并把快照diff随本 PR 提交；若确认改动行为不可见（注释/重命名），重录确认零漂移后在 packages/internal/evaluation-center/snapshots/request-replay/README.md 的「重录确认」节追加一行说明。
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=b981235e38，敏感变更 5 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

## Acceptance self-check

`npm run typecheck` exited 0. `npx eslint $(git diff --name-only -- '*.ts')` on the seven r1 TypeScript files exited 0 without diagnostics. `git diff --check origin/main...HEAD` passed.

`npx vitest run --maxWorkers=2 tests/unit/context/{compressionPipeline,compressionPipelineJevProtection,compressionState,contextShrinkLadder}.test.ts tests/unit/agent/{contextAssembly,inference.streamResumeB2,runtime/runFinalizer.failedModel}.test.ts`

`node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` exited 0. Ran `npm run acceptance:snapshot-replay` against the retained corpus.

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
 Test Files  7 passed (7)
      Tests  179 passed (179)
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 扫描 22 个命中文件、113 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮
```

`npm run gates:fast` stopped at input discovery on `16617cf66`. The private evaluation answer archive is unavailable. Subsequent gates did not run. Applying the cloud exception for updating the existing draft. The queue helper is absent, so `mq-gate.sh --check N-COMPACT-LADDER` could not launch Swarm CI. No full CI pass claimed.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=236d0bb2-f59e-4dcd-a107-55adb3271bee
/bin/bash: line 1: mq-gate.sh: command not found
```

## 任务书缺什么、我假设了什么

The proactive maximum is the history budget used by the ladder because no provider request occurred. The host test exercises the shared error classifier. No renderer or interaction code changed, so Playwright was inapplicable. Inference remains 968 lines. The initial npm install hit EAI_AGAIN for NuGet. Used the repository cloud bootstrap with install scripts disabled, rebuilt native SQLite and ran `npm rebuild node-pty` for Bash replay.

证据档位：static-contract + hermetic-protocol + fault-injection

## Rework r2 (2026-12-26)

This section replaces the tier descriptions above, which no longer match the code.

- The three levels now carry their own values: 10, 6 and 3 recent messages, 2000, 800 and 400 tokens per tool result, and tool rounds collapsed from 3, 2 and 2 messages. They are defined once in `CONTEXT_SHRINK_LEVELS`.
- Recovery no longer changes only the projection. When the provider rejects a request as too long, the stored history is compacted too, through `checkAndAutoCompress({ providerConfirmedOverflow: true })`. If that is rejected or fails, the projection keeps shrinking.
- When every level is used up, the error card first says how many recent rounds Neo kept, then gives the advice.
- A request that Neo's own estimate still finds too large after the last level is sent anyway, with one `<context-window-too-small>` note. The r1 statements that this case stops before dispatch, and that the note and one budget entry were removed, no longer apply. The turn ends with the card only after the provider rejects the request and the retries are used up.
- The cap on consecutive paid summaries from `main` is back. At the cap only the free levels run, also between the levels of one overflow.
- A tool round is collapsed only when the call and all its results sit together.
- The default AI SDK engine reported an overflow as a plain API error, so the ladder never started there. `readContextLengthError` now recognizes it, including HTTP 400 rejections without usable sizes that say `prompt is too long`, `input is too long`, `maximum context length` or `context_length_exceeded`. The card then gives no token counts.
- The recent messages a level promises to keep also survive in the stored history, through summaries and checkpoint rebuilds alike.
- The cap on a tool result includes the archive notice.
- The strip that says Neo is cleaning up before it continues disappears once the same turn ends with the error card.

What changes for the model is described in `docs/prompt-changes/N-COMPACT-LADDER.md`.
