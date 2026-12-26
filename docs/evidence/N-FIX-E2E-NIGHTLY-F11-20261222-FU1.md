# N-FIX-E2E-NIGHTLY-F11-20261222-FU1

Cloud checkout started clean with no FU1 branch or evidence. Base b981235e3, implementation 347475fd2. Evidence covers the host and its contracts. Real-model acceptance remains open.

## ① Ticket item: "After a background task has successfully read the venue and entry code, the wake turn no longer ends silently with only `wake_noop`; the user receives the result." Unit tests through `createForegroundWake` show, for a completed task: no `wake_noop` in the allowed tools or contract, and the new closing rule present. One test for the normal contract and one for the continuation contract.

See the two test names under ③. All changed expectations in foregroundWake.test.ts follow.

- The completed case in “wakes for %s” now excludes wake_noop from the tool list because a successful hand-off promises a reply. The failed case still requires the tool.
- That completed contract now forbids the tool name and requires the internal-record explanation and text conclusion because the model mistook history for a delivered report. The failed case still requires the original silent instruction.
- “keeps office-deliverable foreground turns unchanged” now excludes wake_noop on the completed wake even with a supplied foreground tool list. The same reporting obligation applies to office results.
- NEO-072/NEO-050 adds three checks for the tool list, contract exclusion and delegate-or-report instruction because missing outputs still require a next step. All previous continuation checks remain.
- The failed-without-actions test in executedActionsOnTimeout.test.ts is unchanged. No test-only exports.

## ② Fallback tests through `createForegroundWake`: (a) turn ends with no visible reply → exactly one delivered assistant message with the card summary; (b) turn reports → none; (c) turn delegates the continuation → none; (d) turn errors → only the existing failure note; (e) a question was shown → none; (f) no text → none, and the distinct log reason appears.

foregroundWakeFallback.test.ts covers all six paths, including both question aliases, another task’s card, repeat delivery, correlation and missing_card_summary. The host reads only the matching system row’s backgroundTaskResult.summary. A missing row is treated as missing text to avoid leaking model-only material. Question detection uses the shared callOpensUserQuestionCard predicate on visible assistant messages. The continuation fixture initially pointed to a nonexistent directory, which bypasses disk checks. It now uses the existing test directory.

## ③ Reverse mutation: restore the old must-report condition → the named test in ① goes red; remove the fallback → ②(a) goes red. Paste the raw red lines, restore from a backup copy, show green.

Saved foregroundWake.ts with cp, restored from that copy after each mutation, and checked byte equality with cmp. Ran the normal and continuation cases with the old condition, then removed the completed fallback block and ran the silent case.

```text
 FAIL  tests/unit/services/foregroundWake.test.ts > foreground task-result wake > wakes for completed with hidden input, a read-only tool face and no foreground brain block
AssertionError: expected [ 'steer_task', 'cancel_task', …(8) ] to not include 'wake_noop'
 FAIL  tests/unit/services/foregroundWake.test.ts > foreground task-result wake > NEO-072/NEO-050: keeps delegate_task available on wake when an intermediate check completes with requested deliverables still missing on disk
AssertionError: expected [ 'steer_task', 'cancel_task', …(9) ] to not include 'wake_noop'
 FAIL  tests/unit/services/foregroundWakeFallback.test.ts > completed foreground wake > delivers the card summary once after a silent turn
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times

npx vitest run tests/unit/services/foregroundWake.test.ts tests/unit/services/foregroundWakeFallback.test.ts tests/unit/services/commandCenter/executedActionsOnTimeout.test.ts
 Test Files  3 passed (3)
      Tests  68 passed (68)
```

## ④ Real run, original scenario: `npm run test:e2e:core -- --only F11 --repeat 5 --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11` with the current dogfood model → 5/5. If an attempt fails for another reason, keep it, name the reason and do not merge rounds. Path proof for each attempt, from the raw SSE file: the wake turn's `model_response` line whose `visibleToolNames` has `task_status` and does not have `wake_noop`, and the final non-meta assistant message containing both facts.

Blocked before attempt 1. The command above exited during harness discovery. Home abbreviated below.

```text
e2e-core: 找不到 neo-realrun（~/work/fleet-console/mini/bin/neo-realrun.mjs）；用环境变量 NEO_REALRUN_BIN 指向它
```

## ⑤ Real run, file scenario: `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` (`neo-realrun.mjs start` prints `workspace`), then the prompt "Use `delegate_task` to turn 会议纪要.md into a three-point weekly summary in the background. Reply here with the three points when it finishes; no file needed." Run it 3 times in new sessions. Path proof: the `delegate_task` call in `run-N.sse`, the `Foreground wake starting` line with `status` completed in the server log, and the non-meta assistant row in `db-N.json` with the three points. Exactly one report per task.

Blocked. Cloud lacks fleet-console including mini/loops/templates/REALRUN-RECIPE.md, the runner and the meeting fixture. No workspace, sessions, SSE, server logs or database dumps were generated.

## ⑥ Restart variant on one session from ⑤: `kill9`, `restart`, `dump` → the report row is still there once.

Blocked by ⑤. The unit repeat check does not establish restart persistence.

## ⑦ Expected gain: when a background task succeeds, the user always reads its answer in the same chat without asking again — proven by ④ and ⑤ (real runs with the model in `~/.ship/grab/realrun-dev-model`), raw output and one F11 result screenshot attached. A mechanism-only result does not satisfy this.

