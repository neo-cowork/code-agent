# Evidence — N-P3-1227-ROUTETRACECHIP-TSX-34F928-SYSTEMIC

- **Ticket:** `N-P3-1227-ROUTETRACECHIP-TSX-34F928-SYSTEMIC`
- **Branch:** `mq/p3-1227-routetracechip-tsx-34f928-systemic`
- **Acceptance baseline (`origin/main`):** `9a66782bc78d87d11ac6b15b50b92586a074fc88`
- **Lane note:** `src/renderer/components/features/chat/RouteTraceChip.tsx`, `src/renderer/i18n/routeTraceChip.ts`, and `src/host/model/modelDecision.ts` are outside the stable lane's home directories because this systemic fix covers the shared `RouteTraceChip` UI component and both of its host decision producers (`resolveMainChatModelDecision` in `src/host/agent/runtime/contextAssembly/inference.ts` and `resolveModelDecision` in `src/host/model/modelDecision.ts`). Regression scope: `routeTraceChip.test.tsx`, `customProviderLabel.test.tsx`, `inference.modelDecision.test.ts`, `modelDecision.test.ts`, `chatTraceEnglishCompleteness.test.tsx`, `fallbackChipDedup.render.test.tsx`, `computerUseContentDiagnostics.test.tsx`, `modelDecisionChipReloadParity.test.ts`, `turnQuality.test.ts`, `modelStrategySurfaceVisibility.test.ts`, `npm run typecheck`, `npx eslint`, ratchets, and Playwright E2E.
- **Owner decision (option A, released 12-29):** Outdated user-visible expectations from two closed tickets may be replaced by equally strict ones: unknown cause is neutral, proven unavailability still warns, built-in services show their registry name, the proven entries gain structured evidence, raw diagnostics and custom-name protection stay.

---

## Clause Evidence Summary

- `657428b9c0d86e50` [①] `runtime` — *"合并的反馈：FB-5544, FB-5803；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"*
  - **Entry points:** `RouteTraceChip` (`src/renderer/components/features/chat/RouteTraceChip.tsx:450-583`), `resolveMainChatModelDecision` (`src/host/agent/runtime/contextAssembly/inference.ts:211-295`), `resolveModelDecision` (`src/host/model/modelDecision.ts:454-601`).
  - **Before (`9a66782bc78d87d11ac6b15b50b92586a074fc88`, unmodified source):**
    - **FB-5544 (reproduced):** Legacy `reason: 'fallback-availability'` without `fallbackKind` rendered label `"可用性降级"` / `"Model unavailable"` with warning tone/icon (`AssertionError: expected 'Model unavailablegpt-4o -> deepseek-v4-flash' to contain 'Model switched'`).
    - **FB-5803 (reproduced):** Tooltip and first expanded line printed raw built-in provider ids `openai/gpt-4o`, `xiaomi/mimo-v2.5-pro`, `deepseek/deepseek-v4-flash` (`AssertionError: expected 'The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task.' to be 'The original model OpenAI/gpt-4o was unavailable, so Xiaomi MiMo/mimo-v2.5-pro took over this task.'`).
    - **Host entries (a) & (b) (reproduced):** Both omitted `fallbackKind: 'availability'` (`inference.modelDecision.test.ts:268`, `305` and `modelDecision.test.ts:665` failed).
  - **After (current branch HEAD):**
    - **FB-5544 (fixed at shared function `resolveChipPresentation` in `src/renderer/components/features/chat/RouteTraceChip.tsx:37-48`):** Label, tone (`getToneClass`), and icon (`AlertTriangle` vs `GitBranch`) share one decision; unproven `fallback-availability` renders `"模型切换"` / `"Model switched"` (`chipCopy.modelSwitchedLabel` in `src/renderer/i18n/routeTraceChip.ts:89,270,451`), `text-zinc-400`, and branch icon.
    - **FB-5803 (fixed at shared function `formatSummaryProvider` in `src/renderer/components/features/chat/RouteTraceChip.tsx:68-78`, consumed by `formatFallbackEndpointLabel` and `summaryRequested`/`summaryResolved`):** Uses `resolveProviderLabel(provider, providerNames[provider], language)` when `formatRouteProvider` returns the raw id, while Diagnostics fold rows continue using `formatRouteProvider` unchanged.
    - **Host entries (a) & (b) (fixed):** Added `fallbackKind: 'availability'` at `src/host/agent/runtime/contextAssembly/inference.ts:259` and `src/host/model/modelDecision.ts:551`.
  - **Status:** Passed in unit & component tests (167/167 targeted tests, 210/210 targeted + regression tests). Real-run dogfood replay on macOS mini is `NOT_RUN` in this Linux cloud sandbox (see Acceptance 6).

