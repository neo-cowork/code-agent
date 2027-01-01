# N-P3-1229-SRC-WEB-ROUTES-AGENT-TS-841020-SYSTEMIC

基线 `origin/main` = `8e6f23b708908177c4bf321951ed49ab6f7b8437`。Linux / Node v24.22.3，U、S 源码构建 `4649598cbf762c3063e3483226e30f408add5eca`。M1–M4 在 `f569138ef975348a751512e1c97554bc5b8ce770` 上逐一施加，M4 期间仅更新了无关的占名寿命注释，形成 4649598cb。日志编号为本次本地 run ID。原始摘录保留临时文件的行号，随本文交付。A、B 未启动，无运行编号。

## 验收条件对照

- `0f6df5100a04412d` [①] runtime | "合并的反馈：FB-2408, FB-4435, FB-4558, FB-4721, FB-4779, FB-4807, FB-6165；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"
- `ac1cae02cde0767a` [②] measure | "Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"

> ① Merged reports: FB-2408, FB-4435, FB-4558, FB-4721, FB-4779, FB-4807, FB-6165. Compare each with the current state, state which no longer reproduce, and fix what remains once in the shared place.
>
>    Give one row per report: current state, commit or test that proves it, action taken. For FB-4779, quote both anchors and the passing `tests/unit/cli/bootstrap.spaceContext.test.ts` and `tests/unit/prompts/builder.test.ts`. For FB-2408, quote the restored comment and the passing case "does not mint a per-session folder when persistence died at runtime".
>
> ② Expected gain: P3 reports on the same screen, tool or code path are fixed once instead of ticket by ticket — after a message is refused as busy, everything Neo writes in that conversation stays in the one folder the conversation points to — proven by real run A below with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output pasted.
>
> ③ FB-6165 through `POST /api/run` in `tests/unit/web/agentRouter.test.ts`, next to "re-plans an unmaterialized per-session folder with the smart title on a later turn", which must stay green: (a) a 409 leaves `workingDirectory` unchanged and no folder on disk; (b) the next accepted request gets the title-based name without a `-2` suffix; (c) the same for a 429 or 422 refusal; (d) in an accepted request the row is written after the run starts; (e) when the row write fails, the response is 500 with `RUN_WORKSPACE_UNAVAILABLE`, the row is unchanged and a following request is accepted; (f) an external-engine request refused with 409 leaves no new folder.
>
> ④ FB-4807 through `POST /api/run` in `tests/unit/web/selfWakeUserReturnCancel.test.ts`: spend the budget with `settleShortTierWait`, send a turn, and show inside that turn that `grantShortTierWait` allows waiting again. Within one turn a spent budget is still refused.
>
> ⑤ FB-4558 through `POST /api/run` in `tests/unit/task/backgroundSettlementHold.test.ts`, using its real web route case: one turn reads the stored verdict once and consumes the approved-delete record once, for a foreground turn and for a turn moved to the background. `parkedBrowserApprovedRmTerminalError`, `refusedRmDeleteSettlement`, `backgroundRunSettlement` and `taskManagerBackgroundCompletion` tests stay green without changed expectations.
>
> ⑥ FB-4721, real run B: while a background approval card waits and the conversation is idle, the browser itself sends `POST /api/run` for a new message. The card stays and Allow still works.
>
> ⑦ FB-4435, real run B: no completion notice for the turn that handed the work over, and a completion notice for the conversation after the delegated work ends, without a duplicate for the same task.
>
> ⑧ Reverse mutation, one at a time: move the row write back before the start; drop the name release; remove the `resetShortTierWait` call; restore the double read. The named tests must go red. Paste the raw red lines under `## 反向变异`, then restore from a backup copy (not `git checkout -- <file>`) and show green.

### ① 逐条核对

