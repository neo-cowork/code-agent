# N-LIBRARY-REFRESH-STATUS

Baseline `origin/main` at `b981235e38af72d19d49979ce1bca08815a0c57d`, fetched at the start of work. The target branch is `mq/library-refresh-status`. `LibraryPanel.tsx` is 765 lines.

## Acceptance evidence

> ① `LibraryPanel.tsx` consumes existing `getPublishInfo` / `standingRefresh` data and shows localized auto-update frequency and last updated time in both list and detail views.

The panel projects enabled refresh metadata through `libraryItemModel.ts`. The bilingual component tests assert the frequency and the localized timestamp in each view.

> ② On refresh failure, Library shows the localized "update failed · previous version kept" badge, opening the artifact still opens the previous usable version, and detail view lets the user edit the update instruction or disable auto-update.

The bilingual component tests assert the rollback copy, the existing preview call with the restored file path, the prefilled instruction and trimmed save payload, and the disable IPC payload followed by removal of the active refresh UI. The host performs the file rollback in place. The tests supply its resulting status through the existing IPC response.

> ③ Reverse check: ordinary artifacts without standing refresh render identically to before with no extra badges or broken actions.

Ordinary rows keep their existing title, publish badge, preview, edit, and delete controls. The bilingual component tests assert the original button count, the absence of refresh badges, and the existing preview target for an ordinary row. The existing published-version expansion test remains in the suite.

> ④ Automated tests cover ①–③ in both zh and en (plus headless Playwright check with pre-installed Chromium if web build runs). Reverse mutation: strip the `standingRefresh` badge/failure rendering in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The verification commands and raw mutation output are recorded below.

> ⑤ Expected gain: Users can tell at a glance in Library which artifacts auto-update, when they last refreshed, and whether any refresh failed while preserving the previous version, proven by `LibraryPanel` component tests.

The tests place active, failed, and ordinary artifacts in the same Library list, then open the inline details to check the same status and its actions.

## Implementation decisions

- Library reuses the existing expansion affordance, including for active artifacts without published versions.
- Frequency comes from the job’s current schedule with the stored cadence as a fallback. The host’s `lastRunAt` is the latest recorded run start and is the available timestamp for “Last updated.” With failure metadata, Library shows the failure timestamp as “Last attempt.” Library uses the existing unfinished/check-the-file copy if the host says a safe rollback could not be confirmed.
- Disable sends `updateJob({ enabled: false })` so the job and its schedule remain available in Automation. HTML instruction edits use `saveArtifactRefresh` to renew the existing action confirmation. Other file types use `updateJob` to change the prompt and instruction metadata while retaining the current schedule.
- The first dependency install encountered `getaddrinfo EAI_AGAIN api.nuget.org` in the ONNX postinstall. The documented Cloud install with `--ignore-scripts` and `npm run rebuild-native:system` completed, including the SQLite smoke check. The Playwright runner uses the installed `/usr/bin/chromium`.

## Reverse mutation

Backed up `LibraryStandingRefresh.tsx`, removed only the frequency and rollback badges, ran the targeted Vitest command, and restored the file byte for byte. Raw red lines follow.

```text
TestingLibraryElementError: Unable to find an element with the text: 自动更新 · 每天. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: 更新失败 · 已保留上一版. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: Auto-update · Daily. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: Update failed · previous version kept. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 33 passed (37)
```

## Cloud fast-gate exception

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=e6737fbf-804a-4bf4-83e1-09e9d6c5c5f2
```

The missing input is the private evaluation answer tree under `code-agent-private-archive/eval`, also configurable as `NEO_EVAL_ANSWERS_DIR`. The inputs gate stopped the fast run before the provider, private casebank, source typecheck, shell, no-direct-app-exec, commit checks, Vitest, package typechecks, test typecheck, shared-host boundary, and user-visible leak stages. The checks listed below ran independently of that receipt.

## Local verification

- `npm run typecheck` exited 0. The command printed `node node_modules/typescript7/bin/tsc --noEmit` with no diagnostics.
- `npx vitest run --maxWorkers=2 tests/renderer/components/LibraryPanel.test.tsx tests/renderer/components/libraryItemModel.test.ts` after restoring the mutation:

  ```text
   Test Files  2 passed (2)
        Tests  37 passed (37)
  ```

- `node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` exited 0. The adjacent copy check also passed.

  ```text
  ✓ 设计系统门通过
  [renderer-cjk-literal-ratchet] 汇总：files=19/19 targets=110/110
  [renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
  [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
  [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
  [check-copy] ✓ 文案门通过
  ```

- `npm run verify:browser-runtime` detected Playwright 1.60.0 and system Chromium. The project’s web and renderer builds completed. The browser server initially needed `npm rebuild node-pty` after the install with scripts disabled.
- The new headless Playwright case passed in Chromium 156.0.8078.79 against the built web app. Its fixture intercepts Library and Cron IPC to supply deterministic artifact states and capture the edit and disable payloads.

  ```text
  ✓  1 tests/e2e/library-standing-refresh.spec.ts:5:1 › shows refresh and rollback status and lets users manage refresh from Library (16.3s)
  ```
- `npx eslint` on all seven changed TypeScript files exited 0 with no output. The test fixture was also linted after adjusting how it restores the preview action.
- The final typecheck and Vitest reruns exited 0. The targeted suite remained at 37 passed, 0 failed, 0 skipped.

## Navigation regression comparison

The broader Playwright invocation included `secondary-pages-layout.spec.ts`. The existing roster navigation case passed. The case that transitions through Capability Hub, Library, and Automation reached Automation and then failed in its geometry sensor during teardown, twice. Its raw errors follow.

```text
Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 50953.2ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 52028.1ms"}]
Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 41099.1ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 43040.9ms"}]
```

The broader invocation was stopped after that retry so the isolated Library run and baseline comparison could finish. Its summary was 2 passed, 1 failed, 1 interrupted, and 2 not run. The interrupted case exercises the sidebar scrollbar and reached a separate scrollbar-geometry assertion. The two unrun cases exercise Capability Hub and chat navigation.

The standalone run restricted Playwright to `tests/e2e/library-standing-refresh.spec.ts` with the same system Chromium and built web app. Its final summary was `1 passed (1.8m)`.

The same navigation case, run in an isolated renderer build at the fetched baseline, reproduced both shifts at the same magnitudes. The browser served the baseline’s own renderer entry. The baseline run had one failure and the same teardown diagnostic.

```text
Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 22706.1ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 23124.5ms"}]
```

证据档位：static-contract + hermetic-protocol + fault-injection. The Chromium run exercises the built renderer with controlled IPC fixtures.
