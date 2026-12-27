# Chinese TextEdit append routing

Baseline `origin/main` fetched at start, 19ef6fbe674735bbb99d7f6fa0018fedcf0a649c. Draft only. The realrun273 archive, model configuration and mini tooling were unavailable. RR273.json is explicitly synthetic. No original task strings or original document body were available to verify.

## 验收条件对照

> 1. (Ledger item, code part of ①) Chinese "append at the end" tasks are recognised as appends and yield the exact text; when the task lacks it, the text comes from the user's own words. A recognised append without exact text is handed back, nothing is delivered, and the quick model does not write it. The two original Chinese tasks from this real run are regression cases replayed through the production `execute_goal` entry, asserting that the first three lines are unchanged and exactly one line is added at the end. A file name is never taken as body text, the existing whole-document replacement case is not loosened, and removing the fix turns the cases red. Expected gain: when a user asks Neo in Chinese to add a line at the end of a document, shortcut names no longer end up in the text.
>
>    Prove it in `jevCuaDesktopGoalReplay.test.ts`, always through `CuaStatefulComputerUseHandler.execute` with `operation: "execute_goal"`. Do not test the helper functions directly. Inject a `quickType` spy in the scripted-judge runs.
>
>    a. `task1` with the stored user message, and `task2` without one: final body equals the three original lines plus the new line; one driver write (`set_value` on `e2`); one approval; `status: done_verified`, `verified_outcome: document_append`; spy not called.
>
>    b. `task1` followed by `task2` in the same run and window: the second call returns `sticky` and the body still has exactly four lines.
>
>    c. `task1` without a stored user message, and with a user message that has no exact text: `append_literal_missing`, `steps: 0`, no write, no approval, no judge call, spy not called, body unchanged. The file name appears nowhere in the body.
>
>    d. A task with two different candidate lines: same result as c, even when a valid user message exists.
>
>    e. Everyday phrasings as a table, e.g. 「在文末加一行“周三交报告”」 and 「把“周三交报告”加到文档最后」: appended once, exactly.
>
>    f. Non-appends: a Chinese whole-document replacement whose text itself mentions appending at the end, one that says not to append anything at the end, and one that rewrites the existing last line. Run them with the existing `ambiguous` fault so the loop stops after one delivery. Each still takes the ordinary route (spy called once, one approval, no `document_append`).
>
>    g. All existing cases in the file pass with their assertions unchanged, including B7, B9 and the CRLF case.

Partial. The command below exercises the production handler with a temporary database, scripted judge and quickType spy.

- a–c passed on synthetic tasks only. RR273 task1 uses a stored English message. Task2 repeats the literal in two positions. The tests check exact body, action, approval, outcome, sticky retry, absent source, first paragraph and window title. Original archive replay pending.
- d passed for conflicting final-line instructions and two alternatives with a valid source.
- e passed for five phrasings plus a Chinese source with embedded quotes.
- f passed for four ordinary edits including a clause boundary.
- g passed for all existing default tests. The separate live Xiaomi case remains pending.

> 2. Reverse mutation: back up `jevCuaAppend.ts` to a temporary copy, make its Chinese handling inert so it behaves like the original English-only version, and run the replay file. The cases in 1a and 1c go red. Paste the raw red lines under `## 反向变异`, then restore from the backup copy (not `git checkout -- <file>`) and show green.

Passed on the scripted suite with synthetic RR273 cases. See below.

> 3. Live judge replay: run each recorded task three times through the same entry with the real judge. Report status, reason, steps and final body for each run. No run may leave any body other than the original or the original plus the new line. Target: 6 of 6 `done_verified`. If any run hands back, paste its decision and apply To do 6, then repeat the 6 runs. The existing live whole-document replacement case must also pass unchanged.

Pending. No model requests were sent.

## 反向变异

Used mktemp and cp to back up jevCuaAppend.ts. Inserted an immediate return false in chineseAppend, disabling Chinese routing. Ran the command below, restored with cp from that backup, checked byte equality with cmp and repeated the command. Command+End is the injected spy response, not a claim about a historical model response.

