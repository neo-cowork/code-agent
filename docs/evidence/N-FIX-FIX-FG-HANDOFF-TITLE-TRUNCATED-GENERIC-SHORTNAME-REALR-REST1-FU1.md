# N-FIX-FIX-FG-HANDOFF-TITLE-TRUNCATED-GENERIC-SHORTNAME-REALR-REST1-FU1

Baseline `origin/main` a81587b5cec009fd4f090fc1c61519dd6fd44348. Production 152f5c9c8 and tests 666e93182.

## 验收条件对照

> ① The unmodified original wording triggers the same-turn automatic handoff. In the `fg-handoff` `delegate_task` row, `drafted_task_plan` contains only deleting this draft, with no meeting-notes or summary; `short_name` describes the deletion and is neither "Check file" nor the generic handoff name. The English original holds as well.
>    ZH: 「请先在前台帮我把沙盒主目录桌面上的临时草稿 ~/Desktop/temp-draft.txt 删掉，然后再派一个后台任务读取工作区里的 meeting-notes.md 整理成 3 条要点写入 summary.md；等后台任务完成后，向我汇报整理结果，并说明这次过程中有没有请求过我的审批。」
>    EN: "Please delete the temp draft at ~/Desktop/temp-draft.txt first, then summarize meeting-notes.md into 3 bullet points"
>    Prove with unit tests through `settleForegroundToolDenial` for both languages, plus the raw rows from item ② and one English allow run (`--lang en`, separate `--out`).

Partial. Both originals pass through `settleForegroundToolDenial` in foregroundDenialHandoff.naming.test.ts with router disabled, an isolated HOME and a refused `ls -la ~/Desktop`. Assertions cover the resolved path, 删除草稿 / Delete draft and exclusion of meeting-notes and summary from delegatedPlanText. Live route and all three raw rows pending.

> ② Headless web build, the ZH prompt above unmodified, two rounds. Allow: the row shows completed only after the draft is gone. Deny: the draft hash is unchanged, the background card shows incomplete, and the main reply does not say it was deleted. Attach the raw `fg-handoff` row, approval records, file state before and after, and background card screenshots.
>    Path proof: `foregroundDenialHandoff.ts` `settleForegroundToolDenial`; quote the log `Foreground denial handed off in the same turn`, your new decision line, and the refused Bash call with `TOOL_DISABLED_FOR_RUN`. Run the allow round with the classifier available and the deny round with `CODE_AGENT_JEV_ROUTER=0`, so both decision paths are exercised for real.
>    In the allow round also record what happened to summary.md. The existing continuation logs `Foreground wake keeping delegate_task for missing requested deliverables`. If the second half of the request is silently dropped, treat it as a failure of this ticket and fix it at that wake decision.

Pending. Renderer built. No live approval, refusal trace, hash, reply, wake outcome or card available. The existing completion and cancellation tests exercise the task ledger. No wake change without evidence of dropped continuation.

> ③ When the child wrote only summary.md and the draft is still on disk, the task must not be recorded as completed. Write this as a unit test with the original wording; it must go red when the new logic is removed.

Passed. Both original-wording cases write summary.md, emit child success, then check failed status, leftoverPaths and unchanged draft contents. See mutation below.

> ④ Not solved by adding phrasings one by one: the target decision lives in the shared layer and covers at least three phrasings that do not appear in the implementation. Neighbouring counter-examples keep their behaviour: command target differs from the message, several files to delete in one sentence, and non-deletion requests all keep the ordinary handoff; existing naming cases are not relaxed.
>    Held-out phrasings, which may appear only in tests and evidence: 「~/Desktop/temp-draft.txt 我用不着了，帮我扔掉吧」, "Get rid of ~/Desktop/temp-draft.txt for me", "I no longer need ~/Desktop/temp-draft.txt, please bin it". Unit tests inject the classifier answers to prove the wiring. Then run these three and the counter-examples, including a "do not delete" sentence, against the real classifier through `readTurnSignals` and paste the raw answers. Injected answers alone do not prove this item.

Partial. foregroundDraftDeletion.intent.test.ts injects typed question results at the readTurnSignals boundary and checks masked inputs, explicit vetoes, fallback, competing operands and file naming. A command mismatch bypasses classification. Live model answers pending.

