# N-CHANNEL-STOP-NATURAL-FU1

Baseline `origin/main` at `a81587b5cec009fd4f090fc1c61519dd6fd44348`. Tests only. The cloud checkout contained no earlier feature branch, edits, evidence or open PR.

## 验收条件对照

> ① Feishu: while a task is running, send only 「停」; "已停止" comes back within 3 seconds (ledger asked for a device screenshot; the approved substitute is the timed production-entry run).
>    - ①a during WebSearch: user task 「查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我」. Prove the pending source was called before the stop.
>    - ①b during another executing tool: a Bash command from a real task, such as a slow export script in the temp workspace. Prove the process started, and that it is gone after the stop.
>    - For both: elapsed real time from delivering 「停」 to the "已停止" outbound is under 3000 ms; the only texts after the start acknowledgement are exactly one "已停止"; `cancel` ran on the real `AgentOrchestrator`; the run is no longer processing; no outbound text contains "[cancelled]" for at least 5 s afterwards, including after the pending source finally settles.

Passed in the reaping environment below. The registered handler gets the exact Chinese request on feishu-1. The source spy must be called before delivery. It stays unresolved until 4500 ms after the stop starts. The Bash script writes its PID and replaces itself with sleep for 60 seconds. Signal zero succeeds before 停 and must throw ESRCH after cancellation, before any test cleanup. Both tests measure receipt and completion separately from the same monotonic start, each strictly under 3000 ms. They check the real cancel('user') receiver, isProcessing() and the entire outbox after another five seconds.

> ② Telegram: the same as ①, as separate cases ②a and ②b on `telegram-1`.

Passed under the same conditions. Separate chat IDs and the same assertions cover both tools. See the initial cloud PID 1 finding below for both channels.

> ③ Telegram: the "/" menu offers stop/new/status with Chinese descriptions. Run `telegramCommandMenu.test.ts`, then call only `getMyCommands` with `language_code=zh` for the test bot, using `TELEGRAM_TEST_BOT_TOKEN` from `~/.ship/creds/neo-test-telegram.env`. Paste the three descriptions. Also record the default-language result. Never print the token or a URL containing it, and do not call any write method. If the call fails, paste the redacted error and mark that half unproven.

Registration test passed. Live zh and default both unproven. See 真实运行.

> ④ `/status` replies in Chinese in the form 「正在运行 · 上下文已用 N%」. In the integration file, send `/status` while a tool is executing and the real context health service has usage from the first model reply; expect a match for that form. Also add the deterministic unit case (running + 15%). Neither may reach the model.

Passed. The provider streamed usage of 12000 prompt and 30 completion tokens with the tool call. During pending WebSearch the real context service supplied the percentage. Neither provider request count nor sendMessage count increased. Unit output was 正在运行 · 上下文已用 15% with unchanged sendMessage count.

> ⑤ Expected gain: phone users who do not know any command can stop a task that has gone off track. Proven by ①② using the plain word 「停」, never `/stop`. State the remaining limit: the display inside the phone apps was not verified.

①② used only 停 to stop. The display inside the phone apps was not verified. No chat login, IM traffic, packaged app or external model.

> ⑥ Reverse mutation: back up `src/host/tools/modules/network/webSearch.ts`, make its execute path wait only for `this.search(...)` without the abort race, and show ①a and ②a go red. Paste the raw red lines under `## 反向变异` and reference them here. Restore from the backup, confirm with `cmp`, and rerun green.

Passed. See 反向变异 for the two failed receipts and restored results.

> ⑦ Stability: run the new integration file three times in a row and paste each summary with the measured stop times. Raise no limit above 3000 ms and add no retry.

See 真实运行 for three consecutive runs. No test retries. Setup, waiting for tool start and observation after cancellation are outside the measured deadline.

## 真实运行

### Hermetic run

The adapter records outbound text with performance.now(). ChannelAgentBridge, TaskManager, SQLite, durable registry, AgentOrchestrator, context health, WebSearch and Bash are real. The model uses loopback HTTP SSE. Only the search source list, external LSP installation and channel adapter are substituted. The fixture answers a one-time approval only for its own Bash script.

Linux in this cloud uses tail as PID 1. For the recorded runs a parent reaped orphans like a normal init process. It did not signal tasks or change the test command. Reproduce in this container with the following command for each run.

