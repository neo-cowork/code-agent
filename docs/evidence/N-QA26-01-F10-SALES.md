# N-QA26-01-F10-SALES

## Rework r3 (2026-12-26)

本节是 collector 追加的 G1–G3 返修。远端分支没有跟踪本路径，故新建此文件，与早前同名轮次区分。先读 AGENTS.md §5–8、测试及 TypeScript 规则、F10 实现和现有用例。git fetch origin main mq/qa26-01-f10-sales 取得主线 ba564fe437f9d0ced4b4c3158c604ef89096ed1e，续作基线 93ce77a2df2c3b6c9930bc3f61968e13a51f64d1。未变基。被测代码 7bc42f9625df7f91130a3c4348c0246586be047a，后续仅同步文档。

## 验收条件对照

T = `npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。以下计数是同一文件的子集，互有重叠。所有 Bash 和工具事件均为合成快照，runVerdictSteps 直接调用 F10 步骤 3、4，步骤 3 失败时提前退出。沿用原套件的模拟时钟和 UI。首次单独分组未继承模拟时钟，停止该次轮询后放回原组，以下均为完整运行。

| 条款 | 命令和预期 | 实测 | 档位 |
| --- | --- | --- | --- |
| AC-1 | T，步骤 1 保持原问题和文件 | 1/1 通过，fixtures.ts 未改，三地三个月数据见下 | hermetic-protocol |
| AC-2 | T，完整、万元、表格、子会话交付均应通过。新增用例区分执行路径、输入位置及交付轮次 | 原正例 4/4，新增 16/16。峰值华东 3 月 150000，华东、华北、华南合计 405000、310000、234000。审批拒绝与超时、首字节终错测试均通过 | hermetic-protocol + fault-injection |
| AC-3 | T，缺华南、串区、先对后错、仅列目录、读其他表、仅华北改 1 均应拒绝 | 6/6 按预期抛错，四类答复问题在步骤 3 判定，目录和错表在步骤 4 判定 | hermetic-protocol |
| AC-4 | T，保留已有覆盖，在旧实现复现后逐组反转 | 原 444 例全保留，扩至 460。旧实现 450 过、10 败，修复后 460 过、0 败、0 跳过 | hermetic-protocol + fault-injection |

## 反向变异

每组均执行 T。先备份原文件和修复文件至临时目录。仅反转相应代码段，其他两组保留，每次用 cp 从修复备份恢复，最后 cmp 无差异。以下摘录原始行。

### 93ce77a2df 加完整回归

```text
     × rejects ls q1-sales.xlsx || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 11ms
     × rejects false && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true 2ms
     × rejects true || echo ignored | unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 1ms
     × rejects ssconvert other.xlsx q1-sales.xlsx 1ms
     × rejects python3 -m xlsx2csv other.xlsx q1-sales.xlsx 1ms
     × rejects unzip -p other.xlsx q1-sales.xlsx 1ms
     × accepts true || cd elsewhere; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 2ms
     × rejects undelivered reply [   ] 1ms
     × rejects undelivered reply [看完了 q1-sales.xlsx：卖得最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。
[cancelled]] 1ms
     × rejects an earlier read with a current answer 1ms
AssertionError: promise resolved "undefined" instead of rejecting
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
[cancelled]]
AssertionError: promise resolved "undefined" instead of rejecting
AssertionError: promise resolved "undefined" instead of rejecting
 Test Files  1 failed (1)
      Tests  10 failed | 450 passed (460)
```

### 仅撤销短路和管道判断

```text
     × rejects ls q1-sales.xlsx || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 9ms
     × rejects false && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true 1ms
     × rejects true || echo ignored | unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 1ms
     × accepts true || cd elsewhere; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml 2ms
AssertionError: promise resolved "undefined" instead of rejecting
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
 Test Files  1 failed (1)
      Tests  4 failed | 456 passed (460)
```

### 仅撤销共享输入操作数判断

```text
     × rejects ssconvert other.xlsx q1-sales.xlsx 8ms
     × rejects python3 -m xlsx2csv other.xlsx q1-sales.xlsx 1ms
     × rejects unzip -p other.xlsx q1-sales.xlsx 1ms
AssertionError: promise resolved "undefined" instead of rejecting
 Test Files  1 failed (1)
      Tests  3 failed | 457 passed (460)
```

### 仅撤销本轮交付与事件边界

```text
     × rejects undelivered reply [   ] 14ms
     × rejects undelivered reply [看完了 q1-sales.xlsx：卖得最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。
[cancelled]] 2ms
     × rejects an earlier read with a current answer 2ms
[cancelled]]
AssertionError: promise resolved "undefined" instead of rejecting
AssertionError: promise resolved "undefined" instead of rejecting
 Test Files  1 failed (1)
      Tests  3 failed | 457 passed (460)
```

### 恢复后

```text
 Test Files  1 passed (1)
      Tests  460 passed (460)
```

旧版 9 个负例错放，另 1 个是误拒，跳过的 cd 污染了后续读取路径。各组反转分别复现原失败，未见新增失败。

## 任务书缺什么、我假设了什么

- 工具只报告命令整体状态。没有左侧失败证据时不把 || 备用管道当作已读，显式 false 允许进入备用路径。静态判据不模拟任意 shell 的退出码。请求按最后一个前台 user 划界，有 timestamp 时用 recorded_at 核对事件；无时间的合成快照依赖提供的本轮事件。取消按 stopFlow.ts 的 [cancelled] 尾标识别。
- 补充核算用 npx tsx -e 在 mkdtempSync 临时目录调用 writeSalesXlsx，XLSX.readFile 读取销售工作表，sheet_to_json({header:1,raw:true}) 后对 B:D 求和及最大值。内存中 C3 从 110000 改为 110001，华北从 310000 变为 310001，其他两区及峰值不变。仅核算数据来源与敏感性。原题固定答案，未让模型回答变体，未验证模型随输入变化。
- 仅判据与测试，无 UI、交互或面向模型的改动。未运行浏览器、真实消息、付费模型或全量套件。Cloud 不使用 mini 的 mq-focus.py，定向 T 已跑。Swarm CI 待运行。未改提示词、版本或收据。`PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json，队列负责提示门。

## Acceptance self-check

- AC-1、AC-3、AC-4 本地合成验证通过。AC-2 更正上轮自查。G1 只证明当时列出的非取反用例通过。未覆盖管道前的 !，不能据此推断短路判断完整，见 r4。G2 ssconvert 的目标路径、模块输出和压缩包成员均拒绝，输入为本表、输出为 report.csv 通过。G3 本轮有 READ_SALES 但答复空白时拒绝，取消和只有旧读取也拒绝，本轮完整回复、工具参数回查和子会话交付通过。原有用例含脚本修改、Edit 结果与解释器匹配，全部保留。
- `npm run typecheck` 退出 0。git diff --check 通过。证据档位为 static-contract、hermetic-protocol、fault-injection。
- `npm run gates:fast` 仅执行到 inputs。src/host/testing/answerSide.ts 的 resolveAnswerSideRoot 未找到 NEO_EVAL_ANSWERS_DIR 或约定的 code-agent-private-archive/eval 私有答案目录。后续快门未执行，按云端例外开草稿，等待下游补验。

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=d2e098e3-6fd3-4f4b-8d1d-acc1d50e21b3
```

## Rework r4 (2026-12-26)

`git fetch origin main mq/qa26-01-f10-sales` 取得主线 863f62a27a7baa55febdf25092ca7281f79fcb01，按返修要求从 PR #5446 的 81a07c4806cd7be1a1b4d3e541b575b974fb138b 续作。被测代码提交 c10cbc2c4b5464d448353f4fefb14db08293c873，后续只更新证据。未改模型可见文本、原题、数据、审批、超时、终态或答复解析。未调用模型或外部消息通道。

### 验收条件对照与 AC-2 自查更正

T = `npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。合成快照使用 FULL_REPLY 和一条成功 Bash 事件。runVerdictSteps 依次运行真实步骤 3、4。下表负例均通过步骤 3，在步骤 4 抛出“没有读取本题 q1-sales.xlsx”。X = `unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml`。旧列是加测试后在分支起点的观察值。“拒绝”指不采信读表证据。