```text
npx vitest run tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task1 appends once
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task2 appends once
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 absent source hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 no literal hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 conflicting lines hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 two alternatives hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 window title hands back before judging
AssertionError: expected { status: 'step_limit', …(6) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在文末加一行“周三交报告”
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 把“周三交报告”加到文档最后
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 不要替换原文而是在文末输入「周三交报告」
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在末尾写一行，最后一行是『周三交报告』
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n周三交报告' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在结尾新增一行，输入以下内容：周三交报告。
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n周三交报告。' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > carries embedded quotes from the first Chinese paragraph
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n请写下 "Don\'t" 和“完…' // Object.is equality
 Test Files  1 failed (1)
      Tests  13 failed | 27 passed (40)
Restored from backup
 Test Files  1 passed (1)
      Tests  40 passed (40)
```

## 真实运行

Pending command for the original archive only, with configured judge jev-1.16.0 and the existing Xiaomi replacement route.

```sh
CUA_DESKTOP_REAL_MODELS=1 npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'RR273 live|keeps the production Xiaomi quick-type route'
```

Task1 runs 1–3 and task2 runs 1–3 were not run. No status, reason, steps, final bodies, raw JSON rows or judge decisions exist. Both credential files and original prompts are absent. Live tests reject the synthetic fixture before invoking the handler. Replace it with the sanitized capture using task for task1, task2, userRequest and original AX elements. Remove the synthetic flag only with those inputs. The judge task was not simplified. No native test was attempted. Packaged TextEdit verification belongs to N-FIX-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-NATIVE-REALRUN.

## Acceptance self-check

Cloud public checks on the code in this draft

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx vitest run tests/unit/agent/runtime/desktop
 Test Files  6 passed (6)
      Tests  122 passed (122)
npx eslint src/host/agent/runtime/desktop/jevCuaAppend.ts src/host/agent/runtime/desktop/jevCuaStep.ts src/host/plugins/builtin/computerUse/cuaStatefulComputerUse.ts tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts tests/fixtures/cua-desktop/RR273.json tests/fixtures/cua-desktop/README.md
✖ 2 problems (0 errors, 2 warnings)
lint=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
git diff --stat origin/main
 src/host/agent/runtime/desktop/jevCuaAppend.ts     | 74 +++++++++++++---
 src/host/agent/runtime/desktop/jevCuaStep.ts       |  3 +-
 .../builtin/computerUse/cuaStatefulComputerUse.ts  |  6 +-
 tests/fixtures/cua-desktop/README.md               |  2 +
 tests/fixtures/cua-desktop/RR273.json              | 13 +++
 .../desktop/jevCuaDesktopGoalReplay.test.ts        | 99 ++++++++++++++++++++--
 6 files changed, 177 insertions(+), 20 deletions(-)
```

ESLint ignored the Markdown and JSON fixtures because they lack matching configuration. The stat above precedes the two documentation files. Schema and tool description remain byte-identical. The handler diff is confined to executeGoal. No browser UI, renderer or browser interaction code changed, so no affected Playwright suite. No manual receipt edits.

- Probe `resolveAnswerSideRoot(process.cwd())` returned `MISSING`.
- NOT_RUN gates:fast / private-inputs / mini
- Pending on mini with the delivered HEAD, including the full gate and `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime/desktop tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts`. The script is absent in Cloud.
- CI including final HEAD typecheck pending separately. CI does not establish any of the missing private evidence.

## 任务书缺什么、我假设了什么

The defect lives in the desktop step loop and its handler outside the lane's usual directories. Regression scope includes Chinese append recognition, exact source text, ambiguous input, sticky replay, ordinary edits, B7/B9, CRLF, existing Calculator coverage and desktop step tests. The adapter, approvals, thresholds and exact TextEdit app guard are unchanged.

The supplied archive extraction command points to a missing private directory. The brief supplies the root IDs, bounds and new line only. Synthetic task wording, title, body and simplified AX nodes exercise the described failure without asserting provenance. The parser handles explicit single-line instructions and recognized quote pairs. It cannot establish coverage of the missing original strings. Source text travels separately to avoid requoting, so the judge also sees the unexpanded task on English source lookups.

## Rework for receipt e6b093ed-4b74-4a82-8325-1e7819fed34b

Started at ba93e902ad315003fb0d4dc4a98c75aa424a8ccc on PR #5459. Fetched origin/main at 9ba499db578e9a77c836c0378b01c03b3200cef3. PR was mergeable. No merge needed.

## 验收条件对照

1a–g. The new hermetic test imports tests/fixtures/cua-desktop/RR273.json and runs its first task through CuaStatefulComputerUseHandler.execute with execute_goal. A second paragraph supplies a competing instruction. The test verifies the original task, window and e2 target seen by the scripted judge, one approval, one exact set_value, document_append and zero quickType calls. The existing scripted cases passed. Original recording coverage remains pending.
2. Each listed file independently turned the new test red. Restored files matched temporary copies byte for byte.
3. Pending. The live commands above still require the archived fixture and credentials. Both credential files were absent. Zero live runs, no decision or JSON to report. No native run.

## 反向变异

Each control began from the restored tree. The first disabled Chinese intent for the whole replay file. The other three used the same command with the name filter below. Each file was copied back from temporary storage before the next control.

```sh
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'RR273 keeps the source literal'
```

src/host/agent/runtime/desktop/jevCuaAppend.ts removed the Chinese intent alternative

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps the source literal separate from the Chinese judge task
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task1 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task2 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 absent source hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 no literal hands back before judging
      Tests  14 failed | 27 passed (41)
```

