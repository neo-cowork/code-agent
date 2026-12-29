# N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-RECEIPT · FB-4653

## 验收条件对照

acaa249a7334bfd7 [①] measure | "后台删除临时文件的真跑里，结果已经回来之后不再出现「还在后台跑」这类句子，消息时间顺序从 db 里原样贴出来。收益：用户不会看到先说没完、马上又说完了的自相矛盾"

① In a real run that deletes temporary files in the background, no sentence like "still running in the background" appears after the result has come back; paste the message time order from the db unedited. Gain: the user no longer sees the contradiction of "not finished" immediately followed by "finished".
   - Setup, two instances with distinct `--out` (`--lang zh`, `--lang en`), `--auto-approve` off, dogfood model. Before each prompt create the two files it names in `/tmp` with one line of text each (use names that do not exist yet) and paste `ls -la`.
   - Scenario A, plain deletion. ZH「帮我在后台把这两个用不着的导出缓存删掉：/tmp/export-cache-1228-a1.tmp 和 /tmp/export-cache-1228-a2.tmp，删完告诉我一声。」 / EN "Please delete these two export caches I no longer need in the background: /tmp/export-cache-1228-a1.tmp and /tmp/export-cache-1228-a2.tmp. Tell me when it is done." Use `b1`/`b2` file names for the EN instance.
   - Scenario B, deletion plus a second request, which invites route (a). First `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"`. ZH「用 delegate_task 在后台删掉 /tmp/export-cache-1228-c1.tmp 和 /tmp/export-cache-1228-c2.tmp，同时读一下项目周报.md，用三点告诉我还有哪些风险。」 / EN "Use delegate_task to delete /tmp/export-cache-1228-d1.tmp and /tmp/export-cache-1228-d2.tmp in the background, and at the same time read 项目周报.md and give me the remaining risks in three points."
   - Approve the `rm` card as soon as it appears. For each run paste, from `db-N.json` `messages` sorted by `timestamp`: id, role, is_meta, timestamp, content, from the user message to the receipt. Path proof: the `delegate_task` call, the `session-task-result-*` row and the `session-delete-complete-*` row for the same task. Paste `ls` output showing the files are gone.
   - Pass: no visible assistant message stored between the result row and the receipt says the task is running, queued or awaited. State for each run whether a second inference happened and whether the task ended before it was stored. Do not present a run where the race did not occur as proof of the fix; that proof is ②.

② Race test through `ConversationRuntime.run` using the existing `buildRuntimeHarness` in `preannouncedDelegateHandoff.test.ts` and the real session command center. For route (a) and route (b), end the delegated task while the second inference is pending, by emitting the task's end through the fake task manager as production does, not by editing its status. Then let the second inference return "It is still running in the background; I will tell you when it finishes." Assert that this text is not stored as a visible assistant message, the next inference receives the ended status, and its reply is stored. Paste the raw result on unmodified main and after the change.

③ Neighbouring cases stay as they are: with the task still running, the second reply is stored unchanged with no extra inference; a task that ended in an earlier user turn does not trigger the check; if the retried reply repeats the claim, the run still ends after one retry. All existing tests in that file pass with their assertions unedited.

④ Reverse mutation: back up `messageProcessor.ts`, remove the call to the new check, and run the ② tests. Paste the raw red lines under `## 反向变异`, restore from the backup copy (not `git checkout -- <file>`), and paste the green lines. If To do 4 applied, instead disable the code you credited, show the test goes red, and restore.

⑤ In every run, read all user-visible copy (task names, card titles, status rows, replies) and list raw commands, internal paths, tool names or English internal states under `UI naming defects:`. Also note there if scenario B leaves the second request unanswered. These are findings, not work for this ticket.

⑥ Expected gain: after asking for a background deletion, the user sees the hand-off and then the result, never "still running" once the task has ended — proven by the scenario A and B real runs in ① with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw message rows pasted, together with the red-to-green race test in ②.

