# N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE

## 验收条件对照

Cloud Linux, Node v24.22.3, Vitest 5.1.2, SQLite via better-sqlite3 13.0.3. Local run IDs below are archive filenames. [Open the archive](./N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE/). Numbers after filenames are 1-based lines. The run date in the worker logs is UTC 2027-01-01.

- B = fetched origin/main `3ebb299f0bf6044cf6f9550d723f0e2618df8f5e`. `existing.txt:6720-6722` ran the thirteen existing suites with B production code, 215 passed. The test-only commit landed while that run was in progress.
- R = `2a6adaaa649a18707eba89e2730ec3e196cf5de2`, B plus the new test. `baseline.txt:338-388` reproduces the missing stored reason.
- G = `16cf33cfc7fd84e99f6453747a3f06805d4f0710`, R plus the storage fix. `fixed.txt:332-334` and the restored run below cover G. Only evidence follows G. No CI job result is claimed.

### ebd70db425cd61a0 [①] visual,storage,test

> ① 覆盖 N-FIX-FULL-ACCESS-STILL-PROMPTS：在最新 origin/main 跑通 bypassPermissions（spawn_agent/pip/venv/工作区外 Write 不弹审批、硬拦仍弹）与无人值守 forceConfirm 落库/超时降级测试，核对设置页文案并归档原始输出与截图

> ① Covers N-FIX-FULL-ACCESS-STILL-PROMPTS: on the newest origin/main, run through the bypassPermissions tests (spawn_agent / pip / venv / Write outside the workspace raise no approval, the hard stops still do) and the unattended forceConfirm ledger / timeout-refusal tests, check the settings page copy, and archive raw output and screenshots.
>
> ①a Tests: `tests/unit/permissions/fullAccess.test.ts`, `tests/unit/agent/fullAccessHeadlessChain.test.ts`, `tests/unit/agent/subagentFullAccessHomeWrite.test.ts`, `tests/security/skillToolBoundaryFullAccess.test.ts`, `tests/security/protectedWritePaths.test.ts`, `tests/unit/permissions/unattendedClamp.test.ts`, `tests/unit/permissions/unattendedApprovalDegrade.test.ts`, `tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts`, `tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts`, and the new file.
>
> ①b Live, released steps: the presentation-and-minutes task and the virtual-environment task below. Path proof: `permission_decisions` rows that allow `spawn_agent` or `delegate_task`, the Bash `venv` and `pip install` calls and a Write inside home but outside the workspace; and for these sessions 0 `Approval request raised` lines, 0 `permission_request` frames, 0 `pending_approvals` rows. Show `ls -la` of the results.
>
> ①c Live, kept stop: the outside-home task below. Quote the `Approval request raised` line with `reasonCode: 'file_write_outside_home'`, screenshot the card in zh and en, deny it, show that the file does not exist.
>
> ①d Live, nobody there: send the outside-home task in a new session, end only the client connection once the card exists, and do not answer. Quote the `pending` row, the dry-run notice and, after the real 30 minutes, the same row as `rejected` with its feedback. Do not shorten the constant. If the run does not detach, paste the log lines that show why and report the gap.
>
> ①e Settings: screenshot the Full access row and its description in zh and en, and compare each named exception with ①a. Copy that promises more or less than the tests show is a defect under ④.

**Passed ①a, hermetic-protocol.** B `existing.txt:6171,6446-6450,6659-6662,6717-6718` records the four releases, protected settings, outside-home targets including symlinks, multi-target Bash, mail and control modes. The classification and executor assertions at `tests/unit/permissions/fullAccess.test.ts:71-95` check no request and one dispatch versus one forced request and no dispatch. The dispatch itself is stubbed there. B `existing.txt:149-156` covers inheritance.

**Passed ①e, real-runtime settings only.** B web build, default selected, Full access available. Original [zh](./N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE/settings-zh.png) and [en](./N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE/settings-en.png) show the row centered in Permissions & security. Read-back in `settings.txt:1-4,5-8`. Both languages list protected settings (6449-6450), outside home (6659-6661) and outbound sends (6662). The direct send case uses mail. Message coverage is static at `src/host/tools/fileWriteClassification.ts:205` and `src/host/tools/externalSideEffect.ts:31-52` for recognized outbound messages. No copy discrepancy observed.

**Unrun ①b–d.** No dogfood sessions, decision counts, card denials, filesystem listings, disconnect or wall-clock deadline observations. See 真实运行.

### 97690b98352fcf2e [②] visual