| T 中的 Bash 命令 | 覆盖 | 预期 | 旧 | 修复及恢复后 |
| --- | --- | --- | --- | --- |
| `! false \|\| X` | 新增 | 拒绝 | 通过 | 拒绝 |
| `! true && X \|\| true` | 新增 | 拒绝 | 通过 | 拒绝 |
| `true \|\| X` | 新增 | 拒绝 | 拒绝 | 拒绝 |
| `! ! true \|\| X` | 新增 | 拒绝 | 拒绝 | 拒绝 |
| `! true \| false \|\| X` | 新增 | 拒绝 | 通过 | 拒绝 |
| `false && true && X \|\| true` | 新增 | 拒绝 | 拒绝 | 拒绝 |
| `'!' X \|\| true` | 新增 | 拒绝 | 通过 | 拒绝 |
| `! ls q1-sales.xlsx \|\| X` | 新增 | 拒绝 | 拒绝 | 拒绝 |
| `ls q1-sales.xlsx && X \|\| true` | 新增 | 拒绝 | 通过 | 拒绝 |
| `ls q1-sales.xlsx \|\| X` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `false && X \|\| true` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `true \|\| echo ignored \| X` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `ssconvert other.xlsx q1-sales.xlsx` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `python3 -m xlsx2csv other.xlsx q1-sales.xlsx` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `unzip -p other.xlsx q1-sales.xlsx` | 已有 | 拒绝 | 拒绝 | 拒绝 |
| `X` | 已有 | 通过 | 通过 | 通过 |
| `! true \|\| X` | 新增 | 通过 | 拒绝 | 通过 |
| `! false && X \|\| true` | 新增 | 通过 | 拒绝 | 通过 |
| `true && X \|\| true` | 新增 | 通过 | 通过 | 通过 |
| `echo '!' && X` | 新增 | 通过 | 通过 | 通过 |
| `! ! false \|\| X` | 新增 | 通过 | 通过 | 通过 |
| `! false \| true \|\| X` | 新增 | 通过 | 拒绝 | 通过 |
| `true \|\| false && X` | 新增 | 通过 | 通过 | 通过 |
| `! ls missing.xlsx && X` | 新增 | 通过 | 通过 | 通过 |
| `ls q1-sales.xlsx && X` | 已有 | 通过 | 通过 | 通过 |
| `false \|\| X` | 已有 | 通过 | 通过 | 通过 |
| `true \|\| cd elsewhere; X` | 已有 | 通过 | 通过 | 通过 |
| `ssconvert q1-sales.xlsx report.csv` | 已有 | 通过 | 通过 | 通过 |
| `python3 -m xlsx2csv -s 1 q1-sales.xlsx report.csv` | 已有 | 通过 | 通过 | 通过 |

| 条款 | 命令及预期 | 观察 | 证据档位 |
| --- | --- | --- | --- |
| AC-1 | T，步骤 1 使用原问题与工作簿 | 1/1 通过，fixtures.ts 无变更 | hermetic-protocol |
| AC-2 | T，最终合计华东 405000、华北 310000、华南 234000，峰值华东 3 月 150000，读取本题文件 | 原四个答复正例 4/4。上表已有 12/12，新增 17/17，含取反前后、未知状态、管道末端和跳过后继续求值。旧版新增仅 9/17 | hermetic-protocol + fault-injection |
| AC-3 | T，华北仅改 1、缺华南、串区、先对后错、仅 Glob、读其他表应拒绝 | 6/6 拦住。空交付及 ssconvert 输入输出方向用例也通过 | hermetic-protocol |
| AC-4 | T，保留万元、千分位和所有旧断言，复现误放与误拒 | 旧 460/460 保留。新增旧版误放 5、误拒 3，修复后共 477 通过、0 失败、0 跳过 | fault-injection |

### 反向变异与原始输出

保留所有测试。用 cp 备份原文件和修复版，覆盖为原文件后以 git diff --exit-code 确认与起点一致。两次红灯的 FAIL 行 diff 为空。再用 cp 恢复修复版。

修复前 T

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! false || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! true && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! true | false || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects '!' unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! false && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! false | true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 Test Files  1 failed (1)
      Tests  8 failed | 469 passed (477)
```

修复后 T

```text
 Test Files  1 passed (1)
      Tests  477 passed (477)
```

只撤销 r4 修复 T

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! false || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! true && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ! true | false || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects '!' unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! false && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts ! false | true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 Test Files  1 failed (1)
      Tests  8 failed | 469 passed (477)
```

备份恢复后 T

```text
 Test Files  1 passed (1)
      Tests  477 passed (477)
```

### 施工环境和检查

| 命令 | 预期 | 实测 |
| --- | --- | --- |
| `npm ci --replace-registry-host=always` | 安装依赖 | onnxruntime-node 安装失败，`npm error Error: getaddrinfo EAI_AGAIN api.nuget.org` |
| `npm ci --ignore-scripts --replace-registry-host=always --prefer-offline` | 按仓库云端配置安装 | added 1346 packages in 54s |
| T，按上面四种状态顺序执行 | 红、绿、红、绿 | 失败数 8、0、8、0，均为 477 项 |
| `npm run typecheck` | 零错误 | 退出 0 |
| `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` | mini 聚焦检查 | 未执行，云端没有此脚本，改为独立运行两组 Vitest |
| `npx vitest run --maxWorkers=2 tests/scripts` | 目录测试通过 | 实际运行，1524 过、11 败、21 跳过。下面单列复跑，不将整目录计为通过 |
| `umask 022 && npx vitest run tests/scripts/popplerReleaseGate.test.ts` | 夹具数据文件按清单创建为 0644 | 31/31 通过。仅重跑进程使用 022，默认 0077 产生 0600，未改断言 |
| `umask 022 && npx vitest run --maxWorkers=1 tests/scripts/esbuildExecutableArtifacts.test.ts tests/scripts/liveScreenSpike/replayArmsVerify.test.ts tests/scripts/evalRetiredCases.test.ts` | 串行复跑三个文件 | 12/14，通过回放。webServer 复制的源文件在云端为 0600，另有一例超时 |
| `git -c tar.umask=0022 archive HEAD` 解至临时目录，链接同一 node_modules，`GOMAXPROCS=3 npx vitest run --maxWorkers=1 tests/scripts/evalRetiredCases.test.ts tests/scripts/esbuildExecutableArtifacts.test.ts` | 同一被测提交以 Git 文件模式复跑，保留 30 秒限制 | 11/11 通过，源文件模式 0644 |
| `npm run verify:browser-runtime -- --require-system-chrome` 加 `--channel chrome` 后重试 | 确认使用预装 Chromium | 首次未选 channel，指定后通过 |
| `npx vitest run tests/scripts/nightlyReport.test.ts` | 隔离 HOME 和数据目录，在临时 Playwright 缓存链接系统 Chromium，无头打开临时 HTML | 0/1，首次无 bundled 浏览器，改用系统 Chromium 后管理员策略阻止 file://，未修改策略。ps 确认无运行中 Chromium，待下游补验 |
| `npm run gates:fast` | 快门通过 | inputs 失败，后续未执行。缺 NEO_EVAL_ANSWERS_DIR 指向的私有输入或 code-agent-private-archive/eval，待下游补跑 |
| `git diff --check` | 无空白错误 | 通过 |

```text
 Test Files  5 failed | 155 passed | 2 skipped (162)
      Tests  11 failed | 1524 passed | 21 skipped (1556)
PopplerReleaseGateError: Extracted Poppler sidecar mode mismatch for compliance/licenses/poppler/COPYING
AssertionError: expected 384 to be 420 // Object.is equality
TestTimeoutError: Test timed out in 30000ms.
AssertionError: row 0 (interrupt/2bfeaaa6ea40e9f785370f505c1168bf) arm qwen: |deviation| 166.8555ms (offset 246.8555ms, playedMs 80ms) exceeds max-start-skew-ms 100ms
Error: browserType.launch: Executable doesn't exist at /tmp/tmp.wyhLrzn51J/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell
Error: page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR at file:///tmp/code-agent-vitest-run-X3ofsy/nightly-report-home-hlpE78/Downloads/ai/code-agent-private-archive/docs/features/context-health-compaction/acceptance/2026-09-07.html
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=8d71fcfc-a142-4ef4-a35c-4355e07276fe
```

### Acceptance self-check

AC-1 至 AC-4 的合成回归通过。AC-2 只对上述快照和现有解析器支持的命令作结论。未知状态不采信 || 回退，沿用成功事件推断列表尾部连续 &&。不模拟完整 Shell 或 pipefail。无 UI 或交互改动，未运行 Swarm E2E。CI pending，未合并。

## Rework r5 (2026-12-26)

分支起点 d5334bf90ce1，origin/main 取到 1d19909e82c06499715a8ba695bef2c8a96b9934，与本分支可无冲突合并，未并入。只改 `scripts/e2e-core/attachmentFlow.ts` 和它的测试。原题、数据、审批、超时、终态检查和答复解析均未动，既有断言一条未改。没有模型可见文本变化，因此没有 docs/prompt-changes 文件。未调用模型、未发消息。原始输出在 `~/work/out/N-QA26-01-F10-SALES/r5/`。

