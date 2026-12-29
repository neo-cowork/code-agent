# Evidence: N-CLOUD-RUN-RETENTION-SRV-SWEEP

## Scope, Rationale & Regression Boundary
- **Modified areas**: `src/shared/constants/cloudRun.ts`, `src/shared/i18n/cloudRunRetention.ts`, `src/host/services/core/database/schemaCloudRunLedger.ts`, `src/host/services/core/repositories/CloudRunRepository.ts`, `src/host/services/core/repositories/cloudRunRetentionRepository.ts`, `src/host/services/cloudRun/cloudRunRetention.ts`, `src/host/services/infra/notificationService.ts`, `src/web/routes/agent.ts`, `tests/unit/services/cloudRunRetention.test.ts`.
- **Why these directories are touched**: Retention durations/limits belong in `src/shared/constants/cloudRun.ts` and user-facing notice texts in `src/shared/i18n/cloudRunRetention.ts` (single source of truth, no hardcoded literals or inline Chinese strings); schema/repository/service/banner belong under `src/host/services/`; service-mode startup wiring belongs beside `CloudCronScheduler` in `src/web/routes/agent.ts` (only the import and `isWebServiceMode()` start call were added). `.github/workflows/` was not touched.
- **Regression scope**: Service-mode cloud run workspace lifecycle only. Desktop mode never starts `CloudRunRetentionSweep`. Production rows with `export_available IS NULL` or `0` receive no notices and no deletions until `N-CLOUD-RUN-RETENTION-EXPORT` sets `export_available = 1`.

## Judgment Calls
1. **Backoff exhaustion threshold**: Delays double from 1h to 24h (`1, 2, 4, 8, 16, 24, 24, 24, 24, 24` = 151h). Attempt 11 adds 24h (`175h >= 168h` / 7 days), so attempt 11 sets `next_cleanup_retry_at = NULL`, preserves all four failure fields, and sends one exhausted-cleanup notice (`cleanup_exhausted_notified_at`).
2. **Crash-after-removal vs. external loss after failed attempt**: On `ENOENT`, an `active` row with `last_cleanup_attempt_at !== null` (or a `cleanup_failed` row whose retry attempt started with `last_cleanup_attempt_at >= next_cleanup_retry_at`) resolves to `cleaned`; otherwise, if the parent directory is readable it resolves to `lost`, and if the parent directory is unreadable it records `cleanup_failed`.
3. **Linux cloud sandbox `birthtime` limitation**: On Linux ext4/overlayfs, `touch -t` modifies `mtime`/`atime` but cannot backdate kernel `statx` `birthtime`. In the isolated service-mode real run on Linux, run B's freshly created folder therefore has `birthtime > terminalAt` and safely hits `lost_recreated_after_terminal` (fail-closed), while real folder deletion with `birthtime <= terminalAt` is proven with real temporary folders and an injected clock in `tests/unit/services/cloudRunRetention.test.ts`.

---

## Acceptance Evidence (①–⑧)

### ①
> ① Parked and live runs do not expire: `queued`, `running`, `waiting-approval`, `waiting-reconnect`, and a terminal run whose session has a live run, all keep folder and status 30 days later. `countInFlight` and the queue positions are identical before and after a tick that deletes, fails and retries.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `① Parked and live runs do not expire` (2/2 tests passed).
- Covers `queued`, `running`, `waiting-approval` (`ledger.transition`), `waiting-reconnect` (`ledger.transition`), a terminal run with a live session in `runRegistry`, and a terminal run whose session has another non-terminal cloud run in SQLite, all 30 days later.
- Asserts `ledger.countInFlight(ACCOUNT)` and `ledger.queuedSnapshot()` are identical before and after a tick that simultaneously cleans 2 runs (1 initial + 1 retry) and fails 1 run.

### ②
> ② No path to `cleaned` without both gates: a table test covers no notice, only the first, final notice under 24 hours old, a failed message save, a notice older than `basis`, and export NULL, 0, or withdrawn after the notices. None deletes. With all conditions met the folder is gone, and state, transitions, messages and `workspace_path` are unchanged.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `② No path to cleaned without both gates` (10/10 tests passed: 8-row table test + happy-path batching/i18n/banner-failure test + missing-session & non-overlapping tick test).
- Confirmed all 8 blocked combinations keep folder on disk and `workspace_status = 'active'`.
- Confirmed happy path removes both folders, sets `workspace_status = 'cleaned'`, `workspace_cleaned_at`, `workspace_cleaned_by = 'retention'`, and leaves `state`, `cloud_run_transitions`, `messages`, and `workspace_path` unchanged.

### ③
> ③ `lost` is not `cleaned`: folder missing beforehand → `lost`; crash after removal but before the status write → `cleaned` on the next tick; unreadable parent → `cleanup_failed`.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `③ lost is not cleaned` (1/1 test passed).
- Confirmed missing folder with readable parent → `lost` (`workspace_cleaned_at = NULL`), crash after `rm` (with `last_cleanup_attempt_at` persisted before `rm`) → `cleaned` on next tick, missing folder with unreadable parent (`EACCES`) → `cleanup_failed` (`cleanup_error_class = 'permission'`).