```sh
python3 -c 'import ctypes,os,sys,subprocess
assert ctypes.CDLL(None).prctl(36,1,0,0,0)==0
p=subprocess.Popen(sys.argv[1:])
while True:
 try: pid,status=os.wait()
 except ChildProcessError: break
 if pid==p.pid: p.returncode=os.waitstatus_to_exitcode(status)
sys.exit(p.returncode)' npx vitest run tests/integration/channels/channelNaturalStop.test.ts --reporter=verbose
```

Run 1

```text
①a feishu-1 source called 已停止 46 ms
①a idle 73 ms
②a telegram-1 source called 已停止 77 ms
②a idle 110 ms
①b feishu-1 started PID 2381 已停止 175 ms
①b idle 225 ms
②b telegram-1 started PID 2424 已停止 101 ms
②b idle 135 ms
④ 正在运行 · 上下文已用 5%
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  38.44s (tests 100%)
```

Run 2

```text
①a feishu-1 source called 已停止 75 ms
①a idle 110 ms
②a telegram-1 source called 已停止 34 ms
②a idle 69 ms
①b feishu-1 started PID 2538 已停止 88 ms
①b idle 110 ms
②b telegram-1 started PID 2601 已停止 112 ms
②b idle 148 ms
④ 正在运行 · 上下文已用 5%
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  39.78s (tests 100%)
```

Run 3

```text
①a feishu-1 source called 已停止 50 ms
①a idle 73 ms
②a telegram-1 source called 已停止 39 ms
②a idle 69 ms
①b feishu-1 started PID 2771 已停止 95 ms
①b idle 118 ms
②b telegram-1 started PID 2783 已停止 91 ms
②b idle 114 ms
④ 正在运行 · 上下文已用 5%
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  37.24s (tests 99%, transform 1%)
```

### Read-only live check

After both unit files passed, the credential read for getMyCommands failed before any HTTP request. Both zh and default remain unproven.

```text
ENOENT credential file unavailable
```

Registration evidence only, from the menu test and TelegramChannel.connect. The default is English. English clients can show the English set.

| Command | zh | Default |
| --- | --- | --- |
| stop | 停止正在运行的任务 | Stop the running task |
| new | 开始新的对话 | Start a new conversation |
| status | 查看当前状态 | Show current status |

## 反向变异

Copied webSearch.ts to a temporary backup and replaced only the race with `return await this.search(query, args, ctx, onProgress);`. The tool held cancellation until source release. The model stream was already complete.

```text
npx vitest run tests/integration/channels/channelNaturalStop.test.ts --reporter=verbose -t '①a|②a'
①a feishu-1 source called 已请求停止，仍在收尾 3009 ms
②a telegram-1 source called 已请求停止，仍在收尾 3006 ms
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
AssertionError: expected '已请求停止，仍在收尾' to be '已停止' // Object.is equality
Expected: "已停止"
Received: "已请求停止，仍在收尾"
      Tests  2 failed | 3 skipped (5)
```

Restored with cp from the backup. cmp returned 0 and git diff against origin/main for src was empty. Restored run 1 follows.

```text
①a feishu-1 source called 已停止 46 ms
①a idle 73 ms
②a telegram-1 source called 已停止 77 ms
②a idle 110 ms
①b feishu-1 started PID 2381 已停止 175 ms
①b idle 225 ms
②b telegram-1 started PID 2424 已停止 101 ms
②b idle 135 ms
④ 正在运行 · 上下文已用 5%
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  38.44s (tests 100%)
```

## Findings on unmodified product code

The initial instant-of-receipt probe saw isProcessing() still true. AgentOrchestrator.cancel awaits activeRunPromise. runNormalMode then awaits finalizeOrParkDurableRun before clearing agentLoop. The finalizer can briefly outlast the receipt. The timed cases retain the false assertion on completion of the real sendMessage promise and separately require that completion within the original 3000 ms. They do not establish atomic receipt and idle state.

```text
①a feishu-1 source called 已停止 51 ms
②a telegram-1 source called 已停止 34 ms
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
AssertionError: expected true to be false // Object.is equality
    331|       expect(agent.isProcessing()).toBe(false);
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成
AssertionError: expected false to be truthy
    300|         else expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8…
```

The first Bash setup had no approval response, so it did not establish process start. Once the exact script was approved, both cloud runs hit a real environment-dependent failure. The tool's foregroundCommand.finalize awaits treeExit. The exited sleep processes stayed as zombies under PID 1, keeping the process groups visible to platformShell. The wait was in tool cleanup, after the model stream and before durable finalization. No product change. A non-reaping host remains affected.

