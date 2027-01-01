# Evidence: N-QA26-20-CLOUD-RETENTION

- Ticket: `N-QA26-20-CLOUD-RETENTION` — Separate failed retention saves from failed banners across restart (`code-agent` repo)
- Branch: `mq/qa26-20-cloud-retention`
- Acceptance baseline (`origin/main` fetched at run start): `2eefcad274cab679e5428434b06f519ee60ac024`
- Environment: Linux cloud container, Node `v24.15.0`, npm `11.12.1`, `CI=true`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`
- Write paths added:
  - `tests/unit/services/cloudRunRetention.notices.test.ts` (726 lines)
  - `tests/integration/cloudRunRetention.restart.test.ts` (747 lines)
  - `docs/evidence/N-QA26-20-CLOUD-RETENTION.md` (this file)
- Runtime edits committed: **none** (confirmed `git diff -- src/host/services/cloudRun/cloudRunRetention.ts` empty after reverse-mutation restore; SHA-256 matched `d0538240e330e9a998b1637dddfbd5d2322d2c67cd440a2e5e252f621b28d276`).
- Evidence classes: `static-contract` + `hermetic-protocol` + `fault-injection` (no `real-runtime` — out of scope: live service-mode web server, native notifications, production data, live accounts).

## Evidence by clause

| Clause ID | Tag | Original Requirement | Tested Commit / Entry Point | Status | Raw Proof Location |
|---|---|---|---|---|---|
| `49cb50483f69388a` | `[①]` flow,storage,test | `"固定时钟，最后通知写入失败、弹窗失败、任务重启分别注入。测试仅用归属明确的临时目录。"` | `2eefcad274cab679e5428434b06f519ee60ac024` + new test files / `CloudRunRetentionSweep.tick()` | PASS | `tests/unit/services/cloudRunRetention.notices.test.ts:297-507`; `tests/integration/cloudRunRetention.restart.test.ts:372-745` |
| `8cb057e8aa9bbbd6` | `[②]` flow,storage | `"分开验证未落库与已落库未弹窗，不重复记录，清理前置条件未满足时不清理。重启后按持久状态判定。"` | `2eefcad274cab679e5428434b06f519ee60ac024` + new test files / `CloudRunRetentionSweep.tick()` | PASS | `tests/unit/services/cloudRunRetention.notices.test.ts:297-724`; `tests/integration/cloudRunRetention.restart.test.ts:372-643` |
| `0a4e035e8f20dc1c` | `[③]` runtime | `"通知未保存却标已通知，或误碰重建目录和其他会话文件，均失败。"` | `2eefcad274cab679e5428434b06f519ee60ac024` + new test files / `CloudRunRetentionSweep.tick()` | PASS | `tests/unit/services/cloudRunRetention.notices.test.ts:297-338`; `tests/integration/cloudRunRetention.restart.test.ts:645-745`; reverse mutation below |
| `f7118962d2883bca` | `[④]` runtime | `"建议在PR验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 src/host/services/cloudRun/cloudRunRetention.ts#L655。"` | `2eefcad274cab679e5428434b06f519ee60ac024` / `src/host/services/cloudRun/cloudRunRetention.ts:655` | PASS (PR CI pending) | Raw exhaustion observations section below; `tests/unit/services/cloudRunRetention.notices.test.ts:462-507`; `tests/integration/cloudRunRetention.restart.test.ts:465-542` |

## 验收条件对照

### ① 固定时钟与独立故障注入
> Verbatim: `Fix the clock and independently inject last-notice write failure, banner failure and job restart. Use only unambiguously test-owned temporary directories. Set up a valid first notice with export available and a separate cleanup_failed run with retries exhausted, no next retry and no exhausted marker.`

- **Result**: PASS
- **Inputs & setup**:
  - Injected clock pinned to `Math.ceil(Math.max(...birthtimeMs))` in integration tests and `Date.now() + 60_000` (clamped `>= Math.ceil(stat.birthtimeMs)`) in unit tests.
  - Each test creates a fresh temp root via `fs.mkdtemp(path.join(os.tmpdir(), 'neo-retention-notices-' | 'neo-retention-restart-'))`, sets isolated `HOME` and `CODE_AGENT_DATA_DIR`, creates planned directories (`任务_1201_<suffix>`), writes real sentinel bytes, and removes only its own temp root in `afterEach`.
  - Integration test `persists exhausted save failure across restart, retries once with throwing banner, and stays silent after restart` (`tests/integration/cloudRunRetention.restart.test.ts:372-463`) seeds both a valid first-notice run (`export_available = 1`) and a separate `cleanup_failed` run (`cleanup_attempt_count = 11`, `next_cleanup_retry_at = NULL`, `cleanup_exhausted_notified_at = NULL`).
  - Save failure, throwing banner, and DB close/reopen restart (reconstructing `CloudRunLedger`, `CloudRunRetentionSweep`, and ports from the same SQLite file) are injected independently.
- **Commands**: `npx vitest run --maxWorkers=2 tests/unit/services/cloudRunRetention.notices.test.ts tests/integration/cloudRunRetention.restart.test.ts` → `2 passed (2)`, `11 passed (11)`.

### ② 分开验证未落库与已落库未弹窗、无重复记录、前置条件阻断与重启持久判定
> Verbatim: `Distinguish unsaved from saved-but-no-banner. No duplicates or premature cleanup. After restart decide from persistent state.`
> `- Failed save gives zero rows, null corresponding stamp, no banner and no deletion. Verify the correct failure reason. Reopen, retry successfully once and reopen again. A throwing banner after save must leave one row and its stamp with no second save on subsequent ticks or restart. Exhaustion never resumes deletion.`
> `- Exercise the final offset at six days and delayed final success. Before max(first + seven days, saved final + 24 hours) by 1 ms, retain the folder. At equality on a later tick only the eligible control is cleaned once. Withdraw export during inspection in a separate due case and verify the fresh check blocks deletion.`

- **Result**: PASS
- **Unit & integration proof (separate cases for both notice paths)**:
  - **Cleanup-exhausted notice** (`src/host/services/cloudRun/cloudRunRetention.ts:632-679`):
    - Pre-write rejection (`unsaved exhaustion stays unmarked`, `tests/unit/services/cloudRunRetention.notices.test.ts:297-338`): 1 save attempt (`save_attempt -> save_rejected`), 0 committed rows in `messages`, `cleanup_exhausted_notified_at = null`, 0 banner calls, 0 `rm` attempts, `workspace_status = 'cleanup_failed'`, `cleanup_attempt_count = 11`, `next_cleanup_retry_at = null`, decision `cleanup_exhausted_notice_failed`, sentinel bytes intact.
    - Throwing banner after save (`tests/unit/services/cloudRunRetention.notices.test.ts:340-403`): order `save_attempt -> save_committed -> banner_call`, DB stamp already equal to `notifyAt` when `notifyBanner` executed, 1 row with ID `cloud-run-retention:<runId>:cleanup-exhausted`, warn log emitted, decision `cleanup_exhausted_notified`. On tick `+2d`: still 1 save attempt, 1 row, 1 banner call, 0 `rm` attempts, decision `cleanup_retries_exhausted`.
    - Normal control (`tests/unit/services/cloudRunRetention.notices.test.ts:405-460`): order `save -> stamp -> banner`, 1 row, 0 warnings, 0 `rm` attempts; next tick logs `cleanup_retries_exhausted`.
    - Natural attempt-11 exhaustion with rejected save (`tests/unit/services/cloudRunRetention.notices.test.ts:462-507`): `rm` throws `EIO`, `attemptCount = 11`, `next_cleanup_retry_at = null`, `cleanup_exhausted_notified_at = null`, 0 rows, 0 banners, decisions `['cleanup_failed', 'cleanup_exhausted_notice_failed']`.
    - Durable restart replay (both pre-exhausted and natural attempt-11 paths): `tests/integration/cloudRunRetention.restart.test.ts:372-542` closes/reopens the real SQLite file between phase 1 (failed save), phase 2 (retry save succeeds + throwing banner), and phase 3 (`+2d` quiet check with no duplicate save, no banner, no deletion). Message sink writes directly to `messages` with actual `message.id` and zero deduplication.
  - **Ordinary final notice** (`src/host/services/cloudRun/cloudRunRetention.ts:398-464`):
    - Pre-write rejection (`tests/unit/services/cloudRunRetention.notices.test.ts:510-551`): `finalNoticesSent = 0`, 1 save attempt, 0 rows, `retention_final_notice_at = null`, 0 banners, 0 `rm` attempts, decision `notice_save_failed` (`kind: 'final'`). Even past 7 days, deletion stays blocked.
    - Throwing banner after save (`tests/unit/services/cloudRunRetention.notices.test.ts:553-604`): order `save_attempt -> save_committed -> banner_call`, stamp already persisted at banner execution, 1 row with ID `cloud-run-retention:<sessionId>:final:<firstAt>:<runId>`, `finalNoticesSent = 1`, warn log emitted. At `7d - 1ms`: still 1 save attempt, 1 banner call, 0 `rm` attempts, decision `awaiting_removal_window`.
    - 6-day offset, delayed final success, `-1ms` boundary, equality cleanup, and inspection-time export withdrawal:
      - Unit: `tests/unit/services/cloudRunRetention.notices.test.ts:606-724` checks `6d - 1ms` (`retention_period_active`), `6d` (control succeeds, delayed fails save), `6d + 12h` (delayed succeeds), `7d - 1ms` (all retained), `7d` (control cleaned once, withdrawn flipped `export_available = 0` inside `lstat` → `export_unavailable_before_delete`, delayed → `awaiting_removal_window`), `max(first+7d, delayed+24h) - 1ms` (retained), and exact equality (delayed cleaned once).
      - Integration across 5 DB restarts: `tests/integration/cloudRunRetention.restart.test.ts:544-643` verifies the same flow on a real file-backed SQLite database (`control` cleaned once at `deadline`, `withdrawn` untouched with exact sentinel bytes, `4` total rows in `messages`, `3` save attempts for `sess-final-control` = 1 first + 1 failed final + 1 committed delayed final).

### ③ 禁止误标已通知、禁止误碰重建目录或其他会话文件
> Verbatim: `Fail on a sent stamp without a saved notice or any removal attempt against a recreated directory or another session's files. At an otherwise eligible deadline, independently prove a later birth time at the same path (lost), and another session reserving the target or a child (skip). Assert exact sentinel bytes, removal targets, decision reasons and DB status after restart.`

