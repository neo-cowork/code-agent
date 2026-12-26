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

## Rework

PR #5404 continued at `62e9015e96b4ef6c19305b2690f94bb41af43c3e`. The fetched rework baseline was `origin/main` at `9e125c91a2b3ff9340c52b7e68ba8d9c748b0287`. Test move commit `9f3f05fdc8b1c2b8c34943713307d83ddb116542`. The collector binds the evidence commit.

GitHub job metadata for run 51907172195, job 160485719130, identified **step 32, Script gates (vitest tests/scripts)**. Both `gh run view 51907172195 --job 160485719130 --log-failed` and the jobs/logs API returned `Forbidden` on the download. The supplied excerpt and local reproduction agree.

```text
 FAIL  tests/scripts/a11yAxeRatchet.test.ts > axe e2e wiring > 当前全部 47 个 spec 走自动 fixture，配置统一挂聚合 reporter (initial run, 1st retry)
AssertionError: expected [ 'app.spec.ts', …(47) ] to have a length of 47 but got 48
 ❯ tests/scripts/a11yAxeRatchet.test.ts:189:23
##[error]Process completed with exit code 1.
```

The new top-level spec made 48 files against the required 47 and imported Playwright directly. The entire test body moved unchanged to `tests/e2e/secondary-pages-layout.spec.ts`, where the existing `./fixtures/axeTest` import runs automatic axe and geometry checks. The old standalone path in earlier results is historical. No product code, gate numbers, rules, or assertions changed in rework.

```sh
node scripts/ci/vitest-with-flake-ledger.mjs --job "Script gates (vitest tests/scripts)" -- npx vitest run tests/scripts --retry=1
```

The workflow command reproduced the count failure before the move. It passed the affected suite after the move. The whole command exited 1 locally both times. The initial run also encountered file modes, missing bundled Chromium, timing and hook failures. The rerun used umask 022 and system Chromium 156.0.8078.79 via Playwright cache links. No browsers were downloaded.

```text
Before
 Test Files  7 failed | 151 passed | 2 skipped (160)
      Tests  9 failed | 1506 passed | 30 skipped (1545)
After
 ✓ tests/scripts/a11yAxeRatchet.test.ts (11 tests) 2709ms
 Test Files  4 failed | 154 passed | 2 skipped (160)
      Tests  5 failed | 1519 passed | 21 skipped (1545)
AssertionError: expected 384 to be 420 // Object.is equality
TestTimeoutError: Test timed out in 30000ms.
TestTimeoutError: Test timed out in 30000ms.
AssertionError: row 1 (backchannel/backchannel-13) arm qwen: |deviation| 176.3711ms (offset 286.3711ms, playedMs 110ms) exceeds max-start-skew-ms 100ms
Error: page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR
```

The managed Chromium policy blocks the nightly report's local file URL. The web server packaging test copied a checkout file with mode 0600 instead of 0644. Both retired-case tests timed out and audio replay exceeded its 100 ms timing bound. After restoring the bootstrap file's normal 0644 mode locally, without changing its contents, I ran the following diagnostic.

```text
npx vitest run --maxWorkers=1 tests/scripts/evalRetiredCases.test.ts tests/scripts/liveScreenSpike/replayArmsVerify.test.ts tests/scripts/esbuildExecutableArtifacts.test.ts --retry=1
AssertionError: row 2 (bystander/bystander-05) arm qwen: |deviation| 203.1079ms (offset 298.1079ms, playedMs 95ms) exceeds max-start-skew-ms 100ms
 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 13 passed (14)
```

The packaging and retired-case tests passed serially. Audio timing remained red on a different row. Neither the replay code nor its timing limit was changed.

## 验收条件对照

The renderer command for ①–⑤ was `npx vitest run --maxWorkers=2 tests/renderer/components/LibraryPanel.test.tsx tests/renderer/components/libraryItemModel.test.ts`.

> ① `LibraryPanel.tsx` consumes existing `getPublishInfo` / `standingRefresh` data and shows localized auto-update frequency and last updated time in both list and detail views.

Passed. English and Chinese component cases check the daily label and formatted timestamp in both views.

