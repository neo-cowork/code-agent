# N-SUBAGENT-RESULT-IMAGES

Baseline `b981235e38af72d19d49979ce1bca08815a0c57d` was fetched from `origin/main` before branching. Branch `mq/subagent-result-images`.

## Acceptance

> ① `SubagentResult` carries deduplicated, boundary-validated image references produced by subagents/delegated roles (screenshots and generated images inside workspace/artifact dirs), persisted to parent session history.

The executor collects structured tool artifact paths and workspace mutation paths. It resolves paths, checks containment, inspects regular files for a supported raster signature, and deduplicates by canonical path. Task and single-agent spawn place the references in parent tool-result metadata. The session repository test checks its database write and reload.

> ② When the parent model supports vision, returned images are passed so the parent model can inspect them during synthesis; the parent UI renders image previews that survive session reload.

Parent context assembly reads references under the current workspace and managed artifact roots. It uses the provider image budget and emits model-only image content after the corresponding tool response group. The renderer uses the stored reference and the existing local file preview.

> ③ Reverse check: subagent runs with no images or with out-of-bounds image paths attach zero images and emit zero errors.

The executor regression checks empty runs, a sibling directory, a workspace symlink pointing outside, and a missing image. A separate collector regression checks a sibling session's screenshot and a file replaced by an escaping symlink before vision projection.

> ④ Automated tests cover ①–③ through the real `SubagentExecutor` / result-collector production path (plus renderer preview test). Reverse mutation: bypass boundary validation or strip `images` propagation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The verification output below records the production-path tests and mutation run.

> ⑤ Expected gain: Screenshots and charts produced by subagents appear directly in the parent conversation and can be visually summarized by the parent model, proven by executor, persistence, and UI preview tests.

The checks assert the image bytes sent to the model interface, the references reloaded from the session repository, and the collapsed preview rendered from those references.

## Scope and judgment calls

- The renderer keeps the preview visible when the tool details are collapsed. Session history stores paths and MIME types. The image file must still exist for later previews and vision requests.
- PNG, JPEG, GIF, and WebP are supported. This is also the set used by the existing surface tool result pipeline.
- Vision attachments follow the tool response group as model-side user content because provider tool-result formats differ in image support. Vision bytes are revalidated against the active workspace or managed artifact roots each time.
- A Bash-created chart can be discovered from the existing Git-visible mutation diff. A file created outside Git tracking needs an explicit structured tool output path or a file-mutation tool path.
- Images in a child worktree outside the parent workspace retain their file references, but the parent vision loader will not read them unless their paths are also in an allowed artifact root.
- The protected parallel coordinator and durable recovery files were outside this change. The new propagation covers Task, the foreground single-agent spawn result, and same-session in-memory collect/wait results carrying executor image references.
- `subagentExecutor.ts` remains 1,164 lines. The agent event schema and the six excluded files were untouched.

## Verification

### Reverse mutation

I backed up `subagentResultImages.ts`, removed the canonical containment guard, ran `npx vitest run --maxWorkers=2 tests/unit/agent/subagentResultImages.test.ts`, restored the file, and checked it byte for byte against the backup.

```text
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects a managed screenshot from the current session and rejects sibling session screenshots
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 Test Files  1 failed (1)
      Tests  2 failed (2)
```

### Cloud environment

- The first `npm ci` received HTTP 403 from `registry.npmmirror.com`. The repository's Cloud command `npm ci --ignore-scripts --replace-registry-host=always --no-audit` installed 1,346 packages. `npm run rebuild-native:system` passed the better-sqlite3 Node-API smoke test.
- The initial Playwright web server stopped with `Error: Failed to load native module: pty.node`. `npm rebuild node-pty --foreground-scripts` built the missing Linux module. The browser check uses the preinstalled `/usr/bin/chromium` and Playwright video recording is off.
- `npm run gates:fast` exited at the mandatory inputs gate with `FAIL: private inputs missing`. The sibling `code-agent-private-archive/eval` answer archive is absent. The gate stopped before the subsequent checks could run. The targeted verification below was run independently.

### Final checks

