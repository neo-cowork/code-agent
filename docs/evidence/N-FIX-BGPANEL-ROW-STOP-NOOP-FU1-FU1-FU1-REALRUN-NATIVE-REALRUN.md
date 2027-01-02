# N-FIX-BGPANEL-ROW-STOP-NOOP-FU1-FU1-FU1-REALRUN-NATIVE-REALRUN

Baseline `origin/main` f2f4091e3b6164bcefda064c5fdba3bfba7c11ac fetched at start. All run IDs below refer to test commit 4eb603b8ef527a9a052586a1aaa52b09ba5b0a16, plus the stated temporary edit for each negative control. Linux, Node v24.22.3, code-agent 0.35.0 source, Vitest 5.1.2 and jsdom. No packaged build. Subsequent commit adds documentation only.

Test T = `tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx`. Run command for A, B and G1–G3 was `npx vitest run --maxWorkers=2 tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx`. Raw log names below are redacted basenames with original line numbers. Excerpts are embedded here so they survive collection.

## Existing coverage at baseline

| File and lines | Partial proof | Missing links |
|---|---|---|
| tests/unit/tasks/backgroundTaskEmptyLogCompletion.test.ts:10–27 | ①② hand-written exit-0 snapshot, empty log, completed row and notification | No process, copy, panel, hook or ③ |
| tests/renderer/components/sessionAgentsPanel.finishedShellStop.test.tsx:188–248 | ① background sleep reaches a terminal state, panel handles stop | Forces running for stop. No copy, terminal badge or ②③ |
| tests/unit/tools/modules/shell/bash.backgroundTimeout.test.ts:23–26,118–167 | ③ missing-file process, failed ledger status and title checks | Sandbox mocked, no stderr proof, panel or toast counts. No exact ①② chain |
| tests/renderer/hooks/useBackgroundTaskSync.test.tsx:45–86,113–134,175–197,229–257 | ②③ hook invalidation and toast routing | Mock store and toast, synthetic notices. No live drain, process or ① |

## 验收条件对照

> ① Silent success. In a temp workspace containing `notes.txt` (multi-line, with some non-ASCII text), run through `bashModule` with `run_in_background: true`, `description: '归档笔记'` and exactly `mkdir -p archive && cp notes.txt archive/` (no `echo`). Assert: `archive/notes.txt` is byte-identical to the source; captured output and the task log file are both empty; exit code is 0; ledger row `shell:<taskId>` is `completed` with no failure. Feed the panel through the store's real `listTasks` read, not a hand-built task: the row's status text is exactly `完成`, it lacks `text-badge-danger`, and no row in the panel shows `失败`. Path proof: print `meta.background`, the task id, exit code and row status.

> ② One notice for that same task. The saved drain response holds exactly one entry for the row: type `task_completed`, title `后台任务完成`, no `task_failed`, and a message without `退出码 0`. Through `useBackgroundTaskSync`, exactly one success toast and zero error toasts are created, still true after the second sync; the toast text contains no exit code, raw command or log path. State in evidence that this is the in-app toast and that dispatch of a macOS system notification is NOT proven here.

> ③ Real failure. Through the same entry, with `archive/` present and no `missing-report.txt`, run exactly `cp missing-report.txt archive/`. Assert: non-zero exit code; stderr names the missing file (so the failure is not a sandbox or launch error); ledger row `failed`; panel status text starts with `失败` and has `text-badge-danger`; exactly one `task_failed` entry titled `后台任务失败` and no `task_completed`; exactly one error toast and zero success toasts, still true after the second sync.

> ④ Evidence and expected gain. Give one table for ①–③ with command, exit code, task id, ledger status, panel text, notification count by type and toast count by type, copied from raw test output with home and temp paths redacted. Expected gain: a user whose background command finishes silently sees it as completed instead of a false failure, while a real failure is still reported — proven at integration level by ①–③. State plainly what remains unproven: visibility of a macOS banner, dispatch of a system notification, and behavior inside the packaged app.

> ⑤ Reverse mutation. Back up `src/host/task/backgroundTaskSnapshotAdapters.ts` outside the repo. (a) Make `mapShellStatus` return `failed` for `completed`: the ①/② test goes red. (b) Restore, then make it return `completed` for `failed`: the ③ test goes red. Paste the raw red lines under `## 反向变异`, restore from the backup copy (not `git checkout -- <file>`), show green again and an empty diff for that file.