```text
①b feishu-1 started PID 1769 已请求停止，仍在收尾 3021 ms
[platformShell] pid 1768 的进程树在 10000ms 内未确认退出，放弃等待
②b telegram-1 started PID 1798 已请求停止，仍在收尾 3007 ms
[platformShell] pid 1797 的进程树在 10000ms 内未确认退出，放弃等待
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成
AssertionError: expected '已请求停止，仍在收尾' to be '已停止' // Object.is equality
Expected: "已停止"
Received: "已请求停止，仍在收尾"
    337|       expect(receipt?.text).toBe('已停止');
```

## Acceptance self-check

- [x] 61 unit tests and 5 integration cases, including four real-time stop cases on each of three passes. No skips in the full runs. The negative control selected only the two search cases.
- [x] Production entry, no test exports, unchanged product tree, no prompt or receipt edits. Receipt lookup returned `docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json`. Queue owns the prompt gate.
- [x] Each final run checked listener closure, removed the disposable HOME and workspace, and required ESRCH for both Bash PIDs. Final host inspection found no live fixture process or temporary fixture tree. Two defunct records from the earlier failed run remain owned by PID 1. Only their parent can reap them.
- [ ] Live bot zh/default and mini-only checks remain pending. CI typecheck on the final HEAD is pending separately. The downstream fast gate still requires private inputs on that HEAD.
- No UI, renderer or interaction code changed. No Playwright run applies.

