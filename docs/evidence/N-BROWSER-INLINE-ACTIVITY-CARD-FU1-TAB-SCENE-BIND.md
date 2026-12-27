# Browser tab scene binding

Acceptance baseline `b981235e38af72d19d49979ce1bca08815a0c57d` was fetched from `origin/main` before creating `mq/browser-inline-activity-card-fu1-tab-scene-bind`. No merge was needed.

> ① Switching to a conversation with an ended browser snapshot (e.g. a Vercel ended snapshot) while another conversation holds a live managed browser updates the right-panel browser tab label, tooltip, and icon to match the displayed ended scene (or neutral fallback when unavailable), with zero cross-conversation leakage.

The baseline tab and window both supplied the raw managed URL to `selectBrowserEndedSession`. A foreign nonblank URL could suppress the persisted read-only scene, including history whose last recorded state was running. The window retained same-conversation history through placeholder updates, while the tab discarded that history. Both now use the same selection hook. The hook considers managed navigation only for the owning conversation and matching tab. The tab uses the ended target's title and origin. The snapshot contract supplies no favicon field, so the tab uses the existing globe icon and localized fallback text for missing title or origin.

> ② Cross-conversation input lock remains intact on the non-owning conversation, and switching back to the live conversation restores the live browser tab label, tooltip, and favicon.

The component test uses the real browser session hook and switches conversations while its IPC fixture keeps the live managed tab and preview populated. A read-only persisted running projection no longer grants ownership of a live browser. It asserts the foreign restriction and disabled address input, followed by restoration of the live title, URL, favicon, and enabled address input. Browser window layout and input routing are unchanged. Its existing scope-keyed frame hydration moved beside the ended-scene selector to meet the file size limit.

> ③ Unit/component tests cover ended-scene switch, neutral fallback, and switch-back restoration; verify both zh and en UI rendering via component test or headless Playwright with pre-installed Chromium (record screenshots if web build runs).

`workbenchTabsBrowserScene.test.tsx` renders the real tab and browser window with the same live browser fixture in zh and en. It checks the Vercel scene, the targetless ended scene, and the return to the live browser.

> ④ Reverse mutation: revert the scene-binding fix in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Ran the new test with `npx vitest run --maxWorkers=2 tests/renderer/components/workbenchTabsBrowserScene.test.tsx` in a disposable worktree with the four production files at the fetched baseline, then copied the fixed versions back from backup and reran the same command.

```text
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected null not to be null
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected null not to be null
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected false to be true // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed (2)
```

Restored run, exit 0

