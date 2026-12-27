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

- AC-1、AC-3、AC-4 本地合成验证通过。AC-2 更正上轮自查。G1 列表成功后短路的解压拒绝，直接解压和 && 通过。G2 ssconvert 的目标路径、模块输出和压缩包成员均拒绝，输入为本表、输出为 report.csv 通过。G3 本轮有 READ_SALES 但答复空白时拒绝，取消和只有旧读取也拒绝，本轮完整回复、工具参数回查和子会话交付通过。原有用例含脚本修改、Edit 结果与解释器匹配，全部保留。
- `npm run typecheck` 退出 0。git diff --check 通过。证据档位为 static-contract、hermetic-protocol、fault-injection。
- `npm run gates:fast` 仅执行到 inputs。src/host/testing/answerSide.ts 的 resolveAnswerSideRoot 未找到 NEO_EVAL_ANSWERS_DIR 或约定的 code-agent-private-archive/eval 私有答案目录。后续快门未执行，按云端例外开草稿，等待下游补验。

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=d2e098e3-6fd3-4f4b-8d1d-acc1d50e21b3
```
