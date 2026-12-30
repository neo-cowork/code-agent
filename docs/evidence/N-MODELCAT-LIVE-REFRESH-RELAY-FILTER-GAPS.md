# N-MODELCAT-LIVE-REFRESH-RELAY-FILTER-GAPS

Acceptance baseline is the fetched `origin/main` commit `b981235e38af72d19d49979ce1bca08815a0c57d`. The Cloud checkout uses Node v24.22.3.

## Acceptance

> ① Filter non-chat IDs (`google/lyria-4`, `google/lyria-3-pro-preview`, `google/gemini-nano-banana-3`, `google/gemini-nano-banana-3:batch`, `google/gemini-3.1-flash-lite-image:batch`, `openai/gpt-5.4-image-2`, `google/gemini-omni-1.1-flash`, `google/gemini-omni-1.2-flash`) out of both live and cached discovery results; classification is identical with or without `:batch`/`:free`/`:tee` suffixes.

The host regression covers the mixed live listing and a disk cache populated with previously persisted non-chat entries, including all three suffix variants. The capability regression also compares inference through the discovery parser.

> ② Keep normal chat models plus `openrouter/auto`, `openrouter/auto-code`, `openrouter/auto-beta`, and `qwen/qwen3.8-omni-flash` selectable with zero false exclusions.

The tests compare the complete ordered list of surviving IDs with the expected chat list. The mixed relay fixture includes Gemini and OpenAI text chat, the three OpenRouter routers, and Qwen Omni with and without a suffix.

> ③ Relay family filtering matches `z-ai/glm-*` and `~z-ai/glm-*` for `glm`-named relays and matches `~vendor/` aliases for `openai`, `gemini`, `deepseek`, `moonshot`, and `grok` without leaking other vendors; document the `bytedance-seed/` mapping decision.

The mixed listing checks the exact family result for each vendor, including Claude. The existing Volcengine/Doubao matchers accept `volcengine/` and bare `doubao-` IDs. They exclude `bytedance-seed/seed-2-1-turbo`, `seed-2.0-lite` and `seed-2.0-mini`. The neutral relay keeps all three. The checked-in baseline has no mapping for these Seed IDs, so this change preserves the existing Volcengine/Doubao scope. The mixed-list regression records that behavior.

> ④ Automated tests cover items ①–③ and verify picker/Settings filtering (including Playwright headless web check with pre-installed Chromium if web build runs cleanly). Reverse mutation: revert the colon-suffix or `z-ai/` matcher fix in a backed-up copy, run targeted vitest to show raw red failure lines, restore from backup, and rerun to green.

Copied `provider.ipc.ts` into the ignored reports directory, removed the `z-ai` namespace alternative, ran the targeted suite, and restored the backup. Raw failure excerpt:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [] to deeply equal [ 'z-ai/glm-5.1', '~z-ai/glm-latest' ]
-   "z-ai/glm-5.1",
-   "~z-ai/glm-latest",
 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 42 passed (44)
```

> ⑤ Expected gain: Users connected to large model relays see only chat-capable models in the chat picker, and vendor-named relays (such as `glm`) list their matching models instead of appearing empty.

The picker and Settings read the filtered host catalog. A neutral relay retains its mixed-vendor chat options, and a named relay receives only its matching family.

## Local checks

- `npm run typecheck` exited 0.
- `npx vitest run --maxWorkers=2 tests/main/ipc/liveModelCatalog.test.ts tests/main/ipc/providerDiscoverModels.test.ts` restored green. `Test Files  2 passed (2)`, `Tests  44 passed (44)`.
- The same suite plus `modelSwitcher.liveCatalogRefresh.test.tsx` and `modelSwitcher.emptyRetirement.test.tsx` passed. `Test Files  4 passed (4)`, `Tests  55 passed (55)`.
- `npx eslint <changed TypeScript files>` exited 0 with no diagnostics.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` exited 0. Host errors `current=146 baseline=146`, bridge messages `current=0 baseline=0`, static attention injections `current=86 baseline=86`, voice path `current=103 baseline=103 tolerance=±10%`.
- `npm run build:web` finished with `✓ Web Server → dist/web/webServer.bundle.cjs`. `npm run build:renderer` finished with `✓ built in 37.81s`.
- Headless Playwright ran the built web app against a loopback OpenAI-compatible relay using preinstalled `/usr/bin/chromium` (156.0.8078.79). The picker displayed the four relay chat options, Settings refreshed to five chat rows, and both views omitted all eight excluded IDs. `PASS Chromium web smoke: picker and Settings display chat IDs and omit all 8 non-chat IDs`. The local smoke driver and raw logs are under the ignored `.reports/modelcat-relay/` directory.
- The separately runnable provider symmetry, prompt version, hardcoded model, shell lint, direct app execution, shared/host boundary, and user-visible leak checks passed.
- `npm run gates:fast` stopped at `inputs` with `FAIL: private inputs missing`. Neither standard `code-agent-private-archive/eval` directory was present and no `NEO_EVAL_ANSWERS_DIR` supplied an archive. This blocks `check-casebank-answers.mjs --require-private` and prevented the fast gate from reaching its later checks. Receipt `ca3a05c5-15d2-4367-9586-5f2aacaa8b24`. The external harness did not run, so its availability was not assessed.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (built web app with a loopback relay)

