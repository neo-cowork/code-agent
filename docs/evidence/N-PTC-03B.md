# N-PTC-03B Read 和 Glob 分页返修

Linux、Node v24.22.3、code-agent 0.35.0、Vitest 5.1.2。发车基线 origin/main b981235e38af72d19d49979ce1bca08815a0c57d，原 PR #5384 分支 6bf2c2900。#5306 已合入基础适配器。合流验收源码 d75e3ad80ebece301e281c1f1ccae7f2fc1c027f，未构建发布包。

云端未挂载 Neo-PTC-Final.md，按任务书和已合入的 src/host/protocol/tools.ts、src/host/tools/programmaticDeclaration.ts、nestedToolCall.ts、programCoverage.ts 核对。顶层 JSON、请求声明、事件、历史 workflow 和默认开关均未改。

## 生产入口与断言

tests/helpers/programRun.ts 的 direct 与 runProgram 调用 ToolExecutor.execute，经真实工具解析、嵌套执行和 ReadHandler / GlobHandler。用临时工作区和合成文件，替代调用方及授权响应，在文件系统边界注入故障，游标过期用受控时钟。宿主在显示格式化前生成页，测试才使用展示值作对照。

① 同一授权与输入下直调和程序适配层数据、版本、行号及扫描限制一致。长行能还原，来源引用由宿主签发，程序不能更改。

tests/unit/tools/programPages.test.ts:34–180、254–291 比对多编码、换行、指定行窗、200 行扫描的两页命中与限制、摘要、幻灯片行号和长行拼接。有效幻灯片的字面扫描两路均返回 SCAN_UNSUPPORTED_SOURCE，打开次数为零。修改页引用和独立脚本进程自报完成均不能改写宿主记录。

② Glob 稳定排序，目录不可读、跨根链接、枚举变化、尾页重叠和缺少文件不能判全量。目标范围不明时只报已检查范围。

tests/unit/tools/programListing.test.ts:35–282 颠倒枚举顺序后仍与直调一致。五文件按 2/2/1 分页后逐个读，8 次调用才完整。漏页、重复计数、越尾、未读文件、链接换目标及枚举时新增均留下缺口或拒绝旧游标。空清单及单独 Read 仅报 unknown，见 programPages.test.ts:321。

③ 中间漏页、伪造结束、重复或过期游标、源变化、单文件失败、空页均有负例。最后一页成功不能掩盖遗漏，脚本自报无效。

programPages.test.ts:293–340、392–540 核对 50 行中缺 11–20 时保留 UNREAD_RANGE，乱序补齐可闭合。跨请求、跨程序、过期、伪造、复用游标被拒绝，版本变化不能拼接，缺失单文件仍记未解决。programListing.test.ts:73–100 覆盖空页、尾页和脚本声称完成。

④ 权限与协议失败必须停止。仅明确未执行且可重试的只读调用允许有界重试。Grep 只作顶层候选，Excel、外部和写操作不在子工具中。

programListing.test.ts:115–174 和 programPages.test.ts:543–768 检查系统拒读、遍历与排序 EPERM、替换处理器、错误页和未声明工具。拒绝后续调用返回 NESTED_CALL_STOPPED。未打开文件的 EMFILE 受重试次数和预算约束，已执行的 EIO 只调用一次。子工具表仅含 Read 和 Glob。

## 反向变异

仅将 src/host/tools/modules/file/read.ts 临时替换为上述 origin/main 版本，保留返修测试。两次运行同一命令：

```sh
npx vitest run tests/unit/tools/programPages.test.ts -t 'refuses to scan a valid slide deck'
```

回退后退出码 1，原始失败输出摘录：

```text
 FAIL  tests/unit/tools/programPages.test.ts > the same input through a direct call and a program > refuses to scan a valid slide deck in either path instead of returning a text preview
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/unit/tools/programPages.test.ts:140:31
    140|         expect(shown.success).toBe(false);

 Test Files  1 failed (1)
      Tests  1 failed | 67 skipped (68)
```

恢复 HEAD 并用 git diff --exit-code HEAD -- src/host/tools/modules/file/read.ts 确认还原。相同筛选命令退出码 0，67 项因 -t 未选择。

```text
 Test Files  1 passed (1)
      Tests  1 passed | 67 skipped (68)
```

## 本地检查

- npm run typecheck 一次通过。
- npx eslint $(git diff --name-only origin/main -- '*.ts') 覆盖 7 个变更文件，退出码 0。
- node scripts/host-chinese-error-ratchet.mjs 通过，146/146，桥出站 0/0。
- node scripts/attention-budget-ratchet.mjs 在依赖安装期间首次启动缺 gpt-tokenizer，安装完成后通过，86/86、103/103。
- 下列命令通过 10 个文件，290 通过、0 失败、3 跳过。programmaticToolPlan.test.ts:185、260、286 的 ready 条件依赖可用的系统沙箱，云端按仓规关闭。未放宽测试条件。

```sh
npx vitest run tests/unit/tools/programPages.test.ts tests/unit/tools/programListing.test.ts tests/unit/tools/toolExecutor.nestedToolCall.test.ts tests/unit/agent/programmaticToolPlan.test.ts tests/unit/tools/modules/file/{glob,appDataDiscoveryTraversal,read,readBinaryRefusal,readEncoding,readScan}.test.ts
```

证据档位：static-contract + hermetic-protocol + fault-injection

未跑全仓、UI E2E、真机、真实供应商、账单或灰度评测。无 renderer、请求字节或事件变更。未启用线上程序工具。
## 云端快门阻断

在 185b10007 执行 npm run gates:fast，唯一报错为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a0722347-bed3-4e0a-b1a0-139e49d4f171`。scripts/gates-fast.mjs:260–264 在记录 HEAD 之前即停止，后续门未跑。src/host/testing/answerSide.ts:38–60 未解析到 NEO_EVAL_ANSWERS_DIR 或约定的 code-agent-private-archive/eval 私档目录。依云端例外，PR #5384 转为草稿，待有私档的 mini/CI 补跑。

DONE N-PTC-03B d75e3ad80