|反馈|基线状态与输入|预期、实测与动作|
|---|---|---|
|FB-2408|降级时仍保留 durable，见 `src/web/helpers/sessionCache.ts:115–126`。保护有效，解释丢失|恢复注释。U 中运行时失效后每轮仍用扁平目录，未复现另开目录，见 `tests/unit/web/agentRouter.test.ts:6546`。|
|FB-4435|委派未结束时父轮静默符合设计，`src/web/routes/agent.ts:2022`、`src/host/task/backgroundWakeCompletionNotice.ts:68`|U 路由等待子任务、回退通知用例通过。B 尚缺同一任务完成后恰好一次通知的日志。未改。|
|FB-4558|基线 `src/host/task/backgroundTaskTerminal.ts:263–271` 在取传入值前已重复读取|只在无输入时组装结算，见同文件 258–286。U 前后台各读一次，M4 复现重复读取。|
|FB-4721|#5339 后普通新消息保留后台卡。见 `src/web/routes/agent.ts:1072` 和 `src/renderer/components/features/chat/ChatInput/useChatInputSubmit.ts:822`|U 路由保留 requestId 且 Allow 生效，旧行为未复现。B 浏览器直发待验。未改。|
|FB-4779|#4716 / 9d26afc134 已修复。Space 上下文与英文交付请求|U 的 `tests/unit/cli/bootstrap.spaceContext.test.ts` 和 `tests/unit/prompts/builder.test.ts` 均通过，未复现。未改。|
|FB-4807|基线 `src/web/routes/agent.ts:1778` 只撤唤醒。前轮用尽额度|在 1821 重置。U 新轮可等、当轮用尽仍拒绝，M3 复现。|
|FB-6165|基线路由 804 写行早于 979 注册，拒绝也会改目录|路由 737–745、800–834 规划并跟踪本次占名，998 注册后在 1004–1025 写行，1094 才发 SSE。U 拒绝保留原行，重试无后缀。M1、M2 分别打断时序、释放。A 待验。|

FB-2408，`src/web/routes/agent.ts:748–749`

```ts
// 数据库降级后仍可能 durable: true，必须同时检查 status，否则每轮都会新开带后缀的目录。
// 读取失败或会话行缺失时继续用扁平默认目录。
```

FB-4779，`src/cli/bootstrap.ts:826` 和 `src/host/prompts/artifactGeneration.ts:282`

```ts
workspaceScope: effectiveRunContext.workspaceScope,
export function isEnglishDeliverableRequest(message: string): boolean {
```

### 通过的路由用例 U

- ③ `tests/unit/web/agentRouter.test.ts:6188–6266`，POST /api/run 发送「补充数据」。会话已有未落盘规划「原始计划」，新标题「季度总结报告」。注册真实占用者后 native 和 codex_cli 各返回 409 RUN_SESSION_CONFLICT，限流返回 429 TOO_MANY_CONNECTIONS。三者写行次数均为 0，磁盘目录不存在，已有占用者不变。注入更新异常返回 500 RUN_WORKSPACE_UNAVAILABLE，旧行不变，注册已释放。四次重试均 200，写行时登记存在，使用无后缀标题路径。外部适配器收到的新 cwd 和 workspaceRoot 一致。原智能改名用例通过。
- ④ `tests/unit/web/selfWakeUserReturnCancel.test.ts:188–205`，用 settleShortTierWait 耗尽前轮预算后 POST「继续查看进度」。本轮 grantShortTierWait 先返回 timeout=1，再耗尽则 timeout=0 且有 refusal。
- ⑤ `tests/unit/task/backgroundSettlementHold.test.ts:443–506`，POST “Check the disposable scratch file”，登记已删除目标，分别保持前台、转入后台。预期和观测均为一次判决、一次 web 结算消费、一次空记录 finally 清理、零次 desktop 消费。路由 1973、1998、2157 保持不变。四组关联测试未改预期。

### 初次失败（已修复）

I，1d922693b62e7209c458d5022b79974239c7d359，命令同 U。外部引擎走 startExternalDurable，初版只模拟 native 注册冲突，实际没有占用。修复轮 1 改用真实已注册会话，并核对重试外部引擎的目录。

```text
/tmp/p3initial
71546: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (external busy) 108ms
83390:AssertionError: expected 200 to be 409 // Object.is equality
83409: Test Files  1 failed | 12 passed (13)
83410:      Tests  1 failed | 756 passed (757)
```