- **Result**: PASS
- **Proof**:
  - Unsaved exhausted stamp check: `tests/unit/services/cloudRunRetention.notices.test.ts:332` + reverse mutation below (`## 反向变异`).
  - Unsaved final stamp check: `tests/unit/services/cloudRunRetention.notices.test.ts:537,548` and `tests/integration/cloudRunRetention.restart.test.ts:581`.
  - Recreated directory & other-session target/child protection across restart (`tests/integration/cloudRunRetention.restart.test.ts:645-745`):
    - Recreated folder removed and recreated strictly after `terminalAt` (`expect(recreatedStat.birthtimeMs).toBeGreaterThan(terminalAt)`).
    - Separate sessions reserve exact `sharedExactFolder.dir` and nested `sharedChildFolder.dir/nested-session`.
    - Only `controlFolder.dir` is in `allowedTargets`; any unexpected `rm` throws immediately.
    - Phase 1 (after restart at `terminalAt + 7d`): `cleaned = 1`, `lost = 1`, `rmAttempts = [controlFolder.dir]`, `recreatedRunId` → `workspace_status = 'lost'`, `workspace_cleaned_at = null`, reason `lost_recreated_after_terminal`; both shared runs → `workspace_status = 'active'`, reason `used_by_other_session`; exact `Buffer` sentinel bytes verified for all 3 protected folders.
    - Phase 2 (after second restart at `terminalAt + 7d + 1h`): `cleaned = 0`, `lost = 0`, `rmAttempts` still only `[controlFolder.dir]`, exact sentinel bytes preserved.

