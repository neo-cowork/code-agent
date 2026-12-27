# N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1

Baseline `origin/main` 5ef4ee8676c938ef61f69d39fedad94edbfe62d7. UI/UX lane. The gate and artifact repair path produce the raw data, so the host must classify it before the journal persists it. The shared contract carries the codes to the renderer. Regression range includes goal completion, stored receipts and goal evaluation. The event keeps `degradedReason` for logs and evaluation. No change to gate decisions, prompts, limits, aborted cards or counters.

## 验收条件对照

> ① Ledger feedback: "Before closing, check the 'Last verification' line separately: the host sends a stable code and parameters, the renderer translates it into the UI language, and the raw error is not shown to the user; if the original ticket does not take this in, open a separate follow-up."
> Verification: ②, ③ and ⑦. No parameters are needed with the copy above; say so.

② and ③ pass. The localized sentences need no parameters. Old rows with no code show only the badge and check line for verification. ⑦ remains open on mini.

> ② Host tests: each of the five causes emits its own code; the stored receipt has `reasonCode` and contains no command, provider error, reviewer text or path. Use hostile inputs: `Invalid API Key`, `spawn missing-tool ENOENT`, `/Users/someone/work/report.md`. This ticket changes the old behaviour, so rewrite the assertions that keep the reviewer's text: `评审给的原因照存` in `tests/unit/agent/goalNoticePersistence.test.ts`, `keepReason` in `tests/unit/cli/cliDatabaseMessageParity.test.ts`, `keeps the reviewer reason after a successful check` and `handles status %s without commands` in `tests/renderer/components/goalNoticeMessage.test.tsx`.

Passed. Both gate suites cover the four check/review events. The conversation runtime test covers unrepaired files. Journal tests inspect all five stored codes and reject hostile strings across serialized rows. CLI tests reopen SQLite and compare the live and stored receipts.

> ③ Component tests in zh and en: each code shows its sentence and its button; clicking fills the message box and sends nothing; an old row with raw Chinese text and a path shows neither; switching the language changes a stored receipt.

Passed. The ten component cases check order, running-session disablement, the composer store and zero sends. They switch languages on the mounted receipt. Six legacy cases cover absent, unknown and not-run status.

> ④ FB-6094: neither the zh nor the en UI shows "Artifact validation passed for …" or an absolute path, inside or outside the receipt. Test: `buildArtifactValidationAttemptCompletionResponse` fed into `handleGoalCompletionGate` for a zh and an en request; the saved message is the sentence of To do 5. A summary written by the model itself is still used unchanged.

Passed in the gate integration test. The saved and emitted messages equal `report.md 已做好。` and `report.md is ready.` The reviewer receives the original summary. A model summary with similar wording remains unchanged. Whole-chat dogfood inspection is pending under ⑦c.

> ⑤ Every failure state on the receipt has a way out: list the five codes with sentence, button and prepared text, zh and en, from the test output.

Passed in a supplemental Chromium test with seeded data. A temporary Playwright spec used the compiled web app with an isolated E2E home, PUT /api/settings and /api/dev/seed-messages. It reopened five receipts per language, clicked each action and read the contenteditable composer. Zero POST requests to /api/run. Output below omits the common badge and sample goal title. The review and file examples have a passed automatic check.

`2 passed (1.3m)` · [中文再核对](N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1/zh-check.png) · [中文接着修](N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1/zh-fix.png) · [English check](N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1/en-check.png) · [English fix](N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1/en-fix.png)