```text
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

> ⑤ Expected gain: Right-panel browser tab metadata always matches the conversation currently on screen rather than bleeding from another session.

The scene switch and fallback assertions read the visible tab label, tooltip attribute, and icon after every change.

## Cloud checks

- `npm run typecheck` — `typecheck passed (exit 0)`.
- `npx vitest run --maxWorkers=2` — `Test Files  10 passed (10)`, `Tests  133 passed (133)`. Ran the two requested WorkbenchTabs suites, the new browser scene suite, and the BrowserAgentWindow core, terminal, persisted terminal, stage input, and parallel-window suites, plus both browser session hook suites.
- `npx eslint` on the five changed TypeScript files — `ESLint passed (5 files)`.
- `node scripts/check-design-system.mjs` — `✓ 设计系统门通过`.
- `node scripts/attention-budget-ratchet.mjs` — `[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`. Unguarded static count `current=86 baseline=86`, live voice path `current=103 baseline=103`.
- `npm run gates:fast` — `✗ gates:fast FAILED: FAIL: private inputs missing.` The gate exits at `inputs` before running downstream steps. The checkout has neither of the private archive `eval` directories searched by `resolveAnswerSideRoot`, and no answer-side override was supplied. The independent local results above and the Playwright results below cover the checks available in Cloud.
- `git diff --check` passed. Line counts are 558 for `WorkbenchTabs.tsx`, 989 for `BrowserAgentWindow.tsx`, 96 for `browserEndedSession.ts`, 850 for `useWorkbenchBrowserSession.ts`, and 137 for `workbenchTabsBrowserScene.test.tsx`.
- `npm run verify:browser-runtime && npm run test:e2e:workbench-overview` — exit 0, `2 passed (2.7m)`. Used the preinstalled Chromium 156 through workspace-local Playwright executable links. The first web server launch lacked `pty.node`, so the installed dependency was rebuilt with `npm rebuild node-pty` before rerunning. The axe reporter ran two scans and reported five rule types across 19 nodes. The Playwright suite exited successfully.
- The overview suite's rendered screenshots are retained under `.reports/browser-tab-scene/` as `workbench-overview-preview-first.png` and `workbench-overview-with-artifacts.png`.

## Browser scene screenshots

The Chromium fixture rendered the real tab, browser window, and session hook with a fixture-managed browser and scoped snapshot. All six checks passed for the label, tooltip, favicon or globe, and address input state.

| Language | Ended snapshot | Neutral fallback | Back to live |
| --- | --- | --- | --- |
| en | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-en-ended.png) | [Neutral](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-en-neutral.png) | [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-en-live.png) |
| zh | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-zh-ended.png) | [Neutral](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-zh-neutral.png) | [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/browser-tab-zh-live.png) |

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (workbench Playwright)

## Rework

PR #5401 started at `6b9c8dd1920b795aaec075d475babdb78fd39031` on the existing branch. The rework comparison uses fetched `origin/main` at `9e125c91a2b3ff9340c52b7e68ba8d9c748b0287`. No merge was needed.

`gh run view 51906737975 --repo neo-cowork/code-agent --job 160482981977 --log-failed` and the job log API returned `Forbidden` on download. The GitHub connector returned `Transport closed`. The only failure annotation was `Process completed with exit code 1.` The attribution below is a local reproduction from the workflow shard, without confirmation from the hosted log.

I started the workflow command, listed its shard membership with Vitest and ran the nine files referencing the changed components, hook or store alongside the other requested tests. That run had 1 failed and 1,135 passed. I interrupted the initial shard before editing and restarted the complete command after the fix.

### Reproduction and fix

`npx vitest run tests/renderer/components/browserAgentWindowToolbar.test.tsx` on the PR tip

```text
 FAIL  tests/renderer/components/browserAgentWindowToolbar.test.tsx > BrowserAgentWindow kept result bar under active user-browser-link session > renders kept bar and overlay marker when user-browser-link session stays active
AssertionError: expected <div …(2)>…(4)</div> to be null
 ❯ tests/renderer/components/browserAgentWindowToolbar.test.tsx:319:75
 Test Files  1 failed (1)
      Tests  1 failed | 8 passed (9)
```

Same command in a clean detached checkout of the fetched main commit, with the same dependency lockfile

```text
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

At line 319 the test requires `browser-agent-window-terminal-summary` to be absent. The active user link has a real target origin and shares a snapshot with an older completed agent run. The managed tab has no URL yet. Removing the explicit blank-page requirement for persisted history made that link eligible for the terminal summary. This reproduced in isolation without leaked state.

Commit `bcd5c7bfb` keeps the displayed user link when its ID matches the active surface, it has a browser origin and the managed URL is absent. An explicit `about:blank` still permits restart history. The rule leaves persisted agent history, targetless placeholders, foreign tab filtering and input ownership unchanged. No mock, assertion, timeout, layout or relay changes.

Same command after the fix

```text
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

## 反向变异

In a disposable detached worktree, backed up the fixed selector and ran the toolbar command with the unmodified PR selector, then copied the backup back and repeated it.

```text
 FAIL  tests/renderer/components/browserAgentWindowToolbar.test.tsx > BrowserAgentWindow kept result bar under active user-browser-link session > renders kept bar and overlay marker when user-browser-link session stays active
AssertionError: expected <div …(2)>…(4)</div> to be null
 ❯ tests/renderer/components/browserAgentWindowToolbar.test.tsx:319:75
 Test Files  1 failed (1)
      Tests  1 failed | 8 passed (9)
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

Backed up all four production files, substituted their fetched main versions and ran `npx vitest run --maxWorkers=2 tests/renderer/components/workbenchTabsBrowserScene.test.tsx`. Restored all four from backup and reran it.

```text
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected null not to be null
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected null not to be null
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > switches between live, ended, and neutral metadata in zh
AssertionError: expected false to be true // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed (2)
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

### Rework verification

```bash
npx vitest run --maxWorkers=2 tests/unit/renderer/workbenchTabs.test.ts \
  tests/renderer/components/{workbenchTabsA11yI18n,workbenchTabsBrowserScene,workbenchTabsDesignEntry,rightPanelPrimaryTabs,browserAgentWindowToolbar,browserAgentWindowTerminal,browserAgentWindowTerminalPersisted,browserAgentWindowParallel,browserAgentWindowStageInput,browserAgentWindow}.test.tsx \
  tests/renderer/hooks/useWorkbenchBrowserSession.{autoOpen.test.tsx,readiness.test.ts}
```

```text
 Test Files  13 passed (13)
      Tests  150 passed (150)
```

- `npm run typecheck` ran `node node_modules/typescript7/bin/tsc --noEmit` and exited 0.
- `npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx')` (paths collected into a file before invocation) exited 0 for all five files. The selector has 100 lines. The largest file has 989.
- `node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs` exited 0.

```text
✓ 设计系统门通过
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

- `npm run gates:fast` stopped before downstream steps at the same Cloud limitation as the original run. The private evaluation archive is absent.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=4f1c7182-4e3b-4ac4-af05-1c17461c1078
```

- `npm run verify:browser-runtime && npm run test:e2e:workbench-overview` used preinstalled Chromium via temporary Playwright executable links. The diagnostic reported a partial cache. No browser download. The overview captures are saved locally under `.reports/browser-tab-scene/`. Existing bilingual scene screenshots remain linked above.

```text
  2 passed (1.6m)
Scans: 2; rules with violations: 5; violating nodes: 19.
```

### Full shard 6/6

Copied from `.github/workflows/swarm-ci.yml` at the PR tip with matrix shard 6. Used the workflow's local cloud API fixture, Node v24.22.3, the two configured workers and unchanged retry and exclusion settings.

```bash
node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard 6" -- npx vitest run tests/unit tests/renderer \
  tests/shared tests/agent tests/main tests/wrappers tests/services tests/channels \
  tests/tools tests/web tests/artifacts tests/utils tests/integration \
  --shard=6/6 --retry=1 \
  --exclude 'tests/unit/tools/modules/network/webSearch.test.ts' \
  --exclude 'tests/unit/agent/goalVerifyGate.test.ts' \
  --exclude 'tests/unit/permissions/writebackEdit.test.ts' \
  --exclude 'tests/unit/runtime/runtimeAssetStatus.test.ts' \
  --exclude 'tests/unit/security/commandSafety.approvalDecisionGaps.test.ts' \
  --exclude 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts' \
  --exclude 'tests/integration/sandbox/bubblewrapWrap.test.ts'
```

Exit 1. The repaired toolbar passed in the complete run.

```text
 ✓ tests/renderer/components/browserAgentWindowToolbar.test.tsx (9 tests) 515ms
 Test Files  9 failed | 895 passed | 1 skipped (905)
      Tests  55 failed | 12194 passed | 52 skipped (12301)
   Duration  1647.69s (tests 41%, import 37%, transform 13%, environment 8%, setup 1%)
unhandled errors: 0
```

I ran `npx vitest run <file>` separately for each of the nine red files on the fixed branch and the detached main checkout. All 55 full test names matched across the shard and both isolated runs after stripping Vitest's retry suffixes. Counts matched for each file. Only the selector changed in production during rework. None of these failures was unique to this change.

Chromium reported `page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR` on local file fixtures in the game validator, lifecycle and preview checks. The OS sandbox could not find node or npm. The process restart test reported a still-live process after SIGKILL. The remaining assertions are recorded below without inferring an unverified root cause. The flake ledger also reported a recovered retry for `evalRunBridge.integration.test.ts`.

<details>
<summary>Isolated failures on both trees, with one sample error per file from the PR</summary>

**`tests/integration/sandbox/defaultOnFalsePositive.test.ts`** · both trees `2 failed (2)`

```text
OS sandbox default-on false-positive probe > legitimate cowork commands succeed inside the jail
OS sandbox default-on false-positive probe > npm pack still works via temp userconfig (N-SANDBOX-NPM-HOME)
AssertionError: /bin/sh: 1: node: not found
```

**`tests/unit/agent/gameArtifactValidator.breakout.test.ts`** · both trees `10 failed (10)`

```text
validateGameArtifact breakout subtype > accepts structured runSmokeTest coverage when direct scenario probes are shorter than the authored path
validateGameArtifact breakout subtype > allows runSmokeTest to use global aliases for exposed contract helpers
validateGameArtifact breakout subtype > fails breakout artifacts that do not expose deterministic wall bounce evidence
validateGameArtifact breakout subtype > fails breakout artifacts whose Space key only works after the test contract starts the game
validateGameArtifact breakout subtype > fails breakout artifacts whose browser Space key does not launch the ball
validateGameArtifact breakout subtype > fails breakout artifacts whose contract step moves launch but the live loop never advances
validateGameArtifact breakout subtype > fails breakout artifacts whose initial playable screen has no bricks
validateGameArtifact breakout subtype > lets breakout subtype probes supersede noisy generic author-smoke failures
validateGameArtifact breakout subtype > passes string scenario metadata through to reset instead of numeric indexes
validateGameArtifact breakout subtype > registers arkanoid as a breakout alias and validates deterministic runtime scenarios
AssertionError: expected false to be true // Object.is equality
```

**`tests/unit/agent/gameArtifactValidator.test.ts`** · both trees `29 failed | 36 passed (65)`

```text
validateGameArtifact > accepts long status reachability when runSmokeTest proves the win path
validateGameArtifact > accepts long-path reachability when runSmokeTest proves authored-level progression and covers the metrics
validateGameArtifact > accepts object control keys as dispatchable browser inputs
validateGameArtifact > accepts platformer gate and combo evidence from proven smoke mechanics
validateGameArtifact > accepts shorthand exported game test contract functions
validateGameArtifact > accepts step-driven games without DOM keyboard listeners when snapshot metrics advance
validateGameArtifact > applies reachability steps only to their declared authored unit
validateGameArtifact > compares integer and decimal string expectations against numeric snapshot values
validateGameArtifact > does not count failed platformer smoke labels as positive mechanics evidence
validateGameArtifact > does not count scenario-granted abilities or false boolean coverage as runtime mechanics evidence
validateGameArtifact > does not let string-array acceptance mask an executable progressPlan
validateGameArtifact > fails multi-authored games without reset when coverage cannot prove all units
validateGameArtifact > fails platformers that declare mechanics without runtime coverage evidence
validateGameArtifact > fails runtime smoke when coverage does not prove all authored levels are reachable
validateGameArtifact > fails runtime smoke when coverage is missing promised rewards or risks
validateGameArtifact > fails runtime smoke when declared multi-level coverage exists only in levelsCovered metadata
validateGameArtifact > fails runtime smoke when progress plan is declared but its metric never advances
validateGameArtifact > passes a minimal platformer gameplay mechanics contract with stomp, block, ability, gate, and combo evidence
validateGameArtifact > passes multi-authored games by resetting each authored unit through reset/step
validateGameArtifact > passes runtime smoke when declared controls cause state changes
validateGameArtifact > regresses multi-segment artifacts against metadata, reachability, and authored-unit smoke coverage
validateGameArtifact > rejects numeric runtime coverage counts instead of named evidence
validateGameArtifact > rejects successful runtime smoke results that return numeric checks instead of string arrays
validateGameArtifact > reports missing snapshot metrics in reachability plan
validateGameArtifact > reports reset(levelOrScenario) authored unit failures for string authored ids
validateGameArtifact > runs runtime smoke evidence even when static artifact metadata fails
validateGameArtifact > runs runtime smoke when requested and fails if declared controls do not change snapshot
validateGameArtifact > supports exact target values and multi-key reachability inputs
validateGameArtifact > uses contract step and declared frame counts for deterministic progress plans
AssertionError: expected false to be true // Object.is equality
```

**`tests/unit/agent/runtime/browser/artifactPreviewHealthParity.test.ts`** · both trees `1 failed | 1 passed (2)`

```text
artifact preview health route parity > keeps full findings equal for in-app and self-started routes with relative resources
AssertionError: expected [ Array(3) ] to deeply equal [ { code: 'page_error', …(2) } ]
```

**`tests/unit/agent/toolArtifactValidationLifecycle.lightPlayability.test.ts`** · both trees `4 failed | 2 passed (6)`

```text
lifecycle light contract + playability smoke wiring > flips a crash-on-play game into repair on the light path (en)
lifecycle light contract + playability smoke wiring > flips a crash-on-play game into repair on the light path (zh)
lifecycle light contract + playability smoke wiring > passes a healthy game on the light path and records the pass marker (en)
lifecycle light contract + playability smoke wiring > passes a healthy game on the light path and records the pass marker (zh)
AssertionError: expected 'Artifact validation failed for /tmp/c…' to contain 'runtime page errors'
```

**`tests/unit/agent/workflowStallDetector.restart.test.ts`** · both trees `1 failed | 1 passed (2)`

```text
WorkflowStallDetector across processes > a restarted process does not re-announce epoch 1 and continues at previous max + 1
Error: forceKill: still alive after SIGKILL: 57807
```

**`tests/unit/permissions/nlRuleReadOnlyProbe.test.ts`** · both trees `3 failed | 14 passed (17)`

```text
一句话规则先于只读探测免卡 > 读 PDF 的探测 × 写在 Read 上的一句话规则 > preapprove 命中短语：照常走探测
一句话规则先于只读探测免卡 > 读 PDF 的探测 × 写在 Read 上的一句话规则 > 对照：没有规则时走探测、不出卡
一句话规则先于只读探测免卡 > 读 PDF 的探测 × 写在 Read 上的一句话规则 > 带角色范围的规则只管该角色：别的角色照常走探测
AssertionError: expected undefined to be true // Object.is equality
```

**`tests/unit/testing/assertionEngine.artifactRunnable.test.ts`** · both trees `2 failed | 8 passed (10)`

```text
game_smoke expectation wiring (真浏览器) > judges the bad-game specimen red and the pinned regression case green
html_renders expectation wiring (真浏览器) > passes the known-good canvas game (layout findings stay informational)
AssertionError: expected false to be true // Object.is equality
```

**`tests/unit/tools/vision/browserDomSnapshotCompact.test.ts`** · both trees `3 failed (3)`

```text
browser_action get_dom_snapshot compact output > click with only the refId string from the compact output resolves and acts on the live page
browser_action get_dom_snapshot compact output > emits one refId line per element, no per-line selector/rect JSON, and a summary-only metadata
browser_action get_dom_snapshot compact output > stops at the char budget with a "+K more" line and offset returns the next elements
AssertionError: expected 'DOM snapshot snapshot_a5c8178d-0c4b-4…' to match /^tref_\S+ \| button \| Press me$/m
```

</details>

## 验收条件对照

The criteria below refer to the rework verification commands above and the six original scene captures under Browser scene screenshots.

> ① Switching to a conversation with an ended browser snapshot (e.g. a Vercel ended snapshot) while another conversation holds a live managed browser updates the right-panel browser tab label, tooltip, and icon to match the displayed ended scene (or neutral fallback when unavailable), with zero cross-conversation leakage.

Pass. The bilingual scene test asserts the Vercel title, origin and globe despite the foreign nonblank URL, then the localized neutral fallback. The terminal and persisted-terminal suites cover history and blank placeholders.

> ② Cross-conversation input lock remains intact on the non-owning conversation, and switching back to the live conversation restores the live browser tab label, tooltip, and favicon.

Pass. The scene test checks the disabled foreign address input and restored live title, URL, favicon and enabled input. The unchanged toolbar test also protects the active kept link.

> ③ Unit/component tests cover ended-scene switch, neutral fallback, and switch-back restoration; verify both zh and en UI rendering via component test or headless Playwright with pre-installed Chromium (record screenshots if web build runs).

Pass. The 13-file focused Vitest run includes the en and zh component cases and all requested tab suites. The screenshots above are retained from the prior delivery. The overview Playwright run is fresh.

> ④ Reverse mutation: revert the scene-binding fix in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Pass. Both reverse controls and restored outputs are under 反向变异.

> ⑤ Expected gain: Right-panel browser tab metadata always matches the conversation currently on screen rather than bleeding from another session.

Pass for the exercised transitions. The active kept link stays visible while its URL is pending and the scoped historical target still supplies ended metadata.

## Acceptance self-check

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (Chromium workbench overview). Scene switching used the real components with fixture IPC. All 150 focused tests and both overview tests passed. The full shard remains red on the nine files compared above. The private-input gate still needs the configured archive environment. No CI rerun result is claimed.

## 任务书缺什么、我假设了什么

The hosted assertion was unavailable, so the PR-only toolbar failure is identified by local comparison. A missing managed URL leaves a targeted active user link in place. An explicit blank page still permits historical recovery. The Cloud bootstrap used the repository's ignore-scripts install after the ONNX postinstall failed with `getaddrinfo EAI_AGAIN api.nuget.org`, then rebuilt the SQLite and node-pty bindings. The fetched main checkout shared the same installed dependencies. No tests or timeouts changed. The collector binds the delivered commit.

## Rework r2 (2026-12-26)

G1 reproduced on `54fbe73d26e1eaf4b976e2787c2d683c9eb9fc5b`. Fetched `origin/main` at `c28f9579136dc4ca913b4befc68a37386861d0bf` for the acceptance baseline. Continued PR #5401 without merging or rebasing.

### Acceptance self-check

The five verbatim criteria in 验收条件对照 above still apply. Local results for r2 follow.

- ① and ⑤ passed. Both consumers of `useBrowserEndedSession` now read the same conversation entry in `useSurfaceExecutionStore`. The effect remembers the selected projection after render. A repeated reference returns the unchanged store state. The existing selector still excludes foreign managed URLs and only reuses scoped read-only persisted history for the blank placeholder.
- ② passed. The real WorkbenchTabs and BrowserAgentWindow test covers persisted running history, then history plus a writable user session, then the user session alone. Removing and restoring the child keeps the Vercel label, origin tooltip, globe, vercel.com address and ended card. Another conversation with a blank session gets no Vercel tooltip or card. Clearing it preserves the original scene. Clearing the owner or resetting the store forgets it even after the blank session returns. The zh/en cases still check foreign input locking and live favicon restoration.
- ③ passed in zh and en component tests with fixture IPC. The six linked bilingual captures above are from the earlier delivery. Fresh Chromium overview screenshots were saved locally in `.reports/browser-tab-scene/r2/` as `workbench-overview-preview-first.png` and `workbench-overview-with-artifacts.png`. The overview suite exercises the surrounding UI. The remount checks run in jsdom.
- ④ passed as shown below.

### 反向变异 r2

Backed up the fixed hook, substituted its original per-component ref implementation from the starting copy and ran `npx vitest run tests/renderer/components/workbenchTabsBrowserScene.test.tsx`. Raw excerpts from exit 1 follow.

```text
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > keeps restart history across view remounts until clearConversation
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > keeps restart history across view remounts until reset
AssertionError: expected '' to be 'vercel.com' // Object.is equality
AssertionError: expected null not to be null
AssertionError: expected 'https://vercel.com' not to contain 'vercel.com'
 Test Files  1 failed (1)
      Tests  2 failed | 2 passed (4)
```

Restored the hook with cp, confirmed byte equality with cmp and ran the focused set below. The four scene tests include both cleanup paths.

### Cloud checks for r2

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0

npx vitest run --maxWorkers=2 tests/unit/renderer/workbenchTabs.test.ts tests/renderer/components/workbenchTabsA11yI18n.test.tsx tests/renderer/components/workbenchTabsBrowserScene.test.tsx tests/renderer/components/browserAgentWindowToolbar.test.tsx tests/renderer/components/browserAgentWindowTerminalPersisted.test.tsx tests/renderer/components/browserAgentWindowParallel.test.tsx tests/renderer/stores/surfaceExecutionStore.test.ts
 Test Files  7 passed (7)
      Tests  94 passed (94)

npx eslint src/renderer/components/workbench/browserEndedSession.ts src/renderer/stores/surfaceExecutionStore.ts tests/renderer/components/workbenchTabsBrowserScene.test.tsx
eslint exit 0

node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npm run verify:browser-runtime && npm run test:e2e:workbench-overview
  2 passed (2.6m)

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a83dcefa-b4b1-4eb7-921e-a0c39858ead3
```

The affected Playwright suite used system Chromium through temporary executable links with video off. The runtime diagnostic reported a partial bundled cache. Axe reported 19 nodes across five rule types. The fast gate stopped at private archive inputs on `a83822fcc`. All subsequent gate steps require the configured environment. PR remains draft. Swarm CI for r2 is pending. The previous shard command and results above belong to the previous round.

### 任务书缺什么、我假设了什么

Used the requested focused suites directly through Vitest on Cloud. The mini wrapper and queue self-check are unavailable here. No model-visible changes or prompt edits. The receipt lookup via `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` returned `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. No receipt was edited.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (Chromium overview)

## Rework

### R3 · delayed managed browser read

Continued draft PR #5401 from `f6ed06b29de06ae0472923f9aa17e7c68d795fe0`. The fetched `origin/main` baseline and merge base are both `c28f9579136dc4ca913b4befc68a37386861d0bf`. No merge or rebase.

A persisted `waiting_human` session has an active surface ID. On mount the empty managed state previously granted ownership, allowing a stage measurement to request a browser link before the first managed read. That link could replace the historical target. Commit `133dc8b91` keeps persisted surfaces read-only independent of the managed read and owner estimate. The viewport effect requires an owned live surface with no ended scene. Its cleanup cancels a pending debounce when eligibility changes. The 300 ms debounce is unchanged.

The address field, toolbar and stage input all consume the ownership result. Stage readiness also excludes the ended scene. The existing ended selector ignores foreign managed URLs. WorkbenchTabs takes the ended target before considering managed title, URL, favicon or preview. No layout, host, relay or selector changes in R3.

## 验收条件对照

> ① Switching to a conversation with an ended browser snapshot (e.g. a Vercel ended snapshot) while another conversation holds a live managed browser updates the right-panel browser tab label, tooltip, and icon to match the displayed ended scene (or neutral fallback when unavailable), with zero cross-conversation leakage.

Pass in the renderer fixture. Every first open and reopen showed `Log in to Vercel`, `https://vercel.com`, globe and ended summary. No historical viewport calls.

> ② Cross-conversation input lock remains intact on the non-owning conversation, and switching back to the live conversation restores the live browser tab label, tooltip, and favicon.

Pass. The delayed test checked the foreign notice and disabled address, back and reload before and after resolution. The live case published its viewport and restored title, URL, favicon and editable address.

> ③ Unit/component tests cover ended-scene switch, neutral fallback, and switch-back restoration; verify both zh and en UI rendering via component test or headless Playwright with pre-installed Chromium (record screenshots if web build runs).

Pass. The bilingual component suite includes neutral fallback and switch-back. The Chromium matrix and captures follow below.

> ④ Reverse mutation: revert the scene-binding fix in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Pass. See the R3 negative control and restored run below.

> ⑤ Expected gain: Right-panel browser tab metadata always matches the conversation currently on screen rather than bleeding from another session.

Pass for the tested transitions. The pending managed read no longer creates a link through viewport measurement.

## 反向变异

The added test failed on the unmodified PR tip in both languages. For the reverse control I backed up both fixed production files, replaced them with their starting versions via `git show`, and ran `npx vitest run --maxWorkers=2 tests/renderer/components/workbenchTabsBrowserScene.test.tsx`. Raw excerpts from the reverse run follow.

```text
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > locks persisted history across delayed managed reads and remounts in en
 FAIL  tests/renderer/components/workbenchTabsBrowserScene.test.tsx > workbench browser tab scene > locks persisted history across delayed managed reads and remounts in zh
AssertionError: expected "setUserBrowserViewport" to not be called at all, but actually been called 1 times
Number of calls: 1
AssertionError: expected null not to be null
AssertionError: expected false to be true // Object.is equality
AssertionError: expected "setUserBrowserViewport" to not be called at all, but actually been called 2 times
Number of calls: 2
 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
```

Restored both backups with `cp`, verified both with `cmp` and repeated the same command.

```text
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

## Acceptance self-check

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0

npx vitest run --maxWorkers=2 tests/unit/renderer/workbenchTabs.test.ts tests/renderer/components/{workbenchTabsA11yI18n,workbenchTabsBrowserScene,browserAgentWindow,browserAgentWindowToolbar,browserAgentWindowTerminal,browserAgentWindowTerminalPersisted,browserAgentWindowStageInput,browserAgentWindowAddressBar,browserAgentWindowParallel}.test.tsx tests/renderer/hooks/useWorkbenchBrowserSession.{autoOpen.test.tsx,readiness.test.ts} tests/renderer/stores/surfaceExecutionStore.test.ts
 Test Files  13 passed (13)
      Tests  162 passed (162)

npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx')
exit 0 (six PR TypeScript files)

node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npm run verify:browser-runtime && npm run test:e2e:workbench-overview
  3 passed (2.2m)
Scans: 3; rules with violations: 5; violating nodes: 31.

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=153ef708-c68d-42f0-b6e9-281472f7749d
```

The runtime diagnostic reported a partial cache. The overview suite used system Chromium through temporary Playwright links with video disabled. Axe findings were nonblocking. The overview screenshots are retained locally in `.reports/`. The fast gate stopped at `resolveAnswerSideRoot` because the private evaluation answer archive was absent. No subsequent fast-gate steps ran. The configured downstream environment must run them. The largest edited file is BrowserAgentWindow.tsx at 992 lines.

### Chromium scene checks

Temporary Vite fixture with the real WorkbenchTabs, BrowserAgentWindow, store and session hook, simulated IPC and a local favicon. Ran `node .reports/race.cjs` against system Chromium. Each row used eight fresh conversation IDs. Each scene mounted twice with an intervening unmount. Checked the DOM at mount, after 400 ms and after the managed response, and tracked viewport requests by conversation. Switched back to a live agent surface after each group. All 64 opens and four live returns passed.

| UI | Managed delay | First open | Reopen | Capture |
| --- | --- | --- | --- | --- |
| zh | 0 ms | 8/8 | 8/8 | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/zh-0.png) · [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/zh-live.png) |
| zh | 800 ms | 8/8 | 8/8 | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/zh-800.png) · [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/zh-live.png) |
| en | 0 ms | 8/8 | 8/8 | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/en-0.png) · [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/en-live.png) |
| en | 800 ms | 8/8 | 8/8 | [Ended](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/en-800.png) · [Live](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r3/en-live.png) |

