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

---

## Rework r1 (2026-12-26)

### Mini harness & dogfood model availability (G3 status)

This Linux cloud sandbox seat again has no Mac mini harness (`~/work/fleet-console/mini/bin/neo-realrun.mjs`) and no dogfood model (`~/.ship/grab/realrun-dev-model`), nor external LLM API keys. Per the rework instruction, **G3 is left unchecked** and **G1 and G2 are delivered in full**.

Failing probe command and raw output (`$HOME` shown as `~` per `AGENTS.md §5.8`):

```text
$ ls -la ~/work/fleet-console/mini/bin/neo-realrun.mjs ~/.ship/grab/realrun-dev-model 2>&1; echo "HARNESS_EXIT=$?"
ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
HARNESS_EXIT=2
```

Similarly, `~/work/fleet-console/mini/bin/mq-focus.py` is absent in this cloud sandbox; local Vitest runs are reported separately from pending PR CI (`Swarm CI`).

- Rework base tip: `8300c03f30924f0064f11b984ea1a85a0649d708`
- Rework r1 code commit: `edd115064f4c7a5b9203a6817028d1ce74d27e93`
- Model-visible prompt changes: none (`npx tsx scripts/check-prompt-gate-evidence.ts` and `bash scripts/check-prompt-version-bump.sh --base "$(git merge-base origin/main HEAD)" --head HEAD` both pass).

### Gap delivery summary

- **G1 (live `expert_homes` bindings + store merge symmetry)**:
  - `src/shared/contract/expertThread.ts`: Extended `ExpertRosterChatKind` with `'other'` (active unbound `expertThread` chat in an already-bound workspace) and added optional `workspaceKey?: string` and `bound?: boolean` on `ExpertRosterChat`.
  - `src/host/services/core/repositories/expertHomes.ts`: Updated `listExpertRosterCandidates` to read `expert_homes` for `owner_key = JSON.stringify(owner)` in one read-only query (never writing to `expert_homes`) and validate live bindings against live `expertThread` rows (matching `role_id` and `workspace_key`; stale bindings pointing to archived/deleted/moved rows are ignored). In a workspace with a live binding, only the bound chat is classified as `kind: 'home'` (`bound: true`, `workspaceKey`); other `expertThread` chats in that workspace are classified as `kind: 'other'`. Workspaces with no live binding keep showing their existing `expertThread` chats as `kind: 'home'`.
  - `src/host/app/sessionLifecycleAppService.ts`: Updated `expertRosterActivity` to emit `kind: 'other'` only while `busy || waiting` (excluding idle unbound chats in bound workspaces) and forward `workspaceKey` / `bound` on `home` entries.
  - `src/renderer/components/features/expert/rosterActivityModel.ts`: Mirrored the bound-workspace rule during renderer `sources.sessions` merge using `getSidebarGroupKeyForSession` mapped to `expert_homes.workspace_key` format (`project:<id>`, `path:<dir>`, `quick`). Loaded unbound idle `expertThread` chats in a bound workspace are reclassified as `'other'` and omitted unless `waiting || busy || hasDraft`; unbound chats holding an unsent draft remain reachable with the `Draft` badge (not as main chats).
- **G2 (unmocked production `listActionablePendingInputSessionIds` against real SQLite `pending_approvals`)**:
  - `tests/unit/services/expertRosterActivity.test.ts`: Removed the `sessionActionablePendingInput` and `sessionExpertHomes` mocks entirely; wired only `databaseService` (`getDb`, `getPendingApprovalRepo: () => new PendingApprovalRepository(db)`) and `authService` (`getCurrentUser`) so the real production `listCurrentOwnerRosterCandidates` and `listActionablePendingInputSessionIds` execute end-to-end through `sessionRoutes` -> `SessionLifecycleAppService.expertRosterActivity` against real SQLite (`better-sqlite3`).
  - Added G2 test verifying real `PendingApprovalRepository` rows with `coordinatorId: null` and `sessionId` in `payload.argsRef.sessionId` (`tool_approval`) and `payload.sessionId` (`user_question`), plus resolved (`approved` and `rejected`) rows that must not count, and live re-read after resolving/revoking a pending row.

### Council suggested checks

- **Two targets with the same display name (stable identity isolation)**: Covered in both G1 tests (`expertRosterActivity.test.ts` and `RosterPageExpand.test.tsx`). Two distinct projects (`proj-a` and `proj-a-dup`) share the identical display name `'Workspace Alpha'`; only `proj-a` has a live `expert_homes` binding (`project:proj-a`). Verified that only unbound idle chats in `proj-a` are excluded while chats in `proj-a-dup` (`project:proj-a-dup`) remain listed as `kind: 'home'`.
- **Denied, revoked, and still-authorized cases (no side effect after revocation)**: Covered in the G2 test (`expertRosterActivity.test.ts`). Verified pre-resolved `approved` and `rejected` rows never set `waiting: true`; resolving/revoking a previously pending row (`pa-pending-argsref` -> `rejected`) clears `waiting` on the next read (`home-pending-payload: waiting=false`) while leaving the still-pending row (`wake-pending-payload: waiting=true`) unaffected.

### Verification 1 — G1 & G2 Red-Before, Reverse Mutation, and Green-After

#### 1a. Natural Red-Before (new G1/G2 tests executed on unfixed tip `8300c03f30` before G1 production changes)

Command: `npx vitest run --reporter=verbose tests/unit/services/expertRosterActivity.test.ts tests/renderer/components/RosterPageExpand.test.tsx` (exit code 1):

```text
  × tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 70ms
   → expected [ 'roster-chat-home-bound', …(3) ] to deeply equal [ 'roster-chat-home-bound', …(2) ]
  × tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes 4109ms
   → expected [ 'home-bound', …(6) ] to deeply equal [ 'home-bound', …(4) ]

 FAIL  tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable
AssertionError: expected [ 'roster-chat-home-bound', …(3) ] to deeply equal [ 'roster-chat-home-bound', …(2) ]
- Expected
+ Received
  [
    "roster-chat-home-bound",
    "roster-chat-unbound-ws-chat",
+   "roster-chat-unbound-idle",
    "roster-chat-unbound-draft",
  ]

 FAIL  tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes
AssertionError: expected [ 'home-bound', …(6) ] to deeply equal [ 'home-bound', …(4) ]
- Expected
+ Received
  [
    "home-bound",
    "unbound-waiting",
    "unbound-ws-1",
+   "unbound-idle-1",
    "unbound-ws-2",
+   "unbound-idle-2",
    "stale-ws-live",
  ]

 Test Files  2 failed (2)
      Tests  2 failed | 7 passed (9)
```

#### 1b. Reverse Mutation Negative Controls for G1 Store-Merge Guard & G2 Production `pending_approvals` Path

Backed up `src/renderer/components/features/expert/rosterActivityModel.ts` and `src/host/app/sessionActionablePendingInput.ts` to scratch copies via `cp` (not `git checkout`), disabled (1) the bound-workspace guard in `rosterActivityModel.ts` store merge and (2) the `repo.listByKindAndStatus(kind, 'pending')` read in `sessionActionablePendingInput.ts`, and ran both suites:

Raw red output (`MUTATED_EXIT=1`):

```text
  × tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 74ms
   → expected [ 'roster-chat-home-bound', …(3) ] to deeply equal [ 'roster-chat-home-bound', …(2) ]
  × tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes 4292ms
   → expected [ 'home-bound', 'unbound-ws-1', …(2) ] to deeply equal [ 'home-bound', …(4) ]
  × tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G2: runs production listActionablePendingInputSessionIds through expertRosterActivity against real SQLite pending_approvals rows 4089ms
   → expected { …(8) } to match object { …(2) }

 FAIL  tests/renderer/components/RosterPageExpand.test.tsx > ... > G1: does not add back a loaded unbound idle chat from the store in a bound workspace...
  [
    "roster-chat-home-bound",
    "roster-chat-unbound-ws-chat",
+   "roster-chat-unbound-idle",
    "roster-chat-unbound-draft",
  ]

 FAIL  tests/unit/services/expertRosterActivity.test.ts > ... > G1: honors live expert_homes bindings per workspace...
  [
    "home-bound",
-   "unbound-waiting",
    "unbound-ws-1",
    "unbound-ws-2",
    "stale-ws-live",
  ]

 FAIL  tests/unit/services/expertRosterActivity.test.ts > ... > G2: runs production listActionablePendingInputSessionIds through expertRosterActivity against real SQLite pending_approvals rows
  {
    "sessionId": "home-pending-payload",
-   "waiting": true,
+   "waiting": false,
  }

 Test Files  2 failed (2)
      Tests  3 failed | 6 passed (9)
MUTATED_EXIT=1
```