- `3b2eccd0084cda85` [②] `measure` — *"Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"*
  - **Comparable before/after readings (window: single pass on `RouteTraceChip.tsx` + `routeTraceChip.ts` + 2 host producers; denominator: 2 merged P3 feedback items FB-5544 & FB-5803):**
    - Before (`9a66782bc78d87d11ac6b15b50b92586a074fc88`): 2/2 P3 items failing (30/167 assertions red across the 4 targeted test files).
    - After (this branch): 0/2 P3 items failing in automated suites (167/167 targeted assertions green; 210/210 with regression suite green; 0 eslint issues; typecheck 0 errors).
  - **Unrun portion:** Real-run dogfood screenshots (`~/.ship/grab/realrun-dev-model` via `neo-realrun.mjs`) are `NOT_RUN` in this Linux cloud sandbox and remain pending downstream mini verification.

---

## 验收条件对照

### Passed

1. **Acceptance 1:** *"Merged feedback FB-5544 and FB-5803: compare each with the current state, state which no longer reproduces, and fix those that remain once, at the shared place. Give one line per item with status before the change (red test output on the unmodified code) and after it, and name the shared function changed."*
   - **FB-5544:** Still reproduced before change (`tests/renderer/components/routeTraceChip.test.tsx:66` — `AssertionError: expected 'Model unavailablegpt-4o -> deepseek-v4-flash' to contain 'Model switched'`); fixed once in shared `resolveChipPresentation` (`src/renderer/components/features/chat/RouteTraceChip.tsx:37-48`) + `modelSwitchedLabel` (`src/renderer/i18n/routeTraceChip.ts:89,270,451`) -> PASSED after change (32/32 in `routeTraceChip.test.tsx`).
   - **FB-5803:** Still reproduced before change (`tests/renderer/components/routeTraceChip.test.tsx:127` — `Received: "The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task."`); fixed once in shared `formatSummaryProvider` (`src/renderer/components/features/chat/RouteTraceChip.tsx:68-78`) -> PASSED after change (32/32 in `routeTraceChip.test.tsx`, 68/68 in `customProviderLabel.test.tsx`).

2. **Acceptance 3:** *"Chip tests in zh and en, rendering the real component: no kind and no capability -> "模型切换" / "Model switched", `text-zinc-400`, branch icon, no unavailable wording in label, title or first expanded line. `fallbackKind: 'availability'` -> the existing warning label, `text-badge-warning`, triangle. Reasoning, vision and other capability rows are unchanged. Also cover a legacy row with no parseable source."*
   - **Result:** PASSED (`tests/renderer/components/routeTraceChip.test.tsx`, 32/32 passed).
   - Verified in both `zh` and `en`: `legacy without kind` and `keeps a legacy fallback row with no parseable source neutral without unavailable wording` assert `"模型切换"` / `"Model switched"`, `text-zinc-400`, `.lucide-git-branch`, absence of `text-badge-warning` and alert-triangle, and no `不可用|可用性降级|unavailable` wording across label, `title`, and first expanded line; `availability` still warns; reasoning/vision/capability rows unchanged.

