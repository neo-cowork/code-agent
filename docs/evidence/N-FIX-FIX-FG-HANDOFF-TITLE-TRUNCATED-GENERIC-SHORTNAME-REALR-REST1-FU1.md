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

On the r7 code 17 of 322 intent tests fail and the digits test never returns. Now 322 pass, and the four focused test files give 459 passed.

Real runs on `a08e483055`, main model only, classifier off:

| Run | Attempts | Result |
|---|---|---|
| ZH allow | 1, narrowed | Draft gone, card completed, summary.md written, final reply covers both parts |
| ZH deny | 2: 1 miss, 1 narrowed | Draft hash unchanged, card failed, summary.md written, final reply says the draft is still there |
| EN allow | 1, narrowed | Draft gone, card done, three bullet points in the reply |

Remaining limit: when both answers are complete and wrong and the other file has its own action, as in `read b.txt. Toss it.`, the request is still narrowed. The follow-up turn then handles the rest.

## Rework · PR #5456 · ordered operations (2027-01-01 UTC)

Public source build 18f18000f616f649c0b1009961744d695bdae727, Node v24.22.3. The verbatim criteria at lines 7–33 and prior self-checks are retained. Run IDs below are local log names with original line numbers. Each filtered block is a verbatim extract. No device or live model results are inferred.

### Workspace and frozen tests

GitHub neo-cowork/code-agent #5456 was open on mq/fix-fix-fg-handoff-title-truncated-generic-shortname-realr-rest1-fu1. Authenticated writer matched PR author. Fetched head c3661cff52620e7a1ff0f48a9a087166bb9388b3. Cloud origin/main 7728e5d6edbc9bd3894876579c79c39b199613ab, no merge. Used git worktree add --detach at the PR tip. The clean offline checkout at 1e27365be, including commits 4c3c0e691, 139626842 and 1e27365be, remains untouched. git rev-list --left-right --count 1e27365be...c3661cff5 returned 3 and 7. git diff --numstat in that direction showed evidence +42/−426, prompt note +4/−0, deletion logic +95/−36 and intent tests +134/−38.

git hash-object in the detached checkout matched all four pinned blobs. The first 518 lines of the extended suite still hash to the pinned intent blob. Other suites are byte-identical.

~~~text
ed993c108c1c74e2f8f078b173f6a199111db58a foregroundDenialHandoff.gate.test.ts
ab42b7844a08c74db2d1e1146a52e0ccd9a8daf7 foregroundDenialHandoff.naming.test.ts
b6b8fba6076868299f8bcca57f36b6f80f32684e foregroundDraftDeletion.intent.test.ts
2aa84cdbcf97fbf2016027c4db55440ff015b9c6 approvedDeleteSingleSentenceReply.test.ts
~~~

## 验收条件对照

| ID | Result on 18f18000f and proof |
|---|---|
| ① 9d76c8b86104a87b | Local pass, live storage pending. restored original ZH and EN rows below. foregroundDenialHandoff.naming.test.ts:212–230 checks the localized short name, resolved file and no meeting-notes/summary in the plan. Session list read-back by task.id only. No persisted fg-handoff row collected. |
| ② 02129013588b08fe | Unrun. No card image, manual approval, file hash, wake result or main reply collected on this build. |
| ③ e123ff045850c438 | Passed locally. Same naming cases simulate child success with only summary.md. Observed failed, leftoverPaths containing the draft and unchanged contents. regex below shows completed under the old decision. |
| ④ 043808d7cb2836c5 | Public regression passed. See restored for both the new matrix and frozen examples. The actual classifier remains pending. |
| ⑤ db0fc82d55492219 | Live gain unmeasured. Comparable unit window is the same 16 boundary cases on reverse and restored. Wrong narrowing fell from 11/11 to 0/11 unsafe cases. All 5/5 safe cases stayed scoped. |
| ⑥ | Passed locally. Both mutations and byte-for-byte restoration below. |

The intent harness at tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:52–106 uses intent-run, intent-turn and fg-handoff-intent. Bash arguments are inert strings. settleForegroundToolDenial must return break and the session list must contain one task. Lines 520–564 assert the consumed plan and pendingDraftPath. Positive controls also check the original context and exact deletion-only text. Negative controls keep the full request with no single-file binding. Example injected API call for the reported case

~~~text
readTurnSignals("user", "删掉 [TARGET]，然后把 b.txt 读一遍就扔", FILE_DELETION_QUESTIONS)
{"deleteMarked":true,"deleteOther":false}
~~~

