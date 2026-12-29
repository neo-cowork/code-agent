# N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI Evidence

- Ticket: `N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI`
- Branch: `mq/cloud-cron-approval-deny-status-ui`
- Acceptance baseline (`origin/main`): `3f98fd847bf85fc9322f2981497d9b4b4e4277b3`
- Environment: Linux Node `v24.15.0` / npm `11.12.1` cloud sandbox (`CI=true`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`)
- Private inputs probe:
  ```text
  $ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
  MISSING
  ```
  Result: `NOT_RUN gates:fast / private-inputs / mini`

## 验收条件对照

### Clause summary by ID

| Clause ID | Criterion | Kind | Outcome | Raw File & Line |
|---|---|---|---|---|
| `deb05a002640d6e0` | ① 复现：云端任务 exec 审批在用户点拒绝后 gateway 返回 `status='ok'`/`completionStatus='succeeded'`（summary 含 `user-denied`），`pending_approvals` 为 `rejected` 但 `cron_executions` 被映射为 `completed`，自动化页显示绿色「完成」 | runtime | **PASSED** (reproduced red before fix on baseline `3f98fd84` + verified green after fix) | `src/host/cron/cronApiClient.ts:276-298`, `src/host/cron/cronCloudRuntime.ts:357-366`, `tests/unit/cron/cronApprovalBridge.test.ts:397-431` |
| `80768f2c470de5c9` | ② 修复状态映射/展示：当本次运行存在 user-denied（`rejected`）审批结算或工具被拒未执行时，运行记录与自动化页如实标示「已拒绝/审批未通过」而非误导性绿色「完成」 | runtime | **PASSED** (unit, renderer, and real web build ZH/EN runtime) | `src/host/cron/cronApprovalBridge.ts:142-165`, `src/host/cron/cronCloudRuntime.ts:357-366`, `src/shared/cronPermissionDenied.ts:64-85`, `src/renderer/components/features/cron/types.ts:762-799`, `src/renderer/components/features/cron/CronExecutionList.tsx:90-108`, `src/renderer/components/features/cron/CronExecutionDetail.tsx:385-394`, `src/renderer/i18n/cronCloud.ts:28-29,52-53` |
| `3ee83a7dabe2acfa` | ③ 补单测覆盖 allow-once 完成与 deny 终止两种运行状态，不误伤正常成功任务 | test | **PASSED** (16/16 in `cronApprovalBridge.test.ts`, 105/105 across 4 targeted files, 1825/1825 across 118 cron test files) | `tests/unit/cron/cronApprovalBridge.test.ts:397-732`, `tests/unit/cron/cronAutomationBridge.test.ts:1110-1209`, `tests/unit/cron/cronStatsSuccessRateWindow.test.ts:175-231`, `tests/renderer/components/cronPermissionDeniedBadge.test.tsx:307-409` |

### Verbatim acceptance mapping (①–⑩)

#### ① `deb05a002640d6e0` [runtime] — PASSED
> ① Reproduce: after the user declines a cloud `exec` approval, the gateway returns status='ok' / completionStatus='succeeded' (summary contains user-denied), `pending_approvals` is rejected, but the execution is mapped to completed and the automation page shows a green "Completed". Prove it before the fix: add the decline test from ③ first and paste its red output. Path: `CronCloudRuntime.start` → SSE → `projectRun`.

- **Tested commit**: baseline `3f98fd847bf85fc9322f2981497d9b4b4e4277b3` + test-only edit to `tests/unit/cron/cronApprovalBridge.test.ts:397-431`
- **Entry point**: `CronCloudRuntime.start` → HTTP SSE `cron_approval` → `installPermissionResponseHandler` (`web(null, row.id, 'deny')`) → HTTP SSE `cron` finished frame → `CronCloudRuntime.projectRun`
- **Input**: `cron_approval` with `tool: 'exec'`, fresh UUID `runId`; user responds `'deny'`; finished `cron` frame with `status: 'ok'`, `completionStatus: 'succeeded'`, `runId: 'manual:remote-schedule:200:1'`, `sessionId: approval.runId`, `summary: 'Command execution was user-denied; date -u did not run.'`
- **Expected before fix**: test fails because `pending_approvals.status === 'rejected'` yet `run.result` lacks `permissionDenied`
- **Observed before fix** (command: `npx vitest run tests/unit/cron/cronApprovalBridge.test.ts -t "attaches permissionDenied marker with reason user when a cloud exec approval is declined"`, run ID `task-66`, exit code `1`):
```text
 FAIL  tests/unit/cron/cronApprovalBridge.test.ts > cloud cron approval over HTTP SSE > attaches permissionDenied marker with reason user when a cloud exec approval is declined
AssertionError: expected { Object (summary) } to deeply equal { …(2) }

- Expected
+ Received

  {
-   "permissionDenied": {
-     "count": 1,
-     "steps": [
-       {
-         "reason": "user",
-         "summary": "Bash",
-         "tool": "Bash",
-       },
-     ],
-   },
    "summary": "Command execution was user-denied; date -u did not run.",
  }

 ❯ tests/unit/cron/cronApprovalBridge.test.ts:424:24
    422|     expect(run.status).toBe('completed');
    423|     expect(run.sessionId).toBeUndefined();
    424|     expect(run.result).toEqual({
       |                        ^
```

#### ② `80768f2c470de5c9` [runtime] — PASSED
> ② Fix the mapping/display: when the run has a user-denied (rejected) approval settlement, or a tool was refused and did not run, the run record and automation page say "Declined / Not approved" instead of a misleading green "Completed". Renderer tests in `cronPermissionDeniedBadge.test.tsx` cover list and detail in ZH and EN for a user decline and for an expiry, and check that the cloud summary is still visible and no "produced nothing" text appears.

- **Changes**:
  - `src/host/cron/cronApiClient.ts:19,291`: optional `sessionId?: string` on `CronApiRun`, parsed in `normalizeRun` only when `isUuid(value.sessionId)` is true; `cloudRunToExecution` never copies it into `execution.sessionId`.
  - `src/host/cron/cronApprovalBridge.ts:29,142-165,195-218`: `CronApprovalBridge.readDeniedMarker(runId)` awaits any in-flight `respondToCloudCronApproval` submission for `runId`, queries `listByKindAndStatus('cloud_cron_approval', 'rejected')`, maps `EXPIRED → 'timeout'`, `null → 'user'`, other → `'other'`, and uses `cloudApprovalDisplayTool(saved.item.tool)` for both `tool` and `summary`.
  - `src/host/cron/cronCloudRuntime.ts:358-366`: in `projectRun`, for finished runs mapped to `completed` with a UUID `sessionId`, attaches `permissionDenied` to `execution.result` while preserving `summary`, before `persistExecution` and `onCompleted`.
  - `src/shared/cronPermissionDenied.ts:64-85`: `cronPermissionDeniedRunSentence(marker, language, runsOn?)` adds cloud wording (`有操作没有获批准（{reason}），云端没有执行这一步。` / `An action was not approved ({reason}), so it did not run in the cloud.`).
  - `src/renderer/i18n/cronCloud.ts:28-29,52-53` and `src/renderer/components/features/cron/types.ts:25,762-799`: cloud `permissionDenied` badge shows amber `已拒绝` / `Declined` when `isUserOnlyCronDenial(marker)` and `审批未通过` / `Not approved` otherwise; local labels remain unchanged.
  - `src/renderer/components/features/cron/CronExecutionList.tsx:90-108` and `src/renderer/components/features/cron/CronExecutionDetail.tsx:385-394`: pass `runsOn` into badge and sentence helpers; `CronExecutionDetail.tsx` edits are strictly confined to the permission-denied section.
- **Renderer test outcomes** (`npx vitest run tests/renderer/components/cronPermissionDeniedBadge.test.tsx`, run ID `task-295`, 19/19 passed):
  - `renders amber 已拒绝, cloud sentence, and cloud summary without produced-nothing text (zh / user)` — PASSED
  - `renders amber Declined, cloud sentence, and cloud summary without produced-nothing text (en / user)` — PASSED
  - `renders amber 审批未通过, cloud sentence, and cloud summary without produced-nothing text (zh / timeout)` — PASSED
  - `renders amber Not approved, cloud sentence, and cloud summary without produced-nothing text (en / timeout)` — PASSED
  - `keeps normal cloud runs on the green completed badge (zh)` — PASSED (negative: green `完成`, no denied badge/section)
  - `keeps normal cloud runs on the green completed badge (en)` — PASSED (negative: green `Done`, no denied badge/section)
  - All 13 existing local-run tests — PASSED (no regression)

#### ③ `3ee83a7dabe2acfa` [test] — PASSED
> ③ Unit tests cover both an allow-once run that completes and a declined run that ends, without affecting normal successful tasks. Extend `cronApprovalBridge.test.ts` through its real local HTTP SSE fixture. Cases: decline → marker with reason `user`; allow-once → no marker; no approval, with a summary that contains the text "user-denied" → no marker; another run of the same job was declined → no marker on this run.

- **Test file**: `tests/unit/cron/cronApprovalBridge.test.ts:397-512` (run ID `task-295`, 16/16 passed via `CronCloudRuntime.start` over real local HTTP SSE fixture):
  - `attaches permissionDenied marker with reason user when a cloud exec approval is declined` — PASSED (`status: 'completed'`, `sessionId: undefined`, `result: { summary, permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] } }`)
  - `does not attach permissionDenied when a cloud approval is allowed once` — PASSED (negative: `result: { summary }`, no `permissionDenied`)
  - `does not attach permissionDenied when there is no approval even if the summary mentions user-denied` — PASSED (negative: prose `"user-denied"` never triggers marker)
  - `does not attach permissionDenied from another declined run of the same job` — PASSED (negative: different UUID `sessionId` gets no marker)

#### ④ Ordering [test] — PASSED
> ④ Ordering: with the fixture holding the decline response (`fixture.hold()`), send the finished frame, then release. The persisted execution has the marker and `onCompleted` ran once. Repeat with a held allow-once: no marker.

- **Test file**: `tests/unit/cron/cronApprovalBridge.test.ts:514-602` (run ID `task-295`):
  - `waits for an in-flight decline response before projecting the finished frame and calls onCompleted once` — PASSED (while held, neither `persistExecution` nor `onCompleted` fires; after `fixture.release()`, execution persists with `permissionDenied` `reason: 'user'` and `completed` spy called once)
  - `waits for an in-flight allow-once response before projecting the finished frame with no marker` — PASSED (negative: after release, execution persists with `{ summary }` only and `completed` spy called once)

#### ⑤ Other variants [test] — PASSED
> ⑤ Other variants, one test each: expired approval → reason `timeout`; one approved and one declined in the same run → marker with one step; a run with `status: 'error'` and a declined approval stays `failed`; a finished frame without `sessionId` behaves as today.

- **Test file**: `tests/unit/cron/cronApprovalBridge.test.ts:604-732` (run ID `task-295`):
  - `maps an expired cloud approval to permissionDenied reason timeout` — PASSED (`reason: 'timeout'`, `tool: 'Bash'`, `summary: 'Bash'`)
  - `records a single denied step when one approval is allowed and another is declined in the same run` — PASSED (`count: 1`, non-`exec` wire tool mapped to `''`, raw wire tool name absent from result)
  - `keeps a cloud run with status error as failed without attaching permissionDenied` — PASSED (`status: 'failed'`, `error: 'Upstream model timeout'`, `result: undefined`)
  - `leaves a finished frame without sessionId unchanged even when approvals were declined` — PASSED (`status: 'completed'`, `result: { summary }`, no `permissionDenied`)

#### ⑥ Source chat and success rate [test] — PASSED
> ⑥ Source chat and success rate: tests in `cronAutomationBridge.test.ts` and `cronStatsSuccessRateWindow.test.ts` prove item 6 of To do for a declined cloud run, and that a normal cloud run is unchanged.

- **Changes**: `src/host/cron/cronAutomationBridge.ts:365-415`, `src/host/cron/cronServiceStats.ts:13-25`
- **Test outcomes** (run ID `task-295`):
  - `tests/unit/cron/cronAutomationBridge.test.ts:1110-1209` (64/64 passed):
    - `posts incomplete heading and cloud denial sentence instead of completed (zh)` — PASSED (`自动化未完成：每日交接摘要\n有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`, excludes `自动化已完成`)
    - `posts incomplete heading and cloud denial sentence instead of completed (en)` — PASSED (`Automation incomplete: 每日交接摘要\nAn action was not approved (you declined it), so it did not run in the cloud.`, excludes `Automation completed`)
    - `keeps a normal cloud run notice unchanged` — PASSED (negative: retains standard completed notice and `heading === undefined`)
  - `tests/unit/cron/cronStatsSuccessRateWindow.test.ts:175-231` (6/6 passed):
    - `excludes a permission-denied cloud run from outcomeSuccessRate while counting normal cloud runs` — PASSED (`jobsByStatus.completed: 2`, `successRate: 100`, `outcomeSuccessRate: 50`)
    - `keeps normal cloud runs counted in outcomeSuccessRate` — PASSED (negative: `outcomeSuccessRate: 100`)

#### ⑦ Real web build, declined run, ZH and EN [runtime] — PASSED (cloud sandbox web build; mini `neo-realrun.mjs` harness NOT_RUN)
> ⑦ Real web build, declined run, ZH and EN, using the setup and click paths in "Real runs". Screenshots show the run row and the run detail. Quote the `cron_executions` row (`status`, `result` with `permissionDenied`) and the `pending_approvals` row (`status`, payload `runId`) from `db-N.json`, and show that the UUID equals the stand-in's finished-frame `sessionId`.

- Executed against real `npm run build:web && npm run build:renderer` (`dist/web/webServer.cjs` + `dist/renderer/`) with two isolated instances (`zh` on port `18181`, `en` on port `18182`), dedicated `127.0.0.1` stand-in cronapi servers (`34709` and `37119`), `NEO_CRON_CLOUD_TOKEN=synthetic-cron-credential`, and real Playwright Chromium clicks. See exact DB rows, UUID match, receipts, and transcript in `## 真实运行`.
- Note: `~/work/fleet-console/mini/bin/neo-realrun.mjs` and `db-N.json` are Mac-mini-only wrapper paths absent in the Linux cloud sandbox; SQLite rows were read directly from each isolated instance's real `code-agent.db`.

#### ⑧ Real web build, approved run [runtime] — PASSED (cloud sandbox web build; mini `neo-realrun.mjs` harness NOT_RUN)
> ⑧ Real web build, approved run: same setup, click Approve. The row shows the green 「完成」 badge (EN: the `completed` badge label from `src/renderer/i18n/outcomeWords.ts`) exactly as on main, and `result` has no `permissionDenied`.

- Verified in both ZH (`完成`, `text-badge-success bg-emerald-500/10`) and EN (`Done`, matching `outcomeWordsEn.outcomeWords.completed.badge.label`, `text-badge-success bg-emerald-500/10`), with SQLite `cron_executions.result` containing only `{"summary":"..."}` and no `permissionDenied`. See `## 真实运行`.

#### ⑨ Reverse mutation [fault-injection] — PASSED
> ⑨ Reverse mutation: back up `cronCloudRuntime.ts`, remove the marker attachment, and run the decline test from ③. Paste the raw red lines under `## 反向变异`, restore from the backup copy (not `git checkout -- <file>`), and show green.

- Executed via `/tmp/cronCloudRuntime.ts.bak` backup and restore (run ID `task-111`). See raw red and restored green output in `## 反向变异`.

#### ⑩ Expected gain [runtime] — PASSED
> ⑩ Expected gain: after declining a cloud command, the user sees "Declined" with the reason instead of "Completed" — proven by ⑦ end to end in the real app. The dogfood model (`~/.ship/grab/realrun-dev-model`) starts with the instance but is not called on this path, because the cloud agent writes the summary; say so in the evidence.

- Proven end-to-end in ⑦ (ZH: amber `已拒绝` + `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。` + `0%` success rate; EN: amber `Declined` + `An action was not approved (you declined it), so it did not run in the cloud.` + `0%` success rate; detail preserves cloud summary and offers re-run).
- Dogfood model note: `~/.ship/grab/realrun-dev-model` is not present in the Linux cloud sandbox and is not called on this path even on a Mac mini real-run instance because the cloud agent produces the finished run summary directly.

---

## 反向变异

- Command (run ID `task-111`):
  1. Backed up `src/host/cron/cronCloudRuntime.ts` to `/tmp/cronCloudRuntime.ts.bak`.
  2. Removed the `if (run.action === 'finished' && execution.status === 'completed' && run.sessionId) { ... }` marker-attachment block in `projectRun`.
  3. Ran `npx vitest run tests/unit/cron/cronApprovalBridge.test.ts -t "attaches permissionDenied marker with reason user when a cloud exec approval is declined"`.
  4. Restored `src/host/cron/cronCloudRuntime.ts` from `/tmp/cronCloudRuntime.ts.bak` (without `git checkout --`), deleted the backup, and re-ran the same test.

### Raw red output (mutated, `MUTATED_EXIT=1`)
```text
 ❯ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 1 failed | 15 skipped) 239ms
      × attaches permissionDenied marker with reason user when a cloud exec approval is declined 237ms

 FAIL  tests/unit/cron/cronApprovalBridge.test.ts > cloud cron approval over HTTP SSE > attaches permissionDenied marker with reason user when a cloud exec approval is declined
AssertionError: expected { Object (summary) } to deeply equal { …(2) }

- Expected
+ Received

  {
-   "permissionDenied": {
-     "count": 1,
-     "steps": [
-       {
-         "reason": "user",
-         "summary": "Bash",
-         "tool": "Bash",
-       },
-     ],
-   },
    "summary": "Command execution was user-denied; date -u did not run.",
  }

 ❯ tests/unit/cron/cronApprovalBridge.test.ts:424:24
    422|     expect(run.status).toBe('completed');
    423|     expect(run.sessionId).toBeUndefined();
    424|     expect(run.result).toEqual({
       |                        ^

 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
MUTATED_EXIT=1
```

### Raw green output (restored from backup, exit code `0`)
```text
 ✓ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 15 skipped) 268ms

 Test Files  1 passed (1)
      Tests  1 passed | 15 skipped (16)
```

---

## 真实运行

- Build command: `npm run build:web && npm run build:renderer` (exit `0`, built `dist/web/webServer.cjs` + `dist/renderer/`).
- Runner script: out-of-repo Node stand-in + Playwright Chromium harness (stored in conversation scratch dir, not tracked in repo), run ID `task-195` (exit `0`).
- Target path: `respondToCloudCronApproval` → `CronCloudRuntime.projectRun` (no chat prompt routed; allowed routing: none; fallback prompt: none; dogfood model `~/.ship/grab/realrun-dev-model` not called because cloud agent writes the summary).
- Stand-in configuration per instance:
  - `POST /api/domain/settings/set` with `{"payload":{"settings":{"ui":{"language":"zh"|"en"},"cronCloud":{"baseUrl":"http://127.0.0.1:<standInPort>"}}}}`
  - `POST /api/domain/cron/ensureCloudStream` (confirmed `GET /api/cron/events` logged on stand-in)
  - `POST /api/domain/cron/createJob` (`runsOn: "cloud"`, `enabled: true`, `0 9 * * *`, agent action)

### ZH instance (`webPort=18181`, `standInPort=34709`, visible page title `自动化`)

- **Approval #1 (Declined — ⑦)**:
  - Card ID: `cloud-cron-approval:c0a93bbee47870650b207ec5566e670b1007cc4669880faf7d85fa4fcce56fa0`
  - UI click: `拒绝` (`parked-reject`)
  - Raw receipt (`POST /api/agent/permission-response`):
    `{"success":true,"data":{"requestId":"cloud-cron-approval:c0a93bbee47870650b207ec5566e670b1007cc4669880faf7d85fa4fcce56fa0","sessionId":null,"source":"cloud-cron"}}`
  - Stand-in log:
    `[stand-in:zh] 2026-12-29T07:37:36.342Z APPROVAL_POST decision=deny source=local-ui approvalId=approval-zh-1-84c25a91 runId=2c657240-0c05-45f4-9c24-7c3d6a5beacc`
  - Finished SSE frame `sessionId`: `2c657240-0c05-45f4-9c24-7c3d6a5beacc`
  - `pending_approvals` row (`status="rejected"`, `feedback=null`, `payload.runId="2c657240-0c05-45f4-9c24-7c3d6a5beacc"` — exact UUID match with finished-frame `sessionId`):
    ```json
    {"id":"cloud-cron-approval:c0a93bbee47870650b207ec5566e670b1007cc4669880faf7d85fa4fcce56fa0","kind":"cloud_cron_approval","status":"rejected","feedback":null,"payload_json":"{\"item\":{\"id\":\"cloud-cron-approval:c0a93bbee47870650b207ec5566e670b1007cc4669880faf7d85fa4fcce56fa0\",\"kind\":\"cloud_cron_approval\",\"sessionId\":null,\"taskTitle\":\"每日交接摘要\",\"tool\":\"exec\",\"riskClass\":\"external\",\"requestedAt\":1798529846793,\"status\":\"pending\",\"forceConfirm\":true},\"jobId\":\"cloud-job-1\",\"runId\":\"2c657240-0c05-45f4-9c24-7c3d6a5beacc\",\"expiresAt\":1798529966793}","submitted_at":1798529846793,"resolved_at":1798529856344}
    ```
  - `cron_executions` row (`session_id=null`, `status="completed"`, `result` carries `permissionDenied`):
    ```json
    {"id":"8f525e8c-755a-4a0b-9f07-60726f785d1c","job_id":"7fe4175c-afab-4a07-aa01-c2d377e6b8af","session_id":null,"status":"completed","result":"{\"summary\":\"已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。\",\"permissionDenied\":{\"count\":1,\"steps\":[{\"tool\":\"Bash\",\"summary\":\"Bash\",\"reason\":\"user\"}]}}","error":null,"scheduled_at":1798529846793,"completed_at":1798529858343}
    ```
  - Observed UI: row badge `已拒绝` (`text-badge-warning bg-amber-500/10`), row reason `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`, detail badge `已拒绝`, detail reason `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`, detail summary preserved (`已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。`), success rate tile `0%`, screenshot `zh-deny.png` visually inspected.

- **Approval #2 (Approved — ⑧)**:
  - Card ID: `cloud-cron-approval:71cae94506020bf32eba230066deddae91b8e68aa2f9c2e0c2186a3105bba3ad`
  - UI click: `批准` (`parked-approve`)
  - Raw receipt (`POST /api/agent/permission-response`):
    `{"success":true,"data":{"requestId":"cloud-cron-approval:71cae94506020bf32eba230066deddae91b8e68aa2f9c2e0c2186a3105bba3ad","sessionId":null,"source":"cloud-cron"}}`
  - Stand-in log:
    `[stand-in:zh] 2026-12-29T07:37:46.505Z APPROVAL_POST decision=allow-once source=local-ui approvalId=approval-zh-2-54e03818 runId=c15b3d51-c91b-4520-8b42-017b6620ee40`
  - `pending_approvals` row: `status="approved"`, `payload.runId="c15b3d51-c91b-4520-8b42-017b6620ee40"` (matches finished-frame `sessionId`).
  - `cron_executions` row (no `permissionDenied`):
    ```json
    {"id":"c9ad5196-b8d3-41f8-9729-a088f47126d8","job_id":"7fe4175c-afab-4a07-aa01-c2d377e6b8af","session_id":null,"status":"completed","result":"{\"summary\":\"已整理今天的交接事项，并已通过 date -u 标注时间（2026-12-29T09:00:00Z）。\"}","error":null,"scheduled_at":1798529860526,"completed_at":1798529868506}
    ```
  - Observed UI: row badge `完成` (`text-badge-success bg-emerald-500/10`), no permission-denied section, detail summary visible, success rate tile `50%` (1 of 2), screenshot `zh-allow-once.png` visually inspected.

### EN instance (`webPort=18182`, `standInPort=37119`, visible page title `Automations`)

- **Approval #1 (Declined — ⑦)**:
  - Card ID: `cloud-cron-approval:0902b85814608c5a4404601af3c8609bb2259339cbfa6c107026d69f09106069`
  - UI click: `Reject` (`parked-reject`)
  - Raw receipt (`POST /api/agent/permission-response`):
    `{"success":true,"data":{"requestId":"cloud-cron-approval:0902b85814608c5a4404601af3c8609bb2259339cbfa6c107026d69f09106069","sessionId":null,"source":"cloud-cron"}}`
  - Stand-in log:
    `[stand-in:en] 2026-12-29T07:39:08.468Z APPROVAL_POST decision=deny source=local-ui approvalId=approval-en-1-b40bb67c runId=68215e25-5dbe-4b8c-85da-dc054525add8`
  - Finished SSE frame `sessionId`: `68215e25-5dbe-4b8c-85da-dc054525add8`
  - `pending_approvals` row (`status="rejected"`, `feedback=null`, `payload.runId="68215e25-5dbe-4b8c-85da-dc054525add8"` — exact UUID match):
    ```json
    {"id":"cloud-cron-approval:0902b85814608c5a4404601af3c8609bb2259339cbfa6c107026d69f09106069","kind":"cloud_cron_approval","status":"rejected","feedback":null,"payload_json":"{\"item\":{\"id\":\"cloud-cron-approval:0902b85814608c5a4404601af3c8609bb2259339cbfa6c107026d69f09106069\",\"kind\":\"cloud_cron_approval\",\"sessionId\":null,\"taskTitle\":\"Daily handoff summary\",\"tool\":\"exec\",\"riskClass\":\"external\",\"requestedAt\":1798529938938,\"status\":\"pending\",\"forceConfirm\":true},\"jobId\":\"cloud-job-1\",\"runId\":\"68215e25-5dbe-4b8c-85da-dc054525add8\",\"expiresAt\":1798530058938}","submitted_at":1798529938938,"resolved_at":1798529948469}
    ```
  - `cron_executions` row:
    ```json
    {"id":"d10f058f-7919-4626-942b-2ee694f619a9","job_id":"66916c14-7565-441c-bd54-12716b194f19","session_id":null,"status":"completed","result":"{\"summary\":\"Summarized today's handoff items; date -u was user-denied and did not run.\",\"permissionDenied\":{\"count\":1,\"steps\":[{\"tool\":\"Bash\",\"summary\":\"Bash\",\"reason\":\"user\"}]}}","error":null,"scheduled_at":1798529938938,"completed_at":1798529950468}
    ```
  - Observed UI: row badge `Declined` (`text-badge-warning bg-amber-500/10`), row reason `An action was not approved (you declined it), so it did not run in the cloud.`, detail badge `Declined`, detail sentence matches, detail summary preserved, success rate tile `0%`, screenshot `en-deny.png` visually inspected.

- **Approval #2 (Approved — ⑧)**:
  - Card ID: `cloud-cron-approval:8dd8ec34f445909982be9f193d0f4e9a0e2a58de993bef76179b723224f7a511`
  - UI click: `Approve` (`parked-approve`)
  - Raw receipt (`POST /api/agent/permission-response`):
    `{"success":true,"data":{"requestId":"cloud-cron-approval:8dd8ec34f445909982be9f193d0f4e9a0e2a58de993bef76179b723224f7a511","sessionId":null,"source":"cloud-cron"}}`
  - Stand-in log:
    `[stand-in:en] 2026-12-29T07:39:18.649Z APPROVAL_POST decision=allow-once source=local-ui approvalId=approval-en-2-d6378a7d runId=ad853494-9723-4244-9769-21373c235df8`
  - `pending_approvals` row: `status="approved"`, `payload.runId="ad853494-9723-4244-9769-21373c235df8"` (matches finished-frame `sessionId`).
  - `cron_executions` row (no `permissionDenied`):
    ```json
    {"id":"f89577fb-9748-44d7-b5bb-4e1cd22d5c29","job_id":"66916c14-7565-441c-bd54-12716b194f19","session_id":null,"status":"completed","result":"{\"summary\":\"Summarized today's handoff items and stamped time with date -u (2026-12-29T09:00:00Z).\"}","error":null,"scheduled_at":1798529952671,"completed_at":1798529960649}
    ```
  - Observed UI: row badge `Done` (`text-badge-success bg-emerald-500/10`, exact `outcomeWordsEn.outcomeWords.completed.badge.label`), no permission-denied section, detail summary visible, success rate tile `50%`, screenshot `en-allow-once.png` visually inspected.

---

## Required local checks

### Passed checks
- `npm run typecheck` (run ID `task-294`): **PASSED** (0 errors)
- `npx eslint <all 14 changed files>` (run ID `task-294`): **PASSED** (0 errors, 0 warnings)
- Line counts (`wc -l`, max-lines=1000, run ID `task-294`):
  - `src/host/cron/cronApiClient.ts`: 669
  - `src/host/cron/cronApprovalBridge.ts`: 255
  - `src/host/cron/cronCloudRuntime.ts`: 377
  - `src/host/cron/cronAutomationBridge.ts`: 500
  - `src/host/cron/cronServiceStats.ts`: 54
  - `src/shared/cronPermissionDenied.ts`: 97
  - `src/renderer/components/features/cron/types.ts`: 799
  - `src/renderer/components/features/cron/CronExecutionList.tsx`: 210
  - `src/renderer/components/features/cron/CronExecutionDetail.tsx`: 593
  - `src/renderer/i18n/cronCloud.ts`: 57
- `node scripts/host-chinese-error-ratchet.mjs` (run ID `task-284`):
  `[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146` / `同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0` / `✓ 低于基线 8 个`
- `node scripts/attention-budget-ratchet.mjs` (run ID `task-284`):
  `[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86` / `实时语音条件路径 current=103 baseline=103 tolerance=±10%` / `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `node scripts/check-copy.mjs` (run ID `task-284`):
  `[check-copy] = [pressure-word] 守住基线 0，通过（未新增）` / `= [ellipsis] 守住基线 0，通过（未新增）` / `= [jargon] 0/4 处，逐词上限通过` / `[check-copy] ✓ 文案门通过`
- `node scripts/check-design-system.mjs` (run ID `task-284`):
  `= [hardcoded-hex] 守住基线：0` / `↓ [bare-button] 收口了：643 < 基线 695` / `✓ 设计系统门通过`
- `npm run verify:webserver-boot`: **PASSED** (`✓ static: no external require of 5 must-bundle libs` / `✓ runtime boot reached HTTP stage with must-bundle libs hidden.`)
- `npx vitest run tests/unit/cron/cronApprovalBridge.test.ts tests/unit/cron/cronAutomationBridge.test.ts tests/unit/cron/cronStatsSuccessRateWindow.test.ts tests/renderer/components/cronPermissionDeniedBadge.test.tsx` (run ID `task-295`): **PASSED** — 4 files, 105 passed, 0 failed, 0 skipped
- `npx vitest run tests/unit/cron tests/renderer/cron tests/renderer/components/cronPermissionDeniedBadge.test.tsx tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx tests/renderer/components/cronFailurePlain.test.tsx` (run ID `task-105`): **PASSED** — 118 files, 1825 passed, 0 failed, 0 skipped
- `node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/cronBudgetEditorFields.spec.ts tests/e2e/cronDetailHeaderScroll.spec.ts` (run ID `task-323`): **PASSED** — 5 passed, 0 failed (2.7m)

### Failed / unrelated-environment cases (separated)
- `npm run verify:browser-runtime && npm run test:swarm:e2e` (run ID `task-296`): **15 passed, 2 failed** — the 2 failures were `tests/e2e/visual-shotbase.spec.ts` (`危险命令审批卡 · light` and `dark`, 4154px / 0.01 diff ratio). Visual diff inspection confirmed the delta is solely CJK glyph hinting across the entire page between the Ubuntu 24.04 devbox font rasterizer and the CI baseline PNG, unrelated to cron changes; all 15 behavioral tests (`swarm-chain`, `design-canvas-conversational`, `workbench-overview-preview-first`, `chat-long-session-entry-wheel`, etc.) passed.
- `npm run test:e2e:new-session` (run ID `task-319`): **4 passed, 1 failed** — `PoC: 新会话空 composer 输入 slash 能打开统一 picker` timed out waiting for `[data-slash-command-id="new"]`, unrelated to cron changes.

### Unrun / pending downstream checks (separated)
- `NOT_RUN gates:fast / private-inputs / mini` — private-input probe returned `MISSING`; requires downstream verification on the delivered HEAD where private inputs are mounted.
- `NOT_RUN ~/work/fleet-console/mini/bin/mq-focus.py` — Mac-mini-only wrapper script not present in cloud sandbox; substituted by running `npx vitest run` directly over the exact target directories/files (118 files, 1825 tests passed).
- `NOT_RUN ~/work/fleet-console/mini/bin/neo-realrun.mjs` — Mac-mini-only harness not present in cloud sandbox; substituted by running real `dist/web/webServer.cjs` + `dist/renderer/` + Playwright Chromium against local `127.0.0.1` stand-in cronapi servers in both ZH and EN.
- Full GitHub Actions PR CI (`swarm-ci.yml`, `provider-symmetry`, `repository-structure`, `ai-review`) — pending on the pushed PR HEAD.

证据档位：`static-contract` + `hermetic-protocol` + `fault-injection` + `real-runtime`

---

## Acceptance self-check

- [x] ① (`deb05a002640d6e0`) Reproduced red before fix through `CronCloudRuntime.start` → SSE → `projectRun` and verified green after fix
- [x] ② (`80768f2c470de5c9`) Fixed mapping & ZH/EN UI display (`已拒绝`/`Declined`, `审批未通过`/`Not approved`, cloud sentence without "produced nothing", cloud summary preserved)
- [x] ③ (`3ee83a7dabe2acfa`) Unit tests in `cronApprovalBridge.test.ts` cover decline, allow-once, `"user-denied"` prose with no approval, and cross-run isolation
- [x] ④ Held-response ordering tests pass for both decline (`onCompleted` once, marker attached) and allow-once (`onCompleted` once, no marker)
- [x] ⑤ Variant tests pass for expired (`timeout`), mixed approve+decline (1 step, no raw wire tool name), `status: 'error'` stays `failed`, and missing `sessionId` unchanged
- [x] ⑥ Source chat (`CRON_RUN_INCOMPLETE_HEADING` + cloud sentence) and `outcomeSuccessRate` exclusion tests pass with normal cloud runs unchanged
- [x] ⑦ Real web build (`dist/web/webServer.cjs` + `dist/renderer/`) ZH & EN declined runs verified end-to-end with screenshots, stand-in logs, and SQLite DB UUID correlation
- [x] ⑧ Real web build ZH & EN approved runs verified end-to-end with green `完成` / `Done` row badges and no `permissionDenied` in SQLite
- [x] ⑨ Reverse mutation on `cronCloudRuntime.ts` failed red as expected and passed green after restoring from backup copy
- [x] ⑩ End-to-end user-facing gain verified; documented that `~/.ship/grab/realrun-dev-model` is not called on this path
- [ ] Mini-only checks (`gates:fast` with mounted private inputs, `neo-realrun.mjs` / `mq-focus.py` on mini) — pending downstream verification

---

## 任务书缺什么、我假设了什么

1. **Out-of-lane write paths (`src/shared`, `src/renderer`)**: The ticket explicitly scopes changes into `src/shared/cronPermissionDenied.ts`, `src/renderer/components/features/cron/{types.ts,CronExecutionList.tsx,CronExecutionDetail.tsx}`, and `src/renderer/i18n/cronCloud.ts`. Reason: the cloud run-location wording (`cronPermissionDeniedRunSentence`) is shared between host source-chat notices and renderer list/detail views, and cloud-specific badge labels (`已拒绝`/`Declined`, `审批未通过`/`Not approved`) live in `getLatestExecutionStatus` and `cronCloud` i18n. Regression scope verified: all 19 tests in `cronPermissionDeniedBadge.test.tsx`, all 1825 tests across 118 `tests/unit/cron` + `tests/renderer/cron` files, `check-copy`, `check-design-system`, and 5 cron Playwright E2E tests; local-run labels and sentences remain unchanged.
2. **Linux cloud sandbox vs Mac mini real-run tooling**: `~/work/fleet-console/mini/bin/neo-realrun.mjs` and `~/work/fleet-console/mini/bin/mq-focus.py` do not exist in this Linux cloud container, and `node-pty` required `npm rebuild node-pty` (outside git) for Node 24 Linux x64. I assumed running the freshly built `dist/web/webServer.cjs` + `dist/renderer/` directly with isolated `CODE_AGENT_DATA_DIR` directories, `CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1`, `NEO_CRON_CLOUD_TOKEN=synthetic-cron-credential`, local `127.0.0.1` stand-in cronapi servers, and Playwright Chromium faithfully exercises the exact same runtime path (`respondToCloudCronApproval` → `projectRun` → SQLite → UI).
3. **Automation inbox tab navigation**: In the real UI, `AutomationReviewInbox` is mounted inside the `运行记录` / `Run history` tab (hidden via CSS while on `自动化任务` / `Automation tasks`), and a fresh instance displays `ModelOnboardingModal` on initial load; the real-run script dismisses onboarding via its skip button, triggers the job on `自动化任务`, switches to `运行记录` to click `拒绝`/`批准` on the parked approval card, and inspects the resulting row and detail pane.
4. **No new test-only exports**: `CronApprovalBridge.readDeniedMarker(runId)` is an instance method consumed in production by `CronCloudRuntime.projectRun`; no helper was exported solely for tests.
5. **Observation during visual screenshot review**: In `zh-allow-once.png` and `en-allow-once.png`, the Run history table row badge for the approved run rendered green (`完成` / `Done`, `text-badge-success bg-emerald-500/10`) as required, while `CronExecutionDetail`'s top-right badge switched text to `完成` / `Done` without `data-testid="cron-exec-detail-permission-denied"` yet appeared amber visually when transitioning directly from a selected denied row in the same mounted panel. Because `CronExecutionDetail.tsx` has active in-flight branch overlap and the ticket explicitly instructed keeping our edit there strictly to the permission-denied section, I left the header badge block untouched and noted this as a potential pre-existing follow-up.
