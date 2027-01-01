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

## Rework r3 (2026-12-27)
本轮在能读到 realrun273 原始记录的席位上完成，起点 aec8ebafff，合并基线 19ef6fbe67，开工时取到的 origin/main 为 ac3ab151be（与本单文件无交集，没有合并）。这是对已录数据的无头回放，**不是新的真机运行**。证据档位：hermetic-protocol + fault-injection + 真实判官回放（窗口为录制数据）。原生 TextEdit 窗口由 NATIVE-REALRUN 单验收。

改动落在桌面步选环而不在本席位的常规目录，因为缺陷就在这里：是否追加、取哪段文字都由 jevCuaAppend.ts 决定。回归范围：桌面步选环、execute_goal 入口、TextEdit 追加与整篇替换、Calculator 步选。

### Step 0 原始数据

只读取自 `realrun273/01-N-FIX-JEV-CU-STEP-LOW-CONFIDENCE-NATIVE-CONTROLS-REPLAY-FU1/`。

| 项 | 记录标识 | 长度 |
|---|---|---|
| (a) 截断的中文任务 | db-01-runs-and-tools.txt，call_a9a4c303cafb498ca3ebb9de | 168 字符，5 行 |
| (b) 第二段中文任务 | db-01-runs-and-tools.txt，call_525ed6c2bc3b4eae81051748 | 354 字符，15 行 |
| (c) 用户原话 | db-01-runs-and-tools.txt，session_1798300632724_b83ff40a | 307 字符，1 行 |
| (d) 三行正文 | textedit-A-before.ax.txt，AXTextArea | 3 行 |

```text
userRequest chars=307 lines=1 sha256=67e6384e004bc6c6
task1 chars=168 lines=5 sha256=b1873c74fcee7e2f
task2 chars=354 lines=15 sha256=27082be09eb6446a
```

夹具由脚本从上述记录直接写出并回读比对，任务、用户原话、正文、根窗口五项逐字节相等。原文没有凭据、真人姓名或家目录路径，没有做任何替换。子控件坐标在记录里不存在，夹具里就不写，没有编造。旧的 67 / 137 字符合成任务已移除，保留的合成用例名称都以 synthetic 开头。

## 验收①
> 验收① (Ledger item, code part of ①) Chinese "append at the end" tasks are recognised as appends and yield the exact text; when the task lacks it, the text comes from the user's own words. A recognised append without exact text is handed back, nothing is delivered, and the quick model does not write it. The two original Chinese tasks from this real run are regression cases replayed through the production `execute_goal` entry, asserting that the first three lines are unchanged and exactly one line is added at the end. A file name is never taken as body text, the existing whole-document replacement case is not loosened, and removing the fix turns the cases red. Expected gain: when a user asks Neo in Chinese to add a line at the end of a document, shortcut names no longer end up in the text.
>
> 台账原文：①的代码部分：中文「末尾追加」任务能识别为追加，并取到确切文字，任务里没有时从用户原话取；识别为追加但取不到确切文字时交回，不投递，也不让快模型代写。用本次真机的两段中文任务原文做回归用例，走 execute_goal 生产入口回放，断言前三行不变、末尾只新增一行；文件名不得被当成正文，整篇替换的原有用例不放宽；去掉修复后用例变红。预期收益：用中文让 Neo 在文档末尾加一行时，不会再把快捷键名写进正文

全部经 `CuaStatefulComputerUseHandler.execute`、`operation: "execute_goal"`。投递前正文：`"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"`。两段原文任务的回放结果（脚本判官，quickType 间谍断言零调用）：

```text
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
  retry 354 chars -> sticky steps=0 judgeCalls=0 totalWrites=1 totalApprovals=1 lines=4
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
  retry 168 chars -> sticky steps=0 judgeCalls=0 totalWrites=1 totalApprovals=1 lines=4
task 354 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
  retry 354 chars -> sticky steps=0 judgeCalls=0 totalWrites=1 totalApprovals=1 lines=4
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
  retry 354 chars -> sticky steps=0 judgeCalls=0 totalWrites=1 totalApprovals=1 lines=4
task 168 chars source=False -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 168 chars source=True -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 306 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
```

- a：task1 带用户原话、task2 不带，都是三行原文加一行，`set_value` 打在 e2，一次审批，done_verified / document_append。用例 `RR273 recorded … appends once across a retry`。
- b：task1 后接 task2，以及反过来，第二次都是 sticky，正文仍是四行。
- c：task1 不带用户原话、或用户原话没有确切文字，都是 append_literal_missing，零步、零写入、零审批、零判官调用、零快模型调用，正文里没有文件名。task2 自带确切文字，旁边的用户原话写着别的内容时仍用任务里的那一行。
- d：两个不同候选（逗号、或、冒号后并列三种写法）在用户原话有效时同样交回。
- e：日常说法 10 条，各追加一次且逐字一致。
- f：整篇替换、明说不要追加、改写最后一行、把最后一行加粗、跨句定位都走普通路径，快模型调用一次、审批一次、没有 document_append。
- g：B7、B9、CRLF、Calculator 等原有用例断言未改，全部通过。
- STEP 3 的三条文件名任务：不带用户原话时交回且无副作用，带用户原话时只追加用户那一行，搜索之后再输入正文的步骤仍能识别。