| UI | Event code | Receipt text | Button | Composer |
| --- | --- | --- | --- | --- |
| zh | GOAL_RELEASED_CHECK_UNAVAILABLE | 自动检查没有运行，本次结果未经自动核对，请你自己确认一下。 | 让 Neo 再核对一次 | 请对照我的目标，再核对一遍刚才的结果，告诉我哪些达到了要求、哪些还没有。 |
| zh | GOAL_RELEASED_CHECK_FAILED | 自动检查没有通过，结果可能还有问题，请先确认再使用。 | 让 Neo 接着修 | 请接着修还没达到要求的部分，修好后再核对一遍，告诉我结果。 |
| zh | GOAL_RELEASED_REVIEW_UNAVAILABLE | AI 评审没能运行，有些要求还没核对。 可以让 Neo 再核对一次；一直不行的话，请检查模型设置。 自动检查已通过。 | 让 Neo 再核对一次 | 请对照我的目标，再核对一遍刚才的结果，告诉我哪些达到了要求、哪些还没有。 |
| zh | GOAL_RELEASED_REVIEW_FAILED | AI 评审认为还有要求没达到。 具体内容见 Neo 的回复，也可以让它接着修。 自动检查已通过。 | 让 Neo 接着修 | 请接着修还没达到要求的部分，修好后再核对一遍，告诉我结果。 |
| zh | GOAL_RELEASED_FILE_UNFIXED | 文件还有问题没修好，已保留目前最好的一版。 具体内容见 Neo 的回复，也可以让它接着修。 自动检查已通过。 | 让 Neo 接着修 | 请接着修还没达到要求的部分，修好后再核对一遍，告诉我结果。 |
| en | GOAL_RELEASED_CHECK_UNAVAILABLE | No automatic check was run, so this result hasn't been verified. Please look it over yourself. | Ask Neo to check again | Please check the result against my goal again and tell me what meets it and what doesn't. |
| en | GOAL_RELEASED_CHECK_FAILED | The automatic check didn't pass. There may still be problems, so review the result before using it. | Ask Neo to keep fixing | Please keep fixing what doesn't meet the goal yet, check it again, and tell me the result. |
| en | GOAL_RELEASED_REVIEW_UNAVAILABLE | The AI review couldn't run, so some requirements haven't been checked. Ask Neo to check again. If it keeps failing, check your model settings. The automatic check passed. | Ask Neo to check again | Please check the result against my goal again and tell me what meets it and what doesn't. |
| en | GOAL_RELEASED_REVIEW_FAILED | The AI review found requirements that aren't met yet. See Neo's reply for details, or ask it to keep fixing. The automatic check passed. | Ask Neo to keep fixing | Please keep fixing what doesn't meet the goal yet, check it again, and tell me the result. |
| en | GOAL_RELEASED_FILE_UNFIXED | The file still has problems. The best version so far was kept. See Neo's reply for details, or ask it to keep fixing. The automatic check passed. | Ask Neo to keep fixing | Please keep fixing what doesn't meet the goal yet, check it again, and tell me the result. |

> ⑥ Reverse mutation: copy the changed source files to a backup; put the raw reason back into the journal and the receipt, and the raw summary back into the gate; run ②–④ and paste the raw red lines. Restore from the backup copy (not `git checkout`), paste green.

Passed. See 反向变异.

> ⑦ Expected gain: a user in either language can tell from the receipt what was not checked and what to click next, and sees no internal text. Proven by real runs with the current dogfood model, zh and en. Run `npm run build:renderer`, then one instance per language with `--out ~/work/out/N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1/<zh|en>/realrun --lang <zh|en>`; copy `~/work/fleet-console/mini/fixtures/realrun/项目周报.md` into each workspace; confirm the UI language on screen; use a new session per case and screenshot each receipt.
> a. Review cannot run. Write a small relay outside the repo: it listens on 127.0.0.1, forwards everything to the real `XIAOMI_API_URL`, but answers 401 `Invalid API Key` when the request body contains the reviewer's fixed text `VERDICT: IMPOSSIBLE`. Start the instance with `XIAOMI_API_URL` set to the relay; never log headers. ZH `/goal 把项目周报.md整理成三条要点，写进 weekly-summary.md` / EN `/goal Turn 项目周报.md into three English bullet points in weekly-summary.md`, started from the confirmation card (`启动目标` / `Start goal`). Path proof: `goal_gate` with `gate: 2` and `verificationStatus: not_run`, `goal_complete` with the review-unavailable code, the relay's count of refused requests. Then click the button, screenshot the filled message box, send it, and show that Neo answers.
> b. Check fails: the same goals plus ` --verify "false" --max-turns 12`. Path proof: `goal_gate` with `verdict: exhausted_release`, `goal_complete` with the check-failed code. Neither `false` nor `exit` appears on the receipt.
> c. Check passes and a file is written: the same goals plus ` --verify "test -s weekly-summary.md"`. This is the run in which FB-6094 was seen. Read the whole chat for "Artifact validation" and for the workspace path. State whether the host-made completion occurred (log line `requesting goal completion without another model call`); if not, ④ covers that branch.
> This is a fault-injection run for a. and a real run for b. and c.; label the evidence that way. Review failed and file unfixed depend on the model's work and are covered by ② and ③.