## Rework r1 (2026-12-26)

Started at PR #5395 tip `2d8819017cafa9044ebf76ffc1074049920736a9`. Fetched baseline `origin/main` = `c28f9579136dc4ca913b4befc68a37386861d0bf`. No merge needed. Both findings accepted.

- I1 · `src/host/model/liveModelCatalog.ts:41` accepts the optional tilde on the Google namespace in the exclusion pattern. The shared live/cache predicate now rejects 16 media variants on a named Gemini relay with family filtering enabled.
- I2 · `src/host/ipc/provider.ipc.ts:280` restores the gateway path match from main for ordinary IDs. `src/shared/modelRuntime.ts:325` also recognizes /claude- within a path. The previous fixture treated other/claude-latest as foreign, contradicting this behavior. It is now an explicit positive gateway case. The negative alias case is ~other/claude-latest because only ~anthropic/ is a Claude latest namespace. Both provider name and explicit protocol are tested.

## 验收条件对照

The five verbatim criteria above apply to this run. Commands and counts follow below.

1. ① Live and seeded stale disk results match exactly for the original media list and the four ~google/ IDs crossed with empty, :batch, :free and :tee suffixes.
2. ② Both lists retain the exact expected chat IDs including the three routers, Qwen Omni and ~google/gemini-flash-latest.
3. ③ Mixed-family assertions cover the original aliases and gateway regression. The Seed decision above remains unchanged. The neutral listing keeps all three Seed IDs while Doubao and Volcengine exclude them.
4. ④ The host and renderer suites passed. The original built-app Chromium smoke above is prior evidence. This host-only rework did not rebuild the UI or rerun browser E2E.
5. ⑤ Exact-list assertions show that the named Gemini relay keeps its chat alias, GLM has both matching IDs and Claude retains gateway paths. No live third-party service was queried.

## 反向变异

Ran `npx vitest run --maxWorkers=2 tests/main/ipc/liveModelCatalog.test.ts tests/main/ipc/providerDiscoverModels.test.ts` at each step. With the new tests on the original host files the failures were

```text
 FAIL  tests/main/ipc/liveModelCatalog.test.ts > live model catalog cache via handleDiscoverModels > filters realtime and other non-chat models for custom-gemini on live and cached reads
AssertionError: expected [ [ '~google/lyria-4', …(16) ], …(1) ] to deeply equal [ …(2) ]
+     "~google/lyria-4:batch",
+     "~google/gemini-nano-banana-3:free",
+     "~google/gemini-omni-1.1-flash:tee",
+     "~google/gemini-omni-1.2-flash",
 FAIL  tests/main/ipc/providerDiscoverModels.test.ts > provider model discovery parsing > keeps gateway Claude models for custom-relay-claude
 FAIL  tests/main/ipc/providerDiscoverModels.test.ts > provider model discovery parsing > keeps gateway Claude models for custom-relay
AssertionError: expected [] to deeply equal [ 'bedrock/claude-latest', …(4) ]
-   "bedrock/claude-latest",
-   "aws/claude-latest",
-   "vertex/claude-latest",
-   "openrouter/claude-latest",
-   "other/claude-latest",
 Test Files  2 failed (2)
      Tests  3 failed | 44 passed (47)
```

Backed up both corrected files with cp, copied the original files back and removed the z-ai alternative. The same tests reproduced I1 and I2 plus the two GLM failures. Restored both fixed files with cp and reran.

