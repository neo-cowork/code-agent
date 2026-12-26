# Evidence: `N-NEO-SIDEPANEL-FOUR-QUESTIONS-DESIGN`

- **Branch**: `mq/neo-sidepanel-four-questions-design`
- **Base (`origin/main`)**: `22d23ad8b856a0e53682ebb0aeef059a94531059`
- **Deliverables**:
  - Design doc: `docs/design/neo-sidepanel-four-questions.md`
  - Implementation: `src/renderer/components/TaskPanel/SidePanelFourQuestions.tsx`, `src/renderer/components/TaskPanel/index.tsx`, `src/renderer/components/WorkbenchOverview.tsx`, `src/renderer/components/features/chat/contextBuckets.ts`, `src/renderer/components/features/chat/ContextHealthDetailPopover.tsx`, `src/renderer/components/features/sidebar/SessionTypeFilterBar.tsx`, `src/renderer/i18n/workbenchTabs.ts`, `src/renderer/i18n/sidebar.ts`, `src/renderer/i18n/backgroundPanel.ts`, `src/host/services/commandCenter/foregroundWake.ts`
  - Tests & screenshots: `tests/renderer/components/sidePanelFourQuestions.test.tsx`, `tests/e2e/sidepanel-four-questions.spec.ts`, `docs/design/neo-sidepanel-four-questions-assets/sidepanel-{1200,390}-{zh,en}.png`

---

## 验收条件对照

### ① Design doc
> ① Design doc: referencing Claude Desktop's sidebar (Environment / Context / Connectors / Background tasks), inventory Neo's right panel, expert panel, context usage pill, connector entries (including FB-2342 Local Operations & browser menu label), and background-task notices (FB-4145) with `keep / merge / remove / rewrite` verdicts, code paths, and non-programmer rationale.

- **Result**: PASS
- **Proof**: `docs/design/neo-sidepanel-four-questions.md` (78 lines) inventories all 13 existing Neo surfaces (`WorkbenchTabs.tsx`, `WorkbenchOverview.tsx`, `TaskPanel/index.tsx`, `TaskWorkspaceOverview.tsx`, `WorkingFolder.tsx`, `Skills.tsx`, `WorkbenchViewContent.tsx`, `ExpertPanel.tsx`, `ContextUsagePill.tsx`, `ContextHealthDetailPopover.tsx`, `SidebarCapabilityZone.tsx`, `BrowserAgentWindowOverflowMenu.tsx`, `SessionTypeFilterBar.tsx`, `BackgroundSessionPanel.tsx`, `backgroundPanel.ts`, `foregroundWake.ts`) with explicit `keep / merge / remove / rewrite` verdicts, verified `path:line` pointers, FB-2342 and FB-4145 coverage, and non-programmer rationale.

