# N-P3-1225-CRONTEMPLATES-TS-F16F67-SYSTEMIC evidence

Acceptance baseline `b981235e38af72d19d49979ce1bca08815a0c57d`, fetched as `origin/main` at the start of the run.

> ① FB-3033: Morning-triage restate card ("what it checks" row) shows concise plain-language copy in zh and en without verbatim prompt text, without raw `IM` in Chinese UI, and without placeholder syntax.

The pending and saved cards both use `buildSavedRoutineRestateRows`. It selects the summary in the current UI language for the shipped morning-triage prompts, with and without a bound role. The matching also recognizes the prior read-only sentence in saved role-bound prompts. The prompts sent to the agent are unchanged. Exact matching preserves custom goals, including edited morning-triage prompts. Existing entry points still decide when each card appears.

> ② FB-6173: Audit `exempt` vs `todo` baseline accounting in the ratchet scripts, document exact findings on `origin/main`, and fix any remaining discrepancy at the shared source.

The fetched JSON uses schema 2, scope 4 and has 433 keys, representing 443 literal occurrences. There are 403 `todo` keys with 413 occurrences and 30 `exempt` keys with 30 occurrences. `parseBaseline` validates statuses and requires a reason on `exempt` only. `checkCommitted` rejects conversion of existing `todo` debt into an exemption. `writeBaseline` preserves the status and reason of matching keys, updates occurrence counts and omits keys with zero remaining matches.

The baseline's stored accounting was already correct. The reporting gap reproduced on the fetched script. A stale `todo` and a stale `exempt` both emitted the same status-free diagnostic, while an update printed only the number of keys left. The shared CLI now identifies the status of each stale entry and reports the number of deleted occurrences for each status after an update. The fixture removes two `todo` occurrences and one of two `exempt` occurrences, then verifies the surviving exemption retains its status and reason. The baseline JSON is unchanged. The separate legacy literal ratchet uses per-file counts with optional reasons and does not consume the expanded status-bearing JSON.

> ③ Automated tests cover morning-triage restate row rendering in zh and en (and ratchet accounting if modified); run headless Playwright check with pre-installed Chromium if web build is exercised.

> ④ Reverse mutation: revert the restate summary fix in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

> ⑤ Expected gain: Users reviewing a morning-triage schedule see plain-language intent instead of raw prompt instructions and internal placeholders, proven by renderer tests on the restate card.

The renderer tests assert the visible “what” row and check the entire card for raw abbreviations and placeholder markup. The unit tests also cover role-bound prompts, a UI language different from the saved prompt language, and an edited goal. Playwright exercises the real automation sidebar and morning-triage template entry.

## Reverse mutation

Backed up the shared restate builder and expanded ratchet CLI, replaced both with their exact fetched baseline copies, and ran Vitest with the new tests still in place. The run exited 1. Both files were restored from backup before the green reruns.

```text
 FAIL  tests/scripts/rendererCjkExpandedRatchet.test.ts > renderer-cjk-expanded-ratchet > reports removed occurrences by status and preserves the surviving exemption
AssertionError: expected '[renderer-cjk-expanded-ratchet] ✗ 基线过…' to match /status=todo current=0 < baseline=2/
 FAIL  tests/renderer/components/cronSavedRoutineRestateView.test.tsx > morning-triage restate cards > shows plain-language intent before and after saving (zh)
AssertionError: expected '请汇总我从昨晚到现在的未读邮件、即时消息和日历变动，给我一份晨间分诊。先盘…' to be '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。' // Object.is equality
 FAIL  tests/renderer/components/cronSavedRoutineRestateView.test.tsx > morning-triage restate cards > shows plain-language intent before and after saving (en)
AssertionError: expected 'Please give me a morning triage of my…' to be 'Review unread emails, chat messages, …' // Object.is equality
 FAIL  tests/renderer/components/cronSavedRoutineRows.test.ts > morning-triage restate summary > localizes a saved zh prompt for the en UI
AssertionError: expected '请汇总我从昨晚到现在的未读邮件、即时消息和日历变动，给我一份晨间分诊。先盘…' to be 'Review unread emails, chat messages, …' // Object.is equality
 FAIL  tests/renderer/components/cronSavedRoutineRows.test.ts > morning-triage restate summary > localizes a saved en prompt for the zh UI
AssertionError: expected 'Please give me a morning triage of my…' to be '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。' // Object.is equality
 Test Files  3 failed | 1 passed (4)
      Tests  5 failed | 72 passed (77)
```

