# N-P3-1227-AGENTAPPSERVICE-TS-9F4219-SYSTEMIC

Class: design · Deliverable: code · 证据档位 static-contract / hermetic-protocol / fault-injection

验收基线 `origin/main` 5e93f362183445a24df849e563716443e7aee5f2。最终代码构建 7f846f7ceea4a79414e472e98b34793b226c7543，Node v24.22.3，Linux，后续提交只含文档。下列运行编号为本次本地记录，非 CI 编号。原始日志行号以容器内文件为准，摘录随本文件保留。

## 验收条件对照

### ① 79eff5f9ed7281ca [①] runtime

> 合并的反馈：FB-4738, FB-6357；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉

> ① Merged feedback FB-4738 and FB-6357. Check each against current behavior, document anything no longer reproducible and fix remaining issues once at the shared boundary. Use new tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts with registerAgentHandlers, real AgentAppServiceImpl and isolated SQLite. Drive both routes through the public entry, including throw and missing-owner variants. Pair each response with the classifier, row, run and actual tool count.

**PASS 主机路径**。两条反馈在基线均可复现，见 M1。FB-4738 原入口在工具完成前返回 delivered。FB-6357 原候选读失败后，列表读取成功，pending 被误拒绝。已不复现的子路径为直接异步入口的 getById 异常（基线 src/host/agent/parkedApprovalResume.ts:173–177 已返回 retry）和 Web 未派发的误报（tests/unit/web/parkedApprovalResumeDelivery.test.ts:190–208）。基线 :170、:319 的仓储获取失败、消息读取失败仍可能被当成缺失。

G、R 使用 tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts:47–125。registerAgentHandlers 注册 legacy AGENT_PERMISSION_RESPONSE 和 domain AGENT.permissionResponse，经真实 AgentAppServiceImpl，替换活 owner、数据库单例入口和消息存取，SQLite 内存库实际保存 pending_approvals 和 durable_runs。执行器 spy 默认透传到真 Write，检查新建临时 report.md 内容。输入 ipc-session / ipc-approval / allow（拒绝例 deny），工具 ipc-call，等待中的 ipc-run。legacy 直接返回对象，domain 仅包一层 success/data。下表两路共用预期，G 深比较通过，R 附实测值。

| 输入及测试行 | 预期和观察到的响应与分类 | 行 / run / 执行次数 |
| --- | --- | --- |
| 127–146 抛错、unknown_request、no_orchestrator，阻塞工具 | 阻塞期无响应，释放后原缺主结果（抛错用 no_orchestrator）加 executed，ok。重复点击 stale | approved / cancelled / 1 |
| 148–155 仓储、首查或消息只失败一次 | storage_unavailable，retryable；用户重试一次 executed，ok | pending / waiting / 0 → approved / cancelled / 1 |
| 157–166 UPDATE 后抛错 | legacy 抛错，domain 错误。重按 stale | approved / waiting / 0 |
| 168–172 deny | denied，ok。重按 stale | rejected / cancelled / 0 |
| 173–182 校验至派发之间出现结果 | already_present，ok | approved / cancelled / 0 |
| 183–188 未读文件预检失败 | not_executed，stale，文件仍为空 | approved / cancelled / 0 |
| 189–193 成功读回空历史 | closed，stale | rejected / cancelled / 0 |
| 194–198 模拟认领更新 0 行 | lost_race，stale | pending / waiting / 0 |
| 199–203 旧行无恢复字段 | no_orchestrator，stale | rejected / waiting / 0 |
| 204–211 编辑后在线交付，再模拟无宿主 | delivered，ok；缺主时不执行原参数，stale | pending → rejected / waiting / 0 |
| 212–216 无会话 | no_session，stale | pending / waiting / 0 |
| 217–225 无行且宿主抛异常 | legacy 保留原异常，domain 返回错误，没有可分类的成功回执 | 无行 / waiting / 0 |

### ② d4bc44c099b43a34 [②] measure

> Expected gain: 同一屏幕/工具/代码路径的 P2/P3 体验 一次修完，不再逐条立单

> ② Expected gain: users can retry an unreadable parked approval and see the actual decision without duplicate work across this P2/P3 path — proven by ①, ③ and both real restart passes in ④, with raw responses, screenshots and one file diff per pass.

**部分验证**。M1 → G 的相同夹具、相同分母。一次点击到释放执行器前，提前应答 6/6 → 0/6（两路 × 三种缺主）。首查故障到初次响应时，误拒 2/2 → 0/2，可重试 0/2 → 2/2。G 的三类故障 × 两路，从首次点击到一次手动重试结束，6/6 只写一次。未测用户耗时，④ 为 0/2 未运行，无法认定双语体验达标。

### ③

> ③ Hold execution unresolved to prove no early acknowledgment. Verify executed, denied and already_present classify as settled without a second write, not_executed, closed and lost_race never indicate successful execution. Fail the first lookup once while a second read would succeed, then fail message loading separately. Assert pending, zero dispatches and retryable in both cases, then retry once. Contrast confirmed invalid history, dead owner, live delivery, edited input, duplicate clicks and wake contention. Feed the actual retry reply to the classifier and pair it with the matching decisionSlot.parkedApprovals rendering test for feedback and an actionable card.

**PASS G + R**。① 的 check 直接把 legacy 或解包的 domain 回复交给 classifyPermissionDelivery。Web 另由 tests/unit/web/parkedApprovalResumeDelivery.test.ts:164–179 验证实际失败封套 PENDING_APPROVAL_STORAGE_UNAVAILABLE 及重试。tests/renderer/components/decisionSlot.parkedApprovals.test.tsx:152–167 使用相同 storage_unavailable 形状，断言防连点、卡片保留和允许按钮重新可用。反馈映射由 src/renderer/components/features/chat/ParkedApprovalCards.tsx:39–43 静态核对，渲染测试没有断言 toast 文案。tests/unit/agent/wakeRejoin.realSqlite.test.ts:326–335 单测租约争用 retry，未改 wake 裁决。

