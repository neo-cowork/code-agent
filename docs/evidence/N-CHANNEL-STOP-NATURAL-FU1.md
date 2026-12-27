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
