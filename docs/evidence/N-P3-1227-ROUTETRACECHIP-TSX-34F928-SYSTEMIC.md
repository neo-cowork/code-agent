# Evidence — N-P3-1227-ROUTETRACECHIP-TSX-34F928-SYSTEMIC

- **Ticket:** `N-P3-1227-ROUTETRACECHIP-TSX-34F928-SYSTEMIC`
- **Branch:** `mq/p3-1227-routetracechip-tsx-34f928-systemic`
- **Acceptance baseline (`origin/main`):** `3553dabeb8e817b647f7c55868e6fd11c51a5b18` (merged cleanly into branch; original r0 baseline was `9a66782bc78d87d11ac6b15b50b92586a074fc88`)
- **Rework receipt:** `receipt=ed786fec-7f1e-404d-ae3e-dec031158e2f` (unregistered changed paths: `src/host/agent/runtime/contextAssembly/inference.ts`, `src/host/model/modelDecision.ts`)
- **Lane note:** `src/renderer/components/features/chat/RouteTraceChip.tsx`, `src/renderer/i18n/routeTraceChip.ts`, and `src/host/model/modelDecision.ts` are outside the stable lane's home directories because this systemic fix covers the shared `RouteTraceChip` UI component and both of its host decision producers (`resolveMainChatModelDecision` in `src/host/agent/runtime/contextAssembly/inference.ts` and `resolveModelDecision` in `src/host/model/modelDecision.ts`). Regression scope: `routeTraceChip.test.tsx`, `customProviderLabel.test.tsx`, `inference.modelDecision.test.ts`, `modelDecision.test.ts`, `fallbackAvailabilityEvidence.test.ts`, `chatTraceEnglishCompleteness.test.tsx`, `fallbackChipDedup.render.test.tsx`, `computerUseContentDiagnostics.test.tsx`, `modelDecisionChipReloadParity.test.ts`, `turnQuality.test.ts`, `modelStrategySurfaceVisibility.test.ts`, `npm run typecheck`, `tsc-tests-ratchet`, `npx eslint`, ratchets, `check:snapshot-replay-sync`, `acceptance:snapshot-replay`, and Playwright E2E.
- **Owner decision (option A, released 12-29):** Outdated user-visible expectations from two closed tickets may be replaced by equally strict ones: unknown cause is neutral, proven unavailability still warns, built-in services show their registry name, the proven entries gain structured evidence, raw diagnostics and custom-name protection stay.
- **Prompt gate receipt check:** No model-visible prompt content changed; `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (no `docs/prompt-changes/...` note required; receipt untouched).

---

## Clause Evidence Summary

- `657428b9c0d86e50` [①] `runtime` — *"合并的反馈：FB-5544, FB-5803；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"*
  - **Entry points:** `RouteTraceChip` (`src/renderer/components/features/chat/RouteTraceChip.tsx:461-583`), `resolveMainChatModelDecision` (`src/host/agent/runtime/contextAssembly/inference.ts:211-295`), `resolveModelDecision` (`src/host/model/modelDecision.ts:454-601`).
  - **Before (`origin/main` `3553dabeb8e817b647f7c55868e6fd11c51a5b18`, unmodified source):**
    - **FB-5544 (reproduced):** Legacy `reason: 'fallback-availability'` without `fallbackKind` rendered label `"可用性降级"` / `"Model unavailable"` with warning tone/icon (`AssertionError: expected 'Model unavailablegpt-4o -> deepseek-v4-flash' to contain 'Model switched'`).
    - **FB-5803 (reproduced):** Tooltip and first expanded line printed raw built-in provider ids `openai/gpt-4o`, `xiaomi/mimo-v2.5-pro`, `deepseek/deepseek-v4-flash` (`AssertionError: expected 'The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task.' to be 'The original model OpenAI/gpt-4o was unavailable, so Xiaomi MiMo/mimo-v2.5-pro took over this task.'`).
    - **Host entries (a) & (b) (reproduced):** Both omitted `fallbackKind: 'availability'` (`fallbackAvailabilityEvidence.test.ts:205,229,285,330`, `inference.modelDecision.test.ts:268,305`, and `modelDecision.test.ts:665` failed).
  - **After (current branch HEAD):**
    - **FB-5544 (fixed at shared function `resolveChipPresentation` in `src/renderer/components/features/chat/RouteTraceChip.tsx:37-48`):** Label, tone (`getToneClass`, lines `50-57`), and icon (`AlertTriangle` vs `GitBranch`, lines `523-525`) share one decision; unproven `fallback-availability` renders `"模型切换"` / `"Model switched"` (`chipCopy.modelSwitchedLabel` in `src/renderer/i18n/routeTraceChip.ts:89,270,451`), `text-zinc-400`, and branch icon.
    - **FB-5803 (fixed at shared function `formatSummaryProvider` in `src/renderer/components/features/chat/RouteTraceChip.tsx:72-82`, consumed by `formatFallbackEndpointLabel` at line `109` and `summaryRequested`/`summaryResolved` at lines `478-479`):** Uses `resolveProviderLabel(provider, providerNames[provider], language)` when `formatRouteProvider` returns the raw id, while Diagnostics fold rows (`requested`, `resolved`, `formatProviderHealth`) continue using `formatRouteProvider` unchanged.
    - **Host entries (a) & (b) (fixed):** Added `fallbackKind: 'availability'` at `src/host/agent/runtime/contextAssembly/inference.ts:259` and `src/host/model/modelDecision.ts:551`.
  - **Status:** Passed in unit & component tests (175/175 across 5 targeted files; 218/218 across 11 targeted + regression files). Real-run dogfood replay on macOS mini is `NOT_RUN` in this Linux cloud sandbox (see Acceptance 6).

- `3b2eccd0084cda85` [②] `measure` — *"Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"*
  - **Comparable before/after readings (window: single pass on `RouteTraceChip.tsx` + `routeTraceChip.ts` + 2 host producers; denominator: 2 merged P3 feedback items FB-5544 & FB-5803):**
    - Before (`origin/main` `3553dabeb8e817b647f7c55868e6fd11c51a5b18`): 2/2 P3 items failing (36/175 assertions red across the 5 targeted test files under reverse mutation: 25 in chip tests + 4 on `inference.ts` + 7 on `modelDecision.ts`).
    - After (this branch): 0/2 P3 items failing in automated suites (175/175 targeted assertions green; 218/218 with regression suite green; 0 eslint issues; typecheck 0 errors; `tsc-tests-ratchet` 0 errors).
  - **Unrun portion:** Real-run dogfood screenshots (`[MINI PENDING] authorized model configuration` via `[MINI PENDING] local verification`) are `NOT_RUN` in this Linux cloud sandbox and remain pending downstream mini verification.

---

## Rework r1 — Hermetic Vitest Coverage for Unregistered Host Paths (`receipt=ed786fec-7f1e-404d-ae3e-dec031158e2f`)

### Gap Addressed

The collector could not automatically register two changed host paths not covered by static rules in `scripts/lib/gates-fast-policy.json`:
1. `src/host/agent/runtime/contextAssembly/inference.ts`
2. `src/host/model/modelDecision.ts`

### Focused Hermetic Vitest File Added

Added `tests/unit/model/fallbackAvailabilityEvidence.test.ts` (338 lines; both listed source modules imported unmocked and executed hermetically with only external/leaf infrastructure mocked):

| Listed Path | Exercised Coverage in `tests/unit/model/fallbackAvailabilityEvidence.test.ts` |
|---|---|
| `src/host/agent/runtime/contextAssembly/inference.ts` | `resolveMainChatModelDecision` missing API key on manual `fast` profile (`openai/gpt-4o` -> `fallbackKind: 'availability'`, `reason: 'fallback-availability'`, `fallbackFrom: 'openai/gpt-4o'`, `currentModelDecision` updated); missing API key on `simple-task-free` (`zhipu/${DEFAULT_MODELS.quick}` -> `fallbackKind: 'availability'`); positive control with configured key (`strategy-fast`, `fallbackKind: undefined`). |
| `src/host/model/modelDecision.ts` | `resolveModelDecision` automatic vision route unavailable across all 3 causes (provider disabled, missing API key, vision model disabled -> keeps `requestedConfig`, emits `fallbackKind: 'availability'`, `fallbackFrom: 'xiaomi/' + DEFAULT_MODELS.vision`); positive control when available (`strategy-vision`, `fallbackKind: undefined`); cross-path propagation through unmocked `resolveMainChatModelDecision` -> unmocked `resolveModelDecision`. |

### `gates:fast` Selector Contract Verification & `--regressions` Mapping

Checked with `selectTests` and `validateFiles` from `scripts/lib/gates-fast-contract.mjs` against `scripts/lib/gates-fast-policy.json` and the current branch diff vs `origin/main` (`3553dabeb8e817b647f7c55868e6fd11c51a5b18`):

```json
[
  {
    "paths": [
      "src/host/agent/runtime/contextAssembly/inference.ts",
      "src/host/model/modelDecision.ts"
    ],
    "files": [
      "tests/unit/model/fallbackAvailabilityEvidence.test.ts"
    ],
    "reason": "Hermetic unit coverage for fallbackKind: availability emission in resolveMainChatModelDecision and resolveModelDecision."
  }
]
```

Raw selector output (negative control without `--regressions` vs positive control with `--regressions`):
```text
NEG_CONTROL: FAIL: unregistered PR paths need --regressions <json> with semantic reason: src/host/agent/runtime/contextAssembly/inference.ts, src/host/model/modelDecision.ts
POS_CONTROL: {"files":["tests/renderer/components/customProviderLabel.test.tsx","tests/renderer/components/routeTraceChip.test.tsx","tests/renderer/stores/swarmStore.test.ts","tests/scripts/perfJourneyColdStart.test.ts","tests/unit/agent/inference.modelDecision.test.ts","tests/unit/agentEventSchemas.test.ts","tests/unit/model/fallbackAvailabilityEvidence.test.ts","tests/unit/model/modelDecision.test.ts","tests/unit/security/commandSafety.relativeDelete.test.ts","tests/unit/security/rendererTokenBoundary.test.ts"],"matchedRules":["perf-journey-cold-start","renderer-token-boundary"],"packages":[],"testsTypecheck":true}
```

### Snapshot-Replay Sync Gate Fix

Because `src/host/agent/runtime/contextAssembly/inference.ts` is on the CI `check:snapshot-replay-sync` sensitive prefix (`.github/workflows/swarm-ci.yml:318`), verified:
- `npm run acceptance:snapshot-replay`: `snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮`.
- `npm run acceptance:snapshot-replay:record`: `snapshot replay corpus recorded: 8 条会话 17 轮` (after `npm rebuild node-pty`); diff across 42 files contained only recording date/platform/timezone/keyless-decide hash churn, zero semantic drift. Restored committed corpus files and appended the confirmation note to `packages/internal/evaluation-center/snapshots/request-replay/README.md`.
- `npm run check:snapshot-replay-sync`: PASSED.

---

## 验收条件对照

### Passed

1. **Acceptance 1:** *"Merged feedback FB-5544 and FB-5803: compare each with the current state, state which no longer reproduces, and fix those that remain once, at the shared place. Give one line per item with status before the change (red test output on the unmodified code) and after it, and name the shared function changed."*
   - **FB-5544:** Still reproduced before change (`tests/renderer/components/routeTraceChip.test.tsx:66` — `AssertionError: expected 'Model unavailablegpt-4o -> deepseek-v4-flash' to contain 'Model switched'`); fixed once in shared `resolveChipPresentation` (`src/renderer/components/features/chat/RouteTraceChip.tsx:37-48`) + `modelSwitchedLabel` (`src/renderer/i18n/routeTraceChip.ts:89,270,451`) -> PASSED after change (32/32 in `routeTraceChip.test.tsx`).
   - **FB-5803:** Still reproduced before change (`tests/renderer/components/routeTraceChip.test.tsx:127` — `Received: "The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task."`); fixed once in shared `formatSummaryProvider` (`src/renderer/components/features/chat/RouteTraceChip.tsx:72-82`) -> PASSED after change (32/32 in `routeTraceChip.test.tsx`, 68/68 in `customProviderLabel.test.tsx`).

2. **Acceptance 3:** *"Chip tests in zh and en, rendering the real component: no kind and no capability -> "模型切换" / "Model switched", `text-zinc-400`, branch icon, no unavailable wording in label, title or first expanded line. `fallbackKind: 'availability'` -> the existing warning label, `text-badge-warning`, triangle. Reasoning, vision and other capability rows are unchanged. Also cover a legacy row with no parseable source."*
   - **Result:** PASSED (`tests/renderer/components/routeTraceChip.test.tsx`, 32/32 passed).
   - Verified in both `zh` and `en`: `legacy without kind` and `keeps a legacy fallback row with no parseable source neutral without unavailable wording` assert `"模型切换"` / `"Model switched"`, `text-zinc-400`, `.lucide-git-branch`, absence of `text-badge-warning` and alert-triangle, and no `不可用|可用性降级|unavailable` wording across label, `title`, and first expanded line; `availability` still warns; reasoning/vision/capability rows unchanged.

3. **Acceptance 4:** *"Name tests in zh and en, title and first expanded line equal: `openai` -> "OpenAI"; `xiaomi` -> "小米 MiMo" in zh and "Xiaomi MiMo" in en; a user-named built-in keeps the user's name; named and unnamed custom services are as before; an unknown provider id falls back to the id and is never empty; a model name with a slash is intact. One assertion shows the Diagnostics fold still prints `openai/gpt-4o`."*
   - **Result:** PASSED (`tests/renderer/components/routeTraceChip.test.tsx`, 32/32 passed; `tests/renderer/components/customProviderLabel.test.tsx`, 68/68 passed).
   - Verified `openai` -> `OpenAI`, `xiaomi` -> `小米 MiMo` (zh) / `Xiaomi MiMo` (en), user-named built-in `Corp OpenAI`, custom named `Team Relay`, unnamed `自定义模型服务` / `Custom provider`, unknown `mystery-vendor`, slash model `anthropic/claude-opus-4-8` & `vendor/model-x`, and Diagnostics fold still containing `openai/gpt-4o`.

4. **Acceptance 5:** *"Host tests through the production entries `resolveMainChatModelDecision` (missing key) and `resolveModelDecision` (all three cases in `automatic vision route availability`) assert `fallbackKind: 'availability'` with the same `reason` and `fallbackFrom` as before. `tests/unit/agent/turnQuality.test.ts` passes unmodified."*
   - **Result:** PASSED (`tests/unit/agent/inference.modelDecision.test.ts` 23/23 passed; `tests/unit/model/modelDecision.test.ts` 44/44 passed; `tests/unit/model/fallbackAvailabilityEvidence.test.ts` 8/8 passed; `tests/unit/agent/turnQuality.test.ts` 14/14 passed unmodified).

5. **Acceptance 7 (plus Rework r1 reverse mutation):** *"Reverse mutation: back up the three changed source files that carry logic (chip and both host files), revert each change in turn, run its named tests and paste the raw red lines under `## 反向变异`. Restore from the backup copy, not `git checkout -- <file>`, and paste the green run."*
   - **Result:** PASSED (see `## 反向变异` below — all 3 logic files turned both the original targeted tests and the new `tests/unit/model/fallbackAvailabilityEvidence.test.ts` red, restored from backup copy, and re-ran green 175/175).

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