- `npm run typecheck` exited 0.
- `npx eslint` over the changed TypeScript/TSX files exited 0 with no diagnostics before the final Task assertion. The Task test lint is listed with its adapter checks below.
- `npx vitest run --maxWorkers=2` over the executor context-compression, result-image collector, parent context assembly, session repository, and renderer preview files passed. A concurrent run exceeded the existing 30-second timeout during context compression. The rerun kept that timeout and passed after typecheck and the browser build had finished.

```text
 Test Files  5 passed (5)
      Tests  90 passed (90)
```

- After restoring the boundary, the standalone collector rerun passed.

```text
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

- The three requested ratchets exited 0.

```text
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

- The Task, read-only Task parent, spawn, collect, and wait adapter tests passed. ESLint for the final Task assertion exited 0 with no diagnostics.

```text
 Test Files  5 passed (5)
      Tests  91 passed (91)
```

### Browser scope and baseline comparison

`npm run verify:browser-runtime` exited 0. The full `npm run test:swarm:e2e` run used the preinstalled Chromium. The three swarm checks passed. The workbench empty-state test passed on retry. The full run's raw summary was:

```text
  2 failed
  1 flaky
  11 passed (12.6m)
```

The two failures were the light and dark dangerous-command approval screenshots. In a detached checkout of the fetched baseline, the same Chromium reproduced both exact pixel counts:

```text
      5578 pixels (ratio 0.01 of all image pixels) are different.
      5096 pixels (ratio 0.01 of all image pixels) are different.
  2 failed
```

Both workbench checks passed on the detached baseline. The new focused Playwright test seeds normal assistant call and tool-result history through the session persistence test endpoint, then opens and reloads the session in Chrome. It checks that the inline preview is visible and that Chrome decoded the local PNG on each visit.

The first runnable preview test exposed a missing preview when the completed turn's entire tool timeline was folded:

```text
Locator: getByRole('img', { name: 'Chart from the delegated task' })
Error: element(s) not found
```

The folded turn now renders the same image preview at its artifact anchor. The live or expanded tool row uses that preview component as well. A fresh typecheck, renderer preview unit test, and all three ratchets passed after the fix.

The final focused run used `npm run verify:browser-runtime` and `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/subagent-result-images.spec.ts tests/e2e/swarm-chain.spec.ts` with the installed Chromium. The browser rendered the PNG in the folded parent conversation on both visits.

```text
  ✓  1 tests/e2e/subagent-result-images.spec.ts:8:1 › delegated image pixels are visible in the parent timeline after reloading (35.4s)
  4 passed (3.2m)
```

Final ESLint over all changed TS/TSX files exited 0 with no diagnostics. The two main Vitest suites passed 181 tests across ten files. The restored-boundary rerun passed both collector tests.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## Rework r1 (2026-12-26)

Started at fetched PR #5405 tip `59ff353aa3999694bdd397d8abf8e670e8a5d542`. The original main baseline above is unchanged. Both review items were accepted.

- I1. The provider still gets the image envelope. Request lookups skip it during compact repair, streaming, vision preflight, hint removal, artifact routing, adaptive estimation and cron snapshot detection. Model decisions filter it before computing capabilities and strategy intent. The reloaded context test checks both the transmitted PNG and the compact retry request.
- I2. Every vision projection checks the open file size against both budgets before allocation. It checks format endings and uses Sharp for bounded decoding, including pixel data. Replacing a persisted file with invalid or excessive content yields no model blocks on two successive projections.

## 验收条件对照

> ① `SubagentResult` carries deduplicated, boundary-validated image references produced by subagents/delegated roles (screenshots and generated images inside workspace/artifact dirs), persisted to parent session history.

Passed. The executor, collector and SessionRepository.runtimeState suites cover deduplication, containment, managed screenshots and parent history. See the targeted Vitest command below.

> ② When the parent model supports vision, returned images are passed so the parent model can inspect them during synthesis; the parent UI renders image previews that survive session reload.

Passed. contextAssembly checks the provider-facing bytes and the vision capability guard. toolCallDisplay.subagentImages checks previews. The initial browser reload evidence above remains applicable. See the targeted Vitest command below.