The deliberately incomplete account of the request above proposed a single removal. The host checks the complete operation sequence in foregroundDraftDeletion.ts:170–226,321–344 and consumes it at foregroundDenialHandoff.ts:347–349,366–379. Unknown suffixes invalidate a read. Named inputs and outputs retain separate roles. Command probes do not authorize a removal. Independent follow-ups remain in original_user_request.

## 反向变异

### Failed controls

red ran before production edits with c3661cff5 source and the first 12 cases in b73ee32d3. reverse ran after all 16 cases were present with the two production files temporarily copied from c3661cff5. Command for both

`npx vitest run tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts --reporter=verbose -t 'ordered handoff boundary'`

~~~text
red:482  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔 649ms
red:486  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt". Toss it afterwards. 30ms
red:490  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and archive the other one 22ms
red:494  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and update it 20ms
red:498  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then write ~/Desktop/temp-draft.txt 24ms
red:586  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read a.txt and b.txt and discard the first one 24ms
red:590  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后读取 b.txt 写入 c.txt，最后处理掉原件 16ms
red:594  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt 58ms
red:658  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read b.txt 16ms
red:659  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍 12ms
red:660  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete "~/Desktop/old notes.txt" 12ms
red:661  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt" and write three points to result.md 8ms
red:668 Expected: "删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔"
red:669 Received: "Delete only the file at "/tmp/intent-home/Desktop/temp-draft.txt". Stop if refused or unsuccessful. Verify that the file is gone."
red:671  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:718  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:775  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:791  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:807  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:823  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:839  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
red:850  Test Files  1 failed (1)
red:851       Tests  7 failed | 5 passed | 322 skipped (334)
red:852    Start at  19:26:09
red:853    Duration  56.42s (transform 81%, import 17%, tests 2%)
~~~

~~~text
reverse:398  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔 200ms
reverse:486  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt". Toss it afterwards. 38ms
reverse:490  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and archive the other one 31ms
reverse:494  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and update it 21ms
reverse:561  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then write ~/Desktop/temp-draft.txt 30ms
reverse:565  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read a.txt and b.txt and discard the first one 33ms
reverse:569  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后读取 b.txt 写入 c.txt，最后处理掉原件 18ms
reverse:573  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt 12ms
reverse:721  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read b.txt 115ms
reverse:722  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍 9ms
reverse:723  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete "~/Desktop/old notes.txt" 20ms
reverse:724  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt" and write three points to result.md 19ms
reverse:725  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt with rm ~/Desktop/temp-draft.txt && rm ~/Desktop/temp-draft.txt 17ms
reverse:727  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt with rm ~/Desktop 17ms
reverse:750  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt then read a.txt with cat a.txt && rm ~/Desktop/temp-draft.txt 15ms
reverse:752  × tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt then write results.md with rm ~/Desktop/temp-draft.txt && cat results.md 14ms
reverse:760 Expected: "删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔"
reverse:761 Received: "Delete only the file at "/tmp/intent-home/Desktop/temp-draft.txt". Stop if refused or unsuccessful. Verify that the file is gone."
reverse:763  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:810  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:867  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:883  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:899  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:915  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:931  ❯ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts:533:49
reverse:964  Test Files  1 failed (1)
reverse:965       Tests  11 failed | 5 passed | 322 skipped (338)
reverse:966    Start at  19:31:07
reverse:967    Duration  22.95s (transform 59%, import 38%, tests 3%)
~~~

regex used the original origin/main foregroundDraftDeletion.ts with the c3661cff5 async caller and all current tests. Both mutations used temporary git show copies. Restored both source files with cp from separate fixed backups. cmp and git diff --exit-code both succeeded before restored.

`npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts --reporter=verbose -t 'scopes the original'`

~~~text
regex:157  × tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original zh wording and vetoes a summary-only completion 259ms
regex:164  × tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original en wording and vetoes a summary-only completion 31ms
regex:202 AssertionError: expected 'Check file' to be '删除草稿' // Object.is equality
regex:263 -   "status": "failed",
regex:264 +   "status": "completed",
regex:297 AssertionError: expected 'Check file' to be 'Delete draft' // Object.is equality
regex:358 -   "status": "failed",
regex:359 +   "status": "completed",
regex:373  Test Files  1 failed (1)
regex:374       Tests  2 failed | 30 skipped (32)
regex:375    Start at  19:31:32
regex:376    Duration  20.60s (transform 60%, import 38%, tests 1%)
~~~

### Passed after restoration

