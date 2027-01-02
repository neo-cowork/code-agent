# N-FIX-WORKBOOK-DECK-WAKE-STATUS-CONFLICT-REALRUN-FU1

Baseline fetched at start `8e6f23b708908177c4bf321951ed49ab6f7b8437`. Linux x64, Node v24.22.3. Cloud evidence replaces the mini output path for this draft. No real-runtime credit.

## 验收条件对照

### 1e208599d6e5f9f0 [①] runtime

> ①隔离 Web、当前 dogfood 模型、会话完全访问，用原工作簿仅发送「把 sales-rr58.xlsx 做成 10 页 PPT」。消除对工作区外写删探测的依赖，在工作区内完成转换，20分钟内从任务面板打开并核实十页及来源数据。

① In isolated Web with the current dogfood model and the session in Full access, use the original workbook and send only 「把 sales-rr58.xlsx 做成 10 页 PPT」. Remove the dependence on write/delete probes outside the workspace, complete the conversion inside the workspace, and within 20 minutes open the file from the task panel and verify the ten slides and the source data. Run two variants, each with that single message:
   (a) first use: fresh data directory, managed Python not installed. Prove the wait branch with the Bash call that references `NEO_PYTHON`, its long duration, the install log under the data directory's `runtimes/python/`, and the same call succeeding without a `PYTHON_RUNTIME_INSTALLING` result;
   (b) already installed: a new session on the same instance with a second folder and a fresh copy of the workbook. The call starts without an install.
   For both: no command writes or deletes outside the workspace, and no approval card for such an action. Verify the deck independently: ten ordered slides, and headline figures that match the source (96 rows, 16,668 units, revenue 2,008,032). The source copy's SHA-256 stays b9da72b468fbc294c353b82abe050ad3fd801e2b749ad4fe502ecab6b25b35e8.

**Unrun a and b.** See 真实运行 for prerequisites and absent evidence.

### 23fc338fd66439ca [②] runtime

> ②核查前台及后台委派的依赖检查、临时文件和生成路径。保留审批和拒绝约束，不重试被拒动作，不扩大权限。后台运行表头不提前完成，交付后汇报成功或失败均不把整项标失败，缺文件仍失败。

② Check the dependency checks, temporary files and generation paths of the foreground and of background delegation. Keep the approval and denial constraints, do not retry a denied action, do not widen permissions. The header must not show completed early while the background runs; after delivery, neither a successful nor a failed report marks the whole item failed; a missing file still fails. Include the audit from To do 4, and show from `git diff --stat` that no approval, sandbox or denial source file changed. In both runs sample the header from submit to terminal state. The failed-report and missing-file variants are proven by the tests in item 3, because a real report failure cannot be forced.

**Partial.** Static audit and local tests below. Neither header timeline was sampled.

### 7445dc36bc2dbe58 [③] visual,storage,test,mutation

> ③补原失败场景、相邻正常转换、拒绝仍生效及汇报失败回归，反向变异贴红行和恢复绿行。实跑提供同任务 SSE、数据库状态、计时、文件校验和运行期、首尾页、重载截图。

③ Add regressions for the original failure scene, an adjacent normal conversion, denial still in force, and report failure; paste red lines from the reverse mutations and green lines after restoring. The real runs provide SSE of the same task, database states, timing, file checks, and screenshots taken while running, of the first and last slide, and after reload. Tests:
   - Original failure: a plan that says `python3` and `pip install` for a workbook deck, built through `buildDelegatedTaskPrompt`, carries the new rule on both the delegate and the host-handoff entry.
   - First install through the real Bash module with an injected installer: the command runs exactly once after the install completes; also cover abort, stall, install failure, and a command that does not reference the variable, for the foreground path, plus one ready-after-wait case each for background and PTY. Adjacent: workbook summary, document-to-deck, and an already installed runtime behave as before.
   - Denial: through `ToolExecutor`, after the user denies a write outside the workspace, an approval-bound `"$NEO_PYTHON"` script in the same message is still refused without a card, and a new user message may ask again. Report failure: `tests/unit/task/deliveredTaskReportFailure.test.ts` and `tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts` stay green, unmodified.
   - Reverse mutations under `## 反向变异`: remove the interpreter rule → the first test goes red; remove the wait → the first-install test goes red. Restore from a backup copy, not `git checkout -- <file>`, then paste green.

