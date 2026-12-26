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
