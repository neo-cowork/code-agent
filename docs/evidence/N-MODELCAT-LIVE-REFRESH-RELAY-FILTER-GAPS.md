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