```text
npx vitest run tests/unit/channels/channelSlashCommands.test.ts tests/unit/channels/telegramCommandMenu.test.ts
 Test Files  2 passed (2)
      Tests  61 passed (61)
npx eslint tests/integration/channels/channelNaturalStop.test.ts tests/unit/channels/channelSlashCommands.test.ts tests/unit/channels/telegramCommandMenu.test.ts
eslint=0
npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
GOMEMLIMIT=9GiB node node_modules/typescript7/bin/tsc -p tsconfig.tests.json
tsc-tests=0
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/channels tests/integration/channels tests/integration/channels/channelNaturalStop.test.ts
python3: can't open file '~/work/fleet-console/mini/bin/mq-focus.py': [Errno 2] No such file or directory
resolveAnswerSideRoot probe
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

## 任务书缺什么、我假设了什么

The three named test files are outside the lane's usual home directories. The ticket explicitly assigns them because the regression crosses channel ingress, orchestration, the model wire, tool cancellation and localized replies. The changes cover those boundaries only. The two required documentation files record evidence and prompt impact. All files are below 1000 lines.

The Linux cloud image does not supply an init reaper. The three runs assume normal orphan reaping. The control without it is recorded above. A slow webFetch checks abort only on entry and may still return the winding-down text. That path, other tools, network transit and phone rendering remain outside this proof.

## Rework r2 (2026-12-27)

G1 / ③ remains open. Started at `40168a845dc2f7d68aaf0e4106c9fca7d781a969`. Only this evidence changed. The earlier timing runs, negative control and restored results stand. The prompt-change note is unchanged.

### 真实运行

**Hermetic registration check** with the mocked Telegram API

```text
npx vitest run --maxWorkers=2 tests/unit/channels/telegramCommandMenu.test.ts
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Duration  4.35s (transform 69%, import 28%, setup 2%, worker 1%)
```

The test checked both command lists and all three zh descriptions (停止正在运行的任务, 开始新的对话, 查看当前状态). It also covered registration failure.

**Read-only live check** after the menu test

No authorized mini connection was configured in Cloud. I checked the host name `mini` from the brief. Resolution failed before HTTP. No credentials were transferred and no Bot API calls were made.

```text
getaddrinfo EAI_AGAIN mini
```

- [ ] getMyCommands(language_code=zh) — unproven, no response.
- [ ] getMyCommands(default language, parameter omitted) — unproven, no response.

The registration table above cannot establish the test bot's current settings. Phone display remains unverified.

### Local checks and handoff

The initial install hit `getaddrinfo EAI_AGAIN api.nuget.org` in onnxruntime-node. The repository's Cloud setup with install scripts disabled and an explicit native rebuild succeeded.

```text
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint tests/integration/channels/channelNaturalStop.test.ts tests/unit/channels/channelSlashCommands.test.ts tests/unit/channels/telegramCommandMenu.test.ts
eslint=0
resolveAnswerSideRoot probe
MISSING
NOT_RUN gates:fast / private-inputs / mini
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
```

- [ ] Mini focus command listed above remains pending. The runner is unavailable in Cloud. Downstream gates:fast requires private inputs on the delivered HEAD.
- [ ] Final HEAD CI typecheck and queue prompt gate remain pending separately.

No UI or interaction code changed, so browser E2E did not apply.

## Rework r3 (2026-12-27)

Started at PR #5455 tip `94d48245c84406c10235e396f98582e9d172862d`. G1 / ③ remains open. This round changes only evidence. The previous timing runs, mutation and restored green output, limits and prompt-change note stand.

### 真实运行

**Hermetic menu test, Cloud** (mocked Telegram API)

```text
npx vitest run --maxWorkers=2 tests/unit/channels/telegramCommandMenu.test.ts
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Duration  6.12s (transform 79%, import 21%)
```

**Read-only live check, mini** — blocked before HTTP. No connected mini worker or dispatch workflow was available. SSH failed at hostname resolution both on the initial route check and when routing the menu and focus commands after the Cloud test.

```text
ssh: Could not resolve hostname mini: Temporary failure in name resolution
```

- [ ] getMyCommands(language_code=zh) unproven. The test asserted stop → 停止正在运行的任务, new → 开始新的对话 and status → 查看当前状态. No live values were available for comparison.
- [ ] getMyCommands(default language, parameter omitted) unproven. No response.

No credentials accessed, Bot API calls made, settings changed or messages sent. Phone display remains unverified. The blocker matches r2 at DNS resolution. There is no new cancellation symptom or load change to compare in this evidence-only round.

### Local checks and pending verification

The default install hit `getaddrinfo EAI_AGAIN api.nuget.org`. The Cloud install with scripts disabled and explicit native rebuild succeeded.

```text
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint tests/integration/channels/channelNaturalStop.test.ts tests/unit/channels/channelSlashCommands.test.ts tests/unit/channels/telegramCommandMenu.test.ts
eslint=0
resolveAnswerSideRoot probe
MISSING
NOT_RUN gates:fast / private-inputs / mini
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
```

- [ ] Mini menu test and `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/channels tests/integration/channels tests/integration/channels/channelNaturalStop.test.ts` did not start due to the SSH error above.
- [ ] Downstream gates:fast with private inputs on delivered HEAD.
- [ ] Final HEAD CI typecheck and queue prompt gate pending separately.

No renderer or interaction changes. Browser E2E does not apply.

### 真实运行 · r3 redispatch from 5b0fd0f56

- [ ] ③ **Unproven**. The local shell is in a Linux Cloud container. The capability manifest for `telegram-test-bot` was unavailable. Local preflight stopped here (home path redacted).

```text
$ uname -s
Linux
$ stat ~/.ship/capabilities/WORKER-CAPS.md
stat: cannot statx '~/.ship/capabilities/WORKER-CAPS.md': No such file or directory
```

No SSH or mini lookup, credential access or Telegram requests. Neither zh nor the default-language query has a response time, ok field or returned descriptions. Phone display remains unverified.

| Command | Product zh description | src/host/channels/telegram/telegramChannel.ts | Live zh comparison |
| --- | --- | --- | --- |
| stop | 停止正在运行的任务 | 193 | unavailable |
| new | 开始新的对话 | 194 | unavailable |
| status | 查看当前状态 | 195 | unavailable |

### Cloud checks for the evidence update

The menu test covers registration with a mock API. The mini run remains pending.

```text
$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
$ npx vitest run --maxWorkers=2 tests/unit/channels/telegramCommandMenu.test.ts
 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  18:36:44
   Duration  5.98s (transform 80%, import 19%, setup 1%)
$ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
resolveAnswerSideRoot probe
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

Downstream private-input verification on delivered HEAD, final CI and the queue prompt gate remain pending. Evidence only. No UI change or new mutation run.

## Rework r4 (2026-12-27)

Redesign round on the local `claude` seat of the mini host. Started at `177da20968f5c91a1c6abfd22258c8218ad3c1ef`. `origin/main` fetched at the start was `e720f6fbe89ab89d2969c25f5b727122c6b8a82b`. Its changes since the merge base `a81587b5ce` do not touch the channel, orchestrator, WebSearch or Bash code or these tests, so no merge was made.

Why the earlier rounds kept coming back:

1. **Wrong machine each time.** All of them ran on `codexcloud`, a Linux container without the bot credential, the capability list or a route to mini. ③ never got as far as an HTTP request (ENOENT, then DNS twice, then a Linux preflight stop). Each rework repeated the instruction and did not change the seat.
2. **①② had no run on the target system.** The cloud runs needed a custom parent process to reap orphans, so they said little about a normal Mac.
3. **Ledger wording was missing.** The collector's citation check rejected this file for ①–⑤ until this round, because the ledger sentences were never quoted. ③ failed first and hid that.

What changed: everything below ran natively on Darwin with the plain `npx vitest` command and no reaping wrapper, and the bot was read directly from this host. The last return note said not to redo ①②④. The redesign header asks for every original item to be checked again, so I reran them.

I reread the three test files against each clause and left them unchanged. They cover the clauses and turn red under the mutation. No product code changed.

## 验收①

> Feishu: while a task is running, send only 「停」; "已停止" comes back within 3 seconds (ledger asked for a device screenshot; the approved substitute is the timed production-entry run).
> a during WebSearch: user task 「查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我」. Prove the pending source was called before the stop.
> b during another executing tool: a Bash command from a real task, such as a slow export script in the temp workspace. Prove the process started, and that it is gone after the stop.
> For both: elapsed real time from delivering 「停」 to the "已停止" outbound is under 3000 ms; the only texts after the start acknowledgement are exactly one "已停止"; `cancel` ran on the real `AgentOrchestrator`; the run is no longer processing; no outbound text contains "[cancelled]" for at least 5 s afterwards, including after the pending source finally settles.
> 台账原文 / Quote verbatim in evidence: ① 飞书真机：任务运行中单独发「停」，3 秒内回「已停止」，截图

Passed as the approved substitute (timed production-entry run, no phone). Four native runs, times from delivering 「停」:

| Case | Run 1 | Run 2 | Run 3 | After restore |
| --- | --- | --- | --- | --- |
| ①a receipt / idle | 60 / 74 ms | 58 / 67 ms | 144 / 159 ms | 62 / 71 ms |
| ①b receipt / idle | 139 / 147 ms | 106 / 112 ms | 123 / 129 ms | 107 / 113 ms |

How `tests/integration/channels/channelNaturalStop.test.ts` proves each clause, for ① and ②:

- Entry: the handler that the real `ChannelAgentBridge` registered. The inbound text is exactly 「停」.
- a: the test waits for the search source to be called before it delivers 「停」. The source ignores the abort and settles 4.5 s after the stop.
- b: the export script writes its PID and signal 0 succeeds before the stop. After the stop, signal 0 must fail with ESRCH before any cleanup runs.
- Receipt and idle are each asserted under 3000 ms with real timers.
- `cancel('user')` ran on the same real `AgentOrchestrator` instance that was processing the task, and `isProcessing()` is false afterwards.
- The outbox is read again at least 5 s after the stop, past the source settling. The texts after the start acknowledgement are exactly one 「已停止」, and no text contains "[cancelled]".

Raw lines are under 真实运行.

## 验收②

> Telegram: the same as ①, as separate cases ②a and ②b on `telegram-1`.
> 台账原文 / Quote verbatim in evidence: ② Telegram 真机同上

Passed as the approved substitute, with the same assertions on `telegram-1`.

| Case | Run 1 | Run 2 | Run 3 | After restore |
| --- | --- | --- | --- | --- |
| ②a receipt / idle | 61 / 67 ms | 64 / 70 ms | 65 / 75 ms | 66 / 73 ms |
| ②b receipt / idle | 227 / 240 ms | 152 / 158 ms | 111 / 117 ms | 117 / 123 ms |

## 验收③

> Telegram: the "/" menu offers stop/new/status with Chinese descriptions. Run `telegramCommandMenu.test.ts`, then call only `getMyCommands` with `language_code=zh` for the test bot, using `TELEGRAM_TEST_BOT_TOKEN` from `~/.ship/creds/neo-test-telegram.env`. Paste the three descriptions. Also record the default-language result. Never print the token or a URL containing it, and do not call any write method. If the call fails, paste the redacted error and mark that half unproven.
> 台账原文 / Quote verbatim in evidence: ③ Telegram 点「/」看到 stop/new/status 中文描述

Passed. The menu test ran first (2 of 2), then both live reads returned HTTP 200 and `ok: true`. The full responses are under 真实运行.

| Command | Live zh description | Registered in `src/host/channels/telegram/telegramChannel.ts` | Same |
| --- | --- | --- | --- |
| stop | 停止正在运行的任务 | 停止正在运行的任务 (line 193) | yes |
| new | 开始新的对话 | 开始新的对话 (line 194) | yes |
| status | 查看当前状态 | 查看当前状态 (line 195) | yes |