> ③ Reverse check: subagent runs with no images or with out-of-bounds image paths attach zero images and emit zero errors.

Passed. The executor and collector exercise empty results, missing files, sibling paths and escaping symlinks. See the targeted Vitest command below.

> ④ Automated tests cover ①–③ through the real `SubagentExecutor` / result-collector production path (plus renderer preview test). Reverse mutation: bypass boundary validation or strip `images` propagation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed. See the original backed-up containment mutation above and the r1 negative controls below. See the targeted Vitest command below.

> ⑤ Expected gain: Screenshots and charts produced by subagents appear directly in the parent conversation and can be visually summarized by the parent model, proven by executor, persistence, and UI preview tests.

Passed at the model input and preview boundaries. No live model quality evaluation was performed. See the targeted Vitest command below.

## 反向变异

I saved copies of the original retry, decision and projection implementations, ran the new tests on unchanged production code, restored the copies and applied the fixes. The corrupt pixel-stream case was added after this negative control. The original containment mutation and restored run are preserved above.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/{contextAssembly,subagentResultImages}.test.ts tests/unit/model/{adaptiveRouter,modelDecision}.test.ts -t 'delegated|omits .* images on every projection'
 FAIL  tests/unit/model/adaptiveRouter.test.ts > ignores delegated images when estimating request complexity
AssertionError: expected { level: 'complex', score: 80, …(1) } to deeply equal { level: 'simple', score: 20, …(1) }
 FAIL  tests/unit/model/modelDecision.test.ts > automatic vision route availability > keeps automatic routing tied to the request after delegated images arrive
AssertionError: expected 'strategy-vision' to be 'strategy-fast' // Object.is equality
 FAIL  tests/unit/agent/contextAssembly.test.ts > ContextAssembly.buildModelMessages() > projects reloaded delegated images only for a vision-capable model (true)
AssertionError: expected '[{"type":"text","text":"Image returne…' to contain 'Summarize the delegated chart'
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > omits truncated images on every projection
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > omits excess bytes images on every projection
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > omits excess width images on every projection
AssertionError: expected 2 to be +0 // Object.is equality
      Tests  6 failed | 1 passed | 148 skipped (155)
```

## Acceptance self-check

```text
npx vitest run --maxWorkers=2 tests/unit/agent/{subagentExecutor.contextCompression,subagentResultImages,contextAssembly,visionPreflight,inference.modelDecision}.test.ts tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx tests/unit/services/SessionRepository.runtimeState.test.ts tests/unit/model/{modelDecision,adaptiveRouter,modelRouterPolicy,aiSdkAdapterSystemPrompt}.test.ts tests/unit/tools/modules/multiagent/task.test.ts
 Test Files  12 passed (12)
      Tests  311 passed (311)

npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0

npx eslint $(git diff --name-only HEAD -- '*.ts')
✖ 5 problems (0 errors, 5 warnings)
exit 0

node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=46fea9d2-ab82-4eb2-b4fa-d9627b88a97b
```

ESLint ran before the code commits over the full r1 TypeScript diff. All five non-null assertion warnings are on unchanged lines in converter.ts. The executor remains 1,164 lines. No event schema or excluded files changed.

Cloud lacks `code-agent-private-archive/eval`. The mandatory input check stopped before the provider, private casebank, src-typecheck, shell, no-direct-app-exec, commit-checks, vitest, package-typechecks, tests-typecheck, shared-host-boundary and user-visible-leak stages. The standalone checks above ran independently. PR #5405 remains a draft for downstream checks.

## 任务书缺什么、我假设了什么

- Oversized or undecodable files keep their history reference for the UI. The model skips them without changing the original file. A missing Sharp runtime also skips the attachment. The byte and edge limits come from `VISION_IMAGE`.
- This round changes only host logic and unit tests. No new browser run was required. The original Playwright results above apply to the unchanged renderer. No mini-only commands were run under the Build environment instructions.
- Used the repository Cloud bootstrap with registry replacement after the default npm install stalled. The native SQLite smoke test passed.

证据档位：static-contract + hermetic-protocol + fault-injection
