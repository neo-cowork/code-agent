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

## PR #5559 rework · archive integrity

Tested commit `e2fe3a7e97b68f5386e3035c3078f86c320a2b77`, parent `edfe6fdcd276a74f54ac5af9a0fdb7c4575806d8`. Fetched main is still B above. Linux Node v24.22.3. Only tests and this appendix changed in rework. Run IDs below identify the embedded raw output in this file. Line numbers are one-based.

**Acceptance self-check**

- Passed R2-green. The collector list ends mid-path. I used all 14 original files named by `sha256.txt:1–14` including both PNGs. `tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts:154–172` requires a regular manifest, a nonempty regular file for each fixed name and one matching SHA-256 entry. This proves integrity against the committed manifest. Visual state and copy remain documented under ①e.
- Passed ①a / ② / ③ public suites and ④ regression. Same inputs and assertions as the G table above. The four SQLite cases still use fake time. No new production defect found. The ⑤ controls above still apply. See R2-green for individual outcomes.
- Failed as intended R2-red. The four SQLite cases were excluded only by the archive filter. The restored run includes them.
- Unrun ①b–d, live ② and ③, ⑥ and mq-focus.py remain pending on mini. The same one-time probe from the previous section returned `MISSING` in this workspace. NOT_RUN gates:fast / private-inputs / mini. CI and downstream checks pending. No UI code changed, no browser E2E required. This rework started no browser, Playwright or web server.
- Bootstrap recovered from `getaddrinfo EAI_AGAIN api.nuget.org` during ONNX installation using the repository cloud install with scripts disabled and `npm run rebuild-native:system`. A preliminary CLI invocation failed before collection because --silent consumed the filename. R2 uses --silent=true.

### 反向变异 · R2-red

Backed up settings.txt, appended one LF without updating the manifest and ran the archive group. Only settings.txt failed. Expected in the diff is the digest computed from the changed bytes. Received is the original manifest entry. Restored from the backup and checked all 14 files with `sha256sum -c sha256.txt` before R2-green.

```text
npx vitest run --reporter=verbose --silent=true tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts -t 'Permission and handoff evidence archive'

 RUN  v5.1.2 /workspace/code-agent

 ↓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (a) detached outside home refuses after 30 minutes
 ↓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (b) detach after card outside home refuses after 30 minutes
 ↓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (c) unattended protected settings refuses after 30 minutes
 ↓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (d) detached inside home writes without a request or row
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for baseline.txt 17ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for checks.txt 2ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for cloud.txt 2ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for deadline.txt 4ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for existing.txt 3ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for fixed.txt 4ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for initial.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for mutations.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for outside.txt 4ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for restored.txt 3ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for security.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings-en.png 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings-zh.png 1ms
 × tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings.txt 19ms
   → expected [ Array(1) ] to deeply equal [ Array(1) ]

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings.txt
AssertionError: expected [ Array(1) ] to deeply equal [ Array(1) ]

- Expected
+ Received

  [
-   "d8fdc44381effac2f1bbfed5e116aab13b7378a2374d1e9d814847a02242ec98  settings.txt",
+   "4e44720dbc63cce37a3c7751cfdff732102ebc3d037c1132e43edaf82f40eacd  settings.txt",
  ]

 ❯ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts:170:64
    168|     const digest = createHash('sha256').update(bytes).digest('hex');
    169|     const entries = readFileSync(manifest, 'utf8').split(/\r?\n/);
    170|     expect(entries.filter(line => line.endsWith(`  ${name}`))).toEqual…
       |                                                                ^
    171|   });
    172| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 13 passed | 4 skipped (18)
   Start at  05:03:02
   Duration  32.60s (transform 72%, import 27%)

exit=1
```

### R2-green · restored verbose run

Case locations in this report include intervening output. Archive L488–501, forced Write L476–487, foregroundDenialHandoff L286–412, subagentToolRuntime.pipelineGate L459–470, sessionLedgerProjection L452–458. R2-red mismatch L241–254, restored total L515, local checks L529–564.