```text
AssertionError: expected [ [ '~google/lyria-4', …(16) ], …(1) ] to deeply equal [ …(2) ]
AssertionError: expected [] to deeply equal [ 'z-ai/glm-5.1', '~z-ai/glm-latest' ]
AssertionError: expected [] to deeply equal [ 'bedrock/claude-latest', …(4) ]
 Test Files  2 failed (2)
      Tests  5 failed | 42 passed (47)
 Test Files  2 passed (2)
      Tests  47 passed (47)
```

## Acceptance self-check

- `npm run typecheck` exited 0. `> node node_modules/typescript7/bin/tsc --noEmit`
- Host command above passed 47/47. `npx vitest run --maxWorkers=2 tests/renderer/components/modelSwitcher.{liveCatalogRefresh,emptyRetirement}.test.tsx` returned `Test Files  2 passed (2)` and `Tests  11 passed (11)`. Total 58 passed, 0 failed, 0 skipped.
- `npx eslint $(git diff --name-only origin/main... -- '*.ts')` exited 0 with no diagnostics on all five PR TypeScript files. `git diff --check origin/main...` passed.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` exited 0.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

`npm run gates:fast` after the code commits stopped at the first gate.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=05a0c672-0635-46ba-9325-609f3d837c08
```

`scripts/gates-fast.mjs:259-261` could not resolve the private evaluation answer root. No later fast checks ran, including `scripts/ci/check-casebank-answers.mjs --require-private`. The Cloud exception applies. PR #5395 stays draft. No mini-only mq-gate or full Swarm CI result is claimed.

## 任务书缺什么、我假设了什么

Ordinary gateway paths follow main. Tilde-prefixed aliases require their own vendor namespace. No prompt content changed. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. Receipt generation belongs to the queue.

The initial npm install hit `getaddrinfo EAI_AGAIN api.nuget.org` in the ONNX install script. Used the Cloud bootstrap with `npm ci --ignore-scripts --replace-registry-host=always --prefer-offline` and `npm run rebuild-native:system`. The better-sqlite3 Node-API smoke passed.

证据档位：static-contract + hermetic-protocol + fault-injection

## Rework r2 (2026-12-26)

PR #5395 started at `9d7544ef8adfe94c8c1b9d090b7a8483320dcca9`. Fetched `origin/main` baseline `22d23ad8b856a0e53682ebb0aeef059a94531059`. No merge or rebase. The original verbatim criteria and r1 results above remain in place.

**Original replay pending.** The queue directory `N-MODELCAT-LIVE-REFRESH-orch-1202991` was unavailable. A filesystem search found neither `logs/openrouter-models.raw.json` nor `scripts/verify-scale.mjs` nor `mq-focus.py`. The mounted shared and library directories, fetched Git history, PR comments and artifact names for the branch's Actions runs yielded no copy or download link. No fleet-console connector was available. `gh repo view neo-cowork/fleet-console --json name` returned `GraphQL: Could not resolve to a Repository with the name 'neo-cowork/fleet-console'. (repository)`. The public models endpoint returned HTTP 403 and would not authenticate the historical snapshot. No private input was published.

The following counts are for a **synthetic** regression fixture. They do not establish membership of the collector's 490 IDs. With the original input mounted, run `OPENROUTER_RAW_CATALOG="$EVIDENCE/logs/openrouter-models.raw.json" npx vitest run tests/main/ipc/relayScale.test.ts`. The test reads a raw array or data envelope and reports missing and unexpected IDs. The original browser driver remains a separate queue check.

### 验收条件对照 · r2

| Item | Local result and remaining gap |
| --- | --- |
| ① G1 | Production `handleDiscoverModels` processed the full synthetic response. A pre-filter disk entry seeded with all 490 rows, expired at timestamp 1, returned a stale snapshot without a second fetch. Both paths matched the independent expectation in the Settings merge and picker option builders. Existing suffix and ~Google regressions passed. The exact raw replay remains open. |
| ② G2 | The test derives text-only IDs from `architecture.output_modalities`, then unions the three routers and Qwen Omni. All 468 synthetic text IDs including Qwen and all three routers survived on both surfaces. Zero missing or unexpected. Original IDs unverified. |
| ③ G3 | Compared the full synthetic GLM set (26) and each expected alias set (one each for z-ai, openai, google, deepseek, moonshotai, x-ai and anthropic). Missing 0 and unexpected 0 per vendor. No foreign namespace returned. R1 Claude gateway tests pass. Seed stays outside Volcengine/Doubao and selectable on neutral relays per the existing three-ID regression. Original vendor sets unverified. |
| ④ G4 | Mutation, restoration, unit tests and supplemental browser runs below. The specified verify-scale.mjs was unavailable. |
| ⑤ G5 | The built UI displayed 471 neutral options and 26 GLM options live and offline. Clicking the filtered result changed the trigger to the displayed labels recorded below. This proves the synthetic path only. |