- `npm run typecheck` (`node node_modules/typescript7/bin/tsc --noEmit`): **PASSED** (exit 0, 0 errors)
- `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`tests+scripts TypeScript errors current=0 baseline=0 delta=0`)
- `npx eslint <9 changed TS/TSX files>`: **PASSED** (exit 0, 0 warnings/errors)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=130 baseline=146`, sync bridge `current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASSED** (`扫描 1798 个文件`, `pressure-word=0`, `ellipsis=0`, `jargon 0/4`)
- `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
- `npm run check:snapshot-replay-sync`: **PASSED**
- `npm run acceptance:snapshot-replay`: **PASSED** (`8 条会话 17 轮逐字节一致，无 degraded 轮`)
- `npx vitest run --maxWorkers=2 <11 targeted + regression test files>`: **PASSED** (`Test Files 11 passed (11)`, `Tests 218 passed (218)`)
- File line counts (`max-lines=1000`): `RouteTraceChip.tsx` 583, `routeTraceChip.ts` 452, `inference.ts` 971, `modelDecision.ts` 618, `routeTraceChip.test.tsx` 598, `customProviderLabel.test.tsx` 904, `inference.modelDecision.test.ts` 774, `modelDecision.test.ts` 673, `fallbackAvailabilityEvidence.test.ts` 338 (all < 1000).
- `npm run verify:browser-runtime`: **PASSED** (`Browser runtime looks ready`, Chromium 1223 installed).
- `npm run test:swarm:e2e` (all 13 specs run in two batches after first batch hit 10m command timeout at test 29/44):
  - **Passed (42/44):** `chat-long-session-entry-wheel.spec.ts` (5/5), `design-canvas-conversational.e2e.spec.ts` (2/2), `geometry-guard.spec.ts` (2/2), `meeting-sync.spec.ts` (2/2), `notification-triage.spec.ts` (4/4), `permission-allowlist.spec.ts` (4/4), `previewSelectionFeedback.e2e.spec.ts` (10/10), `runtime-error-guard.spec.ts` (2/2), `schedule-confirm-footer.spec.ts` (2/2), `swarm-chain.spec.ts` (5/5), `thinking-collapse.spec.ts` (1/1), `workbench-overview-preview-first.spec.ts` (3/3).
  - **Failed (2/44, unrelated pixel-snapshot diff):** `tests/e2e/visual-shotbase.spec.ts` (`危险命令审批卡 · light` and `危险命令审批卡 · dark`, `4154 pixels (ratio 0.01)` Linux container font rendering diff against CI snapshot `dangerous-command-approval-*-chromium-linux.png`; does not render `RouteTraceChip`).