The fetched ratchet printed these two stale fixture entries without a status.

```text
"[renderer-cjk-expanded-ratchet] ✗ 基线过期：[\"src/renderer/components/Pair.ts\",\"pair\",\"\\\"例外\\\"\"] current=1 < baseline=2 请用 --update-baseline
基线过期：[\"src/renderer/components/Pair.ts\",\"pair\",\"\\\"待办\\\"\"] current=0 < baseline=2 请用 --update-baseline
```

## Cloud checks

- `npm run typecheck` exited 0 with no diagnostics.
- `npx vitest run --maxWorkers=2 tests/renderer/components/cronSavedRoutineRows.test.ts tests/renderer/components/cronSavedRoutineRestateView.test.tsx tests/unit/cron/cronTemplatesEn.test.ts` passed.
  - `Test Files  3 passed (3)`
  - `Tests  63 passed (63)`
- The existing featured-template suite passed. `Test Files  1 passed (1)`, `Tests  7 passed (7)`.
- `npx eslint <changed TS, TSX and MJS files>` exited 0 with no diagnostics.
- `node scripts/check-design-system.mjs` reported `✓ 设计系统门通过`.
- `node scripts/renderer-cjk-literal-ratchet.mjs` reported `files=19/19 targets=110/110` and `✓ 等于基线，通过（未新增）`.
- `node scripts/attention-budget-ratchet.mjs` reported `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`.
- `node scripts/check-copy.mjs` reported `[check-copy] ✓ 文案门通过`.
- `npm run gates:fast` stopped at `inputs` with `✗ gates:fast FAILED: FAIL: private inputs missing`. Neither checkout-relative `code-agent-private-archive/eval` candidate was present. The stop came before the private answer-side check and subsequent fast-gate stages, so the private archive and the remaining stages require downstream CI.
- Initial dependency installation failed on `getaddrinfo EAI_AGAIN api.nuget.org` from the ONNX postinstall. The repository's Cloud bootstrap using `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system` completed. The local bootstrap also installed the separate web API dependencies.
- `npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts --channel chrome --require-system-chrome` exited 0 and found `/usr/bin/chromium` (Chromium 156). No browser download.
- `npm run build:web` completed in the Playwright web server command. `npm run build:renderer` completed separately with `✓ built in 47.95s` after the combined build and startup reached the harness timeout. The separate startup exposed a missing Linux `pty.node` from the script-free install. `npm rebuild node-pty` and a native module load check resolved it.
- `npx playwright test --config .reports/p3-1225/playwright.config.ts tests/e2e/cronEditorFooterVisible.spec.ts --grep 'morning triage'` reported `1 passed (34.7s)`. The local config reused the repository's E2E settings, started the built web server and pointed headless Playwright at the system Chromium binary.
- `npx vitest run --maxWorkers=2 --testTimeout=120000 tests/scripts/rendererCjkExpandedRatchet.test.ts` passed. `Test Files  1 passed (1)`, `Tests  14 passed (14)`. The first run passed 13 tests and timed out on the existing subprocess-heavy ratchet-down test at the default 30-second limit during concurrent builds. The rerun used only a CLI timeout override.
- `git diff --check origin/main` passed. The longest edited file is 566 lines.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## Rework

Resumed PR #5399 at `3f352f486e8189d62804bccaa28112aac53ae2ba`. The rework baseline is the initial fetch of `origin/main` at `9e125c91a2b3ff9340c52b7e68ba8d9c748b0287`. The preceding results describe the original run.