> ② On refresh failure, Library shows the localized "update failed · previous version kept" badge, opening the artifact still opens the previous usable version, and detail view lets the user edit the update instruction or disable auto-update.

Passed. The component cases verify the retained file path passed to preview, the warning, instruction save and disabling. The browser case exercises save, reopen and disable with controlled IPC responses.

> ③ Reverse check: ordinary artifacts without standing refresh render identically to before with no extra badges or broken actions.

Passed. Ordinary rows retain four actions and the original preview target with no refresh control.

> ④ Automated tests cover ①–③ in both zh and en (plus headless Playwright check with pre-installed Chromium if web build runs). Reverse mutation: strip the `standingRefresh` badge/failure rendering in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed for the affected tests. See the new mutation run below and the browser result. The full scripts run is separately qualified above.

> ⑤ Expected gain: Users can tell at a glance in Library which artifacts auto-update, when they last refreshed, and whether any refresh failed while preserving the previous version, proven by `LibraryPanel` component tests.

Passed. The component cases render active, failed and ordinary rows together in both locales and check the visible status and detail actions.

## 反向变异

Backed up `LibraryStandingRefresh.tsx`, removed the frequency and failure JSX at lines 33–42 and ran the renderer command above. Restored the backup, checked byte equality with `cmp`, and repeated the same command.

```text
TestingLibraryElementError: Unable to find an element with the text: 自动更新 · 每天. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: 更新失败 · 已保留上一版. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: Auto-update · Daily. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
TestingLibraryElementError: Unable to find an element with the text: Update failed · previous version kept. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 33 passed (37)
Restored
 Test Files  2 passed (2)
      Tests  37 passed (37)
```

## Acceptance self-check

```text
npm run typecheck (exit 0)
> node node_modules/typescript7/bin/tsc --noEmit

npx vitest run tests/unit/cron/artifactStandingRefresh.test.ts tests/unit/cron/artifactStandingRefreshSettlement.test.ts tests/unit/shared/artifactStandingRefresh.test.ts
 Test Files  3 passed (3)
      Tests  48 passed (48)

npx vitest run tests/scripts/a11yAxeRatchet.test.ts --retry=1
 Test Files  1 passed (1)
      Tests  11 passed (11)

npx eslint (seven files, exit 0, no output)
src/renderer/components/features/knowledge/LibraryPanel.tsx
src/renderer/components/features/knowledge/LibraryStandingRefresh.tsx
src/renderer/components/features/knowledge/libraryItemModel.ts
src/renderer/i18n/library.ts
tests/renderer/components/LibraryPanel.test.tsx
tests/renderer/components/libraryItemModel.test.ts
tests/e2e/secondary-pages-layout.spec.ts

node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] 汇总：files=19/19 targets=110/110
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/secondary-pages-layout.spec.ts -g 'shows refresh and rollback status'
  ✓  1 tests/e2e/secondary-pages-layout.spec.ts:166:1 › shows refresh and rollback status and lets users manage refresh from Library (54.4s)
  1 passed (3.1m)
Scans: 1; rules with violations: 3; violating nodes: 5.

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=d694f760-f708-40c2-9072-f50c26941271
```

The automatic scan reported three color-contrast nodes, one document-title and one select-name. The affected case passed with the automatic fixture. The broader Swarm browser suite was not repeated for this test-only move. The fast gate stopped at the private evaluation answer tree (`code-agent-private-archive/eval`). The skipped downstream stages match the earlier Cloud fast-gate exception.

证据档位：static-contract + hermetic-protocol + fault-injection.

## 任务书缺什么、我假设了什么

The workflow metadata supplied the step name missing from the excerpt. The existing secondary-page suite already covers Library navigation, so it hosts the unchanged case. The timestamp, rollback and IPC interpretations in the original implementation decisions still apply. Only the affected browser case was selected. The full smoke command still needs a green result on a runner supporting the nightly report's local file navigation.

## Rework r2 (2026-12-26)

G1 · Supplements ledger acceptance line 4. I continued PR #5404 at `8cc7ab23bd7b863af7e38a1e859fcfde9df31acc` without merging or rebasing. This round adds evidence only. The collector reports green smoke, full and unit shards on that parent. Those are separate from the local results below.