### Unrun (Cloud Sandbox / Mini-Only)

- **Acceptance 2 (real-run portion, clause `3b2eccd0084cda85`) & Acceptance 6 (real run and replay in zh/en, clause `657428b9c0d86e50`):** `NOT_RUN` — `[MINI PENDING]` dependency: requires local mini verification harness (`[MINI PENDING] local verification`), fixture (`[MINI PENDING] fixture 会议纪要.md`), and dogfood model (`[MINI PENDING] authorized model configuration`), which are absent in this Linux cloud sandbox. Expected result for downstream mini follow-up on delivered HEAD: (a) missing-key entry emits `model_decision` and persists `metadata.modelDecision` with `fallbackFrom: 'openai/gpt-4o'` and `fallbackKind: 'availability'`, warning chip names OpenAI and Xiaomi MiMo / 小米 MiMo; (b) replayed seeded rows show neutral chip for no-kind row, capability label for reasoning row, warning chip for availability row, with folded & expanded zh/en screenshots and `UI naming defects:` audit.
- **`npm run gates:fast`:** `NOT_RUN gates:fast / private-inputs / mini` — private input availability probe result (executed once from repository root):
  - Command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
  - Output: `MISSING`
  - Downstream full `gates:fast` (with private inputs and the `--regressions` mapping above) remains pending mini on the delivered HEAD.