```text
npx vitest run --maxWorkers=2 --reporter=verbose --silent=true tests/security/protectedWritePaths.test.ts tests/security/skillToolBoundaryFullAccess.test.ts tests/unit/agent/fullAccessHeadlessChain.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts tests/unit/agent/subagentFullAccessHomeWrite.test.ts tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts tests/unit/permissions/fullAccess.test.ts tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts tests/unit/permissions/unattendedApprovalDegrade.test.ts tests/unit/permissions/unattendedClamp.test.ts tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts tests/unit/services/sessionLedgerProjection.test.ts

 RUN  v5.1.2 /workspace/code-agent

 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > writes ordinary home-directory minutes directly through SubagentExecutor.execute with zero asks 1004ms
 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > covers synchronous spawn_agent, AgentSpawn, and Task foreground child writes outside workspace with zero asks 3456ms
 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > drives detached runBackgroundSubagent and the local file-writer/alias matrix outside CWD with zero asks 2343ms
 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > retains approval in default mode and for narrowed children without writing before approval 203ms
 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > retains confirmation for protected paths, out-of-home targets, symlinks to retained targets, multi-target escapes, external sends, and explicit tools.always_confirm 873ms
 ✓ tests/unit/agent/subagentFullAccessHomeWrite.test.ts > Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT) > preserves policy denials, workspace write boundaries, and legitimate task-output grants 666ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > names the task after the earlier request and carries the current page into the prompt 733ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > preserves the exact handoff prompt when the parked window is absent 19ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > preserves the exact handoff prompt when the parked window is reclaimed 10ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 用命令行数一下 ~/Downloads 里有几个 PDF 文件 28ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 继续之前，先帮我抓一下 https://example.com/news 的标题 29ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 继续帮我数 PDF 7ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: continue counting PDFs 16ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 我已经登录了，先帮我数 PDF 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 好了继续吧，再数一下 PDF 14ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: I'm done, please count the PDFs 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 好，帮我数 PDF 10ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > hands off a new request independently while keeping the parked window: 嗯，帮我数 PDF 10ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 好 12ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 嗯 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for  好！  8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 嗯。 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for done, continue 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 登录好了 16ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 我登录好了 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 已经登录了 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 我已经登录了 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for 好了继续吧 15ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for ok 继续 24ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for I'm done 10ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > resumes the parked page for done, please continue 14ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff after a browser window was parked > refuses a shell fetch from the spawned task before approval or dispatch 46ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > FB-3752 first message with background capability stats, en UI: Count the lines in notes.txt with wc -l. 48ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > FB-3752 first message with background capability stats, en UI: 请统计工作区里笔记文件的行数。 22ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > FB-3752 first message with background capability stats, zh UI: Count the lines in notes.txt with wc -l. 14ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > settles a refused delegation with English step copy and Chinese model guidance 2ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > ExcelAutomate read：拒绝后同一轮交给 delegate_task，或工具被放行 18ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > ExcelAutomate non-read：拒绝后同一轮交给 delegate_task，或工具被放行 20ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > Bash：拒绝后同一轮交给 delegate_task，或工具被放行 19ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > browser：拒绝后同一轮交给 delegate_task，或工具被放行 31ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > computer_use：拒绝后同一轮交给 delegate_task，或工具被放行 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > screenshot：拒绝后同一轮交给 delegate_task，或工具被放行 12ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > 前台被打回的 ExcelAutomate automate run_macro 原样带进后台任务 16ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > 前台被打回的 ExcelAutomate edit 原样带进后台任务 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > 前台被打回的只是 Excel 可用性检查：不把检查交给后台任务，改叫它直接做请求要的那一步 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > Bash 被打回时不附 Excel 调用 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > bypassPermissions session > Bash: handed off, sealed with the handed-off code, not TOOL_DISABLED_FOR_RUN 18ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > bypassPermissions session > non-read ExcelAutomate: handed off, sealed with the handed-off code, not TOOL_DISABLED_FOR_RUN 7ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > bypassPermissions session > a same-batch sibling skipped by the handoff is also sealed as handed off 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > bypassPermissions session > failed handoff keeps TOOL_DISABLED_FOR_RUN 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > plan-exit fallback does not hand off 4ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > role boundary does not hand off 5ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > unattended turn does not hand off 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > non-foreground face does not hand off 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > uses the run-scoped executor workspace when the runtime has no project scope 13ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > hands the workbench tool scope and execution intent to the background task 17ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > English words fill exactly 48 columns with single spaces 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > pure chinese prompt without a clause boundary cuts at 24 after removing filler 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > mixed zh/en prompt keeps single spaces around latin words 18ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > newlines, tabs and space runs collapse to single spaces without edge spaces 15ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > keeps whole words without trailing spaces in Weekly sync notes for q 403 review please 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > keeps whole words without trailing spaces in Weekly sync notes for q 403 review please today before noon 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > 明天上午 9 点提醒我交报告。请用 Bash 工具执行多行 osascript（heredoc）建提醒 → 明天上午 9 点提醒我交报告 5ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > 明天上午 9 点提醒我交报告。不用再确认，直接用 Bash 工具执行多行 osascript（heredoc）建提醒。 → 明天上午 9 点提醒我交报告 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > Remind me at 9 tomorrow morning to hand in the report. Do not use Bash. → Remind me at 9 tomorrow morning to hand 5ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > handoff title keeps word spaces > 。请用 Bash 工具建提醒 → 。请用 Bash 工具建提醒 40ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > delegate handler failure keeps the guidance path and the pending reply 14ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > a follow-up handoff of the same deliverable does not start a second background task 25ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > no-folder session through settleForegroundToolDenial > hands off in the same turn when the workspace is planned session folder under the default work root 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > no-folder session through settleForegroundToolDenial > hands off in the same turn when the workspace is the default work root itself 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > no-folder session through settleForegroundToolDenial > queues the task when the shared task pool is already full, instead of asking a question nobody answers 8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > no-folder session through settleForegroundToolDenial > keeps the guidance path when delegate_task answers ok without creating a task 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > foreground narrowing gate > no-folder session through settleForegroundToolDenial > does not report a handoff when the task fails while it is being launched 17ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits AskUserQuestion {"question":"Which cover?"} with the expected visibility before dispatch 15ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits ask_user_question {"question":"Which cover?"} with the expected visibility before dispatch 32ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits ProposeVideoOps {"mode":"t2v","prompt":"A coffee promo","durationSec":5} with the expected visibility before dispatch 5ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits ProposeSlidesOps {"topic":"Coffee launch","illustrate":true} with the expected visibility before dispatch 3ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits ProposeSlidesOps {"topic":"Coffee launch","illustrate":false} with the expected visibility before dispatch 3ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > background question visibility > persists and emits Read {} with the expected visibility before dispatch 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > channel guest refusal after the retries run out > tells a Chinese guest why, who can unlock it, where in Settings, and their own user ID 4ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > channel guest refusal after the retries run out > gives an English guest the same reason and next step in English 2ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said FB-3552 zh 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said 别交给后台 4ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said 别交给后台任务 8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said 不要放后台 7ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said 就在这里做 4ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > does not hand off when user said en refusal 4ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.gate.test.ts > user declined background through settleForegroundToolDenial > honors earlier session refusal, flips back on 交给后台做, and preserves default handoff 49ms
 ✓ tests/unit/agent/fullAccessHeadlessChain.test.ts > full access, walk away: session mode → sub-agent inheritance → zero ordinary approvals > (a) the production handler persists bypassPermissions for the session 13ms
 ✓ tests/unit/agent/fullAccessHeadlessChain.test.ts > full access, walk away: session mode → sub-agent inheritance → zero ordinary approvals > (b)(c) a spawned child inherits bypassPermissions and Bash / outside-workspace Write raise no ordinary approval 2587ms
 ✓ tests/unit/agent/fullAccessHeadlessChain.test.ts > full access, walk away: session mode → sub-agent inheritance → zero ordinary approvals > (b2) the 成品都存到同一目录 directive grants the same output directory, and expires with the task 138ms
 ✓ tests/unit/agent/fullAccessHeadlessChain.test.ts > full access, walk away: session mode → sub-agent inheritance → zero ordinary approvals > preserves bypassPermissions auto-approval through the real executor without forceConfirm cards 291ms
 ✓ tests/unit/agent/fullAccessHeadlessChain.test.ts > full access, walk away: session mode → sub-agent inheritance → zero ordinary approvals > preserves acceptEdits auto-approval through the real executor without forceConfirm cards 38ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (a) writes one ledger-faithful row at raise time 2688ms
 ✓ tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts > unattended parked approval 30m degrade timeout banner retraction (real SQLite + notificationService + useCronOsNotification) > ① Unattended parked approval sends a needs_input banner whose dedupeKey equals its requestId 2388ms
 ✓ tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts > unattended parked approval 30m degrade timeout banner retraction (real SQLite + notificationService + useCronOsNotification) > ② After UNATTENDED_PARKED_APPROVAL_DEGRADE elapses the approval is settled as a timeout: verdict denied (denialSource timeout), pending_approvals row status rejected with resolved_at set, and it is still pending one millisecond earlier 2457ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (a2) a foreground raise carries no backgroundLane mark on the event 2520ms
 ✓ tests/unit/permissions/unattendedParkedDegradeRetract.realSqlite.test.ts > unattended parked approval 30m degrade timeout banner retraction (real SQLite + notificationService + useCronOsNotification) > ③ The same dedupeKey is retracted exactly once, the renderer reports reason=retract with retractedIds containing the original notification id, and an unrelated pending approval is neither settled nor retracted 3794ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > emits and persists the background requester for an app launch 3619ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (b) allow settles the mirror 1847ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (b) deny settles the mirror 2654ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (b) drain settles the mirror 2507ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > takes the first non-empty description and removes the path and filler from the Chinese title 182ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (b) supersede settles the mirror 4001ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > uses the Chinese title without 把 when no description is provided 27ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > uses whole English words without a path when the UI is English 22ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > uses the localized empty title and short name in zh 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > uses the localized empty title and short name in en 23ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Could you open notes from /tmp/project/notes.md? Then archive them 10ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Can you review notes under ./project/notes.md 17ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Help me copy notes to X:\docs\notes.md 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in PLEASE read notes in https://example.org/meeting 8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Move notes from `~/Meeting drafts/current.md` into the archive 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in What time is it on the server? Use Bash to save it into server-time.txt in the workspace, then convert it to London and New York time for me. 12ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Review all pending project documents in THE archive before Friday 8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in 整理ＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡＡ文件 13ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Check which account to sign in 6ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Review weekly notes andsummarizeeverythingbeforefriday 8ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in 麻烦 将草稿 ./draft.txt 移走、再把会议纪要整理成一份简短的周报发出来 12ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > cleans path and clause boundaries in Review weekly notes andsummarizeeverything 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > retains the Chinese action in a mixed-language title: 帮我用Python写一个脚本把所有的图片批量压缩到一半大小并保存 9ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > retains the Chinese action in a mixed-language title: 帮我用 Python 写一个脚本把所有的图片批量压缩到一半大小并保存 11ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > retains the Chinese action in a mixed-language title: 整理项目说明文档并核对所有示例里的Internationalization配置 30ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > skips a generic handoff description and names the action in the title 24ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > same-turn foreground handoff naming > keeps the action and object from an English description with an article 16ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > scopes a probe-first draft deletion handoff 18ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > rejects a summary-only child and its success claim while the draft survives 87ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > does not approve a denied delete or count it as completed 31ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > completes an approved successful delete with English naming 26ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > preserves an independent task error before a delete attempt 14ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > does not claim an unrelated planning row with the same generic draft title 22ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > keeps ordinary handoff for conflicting targets 13ms
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > draft deletion through foreground denial and delegate admission > binds the objective before queue release and reuses only the same target 114ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (b) timeout settles the mirror 2660ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (c) parking after detachment replaces the same row 2813ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (d) boot preserves an unanswered row and allow settles it once 2285ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + built-in skill: a command and a file write outside its allowed tools run without any approval 674ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + the real built-in /ppt boundary from the skill resolver: a tool the deck skill does not list runs without approval 59ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + project skill: an out-of-boundary call still asks with the skill boundary reason 77ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + user skill: an out-of-boundary call still asks with the skill boundary reason 29ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + plugin skill: an out-of-boundary call still asks with the skill boundary reason 59ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + library skill: an out-of-boundary call still asks with the skill boundary reason 24ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + cloud skill: an out-of-boundary call still asks with the skill boundary reason 27ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + a project skill boundary built by the skill resolver still asks 36ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > default mode: the built-in skill boundary still asks (only full access changed) 23ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > acceptEdits mode: the built-in skill boundary still asks (only full access changed) 26ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + built-in skill: a write outside home still asks through the normal file-write rule 38ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + built-in skill: a hard-denied command stays denied instead of becoming an approvable card 23ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > full access + a boundary without a source is treated as untrusted and still asks 29ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > builtin skill boundary + default mode: a hard-denied chmod 777 stays denied, no approval card 17ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > builtin skill boundary + bypassPermissions mode: a hard-denied chmod 777 stays denied, no approval card 15ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > project skill boundary + default mode: a hard-denied chmod 777 stays denied, no approval card 23ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > project skill boundary + bypassPermissions mode: a hard-denied chmod 777 stays denied, no approval card 32ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > plugin skill boundary + default mode: a hard-denied chmod 777 stays denied, no approval card 26ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > plugin skill boundary + bypassPermissions mode: a hard-denied chmod 777 stays denied, no approval card 37ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > safe command outside a project skill boundary in default mode: still exactly one boundary card 45ms
 ✓ tests/security/skillToolBoundaryFullAccess.test.ts > 完全访问档 × skill allowed-tools 边界（ADR-092） > safe command outside a project skill boundary in bypassPermissions mode: still exactly one boundary card 50ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (d) boot preserves an unanswered row and deny settles it once 1539ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > (e) mirrors a forced rule ask without a parent exactly once and settles it on denial 2166ms
 ✓ tests/unit/permissions/attendedApprovalLedgerMirror.realSqlite.test.ts > attended approval ledger mirror (real SQLite) > skips non-forced requests without a parent tool call 2366ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > Edit(**) allow 后写数据目录 settings.json 仍弹审批卡 63ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > Write / Edit / Append 三个写入工具都不能被 allow 放行受保护路径 53ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > 工作区 .git/config / .gitconfig / .npmrc 写入强制审批 70ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > 数据目录 policy / hooks / session-permission-modes / exec-policy 写入强制审批 111ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > Bash 重定向写 settings.json 若能提取目标则同样强制审批 90ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > 普通工作区文件仍可被 Edit(**) allow / 预批放行（熔断不得误伤） 88ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > 项目级 .code-agent 约束文件与用户级 permissions/mcp.json 写入强制审批 114ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > bypassPermissions 档仍确认项目及用户的受保护文件 172ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > bypassPermissions 档确认写入 Neo 设置文件 12ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > acceptEdits 档不能把受保护路径升成免确认 16ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > deny 不被受保护路径熔断遮蔽：chmod 777 与写 settings.json 同串仍硬拒且不可批 61ms
 ✓ tests/security/protectedWritePaths.test.ts > PROTECTED_WRITE_PATHS fuse > forbidden 不被受保护熔断遮蔽：exec-policy forbidden + 写 hooks.json 仍硬拒且不可批 372ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > projects only the subagent_policy step preset 6ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > 合并 6 路输入并按 at 升序排列 2ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > 归一化各 lane 的 kind/summary/refId 正确 4ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > cost 汇总透传 + laneCounts 计数正确 2ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > 同一时刻按泳道输入序稳定 tie-break（message 在 task 之前处理） 1ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > 单 lane 抛错只让该 lane 为空，其余 lane 完整（fail-safe 隔离） 2ms
 ✓ tests/unit/services/sessionLedgerProjection.test.ts > buildSessionLedger > 空输入产出空账（不抛） 1ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > allows development preset Bash `ls` (no path) through the pipeline gate and executes via the normal pipeline 114ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > forwards a non-auto-approved command that requires approval to context.permission.request 75ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > reports the blocked command in zh and records the preset only in diagnostics 13ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > reports the blocked command in en and records the preset only in diagnostics 4ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > limits the command summary to one line and 80 characters 4ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > handles the string denial for {"path":"/tmp/a.txt"} 3ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > handles the string denial for {} 2ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > never lets the classifier auto-approve an out-of-workspace temp-dir Write in strict mode 30ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > never lets the classifier auto-approve an out-of-workspace temp-dir Write in development mode 14ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > parks an out-of-workspace Write until approve once in strict mode 59ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > parks an out-of-workspace Write until approve once in development mode 55ms
 ✓ tests/unit/agent/subagentToolRuntime.pipelineGate.test.ts > subagent pipeline gate & approval bubble-up (N-SUBAGENT-APPROVAL-BUBBLE-UP-PIPELINE-GATE) > returns explicit refusal for a denied out-of-workspace Write without executing a substitute 14ms
 ✓ tests/unit/permissions/unattendedApprovalDegrade.test.ts > cron/heartbeat 停车审批 30 分钟降级拒绝 > detached foreground approval parks and denies after the shared bound (already pending=false) 41ms
 ✓ tests/unit/permissions/unattendedApprovalDegrade.test.ts > cron/heartbeat 停车审批 30 分钟降级拒绝 > detached foreground approval parks and denies after the shared bound (already pending=true) 14ms
 ✓ tests/unit/permissions/unattendedApprovalDegrade.test.ts > cron/heartbeat 停车审批 30 分钟降级拒绝 > cron 29:59 仍挂着，30:00 拒绝并带原因码与「未读取」指引；channel 30:00 仍挂着 6ms
 ✓ tests/unit/permissions/unattendedApprovalDegrade.test.ts > cron/heartbeat 停车审批 30 分钟降级拒绝 > 降级拒绝不写 run 终态码（run 不会被当失败、job 不会被自动停用），只留降级留痕 8ms
 ✓ tests/unit/permissions/unattendedApprovalDegrade.test.ts > cron/heartbeat 停车审批 30 分钟降级拒绝 > 对照：29 分钟批准照常放行且无降级留痕；10 分钟用户拒绝照旧 6ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (a) detached outside home refuses after 30 minutes 2295ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (b) detach after card outside home refuses after 30 minutes 1582ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > releases spawn_agent 66ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > releases Bash pip install requests 73ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > releases Bash python3 -m venv .venv 40ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > releases Write outside the workspace but inside home 31ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (c) unattended protected settings refuses after 30 minutes 1694ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps protected .git/config confirmation ahead of preapproval 45ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps protection when an atomic Write would replace a protected symlink 23ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps Write outside home confirmation ahead of preapproval 30ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps Write through a symlink that resolves outside home 41ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Full access forced Write (real SQLite) > (d) detached inside home writes without a request or row 1894ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for baseline.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for checks.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for cloud.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for deadline.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for existing.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for fixed.txt 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for initial.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for mutations.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for outside.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for restored.txt 2ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for security.txt 0ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings-en.png 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings-zh.png 1ms
 ✓ tests/unit/permissions/fullAccessForcedApprovalTimeout.realSqlite.test.ts > Permission and handoff evidence archive > matches the archived SHA-256 for settings.txt 0ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps confirmation if one of several Bash write destinations is outside home 147ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps mail_send confirmation ahead of preapproval 26ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > keeps the default workspace boundary for an in-home Write 15ms
 ✓ tests/unit/permissions/fullAccess.test.ts > Full access on the ToolExecutor permission path > preserves acceptEdits auto-approval for an ordinary out-of-workspace Write 12ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > 用户全局开 bypass 时，cron 会话解析为 acceptEdits（真险情回归） 3ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > 普通（有人值守）会话不受钳制，保持 bypass 1ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > unattended 会话即使显式设置 bypass（已审批）也被钳到 acceptEdits 1ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > 钳制只压 bypass：readOnly / default / acceptEdits 原样通过 2ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > clampUnattendedPermissionMode 纯函数语义 1ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > isUnattendedSession：bash OS 沙箱围栏据此判定，钳制档位不等于撤围栏（审出 MED） 0ms
 ✓ tests/unit/permissions/unattendedClamp.test.ts > 无人值守会话权限档钳制 > permissionModeAutoApproves：acceptEdits 只免确认写入，与 bypass 拉开差距（钳制不空转，审出 MED） 1ms

 Test Files  14 passed (14)
      Tests  233 passed (233)
   Start at  05:03:37
   Duration  127.95s (transform 42%, import 30%, tests 27%, environment 1%)

     Import  3083 modules were evaluated 20337 times · 75.31s total, 30% of tracked time
             ~27.00s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit=0
```

### R2-checks · local only, security overlaps targeted suites

```text
npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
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
npx vitest run --maxWorkers=2 tests/security

 RUN  v5.1.2 /workspace/code-agent


 Test Files  20 passed (20)
      Tests  636 passed (636)
   Start at  05:04:29
   Duration  44.45s (import 51%, transform 34%, tests 14%, setup 1%)

     Import  1509 modules were evaluated 12072 times · 39.72s total, 51% of tracked time
             ~15.14s faster with isolate: false — shared modules are evaluated once per worker instead of once per file
             learn more: https://vitest.dev/guide/improving-performance#test-isolation

exit=0
```
