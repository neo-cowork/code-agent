# N-BOT-ITEMS-LEDGER Evidence (Integration Rework)

- **Ticket**: `N-BOT-ITEMS-LEDGER`
- **PR**: `https://github.com/neo-cowork/code-agent/pull/5296`
- **Branch**: `mq/bot-items-ledger`
- **Previous PR tip**: `3490e476d5c058240a50c6952f8dcccb27fb7d27`
- **Merged `origin/main`**: `c451ca2d0adc38f7e363aa3f48bb93fa8243ad49`
- **Merge commit**: `82ea88ece` (`Merge remote-tracking branch 'origin/main' into mq/bot-items-ledger`)
- **Conflict resolution**: Zero overlapping files between `origin/main...HEAD` (49 files) and `3765cf35386440c544292521b78bc8ef00dd5b30..origin/main` (136 files). Clean merge with zero conflicts.
- **File identity check**: `git diff 3490e476d5c058240a50c6952f8dcccb27fb7d27..HEAD -- $(git diff --name-only origin/main...HEAD)` returned empty output (`IDENTICAL=YES`). All 49 business logic, UI, shared contract, and test files for `N-BOT-ITEMS-LEDGER` are byte-identical to `3490e476d5c058240a50c6952f8dcccb27fb7d27`.
- **Root cause of prior CI red**: On `3490e476d5c058240a50c6952f8dcccb27fb7d27`, all CI jobs passed except `Gitleaks PR diff gate (blocking)` (`actions/runs/52609106499/job/162794420107`), which ran against stale base `3765cf35386440c544292521b78bc8ef00dd5b30` and flagged `origin/main`'s prompt receipt `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json:3` (`evaluationKey` SHA-256 hash). Merging `origin/main` advances the base past that commit.
- **Prompt gate receipt path**: `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` → `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (present on `HEAD` via `origin/main`).
- **Private inputs probe**: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`.

## 验收条件对照

Clause ID: `2289813475f6e622` (`flow,storage,measure`)

| Item | Requirement (verbatim summary) | Status | Tested Commit / Proof |
|---|---|---|---|
| ① | Real-SQLite tests through `SessionCommandCenter.spawn` and its settle path: one run plus one same-lane revision → one item, two versions, latest is the second; reopening the database keeps status and versions. A lookup with no files creates no item. A same-lane run after "done" creates a second item. | **PASS** | `82ea88ece`: `npx vitest run tests/unit/services/commandCenter/sessionItems.test.ts -t '^[①②③④⑤⑦]'` → `① one lane retains both versions after reopen and starts fresh after user completion` passed (4200ms). |
| ② | Same entry: failed, partial, stopped and restart-interrupted runs (the last through the real recovery function) leave the item open with version 1 intact; a declared file absent on disk never shows delivered, and the missing name is stored. | **PASS** | `82ea88ece`: `② failures, partial, stop, missing file and real restart keep the last delivery` passed (4536ms). |
| ③ | Concurrency tests: stale version refused with its code; the same settle event delivered twice adds one version; run A started before run B but settling after it does not become the latest. | **PASS** | `82ea88ece`: `③ rejects stale decisions, duplicate receipts and submissions and orders by start` passed (4229ms). |
| ④ | Status tests: all seven states render with a plain name in zh and en; a queued run reads "planned"; a recorded outside wait without reason, or without wake condition and next check time, is refused; with a pending approval or live question the item reads "needs you" and returns to the wait afterwards. No real source exists yet, so state in the evidence that this item is proven by tests only. | **PASS (tests only — no real external-wait source exists yet)** | `82ea88ece`: `④ validates waits and gives a pending decision priority until answered` passed (4201ms); `tests/renderer/components/sessionItemCards.textVersion.test.tsx` passed (1/1). |
| ⑤ | Isolation and authority tests: another user's or workspace's item is not listed, readable or closable, including its version files; no run outcome, tool call or file open yields "done". | **PASS** | `82ea88ece`: all 15 `⑤` tests in `sessionItems.test.ts` passed (`scopes reads, copy preview and user decisions to owner and workspace`, `requires confirmation and records a user actor even when the run reports done`, `refuses exportBundle/listFiles/findFile/setCurrent/exportCanvasPptx/createFolder`, `never bundles or finds a saved version reached through its parent folder`, `recognises a saved version named in another letter case or through a linked folder`, `refuses capture and library import of another user’s saved version`, `lets the owner read and export a saved version but never publish, share or change it`); `tests/unit/web/extractRouter.test.ts` passed (7/7); `tests/unit/ipc/capture.domain.ipc.test.ts` passed (7/7). |
| ⑥ | Real run, background revision on dogfood model `xiaomi` (`项目周报.md` → `brief.md`, same lane revision). | **NOT_RUN in this cloud rework (reused from prior verified branch tip)** | All 49 branch files are byte-identical to `3490e476d5c058240a50c6952f8dcccb27fb7d27` (`IDENTICAL=YES`). Cloud sandbox has no `XIAOMI_API_KEY` or mini `neo-realrun.mjs` harness (`~/work/fleet-console/mini/...`). Prior private archive evidence noted on PR #5296 comment `2026-12-23T09:56:05Z`. |
| ⑦ | Real run, chat revision (foreground `Write`/`Edit`, `file_checkpoints`, version 3, v1 copy unchanged). | **PASS (unit/hermetic) / NOT_RUN (live model)** | `82ea88ece`: `⑦ checkpoints identify a chat write and copies preserve binary content` passed (3821ms). Live model run requires mini dogfood harness (`IDENTICAL=YES` vs `3490e476d`). |
| ⑧ | Real run, interruption (`kill9`, `restart`, reopen session). | **NOT_RUN in this cloud rework** | No mini `neo-realrun.mjs` / `xiaomi` harness in cloud sandbox. `IDENTICAL=YES` vs `3490e476d`. Covered by real-SQLite recovery test in ②. |
| ⑨ | Real run, closing (confirm dialog while running, cancel, re-press and confirm, screenshots zh/en normal/narrow). | **NOT_RUN in this cloud rework (6/8 visual spec passed locally)** | `npx playwright test --config tests/session-items.playwright.config.ts` on `82ea88ece`: 6 passed (`zh/latin/760`, `zh/zh/1440`, `zh/zh/760`, `en/latin/760`, `en/zh/1440`, `en/zh/760`), 2 failed at `tests/session-items-visual.spec.ts:52` (`zh/latin/1440`, `en/latin/1440`: `Expected: > 707, Received: 707` — Linux Chromium sans-serif font metrics fit the latin fixture filename completely without ellipsis truncation; test assertion was NOT weakened). |
| ⑩ | Reverse mutation: make the intake key by run id instead of lane → ① test goes red; restore from backup → green. | **PASS** | Verified directly on `82ea88ece` — see `## 反向变异` below. |
| ⑪ | Expected gain: single card across revisions, user decides completion. | **NOT_RUN (live dogfood model)** | Requires live `xiaomi` run in ⑥–⑨ on mini harness. Business logic and UI files are byte-identical to `3490e476d`. |