### ④ PR 验证记录、输入、逐项结果、未跑项与原始耗尽路径观测
> Verbatim: `Target change-review validation. Record version, inputs, per-item pass/fail output and unrun checks. Include raw queried markers, counts and filesystem observations from the original exhaustion path.`

- **Result**: PASS locally; PR CI pending on pushed branch.
- **Reused production code**: `src/host/services/cloudRun/cloudRunRetention.ts#L655` (`notifyCleanupExhausted` save/catch/stamp/banner block). No runtime edits.
- **Raw observations from original attempt-11 exhaustion path** (captured via standalone scratch script importing the exact production modules on a fresh temp root and file-backed SQLite DB, paths redacted to `<DISPOSABLE_DIR>`):

```json
{
  "base": 1798647341686,
  "dueAt": 1799252141686,
  "originalBirthtimeMs": 1798647341685.0266,
  "phases": {
    "p1": {
      "tickResult": { "skipped": false, "firstNoticesSent": 0, "finalNoticesSent": 0, "cleaned": 0, "lost": 0, "failed": 1 },
      "runRow": {
        "run_id": "46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8",
        "state": "succeeded",
        "workspace_status": "cleanup_failed",
        "cleanup_attempt_count": 11,
        "cleanup_error_class": "storage-unavailable",
        "last_cleanup_attempt_at": 1799252141686,
        "next_cleanup_retry_at": null,
        "cleanup_exhausted_notified_at": null,
        "retention_notice_at": 1798647341686,
        "retention_final_notice_at": 1799165741686,
        "workspace_cleaned_at": null
      },
      "messageCount": 0,
      "messageIds": [],
      "fs": { "exists": true, "bytesMatch": true }
    },
    "p2": {
      "tickResult": { "skipped": false, "firstNoticesSent": 0, "finalNoticesSent": 0, "cleaned": 0, "lost": 0, "failed": 0 },
      "runRow": {
        "run_id": "46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8",
        "state": "succeeded",
        "workspace_status": "cleanup_failed",
        "cleanup_attempt_count": 11,
        "cleanup_error_class": "storage-unavailable",
        "last_cleanup_attempt_at": 1799252141686,
        "next_cleanup_retry_at": null,
        "cleanup_exhausted_notified_at": 1799255741686,
        "retention_notice_at": 1798647341686,
        "retention_final_notice_at": 1799165741686,
        "workspace_cleaned_at": null
      },
      "messageCount": 1,
      "messageIds": ["cloud-run-retention:46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8:cleanup-exhausted"],
      "fs": { "exists": true, "bytesMatch": true }
    },
    "p3": {
      "tickResult": { "skipped": false, "firstNoticesSent": 0, "finalNoticesSent": 0, "cleaned": 0, "lost": 0, "failed": 0 },
      "runRow": {
        "run_id": "46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8",
        "state": "succeeded",
        "workspace_status": "cleanup_failed",
        "cleanup_attempt_count": 11,
        "cleanup_error_class": "storage-unavailable",
        "last_cleanup_attempt_at": 1799252141686,
        "next_cleanup_retry_at": null,
        "cleanup_exhausted_notified_at": 1799255741686,
        "retention_notice_at": 1798647341686,
        "retention_final_notice_at": 1799165741686,
        "workspace_cleaned_at": null
      },
      "messageCount": 1,
      "messageIds": ["cloud-run-retention:46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8:cleanup-exhausted"],
      "fs": { "exists": true, "bytesMatch": true }
    }
  },
  "counts": { "saveAttempts": 2, "bannerCalls": 1, "rmCalls": 1 },
  "saveAttempts": [
    { "phase": "p1_attempt11_save_fail", "id": "cloud-run-retention:46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8:cleanup-exhausted", "failed": true },
    { "phase": "p2_restart_save_ok_banner_throw", "id": "cloud-run-retention:46337dd8-80fe-4b52-80b1-4f1d7fd1f3b8:cleanup-exhausted", "failed": false }
  ],
  "bannerCalls": [{ "phase": "p2_restart_save_ok_banner_throw", "threw": true }],
  "rmCalls": [{ "phase": "p1_attempt11_save_fail", "target": "<DISPOSABLE_DIR>" }],
  "decisions": [
    { "phase": "p1_attempt11_save_fail", "reason": "cleanup_failed" },
    { "phase": "p1_attempt11_save_fail", "reason": "cleanup_exhausted_notice_failed" },
    { "phase": "p2_restart_save_ok_banner_throw", "reason": "cleanup_exhausted_notified" },
    { "phase": "p3_restart_quiet", "reason": "cleanup_retries_exhausted" }
  ]
}
```