---

## 反向变异

All 3 logic files (`src/renderer/components/features/chat/RouteTraceChip.tsx`, `src/host/agent/runtime/contextAssembly/inference.ts`, `src/host/model/modelDecision.ts`) were backed up via `cp -p` to the conversation scratch directory, reverted in turn to `origin/main` (`3553dabeb8e817b647f7c55868e6fd11c51a5b18`) via `git show origin/main:<file> > <file>`, verified RED against both the new focused hermetic test (`tests/unit/model/fallbackAvailabilityEvidence.test.ts`) and the existing targeted tests, and restored byte-for-byte from backup copies via `cp -p` (never `git checkout -- <file>`, confirmed via `diff -u`).

### 1. Revert `src/renderer/components/features/chat/RouteTraceChip.tsx`
Command: `NO_COLOR=1 npx vitest run tests/renderer/components/routeTraceChip.test.tsx tests/renderer/components/customProviderLabel.test.tsx`
```text
 FAIL  tests/renderer/components/customProviderLabel.test.tsx > provider identity ownership in route diagnostics > labels the route from openai to openai with the matching provider identity
AssertionError: expected 'openai/gpt-4o' to be 'OpenAI/gpt-4o' // Object.is equality
Expected: "OpenAI/gpt-4o"
Received: "openai/gpt-4o"
 FAIL  tests/renderer/components/customProviderLabel.test.tsx > provider identity ownership in route diagnostics > labels the route from custom-beta to openai with the matching provider identity
AssertionError: expected 'Beta Relay/gpt-4o -> openai/gpt-4o' to be 'Beta Relay/gpt-4o -> OpenAI/gpt-4o' // Object.is equality
Expected: "Beta Relay/gpt-4o -> OpenAI/gpt-4o"
Received: "Beta Relay/gpt-4o -> openai/gpt-4o"
 FAIL  tests/renderer/components/customProviderLabel.test.tsx > custom provider names in the route chip fallback sentence > names the zh availability fallback sentence for custom-provider (undefined)
AssertionError: expected '原模型 自定义模型服务/relay-model 不可用，切到 deepse…' to be '原模型 自定义模型服务/relay-model 不可用，切到 DeepSe…' // Object.is equality
Expected: "原模型 自定义模型服务/relay-model 不可用，切到 DeepSeek/deepseek-v4-flash 完成当前任务。"
Received: "原模型 自定义模型服务/relay-model 不可用，切到 deepseek/deepseek-v4-flash 完成当前任务。"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip zh > legacy without kind (fallback-availability, undefined, undefined) → 模型切换 checks text-badge-warning and icon
AssertionError: expected '可用性降级source -> target' to contain '模型切换'
Expected: "模型切换"
Received: "可用性降级source -> target"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip zh > keeps a legacy fallback row with no parseable source neutral without unavailable wording
AssertionError: expected '可用性降级gpt-4o -> deepseek-v4-flash' to contain '模型切换'
Expected: "模型切换"
Received: "可用性降级gpt-4o -> deepseek-v4-flash"
 FAIL  tests/renderer/components/routeTraceChip.test.tsx > RouteTraceChip en > names built-in, user-named, custom, and unknown providers in summary while keeping raw ids in Diagnostics
AssertionError: expected 'The original model openai/gpt-4o was …' to be 'The original model OpenAI/gpt-4o was …' // Object.is equality
Expected: "The original model OpenAI/gpt-4o was unavailable, so Xiaomi MiMo/mimo-v2.5-pro took over this task."
Received: "The original model openai/gpt-4o was unavailable, so xiaomi/mimo-v2.5-pro took over this task."
 Test Files  2 failed (2)
      Tests  25 failed | 75 passed (100)
MUT1_RC=1 RESTORE1=OK
```
Restored `src/renderer/components/features/chat/RouteTraceChip.tsx` from backup copy.