3. **Acceptance 4:** *"Name tests in zh and en, title and first expanded line equal: `openai` -> "OpenAI"; `xiaomi` -> "小米 MiMo" in zh and "Xiaomi MiMo" in en; a user-named built-in keeps the user's name; named and unnamed custom services are as before; an unknown provider id falls back to the id and is never empty; a model name with a slash is intact. One assertion shows the Diagnostics fold still prints `openai/gpt-4o`."*
   - **Result:** PASSED (`tests/renderer/components/routeTraceChip.test.tsx`, 32/32 passed; `tests/renderer/components/customProviderLabel.test.tsx`, 68/68 passed).
   - Verified `openai` -> `OpenAI`, `xiaomi` -> `小米 MiMo` (zh) / `Xiaomi MiMo` (en), user-named built-in `Corp OpenAI`, custom named `Team Relay`, unnamed `自定义模型服务` / `Custom provider`, unknown `mystery-vendor`, slash model `anthropic/claude-opus-4-8` & `vendor/model-x`, and Diagnostics fold still containing `openai/gpt-4o`.

4. **Acceptance 5:** *"Host tests through the production entries `resolveMainChatModelDecision` (missing key) and `resolveModelDecision` (all three cases in `automatic vision route availability`) assert `fallbackKind: 'availability'` with the same `reason` and `fallbackFrom` as before. `tests/unit/agent/turnQuality.test.ts` passes unmodified."*
   - **Result:** PASSED (`tests/unit/agent/inference.modelDecision.test.ts` 23/23 passed; `tests/unit/model/modelDecision.test.ts` 44/44 passed; `tests/unit/agent/turnQuality.test.ts` 14/14 passed unmodified).

5. **Acceptance 7:** *"Reverse mutation: back up the three changed source files that carry logic (chip and both host files), revert each change in turn, run its named tests and paste the raw red lines under `## 反向变异`. Restore from the backup copy, not `git checkout -- <file>`, and paste the green run."*
   - **Result:** PASSED (see `## 反向变异` below).

6. **Acceptance 8:** *"List every edited pre-existing assertion as old value -> new value with the owner decision as reason, and confirm that none was deleted, skipped or loosened."*
   - **Result:** PASSED. Every edited pre-existing assertion keeps exact-equality semantics; none was deleted, skipped, or loosened. Reason for all edits: **Owner decision (option A, released 12-29)**.
     1. `tests/renderer/components/routeTraceChip.test.tsx:30` (`legacy without kind`): expected label `labels[2]` (`'可用性降级'` / `'Model unavailable'`, warning tone + triangle icon) -> `labels[3]` (`'模型切换'` / `'Model switched'`, neutral `text-zinc-400` + branch icon, plus negative match against unavailable wording in label/title/first expanded line).
     2. `tests/renderer/components/customProviderLabel.test.tsx:405-445` (`provider identity ownership in route diagnostics`): chip `title` `'openai/gpt-4o'` -> `'OpenAI/gpt-4o'`, `'Beta Relay/gpt-4o -> openai/gpt-4o'` -> `'Beta Relay/gpt-4o -> OpenAI/gpt-4o'`, `'openai/gpt-4o -> Beta Relay/gpt-4o'` -> `'OpenAI/gpt-4o -> Beta Relay/gpt-4o'`. Diagnostics fold row assertions (`['openai/gpt-4o', 'openai/gpt-4o']`, etc.) are unchanged.
     3. `tests/renderer/components/customProviderLabel.test.tsx:621-622` (`names the %s availability fallback sentence`): `deepseek/deepseek-v4-flash` -> `DeepSeek/deepseek-v4-flash` (zh & en exact strings).
     4. `tests/renderer/components/customProviderLabel.test.tsx:649-650` (`names the %s capability fallback sentence`): `deepseek/deepseek-v4-flash` -> `DeepSeek/deepseek-v4-flash` (zh & en exact strings).
     5. `tests/renderer/components/customProviderLabel.test.tsx:702-703` (`names a built-in service in the %s fallback sentence without Chinese host prose`): `xiaomi/neohorse-1.5-flash-preview` -> `小米 MiMo/neohorse-1.5-flash-preview` (zh) / `Xiaomi MiMo/neohorse-1.5-flash-preview` (en), and `deepseek/deepseek-v4-flash` -> `DeepSeek/deepseek-v4-flash`.
     6. `tests/renderer/components/customProviderLabel.test.tsx:763-764` (`still names a %s vision fallback saved before fallbackKind existed`): `deepseek/deepseek-v4-flash` -> `DeepSeek/deepseek-v4-flash` (zh & en exact strings).
     7. `tests/unit/agent/inference.modelDecision.test.ts:272`: added `fallbackKind: 'availability'` to existing `toMatchObject` assertion (strictly tighter).
     8. `tests/unit/model/modelDecision.test.ts:667`: added `fallbackKind: 'availability'` to existing `toMatchObject` assertion across all 3 `it.each` cases (strictly tighter).

