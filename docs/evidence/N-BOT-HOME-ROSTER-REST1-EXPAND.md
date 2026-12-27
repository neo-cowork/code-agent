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
