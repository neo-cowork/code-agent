# N-P3-1229-SESSIONCOMMANDCENTER-TS-3EAD74-SYSTEMIC

Class: design · Deliverable: code · 证据档位：static-contract + hermetic-protocol + fault-injection

## 验收条件对照

- 282d2d6ebcb1f23f [①] runtime | "合并的反馈：FB-4726, FB-6247；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"
- 25cc2deaee76666c [②] measure | "Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"

Run IDs below are local labels. Raw excerpts carry their source log line numbers in this file. Baseline B = fetched origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437. R = B with only new tests (tree committed as acb49caea08796a0965c30cad6d422da07aba423). F = 837e12f4c89671260e60f7abe89a479d7f8824c5, the tested code in this delivery. Linux, Node v24.22.3, Vitest v5.1.2. No CI results inferred.

> 1. Merged feedback FB-4726 and FB-6247: compare each with the current state, state which no longer reproduces, and fix those that remain once, at the shared place. Give one line per item with its status on the unmodified code (FB-6247: red output of the new tests; FB-4726: item 4) and after the change, and name the shared function changed.

**① Partial.** See D, R, G and S below.
- FB-6247 reproduced on B with new tests R (3 failures). F passes all five cases. SessionCommandCenter.launch records startedAt at src/host/services/commandCenter/sessionCommandCenter.ts:618-622. Shared projectSessionCommandTask copies it at src/host/services/commandCenter/sessionCommandTaskProjection.ts:27-29.
- FB-4726 did not reproduce in unit tests on B or F (D and S). No change to executeTaskStatus or shouldReturnTaskStatusUnchangedHint. Web confirmation pending A.

> 2. Expected gain: P3 items on the same screen, tool or code path are fixed in one pass instead of one ticket each. What the user observes: the start time of a background task in the session replay is the moment it began working, whatever happened in its steps — proven by the real runs of items 5 and 6 with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output pasted.

**② Unit measure passed, real measure unrun.** R vs G, same five cases at tests/unit/services/sessionCommandCenter.test.ts:978-1079. From launch at 1798156800000 through settlement at +6000 ms, 3/3 terminal rows drifted +5000 ms before, 0/3 after. Both queue cases passed both times. Total 2/5 → 5/5. Two reports reviewed in one change, one reproduced locally. No real replay samples or ticket-rate estimate.

> 3. Unit tests drive the real `SessionCommandCenter` with `spawn` and agent events, as the existing start-time test does, and read the row from `getBackgroundTaskLedger()`. With the clock advanced before each event, `startedAt` stays at launch time after: a second tool step, a failed call, a declined call (`notRun`), a failure with a registered code (`MUSIC_SERVICE_UNAVAILABLE`), a `gui_takeover` disclosure, and completion, failure and cancellation. In the same cases `updatedAt` still moves as it does today. A queued task has no `startedAt` while waiting, and gets its launch time, not its creation time, once a slot frees. A task cancelled while queued never gets one.

**Passed R → G.** Lines 978-1056 drive spawn, advance one second before each event and read the ledger. At +1/+2/+4/+5/+6 s updatedAt follows progress, disclosure, second step, tool failure and settlement. At +3 s success preserves +2 s. G verifies launch stays at +0 in all three paths. Lines 1058-1079 cover queuing at +1 and release or cancellation at +2. Only release sets startedAt. See numbered raw rows R and G.

> 4. FB-4726 on current code. (a) `npx vitest run tests/unit/services/sessionCommandCenter.test.ts -t "task_status same-request dedupe"` passes with that block unmodified. (b) Run A, second message: branch `executeTaskStatus` -> `shouldReturnTaskStatusUnchangedHint`. Proof from `run-2.sse`: three `task_status` calls with different `turnId`s and their results. The first is the full list, the second and third start with the `TASK_STATUS_UNCHANGED_HINT` text. A full answer is also correct if the task finished or began or stopped waiting for approval between two checks. Such a run does not count as proof.

**4(a) passed, 4(b) unrun.** D on B and S on F include the unchanged test at tests/unit/services/sessionCommandCenter.test.ts:1763-1782 (B:1660-1679). message-1 across turn-1/2/3 gives full, hint, identical hint. message-2 gets full again. See src/host/agent/runtime/toolExecutionEngine.ts:749 and src/host/tools/modules/commandCenter/{sessionCommandCenter.ts:606,taskStatusDedupe.ts:64-76}. No run-2.sse collected.