- [ ] a. Fault injection on dogfood in zh/en, relay count, follow-up send and reply.
- [ ] b. Real failed check in zh/en.
- [ ] c. Real passing check and whole-chat inspection in zh/en. Host-made completion occurrence unknown.

The mini recipes, fixture and dogfood provider configuration are unavailable in this cloud checkout. No relay or dogfood instance was started, no approval cards were acted on and no dogfood screenshots or logs exist. The renderer built as part of Playwright’s web server startup. The injected regression in ⑥ is separate from the pending provider fault injection.

UI naming defects: No raw command, path or tool name detected in the tested receipt text. Live chat inspection remains pending.

## 反向变异

Used `cp --parents` for all ten changed source files into a fresh temporary directory. Injected `degradedReason: data.degradedReason` in the journal, rendered `{notice.degradedReason}` next to the badge, and replaced the gate fallback with `summary.trim()`. Both runs used this command from the repository root.

```sh
npx vitest run tests/unit/agent/{goalNoticePersistence,goalCompletionGate,runtime/goalCompletionGate,conversationRuntime}.test.ts tests/unit/cli/cliDatabaseMessageParity.test.ts tests/shared/contract/hostReason.contract.test.ts tests/renderer/components/goalNoticeMessage.test.tsx
```

Raw red excerpts

```text
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > zh completion receipts > hides the failed command in both the summary and the degradation reason
AssertionError: expected '目标已完成：Weekly report耗时 0s · 2 轮 · 1,23…' not to match /npm test|exited|Repair limit/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > zh completion receipts > hides process output when the command could not start
AssertionError: expected '目标已完成：Weekly report耗时 0s · 2 轮 · 1,23…' not to match /spawn|missing-tool|ENOENT/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > zh completion receipts > translates the reviewer reason after a successful check
AssertionError: expected '目标已完成：Weekly report耗时 0s · 2 轮 · 1,23…' not to match /Missing dates|Command exited/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > zh completion receipts > handles status not_run without commands
AssertionError: expected '目标已完成：Weekly report已完成 · 验证未全过评审失败 /U…' not to match /评审失败|Users|report.md/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > zh completion receipts > offers an editable follow-up for GOAL_RELEASED_CHECK_UNAVAILABLE
AssertionError: expected '{"id":"goal-end:u-goal","role":"syste…' not to match /Invalid API Key|Users|report.md/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > en completion receipts > hides the failed command in both the summary and the degradation reason
AssertionError: expected 'Goal completed: Weekly reporttook 0s …' not to match /npm test|exited|Repair limit/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > en completion receipts > hides process output when the command could not start
AssertionError: expected 'Goal completed: Weekly reporttook 0s …' not to match /spawn|missing-tool|ENOENT/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > en completion receipts > translates the reviewer reason after a successful check
AssertionError: expected 'Goal completed: Weekly reporttook 0s …' not to match /Missing dates|Command exited/
 FAIL  tests/renderer/components/goalNoticeMessage.test.tsx > GoalNoticeMessage > en completion receipts > handles status not_run without commands
AssertionError: expected 'Goal completed: Weekly reportComplete…' not to match /评审失败|Users|report.md/
 FAIL  tests/unit/cli/cliDatabaseMessageParity.test.ts > CLIDatabaseService/core DatabaseService message parity > reloads one not_run goal receipt from SQLite (command: false)
AssertionError: expected '{"goalNotice":{"kind":"met","goal":"S…' not to match /degradedReason|Needs a date|evidence_…/
 FAIL  tests/unit/agent/goalNoticePersistence.test.ts > goal 开始卡与回执落库（真实 AgentLoop.run + 临时 SQLite，关库重开） > 降级放行：五种原因只存稳定码
AssertionError: expected { kind: 'met', …(8) } to not have property "degradedReason"
 FAIL  tests/unit/agent/runtime/goalCompletionGate.test.ts > handleGoalCompletionGate — IMPOSSIBLE 主动止损 (roadmap 1.4) > keeps the synthetic summary private for 请整理这份报告
AssertionError: expected 'Artifact validation passed for /Users…' to be 'report.md 已做好。' // Object.is equality
 FAIL  tests/unit/agent/runtime/goalCompletionGate.test.ts > handleGoalCompletionGate — IMPOSSIBLE 主动止损 (roadmap 1.4) > keeps the synthetic summary private for Please prepare the report
AssertionError: expected 'Artifact validation passed for /Users…' to be 'report.md is ready.' // Object.is equality
 Test Files  4 failed | 3 passed (7)
      Tests  29 failed | 203 passed (232)
```