### Real server and data

I built the parent with `npm run build:web` and `npm run build:renderer`, then ran `node dist/web/webServer.cjs` on loopback with fresh home and data directories, E2E local sign-in and renderer hot updates disabled. Playwright 1.60.0 used system Chromium 156.0.8078.79 at 1440 × 930. No request interception, stubbed responses, database writes or manual failure markers. I used authenticated app domain actions for setup and readback, then clicked the Library controls for preview, save and disable. I switched language through `settings/set`.

- I registered three real files in the global Library through `library/addItem` as artifacts, keeping their actual paths. The ordinary meeting notes had no job.
- For the weekly dashboard I used `cron/createJob` with standing refresh metadata and a local Python action that reads regional orders and revenue from CSV and rewrites the HTML table and total. I added a fourth region and called `cron/triggerJob`. The file changed. I then used `cron/saveArtifactRefresh` on the same job ID to set the continuing agent instruction before capture. The host retained the real execution time. This proves a successful local dashboard update, without claiming successful remote inference.
- For the daily project report I used `buildStandingRefreshJobInput` and `cron/createJob`. The first run left no reply or change. During a second real `cron/triggerJob`, a file watcher verified the new host snapshot against the original SHA-256 and truncated only the isolated working report to simulate an interrupted write. The model was unreachable. The host detected the empty file, restored the snapshot and recorded the failure. The outer execution status was `completed` with `notDone: true`. The artifact result is in `lastRefreshFailed`. Clicking the report title opened the formatted previous report with 18 stores, 90% coverage and a reduction from 42 to 31 seconds.
- After saving the new report instruction I reloaded the app, reopened Library and the editor and asserted the full textarea value. I disabled the same job, reloaded again and checked that its detail control was gone. Both stored records below come from fresh `cron/listJobs` calls. The job ID and instruction persist, while the disabled job has no next run.

### Raw runtime results

```text
Dashboard SHA-256 before  9c0c80eac7d903623bf8249aa24037a070d56b96be941f5583ddb3f1ea063276
Dashboard SHA-256 after  419eadcdbb9805930e594fb95dc3b54d9fce24e27035a4e76e893d9a3d3d92fa
Report SHA-256 before  e6589ecb2abb5b33d6e0e5765ea6e5088fcf1eb4277dbeae3ebf6c0a1d71fd0e
Report SHA-256 interrupted  e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
Report SHA-256 after host rollback  e6589ecb2abb5b33d6e0e5765ea6e5088fcf1eb4277dbeae3ebf6c0a1d71fd0e
error: 'getaddrinfo EAI_AGAIN api.longcat.chat',
```

Dashboard `cron/triggerJob`

```json
{
  "success": true,
  "data": {
    "id": "3753b484-ca0a-4673-aec9-54a0cf0fbe8b",
    "jobId": "af97f0c9-8df3-4328-9361-ef6a980c9079",
    "runsOn": "local",
    "status": "completed",
    "scheduledAt": 1798294232662,
    "startedAt": 1798294232662,
    "retryAttempt": 0,
    "result": {
      "stdout": "",
      "stderr": ""
    },
    "completedAt": 1798294232859,
    "duration": 197
  }
}
```

Report `cron/triggerJob` during the interrupted write

```json
{
  "success": true,
  "data": {
    "id": "04c16eee-398b-4412-812e-5536e32cb162",
    "jobId": "3929b5cd-e27c-4953-9858-647facb5cca8",
    "runsOn": "local",
    "status": "completed",
    "scheduledAt": 1798294253402,
    "startedAt": 1798294253402,
    "retryAttempt": 0,
    "sessionId": "session_1798294253408_7d421c3e",
    "result": {
      "agentType": "default",
      "prompt": "You are maintaining the file artifact at \"/tmp/lib-r2/reports/项目进展.md\" (working directory: /tmp/lib-r2/reports).\n1. Read the current content of that exact file.\n2. Apply this standing instruction: 根据门店验收记录更新升级进度、未解决的问题和下周安排。\n3. Write the updated result back to the SAME file at \"/tmp/lib-r2/reports/项目进展.md\", overwriting it in place.\nNever create a new file and never write the result to any other path; the artifact must stay at this exact path.",
      "sessionId": "session_1798294253408_7d421c3e",
      "digest": {
        "artifacts": [],
        "notDone": true
      },
      "urgency": "fyi"
    },
    "completedAt": 1798294284397,
    "duration": 30995
  }
}
```