> 5. Run A, a step fails and the task goes on. Branch: `applyToolCallEnd`, failure path. Proof: `progress.failedToolCalls` of at least 1 in a sample, or the failed row in `toolEvents` of `db-N.json`. Every sample from the first running one to the end has the same `startedAt`, while `updatedAt` changes. It is no earlier than, and within 1000 ms of, the timestamp inside the task id (`session-work-<ms>-...`). The stored `task_json` has the same value, also after `restart`.

**Unrun A.** No model session, failed read trace, time series, database row or restart evidence. G only covers the in-memory failed-call path.

> 6. Run B, a step is declined. Same branch, with `notRun: true` on the step in `progress.lastToolStep`. Leave the card open for at least 20 seconds before declining. Same checks on `startedAt` as item 5, and `startedAt` is at least 20 seconds before `completedAt`.

**Unrun B.** No readOnly session, approval wait, denial reply or persisted timestamps. G checks notRun and cancellation with a synthetic clock.

> 7. Reverse mutation: back up both changed source files, restore the old projection expression, and paste the raw red lines of item 3 under `## 反向变异`. Then set `startedAt` in the failure branch as well and show red again. Restore from the backup copies, not `git checkout -- <file>`, and paste the green run.

**Passed.** M1 and M2 each broke the three running cases. G passed after restoring both backups. See raw lines below.

## Failed controls and passed checks

D · B · `npx vitest run tests/unit/services/sessionCommandCenter.test.ts -t "task_status same-request dedupe"` passed. Skips in filtered runs are outside the selection.

```text
/tmp/base1229
5: Test Files  1 passed (1)
6:      Tests  9 passed | 44 skipped (53)
7:   Start at  19:23:17
```

Initial harness on B before clock correction (discarded comparison, see assumptions).

```text
/tmp/red1229
387:-   "startedAt": 1798156802100,
389:+   "startedAt": 1798156802050,
405:      Tests  4 failed | 1 passed | 53 skipped (58)
```

R · B plus tests · `npx vitest run tests/unit/services/sessionCommandCenter.test.ts -t 'ledger launch time' --reporter=verbose`. Expected stable start. Three failures and two queue passes.

```text
/tmp/before1229
125: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through failed call and task_completed 46ms
132: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through declined call and task_cancelled 6ms
139: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through registered failure and task_error 5ms
146: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=true 3ms
147: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=false 55ms
180:AssertionError: first step: expected 1798156801000 to be 1798156800000 // Object.is equality
202:AssertionError: gui_takeover: expected 1798156802000 to be 1798156800000 // Object.is equality
224:AssertionError: success: expected 1798156802000 to be 1798156800000 // Object.is equality
245:AssertionError: second step: expected 1798156804000 to be 1798156800000 // Object.is equality
265:AssertionError: failed call: expected 1798156805000 to be 1798156800000 // Object.is equality
285:AssertionError: completed: expected 1798156805000 to be 1798156800000 // Object.is equality
304:AssertionError: declined call: expected 1798156805000 to be 1798156800000 // Object.is equality
324:AssertionError: cancelled: expected 1798156805000 to be 1798156800000 // Object.is equality
343:AssertionError: registered failure: expected 1798156805000 to be 1798156800000 // Object.is equality
363:AssertionError: failed: expected 1798156805000 to be 1798156800000 // Object.is equality
382: Test Files  1 failed (1)
383:      Tests  3 failed | 2 passed | 53 skipped (58)
384:   Start at  19:24:10
```

## 反向变异

Same command and input as R. Backed up sessionCommandCenter.ts and sessionCommandTaskProjection.ts with cp to /tmp/center1229 and /tmp/proj1229. Restored both via cp between controls and again before G. git diff --exit-code returned 0.

M1 · F with projection line 28 reverted to `startedAt: task.status === 'running' ? task.updatedAt : undefined,`. Expected red.