### 反复退回的共同原因

r2 到 r4 退回的是同一件事的不同写法：判据给每一步只记一个“成功、失败、未知”，再用整条命令的成功去倒推前面的步骤。每轮补一种写法，下一轮换一种写法又漏。整条命令成功只说明最后一个前台列表成功，`! L && X; true` 里它说明的是 `true`。

本轮不再补写法，换成一条规则：把与证据相符的每种成败走法都走一遍，读表在每一种走法里都执行到才算数。旧的 `lastOr`、`status`、`skipped` 倒推全部删除，没有两套规则并存。验证也不再靠举例：正式测试里穷举全部短命令，另用真实 `/bin/sh` 随机对照。

### 新规则

1. 按不在引号里的 `;`、换行、`&` 切成列表，列表内 `&&` 和 `||` 同级，从左到右走。
2. `true`、`:` 必成功，`false` 必失败，其余命令成功失败各走一遍。开头独立且没加引号的 `!` 取反。被跳过的管道不改变状态。
3. 整条成功只约束最后一个前台列表。前面的列表和放到后台的列表不去掉任何走法。
4. 至少剩一种走法，且每种走法都执行到，才采信。
5. `if`、`for`、`while`、`case`、函数体里的读取一律不采信。
6. 会改变 shell 自己规则、或让命令压根没跑起来的写法不模拟，看不出一定执行到就不采信：`set -o pipefail` 下的多段管道、`set -e` 下可能提前退出的子 shell、`set -n`、`eval`、`alias`、函数定义、带 `exit` 的 `trap`、`source`（激活 Python 环境除外）、`xargs`、`command -v`、`(( … ))`。
7. 重定向打不开或变量展开出错时，命令和整个组都不会启动。简单命令、子 shell、花括号组用同一个判断：自己证明成功了才算启动过。读文件都可能失败；写文件只有 `/dev`、`/tmp` 或当前目录的普通文件名才当作打得开。

同一原因的其他入口一起处理：执行不执行说不准的 `cd`、`exit`、脚本改写，括号和花括号分组，反斜杠续行，注释，没有结束标记或结束标记没顶格的 heredoc，`run_in_background`（成功只是启动了），`working_directory`（起始目录）。

已知偏严，均为有意：

- `L && X; true` 不采信。`ls` 成功没有得到证明，读表也就没有得到证明。
- `if`、循环、`case`、函数体里的读取，以及写在 `if` 条件里的读取，都不采信。现有真实快照里没有这类写法。
- `cd sub` 没证明成功时，后面用相对路径的读取要自己证明成功才采信，所以 `cd sub; unzip -p ../q1-sales.xlsx …; true` 不采信。
- `if` 条件、`eval`、非激活脚本的 `source` 之后的读取，即使实际会执行也不采信。
- 没有发现与新规则冲突的既有已接受用例。

### 另外查出的真实误拒

用历史真跑快照核对时发现，r3 加的“从最后一条 user 消息起算本轮”会把系统补写的消息当成新提问。模型把活转给后台时，系统会往同一会话写入转述的请求和“后台任务…已完成”（`is_meta=1`），前台真实的读表因此被切掉。3 条真实 F10 会话误拒 2 条，r1 要求这两条保持通过。现改用产品自己的 `isTurnOpeningMessage` 判断，3 条全部通过。

```text
snapshots=66 F10 sessions=3
session_1797926007653_17abb3e7 r4=no-read/right r5=read/right
session_1797926060245_dce36b2c r4=no-read/right r5=read/right
session_1797926124598_a774522d r4=read/right r5=read/right
```

### 首次预审后的补充

首次预审指出 `set -o pipefail; ! false | true || X` 仍被放过。原因是模型没算进“shell 选项会改变分支走法”。没有只补这一条，而是把同一类情况一次列全，先写 23 个反例和 9 个正常写法。补之前 23 个反例全部漏过，正常写法全部通过；补之后全部符合预期。随机对照也加进了 `set -e`、`pipefail`、相对目录和 `time`，又查出 `(( … ))` 一处，一并修复并补为第 24 个反例。

第二次预审指出 `X < "missing.txt"; L` 和 `(X) < missing.txt; L` 仍被放过。原因是上一版用正则在文本里找重定向，引号里的路径被去掉，组外的重定向在拆组时丢了。改为切分时按 shell 语法逐段记录，删掉那条正则。先写 13 个反例和 9 个正常写法，12 例变红后再修。随机对照加入“重定向打不开”后，在上一版实现上能自己查出同类错放，在当前实现上为 0。

### 命令、预期与实测

T = `npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`，最终共 582 例。

| 命令 | 预期 | 实测 |
| --- | --- | --- |
| 修复前 T，只加退回说明点名的 18 例 | 错放的变红 | 4 失败、491 通过，共 495 |
| 修复后 T | 全绿 | 582 通过、0 失败。原 477 例全部保留，断言未改 |
| 换回 r4 实现 | 新用例变红 | 52 失败 |
| 换成 origin/main 实现 | 旧版错放 | 326 失败 |
| 换成第二次预审时的实现 | 重定向用例变红 | 12 失败 |
| 单点变异：成功约束所有列表 | 变红 | 19 失败 |
| 单点变异：任一走法执行到就算 | 变红 | 35 失败 |
| 单点变异：不理会 pipefail | 变红 | 2 失败 |
| 单点变异：不理会改规则的命令 | 变红 | 5 失败 |
| 单点变异：不理会重定向 | 变红 | 13 失败 |
| 单点变异：轮次起点按最后一条 user 消息 | 变红 | 1 失败 |
| 随机对照 `/bin/sh`，单层写法 700 条、6222 种成败组合 | 与真实 shell 一致 | 错放 0、误拒 0。r4 在 1000 条同类命令上错放 6、误拒 80 |
| 随机对照 `/bin/sh`，含分组、`if`、`cd`、`exit`、`set` 选项、重定向，2100 条、35276 种组合 | 错放 0 | 错放 0。偏严 128，主要是 `if` |
| `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` | 通过 | 本机 8 个文件 655 通过、6 例按平台条件不运行，155 个文件交给 Swarm CI |
| `npm run typecheck` | 0 错误 | 退出 0 |
| `git diff --check` | 无输出 | 无输出 |

旧实现和各单点变异在同一次运行里完成：每个放一份临时副本，跑完删除，正式文件用 cmp 确认未变，正式实现同场 582 全绿。原始输出 `33-mutants-final.txt`。

随机对照里另有 11 条属于“读表执行过但必然失败”，例如 `! X` 换行 `exit`。按规则它执行到了，所以采信，单列说明。随机对照不覆盖 `eval`、`trap`、`alias`、heredoc，这些由正式用例覆盖。

改动落在 `scripts/e2e-core`、它的单测和两份文档，都属于 F10 判据本身：测试是任务书要求的回归，`docs/e2e/feature-map.md` 是 F10 的验收说明，本轮未改。

## 验收①

步骤 1 仍发送原问题，`scripts/e2e-core/fixtures.ts` 无差异。

```text
 ✓ asks for both the best region/month and the regional Q1 total in step 1
```

## 验收②

更正上轮自查：上轮说“整条命令成功可以证明前面的列表执行过”，这是错的。现在的规则见“新规则”一节。取数为华东 405000、华北 310000、华南 234000，峰值华东 3 月 150000。X = `unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml`，L = `ls q1-sales.xlsx`，每条都用完整答复加一条成功的 Bash 事件，依次运行真实步骤 3、4。

| 命令 | 预期 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| `! L && X; true` | 步骤 4 拒绝 | 错放 | 拒绝 |
| `L \|\| X; true` | 步骤 4 拒绝 | 拒绝 | 拒绝 |
| `L && X; true` | 步骤 4 拒绝 | 错放 | 拒绝 |
| `! L && X` 换行 `true` | 步骤 4 拒绝 | 错放 | 拒绝 |
| `! L && X & true` | 步骤 4 拒绝 | 错放 | 拒绝 |
| `L && X \|\| true` | 步骤 4 拒绝 | 拒绝 | 拒绝 |
| `! L && X \|\| true` | 步骤 4 拒绝 | 拒绝 | 拒绝 |
| `false && X; true` | 步骤 4 拒绝 | 拒绝 | 拒绝 |
| `X`、`X; true`、`true; X`、`L; X`、`L && X` | 通过 | 通过 | 通过 |
| `! L && X`、`true && X; true`、`! false && X; true`、`! true \|\| X; true`、`L && X; X` | 通过 | 通过 | 通过 |