The first browser run exposed a picker-specific omission after host discovery had returned all 26. The shared runtime checked the model name again. Added the three missing namespace cases with anchored prefixes, preserving existing Claude gateway behavior. Raw pre-fix observations included

```text
custom-glm picker 25 missing [ '~z-ai/latest' ] unexpected []
+     "~z-ai/latest",
+     "~x-ai/latest",
+     "~anthropic/latest",
      Tests  3 failed | 5 passed (8)
```

### 反向变异 · r2

Backed up `src/host/ipc/provider.ipc.ts`, removed only `z-ai|` from the namespace matcher and ran `npx vitest run --maxWorkers=2 tests/main/ipc/liveModelCatalog.test.ts tests/main/ipc/providerDiscoverModels.test.ts tests/main/ipc/relayScale.test.ts`. Restored from the backup and verified byte equality with `cmp`. The first restored run included the two renderer suites. The final three-file run also includes the subsequently added picker assertions.

```text
 FAIL  tests/main/ipc/providerDiscoverModels.test.ts > provider model discovery parsing > isolates glm relay aliases in a mixed listing
 FAIL  tests/main/ipc/providerDiscoverModels.test.ts > provider model discovery parsing > isolates zhipu relay aliases in a mixed listing
AssertionError: expected [] to deeply equal [ 'z-ai/glm-5.1', '~z-ai/glm-latest' ]
 FAIL  tests/main/ipc/relayScale.test.ts > relay scale / synthetic > scopes glm to its own namespace and latest aliases
AssertionError: expected { label: 'glm aliases', …(3) } to deeply equal { label: 'glm aliases', …(3) }
+     "~z-ai/latest",
 Test Files  2 failed | 1 passed (3)
      Tests  3 failed | 52 passed (55)

 Test Files  5 passed (5)
      Tests  66 passed (66)

 Test Files  3 passed (3)
      Tests  55 passed (55)
```

### Chromium · synthetic relay

`npm run build:web` → `✓ Web Server → dist/web/webServer.bundle.cjs (3459ms)`. `npm run build:renderer` → `✓ built in 5.56s`. Ran `node tests/e2e/relayScale.mjs` and `node tests/e2e/relayScale.mjs glm` with system `/usr/bin/chromium`. Each uses its own data directory, web port, relay port and screenshots. The expired pass reloads after aging the disk entry, reinserting excluded models on neutral, and returning 503 from the relay. Both no-match checks wait for the visible empty message. Each positive search requires a single matching ID.

| Relay | Picker | Selection | Settings |
| --- | --- | --- | --- |
| Neutral | [Search](modelcat-relay-r2/neutral-picker.png) | [Selected](modelcat-relay-r2/neutral-selected.png) | [Search](modelcat-relay-r2/neutral-settings.png) |
| GLM | [Search](modelcat-relay-r2/glm-picker.png) | [Selected](modelcat-relay-r2/glm-selected.png) | [Search](modelcat-relay-r2/glm-settings.png) |

Raw output from the supplemental commands, excluding temporary directory lines