## 反向变异

每次用 shutil.copyfile 保存原文件，单独改一处，用 finally 从备份覆盖恢复。四份备份逐一 cmp 一致，git diff --exit-code HEAD -- src tests 为 0。命令行 -t 只运行指定用例，其余显示 skipped。以下失败均为预期，恢复后见 U 同名绿行。

M1 将提交目录的代码块移至 start() 前。429 发生在变异点前，重试时检测到未注册先写行。

```text
npx vitest run tests/unit/web/agentRouter.test.ts -t 'releases a refused folder' --reporter=verbose
/tmp/p3M1
572: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (busy) 116ms
591: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (limited) 149ms
593: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (write failure) 17ms
595: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (external busy) 23ms
629:AssertionError: expected '/tmp/code-agent-vitest-run-omfKRT/cod…' to be '/tmp/code-agent-vitest-run-omfKRT/cod…' // Object.is equality
631:Expected: "/tmp/code-agent-vitest-run-omfKRT/code-agent-data-2DxdNE-work/任务_0101_原始计划"
632:Received: "/tmp/code-agent-vitest-run-omfKRT/code-agent-data-2DxdNE-work/任务_0101_季度总结报告"
645:AssertionError: expected false to be true // Object.is equality
664:AssertionError: expected [ false ] to deeply equal [ true ]
685:AssertionError: expected '/tmp/code-agent-vitest-run-omfKRT/cod…' to be '/tmp/code-agent-vitest-run-omfKRT/cod…' // Object.is equality
687:Expected: "/tmp/code-agent-vitest-run-omfKRT/code-agent-data-BccbnH-work/任务_0101_原始计划"
688:Received: "/tmp/code-agent-vitest-run-omfKRT/code-agent-data-BccbnH-work/任务_0101_季度总结报告"
701: Test Files  1 failed (1)
702:      Tests  4 failed | 484 skipped (488)
703:   Start at  02:28:45
```

M2 移除 releaseSessionWorkDirectoryClaim 调用。

```text
npx vitest run tests/unit/web/agentRouter.test.ts -t 'releases a refused folder' --reporter=verbose
/tmp/p3M2
565: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (busy) 528ms
704: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (limited) 128ms
706: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (write failure) 60ms
708: × tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (external busy) 37ms
742:AssertionError: expected '/tmp/code-agent-vitest-run-83xim2/cod…' to be '/tmp/code-agent-vitest-run-83xim2/cod…' // Object.is equality
744:Expected: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-CfSrIh-work/任务_0101_季度总结报告"
745:Received: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-CfSrIh-work/任务_0101_季度总结报告-2"
758:AssertionError: expected '/tmp/code-agent-vitest-run-83xim2/cod…' to be '/tmp/code-agent-vitest-run-83xim2/cod…' // Object.is equality
760:Expected: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-8xFg2D-work/任务_0101_季度总结报告"
761:Received: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-8xFg2D-work/任务_0101_季度总结报告-2"
774:AssertionError: expected '/tmp/code-agent-vitest-run-83xim2/cod…' to be '/tmp/code-agent-vitest-run-83xim2/cod…' // Object.is equality
776:Expected: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-62DvY3-work/任务_0101_季度总结报告"
777:Received: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-62DvY3-work/任务_0101_季度总结报告-2"
790:AssertionError: expected '/tmp/code-agent-vitest-run-83xim2/cod…' to be '/tmp/code-agent-vitest-run-83xim2/cod…' // Object.is equality
792:Expected: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-G4YTS3-work/任务_0101_季度总结报告"
793:Received: "/tmp/code-agent-vitest-run-83xim2/code-agent-data-G4YTS3-work/任务_0101_季度总结报告-2"
806: Test Files  1 failed (1)
807:      Tests  4 failed | 484 skipped (488)
808:   Start at  02:29:10
```

M3 移除 resetShortTierWait(sessionId)。