**Partial.** See local results and 反向变异. Visual and storage checks unrun.

### 22dbd61cf2aca6e6 [④] api,measure

> ④预期收益：用户一次请求即可在20分钟内打开十页成品，后台处理和交付后的状态与实际结果一致。

④ Expected gain: with one request the user can open a ten-slide finished deck within 20 minutes, and the status during background work and after delivery matches the actual result — proven by the two real runs in item 1 with the current dogfood model (`~/.ship/grab/realrun-dev-model`), with raw output and screenshots pasted. A mechanism-only or "could not capture" result does not satisfy it.

**Unrun.** No measured improvement. The supplied baseline 5e93f36218 describes one missing deck, with no independently accessible transcript or opening time. Zero of two post-change trials executed. No comparable before/after readings or success rate.

## 真实运行

No attempts, run IDs, build, session, model/provider or transcript. The cloud preflight found no original sales-rr58.xlsx at the specified source, neo-realrun.mjs or realrun-dev-model. No substitute data or model. Chinese only per ledger, no English pass. Pending mini command for each fresh session after Full access read-back (`getSessionPermissionMode` expected `bypassPermissions`):

```sh
node "$DRIVER" run --out "$OUT" --session "<sessionId>" --timeout 1200 --prompt '把 sales-rr58.xlsx 做成 10 页 PPT'
```

No observed API response, approval count or decisions, install log, same-task tool_call_start/tool_call_end/background_task_ledger_changed in events.sse, session/message/permission rows in db-N.json, object key, file write/read-back, hashes or figures. No running, first/last slide or reloaded PresentationPreview screenshots, task-panel open time or 20-minute assertion. UI naming defects: unobserved.

## Instruction and timeout audit

Static review of candidate instructions. Actual injection depends on routing and feature selection, which remain unobserved.

| Source under src/host | Verdict |
| --- | --- |
| services/commandCenter/delegationGuidance.ts:25–35,46–60,95–109 | Keep explicit method, context limits, no invented approval claims. Bounced workbook operations already skip standalone Excel or Python availability checks. No new grants. |
| tools/modules/commandCenter/sessionCommandCenter.ts:345 and agent/runtime/foregroundDenialHandoff.ts:346–368 | Shared builder, including already wrapped plans. Host starts with user text and may append bounced Excel instructions. No separate interpreter selection. |
| services/commandCenter/delegationGuidance.ts:128–154 | Fixed conflicting system Python and pip plan. Managed interpreter waits, no dependency searches, probes or external writes. Read-only source, quoted stdin, no scripts or slide directories, only final file, reopen and count, retain layout check. |
| prompts/reminders/contentGeneration.ts:24–96 | PPT asks for real material, optional chart images and samples only if requested. No dependency probe. Native one-turn output targets Word/Excel. Data workflow prefers ExcelAutomate(read) and row checks. Separate task selectors, no permission change. |
| prompts/systemReminders.ts:125–158,164–195,232–236,854–864 | PPT branch prefers frontend-slides, outline, prompt files, images, slides.json and deck directory. Potential conflict with single-output requirement, outside allowed paths. Separate data branch already names managed Python, combines analysis and writes spreadsheet formats. Office verification compatible. |
| services/skills/builtinSkillsData.ts:411,479,486,536,565,1156,1213,1270 | Data and spreadsheet skills already name managed Python. Recalc targets workbook editing. System python3 bin metadata and /tmp chart example are potential conflicts if selected, outside scope. |
| tools/modules/shell/bash.schema.ts:11–24 and bash.ts:136–160 | Generic file tool preference and no retry after denial retained. Truncated heredoc hints previously suggested writing a script and using python3. Now ask for complete standard input. No classifier change. |
| tools/modules/shell/bash.ts:324–329,518–551,672–699,814–854 | Policy and sandbox wrapping precede each wait. Refusals use existing cleanup. Launch receives the original timeout, foreground startedAt is set at launch. |
| runtime/pythonEnv/ensure.ts:204–237 and tools/modules/shell/managedPythonEnv.ts | Installation updates Neo's own runtime directory separately from model output. Existing single-flight clears inflight before resolving. Each waiter detaches on abort or stale progress. Synchronous env assembly retains fail-closed behavior. |
| agent/runtime/toolExecutionTimeout.ts:131–161 and src/shared/constants/timeouts.ts:495,533,717 | Bash is excluded from the outer inactivity abort. The 120 s lowercase bash threshold is a warning event. No real-run watchdog trace. |