### Required Local Checks (Public Cloud Sandbox)

- `npm run typecheck` (`node node_modules/typescript7/bin/tsc --noEmit`): **PASSED** (exit 0)
- `npx eslint <8 changed files>`: **PASSED** (exit 0, 0 warnings/errors)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, sync bridge `current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASSED** (`扫描 1797 个文件`, `pressure-word=0`, `ellipsis=0`, `jargon 0/4`)
- `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
- `npx vitest run --maxWorkers=2 <10 targeted + regression test files>`: **PASSED** (`Test Files 10 passed (10)`, `Tests 210 passed (210)`)
- File line counts (`max-lines=1000`): `RouteTraceChip.tsx` 583, `routeTraceChip.ts` 452, `inference.ts` 971, `modelDecision.ts` 618, `routeTraceChip.test.tsx` 598, `customProviderLabel.test.tsx` 904, `inference.modelDecision.test.ts` 774, `modelDecision.test.ts` 673 (all < 1000).
- `npm run verify:browser-runtime`: **PASSED** (`Browser runtime looks ready`, Chromium 1223 installed).
- `npm run test:swarm:e2e`:
  - **Passed (32/34):** `chat-long-session-entry-wheel.spec.ts` (5/5), `design-canvas-conversational.e2e.spec.ts` (2/2), `geometry-guard.spec.ts` (2/2), `meeting-sync.spec.ts` (2/2), `notification-triage.spec.ts` (4/4), `permission-allowlist.spec.ts` (4/4), `runtime-error-guard.spec.ts` (2/2), `schedule-confirm-footer.spec.ts` (2/2), `swarm-chain.spec.ts` (5/5), `thinking-collapse.spec.ts` (1/1), `workbench-overview-preview-first.spec.ts` (3/3).
  - **Failed (2/34, unrelated pixel-snapshot diff):** `tests/e2e/visual-shotbase.spec.ts` (`危险命令审批卡 · light` and `危险命令审批卡 · dark`, `4154 pixels (ratio 0.01)` font rendering diff against CI snapshot `dangerous-command-approval-*-chromium-linux.png`; does not render `RouteTraceChip`).

### Unrun (Cloud Sandbox / Mini-Only)