```text
npx vitest run tests/unit/web/selfWakeUserReturnCancel.test.ts -t 'refreshes the short-tier' --reporter=verbose
/tmp/p3M3
10: × tests/unit/web/selfWakeUserReturnCancel.test.ts > POST /api/run：用户回到对话再发消息，撤掉定时唤醒（PR#4425 I1） > refreshes the short-tier wait budget once per web turn 224ms
22:AssertionError: expected [ { timeout: +0, …(1) }, …(1) ] to deeply equal [ { timeout: 1 }, …(1) ]
30:-     "timeout": 1,
32:+     "timeout": 0,
50: Test Files  1 failed (1)
51:      Tests  1 failed | 6 skipped (7)
52:   Start at  02:29:34
```

M4 用基线的 backgroundTaskTerminal.ts 恢复重复读取。

```text
npx vitest run tests/unit/task/backgroundSettlementHold.test.ts -t 'notifies on real POST' --reporter=verbose
/tmp/p3M4
225: × tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=false 330ms
390: × tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=true service=false 145ms
392: × tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=cron background=false service=false 59ms
460: × tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=true 124ms
473:AssertionError: expected [ [ …(2) ], [ …(3) ] ] to deeply equal [ [ …(2) ] ]
486:+     "closeBackgroundRunAtTerminal",
501:AssertionError: expected [ [ …(2) ], [ …(3) ] ] to deeply equal [ [ …(2) ] ]
514:+     "closeBackgroundRunAtTerminal",
529:AssertionError: expected [ [ …(2) ], [ …(3) ] ] to deeply equal [ [ …(2) ] ]
542:+     "closeBackgroundRunAtTerminal",
557:AssertionError: expected [ [ …(2) ], [ …(3) ] ] to deeply equal [ [ …(2) ] ]
570:+     "closeBackgroundRunAtTerminal",
585: Test Files  1 failed (1)
586:      Tests  4 failed | 18 skipped (22)
587:   Start at  02:29:57
```

### 还原后 U

```text
npx vitest run tests/unit/web/agentRouter.test.ts tests/unit/web/selfWakeUserReturnCancel.test.ts tests/unit/web/cloudRunWorkspace.test.ts tests/unit/web/backgroundApprovalFollowupSurvival.test.ts tests/unit/task/backgroundSettlementHold.test.ts tests/unit/host/config/sessionWorkDirectory.test.ts tests/unit/agent/backgroundSubagentCompletionBanner.test.ts tests/unit/cli/bootstrap.spaceContext.test.ts tests/unit/prompts/builder.test.ts tests/unit/task/parkedBrowserApprovedRmTerminalError.test.ts tests/unit/task/refusedRmDeleteSettlement.test.ts tests/unit/session/backgroundRunSettlement.test.ts tests/unit/task/taskManagerBackgroundCompletion.test.ts --maxWorkers=3 --reporter=verbose
/tmp/p3tests
140: ✓ tests/unit/web/selfWakeUserReturnCancel.test.ts > POST /api/run：用户回到对话再发消息，撤掉定时唤醒（PR#4425 I1） > refreshes the short-tier wait budget once per web turn 813ms
32913: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > holds the real web run route until its real delegated child ends 1934ms
33919: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=false 997ms
34566: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=true service=false 499ms
34749: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=cron background=false service=false 192ms
34999: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=true 122ms
66651: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (busy) 103ms
66652: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (limited) 64ms
66911: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (write failure) 86ms
66912: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (external busy) 50ms
67557: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > re-plans an unmaterialized per-session folder with the smart title on a later turn (N-DELIVERABLE-WORKDIR-LAZY) 32ms
68635: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > does not mint a per-session folder when persistence died at runtime (getSession null via dead backend); every run falls back to the flat default (rework r2) 802ms
73929: ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > emits the fallback banner after an earlier parent notice when a spawn helper ends and wake stops with wake_no_report 31ms
73930: ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > emits the fallback banner after an earlier parent notice when a spawn helper ends and wake stops with wake_failed 23ms
73931: ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > emits the fallback banner after an earlier parent notice when a adopt helper ends and wake stops with wake_no_report 19ms
73932: ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > emits the fallback banner after an earlier parent notice when a adopt helper ends and wake stops with wake_failed 18ms
75120: ✓ tests/unit/web/backgroundApprovalFollowupSurvival.test.ts > Background approvals survive ordinary follow-ups and supplement steers (验收②, 验收③, 验收⑤) > 验收②a: plain /api/run leaves waiting background task running, keeps requestId listed, and delivers Allow 393ms
82358: ✓ tests/unit/prompts/builder.test.ts > Prompt Builder > needsArtifactTaskBrief > matches structured English deliverable requests without create/write/make verbs 0ms
83064: ✓ tests/unit/cli/bootstrap.spaceContext.test.ts > createAgentLoop collaboration Space context and English report brief assembly > injects <collaboration_space_context> and Artifact Task Brief when RunContext carries a promoted Space workspaceScope 1406ms
83389: Test Files  13 passed (13)
83390:      Tests  757 passed (757)
83391:   Start at  02:30:20
83392:   Duration  196.65s (tests 39%, import 39%, transform 22%)

grep '^ ✓' /tmp/p3tests | cut -d' ' -f3 | sort | uniq -c
     38 tests/unit/agent/backgroundSubagentCompletionBanner.test.ts
      2 tests/unit/cli/bootstrap.spaceContext.test.ts
     49 tests/unit/host/config/sessionWorkDirectory.test.ts
     44 tests/unit/prompts/builder.test.ts
     15 tests/unit/session/backgroundRunSettlement.test.ts
     22 tests/unit/task/backgroundSettlementHold.test.ts
     11 tests/unit/task/parkedBrowserApprovedRmTerminalError.test.ts
     13 tests/unit/task/refusedRmDeleteSettlement.test.ts
     23 tests/unit/task/taskManagerBackgroundCompletion.test.ts
    488 tests/unit/web/agentRouter.test.ts
     24 tests/unit/web/backgroundApprovalFollowupSurvival.test.ts
     21 tests/unit/web/cloudRunWorkspace.test.ts
      7 tests/unit/web/selfWakeUserReturnCancel.test.ts
```