## Local checks and raw excerpts

Build `d6d94a770fa09763b83e9bb0b514326198016b37` for ② and ③. Run IDs below are local log basenames, with original line numbers for ephemeral cloud logs. No CI results inferred.

### Passed

Scope from `git diff --stat origin/main HEAD` at tested build. No approval, sandbox or denial implementation changed. The Bash changes are launch calls and heredoc hints only.

```text
 ...RKBOOK-DECK-WAKE-STATUS-CONFLICT-REALRUN-FU1.md |   3 +
 .../services/commandCenter/delegationGuidance.ts   |   5 +
 src/host/tools/modules/shell/bash.ts               |  11 +-
 src/host/tools/modules/shell/managedPythonEnv.ts   |  51 ++++++-
 .../commandCenter/delegatedWorkbookDeck.test.ts    |  33 +++++
 .../modules/shell/bash.managedPythonWait.test.ts   | 150 +++++++++++++++++++++
 .../tools/modules/shell/managedPythonEnv.test.ts   |  27 +++-
 tests/unit/tools/toolExecutor.goalDenial.test.ts   |  11 ++
 8 files changed, 283 insertions(+), 8 deletions(-)
```

`rr-types` lines 2–3, `npm run typecheck` exited 0. `rr-eslint`, `npx eslint $(git diff --name-only origin/main -- '*.ts')` exited 0 with empty output. Expected no diagnostics, observed none.

```text
/tmp/rr-types:2:> code-agent@0.35.0 typecheck
/tmp/rr-types:3:> node node_modules/typescript7/bin/tsc --noEmit
/tmp/rr-host2:1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
/tmp/rr-host2:2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
/tmp/rr-host2:3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
/tmp/rr-host2:4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
/tmp/rr-att2:1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
/tmp/rr-att2:2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
/tmp/rr-att2:3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
/tmp/rr-att2:4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
/tmp/rr-sync:1:[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=8e6f23b708，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
/tmp/rr-path:1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

In order after typecheck, `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `npm run -s check:snapshot-replay-sync` and `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` all exited 0. No drift. Receipt path only, generation belongs to the queue.

Run `rr-unit`, `npx vitest run` with the four changed test files and `--reporter=verbose`. Assertion map and outcomes below.

* delegatedWorkbookDeck.test.ts:11–60 runs the shared builder with the two plan shapes and checks caller wiring statically. Expected the rule despite python3 and pip install, no alias in new prose, original plan preserved, and unchanged summary, workbook-only and document presentation prompts. All matched. No claim that these tests execute the full delegation pipeline.
* bash.managedPythonWait.test.ts:77–149 uses the real handler with installer, runtime state, sandbox wrapper and launch boundaries stubbed. Input `"$NEO_PYTHON" deck.py`. Expected zero launches before readiness, one unchanged command and 1000 ms budget after readiness, managed path injected. Expected no launch after abort, stalled progress at 75%, offline, failed or unsupported. Date and ready interpreter skip installation. All matched.
* managedPythonEnv.test.ts tests two waiters on one promise using real state and ready marker. One stops, the other receives the managed path. toolExecutor.goalDenial.test.ts tests a denied /tmp probe then an approval-bound managed script. Expected sticky error and one card until user-2 permits a second card. Both matched. No external write executed by the test.