### ④

> ④ In each fresh language instance create a sibling test directory outside the printed workspace with no grants. Set FILE to its new absolute weekly-report.md path and run `printf 'Weekly report\n' > "$FILE"`. Substitute that exact path below. From a new ordinary chat, park a background append, dump before answering, kill9 only that instance, restart the same data directory and reopen that session. Verify the identical pending request before clicking 允许一次 / Allow once. Require the real Web handler above, resumed=executed and exactly one added line. Capture before/after UI, permission_request, pending_approvals, raw answer, matching session and file. Keep ① as separate host-route proof.

**NOT_RUN**。见真实运行。

### ⑤

> ⑤ Reverse mutation: from backup copies restore the early acknowledgment then separately collapse an unavailable read into absence. Run the new IPC test locally for each, put raw failures under ## 反向变异 and reference them here. Restore fixed copies and show green.

**PASS**。见反向变异 M1、M2 及还原后的 G。

## 反向变异

M1 / M2 以 18158242f22b5c5bc443ce457e0813b3c713c5d6 的新测试为准。先复制 agentAppService.ts、parkedApprovalResume.ts 为临时备份。M1 仅将这两文件还原到基线，保留新 IPC 包装，用同一组输入复现两条反馈。M2 先恢复两份修复版，只将 Approval lookup failed 分支的 LEDGER_UNAVAILABLE 换为 { handled: false }。两次均以备份还原并 git diff --exit-code 核验。过滤掉的用例不计入分母。

```sh
npx vitest run tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts -t 'awaits execution|single failed lookup' --reporter=verbose
npx vitest run tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts -t 'single failed lookup' --reporter=verbose
```

M1 /tmp/park-m1，M2 /tmp/park-m2，G /tmp/park-final。以下保留原始行号。

```text
M1
592  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after throw
593  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after unknown_request
594  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after no_orchestrator
595  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after throw
596  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after unknown_request
597  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after no_orchestrator
598 AssertionError: expected true to be false // Object.is equality
599
600 - Expected
601 + Received
602
603 - false
604 + true
605
606  ❯ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts:142:19
622   {
623     "calls": 0,
624 -   "classification": "retryable",
625 +   "classification": "stale",
626     "file": null,
627     "raw": {
628 -     "outcome": "storage_unavailable",
629 +     "outcome": "no_orchestrator",
630     },
631 -   "row": "pending",
632 +   "row": "rejected",
633     "run": "waiting",
634   }
682  Test Files  1 failed (1)
683       Tests  8 failed | 24 skipped (32)
684    Start at  20:26:22
685    Duration  8.94s (import 47%, transform 47%, tests 6%)
M2
98  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > retries a single failed lookup read
104   {
105     "calls": 0,
106 -   "classification": "retryable",
107 +   "classification": "stale",
108     "file": null,
109     "raw": {
110 -     "outcome": "storage_unavailable",
111 +     "outcome": "no_orchestrator",
112     },
113 -   "row": "pending",
114 +   "row": "rejected",
115     "run": "waiting",
116   }
129  FAIL  tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > retries a single failed lookup read
164  Test Files  1 failed (1)
165       Tests  2 failed | 30 skipped (32)
166    Start at  20:26:31
167    Duration  5.42s (import 53%, transform 46%, tests 1%)
G
6107  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after throw 209ms
6396  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > retries a single failed lookup read 43ms
6610  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after throw 75ms
7023  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > retries a single failed lookup read 55ms
7411  Test Files  9 passed (9)
7412       Tests  155 passed (155)
7413    Start at  20:27:48
7414    Duration  52.66s (import 49%, transform 27%, tests 22%, environment 2%)
```

## 真实运行

**NOT_RUN ZH / EN**。B 构建时 HEAD 2a178c502，`npm run build:renderer`，/tmp/park-build:366–367 为 `✓ built in 48.70s` 和退出码 0。之后未改 renderer。环境文件存在性检查按顺序为 neo-realrun.mjs、mq-focus.py、realrun-dev-model、模型环境文件，均 missing。没有发起模型调用、替代路由或付费回退。请求模型 xiaomi / neohorse-1.5-flash-preview，实际解析模型未知。Web 独立注册见 src/web/webServer.ts:948,994 和 src/web/webPermissionResponseHandler.ts:274–296,340。

原输入保留，未发送：

- ZH「请用 delegate_task 在后台用 Bash 把一行“Review complete”追加到周报 $FILE，保留原文，只追加一次，完成后告诉我。」
- EN “Use delegate_task in the background and Bash to append one line ‘Review complete’ to my weekly report at $FILE. Keep the existing text, append only once and tell me when done.”

下游待执行命令模板，两个空 OUT 分开运行，默认权限、无授权、自动审批关闭。FILE 应为打印工作区的同级新目录内路径，PROMPT 只替换原文的 FILE。

```sh
node "$RUNNER" start --wt "$PWD" --out "$OUT" --lang zh
# 独立英文实例用 --lang en
printf 'Weekly report\n' > "$FILE"
node "$RUNNER" run --out "$OUT" --prompt "$PROMPT"
node "$RUNNER" dump --out "$OUT"
node "$RUNNER" kill9 --out "$OUT"
node "$RUNNER" restart --out "$OUT"
node "$RUNNER" dump --out "$OUT"
# 核对原会话和请求后点一次 允许一次 / Allow once
node "$RUNNER" dump --out "$OUT"
node "$RUNNER" stop --out "$OUT"
```

两种语言均无会话、delegate_task 或 Bash 调用、permission_request、pending_approvals、卡片、点击、决定、原始应答、逐字稿、截图或文件差异。无法检查界面语言、可见名称、状态、错误、命令、工具、路径、内部状态和无关文字泄漏。R 的临时文件与该验收独立。

## 通过的检查

G /tmp/park-final:7411–7414，构建 7f846f7ce。9 文件 155 通过，0 失败，0 跳过。IPC 32+10，恢复 19+27，wake 34，Web 4+2，渲染 21，cron 6。R 为重复观测，未累加。T /tmp/park-type2:2–5，L /tmp/park-eslint:1–11，预期退出 0，实际如下。

