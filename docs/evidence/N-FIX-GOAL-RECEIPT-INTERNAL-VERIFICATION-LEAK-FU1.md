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