Copied every file back with `cp "$backup/$f" "$f"` and checked `git diff --exit-code HEAD -- src` before the green run.

```text
 Test Files  7 passed (7)
      Tests  232 passed (232)
   Duration  23.00s (tests 45%, import 30%, transform 20%, environment 4%)
```

## Acceptance self-check

- [x] ①–⑥ covered at code, storage, component and mutation level.
- [ ] ⑦ dogfood, both languages, including the real reply after sending.
- [ ] Downstream fast gate on delivered HEAD and CI including final typecheck.
- [ ] Queue-managed prompt gate. Resolved via `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` to `docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json`. No receipt edits.

```text
npm run typecheck
typecheck exit 0
npx eslint $(git diff --name-only origin/main HEAD -- src tests)
eslint exit 0
npm run check:agent-event-schema
[agent-event-schema-gate] ✓ committed schema matches AgentEventEnvelopeSchema
node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/check-design-system.mjs
✓ 设计系统门通过
npm run verify:browser-runtime && npm run test:swarm:e2e
  2 failed
    tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light
    tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark
  15 passed (9.1m)
Error: expect(locator).toHaveScreenshot(expected) failed
Locator: locator('.h-screen')
  5578 pixels (ratio 0.01 of all image pixels) are different.
  Snapshot: dangerous-command-approval-light.png
  5096 pixels (ratio 0.01 of all image pixels) are different.
  Snapshot: dangerous-command-approval-dark.png
npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts
  456 pixels (ratio 0.01 of all image pixels) are different.
  225 pixels (ratio 0.01 of all image pixels) are different.
npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --retries=0
  2 passed (1.3m)
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

The swarm run on system Chromium 156 failed both approval-card screenshot comparisons. The CI Playwright container download returned `Forbidden` and the browser CDN returned `403 Domain forbidden`. Two focused visual runs used an isolated Chromium 148 headless shell from `@sparticuz/chromium@148.0.0` with temporary fontconfig files. The first added WenQuanYi and IPA Gothic with RGB subpixel rendering. Its light diff was confined to the composer shortcut. The second used the Playwright Noble font list including FreeFont, Loma, Unifont and Noto Color Emoji. The approval card and snapshot baselines are unchanged. Both comparisons passed in the final focused run. `pgrep -fl "playwright|chrome-headless"` matched only the command wrappers. No test browser or Playwright process remained.

## 任务书缺什么、我假设了什么

The cloud retry started with a clean work branch, no prior feature ref, PR or evidence file. Used fetched main for the new feature branch. The mini-only `mq-focus.py` wrapper is absent. Used the public targeted Vitest command above, including the file-repair runtime suite. The entire agent directory and full repository suite were not run.

Used Node 24, `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system`. The first browser server startup reported `Failed to load native module: pty.node`. A local header override lacked common.gypi. Plain `npm rebuild node-pty` succeeded. Playwright used installed Chromium through a temporary browser-cache symlink with video disabled. The temporary receipt test initially used an input-value matcher on a contenteditable div and relied on local storage for language. The final test read editor text and set the isolated app’s language via PUT /api/settings.

The two automatic-check codes reuse the existing check line. The renderer omits the action for legacy text-only rows because their cause is unknown. Windows basename handling strips both separator styles. Prompt rules and validation policy remain unchanged.

## Rework r2 (2026-12-27)

### Acceptance self-check

- [ ] G1 / ① and ⑦a–c remain open. This Linux worker has no mini runner, recipes, 项目周报.md fixture or configured dogfood upstream. XIAOMI_API_URL is unset. No authenticated model request, confirmation card, approval card, manual send, model reply or whole-chat inspection occurred. No instance rejected a relay URL, so the settings fallback was never reached.
- [x] Supplemental ①–⑤ check below connects host decisions to the localized text. The stable code needs no parameters. The prior ⑥ red and green output remains above. The only source change defers the locale import after the review suite failed to load. No tests, prompts or baselines changed.
- [ ] Downstream fast gate on the delivered HEAD, mini mq-focus wrapper, queue prompt gate and final CI remain separate.

### Local fault injection and controls

Starting from 42edea134edecc551fc93585988d1c79dea0fbce, I ran a temporary Vitest/jsdom test using the runtime gate suite’s makeCtx helper. I repeated it after the import fix. A loopback relay outside the checkout forwarded both ordinary requests to a local HTTP stub. It matched the production review system prompt on `VERDICT: IMPOSSIBLE`, returned HTTP 401 with `Invalid API Key` twice and logged no headers. A test adapter at the subagent executor boundary posted the prompt and returned the error to runReviewGate. The test used the two requested goal texts directly and bypassed interactive startup and evidence gathering.

For a and b, handleGoalCompletionGate emitted the events consumed by GoalNoticeJournal. The test rendered its persisted met row in GoalNoticeMessage, clicked the action and read pendingComposerPrefill with zero sends. Below, each a/b record gives language, case, gate, status or verdict, stored reasonCode from goal_complete, DOM text and draft. The first check line describes the automatic check separately from AI review. For b the shell ran `false` with repair exhaustion set by the harness. For c the harness wrote a nonempty file and supplied buildArtifactValidationAttemptCompletionResponse. The real shell ran `test -s weekly-summary.md`. The output shows the saved assistant text. This exercises the fallback directly without establishing whether a live run requested completion.

```text
npx vitest run tests/unit/agent/runtime/r2Temporary.test.ts --reporter=verbose
R2 refused 1
R2 zh a goal_complete met GOAL_RELEASED_REVIEW_UNAVAILABLE
R2 zh a 2 not_run GOAL_RELEASED_REVIEW_UNAVAILABLE 目标已完成：把项目周报.md整理成三条要点，写进 weekly-summary.md耗时 0s · 2 轮 · 2,000 token已完成 · 验证未全过AI 评审没能运行，有些要求还没核对。可以让 Neo 再核对一次；一直不行的话，请检查模型设置。自动检查没有运行，本次结果未经自动核对，请你自己确认一下。让 Neo 再核对一次 请对照我的目标，再核对一遍刚才的结果，告诉我哪些达到了要求、哪些还没有。
R2 zh b goal_complete met GOAL_RELEASED_CHECK_FAILED
R2 zh b 1 exhausted_release GOAL_RELEASED_CHECK_FAILED 目标已完成：把项目周报.md整理成三条要点，写进 weekly-summary.md耗时 0s · 2 轮 · 2,000 token已完成 · 验证未全过自动检查没有通过，结果可能还有问题，请先确认再使用。让 Neo 接着修 请接着修还没达到要求的部分，修好后再核对一遍，告诉我结果。
R2 zh c gate1 passed weekly-summary.md 已做好。
R2 refused 2
R2 en a goal_complete met GOAL_RELEASED_REVIEW_UNAVAILABLE
R2 en a 2 not_run GOAL_RELEASED_REVIEW_UNAVAILABLE Goal completed: Turn 项目周报.md into three English bullet points in weekly-summary.mdtook 0s · 2 turns · 2,000 tokenCompleted · verification incompleteThe AI review couldn't run, so some requirements haven't been checked.Ask Neo to check again. If it keeps failing, check your model settings.No automatic check was run, so this result hasn't been verified. Please look it over yourself.Ask Neo to check again Please check the result against my goal again and tell me what meets it and what doesn't.
R2 en b goal_complete met GOAL_RELEASED_CHECK_FAILED
R2 en b 1 exhausted_release GOAL_RELEASED_CHECK_FAILED Goal completed: Turn 项目周报.md into three English bullet points in weekly-summary.mdtook 0s · 2 turns · 2,000 tokenCompleted · verification incompleteThe automatic check didn't pass. There may still be problems, so review the result before using it.Ask Neo to keep fixing Please keep fixing what doesn't meet the goal yet, check it again, and tell me the result.
R2 en c gate1 passed weekly-summary.md is ready.
 Test Files  1 passed (1)
      Tests  1 passed (1)