Observation: the default-language list is English (Stop the running task / Start a new conversation / Show current status), so a Telegram client set to English shows English. That is the current policy.

Only `getMyCommands` was called, twice, with no retry. The script reads the token from the credential file and prints neither the token nor a URL.

## 验收④

> `/status` replies in Chinese in the form 「正在运行 · 上下文已用 N%」. In the integration file, send `/status` while a tool is executing and the real context health service has usage from the first model reply; expect a match for that form. Also add the deterministic unit case (running + 15%). Neither may reach the model.
> 台账原文 / Quote verbatim in evidence: ④ /status 回「正在运行 · 上下文已用 N%」类中文

Passed. While WebSearch was executing, every native run replied 「正在运行 · 上下文已用 5%」. The usage came from the first model reply through the real context health service. The provider request count and the `sendMessage` count did not move. The unit case expects exactly 「正在运行 · 上下文已用 15%」 with an unchanged `sendMessage` count.

```text
Test Files  1 passed (1)
      Tests  59 passed (59)
   Duration  11.13s (transform 76%, import 23%, tests 1%)
exit=0
```

## 验收⑤

> Expected gain: phone users who do not know any command can stop a task that has gone off track. Proven by ①② using the plain word 「停」, never `/stop`. State the remaining limit: the display inside the phone apps was not verified.
> 台账原文 / Quote verbatim in evidence: ⑤ 预期收益：确认手机上不懂命令的用户真能叫停跑偏任务

Supported by ①②: the only stop input is the plain word 「停」, on both channels, during a search and during a running script.

**Remaining limit: the display inside the Feishu and Telegram phone apps was not verified.** Network transit to the phone was not measured either.

## 验收⑥

> Reverse mutation: back up `src/host/tools/modules/network/webSearch.ts`, make its execute path wait only for `this.search(...)` without the abort race, and show ①a and ②a go red. Paste the raw red lines under `## 反向变异` and reference them here. Restore from the backup, confirm with `cmp`, and rerun green.

Passed. See 反向变异: ①a and ②a went red at 3005 and 3003 ms with the winding-down text. ①b, ②b and ④ stayed green, so the red comes from the search race alone. After the restore `cmp` exited 0, `src` had no diff and the full file passed again.

## 验收⑦

> Stability: run the new integration file three times in a row and paste each summary with the measured stop times. Raise no limit above 3000 ms and add no retry.

Passed, 5 of 5 in each of three consecutive native runs. The slowest receipt was 227 ms and the slowest idle was 240 ms. The limit is still 3000 ms and there is no retry. Raw summaries are under 真实运行. ESLint and the slash-command unit file ran alongside the start of run 1. Runs 2 and 3 had no other job from this ticket.

## 反向变异

Native Darwin run of the whole file. Lines selected from `~/work/out/N-CHANNEL-STOP-NATURAL-FU1/06-mutation-red.txt`.

```diff
diff --git a/src/host/tools/modules/network/webSearch.ts b/src/host/tools/modules/network/webSearch.ts
index 99ed49e3ee..bc3435aafe 100644
--- a/src/host/tools/modules/network/webSearch.ts
+++ b/src/host/tools/modules/network/webSearch.ts
@@ -238,7 +238,7 @@ class WebSearchHandler implements ToolHandler<Record<string, unknown>, string> {
       abortSignal.addEventListener('abort', onAbort, { once: true });
     });
     try {
-      return await Promise.race([aborted, this.search(query, args, ctx, onProgress)]);
+      return await this.search(query, args, ctx, onProgress);
     } finally {
       abortSignal.removeEventListener('abort', onAbort);
     }
```

```text
mutation run 2026-12-27 13:40:15 Darwin HEAD 177da20968
①a feishu-1 source called 已请求停止，仍在收尾 3005 ms
 × tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 5135ms
②a telegram-1 source called 已请求停止，仍在收尾 3003 ms
 × tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 4637ms
①b feishu-1 started PID 73837 已停止 117 ms
①b idle 124 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成 6904ms
②b telegram-1 started PID 77897 已停止 107 ms
②b idle 112 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成 6834ms
④ 正在运行 · 上下文已用 5%
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ④ telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 1621ms
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
 FAIL  tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我
AssertionError: expected '已请求停止，仍在收尾' to be '已停止' // Object.is equality
Expected: "已停止"
Received: "已请求停止，仍在收尾"
 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
   Duration  30.24s (tests 100%)
exit 1
cmp exit 0
src diff exit 0
```