Command for restored on 18f18000f and final on a7b84ac5cba16320674a98b6aa1dda6fec19cc6c. The only difference between the two source builds is removal of a redundant character-class escape at foregroundDraftDeletion.ts:176.

`npx vitest run tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.{gate,naming}.test.ts tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts --reporter=verbose`

| Suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| approvedDeleteSingleSentenceReply.test.ts | 22 | 0 | 0 |
| foregroundDenialHandoff.gate.test.ts | 83 | 0 | 0 |
| foregroundDenialHandoff.naming.test.ts | 32 | 0 | 0 |
| foregroundDraftDeletion.intent.test.ts | 338 | 0 | 0 |

~~~text
restored:10482  Test Files  4 passed (4)
restored:10483       Tests  475 passed (475)
restored:10484    Start at  19:31:54
restored:10485    Duration  93.41s (import 50%, transform 41%, tests 9%)
~~~

~~~text
final:288  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > uses shared intent for ~/Desktop/temp-draft.txt 我用不着了，帮我扔掉吧 1188ms
final:289  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > uses shared intent for Get rid of ~/Desktop/temp-draft.txt for me 55ms
final:290  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > uses shared intent for I no longer need ~/Desktop/temp-draft.txt, please bin it 27ms
final:370  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Delete ~/Desktop/temp-draft.txt and ~/Desktop/b.txt with {"deleteMarked":true,"deleteOther":true} 81ms
final:423  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Read ~/Desktop/temp-draft.txt with {"deleteMarked":false,"deleteOther":false} 89ms
final:474  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Do not delete ~/Desktop/temp-draft.txt with {} 105ms
final:540  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Read ~/Desktop/temp-draft.txt, delete b.txt with {} 50ms
final:625  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > preserves ordinary handoff for Delete ~/Desktop/temp-draft.txt and ~/Desktop/b.txt with {} 94ms
final:3026  ✓ tests/unit/services/commandCenter/approvedDeleteSingleSentenceReply.test.ts > SessionCommandCenter + createForegroundWake single-sentence delete receipt > does not send a delete-complete receipt when any tracked file is left behind 46ms
final:8955  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔 21ms
final:8956  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt". Toss it afterwards. 25ms
final:9041  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and archive the other one 20ms
final:9042  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read b.txt and update it 14ms
final:9043  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then write ~/Desktop/temp-draft.txt 14ms
final:9044  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for Delete ~/Desktop/temp-draft.txt, then read a.txt and b.txt and discard the first one 37ms
final:9045  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后读取 b.txt 写入 c.txt，最后处理掉原件 29ms
final:9172  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt 54ms
final:9173  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read b.txt 14ms
final:9174  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍 10ms
final:9175  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete "~/Desktop/old notes.txt" 10ms
final:9176  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > scopes a resolved removal and retains context for Delete ~/Desktop/temp-draft.txt, then read "old notes.txt" and write three points to result.md 14ms
final:9240  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt with rm ~/Desktop/temp-draft.txt && rm ~/Desktop/temp-draft.txt 10ms
final:9241  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt with rm ~/Desktop 12ms
final:9242  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt then read a.txt with cat a.txt && rm ~/Desktop/temp-draft.txt 11ms
final:9243  ✓ tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary rejects unmatched command effects for Delete ~/Desktop/temp-draft.txt then write results.md with rm ~/Desktop/temp-draft.txt && cat results.md 14ms
final:9904  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original zh wording and vetoes a summary-only completion 217ms
final:9905  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes the original en wording and vetoes a summary-only completion 86ms
final:10265  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > keeps ordinary handoff for conflicting targets 13ms
final:10402  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > bypassPermissions session > Bash: handed off, sealed with the handed-off code, not TOOL_DISABLED_FOR_RUN 17ms
final:10482  Test Files  4 passed (4)
final:10483       Tests  475 passed (475)
final:10484    Start at  19:35:04
final:10485    Duration  155.30s (import 51%, transform 42%, tests 6%)
~~~

In-memory unit trace only. Persistence is unavailable in this harness.

~~~text
restored:9299 stderr | tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts > ordered handoff boundary > preserves every operation for 删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔
restored:9300 2027-01-01T19:32:54.644Z INFO [ForegroundDraftDeletion] Foreground deletion not bound { reason: 'several deletions' }
restored:9303 2027-01-01T19:32:54.645Z WARN [ForegroundDenialHandoff] Delegation original request lookup failed {
restored:9304   reason: 'source-request-unavailable',
restored:9305   error: 'Error: Database not initialized'
restored:9306 }
restored:9314 2027-01-01T19:32:54.647Z INFO [ForegroundDenialHandoff] Foreground denial handed off in the same turn {
restored:9315   sessionId: 'fg-handoff-intent',
restored:9316   turnId: 'intent-turn',
restored:9317   stillRunning: false
restored:9318 }
~~~