Pre-edit `workspace/getPublishInfo` for 销售周报.html

```json
{"success":true,"data":{"publishState":{"kind":"draft"},"publishedVersions":[],"standingRefresh":{"jobId":"af97f0c9-8df3-4328-9361-ef6a980c9079","enabled":true,"cadence":"weekly","instruction":"根据销售明细汇总各区域订单数和销售额，更新本周看板。","schedule":{"type":"cron","expression":"0 9 * * 1"},"lastRunAt":1798294232662}}}
```

Pre-edit `workspace/getPublishInfo` for 项目进展.md

```json
{"success":true,"data":{"publishState":{"kind":"draft"},"publishedVersions":[],"standingRefresh":{"jobId":"3929b5cd-e27c-4953-9858-647facb5cca8","enabled":true,"cadence":"daily","instruction":"根据门店验收记录更新升级进度、未解决的问题和下周安排。","schedule":{"type":"cron","expression":"0 9 * * *"},"lastRunAt":1798294253402,"lastRefreshFailed":{"at":1798294284380,"reason":"refreshed file is empty"}}}}
```

Pre-edit `workspace/getPublishInfo` for 会议纪要.md

```json
{"success":true,"data":{"publishState":{"kind":"draft"},"publishedVersions":[]}}
```

Stored job after save

```json
{
  "id": "3929b5cd-e27c-4953-9858-647facb5cca8",
  "name": "更新 项目进展.md",
  "scheduleType": "cron",
  "schedule": {
    "type": "cron",
    "expression": "0 9 * * *"
  },
  "action": {
    "type": "agent",
    "agentType": "default",
    "prompt": "You are maintaining the file artifact at \"/tmp/lib-r2/reports/项目进展.md\" (working directory: /tmp/lib-r2/reports/).\n1. Read the current content of that exact file.\n2. Apply this standing instruction: 根据门店验收记录更新覆盖率，列出尚未验收的门店和预计完成日期。\n3. Write the updated result back to the SAME file at \"/tmp/lib-r2/reports/项目进展.md\", overwriting it in place.\nNever create a new file and never write the result to any other path; the artifact must stay at this exact path."
  },
  "runsOn": "local",
  "runCount": 2,
  "enabled": true,
  "tags": [
    "artifact-refresh"
  ],
  "metadata": {
    "artifactRefresh": {
      "path": "/tmp/lib-r2/reports/项目进展.md",
      "instruction": "根据门店验收记录更新覆盖率，列出尚未验收的门店和预计完成日期。",
      "cadence": "daily",
      "lastRefreshFailed": {
        "at": 1798294284380,
        "reason": "refreshed file is empty"
      }
    }
  },
  "createdAt": 1798294209075,
  "updatedAt": 1798294345877,
  "nextRunAt": 1798362000000
}
```

Stored job after disable

```json
{
  "id": "3929b5cd-e27c-4953-9858-647facb5cca8",
  "name": "更新 项目进展.md",
  "scheduleType": "cron",
  "schedule": {
    "type": "cron",
    "expression": "0 9 * * *"
  },
  "action": {
    "type": "agent",
    "agentType": "default",
    "prompt": "You are maintaining the file artifact at \"/tmp/lib-r2/reports/项目进展.md\" (working directory: /tmp/lib-r2/reports/).\n1. Read the current content of that exact file.\n2. Apply this standing instruction: 根据门店验收记录更新覆盖率，列出尚未验收的门店和预计完成日期。\n3. Write the updated result back to the SAME file at \"/tmp/lib-r2/reports/项目进展.md\", overwriting it in place.\nNever create a new file and never write the result to any other path; the artifact must stay at this exact path."
  },
  "runsOn": "local",
  "runCount": 2,
  "enabled": false,
  "tags": [
    "artifact-refresh"
  ],
  "metadata": {
    "artifactRefresh": {
      "path": "/tmp/lib-r2/reports/项目进展.md",
      "instruction": "根据门店验收记录更新覆盖率，列出尚未验收的门店和预计完成日期。",
      "cadence": "daily",
      "lastRefreshFailed": {
        "at": 1798294284380,
        "reason": "refreshed file is empty"
      }
    }
  },
  "createdAt": 1798294209075,
  "updatedAt": 1798294361854
}
```