## 本地检查 S

```sh
npm run typecheck
npx eslint $(git diff --name-only origin/main HEAD -- src tests)
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

ESLint 输出为空。下列记录含退出码。

```text
/tmp/p3type
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
/tmp/p3status
1:type exit=0
2:lint exit=0
3:host exit=0
4:attention exit=0
5:receipt exit=0
/tmp/p3host
1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
/tmp/p3attention
1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
/tmp/p3receipt
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

## 真实运行

### 未运行 ② / ⑥ / ⑦

云端没有指定 dogfood 模型文件，仓库内未找到 neo-realrun.mjs、REALRUN-RECIPE.md、WEB-SHOT-RECIPE.md 或指定会议纪要输入。未获取私有材料，未更换模型。无模型、供应商、命令实跑记录、原始对话、截图、卡片、决策、回执或可见文案审计结果。未授权任何写入。不能判断是否出现内部路径、工具名、命令或英文内部状态泄漏。

- A（②）待在 mini 构建 renderer，以 en 启动，不自动审批。POST /api/sessions 传 {}，首轮就用返回的 session。提问等待时重命名为 Pilot follow-up，冲突消息 “Also tell me the earliest deadline.” 应得到 409 RUN_SESSION_CONFLICT。比较请求前后两次 dump，再答题、写 checklist.md 和 notes.md。目标窗口从提问到末轮，分母为两份文件，期望 2/2 位于行指向的同一个 Task_ 目录。没有前后读数。
- B（⑥、⑦）待在独立输出目录以 desktop-mode 和 notify dry-run 运行。会议纪要委派完成前，卡片等待且会话空闲时在浏览器发送 “Who has the earliest deadline in those notes?”。要核对 Playwright 的 POST、无排队、前后同一 pending_approvals ID 与截图、Allow 与 summary.md，再核对交接轮 0 条及完成后 1 条通知。U 只有 HTTP 和通知组件证据。
- ② 可比的局部指标只覆盖 HTTP 协议。每个窗口从一次拒绝到紧接着的一次重试，分母均为 2 个忙会话（native、外部引擎各 1）。M1 提前写行时 2/2 在 409 后行发生变化，U 为 0/2。M2 去掉释放时 2/2 重试得到 -2，U 为 0/2。这是单变量故障注入，不能推断 A 的文件落点或工单数量。

