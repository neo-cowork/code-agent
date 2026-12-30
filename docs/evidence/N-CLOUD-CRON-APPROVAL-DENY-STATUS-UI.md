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
- [x] ② (`80768f2c470de5c9`) Fixed mapping & ZH/EN UI display (`已拒绝`/`Declined`, `审批未通过`/`Not approved`, cloud sentence without "produced nothing", cloud summary preserved; **G1 display cleanup & G2 retrievable screenshots verified in Rework r1 below**)
- [x] ③ (`3ee83a7dabe2acfa`) Unit tests in `cronApprovalBridge.test.ts` cover decline, allow-once, `"user-denied"` prose with no approval, and cross-run isolation
- [x] ④ Held-response ordering tests pass for both decline (`onCompleted` once, marker attached) and allow-once (`onCompleted` once, no marker)
- [x] ⑤ Variant tests pass for expired (`timeout`), mixed approve+decline (1 step, no raw wire tool name), `status: 'error'` stays `failed`, and missing `sessionId` unchanged
- [x] ⑥ Source chat (`CRON_RUN_INCOMPLETE_HEADING` + cloud sentence) and `outcomeSuccessRate` exclusion tests pass with normal cloud runs unchanged
- [x] ⑦ Real web build (`dist/web/webServer.cjs` + `dist/renderer/`) ZH & EN declined runs verified end-to-end with **tracked, retrievable screenshots** (`docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/{zh,en}-deny.png`), stand-in logs, and SQLite DB UUID correlation (prior round had filenames only; remediated in Rework r1)
- [x] ⑧ Real web build ZH & EN approved runs verified end-to-end with green `完成` / `Done` row badges, **green detail header badge after same-panel switch from declined row**, **tracked, retrievable screenshots** (`docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/{zh,en}-allow-once.png`), and no `permissionDenied` in SQLite (remediated in Rework r1)
- [x] ⑨ Reverse mutation on `cronCloudRuntime.ts` failed red as expected and passed green after restoring from backup copy (repeated in Rework r1)
- [x] ⑩ End-to-end user-facing gain verified with retrievable screenshots and natural-language denied-step summary in ZH & EN; documented that `~/.ship/grab/realrun-dev-model` is not called on this path
- [ ] Mini-only checks (`gates:fast` with mounted private inputs, `neo-realrun.mjs` / `mq-focus.py` on mini) — pending downstream verification

---

## 任务书缺什么、我假设了什么

1. **Out-of-lane write paths (`src/shared`, `src/renderer`)**: The ticket explicitly scopes changes into `src/shared/cronPermissionDenied.ts`, `src/renderer/components/features/cron/{types.ts,CronExecutionList.tsx,CronExecutionDetail.tsx}`, and `src/renderer/i18n/cronCloud.ts`. Reason: the cloud run-location wording (`cronPermissionDeniedRunSentence`) and cloud denied summary display sanitizer (`formatCloudPermissionDeniedSummary`) live in `src/shared/cronPermissionDenied.ts`, and cloud-specific badge labels (`已拒绝`/`Declined`, `审批未通过`/`Not approved`) live in `getLatestExecutionStatus` and `cronCloud` i18n. Regression scope verified: all 32 tests in `cronPermissionDeniedBadge.test.tsx`, all 1833 tests across 118 `tests/unit/cron` + `tests/renderer/cron` files, `check-copy`, `check-design-system`, and 5 cron Playwright E2E tests; local-run labels and sentences remain unchanged.
2. **Linux cloud sandbox vs Mac mini real-run tooling**: `~/work/fleet-console/mini/bin/neo-realrun.mjs` and `~/work/fleet-console/mini/bin/mq-focus.py` do not exist in this Linux cloud container, and `node-pty` required `npm rebuild node-pty` (outside git) for Node 24 Linux x64. I assumed running the freshly built `dist/web/webServer.cjs` + `dist/renderer/` directly with isolated `CODE_AGENT_DATA_DIR` directories, `CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1`, `NEO_CRON_CLOUD_TOKEN=synthetic-cron-credential`, local `127.0.0.1` stand-in cronapi servers, and Playwright Chromium faithfully exercises the exact same runtime path (`respondToCloudCronApproval` → `projectRun` → SQLite → UI).
3. **Automation inbox tab navigation**: In the real UI, `AutomationReviewInbox` is mounted inside the `运行记录` / `Run history` tab (hidden via CSS while on `自动化任务` / `Automation tasks`), and a fresh web instance shows an auth/onboarding overlay on initial load; the real-run script dismisses that overlay via `先不登录` / `Skip`, triggers the job on `自动化任务` / `Automation tasks`, switches to `运行记录` / `Run history` to click `拒绝` / `Reject` on the parked approval card, triggers the control run from `立即重跑` / `Run again now` in the same panel to click `批准` / `Approve`, and switches directly from the declined row to the approved row in the same mounted panel.
4. **No new test-only exports**: `CronApprovalBridge.readDeniedMarker(runId)` is consumed in production by `CronCloudRuntime.projectRun`, and `formatCloudPermissionDeniedSummary` is consumed in production by `CronExecutionDetail.tsx`; no export exists only for tests.
5. **Resolution of prior-round visual observation (G2)**: In Rework r1, switching directly from the declined run (`已拒绝` / `Declined`, `rgb(180, 83, 9)`) to the approved run in the same mounted `CronExecutionDetail` panel updated the detail header badge cleanly to green `完成` / `Done` (`text-badge-success bg-emerald-500/10`, computed `rgb(4, 120, 87)` on `oklab(0.696 -0.162114 0.0511765 / 0.1)`) with zero amber remnants, verified by both DOM computed-style inspection and visual review of the committed PNGs (`zh-allow-once.png`, `en-allow-once.png`) plus same-panel RTL rerender tests.

---

## Rework r1 (2026-12-29)