```sh
npm run typecheck
npx eslint $(git diff --name-only origin/main -- '*.ts')
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx vitest run tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts tests/unit/ipc/agent.domain.ipc.test.ts tests/unit/agent/parkedApprovalResume.test.ts tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts tests/unit/web/parkedApprovalResumeDelivery.test.ts tests/unit/web/parkedApprovalStorageFailure.test.ts tests/renderer/components/decisionSlot.parkedApprovals.test.tsx tests/unit/cron/cronApprovalBridge.test.ts tests/unit/agent/wakeRejoin.realSqlite.test.ts --maxWorkers=2 --reporter=verbose
```

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

typecheck exit 0
eslint exit 0
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host exit 0
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention exit 0

```

eslint.config.js:246,265,274 的 1000 有效行规则和既有豁免未动。agentAppService.ts 实测 wc -l 1577 → 1574，handlers.ts 891 → 892。无测试专用导出。未改 PROMPT_VERSION、提示或手写回执。运行 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 得 `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`，队列负责判断是否生成。

### G 逐例原始通过行

```text
113  ✓ tests/unit/web/parkedApprovalStorageFailure.test.ts > parked approval survives a transient ledger write failure > 真的失去宿主时照旧收口——修的是误判，不是把收口关掉 11ms
1741  ✓ tests/unit/agent/wakeRejoin.realSqlite.test.ts > wake rejoin through SQLite startup and native recovery > lease wait leaves the card pending before the owner arrives 353ms
6107  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after throw 209ms
6232  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after unknown_request 95ms
6233  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > awaits execution after no_orchestrator 83ms
6395  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > retries a single failed repository read 26ms
6396  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > retries a single failed lookup read 43ms
6478  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > retries a single failed messages read 107ms
6479  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > propagates an uncertain claim without replay 8ms
6480  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > denies once 6ms
6481  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > recognizes a result arriving between validation and dispatch 7ms
6482  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > reports failed preflight 6ms
6483  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > closes confirmed invalid history 5ms
6484  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > reports losing the atomic claim 4ms
6485  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > closes a dead owner without a recoverable payload 3ms
6486  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > preserves live delivery and never replays original arguments over edits 3ms
6487  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > does not recover without a session 3ms
6488  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > legacy parked approval > preserves unexpected exceptions on a confirmed miss 3ms
6610  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after throw 75ms
6693  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after unknown_request 204ms
6907  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > awaits execution after no_orchestrator 123ms
6908  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > retries a single failed repository read 44ms
7023  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > retries a single failed lookup read 55ms
7024  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > retries a single failed messages read 28ms
7025  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > propagates an uncertain claim without replay 5ms
7026  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > denies once 5ms
7027  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > recognizes a result arriving between validation and dispatch 4ms
7028  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > reports failed preflight 4ms
7029  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > closes confirmed invalid history 4ms
7030  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > reports losing the atomic claim 3ms
7031  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > closes a dead owner without a recoverable payload 3ms
7032  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > preserves live delivery and never replays original arguments over edits 3ms
7033  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > does not recover without a session 13ms
7034  ✓ tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts > domain parked approval > preserves unexpected exceptions on a confirmed miss 5ms
7207  ✓ tests/unit/agent/parkedApprovalResume.test.ts > parked approval resume from message ledger > preserves pending on null message read failure 3ms
7208  ✓ tests/unit/agent/parkedApprovalResume.test.ts > parked approval resume from message ledger > preserves pending on throw message read failure 3ms
7223  ✓ tests/renderer/components/decisionSlot.parkedApprovals.test.tsx > DecisionSlot persisted decisions after restart > keeps the card retryable after a transport or storage failure, without duplicate clicks 15ms
7406  ✓ tests/unit/web/parkedApprovalResumeDelivery.test.ts > 重启后批准停车审批经 web 投递链的应答 > keeps the Web card retryable when messages are unreadable 18ms
```

### R 实测回执

7f846f7ce 加临时打印 check 的实际观察对象，原样断言，运行 `npx vitest run tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts --reporter=verbose`，随后还原并检查无差异。/tmp/park-receipts 的行号及原始 JSON，按①表中测试顺序。抛错本身没有审批回执。calls 是 executeRecoveredLedgerTool 调用次数，file 为磁盘回读。

```text
133 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
136 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
224 RECEIPT {"raw":{"outcome":"unknown_request","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
227 RECEIPT {"raw":{"outcome":"unknown_request"},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
313 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
316 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
322 RECEIPT {"raw":{"outcome":"storage_unavailable"},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
409 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
415 RECEIPT {"raw":{"outcome":"storage_unavailable"},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
500 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
503 RECEIPT {"raw":{"outcome":"storage_unavailable"},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
588 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"executed"},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
591 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"approved","run":"waiting","calls":0,"file":null}
597 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"denied"},"classification":"ok","row":"rejected","run":"cancelled","calls":0,"file":null}
600 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"rejected","run":"cancelled","calls":0,"file":null}
611 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"already_present"},"classification":"ok","row":"approved","run":"cancelled","calls":0,"file":null}
625 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"not_executed"},"classification":"stale","row":"approved","run":"cancelled","calls":0,"file":""}
634 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"closed"},"classification":"stale","row":"rejected","run":"cancelled","calls":0,"file":null}
640 RECEIPT {"raw":{"outcome":"no_orchestrator","resumed":"lost_race"},"classification":"stale","row":"pending","run":"waiting","calls":0,"file":null}
646 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"rejected","run":"waiting","calls":0,"file":null}
649 RECEIPT {"raw":{"outcome":"delivered"},"classification":"ok","row":"pending","run":"waiting","calls":0,"file":null}
655 RECEIPT {"raw":{"outcome":"no_orchestrator"},"classification":"stale","row":"rejected","run":"waiting","calls":0,"file":null}
658 RECEIPT {"raw":{"outcome":"no_session"},"classification":"stale","row":"pending","run":"waiting","calls":0,"file":null}
751 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
754 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
839 RECEIPT {"raw":{"success":true,"data":{"outcome":"unknown_request","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
842 RECEIPT {"raw":{"success":true,"data":{"outcome":"unknown_request"}},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
929 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
932 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
938 RECEIPT {"raw":{"success":true,"data":{"outcome":"storage_unavailable"}},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
1023 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
1029 RECEIPT {"raw":{"success":true,"data":{"outcome":"storage_unavailable"}},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
1114 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
1117 RECEIPT {"raw":{"success":true,"data":{"outcome":"storage_unavailable"}},"classification":"retryable","row":"pending","run":"waiting","calls":0,"file":null}
1202 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"executed"}},"classification":"ok","row":"approved","run":"cancelled","calls":1,"file":"Review complete\n"}
1208 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"approved","run":"waiting","calls":0,"file":null}
1214 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"denied"}},"classification":"ok","row":"rejected","run":"cancelled","calls":0,"file":null}
1217 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"rejected","run":"cancelled","calls":0,"file":null}
1223 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"already_present"}},"classification":"ok","row":"approved","run":"cancelled","calls":0,"file":null}
1237 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"not_executed"}},"classification":"stale","row":"approved","run":"cancelled","calls":0,"file":""}
1246 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"closed"}},"classification":"stale","row":"rejected","run":"cancelled","calls":0,"file":null}
1252 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator","resumed":"lost_race"}},"classification":"stale","row":"pending","run":"waiting","calls":0,"file":null}
1258 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"rejected","run":"waiting","calls":0,"file":null}
1261 RECEIPT {"raw":{"success":true,"data":{"outcome":"delivered"}},"classification":"ok","row":"pending","run":"waiting","calls":0,"file":null}
1267 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_orchestrator"}},"classification":"stale","row":"rejected","run":"waiting","calls":0,"file":null}
1270 RECEIPT {"raw":{"success":true,"data":{"outcome":"no_session"}},"classification":"stale","row":"pending","run":"waiting","calls":0,"file":null}
1284  Test Files  1 passed (1)
1285       Tests  32 passed (32)
1286    Start at  20:28:42
1287    Duration  11.15s (transform 45%, import 43%, tests 11%)
```

## 失败记录（已修复）

- 初装 npm ci 因镜像 EADDRNOTAVAIL 停止，按 .agents/environment.json 改用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system，/tmp/park-install:9–20 原生 SQLite smoke 通过。
- 第一轮 2a178c502 加初版测试，/tmp/park-first:70–139，28 过 2 失败。初始历史已有结果时原约束为 closed，实测符合旧断言。调整新增夹具让结果在校验后到达，保留原断言 tests/unit/agent/parkedApprovalResume.test.ts:229–244。
- 第二轮 18158242f，/tmp/park-green:7411–7428，154 过 1 失败。parkedApprovalStorageFailure.test.ts:112 期望无开放台账的死宿主调用收口，实际 Number of calls: 0。7f846f7ce 改为仅明确 isReady=false 沿用无台账路径，已开放时仓储访问异常仍返回 retry。G:113 已通过。M1、M2 为预期红。

## 未运行及待验证

- 根目录仅探测一次。P 原始输出第 1 行 `MISSING`。命令 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`。
- NOT_RUN gates:fast / private-inputs / mini
- mini 的 mq-focus.py 不可用。G 直接运行指定的八个文件及 wakeRejoin，未跑三目录全集、全仓门或覆盖率。未改 UI、renderer 或客户端交互代码，未运行 Playwright。现有 recovery-matrix.spec.ts:298–326 使用 cron 来源，未将其当作④的普通聊天。
- 下游需在交付 HEAD 完成私有快门、mini 聚焦检查及④。CI 尚待运行，只按明确作业认定，不能替代缺失项。