### ② Web-build screenshots at 1200px and 390px
> ② Web-build screenshots of the new side panel at 1200px and 390px widths with zero horizontal scroll: plain localized copy only (no internal IDs, English status tokens, transport modes, or raw command strings); secondary panel stays closed by default (#2837).

- **Result**: PASS
- **Command**: `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/sidepanel-four-questions.spec.ts` (1 passed) and `npm run test:e2e:workbench-overview` (3 passed)
- **Proof**:
  - Default-closed guard (#2837): verified in Playwright (`titlebar-expand-workbench` visible, `sidepanel-four-questions` count `0` on initial load) and in unit test (`INITIAL_WORKBENCH_COLLAPSED === true`, `INITIAL_WORKBENCH_TABS === []`).
  - Zero horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`) asserted at both `1200×800` and `390×844` in both `zh` and `en`.
  - Visual inspection of all four screenshots confirmed clean, un-truncated section titles and plain localized copy with zero internal IDs, transport modes, or raw command strings:
    - `docs/design/neo-sidepanel-four-questions-assets/sidepanel-1200-zh.png`
    - `docs/design/neo-sidepanel-four-questions-assets/sidepanel-390-zh.png`
    - `docs/design/neo-sidepanel-four-questions-assets/sidepanel-1200-en.png`
    - `docs/design/neo-sidepanel-four-questions-assets/sidepanel-390-en.png`

### ③ Real dogfood-model run
> ③ Real dogfood-model run (e.g. a real background 3-page weekly-report summary task + one scheduled task): annotate side-panel screenshots showing which section answers each of the four questions, with live progress/next-run and working in-place Stop.

- **Result**: PARTIAL (Cloud sandbox limitation — documented honestly)
- **What ran and passed**:
  - Real built web server + Chromium E2E (`tests/e2e/sidepanel-four-questions.spec.ts`) created a real scheduled job (`每周三页周报汇总`) through `window.domainAPI.invoke('cron', 'createJob', ...)` against the live host `CronService`, verified it appeared in Q4 (**后台任务**) with live next-run (`下次运行：12/28 09:00`, visible in `sidepanel-1200-zh.png` and `sidepanel-390-zh.png`), clicked its inline **暂停** (`sidepanel-scheduled-job-stop`) button, and confirmed the row disappeared in place.
  - Component tests (`tests/renderer/components/sidePanelFourQuestions.test.tsx`) verified live running background session progress bar + elapsed time + inline **Stop** (`stopBackgroundSession(sessionId, backgroundedAt)`) and scheduled task inline **Pause** (`updateJob(jobId, { enabled: false })`).
- **What is unavailable in this cloud sandbox**:
  - `~/.ship/grab/realrun-dev-model` and external LLM API keys are not provisioned in this cloud sandbox (`AGENTS.md §8` — no external LLM API keys in cloud container). A real LLM-backed background 3-page weekly-report summary task requires a local machine with `~/.ship/grab/realrun-dev-model` credentials; marked for human/local dogfood follow-up.

### ④ Reverse mutation
> ④ Reverse mutation: revert the four-question layout/default-closed guard in a backed-up copy, run targeted vitest to paste raw red lines, restore from backup, and rerun to green.

- **Result**: PASS (see `## 反向变异` below).

### ⑤ Expected gain
> ⑤ Expected gain: Non-programmer users can tell within seconds where the task works, how much context remains, which connectors are available, and what runs in the background and how to stop it — proven by ③ dogfood screenshots.

- **Result**: PASS (for web-build E2E screenshots at 1200px & 390px in zh/en; live LLM background-summary dogfood pending local `~/.ship/grab/realrun-dev-model` credentials).
- Visual review of `sidepanel-1200-zh.png`, `sidepanel-390-zh.png`, `sidepanel-1200-en.png`, and `sidepanel-390-en.png` confirms all four sections (**Environment / 环境**, **Context / 上下文**, **Connectors / 连接器 + Local Operations**, **Background tasks / 后台任务 + inline Stop/Pause**) are immediately scannable in plain language without opening Settings or terminal views.

---

## 反向变异

Mutated two backed-up files simultaneously:
1. `src/renderer/stores/appStore.ts`: flipped `workbenchCollapsed: true` → `workbenchCollapsed: false` (violating #2837 default-closed guard).
2. `src/renderer/components/TaskPanel/SidePanelFourQuestions.tsx`: replaced component body with `return null;` (removing the four-question layout).

Raw failing output (`MUTATION_EXIT=1`):
```text
 FAIL  tests/renderer/components/sidePanelFourQuestions.test.tsx > SidePanelFourQuestions > keeps the secondary panel closed by default (#2837)
AssertionError: expected false to be true // Object.is equality
  ❯ tests/renderer/components/sidePanelFourQuestions.test.tsx:142:41

 FAIL  tests/renderer/components/sidePanelFourQuestions.test.tsx > SidePanelFourQuestions > answers all four user questions with plain localized copy in zh and en
TestingLibraryElementError: Unable to find an element by: [data-testid="sidepanel-section-environment"]

 FAIL  tests/renderer/components/sidePanelFourQuestions.test.tsx > SidePanelFourQuestions > wires persistent Local Operations entry (FB-2342) even when no connectors are connected
TestingLibraryElementError: Unable to find an element by: [data-testid="sidepanel-connectors-empty"]

 FAIL  tests/renderer/components/sidePanelFourQuestions.test.tsx > SidePanelFourQuestions > wires inline Stop for running background sessions and inline Pause for scheduled tasks
TestingLibraryElementError: Unable to find an element by: [data-testid="sidepanel-bg-session-stop"]

 FAIL  tests/renderer/components/sidePanelFourQuestions.test.tsx > SidePanelFourQuestions > renders Compact button when context usage is >= 70% and invokes handleCompact
TestingLibraryElementError: Unable to find an element by: [data-testid="sidepanel-context-compact"]

 Test Files  1 failed (1)
      Tests  5 failed | 1 passed (6)
```

Restored both files from `/tmp/*.bak` and re-ran `npx vitest run --maxWorkers=2 tests/renderer/components/sidePanelFourQuestions.test.tsx`:
```text
 ✓ tests/renderer/components/sidePanelFourQuestions.test.tsx (6 tests) 312ms
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

---

## Required Local Checks

- `npm run typecheck`: **PASS** (`node node_modules/typescript7/bin/tsc --noEmit`, exit 0)
- `npx vitest run --maxWorkers=2` (8 files: `sidePanelFourQuestions.test.tsx`, `workbenchOverview.test.tsx`, `taskWorkspaceOverview.fourModules.test.tsx`, `sidebarLocalOpsEntry.test.tsx`, `SidebarCapabilityZone.test.tsx`, `backgroundSessionPanel.stopClear.test.tsx`, `foregroundWakeFailureNote.test.ts`, `parentGoneDisplayChain.test.tsx`): **PASS** (`Test Files 8 passed (8)`, `Tests 110 passed (110)`)
- `npx eslint <changed files>`: **PASS** (0 errors, 0 warnings)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`; `hardcoded-hex=0`, `bare-button=642 < 695`, `important-unjustified=21`)
- `node scripts/renderer-cjk-literal-ratchet.mjs`: **PASS** (`✓ 等于基线，通过（未新增）`, `files=14/14 targets=84/84`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`)
- `node scripts/check-copy.mjs`: **PASS** (`✓ 文案门通过`, `pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `npm run test:e2e:workbench-overview`: **PASS** (`3 passed`)
- `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/sidepanel-four-questions.spec.ts`: **PASS** (`1 passed`)
- `npm run gates:fast`: **UNAVAILABLE IN CLOUD SANDBOX** — exited at `inputs` gate with `FAIL: private inputs missing` (`receipt=9003a1b4-50eb-4d58-8d09-5c26cb331877`) because `resolveAnswerSideRoot` requires the private answer-side sibling repository not mounted in this public cloud sandbox. All non-private sub-checks (`typecheck`, `vitest`, `eslint`, `check-design-system`, `renderer-cjk-literal-ratchet`, `attention-budget-ratchet`, `check-copy`, `check-hardcoded-models`, Playwright E2E) passed directly.

---

## Council Checks

1. **Constraint ruling out each option (cheaper reversible option tested against strictest constraint first)**:
   - Option A (always-open side panel replacing `WorkbenchTabs`) is ruled out by the `#2837` default-closed invariant and the out-of-scope boundary on `WorkbenchTabs.tsx`.
   - Option B (adding a separate 5th rail or replacing `TaskWorkspaceOverview`) is ruled out by the `390px` zero-horizontal-overflow constraint and existing `taskWorkspaceOverview.fourModules.test.tsx` contracts.
   - Option C (additive `<SidePanelFourQuestions />` inside `TaskPanel` + shared `buildContextBuckets`) is reversible and passed the strictest constraints (`#2837`, `390px` zero overflow, zero bare `<button>`, `<1000` lines per new/renderer file).
2. **Normal load vs one saturated/failing dependency**:
   - Each section subscribes independently: if connector/MCP IPC fails or returns empty, Q3 renders a calm empty state while Q1 (Environment), Q2 (Context), Q4 (Background tasks), and the persistent Local Operations button remain interactive. If `cronStore` lags or fails, live background sessions in Q4 still render and stop independently. Verified in `sidePanelFourQuestions.test.tsx` (empty connectors + live background stop) and in E2E (unconfigured model / blocked cloud endpoints did not block any of the 4 sections or inline cron Pause).

---

## Acceptance self-check

- [x] Design doc authored with Claude Desktop comparison, full Neo surface audit (`keep / merge / remove / rewrite`), verified code paths, FB-2342 & FB-4145 coverage.
- [x] Four-question side panel implemented with primitives (`Button`, `IconButton`, `Badge`), zero new bare `<button>`, localized zh & en, zero internal IDs / transport modes / raw commands.
- [x] Secondary panel stays closed by default (#2837).
- [x] `WorkbenchTabs.tsx`, `LibraryPanel.tsx`, `PreviewPanel.tsx`, and `RoleDetailPage.tsx` untouched.
- [x] Reverse mutation proved red on mutation and green on restore.
- [x] Web-build screenshots captured and visually verified at 1200px & 390px (zh & en, zero horizontal overflow).
- [ ] Live LLM dogfood run with `~/.ship/grab/realrun-dev-model` (unavailable in cloud sandbox; marked for local follow-up).

---

## 任务书缺什么、我假设了什么

1. **`~/.ship/grab/realrun-dev-model` unavailable in cloud sandbox**: Per `AGENTS.md §8`, the cloud container has no external LLM API keys or `~/.ship/grab/realrun-dev-model`. I verified the real built web server + Chromium E2E flow with a live scheduled job (`cron:createJob` + live next-run + inline Pause/Stop) and covered running background session progress + inline Stop in unit/component tests. Full LLM-backed 3-page weekly-report background execution remains for local dogfood verification.
2. **`npm run gates:fast` private answer-side inputs**: `scripts/gates-fast.mjs` requires a sibling private answer-side repo (`resolveAnswerSideRoot`), which is not mounted in this cloud sandbox. I ran all non-private static, unit, ratchet, and Playwright E2E checks directly and recorded the exact `gates:fast` receipt honestly.
3. **`src/host/services/commandCenter/foregroundWake.ts` pre-existing file length**: `foregroundWake.ts` was already 1008 lines on `origin/main`. Syncing the 3 FB-4145 wake-failure strings added 0 lines (`1008 -> 1008`) to keep `foregroundWakeFailureNote.test.ts` byte-exact with `backgroundPanelZh`.
4. **FB-2342 already partially landed on `origin/main`**: `SidebarCapabilityZone.tsx` already had the persistent left-sidebar Local Operations entry (`sidebar-capability-local-ops`), and `BrowserAgentWindowOverflowMenu.tsx` already used `电脑操作与授权` / `Computer control & permissions`. I audited both in the design doc and added a matching persistent **Local Operations / 本机操作** entry directly in Q3 (**Connectors**) of the right side panel.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（web-build Playwright E2E + live CronService；LLM dogfood 待本机 `~/.ship/grab/realrun-dev-model` 补验）