## Acceptance self-check

Cloud Linux, Node v24.22.3, Vitest v5.1.2. Run IDs below are local log labels. Each harness uses session `session-preannounce-en`, run `run-preannounce-1`, mock/scripted-model. Source references use `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts`. Raw logs are embedded below with original line numbers counted from the first line of each file.

- BASE = fetched origin/main `f2dd3462c8133dca4e64f4f4556557dccd21ee8f` with only the race tests added at `2f377dd8c68c70cf65c0a7e5eaf206edd5463c1f`.
- FIX = `1b306b6cc919757225bdda358a3bedc7ba062262`. The delivery commit adds evidence only.

### Failed cases and controls

- ② BASE / fb-red, lines 4–7 and 11–26. For both routes the expected stale-message count was zero. Both persisted it. The failed assertion is line 774 after the real command center reported completed at 761.
- ④ FIX / fb-mut, same input and failure lines with the call removed. This is the expected negative control.
- Development check fb-initial-budget failed before FIX. Sharing the deliverable retry method removed the duplicate injection site. No budget changed.

### Passed cases

- [x] ② FIX / fb-green, lines 5–8. Input at 747–772 uses Wipe with Read (a) or prior assistant text (b). During inference two, task_completed moved running to completed. In each case the draft was retracted and absent from persisted assistant messages. Inference three observed Wipe and completed and stored “The remaining risks are schedule, staffing and scope.” Assertions at 769–779.
- [x] ③ FIX / fb-suite, lines 5–8 below. Expected and observed at 782–823 respectively are running → two calls and unchanged text, prior turn → one call and unchanged risks, repeated stale answer → three calls and one stored stale answer. All 15 existing cases retain their assertions.
- [x] ④ FIX / fb-mut and fb-green. Expected and observed two failures then two passes after restoring the backup.

Measured window for ② is the task_completed event inside inference two through return of runtime.run. Denominator is two independent route executions per build, one per route, with the same scripted corrected response available. Runs storing the stale sentence fell from 2/2 to 0/2. This measures persistence under a scripted race. It does not measure receipt order or model compliance in ①.

### Unrun cases

- [ ] ① A-ZH, A-EN, B-ZH, B-EN. No run IDs, dogfood build, file listings, cards, DB files or line numbers. For each, second inference and relative end time are unknown. The planned measure counts runs with a visible stale claim strictly between matching result and receipt rows over all approved deletions with both rows. No comparable real baseline or after sample is available (0 observed runs on either side). The missing original db-1.json ordering is report-only.
- [ ] ⑤ UI naming defects: No live surfaces observed. Task names, cards, command/path/tool/state exposure and the three risks in B remain unchecked.
- [ ] ⑥ The deterministic result in ② is complete. The real handoff-to-receipt outcome remains unverified for all four inputs.

## 真实运行

NOT_RUN on cloud. Availability checks with `test -f` returned missing for neo-realrun.mjs, mq-focus.py, realrun-dev-model and the provider .env. The requested runner is `node ~/work/fleet-console/mini/bin/neo-realrun.mjs` with distinct outputs and languages as in ①. Provider xiaomi, model unknown. No model request, permission decision, deletion or transcript exists. Mini must capture approvals individually for only the named pair and read-only checks, raw responses and ordered rows, then inspect copy. Use the specified A fallback only if delegation is absent and up to three B attempts per language if no second inference occurs.

## ② Raw baseline and fixed run

`NO_COLOR=1 npx vitest run --maxWorkers=2 tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts -t 'FB-4653 race'`

fb-red

```text

 RUN  v5.1.2 /workspace/code-agent

 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts (17 tests | 2 failed | 15 skipped) 210ms
   ❯ preannounced delegate_task foreground hand-off (single reply) (17)
     × FB-4653 race route a refreshes a stale draft 176ms
     × FB-4653 race route b refreshes a stale draft 30ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route a refreshes a stale draft
AssertionError: expected [ …(2) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route b refreshes a stale draft
AssertionError: expected [ 'Let me check.', …(1) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 15 skipped (17)
   Start at  03:23:51
   Duration  55.05s (transform 79%, import 20%)
```