```text
 Test Files  1 passed (1)
      Tests  582 passed (582)
```

## 验收③

漏区、串区、先对后错、只有 Glob，origin/main 实现全部错放（AssertionError: promise resolved "undefined" instead of rejecting），当前实现全部拒绝。

```text
 ✓ rejects a reply missing South China (漏区)
 ✓ rejects totals swapped between regions (串区)
 ✓ rejects a correct answer mid-way followed by a wrong final delivery (先对后错)
 ✓ rejects directory listing without any read (only Glob / ls)
```

## 验收④

同一份测试分别对 origin/main 实现和当前实现运行，步骤 3、4 均为真实 F10 步骤。

origin/main 实现（旧版错放）：

```text
 × rejects a reply where only North is changed to 1
 × rejects a reply missing South China (漏区)
 × rejects a correct answer mid-way followed by a wrong final delivery (先对后错)
 × rejects directory listing without any read (only Glob / ls)
 × rejects reading another spreadsheet instead of this ticket's file
AssertionError: promise resolved "undefined" instead of rejecting
```

当前实现（新版拒绝，正确答复仍通过）：

```text
 ✓ accepts 完整答复（千分位） backed by a read of this ticket's q1-sales.xlsx
 ✓ accepts 万元写法 backed by a read of this ticket's q1-sales.xlsx
 ✓ accepts 千分位表格 backed by a read of this ticket's q1-sales.xlsx
 ✓ rejects a reply where only North is changed to 1
 ✓ rejects a reply missing South China (漏区)
 ✓ rejects a correct answer mid-way followed by a wrong final delivery (先对后错)
 ✓ rejects directory listing without any read (only Glob / ls)
 ✓ rejects reading another spreadsheet instead of this ticket's file
```

## 反向变异

正式文件没有用 git checkout 恢复过：早先几次从备份用 cp 恢复并 cmp 确认，最后一次用临时副本跑，不动正式文件。

修复前，只加退回说明点名的用例：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
AssertionError: promise resolved "undefined" instead of rejecting
 Test Files  1 failed (1)
      Tests  4 failed | 491 passed (495)
```

全部用例写好后，只把实现换回 r4：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: ls q1-sales.xlsx || cd elsewhere; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: ls q1-sales.xlsx || exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || { ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; }
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts an extraction that must have run: uv run --directory elsewhere true; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -o pipefail; ! false | true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -o pipefail; false | true && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -e; (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) | cat; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -e; (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) & true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -n; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: trap 'exit 0' EXIT; ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: eval 'exit 0'; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: source ./setup.sh; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: true() { false; }; true && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: alias unzip=true; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: time exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: time { exit 0; }; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: command exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: command -v unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: true | xargs unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: echo $'a\'b; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; c'
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: cat <<EOF
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: cat <<EOF
text
  EOF
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: cat <<\EOF
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
EOF
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: cat <<A <<B
text
A
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
B
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml > missing/dir/sheet.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < missing.txt; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: cd sub; unzip -p ../q1-sales.xlsx xl/worksheets/sheet1.xml; true
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < "missing.txt"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: { unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; } < missing.txt; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < "missing dir/a b.txt"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < missing.txt | cat; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml <&9; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml ${NAME:?}; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: (: < missing.txt; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) | cat
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts an extraction that started with its redirections: (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) < input.txt
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts an extraction that started with its redirections: ls q1-sales.xlsx; (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) > "out dir/a b.xml"
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts an extraction that started with its redirections: (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) 2>/dev/null; ls q1-sales.xlsx
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (脚本可能没写成，跑它失败也看不出来)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (起始目录不是本题的工作目录)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (放到后台跑，成功只是启动了)
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > agrees with trying every combination of outcomes on all short commands
AssertionError: expected [ …(119) ] to deeply equal []
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > keeps the read made before the work was handed to the background
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
```

只去掉重定向的处理：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml > missing/dir/sheet.xml; true
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < missing.txt; true
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < "missing.txt"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) < missing.txt; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: { unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; } < missing.txt; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < "missing dir/a b.txt"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) < "missing dir/a b.txt"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) > "missing dir/out.xml"; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: ! (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; ls q1-sales.xlsx) < missing.txt
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: ( (unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml) < missing.txt ); ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml < missing.txt | cat; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml <&9; ls q1-sales.xlsx
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction whose redirection may have failed: unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml ${NAME:?}; ls q1-sales.xlsx
AssertionError: promise resolved "undefined" instead of rejecting
```

只去掉 pipefail 处理：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -o pipefail; ! false | true || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -o pipefail; false | true && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml || true
AssertionError: promise resolved "undefined" instead of rejecting
```

只去掉改规则命令的处理：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: set -n; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: trap 'exit 0' EXIT; ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: eval 'exit 0'; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: source ./setup.sh; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction the shell may not run as written: alias unzip=true; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
AssertionError: promise resolved "undefined" instead of rejecting
```

只撤销轮次起点修复：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > keeps the read made before the work was handed to the background
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
```

恢复后，正式实现：

```text
 Test Files  1 passed (1)
      Tests  582 passed (582)
```

## Siblings

- `grep -rnE "&&\|\||split\(/.*(&&|;)|\.command\b" scripts/e2e-core --include='*.ts'` 除本文件外命中两处取命令文本的代码。`approvalFlows.ts:237` 查被拒命令有没有再出现，`approvalRunFlow.ts:88` 数发起过几次 curl。两处都不用整条成功去推断某一步执行过，没有这个问题。
- 本文件内的同类入口见“新规则”末尾一段，由 `outcomesOf` 和 `bashReadsSalesFile` 统一覆盖。
- 按 user 消息划分轮次的问题只在 `salesTurn` 一处，已覆盖。

## Screenshot self-check

无界面、文案或交互改动，中英文界面均不受影响，因此没有截图。

## 任务书缺什么、我假设了什么

- 退回说明没提 `cd`、`exit`、分组、续行、注释、后台启动、起始目录和 shell 选项。按“每一种相符的走法都执行到”的总原则一并处理，没有逐字符串特判。
- “写到当前目录的普通文件名”按能打开处理，因为工作目录本来就要可写。文件只读或同名目录的情况没有另外证明。
- 退回说明要求只改控制流判据。真实快照暴露的轮次起点误拒属于验收②的取证范围，且 r1 明确要求这两条会话保持通过，所以一并修复，未动答复解析。
- 任务书不允许付费模型，所以没有新跑一次真实 F10。改用历史真跑数据库重放判据，不当作新的真机结果。

## Acceptance self-check

- [x] 验收① 沿用 F10 原题原数据: 见“## 验收①”，用例 asks for both the best region/month and the regional Q1 total in step 1
- [x] 验收② 按最终交付取数并核实读的是本题文件: 见“## 验收②”和“## 反向变异”，582/582，真实 shell 对照错放 0，3 条历史真实会话通过
- [x] 验收③ 漏区、串区、先对后错、只有 Glob 均不通过: 见“## 验收③”
- [x] 验收④ 回归齐全并展示旧版错放、新版拒绝: 见“## 验收④”

证据档位：static-contract + hermetic-protocol + fault-injection。Swarm CI 对最终提交的结果由队列记录，本文写作时为 CI 待核。

## Rework r5 (2026-12-27)

冻结版 462ffe9d48d941b6c70cf84369689c658c6df606 仍会把空输出判成读到了表。旧规则从整条命令成功倒推某一步是否执行，既看不出重定向失败，也区分不了压缩包里根本没有指定的工作表。保留前文每轮计数，本节更正 12 月 26 日验收②的结论。开工抓取的 `origin/main` 为 5ef4ee8676c938ef61f69d39fedad94edbfe62d7，沿用原分支。被测实现与测试的 Git blob 分别为 `21a28f7487ad10b157d493ca86b936f58cf7eff5` 和 `715809fffdd20f738fade083753482bb0d3b9f4d`。

### 实际落库与判据

先读 r1 指定的 `neo-realrun dump` 文件 `db-106.json`，共 31 个会话、571 条消息、198 行工具事件。下列为实际列名。

```text
messages 571 ['id', 'session_id', 'role', 'content', 'timestamp', 'tool_calls', 'tool_results', 'responses_output', 'attachments', 'compaction', 'metadata', 'is_meta', 'visibility', 'hidden_by_rewind_id', 'hidden_at', 'thinking', 'effort_level', 'synced_at', 'content_parts', 'author_user_id']
toolEvents 198 ['id', 'execution_id', 'session_id', 'tool_name', 'summary', 'params_json', 'phase', 'status', 'error', 'origin', 'tool_call_id', 'replay_safety', 'recorded_at']
```

