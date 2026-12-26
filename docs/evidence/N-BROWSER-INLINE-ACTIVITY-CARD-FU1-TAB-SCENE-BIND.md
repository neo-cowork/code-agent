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