### ⑤ 预期收益
> Verbatim: `Expected gain: regressions that suppress a missing warning, duplicate a saved warning or delete someone else's files fail before integration.`

- Confirmed: regressions marking an unsaved warning as sent are directly caught by `"unsaved exhaustion stays unmarked"` (see `## 反向变异`). Duplicate saves fail both `saveAttempts` count assertions and SQLite `messages.id` primary-key uniqueness (no sink deduplication). Any removal attempt against recreated or other-session paths fails both `allowedTargets` guard and `rmAttempts` equality.

### ⑥ 反向变异
> Verbatim: `Reverse mutation: name the exhausted-save rejection case “unsaved exhaustion stays unmarked”. Back up the sweep outside the tree. Temporarily record its exhausted stamp inside the save-failure catch before returning. Capture that case failing on the stamp, restore from backup in finally, confirm no runtime diff and rerun green. Paste raw failures under ## 反向变异 and reference them here.`

- **Result**: PASS — see full raw mutation diff, failure output, SHA-256 restore verification, and restored green run under `## 反向变异` below.

## 反向变异

Target file backed up to a fresh external temp directory (`mkdtemp(prefix='neo-retention-bak-')`), mutated temporarily, tested, and restored in `finally`.

### Mutation diff

```diff
diff --git a/src/host/services/cloudRun/cloudRunRetention.ts b/src/host/services/cloudRun/cloudRunRetention.ts
index 4c1fcb5b..c76466f4 100644
--- a/src/host/services/cloudRun/cloudRunRetention.ts
+++ b/src/host/services/cloudRun/cloudRunRetention.ts
@@ -659,6 +659,7 @@ export class CloudRunRetentionSweep {
         sessionId: candidate.sessionId,
         error: error instanceof Error ? error.message : String(error),
       });
+      this.repository.recordCleanupExhaustedNotified(candidate.runId, now);
       return;
     }
```