Unproven. The dogfood model configuration is also absent. No F11 screenshot or live text was available for review of names, sentences, raw commands, paths, tool names or English states. No permission cards appeared or were approved. No receipts. Auto-approval was never enabled.

## Cloud checks

The fault is in the host’s wake decision and delivery after a worker returns. Changing the browser lane would mask it. Regression range covers tests/scripts, tests/unit/services, tests/unit/agent and tests/unit/task in separate invocations. No renderer or browser lane changes. The affected real E2E is F11 above.

Node v24.22.3. Standard npm ci hit EAI_AGAIN on api.nuget.org during the ONNX installer. Used the AGENTS §8 ignore-scripts bootstrap, rebuilt native SQLite and node-pty, and installed vercel-api dependencies. The browser diagnostics found system Chromium. The bundled download returned HTTP 403. Playwright used the installed Chromium via local cache links for tests that hardcode bundled paths.

```text
npx eslint src/host/services/commandCenter/foregroundWake.ts tests/unit/services/foregroundWake.test.ts tests/unit/services/foregroundWakeFallback.test.ts
exit 0, no diagnostics
npm run -s typecheck
exit 0, no diagnostics
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run acceptance:snapshot-replay:record
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=b981235e38，敏感变更 0 个，快照变更 42 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=b981235e38，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

The first recording lacked pty.node. After rebuilding it, all cases recorded. None contains background_task_hidden_wake. Only message 0 and the general tool list changed in each canonical request, including the date, Linux platform, shell and timezone. Excluded the unrelated 42-file churn and repeated sync on the submitted tree. The two tests in ① exercise the actual contract.

### Directory runs and reruns

```text
npx vitest run tests/unit/services
 Test Files  18 failed | 530 passed (548)
      Tests  107 failed | 5062 passed | 7 skipped (5176)
npx vitest run tests/unit/task
 Test Files  40 passed (40)
      Tests  600 passed (600)
npx vitest run tests/scripts
 Test Files  4 failed | 154 passed | 2 skipped (160)
      Tests  10 failed | 1514 passed | 21 skipped (1545)
```

All 18 failed service files passed in reruns. Used the Debian sqlite3 CLI on PATH, system Chromium, a child subreaper for real process cleanup, and unset CODE_AGENT_SKIP_CLOUD_SESSION_LIST for mocked session sync tests that exercise the default. The mixed reruns below include script tests. Counts are separate from the original runs.

```text
appCacheRetention + popplerReleaseGate
      Tests  48 passed (48)
keptResultPage.realChromium + esbuildExecutableArtifacts + nightlyReport
      Tests  2 failed | 19 passed (21)
audioRetention + audioRetentionClear + terminalTreeExit.realProcess + presentationPreviewRetention + sessionManager.titleRevert + sessionManager.cloudSync
      Tests  50 passed (50)
sessionTitleCloudPush + meetingMinutes + audioRetentionSweepBatch + cacheRetentionStatus + freshUserChannel + meetingImport + meetingRecords + desktopAudioCapture.meeting + browserProcessWatchdog + audioCrossEcho
      Tests  68 passed (68)
esbuildExecutableArtifacts + evalRetiredCases (--maxWorkers=1)
      Tests  1 failed | 10 passed (11)
```

Poppler passed with umask 022 and the retired-case timeouts cleared in isolation. Two unrelated script failures remain. esbuild.config.ts copies src/web/webServerBootstrap.cjs, checked out here as 0600. The test expects 0644. Chromium policy blocks the local report HTML. No test, browser policy or build changes made.

```text
 FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps webServer non-executable because it has no shebang
AssertionError: expected 384 to be 420 // Object.is equality
tests/scripts/nightlyReport.test.ts
Error: page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR
```

```text
npx vitest run tests/unit/agent
 Test Files  12 failed | 505 passed | 2 skipped (519)
      Tests  81 failed | 7612 passed | 51 skipped (7744)
computerUseScreenshotRuns + subagentLeftoverShells (SQLite CLI and child subreaper)
      Tests  182 passed (182)
workflowStallDetector.restart (child subreaper)
      Tests  2 passed (2)
```

The remaining 73 failures are in local HTML game and preview tests. Chromium denied file navigation in these paths. For example, the captured runtime smoke error begins with “无法运行交互 smoke 验收: page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR”. Some downstream assertions only report absent metrics. These files remain red.

- toolExecutionEngine.hooks (3), gameArtifactValidator (29), gameArtifactValidator.breakout (10)
- toolArtifactValidationLifecycle.lightPlayability (4), gameArtifactRuntimeSmoke.lightPlayability (6)
- artifactPreviewHealthInteraction (12), artifactPreviewHealthParity (1), visualSmoke (3), browserHostPreview (5)

Evidence classes cover static-contract, hermetic-protocol and fault-injection. No real-runtime claim for this fix. The full repository suite was not run.

### Fast gate

```text
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=3e8c5c87-2b7c-4c27-809c-3fd8ef09e353
node scripts/tsc-tests-ratchet.mjs
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
```

The input gate requires code-agent-private-archive/eval or a configured NEO_EVAL_ANSWERS_DIR. One gate failed and 11 did not run. The receipt predates this evidence addendum. Ran the test TypeScript ratchet separately. Draft only under the Cloud exception pending private CI and mini acceptance.
