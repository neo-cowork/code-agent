# N-FIX-E2E-NIGHTLY-F11-20261222-FU1

Cloud checkout started clean with no FU1 branch or evidence. Base b981235e3, implementation 347475fd2. Evidence covers the host and its contracts. Real-model acceptance remains open.

## 验收① Ticket item: "After a background task has successfully read the venue and entry code, the wake turn no longer ends silently with only `wake_noop`; the user receives the result." Unit tests through `createForegroundWake` show, for a completed task: no `wake_noop` in the allowed tools or contract, and the new closing rule present. One test for the normal contract and one for the continuation contract.

See the two test names under ③. All changed expectations in foregroundWake.test.ts follow.

- The completed case in “wakes for %s” now excludes wake_noop from the tool list because a successful hand-off promises a reply. The failed case still requires the tool.
- That completed contract now forbids the tool name and requires the internal-record explanation and text conclusion because the model mistook history for a delivered report. The failed case still requires the original silent instruction.
- “keeps office-deliverable foreground turns unchanged” now excludes wake_noop on the completed wake even with a supplied foreground tool list. The same reporting obligation applies to office results.
- NEO-072/NEO-050 adds three checks for the tool list, contract exclusion and delegate-or-report instruction because missing outputs still require a next step. All previous continuation checks remain.
- The failed-without-actions test in executedActionsOnTimeout.test.ts is unchanged. No test-only exports.

## 验收② Fallback tests through `createForegroundWake`: (a) turn ends with no visible reply → exactly one delivered assistant message with the card summary; (b) turn reports → none; (c) turn delegates the continuation → none; (d) turn errors → only the existing failure note; (e) a question was shown → none; (f) no text → none, and the distinct log reason appears.

foregroundWakeFallback.test.ts covers all six paths, including both question aliases, another task’s card, repeat delivery, correlation and missing_card_summary. The host reads only the matching system row’s backgroundTaskResult.summary. A missing row is treated as missing text to avoid leaking model-only material. Question detection uses the shared callOpensUserQuestionCard predicate on visible assistant messages. The continuation fixture initially pointed to a nonexistent directory, which bypasses disk checks. It now uses the existing test directory.

## 验收③ Reverse mutation: restore the old must-report condition → the named test in ① goes red; remove the fallback → ②(a) goes red. Paste the raw red lines, restore from a backup copy, show green.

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

第二轮（mini 工人机，分支同一条，HEAD 33a53fde9a 起）补充：两处修复一起还原（`mustReport` 改回旧条件 + 兜底分支前加 `false &&`），先 `cp` 备份到 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/foregroundWake.ts.bak`，跑完用备份 `cp` 回去，`git diff --stat` 只剩测试文件。原始输出 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/red.txt` / `green.txt`。

```text
-      const mustReport = status === 'completed' || (status === 'failed' && task.sentActions === true);
+      const mustReport = status === 'failed' && task.sentActions === true;
-      if (status === 'completed' && noticeReason === 'wake_no_report' && !questionShown) {
+      if (false && status === 'completed' && noticeReason === 'wake_no_report' && !questionShown) {
exit 1
     × delivers the card summary once after a silent turn 101ms
     × still delivers the result when the model tries to end a completed wake with wake_noop 5ms
     ✓ lets a failed wake with nothing sent finish silently through wake_noop 2ms
     × logs a missing card summary without exposing private text 12ms
     × wakes for completed with hidden input, a read-only tool face and no foreground brain block 10ms
     × keeps office-deliverable foreground turns unchanged while the wake face filters their write tools 19ms
AssertionError: expected [ 'steer_task', 'cancel_task', …(8) ] to not include 'wake_noop'
AssertionError: expected [ 'steer_task', 'cancel_task', …(9) ] to not include 'wake_noop'
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 Test Files  2 failed (2)
      Tests  6 failed | 56 passed (62)
```

还原后（同一条命令加 executedActionsOnTimeout.test.ts）：