### Command & raw red failure

`npx vitest run --maxWorkers=2 tests/unit/services/cloudRunRetention.notices.test.ts -t "unsaved exhaustion stays unmarked"`

```text
MUTATION_EXIT=1

 RUN  v5.1.2  <REPO_ROOT>

 ❯ tests/unit/services/cloudRunRetention.notices.test.ts (7 tests | 1 failed | 6 skipped) 69ms
   ❯ CloudRunRetentionSweep notice save vs banner paths (7)
     ❯ cleanup-exhausted notice (4)
       × unsaved exhaustion stays unmarked 67ms

 Test Files  1 failed (1)
      Tests  1 failed | 6 skipped (7)
   Start at  16:14:41
   Duration  3.10s (transform 56%, import 40%, tests 2%, setup 1%)

- Expected:
null

+ Received:
1799255744713

 ❯ tests/unit/services/cloudRunRetention.notices.test.ts:332:49
    330|       expect(bannerCalls).toHaveLength(0);
    331|       expect(rmAttempts).toHaveLength(0);
    332|       expect(row.cleanup_exhausted_notified_at).toBeNull();
       |                                                 ^
    333|       expect(row.workspace_status).toBe('cleanup_failed');
    334|       expect(row.cleanup_attempt_count).toBe(11);
```