Live captures show the final return per language. The tab visually truncates long labels. Assertions read the full DOM text and title attribute.

## 任务书缺什么、我假设了什么

The private screenshot archive and its `race.cjs` and `run-race.sh` were absent from the workspace. The replacement Chromium fixture exercised renderer state and real resize events. It simulated the foreign managed tab and live agent surface without a host browser, recording service or live video feed. The live captures reflect those limitations. The overview suite ran separately with the web server. The original private host scenario still needs downstream confirmation.

The normal install hit `getaddrinfo EAI_AGAIN api.nuget.org`. Used the Cloud ignore-scripts bootstrap and rebuilt SQLite and node-pty. No prompt content changed. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` returned `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. The queue owns the receipt.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (Chromium overview)

## Rework r4 (2026-12-26)

R1 to R3 each corrected one stand-in for "whose browser is this" and broke another. The tab strip and the browser view decided separately, a record restored from disk counted as a running browser, and "the host has not answered" looked the same as "nothing is running". R3 therefore told a conversation with saved history that another conversation had the browser when none was running.

R4 replaces those checks with one decision:

- `isEndedSurfaceSessionV1`: a completed, failed or restored record is history. Restored `running` and `waiting_human` records are included.
- `useWorkbenchBrowserSession` keeps each host answer together with the conversation it was asked about. It reports `ownershipPending` until the first answer and drops answers for a conversation the user has left.
- `useBrowserScene` returns the page on screen and the input lock. The tab strip and the browser view both read it. Input is held without a claim about another conversation while the answer is pending, locked with the notice while another conversation has a running browser, and open when nothing is running.
- Neo's pointer is drawn only over a running page that this conversation owns. The host run showed the other conversation's pointer over ended pages, which the merge base does too.