```text
synthetic
live
/v1/models live
custom-neutral picker 471 missing [] unexpected []
search lyria
custom-neutral picker 0 missing [] unexpected []
search openrouter/auto-code
custom-neutral picker 1 missing [] unexpected []
selected Openrouter/auto Code
/v1/models live
custom-neutral settings 471 missing [] unexpected []
search lyria
custom-neutral settings 0 missing [] unexpected []
search openrouter/auto-code
custom-neutral settings 1 missing [] unexpected []
expired
/v1/models offline
custom-neutral picker 471 missing [] unexpected []
search lyria
custom-neutral picker 0 missing [] unexpected []
search openrouter/auto-code
custom-neutral picker 1 missing [] unexpected []
selected Openrouter/auto Code
custom-neutral settings 471 missing [] unexpected []
search lyria
custom-neutral settings 0 missing [] unexpected []
search openrouter/auto-code
custom-neutral settings 1 missing [] unexpected []
synthetic
live
/v1/models live
custom-glm picker 26 missing [] unexpected []
search lyria
custom-glm picker 0 missing [] unexpected []
search ~z-ai/latest
custom-glm picker 1 missing [] unexpected []
selected ~z Ai/latest
/v1/models live
custom-glm settings 26 missing [] unexpected []
search lyria
custom-glm settings 0 missing [] unexpected []
search ~z-ai/latest
custom-glm settings 1 missing [] unexpected []
expired
/v1/models offline
custom-glm picker 26 missing [] unexpected []
search lyria
custom-glm picker 0 missing [] unexpected []
search ~z-ai/latest
custom-glm picker 1 missing [] unexpected []
selected ~z Ai/latest
custom-glm settings 26 missing [] unexpected []
search lyria
custom-glm settings 0 missing [] unexpected []
search ~z-ai/latest
custom-glm settings 1 missing [] unexpected []
```

### Local checks · r2

- `npm run typecheck` passed, `> node node_modules/typescript7/bin/tsc --noEmit`, exit 0.
- The exact host command above passed 55/55. `npx vitest run --maxWorkers=2 tests/main/ipc tests/shared/modelRuntime.test.ts tests/renderer/components/modelSwitcher.{emptyRetirement,liveCatalogRefresh}.test.tsx` covered the entire IPC directory, shared runtime, picker and Settings. `Test Files  6 passed (6)`, `Tests  100 passed (100)`, 0 failed or skipped. Counts overlap. No mq-focus.py was installed.
- `npx eslint` on the seven changed TypeScript files and `tests/e2e/relayScale.mjs` passed with no diagnostics. `git diff --check` passed. Longest edited source is 999 lines.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` passed.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

- `PROMPT_RECEIPTS=1 npm run gates:fast` on 7955881ef stopped at the first input check. No private casebank answer root was available for `scripts/ci/check-casebank-answers.mjs --require-private`. Remaining gate steps and GitHub CI are pending. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. Generation stays with the queue.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=bda75fc1-d95e-4282-89e5-3b53f7db9236
```

- Additional `npm run test:e2e:model-strategy` stopped at Playwright collection with `First argument must use the object destructuring pattern: _fixtures` in the unchanged recommendation spec at lines 590 and 618. No recommendation assertions ran. Used the required swarm command for browser coverage alongside the two direct catalog runs. The preinstalled Chromium executable was linked into a temporary Playwright browser path with `E2E_BROWSER_CHANNEL=chromium E2E_DISABLE_VIDEO=1`.
- `npm run verify:browser-runtime && npm run test:e2e:relay-scale` passed both affected browser cases (2 passed, 0 failed, 0 skipped). The command also accepts `OPENROUTER_RAW_CATALOG`. Each case reopens the picker and checks the selected option by ID after clicking. The trigger displays a humanized name.
- Additional `npm run test:swarm:e2e` reported `2 failed`, `12 passed (6.9m)`. Both failures came from `tests/e2e/visual-shotbase.spec.ts:165:3` on the approval card. Ran `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --retries=0` in an isolated archive of the untouched 9d7544ef8 PR tip. The two failures reproduced with the same counts. For both themes `cmp` found that the current retry screenshot and pre-r2 output were byte-identical. Left baselines unchanged.

```text
Error: expect(locator).toHaveScreenshot(expected) failed
  5578 pixels (ratio 0.01 of all image pixels) are different.
  5096 pixels (ratio 0.01 of all image pixels) are different.
```

### Acceptance self-check · r2

The new test failed on all three omitted aliases before the shared picker fix. The restored suite and both affected browser cases pass. The exact historical IDs and original browser replay remain unverified. The draft needs the queue inputs and CI before acceptance.

### 任务书缺什么、我假设了什么 · r2

Used a separate generated fixture to exercise scale and uncover regressions while the original artifacts were inaccessible. Synthetic router modalities and vendor counts exercise the requested boundaries and make no claim about historical data. Treated the two reproduced visual mismatches and the unchanged recommendation spec collection error as separate from the affected relay tests. No catalog tables, pricing, visual baselines, prompt versions or receipts were edited.