> ② 覆盖 N-FIX-FIX-FG-HANDOFF-TITLE-TRUNCATED-GENERIC-SHORTNAME-REALR-REST1-SCOPE-OUTCOME（PR#4813）：在最新 origin/main 无头跑通同轮自动交接允许/拒绝两轮，归档 fg-handoff 原行、审批记录、草稿前后状态与后台卡截图

> ② Covers N-FIX-FIX-FG-HANDOFF-TITLE-TRUNCATED-GENERIC-SHORTNAME-REALR-REST1-SCOPE-OUTCOME (PR#4813): on the newest origin/main, run the same-turn automatic handoff headless in two rounds, allow and deny, and archive the raw fg-handoff row, the approval records, the draft's state before and after, and screenshots of the background card.
>
> ②a Allow (one zh run, one en run) and ②b Deny (one zh run, one en run), each in a fresh ordinary chat. Path proof, all from the same session: the foreground Bash call refused with `TOOL_DISABLED_FOR_RUN`; the handoff log line; the `tool_execution_events` row of `delegate_task` whose `params_json` has a `lane_key` starting `fg-handoff:`, a plan that names only the draft, and a readable short name; the approval request, API response and `permission_decisions` row; `ls -la` and `shasum -a 256` of the draft before, while the card waits, and after.
>
> Allow: the draft is gone, `leftoverCount` is 0, and only then the card shows done. Deny: same hash, the task is `failed`, the card shows not finished, and the chat does not say the draft was deleted. Screenshot the background card while waiting and at the end of every run.
>
> Tests: `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts`, `tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts`.

**Passed tests, hermetic-protocol.** 30 naming and 82 gate cases including rejection of unsupported plans. See the case index below. **Unrun ②a/b** in both languages. No draft transition, approval response, handoff row, settlement or background screenshot observed.

### 4ff0a6237cf43326 [③] visual

> ③ 覆盖 N-SUBAGENT-APPROVAL-BUBBLE-UP：在最新 origin/main 跑通子代理策略硬拒场景，归档主界面清晰展示拒绝原因（策略名+原因）的原始截图与运行日志

> ③ Covers N-SUBAGENT-APPROVAL-BUBBLE-UP: on the newest origin/main, run the scenario where a helper is refused outright by policy, and archive the original screenshot of the main UI clearly showing the refusal reason (policy name + reason) and the run log.
>
> Read this with the owner decision in Background C: on screen, the plain concrete reason and no policy name; the policy name + reason are proven from the ledger and log. Path proof: the `spawn_agent` call and the helper's Bash result tied by `parentToolUseId` in `run-N.sse`; the `permission_decisions` row with `history_outcome` `policy-deny` and, in `trace_json`, rule `subagent_policy` with `policyName`; the server warning with `policy` and `reason`; no approval card for that command. One zh and one en run, each with a screenshot where the refused command and the reason are readable together.
>
> Tests: `tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts`, `tests/unit/services/sessionLedgerProjection.test.ts`.

**Passed tests, hermetic-protocol.** B `existing.txt:5979-5997`, including zh/en blocked command and diagnostic preset at 5988-5989, ledger projection at 5979. **Unrun live zh/en.** No command issued, no parent linkage, policy-deny row, log or main UI capture. Option C governs acceptance.

### 1fa8179dec95764e [④] test

> ④ 如任一场景在最新 main 失败，直接修复并补回归测试

> ④ If any scenario fails on the newest main, fix it directly and add a regression test.
>
> Show the failure with raw output and name the cause first. Make the smallest fix at the shared source, add a test that is red without it, rerun the scenario. Never loosen a default, a kept prompt or an existing assertion. A route miss, provider slowness, model wording or a system-sandbox refusal after an automatic approval is recorded, not fixed here. List every production file touched with the reason and regression range. If nothing fails, write "no defect found" and leave production code unchanged.

**Failed on B production, fixed on G.** The request carried the outside-home reason. The shared serializer copied forceConfirm but discarded reasonCode. R `baseline.txt:338-388` failed (a) and (b) with the same missing JSON field at lines 347 and 371.

```text
-   "reasonCode": "file_write_outside_home",
      Tests  2 failed | 2 passed (4)
```

G `src/host/agent/approvalLedgerRow.ts:88` copies the supplied code into the attended and parked JSON payload. `src/shared/contract/pendingApproval.ts:96` types it as optional for existing rows. No schema migration, authorization change or new model input. Regression range B → R → G. `fixed.txt:332-333` shows 4/4.

The exploratory version in `initial.txt` also expected a Full access code on the scheduled request. That assumption was incorrect. `src/host/permissions/modes.ts:840-842` clamps it to acceptEdits. Case (c) checks the forced protected write and identical timeout outcome. No existing assertion was changed.

## 反向变异

> ⑤ Reverse mutation, from backup copies: (i) let `fullAccessFileWriteReason` return nothing for targets outside home, so cases (a) and (b) of the new test go red; (ii) make the 30-minute branch of `parkApproval` use the 24-hour limit, so the refusal assertions go red. Paste the raw red lines under `## 反向变异`, restore from the backup (not `git checkout -- <file>`), paste green.

**Passed fault-injection on G.** Copied both sources to a temporary backup, replaced one branch at a time, copied back after each run and checked both with cmp and git diff. See `mutations.txt:1-28` for patches and restored hashes. The constant stayed intact. Each mutation ran `npx vitest run --reporter=verbose tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts`.

(i) `outside.txt:97,165,313,327`. The ordinary write went through early in (a,b). The scheduled and inside-home controls passed.

```text
Error: Write finished before approval: success=true
      Tests  2 failed | 2 passed (4)
```

(ii) `deadline.txt:104,187,264,346-347,370-371,394-395,411`. All forced rows remained pending. The ordinary write passed.

```text
-     "status": "rejected",
+     "status": "pending",
      Tests  3 failed | 1 passed (4)
```

Restored G, same four cases plus 13 existing suites, `restored.txt`

restored.txt lines 149, 231, 307, 375, 7047–7048

```text
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (a) detached outside home refuses after 30 minutes 1379ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (b) detach after card outside home refuses after 30 minutes 1651ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (c) unattended protected settings refuses after 30 minutes 825ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (d) detached inside home writes without a request or row 1412ms
 Test Files  14 passed (14)
      Tests  219 passed (219)
```

## 真实运行

> ⑥ Expected gain: a user on Full access is asked only for the kept exceptions and never left hanging when away, sees a background delete as done only when the file is gone, and reads why a helper's step was refused — proven by the live runs in ①–③ with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots archived.

**Partial.** Settings run B, `cloud.txt:9-17`, `settings.txt:1-8`. Ran `npm run build:renderer`, `npm run build:web`, then `WEB_HOST=127.0.0.1 WEB_PORT=23769 node dist/web/webServer.cjs` with isolated HOME, CODE_AGENT_HOME, CODE_AGENT_DATA_DIR, E2E mode and hot updates disabled. First server launch lacked pty.node. Rebuilt with `npm rebuild node-pty` and relaunched. Playwright used system Chromium, set language via /api/settings before each navigation, opened Ctrl+Comma, matched the localized tab and row, read the visible text and saved original 1520×1080 screenshots. No model or provider involved. `cloud.txt:18-27` shows the server stopped and no live browser or Playwright process. PID 1 retained exited Chromium children in Z state.

**Unrun dogfood.** `node ~/work/fleet-console/mini/bin/neo-realrun.mjs` unavailable, model/provider unavailable, fixtures absent (`cloud.txt:4-8`). No SSE, request JSON, database snapshots, real notice, API responses, run log or task screenshots exist for these scenarios. No auto-approval. Approved/denied card list is empty because no dogfood run started. No claim of zero prompts in a live session.

UI naming defects: No raw command, internal path, tool identifier or untranslated internal state in either settings row. The adjacent Chinese inheritance section uses “子 Agent” and “Agent”. The chat and task cards remain unreviewed.

## Acceptance self-check

- [x] ①a, ② and ③ named tests, ①e settings, ④ regression and ⑤ both mutations. Full per-case names, negative inputs and outcomes are at the verbose lines below.
- [ ] ①b–d live tasks and 30-minute wall clock, ②a/b zh/en, ③ zh/en, ⑥ live proof.
- [ ] Mini focus, private fast gate, CI on delivered HEAD. No CI coverage inferred.

### SQLite write and read-back

G `tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts:69-149` runs ToolExecutor → OrchestratorPermissionIsland, no parent tool call. SQLite key is pending_approvals.id. A direct SELECT counts all rows. getById reads payload_json and feedback. Assertions check exactly one notice with dedupeKey equal to id, pending at 1,799,999 ms after parking, rejected at 1,800,000 ms with UNATTENDED_APPROVAL_TIMEOUT, failed execution and absent target. Only the notification service is mocked in this file. These are fake timers.

| Input | G request ID | Observed vs expected | fixed.txt |
|---|---|---|---|
| a, detached outside home | perm-19304fa0-0741-4dd1-bf8f-3f459d5ffdea | Forced with file_write_outside_home, timed out as expected | 82–104 |
| b, outside home then detach | perm-ff3e4cd4-f72e-4c56-b817-9563ca4259aa | Same ID across 15 s watchdog and timeout, same reason | 159–186 |
| c, unattended .git/config | perm-ea48736c-f0bd-4c26-b091-bd1fb68c36c6 | Forced despite acceptEdits, timed out as expected | 239–262 |
| d, ordinary home write | none | Read back minutes, no request, notice or row | 303–330 |

### Local commands and outputs

`existing.txt` and `restored.txt` used `npx vitest run --maxWorkers=2 --reporter=verbose` with the files below, excluding the new test in existing. `initial.txt:414`, `baseline.txt:388` and `fixed.txt:333` used the single-file command under ⑤. Line ranges below include intervening host output. Each ✓ line identifies a passing case. The named source file at G contains its complete input and assertions.

| Test file | Passed | B existing.txt | G restored.txt |
|---|---:|---|---|
| `tests/security/protectedWritePaths.test.ts` | 12 | 5008–5009, 5269–5270, 5491–5492, 5816–5818, 5916–5917, 5978 | 2608–2609, 2869–2870, 3091–3092, 3382–3383, 3512–3514, 3575 |
| `tests/security/skillToolBoundaryFullAccess.test.ts` | 21 | 3274–3276, 3646–3650, 4135–4141, 4552–4557 | 3931–3932, 4297–4300, 4576–4580, 5119–5125, 5303–5305 |
| `tests/unit/agent/fullAccessHeadlessChain.test.ts` | 5 | 149, 153–156 | 3591, 3599–3600, 3604–3605 |
| `tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts` | 82 | 22–49, 56–87, 94–101, 132–145 | 5357–5382, 5389–5424, 5431–5436, 5467–5480 |
| `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts` | 30 | 1344–1346, 1653–1669, 1688, 1756–1757, 2083–2089 | 5593–5597, 5706–5711, 5874–5882, 5968–5970, 6264–6269, 6302 |
| `tests/unit/agent/subagentFullAccessHomeWrite.test.ts` | 6 | 13, 17–21 | 691, 766, 952–955 |
| `tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts` | 12 | 5986–5997 | 7015–7026 |
| `tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts` | 13 | 366, 528, 607, 819, 977, 1126, 2094, 2259, 2437, 2710, 4562, 4734, 4793 | 540, 690, 771, 960, 1115, 1264, 1410, 1563, 1737, 2004, 2159, 2319, 2378 |
| `tests/unit/permissions/fullAccess.test.ts` | 12 | 6171, 6446–6450, 6659–6662, 6717–6718 | 6464, 6689–6691, 6742–6743, 6770, 6903, 7008–7011 |
| `tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts` | 4 | new | 149, 231, 307, 375 |
| `tests/unit/permissions/unattendedApprovalDegrade.test.ts` | 5 | 6013–6017 | 7041–7045 |
| `tests/unit/permissions/unattendedClamp.test.ts` | 7 | 6022–6028 | 7034–7040 |
| `tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts` | 3 | 202–204 | 2379, 2396–2397 |
| `tests/unit/services/sessionLedgerProjection.test.ts` | 7 | 5979–5985 | 7027–7033 |

G `checks.txt:1-20`, `security.txt:5-6`. Security overlaps targeted tests. Counts are separate.

```text
npx eslint tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts src/host/agent/approvalLedgerRow.ts src/shared/contract/pendingApproval.ts
exit=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
npx vitest run --maxWorkers=2 tests/security
 Test Files  20 passed (20)
      Tests  636 passed (636)
```

## 任务书缺什么、我假设了什么

The cloud override maps the mini archive to the tracked directory beside this report. Home prefixes are replaced with ~ and trailing whitespace stripped for git. No state.json. [SHA-256 manifest](./N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE/sha256.txt) covers the raw files. The first npm ci encountered mirror HTTP 403. Used the cloud bootstrap fallback `npm ci --ignore-scripts --replace-registry-host=always --no-audit` and `npm run rebuild-native:system`.

The once-only repository-root probe `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` returned MISSING (`cloud.txt:2-3`).

NOT_RUN gates:fast / private-inputs / mini

`python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/permissions tests/security tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts tests/unit/agent/fullAccessHeadlessChain.test.ts tests/unit/agent/subagentFullAccessHomeWrite.test.ts tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/services/sessionLedgerProjection.test.ts` unavailable (`cloud.txt:5`). No renderer, interaction behavior or model-visible prompt changed. Swarm E2E, design, copy and prompt receipt generation do not apply to the storage-only change. Full downstream gate and human review remain pending.