### ④
> ④ Failure: each error class is produced once; the four fields, the retry times and the stop after 7 days are asserted; a later success ends as `cleaned`.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `④ Failure classes, backoff, 7-day stop, and eventual retry success` (1/1 test passed).
- Produced and asserted all four classes (`storage-unavailable`, `permission`, `partial`, `other`), all four fields (`last_cleanup_attempt_at`, `cleanup_error_class`, `cleanup_attempt_count`, `next_cleanup_retry_at`), doubling delays (`1h, 2h, 4h, 8h, 16h, 24h x 5`) stopping at attempt 11 (`next_cleanup_retry_at = NULL`) with a single user notice, and retry recovery ending as `cleaned` (`workspace_cleaned_by = 'retry'`).

### ⑤
> ⑤ Only registered run folders are deleted: NULL path, the work root itself, a path outside it, a symlink and a user-named folder survive. A folder with the same name rebuilt by a local session survives with its files, both at the first deletion and at a retry. A folder another session points to or into survives. A throwing ownership query deletes nothing.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `⑤ Only registered run folders are deleted` (1/1 test passed).
- Confirmed survival of NULL path, work root, outside path, symlink (and target), user-named folder, exact other-session folder, parent of another session's subdirectory (fork), throwing `listOtherSessionWorkingDirectories`, and folders rebuilt after `terminalAt` (both on first delete and on retry after `cleanup_failed`, leaving files intact and marking `lost`).

### ⑥
> ⑥ Wiring: through `createAgentRouter` and its startup hook, the sweep starts in service mode and not in desktop mode.

- **Verified by**: `tests/unit/services/cloudRunRetention.test.ts` → `⑥ Wiring through createAgentRouter startup hook` (1/1 test passed).
- Confirmed `CloudRunRetentionSweep.prototype.start` is NOT called when `CODE_AGENT_SERVICE_MODE` is unset, and IS called once after `cloudRunRuntime.runStartupSweep()` settles when `CODE_AGENT_SERVICE_MODE=1`.

### ⑦
> ⑦ Reverse mutations, each from a backup copy: remove the notice gate, the export gate, the creation-time check, the other-session check, and the live-run check. Each turns a named test red. Paste the raw red lines, restore from the backup copy (not `git checkout -- <file>`), paste green.

Each mutation was applied to `src/host/services/cloudRun/cloudRunRetention.ts` after backing up to a temp copy and restored with `fs.copyFileSync(backup, target)`:

1. **Remove notice gate** (exit 1):
```text
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ② No path to cleaned without both gates > batches notices per session and kind, tolerates banner failure, formats zh/en without paths/ids, and cleans when all gates pass 40ms
   → expected +0 to be 1 // Object.is equality
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ② No path to cleaned without both gates > gives no notice for missing session and skips overlapping ticks 42ms
   → expected +0 to be 1 // Object.is equality
      Tests  2 failed | 14 passed (16)
```

2. **Remove export gate** (exit 1):
```text
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ② No path to cleaned without both gates > does not delete when: export NULL 41ms
   → expected 1 to be +0 // Object.is equality
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ② No path to cleaned without both gates > does not delete when: export 0 39ms
   → expected 1 to be +0 // Object.is equality
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ② No path to cleaned without both gates > does not delete when: export withdrawn after notices 38ms
   → expected 1 to be +0 // Object.is equality
      Tests  3 failed | 13 passed (16)
```

3. **Remove creation-time check** (exit 1):
```text
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ⑤ Only registered run folders are deleted > preserves NULL path, work root, outside path, symlink, user-named folder, other-session folder/subfolder, throwing ownership query, and recreated folders (first delete and retry) 77ms
   → expected false to be true // Object.is equality
      Tests  1 failed | 15 passed (16)
```

4. **Remove other-session check** (exit 1):
```text
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ⑤ Only registered run folders are deleted > preserves NULL path, work root, outside path, symlink, user-named folder, other-session folder/subfolder, throwing ownership query, and recreated folders (first delete and retry) 53ms
   → expected 2 to be +0 // Object.is equality
      Tests  1 failed | 15 passed (16)
```

5. **Remove live-run check** (exit 1):
```text
 × tests/unit/services/cloudRunRetention.test.ts > CloudRunRetentionSweep > ① Parked and live runs do not expire > keeps folders and active status for queued, running, waiting-approval, waiting-reconnect, and live-session terminal runs 30 days later 73ms
   → expected 2 to be +0 // Object.is equality
      Tests  1 failed | 15 passed (16)
```