### 2. Revert `src/host/agent/runtime/contextAssembly/inference.ts`
Command: `NO_COLOR=1 npx vitest run tests/unit/model/fallbackAvailabilityEvidence.test.ts tests/unit/agent/inference.modelDecision.test.ts`
```text
 FAIL  tests/unit/agent/inference.modelDecision.test.ts > resolveMainChatModelDecision — model_decision 事件发射（ADR-019 批 3） > adaptive + 简单任务但免费模型 key 缺失 → 决策标记可用性降级并返回 null
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { resolvedProvider: 'moonshot', …(4) }
(22 matching properties omitted from actual)
  {
    "fallbackFrom": "zhipu/glm-5.3-flash",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "kimi-k2.5",
    "resolvedProvider": "moonshot",
  }
 ❯ tests/unit/agent/inference.modelDecision.test.ts:268:28

 FAIL  tests/unit/agent/inference.modelDecision.test.ts > resolveMainChatModelDecision — model_decision 事件发射（ADR-019 批 3） > adaptive + 任务策略目标 provider 缺 key → 发射带 fallbackKind: availability 的回退决策
AssertionError: expected { requestedProvider: 'xiaomi', …(18) } to match object { resolvedProvider: 'xiaomi', …(4) }
(21 matching properties omitted from actual)
  {
    "fallbackFrom": "openai/gpt-4o",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "mimo-v2.5-pro",
    "resolvedProvider": "xiaomi",
  }
 ❯ tests/unit/agent/inference.modelDecision.test.ts:305:28

 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/agent/runtime/contextAssembly/inference.ts — resolveMainChatModelDecision availability evidence > attaches fallbackKind: availability when the manual task-strategy target lacks an API key
AssertionError: expected { requestedProvider: 'xiaomi', …(18) } to match object { resolvedProvider: 'xiaomi', …(4) }
(21 matching properties omitted from actual)
  {
    "fallbackFrom": "openai/gpt-4o",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "mimo-v2.5-pro",
    "resolvedProvider": "xiaomi",
  }
 ❯ tests/unit/model/fallbackAvailabilityEvidence.test.ts:205:28

 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/agent/runtime/contextAssembly/inference.ts — resolveMainChatModelDecision availability evidence > attaches fallbackKind: availability when the simple-task free target lacks an API key
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { resolvedProvider: 'moonshot', …(4) }
(22 matching properties omitted from actual)
  {
    "fallbackFrom": "zhipu/glm-5.3-flash",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "kimi-k2.5",
    "resolvedProvider": "moonshot",
  }
 ❯ tests/unit/model/fallbackAvailabilityEvidence.test.ts:229:28

 Test Files  2 failed (2)
      Tests  4 failed | 27 passed (31)
MUT2_RC=1 RESTORE2=OK
```
Restored `src/host/agent/runtime/contextAssembly/inference.ts` from backup copy.