```text
/tmp/m11229
125: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through failed call and task_completed 34ms
132: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through declined call and task_cancelled 6ms
139: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through registered failure and task_error 8ms
146: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=true 4ms
147: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=false 55ms
180:AssertionError: first step: expected 1798156801000 to be 1798156800000 // Object.is equality
202:AssertionError: gui_takeover: expected 1798156802000 to be 1798156800000 // Object.is equality
224:AssertionError: success: expected 1798156802000 to be 1798156800000 // Object.is equality
245:AssertionError: second step: expected 1798156804000 to be 1798156800000 // Object.is equality
265:AssertionError: failed call: expected 1798156805000 to be 1798156800000 // Object.is equality
285:AssertionError: completed: expected 1798156805000 to be 1798156800000 // Object.is equality
304:AssertionError: declined call: expected 1798156805000 to be 1798156800000 // Object.is equality
324:AssertionError: cancelled: expected 1798156805000 to be 1798156800000 // Object.is equality
343:AssertionError: registered failure: expected 1798156805000 to be 1798156800000 // Object.is equality
363:AssertionError: failed: expected 1798156805000 to be 1798156800000 // Object.is equality
382: Test Files  1 failed (1)
383:      Tests  3 failed | 2 passed | 53 skipped (58)
384:   Start at  19:24:33
```

M2 · F with `task.startedAt = Date.now()` inserted after failedToolCalls increments in applyToolCallEnd. Expected red.

```text
/tmp/m21229
125: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through failed call and task_completed 32ms
128: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through declined call and task_cancelled 5ms
131: × tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through registered failure and task_error 4ms
134: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=true 2ms
135: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=false 53ms
166:AssertionError: failed call: expected 1798156805000 to be 1798156800000 // Object.is equality
186:AssertionError: completed: expected 1798156805000 to be 1798156800000 // Object.is equality
205:AssertionError: declined call: expected 1798156805000 to be 1798156800000 // Object.is equality
225:AssertionError: cancelled: expected 1798156805000 to be 1798156800000 // Object.is equality
244:AssertionError: registered failure: expected 1798156805000 to be 1798156800000 // Object.is equality
264:AssertionError: failed: expected 1798156805000 to be 1798156800000 // Object.is equality
283: Test Files  1 failed (1)
284:      Tests  3 failed | 2 passed | 53 skipped (58)
285:   Start at  19:24:45
```

G · Restored F. Expected green.

```text
/tmp/green1229
125: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through failed call and task_completed 100ms
126: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through declined call and task_cancelled 9ms
127: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > keeps launch through registered failure and task_error 4ms
128: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=true 3ms
129: ✓ tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > excludes queue time with cancelBeforeLaunch=false 74ms
157: Test Files  1 passed (1)
158:      Tests  5 passed | 53 skipped (58)
159:   Start at  19:24:55
```

## Public checks

F · Expected exit 0 for each public check. Shell status lines follow command output.

T · `npm run typecheck`

```text
/tmp/types1229
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:types exit=0
```

L · `npx eslint src/host/services/commandCenter/sessionCommandCenter.ts src/host/services/commandCenter/sessionCommandTaskProjection.ts tests/unit/services/sessionCommandCenter.test.ts`

```text
/tmp/lint1229
1:lint exit=0
```

H · `node scripts/host-chinese-error-ratchet.mjs`

```text
/tmp/chinese1229
1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
5:chinese exit=0
```

J · `node scripts/attention-budget-ratchet.mjs`

```text
/tmp/attention1229
1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
5:attention exit=0
```

P · `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` (path only)

```text
/tmp/receipt1229
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

Q · B · one availability probe from repo root, determines whether gates:fast can run.

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
```

```text
/tmp/probe1229
1:MISSING
```

S · F · `npx vitest run tests/unit/services/commandCenter tests/unit/services/sessionCommandCenter.test.ts`

```text
/tmp/suite1229
5: Test Files  27 passed (27)
6:      Tests  326 passed (326)
7:   Start at  19:25:46
8:   Duration  84.32s (import 55%, tests 30%, transform 14%)
14:suite exit=0
```

## 真实运行

NOT_RUN A / B on F. Availability check from repo root (`test -f` on the specified mini files, displaying basenames) returned

```text
missing neo-realrun.mjs
missing mq-focus.py
missing REALRUN-RECIPE.md
missing realrun-dev-model
```