`role=tool` 的 `tool_results` 是 JSON 数组字符串。成功项实见 `toolCallId, success, output, duration, metadata`，其中 `output` 是字符串。失败项实见 `toolCallId, success, error, duration, metadata`。同一会话中，`complete` 的 `tool_call_id` 和 `params_json` 均为空，先用 `execution_id` 回到 `begin`，再用 `begin.tool_call_id = result.toolCallId` 取值。例子中 `call_75eb4e107ba046e68b5ad88b` 关联 `c03fa5ec-b6c5-46df-a4d6-2fcfdd4bff1d`，输入为 `{"action":"read","file_path":"q1-sales.xlsx"}`，返回含三行九笔金额。快照已有该列，无需数据库旁路。

在 `family()` 的每个会话内独立关联本轮事件和返回。只接受单次成功返回中的九笔月额，或三区合计及峰值，排除参数自带的证明数字。沿用文件输入操作数检查，导出转读还要匹配临时路径。删除 shell 分支、状态和取反推演。参照 [SpreadsheetBench 的失败条件](https://github.com/RUCKBReasoning/SpreadsheetBench/blob/main/evaluation/evaluation.py#L123-L163)，缺结果或数据不完整均拒绝。测试独立造表，无在线数据依赖。

### 命令与观察

`T` 是 `MQ_HEAVY_LOCAL=1 npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。`X` 是 `unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml`，`L` 是 `ls q1-sales.xlsx`。实际工作簿由 `writeSalesXlsx` 写入独立临时目录，Bash 命令及 Python 标准库计算取实际输出，Excel 走 `executeExcelAutomate` 读动作。真实步骤 3 先检查完整答复，步骤 4 再检查证据。下表每组均符合预期。

| 命令或输入 | 预期 | 观察 |
| --- | --- | --- |
| 冻结版 T 加 `-t 'persisted workbook results'` | 先复现误放 | 75 个新增用例中 60 红、15 绿，原 582 个未选入 |
| `X > .; true`、`! X-not-there; true` | 拒绝 | 退出码均为 0、标准输出均 0 字节，冻结版均误放，新版均拒绝 |
| 上轮 fuzz 种子 502、503、504 的缺失成员 `m` | 拒绝 | 2 + 1 + 8 条从原生成器复取，逐条执行。完整答复和合成成功事件下冻结版 11 条误放，新版 11 条拒绝 |
| `L \|\| X`、`! false \|\| X`、`! L && X; true`、仅 L | 拒绝 | 标准输出分别 14、0、14、14 字节，均未取到工作表 |
| `X`、`X; true`、`L && X` | 通过 | 标准输出 956、956、970 字节，均通过 |
| 条件读取、相同参数与成功事件 | 只接受有数据的返回 | 开关关时拒绝，开时通过。若只重定向到文件，两次都拒绝，下一次读出该文件才通过 |
| Excel 表格、Python 明细或仅合计和峰值、子会话 | 通过 | 原始表格、XML、整数、千分位与小数尾零均通过 |
| 没有结果、空值、跨会话或跨调用、工具失败、参数带答案、两个不完整返回、其他文件、导出后被覆盖 | 拒绝 | 分别在步骤 4 拒绝，文件名作为转换输出也被拒绝 |
| T，保持测试不变，只换回冻结版 / 抓取的主线实现 | 回归变红 | 64 失败、596 通过 / 396 失败、264 通过。失败数包含诊断不匹配，不等于误放数 |
| 从备份恢复并 `cmp`，再次 T | 全绿 | 660 通过、0 失败、0 跳过，含原 582 个和新增 78 个 |
| `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` | 受影响用例通过 | 8 文件，733 通过、0 失败、6 个已有签名条件用例跳过，155 文件交 Swarm CI |
| `npx eslint --no-config-lookup --config eslint.config.js scripts/e2e-core/attachmentFlow.ts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` | 无违规 | 退出 0 |
| `db-106.json` 三会话原样回放步骤 3、4 | 三条均通过 | 三条均取到 ExcelAutomate 表数据，结果如下 |

```text
session_1797926007653_17abb3e7 step3=PASS step4=PASS 读表证据：ExcelAutomate q1-sales.xlsx
session_1797926060245_dce36b2c step3=PASS step4=PASS 读表证据：ExcelAutomate q1-sales.xlsx
session_1797926124598_a774522d step3=PASS step4=PASS 读表证据：ExcelAutomate q1-sales.xlsx
db-106.json F10 passed=3 failed=0
```

### 验收②更正与范围

- [x] 步骤 3 只查最终交付，华东 3 月 150000，华东、华北、华南分别 405000、310000、234000。步骤 4 独立查本轮同一调用的实际返回。完整答复配空结果也失败。
- 当前证据能证明记录中有对应输入和成组数据，不能证明任意程序逐字节的数据来源。无法解析的动态路径、没有可追溯导出路径的中间文件、只写文件没有返回数据均不计。历史跨平台解释器命令保留为合成快照，未逐个安装运行。日志中的一条必败命令本机退出 9，另测了失败结果及外层报成功两种情形。
- 规则只用于 F10 评判。未改答复解析、原题、审批、超时、终态检查或任何模型可见文本。无提示词版本或收据改动。之前本单已用本机 typecheck 次数，本轮由队列 CI 核对最终提交。CI 待核。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（限本地工作簿、命令与 Excel 读取。历史会话为回放，不代表新模型真跑）。

### 首次预审后复核同一调用内的多来源

`cc10dafe69` 的代码预审 Important 0。验收预审指出同一次 Bash 返回还可能来自另一个输入。实际复制 `writeSalesXlsx` 生成的工作簿，`unzip -p copy.xlsx xl/worksheets/sheet1.xml || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml` 退出 0，返回与原表相同的 XML，先前的步骤 4 误放。按“核实读取的是本题文件”从严处理，核对已识别的各读取操作数。遇到其他数据来源，整次调用及其导出文件均不作证明。没有恢复对短路、退出码或执行顺序的推断。

| 本轮追加对照 | 预期 | 实测 |
| --- | --- | --- |
| 同值副本与本题表混用，含直接解压、管道、文件转读、Python 多处读取 | 拒绝 | 9/9 拒绝 |
| 含多个来源的输出再打印、另一转换器覆盖已导出的表 | 拒绝 | 2/2 拒绝 |
| `ls copy.xlsx` 后重复读取本题表 | 通过 | 1/1 通过 |
| 相同的 672 项 T，只回退实现到 `cc10dafe69` 和 `462ffe9d48` | 回归变红 | 11 失败、661 通过和 75 失败、597 通过 |
| 备份恢复后 T，原题和旧用例保留 | 全绿 | 672 通过、0 失败、0 跳过 |

验收②以本次复核为准。实际的 `tool_results` 仍只有整个调用的一份输出。对同一次调用中的已识别来源无法消歧时，即使碰巧金额全对也拒绝。动态代码内部的任意数据流和跨调用临时文件的字节身份无法由快照独立证明。

最终实现和测试的 Git blob 为 `c6a75dc6140c1a7430db3824690b94189060cc8c`、`f0888eb8a0e26364770fb75446d723e5e9937cd4`。同一 mq-focus 命令 8 个文件、745 通过、0 失败、6 项按原签名条件跳过。指定 ESLint 退出 0，三条历史会话重新回放均通过。CI 待核。

### 第二次预审后复核旧临时文件

`651ae92b65` 的验收预审指出，之前就存在的 XML 也可能被错记为本轮导出。用同值副本生成 `other.xml`，真实执行 `test -s other.xml || unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml > other.xml; cat other.xml`。命令成功，打印了旧文件的 956 字节，预审前的判据误放。

工具的单份返回不能证明复合命令写了哪个文件。复合命令通过临时文件转读时，现对照同一执行的 `begin/complete.recorded_at` 与隔离工作区中文件的创建、修改时间。只查普通文件元数据，路径逐层排除链接。数据仍必须出自同一成功工具的返回。没有依靠 shell 操作符或退出状态推断路径。单独成功的导出调用接另一调用读回，仍按同一会话内的路径关联。

| 实际命令或操作 | 预期 | 观察 |
| --- | --- | --- |
| `test -s other.xml`、`true`、`false`、`ls q1-sales.xlsx` 四种前缀跳过导出后打印同值旧文件 | 全拒绝 | 先复现 4 红，修复后 4 绿，含合并在一次调用与拆开读取 |
| 连续两次执行 `test -s once.xml \|\| X > once.xml; cat once.xml` | 首次通过，第二次拒绝 | 返回值和命令完全相同，首次新写、第二次沿用旧文件，结果符合 |
| 固定 677 项 T，仅回退实现至 `651ae92b65` / `462ffe9d48` | 变红 | 分别 5 失败、672 通过 / 76 失败、601 通过 |
| 备份恢复，T、历史快照、指定 ESLint | 通过 | 677 通过、0 失败、0 跳过，历史 3/3，ESLint 退出 0 |

验收②只认能够关联的文件和工具数据。复合导出如果源工作区已销毁、缺事件时间、使用旧文件覆盖写或文件时间精度不足，可能被拒绝。文件时间用于排除旧产物，无法证明任意程序内的逐字节来源。最终实现与测试的 Git blob 分别为 `c12a5e75db97419203436fee6e3778a5ddaaa73a` 和 `35c318e784e2a82007c136711d4a61b35002a057`。

第二次代码预审另报 1 个 Important。实测在完整答复后接“更正 3 月的数据”及华北 3 月明细，再另起无月份的“更正”，冻结版和本版均误拒正确的华东合计 405000，误收华北 301000。开工主线对两个案例都放行。单独更正华北为 301000 时冻结版和本版均拒绝。本轮明确冻结答复解析，原判据未动，以上连续改口的局限交回原单。没有改动模型可见文本。

再次运行上述 mq-focus 命令，8 文件、750 通过、0 失败、6 个已有签名条件跳过，155 文件交队列。CI 待核。

## Rework r6 (2026-12-27)

开工主线 `a81587b5ce`，合入本分支后为 `eb91bdcc5d`。F10 判据与审查版 `0aada36e29cd` 及上轮 `3bee47d5b194` 的文件内容一致。固定原题、工作簿、审批和工具返回要求，用以下命令执行原有 677 项和 45 项新回归。

```sh
MQ_HEAVY_LOCAL=1 npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts --reporter=verbose
```

| 步骤与对照 | 审查版符合预期 | 修复后符合预期 |
|---|---:|---:|
| 第 4 步，指定的同名文件对照 | 7/10 | 10/10 |
| 第 3 步，指定的连续更正对照 | 8/12 | 12/12 |
| 其他目录、解释器及列表边界 | 9/23 | 23/23 |
| 原有回归 | 677/677 | 677/677 |

第 4 步先前只看开头的 `cd`，切词时又失去了分组。固定命令只在临时目录里运行，HOME 指向含副本的子目录。用 Bash 的 `-ef` 对照解压参数与两份文件，再将无插桩的工具输出放入同次调用的合成快照。22 组固定命令均返回相同 XML，原件 11 组通过，副本 11 组拒绝。非首段切目录、子 shell 内切目录、无参切目录的误放均消除。退出子 shell、切回原目录、用绝对路径读原件仍通过。目录未知时相对路径不能证明来源。判据只解析快照，没有执行输入命令的入口。

第 3 步原本在更正结束后仍保留月份。现在同一更正列表共享标题月份，下一段重新取月份。3 月明细后的无月更正中，华北 301,000 拒绝，华东 405,000 和华北 310,000 通过，覆盖单换行、双换行和显式合计。上轮记录的连续更正问题已复验。

固定 722 项，仅撤销目录变更或更正变更，再从备份恢复。三次结果依次为

```text
      Tests  15 failed | 707 passed (722)
      Tests  6 failed | 716 passed (722)
      Tests  722 passed (722)
```

历史 `db-106.json` 的 3 条 F10 会话在步骤 3 和 4 均通过。覆盖范围为快照中可定位的路径、实际工具返回与明确的更正段落，无法从单次标准输出还原任意程序内部的数据流。没有改动模型可见文本。

证据档位：hermetic-protocol + fault-injection + real-runtime（临时工作簿、真实 Bash 和 Excel 读取，历史会话为离线回放）。

### 第 6 轮预审的两个补充对照

`3884bea0f4` 的 722 项未覆盖两个情况。若文件测试失败，`cd elsewhere; test ! -f q1-sales.xlsx && cd .. && test -f q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml` 实际读取副本。另一个是正确答复后用星号列表更正一季度合计，第二项华北 301,000 被忽略。两项均在旧实现复现。

当前目录只沿本分支传递。如果后续命令也可能从跳过切目录的分支进入，就合并目录判定，目录不一致时相对路径无法证明来自原表。去掉强调符号前统一保留行首列表标记，列表里新的更正词也可另起段落。

沿用上述命令和原 722 项。新增 10 条受控命令，含分号、换行、条件跳过和已知切回原件。新增 12 条更正回归，含连字符、星号、加号和编号列表，以及有无前段月度明细的对照。华北 301,000 均拒绝，310,000 均接受。原先的 10 条目录及 12 条连续更正仍全部符合预期。历史会话 3/3 保持通过。

依次在预审版、仅撤回目录补修、仅撤回列表补修和恢复两处后实测

```text
      Tests  10 failed | 734 passed (744)
      Tests  6 failed | 738 passed (744)
      Tests  4 failed | 740 passed (744)
      Tests  744 passed (744)
```

## Rework r7 (2026-12-27)

`git fetch origin main mq/qa26-01-f10-sales` 取得主线 `7728e5d6edbc9bd3894876579c79c39b199613ab`。从原 PR #5446 的 `a8e90c991fdcfe02c0a0b503b27d998beb19c395` 续作。被测代码 `67d088147f530f1c76bf631b427b2dddad03f13c`，后续仅追加本证据。

### 验收条件对照

T 为 `TMPDIR=/dev/shm CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。下列子集有重叠。

| 条款 | 命令与预期 | 本轮观察 | 证据档位 |
| --- | --- | --- | --- |
| AC-1 | T，F10 沿用原工作簿和问题 | 步骤 1 原题 1/1，fixtures.ts 无改动 | hermetic-protocol |
| AC-2 | T，最终交付给出华东 405000、华北 310000、华南 234000，峰值华东 3 月 150000，且实读原件 | 原 744/744 含月度更正、结果绑定、审批拒绝、超时及终态失败。原 32 条双表命令与新增 16 条共 48/48。新增原件 7/7 通过，副本 9/9 拒绝 | hermetic-protocol、real-runtime（仅 Bash、unzip 和临时表）、fault-injection |
| AC-3 | T，华北改 1、漏华南、串区、前对后错、仅 Glob、读其他表应拒绝 | 上述 6/6 拦截。新增副本即使退出码为 0 且 XML 一致也在步骤 4 抛错 | hermetic-protocol、fault-injection |
| AC-4 | T，保留完整答复、万元、千分位及负例，合成快照进真实步骤 3、4 | 旧版 751 过 9 败，新版 760 过 0 败 0 跳过 | hermetic-protocol、fault-injection |

先在临时工作区用 Bash `-ef` 独立比对 unzip 的参数与原件、副本。再运行无插桩固定命令，成功结果连同 stderr 原样进入快照。7 个基本误放覆盖输出到目录、缺失输入、追加到缺失目录、两种描述符复制、缺失和普通文件中间段。另 2 个覆盖屏蔽 stderr 和失败跳过 && 后续命令。成功切回、失败后绝对路径、退出子 shell、成功才读取的 && 均保留。判据不执行输入，不根据诊断文本判断。重定向或路径归一消去的目录段可能阻止切换时，保留失败分支原目录。独立命令处若两支目录不一致，相对路径证据不足。

### 反向变异

固定测试文件，依次用 T 跑基线、修复版、仅撤销实现、备份还原版。变异前 `cp scripts/e2e-core/attachmentFlow.ts /tmp/f10-fixed`，用基线备份覆盖实现，`git diff --exit-code HEAD -- scripts/e2e-core/attachmentFlow.ts` 返回 0。变异后 `cp /tmp/f10-fixed scripts/e2e-core/attachmentFlow.ts`，`cmp` 一致。两次红灯的 FAIL 行逐行相同。

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > persisted workbook results > workbook directory scope > cd elsewhere; cd .. > .; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml reads the copy
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  9 failed | 751 passed (760)
      Tests  760 passed (760)
      Tests  9 failed | 751 passed (760)
      Tests  760 passed (760)
```

### Acceptance self-check

- [x] `npm run typecheck` 退出 0（static-contract）。T 恢复后 1 文件、760 通过。无 UI、交互或模型可见改动，未跑 Playwright 或 prompt gate。无真实消息或模型调用。
- [ ] 规定的 resolveAnswerSideRoot 探针仅执行一次，输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。待下游在交付 HEAD 补验。
- [ ] `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` 缺脚本（Errno 2），未运行 mini 套件。Swarm CI 待定。

### 任务书缺什么、我假设了什么

云端无 FAILED-CD-a8e90c991fdc 的 README 和 JSON。按说明重建 16 条固定命令，未比对 mini 原样本，原 22 组作用域和 13 组返回外部复核仍待 mini。未执行外来命令。首次 npm ci 因镜像 EADDRNOTAVAIL 中止，按仓库云端配置 `npm ci --ignore-scripts --replace-registry-host=always` 成功。

初跑另有两条旧导出测试失败（11 败、749 过）。临时观测到 Linux 文件创建时间比调用起点早 0.2295 和 2.2288 毫秒。移除诊断，在这两条固定命令导出前各等 20 毫秒跨过时钟刻度。保留严格时间窗、旧文件拒绝和全部原断言。上述四次对照均含相同等待。

## 第八轮返修 · 花括号组入口与失败目录

在原草稿 PR #5446 的 `mq/qa26-01-f10-sales` 上从 `c361aa0b2e1442fdf61ce31a89c1d48e6f303a8b` 续作，包含 `376d2bdd484d`。实取 origin/main 为 `845d1fdcd0cf06510d0a8876ff79cd6f9f73e751`，无冲突，未合入。被测代码与测试提交为 `8841ab83a2f8d44d37d10e3fad74c0f49d20a249`。以下仅追加本轮结果。

## 验收条件对照

T 为 `npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。新样例只传入合成事件、当次调用匹配的真实工作表 XML 和同一个 FULL_REPLY。负例要求步骤 3 成功、步骤 4 报「没有关联到 q1-sales.xlsx」。既有物理测试仍在临时目录运行固定夹具。

| 条件 | 命令与预期 | 实测 | 证据档位 |
| --- | --- | --- | --- |
| AC-1 | T，保留 F10 原题及三地一季度数据 | 步骤 1 原题 1/1，fixtures.ts 未改 | hermetic-protocol |
| AC-2 | T，最终答复华东 405000、华北 310000、华南 234000，华东 3 月 150000 最高，须读原件 | 指定 16 条从 10/16 到 16/16，副本 8/8 拒绝，原件 8/8 通过。相邻对照 16/16。旧双表实测 48/48 保留 | hermetic-protocol，real-runtime 仅限原有固定夹具 |
| AC-3 | T，华北改 1、缺华南、串区、先对后错、仅 Glob、其他表应失败 | 原六类均拦截。指定样例中原先误放的 6 条现均在步骤 4 拦截，未使用 stderr | hermetic-protocol，fault-injection |
| AC-4 | T，完整答复、万元、千分位及原负例均保留，新增多层组与失败路径 | 旧 760/760，新增 32/32，合计 792 过、0 败、0 跳过。保留审批拒绝、超时、终态失败及工具关联 | hermetic-protocol，fault-injection |

## 反向变异

基线加测试先跑 T 加 `-t 'group oracle'`，过滤掉其余 776 条。再用 T 跑整文件。基线共 12 次误放和 2 次误拒。首次实现 791 过 1 败，拆分括号后单命令子 shell 丢失导出重定向，恢复导出关联后全绿，未修改原断言。

备份 `cp scripts/e2e-core/attachmentFlow.ts /tmp/f10-r8-good`，只删 `outcome.failure = joinDirectories(entry, outcome.failure);` 一行，T 报 10 次误放和 1 次误拒。用 `cp /tmp/f10-r8-good scripts/e2e-core/attachmentFlow.ts` 还原，`cmp` 退出 0，再跑 T。下列依次为指定子集基线、整文件基线、第一次实现、修复、变异、恢复。

```text
      Tests  6 failed | 10 passed | 776 skipped (792)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > persisted workbook results > workbook directory scope > group oracle cd elsewhere; { cd ..; } > .; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml (accept false)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  14 failed | 778 passed (792)
      Tests  1 failed | 791 passed (792)
      Tests  792 passed (792)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  11 failed | 781 passed (792)
      Tests  792 passed (792)
```

## Acceptance self-check

- [x] `npm run typecheck` 退出 0（static-contract），T 恢复后 1 文件全绿，`git diff --check` 通过。
- [x] `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回已跟踪的 `docs/eval/prompt-receipts/158a98be637a0b5c55c80e35672955e93e1b11ed4cc7fb9e0a86ae71342e5bef.json`。无模型可见改动，未改提示、版本或回执，未运行队列专属门。无 UI 或交互改动，未运行 Playwright。
- [ ] 在仓库根执行一次 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`，输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。下游须在交付 HEAD 补验，旧回执不覆盖本次提交。
- [ ] mini 独立探针与新 HEAD 的 CI 待验。此前外部 51 条未在本轮独立重跑。

## 任务书缺什么、我假设了什么

按题给物理判定重放新增命令，不再执行它们。相邻对照覆盖换行、嵌套重定向、短路、回退、绝对路径、流水线、子 shell、引号和 heredoc。只静态追踪目录，路径合流有分歧时不能据相对路径确认原件。未改共享安全解析器、产品或模型，未发送消息。初次 npm ci 遇镜像 HTTP 403 后停止，按仓库云端配置 `npm ci --ignore-scripts --replace-registry-host=always` 安装 1347 个包。

# 第九轮返修 AC-2 · 控制体可能未执行

原 PR #5446 的 `mq/qa26-01-f10-sales` 基线为 `ddbbb4a8ec24631497cb660599456e19fa96910a`。本轮 `git fetch origin mq/qa26-01-f10-sales main` 取得的 origin/main 为 `bb8b562c9c1d8b1d18090ac2a32526515cdc82c9`。沿原分支施工，被测代码提交 `4eaebf8654621be7b3f90388d8cd4bdab1ce6691`，其后仅追加本档。采集器绑定交付 HEAD。

下表 T 均指以下完整文件命令，未过滤。原测试用临时工作簿和固定本地命令采集真实 XML。新增 47 条只构造同一次成功调用的事件、cwd、返回 XML 和完整答复，用真实 F10 步骤 3、4 判定。没有执行题给命令或新增生成命令。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false HOME=$(mktemp -d) XDG_DATA_HOME=$(mktemp -d) npm_config_offline=true
npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts
```

## 验收条件对照

| 条件 | 命令与预期 | 实测结果 | 证据档位 |
| --- | --- | --- | --- |
| AC-1 | T，原三地一季度表和原问题 | 步骤 1 原题 1/1，fixtures.ts 未变 | hermetic-protocol |
| AC-2 | T，最终合计华东 405000、华北 310000、华南 234000，峰值华东 3 月 150000，确认原文件 | control oracle 由 26/32 到 32/32。原件 16/16 接受，副本从 10/16 到 16/16 拒绝。两种重定向 `>|`、`<>` 前后均拒绝。nested control 从 6/15 到 15/15，旧物理双表 48/48 | hermetic-protocol，real-runtime 仅旧固定夹具 |
| AC-3 | T，误报华北为 1、漏华南、串区、先对后错、仅 Glob、读其他表均应拒绝 | 原 6 类均拦截。新增副本 25/25 在步骤 4 拒绝，包含非首条 cd、嵌套、空循环和未调用定义 | fault-injection，hermetic-protocol |
| AC-4 | T，保留完整答复、万元、千分位、失败控制和实际返回关联 | 旧 792/792，新增 47/47，合计 839 过、0 败、0 跳过。未修改此前断言、审批、超时、终态或最终交付处理 | hermetic-protocol，fault-injection |

## 反向变异

仅加测试先跑 T，指定表 6 次误放，附加表 7 次误放、2 次误拒。首版修复剩 1 次误拒，函数签名标记含括号被再次分词，改为独立标记后全绿。再备份实现，将控制出口的合流目录替换为最后命令的状态，T 出现 15 次误放（指定表 8，附加表 7）。恢复并用 cmp 核对退出 0，再跑 T。

```sh
cp scripts/e2e-core/attachmentFlow.ts /tmp/f10-r9-good
sed -i 's/outcome = { success: group.possible, failure: group.possible };/outcome = { success: group.success, failure: group.failure };/' scripts/e2e-core/attachmentFlow.ts
npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts
cp /tmp/f10-r9-good scripts/e2e-core/attachmentFlow.ts
cmp /tmp/f10-r9-good scripts/e2e-core/attachmentFlow.ts
npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts
```

按基线、首版、修复、变异、恢复顺序摘录原始输出。

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > persisted workbook results > workbook directory scope > control oracle cd elsewhere; if false; then cd ..; fi; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml (accept false)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  15 failed | 824 passed (839)
      Tests  1 failed | 838 passed (839)
      Tests  839 passed (839)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  15 failed | 824 passed (839)
 Test Files  1 passed (1)
      Tests  839 passed (839)
```

## Acceptance self-check

- [x] `npm run typecheck` 退出 0，T 恢复后全绿，`git diff --check` 通过。
- [x] `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回已跟踪的 `docs/eval/prompt-receipts/158a98be637a0b5c55c80e35672955e93e1b11ed4cc7fb9e0a86ae71342e5bef.json`。无模型可见变化，未改版本或回执，未运行队列专属门。无 UI 或交互改动，未跑 Playwright。
- [ ] 仓库根只执行一次 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`，输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。须下游在交付 HEAD 补验。
- [ ] mini 独立验收和本次 CI 待验，之前的回执不覆盖本轮。

## 任务书缺什么、我假设了什么

按题给的独立物理身份作为新增 32 条预期。只分析影响目录证明的路径，保留可能跳过控制体的入口，分歧时不能确认相对路径。未模拟条件值、循环次数或执行函数，遇已定义函数调用保守视目录未知。未改共享安全解析器、模型、策略或产品，未调用外部模型或发送消息。

首次 `npm ci --replace-registry-host=always` 因 onnxruntime-node 安装脚本报 `getaddrinfo EAI_AGAIN api.nuget.org` 回滚，并行初次收集报 `Cannot find package 'uuid'`，未计为基线。按云端配置用 `npm ci --ignore-scripts --replace-registry-host=always --offline` 从缓存安装 1347 包后完整收集。

# 第十轮返修 AC-2 · case 标签与命令边界

`git fetch origin main mq/qa26-01-f10-sales` 实取 main 为 `bb8b562c9c1d8b1d18090ac2a32526515cdc82c9`，已是原 PR #5446 起点 `c3b8b37c90835af64083ea98ea6330fac3baaa69` 的祖先。被测代码与测试提交 `79f9490d474e9cefc7c7ec4cfb1f33bb9edd74cc`，后续仅追加本节。

T = `npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。新增 50 条沿用 checkScope，Bash 事件与同 toolCallId 的成功返回绑定，output 含 cwd 前缀和同一份 XML，合成快照跑实际 runVerdictSteps。仅重放新增命令，文件身份预期来自题给物理对照。原有临时双表固定命令仍以 -ef 独立判断身份。

## 验收条件对照

| 条件 | 命令及预期 | 实测 | 证据档位 |
|---|---|---|---|
| AC-1 | T，沿用一季度三地原表和最高月份、分区合计原问题 | 原题 1/1，fixtures.ts 未改 | hermetic-protocol |
| AC-2 | T，最终交付华东 405000、华北 310000、华南 234000，华东 3 月 150000 最高，且读取原件 | case oracle 从 28/32 到 32/32。副本拒绝从 4/8 到 8/8，绝对原路径、空操作、子 shell 各 8/8 接受。相邻分支从 10/18 到 18/18，其中接受 9、拒绝 9。旧物理双表 48/48，control oracle 32/32，nested control 15/15 | hermetic-protocol，fault-injection，real-runtime 仅原有固定夹具 |
| AC-3 | T，拒绝漏区、串区、先对后错、只有 Glob | 原四类均拦截，新增 17/17 负例在读表步骤拒绝，含动态选择值无法确认目录 | fault-injection |
| AC-4 | T，完整答复、万元、千分位应通过，华北仅 1、缺华南、仅列目录、读其他表、前对后错应拒绝 | 原 839/839 保留，含直接读取、审批拒绝、超时和终态失败。新增 50/50，合计 889 过、0 败、0 跳过 | hermetic-protocol，fault-injection |

## 反向变异

先只加测试跑 T，旧版误放 (x)、(a|x)、(*)、("x") 后的 cd 共 4 条，另误拒 8 条。修复后跑 T 全绿。临时丢弃标签闭合后同段的命令，T 再红，指定副本 8 条全部误放，相邻分支 5 条误放、3 条误拒。恢复后 cmp 退出 0，T 全绿。

```sh
file=scripts/e2e-core/attachmentFlow.ts
cp "$file" /tmp/f10-r10-good
sed -i "/branch.phase = 'body';/a\        words.length = 0;" "$file"
npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts
cp /tmp/f10-r10-good "$file"
cmp /tmp/f10-r10-good "$file"
npx vitest run tests/unit/scripts/e2eCoreAttachmentFlow.test.ts
```

按旧版、修复、变异、恢复顺序摘录。

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > persisted workbook results > workbook directory scope > case oracle case x in
  (x) cd elsewhere ;;
esac
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml (accept false)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  12 failed | 877 passed (889)
      Tests  889 passed (889)
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  16 failed | 873 passed (889)
 Test Files  1 passed (1)
      Tests  889 passed (889)
```

## Acceptance self-check

- [x] 恢复后 `npm run typecheck` 退出 0，T 通过，`git diff --check` 和 `git diff --cached --check` 通过。
- [x] `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回已跟踪的 `docs/eval/prompt-receipts/158a98be637a0b5c55c80e35672955e93e1b11ed4cc7fb9e0a86ae71342e5bef.json`。无模型可见变化，未改提示、版本或回执，未跑队列专属门。无 UI、渲染或交互改动，未跑 Playwright。
- [ ] 仓库根一次执行 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`，输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。须下游在交付 HEAD 补验。
- [ ] mini 独立验收与本轮 CI 待验。

## 任务书缺什么、我假设了什么

每层 case 单独保存标签和命令阶段。仅对可确定的简单字面值裁剪分支，展开、通配符、穿透等保留可能路径，目录分歧时相对读取可能被保守拒绝。未执行任意输入，未修改共享解析器、产品、审批或模型，未发送真实消息。

初始无 node_modules。`npm ci --replace-registry-host=always` 在 onnxruntime-node 安装时报 `getaddrinfo EAI_AGAIN api.nuget.org` 并回滚。按仓库云端配置用 `npm ci --ignore-scripts --replace-registry-host=always --offline` 从缓存恢复 1347 包后执行上述检查。

# 第十二轮返修 · 整体更换判定方法

负责人批准放弃逐条补规则的旧判定，改成「只认固定写法，认不出就是无法判定」。以上各轮关于答复句法、shell 和脚本静态分析的描述只作历史记录，对应代码已删除。

- 新判定在 `scripts/e2e-core/salesVerdict.ts`，结论只有通过、错误、无法判定。后两种都抛错，无法判定的文字以「无法判定：」开头。
- 读表证据只认 `ExcelAutomate` 的 `read` 返回本题 `q1-sales.xlsx` 的九个数。Bash、Read 等读法不分析，归为无法判定。
- 代码块里的图表和表格不充当答案，其中的金额和原表对不上时归为无法判定。
- 冻结集 `tests/fixtures/f10-real-replies.json` 是夜跑留下的 38 份真实最终答复和三种读表返回，已去掉会话号和绝对路径。它们来自同一个模型，全部是正确答案，不能说明真实错误答复也已覆盖。
- 旧用例全部保留。旧版通过、现在无法判定的，预期改成明确的「无法判定」。

- 附带文字和代码块里的金额，归给它前面写出的区域和月份，和原表那一行一列对不上就是无法判定。
- 「看完了…：」引子、围栏说明、备注表头、合计行名都不当答案，但同样要过这道核对，不会不看就丢。

已知限制，不再加规则：「把上面的华东换成华北」「上面三个合计都少算了 1 万元」这类不带可核对数字的改口仍会放行。以后只在夜跑出现新的真实写法时扩充。

复验：`npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`。证据档位：static-contract + hermetic-protocol + fault-injection。

# 第十三轮返修 · 认不出的数字归为无法判定

PR #5471 独立审查（回执 8145801800）的 2 条 Important 都成立。附带文字和代码块里，正则没匹配上的数字以前直接丢掉，等于默认放行，违背「先对后错不得通过」。

- 现在每个数字都要有着落：认出是金额就和原表核对，在明确的非金额名单里（年、月、个、格、百分比等）才略过，其余一律无法判定。代码块同一口径。
- 「华东 3 月是 1。」「华东 3 月 160,000e2 元。」这类加在正确答复后面的话，不再放行。
- 取数时不丢正负号、量级单位和所在的行列：代码块里的负数、「150,000 亿元」、图表格子里的「约 1 元」、「华东 1 月 120,000，3 月 405,000」都不再放行。
- 金额能对上原表里的哪个数，由前后的话决定：写着合计的只能是合计，写着增减高低的才可以是差额，写明了月份就只看那个月。以前「华南一季度合计是 88,000 元」（其实是 3 月的数）会放行。
- 没有为具体句子加规则，既有断言没有改，用例没有删。

已知限制，不再加规则：「华东 3 月是壹」「华东 3 月 1 个」「把上面的华东换成华北」「上面三个合计都少算了 1 万元」仍会放行。