## Screenshot self-check

I opened each image and checked language, internal and tool names, absolute paths, raw Markdown, clipping and overlap. The folder name `reports` and file extensions are user data. The existing Library search hint ends at the input edge in both languages. It is outside the refresh UI.

| Image | Visual review |
| --- | --- |
| [a · Chinese list](N-LIBRARY-REFRESH-STATUS/list-zh.png) | Weekly time, daily warning and ordinary notes are readable together. Only the search hint issue above. |
| [a · English list](N-LIBRARY-REFRESH-STATUS/list-en.png) | English status text wraps intact. Chinese filenames and the saved Chinese job title are data. The sidebar shortens the job title with an ellipsis. The search hint also ends early. No other findings. |
| [b · Weekly detail](N-LIBRARY-REFRESH-STATUS/weekly.png) | Frequency and time agree with the row. Both controls fit. Only the search hint issue. |
| [c · Failed detail](N-LIBRARY-REFRESH-STATUS/failure.png) | Warning, last attempt and controls are fully visible. Only the search hint issue. |
| [d · Restored preview](N-LIBRARY-REFRESH-STATUS/preview.png) | Rendered headings, list and next steps match the original. No issues in any checked category. |
| [e · Reopened instruction](N-LIBRARY-REFRESH-STATUS/instruction.png) | Full saved sentence, save and cancel are visible. Only the search hint issue. |
| [f · After disable](N-LIBRARY-REFRESH-STATUS/disabled.png) | Report remains available without refresh controls. Weekly time remains visible. Only the search hint issue. |

### Local verification for r2

```text
npm run typecheck (exit 0)
> node node_modules/typescript7/bin/tsc --noEmit

npx vitest run --maxWorkers=2 tests/renderer/components/LibraryPanel.test.tsx tests/renderer/components/libraryItemModel.test.ts
 Test Files  2 passed (2)
      Tests  37 passed (37)

npm run verify:browser-runtime (exit 0)
Chromium 156.0.8078.79 built on Debian GNU/Linux 13 (trixie)
One-off headless Playwright captures, 7 PNGs, zh/en, exit 0

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=45953ea7-b5cb-48cd-babc-19eb3615e82a
```

The private evaluation answer tree is unavailable. The downstream stages listed under Cloud fast-gate exception did not run in this gate. This evidence-only round changes no product code, tests, gate counts or model-visible prompts. The earlier reverse mutation, lint, design checks and affected browser spec above still apply. I did not repeat full Swarm locally. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. No receipt was edited.

## Acceptance self-check

- [x] ① Both languages show the schedule and time. See the two list images, weekly detail and matching dashboard response.
- [x] ② The failed detail, three report hashes, rendered preview, reopened instruction and two stored job records prove rollback, access, edit and disable.
- [x] ③ The notes response omits standing refresh. Both list captures and the four-button browser assertion confirm ordinary actions remain.
- [x] Expected gain: 在资料库一眼看清哪些文档/看板在自动更新、是否最新、有没有更新失败 — ⑤ See both list images and the three matching host responses. The time represents the last recorded run or failed attempt.
- [x] ④ See the 37 passing focused tests, the earlier 反向变异 red and restored results, and the seven real-server captures above.

### R2 assumptions

The build instructions specify the tracked evidence document and leave its image subdirectory open. I used the adjacent ticket directory. The supplied ledger excerpt quotes only the expected gain, so the other checks follow the verbatim criteria in 验收条件对照. I found no defect caused by the refresh UI on this path.