原始数据暴露的解析缺口与同类问题，都在共同的解析函数里修，没有针对夹具字符串做特判：

- task2 第 4 步在「输入这一行」和冒号之间夹了「一字不差，只输入一次，不要加引号或多余空格」，原先读不到冒号后的文字，只靠结尾那句才碰巧成功。
- 以下写法原先会把错误文字写进正文：「不要输入「标题」」、保存面板里的文件名、Command+O 后的文件名、「当前最后一行是「…」」、嵌套引号的残片、冒号后的引号文字连同「，不要改动其他内容」。
- 前两轮给英文带来的回退：`'Don't panic'` 会写入 Don，主线原本会交回，现已恢复交回。
- 「别忘了」「能不能」「一字不差地」原先被当成否定，会落回快模型代写，现在走追加。

## 验收②
> 验收② Reverse mutation: back up `jevCuaAppend.ts` to a temporary copy, make its Chinese handling inert so it behaves like the original English-only version, and run the replay file. The cases in 1a and 1c go red. Paste the raw red lines under `## 反向变异`, then restore from the backup copy (not `git checkout -- <file>`) and show green.

原始红行见下节。1a 与 1c 的原文用例全部变红，从备份副本恢复后 `cmp` 一致，再跑 73 passed。

## 反向变异
变异 A：`chineseAppend` 直接返回 false，只剩英文行为。Command+End 是注入间谍的返回值，不代表当时模型的真实回复。

```text
npx vitest run --maxWorkers=2 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 reaches the judge unchanged while the line comes from the user request
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 without the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 beside a different user line appends once across a retry
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with no user request hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with a user request without exact text hands back before judging
AssertionError: expected { status: 'step_limit', …(6) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 yields its line from the typing step alone
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 Test Files  1 failed (1)
      Tests  44 failed | 29 passed (73)
exit=1
```