- **Acceptance 2 (real-run portion) & Acceptance 6 (real run and replay in zh/en):** `NOT_RUN` — requires macOS mini tooling (`~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/work/fleet-console/mini/fixtures/realrun/会议纪要.md`, `~/.ship/grab/realrun-dev-model`) which are absent in this Linux cloud sandbox. Pending downstream mini verification.
- **`python3 -I ~/work/fleet-console/mini/bin/mq-focus.py ...`:** `NOT_RUN` — mini-only script not present in cloud container; replaced by direct `npx vitest run` on all 4 targeted files and 6 regression files.
- **`npm run gates:fast`:** `NOT_RUN gates:fast / private-inputs / mini` — private input probe result:
  - Command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log('PRIVATE_INPUTS=' + (resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING'))"`
  - Output: `PRIVATE_INPUTS=MISSING`

---

## 反向变异

All 3 logic files were backed up to the conversation scratch directory (`RouteTraceChip.tsx`, `inference.ts`, `modelDecision.ts`), each reverted in turn via `git show origin/main:<file> > <file>`, verified red with its named tests, and restored from its backup copy via `cp "$BACKUP_DIR/<file>" <file>` (never `git checkout -- <file>`).

### 1. Revert `src/renderer/components/features/chat/RouteTraceChip.tsx`
Command: `npx vitest run tests/renderer/components/routeTraceChip.test.tsx tests/renderer/components/customProviderLabel.test.tsx`
```text
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip zh > legacy without kind (fallback-availability, undefined, undefined) → 模型切换 checks text-badge-warning and icon
AssertionError: expected '可用性降级source -> target' to contain '模型切换'
Expected: "模型切换"
Received: "可用性降级source -> target"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip zh > keeps a legacy fallback row with no parseable source neutral without unavailable wording
AssertionError: expected '可用性降级gpt-4o -> deepseek-v4-flash' to contain '模型切换'
Expected: "模型切换"
Received: "可用性降级gpt-4o -> deepseek-v4-flash"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip zh > names built-in, user-named, custom, and unknown providers in summary while keeping raw ids in Diagnostics
AssertionError: expected '原模型 openai/gpt-4o 不可用，切到 xiaomi/mimo-…' to be '原模型 OpenAI/gpt-4o 不可用，切到 小米 MiMo/mimo…' // Object.is equality
Expected: "原模型 OpenAI/gpt-4o 不可用，切到 小米 MiMo/mimo-v2.5-pro 完成当前任务。"
Received: "原模型 openai/gpt-4o 不可用，切到 xiaomi/mimo-v2.5-pro 完成当前任务。"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip en > legacy without kind (fallback-availability, undefined, undefined) → Model switched checks text-badge-warning and icon
AssertionError: expected 'Model unavailablesource -> target' to contain 'Model switched'
Expected: "Model switched"
Received: "Model unavailablesource -> target"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip en > keeps a legacy fallback row with no parseable source neutral without unavailable wording
AssertionError: expected 'Model unavailablegpt-4o -> deepseek-v…' to contain 'Model switched'
Expected: "Model switched"
Received: "Model unavailablegpt-4o -> deepseek-v4-flash"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip en > names built-in, user-named, custom, and unknown providers in summary while keeping raw ids in Diagnostics
AssertionError: expected 'The original model openai/gpt-4o was …' to be 'The original model OpenAI/gpt-4o was …' // Object.is equality
Expected: "The original model OpenAI/gpt-4o was unavailable, so Xiaomi MiMo/mimo-v2.5-pro took over this task."
Received: "The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task."
 Test Files  2 failed (2)
      Tests  25 failed | 75 passed (100)
```
Restored `src/renderer/components/features/chat/RouteTraceChip.tsx` from backup copy.

### 2. Revert `src/host/agent/runtime/contextAssembly/inference.ts`
Command: `npx vitest run tests/unit/agent/inference.modelDecision.test.ts`
```text
 FAIL  tests/unit/agent/inference.modelDecision.test.ts > resolveMainChatModelDecision — model_decision 事件发射（ADR-019 批 3） > adaptive + 简单任务但免费模型 key 缺失 → 决策标记可用性降级并返回 null
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { resolvedProvider: 'moonshot', …(4) }
 FAIL  tests/unit/agent/inference.modelDecision.test.ts > resolveMainChatModelDecision — model_decision 事件发射（ADR-019 批 3） > adaptive + 任务策略目标 provider 缺 key → 发射带 fallbackKind: availability 的回退决策
AssertionError: expected { requestedProvider: 'xiaomi', …(18) } to match object { resolvedProvider: 'xiaomi', …(4) }
 Test Files  1 failed (1)
      Tests  2 failed | 21 passed (23)
```
Restored `src/host/agent/runtime/contextAssembly/inference.ts` from backup copy.

### 3. Revert `src/host/model/modelDecision.ts`
Command: `npx vitest run tests/unit/model/modelDecision.test.ts`
```text
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":false,"apiKeyConfigured":true})
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":true,"apiKeyConfigured":false})
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":true,"apiKeyConfigured":true,"models":{"mimo-v2.6-flash":{"enabled":false}}})
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { …(3) }
 Test Files  1 failed (1)
      Tests  3 failed | 41 passed (44)
```
Restored `src/host/model/modelDecision.ts` from backup copy.

### 4. Restored Green Run
Command: `npx vitest run tests/renderer/components/routeTraceChip.test.tsx tests/renderer/components/customProviderLabel.test.tsx tests/unit/agent/inference.modelDecision.test.ts tests/unit/model/modelDecision.test.ts`
```text
 ✓ tests/renderer/components/routeTraceChip.test.tsx (32 tests) 407ms
 ✓ tests/renderer/components/customProviderLabel.test.tsx (68 tests) 792ms
 ✓ tests/unit/model/modelDecision.test.ts (44 tests) 40ms
 ✓ tests/unit/agent/inference.modelDecision.test.ts (23 tests) 69ms

 Test Files  4 passed (4)
      Tests  167 passed (167)
```

---

## Acceptance self-check

- [x] Acceptance 1: FB-5544 and FB-5803 both confirmed against `origin/main` with red baseline output, fixed once at shared helpers (`resolveChipPresentation`, `formatSummaryProvider`), and verified green.
- [ ] Acceptance 2 (real-run screenshots): automated before/after readings verified; real-run dogfood verification with `~/.ship/grab/realrun-dev-model` pending mini.
- [x] Acceptance 3: zh/en chip tests cover unproven `fallback-availability` (`模型切换` / `Model switched`, `text-zinc-400`, branch icon, no unavailable wording), proven `fallbackKind: 'availability'`, capability/vision rows unchanged, and legacy row without parseable source.
- [x] Acceptance 4: zh/en name tests cover `openai` -> `OpenAI`, `xiaomi` -> `小米 MiMo` / `Xiaomi MiMo`, user-named built-in, custom named/unnamed, unknown provider id fallback, slash model name intact, and Diagnostics fold retaining `openai/gpt-4o`.
- [x] Acceptance 5: `resolveMainChatModelDecision` (missing key) and `resolveModelDecision` (all 3 vision availability cases) assert `fallbackKind: 'availability'`; `tests/unit/agent/turnQuality.test.ts` passes unmodified (14/14).
- [ ] Acceptance 6 (real run & replay in zh/en): `NOT_RUN` in cloud sandbox (requires mini `neo-realrun.mjs` and dogfood model); pending downstream mini verification.
- [x] Acceptance 7: Reverse mutation performed for all 3 logic files with backup/restore via backup copies, raw red and restored green lines recorded above.
- [x] Acceptance 8: All 8 edited pre-existing assertions listed as `old -> new` with Owner decision (option A, released 12-29); none deleted, skipped, or loosened.
- [ ] `gates:fast`: `NOT_RUN gates:fast / private-inputs / mini` (`PRIVATE_INPUTS=MISSING`).

---

## 任务书缺什么、我假设了什么

1. **云端沙箱缺少 mini 实机环境与私有输入：** 任务书的 `Real runs`（`~/work/fleet-console/mini/bin/neo-realrun.mjs`、`~/.ship/grab/realrun-dev-model`、`~/work/fleet-console/mini/fixtures/realrun/会议纪要.md`）以及 `mq-focus.py` 和 `gates:fast` 所需的私有输入（`resolveAnswerSideRoot` 返回 `MISSING`）在 Linux 云端容器中不存在。按云端施工环境规则，未伪造输入或实机截图，已诚实记录 `NOT_RUN` 并提交 Draft PR 交由下游 mini 补齐实机与快门验收。
2. **`node-pty` 原生模块编译：** 云端 Linux x64 容器中 `node-pty` 仅带 macOS/Windows prebuild，`webServer` 启动时报缺 `pty.node`；在运行 Playwright E2E 前执行了 `npm rebuild node-pty`（仅影响 `node_modules`，无仓库改动）。
3. **`visual-shotbase.spec.ts` 字体像素差异：** `test:swarm:e2e` 中 32/34 用例通过，仅 `visual-shotbase.spec.ts` 的 2 个危险命令审批卡像素快照在容器字体渲染下存在 `0.01`（4154 px）偏差，且该用例不涉及 `RouteTraceChip`；按范围纪律未改动无关快照基线。
4. **未改动 `renderHumanPipe.ts`、共享 `resolveModelDecisionReason`、共享 `resolveProviderIdLabel` 及范围外表面：** 严格遵守任务书禁改范围，新增中性标签键 `modelSwitchedLabel` 放在 `src/renderer/i18n/routeTraceChip.ts`，Diagnostics 折叠区保持字节级一致。
