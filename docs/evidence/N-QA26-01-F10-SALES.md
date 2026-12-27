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

同一原因的其他入口一起处理：执行不执行说不准的 `cd`、`exit`、脚本改写，括号和花括号分组，反斜杠续行，注释，`run_in_background`（成功只是启动了），`working_directory`（起始目录）。

已知偏严，均为有意：

- `L && X; true` 不采信。`ls` 成功没有得到证明，读表也就没有得到证明。
- `if`、循环、`case`、函数体里的读取，以及写在 `if` 条件里的读取，都不采信。现有真实快照里没有这类写法。
- `cd` 执行过但没证明成功时按已切换算。既有已接受用例 `cd …/sub && cat > a.py <<EOF … EOF` 换行 `python3 a.py` 依赖这一点。
- 没有发现与新规则冲突的既有已接受用例。

### 另外查出的真实误拒

用历史真跑快照核对时发现，r3 加的“从最后一条 user 消息起算本轮”会把系统补写的消息当成新提问。模型把活转给后台时，系统会往同一会话写入转述的请求和“后台任务…已完成”（`is_meta=1`），前台真实的读表因此被切掉。3 条真实 F10 会话误拒 2 条，r1 要求这两条保持通过。现改用产品自己的 `isTurnOpeningMessage` 判断，3 条全部通过。

```text
snapshots=66 F10 sessions=3
session_1797926007653_17abb3e7 r4=no-read/right r5=read/right
session_1797926060245_dce36b2c r4=no-read/right r5=read/right
session_1797926124598_a774522d r4=read/right r5=read/right
```

### 命令、预期与实测

T = `npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreAttachmentFlow.test.ts`

| 命令 | 预期 | 实测 |
| --- | --- | --- |
| 修复前 T，只加退回说明点名的 18 例 | 错放的变红 | 4 失败、491 通过，共 495 |
| 修复后 T | 全绿 | 527 通过、0 失败。原 477 例全部保留 |
| 只换回 r4 实现 T（当时共 525 例） | 新用例变红 | 18 失败、507 通过 |
| 单点变异：成功约束所有列表 T | 变红 | 6 失败、519 通过 |
| 单点变异：任一走法执行到就算 T | 变红 | 15 失败、510 通过 |
| 只撤销轮次起点修复 T | 变红 | 1 失败、526 通过 |
| 换成 origin/main 实现 T | 旧版错放 | 288 失败、237 通过，共 525 |
| 随机对照 `/bin/sh`，单层写法 1000 条、8694 种成败组合 | 与真实 shell 一致 | 错放 0、误拒 0。同一批命令 r4 为错放 6、误拒 80 |
| 随机对照 `/bin/sh`，含分组、`if`、`cd`、`exit` 两组共 2000 条、29864 种组合 | 错放 0 | 错放 0。偏严 150，主要是 `if` 与分组 |
| `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/unit/scripts/e2eCoreAttachmentFlow.test.ts` | 通过 | 本机 8 个文件 600 通过、6 例按平台条件不运行，155 个文件交给 Swarm CI |
| `npm run typecheck` | 0 错误 | 退出 0 |
| `npx eslint --no-config-lookup --config eslint.config.js` 两个改动文件 | 0 错误 | 退出 0 |
| `git diff --check` | 无输出 | 无输出 |

随机对照里另有 7 条属于“读表执行过但必然失败”，例如 `! X` 换行 `exit`。按规则它执行到了，所以采信，单列说明。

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
      Tests  527 passed (527)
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

每次都从备份文件用 cp 恢复，cmp 确认一致，没有用 git checkout。

修复前，只加退回说明点名的用例：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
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
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
true
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction some successful outcome skips: ! ls q1-sales.xlsx && unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml & true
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
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: ls q1-sales.xlsx || exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || { ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; }
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: ls q1-sales.xlsx || exit 0; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || { ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; }
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || { ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; }
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || (ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: if ls q1-sales.xlsx; then unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; fi
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: while false; do unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml; done
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true || \
unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects an extraction that may never have run: true # ls q1-sales.xlsx; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > accepts an extraction that must have run: uv run --directory elsewhere true; unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (脚本可能没写成，跑它失败也看不出来)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (起始目录不是本题的工作目录)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (放到后台跑，成功只是启动了)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (起始目录不是本题的工作目录)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (放到后台跑，成功只是启动了)
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > rejects when the script, directory or outcome is not established (放到后台跑，成功只是启动了)
AssertionError: promise resolved "undefined" instead of rejecting
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > agrees with trying every combination of outcomes on all short commands
AssertionError: expected [ …(119) ] to deeply equal []
 Test Files  1 failed (1)
      Tests  18 failed | 507 passed (525)
```

只撤销轮次起点修复：

```text
 FAIL  tests/unit/scripts/e2eCoreAttachmentFlow.test.ts > e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence) > keeps the read made before the work was handed to the background
AssertionError: promise rejected "Error: 没有读取本题 q1-sales.xlsx 的工具成功事件：
 Test Files  1 failed (1)
      Tests  1 failed | 526 passed (527)
```

恢复后：

```text
 Test Files  1 passed (1)
      Tests  527 passed (527)
```

## Siblings

- `grep -rnE "&&\|\||split\(/.*(&&|;)|\.command\b" scripts/e2e-core --include='*.ts'` 除本文件外命中两处取命令文本的代码。`approvalFlows.ts:237` 查被拒命令有没有再出现，`approvalRunFlow.ts:88` 数发起过几次 curl。两处都不用整条成功去推断某一步执行过，没有这个问题。
- 本文件内的同类入口见“新规则”末尾一段，由 `outcomesOf` 和 `bashReadsSalesFile` 统一覆盖。
- 按 user 消息划分轮次的问题只在 `salesTurn` 一处，已覆盖。

## Screenshot self-check

无界面、文案或交互改动，中英文界面均不受影响，因此没有截图。

## 任务书缺什么、我假设了什么

- 退回说明没提 `cd`、`exit`、分组、续行、注释、后台启动和起始目录。按“每一种相符的走法都执行到”的总原则一并处理，没有逐字符串特判。
- 退回说明要求只改控制流判据。真实快照暴露的轮次起点误拒属于验收②的取证范围，且 r1 明确要求这两条会话保持通过，所以一并修复，未动答复解析。
- 任务书不允许付费模型，所以没有新跑一次真实 F10。改用历史真跑数据库重放判据，不当作新的真机结果。

## Acceptance self-check

- [x] 验收① 沿用 F10 原题原数据: 见“## 验收①”，用例 asks for both the best region/month and the regional Q1 total in step 1
- [x] 验收② 按最终交付取数并核实读的是本题文件: 见“## 验收②”和“## 反向变异”，527/527，真实 shell 对照错放 0，3 条历史真实会话通过
- [x] 验收③ 漏区、串区、先对后错、只有 Glob 均不通过: 见“## 验收③”
- [x] 验收④ 回归齐全并展示旧版错放、新版拒绝: 见“## 验收④”

证据档位：static-contract + hermetic-protocol + fault-injection。Swarm CI 对最终提交的结果由队列记录，本文写作时为 CI 待核。