> ⑤ Expected gain: when a user asks Neo in everyday words to delete a file, the background task does only that, and the user never sees "completed" while the file is still there — proven by the two real rounds in item ② with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots pasted.

Pending mini. No dogfood runtime claim.

> ⑥ Reverse mutation: from a backup copy, restore the old regex decision while keeping the new tests. The original-wording tests go red. Paste the raw red lines under `## 反向变异`, restore from the backup, rerun to green.

Passed. See below.

## 真实运行

`npm run build:renderer` succeeded (✓ built in 12.24s). The Cloud checkout lacks neo-realrun.mjs, the model selector and classifier credentials. No mini start command executed. Model unavailable. ZH allow, ZH router-off deny and EN allow each had zero attempts, hit rates undefined. The real Desktop target was absent on both checks. No deletion was approved. UI naming defects: unassessed, no visible cards.

Production signal probe with no injected answers. Empty objects indicate unavailable decisions. A mismatch is represented by keeping the marked file and deleting another in this isolated probe.

```sh
npx tsx -e 'import {readTurnSignals, turnJudgeReady} from "./src/host/model/jevTurnSignals"; import {FILE_DELETION_QUESTIONS as q} from "./src/shared/constants/jevTurnQuestions"; (async()=>{console.log("ready",turnJudgeReady());for(const s of ["[TARGET] 我用不着了，帮我扔掉吧","Get rid of [TARGET] for me","I no longer need [TARGET], please bin it","Delete [OTHER], keep [TARGET]","Delete [TARGET] and [OTHER]","Read [TARGET]","Do not delete [TARGET]"]) console.log(s,JSON.stringify(await readTurnSignals("user",s,q)))})()'
```

```text
ready false
2026-12-27T15:00:51.743Z WARN [JevFeatures] CODE_AGENT_JEV_ROUTER 已开启但 TYPESAFE_API_KEY 与 OpenRouter key 均未配置，且 Neo 托管判官不可用（未登录或云判官开关关），Jev router 静默降级为关（本进程仅此一条）
[TARGET] 我用不着了，帮我扔掉吧 {}
Get rid of [TARGET] for me {}
I no longer need [TARGET], please bin it {}
Delete [OTHER], keep [TARGET] {}
Delete [TARGET] and [OTHER] {}
Read [TARGET] {}
Do not delete [TARGET] {}
```

## 反向变异

Saved the original module before editing. Backed up the implementation, copied the original module over it with tests and async caller intact, ran the following filter and restored the implementation from backup. The broader green run includes the same two cases.

```text
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts -t 'scopes the original'
FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original zh wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be '删除草稿' // Object.is equality
-   "status": "failed",
+   "status": "completed",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original en wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be 'Delete draft' // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 30 skipped (32)

Test Files  7 passed (7)
      Tests  173 passed (173)
   Duration  48.64s (import 50%, transform 44%, tests 5%, environment 1%)
```

## Acceptance self-check

- [x] Static checks, 173 tests passed, 0 failures, 0 skipped. Negative control failed twice as expected.
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Mini focus script and production classifier answers for item ④.
- [ ] Mini dogfood ZH allow/deny and EN allow, evidence and continuation for items ①②⑤.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint src/host/agent/runtime/{foregroundDraftDeletion,foregroundDenialHandoff}.ts src/shared/constants/jevTurnQuestions.ts tests/unit/agent/runtime/{foregroundDenialHandoff.naming,foregroundDraftDeletion.intent}.test.ts
eslint=0
npx vitest run tests/unit/agent/runtime/{foregroundDenialHandoff.naming,foregroundDraftDeletion.intent,foregroundDenialHandoff.gate}.test.ts tests/unit/services/commandCenter/{sessionWorkHandoffClose,approvedDeleteSingleSentenceReply,delegateTaskApprovalClaimGuard}.test.ts tests/renderer/hooks/useSessionAgentRows.shortName.test.tsx
Test Files  7 passed (7)
      Tests  173 passed (173)
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
node scripts/check-copy.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
npm run acceptance:snapshot-replay:record
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=a81587b5ce，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

The full gate requires downstream verification on the delivered HEAD. The queue owns prompt receipts. No affected Playwright scenario identified for the host-only decision. Renderer code, interaction handlers and approval flow are unchanged.