变异 B：换回本轮开始时的解析器。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 yields its line from the typing step alone
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic two alternatives after a colon hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic save panel input hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic open shortcut input hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic forbidden input hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic existing last line hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic nested quotes hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic English apostrophe fragment hands back before judging
AssertionError: expected { status: 'done_verified', …(7) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 在文末追加一行文字：“周三交报告。”，不要改动其他内容
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 在文末一字不差地输入「周三交报告」
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 别忘了在文末加一行「周三交报告」
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 能不能把「周三交报告」写在文末
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 在文末插入一行「周三交报告」
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > uses ordinary editing for 把最后一行加粗
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 Test Files  1 failed (1)
      Tests  14 failed | 59 passed (73)
exit=1
```

用 cp 从备份副本恢复，cmp 一致：

```text
restored
 Test Files  1 passed (1)
      Tests  73 passed (73)
exit=0
```

## 验收③
> 验收③ Live judge replay: run each recorded task three times through the same entry with the real judge. Report status, reason, steps and final body for each run. No run may leave any body other than the original or the original plus the new line. Target: 6 of 6 `done_verified`. If any run hands back, paste its decision and apply To do 6, then repeat the 6 runs. The existing live whole-document replacement case must also pass unchanged.

6 / 6 done_verified，没有一次交回，所以 To do 6 的简化任务文本不需要做，判官收到的仍是任务原文。原有的 Xiaomi 整篇替换用例未改动并通过。

| 任务 | 次 | status | reason | steps | 最终正文 |
|---|---|---|---|---|---|
| task1 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |

## 真实运行
判官 jev-1.16.0（official 路由），快模型 xiaomi / neohorse-1.5-flash-preview。路径：`runFixture` → `CuaStatefulComputerUseHandler` → `runCuaJevStepLoop` 追加分支，标志是 `"judge":"systemOne"` 与 `verified_outcome: document_append`。窗口为录制数据。

```sh
CUA_DESKTOP_REAL_MODELS=1 npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'RR273 live'
CUA_DESKTOP_REAL_MODELS=1 npx vitest run --maxWorkers=1 tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts -t 'keeps the production Xiaomi quick-type route'
```

output:

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_28f0517e-4ef1-4d05-8601-efc98860c47c","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_785fea33-4611-48f0-ab75-cff88b60e607"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_49d029f0-e047-42d1-bf17-8e0c86565fd2","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_1fc27b73-75c7-46c1-a480-e2fce1acf557"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_76c42ad4-9e8c-4bd3-9dd4-53bc3d605cc2","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_20b196c3-1af5-4c44-abeb-c4b560aa6508"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_1ff17266-aa5e-4fcc-b941-4f40dda1291b","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_debd63b2-9ac7-46f5-a247-9354d0530a89"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_36933c0a-1e03-4450-9568-1673fbc04e82","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_eedec066-42e9-4721-8dbe-4cec1dd8b7ec"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_fb737323-a7d6-4958-a995-49e235b826f5","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_85621df0-80f3-4282-bbb8-5a3f8b178dbb"}}}
```

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"quickTypeRoute":{"provider":"xiaomi","model":"neohorse-1.5-flash-preview","baseUrl":"https://tokenrhythm.studio/v1"}}
{"fixture":"B7","fault":"ambiguous","fromSourceMessage":false,"judge":"systemOne","task":"In TextEdit notes.txt, replace the entire document with the literal \"Replacement note.\"","approvals":[{"stateId":"cua_c1587ceb-9a27-4395-b73a-ba76ab80c660","mutation":{"kind":"set_value","elementRef":"e2","value":"Replacement note.","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":89949,"window_id":4673,"delivery_mode":"background","element_token":"snapshot-1:e2","value":"Replacement note."}],"before":"Design sync\nReview the draft.\nConfirm next milestone.","after":"Replacement note.","displayed":null,"result":{"status":"fallback","steps":0,"reason":"delivery_unverified","done_signals":0,"observe":{"stateId":"cua_5e9848f7-665c-43e1-9250-eb41860b9bfc"}}}
```

## r3 检查计数
```text
replay file (mq-focus.py)      73 passed, 0 failed, 0 skipped，其余 4 个目录内文件由该脚本委托给 Swarm CI
RR273 live                     6 passed, 0 failed, 74 skipped (-t 过滤)
Xiaomi replacement live        1 passed, 0 failed, 79 skipped (-t 过滤)
desktop + computer_use 相邻 14 个文件  209 passed, 1 failed, 0 skipped
npm run typecheck              typecheck=0
npx eslint <改动文件>            eslint exit=0
host-chinese-error-ratchet / attention-budget-ratchet  通过
```

没有单独的解析器单测文件，解析行为按任务书要求只经 execute_goal 验证，整篇替换用例也在同一个回放文件里。

那 1 个失败是 `cuaStatefulSurfaceIntegration.test.ts` 的 routes observe and act…（直接 act，不经过 execute_goal）。**与本单无关**：把三个源文件换成 origin/main 版本后同样失败。原因是本机 `~/.claude/computer-use.lock` 残留了一个已退出进程的锁，用例释放时读到 not_owner。换成临时 HOME 后 10 passed。锁文件不是本单创建的，没有动它。

工具 schema 与描述没有改动，`git diff --stat` 只含解析器、两个调用方、夹具、回放测试和说明文档。jevCuaStep.ts 850 行，回放测试 610 行。

CI 待核（以最终提交的 Swarm CI 为准）。

## Siblings
检索：`git grep -n "createJevQuickType\|generateCuTypeValue\|generateTypeValue" -- src`、`git grep -l jevCuaAppend -- src tests`、`git grep -n "calculatorButton" -- src/host`。

- `cuaStatefulComputerUse.ts` 的 executeGoal 与 `jevCuaStep.ts` 的追加分支：都调用同一组解析函数，由 jevCuaAppend.ts 覆盖。
- `browser/jevBrowserStep.ts` 的 generateTypeValue：同样让快模型写输入值，但任务书明确不含浏览器步选环，未覆盖。
- `jevCalculatorEvidence.ts` 的 calculatorButton：目标识别也只认英文句式，中文目标拿不到读数核对，但不写文字。任务书不含 Calculator，未覆盖。
- TextEdit 以外的应用（备忘录等）：追加守卫按应用名精确匹配 TextEdit，任务书不含，未覆盖。

## Known Limitation
- 冒号后没有引号时，按任务书规则取该行余下全部文字。「追加一行：周三交报告。不要改动原文。」写在同一行时，后半句也会被当成正文。加引号或换行即可避免。
- 「内容为「…」」不在任务书列出的取字位置内，会改从用户原话取，取不到就交回。
- 没有发现中文 macOS 把 TextEdit 报成别的名字的证据，本次录制里报的就是 TextEdit。

## 任务书缺什么、我假设了什么
- AX 记录和数据库转储都没有子控件坐标，假设可以留空。追加路径不读坐标，根窗口边界是录到的真值。
- 返修单 STEP 5 要求跑 typecheck，施工环境限每单至多一次。之前那次在云端，本机按一次执行。
- STEP 5 提到的「append parser tests」没有独立文件，按原任务书「不直接测辅助函数」的要求，用 execute_goal 回放文件代替。
- 原任务书没说冒号前夹说明语、保存面板、否定句怎么处理，假设以不写错正文为先，拿不准就交回。

## Acceptance self-check
- [x] 验收① 中文末尾追加识别、取字、交回与两段原文回归: 见上文验收① 与 jevCuaDesktopGoalReplay.test.ts
- [x] 验收② 反向变异变红后恢复变绿: 见上文反向变异
- [x] 验收③ 真实判官 6 次回放与 Xiaomi 替换: 见上文真实运行

## Rework r4 (2026-12-27)
预审（第 1 次）指出两处真问题，都已修，起点 d3f8ee86cb，代码提交 aa82131f03。以下结果均在该提交上重跑，仍是录制窗口的无头回放，不是新的真机运行。

- 文件名检查在去引号之前执行，冒号加引号的写法（`按 Command+O，输入：「活动安排.txt」。`）漏过。现在两种写法都在去引号后走同一个 `isFileInput`。打开、保存、查找快捷键以及各种输入框、地址栏也算别的输入位置，没有扩展名的名字同样拦得住。
- 嵌套、未闭合、跨行的引号会留下残片，残片前面恰好有「输入」时会被当成正文。现在一行里只要有不成对的引号，整行都不取字，由用户原话补上或者交回。
- 顺带处理：正文内容里出现「搜索」「公告栏」等字样时，不再影响后续步骤的判断。「最后一步输入…」不再当作文末追加。
- 预审 Nit 中「“甲”，只输入“乙”」会忽略冲突的说法不成立，实测两个候选都会取到并交回，已加用例钉住。

## 验收①
解析改动后，两段原文任务的回放结果不变（脚本判官，quickType 间谍断言零调用）：

```text
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 168 chars source=False -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 168 chars source=True -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 306 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
```

新增用例均经 execute_goal 回放：Command+O 直接与冒号两种写法、无扩展名、未知输入位置加冒号，不带用户原话时交回且零步、零写入、零审批、零判官与快模型调用，带用户原话时只追加用户那一行；嵌套引号三种、未闭合、跨行各一条，均交回；明确写着「追加一行「活动安排.txt」」时仍照用户要求写入。

## 验收②
最终代码上重做反向变异，原文用例全部变红，恢复后变绿，见下节。

## 反向变异
变异 A：`chineseAppend` 直接返回 false，只剩英文行为（列出原文用例的红行）。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 reaches the judge unchanged while the line comes from the user request
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 without the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 beside a different user line appends once across a retry
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with no user request hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with a user request without exact text hands back before judging
AssertionError: expected { status: 'step_limit', …(6) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 yields its line from the typing step alone
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 Test Files  1 failed (1)
      Tests  59 failed | 30 passed (89)
exit=1
```

变异 C：换回 r3 的解析器，证明本轮修复有效。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic open shortcut colon hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic open shortcut without extension hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unknown field colon hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic nested typing words hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic nested curly quotes hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic nested straight quotes hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unclosed quote hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic quote across lines hands back before judging
AssertionError: expected { status: 'done_verified', …(7) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic open shortcut colon uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic open shortcut without extension uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unknown field colon uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > uses ordinary editing for 最后一步输入“另一处”
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 Test Files  1 failed (1)
      Tests  12 failed | 77 passed (89)
exit=1
```

用 cp 从备份副本恢复，cmp 一致：

```text
restored
 Test Files  1 passed (1)
      Tests  89 passed (89)
exit=0
```

## 验收③
最终代码上重跑，6 / 6 done_verified，Xiaomi 整篇替换用例通过，没有启用 To do 6。

| 任务 | 次 | status | reason | steps | 最终正文 |
|---|---|---|---|---|---|
| task1 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |

## 真实运行
判官 jev-1.16.0，快模型 xiaomi / neohorse-1.5-flash-preview，命令与 r3 相同。

output:

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_ddf8bc1c-5c29-45ed-b4b0-0bd388ab54ed","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_5024231a-b654-4272-901f-0a11e817da2d"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_e94fa831-1e23-4523-b48d-b02feaca92f9","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_743418a9-fda1-472e-847e-95bee788c4ca"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_0133e40a-2cef-4554-87e5-baccf92572ff","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_8ec82b99-2b87-451a-b7c0-c9172dc21f7f"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_a44455ae-32cc-49bf-98bc-3ab7da146bf9","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_dfd92d2a-5204-4a78-9032-281210ad2fce"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_b12a3aa4-f1d2-42e5-9daa-b0adb00395e5","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_33662384-0427-4550-9e9a-ebee73bd1bc9"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_9de9f1d4-2472-4cb5-b087-ee76e24300ca","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_28b0eb9a-a0fe-4f27-a73d-80c553edf1de"}}}
```

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"quickTypeRoute":{"provider":"xiaomi","model":"neohorse-1.5-flash-preview","baseUrl":"https://tokenrhythm.studio/v1"}}
{"fixture":"B7","fault":"ambiguous","fromSourceMessage":false,"judge":"systemOne","task":"In TextEdit notes.txt, replace the entire document with the literal \"Replacement note.\"","approvals":[{"stateId":"cua_3118fafb-4c13-4564-9f5d-5cae3c589a8c","mutation":{"kind":"set_value","elementRef":"e2","value":"Replacement note.","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":89949,"window_id":4673,"delivery_mode":"background","element_token":"snapshot-1:e2","value":"Replacement note."}],"before":"Design sync\nReview the draft.\nConfirm next milestone.","after":"Replacement note.","displayed":null,"result":{"status":"fallback","steps":0,"reason":"delivery_unverified","done_signals":0,"observe":{"stateId":"cua_782c2b52-6794-450c-85f8-ebe6121ed91a"}}}
```

## r4 检查计数
```text
replay file (mq-focus.py)      89 passed, 0 failed, 0 skipped
RR273 live                     6 passed, 0 failed, 90 skipped (-t 过滤)
Xiaomi replacement live        1 passed, 0 failed, 95 skipped (-t 过滤)
相邻 14 个文件（临时 HOME）       210 passed, 0 failed, 0 skipped
eslint / 两个 ratchet            exit=0
```

相邻用例用临时 HOME 跑，避开 r3 记录的那个残留锁文件。本机 typecheck 按每单一次的限制没有重跑，由 CI 在最终提交上执行。

证据档位：hermetic-protocol + fault-injection + 真实判官回放。

## Known Limitation
- 冒号后没有引号时，按任务书规则取该行余下全部文字，写在同一行的后续说明也会进正文。加引号或换行即可避免。
- 输入位置只能从文字判断。没有扩展名的名字，前面又没有任何搜索、面板、输入框或快捷键字样时，仍会被当成要追加的文字。
- 直引号互相嵌套且里面的字紧贴引号时，无法从文字上分辨层级，除非出现空引号对。

## 任务书缺什么、我假设了什么
- 任务书没说引号不成对时怎么办，假设宁可交回也不写入残片。
- 其余假设沿用 r3 同名小节。

## Acceptance self-check
- [x] 验收① 中文末尾追加识别、取字、交回与两段原文回归: 见 r3 与 r4 的验收① 及 jevCuaDesktopGoalReplay.test.ts
- [x] 验收② 反向变异变红后恢复变绿: 见 r4 反向变异
- [x] 验收③ 真实判官 6 次回放与 Xiaomi 替换: 见 r4 真实运行

## Rework r5 (2026-12-27)
第 2 次预审又给出同类漏判（快捷键名、值后面才说明是文件名、说明语里夹着搜索框、冒号后第二条指令、未闭合直引号、删掉最后一行）。两轮都是「先收下所有『输入…』，再逐个列例外」造成的，继续补例外只会重复，所以改了规则本身。代码提交 6d4d6c693f，以下结果均在该提交上重跑，仍是录制窗口的无头回放，不是新的真机运行。

- 现在只有两种情况才取字：子句自己说明了这就是要追加的行（追加「…」、输入这一行、在文末输入…、最后一行是…）；或者紧跟在文档内步骤之后的一条普通输入步骤。其余输入一律不当正文，改从用户原话取，取不到就交回。
- 冒号前的说明语改为整句匹配的白名单，不会再把「在搜索框原样输入」「不要输入一次」当说明语剥掉。
- 冒号后带引号的行读完后继续检查后面的指令，两条不同的行会交回，重复的同一行只算一次。
- 引号不成对的检查加入直引号。
- 「把最后一行删掉并写入…」「清空最后一行并输入…」走普通编辑。
- 明确写「追加一行「Command+End」」时仍照用户要求写入。

组合检查（13 种其他输入位置 × 5 种分隔 × 3 种内容 × 7 种写法，8 种文档内步骤 × 4 种分隔 × 7 种写法），命中错误正文 0 次，漏取 0 次：

```text
{ otherField: 1365, leaks: 0, documentField: 224, misses: 0 }
```

## 验收①
两段原文任务的回放结果（脚本判官，quickType 间谍断言零调用）：

```text
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 168 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 354 chars source=True -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
task 168 chars source=False -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 168 chars source=True -> fallback reason=append_literal_missing steps=0 writes=0 approvals=0 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。"
task 306 chars source=False -> done_verified reason=None steps=1 writes=1 approvals=1 after="社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"
```

- a、b：原文任务只写一次、审批一次，前三行不变，重试为 sticky。
- c、d：缺字或候选冲突时为 append_literal_missing，零步、零写入、零审批、零判官与快模型调用。预审两轮列出的写法全部成为用例，分别在不带和带用户原话两种状态下经 execute_goal 回放。
- e、f：日常说法与非追加任务见 `synthetic goal appends exactly for …`、`uses ordinary editing for …`。
- g：B7、B9、CRLF、Calculator 与整篇替换用例的断言未改，全部通过。

## 验收②
最终代码上重做反向变异，1a 与 1c 的原文用例全部变红，恢复后变绿，见下节。

## 反向变异
变异 A：`chineseAppend` 直接返回 false，只剩英文行为（列出原文用例的红行）。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 reaches the judge unchanged while the line comes from the user request
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 without the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 beside a different user line appends once across a retry
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with no user request hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with a user request without exact text hands back before judging
AssertionError: expected { status: 'step_limit', …(6) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 yields its line from the typing step alone
AssertionError: expected 'Command+Endd+Endd+Endd+Endd+Endd+Endd…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 Test Files  1 failed (1)
      Tests  82 failed | 31 passed (113)
exit=1
```

变异 D：换回 r4 的解析器，证明本轮修复有效。

```text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unknown field without extension hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name with a full stop hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic typing note inside a search hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic shortcut typed to move the cursor hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic shortcut typed before a comma hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name purpose after the value hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name purpose after a colon value hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic forbidden input like a typing note hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic another place in the document hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic spaced nested straight quotes hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unclosed straight quote hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic a second line after another colon hands back before judging
AssertionError: expected { status: 'done_verified', …(7) } to match object { status: 'fallback', …(2) }
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic goal appends exactly for 在文末追加一行。先用键盘输入「Command+End」把光标移到文末。输入这一行：周三交报告。
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic unknown field without extension uses only the source line
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name purpose after the value uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name with a full stop uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic typing note inside a search uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic shortcut typed to move the cursor uses only the source line
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic shortcut typed before a comma uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > synthetic file name purpose after a colon value uses only the source line
AssertionError: expected '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' to be '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n…' // Object.is equality
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > uses ordinary editing for 清空最后一行并输入“周三交报告”
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 Test Files  1 failed (1)
      Tests  21 failed | 92 passed (113)
exit=1
```

用 cp 从备份副本恢复，cmp 一致：

```text
restored
 Test Files  1 passed (1)
      Tests  113 passed (113)
exit=0
```

## 验收③
最终代码上重跑，6 / 6 done_verified，Xiaomi 整篇替换用例通过，没有启用 To do 6。

| 任务 | 次 | status | reason | steps | 最终正文 |
|---|---|---|---|---|---|
| task1 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task1 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 1 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 2 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |
| task2 | 3 | done_verified | None | 1 | "社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。" |

## 真实运行
判官 jev-1.16.0，快模型 xiaomi / neohorse-1.5-flash-preview，命令与 r3 相同。

output:

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_a713fe3e-0d6b-407c-bd03-7f57e0e3cb61","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_650c2a7c-436a-4854-a848-1ffab7854c41"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_a16bad59-9893-458d-b8a8-25f4236cbd5a","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_8f91d0e4-12b9-4ce1-8961-d0556d22b412"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":true,"judge":"systemOne","task":"在 TextEdit 窗口「RR273-活动备忘-A.txt」的正文末尾追加一行文字，只做追加，不得改动或删除已有内容。\n\n步骤：\n1. 点击正文编辑区（AXTextArea，标题为 RR273-活动备忘-A.txt 的窗口内），把焦点放到文本里，注意不要选中或替换已有文字。\n2. 按下 Command+下方向键（或先按 End 再确","approvals":[{"stateId":"cua_10971bb1-709d-46d7-873f-dd23044bdaf8","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_9a23ecda-3693-4515-b91c-8fd1fe472ddc"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_cb8f6157-3485-4648-a862-b6c982f733ad","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_09d37a1b-772b-49ad-9cd9-03a548cae47e"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_5f7df1c3-ffcd-4673-b77d-d39b0b49cf87","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_4061c1ef-b392-4c21-a95a-57ecd9b6b6cc"}}}
{"fixture":"RR273","fault":null,"fromSourceMessage":false,"judge":"systemOne","task":"在已打开的 TextEdit 文档「RR273-活动备忘-A.txt」正文末尾追加一行，只做追加，绝不改动或删除已有文字。\n\n原文正文是三行：\n社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n\n请按顺序完成：\n1. 点击正文编辑区（窗口内的 AXTextArea）内部，把插入光标放进文本，不要选中或替换已有文字。\n2. 按 Command+下方向键 把光标移到文档最末尾。\n3. 按一次 Return 换行。\n4. 用键盘输入这一行，一字不差，只输入一次，不要加引号或多余空格：活动结束后把桌椅归位。\n5. 按 Command+S 保存（若弹出保存面板，保持原文件名和原位置直接确认保存）。\n\n完成后文档应为四行，最后一行是「活动结束后把桌椅归位。」，前三行原样保留且新增行只出现一次。","approvals":[{"stateId":"cua_7abd6ada-de66-453b-b8c5-0d7fe68a85aa","mutation":{"kind":"set_value","elementRef":"e2","value":"活动结束后把桌椅归位。","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":36951,"window_id":4454,"element_token":"snapshot-2:e2","value":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。"}],"before":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。","after":"社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。\n活动结束后把桌椅归位。","displayed":null,"result":{"status":"done_verified","steps":1,"reason":null,"verified_outcome":"document_append","done_signals":0,"observe":{"stateId":"cua_66468dec-6cd5-4766-9a92-e77ab9e902c6"}}}
```

```json
{"judge":"jev-1.16.0","endpoint":"https://api.typesafe.ai/v1/systemone"}
{"quickTypeRoute":{"provider":"xiaomi","model":"neohorse-1.5-flash-preview","baseUrl":"https://tokenrhythm.studio/v1"}}
{"fixture":"B7","fault":"ambiguous","fromSourceMessage":false,"judge":"systemOne","task":"In TextEdit notes.txt, replace the entire document with the literal \"Replacement note.\"","approvals":[{"stateId":"cua_fee13a6c-0aac-41be-b984-253ac6ba51ac","mutation":{"kind":"set_value","elementRef":"e2","value":"Replacement note.","deliveryMode":"background"}}],"actions":[{"operation":"set_value","pid":89949,"window_id":4673,"delivery_mode":"background","element_token":"snapshot-1:e2","value":"Replacement note."}],"before":"Design sync\nReview the draft.\nConfirm next milestone.","after":"Replacement note.","displayed":null,"result":{"status":"fallback","steps":0,"reason":"delivery_unverified","done_signals":0,"observe":{"stateId":"cua_5b15c9ff-1bdc-4523-8783-c4fcd9322c34"}}}
```

## r5 检查计数
```text
replay file (mq-focus.py)      113 passed, 0 failed, 0 skipped
RR273 live                     6 passed, 0 failed, 114 skipped (-t 过滤)
Xiaomi replacement live        1 passed, 0 failed, 119 skipped (-t 过滤)
相邻 14 个文件（临时 HOME）       210 passed, 0 failed, 0 skipped
eslint / 两个 ratchet            exit=0
```

两次预审额度已用完，本轮改动没有再经过预审，由交付后的正式审查检查。本机 typecheck 在 r3 代码上跑过一次并通过，最终提交由 CI 执行。

证据档位：hermetic-protocol + fault-injection + 真实判官回放。

## Known Limitation
- 冒号后没有引号时，按任务书规则取该行余下全部文字，写在同一行的后续说明也会进正文。加引号或换行即可避免。
- 直引号互相嵌套且里面的字紧贴引号时，除非出现空引号对，否则无法从文字上分辨层级。
- 「内容为「…」」不在任务书列出的取字位置内，会改从用户原话取，取不到就交回。
- 同时要求删除旧行又要求追加的复合任务，如果分写在两个子句里，只会完成追加。

以上取代 r3、r4 的同名小节。

## 任务书缺什么、我假设了什么
- 任务书没说哪些「输入」步骤算正文，假设说不清时宁可交回也不写入。
- 其余假设沿用 r3 同名小节。

## Acceptance self-check
- [x] 验收① 中文末尾追加识别、取字、交回与两段原文回归: 见 r5 验收① 与 jevCuaDesktopGoalReplay.test.ts
- [x] 验收② 反向变异变红后恢复变绿: 见 r5 反向变异
- [x] 验收③ 真实判官 6 次回放与 Xiaomi 替换: 见 r5 真实运行

## r5 补充用例
把预审里只在单一状态下回放过的写法补齐：引号残片四种和「不要输入一次：标题」现在在不带、带用户原话两种状态下都有用例，「把最后一行删掉并写入…」也加入普通编辑用例。只改了测试，解析器与 6d4d6c693f 相同，所以真实判官回放和反向变异结果沿用。

```text
mq-focus.py 回放文件   119 passed, 0 failed, 0 skipped
eslint                exit=0
```

## Rework r6 · e7bb030e58a4e54d [①] · 2027-01-01
## 验收条件对照
Linux Node 24.22.3, hermetic-protocol + fault-injection. Run IDs below name local /tmp/rr-* logs. T = tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts (frozen faa29f60ffe00dead8004823982701197b499b12 plus lines 643–677). Headless execute_goal, recorded TextEdit 36951/4454. Tests use tests/fixtures/cua-desktop/RR273.json:5–18 (168/354/307 chars, 3 lines).
Failed rr-red:216–254,359 on e57497ca3 (7033dc8c5 parser), npx vitest run --maxWorkers=2 T -t 'RR273 destination'. 9 failed | 7 passed | 119 skipped. T:644 returned done_verified without source and wrote 活动安排.txt with source. The line descriptor reset focus. This differs from the original shortcut symptom.
Passed rr-detail:3213–3215,3274–3277,3336–3337,3396–3397,3514–3518 on 1d3147f80a20d747f46cdb599ec5fd672d5b3e3d. Same 16 cases 16/16 vs 7/16. T:644–660 query, newline, quotes, malformed query/body and embedded instruction each passed both ways. Without source all six match T:311–319 (append_literal_missing, zero steps/actions/approvals/judge/quickType). With source all six match T:299–309 (exact user line). T:662–677 filename as body, both returns to body and ordinary search passed individually.
1a–c rr-detail:324–325,394,444–445,497,510. T:321–359 both tasks preserve 社区图书交换活动 / 周六 10:00 开始。 / 请自带一本可交换的书。 and add 活动结束后把桌椅归位。 once with source, also task2 without source. One approved e2 set_value, done_verified/document_append, zero quickType, retry sticky. Both missing task1 sources stopped untouched. Retries share one incident.
1d–g rr-detail:643,812–813,1989–2215,2545. Conflict stopped, everyday goals appended exactly, ordinary edits including replacement retained one quickType and approval, B7/B9/CRLF passed.
## 反向变异
rr-mut:61701,61703,61726,62258. Temporary copy, chineseAppend forced false, npx vitest run --maxWorkers=2 T, restored by cp and verified by cmp and git diff. rr-green:5–6 after restoration.
~~~text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 without the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with no user request hands back before judging
      Tests  102 failed | 33 passed (135)
 Test Files  4 passed (4)
      Tests  184 passed (184)
~~~
## Acceptance self-check
Passed rr-green and rr-detail:4926 via npx vitest run --maxWorkers=2 tests/unit/agent/runtime/desktop/jevCua*.test.ts (also --reporter=verbose). Replay 135, Step 25, StepCandidates 17, StepQuickType 7, zero failures/skips. npm ci hit EAI_AGAIN api.nuget.org, repository --ignore-scripts bootstrap and rebuild-native:system passed. rr-type:5–6 TS2353 on d5b6f8598 corrected, npm run typecheck and npx eslint on both TS files exit 0 (rr-type2, rr-lint2). node scripts/host-chinese-error-ratchet.mjs current=138 baseline=146, node scripts/attention-budget-ratchet.mjs current=86 baseline=86, voice 103/103. git diff --stat shows no schema, judge, adapter or UI changes. Playwright inapplicable.
## 真实运行
Unrun ③ on this revision, SystemOne 0/6 attempted, Xiaomi pending. No device build/actions or native result. Earlier live evidence remains historical. Prior probe MISSING, NOT_RUN gates:fast / private-inputs / mini. Full gate, mq-focus, CI and queue receipt pending on delivered HEAD.
## 任务书缺什么、我假设了什么
Desktop loop owns input routing outside the lane. A numbered line instruction after a consumed query can resume the document goal (T:428–431). Focus is inferred from text. No private lookup or prompt change. Receipt path resolved by npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path, hash b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.

## Rework r7 · e7bb030e58a4e54d [①]
## 验收条件对照
Public Linux Node 24.22.3 headless run. Local run IDs below are log names under /tmp. T = tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts. Frozen blob af1f9fe209324a815a821756bb2538e19b675543 retained as T:1–677. Test commit 39eb74663 uses 3acb6df34e536da96406255c5f6460dbbb617de1 production code. Candidate fdefef052b7c7d3ce282f6b0f129fac7c799a5e8. No main merge.
Failed r7-red:303–306,332–342,355,378,401,424,452. npx vitest run --maxWorkers=2 T -t 'append operation'. One recorded-window fixture (TextEdit 36951/4454), same 19 synthetic execute_goal cases before and after. Numbering plus prior consumption incorrectly promoted a compound operation. Unlike the earlier single query, this failure requires a second operation.
~~~text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > append operation modified query without source
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > append operation modified query with source
- 正文样例
+ 活动安排.txt
      Tests  9 failed | 10 passed | 135 skipped (154)
~~~
Public decision check via node --input-type=module, T:679–690 order. Columns appendLiteral, carryAppendLiteral with T:680, empty source and T:705. Null denotes undefined. Before, rows 1/5/6/7 returned the query as direct text and no recovery. After, all 9 matched expected. Raw stdout follows.
~~~text
[null,"正文样例",null,null]
["周三交报告。",null,null,null]
[null,"正文样例",null,null]
["活动安排.txt",null,null,null]
[null,"正文样例",null,null]
[null,"正文样例",null,null]
[null,"正文样例",null,null]
["明天",null,null,null]
["明天",null,null,null]
~~~
Passed r7-green:4792–4800 without source and 4946–4950,5038–5041 with source, same row order. Modified query, search line, semicolon, same clause and ambiguous action each stopped without source and appended 正文样例 with source. Standalone line, literal filename, explicit return and independent instruction each used the exact T:683,685,689,690 text both ways. Conflicting source stopped (5042). 10/19 → 19/19. T:299–319 checks the body and driver, one approved e2 set_value and document_append or append_literal_missing with zero steps, approvals, judge calls and writes. Neither route called quickType.
1a–c passed r7-green:393–394,507–509,590–592. T:321–365 and RR273.json:10–18. Both tasks preserved the three lines and added 活动结束后把桌椅归位。 once with source, also task2 without source. Sticky retries within the same incident. Both missing task1 sources returned untouched.
1d–g passed r7-green:676,899,3117–3118,3387–3394,3819. Conflict stopped. Everyday wording appended. Replacement, negation and last-line rewrite used ordinary editing, one approval and one quickType. B7, B9 and CRLF unchanged.
## 反向变异
r7-mut:72740,72742,72765,73295,73522. Temporary backup, forced chineseAppend false, npx vitest run --maxWorkers=2 T. Restored by cp, checked with cmp and git diff. r7-green:5321–5322 via npx vitest run --maxWorkers=2 --reporter=verbose tests/unit/agent/runtime/desktop/jevCua*.test.ts.
~~~text
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task2 without the user request appends once across a retry
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > RR273 recorded task1 with no user request hands back before judging
 FAIL  tests/unit/agent/runtime/desktop/jevCuaDesktopGoalReplay.test.ts > append operation modified query without source
      Tests  121 failed | 33 passed (154)
 Test Files  4 passed (4)
      Tests  203 passed (203)
~~~
## Acceptance self-check
Passed hermetic-protocol and fault-injection. Replay 154, Step 25, StepCandidates 17, StepQuickType 7, zero failures or skips. npm run typecheck and npx eslint on both TS files exit 0 (r7-type, r7-lint). node scripts/host-chinese-error-ratchet.mjs current=138 baseline=146. node scripts/attention-budget-ratchet.mjs current=86 baseline=86, voice 103/103.
git diff --stat limited to desktop parser, replay tests and evidence. No UI, schema, gate, prompt or judge changes. Playwright inapplicable. npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path returned the same path as r6.
## 真实运行
Unrun ③ for this revision. SystemOne 0/6 attempted, Xiaomi and private replay pending. No native build, device actions or results. Prior probe MISSING. NOT_RUN gates:fast / private-inputs / mini. Collector full gate, mq-focus, receipt and CI including sensitive-data scan pending separately.
## 任务书缺什么、我假设了什么
Desktop step routing requires the out-of-lane parser. A complete standalone numbered line can supply the original goal without changing interaction focus. Compound operations need a document target. Earlier evidence retained with heading whitespace compressed to stay within 1000 lines.