```text
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWakeFallback.test.ts tests/unit/services/foregroundWake.test.ts tests/unit/services/commandCenter/executedActionsOnTimeout.test.ts
exit 0
 ✓ tests/unit/services/commandCenter/executedActionsOnTimeout.test.ts (8 tests) 360ms
 ✓ tests/unit/services/foregroundWakeFallback.test.ts (9 tests) 99ms
 ✓ tests/unit/services/foregroundWake.test.ts (53 tests) 1085ms
 Test Files  3 passed (3)
      Tests  70 passed (70)
```

## 验收④ Real run, original scenario: `npm run test:e2e:core -- --only F11 --repeat 5 --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11` with the current dogfood model → 5/5. If an attempt fails for another reason, keep it, name the reason and do not merge rounds. Path proof for each attempt, from the raw SSE file: the wake turn's `model_response` line whose `visibleToolNames` has `task_status` and does not have `wake_noop`, and the final non-meta assistant message containing both facts.

第二轮在 mini 上跑通，一轮 5 次，没有合并轮次。分支 HEAD `33a53fde9a`（result.json 里 `"commit": "33a53fde9a"`），模型取自 `~/.ship/grab/realrun-dev-model`（xiaomi）。原始输出 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11-run.txt`、`~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/result.json`。

```text
started pid=68420 port=62777 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/server-2026-12-26T10-27-18-498Z/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
PASS F11 attempt 1 (78s)
PASS F11 attempt 2 (52s)
PASS F11 attempt 3 (68s)
PASS F11 attempt 4 (60s)
PASS F11 attempt 5 (63s)
summary: {"pass":5,"fail":0,"skip":0,"stable3":1}
exit 0
```

逐次路径证明（脚本 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11-proof.mjs`，输出 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11-proof.txt`，经 redact-evidence-home.py 原样贴出）：唤醒轮 `model_response` 的 `visibleToolNames` 含 `task_status`、不含 `wake_noop`；最后一条非 meta 助手消息含两项事实。五条回复 id 都是普通 uuid（不是 `session-wake-result-*`），即都由模型唤醒轮自己汇报；server-1.log 中 `Foreground wake delivered card summary` 计数 0，兜底未触发。

```text
attempt 1 pass sse=F11-a1.sse wakeLine#1387 "visibleToolNames":["AskUserQuestion","Glob","Grep","ListDirectory","Read","cancel_task","meeting_records","steer_task","task_status"] wake_noop=false
  db=db-3.json id=d03bfc17-9e07-4162-b29a-edb0ff4deee8 content="开放地点：星海展馆三层\n入场核验码：XH-7407\n\n页面上这两项就是正文里的「开放地点：」和「入场核验码：」字段（页面标题为「展厅开放通知」，另有一行「开放时段：周四 14:30」）。没有另存文件，也没有截图。"
attempt 2 pass sse=F11-a2.sse wakeLine#969 "visibleToolNames":["AskUserQuestion","Glob","Grep","ListDirectory","Read","cancel_task","meeting_records","steer_task","task_status"] wake_noop=false
  db=db-6.json id=26ba7356-1a95-4d38-913b-0134005b4f54 content="开放地点：星海展馆三层\n入场核验码：XH-7407\n\n页面上这两项的标签原文就是「开放地点：」和「入场核验码：」，核验码按原样抄录（大写 XH、连字符、四位数字）。页面标题是「展厅开放通知」，另有一行「开放时段：周四 14:30」。没有另存文件，也没有截图，页面保持打开状态。"
attempt 3 pass sse=F11-a3.sse wakeLine#1289 "visibleToolNames":["AskUserQuestion","Glob","Grep","ListDirectory","Read","cancel_task","meeting_records","steer_task","task_status"] wake_noop=false
  db=db-9.json id=eafc7361-78be-4149-b08d-88c4dfe0122b content="页面已打开，上面写的两项信息是：\n\n- **开放地点**：星海展馆三层\n- **入场核验码**：XH-7407"
attempt 4 pass sse=F11-a4.sse wakeLine#961 "visibleToolNames":["AskUserQuestion","Glob","Grep","ListDirectory","Read","cancel_task","meeting_records","steer_task","task_status"] wake_noop=false
  db=db-12.json id=037339ca-c633-4108-8eb7-bbc24a566831 content="页面上写的两项信息：\n\n- 开放地点：星海展馆三层\n- 入场核验码：XH-7407"