## 任务书缺什么、我假设了什么

- 施工环境优先。私有输入探测只执行一次。没有 mini 的 mq-focus.py，云端直接运行具名的 13 个 Vitest 文件，未声称覆盖整组目录。未改 UI、renderer、队列、审批规则、通知文案或交互代码，未运行 Playwright swarm。CI 尚待确认，只能说明实际执行的 job。
- 跨目录原因是故障分别发生在 src/web 的预检和入轮、src/host/config 的进程占名、src/host/task 的终态复读。回归范围含本地及云端工作区、外部引擎、权限卡、唤醒、委派、删除结算、Space 上下文和提示组装。未改 Source 修复、云端规划调用或 agent.ts 终态块。外部引擎只在本轮快照中同步与旧目录相同的 cwd，未借普通会话更新写入引擎选择。
- ③(c) 选择 429。422 和其它预检异常共享 using 的离域释放逻辑，未另测 422 后重试占名。首次空目录的既有补写逻辑保留。新增函数由路由 741 实际调用，定义在 src/host/config/sessionWorkDirectory.ts:461。两个 host 文件分别为 662、397 行。agent.ts 沿用豁免，指定的既有测试 agentRouter.test.ts 从 7218 到 7293 行，本次没有文件新跨过 1000 行。
- 初次安装遇到锁文件镜像 HTTP 403，依仓库 Linux 配置使用 npm ci --ignore-scripts --replace-registry-host=always --no-audit --fetch-retries=1 和 npm run rebuild-native:system。安装完成前两项 ratchet 曾因 TypeScript 尚缺而未启动，安装后均通过。无手工回执或 PROMPT_VERSION 改动。

## Acceptance self-check

- [x] ① 0f6df5100a04412d 七项基线、处置和证据逐行列明。未将 B 的缺口算作通过。
- [ ] ② ac1cae02cde0767a 真实运行 A，双文件同目录。
- [x] ③ U 的 (a)–(f) 与原智能标题用例。
- [x] ④ U 跨轮恢复、当轮耗尽。
- [x] ⑤ U 前台、转后台及四组关联回归。
- [ ] ⑥ B 浏览器直发、审批保留和实际文件。
- [ ] ⑦ B 交接无通知、任务结束恰好一次。
- [x] ⑧ M1–M4 各自失败，备份还原后 U 13 文件 757 通过，0 失败，0 跳过。
- [x] S 类型检查、6 个改动 TS 文件 ESLint、两项 ratchet、只读解析 receipt 路径。
- [ ] mini 的 mq-focus.py、gates:fast 及最终 HEAD 的下游验证。未执行 eval:prompt-gate，按要求交队列处理。

私有输入探测 P（基线，仓库根目录，单次 stdout 第 1 行）

```text
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```


## 返修 5a077597-5a82-45c8-8bb2-c15f8982fdeb

从 PR #5557 的 873c6c97170349355fef19eea3f584ae43c95c5c 继续。抓取的 origin/main 仍为 8e6f23b708908177c4bf321951ed49ab6f7b8437。以下本地运行 ID 与同名原始日志对应，测试提交 413dd7703c3137ec1fd1a5975ef778e7f1955ffd，Linux、Node v24.22.3、Vitest 5.1.2。仅增加测试和证据，生产文件、提示和前述验收范围不变。

### 验收条件对照（增量）

> Add a hermetic vitest test covering every listed path and a reverse mutation that turns that test red.

① 0f6df5100a04412d、③、⑤、⑧ 的补证。入口 tests/unit/web/agentRouter.test.ts:6188–6234 使用临时工作根、内存会话行、模拟 agent loop 和本地 HTTP 服务。另一会话已占用“季度总结报告”原名但未建目录。对 colliding-retry 发送两次 POST /api/run，prompt 为“补充数据”。第一次会话忙，第二次已解除占用。预期与 Rbase、Rsuite 实测一致，409 RUN_SESSION_CONFLICT 后仍为原始计划且没有终态读取，重试 200 agent_complete，行和运行目录均为标题加 -2，仅一次读取。这里 -2 属于正常撞名，③(b) 的无撞名用例仍要求无后缀。