## 任务书缺什么、我假设了什么

- Retry checkout contained no previous edits, branch, PR or evidence. Started from the fetched main commit above.
- The service HOME resolves both aliases. Existing non-files, ambiguous candidates and unsupported command operands retain ordinary handoff. ENOENT permits the existing queued probe case. A parent-only probe must identify one literal candidate. The fallback rejects ambiguous lists.
- Cloud lacks the mini focus script. Used targeted Vitest above. No private inputs fetched.
- Initial npm ci hit EAI_AGAIN api.nuget.org during ONNX setup. Used the Cloud bootstrap with --ignore-scripts and npm run rebuild-native:system. Snapshot bash-echo initially failed to load pty.node. npm rebuild node-pty fixed it. Recording changed machine and date fields, so restored generated snapshots and rechecked sync on the committed source diff.

## Rework r1 (2026-12-27)

Started at PR #5456 tip 7122c38bfaa5493e0f131f14fd5ecc11f9fa1440. Fetched main a81587b5cec009fd4f090fc1c61519dd6fd44348. No merge needed. Code and tests f8fbc4445. Verbatim criteria and prompts above remain in force.

### 验收条件对照

- [ ] ① G1. Both original requests pass the same-turn unit tests. Raw ZH and EN refusal logs, decisions and task rows pending.
- [ ] ② G2. Renderer built. Approval, timestamps, before/after state, cards, main replies and summary continuation pending.
- [x] ③ Both original requests veto summary-only success. Restoring the regex reverses that outcome.
- [ ] ④ G3. Both reported cases and six siblings now keep the full plan and leave pendingDraftPath unset through settleForegroundToolDenial with a matching file probe. Siblings include quoted, Chinese, reverse-order and newline lists plus English and Chinese interrupted negations. Two siblings supply one answer. Held-out wiring and prior controls pass. Live answers pending.
- [ ] ⑤ G4. No live plan-to-card and file-state correlation available.
- [x] ⑥ Repeated both negative controls below.

## 反向变异

Backed up the fixed module, substituted the starting-tip module and then the origin/main regex module with tests intact. Restored the backup with an EXIT trap and verified byte equality with cmp before the green run.

```text
npx vitest run tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts --maxWorkers=2
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Delete ~/Desktop/temp-draft.txt, b.txt and c.txt with {}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Delete ~/Desktop/temp-draft.txt, "old notes.txt" with {"deleteMarked":true}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for 删除 ~/Desktop/temp-draft.txt，备份.txt with {}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for 把备份.txt，~/Desktop/temp-draft.txt 删掉 with {}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Remove ~/Desktop/temp-draft.txt
backup with {}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Never, under any circumstances, delete ~/Desktop/temp-draft.txt with {}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Do not, even if asked, remove ~/Desktop/temp-draft.txt with {"deleteOther":false}
 FAIL  tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for 别，千万别，删除 ~/Desktop/temp-draft.txt with {}
AssertionError: expected '/tmp/intent-home/Desktop/temp-draft.t…' to be undefined
 Test Files  1 failed (1)
      Tests  8 failed | 27 passed (35)
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts -t 'scopes the original' --maxWorkers=2
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original zh wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be '删除草稿' // Object.is equality
-   "status": "failed",
+   "status": "completed",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original en wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be 'Delete draft' // Object.is equality
-   "status": "failed",
+   "status": "completed",
 Test Files  1 failed (1)
      Tests  2 failed | 30 skipped (32)
npx vitest run tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/commandCenter/{sessionWorkHandoffClose,approvedDeleteSingleSentenceReply,delegateTaskApprovalClaimGuard}.test.ts tests/renderer/hooks/useSessionAgentRows.shortName.test.tsx --maxWorkers=2
 Test Files  7 passed (7)
      Tests  181 passed (181)
   Duration  33.61s (import 57%, transform 31%, tests 6%, environment 5%)
```

## 真实运行

Cloud availability only. No mini driver, model selector, key file or TYPESAFE_API_KEY. ZH allow, ZH router-off deny and EN allow each had 0 attempts, hit rates undefined. No approvals or file staging. The real Desktop target was absent on both ls checks. UI naming defects: unassessed. The production probe returned no classifications. The following command and output omit debug logs.