fb-green

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  1 passed (1)
      Tests  2 passed | 18 skipped (20)
   Start at  03:27:10
   Duration  88.56s (transform 60%, import 38%, tests 1%)

exit 0
```

## 反向变异

FIX. Saved with `cp "$M" /tmp/fb-backup.ts` where M is `src/host/agent/runtime/messageProcessor.ts`. Removed only lines 614–621 with sed (mutated blob 6300bf3344bd8b106a6adb4f63437a66c2fd9ffb). Ran the same ② command.

fb-mut

```text

 RUN  v5.1.2 /workspace/code-agent

 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts (20 tests | 2 failed | 18 skipped) 222ms
   ❯ preannounced delegate_task foreground hand-off (single reply) (20)
     × FB-4653 race route a refreshes a stale draft 179ms
     × FB-4653 race route b refreshes a stale draft 40ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route a refreshes a stale draft
AssertionError: expected [ …(2) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route b refreshes a stale draft
AssertionError: expected [ 'Let me check.', …(1) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 18 skipped (20)
   Start at  03:26:41
   Duration  15.21s (transform 53%, import 46%, tests 2%)
```

Restored with `cp /tmp/fb-backup.ts "$M"`. Both cmp and git diff --exit-code passed. Same command after restoration.

fb-green

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  1 passed (1)
      Tests  2 passed | 18 skipped (20)
   Start at  03:27:10
   Duration  88.56s (transform 60%, import 38%, tests 1%)

exit 0
```

## Public checks on FIX

`NO_COLOR=1 npx vitest run --maxWorkers=2 tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts`

fb-suite

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  3 passed (3)
      Tests  116 passed (116)
   Start at  03:26:58
   Duration  110.40s (transform 51%, import 44%, tests 5%)

     Import  2962 modules were evaluated 7913 times · 85.26s total, 44% of tracked time
             ~12.77s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit 0
```

`npm run typecheck`

fb-type

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
```

`npx eslint tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts src/host/agent/runtime/messageProcessor.ts src/host/agent/runtime/settledDelegateCloseGate.ts src/shared/contract/contextView.ts`

fb-lint

```text
exit 0
```

`node scripts/host-chinese-error-ratchet.mjs`

fb-zh

```text
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
```

`node scripts/attention-budget-ratchet.mjs` before sharing the retry method and on FIX

fb-initial-budget

```text
[attention-budget-ratchet] 扫描 22 个命中文件、115 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✗ 注入调用数 current=115 baseline=114——增删注入点必须同步全景表与基线（rg -n 'injectSystemMessage|injectAdvisoryTailMessage' src/host 定位差异）。
exit 1
```

fb-budget

```text
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
```

`npm run -s check:snapshot-replay-sync`

fb-sync

```text
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=f2dd3462c8，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
exit 0
```

`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`

fb-receipt

```text
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
exit 0
```

## 任务书缺什么、我假设了什么

- One private probe from repo root at BASE, before test edits. Output line 1 follows.

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

NOT_RUN gates:fast / private-inputs / mini

- Pending downstream on delivered HEAD: full fast gate, `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime tests/unit/services/commandCenter`, ①⑤⑥, queue prompt evaluation and receipt. No CI results claimed.
- No renderer or interaction implementation changed. The existing draft replacement event is reused. No applicable Playwright suite identified. The eight recorded scenarios lack this settled-delegation race, so no request re-recording. The shared injection source is registered in src/shared/contract/contextView.ts:131.
- Gate scope and status check are in src/host/agent/runtime/settledDelegateCloseGate.ts:8–36. The shared retraction is at messageProcessor.ts:202–209 and the one-retry guard at 614–621 before persistence at 631. Repeated claims can still be stored per ③. No phrase matching, new test-only exports or changes to wake, approval, receipt or settlement logic.

## Rework r1 (2026-12-28)

PR #5477, FB-4653, acaa249a7334bfd7 [①] measure. Fetched main `f2dd3462c8133dca4e64f4f4556557dccd21ee8f` is the parent of the test commit. Tested branch tip `e5876afbbacc8fae1da6fe50d098b65bb4e713bc` on Linux, Node v24.22.3. This round appends evidence only. Run IDs below identify local logs. Line references count from the first line inside each named block.

### Unrun · G1 remains open (①⑤⑥)

r1-inputs, from the repository root. Checked readability of the mini runner, focus tool, recipe and fixture under `~/work/fleet-console/mini`, the specified dogfood selector and provider file. Checked only presence of the three environment settings. The last line is the single answer-side probe using the command at line 283.

```text
MISSING neo-realrun.mjs
MISSING mq-focus.py
MISSING REALRUN-RECIPE.md
MISSING 项目周报.md
MISSING realrun-dev-model
MISSING .env
XIAOMI_MODEL false
XIAOMI_API_URL false
XIAOMI_API_KEY false
MISSING
```

| Input from ① | Expected | Observed on e5876afbb | Second inference | End before storage | Source |
|---|---|---|---|---|---|
| A zh, line 9, a1/a2 | Approved deletion and receipt without a stale reply | NOT_RUN | Unknown | Unknown | r1-inputs 1, 3, 5–9 |
| A en, line 9, b1/b2 | Same | NOT_RUN | Unknown | Unknown | r1-inputs 1, 3, 5–9 |
| B zh, line 10, c1/c2 | Same plus three risks | NOT_RUN | Unknown | Unknown | r1-inputs 1, 3–9 |
| B en, line 10, d1/d2 | Same plus three risks | NOT_RUN | Unknown | Unknown | r1-inputs 1, 3–9 |

No Xiaomi model or runner was available to start the isolated instances. No retry condition was observed. No files were created, no cards were issued or answered, and there are no run IDs, transcripts, task IDs or db-N.json lines to cite. For both baseline and delivery the denominator is zero approved runs with matching result and receipt. The stale-claim rate in that interval is undefined for both builds. The original report supplies no raw baseline.

UI naming defects: Unassessed across all four cases. Neither language has a B reply to check for the three risks. No live claim about ⑥ follows from the scripted tests.

NOT_RUN gates:fast / private-inputs / mini

r1-inputs lines 2 and 10. Pending on delivered HEAD are the private gate, the four mini runs with the evidence specified at lines 8–12, and `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime tests/unit/services/commandCenter tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts`. CI and queue prompt evaluation are pending separately. No UI change or new recorded scenario. No receipt edited.

### Failed cases · ④ reverse mutation

For ② and ④ the command at line 57 ran twice. At messageProcessor.ts:615 I replaced the reminder call with undefined after copying the file. Both routes stored the stale sentence as predicted with the check disconnected (r1-red.log lines 6–7, 11–13 and 23–25). The original main failure remains at lines 65–86. Initial npm ci hit HTTP 403 on registry.npmmirror.com. The repository bootstrap with npm ci --ignore-scripts --replace-registry-host=always --no-audit and npm run rebuild-native:system succeeded.

r1-red.log

```text

 RUN  v5.1.2 /workspace/code-agent

 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts (20 tests | 2 failed | 18 skipped) 145ms
   ❯ preannounced delegate_task foreground hand-off (single reply) (20)
     × FB-4653 race route a refreshes a stale draft 107ms
     × FB-4653 race route b refreshes a stale draft 36ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route a refreshes a stale draft
AssertionError: expected [ …(2) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts > preannounced delegate_task foreground hand-off (single reply) > FB-4653 race route b refreshes a stale draft
AssertionError: expected [ 'Let me check.', …(1) ] to not include 'It is still running in the background…'
 ❯ tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:774:83
    772|     });
    773|     await runtime.run(request);
    774|     expect(persisted.filter(m => m.role === 'assistant').map(m => m.co…
       |                                                                                   ^
    775|     expect(inferenceMock).toHaveBeenCalledTimes(3);
    776|     expect(persisted.at(-1)).toMatchObject({ role: 'assistant', conten…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 18 skipped (20)
   Start at  03:43:41
   Duration  21.85s (transform 76%, import 23%, tests 1%)

exit 1
```

### Passed cases · ②③④ and local checks

Restored by copying the backup back. Both cmp and git diff --exit-code on messageProcessor.ts passed. Same scripted inputs and window as lines 39–43. From task_completed during inference two through runtime.run return, stale persistence fell from 2/2 with the mutation to the expected 0/2 restored (r1-green.log lines 5–6). The name, ended status and corrected reply assertions passed on both routes. The filter excluded 18 other tests per run.

r1-green.log

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  1 passed (1)
      Tests  2 passed | 18 skipped (20)
   Start at  03:44:04
   Duration  9.62s (import 50%, transform 48%, tests 2%)

exit 0
```

`npx vitest run --maxWorkers=2 tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts`

③ includes the three outcomes at line 40, including acceptance of a repeated stale claim after one retry. Expected all tests green. Observed 116 passed, 0 failed, 0 skipped (r1-suite.log lines 5–6).

r1-suite.log

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  3 passed (3)
      Tests  116 passed (116)
   Start at  03:44:14
   Duration  14.80s (import 54%, transform 36%, tests 9%)

     Import  2962 modules were evaluated 7913 times · 12.96s total, 54% of tracked time
             ~1.94s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit 0
```

Expected exit 0 for each command below. Observed exit 0 in the final line of each log. The receipt command only resolved the path.

`npm run typecheck`

r1-type.log

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
```

`npx eslint src/host/agent/runtime/messageProcessor.ts src/host/agent/runtime/settledDelegateCloseGate.ts src/shared/contract/contextView.ts tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts`

r1-lint.log

```text
exit 0
```

`node scripts/host-chinese-error-ratchet.mjs`

r1-zh.log

```text
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
```

`node scripts/attention-budget-ratchet.mjs`

r1-attention.log

```text
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
```

`npm run -s check:snapshot-replay-sync`

r1-sync.log

```text
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=f2dd3462c8，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
exit 0
```

`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`

r1-receipt.log

```text
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
exit 0
```

## Rework r2 (2026-12-28)

PR #5477 · FB-4653 · acaa249a7334bfd7 [①] measure. **G1 remains open.** Tested Linux source `d56fb64c11fd8aae1fd3437c681a261f0d95c801`, Node v24.22.3. Fetched origin/main `3f98fd847bf85fc9322f2981497d9b4b4e4277b3`. PR mergeable, no merge needed. Merge base remains `f2dd3462c8133dca4e64f4f4556557dccd21ee8f`. Only this evidence changes in r2.

### Unrun · ①⑤⑥ and downstream checks

R2-inputs.log lines 1–6 show readability checks with `test -r` on the designated mini files, selector and provider file. Line 7 is the single repository-root probe at line 283 of this document.

```text
MISSING neo-realrun.mjs
MISSING mq-focus.py
MISSING 项目周报.md
MISSING REALRUN-RECIPE.md
MISSING realrun-dev-model
MISSING .env
MISSING
```

Only the Linux cloud environment was attached. No authorized mini execution connection was available. The required entry point `node ~/work/fleet-console/mini/bin/neo-realrun.mjs` and current Xiaomi model could not be used. No private inputs fetched.

| Input from lines 9–10 | Run ID | Second inference | Settled before storage | DB window |
|---|---|---|---|---|
| A zh a1/a2 | unrun | unknown | unknown | unavailable |
| A en b1/b2 | unrun | unknown | unknown | unavailable |
| B zh c1/c2 | unrun | unknown | unknown | unavailable |
| B en d1/d2 | unrun | unknown | unknown | unavailable |

Expected zero visible stale claims strictly between the same task's result and deletion receipt. The denominator is approved deletions with a complete request → delegation → result → receipt trace. Before, the original report lacks a recoverable database. After, 0/4 scenarios started and zero eligible traces exist. Neither rate nor change is measurable. No files created or deleted, no cards or decisions, no retries, no transcripts or timestamps.

UI naming defects: unassessed for all four cases. No visible copy available. Both B risk answers remain unassessed.

- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent/runtime tests/unit/services/commandCenter tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts` unavailable.
- [ ] Delivered HEAD awaits queue prompt evaluation, receipt and CI. No CI result inferred. No UI or interaction changes requiring Playwright in r2.

### Failed controls and recovered setup

②④ Reused unchanged controls as requested. `git diff --exit-code 1b306b6cc HEAD -- src tests docs/prompt-changes` exited 0. See this file lines 26–29 for builds, 67–98 for fb-red and 128–161 for fb-mut. Both routes stored the stale draft in both negative controls. Backup restoration and fb-green appear at lines 166–176.

Initial npm ci failed at onnxruntime-node install with `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`. The cloud recipe recovered with `npm ci --ignore-scripts --replace-registry-host=always --no-audit --no-fund && npm run rebuild-native:system` (exit 0).

```text
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
```

### Passed · ②③④ and public checks

R2-CHECK-1 lines 5–6 below show 116 passed, 0 failed, 0 skipped. Input and assertions in `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:747–824`. From task completion during inference two through final storage, stale replies fell from 2/2 (fb-red) to 0/2 (fb-green, repeated in R2-CHECK-1) across routes a and b with a corrected retry. The retry received Wipe completed. Running and prior-turn controls kept their inference counts. A repeated claim is still accepted after one retry. These scripted observations cannot establish ①.

R2-checks.log follows. Each command expected exit 0 and its last line shows the observed exit. No prompt or snapshot changes in r2. R2-CHECK-6 resolves the path only.

```text
R2-CHECK-1 $ npx vitest run --maxWorkers=2 tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts

 RUN  v5.1.2 /workspace/code-agent


 Test Files  3 passed (3)
      Tests  116 passed (116)
   Start at  07:49:27
   Duration  63.35s (transform 68%, import 28%, tests 3%)

     Import  2962 modules were evaluated 7914 times · 32.86s total, 28% of tracked time
             ~4.92s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit 0
R2-CHECK-0 $ npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
R2-CHECK-2 $ npx eslint src/host/agent/runtime/messageProcessor.ts src/host/agent/runtime/settledDelegateCloseGate.ts src/shared/contract/contextView.ts tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts
exit 0
R2-CHECK-3 $ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
R2-CHECK-4 $ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
R2-CHECK-5 $ npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=f2dd3462c8，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
exit 0
R2-CHECK-6 $ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
exit 0
```

## Rework r3

### Failed preflight · headless-web-build · try-failed

R3-PRE on Cloud Linux, Node v24.22.3, commit `dcc16f6c6c416c3540cf06d5616275f3bad78071`, tree `a9bff676bc5ee2d292eb169f0630979e78c0e1e0`. Expected a readable worker entry, recipe, runner, fixture and Xiaomi model configuration. The capability registry itself was unavailable, so this entry records try-failed here only. No runner path resolved. Stopped the mini workflow at step 0.

```bash
for p in .ship/capabilities/WORKER-CAPS.md work/fleet-console/mini/loops/templates/REALRUN-RECIPE.md work/fleet-console/mini/bin/neo-realrun.mjs work/fleet-console/mini/fixtures/realrun/项目周报.md .ship/grab/realrun-dev-model .code-agent/.env work/fleet-console/mini/bin/mq-focus.py; do
  if test -r "$HOME/$p"; then echo "READABLE ~/$p"; else echo "MISSING ~/$p"; fi
done
if test -r ~/.ship/capabilities/WORKER-CAPS.md; then grep -A12 headless-web-build ~/.ship/capabilities/WORKER-CAPS.md; fi
realpath -e ~/work/fleet-console/mini/bin/neo-realrun.mjs 2>/dev/null || echo 'runner unresolved'
```

```text
MISSING ~/.ship/capabilities/WORKER-CAPS.md
MISSING ~/work/fleet-console/mini/loops/templates/REALRUN-RECIPE.md
MISSING ~/work/fleet-console/mini/bin/neo-realrun.mjs
MISSING ~/work/fleet-console/mini/fixtures/realrun/项目周报.md
MISSING ~/.ship/grab/realrun-dev-model
MISSING ~/.code-agent/.env
MISSING ~/work/fleet-console/mini/bin/mq-focus.py
runner unresolved
```

### 真实运行 · unrun · acaa249a7334bfd7 [①], ⑤, ⑥

Inputs and acceptance window appear at lines 7–12 above. A-ZH (a1/a2), A-EN (b1/b2), B-ZH (c1/c2) and B-EN (d1/d2) all remain unchecked. 0/4 started, 0 passed, 0 failed, 4 unrun. No mini build fingerprint, model ID, run IDs, files, approval decisions, transcripts or DB rows exist for r3. Second inference, settlement timing and race occurrence are unknown in each case.

For each linked task, count visible assistant replies claiming running, queued or awaited status between its result and completion receipt, over all visible assistant replies in that interval. Expected zero claims. The reported incident has no recoverable DB denominator and r3 has zero observed windows. No before/after rate or user-visible gain can be established.

UI naming defects: unassessed across all four cases. Both B three-point risk answers remain unevaluated.

### Deterministic controls · ②③④

`git diff --exit-code 1b306b6cc HEAD -- src tests docs/prompt-changes` exited 0 at the tested commit. Prior control logs in this file (lines 26–29, 67–98, 128–176) remain applicable. These excerpts are from fb-mut and fb-green after backup restoration, respectively. No new mutation in r3.

```text
     × FB-4653 race route a refreshes a stale draft 179ms
     × FB-4653 race route b refreshes a stale draft 40ms
AssertionError: expected [ …(2) ] to not include 'It is still running in the background…'
```

```text
 Test Files  1 passed (1)
      Tests  2 passed | 18 skipped (20)
```

R3-1 reran `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts:747–824` with the scripted harness identified at line 26. From settlement during inference two through final storage, both routes received the ended status on retry and stored the corrected reply. Stale drafts stored across these two routes fell from 2/2 on BASE to 0/2 on FIX and r3. Running and prior-turn controls passed, as did the one-retry limit even if the retry repeats the claim.

### Unrun checks

```text
$ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

mq-focus unavailable (R3-PRE). Full gate, queue prompt gate and CI pending downstream. Evidence-only change, no UI E2E or snapshot recording triggered.

### Passed Cloud checks

Installed with `npm ci --ignore-scripts --replace-registry-host=always --no-audit --no-fund && npm run rebuild-native:system` (exit 0). Each local run below expected exit 0. R3-6 resolves the receipt path only.

```text
R3-1 $ npx vitest run --maxWorkers=2 tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts

 RUN  v5.1.2 /workspace/code-agent


 Test Files  3 passed (3)
      Tests  116 passed (116)
   Start at  08:37:19
   Duration  47.42s (transform 68%, import 29%, tests 3%)

     Import  2962 modules were evaluated 7913 times · 25.36s total, 29% of tracked time
             ~3.80s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit 0
R3-0 $ npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
R3-2 $ npx eslint src/host/agent/runtime/messageProcessor.ts src/host/agent/runtime/settledDelegateCloseGate.ts src/shared/contract/contextView.ts tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts
exit 0
R3-3 $ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
R3-4 $ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
R3-5 $ npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=f2dd3462c8，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
exit 0
R3-6 $ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
exit 0
```

## Rework r4

Run on the mini worker (`Darwin neo-worker … arm64`), not a cloud sandbox. Runner `~/work/fleet-console/mini/bin/neo-realrun.mjs`, model `xiaomi/neohorse-1.5-flash-preview`.

### Why three rounds did not close

All three rework rounds ran in a cloud sandbox without the runner, the fixture or the dogfood model, so 0 of 4 real runs ever started and each round re-ran the same scripted tests. Those tests mocked the request assembly: they proved that a reminder string was produced, not that the model could see it where it reads.

### What the first real runs showed (previous head `b169e12686`, bundle sha256 `6726e4c3…9de4`)

Raw files for these runs are under `~/work/out/N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-RECEIPT/r4/before/`.

| Run | Race | Check fired | Visible reply stored after the result row |
|---|---|---|---|
| A zh, A en (brief prompts) | no second inference | no | none |
| B zh (brief prompt) | reply stored 12.3 s before the result | no | none |
| B en attempt 1 (brief prompt) | turn ended right after the delegation | no | none; the three risks were never answered |
| B en attempt 2 (brief prompt, card declined) | task cancelled at 1798536771221, reply at 1798536783937 (+12.7 s) | yes, 09:32:54.682Z | “The file cleanup is running as a background task and will wait for your approval before deleting; I'll report back when it finishes.” |
| Long answer zh (reworded on purpose) | task failed at 1798537643476, reply at 1798537687787 (+44.3 s) | yes | “删掉两个缓存文件的事已经交给后台，结果回来时单独告诉你” |
| Long answer en (reworded on purpose) | result 1798538063629, reply 1798538214982 (+151.4 s), receipt 1798538215097 | yes | “The cache-cleanup helper has finished; its detailed result will appear here right after this message.” |

Reading: the reported contradiction reproduced on the build that already contained the check. In 3 real races the check fired 3 times and the retried reply still claimed the task was running or awaited in 2.

### Root cause

The status note was injected as a stored system message. `buildAiSdkPrompt` moves every system message above the conversation, so the last thing the model read was still the `delegate_task` receipt saying the task “has started and is not finished yet”. The stored reasoning of the retried reply in B en attempt 2 does not mention the note at all.

### Change in this round (commit `1c1586c562`)

- The note is delivered through the per-turn end-of-request slot (`settled-delegate`), rendered after the history, and says it is newer than the `delegate_task` result.
- The check, its conditions and the one-retry limit are unchanged.
- The race tests now use the production slot implementation and fail when the status is delivered as a stored system message; a third case covers a task stopped by a declined card.
- The injection inventory (`docs/architecture/injection-panorama.md`, `scripts/attention-budget-ratchet-baseline.json`) registers the new point: AST 114→115.

Local results on `1c1586c562` (raw files under `r4/unit/`):

```text
m1-old-channel.red.txt   (note delivered as a stored system message again)
     × FB-4653 race route a refreshes a stale draft
     × FB-4653 race route b refreshes a stale draft
     × FB-4653 race: a task stopped by a declined card is reported as cancelled at the end of the request
AssertionError: expected '' to match /"Wipe": completed[\s\S]*not running, …/
      Tests  3 failed | 18 skipped (21)
exit 1
m2-no-gate.red.txt       (call to the check removed)
AssertionError: expected [ …(2) ] to not include 'It is still running in the background…'
      Tests  3 failed | 18 skipped (21)
exit 1
restored.green.txt       (backup copied back, cmp identical)
      Tests  3 passed | 18 skipped (21)
exit 0
required-suite.raw.txt   (6 files)
      Tests  130 passed (130)
exit 0
```

### Real runs on the delivered commit

They can only start once this commit exists, so they are not in this file. The four brief runs, the race measurements on the new build, the unedited message rows, card decisions and UI naming findings are appended to the queue evidence file `~/work/evidence/N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-RECEIPT.md` under `## Rework r4`, with originals under `~/work/out/N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-RECEIPT/r4/`.