### 反向变异（新增，预期失败）

每次只改一处，运行以下命令。每轮 finally 从独立 .bak 复制还原并逐字节比较，git diff --exit-code -- src 返回 0。三个变异均退出 1，筛选未选的 488 例不计通过。

```sh
npx vitest run tests/unit/web/agentRouter.test.ts -t 'reuses only the refused claim' --reporter=verbose
```

|运行|路径与变异|预期失败与实测|
|---|---|---|
|R1|src/web/routes/agent.ts:741 删除 releaseSessionWorkDirectoryClaim 调用|占名泄漏，重试得到 -3|
|R2|src/host/config/sessionWorkDirectory.ts:462 把 delete 改为 clear()|误释放其它会话占名，重试得到无后缀目录|
|R3|src/host/task/backgroundTaskTerminal.ts:259 去掉 if (!settlementInput) 条件|来自路由 1973、2014 的同一轮结算再次读 verdict，1 次变为 2 次|

```text
/tmp/R1
594: FAIL  tests/unit/web/agentRouter.test.ts > createAgentRouter > reuses only the refused claim on a colliding retry and settles it once
595:AssertionError: expected '/tmp/code-agent-vitest-run-grFBFE/cod…' to be '/tmp/code-agent-vitest-run-grFBFE/cod…' // Object.is equality
597:Expected: "/tmp/code-agent-vitest-run-grFBFE/code-agent-data-RL7vVo-work/任务_0101_季度总结报告-2"
598:Received: "/tmp/code-agent-vitest-run-grFBFE/code-agent-data-RL7vVo-work/任务_0101_季度总结报告-3"
600: ❯ tests/unit/web/agentRouter.test.ts:6228:32
612:      Tests  1 failed | 488 skipped (489)
613:   Start at  02:51:38
/tmp/R2
594: FAIL  tests/unit/web/agentRouter.test.ts > createAgentRouter > reuses only the refused claim on a colliding retry and settles it once
595:AssertionError: expected '/tmp/code-agent-vitest-run-BuCpkV/cod…' to be '/tmp/code-agent-vitest-run-BuCpkV/cod…' // Object.is equality
597:Expected: "/tmp/code-agent-vitest-run-BuCpkV/code-agent-data-XoILX1-work/任务_0101_季度总结报告-2"
598:Received: "/tmp/code-agent-vitest-run-BuCpkV/code-agent-data-XoILX1-work/任务_0101_季度总结报告"
600: ❯ tests/unit/web/agentRouter.test.ts:6228:32
612:      Tests  1 failed | 488 skipped (489)
613:   Start at  02:51:52
/tmp/R3
602: FAIL  tests/unit/web/agentRouter.test.ts > createAgentRouter > reuses only the refused claim on a colliding retry and settles it once
603:AssertionError: expected [ [ 'colliding-retry', …(1) ], …(1) ] to deeply equal [ [ 'colliding-retry', Any<String> ] ]
606:+ Received
611:      "run-a9d5e0de-dc83-4cd5-bf9f-691cb3f29aff",
613:+   [
614:+     "colliding-retry",
615:+     "run-a9d5e0de-dc83-4cd5-bf9f-691cb3f29aff",
616:+     "closeBackgroundRunAtTerminal",
617:+   ],
620: ❯ tests/unit/web/agentRouter.test.ts:6230:34
632:      Tests  1 failed | 488 skipped (489)
633:   Start at  02:52:05
```

### 通过（还原后）

Rsuite 重跑原 U 的全套 13 文件。Rbase 为变异前的单例对照。Rstatus 汇总以下五项独立命令（任一失败即中止），ESLint 无输出。receipt 只解析路径。