### 3. Revert `src/host/model/modelDecision.ts`
Command: `NO_COLOR=1 npx vitest run tests/unit/model/fallbackAvailabilityEvidence.test.ts tests/unit/model/modelDecision.test.ts`
```text
 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/model/modelDecision.ts — resolveModelDecision vision route availability evidence > emits fallbackKind: availability when the saved vision route is unavailable (provider disabled)
 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/model/modelDecision.ts — resolveModelDecision vision route availability evidence > emits fallbackKind: availability when the saved vision route is unavailable (provider key missing)
 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/model/modelDecision.ts — resolveModelDecision vision route availability evidence > emits fallbackKind: availability when the saved vision route is unavailable (vision model disabled)
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { resolvedProvider: 'moonshot', …(4) }
(19 matching properties omitted from actual)
  {
    "fallbackFrom": "xiaomi/mimo-v2.6-flash",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "kimi-k2.5",
    "resolvedProvider": "moonshot",
  }
 ❯ tests/unit/model/fallbackAvailabilityEvidence.test.ts:285:29

 FAIL  tests/unit/model/fallbackAvailabilityEvidence.test.ts > src/host/model/modelDecision.ts — resolveModelDecision vision route availability evidence > propagates fallbackKind: availability from resolveModelDecision through resolveMainChatModelDecision
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { resolvedProvider: 'moonshot', …(4) }
(21 matching properties omitted from actual)
  {
    "fallbackFrom": "xiaomi/mimo-v2.6-flash",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
    "resolvedModel": "kimi-k2.5",
    "resolvedProvider": "moonshot",
  }
 ❯ tests/unit/model/fallbackAvailabilityEvidence.test.ts:330:28

 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":false,"apiKeyConfigured":true})
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":true,"apiKeyConfigured":false})
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps the current model when the saved vision route is unavailable ({"enabled":true,"apiKeyConfigured":true,"models":{"mimo-v2.6-flash":{"enabled":false}}})
AssertionError: expected { Object (requestedProvider, requestedModel, ...) } to match object { …(3) }
(21 matching properties omitted from actual)
  {
    "fallbackFrom": "xiaomi/mimo-v2.6-flash",
-   "fallbackKind": "availability",
    "reason": "fallback-availability",
  }
 ❯ tests/unit/model/modelDecision.test.ts:665:29

 Test Files  2 failed (2)
      Tests  7 failed | 45 passed (52)
MUT3_RC=1 RESTORE3=OK
```
Restored `src/host/model/modelDecision.ts` from backup copy.