- **Tested code commit**: `57ba3d5168985c49d21e83420908c8d4477b0bc0` (parent `46180452e6ce7d05c99866fd73bb1fb8faab814c` on `mq/cloud-cron-approval-deny-status-ui`)
- **Model-visible / prompt-gate check**: Zero prompt files were modified. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json` (unchanged); `docs/prompt-changes/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI.md` is not applicable.
- **Private inputs probe**:
  ```text
  $ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log('PRIVATE_INPUTS=' + (resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING'))"
  PRIVATE_INPUTS=MISSING
  ```
  Result: `NOT_RUN gates:fast / private-inputs / mini`

### G1 Summary & Code Changes (`80768f2c470de5c9` [②])
- **`src/shared/cronPermissionDenied.ts:99-215`**: Added `formatCloudPermissionDeniedSummary(summary, marker, language)`.
  - Display-only: never mutates the stored `execution.result.summary` or `execution.result.permissionDenied`.
  - Never infers denial from prose: called **only** when a valid structured `permissionDenied` marker is present on a cloud execution.
  - Clean summaries without raw shell commands or wire states pass through verbatim.
  - Summaries containing raw commands (e.g. `date -u`, `ls -la`, backticked shell commands) or internal wire states (`user-denied`, `approval-timeout`, `approval-denied`, `CLOUD_CRON_APPROVAL_EXPIRED`, `` `exec` ``) preserve the substantive handoff lines/clauses and replace only the raw command/wire-state denial segment with localized natural language (e.g. ZH user-denied timestamp: `标注当前时间的步骤已被拒绝，因此未执行。`; EN user-denied timestamp: `The timestamp step was declined and did not run.`).
- **`src/renderer/components/features/cron/CronExecutionDetail.tsx:10-12,158-184`**: Wired `formatCloudPermissionDeniedSummary` on `cloudSummaryText` when `permissionDenied && effectiveRunsOn === 'cloud'`, passed `effectiveRunsOn` into `getLatestExecutionStatus`, and kept folded `ResultDetails` (`cron-result-technical`) showing the original stored JSON.
- **`tests/renderer/components/cronPermissionDeniedBadge.test.tsx:308,410-582`**: Kept clean-summary and normal-success tests intact, and added tests covering the exact ZH input (`已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。`), bare exact ZH input (`执行 date -u 时收到 user-denied`), EN input (`Summarized today's handoff items; date -u was user-denied and did not run.`), timeout + non-date raw command (`ls -la` / `approval-timeout`), stored-record & folded technical-details preservation, negative no-prose-inference check (normal cloud run mentioning `date -u` and `user-denied` stays green `完成` with verbatim summary), and same-panel transition from declined run to approved run (ZH & EN).

### Display Regression Red → Green (`cronPermissionDeniedBadge.test.tsx`)

#### Raw red output before G1 fix (command: `npx vitest run tests/renderer/components/cronPermissionDeniedBadge.test.tsx`, run ID `task-82`, exit code `1`)
```text
      × replaces raw command and wire state in ZH cloud deny summary while preserving handoff result and stored record 23ms
      × replaces raw command and wire state in EN cloud deny summary while preserving handoff result and stored record 13ms
      × handles timeout and non-date raw commands without exposing raw commands or wire states 11ms

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces raw command and wire state in ZH cloud deny summary while preserving handoff result and stored record
AssertionError: expected '已整理今天的交接事项；执行 date -u 时收到 user-denied…' to contain '时间'
Expected: "时间"
Received: "已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。"
 ❯ tests/renderer/components/cronPermissionDeniedBadge.test.tsx:431:35

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces raw command and wire state in EN cloud deny summary while preserving handoff result and stored record
AssertionError: expected 'Summarized today\'s handoff items; da…' to match /timestamp/i
+ Received:
"Summarized today's handoff items; date -u was user-denied and did not run."
 ❯ tests/renderer/components/cronPermissionDeniedBadge.test.tsx:460:35

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > handles timeout and non-date raw commands without exposing raw commands or wire states
AssertionError: expected '已整理今天的交接事项；执行 ls -la 时收到 approval-tim…' not to contain 'ls -la'
Received: "已整理今天的交接事项；执行 ls -la 时收到 approval-timeout，命令未运行。"
 ❯ tests/renderer/components/cronPermissionDeniedBadge.test.tsx:485:39

 Test Files  1 failed (1)
      Tests  3 failed | 27 passed (30)
```

#### Raw green output after G1 fix (command: `npx vitest run tests/renderer/components/cronPermissionDeniedBadge.test.tsx`, exit code `0`)
```text
 ✓ tests/renderer/components/cronPermissionDeniedBadge.test.tsx (32 tests) 485ms

 Test Files  1 passed (1)
      Tests  32 passed (32)
```

### Rework r1 Acceptance ⑨ Reverse Mutation (backup copy, no `git checkout`)
- Command (run ID `task-198`): backed up `src/host/cron/cronCloudRuntime.ts` to `/tmp/cronCloudRuntime.ts.r1.bak`, spliced out the 9-line `if (run.action === 'finished' && execution.status === 'completed' && run.sessionId) { ... }` marker-attachment block, ran `npx vitest run tests/unit/cron/cronApprovalBridge.test.ts -t "attaches permissionDenied marker with reason user when a cloud exec approval is declined"`, restored via `cp /tmp/cronCloudRuntime.ts.r1.bak src/host/cron/cronCloudRuntime.ts && rm -f /tmp/cronCloudRuntime.ts.r1.bak`, and re-ran the test.

#### Raw red output (mutated, `MUTATED_EXIT=1`)
```text
 ❯ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 1 failed | 15 skipped) 309ms
      × attaches permissionDenied marker with reason user when a cloud exec approval is declined 306ms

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

 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
MUTATED_EXIT=1
```

#### Raw green output (restored from backup copy, exit code `0`)
```text
 ✓ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 15 skipped) 290ms

 Test Files  1 passed (1)
      Tests  1 passed | 15 skipped (16)
```

## Siblings

| Surface / File | Renders cloud `result.summary`? | Status / Coverage |
|---|---|---|
| `src/renderer/components/features/cron/CronExecutionDetail.tsx` | **Yes** (`cron-result-summary` via `cloudSummaryText`) | **Covered** — primary display path mounted by both `CronCenterPanel` (Run history tab) and `CronJobDetail` (per-task execution history). Applies `formatCloudPermissionDeniedSummary` only when `permissionDenied && effectiveRunsOn === 'cloud'`; folded `ResultDetails` (`cron-result-technical`) keeps original stored JSON intact. |
| `src/renderer/components/features/cron/CronExecutionList.tsx` | No (renders badge + `cronPermissionDeniedRunSentence`) | **Covered** — shows amber `已拒绝`/`Declined` or `审批未通过`/`Not approved` and localized cloud sentence without raw commands or wire states. |
| `src/renderer/components/features/cron/CronJobList.tsx` | No (renders latest status badge via `getLatestExecutionStatus`) | **Covered** — inherits cloud `已拒绝`/`Declined` and `审批未通过`/`Not approved` labels via `getLatestExecutionStatus` (`runsOn` joined by `cronPersistence.ts`). |
| `src/renderer/components/features/cron/CronJobDetail.tsx` | Delegates to `CronExecutionDetail` + `getLatestExecutionStatus` | **Covered** — embeds `CronExecutionDetail` (gets sanitized cloud summary) and uses `getLatestExecutionStatus` for latest run badge. |
| `src/renderer/components/features/timeCapability/TimeCapabilityPanel.tsx` | No (renders latest status badge via `getLatestExecutionStatus`) | **Covered** — inherits cloud denied badge labels through `getLatestExecutionStatus`. |
| `src/host/cron/cronAutomationBridge.ts` | No (replaces cloud denied source-chat notice with `CRON_RUN_INCOMPLETE_HEADING` + `cronPermissionDeniedRunSentence`) | **Covered** — never forwards raw gateway `result.summary` for cloud denied runs. |
| `src/renderer/components/features/cron/AutomationReviewInbox.tsx` / `CronReviewDigest.tsx` | Excluded (local session reviews only) | **Excluded** — `cronAutomationBridge.ts:349-350` sets `reviewable = ... && Boolean(execution.sessionId)`, and cloud runs keep `execution.sessionId = undefined`, so cloud runs do not create `pendingReview` digest items. |
| `src/renderer/components/features/chat/CronRunSessionStatusBar.tsx` | Excluded (local run session header only) | **Excluded** — only rendered inside a local run session; cloud runs have no local session row. |
| `src/host/cron/cronResultDelivery.ts` / phone / Feishu cards | Excluded (explicitly out of scope in brief) | **Excluded** — brief states "push notifications, phone and Feishu cards" are not in scope. |

## Screenshot self-check

All four screenshots were captured at `1440×1180` against freshly built `dist/web/webServer.cjs` + `dist/renderer/` from tested code commit `57ba3d5168985c49d21e83420908c8d4477b0bc0` (run ID `task-180`, exit code `0`), committed under `docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/`, and visually inspected pixel-by-pixel.

### 1. `docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/zh-deny.png`
- **Image**: ![zh-deny](N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/zh-deny.png)
- **Tested commit**: `57ba3d5168985c49d21e83420908c8d4477b0bc0`
- **Decision & Receipt**: `decision=deny`, `source=local-ui`, card ID `cloud-cron-approval:3dfa272d1d6c5719bdf07e1810cb620eedce877c36d1f14fee04c3ff93fe5908`, receipt `{"success":true,"data":{"requestId":"cloud-cron-approval:3dfa272d1d6c5719bdf07e1810cb620eedce877c36d1f14fee04c3ff93fe5908","sessionId":null,"source":"cloud-cron"}}`
- **Stand-in finished frame**: `runId="manual:cloud-job-1:1798534804460:1"`, `sessionId="ae48d0b0-d663-4722-8294-a404d0da7df0"`, `status="ok"`, `completionStatus="succeeded"`, `summary="已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。"`
- **DB rows (SQLite `code-agent.db`, exact UUID match `ae48d0b0-d663-4722-8294-a404d0da7df0`)**:
  - `pending_approvals`: `id="cloud-cron-approval:3dfa272d1d6c5719bdf07e1810cb620eedce877c36d1f14fee04c3ff93fe5908"`, `kind="cloud_cron_approval"`, `status="rejected"`, `feedback=null`, `payload.runId="ae48d0b0-d663-4722-8294-a404d0da7df0"`
  - `cron_executions`: `id="231ba9a4-7f13-4ac8-8e80-5db1bfc855ae"`, `session_id=null`, `status="completed"`, `result='{"summary":"已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。","permissionDenied":{"count":1,"steps":[{"tool":"Bash","summary":"Bash","reason":"user"}]}}'`
- **Observed text & computed colors in image**:
  - Page title: `自动化`, active tab: `运行记录`, KPI tile: `0% 成功率`.
  - Run list row (`每日交接摘要`): status badge **`已拒绝`** in amber (`text-badge-warning bg-amber-500/10`, `color: rgb(180, 83, 9)`, `backgroundColor: oklab(0.769 0.0640531 0.176752 / 0.1)`); blue location pill `云端`; row reason `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`.
  - Detail panel (`执行详情 · 每日交接摘要`): top-right badge **`已拒绝`** in amber (`rgb(180, 83, 9)` on amber wash); amber heading `有命令没获批准`; sentence `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`; rerun button **`立即重跑`** + note `重新运行会再次请求批准`; `结果` shows **`已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。`** (substantive handoff preserved; NO `date -u`, NO `user-denied`); collapsed `查看技术详情` below.

### 2. `docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/en-deny.png`
- **Image**: ![en-deny](N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/en-deny.png)
- **Tested commit**: `57ba3d5168985c49d21e83420908c8d4477b0bc0`
- **Decision & Receipt**: `decision=deny`, `source=local-ui`, card ID `cloud-cron-approval:fe3c7e5ac99f66ecc7a946bc86652886cf34b2241abd7b3e5d561d4091353396`, receipt `{"success":true,"data":{"requestId":"cloud-cron-approval:fe3c7e5ac99f66ecc7a946bc86652886cf34b2241abd7b3e5d561d4091353396","sessionId":null,"source":"cloud-cron"}}`
- **Stand-in finished frame**: `runId="manual:cloud-job-1:1798534846985:1"`, `sessionId="2a9fed85-5795-480a-8d69-2f143e91c7e7"`, `status="ok"`, `completionStatus="succeeded"`, `summary="Summarized today's handoff items; date -u was user-denied and did not run."`
- **DB rows (SQLite `code-agent.db`, exact UUID match `2a9fed85-5795-480a-8d69-2f143e91c7e7`)**:
  - `pending_approvals`: `id="cloud-cron-approval:fe3c7e5ac99f66ecc7a946bc86652886cf34b2241abd7b3e5d561d4091353396"`, `kind="cloud_cron_approval"`, `status="rejected"`, `feedback=null`, `payload.runId="2a9fed85-5795-480a-8d69-2f143e91c7e7"`
  - `cron_executions`: `id="a0ce1712-ccc5-46ce-8608-dc9e87238769"`, `session_id=null`, `status="completed"`, `result='{"summary":"Summarized today'\''s handoff items; date -u was user-denied and did not run.","permissionDenied":{"count":1,"steps":[{"tool":"Bash","summary":"Bash","reason":"user"}]}}'`
- **Observed text & computed colors in image**:
  - Page title: `Automations`, active tab: `Run history`, KPI tile: `0% Success rate`.
  - Run list row (`Daily handoff summary`): status badge **`Declined`** in amber (`rgb(180, 83, 9)` on amber wash); blue location pill `Cloud`; row reason `An action was not approved (you declined it), so it did not run in the cloud.`.
  - Detail panel (`Run details · Daily handoff summary`): top-right badge **`Declined`** in amber (`rgb(180, 83, 9)` on amber wash); amber heading `A COMMAND WAS NOT APPROVED`; sentence `An action was not approved (you declined it), so it did not run in the cloud.`; rerun button **`Run again now`** + note `Running it again will ask for approval again`; `RESULT` shows **`Summarized today's handoff items. The timestamp step was declined and did not run.`** (substantive handoff preserved; NO `date -u`, NO `user-denied`); collapsed `Technical details` below.

### 3. `docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/zh-allow-once.png` (same-panel switch control)
- **Image**: ![zh-allow-once](N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/zh-allow-once.png)
- **Tested commit**: `57ba3d5168985c49d21e83420908c8d4477b0bc0`
- **Decision & Receipt**: Triggered via `立即重跑` in the same mounted panel; `decision=allow-once`, `source=local-ui`, card ID `cloud-cron-approval:84b350172f9baf5b09e4e55c7eb4c871d77f6356bfe7bb4f96c93b8298de1844`, receipt `{"success":true,"data":{"requestId":"cloud-cron-approval:84b350172f9baf5b09e4e55c7eb4c871d77f6356bfe7bb4f96c93b8298de1844","sessionId":null,"source":"cloud-cron"}}`
- **Stand-in finished frame**: `runId="manual:cloud-job-1:1798534817821:2"`, `sessionId="cb43d1a9-5085-48e6-aa9a-feba78ca4455"`, `status="ok"`, `completionStatus="succeeded"`, `summary="已整理今天的交接事项，并已标注时间（2026-12-29T09:00:00Z）。"`
- **DB rows (SQLite `code-agent.db`, exact UUID match `cb43d1a9-5085-48e6-aa9a-feba78ca4455`)**:
  - `pending_approvals`: `id="cloud-cron-approval:84b350172f9baf5b09e4e55c7eb4c871d77f6356bfe7bb4f96c93b8298de1844"`, `kind="cloud_cron_approval"`, `status="approved"`, `feedback=null`, `payload.runId="cb43d1a9-5085-48e6-aa9a-feba78ca4455"`
  - `cron_executions`: `id="b049e0ce-d773-4562-9dbe-10cf3cb5eb56"`, `session_id=null`, `status="completed"`, `result='{"summary":"已整理今天的交接事项，并已标注时间（2026-12-29T09:00:00Z）。"}'` (no `permissionDenied`)
- **Same-panel switch verification & observed text/colors**:
  - Pre-switch detail badge (declined Run #1 still selected): amber `已拒绝` (`rgb(180, 83, 9)`).
  - After clicking approved Run #2 in the same mounted panel: KPI tile `50% 成功率`; top row shows green **`完成`** (`text-badge-success bg-emerald-500/10`, `color: rgb(4, 120, 87)`, `backgroundColor: oklab(0.696 -0.162114 0.0511765 / 0.1)`); second row still shows amber **`已拒绝`** + reason for direct visual contrast; detail top-right badge switched cleanly to green **`完成`** (`color: rgb(4, 120, 87)`, `backgroundColor: oklab(0.696 -0.162114 0.0511765 / 0.1)`, **not amber**); no permission-denied section; `结果` shows `已整理今天的交接事项，并已标注时间（2026-12-29T09:00:00Z）。`.

### 4. `docs/evidence/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/en-allow-once.png` (same-panel switch control)
- **Image**: ![en-allow-once](N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI/en-allow-once.png)
- **Tested commit**: `57ba3d5168985c49d21e83420908c8d4477b0bc0`
- **Decision & Receipt**: Triggered via `Run again now` in the same mounted panel; `decision=allow-once`, `source=local-ui`, card ID `cloud-cron-approval:88ac98fb30b5a4671e793f9244adc83bdeab0c58970fd61dbbcc8dc8be298fb7`, receipt `{"success":true,"data":{"requestId":"cloud-cron-approval:88ac98fb30b5a4671e793f9244adc83bdeab0c58970fd61dbbcc8dc8be298fb7","sessionId":null,"source":"cloud-cron"}}`
- **Stand-in finished frame**: `runId="manual:cloud-job-1:1798534860266:2"`, `sessionId="01d35958-27fd-4481-b6f7-78a2718e6146"`, `status="ok"`, `completionStatus="succeeded"`, `summary="Summarized today's handoff items and stamped the time (2026-12-29T09:00:00Z)."`
- **DB rows (SQLite `code-agent.db`, exact UUID match `01d35958-27fd-4481-b6f7-78a2718e6146`)**:
  - `pending_approvals`: `id="cloud-cron-approval:88ac98fb30b5a4671e793f9244adc83bdeab0c58970fd61dbbcc8dc8be298fb7"`, `kind="cloud_cron_approval"`, `status="approved"`, `feedback=null`, `payload.runId="01d35958-27fd-4481-b6f7-78a2718e6146"`
  - `cron_executions`: `id="be60b2cb-b067-4fba-82ef-2d836618d98b"`, `session_id=null`, `status="completed"`, `result='{"summary":"Summarized today'\''s handoff items and stamped the time (2026-12-29T09:00:00Z)."}'` (no `permissionDenied`)
- **Same-panel switch verification & observed text/colors**:
  - Pre-switch detail badge (declined Run #1 still selected): amber `Declined` (`rgb(180, 83, 9)`).
  - After clicking approved Run #2 in the same mounted panel: KPI tile `50% Success rate`; top row shows green **`Done`** (`color: rgb(4, 120, 87)`, `backgroundColor: oklab(0.696 -0.162114 0.0511765 / 0.1)`, matching `outcomeWordsEn.outcomeWords.completed.badge.label`); second row still shows amber **`Declined`** + reason; detail top-right badge switched cleanly to green **`Done`** (`color: rgb(4, 120, 87)`, `backgroundColor: oklab(0.696 -0.162114 0.0511765 / 0.1)`, **not amber**); no permission-denied section; `RESULT` shows `Summarized today's handoff items and stamped the time (2026-12-29T09:00:00Z).`.

### Rework r1 Local Checks Summary (on `57ba3d5168985c49d21e83420908c8d4477b0bc0`)

#### Passed local checks
- `npm run typecheck` (`task-202`): **PASSED** (0 errors)
- `npx eslint <all 14 changed files>` (`task-202`): **PASSED** (0 errors, 0 warnings)
- `bash scripts/check-hardcoded-models.sh`: **PASSED** (`✓ 检查通过，无违规`)
- `node scripts/host-chinese-error-ratchet.mjs` (`task-202`): **PASSED** (`current=138 baseline=146`, outbound send inline ZH `0/0`)
- `node scripts/attention-budget-ratchet.mjs` (`task-202`): **PASSED** (`local=86/86`, `voice=103/103`)
- `node scripts/check-copy.mjs` (`task-202`): **PASSED** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs` (`task-202`): **PASSED** (`hardcoded-hex=0`, `bare-button=643 < 695`)
- Line counts (`wc -l`, max-lines=1000, `task-202`): `types.ts` 799, `cronApiClient.ts` 669, `CronExecutionDetail.tsx` 602, `cronAutomationBridge.ts` 500, `cronCloudRuntime.ts` 377, `cronApprovalBridge.ts` 255, `cronPermissionDenied.ts` 215, `CronExecutionList.tsx` 210, `cronCloud.ts` 57, `cronServiceStats.ts` 54 (all ≤ 1000)
- `npm run verify:webserver-boot` (`task-202`): **PASSED** (`✓ static: no external require of 5 must-bundle libs`, `✓ runtime boot reached HTTP stage with must-bundle libs hidden.`)
- `npx vitest run --maxWorkers=2 tests/unit/cron/cronApprovalBridge.test.ts tests/unit/cron/cronAutomationBridge.test.ts tests/unit/cron/cronStatsSuccessRateWindow.test.ts tests/renderer/components/cronPermissionDeniedBadge.test.tsx` (`task-100`): **PASSED** — 4 files, **113 passed**, 0 failed, 0 skipped
- `npx vitest run --maxWorkers=2 tests/unit/cron tests/renderer/cron tests/renderer/components/cronPermissionDeniedBadge.test.tsx tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx tests/renderer/components/cronFailurePlain.test.tsx` (`task-206`): **PASSED** — 118 files, **1833 passed**, 0 failed, 0 skipped
- `node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/cronBudgetEditorFields.spec.ts tests/e2e/cronDetailHeaderScroll.spec.ts` (`task-207`): **PASSED** — **5 passed**, 0 failed
- Real web build ZH & EN stand-in walkthrough (`task-180`): **PASSED** — 4 retrievable screenshots (`zh-deny.png`, `en-deny.png`, `zh-allow-once.png`, `en-allow-once.png`), DB UUID correlation, and same-panel transition verified

#### Unrun / pending downstream checks (separated)
- `NOT_RUN gates:fast / private-inputs / mini` — private-input probe returned `MISSING`; requires downstream verification where private inputs are mounted.
- `NOT_RUN ~/work/fleet-console/mini/bin/mq-focus.py` — Mac-mini-only wrapper absent in Linux cloud sandbox; covered directly by `npx vitest run --maxWorkers=2` over the exact targets (118 files, 1833 passed).
- `NOT_RUN ~/work/fleet-console/mini/bin/neo-realrun.mjs` — Mac-mini-only harness absent in Linux cloud sandbox; covered directly by freshly built `dist/web/webServer.cjs` + `dist/renderer/` + Playwright Chromium against local `127.0.0.1` stand-in servers.
- Pending GitHub Actions PR CI (`swarm-ci.yml`, `provider-symmetry`, `repository-structure`, `ai-review`) on the pushed Rework r1 HEAD.

证据档位：`static-contract` + `hermetic-protocol` + `fault-injection` + `real-runtime`

## Rework r2 (2026-12-29)

- **Branch & starting tip**: `mq/cloud-cron-approval-deny-status-ui` starting at `35f50862396512e08371e2c50c32290aeae50b9e` (PR #5482, ai-review comment `8200189058`).
- **Scope addressed**:
  - **I1 (Upheld & fixed)** — `src/shared/cronPermissionDenied.ts` (`splitDeniedStep`, `formatCloudPermissionDeniedSummary`) & `src/renderer/i18n/cronCloud.ts`:
    1. Only treat text before a denied command as the step subject when it matches `isPureStepName` (strict concise step-label guard that rejects connectors, filler/adverb prefixes, digits/punctuation, and completed-action/past-tense clauses). Split inline results joined by ZH/EN coordination/sequence connectors (`并` excluding `合并`/`并行`/`并发`/`并列`/`并非`/`并不`, `并且`, `然后`, `接着`, `随后`, `且`, `而且`, `同时`, `以及`, `但`/`但是`, `不过`, `然而`, `之后`/`以后`/`后`, `and`, `and then`, `but`, `then`, `while`, `when`, `before`, `after`, `yet`, `however`) or completed phrasing without a connector, keeping the completed work intact and falling back to `copy.timestamp` / `copy.action` for the denied step.
    2. Replace `allow-once` (`单次授权` / `one-time approval`) and `completionStatus` (`完成状态` / `completion status`) in place via `replaceCommandsAndWireTokens` instead of dropping the entire clause (`if (!OTHER_WIRE_TOKEN.test(safe))` removed).
  - **Review Nits (Fixed alongside root cause)**:
    1. `AFTER_COMMAND_DENIAL_GLUE` now accepts `step was` / `call was` / `command was` / `action was` and ZH `步骤被`/`命令时收到`, while `replaceCommandsAndWireTokens` collapses leading `the ` before EN `copy.command` (`the command`), preventing broken residual phrases like `but the the command step was  so no chart is attached`.
    2. `PURE_FILLER_ACTION` filters standalone prefixes like `尝试` / `随后` so they are never promoted to the declined step subject (`尝试已被拒绝` / `随后已被拒绝`).
- **Sibling audit**: `rg -n "formatCloudPermissionDeniedSummary|cloudDeniedSummary|OTHER_WIRE_TOKEN|DENIAL_TOKEN" src tests` confirmed `src/renderer/components/features/cron/CronExecutionDetail.tsx:171` is the sole caller of `formatCloudPermissionDeniedSummary` and `src/renderer/i18n/cronCloud.ts:30,69` are the sole ZH/EN copy definitions.

### Rework r2 Clause Mapping
- `deb05a002640d6e0` [①] runtime: Preserved from prior reproduction; host/runtime mapping unchanged since `35f50862396512e08371e2c50c32290aeae50b9e` and re-verified via reverse mutation below (`task-61`).
- `80768f2c470de5c9` [②] runtime: Fixed `formatCloudPermissionDeniedSummary` in `src/shared/cronPermissionDenied.ts` and `src/renderer/i18n/cronCloud.ts` so mixed completed-work + denied-step clauses and `allow-once`/`completionStatus` clauses keep the completed result while showing amber `已拒绝`/`Declined` or `审批未通过`/`Not approved` and hiding raw commands/wire tokens. Verified in `tests/renderer/components/cronPermissionDeniedBadge.test.tsx` (50/50 passed) and Playwright cron E2E (`task-76`, 5/5 passed).
- `3ee83a7dabe2acfa` [③] test: `tests/unit/cron/cronApprovalBridge.test.ts` (16/16), `tests/unit/cron/cronAutomationBridge.test.ts`, `tests/unit/cron/cronStatsSuccessRateWindow.test.ts`, and `tests/renderer/components/cronPermissionDeniedBadge.test.tsx` (50/50 including 12 new r2 regression cases) all passed (`task-51`: 4 files, 131 passed, 0 failed, 0 skipped; `task-68`: 118 files, 1851 passed, 0 failed, 0 skipped).

### Rework r2 Regression Proof (Red Before Fix → Green After Fix)
- Test file: `tests/renderer/components/cronPermissionDeniedBadge.test.tsx:630-744` (added before editing `src/shared/cronPermissionDenied.ts` or `src/renderer/i18n/cronCloud.ts`).

#### Raw red output (pre-fix on `35f50862396512e08371e2c50c32290aeae50b9e`, exit code `1`)
```text
⎯⎯⎯⎯⎯⎯ Failed Tests 12 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps completed work when joined to a denied command in the same clause (zh: 已整理今天的交接事项并执行 date -u 时收到 user-denied，命令未运行。)
AssertionError: expected '已整理今天的交接事项并已被拒绝，因此未执行。' to be '已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。' // Object.is equality
Expected: "已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已整理今天的交接事项并已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps completed work when joined to a denied command in the same clause (zh: 已整理今天的交接事项然后执行 curl -X 时收到 user-denied，命令未运行。)
AssertionError: expected '已整理今天的交接事项然后已被拒绝，因此未执行。' to be '已整理今天的交接事项；需要批准的操作已被拒绝，因此未执行。' // Object.is equality
Expected: "已整理今天的交接事项；需要批准的操作已被拒绝，因此未执行。"
Received: "已整理今天的交接事项然后已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps completed work when joined to a denied command in the same clause (zh: 已整理今天的交接事项执行 date -u 时收到 user-denied，命令未运行。)
AssertionError: expected '已整理今天的交接事项已被拒绝，因此未执行。' to be '已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。' // Object.is equality
Expected: "已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已整理今天的交接事项已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps completed work when joined to a denied command in the same clause (en: Saved the report and stamped the time with date -u: user-denied)
AssertionError: expected 'Saved the report and stamped the time…' to be 'Saved the report. The timestamp step …' // Object.is equality
Expected: "Saved the report. The timestamp step was declined and did not run."
Received: "Saved the report and stamped the time was declined and did not run."
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps completed work when joined to a denied command in the same clause (en: Saved the report and uploaded it with curl -X: user-denied)
AssertionError: expected 'Saved the report and uploaded it was …' to be 'Saved the report. The requested actio…' // Object.is equality
Expected: "Saved the report. The requested action was declined and did not run."
Received: "Saved the report and uploaded it was declined and did not run."
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and completionStatus tokens without dropping the result clause (zh: 上传经 allow-once 批准并生成 12 行报表；执行 date -u 时收到 user-denied。)
AssertionError: expected '标注当前时间的步骤已被拒绝，因此未执行。' to contain '生成 12 行报表'
Expected: "生成 12 行报表"
Received: "标注当前时间的步骤已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and completionStatus tokens without dropping the result clause (en: Upload ran with allow-once and generated a 12-row report; date -u was user-denied.)
AssertionError: expected 'The timestamp step was declined and d…' to contain 'generated a 12-row report'
Expected: "generated a 12-row report"
Received: "The timestamp step was declined and did not run."
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and completionStatus tokens without dropping the result clause (zh: 已生成 12 行报表（completionStatus: succeeded）；执行 date -u 时收到 user-denied。)
AssertionError: expected '标注当前时间的步骤已被拒绝，因此未执行。' to contain '已生成 12 行报表'
Expected: "已生成 12 行报表"
Received: "标注当前时间的步骤已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and completionStatus tokens without dropping the result clause (en: Generated 12 rows (completionStatus: succeeded); date -u was user-denied.)
AssertionError: expected 'The timestamp step was declined and d…' to contain 'Generated 12 rows'
Expected: "Generated 12 rows"
Received: "The timestamp step was declined and did not run."
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > cleans step-was glue and ignores filler prefixes before denied commands (en: Saved the summary, but the `python3 chart.py` step was user-denied, so no chart is attached.)
AssertionError: expected 'Saved the summary, but the the comman…' to be 'Saved the summary, so no chart is att…' // Object.is equality
Expected: "Saved the summary, so no chart is attached. The requested action was declined and did not run."
Received: "Saved the summary, but the the command step was  so no chart is attached. The requested action was declined and did not run."
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > cleans step-was glue and ignores filler prefixes before denied commands (zh: 尝试执行 date -u 时收到 user-denied。)
AssertionError: expected '尝试已被拒绝，因此未执行。' to be '标注当前时间的步骤已被拒绝，因此未执行。' // Object.is equality
Expected: "标注当前时间的步骤已被拒绝，因此未执行。"
Received: "尝试已被拒绝，因此未执行。"
 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > cleans step-was glue and ignores filler prefixes before denied commands (zh: 随后执行 ls -la 时收到 user-denied。)
AssertionError: expected '随后已被拒绝，因此未执行。' to be '需要批准的操作已被拒绝，因此未执行。' // Object.is equality
Expected: "需要批准的操作已被拒绝，因此未执行。"
Received: "随后已被拒绝，因此未执行。"
 Test Files  1 failed (1)
      Tests  12 failed | 38 skipped (50)
```

#### Raw green output (post-fix, exit code `0`)
```text
 ✓ tests/renderer/components/cronPermissionDeniedBadge.test.tsx (50 tests) 374ms

 Test Files  1 passed (1)
      Tests  50 passed (50)
```

### Rework r2 Acceptance ⑨ Reverse Mutation (backup copy, no `git checkout`)
- Command (run ID `task-61`): backed up `src/host/cron/cronCloudRuntime.ts` to `/tmp/cronCloudRuntime.ts.r2.bak`, removed the `if (run.action === 'finished' && execution.status === 'completed' && run.sessionId) { ... }` marker-attachment block, ran `npx vitest run tests/unit/cron/cronApprovalBridge.test.ts -t "attaches permissionDenied marker with reason user when a cloud exec approval is declined"`, restored via `cp /tmp/cronCloudRuntime.ts.r2.bak src/host/cron/cronCloudRuntime.ts && rm -f /tmp/cronCloudRuntime.ts.r2.bak`, and re-ran the test.

#### Raw red output (mutated, `MUTATED_EXIT=1`)
```text
 ❯ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 1 failed | 15 skipped) 238ms
     × attaches permissionDenied marker with reason user when a cloud exec approval is declined 236ms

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

 ❯ tests/unit/cron/cronApprovalBridge.test.ts:421:24

 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
MUTATED_EXIT=1
```

#### Raw green output (restored from backup copy, exit code `0`)
```text
 ✓ tests/unit/cron/cronApprovalBridge.test.ts (16 tests | 15 skipped) 226ms

 Test Files  1 passed (1)
      Tests  1 passed | 15 skipped (16)
```

### Rework r2 Verification Summary

#### Passed checks
- `npm run typecheck` (`task-50`): **PASSED** (0 errors)
- `npx eslint <all 14 changed files>` (`task-52`): **PASSED** (0 errors, 0 warnings)
- `node scripts/host-chinese-error-ratchet.mjs` (`task-52`): **PASSED** (`current=138 baseline=146`, outbound send inline ZH `0/0`)
- `node scripts/attention-budget-ratchet.mjs` (`task-52`): **PASSED** (`local=86/86`, `voice=103/103`)
- `node scripts/check-copy.mjs` (`task-52`): **PASSED** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs` (`task-52`): **PASSED** (`hardcoded-hex=0`, `bare-button=643 < 695`)
- `bash scripts/check-hardcoded-models.sh` (`task-52`): **PASSED**
- Line counts (`wc -l`, max-lines=1000, `task-52`): `types.ts` 799, `cronApiClient.ts` 669, `CronExecutionDetail.tsx` 602, `cronAutomationBridge.ts` 500, `cronCloudRuntime.ts` 377, `cronPermissionDenied.ts` 257, `cronApprovalBridge.ts` 255, `CronExecutionList.tsx` 210, `cronCloud.ts` 81, `cronServiceStats.ts` 54 (all ≤ 1000)
- Targeted unit & renderer tests (`task-51`): `npx vitest run --maxWorkers=2 tests/unit/cron/cronApprovalBridge.test.ts tests/unit/cron/cronAutomationBridge.test.ts tests/unit/cron/cronStatsSuccessRateWindow.test.ts tests/renderer/components/cronPermissionDeniedBadge.test.tsx` — **PASSED** (4 files, **131 passed**, 0 failed, 0 skipped)
- Broader cron unit & renderer suites (`task-68`): `npx vitest run --maxWorkers=2 tests/unit/cron tests/renderer/cron tests/renderer/components/cronPermissionDeniedBadge.test.tsx tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx tests/renderer/components/cronFailurePlain.test.tsx` — **PASSED** (118 files, **1851 passed**, 0 failed, 0 skipped)
- Playwright browser runtime & cron E2E (`task-76`, after `npm rebuild node-pty` for Linux x64): `node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/cronBudgetEditorFields.spec.ts tests/e2e/cronDetailHeaderScroll.spec.ts` — **PASSED** (**5 passed**, 0 failed)

#### Failed checks
- None (0 failed on final code).

#### Unrun / pending downstream checks
- Private-input probe (`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`): returned `MISSING`.
- `NOT_RUN gates:fast / private-inputs / mini` — private inputs are not mounted in this Linux cloud sandbox; requires downstream verification on the delivered HEAD.
- `NOT_RUN ~/work/fleet-console/mini/bin/mq-focus.py`, `~/work/fleet-console/mini/bin/mq-gate.sh`, and `~/work/fleet-console/mini/bin/neo-realrun.mjs` — Mac-mini-only wrapper paths absent in Linux cloud container.
- Pending GitHub Actions PR CI (`swarm-ci.yml`, `provider-symmetry`, `repository-structure`, `ai-review`) on the pushed Rework r2 HEAD.

证据档位：`static-contract` + `hermetic-protocol` + `fault-injection` + `real-runtime`

---

## Rework r4 (2026-12-29)

- **Branch & starting tip**: `mq/cloud-cron-approval-deny-status-ui` starting at `734983f223627aa324d93c2d0714d7280eee138a` (PR #5482; no rebase, no force-push).
- **Gap addressed (`80768f2c470de5c9` [②] runtime)**:
  - On `734983f223627aa324d93c2d0714d7280eee138a`, `formatCloudPermissionDeniedSummary` (`src/shared/cronPermissionDenied.ts:108,178`) only replaced the key `completionStatus` with `完成状态` / `completion status`, leaving the raw value (e.g. `完成状态: succeeded` / `completion status: succeeded`) visible in the denied run's detail view.
  - **Fix (`src/shared/cronPermissionDenied.ts:105-234`, `src/renderer/i18n/cronCloud.ts:30-79`)**:
    1. Added `stripWireAnnotations` + `removeSpanCleanly` in `src/shared/cronPermissionDenied.ts` to treat `completionStatus` (and `completion_status` / `completion-status`) as one unit: key + separator (`:`, `：`, `=`, optional spaces) + any value (quoted or unquoted, known or unknown word) + wrapping quotes/backticks/brackets (`()`, `（）`, `[]`, `【】`, `{}`, `` ` ``, `""`, `''`) that wrap only the annotation, cleaning up leftover separator punctuation and empty brackets **only at the removal site**.
    2. Removed the `completionStatus` translation key from `CloudDeniedSummaryCopy` (`src/shared/cronPermissionDenied.ts:264-275`) and `cronCloudZh`/`cronCloudEn` (`src/renderer/i18n/cronCloud.ts:30-40,68-78`) so the annotation is stripped cleanly instead of translated.
    3. Never drops or rewrites the rest of the clause containing the annotation, never globally replaces `succeeded` (legitimate business prose like `The upload succeeded` and `The backup succeeded` stays intact), and never modifies unrelated empty brackets elsewhere in the text (`(notes: ())`).
    4. Audited and fixed sibling wire tokens handled by `formatCloudPermissionDeniedSummary` for the same half-translated/half-stripped key/value shape (detailed under `## Siblings` below).
- **Model-visible / prompt-gate check**: Zero prompt files were modified. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (unchanged); `docs/prompt-changes/N-CLOUD-CRON-APPROVAL-DENY-STATUS-UI.md` is not applicable.
- **Private inputs probe**:
  ```text
  $ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log('PRIVATE_INPUTS=' + (resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING'))"
  PRIVATE_INPUTS=MISSING
  ```
  Result: `NOT_RUN gates:fast / private-inputs / mini`

## Siblings

Internal tokens already handled by `formatCloudPermissionDeniedSummary` (`src/shared/cronPermissionDenied.ts:105-145`) audited for the same half-translated / half-stripped key/value shape:

| Internal token | Before (on `734983f22362`) | Finding & Fix (Rework r4) |
|---|---|---|
| `completionStatus` (`completion_status` / `completion-status`) | Replaced only the key with `完成状态` / `completion status`, leaving `: succeeded`, `=failed`, `：unknown_state`, `": "partial_ok"` exposed | **Fixed** — removed whole key/separator/value unit (plus wrapping quotes/brackets and local separator cleanup only at the removal site) and deleted unused `completionStatus` i18n keys. |
| `allow-once` (`allow_once`) | Prose form (`经 allow-once 批准` / `with allow-once`) translated cleanly; key/value forms (`（decision: allow-once）`, `(allow-once: true)`) rendered half-translated `（decision: 单次授权）` / `(one-time approval: true)` | **Fixed** — prose `allow-once` stays translated to `单次授权` / `one-time approval`, while wire key/value forms (`<wireMetaKey>[:：=]allow-once` and `allow-once[:：=]<value>`) are stripped as one unit. |
| `user-denied` & other `DENIAL_TOKEN` values (`user_denied`, `approval-denied`, `approval-rejected`, `approval-timeout`, `approval-expired`, `permission-denied`, `permissionDenied`, `CLOUD_CRON_APPROVAL_EXPIRED`) | Prose/command denial forms (`执行 date -u 时收到 user-denied`, `date -u: user-denied`) worked via `splitDeniedStep`; wire key/value forms (`（status: user-denied）`, `{"reason": "user-denied"}`, `(permissionDenied: true)`) left broken fragments `（status: ）`, `{"reason": ""}`, `(: true)` | **Fixed** — prose/command denial forms still route through `splitDeniedStep` (preserving `标注当前时间的步骤` / `The timestamp step`), while wire key/value forms (`<wireMetaKey>[:：=]<denialToken>` and `<denialToken>[:：=]<value>`) are stripped cleanly as one unit and the refusal sentence is still emitted. |
| `` `exec` `` (in `OTHER_WIRE_TOKEN` / `RAW_SHELL_COMMAND_PATTERN`) | Standalone `` `exec` `` mapped to `命令` / `the command`; key/value form (``（tool: `exec`）``) rendered half-translated `（tool: 命令）` | **Fixed** — ``tool[:：=]`exec` `` (and quoted `"exec"` / `'exec'`) stripped as one unit; prose `` `exec` `` unchanged. |
| Unrelated keys / legitimate prose (`succeeded` outside annotation, unrelated `()`) | N/A | **Verified safe (not touched)** — `succeeded` in prose (`The upload succeeded`, `The backup succeeded`) and pre-existing `(notes: ())` are preserved verbatim. |

### Rendered ZH and EN Detail Text (Before vs After)

Fixture inputs (`tests/renderer/components/cronPermissionDeniedBadge.test.tsx:685-735`, `runsOn: 'cloud'`, `permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] }`):
- **ZH stored summary** (never mutated): `已生成 12 行报表（completionStatus: succeeded）；执行 date -u 时收到 user-denied。`
  - **Before (`734983f22362`)**:
    - Header badge: `已拒绝` (amber)
    - Refusal reason (`cron-permission-denied-sentence`): `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`
    - Result summary (`cron-result-summary`): `已生成 12 行报表（完成状态: succeeded）；标注当前时间的步骤已被拒绝，因此未执行。` ← leaked `完成状态: succeeded`
  - **After (Rework r4)**:
    - Header badge: `已拒绝` (amber)
    - Refusal reason (`cron-permission-denied-sentence`): `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`
    - Result summary (`cron-result-summary`): `已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。` ← zero `completionStatus`, `完成状态`, or `succeeded`; 12-row report and refusal reason preserved
- **EN stored summary** (never mutated): `Generated 12 rows (completionStatus: succeeded); date -u was user-denied.`
  - **Before (`734983f22362`)**:
    - Header badge: `Declined` (amber)
    - Refusal reason (`cron-permission-denied-sentence`): `An action was not approved (you declined it), so it did not run in the cloud.`
    - Result summary (`cron-result-summary`): `Generated 12 rows (completion status: succeeded). The timestamp step was declined and did not run.` ← leaked `completion status: succeeded`
  - **After (Rework r4)**:
    - Header badge: `Declined` (amber)
    - Refusal reason (`cron-permission-denied-sentence`): `An action was not approved (you declined it), so it did not run in the cloud.`
    - Result summary (`cron-result-summary`): `Generated 12 rows. The timestamp step was declined and did not run.` ← zero `completionStatus`, `completion status`, or `succeeded`; 12-row report and refusal reason preserved

### Rework r4 Red → Green Proof (Backup-Copy Negative Control, no `git checkout --`)

- Procedure (`task-55`): backed up fixed `src/shared/cronPermissionDenied.ts` and `src/renderer/i18n/cronCloud.ts` to `/tmp/r4-fixed-bak/`, loaded the `734983f223627aa324d93c2d0714d7280eee138a` versions via `git show`, ran `npx vitest run tests/renderer/components/cronPermissionDeniedBadge.test.tsx`, restored both files from `/tmp/r4-fixed-bak/` (`cp`), removed `/tmp/r4-fixed-bak/`, and re-ran the full test file.

#### Raw red lines against old formatter (`task-55`, `OLD_FORMATTER_EXIT=1`)
```text
 ⎯⎯⎯⎯⎯⎯ Failed Tests 14 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and strips completionStatus annotation without dropping the result clause (zh: 已生成 12 行报表（completionStatus: succeeded）；执行 date -u 时收到 user-denied。)
AssertionError: expected '已生成 12 行报表（完成状态: succeeded）；标注当前时间的步骤…' to be '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。' // Object.is equality
Expected: "已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已生成 12 行报表（完成状态: succeeded）；标注当前时间的步骤已被拒绝，因此未执行。"
 ❯ tests/renderer/components/cronPermissionDeniedBadge.test.tsx:725:18

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > replaces allow-once and strips completionStatus annotation without dropping the result clause (en: Generated 12 rows (completionStatus: succeeded); date -u was user-denied.)
AssertionError: expected 'Generated 12 rows (completion status:…' to be 'Generated 12 rows. The timestamp step…' // Object.is equality
Expected: "Generated 12 rows. The timestamp step was declined and did not run."
Received: "Generated 12 rows (completion status: succeeded). The timestamp step was declined and did not run."
 ❯ tests/renderer/components/cronPermissionDeniedBadge.test.tsx:725:18

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips completionStatus annotation across values, separators, quotes, and brackets (zh: 已生成 12 行报表，completionStatus=failed；执行 date -u 时收到 user-denied。)
Expected: "已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已生成 12 行报表，完成状态=failed；标注当前时间的步骤已被拒绝，因此未执行。"

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips completionStatus annotation across values, separators, quotes, and brackets (zh: 已生成 12 行报表【completionStatus：unknown_state】；执行 date -u 时收到 user-denied。)
Expected: "已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已生成 12 行报表【完成状态：unknown_state】；标注当前时间的步骤已被拒绝，因此未执行。"

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips completionStatus annotation across values, separators, quotes, and brackets (en: Generated 12 rows {"completionStatus": "partial_ok"}; date -u was user-denied.)
Expected: "Generated 12 rows. The timestamp step was declined and did not run."
Received: "Generated 12 rows {"completion status": "partial_ok"}. The timestamp step was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips completionStatus annotation across values, separators, quotes, and brackets (en: Generated 12 rows (upload ok, completionStatus: failed); date -u was user-denied.)
Expected: "Generated 12 rows (upload ok). The timestamp step was declined and did not run."
Received: "Generated 12 rows (upload ok, completion status: failed). The timestamp step was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips completionStatus annotation across values, separators, quotes, and brackets (en: Generated 12 rows (notes: ()) (completionStatus: failed); date -u was user-denied.)
Expected: "Generated 12 rows (notes: ()). The timestamp step was declined and did not run."
Received: "Generated 12 rows (notes: ()) (completion status: failed). The timestamp step was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > keeps legitimate business text containing succeeded outside completionStatus annotation (en: The upload succeeded (completionStatus: succeeded); date -u was user-denied.)
Expected: "The upload succeeded. The timestamp step was declined and did not run."
Received: "The upload succeeded (completion status: succeeded). The timestamp step was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (zh: 已生成 12 行报表（decision: allow-once）；执行 date -u 时收到 user-denied。)
Expected: "已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已生成 12 行报表（decision: 单次授权）；标注当前时间的步骤已被拒绝，因此未执行。"

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (en: Generated 12 rows (allow-once: true); date -u was user-denied.)
Expected: "Generated 12 rows. The timestamp step was declined and did not run."
Received: "Generated 12 rows (one-time approval: true). The timestamp step was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (zh: 已生成 12 行报表（status: user-denied）。)
Expected: "已生成 12 行报表。需要批准的操作已被拒绝，因此未执行。"
Received: "已生成 12 行报表（status: ）。需要批准的操作已被拒绝，因此未执行。"

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (en: Generated 12 rows {"reason": "user-denied"}.)
Expected: "Generated 12 rows. The requested action was declined and did not run."
Received: "Generated 12 rows {"reason": ""}. The requested action was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (en: Generated 12 rows (permissionDenied: true).)
Expected: "Generated 12 rows. The requested action was declined and did not run."
Received: "Generated 12 rows (: true). The requested action was declined and did not run."

 FAIL  tests/renderer/components/cronPermissionDeniedBadge.test.tsx > cloud permission-denied runs in CronExecutionList and CronExecutionDetail > strips sibling wire key/value annotations without half-translating them (zh: 已生成 12 行报表（tool: `exec`）；执行 date -u 时收到 user-denied。)
Expected: "已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。"
Received: "已生成 12 行报表（tool: 命令）；标注当前时间的步骤已被拒绝，因此未执行。"

 Test Files  1 failed (1)
      Tests  14 failed | 49 passed (63)
OLD_FORMATTER_EXIT=1
```

#### Raw green lines after restoring fix from backup copy (`task-55`, exit code `0`)
```text
 ✓ tests/renderer/components/cronPermissionDeniedBadge.test.tsx (63 tests) 751ms

 Test Files  1 passed (1)
      Tests  63 passed (63)
```

### Updated Acceptance 2 Self-Check (`80768f2c470de5c9` [②])
- [x] ZH 12-row report denied run renders `已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。` with amber `已拒绝` badge and refusal reason `有操作没有获批准（你当时拒绝了它），云端没有执行这一步。`; full visible detail text contains none of `completionStatus`, `完成状态`, `completion status`, or `succeeded`.
- [x] EN 12-row report denied run renders `Generated 12 rows. The timestamp step was declined and did not run.` with amber `Declined` badge and refusal reason `An action was not approved (you declined it), so it did not run in the cloud.`; full visible detail text contains none of `completionStatus`, `完成状态`, `completion status`, or `succeeded`.
- [x] Different values (`failed`, `unknown_state`, `partial_ok`), separators (`=`, `：`, `:`), JSON quotes (`{"completionStatus": "partial_ok"}`), bracketed sibling text (`(upload ok, completionStatus: failed)`), and unrelated empty brackets (`(notes: ())`) all behave cleanly.
- [x] Legitimate business prose containing `succeeded` outside `completionStatus` (`The upload succeeded`, `The backup succeeded`) stays intact.
- [x] Sibling wire key/value annotations (`decision: allow-once`, `allow-once: true`, `status: user-denied`, `{"reason": "user-denied"}`, `permissionDenied: true`, ``tool: `exec` ``) are stripped cleanly without half-translation, while prose `allow-once` (`上传经 单次授权 批准并生成 12 行报表`) and joined completed work (`已整理今天的交接事项并执行 date -u 时收到 user-denied，命令未运行。`) stay intact.
- [x] Stored `execution.result.summary` is never modified, denial is still decided strictly from structured `permissionDenied` approval data, and normal approved runs / clean summaries render unchanged.

### Rework r4 Verification Summary

#### Passed checks
- `npm run typecheck` (`task-60`): **PASSED** (0 errors)
- `npx eslint` on all 14 PR-changed files (`task-86`, including `src/shared/cronPermissionDenied.ts`, `src/renderer/i18n/cronCloud.ts`, `tests/renderer/components/cronPermissionDeniedBadge.test.tsx`): **PASSED** (0 errors, 0 warnings)
- `bash scripts/check-hardcoded-models.sh` (`task-61`): **PASSED**
- `node scripts/host-chinese-error-ratchet.mjs` (`task-61`): **PASSED** (`current=138 baseline=146`, outbound send inline ZH `0/0`)
- `node scripts/attention-budget-ratchet.mjs` (`task-61`): **PASSED** (`local=86/86`, `voice=103/103`)
- `node scripts/check-copy.mjs` (`task-61`): **PASSED** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs` (`task-61`): **PASSED** (`hardcoded-hex=0`, `bare-button=643 < 695`)
- Line counts (`wc -l`, max-lines=1000, `task-61`): `src/shared/cronPermissionDenied.ts` 370, `src/renderer/i18n/cronCloud.ts` 79, `tests/renderer/components/cronPermissionDeniedBadge.test.tsx` 890 (all ≤ 1000)
- Targeted unit & renderer tests (`task-86`): `npx vitest run --maxWorkers=2 tests/unit/cron/cronApprovalBridge.test.ts tests/unit/cron/cronAutomationBridge.test.ts tests/unit/cron/cronStatsSuccessRateWindow.test.ts tests/renderer/components/cronPermissionDeniedBadge.test.tsx` — **PASSED** (**4 files, 144 passed, 0 failed, 0 skipped**)
- Full cron focus suites (direct Vitest equivalent of `mq-focus.py` targets, `task-62`): `npx vitest run --maxWorkers=2 tests/unit/cron tests/renderer/cron tests/renderer/components/cronPermissionDeniedBadge.test.tsx tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx tests/renderer/components/cronFailurePlain.test.tsx` — **PASSED** (**118 files, 1864 passed, 0 failed, 0 skipped**)
- Playwright browser runtime & cron E2E (`task-74`, after `npm rebuild node-pty` for Linux x64): `node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/cronBudgetEditorFields.spec.ts tests/e2e/cronDetailHeaderScroll.spec.ts` — **PASSED** (**5 passed, 0 failed**)

#### Failed checks
- None (0 failed on final code).

#### Unrun / pending downstream checks
- `NOT_RUN gates:fast / private-inputs / mini` — private-input probe (`resolveAnswerSideRoot(process.cwd())`) returned `MISSING` in this cloud sandbox; requires downstream verification on the delivered HEAD where private inputs are mounted.
- `NOT_RUN ~/work/fleet-console/mini/bin/mq-focus.py` and `NOT_RUN ~/work/fleet-console/mini/bin/mq-gate.sh` — Mac-mini-only wrapper paths absent in Linux cloud container; exact Vitest focus targets were run directly (`task-62`: 118 files, 1864 passed).
- Pending GitHub Actions PR CI (`swarm-ci.yml`, `provider-symmetry`, `repository-structure`, `ai-review`) on the pushed Rework r4 HEAD.

证据档位：`static-contract` + `hermetic-protocol` + `fault-injection` + `real-runtime`