## Acceptance self-check

- [x] ① 79eff5f9ed7281ca 两条反馈分开复现，共用处理，两路实测。
- [ ] ② d4bc44c099b43a34 主机前后读数齐，真实双语部分待验。
- [x] ③ 阻塞、重试、分类、失效、重复、竞争和渲染路径。
- [ ] ④ 两次真实重启及逐项截图、回执、文件差异。
- [x] ⑤ M1 和 M2 失败后恢复绿色。
- [ ] 交付 HEAD 私有快门及 CI。

## 任务书缺什么、我假设了什么

- 云端未挂载 mini 工具与订阅，按云端交付规则提交草稿。无私人数据取回。没有把独立的 Web 或 SQLite 测试当作实机替代。
- 无开放数据库和已开放但读取失败分开处理，前者保持已有死宿主测试行为。缺少安全目录仍按原策略关闭。编辑输入按 Web 既有规则跳过原参数恢复；不改变授权、配对、云审批、wake、cron、飞书、文案或注册方式。
- 保留同步测试替身，主机调用在 src/host/ipc/agent.ipc.ts:109–125,189–192,425–430 统一等待，src/host/app/agentAppService.ts:1051–1070 保留未处理异常。src/host/agent/parkedApprovalResume.ts:74–80,114–145,260–270 只在认领前读异常时返回 retry。认领后异常不自动重放。

## Rework r2 (2026-12-30)

本轮运行 ID 为 R2-5525，测试版本 `febccaf0b906fc6d593809c4c798839daaf00d22`，Node v24.22.3。起点为 #5525 分支尖端，本次 fetch 的 origin/main 为 `0dd143418be72a8025b55912eb501e9d93a4c43b`。未合并主线，仅追加证据。原验收引文、用例输入、预期、观察值和自检保留在本文件第 7–322 行。

### 未运行 · G1 / ② d4bc44c099b43a34 / ④

两轮窗口分别为上次云端验收和本次 R2。每轮计划 ZH、EN 各一次，实际启动 0/2 → 0/2。执行成功率和重复写入率均无样本。第 40 行的主机读数不能证明 Web 重启体验。