No model ID, commands executed against a model, sessions, routing, approval decisions, transcript or DB samples available. Downstream mini must run the specified English isolated recipe without auto-approval, sample listTasks each second, inspect terminal task_json and restart. A requires the missing comparison file and three sequential status calls while unchanged. B requires readOnly and a denial after ≥20 seconds. UI naming defects: unassessed, no visible run output.

## Acceptance self-check

- [x] ① Compared both reports at the unit boundary. Kept existing assertions and status block unchanged. No test-only exports.
- [x] ② Measured R/G over identical cases. No claims about real elapsed time or user-visible replay.
- [x] Public host checks and both negative controls. No renderer, UI interaction or geometry changes, so Playwright is inapplicable.
- [ ] 1 web confirmation, 2 real gain, 4(b), 5, 6 and UI naming audit pending on mini.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Run the full gate on the delivered HEAD downstream. mq-focus.py also pending. No CI job credited for these checks.

## 任务书缺什么、我假设了什么

Both reports concern the session command center. This justifies the host service edit outside the stable lane. Regression scope includes task admission, queue release, tool results, GUI disclosure, terminal projection and task_status dedupe. The ledger merge rule, historical data, restart markers, replay UI and hints are unchanged. One counted assignment added in the center. The pre-launch spawn projection at sessionCommandCenter.ts:321-323 still precedes immediate launch. The ledger can supply its running fallback there (backgroundTaskLedger.ts:79). The launch projection then supplies the explicit timestamp. No change to admission order.

The default npm install script hit `getaddrinfo EAI_AGAIN api.nuget.org` in onnxruntime-node. Used the repo cloud setup with `npm ci --ignore-scripts --replace-registry-host=always` at root and under vercel-api, then `npm run rebuild-native:system` (Node-API smoke passed). The initial test harness used fake timers and waitFor moved the clock during settlement. Removed timer mocking in the new block and retained explicit vi.setSystemTime steps. The comparable runs use the corrected clock. The missing mini wrapper was replaced locally by direct Vitest over the same paths for public coverage only. No private fixtures fetched or invented. Queue owns prompt gate execution and receipt creation.

## Rework e0afe2a9-70f9-44fd-8dad-5925c9225f89

PR #5550 continued from 33175a261d009a23e3eb584178f1ffe314e1ab0c. Fetched main remains B above. Build W = 759fe9070942cc3607ee8b4f803c7c1779ba9ec8, Linux Node v24.22.3, Vitest 5.1.2. Only the test changed in W. Run IDs below use the file names in /tmp/r5550 with original line numbers. This appendix supplements the verbatim criteria above.

### 反向变异 — failed controls for ① / ②, items 1, 2, 3 and 7

For P, C and G ran `npx vitest run tests/unit/services/sessionCommandCenter.test.ts -t "ledger launch time"`. Backed up both source files with cp before P, restored both from those copies between mutations and after C. Verified git diff --exit-code on both before G.

Input at tests/unit/services/sessionCommandCenter.test.ts:1058-1102 uses spawn to occupy a slot, queue a second report at +1 s and release at +2 s. A Read starts at +3 s and fails at +4 s. Another step starts at +5 s and the task completes at +6 s. The center snapshot and ledger must both retain +2 s while updatedAt reaches +4, +5 and +6 s. No external files or model needed.

P = W with src/host/services/commandCenter/sessionCommandTaskProjection.ts:28 reverted to `startedAt: task.status === 'running' ? task.updatedAt : undefined`. Expected the projection assertion to fail. Observed +2000 ms drift after failure.

~~~text
/tmp/r5550/P
304: FAIL  tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > projects the queued task launch through failure, continued work and completion
305:AssertionError: projectSessionCommandTask: expected { …(24) } to match object { createdAt: 1798156801000, …(2) }
306:(36 matching properties omitted from actual)
308:- Expected
309:+ Received
311:  {
312:    "createdAt": 1798156801000,
313:-   "startedAt": 1798156802000,
314:+   "startedAt": 1798156804000,
315:    "updatedAt": 1798156804000,
316:  }
330: Test Files  1 failed (1)
331:      Tests  4 failed | 2 passed | 53 skipped (59)
~~~

C = W with `task.startedAt = task.updatedAt` inserted after src/host/services/commandCenter/sessionCommandCenter.ts:885 in applyToolCallEnd. Expected the center assertion to fail. Observed +2000 ms drift after failure.