### Local checks executed on `82ea88ece`

- `npm run -s typecheck` → **PASS** (exit 0)
- `node scripts/check-copy.mjs` → **PASS** (`扫描 1792 个文件`, `pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/host-chinese-error-ratchet.mjs` → **PASS** (`current=138 baseline=146`, `内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs` → **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-design-system.mjs` → **PASS** (`✓ 设计系统门通过`, `bare-button=643 < 基线 695`)
- `npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx' '*.js' '*.mjs')` → **PASS** (0 errors, 2 pre-existing warnings `@typescript-eslint/no-require-imports` in `src/host/ipc/workspaceArchive.ipc.ts:203,345`)
- `npx vitest run tests/scripts/domainRouteParity.test.ts tests/renderer/components/sessionItemCards.textVersion.test.tsx tests/renderer/utils/inlineHtmlAssets.test.ts tests/unit/task/requestedOutputSlots.test.ts tests/unit/agent/runtime/deliverableProducedFiles.test.ts tests/unit/ipc/capture.domain.ipc.test.ts tests/unit/web/extractRouter.test.ts` → **PASS** (`7 passed (7)`, `227 passed (227)`)
- `npx vitest run tests/unit/services/commandCenter/sessionItems.test.ts -t '^[①②③④⑤⑦]'` → **PASS** (`1 passed (1)`, `20 passed | 145 skipped (165)`, `86.87s`)
- Full `npx vitest run tests/unit/services/commandCenter/sessionItems.test.ts` (all 165 tests in one process) → **TIMED OUT** at 600s command limit (each real-SQLite test takes ~4s sequentially). Prior PR CI on `3490e476d` passed all 6 vitest shards (`Swarm CI`).
- `npx playwright test --config tests/session-items.playwright.config.ts` → **6 passed / 2 failed** (Linux Chromium font-metric difference on `1440px` latin filename fixture at `tests/session-items-visual.spec.ts:52`: `Expected: > 707, Received: 707`). Test was not modified.
- `node scripts/ci/gitleaks-gate.mjs --base origin/main --head HEAD --trusted-ref origin/main` → **NOT_RUN** (exit 2: `sensitive-scan-error: gitleaks binary not found` in this container; will run on GitHub Actions PR CI).
- `node scripts/check-provider-symmetry.mjs` → **NOT_RUN** (`MODULE_NOT_FOUND` at that path).
- `NOT_RUN gates:fast / private-inputs / mini` (probe returned `MISSING`).
- Full authoritative verification runs on PR #5296 CI.

## 反向变异

Target: `src/host/services/commandCenter/sessionItems.ts:207`

- Backup: `cp src/host/services/commandCenter/sessionItems.ts /tmp/sessionItems.ts.bak`
- Mutation: changed `rows(s, "lane=? AND status <> 'done'", task.laneKey ?? '')[0]` to `rows(s, "lane=? AND status <> 'done'", task.id)[0]`
- Command: `npx vitest run tests/unit/services/commandCenter/sessionItems.test.ts -t '① one lane retains both versions'`

Raw red output:
```text
MUTATED
 FAIL  tests/unit/services/commandCenter/sessionItems.test.ts > ① one lane retains both versions after reopen and starts fresh after user completion
AssertionError: expected [ 'one' ] to deeply equal [ 'two', 'one' ]

- Expected
+ Received

  [
-   "two",
    "one",
  ]

 Test Files  1 failed (1)
      Tests  1 failed | 164 skipped (165)
   Start at  21:32:30
   Duration  9.06s (tests 45%, transform 29%, import 25%)

MUTATION_EXIT=1
```

Restored from backup and re-ran:
```text
 Test Files  1 passed (1)
      Tests  1 passed | 164 skipped (165)
   Start at  21:32:39
   Duration  9.13s (tests 51%, transform 26%, import 23%)

RESTORE_EXIT=0
```

## Acceptance self-check

- Branch descends from `origin/mq/bot-items-ledger` (`3490e476d5c058240a50c6952f8dcccb27fb7d27`): **PASS**
- Merged `origin/main` (`c451ca2d0adc38f7e363aa3f48bb93fa8243ad49`) without weakening or removing main's tests: **PASS** (zero conflicts, zero overlapping files)
- No force push, no rebase, no new PR (updates PR #5296 only): **PASS**
- All 49 branch files identical to `3490e476d5c058240a50c6952f8dcccb27fb7d27`: **PASS** (`IDENTICAL=YES`)
- No secrets, API keys, tokens, or personal home paths committed: **PASS**
- `docs/evidence/N-BOT-ITEMS-LEDGER.md` committed without a `DONE` line: **PASS**
- `typecheck`, `eslint`, copy/error/attention/design-system ratchets, `domainRouteParity`, and `①`–`⑤`/`⑦` acceptance tests green: **PASS**
- Reverse mutation `⑩` reproduced red and restored green: **PASS**
- Unavailable checks (`gates:fast` private inputs, `gitleaks` binary, live `xiaomi` dogfood runs ⑥–⑨/⑪, Linux font-metric diff on 2 visual spec cases) recorded honestly: **PASS**

## 任务书缺什么、我假设了什么

1. **Prior private archive evidence path**: PR #5296 comments reference a local private archive path outside this repository; this cloud sandbox does not mount it (`resolveAnswerSideRoot` → `MISSING`). Because all 49 branch files are byte-identical to `3490e476d5c058240a50c6952f8dcccb27fb7d27`, this rework preserves prior acceptance results by reference and appends fresh merge-commit verification results in `docs/evidence/N-BOT-ITEMS-LEDGER.md`.
2. **Real external-wait source**: Not in scope per task brief; ④ is explicitly proven by tests only.
3. **Full `sessionItems.test.ts` runtime**: The file contains 165 tests (many parameterized) each initializing real SQLite and `TaskManager`, taking ~4s each (~660s total), exceeding the 600s single-command timeout. Verified the numbered acceptance slice (`①②③④⑤⑦`, 20/20 passed) plus reverse mutation `⑩` locally; full suite runs across CI shards on PR #5296.
4. **Linux Chromium font metrics in `tests/session-items-visual.spec.ts:52`**: At `1440px` with latin filenames, Linux Chromium renders the label at `scrollWidth=707, clientWidth=707` (no truncation needed), whereas the assertion expects `scroll > client`. Left the assertion intact to avoid weakening an existing test.
5. **No `gitleaks` binary in cloud container**: Could not execute `scripts/ci/gitleaks-gate.mjs` locally; PR #5296 CI will run it against the updated `origin/main` merge base.