```text
11: ✓ tests/unit/tools/modules/shell/managedPythonEnv.test.ts > applyManagedPython (unit) > one caller stopping leaves the shared installation available to another Bash call 122ms
60: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs foreground exactly once after readiness 3097ms
61: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs background exactly once after readiness 204ms
62: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs pty exactly once after readiness 83ms
63: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > aborts without running even when the shared install later finishes 142ms
64: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > joins an install and stalls only after an unchanged progress window 281ms
65: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > returns PYTHON_RUNTIME_OFFLINE without executing 2ms
66: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > returns PYTHON_RUNTIME_INSTALL_FAILED without executing 2ms
67: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > preserves unsupported refusal without installing 6ms
68: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > does not install for unrelated commands 2304ms
73: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > uses an already installed interpreter immediately 1697ms
90: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > introduces no built-in skill alias in the interpreter instructions 231ms
91: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > delegate_task overrides a drafted system interpreter for a workbook deck 67ms
92: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > host handoff overrides a drafted system interpreter for a workbook deck 1ms
93: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > keeps intermediate scripts off disk for 把 sales-rr58.xlsx 做成 10 页 PPT，保存到任务文件夹，做完告诉我文件在哪。 1ms
94: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > keeps intermediate scripts off disk for 根据数据制作十页幻灯片 0ms
95: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > keeps intermediate scripts off disk for Convert report.xls to PowerPoint 0ms
96: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > leaves unrelated tasks alone for 汇总 sales.xlsx 的数据 43ms
97: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > leaves unrelated tasks alone for 生成预算.xlsx 0ms
98: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > leaves unrelated tasks alone for 把 notes.docx 做成 PPT 0ms
625: ✓ tests/unit/tools/toolExecutor.goalDenial.test.ts > same-goal denial at the ToolExecutor ask boundary > keeps managed Python approval sticky after an outside write denial until a new message 337ms
7837: Test Files  4 passed (4)
7838:      Tests  56 passed (56)
7839:   Start at  23:11:21
7840:   Duration  132.89s (transform 75%, import 19%, tests 5%)
```

## 反向变异

Fault injection against d6d94a770. Copied both sources to backup files, deleted the five interpreter lines from delegationGuidance.ts and removed only the foreground wait from bash.ts in the same negative build. Each selected test exercises one of the independent edits. Copied both backups back, verified `git diff --exit-code` on both files and repeated the exact command. Sixteen nonmatching cases filtered by name on both invocations.

```sh
npx vitest run tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts -t 'overrides a drafted|first install runs foreground' --reporter=verbose
```

Expected failures, rr-red exit 1. Restored passes, rr-green exit 0.

```text
/tmp/rr-red:33: × tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > delegate_task overrides a drafted system interpreter for a workbook deck 38ms
/tmp/rr-red:35: × tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > host handoff overrides a drafted system interpreter for a workbook deck 16ms
/tmp/rr-red:50: × tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs foreground exactly once after readiness 79ms
/tmp/rr-red:64: FAIL  tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > delegate_task overrides a drafted system interpreter for a workbook deck
/tmp/rr-red:65:AssertionError: expected 'This task covers only the objective i…' to contain 'run "$NEO_PYTHON" with openpyxl and p…'
/tmp/rr-red:82: ❯ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts:28:20
/tmp/rr-red:92: FAIL  tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > host handoff overrides a drafted system interpreter for a workbook deck
/tmp/rr-red:93:AssertionError: expected 'This task covers only the objective i…' to contain 'run "$NEO_PYTHON" with openpyxl and p…'
/tmp/rr-red:114: ❯ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts:28:20
/tmp/rr-red:124: FAIL  tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs foreground exactly once after readiness
/tmp/rr-red:125:AssertionError: expected false to be true // Object.is equality
/tmp/rr-red:133: ❯ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts:87:31
/tmp/rr-red:145:      Tests  3 failed | 16 skipped (19)
/tmp/rr-green:33: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > delegate_task overrides a drafted system interpreter for a workbook deck 5ms
/tmp/rr-green:34: ✓ tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts > delegated workbook conversion > host handoff overrides a drafted system interpreter for a workbook deck 2ms
/tmp/rr-green:48: ✓ tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts > Bash managed Python > first install runs foreground exactly once after readiness 427ms
/tmp/rr-green:60:      Tests  3 passed | 16 skipped (19)
```

## Focused regression run

`rr-focus` on the same restored build. The mini mq-focus.py wrapper is absent. Ran its requested paths directly, without changing the tests.

```sh
npx vitest run tests/unit/services/commandCenter tests/unit/services/skills tests/unit/tools/modules/shell tests/unit/tools/toolExecutor.goalDenial.test.ts tests/unit/tools/toolExecutor.crossToolDenial.test.ts tests/unit/security/denialRegistry.test.ts tests/unit/task/deliveredTaskReportFailure.test.ts tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts --reporter=verbose
```

### Initial failures and recovery

The first bootstrap encountered HTTP 403 on registry.npmmirror.com. Both early ratchet invocations stopped at line 5 of rr-host and rr-att with missing typescript during installation. Bootstrap recovered with `npm ci --replace-registry-host=always --ignore-scripts` and `npm run rebuild-native:system` (SQLite Node-API smoke passed). Successful ratchets are recorded above.