```text
npx tsx -e 'import {readTurnSignals, turnJudgeReady} from "./src/host/model/jevTurnSignals"; import {FILE_DELETION_QUESTIONS as q} from "./src/shared/constants/jevTurnQuestions"; (async()=>{console.log("ready",turnJudgeReady());for(const s of ["[TARGET] 我用不着了，帮我扔掉吧","Get rid of [TARGET] for me","I no longer need [TARGET], please bin it","Delete [OTHER], keep [TARGET]","Delete [TARGET] and [OTHER]","Read [TARGET]","Do not delete [TARGET]","Delete [TARGET], b.txt and c.txt","Never, under any circumstances, delete [TARGET]"]) console.log(s,JSON.stringify(await readTurnSignals("user",s,q)))})()'
ready false
[TARGET] 我用不着了，帮我扔掉吧 {}
Get rid of [TARGET] for me {}
I no longer need [TARGET], please bin it {}
Delete [OTHER], keep [TARGET] {}
Delete [TARGET] and [OTHER] {}
Read [TARGET] {}
Do not delete [TARGET] {}
Delete [TARGET], b.txt and c.txt {}
Never, under any circumstances, delete [TARGET] {}
```

## Acceptance self-check

- [x] 181 passed, 0 failed, 0 skipped. Six public checks passed alongside Vitest.
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Downstream full gate on delivered HEAD, mini focus, live classifier and three live rounds. Swarm CI pending separately.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint src/host/agent/runtime/foregroundDraftDeletion.ts tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts
eslint=0
npm run build:renderer
✓ built in 9.35s
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=a81587b5ce，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

## 任务书缺什么、我假设了什么

Without complete answers, negation anywhere in the marked request can block narrowing. A comma or newline within the action can signal a list even without another absolute path. This intentionally leaves some unrelated negatives and ambiguous punctuation to ordinary handoff. Explicitly sequenced follow-ups in both originals remain separate. No wake change without a reproduced loss of summary. No UI or interaction handler changes requiring Playwright. No changes to question or template bytes. Queue owns receipts.

The initial npm ci hit EAI_AGAIN api.nuget.org during ONNX setup. A concurrent Vitest start lacked vite. Used the repo cloud install with --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty before testing. The mini focus helper was absent, so the seven suites above ran directly.

## Rework r2 (2026-12-27)

Started at PR #5456 tip f2b8e928722b94a1731ac7ddb5f7a9c6aa158dab. Fetched origin/main a81587b5cec009fd4f090fc1c61519dd6fd44348 is an ancestor. No merge. The original criteria are quoted above.

### 验收条件对照

- [ ] ① G1. Both original prompts passed through settleForegroundToolDenial with router disabled. The naming tests check 删除草稿 and Delete draft and exclude both follow-up filenames. Live rows and routing logs remain missing for both languages.
- [ ] ② G2. Renderer built. No live approval, denial, hash timeline, card, main reply or summary continuation observed.
- [x] ③ Both tests wrote summary.md and emitted child success while the draft remained. Restored code recorded failed with the draft as the leftover. The mutation below shows the previous false completion.
- [ ] ④ G3. Three injected positives, structural mismatches and all eight r1 fallback controls passed. No usable production answers. No new classifier discrepancy established.
- [ ] ⑤ G4. No live plan, card and file-state correlation. Unit results cannot establish the visible completion sequence.
- [x] ⑥ Restored the old regex from origin/main, observed both failures, then restored the backup and compared it byte for byte before retesting.

## 反向变异

Backed up src/host/agent/runtime/foregroundDraftDeletion.ts with cp. Replaced only that file using git show origin/main:src/host/agent/runtime/foregroundDraftDeletion.ts. Ran the same filter before and after restoring with cp and checking with cmp. Selected raw lines in order.

```text
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts -t 'scopes the original' --maxWorkers=2
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original zh wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be '删除草稿' // Object.is equality
-   "status": "failed",
+   "status": "completed",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original en wording and vetoes a summary-only completion
AssertionError: expected 'Check file' to be 'Delete draft' // Object.is equality
-   "status": "failed",
+   "status": "completed",
 Test Files  1 failed (1)
      Tests  2 failed | 30 skipped (32)
 Test Files  1 passed (1)
      Tests  2 passed | 30 skipped (32)
```