```

### Screenshot self-check

The four prior images show seeded display states only. No new live screenshots or session IDs are available. The six unchecked mini captures must pair each receipt with the same session’s events. For a include the refusal count, localized check line, filled composer, manual send and reply. For b capture exhaustion and inspect for command or exit text. For c inspect the full chat for the workspace path and validation text and record whether the host requested completion. Keep approval prompts manual and record each allowed workspace read or weekly-summary.md write.

### Siblings

Review rejection and unrepaired files remain covered by ②–③. The command-unavailable case shares the recheck action. The two unsuccessful repairs and failed command share the keep-fixing action. Legacy rows, aborted cards, eval diagnostics and the undisplayed pending summary are unchanged.

UI naming defects: No raw provider error, command, exit text or temporary path appeared in the four rendered receipts. Both saved messages used the basename. Live chat naming remains unchecked.

### Cloud checks

The initial npm ci stopped with `getaddrinfo EAI_AGAIN api.nuget.org` during ONNX installation. The documented cloud bootstrap with `npm ci --ignore-scripts --replace-registry-host=always`, `npm run rebuild-native:system` and `npm rebuild node-pty` succeeded. No interaction or renderer code changed in r2, so the previous Playwright E2E results stand. The temporary harness was removed from the tree.

```text
npm run typecheck
typecheck exit 0
npx eslint $(git diff --name-only 5ef4ee867 HEAD -- src tests)
eslint exit 0
npm run check:agent-event-schema
[agent-event-schema-gate] ✓ committed schema matches AgentEventEnvelopeSchema
node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
node scripts/check-design-system.mjs
✓ 设计系统门通过
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
npm run build:renderer
✓ built in 9.02s
npx vitest run --maxWorkers=2 tests/unit/agent/goalNoticePersistence.test.ts tests/renderer/components/goalNoticeMessage.test.tsx tests/unit/agent/runtime/goalCompletionGate.test.ts
 Test Files  3 passed (3)
      Tests  80 passed (80)
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