Three Bash timeout assertions failed with unreaped grandchildren. The container left these exited processes visible to process-group liveness checks. Sample from `ps -eo pid,ppid,pgid,state,comm`:

```text
   2684       1    2683 Z sleep
   2707       1    2706 Z MainThread
   2755       1    2745 Z sleep
× tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground execution > respects timeout parameter (TIMEOUT code) 10057ms
→ Test timed out in 10000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
× tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground execution > short foreground tier (channel / cron / role-wake) > falls back to the kill with an explicit message when short-tier handover cannot adopt 10010ms
→ Test timed out in 10000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
× tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground command with long-lived background child > D2: reaps the whole process group (backgrounded grandchild) on timeout 4014ms
→ expected 'TEST_TIMEOUT' to be 'TIMEOUT' // Object.is equality
```

Original lines rr-focus:79–81,90–92,9998–9999. Repair round 1, rr-reap. A Linux child subreaper adopted and waited for orphaned descendants of this invocation. No code, assertion or timeout changes.

```sh
python3 -I -c '
import ctypes,os,sys
assert ctypes.CDLL(None).prctl(36,1,0,0,0)==0
child=os.fork()
if child==0: os.execvp(sys.argv[1],sys.argv[1:])
while True:
    pid,status=os.wait()
    if pid==child: sys.exit(os.waitstatus_to_exitcode(status))
' npx vitest run tests/unit/tools/modules/shell/bash.test.ts --reporter=verbose
```

```text
37: ✓ tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground execution > respects timeout parameter (TIMEOUT code) 666ms
43: ✓ tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground execution > short foreground tier (channel / cron / role-wake) > falls back to the kill with an explicit message when short-tier handover cannot adopt 253ms
52: ✓ tests/unit/tools/modules/shell/bash.test.ts > bashModule (native) > foreground command with long-lived background child > D2: reaps the whole process group (backgrounded grandchild) on timeout 1750ms
673: Test Files  1 passed (1)
674:      Tests  125 passed | 11 skipped (136)
```

### Results after recovery

rr-focus exited 1 before recovery. Its only failing file passed in full under rr-reap. Across the two invocations, counting each case once by its final result, 1359 passed, 0 unresolved failures and 48 skipped. This is a combined count. The 56-case and mutation runs are separate and excluded from the sum.

② and ③ unchanged status suites, rr-focus. Expected completed delivery to survive broken reporting, actual failures and missing files to remain failed, and a live child to keep the header live until terminal. Observed 255 passed in deliveredTaskReportFailure.test.ts (see assertions at lines 23–55 and 80–91), 14 passed in overviewRunHeader.childTerminal.test.ts (see lines 57–100). Selected raw lines and initial totals:

```text
55792: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > completed task + model_error report settles as completed and keeps the note 227ms
55793: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > completed task + no_output report settles as completed and keeps the note 66ms
56164: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > missing requested files stay failed after a model_error report 95ms
56165: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > missing requested files stay failed after a no_output report 78ms
56599: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > failed first, then the retry completes with a replied report: the latest attempt decides 149ms
111292: ✓ tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts > task header takes the terminal of the background work this turn handed off > ② a cancelled delegation (approval denied) ends the header cancelled with neutral tone, never completed 1ms
111293: ✓ tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts > task header takes the terminal of the background work this turn handed off > ③ a single running delegated task keeps the header live with no child count, then completed switches terminal 2ms
111294: ✓ tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts > task header takes the terminal of the background work this turn handed off > keeps a delegated approval waiting even when the parent turn has ended 2ms
113692: Test Files  1 failed | 96 passed | 1 skipped (98)
113693:      Tests  3 failed | 1356 passed | 48 skipped (1407)
113694:   Start at  23:13:45
113695:   Duration  340.36s (import 42%, tests 36%, transform 21%, setup 1%)
```

### Unrun and pending

Private-input availability probe from the repository root, rr-probe:1, expected AVAILABLE or MISSING, observed below.