### 4. Restored Green Run
Command: `NO_COLOR=1 npx vitest run tests/renderer/components/routeTraceChip.test.tsx tests/renderer/components/customProviderLabel.test.tsx tests/unit/agent/inference.modelDecision.test.ts tests/unit/model/modelDecision.test.ts tests/unit/model/fallbackAvailabilityEvidence.test.ts`
```text
 ✓ tests/renderer/components/routeTraceChip.test.tsx (32 tests) 385ms
 ✓ tests/renderer/components/customProviderLabel.test.tsx (68 tests) 717ms
 ✓ tests/unit/agent/inference.modelDecision.test.ts (23 tests) 60ms
 ✓ tests/unit/model/modelDecision.test.ts (44 tests) 33ms
 ✓ tests/unit/model/fallbackAvailabilityEvidence.test.ts (8 tests) 19ms

 Test Files  5 passed (5)
      Tests  175 passed (175)
GREEN_RC=0
```

---

## Acceptance self-check

- [x] Acceptance 1 (`657428b9c0d86e50`): FB-5544 and FB-5803 both confirmed against `origin/main` with red baseline output, fixed once at shared helpers (`resolveChipPresentation`, `formatSummaryProvider`), and verified green.
- [ ] Acceptance 2 (`3b2eccd0084cda85` — real-run screenshots): automated before/after readings verified; `[MINI PENDING]` real-run dogfood verification pending mini on delivered HEAD.
- [x] Acceptance 3: zh/en chip tests cover unproven `fallback-availability` (`模型切换` / `Model switched`, `text-zinc-400`, branch icon, no unavailable wording), proven `fallbackKind: 'availability'`, capability/vision rows unchanged, and legacy row without parseable source.
- [x] Acceptance 4: zh/en name tests cover `openai` -> `OpenAI`, `xiaomi` -> `小米 MiMo` / `Xiaomi MiMo`, user-named built-in, custom named/unnamed, unknown provider id fallback, slash model name intact, and Diagnostics fold retaining `openai/gpt-4o`.
- [x] Acceptance 5: `resolveMainChatModelDecision` (missing key) and `resolveModelDecision` (all 3 vision availability cases) assert `fallbackKind: 'availability'`; `tests/unit/agent/turnQuality.test.ts` passes unmodified (14/14).
- [ ] Acceptance 6 (`657428b9c0d86e50` — real run & replay in zh/en): `NOT_RUN` (`[MINI PENDING]`) in cloud sandbox; pending downstream mini verification on delivered HEAD.
- [x] Acceptance 7 & Rework r1 (`receipt=ed786fec-7f1e-404d-ae3e-dec031158e2f`): Added focused hermetic test `tests/unit/model/fallbackAvailabilityEvidence.test.ts` covering both `src/host/agent/runtime/contextAssembly/inference.ts` and `src/host/model/modelDecision.ts`; reverse mutations on all 3 logic files turned both the new hermetic test and existing tests red, restored from backup copies, and passed 175/175 green.
- [x] Acceptance 8: All 8 edited pre-existing assertions listed as `old -> new` with Owner decision (option A, released 12-29); none deleted, skipped, or loosened.
- [ ] `gates:fast`: `NOT_RUN gates:fast / private-inputs / mini` (probe `resolveAnswerSideRoot(process.cwd())` -> `MISSING`).

