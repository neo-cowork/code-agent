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
