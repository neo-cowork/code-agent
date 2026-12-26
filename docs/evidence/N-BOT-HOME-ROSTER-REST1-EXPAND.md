# N-BOT-HOME-ROSTER-REST1-EXPAND — Teammates Waiting Counts, Expandable Chats, and Category Grouping

- Branch: `mq/bot-home-roster-rest1-expand` (PR #5353)
- Prior PR tip: `8f814e51500b20de4a331ba99c190d5dcf579ad2`
- Merged `origin/main` baseline: `b7e79cb3ae1fc54a05e423870ff9bd4d70f7b686`
- Code HEAD verified before evidence commit: `1844361205876fd0485ff4168e33d9590419a40e`
- Rework fixes applied on top of `8f814e51500b20de4a331ba99c190d5dcf579ad2`:
  1. Merged `origin/main` (`95895f664`) cleanly with zero conflicts; resolved `Swarm smoke` flake (`tests/integration/mcp/cuaTakeoverResumeHeadless.test.ts`: 5/5 passed).
  2. Fixed `Unit + renderer vitest (shard 6/6)` CI failure in `tests/renderer/components/handWrittenPillNowrapRatchet.test.ts` by adding `shrink-0` to the `roster-activity-error` alert banner in `src/renderer/components/features/expert/RosterPage.tsx` (`3961ed1ab`).
  3. Removed unused internal type exports (`ResolvedRosterChat` in `src/renderer/components/features/expert/rosterActivityModel.ts` and `RosterRowCopy` in `src/renderer/components/features/expert/RosterExpertRow.tsx`) so `node scripts/knip-ratchet.mjs` passes with 0 new dead exports (`184436120`).

## Lane & Scope Rationale

- Lane: collaboration UI (`src/renderer/components/features/expert/**`, `src/renderer/i18n/sidebar.ts`).
- Out-of-lane host read files:
  - `src/shared/contract/expertThread.ts`, `src/shared/contract/appService.ts`, `src/shared/ipc/schemas/session.ts`
  - `src/host/services/core/repositories/expertHomes.ts`, `src/host/services/infra/sessionExpertHomes.ts`
  - `src/host/app/sessionActionablePendingInput.ts`, `src/host/app/sessionLifecycleAppService.ts`, `src/host/app/agentAppService.ts`
  - `src/host/ipc/domainRoutes/sessionRoutes.ts`
- Reason: Required by item 1 of the ticket to expose one read-only, owner-scoped SQLite action (`expertRosterActivity`) covering all experts' live main chats, side chats, and waiting/running origin-linked wake chats without a per-expert query loop or mutating `expert_homes`.
- Regression range checked: `tests/unit/services/expertHomes.test.ts`, `tests/unit/services/expertRosterActivity.test.ts`, `tests/unit/services/rosterHiddenTextCounterExample.test.ts`, `tests/unit/services/SessionRepository.expertThread.test.ts`, `tests/unit/host/ipc` (whole dir), `tests/unit/ipc` (whole dir), `tests/scripts/domainRouteParity.test.ts`, and all 16 related roster/expert/ratchet tests in `tests/renderer/components/`.
- `.github/workflows/`: untouched.
- File line counts (max-lines 1000): new logic placed in new files (`RosterExpertRow.tsx`: 174 lines, `rosterActivityModel.ts`: 255 lines); modified files kept under limit (`RosterPage.tsx`: 299, `expertHomes.ts`: 232, `sessionLifecycleAppService.ts`: 315, `sessionRoutes.ts`: 653, `src/renderer/i18n/sidebar.ts`: 915). `agentAppService.ts` received only a 4-line pass-through delegation (`expertRosterActivity()`).

## 验收条件对照

### ①

> ① Real-SQLite tests through the new host action: two workspaces with the same expert, one side chat, one wake chat stopped for approval, one archived, one deleted, one of another owner. Only the live chats of the owner return, each under the right expert, and `expert_homes` has the same rows before and after the read.

- Result: **PASS**
- Command: `npx vitest run tests/unit/services/expertRosterActivity.test.ts`
- Proof: Real SQLite (`better-sqlite3`, unmocked) routed through `installDomainRoutes(..., sessionRoutes, ...)` invoking `IPC_DOMAINS.SESSION` action `expertRosterActivity`. Verifies `home-a` (`Workspace Alpha`), `home-b` (`Workspace Beta`, busy), `side-1`, and `wake-waiting` (origin `metadata.roleId = 'writer'`, `durableWaitingInput = true`) return under `analyst` and `writer` respectively; `wake-idle`, `home-archived`, `home-deleted`, and `other-owner-home` are excluded; `SELECT * FROM expert_homes` matches before and after the read.

### ②

> ② Component tests through `RosterPage`: an expert with seven chats shows five, waiting first, then running; "View all" shows seven; clicking an entry opens that session id; clicking the row still calls `goToExpertThread`.

- Result: **PASS**
- Command: `npx vitest run tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/RosterPage.test.tsx`
- Proof: Expanding `roster-expand-analyst` (`aria-expanded`: `false` → `true`) initially renders 5 items in exact order `wait-new`, `wait-old`, `run-new`, `run-old`, `home-new` (with workspace label `Workspace New`). Clicking `roster-view-all-analyst` reveals all 7 including `home-old` and `quiet-side`. Clicking `roster-chat-wait-old` calls `switchSession('wait-old')`. Clicking `roster-page-analyst` calls `goToExpertThread('analyst', { title: 'Alice' })`. Existing `RosterPage.test.tsx` (7/7) passes unchanged.

### ③

> ③ The row number is real: two cards in one chat count as one; answering in the store lowers it without a remount; a wake chat waiting for approval is counted; zero shows no number.

- Result: **PASS**
- Command: `npx vitest run tests/renderer/components/RosterPageExpand.test.tsx`
- Proof: Real in-memory SQLite (`listExpertRosterCandidates`) seeds `s-home` (with two pending permission cards: `pendingPermissionRequest` + `queuedPermissionRequests['s-home']`), `s-wake` (origin-linked wake waiting for approval), and `s-idle` (0 waiting). `roster-waiting-analyst` displays `2 waiting for you` (not 3), `roster-waiting-idleExpert` is `null` (zero hides badge). Clearing `s-home` cards in `useAppStore.setState(...)` without remounting lowers `roster-waiting-analyst` immediately to `1 waiting for you`.

### ④

> ④ A folded group still shows its waiting total, the fold survives a remount, and searching finds an expert inside a folded group.

- Result: **PASS**
- Command: `npx vitest run tests/renderer/components/RosterPageExpand.test.tsx`
- Proof: Clicking `roster-group-toggle-research` sets `aria-expanded="false"`, hides `roster-page-r1`, and keeps `roster-group-waiting-research` displaying `2 waiting for you`. After unmount + remount, `localStorage` (`roster.foldedGroups`) restores `aria-expanded="false"` with `2 waiting for you` visible. Entering `Alice` into the searchbox surfaces `roster-page-r1` despite the folded group.

### ⑤

> ⑤ Counter-example for hidden text: save a role history line made from an internal wake instruction and a chat whose only match is an `isMeta` instruction. The phrase appears neither in the roster line, nor in the expanded titles, nor in a roster search, nor in `performCrossSessionSearch` (`src/host/ipc/session.ipc.ts`). A visible reply in the same chat is still found.

- Result: **PASS**
- Commands:
  - `npx vitest run tests/unit/services/rosterHiddenTextCounterExample.test.ts`
  - `npx vitest run tests/renderer/components/RosterPageExpand.test.tsx`
- Proof: `sanitizeLastWork` strips `WAKE_INTERNAL_DIRECTIVE_X992` / `INTERNAL_WAKE_SECRET_PHRASE_9941`; `RosterPage` renders neither the phrase in the roster line nor in expanded titles, and searching for the phrase yields no match. Real SQLite FTS via `performCrossSessionSearch('WAKE_INTERNAL_DIRECTIVE_X992', undefined)` returns 0 results for the `is_meta=1` message while `performCrossSessionSearch('QUARTERLY_REVENUE_SUMMARY_7741', undefined)` returns 1 match (`sessionId: 'wake-session-1', messageId: 'msg-visible'`).

### ⑥

> ⑥ A failed read shows the retry sentence and no zero.

- Result: **PASS**
- Command: `npx vitest run tests/renderer/components/RosterPageExpand.test.tsx`
- Proof: When `expertRosterActivity` rejects (`DB_OFFLINE`), `roster-activity-error` (`role="alert"`) renders `Could not load teammate activity. Try again.` with `roster-activity-retry`; `roster-page-analyst` remains visible, `roster-waiting-analyst` is absent, and no `0 waiting` appears anywhere. Clicking Retry re-fetches, clears the alert, and displays `1 waiting for you`.

### ⑦

> ⑦ Reverse mutation: back up the changed file and drop the origin-linked wake chats from the read; the ① and ③ tests go red. Paste the raw red lines, restore from the backup copy (not `git checkout -- <file>`), paste green.

- Result: **PASS** — see `## 反向变异` below for exact raw red and restored green output.

### ⑧

> ⑧ Real run (web build, dogfood model from `~/.ship/grab/realrun-dev-model`): run `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` and the same for `项目周报.md`. From Teammates open one expert, switch that chat to `readOnly`, and send "Read 会议纪要.md and save the action items with owners to actions.md". Leave the approval card unanswered. Open a second expert and send "Read 项目周报.md and write a detailed one-page summary for my manager". While it runs, return to Teammates. Show the first expert with one waiting, the second as working, both expanded, and the number still visible with the group folded. Click the waiting entry, approve the write, return, and show the number gone. Match each entry to its `sessions` row and quote the `permission_request` event from the raw stream. Capture zh and en in separate runs, with a visible assertion before each screenshot.

- Result: **UNAVAILABLE IN CLOUD SANDBOX (partial real-runtime browser check executed; live dogfood LLM approval-card walkthrough pending local Mac mini verification)**
- Honest environment note: Per `AGENTS.md §8`, this Linux cloud container has no `~/.ship/grab/realrun-dev-model`, no external LLM API keys, and no Mac mini harness (`~/work/fleet-console/mini/bin/neo-realrun.mjs` or `~/work/fleet-console/mini/fixtures/realrun/{会议纪要.md,项目周报.md}`). Therefore the live LLM two-expert approval-card walkthrough, `permission_request` raw stream quote, and separate `zh`/`en` dogfood screenshots cannot be executed here and remain pending Mac mini local verification.
- What WAS verified in real Chromium against the built `dist/web/webServer.cjs` + `dist/renderer` with a fresh isolated data directory:
  - Teammates page loaded with 6 category groups (`文档办公`, `数据分析`, `内容营销`, `产品管理`, `研究调研`, `效率自动化`), 9 visible rows (`Neo 主理人` + 8 built-in experts), and `errorBannerVisible: false`.
  - Clicking `roster-group-toggle-docs-office` folded (`aria-expanded="false"`) and unfolded (`aria-expanded="true"`) cleanly.
  - Clicking built-in expert `持衡` opened their main chat via `resolveExpertHome`; returning to Teammates revealed `roster-expand-持衡` (`expandVisible: true`), and expanding showed `"持衡 快速对话"` (title + quick-chat label).
  - Full Playwright E2E command `npm run verify:browser-runtime && npm run test:swarm:e2e` ran against built `dist/web/webServer.cjs` + `dist/renderer`: **13 passed**, 2 failed only in unrelated `tests/e2e/visual-shotbase.spec.ts` (`危险命令审批卡 · light` / `dark`, 0.01 pixel ratio diff from container font metrics; CI's Ubuntu Playwright image passed `Swarm full (smoke + e2e)`).

### ⑨

> ⑨ In those screenshots read every visible name and line; list raw commands, paths, tool names or English internal states under `UI naming defects:`.

- Result: **PARTIAL (inspected live Chromium DOM text on built web app in `zh`; full `zh`/`en` dogfood approval screenshots pending Mac mini)**
- Inspected visible lines on Teammates (`zh`, fresh data dir):
  - Group headers: `文档办公`, `数据分析`, `内容营销`, `产品管理`, `研究调研`, `效率自动化`
  - Rows: `Neo 主理人`, `持衡 合同审查顾问`, `记言 会议纪要与行政助理`, `知微 数据分析师`, `青禾 内容主理人`, `牧之 资深产品经理`, `万卷 文献综述研究员`, `溯真 竞品与市场情报分析师`, `明镜 项目复盘顾问`
  - Expanded chat entry for `持衡`: `持衡 快速对话`
- `UI naming defects:` None observed in the inspected `zh` Teammates DOM (0 raw commands, 0 file paths, 0 tool names, 0 English internal states). Full screenshot audit for `zh` and `en` waiting/working states pending Mac mini realrun ⑧.

### ⑩

> ⑩ Expected gain: the user knows who is waiting for them and what everyone is doing without opening a chat — proven by ⑧ with raw output and screenshots.

- Result: **PARTIAL (automated real-SQLite + component + real-Chromium Teammates smoke verified; live dogfood LLM proof in ⑧ pending Mac mini)**
- Automated tests ①–⑦ prove the end-to-end data contract, deduplicated per-chat waiting counts, live store updates without remount, wake-chat counting, five-item expansion ordering (`waiting → running → rest`), group fold total retention, hidden-text exclusion, and error retry state. Live LLM dogfood proof remains pending Mac mini execution of ⑧.

## 反向变异

Backed up `src/host/services/core/repositories/expertHomes.ts` to scratch backup copy (`cp`), removed the origin-linked wake chat `OR (s.origin IS NOT NULL ...)` clause from `listExpertRosterCandidates`, and ran ① and ③:

```text
diff --git a/src/host/services/core/repositories/expertHomes.ts b/src/host/services/core/repositories/expertHomes.ts
@@ -197,9 +197,7 @@ export function listExpertRosterCandidates(
-        OR (s.origin IS NOT NULL AND json_valid(s.origin)
-          AND json_type(s.origin,'$.metadata.roleId')='text'
-          AND length(json_extract(s.origin,'$.metadata.roleId'))>0)
+        /* reverse mutation: origin-linked wake chats dropped */
```

Raw red output (`npx vitest run --reporter=verbose tests/unit/services/expertRosterActivity.test.ts tests/renderer/components/RosterPageExpand.test.tsx`, exit code 1):

```text
  × tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 4457ms
   → expected [ 'analyst' ] to deeply equal [ 'analyst', 'writer' ]
  × tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 102ms
   → expected '1 waiting for you' to be '2 waiting for you' // Object.is equality

 FAIL  tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero
AssertionError: expected '1 waiting for you' to be '2 waiting for you' // Object.is equality
Expected: "2 waiting for you"
Received: "1 waiting for you"
 ❯ tests/renderer/components/RosterPageExpand.test.tsx:196:33

 FAIL  tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes
AssertionError: expected [ 'analyst' ] to deeply equal [ 'analyst', 'writer' ]
- Expected
+ Received
  [
    "analyst",
-   "writer",
  ]
 ❯ tests/unit/services/expertRosterActivity.test.ts:228:47

 Test Files  2 failed (2)
      Tests  2 failed | 4 passed (6)
MUTATED_EXIT=1
```

Restored from the backup copy via `cp "$SCRATCH/expertHomes.ts.bak" src/host/services/core/repositories/expertHomes.ts` (not `git checkout`), confirmed empty `git diff`, and re-ran both files to green:

```text
  ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 4242ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ② shows five chats ordered waiting -> running -> rest (newest first), View all reveals seven, entry click opens exact sessionId and row click still calls goToExpertThread 318ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 278ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ④ folds category groups while keeping waiting total, persists fold across remount, and shows matches inside folded groups while searching 201ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑤ keeps internal wake instruction out of roster line, expanded titles, and roster search 87ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑥ keeps plain rows, shows retry sentence and no zero on failed read, then recovers on retry 73ms

 Test Files  2 passed (2)
      Tests  6 passed (6)
```

## Required Local Checks Summary

- `npx eslint <all 19 changed ts/tsx files>`: **PASS** (exit 0, 0 errors, 0 warnings)
- `npm run -s typecheck`: **PASS** (exit 0, 0 errors)
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`tests+scripts TypeScript errors current=0 baseline=0 delta=0`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`中文 error 字面量 current=146 baseline=146`, `内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`; all baselines held)
- `node scripts/knip-ratchet.mjs`: **PASS** (`当前 1837 个符号，基线 1956 个符号；✓ 未新增`)
- `npm run lint:knip-dependency-gate`: **PASS** (`✓ 依赖维度 0 处，档位 0 处错档`)
- `npm run lint:renderer-cjk-literal-ratchet`: **PASS** (`[renderer-cjk-expanded-ratchet] ✓ 433 条与基线一致`)
- `npm run gate:internal-text-leak`: **PASS** (`scanned 1764 renderer files + 145 host-copy files ... 0 new leaks`)
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`)
- `npm run gates:fast`: Stopped at `inputs` (`FAIL: private inputs missing. receipt=002c620e-b53f-4f59-a744-2bdb2248d368`) because the private `code-agent-eval-answers` sibling repository is not mounted in this cloud sandbox. Every non-private gate inside `gates:fast` was executed directly and passed:
  - `bash scripts/check-provider-symmetry.sh --quiet`: **PASS**
  - `node scripts/shell-fail-loud-lint.mjs`: **PASS** (`命中 0 处`)
  - `node scripts/ci/check-no-direct-app-exec.mjs`: **PASS** (`白名单外 0 处`)
  - `node scripts/ci/shared-host-boundary.mjs`: **PASS** (`违规 0 处`)
  - `node scripts/ci/user-visible-leak.mjs`: **PASS** (`0 baseline hits`)
  - `bash scripts/check-prompt-version-bump.sh --base origin/main --head HEAD`: **PASS**
  - `bash scripts/check-hardcoded-models.sh --file <all 19 changed ts/tsx files>`: **PASS**
- Vitest runs on current HEAD:
  - `npx vitest run tests/renderer/components/RosterPage.test.tsx tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/handWrittenPillNowrapRatchet.test.ts tests/unit/services/expertHomes.test.ts tests/unit/services/expertRosterActivity.test.ts tests/unit/services/rosterHiddenTextCounterExample.test.ts tests/unit/host/ipc tests/unit/ipc tests/scripts/domainRouteParity.test.ts`: **157 passed, 1 skipped (158 files) | 1,803 passed, 10 skipped (1,813 tests), 0 failed**
  - All 20 related roster/expert/ratchet tests across `tests/renderer/components` and `tests/unit/services` (including `ExpertPanel*`, `expertName*`, `expertCopySurfaces`, `handWrittenPillNowrapRatchet`, `SessionRepository.expertThread`, `expertHomes`, `expertRosterActivity`, `rosterHiddenTextCounterExample`): **20 passed (20 files) | 498 passed (498 tests), 0 failed**
  - `npx vitest run tests/integration/mcp/cuaTakeoverResumeHeadless.test.ts`: **5 passed (5 tests)** (CI `Swarm smoke` previously flaked on this unrelated test)
  - Note: Full 1,188-file `tests/renderer/components` and 551-file `tests/unit/services` directories are sharded across 6 workers in PR CI (`Swarm CI`); targeted + all 20 related roster/expert/ratchet files and both full IPC test directories (`tests/unit/host/ipc`, `tests/unit/ipc`) were executed locally.
- Playwright E2E (`npm run verify:browser-runtime && npm run test:swarm:e2e`): **13 passed, 2 failed** (only unrelated `tests/e2e/visual-shotbase.spec.ts` `危险命令审批卡 · light/dark` 0.01 pixel diff due to devbox font rendering; unaffected by this PR).

## Acceptance self-check

- [x] ① Real-SQLite host action verified (`expertRosterActivity.test.ts`)
- [x] ② `RosterPage` 5-item cap, ordering, "View all" 7 items, entry click & row click verified (`RosterPageExpand.test.tsx`, `RosterPage.test.tsx`)
- [x] ③ Deduplicated waiting count, live store decrement without remount, wake chat count, zero hidden verified (`RosterPageExpand.test.tsx`)
- [x] ④ Folded group waiting total, localStorage persistence across remount, search through folded group verified (`RosterPageExpand.test.tsx`)
- [x] ⑤ Internal wake text & `isMeta` message hidden from roster line, titles, roster search, and `performCrossSessionSearch` while visible reply found (`rosterHiddenTextCounterExample.test.ts`, `RosterPageExpand.test.tsx`)
- [x] ⑥ Failed read keeps plain rows, shows retry sentence, never shows zero, recovers on retry (`RosterPageExpand.test.tsx`)
- [x] ⑦ Reverse mutation executed with backup/restore via `cp`, raw red lines and restored green captured
- [ ] ⑧ Live dogfood LLM two-expert approval walkthrough + `zh`/`en` screenshots (pending Mac mini; real-Chromium built web smoke passed without LLM keys)
- [ ] ⑨ Full `zh`/`en` dogfood screenshot naming audit (inspected `zh` built web DOM: 0 defects; `en` + waiting/working screenshots pending Mac mini)
- [ ] ⑩ Expected gain proven by live dogfood run ⑧ (automated + real-Chromium structural proof complete; live LLM run pending Mac mini)

## 任务书缺什么、我假设了什么

1. **Missing in cloud sandbox**: `~/.ship/grab/realrun-dev-model`, `~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/work/fleet-console/mini/fixtures/realrun/{会议纪要.md,项目周报.md}`, and the private `code-agent-eval-answers` sibling repo required by `gates:fast` `inputs` gate. Recorded honestly rather than mocked or fabricated; live dogfood run ⑧–⑩ remains pending Mac mini acceptance.
2. **Judgment call — `handWrittenPillNowrapRatchet` fix**: Added `shrink-0` to the `roster-activity-error` alert container in `RosterPage.tsx` so the error banner cannot flex-shrink inside `FullScreenPage` and passes the pill nowrap ratchet without altering any baseline.
3. **Judgment call — `knip-ratchet` fix**: Removed `export` from internal helper interfaces `ResolvedRosterChat` and `RosterRowCopy` (only used within their defining modules) rather than adding barrel re-exports or raising baselines.
4. **Judgment call — working dot vs waiting badge**: When a chat is both `waiting` and `busy`, the row displays the waiting count badge (and the expanded entry displays the waiting badge); the green working dot reflects experts with at least one non-waiting busy chat, matching the walkthrough and `docs/design/2026-12-18-bot-home-roster.md`.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（⑧–⑩ 真机 dogfood 模型实测待本机 Mac mini 验收）