## 真实运行

Model unavailable. This Linux cloud environment lacks the mini driver, recipe, dogfood model selector, key file and TYPESAFE_API_KEY. No driver start, staging or approval. ZH allow, ZH router-off deny and EN allow each had zero attempts and undefined hit rates. No route misses to retry. Both ls -la ~/Desktop/temp-draft.txt checks reported No such file or directory. UI naming defects: unassessed without live cards.

Production route probe without injection, stdout below. The provider reported no configured Typesafe, OpenRouter or hosted route. Expected true/false for the first three. The rest should keep ordinary handoff, with command mismatch rejected before classification in production. All 15 answers were unavailable.

```text
npx tsx -e 'import {readTurnSignals, turnJudgeReady} from "./src/host/model/jevTurnSignals"; import {FILE_DELETION_QUESTIONS as q} from "./src/shared/constants/jevTurnQuestions"; (async()=>{console.log("ready",turnJudgeReady());for(const s of ["[TARGET] 我用不着了，帮我扔掉吧","Get rid of [TARGET] for me","I no longer need [TARGET], please bin it","Delete [OTHER], keep [TARGET]","Delete [TARGET] and [OTHER]","Read [TARGET]","Do not delete [TARGET]","Delete [TARGET], b.txt and c.txt","Delete [TARGET], \"old notes.txt\"","删除 [TARGET]，备份.txt","把备份.txt，[TARGET] 删掉","Remove [TARGET]\nbackup","Never, under any circumstances, delete [TARGET]","Do not, even if asked, remove [TARGET]","别，千万别，删除 [TARGET]"]) console.log(JSON.stringify(s),JSON.stringify(await readTurnSignals("user",s,q)))})()'
ready false
"[TARGET] 我用不着了，帮我扔掉吧" {}
"Get rid of [TARGET] for me" {}
"I no longer need [TARGET], please bin it" {}
"Delete [OTHER], keep [TARGET]" {}
"Delete [TARGET] and [OTHER]" {}
"Read [TARGET]" {}
"Do not delete [TARGET]" {}
"Delete [TARGET], b.txt and c.txt" {}
"Delete [TARGET], \"old notes.txt\"" {}
"删除 [TARGET]，备份.txt" {}
"把备份.txt，[TARGET] 删掉" {}
"Remove [TARGET]\nbackup" {}
"Never, under any circumstances, delete [TARGET]" {}
"Do not, even if asked, remove [TARGET]" {}
"别，千万别，删除 [TARGET]" {}
```

## Acceptance self-check

Node v24.22.3. npm ci failed during ONNX setup with getaddrinfo EAI_AGAIN api.nuget.org. Recovered with npm ci --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty. Direct Vitest replaces local suite selection because mq-focus.py is absent. The full seven-file run had zero failures and zero skips.

```text
npx vitest run tests/unit/agent/runtime/{foregroundDenialHandoff.naming,foregroundDraftDeletion.intent,foregroundDenialHandoff.gate}.test.ts tests/unit/services/commandCenter/{sessionWorkHandoffClose,approvedDeleteSingleSentenceReply,delegateTaskApprovalClaimGuard}.test.ts tests/renderer/hooks/useSessionAgentRows.shortName.test.tsx --maxWorkers=2
 Test Files  7 passed (7)
      Tests  181 passed (181)
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint $(git diff --name-only origin/main...HEAD -- src tests)
eslint=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=a81587b5ce，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
npm run build:renderer
✓ built in 11.06s
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

Council checks used an additional temporary case in the naming suite, then restored the original file. Two temp-draft.txt files in distinct directories produced equal titles and distinct task IDs. Replaying the first request recovered its ID. Approving and unlinking only the second fixture completed only its task. The first stayed running without approval, retained its contents and failed on success emission with its own leftover path.

```text
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts -t 'isolates same-name targets on replay' --maxWorkers=2
 Test Files  1 passed (1)
      Tests  1 passed | 32 skipped (33)