#### 1c. Restored from Backup (`cp`) — Green-After

Restored both files from backup via `cp` (not `git checkout`) and re-ran (`RESTORED_EXIT=0`):

```text
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ② ... 177ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ ... 87ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ④ ... 54ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑤ ... 24ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑥ ... 22ms
  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 61ms
  ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 4371ms
  ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes 4033ms
  ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G2: runs production listActionablePendingInputSessionIds through expertRosterActivity against real SQLite pending_approvals rows 3982ms

 Test Files  2 passed (2)
      Tests  9 passed (9)
RESTORED_EXIT=0
```

### Rework r1 Local Checks Summary (separate from pending CI)

- `npx eslint src/shared/contract/expertThread.ts src/host/services/core/repositories/expertHomes.ts src/host/app/sessionLifecycleAppService.ts src/renderer/components/features/expert/rosterActivityModel.ts tests/unit/services/expertRosterActivity.test.ts tests/renderer/components/RosterPageExpand.test.tsx`: **PASS** (0 errors, 0 warnings)
- `npm run -s typecheck`: **PASS** (exit 0, 0 errors)
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`tests+scripts TypeScript errors current=0 baseline=0 delta=0`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`中文 error 字面量 current=146 baseline=146`, `内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`; all baselines held)
- `node scripts/knip-ratchet.mjs`: **PASS** (`当前 1837 个符号，基线 1956 个符号；✓ 未新增`)
- `npm run lint:knip-dependency-gate`: **PASS** (`✓ 依赖维度 0 处，档位 0 处错档`)
- `npm run lint:renderer-cjk-literal-ratchet`: **PASS** (`[renderer-cjk-expanded-ratchet] ✓ 433 条与基线一致`)
- `npm run gate:internal-text-leak`: **PASS** (`0 new leaks`)
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`)
- `npm run gates:fast`: Stopped at `inputs` (`FAIL: private inputs missing. receipt=ad0a3e87-d301-4fd4-8d78-e02116b52d95`) because the private `code-agent-eval-answers` sibling repo is not mounted in this cloud sandbox. Every non-private gate inside `gates:fast` ran directly and passed:
  - `bash scripts/check-provider-symmetry.sh --quiet`: **PASS**
  - `node scripts/shell-fail-loud-lint.mjs`: **PASS** (`命中 0 处`)
  - `node scripts/ci/check-no-direct-app-exec.mjs`: **PASS** (`白名单外 0 处`)
  - `node scripts/ci/shared-host-boundary.mjs`: **PASS** (`违规 0 处`)
  - `node scripts/ci/user-visible-leak.mjs`: **PASS** (`0 baseline hits`)
  - `bash scripts/check-prompt-version-bump.sh --base "$(git merge-base origin/main HEAD)" --head HEAD`: **PASS**
  - `bash scripts/check-hardcoded-models.sh --file <all 4 changed src files>`: **PASS**
- Local Vitest runs:
  - `npx vitest run tests/unit/services/expertRosterActivity.test.ts tests/unit/services/expertHomes.test.ts tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/RosterPage.test.tsx`: **4 passed (4 files) | 32 passed (32 tests), 0 failed**
  - `npx vitest run tests/renderer/components/RosterPage.test.tsx tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/handWrittenPillNowrapRatchet.test.ts tests/unit/services/expertHomes.test.ts tests/unit/services/expertRosterActivity.test.ts tests/unit/services/rosterHiddenTextCounterExample.test.ts tests/unit/host/ipc tests/unit/ipc tests/scripts/domainRouteParity.test.ts`: **157 passed, 1 skipped (158 files) | 1,806 passed, 10 skipped (1,816 tests), 0 failed**
- Playwright E2E (`npm run verify:browser-runtime && npm run test:swarm:e2e`): **13 passed, 2 failed** (only unrelated `tests/e2e/visual-shotbase.spec.ts` `危险命令审批卡 · light/dark` 0.01 pixel diff due to container font metrics; authoritative full E2E runs on PR CI).
- PR CI (`Swarm CI`): **pending** (will run on push to `mq/bot-home-roster-rest1-expand` / PR #5353).
- File line counts (max-lines 1000): `expertThread.ts` (64), `expertHomes.ts` (277), `sessionLifecycleAppService.ts` (317), `rosterActivityModel.ts` (306), `expertRosterActivity.test.ts` (542), `RosterPageExpand.test.tsx` (444). `.github/workflows/`: untouched.

### Rework r1 Checklist

- [x] G1: Host consults live `expert_homes` bindings per `(owner, workspace_key, role_id)` without mutating `expert_homes`; excludes idle unbound `expertThread` chats in bound workspaces while keeping active (waiting/running/draft) ones reachable as non-home and keeping unbound workspaces intact; renderer store merge applies the same rule; real-SQLite + component tests added and verified red-before / green-after.
- [x] G2: Real-SQLite test runs unmocked production `listActionablePendingInputSessionIds` through `expertRosterActivity` against real `pending_approvals` rows (payload `sessionId` counts, resolved/rejected rows do not, post-revocation re-read clears `waiting`); reverse mutation verified red / restored green.
- [ ] G3: Live dogfood LLM realrun (`~/work/fleet-console/mini/bin/neo-realrun.mjs` + `~/.ship/grab/realrun-dev-model`) + `zh`/`en` screenshots & self-check — unavailable in this cloud sandbox (raw failing probe recorded at top of section); pending Mac mini execution.

证据档位（Rework r1）：static-contract + hermetic-protocol + fault-injection + real-runtime（G3 真机 dogfood 模型实测与 `zh`/`en` 截图自检待本机 Mac mini 验收）

---

## Rework r2 (2026-12-26)

### Mini harness & dogfood model availability probe (G1 blocked on cloud sandbox seat)

This rework round was dispatched to a Linux cloud sandbox seat (`Antigravity Remote Agents`, Ubuntu 24.04, Node `v24.15.0`) that has neither the Mac mini realrun harness (`~/work/fleet-console/mini/bin/neo-realrun.mjs`), nor the dogfood model file (`~/.ship/grab/realrun-dev-model`), nor any external LLM API keys configured in the environment.

Failing command and raw output (`$HOME` shown as `~` per `AGENTS.md §5.8`):

```text
$ ls ~/work/fleet-console/mini/bin/neo-realrun.mjs ~/.ship/grab/realrun-dev-model 2>&1; echo "EXIT=$?"
ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
EXIT=2
```

Additional environment check (`$HOME` shown as `~`):

```text
$ ls -la ~/work ~/.ship 2>&1
ls: cannot access '~/work': No such file or directory
ls: cannot access '~/.ship': No such file or directory
```

Per the Rework r2 instruction ("If this seat has no harness or model, paste the failing command and its raw output at the top of the rework section and leave G1 unchecked. Do not add other code changes to fill the round"):

- **G1 (brief ⑧, ⑨, ⑩) is left unchecked** and requires dispatch to a Mac mini seat that has `~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/work/fleet-console/mini/fixtures/realrun/{会议纪要.md,项目周报.md}`, and `~/.ship/grab/realrun-dev-model`.
- **No code changes** were made in Rework r2; the branch remains on accepted code commit `d9ab164702998bb34327b4318b38b6270a63dbca` (where r1 G1/G2 were accepted and PR #5353 CI was green) plus this evidence-only commit. No new regression test is needed since there are no code changes.
- **No model-visible prompt changes** (`npx tsx scripts/check-prompt-gate-evidence.ts` and `bash scripts/check-prompt-version-bump.sh` both pass).
- **Evidence class honesty**: Rework r2 does **not** claim `real-runtime` for G1 / brief ⑧–⑩ (no dogfood model run, no `permission_request` stream capture, no `zh`/`en` waiting/working screenshots or screenshot self-check could run on this seat). Prior round `fault-injection` and built-web Chromium Teammates structural smoke remain documented above; r2 itself only re-verified `static-contract` and `hermetic-protocol` on `d9ab16470299`.

### Rework r2 Local Verification Summary (on unchanged code tip `d9ab16470299`, separate from CI)

- `npm run -s typecheck`: **PASS** (exit 0, 0 errors)
- `npx vitest run tests/unit/services/expertRosterActivity.test.ts tests/unit/services/expertHomes.test.ts tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/RosterPage.test.tsx`: **PASS** (`Test Files 4 passed (4) | Tests 32 passed (32)`, 0 failed)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`中文 error 字面量 current=146 baseline=146`, `内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`)
- `bash scripts/check-provider-symmetry.sh --quiet`: **PASS**
- `node scripts/shell-fail-loud-lint.mjs`: **PASS** (`扫描 48 个 .sh 文件，命中 0 处`)
- `node scripts/ci/check-no-direct-app-exec.mjs`: **PASS** (`扫描 486 个脚本，白名单外 0 处`)
- `node scripts/ci/shared-host-boundary.mjs`: **PASS** (`扫描 2444 个目标源文件，违规 0 处`)
- `node scripts/ci/user-visible-leak.mjs`: **PASS** (`scanned 2444 files; 0 baseline hits`)
- `bash scripts/check-prompt-version-bump.sh --base "$(git merge-base origin/main HEAD)" --head HEAD`: **PASS**
- `npm run gates:fast`: Stopped at `inputs` (`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=ee0a1f33-c0d6-480c-a72b-4511e18a0074`, `GATES_FAST_EXIT=1`) because the private `code-agent-eval-answers` sibling repository is not mounted in this cloud sandbox; all non-private sub-gates ran directly and passed above.
- Playwright E2E: not re-run in r2 because zero code/UI files changed (`d9ab16470299` already passed PR CI `Swarm full (smoke + e2e)`).
- PR CI (`Swarm CI`): previously all green on `d9ab16470299`; **pending** for this evidence-only commit on PR #5353.

### Rework r2 Checklist

- [ ] G1 (Supplements Acceptance ⑧, ⑨, ⑩): Live dogfood LLM realrun (`~/work/fleet-console/mini/bin/neo-realrun.mjs` + `~/.ship/grab/realrun-dev-model`), `sessions` row matching, raw `permission_request` event & approval response, separate `zh`/`en` screenshots with visible assertions, and `## Screenshot self-check` — blocked on this Linux cloud sandbox seat (missing harness and model; raw failing `ls` output recorded at top of section); requires a Mac mini seat.