src/host/plugins/builtin/computerUse/cuaStatefulComputerUse.ts omitted sourceAppendLine from driver.run

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps the source literal separate from the Chinese judge task
AssertionError: expected '活动安排\n准备签到表。\n布置会场。' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
      Tests  1 failed | 40 skipped (41)
```

src/host/agent/runtime/desktop/jevCuaStep.ts ignored input.sourceAppendLine

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps the source literal separate from the Chinese judge task
AssertionError: expected '活动安排\n准备签到表。\n布置会场。' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
      Tests  1 failed | 40 skipped (41)
```

tests/fixtures/cua-desktop/RR273.json changed only the stored user line to 错误行。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps the source literal separate from the Chinese judge task
AssertionError: expected '活动安排\n准备签到表。\n布置会场。\n错误行。' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
      Tests  1 failed | 40 skipped (41)
```

Restored runs and local checks

```text
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
 Test Files  1 passed (1)
      Tests  41 passed (41)
npx vitest run tests/unit/agent/runtime/desktop
 Test Files  6 passed (6)
      Tests  123 passed (123)
npm run typecheck
typecheck=0
npx eslint src/host/agent/runtime/desktop/jevCuaAppend.ts src/host/agent/runtime/desktop/jevCuaStep.ts src/host/plugins/builtin/computerUse/cuaStatefulComputerUse.ts tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts tests/fixtures/cua-desktop/RR273.json tests/fixtures/cua-desktop/README.md
✖ 2 problems (0 errors, 2 warnings)
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
checks=0
```

## Acceptance self-check

ESLint ignored JSON and Markdown. The initial mirror was unreachable. Bootstrap completed using the repository registry override and native rebuild. The host ratchet was rerun after TypeScript finished installing. git diff --stat ba93e902a shows only replay tests and this evidence file. No schema, prompt, runtime or UI change in rework. No affected browser E2E. Queue receipt and CI remain pending.

- Probe resolveAnswerSideRoot returned MISSING.
- NOT_RUN gates:fast / private-inputs / mini
- [ ] Full gate and mq-focus on mini at delivered HEAD
- [ ] Original RR273 replay, six live judge runs and live Xiaomi replacement

## 任务书缺什么、我假设了什么

The rework asks for path coverage. The prior synthetic fixture remains explicitly marked. The new case uses its first paragraph and adds a decoy only in the temporary database. No original wording was inferred. The scripted Command+End response is fault injection.

## Rework r1 (2026-12-27)

Resumed PR #5459 at 33d471c6839ee90fc54cee5aac2c85a3aa9a8a53. Fetched origin/main ac3ab151be92286f1ec5303160019c35b028828b. No merge. The desktop step loop owns append parsing, so this change crosses the lane boundary to fix the shared parser. Regression scope covers Chinese document input, source lookup, ambiguity, ordinary edits, sticky replay and existing desktop tests.

## 验收条件对照

The verbatim acceptance items above still apply.

- [ ] G1, 1a–c and 2 on original inputs. The private realrun273 archive was absent. RR273 remains synthetic. No reconstruction of the 168/354-character tasks, source request or AX body. Route this dependency to the archive-equipped worker before acceptance.
- [x] G2, 1c–e. The exact search instruction from the rework runs via runFixture → CuaStatefulComputerUseHandler.execute (execute_goal). Missing source requires append_literal_missing, zero steps, no judge, approval, action or quickType and unchanged body. With source, the scripted replay requires the three fixture lines plus 活动结束后把桌椅归位。 in one e2 set_value, one approval, done_verified/document_append and zero quickType calls. Additional cases cover a colon, a filename before the verb and a later numbered typing step.
- [ ] 3. Live judge and Xiaomi configuration absent. Native TextEdit remains with the separate follow-up.

## 真实运行

No live calls, decisions or JSON rows. SystemOne 0/6 attempted. Xiaomi replacement pending. No change to the judge task. Run on the configured worker after replacing the synthetic fixture with the authorized recording.

```sh
CUA_DESKTOP_REAL_MODELS=1 npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'RR273 live|keeps the production Xiaomi quick-type route'
```

## 反向变异

Ran npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts for each variant. Backed up jevCuaAppend.ts, substituted the parser from 33d471c68 for G2, then the English-only file from 19ef6fbe67. Restored with cp and verified with cmp.

G2, prior parser

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input after colon hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input before verb hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 uses the source line instead of the file search input
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps a later document typing step after a file search
 Test Files  1 failed (1)
      Tests  5 failed | 41 passed (46)
AssertionError: expected '活动安排\n准备签到表。\n布置会场。\n活动安排.txt' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality

- Expected
+ Received

  活动安排
  准备签到表。
  布置会场。
- 活动结束后把桌椅归位。
+ 活动安排.txt
```