```sh
npx vitest run tests/unit/web/agentRouter.test.ts tests/unit/web/selfWakeUserReturnCancel.test.ts tests/unit/web/cloudRunWorkspace.test.ts tests/unit/web/backgroundApprovalFollowupSurvival.test.ts tests/unit/task/backgroundSettlementHold.test.ts tests/unit/host/config/sessionWorkDirectory.test.ts tests/unit/agent/backgroundSubagentCompletionBanner.test.ts tests/unit/cli/bootstrap.spaceContext.test.ts tests/unit/prompts/builder.test.ts tests/unit/task/parkedBrowserApprovedRmTerminalError.test.ts tests/unit/task/refusedRmDeleteSettlement.test.ts tests/unit/session/backgroundRunSettlement.test.ts tests/unit/task/taskManagerBackgroundCompletion.test.ts --maxWorkers=3 --reporter=verbose
npm run typecheck
npx eslint $(git diff --name-only origin/main... | grep '\.ts$')
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

```text
/tmp/Rbase
558: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > reuses only the refused claim on a colliding retry and settles it once 194ms
593:      Tests  1 passed | 488 skipped (489)
594:   Start at  02:50:59
/tmp/Rsuite
64259: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=false 187ms
64353: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=true service=false 69ms
64354: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=cron background=false service=false 62ms
64516: ✓ tests/unit/task/backgroundSettlementHold.test.ts > background settlement through the parent and delegated run entries > notifies on real POST /api/run with origin=manual background=false service=true 65ms
72052: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > reuses only the refused claim on a colliding retry and settles it once 24ms
72053: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (busy) 25ms
72054: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (limited) 31ms
72055: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (write failure) 31ms
72636: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > releases a refused folder replan and commits only after registration (external busy) 31ms
72637: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > re-plans an unmaterialized per-session folder with the smart title on a later turn (N-DELIVERABLE-WORKDIR-LAZY) 21ms
73172: ✓ tests/unit/web/agentRouter.test.ts > createAgentRouter > does not mint a per-session folder when persistence died at runtime (getSession null via dead backend); every run falls back to the flat default (rework r2) 64ms
82577: ✓ tests/unit/web/selfWakeUserReturnCancel.test.ts > POST /api/run：用户回到对话再发消息，撤掉定时唤醒（PR#4425 I1） > refreshes the short-tier wait budget once per web turn 369ms
83440: Test Files  13 passed (13)
83441:      Tests  758 passed (758)
83442:   Start at  02:52:41
83443:   Duration  75.31s (import 42%, tests 36%, transform 22%)
/tmp/Rtype
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
/tmp/Rhost
1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
/tmp/Rattention
1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
/tmp/Rreceipt
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
/tmp/Rstatus
1:typecheck eslint host attention receipt exit=0
```

### 启动失败与恢复

npm ci --replace-registry-host=always 在 onnxruntime-node 安装阶段失败，/tmp/p3ci:17 为 `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`。依 .agents/environment.json 用 npm ci --ignore-scripts --replace-registry-host=always --no-audit 和 npm run rebuild-native:system 恢复，/tmp/Rinstall:10 安装 1347 包，:17 原生 smoke 通过。安装未就绪时的 R0:4 及并行命令工作目录错误的 Rgreen:3 均报 `Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'`，未进入测试。Rbase 和 Rsuite 在仓库根目录使用本地依赖重新执行。

### Acceptance self-check（增量）

- [x] 同一条用例覆盖三处，独立变异 3/3 红，还原后全套通过。没有新增生产导出或 UI 改动，Playwright swarm 不适用。原有超长测试文件按指定位置追加，未新增超限文件。
- [ ] ② ac1cae02cde0767a、⑥、⑦ 真实运行仍未执行。上述每个变异窗口只含一次拒绝和一次重试，分母 1 个会话。R1、R2 各 1/1 目录错误，Rsuite 0/1。没有 A 的两文件实测、B 的浏览器或通知记录，也没有工单数量读数。
- [ ] 单次执行上文 P 的原命令，本轮 stdout 第 1 行 MISSING。NOT_RUN gates:fast / private-inputs / mini。mq-focus、真实运行、队列 prompt gate 和最终 HEAD CI 待下游，各 job 只证明其明列范围。