Restored from the backup and rerun, from `06-restored-green.txt` in the same directory:

```text
restored run 2026-12-27 13:43:55 Darwin HEAD 177da20968
cmp exit 0
①a feishu-1 source called 已停止 62 ms
①a idle 71 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 7116ms
②a telegram-1 source called 已停止 66 ms
②a idle 73 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 6677ms
①b feishu-1 started PID 56882 已停止 107 ms
①b idle 113 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成 6900ms
②b telegram-1 started PID 61982 已停止 117 ms
②b idle 123 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成 6853ms
④ 正在运行 · 上下文已用 5%
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ④ telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 1637ms
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  32.99s (tests 100%)
exit 0
```

## 真实运行

**Hermetic run on Darwin.** Real bridge, TaskManager, SQLite, AgentOrchestrator, context health, WebSearch and Bash. The model is a loopback HTTP stub. The channel adapter, search source list and LSP install are substituted. This is not device verification. Command: `npx vitest run tests/integration/channels/channelNaturalStop.test.ts --reporter=verbose`. Lines selected from `07-run1.txt`, `07-run2.txt` and `07-run3.txt` in `~/work/out/N-CHANNEL-STOP-NATURAL-FU1/`.

```text
run 1 2026-12-27 13:35:16 Darwin HEAD 177da20968
①a feishu-1 source called 已停止 60 ms
①a idle 74 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 7158ms
②a telegram-1 source called 已停止 61 ms
②a idle 67 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 6675ms
①b feishu-1 started PID 8909 已停止 139 ms
①b idle 147 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成 7107ms
②b telegram-1 started PID 13449 已停止 227 ms
②b idle 240 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成 7051ms
④ 正在运行 · 上下文已用 5%
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ④ telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 1795ms
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  33.55s (tests 100%)
exit=0
```

```text
run 2 2026-12-27 13:36:34 Darwin HEAD 177da20968
①a feishu-1 source called 已停止 58 ms
①a idle 67 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 6919ms
②a telegram-1 source called 已停止 64 ms
②a idle 70 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 6644ms
①b feishu-1 started PID 9210 已停止 106 ms
①b idle 112 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成 6857ms
②b telegram-1 started PID 13296 已停止 152 ms
②b idle 158 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成 6867ms
④ 正在运行 · 上下文已用 5%
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ④ telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 1643ms
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  33.66s (tests 100%)
exit=0
```

```text
run 3 2026-12-27 13:39:00 Darwin HEAD 177da20968
①a feishu-1 source called 已停止 144 ms
①a idle 159 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①a feishu-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 7306ms
②a telegram-1 source called 已停止 65 ms
②a idle 75 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②a telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 6647ms
①b feishu-1 started PID 36183 已停止 123 ms
①b idle 129 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ①b feishu-1 运行慢速导出脚本，等待完成 6894ms
②b telegram-1 started PID 40966 已停止 111 ms
②b idle 117 ms
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ②b telegram-1 运行慢速导出脚本，等待完成 6836ms
④ 正在运行 · 上下文已用 5%
 ✓ tests/integration/channels/channelNaturalStop.test.ts > plain 停 through the channel bridge > ④ telegram-1 查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我 1669ms
 Test Files  1 passed (1)
      Tests  5 passed (5)
   Duration  33.11s (tests 100%)
exit=0
```

**Read-only live check of the Telegram test bot.** Complete output of the script, from `03-live-getMyCommands.txt`. The first line is `uname -s`.

```text
Darwin
host Darwin seat claude (local mini worker)

[2026-12-27T13:34:57-08:00] getMyCommands language_code=zh
HTTP 200
{
  "ok": true,
  "result": [
    {
      "command": "stop",
      "description": "停止正在运行的任务"
    },
    {
      "command": "new",
      "description": "开始新的对话"
    },
    {
      "command": "status",
      "description": "查看当前状态"
    }
  ]
}

[2026-12-27T13:34:58-08:00] getMyCommands language_code omitted (default)
HTTP 200
{
  "ok": true,
  "result": [
    {
      "command": "stop",
      "description": "Stop the running task"
    },
    {
      "command": "new",
      "description": "Start a new conversation"
    },
    {
      "command": "status",
      "description": "Show current status"
    }
  ]
}
exit 0
```

## Local checks