---

## 任务书缺什么、我假设了什么

1. **云端沙箱缺少 mini 实机环境与私有输入：** 任务书的 `[MINI PENDING]` 实机项（本地验证脚本、会议纪要夹具、授权 dogfood 模型）以及 `gates:fast` 所需的私有输入（`resolveAnswerSideRoot` 返回 `MISSING`）在 Linux 云端容器中不存在。按云端施工环境规则，未伪造输入或实机截图，已诚实记录 `NOT_RUN` 交由下游 mini 在交付 HEAD 上补齐实机与快门验收。
2. **返修自动登记与 CI `check:snapshot-replay-sync` 门：**
   - 返修反馈 `receipt=ed786fec-7f1e-404d-ae3e-dec031158e2f` 指出 `src/host/agent/runtime/contextAssembly/inference.ts` 和 `src/host/model/modelDecision.ts` 不在 `gates-fast-policy.json` 静态规则内；为此新增聚焦两个路径的独立无外部依赖单测 `tests/unit/model/fallbackAvailabilityEvidence.test.ts`，完成两文件的反向变异红行验证，并用 `gates-fast-contract.mjs` 实测负/正对照给出了可直接使用的 `--regressions` JSON。
   - 同时发现 `src/host/agent/runtime/contextAssembly/inference.ts` 位于 CI 必跑门 `check:snapshot-replay-sync`（`.github/workflows/swarm-ci.yml:318`）的敏感路径前缀下，因此重录验证 8 会话 17 轮零语义漂移后在 `packages/internal/evaluation-center/snapshots/request-replay/README.md` 追加了「重录确认」条目，确保 CI 该门通过且不引入新的未登记代码路径（`.md` 自动放行）。
3. **`node-pty` 原生模块编译：** 云端 Linux x64 容器中 `node-pty` 仅带 macOS/Windows prebuild，`webServer` 与 `snapshot-replay:record` 启动时报缺 `pty.node`；已执行 `npm rebuild node-pty`（仅影响 `node_modules`，无仓库改动）。
4. **`visual-shotbase.spec.ts` 字体像素差异：** `test:swarm:e2e` 全部 13 个 spec 共 44 条用例中 42/44 通过，仅 `visual-shotbase.spec.ts` 的 2 个危险命令审批卡像素快照在容器字体渲染下存在 `0.01`（4154 px）偏差，且该用例不涉及 `RouteTraceChip`；按范围纪律未改动无关快照基线，也还原了 `workbench-overview-preview-first.spec.ts` 运行时重写的 2 张无关截图。
5. **未改动 `renderHumanPipe.ts`、共享 `resolveModelDecisionReason`、共享 `resolveProviderIdLabel` 及范围外表面：** 严格遵守任务书禁改范围，新增中性标签键 `modelSwitchedLabel` 放在 `src/renderer/i18n/routeTraceChip.ts`，Diagnostics 折叠区保持字节级一致。