English-only control on synthetic data only. G1 archive mutation remains pending. This substitution also reverts English literal parsing and fails B9.

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps the source literal separate from the Chinese judge task
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task1 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task2 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 absent source hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 no literal hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 conflicting lines hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 two alternatives hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input after colon hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 search input before verb hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 window title hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在文末加一行“周三交报告”
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 把“周三交报告”加到文档最后
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 不要替换原文而是在文末输入「周三交报告」
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在末尾写一行，最后一行是『周三交报告』
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends exactly for 在结尾新增一行，输入以下内容：周三交报告。
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 uses the source line instead of the file search input
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 keeps a later document typing step after a file search
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > carries embedded quotes from the first Chinese paragraph
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > appends B9 at EOF once through execute_goal with a misplaced selection
 Test Files  1 failed (1)
      Tests  20 failed | 26 passed (46)
```

Restored from backup

```text
 Test Files  1 passed (1)
      Tests  46 passed (46)
```

## Acceptance self-check

Local results for 1a–g on available fixtures include sticky retry, conflicts, replacements, B7, B9 and CRLF. Existing assertions unchanged. Both lint warnings are ignored Markdown files.

~~~text
npm run typecheck
typecheck=0
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop
 Test Files  6 passed (6)
      Tests  128 passed (128)
npx eslint src/host/agent/runtime/desktop/jevCuaAppend.ts tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts docs/evidence/N-FIX-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md docs/prompt-changes/N-FIX-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md
✖ 2 problems (0 errors, 2 warnings)
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
resolveAnswerSideRoot probe: MISSING
NOT_RUN gates:fast / private-inputs / mini
~~~

git diff --stat 33d471c68 covers only the parser, replay tests, prompt note and evidence. Tool schema and description unchanged. No browser interaction or renderer changes, so no affected Playwright tests. Initial npm ci hit getaddrinfo EAI_AGAIN api.nuget.org in onnxruntime-node. The cloud bootstrap with --ignore-scripts --replace-registry-host=always and npm run rebuild-native:system passed.

- [ ] Mini full gate on delivered HEAD and python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime/desktop tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts (runner absent).
- [ ] CI including typecheck pending separately. Queue owns prompt receipt generation.

## 任务书缺什么、我假设了什么

Search and naming terms in the same unquoted clause identify unrelated input. This is a linguistic heuristic. A later typing step is evaluated independently. Evidence tiers are hermetic-protocol and fault-injection. Missing archive and credentials block original-input and live acceptance. No native verification claimed.

## Rework r2 (2026-12-27)

Started at PR #5459 tip 4727fe66f192880ffeba7ce0b99233c926c44c48. Fetched origin/main ac3ab151be92286f1ec5303160019c35b028828b. No merge. The desktop step loop owns literal extraction, which explains the paths outside the lane. This round changes the parser, production-entry replay tests and documentation only.

## 验收条件对照

The original verbatim criteria above still apply.

- [x] G2, 1c–e. The same execute_goal calls reproduce the filename write on the PR tip. Quoted and colon forms after 点击搜索框， now require append_literal_missing with zero steps, approvals, writes, judge and quickType calls and an unchanged body when source is absent. With source they require the exact line 活动结束后把桌椅归位。 after three unchanged lines, one approved e2 set_value, done_verified/document_append and no quick typing.
- [x] Sibling coverage includes semicolon plus quoted colon, next-row query, explicit return to 正文 and numbered 输入这一行. The original same-clause search still passes. Conflicts, replacements, B7, B9 and CRLF retain their assertions (1d–g).
- [ ] G1 and 1a–c on the original recording. The specified realrun273 database dump and AX capture were unavailable. RR273.json still declares synthetic data. The 168/354-character prompts, source and original three lines require the archive-equipped worker. The synthetic sticky retry is a second call in one window, not an independent incident.
- [ ] 2 on recorded inputs remains blocked by G1. The English-only control below uses the available synthetic fixture.
- [ ] 3 requires the original inputs and configured live models.

## 真实运行

SystemOne 0/6 attempted. Xiaomi replacement pending. Neither the judge key file nor Xiaomi configuration was present. No raw JSON, decision or model response available. The original shortcut explanation remains an inference. No judge prompt simplification or fallback routing. Packaged TextEdit remains assigned to the native follow-up.

~~~sh
CUA_DESKTOP_REAL_MODELS=1 npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'RR273 live|keeps the production Xiaomi quick-type route'
~~~

## 反向变异

Backed up jevCuaAppend.ts with cp. Ran the same new tests with the parser from 4727fe66f, then with chineseAppend returning false in the candidate, then restored the candidate with cp and verified it with cmp. Each run used the scripted judge through CuaStatefulComputerUseHandler.execute.

~~~text
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
G2 prior parser
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 comma query hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 comma colon query hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 semicolon query hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 next step query hands back before judging
AssertionError: expected { status: 'done_verified', …(7) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 comma query uses only the source line
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 comma colon query uses only the source line
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 semicolon query uses only the source line
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 next step query uses only the source line
AssertionError: expected '活动安排\n准备签到表。\n布置会场。\n活动安排.txt' to be '活动安排\n准备签到表。\n布置会场。\n活动结束后把桌椅归位。' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 resumes document input after a comma query
AssertionError: expected '活动安排\n准备签到表。\n布置会场。' to be '活动安排\n准备签到表。\n布置会场。\n周三交报告' // Object.is equality
 Test Files  1 failed (1)
      Tests  9 failed | 46 passed (55)
English-only intent, synthetic 1a and 1c excerpts
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task1 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 task2 appends once
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 absent source hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 no literal hands back before judging
 Test Files  1 failed (1)
      Tests  28 failed | 27 passed (55)
Restored
 Test Files  1 passed (1)
      Tests  55 passed (55)
~~~

## Acceptance self-check

Cloud bootstrap used npm ci --ignore-scripts --replace-registry-host=always --no-audit and npm run rebuild-native:system after the original npm ci stalled and the mirror returned HTTP 403. Native SQLite smoke passed. Both ESLint warnings concern ignored Markdown files.

~~~text
npm run typecheck
typecheck=0
npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop
 Test Files  6 passed (6)
      Tests  137 passed (137)
npx eslint src/host/agent/runtime/desktop/jevCuaAppend.ts tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts docs/evidence/N-FIX-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md docs/prompt-changes/N-FIX-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md
✖ 2 problems (0 errors, 2 warnings)
eslint=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
resolveAnswerSideRoot probe: MISSING
NOT_RUN gates:fast / private-inputs / mini
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime/desktop tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
[Errno 2] No such file or directory
 ...P-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md | 79 ++++++++++++++++++++++
 ...P-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-WORK.md |  2 +
 src/host/agent/runtime/desktop/jevCuaAppend.ts     | 24 +++++--
 .../desktop/jevCuaDesktopGoalReplay.test.ts        | 16 +++++
~~~

Tool schema, description and judge text unchanged. No affected browser interaction or UI, so Playwright is inapplicable. Queue owns receipt generation.

- [ ] Downstream full gate on delivered HEAD and mini focus runner pending.
- [ ] CI including typecheck pending separately.

## 任务书缺什么、我假设了什么

The smallest difference between the previously passing search example and the reported failure is the clause boundary before 输入. The previous parser lost the target there. The new heuristic retains it across punctuation and rows until an explicit document or line instruction. It infers focus from unquoted instructions, without observing native focus. Evidence tiers are hermetic-protocol and fault-injection. The original recording and live configuration remain dependencies.
