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

## Rework r2 (2026-12-26)

Started at the fetched tip of `mq/subagent-result-images`, `c07d38c7e9251a5b786be455809d409949770387`. The run fetched `origin/main` at `c28f9579136dc4ca913b4befc68a37386861d0bf`. No merge or rebase. The merge base remains `b981235e38af72d19d49979ce1bca08815a0c57d`. PR #5405 remains a draft.

**Correction to the original scope note.** Explicit background spawn discarded images while rebuilding the result. Earlier collect and wait tests did not assert images. The new G1 test starts at the real handler with `run_in_background: true`, supplies a service result, waits through `collect_agent` and asserts both the collected metadata and the automatic notification. The wait suite ran for compatibility only. No new claim of image coverage for `wait_agent`.

### Previous CI and pending checks

[Swarm CI 51939392423](https://github.com/neo-cowork/code-agent/actions/runs/51939392423) failed on shards 1, 2 and 3 of 6 at the original tip. The failing files were `messageBuild.microcompact.test.ts`, `messageBuild.gameSkillKnowledge.test.ts` and `contextAssembly.originalRecall.test.ts`. The workflow command below uses matrix.shard = 1, 2 or 3. CI for this push and queue prompt evaluation are pending.

```text
node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard ${{ matrix.shard }}" -- npx vitest run tests/unit tests/renderer \
            tests/shared tests/agent tests/main tests/wrappers tests/services tests/channels \
            tests/tools tests/web tests/artifacts tests/utils tests/integration \
            --shard=${{ matrix.shard }}/6 --retry=1 \
            --exclude 'tests/unit/tools/modules/network/webSearch.test.ts' \
            --exclude 'tests/unit/agent/goalVerifyGate.test.ts' \
            --exclude 'tests/unit/permissions/writebackEdit.test.ts' \
            --exclude 'tests/unit/runtime/runtimeAssetStatus.test.ts' \
            --exclude 'tests/unit/security/commandSafety.approvalDecisionGaps.test.ts' \
            --exclude 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts' \
            --exclude 'tests/integration/sandbox/bubblewrapWrap.test.ts'
```

## 反向变异

Saved production copies under a temporary backup directory. Ran the new G1–G3 tests and existing G4 cases on the unmodified tip. Restored from those copies before applying the fixes. Selected raw red lines and the rerun with the same filter follow.

```text
npx vitest run --maxWorkers=2 tests/unit/tools/modules/multiagent/spawnAgent.test.ts tests/unit/agent/{spawnAgent.filesChangedLedger,subagentExecutor.contextCompression,messageBuild.microcompact}.test.ts -t 'background images|parallel spawn_agent|worktree images|microcompact'
 FAIL  tests/unit/agent/messageBuild.microcompact.test.ts > buildModelMessages microcompact main-thread boundary > commits cold-cache microcompact for a default main session after five idle minutes
TypeError: Cannot read properties of undefined (reading 'getModelInfo')
 FAIL  tests/unit/agent/spawnAgent.filesChangedLedger.test.ts > Agent Team 完成账本 filesChanged > parallel spawn_agent returns distinct successful member images
AssertionError: expected undefined to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentExecutor.contextCompression.test.ts > SubagentExecutor image handback > keeps worktree images readable after git worktree removal
AssertionError: expected [] to deep equally contain { type: 'image', source: { …(3) } }
 FAIL  tests/unit/tools/modules/multiagent/spawnAgent.test.ts > spawn_agent dispatch to protocol-native service > returns background images through collect_agent and automatic completion
AssertionError: expected undefined to deeply equal [ { …(2) } ]
 Test Files  4 failed (4)
      Tests  10 failed | 45 skipped (55)
 Test Files  4 passed (4)
      Tests  10 passed | 45 skipped (55)
```

Also backed up the final collector, removed only its canonical containment guard, ran Vitest, copied the backup back and checked it with `cmp`. Repeated the same command on the restored code.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/subagentResultImages.test.ts
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects a managed screenshot from the current session and rejects sibling session screenshots
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

## Acceptance self-check

Local Cloud results are separate from the CI run above. The explicit file list includes every requested context assembly and message build suite. The three failing fixtures are unchanged.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/messageBuild.artifactRepair.test.ts tests/unit/agent/messageBuild.cacheKey.test.ts tests/unit/agent/messageBuild.gameSkillKnowledge.test.ts tests/unit/agent/messageBuild.microcompact.test.ts tests/unit/agent/contextAssembly.effortControls.test.ts tests/unit/agent/contextAssembly.originalRecall.test.ts tests/unit/agent/contextAssembly.screenshotVisionContext.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/agent/contextAssembly.thinkingEvent.test.ts tests/unit/agent/contextAssemblyArchiveHydration.test.ts tests/unit/agent/subagentExecutor.contextCompression.test.ts tests/unit/agent/subagentResultImages.test.ts tests/unit/agent/spawnAgent.filesChangedLedger.test.ts tests/unit/agent/backgroundSubagentIdleWake.test.ts tests/unit/agent/subagentCompletionNotification.test.ts tests/unit/tools/modules/multiagent/spawnAgent.test.ts tests/unit/tools/modules/multiagent/collectAgent.test.ts tests/unit/tools/modules/multiagent/waitAgent.test.ts tests/unit/tools/modules/multiagent/task.test.ts tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx tests/unit/services/SessionRepository.runtimeState.test.ts
 Test Files  21 passed (21)
      Tests  307 passed (307)

npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0

npx eslint $(git diff --name-only c07d38c7 -- '*.ts' '*.tsx')
exit 0 (no diagnostics)

node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json

npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=ebba7714-194f-42d4-b316-4df87252f247
```

The required private archive `code-agent-private-archive/eval` is absent. The inputs gate stopped the run. The receipt marks provider, private, src-typecheck, shell, no-direct-app-exec, commit-checks, vitest, package-typechecks, tests-typecheck, shared-host-boundary and user-visible-leak as not run. Standalone results above ran independently. No prompt version or receipt edits. The queue owns evaluation. `subagentExecutor.ts` remains 1,164 lines. No event schema or protected file changed.

```text
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/subagent-result-images.spec.ts tests/e2e/swarm-chain.spec.ts
  ✓  1 tests/e2e/subagent-result-images.spec.ts:8:1 › delegated image pixels are visible in the parent timeline after reloading (38.3s)
  ✓  2 tests/e2e/swarm-chain.spec.ts:70:1 › swarm event 从 EventBus 一路传到 DOM (13.9s)
  ✓  3 tests/e2e/swarm-chain.spec.ts:192:1 › dev route 拒绝格式非法的 body (8.0s)
  ✓  4 tests/e2e/swarm-chain.spec.ts:203:1 › pending launch request 会以内联卡片出现在聊天区 (7.0s)
  4 passed (1.7m)
```

Focused browser checks used the installed Chromium. The nonblocking axe report counted 44 violating nodes across five rules in four scans. Attribution to this change was not established. The seeded 1×1 case remains a folded tool-history regression. The following separate walkthrough ran through the web build without seeded messages.

## Screenshot self-check

I ran a temporary scripted provider in the existing E2E local model fixture with `CODE_AGENT_MODEL_ENGINE=legacy` so both model calls used the fixture. The first attempt with the default child adapter returned HTTP 403. I also corrected the fixture to recognize the child's text-form Bash result. The temporary fixture was restored from backup before the normal Playwright build.

I created a Git workspace with a committed plotting script and no chart, created a web session and submitted the sales prompt through `/api/run`. The parent called `spawn_agent` with a background coder. The helper used Bash to run `python3 chart.py` after approval in its default isolated worktree. Its output was a six-bar 640×320 PNG. The idle parent woke and reported without a collect call. The session messages API returned `metadata.subagentImages` on the assistant report. Playwright opened that conversation and reloaded the same page.

- [parent.png](N-SUBAGENT-RESULT-IMAGES/parent.png) shows the monthly figures, completed helper, report, six labeled bars and sales.png. The existing UI shows a temporary branch name, the scripted model label, local test account, first-run model banner and a diagnostic badge. No raw tool calls, absolute paths, private identifiers or raw Markdown appear in the answer.
- [reloaded.png](N-SUBAGENT-RESULT-IMAGES/reloaded.png) shows the same selected conversation, report and chart after reload. The branch and model labels remain visible. No tool names, absolute paths or raw Markdown in the report. The existing preview gradient overlaps the bottom of the plot but the month labels are readable.
- [request.png](N-SUBAGENT-RESULT-IMAGES/request.png) shows the captured parent provider input block rendered in Chromium with the base64 field shortened and the decoded chart underneath. It deliberately includes protocol field names and the filename. No headers, tools, absolute paths or private session data are included. The full decoded block equaled the managed file byte for byte (12,269 bytes, SHA-256 `d850acd1d700784f46c6ca03274df4de25d6056cae2c03c38f3e6d50d00e4ce8`).

## 任务书缺什么、我假设了什么

- The scripted parent emitted the trend report only upon receiving a delegated image block. This proves input delivery and rendering. It does not measure a live model's chart interpretation.
- The worktree copy streams from the verified file handle into a unique session screenshot subdirectory. The filename keeps its stem and the extension follows detected MIME. No parent read roots were added. The Git regression removes the child worktree before checking model bytes.
- Active parent runs merge references into the tool result that consumes the reminder. Idle reports use the existing async wake scope to attach images only for that session during reporting, and persist references on the assistant message. The scope check also tests another session and the period after wake completion.
- The initial install stopped at `getaddrinfo EAI_AGAIN api.nuget.org`. The Cloud bootstrap used `npm ci --ignore-scripts --replace-registry-host=always --no-audit`, `npm run rebuild-native:system` and `npm rebuild node-pty`. SQLite smoke passed. No browser download. The full browser suite and full CI matrix were not run locally this round.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## 验收条件对照

The original five English criteria are quoted above. The four ledger items below map to the explicit Vitest, Playwright and walkthrough results in this section.

> ① 扩展 SubagentResult（src/host/agent/subagentExecutorTypes.ts:54 / types.ts:206）携带子代理产出的截图与生成图片引用（校验路径在工作区/产物目录内且去重），结果回到父会话时间线与持久化历史

Passed locally. G1 and G2 cover handler-to-collect and completion records, plus a parallel spawn through the real coordinator with two stubbed executor returns pointing at one chart. The collector, executor and session repository tests check validation and history. The web report persisted a reference.

> ② 父会话模型在收尾总结时能读取/看到这些回传图片（支持视觉输入时），界面也能直接预览，刷新重开会话不丢失

Passed locally. G3 covers a committed Git repository with Bash and Write, removal of the worktree, and projection from the parent. Context assembly checks vision capability and scoped wake delivery. The renderer tests and three screenshots show report persistence and the actual image block.

> ③ 反向：无图片产出或越界路径不附带也不报错；补单测与反向变异红行

Passed locally. G4 collects valid references before model lookup. The no-image spy, all three original failures, empty executor results, escapes, missing files and the restored containment check pass.

> ④ Expected gain: 后台子代理截的图或生成的图表能直接呈现在父会话里，父模型也能基于画面做汇总

Passed at the runtime delivery boundary. The parent received the exact chart pixels and displayed the preview beside the scripted summary on both visits. Live model quality remains untested.

## Integration rework for PR #5405

Started from the fetched feature tip `a5ec29414582f9287d2df81982f1604765a6b120` (r2 evidence and screenshots). The first merge of the feature ref reported `Already up to date.` Merge `fca394e18bbb09a6244e6adf1767d1dcc5072da4` has that first parent and the fetched acceptance baseline `c28f9579136dc4ca913b4befc68a37386861d0bf` as second parent.

The only conflict was in `backgroundCompletionWakeScope.ts`. Main's argument six remains `undelivered`, including the existing host warning state and documentation. Images travel in argument seven. The idle caller and its vision test explicitly leave the missing-file slot empty. Main's tests, unrelated agent edits, and prompt content version are preserved. No changes in this integration to the protected files, event schemas or executor (1,164 lines).

Compared the feature's src and tests paths on the merge with r2's tested implementation `25cdd91ab6bfba99128781d5f0cfe4abe1262f5f` (only evidence differed at a5ec29414). The only other change was main's optional taskCreatedAt on message metadata. For ①, ② and ⑤ the idle handoff changed, so the checks and screenshots below are fresh. For ③ the collector and executor were identical. For ④ the context test's argument position changed. Reran both the negative cases and mutation. All four feature renderer files and the preview tests were identical.

## 反向变异

On the merge, backed up src/host/agent/subagentResultImages.ts, removed only the roots.some containment guard from inspectImage, ran the following, restored the backup, verified with cmp and repeated the same command.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/subagentResultImages.test.ts
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects a managed screenshot from the current session and rejects sibling session screenshots
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
Restored
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

## Acceptance self-check

Linux, Node v24.22.3. npm ci --ignore-scripts --replace-registry-host=always --no-audit, npm run rebuild-native:system and npm rebuild node-pty passed. The two Vitest commands cover 2,047 tests across 28 files, excluding the separate mutation rerun.

```text
npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx vitest run --maxWorkers=2 tests/unit/agent/messageBuild.artifactRepair.test.ts tests/unit/agent/messageBuild.cacheKey.test.ts tests/unit/agent/messageBuild.gameSkillKnowledge.test.ts tests/unit/agent/messageBuild.microcompact.test.ts tests/unit/agent/contextAssembly.effortControls.test.ts tests/unit/agent/contextAssembly.originalRecall.test.ts tests/unit/agent/contextAssembly.screenshotVisionContext.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/agent/contextAssembly.thinkingEvent.test.ts tests/unit/agent/contextAssemblyArchiveHydration.test.ts tests/unit/agent/subagentExecutor.contextCompression.test.ts tests/unit/agent/subagentResultImages.test.ts tests/unit/agent/spawnAgent.filesChangedLedger.test.ts tests/unit/agent/backgroundSubagentIdleWake.test.ts tests/unit/agent/subagentCompletionNotification.test.ts tests/unit/tools/modules/multiagent/spawnAgent.test.ts tests/unit/tools/modules/multiagent/collectAgent.test.ts tests/unit/tools/modules/multiagent/waitAgent.test.ts tests/unit/tools/modules/multiagent/task.test.ts tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx tests/unit/services/SessionRepository.runtimeState.test.ts tests/unit/model/{adaptiveRouter,modelDecision}.test.ts tests/unit/task/{deliveredTaskReportFailure,taskManagerBackgroundCompletion}.test.ts tests/unit/session/failedChildHold.test.ts
 Test Files  26 passed (26)
      Tests  717 passed (717)
npx vitest run --maxWorkers=2 tests/unit/task/deliveredTask{GluedFileNames,WithoutList}.test.ts
 Test Files  2 passed (2)
      Tests  1330 passed (1330)
npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')
✖ 5 problems (0 errors, 5 warnings)

exit 0, five existing non-null assertions in converter.ts
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=efbda05f-a5c7-4425-a7a5-1df44ade7a78
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/subagent-result-images.spec.ts tests/e2e/swarm-chain.spec.ts
  ✓  1 tests/e2e/subagent-result-images.spec.ts:8:1 › delegated image pixels are visible in the parent timeline after reloading (35.7s)
  ✓  2 tests/e2e/swarm-chain.spec.ts:70:1 › swarm event 从 EventBus 一路传到 DOM (9.8s)
  ✓  3 tests/e2e/swarm-chain.spec.ts:192:1 › dev route 拒绝格式非法的 body (10.2s)
  ✓  4 tests/e2e/swarm-chain.spec.ts:203:1 › pending launch request 会以内联卡片出现在聊天区 (10.1s)
  4 passed (1.8m)
```

Browser diagnostics exited 0 and correctly reported partial cache entries. Playwright used links to installed Chromium and ffmpeg. No downloads. The nonblocking axe report lists 44 nodes over five rules. This run selected the image and swarm specs. It did not rerun the broader screenshot suite or full CI.

The fast gate stopped solely at inputs. Neither lookup location for code-agent-private-archive/eval exists in Cloud. The receipt marks provider, private, src-typecheck, shell, no-direct-app-exec, commit-checks, vitest, package-typechecks, tests-typecheck, shared-host-boundary and user-visible-leak as not run. Standalone checks above are independent. PR #5405 stays draft for downstream verification.

## 验收条件对照

> ① `SubagentResult` carries deduplicated, boundary-validated image references produced by subagents/delegated roles (screenshots and generated images inside workspace/artifact dirs), persisted to parent session history.

Passed. The 26-file Vitest command includes the real executor, result collector, spawn ledger, task and session repository. It checks canonical deduplication, worktree retention and retrieval from parent history.

> ② When the parent model supports vision, returned images are passed so the parent model can inspect them during synthesis; the parent UI renders image previews that survive session reload.

Passed. Context assembly exercises vision-enabled, text-only and other-session cases. The renderer unit test and four-test Playwright command cover actual image loading after reload. The separate walkthrough below checks the changed idle wake.

> ③ Reverse check: subagent runs with no images or with out-of-bounds image paths attach zero images and emit zero errors.

Passed. The executor and collector cases in that command reject missing files, sibling roots and symlink escapes and cover the empty run. No extra vision lookup is needed.

> ④ Automated tests cover ①–③ through the real `SubagentExecutor` / result-collector production path (plus renderer preview test). Reverse mutation: bypass boundary validation or strip `images` propagation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed. The executor and renderer suites passed. The separate Vitest run above failed twice with validation removed and passed all six cases after restoration.

> ⑤ Expected gain: Screenshots and charts produced by subagents appear directly in the parent conversation and can be visually summarized by the parent model, proven by executor, persistence, and UI preview tests.

Passed at the model input and UI boundaries. The walkthrough compares the decoded parent image block against the persisted chart. The report wording is scripted.

## Live report follow-up for ②, ④ and ⑤

On the merge, the web session returned the correct image reference and the parent received the chart. A second tab opening the conversation rendered it and kept it across reload, but the original streaming tab showed only text. The original tab's `figure img` wait timed out. The allowlist in normalizeAssistantMetadata dropped subagentImages before commit. The new test reproduced this with only image metadata. The change at `d3a637bbc452a9d6a10bae431203eaaf75bd1b71` adds the typed field and reuses the shared reader, including deduplication and validation, in the live path. No further host change. The checks below supplement the merge checks, with overlapping renderer coverage counted separately.

```text
npx vitest run --maxWorkers=2 tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx
 FAIL  tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx > keeps image references on live assistant reports before history is loaded
AssertionError: expected undefined to deeply equal [ { …(3) } ]
      Tests  1 failed | 2 passed (3)
npx vitest run --maxWorkers=2 tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx tests/renderer/hooks/{streamEventNormalizers,useConversationStreamEffects}.test.ts
 Test Files  3 passed (3)
      Tests  105 passed (105)
npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')
✖ 5 problems (0 errors, 5 warnings)

exit 0
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/subagent-result-images.spec.ts tests/e2e/swarm-chain.spec.ts
  ✓  1 tests/e2e/subagent-result-images.spec.ts:8:1 › delegated image pixels are visible in the parent timeline after reloading (33.1s)
  ✓  2 tests/e2e/swarm-chain.spec.ts:70:1 › swarm event 从 EventBus 一路传到 DOM (8.0s)
  ✓  3 tests/e2e/swarm-chain.spec.ts:192:1 › dev route 拒绝格式非法的 body (6.3s)
  ✓  4 tests/e2e/swarm-chain.spec.ts:203:1 › pending launch request 会以内联卡片出现在聊天区 (5.7s)
  4 passed (1.8m)
Scans: 4; rules with violations: 5; violating nodes: 36.
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=828214e6-b836-4b1b-8441-0c3b9f2e8354
```

The final fast gate stopped at the same missing private inputs and skipped the same stages. The final axe scan was nonblocking. No attribution of existing page-level accessibility issues to this change.

## 任务书缺什么、我假设了什么

I used the ticket-named prompt note already on the feature branch per the redispatch override. I resolved the receipt path only. I used the affected Playwright specs and a scripted local provider for the walkthrough. This measures exact model input delivery and visible rendering. Live model interpretation quality remains untested.

For the fresh walkthrough I used a temporary copy of the web bundle with a scripted E2E model and the legacy engine. No fixture changes are tracked. The harness initially tried parsing the event stream as JSON and then needed to expand the approval details. After correcting the harness I submitted the sales request via /api/run to a Git workspace containing chart.py and no chart. The background coder ran the approved python3 chart.py command in its isolated worktree. The idle parent woke without a collect call. The fixture returned the trend summary only when a delegated image arrived. The messages endpoint returned the managed path on the assistant report. The decoded block equaled that file byte for byte (10,004 bytes, SHA-256 `25d60ab0b88525dde024d5b4d6f1f7875d9555b1c823e917488e3ac8c9ee34b4`).

- [Live parent](N-SUBAGENT-RESULT-IMAGES/integration-parent.png) shows the six bars in the original tab before reload. The task sidebar, first-run banner, local test account, diagnostic badge and test model name are visible.
- [Same session after reload](N-SUBAGENT-RESULT-IMAGES/integration-reloaded.png) shows the chart and report again with the task sidebar closed. Both image elements had naturalWidth 640. The preview gradient overlaps the lower edge but the labels are legible.
- [Parent input](N-SUBAGENT-RESULT-IMAGES/integration-request.png) shows a browser rendering of the captured image block with shortened base64 and the decoded PNG. No headers, private paths or session identifiers are shown.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## Rework

PR #5405 started at 7d020f176971a0e54d7ac8cd4f55a182732196e4. Merge 68d6cd6c2 includes main 1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6 and preserves the feature and replay history. All 42 conflicts were generated request snapshots. I recorded them from the combined code and verified playback.

ToolStepGroup renders successful results while collapsed. In the truncated view it skips the running call already displayed by ToolCallDisplay. Expanded steps and folded turns keep their existing renderers. BackgroundReportImages is unchanged.

## 验收条件对照

> ① `SubagentResult` carries deduplicated, boundary-validated image references produced by subagents/delegated roles (screenshots and generated images inside workspace/artifact dirs), persisted to parent session history.

Passed. The host command below runs the real executor, collector and SessionRepository round trip, including worktree retention and canonical deduplication.

> ② When the parent model supports vision, returned images are passed so the parent model can inspect them during synthesis; the parent UI renders image previews that survive session reload.

Passed. Context assembly covers vision and text-only inputs. Chromium checked exact counts, unique accessible names, visibility and decoded width after each click and reload.

> ③ Reverse check: subagent runs with no images or with out-of-bounds image paths attach zero images and emit zero errors.

Passed. The executor's outside and none cases check zero attachments and no tool errors. The collector also rejects sibling sessions and missing files.

> ④ Automated tests cover ①–③ through the real `SubagentExecutor` / result-collector production path (plus renderer preview test). Reverse mutation: bypass boundary validation or strip `images` propagation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed. See both negative controls and restored runs below. The renderer test mounts TurnCard with a completed Task and clicks through the real step group.

> ⑤ Expected gain: Screenshots and charts produced by subagents appear directly in the parent conversation and can be visually summarized by the parent model, proven by executor, persistence, and UI preview tests.

Passed at the parent model input and rendered timeline. The preserved integration walkthrough above compares image bytes. This rerun did not evaluate live model interpretation.

## 反向变异

Before the renderer change, both folded assertions passed. Both failed immediately after clicking 用时 while the group was collapsed. The unchanged axe inventory also reproduced the CI failure.

```text
npx vitest run --maxWorkers=2 tests/renderer/components/turnCard.workDetail.test.tsx -t 'Task images' tests/scripts/a11yAxeRatchet.test.ts
 FAIL  tests/renderer/components/turnCard.workDetail.test.tsx > TurnCard work detail policy > shows each of 1 Task images once at every disclosure level
AssertionError: expected [] to deeply equal [ 'Chart 0' ]
 FAIL  tests/renderer/components/turnCard.workDetail.test.tsx > TurnCard work detail policy > shows each of 3 Task images once at every disclosure level
AssertionError: expected [] to deeply equal [ 'Chart 0', 'Chart 1', 'Chart 2' ]
      Tests  2 failed | 27 skipped (29)
npx vitest run tests/scripts/a11yAxeRatchet.test.ts -t 'axe e2e wiring'
AssertionError: expected [ 'app.spec.ts', …(47) ] to have a length of 47 but got 48
 ❯ tests/scripts/a11yAxeRatchet.test.ts:189:23
```

I copied subagentResultImages.ts, removed only the roots.some containment guard, ran the collector tests, restored from backup and verified equality with cmp. The same command then passed.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/subagentResultImages.test.ts
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects a managed screenshot from the current session and rejects sibling session screenshots
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
      Tests  2 failed | 4 passed (6)
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

## Acceptance self-check

```text
npm run acceptance:snapshot-replay:record && npm run acceptance:snapshot-replay
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮
npm run typecheck (exit 0)
> node node_modules/typescript7/bin/tsc --noEmit
npx vitest run --maxWorkers=2 tests/renderer/components/turnCard.workDetail.test.tsx tests/unit/renderer/toolCallDisplay.subagentImages.test.tsx tests/scripts/a11yAxeRatchet.test.ts
 Test Files  3 passed (3)
      Tests  32 passed (32)
npx vitest run --maxWorkers=2 tests/unit/agent/subagentExecutor.contextCompression.test.ts tests/unit/agent/subagentResultImages.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/services/SessionRepository.runtimeState.test.ts
 Test Files  4 passed (4)
      Tests  96 passed (96)
npx eslint src/renderer/components/features/chat/ToolStepGroup.tsx tests/renderer/components/turnCard.workDetail.test.tsx tests/e2e/swarm-chain.spec.ts (exit 0, no diagnostics)
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/swarm-chain.spec.ts
  ✓  1 tests/e2e/swarm-chain.spec.ts:75:1 › swarm event 从 EventBus 一路传到 DOM (17.4s)
  ✓  2 tests/e2e/swarm-chain.spec.ts:197:1 › dev route 拒绝格式非法的 body (13.4s)
  ✓  3 tests/e2e/swarm-chain.spec.ts:208:1 › pending launch request 会以内联卡片出现在聊天区 (17.3s)
  ✓  4 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (40.4s)
  ✓  5 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (3 images) (39.4s)
  5 passed (3.1m)
Scans: 5; rules with violations: 4; violating nodes: 51.
npm run gates:fast
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=d8f2cf53-f9ec-449c-ae6f-022ffcd1673b
```

Cloud lacks code-agent-private-archive/eval. The receipt lists provider, private, src-typecheck, shell, no-direct-app-exec, commit-checks, vitest, package-typechecks, tests-typecheck, shared-host-boundary and user-visible-leak as not run. Standalone checks above ran independently. PR #5405 remains draft.

## 任务书缺什么、我假设了什么

The current browser selector is tests/e2e/swarm-chain.spec.ts. Earlier paths above identify historical runs. The existing suite has no conflicting hooks and already uses axeTest and the configured reporter. The two parameterized cases retain the PNG checks and all three original swarm cases. I used system Chromium with video disabled. The affected suite ran without retries. The page-level axe report counted 42 color-contrast, five document-title, two aria-required-children and two nested-interactive nodes. Attribution is unknown. No broader visual baseline run this round.

|Seeded Task|Folded|用时 clicked, group collapsed|Group expanded|Reloaded|
|---|---:|---:|---:|---:|
|One PNG|1|1|1|1|
|Three PNGs|3|3|3|3|

This rework leaves the model contract and existing ticket prompt note unchanged. npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path returned docs/eval/prompt-receipts/ec893aa81c83098af9860f97eaa99663edb56015c09716cc61fea3e77c7dd279.json. No manual receipt or version changes. The executor remains 1,161 lines. No event schema or protected file edits in this rework.


## Integration at 239c729ba00cacdd0049ca512207dbec179b687d

Started directly at fetched PR #5405 tip `c86d9ef5872a8ad47cafb9eec84f382f6ad86757`. The second parent is fetched `origin/main` at `863f62a27a7baa55febdf25092ca7281f79fcb01`. Both ancestry checks passed. The sole conflict was concurrent additions to the request-replay README. Kept main's Excel entry and the delegated image entry. Main's tests and unrelated agent.ts changes were retained. No protected files were edited in this rework.

Compared the 42 production paths in the feature diff at the merge against `65c55ce9769b90ce045cb834c59e54fea0ed49bb` (last test commit documented by `71662e5c4d963ceb325dbf6d509040e3170a735f`). Five changed. Shared contract message.ts affects review of ①. Context assembly inference.ts and messageBuild.ts, model/types.ts and TurnCard.tsx affect ②, ④ and ⑤. Executor and boundary logic for ③ stayed identical. The earlier walkthrough at `d3a637bbc452a9d6a10bae431203eaaf75bd1b71` also predates ToolStepGroup changes. All five criteria were rerun. Earlier screenshots remain historical. ESLint found 1002 counted lines in messageBuild.ts after integration. Commit `96a2811f81402728d7fa54578de5b43386b0248b` only folds a compression import onto one line. Final checks use that code.

## 验收条件对照

> ① `SubagentResult` carries deduplicated, boundary-validated image references produced by subagents/delegated roles (screenshots and generated images inside workspace/artifact dirs), persisted to parent session history.

Passed. Vitest below ran subagentExecutor.contextCompression, subagentResultImages, spawnAgent.filesChangedLedger and SessionRepository.runtimeState. They exercise real executor completion, canonical deduplication, worktree retention and history round trips.

> ② When the parent model supports vision, returned images are passed so the parent model can inspect them during synthesis; the parent UI renders image previews that survive session reload.

Passed. contextAssembly.test.ts verifies grouped tool responses, session-scoped wake images and vision gating. turnCard.workDetail and toolCallDisplay.subagentImages cover folded and live rendering. Chromium checked one and three decoded previews before and after reload.

> ③ Reverse check: subagent runs with no images or with out-of-bounds image paths attach zero images and emit zero errors.

Passed. Executor cases outside and none assert no references or tool errors. Collector cases include missing files, symlink escapes and sibling session paths.

> ④ Automated tests cover ①–③ through the real `SubagentExecutor` / result-collector production path (plus renderer preview test). Reverse mutation: bypass boundary validation or strip `images` propagation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Passed. The mutation below failed twice in one run. The restored suite includes both renderer files and the real executor.

> ⑤ Expected gain: Screenshots and charts produced by subagents appear directly in the parent conversation and can be visually summarized by the parent model, proven by executor, persistence, and UI preview tests.

Passed at the model input and browser. See the fresh [parent timeline](N-SUBAGENT-RESULT-IMAGES/orders-parent.png), [reloaded timeline](N-SUBAGENT-RESULT-IMAGES/orders-reload.png) and [PNG decoded from the model input](N-SUBAGENT-RESULT-IMAGES/orders-wire.png). The scripted reader recovered 32, 44, 39, 61, 68 and 81 from the bar heights.

## 反向变异

Backed up src/host/agent/subagentResultImages.ts, removed only the roots.some containment guard at line 67, ran the collector suite, restored with cp and confirmed equality with cmp. The restored command includes both required executor and collector tests.

```text
npx vitest run --maxWorkers=2 tests/unit/agent/subagentResultImages.test.ts
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
 FAIL  tests/unit/agent/subagentResultImages.test.ts > subagent result images > collects a managed screenshot from the current session and rejects sibling session screenshots
AssertionError: expected [ { …(2) }, { …(2) } ] to deeply equal [ { …(2) } ]
      Tests  2 failed | 4 passed (6)
npx vitest run --maxWorkers=2 $(git diff --name-only origin/main HEAD -- tests | grep -E '\.test\.tsx?$')
 Test Files  11 passed (11)
      Tests  279 passed (279)
```

## Acceptance self-check

```text
npm run typecheck (exit 0)
> node node_modules/typescript7/bin/tsc --noEmit
npx vitest run --maxWorkers=2 $(git diff --name-only origin/main HEAD -- tests | grep -E '\.test\.tsx?$')
 Test Files  11 passed (11)
      Tests  279 passed (279)
npx eslint $(git diff --name-only origin/main HEAD -- '*.ts' '*.tsx') (exit 0)
✖ 5 problems (0 errors, 5 warnings)
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
✓ 设计系统门通过
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/swarm-chain.spec.ts tests/e2e/orders-temp.spec.ts
  ✓  1 tests/e2e/orders-temp.spec.ts:76:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (24.2s)
  ✓  2 tests/e2e/swarm-chain.spec.ts:75:1 › swarm event 从 EventBus 一路传到 DOM (5.3s)
  ✓  3 tests/e2e/swarm-chain.spec.ts:197:1 › dev route 拒绝格式非法的 body (3.6s)
  ✓  4 tests/e2e/swarm-chain.spec.ts:208:1 › pending launch request 会以内联卡片出现在聊天区 (3.6s)
  ✓  5 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (23.8s)
  ✓  6 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (3 images) (30.7s)
  6 passed (1.9m)
Scans: 6; rules with violations: 4; violating nodes: 50.
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=3958f6d2-cfd8-488a-94b8-f1c91cca246c
```

Only the inputs stage failed. Cloud lacks code-agent-private-archive/eval. The receipt marks these stages not run — provider, private, src-typecheck, shell, no-direct-app-exec, commit-checks, vitest, package-typechecks, tests-typecheck, shared-host-boundary, user-visible-leak. Standalone results above are independent. PR #5405 remains draft. The five warnings are non-null assertions in converter.ts. Axe counts are nonblocking page-level findings.

## 任务书缺什么、我假设了什么

Used the affected swarm-chain spec with installed Chromium and ffmpeg via temporary Playwright links. The diagnostic reported partial caches. The initial server start lacked pty.node. Rebuilt node-pty with matching Node headers. Five tracked tests and one temporary screenshot case passed. The latter used the same session fixture with a 640×330 chart and checked naturalWidth 640. Both screenshots show the test account, disconnected model banner and a gradient across the lower labels. The six bars remain readable.

The scripted input check and browser fixture ran separately. A temporary contextAssembly test copy substituted the same chart. An initial compressed-byte comparison failed because the output PNG had RGB instead of RGBA. Sharp decoded identical 844800-byte RGBA buffers. The RGB fixture passed the original byte check. A scripted reader of the projected block counted teal pixels down each bar center and rounded height divided by 2.5. Both vision and text-only cases passed (2 passed, 69 filtered). No tracked test was weakened. No live external model or semantic quality evaluation ran. The queue owns evaluation.

Kept the existing ticket-named docs/prompt-changes/N-SUBAGENT-RESULT-IMAGES.md under the redispatch rule. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` returned `docs/eval/prompt-receipts/0db0595545399783b55e72906418c12b3cc02811eaa1e1cc93d1e90c265216f1.json`. No receipt or PROMPT_VERSION edits. Executor remains 1161 lines. No agentEventSchemas.ts changes.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