### Restore & green re-run

```text
ORIG_SHA=d0538240e330e9a998b1637dddfbd5d2322d2c67cd440a2e5e252f621b28d276
RESTORED_SHA=d0538240e330e9a998b1637dddfbd5d2322d2c67cd440a2e5e252f621b28d276
SHA_MATCH=True
RUNTIME_DIFF_LEN=0
RESTORED_EXIT=0

 RUN  v5.1.2  <REPO_ROOT>

 ✓ tests/unit/services/cloudRunRetention.notices.test.ts (7 tests | 6 skipped) 57ms

 Test Files  1 passed (1)
      Tests  1 passed | 6 skipped (7)
   Start at  16:14:45
   Duration  2.87s (transform 54%, import 43%, tests 2%, setup 1%)
```

## Local checks summary (passed vs failed vs unrun)

### Passed

| Check | Command | Summary |
|---|---|---|
| Baseline retention suite | `npx vitest run --maxWorkers=2 tests/unit/services/cloudRunRetention.test.ts` | `Test Files 1 passed (1)`, `Tests 31 passed (31)`, `Duration 28.81s` |
| New unit & integration suites | `npx vitest run --maxWorkers=2 tests/unit/services/cloudRunRetention.notices.test.ts tests/integration/cloudRunRetention.restart.test.ts` | `Test Files 2 passed (2)`, `Tests 11 passed (11)` (`7` unit + `4` integration), `Duration 27.60s` |
| Reverse mutation red/restore/green | `npx vitest run --maxWorkers=2 tests/unit/services/cloudRunRetention.notices.test.ts -t "unsaved exhaustion stays unmarked"` | Red `exit 1` on `cleanup_exhausted_notified_at` → restored SHA match, diff 0 → Green `exit 0` (`1 passed \| 6 skipped (7)`) |
| ESLint | `npx eslint tests/unit/services/cloudRunRetention.notices.test.ts tests/integration/cloudRunRetention.restart.test.ts` | Exit `0`, no errors or warnings |
| Line budget | `wc -l tests/unit/services/cloudRunRetention.notices.test.ts tests/integration/cloudRunRetention.restart.test.ts` | `726` + `747` lines (both `< 1,000`) |
| Chinese error ratchet | `node scripts/host-chinese-error-ratchet.mjs` | `扫描 607 个 host 源文件`, `current=138 baseline=146`, `内联中文 current=0 baseline=0`, pass |
| Attention budget ratchet | `node scripts/attention-budget-ratchet.mjs` | `注入点计数、无守卫静态总量与语音固定开销均未超基线` (`86/86`, `103/103`), pass |
| Typecheck | `npm run typecheck` | `node node_modules/typescript7/bin/tsc --noEmit`, exit `0` |

### Failed

- None (0 failing checks in executed set).

### Unrun / Pending