I read the [shard 4/6 job log](https://github.com/neo-cowork/code-agent/actions/runs/51906599990/job/160482461175) before inspecting the code. GitHub Actions failed during action preparation, before checkout or Vitest. No test file, test name or assertion failed. The runner logged two backoffs and then these errors.

```text
2026-12-26T06:11:07.8726212Z ##[error]Action 'https://codeload.github.com/actions/download-artifact/tar.gz/d3f86a106a0bac45b974a628896c90dbdf5c8093' download has timed out. Error: The request was canceled due to the configured HttpClient.Timeout of 100 seconds elapsing.
2026-12-26T06:11:07.8740165Z ##[error]Failed to download archive 'https://codeload.github.com/actions/download-artifact/tar.gz/d3f86a106a0bac45b974a628896c90dbdf5c8093' after 3 attempts.
```

Both revisions request `actions/download-artifact@v4` in the unit job. `git diff origin/main...HEAD -- .github/workflows/swarm-ci.yml` was empty. No PR code runs during the runner's archive download. From each checkout, `curl -sS --max-time 100 -o /dev/null -w '%{response_code} %{size_download} bytes\n'` against the exact URL above returned `200 1198533 bytes`. This checks local availability only. The timeout did not reproduce here. The conditional isolated failure and shard reruns had no failing file to target. I ran the cron suites below and left the workflow, prompt, product code and tests unchanged.

## 反向变异

Backed up `src/renderer/components/features/cron/savedRoutineRows.ts`, substituted the fetched main version using `git show`, ran `npx vitest run --maxWorkers=2 tests/renderer/components/cronSavedRoutineRestateView.test.tsx`, restored the backup, checked the file with `git diff --exit-code` and repeated the identical command. Red exited 1 and green exited 0. Neither run skipped tests.

```text
 FAIL  tests/renderer/components/cronSavedRoutineRestateView.test.tsx > morning-triage restate cards > shows plain-language intent before and after saving (zh)
AssertionError: expected '请汇总我从昨晚到现在的未读邮件、即时消息和日历变动，给我一份晨间分诊。先盘…' to be '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。' // Object.is equality
 FAIL  tests/renderer/components/cronSavedRoutineRestateView.test.tsx > morning-triage restate cards > shows plain-language intent before and after saving (en)
AssertionError: expected 'Please give me a morning triage of my…' to be 'Review unread emails, chat messages, …' // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 17 passed (19)

 Test Files  1 passed (1)
      Tests  19 passed (19)
```

## 验收条件对照

> ① FB-3033: Morning-triage restate card ("what it checks" row) shows concise plain-language copy in zh and en without verbatim prompt text, without raw `IM` in Chinese UI, and without placeholder syntax.

**FB-3033 fixed.** The paired card test checks the exact localized row and rejects both standalone `IM` and any angle-bracket token, including `未读取：<来源>`, across each card. The diff in `cronTemplateData.ts` adds only the two summaries. The execution instructions still require naming each unread source and prohibit treating a read failure as an empty morning.

> ② FB-6173: Audit `exempt` vs `todo` baseline accounting in the ratchet scripts, document exact findings on `origin/main`, and fix any remaining discrepancy at the shared source.

**FB-6173 fixed in the shared CLI.** I grouped the fetched `scripts/ci/renderer-cjk-expanded-baseline.json` entries by status and summed `count ?? 1`. Schema 2, scope 4 has 403 todo keys (413 occurrences) and 30 exempt keys (30 occurrences). The JSON matches the branch byte for byte. On main the stale diagnostic at `scripts/ci/renderer-cjk-expanded-ratchet.mjs:415-416` omits status and the update reports only the remaining key total. The branch sums `entry.count - current` by stored status. The fixture checks a complete removal and a partial reduction, including the preserved exemption reason.

> ③ Automated tests cover morning-triage restate row rendering in zh and en (and ratchet accounting if modified); run headless Playwright check with pre-installed Chromium if web build is exercised.

The three-file run below covers the row builder, both rendered cards and English template generation. The ratchet fixture and headless Chromium check are listed separately.

> ④ Reverse mutation: revert the restate summary fix in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The fresh negative control in §反向变异 failed only the two language cases. All 19 passed after restoration.

> ⑤ Expected gain: Users reviewing a morning-triage schedule see plain-language intent instead of raw prompt instructions and internal placeholders, proven by renderer tests on the restate card.

In both languages the pending and saved values match the same short sentence about unread mail, messages and calendar changes since last night, grouped by urgency. The renderer test also checks that the action still receives the generated prompt.

## Acceptance self-check

The runs overlap. Each result below is independent. Successful test summaries with no skips shown have zero failures and zero skips.

- `npm run typecheck` exited 0. `node node_modules/typescript7/bin/tsc --noEmit` emitted no diagnostics.
- `npx eslint $(git diff --name-only origin/main...HEAD | grep -E '\.(tsx?|mjs)$')` exited 0 with no diagnostics on the nine code and test files.
- `node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs` passed all four checks.

```text
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] 汇总：files=19/19 targets=110/110
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

- `npm run gates:fast` exited 1 at the first stage. Both relative candidates for `code-agent-private-archive/eval` in `src/host/testing/answerSide.ts` are absent. The private answer-side check and all later stages of this invocation remain unrun. PR #5399 stays in draft for downstream verification.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=7f2796cc-39cd-4d67-8fde-02701ae4afa9
```

### Targeted rechecks

```text
npx vitest run --maxWorkers=2 tests/renderer/components/cronSavedRoutineRows.test.ts tests/renderer/components/cronSavedRoutineRestateView.test.tsx tests/unit/cron/cronTemplatesEn.test.ts
 Test Files  3 passed (3)
      Tests  63 passed (63)

npx vitest run --maxWorkers=2 --testTimeout=120000 tests/scripts/rendererCjkExpandedRatchet.test.ts
 Test Files  1 passed (1)
      Tests  14 passed (14)

npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts --channel chrome --require-system-chrome
  - Chrome executable: /usr/bin/chromium
npx playwright test --config .reports/rework5399/playwright.config.ts tests/e2e/cronEditorFooterVisible.spec.ts --grep 'morning triage'
  1 passed (1.2m)
```

The temporary Playwright config inherited the repository config, resolved the test directory and reporter fixtures from `tests/e2e`, allowed 420 seconds for the web build and startup, and used the installed Chromium headlessly with video off. The first config load could not resolve `./fixtures/axeReporter.ts`. Linking the fixture directory restored the reporter before running the test. Axe reported 12 color-contrast nodes, one document-title and one select-name finding. The test passed but this does not establish accessibility compliance.

### Cron regression checks

The detached main checkout used the same installed dependencies. Its run includes two renderer files in addition to the unit directory, which accounts for the different file totals.

```text
origin/main
npx vitest run --maxWorkers=2 tests/unit/cron tests/renderer/components/cronSavedRoutineRestateView.test.tsx tests/renderer/components/cronSavedRoutineRows.test.ts
 Test Files  114 passed (114)
      Tests  1700 passed (1700)

PR #5399
npx vitest run tests/unit/cron
 Test Files  112 passed (112)
      Tests  1654 passed (1654)

npx vitest run --maxWorkers=2 $(git ls-files tests/renderer/components | grep -Ei 'cron.*\.test\.tsx?$')
 FAIL  tests/renderer/components/sidebarSessionItem.cronRunStatusLine.test.tsx > 定时运行行的终态标签走状态行
 Test Files  1 failed | 98 passed (99)
      Tests  1372 passed | 7 skipped (1379)
```

The sidebar suite failed in browser setup with `Error: browserType.launch: Executable doesn't exist` for the missing Playwright headless shell. I set `PLAYWRIGHT_BROWSERS_PATH` to a temporary directory and linked its `chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell` to `/usr/bin/chromium`. No browser download, test edits or exclusions.

```text
npx vitest run tests/renderer/components/sidebarSessionItem.cronRunStatusLine.test.tsx
 Test Files  1 passed (1)
      Tests  7 passed (7)

npx vitest run --maxWorkers=2 $(git ls-files tests/renderer/components | grep -Ei 'cron.*\.test\.tsx?$')
 Test Files  99 passed (99)
      Tests  1379 passed (1379)
```

## 任务书缺什么、我假设了什么

- The supplied job had a setup failure. I used the archive request on both checkouts and cron regression runs for comparison. No local Vitest command exercises GitHub runner preparation. I did not run the full CI shard or the unrelated swarm browser scenarios.
- I selected every tracked component test with `cron` anywhere in the filename, case-insensitively, including sidebar tests. I used the specific morning-triage Playwright scenario for the PR's UI path. The rework itself changes only evidence.
- Plain `npm ci --replace-registry-host=always` failed in ONNX postinstall with `getaddrinfo EAI_AGAIN api.nuget.org`. Early Vitest launches before dependency recovery stopped with `ERR_MODULE_NOT_FOUND` for Vite and ran zero tests. I used the Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always`, the corresponding `--prefix vercel-api` install, `npm run rebuild-native:system` and `npm rebuild node-pty`. All quoted test results come from the restored installation.
- The latest build instructions bind evidence to the pushed commit in the collector. No self-referential completion marker is included.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