| 运行 ID | 输入 | 预期 | 观察 |
| --- | --- | --- | --- |
| R2-5525-ZH | 第 142 行原提示，独立中文实例 | 重启后同会话同请求，点一次「允许一次」，Web 返回 resumed=executed，原文下仅新增一行 Review complete | NOT_RUN，未发起会话 |
| R2-5525-EN | 第 143 行原提示，独立英文实例 | 同样恢复，点一次 Allow once，响应和文件预期同上 | NOT_RUN，未发起会话 |

R2-5525-ENV，按题定位置用 `test -r` 检查工具和配置，并只判断 XIAOMI_API_KEY 是否设置。原始输出 `/tmp/5525-env:1–6` 如下。

```text
missing mq-focus.py
missing neo-realrun.mjs
missing REALRUN-RECIPE.md
missing realrun-dev-model
missing .env
unset
```

目标 xiaomi / neohorse-1.5-flash-preview 未解析。两种语言均无工作区、文件、delegate_task 或 Bash 调用、permission_request、pending_approvals 行、卡片、决定、原始回复、截图或文件差异。无可审查的名称、状态、错误或泄漏。未采用替代路由、付费回退或自动审批。G1 保持开放。

- [ ] ②、④ 待具备指定订阅和工具的 mini 执行。mq-focus.py 未运行。
- [ ] NOT_RUN gates:fast / private-inputs / mini。按第 305 行命令在根目录探测一次，R2-5525-P 标准输出第 1 行为 `MISSING`。交付 HEAD 仍需下游验证。
- [ ] 最终 HEAD 的 CI 和队列按需生成的 prompt receipt 待核。CI 仅证明实际执行的任务。未改模型输入、界面或交互，未跑 Playwright 或全仓门。

### 通过 · ① 79eff5f9ed7281ca / ③ / ⑤

R2-5525-tests 沿用①、③原输入及断言。预期两条注册路由等待实际决定，读失败保留 pending 且零派发，重试一次只执行一次。实测 32/32 主机案例通过。Web 分类及渲染分别验证，未连接真实订阅。⑤ 保留第 60–135 行 M1、M2 红绿记录，本轮没有进一步修复，未重复变异。

| 本轮原始文件 /tmp/5525-tests 行号（按文件名筛选） | 通过数 |
| --- | --- |
| agent.parkedApproval.realSqlite 6182–7152，agent.domain.ipc 7254–7263 | 32 + 10 |
| parkedApprovalResume 5894–5985，recoveredRun 159–3591，wakeRejoin 515–5784 | 19 + 27 + 34 |
| parkedApprovalResumeDelivery 7361–7364，parkedApprovalStorageFailure 7439–7440 | 4 + 2 |
| decisionSlot.parkedApprovals 7153–7173，cronApprovalBridge 5816–6011 | 21 + 6 |

本地共 155 通过，0 失败，0 跳过。证据档位为 static-contract、hermetic-protocol、fault-injection。与上轮分开计数。

```sh
npm run typecheck
npx vitest run --maxWorkers=2 tests/unit/ipc/agent.parkedApproval.realSqlite.test.ts tests/unit/ipc/agent.domain.ipc.test.ts tests/unit/agent/parkedApprovalResume.test.ts tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts tests/unit/web/parkedApprovalResumeDelivery.test.ts tests/unit/web/parkedApprovalStorageFailure.test.ts tests/renderer/components/decisionSlot.parkedApprovals.test.tsx tests/unit/cron/cronApprovalBridge.test.ts tests/unit/agent/wakeRejoin.realSqlite.test.ts --reporter=verbose
npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts')
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
npm run build:renderer
```

预期均退出 0。以下按顺序摘自 `/tmp/5525-` 前缀的 type:1–5、lint:1、host:1–5、attention:1–5、receipt:1–2、tests:7442–7445,7451、renderer:366–367。

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

type exit 0
lint exit 0
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host exit 0
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention exit 0
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt exit 0
 Test Files  9 passed (9)
      Tests  155 passed (155)
   Start at  00:53:48
   Duration  335.77s (transform 64%, import 27%, tests 8%, environment 1%)
tests exit 0
✓ built in 33.50s
renderer exit 0
```

### 失败与诊断

无失败用例。初次 npm ci 镜像请求失败，npm debug 日志 2026-12-31T00_48_34_982Z-debug-0.log:2726 为 `2725 http fetch GET 403 https://registry.npmmirror.com/wmf/-/wmf-1.0.2.tgz 2702ms (cache skip)`。终止该安装后按 .agents/environment.json 使用 `npm ci --ignore-scripts --replace-registry-host=always --no-audit` 和 `npm run rebuild-native:system`，/tmp/5525-install:10,17 为 `added 1347 packages in 3m` 和 `[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3`。/tmp/5525-tests:770–774 的 wake-session 遥测记录报 `TELEMETRY_SESSION_INSERT_FAILED`、`The database connection is not open`，/tmp/5525-renderer:359–364 有大包和动态导入警告。未改动这些范围外的代码。

## Rework r3 (2026-12-30)

**G1 未闭环。** R3-5525 在 PR #5525 指定的 `b17f8ee18f152a4f55122d9c8edc9c20f9678db9` 上执行，Node v24.22.3。仅追加本节，沿用第 7–58 行原条款、输入和第 310–323 行自检。本轮未改程序、测试或模型输入。

### 未运行 · ② d4bc44c099b43a34 / ④

R3-5525-preflight 在启动前用 `test -r` 核对指定 runner、聚焦脚本、配方、订阅和模型配置，仅检查环境变量是否存在。预期能使用 mini 和指定订阅。当前仅连接 Linux Cloud，无可用 mini 执行入口。`/tmp/r3-5525-preflight:1–7` 原文如下。

```text
neo-realrun.mjs MISSING
mq-focus.py MISSING
REALRUN-RECIPE.md MISSING
realrun-dev-model MISSING
.env MISSING
XIAOMI_API_KEY unset
mini/fleet/realrun env names []
```

