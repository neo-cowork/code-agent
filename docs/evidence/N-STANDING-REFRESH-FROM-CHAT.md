# N-STANDING-REFRESH-FROM-CHAT

Acceptance baseline `origin/main` at `b981235e38af72d19d49979ce1bca08815a0c57d`, fetched before implementation.

## Acceptance evidence

> ① When a user asks in chat to periodically refresh a specific artifact (e.g. updating a named tracker/report every morning at 08:00), `schedule_task` and `ScheduleConfirmCard` identify the target artifact and explicitly name the target file on the confirmation card.

The chat-intent tests cover both languages. The tool tests exercise workspace-relative and absolute paths against real files. The confirmation-card tests assert the localized label and exact absolute path.

> ② Confirming the card creates the cron job with valid `metadata.artifactRefresh` matching the existing `artifactStandingRefresh` contract so versioned refresh and preview auto-update indicator engage automatically.

The card tests confirm through the production submit hook, parse the outgoing metadata with `getArtifactRefreshMetadata`, and find the job using the same `findStandingRefreshJob` matcher used for preview lookup. They check the 08:00 cron expression and the exact target in the agent prompt.

> ③ Reverse check: requests that do not reference a concrete artifact (e.g. "remind me to drink water every day") create an ordinary scheduled task with no `metadata.artifactRefresh`.

The tool test checks the reminder draft has no target. The card tests in both languages check that a reminder has no target row and saves without the refresh key, even if the draft generator proposes artifact metadata.

> ④ Automated tests cover ①–③ across `scheduleTask` and `ScheduleConfirmCard` (zh and en; Playwright check with pre-installed Chromium if web build runs). Reverse mutation: strip `metadata.artifactRefresh` attachment on confirmation in a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

See Cloud results and reverse mutation below.

> ⑤ Expected gain: Users can turn an existing report or tracker into an auto-refreshing versioned artifact with one sentence in chat and explicit confirmation, proven by tool and confirmation-card tests.

The tool passes the validated file path through the host draft registry. A confirmation click is required before the renderer sends its create request. The payload supplies the standing-refresh instruction and file identity alongside the user’s actual schedule.

## Implementation decisions

- Bind an existing regular file from the conversation’s working directory. Resolve symlinks before checking containment and reject unresolved paths, directories, and paths outside the workspace.
- Use the user’s instruction and the existing refresh prompt builder. Keep the generated recurring expression and timezone. The metadata cadence uses the contract’s hourly, daily, or weekly categories, and the existing preview reads the actual schedule to display custom timing.
- Keep refreshes local because the file lives in the local workspace. Offer recurring timing edits on a bound card.


## Reverse mutation

Backed up `useChatInputSubmit.ts` and removed the confirmation spread that attaches `artifactRefresh`. Ran `npx vitest run --maxWorkers=2 tests/renderer/components/chatInput.scheduleConfirmArtifact.test.tsx` and received exit code 1. Restored the backup and compared it byte for byte.

```text
 FAIL  tests/renderer/components/chatInput.scheduleConfirmArtifact.test.tsx > standing artifact refresh confirmation > names the target in zh and persists standing refresh on confirmation
AssertionError: expected undefined to deeply equal { …(3) }
+ Received:
undefined
 FAIL  tests/renderer/components/chatInput.scheduleConfirmArtifact.test.tsx > standing artifact refresh confirmation > names the target in en and persists standing refresh on confirmation
AssertionError: expected undefined to deeply equal { …(3) }
+ Received:
undefined
 Test Files  1 failed (1)
      Tests  2 failed | 2 passed (4)
```

## Cloud checks

`npx vitest run --maxWorkers=2 tests/unit/tools/cron/scheduleTask.test.ts tests/renderer/components/chatInput.scheduleConfirm.test.tsx tests/unit/app/scheduleTaskChatIntent.test.ts tests/renderer/components/chatInput.scheduleConfirmArtifact.test.tsx` passed after restoring the mutation.