`browserAgentWindowToolbar.test.tsx` changed only its fixture. A page the user opened in this process is a live record, and the fixture had marked it as restored. Four test files that build the hook's return value gained `ownershipPending: false`. No assertion changed.

### Checks

| Check | Result |
| --- | --- |
| Previous five source files with the new tests | 14 failed, 14 passed |
| Fixed files restored from the backup copy | 28 passed |
| Real host and production renderer, nine steps in zh and en, text summary for finished pages | 18 of 18 |
| Same host with a retained last picture for the finished page, four steps in zh and en | 8 of 8 |
| Eight fresh conversations per language at 0 ms and 800 ms, opened and reopened, sampled every 20 ms | 64 of 64 opens without the other page, an unlocked address bar or a viewport request |

Saved sign-in page with no browser running: [zh](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r4/zh-saved-login.png) · [en](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r4/en-saved-login.png)

Finished page with its last picture while another conversation is live: [zh](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r4/zh-finished-picture.png) · [en](N-BROWSER-INLINE-ACTIVITY-CARD-FU1-TAB-SCENE-BIND/r4/en-finished-picture.png)

### Known limits

- The owner record still guesses the conversation on screen when it first sees a running browser, for example after a renderer reload.
- Pointer events carry no conversation. With two running browsers, the last pointer can appear over the other one until its next event.
- The chat card for a restored sign-in still says it is waiting for the user, because it also offers to continue from the checkpoint.
- Leaving a conversation can close a page the user opened there when the panel collapses before the conversation changes. This is on the merge base.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