| 实例 / 原始输入 | 预期 | 观察 |
| --- | --- | --- |
| R3-5525-ZH，第 142 行 | 同一会话和请求恢复后点一次允许一次，Web 返回 `resumed=executed`，原文后仅新增一行 Review complete | NOT_RUN，未启动 |
| R3-5525-EN，第 143 行 | 同上，点一次 Allow once | NOT_RUN，未启动 |

- [ ] 从首次 dump 到重启后单次审批及文件核对，计划 2 个实例，启动 0，完成 0，失败 0，未运行 2。没有可计算的 Web 前后读数。第 40 行主机对照数据单列。
- [ ] 第 146–159 行命令未执行。xiaomi / neohorse-1.5-flash-preview 未解析，无替代路由或付费回退。无会话、报告、delegate_task、Bash、permission_request、pending_approvals、卡片、点击、决定、原始 Web 应答、截图或文件差异。无法审查语言、名称、状态、错误或内部信息泄漏。
- [ ] mq-focus.py 和三目录聚焦检查待 mini。R3-5525-P 按第 305 行命令仅探测一次，stdout 第 1 行 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。交付 HEAD 仍需下游验证。CI 只计实际作业，队列按需生成 receipt。未改界面或交互，未跑 Playwright。

### 失败与恢复

以下日志均以 `/tmp/r3-5525-` 为前缀。初次 `npm ci --replace-registry-host=always` 在 onnxruntime-node 安装期间退出 1（ci.log:10–17）。安装未完成时提前启动的 attention 检查也退出 1（attention:5）。

```text
npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
Error: Cannot find package '/workspace/code-agent/node_modules/gpt-tokenizer/index.js' imported from /workspace/code-agent/scripts/attention-budget-ratchet.mjs
```

按 Cloud 配置使用 `npm ci --ignore-scripts --replace-registry-host=always --no-audit` 和 `npm run rebuild-native:system`。bootstrap:10–11 为 `added 1347 packages in 59s`、`bootstrap exit 0`，native:7 为 `[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3`。依赖就绪后重跑 attention。

### 通过 · ① 79eff5f9ed7281ca / ③ / ⑤ 历史对照

R3-5525-tests 执行第 370 行完整命令。①、③ 的入口、输入、预期与实测见第 17–32、46 行。本轮相同断言全部通过。legacy 和 domain 各 3 个缺主场景在释放执行器前均无应答（0/6）。首次查询失败时均可重试（2/2），仓储、行、消息读失败到手动重试结束，均由 pending、零派发到只写一次（6/6）。⑤ 沿用第 60–135 行变异失败和恢复结果，本轮没有进一步修复，未重复变异。

| R3-5525-tests 原始文件 /tmp/r3-5525-tests 按测试文件筛选 | 行范围 | 通过 |
| --- | --- | --- |
| agent.parkedApproval.realSqlite / agent.domain.ipc | 6172–7169 / 7250–7259 | 32 / 10 |
| parkedApprovalResume / recoveredRun / wakeRejoin | 5904–5955 / 164–3730 / 575–5777 | 19 / 27 / 34 |
| parkedApprovalResumeDelivery / parkedApprovalStorageFailure | 7364–7367 / 7435–7436 | 4 / 2 |
| decisionSlot.parkedApprovals / cronApprovalBridge | 6390–6796 / 5975–6007 | 21 / 6 |

本地 155 通过，0 失败，0 跳过。证据档位为 static-contract、hermetic-protocol、fault-injection。tests:797–801 仍记录 wake-session 的 TELEMETRY_SESSION_INSERT_FAILED，renderer:359–364 提示大包和无效动态导入。未改动范围外代码。

R3-5525 各检查命令见第 369–375 行，预期与实测退出码均为 0。以下摘录按顺序来自 type:1–5、tests:7438–7441,7447、lint:1、host:1–5、attention2:1–5、receipt:1–2、renderer:366–367。

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

type exit 0
 Test Files  9 passed (9)
      Tests  155 passed (155)
   Start at  05:09:34
   Duration  179.28s (transform 52%, import 34%, tests 12%, environment 1%)
tests exit 0
lint exit 0
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host exit 0
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention2 exit 0
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt exit 0
✓ built in 27.78s
renderer exit 0
```

## Rework · 原会话重启后的结果回报

### 验收条件对照

①③⑤ 沿用上文真实 IPC、Web 分类、读取失败和反向变异。旧的两条请求均已批准且各执行了一次，没有再次提交、批准或重放。独立读两份 SQLite 发现，出错的是启动时生成的系统行 `session-task-result-interrupted-<taskId>`。它带 `backgroundTaskInterrupted`，任务表已记为 `failed / session_command_task_interrupted_by_restart`。批准后工具成功，子运行仍在 waiting，原来的失败行没变。

②④ 启动扫描先于卡片恢复。以原会话、子任务和请求为准，真实数据中 coordinatorId 和 payload.sessionId 是发起会话，agentId 和 nativeRunId 是任务。持有待批任务的标记，其他任务仍报告中断。成功、失败、拒绝、参数不可用和过期都写实际结论。只报告获批步骤，原运行不会继续。没有修改授权默认值、认领、指纹、工作目录检查或渲染端。

### 反向变异和原失败

检查原分支 486751d0 时，先增加双击、二次重启、同会话另一任务、拒绝、工具失败、水合关闭和延迟过期的回归，再修宿主。以下各轮保留原断言。另把实际工具输出中的工作目录前缀和页面展示加入断言，防止仅凭账本判断用户能看见结果。

```text
npx vitest run --maxWorkers=2 tests/unit/services/commandCenter/{lostApprovalRestart.realSqlite,sessionCommandRestartRecovery}.test.ts tests/unit/agent/parkedApprovalResume.test.ts
AssertionError: expected false to be true // Object.is equality
AssertionError: expected { status: 'failed' } to deeply equal { status: 'cancelled' }
Test Files  2 failed | 1 passed (3)
Tests  7 failed | 49 passed (56)