~~~text
/tmp/r5550/C
216: FAIL  tests/unit/services/sessionCommandCenter.test.ts > SessionCommandCenter > ledger launch time > projects the queued task launch through failure, continued work and completion
217:AssertionError: SessionCommandCenter: expected { …(21) } to match object { createdAt: 1798156801000, …(2) }
218:(27 matching properties omitted from actual)
220:- Expected
221:+ Received
223:  {
224:    "createdAt": 1798156801000,
225:-   "startedAt": 1798156802000,
226:+   "startedAt": 1798156804000,
227:    "updatedAt": 1798156804000,
228:  }
242: Test Files  1 failed (1)
243:      Tests  4 failed | 2 passed | 53 skipped (59)
~~~

### Initial public suite failure

U0 ran the U command below without the §8 cloud settings. Bash returned ok=false for the DOCX and PPTX fixture generators at terminalResultProjection.artifacts.test.ts:58,76. U repeats all cases with `CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false` per AGENTS.md §8. No code or assertions changed.

~~~text
/tmp/r5550/U0
63: FAIL  tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .docx written by a Bash step on backgroundTaskResult.artifacts
64:AssertionError: expected false to be true // Object.is equality
82: FAIL  tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .pptx written by a Bash step on backgroundTaskResult.artifacts
83:AssertionError: expected false to be true // Object.is equality
102: Test Files  1 failed | 26 passed (27)
103:      Tests  2 failed | 325 passed (327)
111:exit=1
~~~

### Passed on restored W

- 282d2d6ebcb1f23f [①] FB-6247 reproduced on B (R above). W retains the shared launch and projectSessionCommandTask fix. G passes all six, including the new continued-work case.
- 25cc2deaee76666c [②] Same queued failure checkpoint (+2 to +4 s), one task per build. Incorrect ledger starts P 1/1 → G 0/1. Incorrect center starts C 1/1 → G 0/1. Each control passed 2/6 vs restored 6/6 over the same selection. This measures regression coverage only.

~~~text
/tmp/r5550/G
5: Test Files  1 passed (1)
6:      Tests  6 passed | 53 skipped (59)
~~~

- 282d2d6ebcb1f23f [①] FB-4726, item 4(a). Same full/hint/hint and fresh-message expectations as B, unchanged dedupe block. D passed on W. No dedupe edit.
- D ran `npx vitest run tests/unit/services/sessionCommandCenter.test.ts -t "task_status same-request dedupe"`. U ran `npx vitest run tests/unit/services/commandCenter tests/unit/services/sessionCommandCenter.test.ts`. Expected all selected tests to pass. Filtered tests in D and G ran in U.

~~~text
/tmp/r5550/D
5: Test Files  1 passed (1)
6:      Tests  9 passed | 50 skipped (59)
10:exit=0
~~~
~~~text
/tmp/r5550/U
5: Test Files  27 passed (27)
6:      Tests  327 passed (327)
14:exit=0
~~~

Expected exit 0 for T (npm run typecheck), L (npx eslint on the two source files and test above), H (node scripts/host-chinese-error-ratchet.mjs), J (node scripts/attention-budget-ratchet.mjs), R (npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path).

~~~text
/tmp/r5550/T
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:exit=0
~~~
~~~text
/tmp/r5550/L
1:exit=0
~~~
~~~text
/tmp/r5550/H
1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
5:exit=0
~~~
~~~text
/tmp/r5550/J
1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
5:exit=0
~~~
~~~text
/tmp/r5550/R
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
2:exit=0
~~~

### Unrun on W and delivery self-check

Probe Q ran once from the repository root. Expected AVAILABLE or MISSING from `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`.

~~~text
/tmp/r5550/Q
1:MISSING
~~~

- [x] Items 3, 4(a), 7 and public checks. No UI or interaction change requiring Playwright. Default npm ci hit EAI_AGAIN for api.nuget.org again. Repository cloud bootstrap with scripts disabled and native rebuild passed.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Full gate and mq-focus.py pending on delivered HEAD. Queue owns prompt evaluation and receipt.
- [ ] Items 1 and 2 runtime proof, 4(b), 5 and 6 pending on mini. No A/B sessions or model, SSE, approvals, DB/restart samples or UI naming inspection in this rework. No runtime denominator or CI credit.