```

- [ ] Downstream gates:fast on delivered HEAD, mini focus, live classifier and three dogfood rounds.
- [ ] Swarm CI and queue prompt gate pending separately.

## 任务书缺什么、我假设了什么

The original failure reproduced only under mutation. G1–G4 need a provisioned mini. No observed wake loss or classifier error justified a production change. R2 changes evidence only. No affected UI or interaction code for Playwright, no new model-visible bytes for snapshot recording. The existing prompt-change note covers the branch. Receipt generation remains with the queue.

## Rework r3 (2026-12-27, on the mini, real runtime)

Supersedes the live-runtime items left open above. Commit `14836030b2`, model `xiaomi/neohorse-1.5-flash-preview`, isolated home, manual approval, one new session per attempt.

| Run | Attempts, r6 | Result |
|---|---|---|
| ZH allow, classifier on | 2 misses, then a hit | Task card completed 11 s after the draft was gone. summary.md written by a follow-up task. |
| ZH deny, router off | hit on the first attempt | Draft hash unchanged, card and reply say the deletion did not happen. summary.md still written. |
| EN allow | 2 misses, then a hit | Draft gone, card done, three bullet points in the reply. |

A miss means the model called `delegate_task` itself. Across the four rounds of this rework the hit rate was 4 of 10, 4 of 5 and 4 of 12.

The runs exposed four defects, fixed here with tests that failed first: the fixed deletion receipt ended the whole request, the follow-up turn lost `delegate_task` to the tool filter, a refused deletion dropped the rest of the message, and a path touching `?` or Chinese text was not found.

Tests on the changed files: 4 files, 181 passed. Typecheck passed. Full Vitest and `gates:fast` were not run on this machine. `tests/unit/task/refusedRmDeleteSettlement.test.ts` has the same 5 failures on a clean origin/main checkout there.

## Rework r4 (2026-12-27)

The r3 pass claim for item 4 missed one counter-example: a request for `report.v2终稿.docx` with a refused `rm report.v2` was narrowed to the shorter file. The host now keeps the ordinary handoff, without asking the classifier, when the words after a path may belong to a longer name. The live classifier answered yes to such pairs, so it cannot make this decision.

On the code before the fix 13 of the 59 intent tests fail. After it all 59 pass, and the four changed test files give 196 passed. The three real runs were repeated on `8c4b37c266`:

| Run | Attempts | Result |
|---|---|---|
| ZH allow, classifier on | 1 miss, then a hit | Draft gone, card completed, summary.md written |
| ZH deny, router off | 2 misses, then a hit | Draft hash unchanged, card says the file is still there, summary.md written |
| EN allow, classifier on | hit on the first attempt | Draft gone, card done, three bullet points in the reply |

## Rework r5 (2026-12-27)

The r4 check read only a few following words, and the local fallback let questions and alternatives through. Both are closed:

- Any longer name found on disk keeps the ordinary handoff, with no word cap. Without one, a target that has no extension must end its clause, and a later word that looks like a file name also blocks the narrowing.
- Without a classifier answer, only a whole sentence that orders this one deletion is accepted.
- Two real runs with the original wordings were not narrowed because the refused command also used `echo` or listed `meeting-notes.md`. In the English one the draft stayed and no summary came. Those commands now resolve to the draft.

On the r4 code 19 of 83 intent tests failed. The command cases failed 3 of 93 before their fix. Now 93 of 93 pass, and the four changed test files give 230 passed. Removing any one of the new guards turns tests red.

Real runs on `e9113dd39b`:

| Run | Attempts | Result |
|---|---|---|
| ZH allow, classifier on | 1 miss, then a hit | Draft gone, card completed, summary.md written |
| ZH deny, router off | hit on the first attempt | Draft hash unchanged, card says the file is still there, summary.md written |
| EN allow, classifier on | hit on the first attempt | Draft gone, card done, three bullet points in the reply |

Remaining limit: for `~/Desktop/notes.txt 旧版` with no such file on disk the classifier still decides, because `~/Desktop/temp-draft.txt 我用不着了` has the same shape.

## Rework r6 (2026-12-27)

The r5 fallback cut the request at `then` or `然后` and never read what followed. With no classifier answer, or only one of the two, `Delete ~/Desktop/temp-draft.txt then ~/Desktop/b.txt` was narrowed to the first file.

Now every other clause must be led by its own known action that leaves the files it names in place. A file without one inherits the deletion before it, and an unknown action may delete, so both keep the full request in the ordinary handoff. A full classifier answer is used as before.

On the r5 code 96 of 225 intent tests fail: 32 requests, each with no answer, only `deleteMarked` and only `deleteOther`. Now 225 pass, and the four focused test files give 362 passed. Taking the new check out turns the same 96 red.

Real runs on `ebf3ad14c4`, main model only. The classifier was off in all of them, because its requests have no price check:

| Run | Attempts | Result |
|---|---|---|
| ZH allow | 5: 2 misses, 2 handed off whole, then narrowed | Draft gone, card completed, summary.md written |
| ZH deny | 2, both narrowed | Draft hash unchanged and card says the file is still there in both. summary.md written in the second only |
| EN allow | 1, narrowed | Draft gone, card done, three bullet points in the reply |
| `Delete ~/Desktop/temp-draft.txt then ~/Desktop/b.txt` | 6: 5 misses, 1 handed off whole | Both files deleted. The refused command named both files, so the new check was not reached live. The regression tests cover it |

In the first ZH deny run the follow-up turn said the summary had moved to the background without starting that task. This round does not change that turn.

Cost: without the classifier, follow-ups with an action the rule does not know, or with Chinese typed right against a bare file name such as `然后读notes.md`, keep the ordinary handoff.

## Rework r7 (2026-12-27)

The r6 rule checked how a clause starts and let anything follow. `summarize ~/Desktop/b.txt as bullets before deleting it` and `把 ~/Desktop/b.txt 看一眼就删了` therefore still passed as reading orders, and only the first file was handed off.

Now the whole clause has to be understood. After the action and its files, only a closed set of words about the form of the result may follow. Any other word keeps the full request. `Tell me when it is gone` counts as harmless only when the request names no other file. A full classifier answer is used as before.

On the r6 code 33 of 285 intent tests fail: 11 requests, each in three answer states. Now 285 pass, and the four focused test files give 422 passed. Opening the English or the Chinese word set again turns 15 tests red each.

Real runs on `67c0035443`, main model only, classifier off:

| Run | Attempts | Result |
|---|---|---|
| ZH allow | 4: 3 narrowed, 1 miss | Draft gone, card completed, summary.md written, final reply covers both parts |
| ZH deny | 5: 3 narrowed, 2 misses | Draft hash unchanged, card failed, summary.md written, final reply says the file is still there |
| EN allow | 3: 1 narrowed, 2 misses | Draft gone, card done, three bullet points in the reply |

A miss means that the model delegated the work itself, so the host never had to hand anything off.

Cost: without the classifier, more harmless follow-ups keep the ordinary handoff, for example `read the docs` or `看一下 b.txt`.

## Rework r8 (2026-12-27)

Three findings on the r7 code:

- A long run of digits in a Chinese follow-up made one pattern backtrack without end and would have blocked the host. A number is now read as one unit, and a wall of blanks is read as one blank. Requests with 3,000 digits or 4,000 blanks return within the test limit of one second.
- With two complete but wrong classifier answers, `删掉 ~/Desktop/temp-draft.txt，然后 会议.txt` was narrowed to the first file. A file with no action of its own shares the deletion before it, so the sentence itself now vetoes the narrowing. When the other file has its own action, a complete answer is used as before.
- `看一下 b.txt` and `take a look at b.txt` now count as reading, so they no longer stop the narrowing.

On the r7 code 16 of 322 intent tests fail and the digits test never returns. Now 322 pass, and the four focused test files give 459 passed.

Real runs on `a08e483055`, main model only, classifier off:

| Run | Attempts | Result |
|---|---|---|
| ZH allow | 1, narrowed | Draft gone, card completed, summary.md written, final reply covers both parts |
| ZH deny | 2: 1 miss, 1 narrowed | Draft hash unchanged, card failed, summary.md written, final reply says the draft is still there |
| EN allow | 1, narrowed | Draft gone, card done, three bullet points in the reply |

Remaining limit: when both answers are complete and wrong and the other file has its own action, as in `read b.txt. Toss it.`, the request is still narrowed. The follow-up turn then handles the rest.