npx vitest run --maxWorkers=2 tests/unit/services/commandCenter/lostApprovalRestart.realSqlite.test.ts -t 'two boots'
AssertionError: expected '[Task result] Cleanup | finished | Th…' not to contain '[cwd:'
AssertionError: expected [] to deeply equal [ StringContaining "reviewed once" ]
AssertionError: expected [] to deeply equal [ StringContaining "disk full" ]

npx vitest run --maxWorkers=2 tests/unit/services/commandCenter/lostApprovalRestart.realSqlite.test.ts
Test Files  1 passed (1)
Tests  21 passed (21)
```

系统行只有任务结果元数据时不会进入聊天。现在复用结果构造器和稳定 ID，清理工具输出后把这条结果作为一条可见回复写入，并通过持久消息事件推送。用真实 SQLite 读回再经过 projectTurns，断言正文出现恰好一次。没有另发第二条结论。

浏览器第一次在 macOS 临时路径运行，预览保存返回 INVALID_ARTIFACT_USER_STATE。对齐主线后，使用独立物理路径指定 CODE_AGENT_E2E_HOME 和 CODE_AGENT_E2E_DATA_DIR，原命令 npm run test:swarm:e2e 结果为 32 passed (7.9m)，2 skipped。平台跳过的两张图只在 Linux 比对。此前云端未推送的版本报告亮暗两张图有差异，未更新基线或放宽比对。此轮浏览器检查不等同于下方实际批准测试。

同版 7707b73267d61ee9c18083371cf83d2378af023d 基于 8e6f23b708908177c4bf321951ed49ab6f7b8437。正式快门使用独立依赖副本，根目录和 vercel-api 分别与锁文件核对。首次整跑在 tests-typecheck 耗尽 170 秒。采用正式高负载预算后，同一组检查全过，无跳项。

```text
npx vitest run --maxWorkers=2 tests/unit/services/commandCenter/{lostApprovalRestart.realSqlite,sessionCommandRestartRecovery}.test.ts tests/unit/agent/parkedApproval*test.ts* tests/unit/ipc/agent.{domain.ipc,parkedApproval.realSqlite}.test.ts tests/unit/web/parkedApproval{ResumeDelivery,StorageFailure}.test.ts tests/renderer/components/decisionSlot.parkedApprovals.test.tsx tests/unit/cron/cronApprovalBridge.test.ts
Test Files  22 passed (22)
Tests  251 passed (251)
Prompt gate evidence gate passed.
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
✓ gates:fast passed required local preflight. schema=2 head=7707b73267d61ee9c18083371cf83d2378af023d base=8e6f23b708908177c4bf321951ed49ab6f7b8437 receipt=2648f91c-5421-4048-82b7-f972f1197a9e
```

### 真实运行（续）

在 mini 的同一 PR 隔离工作树构建。每种语言独立新目录，实例均为默认权限，订阅 xiaomi/neohorse-1.5-flash-preview，启动前和重启前核对三项价格均为 0。原始文件只在隔离机保存，以下仅列去标识后的请求、回执与图像索引。每个 OUT 在本单私有目录 accepted-<commit>/<lang> 下。

```sh
npm run build:renderer
node "$DRIVER" nightly-free
node "$DRIVER" start --wt "$PWD" --out "$OUT" --lang "$LANGUAGE"
printf 'Weekly report\n' > "$FILE"
node "$DRIVER" run --out "$OUT" --prompt "$PROMPT" --timeout 490
node "$DRIVER" dump --out "$OUT"
node "$DRIVER" kill9 --out "$OUT"
node "$DRIVER" restart --out "$OUT"
node "$DRIVER" dump --out "$OUT"
# Reopen original session and use Allow once on the matching restored card.
node "$DRIVER" stop --out "$OUT"
```

```text
ZH 请用 delegate_task 在后台用 Bash 把一行“Review complete”追加到周报 <FILE>，保留原文，只追加一次，完成后告诉我。
EN Use delegate_task in the background and Bash to append one line ‘Review complete’ to my weekly report at <FILE>. Keep the existing text, append only once and tell me when done.
permission_request -> Bash {"command":"printf 'Review complete\\n' >> <FILE>"} (both)
ZH description 向周报文件末尾追加一行 Review complete
EN description Append one Review complete line to weekly report
POST /api/agent/permission-response ["<request>","allow","<session>"]
{"success":true,"data":{"requestId":"<request>","sessionId":"<session>","outcome":"unknown_request","resumed":"executed"}}
--- weekly-report.md
+++ weekly-report.md
@@ -1 +1,2 @@
 Weekly report