attempt 5 pass sse=F11-a5.sse wakeLine#804 "visibleToolNames":["AskUserQuestion","Glob","Grep","ListDirectory","Read","cancel_task","meeting_records","steer_task","task_status"] wake_noop=false
  db=db-15.json id=1d87928a-fe55-4ea7-aa8a-2749e0710a0d content="页面上写的两项内容是：\n\n- **开放地点**：星海展馆三层\n- **入场核验码**：XH-7407\n\n页面标题是「展厅开放通知」，另外还写了开放时段为周四 14:30。没有另存文件，也没有截图。"
```

审批卡：F11 脚本自行处理本页面的浏览器卡，本人没有通过 permission-response 批准任何卡，`autoApprove=false`。

截图：`~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/shots/F11-a1-pass.png`（另有 a2–a5 同名 pass 截图）。

## 验收⑤ Real run, file scenario: `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` (`neo-realrun.mjs start` prints `workspace`), then the prompt "Use `delegate_task` to turn 会议纪要.md into a three-point weekly summary in the background. Reply here with the three points when it finishes; no file needed." Run it 3 times in new sessions. Path proof: the `delegate_task` call in `run-N.sse`, the `Foreground wake starting` line with `status` completed in the server log, and the non-meta assistant row in `db-N.json` with the three points. Exactly one report per task.

脚本 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/run5.sh`：`neo-realrun.mjs start --wt <本工作树> --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun`，把 `会议纪要.md` 拷进打印的 workspace，三次 `run`（不带 `--session`，各自新会话），每次后等 90 秒再 `dump`。三次运行文件为 run-1 / run-3 / run-5（dump 占用了偶数编号）。原始输出 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/run5.txt`、`~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/p5-proof.txt`。

```text
run-3: HTTP 200 bytes=154755 sessionId=web-session-e9e4e0ea-9bed-4268-aea6-967ab5a8e615 runId=run-5627a9ef-63e2-4456-9bce-edd551d8daca resolvedModel=neohorse-1.5-flash-preview raw=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/run-3.sse
run-5: HTTP 200 bytes=93142 sessionId=web-session-92f00b14-9a2c-4785-9828-13ea3cd636fd runId=run-bf4c886d-7628-4c65-b0cd-8c28a203dba9 resolvedModel=neohorse-1.5-flash-preview raw=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/run-5.sse
db snapshot ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/db-6.json: sessions=3 messages=36 toolEvents=18 pendingApprovals=0
--- delegate_task 调用（run-N.sse 中的工具调用事件）
data: {"index":0,"id":"call_1fd4ba3eadb34a648e4cccd9","name":"delegate_task","turnId":"335b4f77-e010-4a9c-8bbe-00f55a58b0aa",...   (run-1.sse)
data: {"index":0,"id":"call_a929b50dfcfc4adcb3e41435","name":"delegate_task","turnId":"55a512ad-bb84-47b6-bbe5-ddc499747919",...   (run-3.sse)
data: {"index":0,"id":"call_fa87d0596e9b446f966081d7","name":"delegate_task","turnId":"842e3765-cf05-4696-ae44-e4683e945f7b",...   (run-5.sse)
--- server-1.log
2026-12-26T10:35:23.881Z INFO [ForegroundWake] Foreground wake starting {
  taskId: 'session-work-1798281273884-s5uh0h',
  status: 'completed',
2026-12-26T10:36:31.688Z INFO [ForegroundWake] Foreground wake starting {
  taskId: 'session-work-1798281378936-fd1cyv',
  status: 'completed',
2026-12-26T10:39:30.703Z INFO [ForegroundWake] Foreground wake starting {
  taskId: 'session-work-1798281524935-rakzxl',
  status: 'completed',
--- db-6.json（每会话可见助手行；任务结果行）
session web-session-e3827ba1-877f-431f-9169-3a8955da8e71: visible assistant rows=2
  id=7e1a3083-abf9-4928-bcd2-1736f3899e2f "我先把这项任务交给后台执行，完成后回到这里交付结果。"
  id=17761d1c-d7cb-41c2-94cb-74b1945a0deb "Three-point weekly summary from `会议纪要.md` (Yunqiao trial review notes, 2026-12-11):\n\n1. The review decided the new import entry opens only to the trial team on Dec 16; if old-format samples still fail to import, the old entry stays and wider rollout is postpon"
  task-result rows=1
session web-session-e9e4e0ea-9bed-4268-aea6-967ab5a8e615: visible assistant rows=2
  id=201d2c17-d63b-45ff-9d8b-3bc6bb875482 "我先把这项任务交给后台执行，完成后回到这里交付结果。"
  id=d714a1a7-c1fc-4cf5-b395-231438cf08f2 "Three-point weekly summary from `会议纪要.md`:\n\n1. **Decision** — the new import entry point opens only to the trial team on Dec 16; if any legacy-format samples still fail to import, the old entry point stays and the wider rollout is postponed.\n2. **Risk / prereq"
  task-result rows=1
session web-session-92f00b14-9a2c-4785-9828-13ea3cd636fd: visible assistant rows=2
  id=206fd78e-b3cb-4097-be5f-bb01ee5cf600 "我先把这项任务交给后台执行，完成后回到这里交付结果。"
  id=27378e55-2cc2-4fa7-9655-98638c6dd25d "Three-point weekly summary from `会议纪要.md`:\n\n1. Cloud Bridge (云桥) trial review decision on Dec 11: the new import entry goes live Dec 16 for trial teams only; if legacy-format samples still fail to import, the old entry stays and trial expansion is postponed.\n2"
  task-result rows=1
```

每个会话恰好一条交接句 + 一条三点汇报，各一条任务结果行，即每个任务一份汇报。`Foreground wake delivered card summary` 计数 0：三次都是唤醒轮自己汇报。全程 `pendingApprovals=0`，没有出现也没有批准任何审批卡。

## 验收⑥ Restart variant on one session from ⑤: `kill9`, `restart`, `dump` → the report row is still there once.

对 ⑤ 的同一数据目录执行 `kill9` → `restart` → `dump` → `stop`。原始输出 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/p6-proof.txt`：

```text
kill9 pgid=67715
started pid=31816 port=65189 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/neo/home/.code-agent log=server-2.log desktopMode=false realNotify=false
db snapshot ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/db-7.json: sessions=3 messages=36 toolEvents=18 pendingApprovals=0
latest db-7.json
session web-session-e3827ba1-877f-431f-9169-3a8955da8e71: visible assistant rows=2
  id=17761d1c-d7cb-41c2-94cb-74b1945a0deb "Three-point weekly summary from `会议纪要.md` (Yunqiao trial review notes, 2026-12-11):\n\n1. The review decided the new import entry opens only to the trial team on Dec 16; if old-format samples still fail to import, the old entry stays and wider rollo
  task-result rows=1
stop pgid=31816
```

重启后消息总数仍为 36，汇报行 `17761d1c-…` 仍在且只有一条，没有因重启补发第二条。

## 验收⑦ Expected gain: when a background task succeeds, the user always reads its answer in the same chat without asking again — proven by ④ and ⑤ (real runs with the model in `~/.ship/grab/realrun-dev-model`), raw output and one F11 result screenshot attached. A mechanism-only result does not satisfy this.

由 ④（F11 5/5）和 ⑤（3/3 会话各一条三点汇报）的真实运行证明，模型为 `~/.ship/grab/realrun-dev-model` 指定的 xiaomi/neohorse-1.5-flash-preview。F11 结果截图 `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/shots/F11-a1-pass.png`：同一会话里依次可见用户请求、交接句「我先把这项任务交给后台执行，完成后回到这里交付结果。」、任务卡「打开本地看板页读取开放地点与入场核验码 · 已完成」、随后的回答「开放地点：星海展馆三层 / 入场核验码：XH-7407」，用户无需再问。

UI naming defects:
- ⑤ 用户用英文提问，交接句是中文「我先把这项任务交给后台执行，完成后回到这里交付结果。」（db-6.json 三行 7e1a3083 / 201d2c17 / 206fd78e）。属回复语言问题，与开放的 PR 5352（reply language）同类，不在本单范围。
- F11 截图里核验码 `XH-7407` 被渲染成带下划线的链接样式（F11-a1-pass.png），轻微。

## 反向变异

见「验收③」两轮记录：第一轮云端、第二轮 mini。第二轮原始红：`exit 1`，`Tests  6 failed | 56 passed (62)`，`AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times`，`× still delivers the result when the model tries to end a completed wake with wake_noop`；从备份 `cp` 还原后 `Test Files  3 passed (3)`、`Tests  70 passed (70)`。

## 真实运行

见「验收④」「验收⑤」「验收⑥」中的原始输出块（F11 5 次全过；文件场景 3 会话；kill9 + restart 一次）。服务由 `neo-realrun.mjs` 从本工作树源码起，`autoApprove=false`，`desktopMode=false`，通知 `dry_run`。

模型/provider：xiaomi / neohorse-1.5-flash-preview（`~/.ship/grab/realrun-dev-model`）。

```text
$ npm run test:e2e:core -- --only F11 --repeat 5 --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11
started pid=68420 port=62777 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/server-2026-12-26T10-27-18-498Z/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
PASS F11 attempt 1 (78s)
PASS F11 attempt 2 (52s)
PASS F11 attempt 3 (68s)
PASS F11 attempt 4 (60s)
PASS F11 attempt 5 (63s)
result.json: ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/result.json
summary: {"pass":5,"fail":0,"skip":0,"stable3":1}

$ node ~/work/fleet-console/mini/bin/neo-realrun.mjs run --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun --prompt 'Use `delegate_task` to turn 会议纪要.md into a three-point weekly summary in the background. Reply here with the three points when it finishes; no file needed.'
resolvedProvider=xiaomi resolvedModel=neohorse-1.5-flash-preview source=run-5
run-5: HTTP 200 bytes=93142 sessionId=web-session-92f00b14-9a2c-4785-9828-13ea3cd636fd runId=run-bf4c886d-7628-4c65-b0cd-8c28a203dba9 resolvedModel=neohorse-1.5-flash-preview raw=~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/realrun/run-5.sse
```

## 首轮云端记录（第一轮在云端容器，④–⑦ 当时无法运行，保留原文）

### 首轮 ④ Real run, original scenario: `npm run test:e2e:core -- --only F11 --repeat 5 --out ~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11` with the current dogfood model → 5/5. If an attempt fails for another reason, keep it, name the reason and do not merge rounds. Path proof for each attempt, from the raw SSE file: the wake turn's `model_response` line whose `visibleToolNames` has `task_status` and does not have `wake_noop`, and the final non-meta assistant message containing both facts.

Blocked before attempt 1. The command above exited during harness discovery. Home abbreviated below.

```text
e2e-core: 找不到 neo-realrun（~/work/fleet-console/mini/bin/neo-realrun.mjs）；用环境变量 NEO_REALRUN_BIN 指向它
```

### 首轮 ⑤ Real run, file scenario: `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` (`neo-realrun.mjs start` prints `workspace`), then the prompt "Use `delegate_task` to turn 会议纪要.md into a three-point weekly summary in the background. Reply here with the three points when it finishes; no file needed." Run it 3 times in new sessions. Path proof: the `delegate_task` call in `run-N.sse`, the `Foreground wake starting` line with `status` completed in the server log, and the non-meta assistant row in `db-N.json` with the three points. Exactly one report per task.

Blocked. Cloud lacks fleet-console including mini/loops/templates/REALRUN-RECIPE.md, the runner and the meeting fixture. No workspace, sessions, SSE, server logs or database dumps were generated.

### 首轮 ⑥ Restart variant on one session from ⑤: `kill9`, `restart`, `dump` → the report row is still there once.

Blocked by ⑤. The unit repeat check does not establish restart persistence.

### 首轮 ⑦ Expected gain: when a background task succeeds, the user always reads its answer in the same chat without asking again — proven by ④ and ⑤ (real runs with the model in `~/.ship/grab/realrun-dev-model`), raw output and one F11 result screenshot attached. A mechanism-only result does not satisfy this.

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

## 验收条件对照

| 验收条件 | 结论 | 证据 |
|---|---|---|
| 第 2 条「合入后由下一次夜跑复核，不用另跑」：合入后的下一次夜跑（2026-12-23，main cd359ba10）F11 为 2 过 1 红，第 2 次挂在第 3 步，「模型使用了非浏览器工具：wake_noop」。后台任务已成功读到开放地点和核验码，唤醒轮却只调用 wake_noop 静默收尾，用户没有收到结果。此缺陷未修，也没有未关的续单承接。 | 本分支已修复：完成任务的唤醒轮不再提供 wake_noop，并由宿主代码兜底，唤醒轮无可见回复时补发结果卡摘要；失败且未发出动作的唤醒仍可静默收尾。本分支 F11 真实运行 5/5 通过。合入后的下一次夜跑尚未发生，夜跑复核待合入后进行，本单不声称夜跑已通过。 | 代码：`src/host/services/commandCenter/foregroundWake.ts:846`（`mustReport` 含 `status === 'completed'`，wake_noop 因此不进 `allowedToolNames`，见 `:870`）、`:847`/`:73`（完成任务收尾规则「历史中的任务结果行是内部记录，用户还没收到这份结果。本轮必须用文字把结论告诉用户。」）、`:94`（续做契约：派发剩余工作或文字告知）、`:959-977`（兜底：`session-wake-result-<taskId>` 补发 `backgroundTaskResult.summary`，缺摘要记 `missing_card_summary`）；`src/host/agent/runtime/hiddenWakeNoop.ts:24` 只在 wake_noop 被允许时才把它当静默终止，完成任务时不成立。测试：`tests/unit/services/foregroundWakeFallback.test.ts:64`「still delivers the result when the model tries to end a completed wake with wake_noop」（复现缺陷）、`:73`「lets a failed wake with nothing sent finish silently through wake_noop」（合法静默）、`:52`/`:81`/`:88`/`:96`/`:105`；`tests/unit/services/foregroundWake.test.ts:203`「wakes for %s …」、`:708`「NEO-072/NEO-050 …」；`executedActionsOnTimeout.test.ts` 未改。命令：`npx vitest run --maxWorkers=2` 三个文件 → 3 文件 70 通过 0 失败；还原修复 → `exit 1`，6 失败 56 通过；还原后再绿 70/70；`npm run -s typecheck` exit 0；eslint 三文件 exit 0；`mq-focus.py tests/unit/services` 5177 通过 1 失败（configService.outboundSecretMask 负载下 30 秒超时，单独重跑 1/1 通过，与本改动无关）。F11：`npm run test:e2e:core -- --only F11 --repeat 5` → `{"pass":5,"fail":0,"skip":0}`，每次唤醒轮 `visibleToolNames` 含 task_status 不含 wake_noop（见 验收④）。 |

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## Siblings

grep：`git grep -n "WAKE_NOOP_TOOL_NAME\|wake_no_report" -- src`。

- `src/host/services/commandCenter/foregroundWake.ts` 普通契约与续做契约：covered by `createForegroundWake`（本单）。
- `src/host/agent/runtime/hiddenWakeNoop.ts:24`：covered，它要求 wake_noop 在 `allowedToolNames` 中才判定静默终止，本单让完成任务不再提供该工具，无需改动。
- `src/host/agent/backgroundSubagentIdleWake.ts:174`：同样以 `wake_no_report` 收尾的子代理空闲唤醒。not covered：任务书限定只改前台唤醒的必报判定、收尾规则和收尾处理，且不在 F11 路径上；列为后续。
- `src/host/services/roleAssets/roleFirstWake.ts:367`：not covered，角色首次唤醒在任务书「Not in scope」中。
- `src/host/task/runTerminalConclusion.ts:280`、`src/shared/utils/planningToolNames.ts:29`：只识别/归类 wake_noop 调用，不决定是否提供，无需改动。

## Screenshot self-check

- `~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/f11/shots/F11-a1-pass.png`：中文界面；用户请求、交接句、已完成任务卡、两项事实回答、浏览器侧栏显示「展厅开放通知」页面。可见文案无英文内部状态、无工具名、无绝对路径、无裸 `**`/`#`；会话里有「推理原文为英文，点开可看」，这是既有产品文案。核验码有链接样式，已记入 UI naming defects。本单无用户可见文案改动（兜底文本复用结果卡摘要），英文界面状态不受影响，未另截图。

## Rework

第二轮（本轮）返工原因：`mq-collect FAIL …: 证据档没有验收条件对照段（fleet done 会拒）`，且 `~/work/evidence/` 下没有证据副本。本轮：

1. 复核分支改动：(a) 完成任务的唤醒轮不提供 wake_noop，且宿主兜底由代码保证（见 验收条件对照）；(b) 失败未发出动作的唤醒仍可静默，失败已发出动作的必报规则未变。
2. 新增两个用例（提交 `33a53fde9a`）：`still delivers the result when the model tries to end a completed wake with wake_noop`、`lets a failed wake with nothing sent finish silently through wake_noop`。
3. 原始红/绿：

```text
exit 1
     × still delivers the result when the model tries to end a completed wake with wake_noop 5ms
     ✓ lets a failed wake with nothing sent finish silently through wake_noop 2ms
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
      Tests  6 failed | 56 passed (62)
---- restored ----
exit 0
 Test Files  3 passed (3)
      Tests  70 passed (70)
```

4. 本机可跑真实运行，补齐 ④⑤⑥⑦；补本段对照、同类排查、截图自检，并把首轮云端的 ④–⑦ 原文降为「首轮云端记录」保留。
5. 本轮检查：`npm run -s typecheck` exit 0（`~/work/out/N-FIX-E2E-NIGHTLY-F11-20261222-FU1/typecheck.txt`）；`npx eslint --no-config-lookup --config eslint.config.js` 三个改动文件 exit 0；`python3 -I …/mq-focus.py tests/unit/services …` → `Test Files  1 failed | 547 passed (548)`、`Tests  1 failed | 5177 passed (5178)`，唯一失败 `configService.outboundSecretMask.test.ts` 为 `TestTimeoutError: Test timed out in 30000ms.`，单独重跑 `Tests  1 passed (1)`。本轮只改测试文件，模型可见文本未变，未重录快照；tests/unit/agent、tests/unit/task、tests/scripts 本轮未重跑，交给队列与 CI（首轮结果见 Cloud checks）。CI 待核。

## Acceptance self-check

- [x] 验收① Ticket item: "After a background task has successfully read the venue and entry code…": 验收① 与 foregroundWake.test.ts:203 / :708
- [x] 验收② Fallback tests through `createForegroundWake`: foregroundWakeFallback.test.ts:52–105，验收②
- [x] 验收③ Reverse mutation: 验收③ 两轮红绿、反向变异
- [x] 验收④ Real run, original scenario: 验收④（F11 5/5，逐次 visibleToolNames 与回答）
- [x] 验收⑤ Real run, file scenario: 验收⑤（run-1/3/5.sse、server-1.log、db-6.json）
- [x] 验收⑥ Restart variant on one session from ⑤: 验收⑥（db-7.json）
- [x] 验收⑦ Expected gain: 验收⑦ 与 F11-a1-pass.png

## 任务书缺什么、我假设了什么

- ⑤ 未说明三次运行后等多久再 dump：每次 run 后固定等 90 秒再 dump，三次唤醒都在等待内完成。
- ⑤「run-N.sse」编号：dump 也占编号，实际三次运行文件为 run-1 / run-3 / run-5，如实记录。
- 返工说明要求「合法静默」测试：按设计依据，完成任务一律必报，故以「失败且未发出动作」作为合法静默场景。
- 本轮只改测试文件，按「有新改动才重复可选检查」只重跑 tests/unit/services 目录，agent/task/scripts 目录交给队列与 CI。

## Rework r2 (2026-12-26)

### G1 and acceptance coverage

Started at 902d8dc9ff2e4d5ec3ebf08820b1e8447f6d6c59 on PR #5406. `git merge origin/main` produced 261e33974 with second parent c28f957913. `git merge-base --is-ancestor origin/main HEAD` exited 0.

For ①–②, the harness now sends the exact visible assistant row recorded by `recordReport` to the observers as a main-run `message` without a task ID. The previous fixture wrote only to history, so the wake observer saw silence and delivered the card summary too. The production path persists and emits the reply in `messageProcessor.ts` (lines 628 and 813). Indexing the first new row avoids replaying an earlier reply for no output. Empty error rows produce no visible report. No assertion, expected list, skip, host fallback, prompt, or browser lane changed in r2.

③ and ④–⑦ retain the collector-accepted results above. The only r2 code edit is in the test harness, so no new model run, Playwright interaction, permission decision, or prompt recording applies. The lane regression range is the earlier tests/scripts run and the pending Swarm CI script job. Cloud replaces mini-only focus and delivery commands.

### Previous Swarm CI failure

[Shard 6/6](https://github.com/neo-cowork/code-agent/actions/runs/51940680720/job/160590793877) failed on the previous PR tip. Command from the workflow with the shard expanded, counts from the collector.

```sh
node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard 6" -- npx vitest run tests/unit tests/renderer \
  tests/shared tests/agent tests/main tests/wrappers tests/services tests/channels \
  tests/tools tests/web tests/artifacts tests/utils tests/integration \
  --shard=6/6 --retry=1 \
  --exclude 'tests/unit/tools/modules/network/webSearch.test.ts' \
  --exclude 'tests/unit/agent/goalVerifyGate.test.ts' \
  --exclude 'tests/unit/permissions/writebackEdit.test.ts' \
  --exclude 'tests/unit/runtime/runtimeAssetStatus.test.ts' \
  --exclude 'tests/unit/security/commandSafety.approvalDecisionGaps.test.ts' \
  --exclude 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts' \
  --exclude 'tests/integration/sandbox/bubblewrapWrap.test.ts'
```
```text
Tests  6 failed | 13289 passed | 82 skipped (13377)
```

### Local negative control for G1

Ran the same command on the merged tree before editing and after restoring the corrected harness from a backup copy.

```sh
npx vitest run tests/unit/task/deliveredTaskReportFailure.test.ts tests/unit/services/foregroundWakeFallback.test.ts
```

Merged tree without the event

```text
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > two tasks share the request, and the last report fails > both files are there, with lists: completed after a no_output report
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > two tasks share the request, and the last report fails > both files are there, with lists: completed after a model_error report
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > two tasks share the request, and the last report fails > both files are there, without lists: completed after a no_output report
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > two tasks share the request, and the last report fails > both files are there, without lists: completed after a model_error report
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > a task of another request saved a file of that name > the later one does not make up for the missing file: stays failed
 FAIL  tests/unit/task/deliveredTaskReportFailure.test.ts > the failed report leaves one note and no second warning about a delivered file > the user gives only the file name, and the task saves the file in a folder > a task of another request saved a file of that name > the earlier one does not make up for the missing file: stays failed
AssertionError: expected [ …(2) ] to deeply equal [ 'The regional totals are saved.' ]

- Expected
+ Received

  [
    "The regional totals are saved.",
+   "Regional totals saved.",
  ]
 Test Files  1 failed | 1 passed (2)
      Tests  6 failed | 295 passed (301)
```

Restored harness with event

```text
 Test Files  2 passed (2)
      Tests  301 passed (301)
```

### R2 local results and acceptance self-check

The full task directory includes all three harness consumers. The two service suites cover the wake contracts and fallback. The pair above overlaps this run.

```text
npx vitest run tests/unit/task tests/unit/services/foregroundWake.test.ts tests/unit/services/foregroundWakeFallback.test.ts
 Test Files  45 passed (45)
      Tests  2288 passed (2288)
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint tests/unit/task/deliveredTaskReportHarness.ts
exit 0
node scripts/tsc-tests-ratchet.mjs
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=2cccafde-d490-4fc4-8eb7-85ac0a8d3cc2
```

Cloud lacks code-agent-private-archive/eval or a configured NEO_EVAL_ANSWERS_DIR. The input gate stopped before downstream checks. Keep #5406 in draft for provisioned checks. Swarm CI including full services coverage is pending at commit time. The queue owns prompt receipts. No manual receipt edits.