### Regression found during directory coverage

The eager import of visionPreflight in goalCompletionGate initialized the service registry during goalReviewGate suite collection. I backed up the gate and moved the import into the host artifact fallback in b9aa85c95. Ordinary completions no longer load that dependency through this gate. The model-visible text and review input are unchanged. The existing prompt change note still applies. The earlier reverse mutation and backup restoration remain above.

```text
 FAIL  tests/unit/agent/goalReviewGate.test.ts [ tests/unit/agent/goalReviewGate.test.ts ]
Error: [vitest] No "logger" export is defined on the "../../../src/host/services/infra/logger" mock. Did you forget to return it from "vi.mock"?
 ❯ getServiceRegistry src/host/services/serviceRegistry.ts:122:33
 ❯ src/host/services/auth/tokenManager.ts:410:1
 ❯ src/host/services/auth/index.ts:11:1

npm run typecheck
typecheck exit 0
npx eslint src/host/agent/runtime/goalCompletionGate.ts
eslint exit 0
npx vitest run --maxWorkers=2 tests/unit/agent/goalNoticePersistence.test.ts tests/renderer/components/goalNoticeMessage.test.tsx tests/unit/agent/runtime/goalCompletionGate.test.ts
 Test Files  3 passed (3)
      Tests  80 passed (80)
npx vitest run --maxWorkers=2 tests/unit/agent/goalReviewGate.test.ts tests/unit/agent/goalCompletionGate.test.ts tests/unit/agent/conversationRuntime.test.ts tests/unit/cli/cliDatabaseMessageParity.test.ts tests/shared/contract/hostReason.contract.test.ts
 Test Files  5 passed (5)
      Tests  252 passed (252)
```