证据档位（Rework r2）：static-contract + hermetic-protocol（无代码改动；先前轮次已含 fault-injection；G1 / ⑧–⑩ real-runtime dogfood 模型实测与 `zh`/`en` 截图自检因云端沙箱无 mini harness 与 dogfood 模型未勾选，需 Mac mini 席位执行）

---

## Rework r3 (2026-12-26)

### Step 0 — Mini harness & dogfood model availability probe (blocked on cloud sandbox seat)

Raw output of Step 0 (`$HOME` shown as `~` per `AGENTS.md §5.8`):

```text
$ hostname; uname -s; ls -l ~/work/fleet-console/mini/bin/neo-realrun.mjs ~/.ship/grab/realrun-dev-model 2>&1; echo "EXIT=$?"
devbox
Linux
ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
EXIT=2
```

Additional parent-directory check (`$HOME` shown as `~`):

```text
$ ls -la ~/work ~/.ship 2>&1
ls: cannot access '~/work': No such file or directory
ls: cannot access '~/.ship': No such file or directory
```

This rework round (`Rework r3`) was again dispatched to a Linux cloud sandbox seat (`devbox`, `Linux`, Ubuntu 24.04, Node `v24.15.0`) that has neither `~/work/fleet-console/mini/bin/neo-realrun.mjs`, nor `~/work/fleet-console/mini/fixtures/realrun/{会议纪要.md,项目周报.md}`, nor `~/.ship/grab/realrun-dev-model`.

Per Rework r3 Step 0 ("If either file is missing, put that raw output at the top of the rework section, leave the gap unchecked, make no code changes and stop. Do not substitute mocks or seeded UI state for the run"):