### Passed under the replacement method

G1 ran both commands via `bashModule.createHandler().execute` (T:138–165). The host calls `startBackgroundTask(sandboxed.command,…)` at src/host/tools/modules/shell/bash.ts:698. The real close handler selects status at src/host/tools/shell/backgroundTasks.ts:340. T:62–93 connects window.domainAPI to src/host/ipc/backgroundTaskLedger.ipc.ts:111–144. The panel target is `agents-panel-status-shell:<taskId>` (src/renderer/components/TaskPanel/SessionAgentsPanel.tsx:290–300).

| Clause and G1 raw line | Command | Exit | Task ID | Ledger | Panel | task_completed / task_failed | success / error toasts |
|---|---|---:|---|---|---|---|---|
| ①② bg-green1:4 | `mkdir -p archive && cp notes.txt archive/` | 0 | 8b0e6ec0-7b60-49bf-b115-4774816de53d | completed | 完成 | 1 / 0 | 1 / 0 |
| ③ bg-green1:5 | `cp missing-report.txt archive/` | 1 | 2e2a8cb7-7b6f-42d4-9537-ace8b2e2c520 | failed | 失败：命令未能成功完成 | 0 / 1 | 0 / 1 |

```jsonl
{"sessionId":"copy-completed","input":{"command":"mkdir -p archive && cp notes.txt archive/","run_in_background":true,"description":"归档笔记"},"background":true,"taskId":"8b0e6ec0-7b60-49bf-b115-4774816de53d","exit":0,"output":"","logBytes":0,"row":"completed","panel":"完成","danger":false,"noticeId":"shell:8b0e6ec0-7b60-49bf-b115-4774816de53d:terminal:completed","title":"后台任务完成","drains":[1,0],"task_completed":1,"task_failed":0,"success":1,"error":0,"toastId":"toast-1","toast":"「归档笔记」已完成，耗时 不到 1 秒。"}
{"sessionId":"copy-failed","input":{"command":"cp missing-report.txt archive/","run_in_background":true},"background":true,"taskId":"2e2a8cb7-7b6f-42d4-9537-ace8b2e2c520","exit":1,"output":"[stderr] cp: cannot stat 'missing-report.txt': No such file or directory\n","logBytes":73,"row":"failed","panel":"失败：命令未能成功完成","danger":true,"noticeId":"shell:2e2a8cb7-7b6f-42d4-9537-ace8b2e2c520:terminal:failed","title":"后台任务失败","drains":[1,0],"task_completed":0,"task_failed":1,"success":0,"error":1,"toastId":"toast-2","toast":"「复制 missing-report.txt 到 archive」失败：命令未能成功完成，耗时 不到 1 秒。"}
```

- ① 60bbaf16cc5e8c0c visual. G1 bg-green1:4, T:146–184,205–210. Multi-line UTF-8 source, identical bytes, zero captured and flushed log bytes, no row failure. Expected 完成 with no danger class or failed row, observed exactly that in the DOM.
- ② 596fbeaea0aa92ae runtime. Same task, G1 bg-green1:4, T:117–119,186–203,215–219. Expected one 后台任务完成 and one success toast. Observed 1 then 0 notices, direct drain empty after initial hook consumption, one unique toast ID across both reads. No 退出码 0 in message or exit code, command or log path in toast. This is an **in-app toast** (src/renderer/hooks/useBackgroundTaskSync.ts:90–94). Dispatch of a macOS system notification is NOT proven here.
- ③ 2e44707da430c192 runtime. G1 bg-green1:5, T:138–148,175–219. Expected missing-file failure with archive present. Observed cp stderr naming missing-report.txt, exit 1, failed row, danger class, one 后台任务失败 and one error toast across both syncs.
- ④ dc8438b2203865ab visual. G1 bg-green1:4–5, T:205–228. The two observed DOM states and toast totals support the expected gain at integration level. Silent completion avoids a false failure while a real failure stays visible.
- ⑤ A and B below failed as expected at T:182. Restored G1–G3 passed.

## 反向变异

Failed cases were intentional controls only. Copied `src/host/task/backgroundTaskSnapshotAdapters.ts` to a unique mktemp file outside the repository. Changed one return in mapShellStatus (lines 47–51) at a time. Copied the backup back after each run.

A completed → failed, expected ①② red and ③ green. Observed bg-completed:34–40,51–54