### Directory coverage

Used Vitest directly for the requested paths since mq-focus.py is unavailable. These runs overlap the focused checks. The first run started before the import fix and before the browser and SQLite CLI were ready.

```text
npx vitest run --maxWorkers=2 tests/unit/agent tests/unit/cli/cliDatabaseMessageParity.test.ts tests/shared/contract/hostReason.contract.test.ts tests/renderer/components/goalNoticeMessage.test.tsx
 Test Files  13 failed | 510 passed | 2 skipped (525)
      Tests  76 failed | 7682 passed | 51 skipped (7809)
```

All 13 failed files passed on focused reruns. The 51 skipped tests remain skipped. No single clean directory run is claimed. SQLite cleanup initially logged `spawn sqlite3 ENOENT`. I extracted the matching Debian SQLite CLI into a temporary directory. Container PID 1 is tail and left zombie children visible to pgrep (`Error: forceKill: still alive after SIGKILL: 30733`). A Linux child subreaper collected orphaned test processes. Playwright initially lacked its headless shell. With system Chromium the local fixtures failed with `page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR` on file URLs (32 failed, 100 passed across two files). I used an isolated @sparticuz/chromium@148.0.0 shell for the browser reruns. No policies, expected results or snapshots changed.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/goalReviewGate.test.ts tests/unit/agent/runtime/goalCompletionGate.test.ts tests/unit/agent/computerUseScreenshotRuns.test.ts
 Test Files  3 passed (3)
      Tests  300 passed (300)
npx vitest run --maxWorkers=1 tests/unit/agent/gameArtifactValidator.test.ts tests/unit/agent/toolExecutionEngine.hooks.test.ts
 Test Files  2 passed (2)
      Tests  132 passed (132)
npx vitest run tests/unit/agent/subagentLeftoverShells.test.ts
 Test Files  1 passed (1)
      Tests  8 passed (8)
npx vitest run tests/unit/agent/runtime/browser/artifactPreviewHealthInteraction.test.ts
 Test Files  1 passed (1)
      Tests  14 passed (14)
npx vitest run --maxWorkers=1 tests/unit/agent/toolArtifactValidationLifecycle.lightPlayability.test.ts tests/unit/agent/gameArtifactValidator.breakout.test.ts tests/unit/agent/gameArtifactRuntimeSmoke.lightPlayability.test.ts
 Test Files  3 passed (3)
      Tests  23 passed (23)
npx vitest run --maxWorkers=1 tests/unit/agent/workflowStallDetector.restart.test.ts tests/unit/agent/runtime/browser/visualSmoke.test.ts tests/unit/agent/runtime/browser/artifactPreviewHealthParity.test.ts
 Test Files  3 passed (3)
      Tests  10 passed (10)
npx vitest run tests/unit/agent/runtime/browser/browserHostPreview.test.ts
 Test Files  1 passed (1)
      Tests  7 passed (7)