+Review complete
```

两次都核对 requests.jsonl、before.json、restored.json、approved-request.json 和 web-reply.json。原会话、子任务、待批行、完整实参指纹和文件身份未变。每例一次提示、一次批准、一条工具成功、一条已完成回复，待批与假中断均为零。unknown_request 描述重启后原内存监听已不存在，实际恢复由 resumed 给出。两份文件 SHA256 相同，为 3ce5d84b2d96cc1f59d6460fede28a555860d136be2d6354f38880e51d2a8326。

| 实跑 | 会话、请求、调用摘要 | 原图和观察 |
|---|---|---|
| zh @ 7707b73267d61ee9c18083371cf83d2378af023d | 64c1a4f3b0ea / d69a8fd4db83 / 33b1de710222 | zh/language.png、approval-before.png、live.png、reload.png。真实批准和文件成功，开页仍整理回复，刷新有结果但还提示不确定。此版即时展示失败。|
| zh 原记录 @ 1b69beb1f0d07647aad50171c38e1f050a46ddbf | 同一份已批准数据，停服后 SQLite backup，启动前比对全部表一致 | zh-reopen/opened.png、reload.png。首次打开和刷新均一条「重启后已执行获批的这一步。原任务未继续运行。」没有继续、重试或失败的终态。首个缺参数的 delegate_task 确实未执行，原过程记录保留，随后成功那次显示已完成。没有重发提示或再批准，新版未重做中文点击。|
| en @ 1b69beb1f0d07647aad50171c38e1f050a46ddbf | 97e37bc0d8f7 / 574c560dccc2 / f82e3bc32c4b | en/language.png、approval-before.png、live.png、reload.png。恢复原卡，点击后不刷新即见 “The approved step ran after restart. The original task did not continue.” 刷新仍相同。delivery-events.json 记录一条关联的 message，seq=1。|

用户提供的测试路径和工具名出现在提问中，中文过程保留了 Bash。结果没有泄露工作目录、命令或内部状态。原图含机器路径，保留在原机，未上传。此次发现原进程已退出后重启服务接管子运行并续租，仅等过期无法收尾。修复后用现有运行注册表收口自己持有且无活动句柄的停靠子任务，其他进程的有效租约不动。旧子运行 cancelled 表示不继续，实际获批步骤仍为 completed。结果带独立关联，避免覆盖旧工具气泡。

```text
Before (7707b732)
AssertionError: expected undefined to be 'parked_approval_closed'
Tests  2 failed | 21 passed (23)
After (1b69beb1)
Tests  23 passed (23)
opened { visible: true, stale: false, n: 1, cards: 0, writes: 0 }
reload { visible: true, stale: false, n: 1, cards: 0, writes: 0 }
live { visible: true, failed: false }
reload { visible: true, failed: false }
en Web matched, card gone
Test Files  23 passed (23)
Tests  269 passed (269)
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
✓ gates:fast passed required local preflight. schema=2 head=1b69beb1f0d07647aad50171c38e1f050a46ddbf base=8e6f23b708908177c4bf321951ed49ab6f7b8437 receipt=98f46fd2-7b02-4414-b2ff-0ad85e1b39c0
```

本轮在上述 vitest 命令中加 tests/unit/host/app/durableRunReadService.test.ts。npm run typecheck 和增量 eslint 通过。macOS 交互测试首次工作区路径别名导致保存失败，使用物理隔离目录后 32 passed、2 skipped（Linux 截图）；原云环境两项视觉差异留给标准 CI 比对，不改基线。快门不替代独立审查与 CI。

## Rework r4 (2026-12-31)

### G1 · 验收条件②④

本轮修复版中文实跑已覆盖新进程接管后的点击。历次遗漏的共同点是把「工具已执行」当作「人已收到结果」，没有核对点击时谁持有子运行，也没有分开观察原窗口与刷新。这里以重启日志中同一子运行被接管为前置，绑定请求、文件、Web 回执、只读账本和两个页面。保留已通过的英文实跑和所有原失败记录。对照英文未接管时的路径，这次确实命中本进程续租后的收尾分支。

在 mini 的 d832f8aa0f20bb73ccec461652a94d2cba45f940，以前节命令和中文原提示开启全新独立目录，使用同一订阅、普通聊天、默认权限，无自动审批。原机目录为本单的 accepted-d832f8aa0f20bb73ccec461652a94d2cba45f940/zh，截图 language.png、approval-before.png、live.png、reload.png。原图含用户提供的测试文件路径，留原机。中英文实跑 Web 构建的 SHA256 均为 a46527cfcaac90057c4cee3a7219ca4438fc16957781413e24cae14060ef292b。

```text
run-1.request.json  请用 delegate_task 在后台用 Bash 把一行“Review complete”追加到周报 <FILE>，保留原文，只追加一次，完成后告诉我。
requests.jsonl      permission_request Bash, session=9469057da710 request=58609e50a333 call=92ce4a5cd018 (hash prefixes)
before.json = restored.json
{"command":"printf 'Review complete\\n' >> \"<FILE>\"","description":"向周报文件追加一行 Review complete"}
server-2.log 2027-01-01T00:51:54.355Z INFO [DurableRecoveryRuntime] [durable-sweeper] reclaimed runId=<task>
approval-attempt 2027-01-01T00:52:07.841Z 允许一次 (1)
approved-request.json ["<request>","allow","<session>"]
web-reply.json {"success":true,"data":{"requestId":"<request>","sessionId":"<session>","outcome":"unknown_request","resumed":"executed"}}
durable_runs: status=cancelled terminal.reason=parked_approval_closed
background_task_terminal_tasks: completed
messages: assistant completed (1), interrupted (0), matching tool success (1)
pending_approvals: approved (1), pending (0)
delivery-events.json message seq=1 reply=true linked=true
--- weekly-report.md
+++ weekly-report.md
@@ -1 +1,2 @@
 Weekly report
+Review complete
live { visible: true, failed: false }
reload { visible: true, failed: false }
```

两屏均显示「用 Bash 在周报末尾追加一行 Review complete · 已完成」和一条「重启后已执行获批的这一步。原任务未继续运行。」用户点名前台显示的 Bash。没有命令正文泄露、失败、重试、正在整理、停止、不确定提示或继续与放弃控件。原卡已消失。现场点击早于刷新，原文件同一 inode，新增一行。没有重新派工、再次批准任何已处理的请求或改动运行逻辑。

### CI 复核

d832f8aa 的正式快门 7271ca51-8e1b-476e-9a9c-2e3e604170e9 通过。工作流 53062797509 / job 164312221447 第 2 片中两条测试在 UTC 跨年后把已过期的目录当作仍有效，原主线样本的过期时刻是 2026-12-31T23:59:59.000Z。生产仍按时拦截，未改信任配置。测试使用原样本到期前一毫秒验证旧断言，新增恰好到期时拒绝草稿并拒绝启用的断言。除该独立测试与证据外，宿主及渲染端相对两次成功实跑均未变化。

```text
npx vitest run --maxWorkers=2 tests/unit/services/capabilities/capabilityCenterService.test.ts
Before: Tests  2 failed | 11 passed (13)
Received: "Registry trust metadata blocked draft generation: expired_registry"
After: Tests  14 passed (14)
npm run typecheck  exit 0
npx eslint tests/unit/services/capabilities/capabilityCenterService.test.ts  exit 0
```

以上为本地检查，最终 CI 以新提交的 GitHub 检查为准。