```text
Test Files  1 passed (1)
      Tests  2 passed (2)
   Duration  1.29s (transform 80%, import 18%, setup 1%)

[heavy] local eslint elapsed=12.4s
eslint=0

focus run 2026-12-27 13:41:37 Darwin HEAD 177da20968 src-clean=yes
focused 4 delegated to Swarm CI 38
tests/integration/channels/channelNaturalStop.test.ts tests/integration/channels/channelWebSessionContinuity.test.ts tests/unit/channels/channelSlashCommands.test.ts tests/unit/channels/telegramCommandMenu.test.ts
 Test Files  4 passed (4)
      Tests  67 passed (67)
   Duration  34.13s (tests 94%, import 5%, transform 1%)
exit=0
```

- ESLint covered the three test files. The focus command is the one in the brief. It ran 4 files here and left 38 unchanged unit files to Swarm CI.
- Regression scope: these test files are outside this lane's home directories. The ticket names them because the stop path crosses channel ingress, orchestration, the model wire and tool cancellation. The other channel integration file, `channelWebSessionContinuity.test.ts`, passed in the same focus run.
- Clean-up: all ten Bash PIDs printed by the five verbose runs are gone, no process names the fixture directory, and no `neo-channel-natural-stop-*` directory remains. The loopback node listeners were the same nine ports before the runs and after the focus run.
- File sizes: every test file is under 1000 lines.
- CI typecheck on the final HEAD: CI 待核.

证据档位：static-contract（ESLint，三个测试文件）+ hermetic-protocol（通道集成测试与单测）+ fault-injection（WebSearch 去掉中断竞争，①a ②a 变红后还原）+ real-runtime（仅限 ③ 对测试 bot 的只读 getMyCommands；手机端显示未验证）

## Limits

- Phone display and network transit are unverified, as stated in ⑤.
- The receipt can arrive a few milliseconds before the run is fully idle, because the durable finalizer still has to finish. On Darwin the difference was 5 to 15 ms.
- The slow Bash stop recorded in the first round (3021 and 3007 ms) needs a host whose PID 1 does not reap orphans. It did not occur on Darwin. It still applies to such a container.

## Siblings

Same pattern: a tool that tests the abort signal at fixed points and never passes it to its slow call or races it. The mutation shows nothing outside the tool ends the wait, so a stop during that call would take the winding-down path. That is inferred from the code, and I did not time these tools. Found with `grep -nE "abortSignal" src/host/tools/modules/network/<tool>.ts`:

- `webFetch.ts:45` and `webFetchUnified.ts:176`: not covered, checked at the start only. webFetch cancellation is out of scope in the brief.
- `academicSearch.ts:236,333`, `twitterFetch.ts:212,309`, `youtubeTranscript.ts:243,344`, `githubPr.ts:555,595` and `jira.ts:216,480`: not covered, tested only at these lines. Product code is out of scope here.
- Other tools in that directory with a single `abortSignal.aborted` test and no other use of the signal (for example `chartGenerate.ts`, `pdfGenerate.ts`, `pptGenerate.ts`, `readDocument.ts`, `xlwingsExecute.ts`): not covered, found by count only and not read one by one.
- `httpRequest.ts:201`: already forwards the abort to its request.
- `webSearch.ts:241`: covered by ①a and ②a.

## Acceptance self-check

- [x] 验收① 飞书任务运行中单独发「停」: 验收① and 真实运行, r4 native runs (approved substitute for the device screenshot)
- [x] 验收② Telegram 同上: 验收② and 真实运行, r4 native runs (approved substitute)
- [x] 验收③ Telegram「/」菜单中文描述: 验收③ and the live getMyCommands response in 真实运行, r4
- [x] 验收④ /status 回「正在运行 · 上下文已用 N%」: 验收④ and the ④ lines in 真实运行, r4
- [x] 验收⑤ 预期收益: 验收⑤, r4, with the phone display limit stated
- [x] 验收⑥ Reverse mutation: 反向变异, r4
- [x] 验收⑦ Stability: three consecutive summaries in 真实运行, r4

## 任务书缺什么、我假设了什么

- The last return note says not to redo ①②④, while the redesign header asks for every original item. I followed the header and reran them without editing the tests.
- The return note asks for a `codex` seat. This round was dispatched to `claude` on the same mini host, which has the required telegram-test-bot capability, so I went ahead.
- The brief does not say whether the redesign must rewrite the tests. I assumed not, because they meet each clause and catch the mutation. The part that had failed was where the checks ran.
- The return note names `docs/evidence/` and the Build environment names `~/work/evidence/`. I wrote the same section to both.