**After restoring from backup copy (exit 0)**:
```text
 ✓ tests/unit/services/cloudRunRetention.test.ts (16 tests) 991ms
 Test Files  1 passed (1)
      Tests  16 passed (16)
```

### ⑧
> ⑧ Expected gain: cloud work has a stated keep-until time and is not removed before the user was told twice and could take it out — proven by the seeded run below plus ②. State clearly that live effect starts with the export ticket.

- **Live effect**: Until `N-CLOUD-RUN-RETENTION-EXPORT` sets `export_available = 1`, production sends no notice and deletes nothing. This is intentional so no notice promises an export before the export endpoint exists.
- **Isolated service-mode real run** (`dist/web/webServer.cjs` with `CODE_AGENT_SERVICE_MODE=1` and isolated temp `CODE_AGENT_DATA_DIR`, sessions A/B/C/D created via `POST /api/sessions`, folders under isolated work root):
  - **Before restart 1**:
    - `ls workRoot`: `["任务_1201_A", "任务_1201_B", "任务_1201_C", "任务_1201_D"]`
    - `run-A`: `workspace_status=active, retention_notice_at=null, export_available=1`
    - `run-B`: `workspace_status=active, retention_notice_at=1797536438527, retention_final_notice_at=1798054838527, export_available=1`
    - `run-C`: `workspace_status=active, retention_notice_at=1797536438527, retention_final_notice_at=1798054838527, export_available=null`
    - `run-D`: `workspace_status=active, retention_notice_at=1797536438527, retention_final_notice_at=1798054838527, export_available=1`
  - **After restart 1 (real startup hook)**:
    - `run-A`: `retention_notice_at=1798227640403`, 1 saved notice in `messages`: `"本次云端任务生成的文件将保留至 2027/01/01 19:40。如需保存到本地，请在此之前导出；到期后文件将被清理，对话记录会继续保留。"`
    - `run-C`: untouched (`workspace_status=active`, log `reason: 'export_unavailable_before_delete'`).
    - `run-D`: file intact, `workspace_status=lost` (created today > `terminalAt`).
    - `run-B`: on Linux ext4, `birthtime` cannot be backdated via `touch -t`, so `run-B` also safely resolved to `lost` (folder preserved); real deletion with `birthtime <= terminalAt` is proven in unit tests ②/④.
  - **After restart 2**: `run-A` message count remained `1`, all rows and `ls` output identical (no duplicate notice, no further change).
  - **Retention log lines**:
    ```text
    2026-12-25T19:40:40.421Z INFO [WebServer] [CloudRunRetention] decision { ... }
    2026-12-25T19:40:40.438Z INFO [WebServer] [CloudRunRetention] decision { runId: 'run-C', reason: 'export_unavailable_before_delete' }
    2026-12-25T19:40:43.937Z INFO [WebServer] [CloudRunRetention] decision { runId: 'run-C', reason: 'export_unavailable_before_delete' }
    ```
  - Note: macOS-only `neo-realrun.mjs` / `stat -f %SB` / web-build screenshot are not available on this Linux cloud sandbox; macOS real-run backdate (`touch -t` + `stat -f %SB`) and web-build screenshot remain for local macOS verification if needed.

---

## Required Local Checks
- `npx eslint <9 changed files>`: **PASS** (0 errors, 0 warnings)
- `npm run -s typecheck`: **PASS** (exit 0)
- `node scripts/tsc-tests-ratchet.mjs`: `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0` — **PASS**
- `node scripts/host-chinese-error-ratchet.mjs`: `中文 error 字面量 current=146 baseline=146`, `同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0` — **PASS**
- `node scripts/attention-budget-ratchet.mjs`: `本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103` — **PASS**
- `node scripts/check-copy.mjs`: `[pressure-word] 0`, `[ellipsis] 0`, `[jargon] 0/4` — **PASS**
- Public `gates:fast` checks (`check-provider-symmetry.sh`, `shell-fail-loud-lint.mjs`, `check-no-direct-app-exec.mjs`, `shared-host-boundary.mjs`, `user-visible-leak.mjs`, `check-prompt-version-bump.sh`, `check-hardcoded-models.sh`): **ALL PASS**. (`npm run gates:fast` exited at `inputs` because the private sibling repo `../code-agent-private-archive/eval` is not mounted in this cloud sandbox.)
- Unit tests:
  - `npx vitest run tests/unit/services/cloudRunRetention.test.ts`: **1 passed (1), 16 passed (16)**
  - `npx vitest run tests/unit/repositories tests/unit/services/cloudRun*.test.ts tests/unit/services/cloudBudget.test.ts tests/unit/services/cloudCronScheduler.test.ts tests/unit/services/cloudQueueEta.test.ts tests/unit/web/cloudRunWorkspace.test.ts tests/unit/web/agentRouter.test.ts`: **30 passed (30), 587 passed (587)**

证据档位：static-contract + hermetic-protocol + live-runtime-isolated (Linux service-mode `webServer.cjs` startup sweep)