```

The harness terminated its relay. `pgrep -fl "playwright|chrome-headless"` showed only command wrappers. No live test browser remained.

## Rework r3 (2026-12-27)

### Acceptance self-check

Started at PR #5450 tip `2ee06f8a04c8edb6fbb4ffa67048c222af74d98a`. The fetched main was `5ef4ee8676c938ef61f69d39fedad94edbfe62d7`, already an ancestor. The collector identified a gap in live evidence. There was no new product failure to reproduce. This round appends evidence only. The earlier mutation output, prompt-change explanation and r2 integration results remain above or in the linked files.

- [ ] G1 / ① / ⑦. This Linux worker has no configured dogfood upstream, mini runner, recipes or 项目周报.md fixture. No mini worker was connected. The check line needs no parameters. The local tests exercise translation and suppression of raw text, but cannot establish what appeared in a live session. No stub rerun or substitute fixture.
- [x] ②–⑤. Rechecked persistence, the renderer and the completion gate, including the two filename-only replies. The bilingual action matrix above still applies.
- [x] ⑥. Prior negative control and backup restoration retained. No source fix or new mutation in r3.

### Screenshot self-check

Zero of six required live sessions captured. The existing four images show seeded states only. No new approvals, manual sends, replies, refusal counts, screenshots or event excerpts were observed because no live instance started. For each pending cell, pair the redacted screenshot and event excerpt by session ID and confirm the visible UI language after starting from the confirmation card. Keep auto-approval off and record each workspace read or weekly-summary.md write approval.

| Case | zh | en | Missing same-session evidence |
| --- | --- | --- | --- |
| a · reviewer-only 401 fault injection | pending | pending | Refusal count, gate 2 `not_run`, `GOAL_RELEASED_REVIEW_UNAVAILABLE`, localized check line, filled draft, manual send and reply |
| b · real failed check | pending | pending | `exhausted_release`, `GOAL_RELEASED_CHECK_FAILED`, receipt without command or exit text |
| c · real passing file | pending | pending | Passing gate and file, full chat inspection for validation text and paths, presence or absence of the host completion log |

UI naming defects: Live inspection remains open in both languages. No inference from the seeded images or r2 stub about live provider output.

### Siblings

A temporary jsdom test rendered two “Weekly report” receipts with different session and message IDs. Only the idle session enabled its button. It prepared the repair draft. Unmounting and replaying the busy receipt, then clicking its disabled button, left the draft and running session unchanged. Zero sends. The test was removed after execution. These buttons own no files or processes to clean up. Review rejection and unrepaired files remain covered by the existing suites.

### Cloud checks

Used the documented cloud bootstrap and rebuilt native SQLite and node-pty. No UI or interaction code changed this round, so the earlier Playwright results stand. No new model-visible change. The queue owns prompt evaluation and the receipt.

```text
npm run typecheck
typecheck exit 0
npx eslint $(git diff --name-only work...HEAD -- src tests)
eslint exit 0
npm run check:agent-event-schema
[agent-event-schema-gate] ✓ committed schema matches AgentEventEnvelopeSchema
node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
node scripts/check-design-system.mjs
✓ 设计系统门通过
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
npm run build:renderer
✓ built in 15.19s
npx vitest run --maxWorkers=2 tests/unit/agent/goalNoticePersistence.test.ts tests/renderer/components/goalNoticeMessage.test.tsx tests/unit/agent/runtime/goalCompletionGate.test.ts
 Test Files  3 passed (3)
      Tests  80 passed (80)
npx vitest run tests/renderer/components/g1replay.local.test.tsx
 Test Files  1 passed (1)
      Tests  1 passed (1)
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

The mini mq-focus wrapper is unavailable. Ran its requested directory and additional paths directly with Vitest. The directory totals include the focused tests. Used a temporary SQLite CLI, a child subreaper and Chromium 148 headless shell for local browser fixtures as in r2.

```text
npx vitest run --maxWorkers=2 tests/unit/agent tests/unit/cli/cliDatabaseMessageParity.test.ts tests/shared/contract/hostReason.contract.test.ts tests/renderer/components/goalNoticeMessage.test.tsx
 Test Files  523 passed | 2 skipped (525)
      Tests  7858 passed | 51 skipped (7909)
```

`pgrep -fl "playwright|chrome-headless"` returned only command wrappers. No live test browser remained.

- [ ] Mini mq-focus, G1 and all six live sessions.
- [ ] Full fast gate downstream on delivered HEAD. The single private-input probe returned MISSING.
- [ ] Final CI including typecheck and queue-managed prompt gate.