```text
 Test Files  4 passed (4)
      Tests  291 passed (291)
```

The host Chinese error ratchet, design system check, attention budget ratchet, and copy check passed.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

`npm run gates:fast` stopped during input validation. The Cloud checkout has no `code-agent-private-archive/eval` and no `NEO_EVAL_ANSWERS_DIR` override. The private casebank check and remaining fast-gate steps require downstream execution.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=bc8c07af-a61c-4c2b-91eb-547eb31b4e8e
```

`npm run typecheck` exited 0 with no diagnostics. `npx eslint` on all 14 changed TypeScript and TSX files exited 0 with no diagnostics.

The existing draft request, standing-refresh settlement, host preview lookup, and shared metadata suites passed on rerun with a 90-second test timeout after the cold Cloud host import exceeded the default 30 seconds.

```text
 Test Files  4 passed (4)
      Tests  56 passed (56)
```

The first dependency install hit an optional NuGet download failure. The Cloud install with lifecycle scripts disabled succeeded, followed by the repository native rebuild and a local `node-pty` rebuild using cached Node headers. Both snapshot commands and the synchronization gate then completed.

```text
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=b981235e38，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮
```

`npm run verify:browser-runtime` exited 0. The web and renderer builds ran in Cloud. Playwright extended the schedule confirmation config to use preinstalled Chromium 156 at `/usr/bin/chromium` against those bundles. The two targeted cases intercept the draft and create IPC responses and assert the actual confirmation request body in the browser.

```text
  ✓  1 tests/e2e/scheduleConfirmSourceChatShots.ts:184:3 › zh: chat draft shows the exact refresh target and confirms the binding (20.7s)
  ✓  2 tests/e2e/scheduleConfirmSourceChatShots.ts:184:3 › en: chat draft shows the exact refresh target and confirms the binding (19.2s)

  2 passed (49.5s)
```

证据档位：static-contract（typecheck、ESLint、棘轮门）+ hermetic-protocol（工具、确认卡与真实 Chromium 中的 IPC 检查）+ fault-injection（移除元数据后两条用例失败、还原后通过）

## After merging main at e3bc95da54

- The card overflowed the 1200×800 window by 14 px on main as well. The run location now sits on one line with its label, and file-bound cards omit it because those tasks only run locally. All eight browser cases report no overflow, including the target-file card in both languages.
- The displayed path folds the home folder to `~`. The saved metadata keeps the full path.
- A workspace opened through a link keeps the conversation's own path, so the preview finds the job. Links that lead outside are still rejected.
- Planned actions on a file-bound card come from the user's request. The fixed refresh steps previously showed up there as "Save note".

预审后补一处：6 段 cron（首段是秒，如 `0 0 8 * * *`）原先会把“每天”存成“每周”、把“每小时”存成“每天”，预览头的频率在任务载荷缺调度时会跟着错。现在先去掉秒位再判断。新增 6 条频率用例，修前 2 failed / 10 passed，修后连同相关确认卡用例 263 passed。

## CI shard 3/6 failure on 841bc7c28c

`tests/unit/host/lsp/manager.stallWatchdog.test.ts` ("a pending initialize request logs no stall…") was the only red test in run 52074950461. It is an existing intermittent failure on main, not caused by this branch, and is not fixed here.

- Repeated alone on macOS: clean `origin/main` 1d19909e82 failed 3 of 10 runs, this branch failed 6 of 10. None of the files changed here is in the test's import graph.
- Cause: `registerOwnedLanguageServer` in `src/host/lsp/processOwnership.ts` (added in #4999) runs `ps` synchronously and starts a watchdog process right after each language server spawn. On a busy machine that blocks the event loop past the test's 100 ms limit. With those calls disabled in a throwaway copy of main, 10 of 10 runs passed.
- The CI retry cannot recover: the first attempt leaves its LSP request open, so the retry sees two open requests where it expects one.