- `NOT_RUN gates:fast / private-inputs / mini` — private-input probe command output: `MISSING`.
  - Probe command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`.
- `NOT_RUN mq-focus.py` — `~/work/fleet-console/mini/bin/mq-focus.py` is a Mac mini local path absent in this Linux cloud container.
- `NOT_RUN Playwright E2E` — no UI/renderer/interaction files changed.
- `PENDING PR CI` — GitHub Actions (`swarm-ci.yml`, `provider-symmetry`, `repository-structure`, etc.) and cross-model review run on the opened draft PR.
- `NOT_RUN real-runtime` — out of scope (service-mode live server, native notifications, production data, live accounts).

## Acceptance self-check

- [x] Both new test files are separate from `tests/unit/services/cloudRunRetention.test.ts` and each is `< 1,000` lines (`726` and `747`).
- [x] `CloudRunRetentionSweep` and `CloudRunRetentionRepository` are not mocked; real production schema (`applySchema`) and `createCloudRunLedger` are used.
- [x] Both ordinary final notice (`sendNoticeBatch`) and cleanup-exhausted notice (`notifyCleanupExhausted`) cover rejected pre-write save, throwing banner after successful write, and normal control separately.
- [x] Integration tests use a fresh temp root per case, isolated `HOME` and `CODE_AGENT_DATA_DIR`, real file-backed SQLite DB, planned directory fixtures, real sentinel bytes, and injected clock pinned relative to observed `birthtimeMs`.
- [x] Successful notice writes go directly to `messages` with real `message.id` and no sink deduplication; attempt counts are tracked separately from committed rows.
- [x] DB is closed, reopened from the same file, and `CloudRunLedger` / `CloudRunRetentionSweep` / ports reconstructed across phases.
- [x] `rm` is confined via `allowedTargets` to explicitly created disposable targets; recreated dirs and other-session exact/child reservations have zero `rm` attempts and exact sentinel bytes preserved.
- [x] Exact test name `"unsaved exhaustion stays unmarked"` exists and failed as expected under the reverse mutation, then passed after exact restoration.
- [x] Zero runtime edits, zero raised baselines, zero test-only exports, zero personal home paths or secrets in committed files.
- [ ] `gates:fast` / mini-only verification (`mq-focus.py`) — unrun due to `MISSING` private inputs and Linux cloud container environment.
- [ ] PR CI — pending run on pushed branch.

## 任务书缺什么、我假设了什么

1. **Private inputs & mini-only tooling**: The brief references `~/work/fleet-console/mini/bin/mq-focus.py`, which does not exist in this Linux cloud container, and `resolveAnswerSideRoot(process.cwd())` returned `MISSING`. Per Cloud Sandbox Execution Rules, I ran every applicable public check (`npm run typecheck`, baseline + new vitest suites, reverse mutation, eslint, both ratchets), recorded `NOT_RUN gates:fast / private-inputs / mini`, and opened a draft PR.
2. **Test message persistence sink**: Because `defaultSaveNoticeMessage` routes through `getSessionManager()` and `broadcastToRenderer()`, the tests inject a direct SQLite `INSERT INTO messages` sink using the actual `message.id` with no deduplication logic (`INSERT`, never `INSERT OR IGNORE`). That proves duplicate save attempts loudly (both via `saveAttempts` and SQLite primary-key enforcement) while persisting real rows across close/reopen.
3. **Filesystem `birthtimeMs` behavior on Linux**: Verified locally on `/tmp` that `fs.lstat` returns real sub-millisecond `birthtimeMs` (`1798647148413.255`). Original test folders anchor `terminalAt = Math.ceil(Math.max(...birthtimeMs))`, and recreated folders wait until `Date.now() > terminalAt + 2` before recreating, asserting `recreatedStat.birthtimeMs > terminalAt` explicitly.
4. **Evidence of raw original exhaustion path**: Rather than adding noisy `console.log` statements inside committed test files, I collected the raw JSON markers, counts, and filesystem observations via a scratch script importing the exact production modules on a fresh temp root and file-backed SQLite DB, redacting the temp path to `<DISPOSABLE_DIR>`.
5. **No prompt changes**: Ticket only adds test files and this evidence doc; no model-visible prompt changes exist, so `docs/prompt-changes/N-QA26-20-CLOUD-RETENTION.md` is not needed.
6. **Git author & delivery**: Configured local git user to the authenticated GitHub account noreply address to avoid `GH007`. No completion-SHA marker line is written inside this file (collector appends the pushed `HEAD` SHA).
