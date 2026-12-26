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