```text
 FAIL  tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx > SessionAgentsPanel background copy outcomes > mkdir -p archive && cp notes.txt archiv… → completed
AssertionError: expected 'failed' to be 'completed' // Object.is equality

Expected: "completed"
Received: "failed"

 ❯ tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx:182:25
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  11:20:13
   Duration  5.97s (import 35%, transform 33%, environment 22%, tests 9%, setup 1%)
```

B failed → completed, expected ③ red and ①② green. Observed bg-failed:26–32,43–46

```text
 FAIL  tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx > SessionAgentsPanel background copy outcomes > cp missing-report.txt archive/ → failed
AssertionError: expected 'completed' to be 'failed' // Object.is equality

Expected: "failed"
Received: "completed"

 ❯ tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx:182:25
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  11:20:20
   Duration  5.15s (import 35%, transform 31%, environment 22%, tests 11%)
```

Backup comparison passed. Empty diff after restoration

```text
$ git diff --exit-code -- src/host/task/backgroundTaskSnapshotAdapters.ts
$ echo "diff exit=$?"
diff exit=0
```

Restored G1, G2, G3 in order (bg-green1:7–10, bg-green2:7–10, bg-green3:7–10)

```text
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  11:20:26
   Duration  4.69s (import 35%, transform 27%, environment 21%, tests 16%)
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  11:20:31
   Duration  5.20s (import 39%, transform 31%, tests 15%, environment 14%, setup 1%)
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  11:20:38
   Duration  7.12s (import 45%, transform 25%, tests 16%, environment 13%)
```

## Acceptance self-check

- [x] ①②③④ integration assertions and evidence. Three consecutive runs, 6 passed, 0 failed, 0 skipped.
- [x] ⑤ Two targeted negative controls, clean restoration. No production edits or test-only exports.
- [x] Public static checks on restored test commit, raw console summary below. The supplemental check extends tsconfig.tests.json with src/**/* and T.
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Mini-only `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/renderer/components tests/unit/tasks tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx` unavailable in cloud. No summary.
- [ ] Final HEAD CI typecheck pending at handoff. CI proves only explicit job requirements. Full gate still required downstream.

```text
$ npx eslint tests/renderer/components/sessionAgentsPanel.silentShellOutcome.test.tsx
eslint exit=0
$ npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck exit=0
src + test exit=0
$ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

Evidence tiers per docs/testing-evidence-classes.md:9–16 — static-contract (types and lint), hermetic-protocol (in-process bridge and jsdom assertions), fault-injection (A/B), real-runtime limited to Linux child processes and filesystem.

## 任务书缺什么、我假设了什么

The replacement method supersedes the original desktop steps. Original native clauses remain unrun.

- ① 60bbaf16cc5e8c0c 在已授权辅助功能、录屏及系统通知的 macOS Aqua 会话中核对指定 Agent Neo Dev.app 构建与运行提交，①发「在后台建 archive 文件夹并把 notes.txt 复制进去，完成后告诉我」，核实目标副本一致、命令无输出且退出 0，截图专家面板对应行「完成」且无红色失败行，
- ② 596fbeaea0aa92ae ②连续录屏确认同任务只收到一条「后台任务完成」系统横幅，无「后台任务失败」或「退出码 0」，
- ③ 2e44707da430c192 ③发「在后台把不存在的 missing-report.txt 复制到 archive 文件夹，完成后告诉我」，真实复制非零退出、行显示失败且收到失败系统通知，
- ④ dc8438b2203865ab ④证明桌面用户看到静默成功为完成且不再误报失败，留构建、权限与焦点、同会话任务标识、原始调用、终态库行、投递记录、截图和横幅计数，证据脱敏

No original images, focus or permission checks, recording, native banner visibility or count, system notification dispatch or packaged-app behavior. The separate session path is src/host/services/infra/notificationService.ts:749. No model or macOS sandbox-exec ran. Linux used the production wrapper without a sandbox mock. Polling was disabled to isolate a single bridge invalidation. No UI implementation changed, so no affected Playwright suite or full suite ran.

Resolved setup failures. Initial npm ci reported `getaddrinfo EAI_AGAIN api.nuget.org`. Repository cloud bootstrap with --ignore-scripts and npm run rebuild-native:system passed. An initial supplemental type probe limited to declarations and T omitted source context (`TS2550: Property 'findLastIndex' does not exist on type 'ModelMessage[]'`). Including all src and inherited types passed. No gate or product assertion remains red.