- **Ledger clause ⑤ ("预期收益：不点进会话就知道谁在等自己、各在忙什么") / original brief items ⑧, ⑨, ⑩ remain unchecked** and require dispatch to a Mac mini seat with the realrun harness, fixtures, and dogfood model.
- **No code changes** were made in Rework r3; the branch remains on accepted code commit `d9ab164702998bb34327b4318b38b6270a63dbca` (starting from tip `857a1054d6fb3056514baca0b7e27d564debb092`, where PR #5353 CI was all green) plus this evidence-only commit. No mocks or seeded UI state were substituted for the realrun, and no new regression test is needed since no code changed.
- **No model-visible prompt changes** (`npx tsx scripts/check-prompt-gate-evidence.ts` and `bash scripts/check-prompt-version-bump.sh` both pass).
- **Evidence class honesty**: Rework r3 does **not** claim `real-runtime` for ledger clause ⑤ / brief ⑧–⑩ (no dogfood model run, no `sessions` row match, no raw `permission_request` stream capture, no `zh`/`en` screenshots or `## Screenshot self-check` could run on this seat). Prior round `fault-injection` and built-web Chromium Teammates structural smoke remain recorded above; r3 itself only re-verified `static-contract` and `hermetic-protocol` on `857a1054d6fb3056514baca0b7e27d564debb092`.

### Rework r3 Local Verification Summary (on unchanged code tip `857a1054d6fb`, separate from CI)

- `npm run -s typecheck`: **PASS** (`TYPECHECK_EXIT=0`, 0 errors)
- `npx vitest run tests/unit/services/expertRosterActivity.test.ts tests/unit/services/expertHomes.test.ts tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/components/RosterPage.test.tsx`: **PASS** (`Test Files 4 passed (4) | Tests 32 passed (32)`, 0 failed)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`中文 error 字面量 current=146 baseline=146`, `内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`)
- `bash scripts/check-provider-symmetry.sh --quiet`: **PASS**
- `node scripts/shell-fail-loud-lint.mjs`: **PASS** (`扫描 48 个 .sh 文件，命中 0 处`)
- `node scripts/ci/check-no-direct-app-exec.mjs`: **PASS** (`扫描 486 个脚本，白名单外 0 处`)
- `node scripts/ci/shared-host-boundary.mjs`: **PASS** (`扫描 2444 个目标源文件，违规 0 处`)
- `node scripts/ci/user-visible-leak.mjs`: **PASS** (`scanned 2444 files; 0 baseline hits`)
- `bash scripts/check-prompt-version-bump.sh --base "$(git merge-base origin/main HEAD)" --head HEAD`: **PASS**
- `npm run gates:fast`: Stopped at `inputs` (`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=32d741e2-11c4-4e9b-be94-b005c2cb2f23`, `GATES_FAST_EXIT=1`) because the private `code-agent-eval-answers` sibling repository is not mounted in this cloud sandbox; all non-private sub-gates ran directly and passed above.
- Playwright E2E: not re-run in r3 because zero code/UI files changed (`857a1054d6fb` already passed PR #5353 CI `Swarm full (smoke + e2e)` and all 6 Vitest shards).
- PR CI (`Swarm CI`): previously all green on `857a1054d6fb`; **pending** for this evidence-only commit on PR #5353.

### Rework r3 Checklist

- [ ] Ledger clause ⑤ ("预期收益：不点进会话就知道谁在等自己、各在忙什么") / Acceptance ⑧, ⑨, ⑩: Fresh web build two-expert dogfood LLM realrun (`~/work/fleet-console/mini/bin/neo-realrun.mjs` + `~/.ship/grab/realrun-dev-model`), `sessions` row matching, raw `permission_request` event & approval response, separate `zh`/`en` screenshots for (a)/(b)/(c) with visible assertions, and `## Screenshot self-check` — blocked on this Linux cloud sandbox seat (`devbox` / `Linux`, missing harness and model; Step 0 raw output recorded at top of section); requires a Mac mini seat.

证据档位（Rework r3）：static-contract + hermetic-protocol（无代码改动；先前轮次已含 fault-injection；ledger clause ⑤ / ⑧–⑩ real-runtime dogfood 模型实测与 `zh`/`en` 截图自检因云端沙箱无 mini harness 与 dogfood 模型未勾选，需 Mac mini 席位执行）

---

## Rework r4 (2026-12-26)

### Step 0

Raw output (`~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/step0.txt`), run on the mini:

```text
neo-worker
Darwin
-rw-r--r--  1 leo  staff      7 Dec  5 07:17 ~/.ship/grab/realrun-dev-model
-rw-r--r--  1 leo  staff  43322 Dec 26 02:26 ~/work/fleet-console/mini/bin/neo-realrun.mjs
```

### Why three rounds did not close, and what changed this time

- Common cause: code and tests were accepted at `d9ab16470299` in r1. Items ⑧, ⑨ and ⑩ need the mini driver and the dogfood model, and r1, r2 and r3 all ran on Linux sandboxes that have neither. Each round could only re-run the unit tests, so nobody had ever used the page with a real approval.
- Change of approach: run first, decide about code second. This round merged `origin/main` `a39449ead2`, which changed approval parking (#5434, #5430) and split TaskManager (#5436), both of which the roster reads. It then drove the page through the web UI with the real model, in zh and en.
- Result: the run showed the right numbers, states, order and labels. **No product code changed in this round**, so no new regression test was added. The only product-code difference from r3 is the merge of main.

### Build and commits

- Commit under test: `0494927a251dc081eadf8915c1d999b115865de8` (merge of `origin/main` `a39449ead2e2ab370d7d29be5e34ce6f39ceb7fb`). Fresh `npm run build:renderer` at that commit (`✓ built in 4.60s`); the driver bundled the server from the same clean worktree.
- Later commits on this branch are evidence only.
- A first exploratory instance (`explore-zh`) produced no card: my script picked the default permission tier instead of read-only, so Neo wrote the file without asking. That was a script error. It is not used as proof; its files are kept.


## 验收①

> 验收① Real-SQLite tests through the new host action: two workspaces with the same expert, one side chat, one wake chat stopped for approval, one archived, one deleted, one of another owner. Only the live chats of the owner return, each under the right expert, and `expert_homes` has the same rows before and after the read.

台账原文 / Ledger: 展开只列主聊、活跃支线和待处理工作，每人最多五条，超出给「查看全部」；行上显示已有的真实待处理数；分组折叠后仍显示该组的待决定数；被遮住的内部指令文本在名册摘要和搜索里都搜不到，有反例测试。预期收益：不点进会话就知道谁在等自己、各在忙什么

Re-run on the merged commit, `tests/unit/services/expertRosterActivity.test.ts` (the third passing test, on approval rows, is listed in the raw log `mutation/green-host.log`):

```text
 ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 140ms
 ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes 139ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
exit 0
```


## 验收②

> 验收② Component tests through `RosterPage`: an expert with seven chats shows five, waiting first, then running; "View all" shows seven; clicking an entry opens that session id; clicking the row still calls `goToExpertThread`.

Re-run on the merged commit, `tests/renderer/components/RosterPageExpand.test.tsx` (test ② in this output):

```text
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ② shows five chats ordered waiting -> running -> rest (newest first), View all reveals seven, entry click opens exact sessionId and row click still calls goToExpertThread 121ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 56ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ④ folds category groups while keeping waiting total, persists fold across remount, and shows matches inside folded groups while searching 29ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑤ keeps internal wake instruction out of roster line, expanded titles, and roster search 16ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑥ keeps plain rows, shows retry sentence and no zero on failed read, then recovers on retry 20ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 66ms
 Test Files  1 passed (1)
      Tests  6 passed (6)
exit 0
```


## 验收③

> 验收③ The row number is real: two cards in one chat count as one; answering in the store lowers it without a remount; a wake chat waiting for approval is counted; zero shows no number.

Test ③ in the output under 验收② passes and turns red under the mutation in 反向变异. The real run shows the same rule: in the en run the second expert later raised two cards in one chat, and the page, still open, showed one.

```text
perm-4a850646-66af-4ae8-b955-cb064b5d54bb session_42c74698-4380-4b67-9836-0109d3182935 Write ~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/workspace/项目周报摘要-管理层版.md
perm-5730bd13-6bc4-43fd-8040-b672e3e7fdfd session_42c74698-4380-4b67-9836-0109d3182935 MemoryWrite project_yunqiao_status.md
[+67.4s] SHOT d-finished-en.png domStable=true text="Teammates\nNeo\nLead\nDocs & office\nChiheng\nContract Review Advisor\nJiyan\nMeeting Notes & Admin Assistant\nJiyan\nworkspace\nData analysis\nZhiwei\nData Analyst\nContent marketing\nQinghe\nContent Lead\nProduct management\n1 waiting for you\nMuzhi\n1 waiting for you\nSenior Product Manager\nMuzhi\nworkspace\nWaiting for you\nResearch\nWanjuan\nLiterature Review Researcher\nSuzhen\nCompetitive & Market Intelligence Analyst\nAutomation\nMingjing\nProject Retrospective Advisor"
```


## 验收④

> 验收④ A folded group still shows its waiting total, the fold survives a remount, and searching finds an expert inside a folded group.

Test ④ in the output under 验收② passes. Seen in the real run as well:

```text
[+17.1s] ASSERT visible=true folded group count text="1 项等你处理"
[+17.1s] folded: aria-expanded=false expertA row present=0
[+17.3s] SHOT b-folded-zh.png domStable=true text="同事\nNeo\n主理人\n文档办公\n1 项等你处理\n数据分析\n知微\n数据分析师\n内容营销\n青禾\n内容主理人\n产品管理\n牧之\n资深产品经理\n牧之\nworkspace\n正在工作\n研究调研\n万卷\n文献综述研究员\n溯真\n竞品与市场情报分析师\n效率自动化\n明镜\n项目复盘顾问"
[+17.3s] listed entries while folded ["roster-chat-session_85b27cbe-5e99-437d-a066-2481fae72f06"]
[+17.5s] listed entries unfolded [{"id":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","text":"记言 | workspace | 等你处理"},{"id":"session_85b27cbe-5e99-437d-a066-2481fae72f06","text":"牧之 | workspace | 正在工作"}]
[+26.1s] ASSERT visible=true folded group count text="1 waiting for you"
[+26.1s] folded: aria-expanded=false expertA row present=0
[+26.3s] SHOT b-folded-en.png domStable=true text="Teammates\nNeo\nLead\nDocs & office\n1 waiting for you\nData analysis\nZhiwei\nData Analyst\nContent marketing\nQinghe\nContent Lead\nProduct management\nMuzhi\nSenior Product Manager\nMuzhi\nworkspace\nWorking\nResearch\nWanjuan\nLiterature Review Researcher\nSuzhen\nCompetitive & Market Intelligence Analyst\nAutomation\nMingjing\nProject Retrospective Advisor"
[+26.3s] listed entries while folded ["roster-chat-session_42c74698-4380-4b67-9836-0109d3182935"]
[+26.5s] listed entries unfolded [{"id":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","text":"Jiyan | workspace | Waiting for you"},{"id":"session_42c74698-4380-4b67-9836-0109d3182935","text":"Muzhi | workspace | Working"}]
```


## 验收⑤

> 验收⑤ Counter-example for hidden text: save a role history line made from an internal wake instruction and a chat whose only match is an `isMeta` instruction. The phrase appears neither in the roster line, nor in the expanded titles, nor in a roster search, nor in `performCrossSessionSearch` (`src/host/ipc/session.ipc.ts`). A visible reply in the same chat is still found.

Test ⑤ in the output under 验收② covers the line, the titles and the roster search. `tests/unit/services/rosterHiddenTextCounterExample.test.ts` covers `performCrossSessionSearch` on real SQLite. Re-run on the merged commit together with the two other host files:

```text
npx vitest run tests/unit/services/expertRosterActivity.test.ts tests/unit/services/expertHomes.test.ts tests/unit/services/rosterHiddenTextCounterExample.test.ts
 Test Files  3 passed (3)
      Tests  20 passed (20)
exit=0
```


## 验收⑥

> 验收⑥ A failed read shows the retry sentence and no zero.

Test ⑥ in the output under 验收② passes: the plain rows stay, the sentence "Could not load teammate activity. Try again." shows with a Retry button, the text "0 waiting" is absent, and a retry brings the number back.


## 验收⑦

> 验收⑦ Reverse mutation: back up the changed file and drop the origin-linked wake chats from the read; the ① and ③ tests go red. Paste the raw red lines, restore from the backup copy (not `git checkout -- <file>`), paste green.

Repeated on the merged commit. Raw red and green lines are in the next section, `## 反向变异`: `FAIL` with `AssertionError` for ① and ③, then `exit 0` for both files after restoring with `cp`.


## 反向变异

Mutation applied to `src/host/services/core/repositories/expertHomes.ts`:

```diff
diff --git a/src/host/services/core/repositories/expertHomes.ts b/src/host/services/core/repositories/expertHomes.ts
index a17066e40b..09d7c7e84d 100644
--- a/src/host/services/core/repositories/expertHomes.ts
+++ b/src/host/services/core/repositories/expertHomes.ts
@@ -257,4 +257,3 @@ export function listExpertRosterCandidates(
     } else if (typeof row.wake_role === 'string' && row.wake_role.length > 0) {
-      kind = 'wake';
-      roleId = row.wake_role;
+      continue; // MUTATION: drop origin-linked wake chats
     } else {
```

Red, ① (host file; the approval-row test in the same file also failed, its lines are in the raw log):

```text
 × tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 167ms
 FAIL  tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes
AssertionError: expected [ 'analyst' ] to deeply equal [ 'analyst', 'writer' ]
- Expected:
+ Received:
 Test Files  1 failed (1)
      Tests  2 failed | 1 passed (3)
exit 1
```

Red, ③ (component file):

```text
 × tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 133ms
 FAIL  tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero
AssertionError: expected '1 waiting for you' to be '2 waiting for you' // Object.is equality
Expected: "2 waiting for you"
Received: "1 waiting for you"
 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
exit 1
```

Restored with `cp mutation/expertHomes.backup.ts src/host/services/core/repositories/expertHomes.ts`; `git diff --exit-code` then reported `RESTORED: no diff against HEAD`. Green:

```text
 ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes 140ms
 ✓ tests/unit/services/expertRosterActivity.test.ts > expertRosterActivity (real SQLite via session domain route) > G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes 139ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
exit 0
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ② shows five chats ordered waiting -> running -> rest (newest first), View all reveals seven, entry click opens exact sessionId and row click still calls goToExpertThread 121ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 56ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ④ folds category groups while keeping waiting total, persists fold across remount, and shows matches inside folded groups while searching 29ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑤ keeps internal wake instruction out of roster line, expanded titles, and roster search 16ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑥ keeps plain rows, shows retry sentence and no zero on failed read, then recovers on retry 20ms
 ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 66ms
 Test Files  1 passed (1)
      Tests  6 passed (6)
exit 0
```

Raw logs: `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/mutation/`.


## 验收⑧

> 验收⑧ Real run (web build, dogfood model from `~/.ship/grab/realrun-dev-model`): run `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` and the same for `项目周报.md`. From Teammates open one expert, switch that chat to `readOnly`, and send "Read 会议纪要.md and save the action items with owners to actions.md". Leave the approval card unanswered. Open a second expert and send "Read 项目周报.md and write a detailed one-page summary for my manager". While it runs, return to Teammates. Show the first expert with one waiting, the second as working, both expanded, and the number still visible with the group folded. Click the waiting entry, approve the write, return, and show the number gone. Match each entry to its `sessions` row and quote the `permission_request` event from the raw stream. Capture zh and en in separate runs, with a visible assertion before each screenshot.

Done in two separate instances. One titled session in the test workspace was created with the driver's `create-session`, as the recipe requires; every step after that went through the web UI. Raw transcripts are in `## 真实运行`, database rows in `## 数据库原始行`.

| Roster entry | zh session id | en session id | `sessions` row at that moment |
| --- | --- | --- | --- |
| First expert (记言 / Jiyan), one waiting | `session_b549f09e-ab4e-4085-9185-906f9b3f5004` | `session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6` | expert 记言, status running, parked on the card |
| Second expert (牧之 / Muzhi), working | `session_85b27cbe-5e99-437d-a066-2481fae72f06` | `session_42c74698-4380-4b67-9836-0109d3182935` | expert 牧之, status running |

| Step | zh | en | Assertion line printed before the capture |
| --- | --- | --- | --- |
| (a) both expanded, one waiting and one working | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/a-expanded-zh.png` | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/a-expanded-en.png` | `expert A row count`, `expert A entry state`, `expert B entry state`, `expert B busy dot` |
| (b) group folded, number still visible | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/b-folded-zh.png` | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/b-folded-en.png` | `folded group count` |
| (c) number gone after the write was approved | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/c-approved-zh.png` | `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/c-approved-en.png` | `after approval: waiting badges left=0`, `expert A row without a count` |

Visible page text read from the DOM at the same moment is next to each picture as `<name>-<lang>.dom.txt`; `domStable=true` means the text was identical before and after the capture.


## 真实运行

Model actually used, both runs: `xiaomi / neohorse-1.5-flash-preview` (from `~/.ship/grab/realrun-dev-model` = `xiaomi`).


Chinese run, service and scenario output:

```text
started pid=15571 port=61513 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/realrun/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
{"sessionId":"session_1798352522707_ed74751c","title":"云桥项目资料整理","workingDirectory":"~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/realrun/neo/workspace"}
[+3.0s] ASSERT visible=true page title text="同事"
[+3.0s] before: waiting badges=0
[+5.3s] ASSERT visible=true expert A chat permission mode text="只读"
[+5.7s] PROMPT A 读取会议纪要.md，把行动项和负责人保存到 actions.md
[+11.0s] permission_request frame captured
[+11.6s] card text "写入文件\n\n允许写入 actions.md？\n\n文件\nactions.md\n不允许\n允许"
[+11.8s] ASSERT visible=true expert A count right after leaving the unanswered card text="1 项等你处理"
[+13.7s] PROMPT B 读取项目周报.md，写一份给我经理看的一页详细总结
[+16.9s] ASSERT visible=true expert A row count text="1 项等你处理"
[+16.9s] ASSERT visible=true expert A entry state text="等你处理"
[+16.9s] ASSERT visible=true expert B entry state text="正在工作"
[+16.9s] ASSERT visible=true expert B busy dot text="正在工作"
[+17.0s] SHOT a-expanded-zh.png domStable=true text="同事\nNeo\n主理人\n文档办公\n1 项等你处理\n持衡\n合同审查顾问\n记言\n1 项等你处理\n会议纪要与行政助理\n记言\nworkspace\n等你处理\n数据分析\n知微\n数据分析师\n内容营销\n青禾\n内容主理人\n产品管理\n牧之\n资深产品经理\n牧之\nworkspace\n正在工作\n研究调研\n万卷\n文献综述研究员\n溯真\n竞品与市场情报分析师\n效率自动化\n明镜\n项目复盘顾问"
[+17.1s] ASSERT visible=true folded group count text="1 项等你处理"
[+17.1s] folded: aria-expanded=false expertA row present=0
[+17.3s] SHOT b-folded-zh.png domStable=true text="同事\nNeo\n主理人\n文档办公\n1 项等你处理\n数据分析\n知微\n数据分析师\n内容营销\n青禾\n内容主理人\n产品管理\n牧之\n资深产品经理\n牧之\nworkspace\n正在工作\n研究调研\n万卷\n文献综述研究员\n溯真\n竞品与市场情报分析师\n效率自动化\n明镜\n项目复盘顾问"
[+17.5s] listed entries unfolded [{"id":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","text":"记言 | workspace | 等你处理"},{"id":"session_85b27cbe-5e99-437d-a066-2481fae72f06","text":"牧之 | workspace | 正在工作"}]
[+18.5s] card before decision "写入文件\n\n允许写入 actions.md？\n\n文件\nactions.md\n不允许\n允许"
[+25.6s] after approval: waiting badges left=0
[+26.1s] ASSERT visible=true expert A row without a count text="记言\n会议纪要与行政助理"
[+26.4s] SHOT c-approved-zh.png domStable=true text="同事\nNeo\n主理人\n文档办公\n持衡\n合同审查顾问\n记言\n会议纪要与行政助理\n记言\nworkspace\n数据分析\n知微\n数据分析师\n内容营销\n青禾\n内容主理人\n产品管理\n牧之\n资深产品经理\n牧之\nworkspace\n正在工作\n研究调研\n万卷\n文献综述研究员\n溯真\n竞品与市场情报分析师\n效率自动化\n明镜\n项目复盘顾问"
[+56.4s] permission_request frame captured
```

`sessions` rows for the listed experts while (a) was on screen:

```text
{"id": "session_b549f09e-ab4e-4085-9185-906f9b3f5004", "title": "记言", "status": "running", "user_id": null, "expert": "记言", "side": null, "updated_at": 1798352534207}
{"id": "session_85b27cbe-5e99-437d-a066-2481fae72f06", "title": "牧之", "status": "running", "user_id": null, "expert": "牧之", "side": null, "updated_at": 1798352537733}
```

Raw `permission_request` event from `/api/events` (`readonly_explore_mode` shows that the read-only branch asked):

```text
id: 138
data: {"channel":"agent:event","args":{"type":"permission_request","data":{"type":"file_write","tool":"Write","details":{"path":"actions.md","contentLength":180,"projectId":"proj_b1f7854a650e","sourceId":"psrc_e52238da728f","sourceRole":"primary","sourceAccess":"read_write","relativePathWithinSource":"actions.md","workspaceScopeVersion":"e3ac52029ac04941340c88e97a3e87d10f6e6dc2620274f96363a979cbb899df","targetKind":"absent","grantEligible":false,"preview":{"type":"diff","after":"# 行动项清单（摘自：云桥项目试用评审纪要 2026-12-11）\n\n| 负责人 | 截止日期 | 事项 |\n| --- | --- | --- |\n| 周然 | 2026-12-14 | 补齐 6 条旧格式导入样例 |\n| 林青 | 2026-12-15 | 在测试环境核验回退指引 |\n| 方舟 | 2026-12-16 | 向试用团队发通知和反馈表 |\n","summary":"写入文件 actions.md (180 字符)"},"userRequest":{"text":"读取会议纪要.md，把行动项和负责人保存到 actions.md","truncated":false}},"boundary":{"id":"file.project_write","reason":"写入文件内容会修改目标路径。"},"sessionId":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","sourceMessageId":"9370cbdb-b2b7-44b9-b5f5-af9b729e6ab1","parentToolUseId":"call_136999001cdd4c71a79f1e7d","argsFingerprint":"e61a7fa3af4a4d4daff4e082f8ec13b8c1d8b0029d4d3e4e1a19bc3435df54ac","ledgerFaithful":true,"forceConfirm":true,"turnOrigin":[{"senderKind":"user","sessionId":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","runId":"run-9ba9a107-c2aa-4599-a6de-59a7fc9562b6","turnId":"fee35431-144c-4afb-9902-936c13c5d812"}],"decisionTrace":{"toolName":"Write","finalOutcome":"ask","steps":[{"layer":"permission_classifier","rule":"readonly_explore_mode","result":"ask","reason":{"code":"DECISION_CLASSIFIER","modelText":"只读探索模式：写入操作需要用户确认"},"durationMs":1,"timestamp":1798352534225}],"totalDurationMs":4},"id":"perm-ad7c4f37-83af-4256-bb3b-ad721fd12cb8","timestamp":1798352534230,"streamEpoch":"http:e5cf9e24-bbac-4aae-900e-bf8cbacfbf63","seq":104},"streamEpoch":"http:e5cf9e24-bbac-4aae-900e-bf8cbacfbf63","sessionId":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","seq":104}}
```

The approval: request id, session id, decision and raw response:

```text
{"at":"2026-12-27T06:22:21.820Z","url":"/api/agent/permission-response","request":["perm-ad7c4f37-83af-4256-bb3b-ad721fd12cb8","allow","session_b549f09e-ab4e-4085-9185-906f9b3f5004"],"status":200,"response":{"success":true,"data":{"requestId":"perm-ad7c4f37-83af-4256-bb3b-ad721fd12cb8","sessionId":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","source":"foreground-permission-island"}}}
```

Model decision event:

```text
"requestedProvider":"xiaomi", "requestedModel":"neohorse-1.5-flash-preview", "resolvedProvider":"xiaomi", "resolvedModel":"neohorse-1.5-flash-preview", "reason":"default-model" session_b549f09e-ab4e-4085-9185-906f9b3f5004
```

The file written after approval:

```text
-rw-r--r--  1 leo  staff  316 Dec 26 22:22 actions.md
-rw-r--r--  1 leo  staff  502 Dec 26 22:22 会议纪要.md
-rw-r--r--  1 leo  staff  659 Dec 26 22:22 项目周报.md
# 行动项清单（摘自：云桥项目试用评审纪要 2026-12-11）
| 负责人 | 截止日期 | 事项 |
| --- | --- | --- |
| 周然 | 2026-12-14 | 补齐 6 条旧格式导入样例 |
| 林青 | 2026-12-15 | 在测试环境核验回退指引 |
| 方舟 | 2026-12-16 | 向试用团队发通知和反馈表 |
```


English run, service and scenario output:

```text
started pid=15184 port=61512 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
{"sessionId":"session_1798352522661_14423386","title":"Cloud bridge project notes","workingDirectory":"~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/workspace"}
[+2.9s] ASSERT visible=true page title text="Teammates"
[+2.9s] before: waiting badges=0
[+5.7s] ASSERT visible=true expert A chat permission mode text="Read only"
[+5.9s] PROMPT A Read 会议纪要.md and save the action items with owners to actions.md
[+19.5s] permission_request frame captured
[+20.0s] card text "Write file\n\nAllow writing actions.md?\n\nFile\nactions.md\nDon't allow\nAllow"
[+20.2s] ASSERT visible=true expert A count right after leaving the unanswered card text="1 waiting for you"
[+22.2s] PROMPT B Read 项目周报.md and write a detailed one-page summary for my manager
[+25.7s] ASSERT visible=true expert A row count text="1 waiting for you"
[+25.7s] ASSERT visible=true expert A entry state text="Waiting for you"
[+25.7s] ASSERT visible=true expert B entry state text="Working"
[+25.8s] ASSERT visible=true expert B busy dot text="Working"
[+25.9s] SHOT a-expanded-en.png domStable=true text="Teammates\nNeo\nLead\nDocs & office\n1 waiting for you\nChiheng\nContract Review Advisor\nJiyan\n1 waiting for you\nMeeting Notes & Admin Assistant\nJiyan\nworkspace\nWaiting for you\nData analysis\nZhiwei\nData Analyst\nContent marketing\nQinghe\nContent Lead\nProduct management\nMuzhi\nSenior Product Manager\nMuzhi\nworkspace\nWorking\nResearch\nWanjuan\nLiterature Review Researcher\nSuzhen\nCompetitive & Market Intelligence Analyst\nAutomation\nMingjing\nProject Retrospective Advisor"
[+26.1s] ASSERT visible=true folded group count text="1 waiting for you"
[+26.1s] folded: aria-expanded=false expertA row present=0
[+26.3s] SHOT b-folded-en.png domStable=true text="Teammates\nNeo\nLead\nDocs & office\n1 waiting for you\nData analysis\nZhiwei\nData Analyst\nContent marketing\nQinghe\nContent Lead\nProduct management\nMuzhi\nSenior Product Manager\nMuzhi\nworkspace\nWorking\nResearch\nWanjuan\nLiterature Review Researcher\nSuzhen\nCompetitive & Market Intelligence Analyst\nAutomation\nMingjing\nProject Retrospective Advisor"
[+26.5s] listed entries unfolded [{"id":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","text":"Jiyan | workspace | Waiting for you"},{"id":"session_42c74698-4380-4b67-9836-0109d3182935","text":"Muzhi | workspace | Working"}]
[+27.7s] card before decision "Write file\n\nAllow writing actions.md?\n\nFile\nactions.md\nDon't allow\nAllow"
[+34.8s] after approval: waiting badges left=0
[+35.0s] ASSERT visible=true expert A row without a count text="Jiyan\nMeeting Notes & Admin Assistant"
[+35.3s] SHOT c-approved-en.png domStable=true text="Teammates\nNeo\nLead\nDocs & office\nChiheng\nContract Review Advisor\nJiyan\nMeeting Notes & Admin Assistant\nJiyan\nworkspace\nData analysis\nZhiwei\nData Analyst\nContent marketing\nQinghe\nContent Lead\nProduct management\nMuzhi\nSenior Product Manager\nMuzhi\nworkspace\nWorking\nResearch\nWanjuan\nLiterature Review Researcher\nSuzhen\nCompetitive & Market Intelligence Analyst\nAutomation\nMingjing\nProject Retrospective Advisor"
[+66.6s] permission_request frame captured
[+66.6s] permission_request frame captured
```

`sessions` rows for the listed experts while (a) was on screen:

```text
{"id": "session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6", "title": "Jiyan", "status": "running", "user_id": null, "expert": "记言", "side": null, "updated_at": 1798352542729}
{"id": "session_42c74698-4380-4b67-9836-0109d3182935", "title": "Muzhi", "status": "running", "user_id": null, "expert": "牧之", "side": null, "updated_at": 1798352546452}
```

Raw `permission_request` event from `/api/events` (`readonly_explore_mode` shows that the read-only branch asked):

```text
id: 235
data: {"channel":"agent:event","args":{"type":"permission_request","data":{"type":"file_write","tool":"Write","details":{"path":"actions.md","contentLength":186,"projectId":"proj_849f16941add","sourceId":"psrc_7bf9666a888b","sourceRole":"primary","sourceAccess":"read_write","relativePathWithinSource":"actions.md","workspaceScopeVersion":"6daee8d23129971399a1f70b101cfdb29a466d845fb0c095b7d5f01ad3049c50","targetKind":"absent","grantEligible":false,"preview":{"type":"diff","after":"# 行动项清单（来自：会议纪要.md｜云桥项目试用评审 2026-12-11）\n\n| 负责人 | 截止日期 | 事项 |\n| --- | --- | --- |\n| 周然 | 2026-12-14 | 补齐 6 条旧格式导入样例 |\n| 林青 | 2026-12-15 | 在测试环境核验回退指引 |\n| 方舟 | 2026-12-16 | 向试用团队发通知和反馈表 |\n","summary":"写入文件 actions.md (186 字符)"},"userRequest":{"text":"Read 会议纪要.md and save the action items with owners to actions.md","truncated":false}},"boundary":{"id":"file.project_write","reason":"写入文件内容会修改目标路径。"},"sessionId":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","sourceMessageId":"86552920-7bdb-4ed8-a6f4-256064059ad4","parentToolUseId":"call_4ff9a46f640c44c9a26872f6","argsFingerprint":"e219abc4f26abaa5b56ead76b9c8d67d97027831ba31c8fd64ced532288855c1","ledgerFaithful":true,"forceConfirm":true,"turnOrigin":[{"senderKind":"user","sessionId":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","runId":"run-df5647fd-992f-4bf0-bf50-e6b053ba8abc","turnId":"6535dfb8-2c9b-4839-9875-db10bae888a1"}],"decisionTrace":{"toolName":"Write","finalOutcome":"ask","steps":[{"layer":"permission_classifier","rule":"readonly_explore_mode","result":"ask","reason":{"code":"DECISION_CLASSIFIER","modelText":"只读探索模式：写入操作需要用户确认"},"durationMs":3,"timestamp":1798352542755}],"totalDurationMs":6},"id":"perm-3737c429-1fa5-4a3c-a460-8a03fb312f70","timestamp":1798352542761,"streamEpoch":"http:259a423e-c2b8-4805-8038-36e11c97b619","seq":192},"streamEpoch":"http:259a423e-c2b8-4805-8038-36e11c97b619","sessionId":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","seq":192}}
```

The approval: request id, session id, decision and raw response:

```text
{"at":"2026-12-27T06:22:31.140Z","url":"/api/agent/permission-response","request":["perm-3737c429-1fa5-4a3c-a460-8a03fb312f70","allow","session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6"],"status":200,"response":{"success":true,"data":{"requestId":"perm-3737c429-1fa5-4a3c-a460-8a03fb312f70","sessionId":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","source":"foreground-permission-island"}}}
```

Model decision event:

```text
"requestedProvider":"xiaomi", "requestedModel":"neohorse-1.5-flash-preview", "resolvedProvider":"xiaomi", "resolvedModel":"neohorse-1.5-flash-preview", "reason":"default-model" session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6
```

The file written after approval:

```text
-rw-r--r--  1 leo  staff  328 Dec 26 22:22 actions.md
-rw-r--r--  1 leo  staff  502 Dec 26 22:22 会议纪要.md
-rw-r--r--  1 leo  staff  659 Dec 26 22:22 项目周报.md
# 行动项清单（来自：会议纪要.md｜云桥项目试用评审 2026-12-11）
| 负责人 | 截止日期 | 事项 |
| --- | --- | --- |
| 周然 | 2026-12-14 | 补齐 6 条旧格式导入样例 |
| 林青 | 2026-12-15 | 在测试环境核验回退指引 |
| 方舟 | 2026-12-16 | 向试用团队发通知和反馈表 |
```

Full files: `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/` and `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/` (`events.sse`, `permission_request.sse`, `network.jsonl`, `scenario.log`, `realrun/server-1.log`, `realrun/db-1.json`). Driver script: `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/scripts/scenario.mjs`.


Servers were ended with the driver and the browser closed in `finally`; the process check afterwards printed `no own server/browser left`.


## 验收⑨

> 验收⑨ In those screenshots read every visible name and line; list raw commands, paths, tool names or English internal states under `UI naming defects:`.

All eight pictures were opened and read one by one, then compared with the saved DOM text. The line-by-line list and `UI naming defects:` are in `## Screenshot self-check`. Raw commands on the page: 0. Paths: 0. Tool names: 0. English internal states: 0.

## 验收⑩

> 验收⑩ Expected gain: the user knows who is waiting for them and what everyone is doing without opening a chat — proven by ⑧ with raw output and screenshots.

Shown by the real run. Reading only the Teammates page, the user sees "1 项等你处理" / "1 waiting for you" on the first expert and "正在工作" / "Working" on the second. The page output below matches the `sessions` rows and the `permission_request` event in `## 真实运行`:

```text
[+17.5s] listed entries unfolded [{"id":"session_b549f09e-ab4e-4085-9185-906f9b3f5004","text":"记言 | workspace | 等你处理"},{"id":"session_85b27cbe-5e99-437d-a066-2481fae72f06","text":"牧之 | workspace | 正在工作"}]
[+26.5s] listed entries unfolded [{"id":"session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6","text":"Jiyan | workspace | Waiting for you"},{"id":"session_42c74698-4380-4b67-9836-0109d3182935","text":"Muzhi | workspace | Working"}]
[+25.6s] after approval: waiting badges left=0
[+34.8s] after approval: waiting badges left=0
```


## 数据库原始行

From `realrun/db-1.json`, taken after the scenario. The rows still marked pending belong to the second expert. The brief allows approving only `actions.md`, so they were left alone. The second chat asked because it inherited read-only from the last choice (`New task inherits permission mode … from: 'lastUserChosen'` in `server-1.log`).

```text
sessions {'id': 'session_1798352522707_ed74751c', 'title': '云桥项目资料整理', 'status': 'idle', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/realrun/neo/workspace', 'updated_at': 1798352522707}
sessions {'id': 'session_1798352524532_daa3172f', 'title': '新对话', 'status': 'idle', 'working_directory': None, 'updated_at': 1798352524533}
sessions {'id': 'session_b549f09e-ab4e-4085-9185-906f9b3f5004', 'title': '记言', 'status': 'completed', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/realrun/neo/workspace', 'updated_at': 1798352544322}
sessions {'id': 'session_85b27cbe-5e99-437d-a066-2481fae72f06', 'title': '牧之', 'status': 'running', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/realrun/neo/workspace', 'updated_at': 1798352579559}
pending_approvals {'id': 'perm-ad7c4f37-83af-4256-bb3b-ad721fd12cb8', 'kind': 'tool_approval', 'coordinator_id': 'session_b549f09e-ab4e-4085-9185-906f9b3f5004', 'status': 'approved', 'submitted_at': 1798352534230, 'resolved_at': 1798352541816}
pending_approvals {'id': 'perm-7ec26e2f-48a1-45c2-9cba-57acb38e6d6c', 'kind': 'tool_approval', 'coordinator_id': 'session_85b27cbe-5e99-437d-a066-2481fae72f06', 'status': 'pending', 'submitted_at': 1798352579577}
permission_decisions {'session_id': 'session_b549f09e-ab4e-4085-9185-906f9b3f5004', 'tool_name': 'Write', 'summary': 'actions.md', 'final_outcome': 'allow', 'history_outcome': 'ask-approved', 'reason': 'user', 'wait_ms': 7588}
```

```text
sessions {'id': 'session_1798352522661_14423386', 'title': 'Cloud bridge project notes', 'status': 'idle', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/workspace', 'updated_at': 1798352522661}
sessions {'id': 'session_1798352524569_659e543e', 'title': '新对话', 'status': 'idle', 'working_directory': None, 'updated_at': 1798352524570}
sessions {'id': 'session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6', 'title': 'Jiyan', 'status': 'completed', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/workspace', 'updated_at': 1798352556019}
sessions {'id': 'session_42c74698-4380-4b67-9836-0109d3182935', 'title': 'Muzhi', 'status': 'running', 'working_directory': '~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/realrun/neo/workspace', 'updated_at': 1798352589861}
pending_approvals {'id': 'perm-3737c429-1fa5-4a3c-a460-8a03fb312f70', 'kind': 'tool_approval', 'coordinator_id': 'session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6', 'status': 'approved', 'submitted_at': 1798352542761, 'resolved_at': 1798352551044}
pending_approvals {'id': 'perm-4a850646-66af-4ae8-b955-cb064b5d54bb', 'kind': 'tool_approval', 'coordinator_id': 'session_42c74698-4380-4b67-9836-0109d3182935', 'status': 'pending', 'submitted_at': 1798352589875}
pending_approvals {'id': 'perm-5730bd13-6bc4-43fd-8040-b672e3e7fdfd', 'kind': 'tool_approval', 'coordinator_id': 'session_42c74698-4380-4b67-9836-0109d3182935', 'status': 'pending', 'submitted_at': 1798352589878}
permission_decisions {'session_id': 'session_58ce663d-84e2-4bc2-a5a0-bff6b92d33b6', 'tool_name': 'Write', 'summary': 'actions.md', 'final_outcome': 'allow', 'history_outcome': 'ask-approved', 'reason': 'user', 'wait_ms': 8287}
```


## Screenshot self-check

I opened all eight pictures. The names and lines below were read from the pictures and checked against the saved DOM text. Sidebar navigation (新任务 / New task and so on) is the same in every picture and was not changed by this ticket.

- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/a-expanded-zh.png`: 同事；搜索同事；Neo 主理人；文档办公「1 项等你处理」；数据分析；内容营销；产品管理；研究调研；持衡 合同审查顾问；记言 会议纪要与行政助理；知微 数据分析师；青禾 内容主理人；牧之 资深产品经理；万卷 文献综述研究员；溯真 竞品与市场情报分析师。记言行「1 项等你处理」，展开「记言 workspace 等你处理」；牧之行绿点，展开「牧之 workspace 正在工作」。侧栏同一会话写「等你确认」。English in the zh UI: only `workspace`, the test folder's own name, and the brand name Neo.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/b-folded-zh.png`: 文档办公 folded, still「1 项等你处理」; 持衡 and 记言 hidden; the other groups unchanged, plus 效率自动化 with 明镜 项目复盘顾问; 牧之「正在工作」. Same two English words.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/c-approved-zh.png`: no number on 文档办公 or 记言; expanded「记言 workspace」without a state;「牧之 workspace 正在工作」. The heading 效率自动化 is cut off by the lower edge because the list scrolls. Same two English words.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-zh/shots/d-finished-zh.png` (extra, not requested): 产品管理 and 牧之 each「1 项等你处理」, expanded「等你处理」. The number appeared while the page stayed open. Same two English words.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/a-expanded-en.png`: Teammates; Search teammates; Neo, Lead; Docs & office "1 waiting for you"; Data analysis; Content marketing; Product management; Research; Chiheng, Contract Review Advisor; Jiyan, Meeting Notes & Admin Assistant; Zhiwei, Data Analyst; Qinghe, Content Lead; Muzhi, Senior Product Manager; Wanjuan, Literature Review Researcher; Suzhen, Competitive & Market Intelligence Analyst. Jiyan row "1 waiting for you", expanded "Jiyan workspace Waiting for you"; Muzhi row green dot, expanded "Muzhi workspace Working". Sidebar for the same chat: "Needs your approval". Chinese in the en UI: 0.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/b-folded-en.png`: Docs & office folded, still "1 waiting for you"; Chiheng and Jiyan hidden; plus Automation with Mingjing, Project Retrospective Advisor; Muzhi "Working". Chinese: 0.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/c-approved-en.png`: no number on Docs & office or Jiyan; expanded "Jiyan workspace" without a state; "Muzhi workspace Working". The heading Automation is cut off by the lower edge because the list scrolls. Chinese: 0.
- `~/work/out/N-BOT-HOME-ROSTER-REST1-EXPAND/r4/try1-en/shots/d-finished-en.png` (extra): Product management and Muzhi each "1 waiting for you", expanded "Waiting for you". Two cards, one chat, counted once. Chinese: 0.

Internal or tool names, absolute paths, and raw markdown marks (`**`, `#`) visible in any picture: none.
State that does not apply to the pictures: the failed read. It cannot be reached in a healthy run without faking a response, so it is covered by test ⑥ only.

UI naming defects: none

## Observations outside this ticket

These are not wrong numbers, states, order or labels, so they were not changed here.

1. A main chat is titled with the expert's own name, so the expanded line reads "Muzhi · workspace · Working". It says who is working and in which workspace, but not on which task. Brief To do 3 asks for exactly title plus workspace name.
2. Rows move down by about 6 to 8 px when a number appears, because the badge is taller than the name line (Chiheng at y=248 without a number, y=254 with one).
3. The main chat title is stored in the language used when it was created, so a chat created in English keeps "Jiyan" after a switch to Chinese. This comes from the existing `goToExpertThread` title (read from the code, not run).

## Siblings

`git grep -ln "getSessionWaitingDetail\|listActionablePendingInputSessionIds\|hasSessionActionablePendingInput" -- src` lists every place that decides "waiting for you":

- `src/renderer/components/features/expert/rosterActivityModel.ts` and `src/host/app/sessionLifecycleAppService.ts`: this ticket, covered by the run above.
- `src/renderer/components/features/sidebar/useSidebarDerivedSessions.ts`: the sidebar. It uses the same `getSessionWaitingDetail`; in all eight pictures it agrees with the roster for the same chat. Nothing to fix.
- `src/host/app/initializeDurableRun.ts`: startup check per chat, uses `hasSessionActionablePendingInput` from the same file as the batch read. Nothing to fix.
- `src/renderer/utils/sessionNeedsInput.ts` and `src/host/app/sessionActionablePendingInput.ts`: the rule definitions themselves.

## Local checks in r4

```text
## scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
## scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
## scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
exit=0
## scripts/check-design-system.mjs
✓ 设计系统门通过
exit=0
```

- `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/host/ipc tests/unit/ipc tests/unit/services tests/renderer/components <required files>`: `focused 13 delegated to Swarm CI 1881`, `Test Files 13 passed (13)`, `Tests 315 passed (315)`.
- Before that, 8 focused files on the merged commit: 20 + 192 tests passed, 0 failed.
- `npm run typecheck`: not run on the mini; Swarm CI runs it on the final commit.
- Model-visible prompt text: unchanged by this branch.

## Acceptance self-check

- [x] 验收① Real-SQLite tests through the new host action: `## 验收①`, `expertRosterActivity.test.ts` 3 passed
- [x] 验收② Component tests through `RosterPage`: `## 验收②`, test ② passed
- [x] 验收③ The row number is real: `## 验收③`, test ③ passed and the en run counted two cards once
- [x] 验收④ A folded group still shows its waiting total: `## 验收④`, test ④ passed and picture (b) in both languages
- [x] 验收⑤ Counter-example for hidden text: `## 验收⑤`, both tests passed
- [x] 验收⑥ A failed read shows the retry sentence and no zero: `## 验收⑥`, test ⑥ passed
- [x] 验收⑦ Reverse mutation: `## 反向变异`, raw red and restored green
- [x] 验收⑧ Real run: `## 验收⑧` and `## 真实运行`, zh and en
- [x] 验收⑨ In those screenshots read every visible name and line: `## Screenshot self-check`
- [x] 验收⑩ Expected gain: `## 验收⑩`

## 任务书缺什么、我假设了什么

- The brief gives the two prompts only in English. For the zh run I sent 「读取会议纪要.md，把行动项和负责人保存到 actions.md」 and 「读取项目周报.md，写一份给我经理看的一页详细总结」.
- The brief does not name the two experts. I used 记言 (meeting notes) and 牧之 (product management), who sit in different groups, so folding the first group leaves the second expert visible.
- The brief does not say that a new chat inherits read-only from the last choice. The second expert therefore also stopped for approval once its draft was ready. I took the working pictures before that and left its cards unanswered.
- The rework note asks for `docs/evidence/…`, the Build environment for `~/work/evidence/…`. I wrote the same section to both.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（网页构建 + dogfood 模型真跑，zh 与 en 各一次；不含桌面安装包）