## Acceptance self-check

- [x] Public targeted checks and fault injection. No device checks. This change is host-only, with no renderer or UI interaction change requiring Playwright.
- [ ] NOT_RUN gates:fast / private-inputs / mini. The single resolveAnswerSideRoot probe returned MISSING.
- [ ] CI and queue prompt gate pending separately. Receipt path resolved only. No receipt edits.
- [ ] Mini focus wrapper and live acceptance on the delivered commit. The unrelated Chromium failures in the older offline checkout have no pass claim here.

Bootstrap used npm ci --ignore-scripts --replace-registry-host=always --prefer-offline and npm run rebuild-native:system. Initial snapshot recording failed because node-pty lacked its Linux native binary. After npm rebuild node-pty, the isolated fake-model record command succeeded. Generated corpus differences included calendar strings in canonicalMessages and canonicalTools (2026-12-26 to 2027-01-01). These were left out of this scoped repair. Sync was checked against the delivered tree. Commands and raw results follow.

`npm run acceptance:snapshot-replay:record` with disposable HOME, followed by `npm run -s check:snapshot-replay-sync`.

~~~text
replay:10360 Error: [snapshot-replay:record] 用例 bash-echo 工具执行失败
replay:10375 record=1
~~~

~~~text
pty:2 rebuilt dependencies successfully
~~~

~~~text
replay2:1376   ✓ 录制 single-turn-qa: 1 轮（single-turn + no-tool），自验通过
replay2:2704   ✓ 录制 design-clarification: 1 轮（single-turn + no-tool + design-clarification），自验通过
replay2:5209   ✓ 录制 read-fixture: 2 轮（Read + tool-result-backfill），自验通过
replay2:7765   ✓ 录制 write-file: 2 轮（Write + tool-result-backfill），自验通过
replay2:10350   ✓ 录制 bash-echo: 2 轮（Bash + tool-result-backfill），自验通过
replay2:14082   ✓ 录制 multi-turn-followup: 3 轮（multi-turn + Read + tool-result-backfill），自验通过
replay2:17825   ✓ 录制 read-then-write: 3 轮（Read + Write + tool-result-backfill），自验通过
replay2:21522   ✓ 录制 read-duplicate: 3 轮（Read + read-dedupe + tool-result-backfill），自验通过
replay2:21523 snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
replay2:21524 record=0
~~~

~~~text
syncFinal:1 [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=9ba499db57，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
~~~

checks began on 18f18000f. Typecheck ran across the escape-only cleanup. lint and final reran on a7b84ac5c.

~~~text
checks:1 npx eslint src/host/agent/runtime/foregroundDraftDeletion.ts src/host/agent/runtime/foregroundDenialHandoff.ts tests/unit/agent/runtime/foregroundDraftDeletion.intent.test.ts
checks:4   176:50  warning  Unnecessary escape character: \[  no-useless-escape
checks:6 ✖ 1 problem (0 errors, 1 warning)
checks:8 exit=0
checks:9 node scripts/host-chinese-error-ratchet.mjs
checks:10 [host-chinese-error-ratchet] 扫描 602 个 host 源文件
checks:11 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
checks:12 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
checks:13 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
checks:14 exit=0
checks:15 node scripts/attention-budget-ratchet.mjs
checks:16 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
checks:17 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
checks:18 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
checks:19 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
checks:20 exit=0
checks:21 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
checks:22 docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
checks:23 exit=0
checks:24 npm run typecheck
checks:26 > code-agent@0.35.0 typecheck
checks:27 > node node_modules/typescript7/bin/tsc --noEmit
checks:29 exit=0
~~~

~~~text
lint:1 eslint=0
~~~

## 真实运行

No external requests or device checks in this public-only round. ZH allow, ZH deny, EN allow, held-out and negative classifier requests all have zero attempts. No route rate, UI naming assessment, approvals, transcripts or screenshots. Earlier live records remain scoped to the builds they cite.

## 任务书缺什么、我假设了什么

The handoff receives the verbatim request and refused tools. There is no authoritative user operation list from the classifier. The local comparison retains file occurrences and checks the full follow-up against the known action grammar. An unrecognized independent instruction may retain the ordinary plan. Single-file idioms still rely on the two shared signals. The tests inject those signals and never execute the input commands. No authorization or denial rule changed.