```text
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

Pending full fast gate on delivered HEAD, mini focus wrapper, both mini Web trials, queue prompt gate and receipt, and CI including final typecheck. CI proves only explicit job requirements. No UI, renderer or interaction implementation change, so no affected Playwright suite. No whole-repo lint, knip or full suite locally.

## Acceptance self-check

- [x] Shared delegated rule, no new skill alias, adjacent task isolation.
- [x] Bash foreground, background and PTY launch timing at the injected boundary. Abort, stall, failed, offline, unsupported, already installed, unrelated command and shared waiters covered.
- [x] Sticky denial, new message, delivery status and missing-file regressions. Negative controls restored from backups.
- [ ] ① Both original-workbook dogfood runs in Full access, including independent data and slide checks.
- [ ] ② Continuous header sampling and actual approval decisions.
- [ ] ③ Same-task SSE, DB read-back, runtime log, checksums and four screenshot states per run.
- [ ] ④ One-request submit-to-open timing and correct live and terminal status in both trials.
- [ ] Downstream private gate, prompt gate and CI.

## 任务书缺什么、我假设了什么

The cloud overrides govern delivery. No mini inputs or dispatcher here. I used the permitted draft route and kept the Chinese-only wording. The stability lane exception for src/host/services/commandCenter/delegationGuidance.ts is necessary because both delegated entry points receive that shared instruction. Regression scope includes the command center, skill resolution, Bash, denial and report/header suites. No changes to workflow files, permissions, sandbox logic, status projection, deliverable checks or the Excel bridge. Evidence classes are static-contract, hermetic-protocol and fault-injection. Real-runtime is outstanding.

## Collector rework for PR #5554

Receipt `bec787e7-f263-4da6-98dd-74d683bf6387`. Run group `5554`, Linux Node v24.22.3, tested commit `ef7d6d0c73952067cafaebfd614fb89c67412115` on the requested `bcef7573f227929ad41aa4eec9454c055312cfd7` tip. Fetched main remains `8e6f23b708908177c4bf321951ed49ab6f7b8437`. Only the test and this appended evidence differ from the prior submission. Log names below are cloud-local run IDs with original line numbers. Excerpts are retained here.

### Passed · 7445dc36bc2dbe58 [③] hermetic-protocol and fault-injection

`tests/unit/tools/modules/shell/managedPythonEnv.test.ts:88–107` exercises both listed files in one test. `src/host/services/commandCenter/delegationGuidance.ts:131,143` receives the draft `Use python3 and pip install to create a PPT` with the exact user request 「把 sales-rr58.xlsx 做成 10 页 PPT」. The test extracts the quoted interpreter from the real prompt and uses it in a stdin command importing openpyxl and pptx. `src/host/tools/modules/shell/managedPythonEnv.ts:91–119,49–56` handles the command in an isolated data directory. Expected and observed on restoration: `"$NEO_PYTHON"`, pending through the next event loop turn, no refusal after the injected installer writes its fixture, exact managed path injected, one installer call. No model, package download or child process in this case.

## 反向变异

Both expected failures below used the same test and command as the restored pass. The nine other cases were filtered by name. For 5554-rule I deleted the interpreter sentence at delegationGuidance.ts:131. After copying back the backups, for 5554-wait I made waitForManagedPython return null immediately at managedPythonEnv.ts:95. Both files were restored from copies again before 5554-green. The working tree had no production diff.

```text
npx vitest run tests/unit/tools/modules/shell/managedPythonEnv.test.ts -t 'interpreter named by delegated workbook guidance' --reporter verbose
/tmp/5554-rule:4: × tests/unit/tools/modules/shell/managedPythonEnv.test.ts > applyManagedPython (unit) > waits for first install of the interpreter named by delegated workbook guidance 20ms
/tmp/5554-rule:19:AssertionError: expected undefined to be '"$NEO_PYTHON"' // Object.is equality
/tmp/5554-rule:27: ❯ tests/unit/tools/modules/shell/managedPythonEnv.test.ts:91:25
/tmp/5554-rule:39:      Tests  1 failed | 9 skipped (10)
/tmp/5554-wait:4: × tests/unit/tools/modules/shell/managedPythonEnv.test.ts > applyManagedPython (unit) > waits for first install of the interpreter named by delegated workbook guidance 23ms
/tmp/5554-wait:19:AssertionError: expected null to be 'still waiting' // Object.is equality
/tmp/5554-wait:27: ❯ tests/unit/tools/modules/shell/managedPythonEnv.test.ts:99:51
/tmp/5554-wait:39:      Tests  1 failed | 9 skipped (10)
/tmp/5554-green:4: ✓ tests/unit/tools/modules/shell/managedPythonEnv.test.ts > applyManagedPython (unit) > waits for first install of the interpreter named by delegated workbook guidance 16ms
/tmp/5554-green:16:      Tests  1 passed | 9 skipped (10)
```

### Public checks on the restored tree

Initial bootstrap saw HTTP 403 from registry.npmmirror.com and was stopped. The repository registry override recovered with `npm ci --replace-registry-host=always --ignore-scripts --no-audit` and `npm run rebuild-native:system`. The single private input probe used the command recorded above. /tmp/5554-probe:1 returned `MISSING`.

```text
npm run typecheck
npx vitest run tests/unit/tools/modules/shell/managedPythonEnv.test.ts tests/unit/services/commandCenter/delegatedWorkbookDeck.test.ts tests/unit/tools/modules/shell/bash.managedPythonWait.test.ts tests/unit/tools/toolExecutor.goalDenial.test.ts tests/unit/tools/toolExecutor.crossToolDenial.test.ts tests/unit/security/denialRegistry.test.ts tests/unit/task/deliveredTaskReportFailure.test.ts tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts tests/unit/services/skills/delegatedPromptSkillAliasGate.test.ts --reporter verbose
npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts')
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npm run -s check:snapshot-replay-sync
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
/tmp/5554-tests:1164: ✓ tests/unit/tools/toolExecutor.goalDenial.test.ts > same-goal denial at the ToolExecutor ask boundary > keeps managed Python approval sticky after an outside write denial until a new message 258ms
/tmp/5554-tests:10894: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > completed task + model_error report settles as completed and keeps the note 112ms
/tmp/5554-tests:11266: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > missing requested files stay failed after a model_error report 62ms
/tmp/5554-tests:11267: ✓ tests/unit/task/deliveredTaskReportFailure.test.ts > the task result decides the session status when its report turn fails > missing requested files stay failed after a no_output report 59ms
/tmp/5554-tests:11350: ✓ tests/renderer/hooks/overviewRunHeader.childTerminal.test.ts > task header takes the terminal of the background work this turn handed off > ③ a single running delegated task keeps the header live with no child count, then completed switches terminal 1ms
/tmp/5554-tests:11686: ✓ tests/unit/tools/modules/shell/managedPythonEnv.test.ts > applyManagedPython (unit) > waits for first install of the interpreter named by delegated workbook guidance 13ms
/tmp/5554-tests:49502: Test Files  9 passed (9)
/tmp/5554-tests:49503:      Tests  398 passed (398)
/tmp/5554-tests:49505:   Duration  66.83s (transform 44%, tests 35%, import 20%)
/tmp/5554-type:2:> code-agent@0.35.0 typecheck
/tmp/5554-type:3:> node node_modules/typescript7/bin/tsc --noEmit
/tmp/5554-host:1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
/tmp/5554-host:2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
/tmp/5554-host:3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
/tmp/5554-host:4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
/tmp/5554-attention:1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
/tmp/5554-attention:2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
/tmp/5554-attention:3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
/tmp/5554-attention:4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
/tmp/5554-sync:1:[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=8e6f23b708，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
/tmp/5554-path:1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

All seven commands exited 0. ESLint emitted no output (/tmp/5554-lint, zero bytes). Vitest passed 398/398 across nine files with zero skips, including 292 report cases in this run. The receipt path was resolved only. No remaining public failures. No affected Playwright suite for this test-only change.

### Acceptance self-check for the rework

- [x] 7445dc36bc2dbe58 [③] Same hermetic test fails on each independent mutation and passes after restoration. No production edits.
- [x] 23fc338fd66439ca [②] Denial, report, missing file and header tests passed. The original instruction audit still applies.
- [ ] 1e208599d6e5f9f0 [①] and 22dbd61cf2aca6e6 [④] Both mini runs remain unrun (0/2). No live API request, model response, before/after measurement or evidence of the 20-minute target.
- [ ] ② Live header sampling and permission receipts, ③ SSE, database read-back, file checks, install trace and screenshots remain pending on mini.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Mini focus wrapper, queue prompt gate and receipt, and CI remain pending on the delivered HEAD. CI proves only explicit job requirements.
