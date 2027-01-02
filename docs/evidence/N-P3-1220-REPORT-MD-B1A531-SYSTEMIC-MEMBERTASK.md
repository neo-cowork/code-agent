# N-P3-1220-REPORT-MD-B1A531-SYSTEMIC-MEMBERTASK · FB-5534

2fed1706b7335591 [①] measure | "先在 origin/main 新构建上真跑一次派活任务复核「收到的任务」是否仍出现 Read、ExcelAutomate 等工具名，仍出现就改成人话，不复现则写明后关单；收益：点「查看详情」的用户看到的是能读懂的任务说明"

基线 B = 9a66782bc78d87d11ac6b15b50b92586a074fc88，启动时 fetch 的 origin/main。B 执行 `npm run build:renderer`，mt-build:366 记录 `✓ built in 11.00s`。修复 F = 27da9ac5ed3f8ca5bde4778cb6ccccc60b00ab4a。下列 mt-* 是本次 Cloud 的本地日志名和运行 ID，行号对应日志原件，摘录随本文件保留。时间采用容器 UTC。Vitest 直接加载源码。浏览器使用 Web 和 renderer 构建。

## 验收条件对照

### 未运行 · mini

```text
① First do one real delegated-task run on a fresh `origin/main` build and check whether "Received task" still shows tool names such as Read or ExcelAutomate. If it does, change it to plain language; if it does not reproduce, write that down and close the ticket. Expected gain: a user who clicks "View details" sees a task description they can understand — proven by the real runs below with the current dogfood model, raw output and screenshots pasted.
   Baseline: run the ② scenario in both languages on the unmodified build, and paste the raw brief next to the visible section text.
② Detached helper, after the fix. Target: the helper-node source in `MemberConversationView`. Stage both files: `cp ~/work/fleet-console/mini/fixtures/realrun/季度销售.xlsx ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"`, with `workspace` set to the path printed by `neo-realrun.mjs start`. Send the ② prompt under Real runs. Open the detail page from the UI. The section shows the helper's name and one goal about totalling sales by region, with no tool name, absolute path or requirement list. Proof of path: the `spawn_agent` call in `run-N.sse` whose `task` contains `Read` or `ExcelAutomate`, plus the page assertion.
③ Collaborative assistants, after the fix. Target: the stored member source. Stage the same two files and send the ③ prompt. Both detail pages meet the ② standard. Proof of path: two `swarm_run_agents` rows with their raw `dispatched_task`. Then `restart` on the same data directory and reopen one page: its section text is identical.
```

- [ ] ① B，② 双语输入，预期核对原始派活与详情。实跑 0/2。
- [ ] ② F，② 双语输入，预期节点显示名称与分区域汇总目标。实跑 0/2。
- [ ] ③ F，③ 双语输入，预期每种语言两页和重启一致性。实跑 0/2。
- 三项均缺运行 ID、原始文件与行号，详见真实运行。下方组件观察只支撑渲染层结论。

### 通过 · Cloud

```text
④ Unit table in `plainTaskGoal.test.ts`, with exact expected strings:
   - `对两份供应商报价做价格对比：\n1. A报价单.txt（用 Read 读取）\n要求：\n- 只读` gives `对两份供应商报价做价格对比`
   - `先用 Read 打开周报.md。\n然后按区域汇总销售额。` gives `然后按区域汇总销售额。`
   - `Use ReadDocument to read a.md. The document-reading capability registered in this workspace is named Read. Summarize the report in three lines.` gives `Summarize the report in three lines.`
   - `You are a data analyst.\nWorking directory: /Users/example/ws\nTotal the sales by region.` gives `Total the sales by region.`
   - `Shorten the second point in /Users/example/ws/brief.md to one sentence.` gives `Shorten the second point in brief.md to one sentence.`
   - Must stay unchanged: `Read the weekly report and list three risks.`, `Write a summary of notes/brief.md.`, `Open http://127.0.0.1:8000/a/b for the user.`
⑤ Component tests in `memberViewDispatchedGoal.test.tsx` render `MemberConversationView` in Chinese and English for the helper-node source, the stored member source and `delegate_task`. Cover: a clean goal; a brief whose only sentence names a tool (label shown, raw name absent); a brief with nothing displayable (title alone, not "No task received yet"); no task at all. All existing cases stay unedited and green, including the one expecting `ReadDocument` to become its label in `memberConversationView.duration.test.tsx`.
⑥ Reverse mutation: restore the old rendering of each source in turn, then the old extractor, from a backup copy (not `git checkout -- <file>`). The matching ④/⑤ tests go red. Paste the raw red lines under `## 反向变异`, restore, and show green.
```

- [x] ④ F，mt-green:5–8。tests/unit/shared/plainTaskGoal.test.ts:67–101 各行输入与预期逐字相等，包括全部八项。38 项单测通过。
- [x] ⑤ F，mt-green:5–8。tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx:81–144 的 2 × 3 × 4 组合及原两项共 26 项通过。节点和持久化记录仅在无干净句时用本地化标签，委派任务此时只有标题。无任务显示空态。完整 section 与目标节点分别断言。回归见下。
- [x] ⑥ F，三个独立负控均按预期失败，恢复后全绿。delegate_task 原来已有标题和目标，旧提取器负控覆盖这条路径。

### 失败 · 基线与已恢复的环境错误

B 的 mt-before:1–337 新旧组件用例合计 15 failed | 11 passed (26)。下列四例都显示多步说明。启动依赖和 Web 首次启动错误见下文。

## 真实运行

Cloud 未提供 neo-realrun.mjs 和 realrun-dev-model，无法选择当前狗粮 provider/model。任务书提到 xiaomi，未调用。未启动 start、send 或 restart。无实际审批卡、SSE、数据库行、截图或模型转录。UI naming defects: 实跑界面未观察，工作台卡片未核验。

### 同输入组件读数 · 2fed1706b7335591

B 的 mt-before 在 12:25:33 开始，F 的 mt-after 在 12:28:43 开始。各取一次 clean 输入，分母均为两种语言 × 两个来源的四个 section。记录原始 DOM textContent，换行用 JSON 转义。预期为标题加一个目标。多步说明或要求列表从 4/4 降至 0/4，裸工具名从 2/4 降至 0/4（英文 Read file 是标签），符合目标从 0/4 到 4/4。此窗口仅限固定夹具，不外推线上比例。采集时临时打印输入与 section，已移除。

mt-before:5,14,29,38 与 mt-after:4,5,7,8 依次为

```jsonl
{"locale":"zh","source":"node","brief":"先用 Read 看项目周报.md，再用 ExcelAutomate 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读","visible":"收到的任务先用 Read 看项目周报.md，再用 处理表格 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读"}
{"locale":"zh","source":"stored","brief":"先用 Read 看项目周报.md，再用 ExcelAutomate 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读","visible":"收到的任务先用 Read 看项目周报.md，再用 处理表格 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读"}
{"locale":"en","source":"node","brief":"First use Read on 项目周报.md, then use ExcelAutomate to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only","visible":"Received taskFirst use Read file on 项目周报.md, then use Work on a spreadsheet to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only"}
{"locale":"en","source":"stored","brief":"First use Read on 项目周报.md, then use ExcelAutomate to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only","visible":"Received taskFirst use Read file on 项目周报.md, then use Work on a spreadsheet to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only"}
{"locale":"zh","source":"node","brief":"先用 Read 看项目周报.md，再用 ExcelAutomate 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读","visible":"收到的任务调研员按区域汇总销售额并指出最高的区域。"}
{"locale":"zh","source":"stored","brief":"先用 Read 看项目周报.md，再用 ExcelAutomate 读季度销售.xlsx。按区域汇总销售额并指出最高的区域。\n要求：只读","visible":"收到的任务Analyst按区域汇总销售额并指出最高的区域。"}
{"locale":"en","source":"node","brief":"First use Read on 项目周报.md, then use ExcelAutomate to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only","visible":"Received taskResearcherTotal sales by region and name the highest region."}
{"locale":"en","source":"stored","brief":"First use Read on 项目周报.md, then use ExcelAutomate to read 季度销售.xlsx. Total sales by region and name the highest region.\nRequirements: read only","visible":"Received taskAnalystTotal sales by region and name the highest region."}
```

## 反向变异

B 的源文件在修改前用 cp 保存。F 另存副本，逐次从 B 副本恢复节点变量与 JSX、成员原显示表达式、整个提取器，每次跑相同的双文件命令后用 F 副本恢复。三次结果及恢复后的原始行如下。

```text
mt-red-node:18-19
 FAIL  tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx > zh received task > node > clean
AssertionError: expected '收到的任务先用 Read 看项目周报.md，再用 处理表格 读季度销售.x…' to be '收到的任务调研员按区域汇总销售额并指出最高的区域。' // Object.is equality
mt-red-node:123-125
 Test Files  1 failed | 1 passed (2)
      Tests  6 failed | 58 passed (64)
   Start at  12:28:06
mt-red-stored:18-19
 FAIL  tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx > zh received task > stored > clean
AssertionError: expected '收到的任务先用 Read 看项目周报.md，再用 处理表格 读季度销售.x…' to be '收到的任务Analyst按区域汇总销售额并指出最高的区域。' // Object.is equality
mt-red-stored:123-125
 Test Files  1 failed | 1 passed (2)
      Tests  6 failed | 58 passed (64)
   Start at  12:28:10
mt-red-extractor:123-124
 FAIL  tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx > zh received task > delegate_task > label
AssertionError: expected '收到的任务Sales用 Read 找出风险。' to be '收到的任务Sales' // Object.is equality
mt-red-extractor:235-239
 FAIL  tests/unit/shared/plainTaskGoal.test.ts > received task goal > extracts 对两份供应商报价做价格对比：
1. A报价单.txt（用 Read 读取）
要求：
- 只读
AssertionError: expected 'A报价单.txt（用 Read 读取）' to be '对两份供应商报价做价格对比' // Object.is equality
mt-red-extractor:254-256
 FAIL  tests/unit/shared/plainTaskGoal.test.ts > received task goal > extracts 先用 Read 打开周报.md。
然后按区域汇总销售额。
AssertionError: expected '先用 Read 打开周报.md。' to be '然后按区域汇总销售额。' // Object.is equality
mt-red-extractor:587-589
 Test Files  2 failed (2)
      Tests  31 failed | 33 passed (64)
   Start at  12:28:15
mt-green:5-8
 Test Files  2 passed (2)
      Tests  64 passed (64)
   Start at  12:28:19
   Duration  3.41s (transform 32%, import 31%, environment 21%, tests 14%, setup 1%)
```

## Acceptance self-check

F 的公共检查。每项预期退出码 0，静态检查和两组 Vitest 均为 0。应用注册表、持久化和写入协议未改。稳定性目录外改动原因是收到的任务实际渲染于 MemberConversationView.tsx:287–297,569–570,698，共用提取器位于 plainTaskGoal.ts:37–108。回归范围为成员视图、耗时、待命、内部词出口、团队面板及转派输入归档，六个文件均未改。

```text
npm run typecheck
mt-type:2–3, mt-type.rc:1
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
0

npx eslint src/shared/utils/plainTaskGoal.ts src/renderer/components/features/expert/MemberConversationView.tsx tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
mt-lint 无输出，mt-lint.rc:1
0

node scripts/check-design-system.mjs
mt-design:65
✓ 设计系统门通过

node scripts/check-copy.mjs
mt-copy:1,5,7
[check-copy] 扫描 1797 个文件
[check-copy] [tool-schema-cjk] scanned 159 schemas
[check-copy] ✓ 文案门通过

npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
mt-green:5–6
 Test Files  2 passed (2)
      Tests  64 passed (64)

npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
mt-reg:5–8
 Test Files  6 passed (6)
      Tests  195 passed (195)
   Start at  12:29:18
   Duration  47.83s (transform 60%, import 21%, tests 10%, environment 8%)

npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
mt-receipt:1
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

初次安装 `npm ci --replace-registry-host=always` 遇到 onnxruntime-node 安装脚本的网络问题。按仓库 Cloud 配置用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 恢复。首次 Playwright Web 服务缺少 pty.node，执行 `npm rebuild node-pty keytar` 后验证两者可加载。

```text
mt-ci:17
npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
mt-startup:103,121
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
mt-pty:2
rebuilt dependencies successfully
```

第一轮修复后使用预装 Chromium 156.0.8078.79，通过临时 PLAYWRIGHT_BROWSERS_PATH 中的可执行文件链接启动。E2E_DISABLE_VIDEO=1。verify:browser-runtime 的缓存缺失提示保留，未安装捆绑浏览器。该套件只覆盖自身断言。系统浏览器两张审批卡快照在字形处有差异。第二轮参照仓内 N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC 的环境记录，临时使用 @sparticuz/chromium 148.0.7778.0、隔离 fontconfig（WenQuanYi、IPA Gothic、Unifont、DejaVu、Liberation 与 RGB 平滑），完整重跑通过。没有改依赖清单、快照基线或容差。axe 在套件范围仍报告五类问题。

```text
npm run verify:browser-runtime && npm run test:swarm:e2e
mt-system:2765,2891,3012,3015
      5578 pixels (ratio 0.01 of all image pixels) are different.
      5096 pixels (ratio 0.01 of all image pixels) are different.
  2 failed
  32 passed (11.1m)

mt-e2e:597,2663,2679,2714,2718
Running 34 tests using 1 worker
  ✓  30 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (28.9s)
  ✓  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (28.9s)
  34 passed (9.1m)
Scans: 39; rules with violations: 5; violating nodes: 495.
```

### 未运行的检查

```text
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
NOT_RUN mq-focus.py / mini
```

根目录探针只执行一次，B 环境控制台输出第 1 行 MISSING。完整快门须在下游对交付 HEAD 核验。队列负责 prompt gate 与必要回执。CI 仅能证明实际执行的作业。

## 任务书缺什么、我假设了什么

- Cloud 没有 mini 运行器、模型配置和 mq-focus.py。按 Cloud 交付规则保留未验项。真实运行缺失不能判定为未复现。以 B 上实际组件可重复展示完整说明为修改依据。重启一致性仍待真实运行。
- 文件名中的汉字不单独决定说明语言。保留英文普通动词。只有无描述性标题的来源启用标签兜底。显示时先保留图片标签，最后使用 displayTaskText。自然语言筛选依赖句式，无法穷举未注册工具或所有命令语法。
- 测试路径 /Users/example/ws 是任务书指定的虚构示例。未修改提示、工具定义、输出、工作台、流程或基线。

## 验收条件对照 · PR #5544 返修

收据 403de590-912d-463d-89bc-96e5b23cd175。起点 9687a903305909db62f3eb6870edd9dc5c504984，测试提交 R = 0bdb6d8318b5a2de3ec1e201a506f4e65fccef5a。下列 5544-* 为 R 的 Cloud 日志文件名兼运行 ID，行号含空行。Node v24.22.3，Vitest 5.1.2 直接加载源码。原条款全文及原测量保留在上文。

> Add a hermetic vitest test covering every listed path and a reverse mutation that turns that test red. Keep the test focused on the listed paths, paste the raw red lines in the evidence file, and use the delivery command in the Build environment section after the fix.

### 通过

- [x] ④ / 返修唯一目标 `src/shared/utils/plainTaskGoal.ts:89–107`。新增 `tests/unit/shared/plainTaskGoal.test.ts:67–73` 直接调用真实提取器，无模型、网络、文件读取或 UI。英文、上限 120，输入 `Use Read on /tmp/reports/weekly.md.` 时预期且得到 `Use Read file on weekly.md.`。追加空格与 `Total sales by region and name the highest region.` 后，预期且得到完整的第二句。5544-before:17、5544-after:17。原表移至 75–109 行。
- [x] ⑤ R 复跑原双语三来源矩阵及六文件回归，输入和预期沿用上方 ⑤，结果见 5544-green 和 5544-reg。⑥ 原三项变异保留，本轮另做一次仅针对上述文件的负控。

## 反向变异

### 返修负控 · 预期失败

R 的提取器第 104 行由 `fallback = labeled;` 临时改为 `return labeled;`，模拟工具步骤抢先返回。用 cp 备份与恢复，恢复后 git diff --exit-code 对该文件返回 0。三次同命令，14:34:28–14:34:31 UTC，每次选择 1 例，另 38 例由 -t 过滤。变异时仅第二个断言失败，恢复后通过。

```text
npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts -t 'prefers the sales goal' --reporter=verbose
5544-before:17,54-56
 ✓ tests/unit/shared/plainTaskGoal.test.ts > received task goal > prefers the sales goal over a localized Read fallback for the same member brief 9ms
 Test Files  1 passed (1)
      Tests  1 passed | 38 skipped (39)
   Start at  14:34:28

5544-red:57-63,74-76
 FAIL  tests/unit/shared/plainTaskGoal.test.ts > received task goal > prefers the sales goal over a localized Read fallback for the same member brief
AssertionError: expected 'Use Read file on weekly.md.' to be 'Total sales by region and name the hi…' // Object.is equality

Expected: "Total sales by region and name the highest region."
Received: "Use Read file on weekly.md."

 ❯ tests/unit/shared/plainTaskGoal.test.ts:72:59
 Test Files  1 failed (1)
      Tests  1 failed | 38 skipped (39)
   Start at  14:34:30

5544-after:17,54-56
 ✓ tests/unit/shared/plainTaskGoal.test.ts > received task goal > prefers the sales goal over a localized Read fallback for the same member brief 7ms
 Test Files  1 passed (1)
      Tests  1 passed | 38 skipped (39)
   Start at  14:34:31

```

## Acceptance self-check · 返修

### 环境失败已恢复

`npm ci --replace-registry-host=always` 的 ONNX 安装步骤失败，5544-ci.log:17 为 `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`。按仓库配置执行 `npm ci --ignore-scripts --replace-registry-host=always && npm run rebuild-native:system && npm rebuild node-pty keytar`，5544-install:17,22 为 `[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3` 和 `rebuilt dependencies successfully`。

### 公共检查通过

R 预期各命令退出 0，实际全部为 0。exit 行由运行脚本记录。完整两组共 260 通过，0 失败，0 跳过。

```text
npm run typecheck
5544-type:2-3,5
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit=0

npx eslint src/shared/utils/plainTaskGoal.ts src/renderer/components/features/expert/MemberConversationView.tsx tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
5544-lint:1
exit=0

node scripts/check-design-system.mjs
5544-design:65-66
✓ 设计系统门通过
exit=0

node scripts/check-copy.mjs
5544-copy:1,5,7-8
[check-copy] 扫描 1797 个文件
[check-copy] [tool-schema-cjk] scanned 159 schemas
[check-copy] ✓ 文案门通过
exit=0

npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
5544-receipt:1-2
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit=0

npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
5544-green:5-8,10
 Test Files  2 passed (2)
      Tests  65 passed (65)
   Start at  14:34:43
   Duration  10.51s (transform 56%, import 19%, environment 16%, tests 7%, setup 1%)
exit=0

npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
5544-reg:5-8,13
 Test Files  6 passed (6)
      Tests  195 passed (195)
   Start at  14:34:54
   Duration  42.67s (transform 54%, import 23%, tests 12%, environment 11%)
exit=0

```

### 未运行

- [ ] ①–③ / 2fed1706b7335591。R 无 mini 狗粮实跑，双语每场景 0/2，无新模型、截图、SSE、数据库或重启记录。原固定输入比较见 49–64 行，分母每组 4 个 section。UI naming defects: 本轮未观察真实界面。
- [ ] R 的父提交 9687a9033 上在仓库根目录执行上文同一私有输入探针一次，5544-probe（控制台第 1 行）输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。下游须核验交付 HEAD。mq-focus.py 仍需 mini。队列按需执行提示门和提交回执。CI 仅证明明确执行的项目。

## 任务书缺什么、我假设了什么

返修只指出共享提取器的测试登记缺口。保留原模型变更说明，未改生产代码、提示或工作流。R 对 F 的 `git diff --exit-code 27da9ac5e HEAD -- src tests/e2e package-lock.json` 返回 0。本次仅新增单测和证据，无受影响的 UI 或交互改动，未重跑浏览器套件。上方 34/34 仅属 F。原 PR 可合并，无需合入 main。收据登记仍由收集器判定。

## Rework r1 (2026-12-31)

G1 · 2fed1706b7335591 [①] measure 未解决。①–⑥ 原文见本文件 12–15、26–35 行。此次 fetch 后从 PR #5544 的 723d5d734d4b3822999c458df209a6bbc396190b（R1）继续，未合入 main。新基线 B1 为 deed8614f96732fab32d1d318c761ab457678fd0。以下 r1-* 兼作 Cloud 运行 ID 和临时日志文件名，行号含空行。时间为 UTC。

### 真实运行 · 未运行

先核对分支、启动 npm ci、检查 mini 依赖和私有输入，再构建 B1。启动前检查的控制台摘录（r1-preflight:1–11，仅记录可用性）如下。

```text
MISSING neo-realrun.mjs
MISSING mq-focus.py
MISSING REALRUN-RECIPE.md
MISSING WEB-SHOT-RECIPE.md
MISSING 季度销售.xlsx
MISSING 项目周报.md
MISSING realrun-dev-model
MISSING .env
XIAOMI_API_KEY false
XIAOMI_API_URL false
XIAOMI_MODEL false
```

B1 使用 git archive origin/main 解至 /tmp 临时目录，复用相同锁文件的依赖，退出时清理。npm run build:renderer 预期成功，r1-baseline:1,367–368 实测如下。

```text
Thu Dec 31 18:17:37 UTC 2026
✓ built in 13.39s
exit=0
```

未能读取当前狗粮模型，未调用任务书提到的 xiaomi。无 start、send、restart，未产生工作区、审批卡或重试。缺少可比的真实输入，无法判断是否复现。下表分母为 12 月 31 日本轮计划场次，每项 zh、en 各一次。实际可对比的 section 均为 0，泄漏率与收益不可计算。

| 条款 | 输入与预期 | 实际与缺失证据 |
|---|---|---|
| [ ] ① B1 | 双文件和②双语原提示，逐字对照派活与详情 | 0/2，无真实 run ID、SSE 或页面文本 |
| [ ] ② R1 | 同输入，点击查看详情，名称和一个按区域汇总销售额的目标，无工具名、绝对路径或要求列表 | 0/2，无修复版实跑、spawn_agent.task 或截图 |
| [ ] ③ R1 | 双文件和③双语原提示，分别查看风险与销售两页，同目录重启复核 | 0/2，兄弟页 0/4，重启 0/2，无 dispatched_task 行或截图 |

截图自检未运行，无法核对语言标签、姓名或正文。UI naming defects: 无可观察的模型运行界面，工作台卡片待查。原组件读数（49–64 行）只适用于当时的固定输入。

### Acceptance self-check · 通过

R1 复跑本文件 255–290 行所列命令，均预期退出 0，实测如下。④ 原表及新增销售目标用例，⑤ 双语三来源四种状态和六文件回归，输入与期望见 26–38、207–208 行。合计 260 通过，0 失败，0 跳过。⑥ 保留 66–108、210–243 行负控和恢复记录，本轮无新修复。

```text
r1-type:4,6
> node node_modules/typescript7/bin/tsc --noEmit
exit=0
r1-lint:2
exit=0
r1-design:66–67
✓ 设计系统门通过
exit=0
r1-copy:8–9
[check-copy] ✓ 文案门通过
exit=0
r1-receipt:2–3
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit=0
r1-targeted:6–8,11
 Test Files  2 passed (2)
      Tests  65 passed (65)
   Start at  18:18:42
exit=0
r1-regression:6–8,11
 Test Files  6 passed (6)
      Tests  195 passed (195)
   Start at  18:18:57
exit=0
```

### 启动失败与未运行的检查

- mini 专用脚本启动失败，检查未执行。R1 控制台 r1-focus:1（家目录缩写）。
```text
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
python3: can't open file '~/work/fleet-console/mini/bin/mq-focus.py': [Errno 2] No such file or directory
```
- R1 仓库根目录执行一次私有输入探针，控制台 r1-probe:1 输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。下游在交付 HEAD 补验。
- 本轮只追加证据。原跨目录原因是详情在 MemberConversationView 渲染，提取器在 shared 复用。git diff --exit-code 27da9ac5e HEAD -- src tests/e2e package-lock.json 返回 0（r1-unchanged:2），无受影响的交互变更，未重跑 Playwright。历史 34/34 仅属 F。
- 无新模型可见变更。仅解析回执路径，提示门及回执由队列处理。未引用 CI 作为本轮实跑证明。

## Rework r2 (2026-12-31)

2fed1706b7335591 [①] measure · G1 受阻，G2 组件与提取器通过。保留上文 11–15、26–34 行验收原文。启动时 fetch 的 origin/main 为 8e6f23b708908177c4bf321951ed49ab6f7b8437。PR #5544 从 1ca398f45bf370fa0060e66cbe664862953a11e0 继续，未合并 main。以下运行 ID 为本席 /tmp/member-r2/ 下的日志文件名，冒号后为原始行号。Vitest 直接加载源码。

## 真实运行

### 未运行 · G1

本轮排在原修复写成之后。启动时逐项 test -e，原始输出前八行如下。

```text
MISSING neo-realrun.mjs
MISSING mq-focus.py
MISSING REALRUN-RECIPE.md
MISSING WEB-SHOT-RECIPE.md
MISSING 季度销售.xlsx
MISSING 项目周报.md
MISSING realrun-dev-model
MISSING .env
```

| 条款 | 12 月 31 日 r2 计划输入和预期 | 实际 |
|---|---|---|
| [ ] ① | 上述 main 原版，双文件与②中英文原提示，核对原始 task 与详情中的工具名及整段说明 | 0/2，未构建本轮基线，无法判定复现 |
| [ ] ② | 修复版 0bafddc02，沿用①输入，查看详情应显示姓名与按区域汇总销售额的目标 | 0/2，无 SSE 和页面文本 |
| [ ] ③ | 同一修复版，双文件与③双语原提示，分别查看风险和销售目标，同目录重启应一致 | 0/2，成员页 0/4，重启 0/2，无 dispatched_task 行 |

无可用模型或提供方配置，未调用 xiaomi。没有执行 start、send、restart，无运行 ID、审批卡、重试、原始派活或可逐行引用的实机记录。前后可比实机页面为 0，泄漏率和实机收益均不可计算。

## Screenshot self-check

- [ ] 未进入真实会话，无法确认语言标签、可见姓名、详情入口、截图或重启一致性。
- UI naming defects: 无真实观察，不能判断工作台卡片是否泄漏。

## Siblings

MemberConversationView.tsx:569–570、698 分别接收节点、delegate_task 与存档说明，293 行显示目标。三路均以组件测试覆盖。useRunWorkbenchModel.ts:499 仍读取原文，按范围仅记录。

## 验收条件对照

### 通过 · G2

- [x] ④ tests/unit/shared/plainTaskGoal.test.ts:76–93。三个新增输入依次期望并得到「汇总各区域销售额」「按区域汇总销售额并指出最高的区域」「Total sales by region and name the highest region.」。原报价对比引导句仍得到「对两份供应商报价做价格对比」。原八项均通过。
- [x] ⑤ tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx:83–97、113–147。两种语言 × 三来源 × 两种新增输入。步骤后有目标时精确显示姓名和销售目标，只有工具步骤时节点和存档显示本地化标签，委派仅标题。原四种状态与回归保留。
- [x] ⑥ 原渲染负控见 66–108 行。r2 仅改提取器，新增负控见下。

同输入窗口 21:03:41–21:04:19 UTC。旧版 fb331d465ce962ccb5624850c46134906c056283（只加测试）到修复版 0bafddc0291bbd8838993ea25eab923000474de0，错误显示空泛引导句的组件由 12/12 降到 0/12，新增单测由 3/3 错误降到 0/3。下列 green 和 restored 的文件内容与修复提交相同。此分母仅限固定样例。

## 反向变异

同一命令 `npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx`。red 为修前，green 为修后。用 cp 将 old 备份覆盖 src/shared/utils/plainTaskGoal.ts 得到 reverse，再用 fixed 备份恢复，cmp 相同后得到 restored。两次红均为预期失败。

```text
red:42 AssertionError: expected '收到的任务调研员请按以下步骤执行' to be '收到的任务调研员按区域汇总销售额并指出最高的区域' // Object.is equality
red:58 AssertionError: expected '收到的任务调研员请按以下步骤执行' to be '收到的任务调研员用 读取文件 找出风险。' // Object.is equality
red:74 AssertionError: expected '收到的任务Analyst请按以下步骤执行' to be '收到的任务Analyst按区域汇总销售额并指出最高的区域' // Object.is equality
red:90 AssertionError: expected '收到的任务Analyst请按以下步骤执行' to be '收到的任务Analyst用 读取文件 找出风险。' // Object.is equality
red:106 AssertionError: expected '收到的任务Sales请按以下步骤执行' to be '收到的任务Sales按区域汇总销售额并指出最高的区域' // Object.is equality
red:122 AssertionError: expected '收到的任务Sales请按以下步骤执行' to be '收到的任务Sales' // Object.is equality
red:138 AssertionError: expected 'Received taskResearcherFollow these s…' to be 'Received taskResearcherTotal sales by…' // Object.is equality
red:154 AssertionError: expected 'Received taskResearcherFollow these s…' to be 'Received taskResearcherUse Work on a …' // Object.is equality
red:170 AssertionError: expected 'Received taskAnalystFollow these step…' to be 'Received taskAnalystTotal sales by re…' // Object.is equality
red:186 AssertionError: expected 'Received taskAnalystFollow these step…' to be 'Received taskAnalystUse Work on a spr…' // Object.is equality
red:202 AssertionError: expected 'Received taskSalesFollow these steps …' to be 'Received taskSalesTotal sales by regi…' // Object.is equality
red:218 AssertionError: expected 'Received taskSalesFollow these steps …' to be 'Received taskSales' // Object.is equality
red:236 AssertionError: expected '请完成以下任务' to be '汇总各区域销售额' // Object.is equality
red:255 AssertionError: expected '请按以下步骤执行' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:274 AssertionError: expected 'Follow these steps exactly' to be 'Total sales by region and name the hi…' // Object.is equality
red:290  Test Files  2 failed (2)
red:291       Tests  15 failed | 65 passed (80)
red:292    Start at  21:03:41
green:5  Test Files  2 passed (2)
green:6       Tests  80 passed (80)
green:7    Start at  21:04:05
reverse:42 AssertionError: expected '收到的任务调研员请按以下步骤执行' to be '收到的任务调研员按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:58 AssertionError: expected '收到的任务调研员请按以下步骤执行' to be '收到的任务调研员用 读取文件 找出风险。' // Object.is equality
reverse:74 AssertionError: expected '收到的任务Analyst请按以下步骤执行' to be '收到的任务Analyst按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:90 AssertionError: expected '收到的任务Analyst请按以下步骤执行' to be '收到的任务Analyst用 读取文件 找出风险。' // Object.is equality
reverse:106 AssertionError: expected '收到的任务Sales请按以下步骤执行' to be '收到的任务Sales按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:122 AssertionError: expected '收到的任务Sales请按以下步骤执行' to be '收到的任务Sales' // Object.is equality
reverse:138 AssertionError: expected 'Received taskResearcherFollow these s…' to be 'Received taskResearcherTotal sales by…' // Object.is equality
reverse:154 AssertionError: expected 'Received taskResearcherFollow these s…' to be 'Received taskResearcherUse Work on a …' // Object.is equality
reverse:170 AssertionError: expected 'Received taskAnalystFollow these step…' to be 'Received taskAnalystTotal sales by re…' // Object.is equality
reverse:186 AssertionError: expected 'Received taskAnalystFollow these step…' to be 'Received taskAnalystUse Work on a spr…' // Object.is equality
reverse:202 AssertionError: expected 'Received taskSalesFollow these steps …' to be 'Received taskSalesTotal sales by regi…' // Object.is equality
reverse:218 AssertionError: expected 'Received taskSalesFollow these steps …' to be 'Received taskSales' // Object.is equality
reverse:236 AssertionError: expected '请完成以下任务' to be '汇总各区域销售额' // Object.is equality
reverse:255 AssertionError: expected '请按以下步骤执行' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:274 AssertionError: expected 'Follow these steps exactly' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:290  Test Files  2 failed (2)
reverse:291       Tests  15 failed | 65 passed (80)
reverse:292    Start at  21:04:10
restored:5  Test Files  2 passed (2)
restored:6       Tests  80 passed (80)
restored:7    Start at  21:04:15
```

## Acceptance self-check

### 环境错误已恢复

npm ci --replace-registry-host=always 的 ONNX 安装失败，/tmp/r2-install:17 为 `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`。第一次 Vitest 未启动（startup:4，`Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'`）。按 .agents/environment.json 使用 npm ci --ignore-scripts --replace-registry-host=always，再运行 npm run rebuild-native:system 和 npm rebuild node-pty keytar。native:7、12 输出如下。

```text
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
rebuilt dependencies successfully
```

### 未运行

- 仓库根目录按任务书执行一次 resolveAnswerSideRoot 探针，probe:1 为 MISSING。NOT_RUN gates:fast / private-inputs / mini。交付 HEAD 待下游补验。
- mini 检查未能启动，focus:1（家目录缩写）。

```text
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
python3: can't open file '~/work/fleet-console/mini/bin/mq-focus.py': [Errno 2] No such file or directory
```

### Cloud 本地检查

0bafddc02，以下命令均要求退出 0。回归为原六文件，未编辑。CI 只证明实际执行的 job，本节不引用 CI。

```text
npm run typecheck
type:3 > node node_modules/typescript7/bin/tsc --noEmit
type:5 exit=0
npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
regression:5  Test Files  6 passed (6)
regression:6       Tests  195 passed (195)
regression:10 exit=0
npx eslint src/shared/utils/plainTaskGoal.ts tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
lint:1 exit=0
node scripts/check-design-system.mjs
design:65 ✓ 设计系统门通过
design:66 exit=0
node scripts/check-copy.mjs
copy:7 [check-copy] ✓ 文案门通过
copy:8 exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt:2 exit=0
npm run verify:browser-runtime && npm run test:swarm:e2e
browser:597 Running 34 tests using 1 worker
browser:2720   34 passed (10.0m)
browser:2724 Scans: 39; rules with violations: 5; violating nodes: 495.
browser:2735 exit=0
```

Playwright 运行 ID browser，端口 22188。沿用本文件 163 行环境，临时 Chromium 148.0.7778.0 与隔离字体，E2E_DISABLE_VIDEO=1。诊断提示浏览器缓存不完整并缺少 ffmpeg。34 项通过，0 失败，0 跳过。axe 报告的五类问题仍在。恢复套件写出的两张工作台截图，未改基线。Vitest 共 275 通过，0 失败，0 跳过。

## 任务书缺什么、我假设了什么

本席缺 mini 依赖，按 Cloud 施工环境保留 G2 修复并标记 G1 受阻。跨稳定性目录的原因是成员详情在 renderer 渲染并共用 shared 提取器。仅过滤整行匹配的中英文通用引导语，保留含实际作业的冒号句。其他措辞仍可能漏判。没有修改模型输入、存储、提示、版本或回执，队列负责提示门和最终绑定。

## Rework r3 · step 1 (2027-01-01)

2fed1706b7335591 [①] measure · PR #5544。原条款及自检保留在上文。启动时 fetch 的远端分支与本地 HEAD 同为 041f8b41d9b61a9c24ef8a71355772f2d401de72（B）。main 为 84badde2663d7ee3c99552dff93ed02d1f251833，未合并。36bfe617492a4965e8e53b40ae3ca33d8ce8a6c4 收窄夹具类型。63a8863e427e733bb5e7c6256e2767723cf9409a（R）加入测试。8e63fc7d4d41997da9d65ca22239818d5d98fc08（F）修复提取器。日志 ID 为 /tmp/member-r3 中的文件名，后跟原始行号。时间均为 UTC。

## 验收条件对照

### 失败 · 修复前

CI run [53039448953 attempt 1](https://github.com/neo-cowork/code-agent/actions/runs/53039448953/job/164235128537) 的 Swarm smoke 在测试类型检查超出零基线。对照 [main 同一 job](https://github.com/neo-cowork/code-agent/actions/runs/53203590004/job/164756156037) 未出现相同错误。仅对照该步骤。

```text
164235128537:1159 [tsc-tests-ratchet] tests+scripts TypeScript errors current=1 baseline=0 delta=+1
164235128537:1161   1	tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
164756156037:1144 [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
```

B 本机 TypeScript 7.0.2，预期零错，实际 TS2322。F 使用相同命令比对，输出见自检。夹具始终有 session-1，改用 satisfies Task 保留具体类型，未改断言、运行值或基线。

```text
node scripts/tsc-tests-ratchet.mjs
rat-before:1 [tsc-tests-ratchet] tests+scripts TypeScript errors current=1 baseline=0 delta=+1
rat-before:2 [tsc-tests-ratchet] ✗ 超基线 1 处——修掉新增的类型错（禁止用 as any / 删断言抹平语义，见工单围栏）
rat-before:3   1	tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
rat-before:4 exit=1
node node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit --pretty false
ts-before:1 tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx(143,38): error TS2322: Type 'string | undefined' is not assignable to type 'string | null'.
ts-before:2   Type 'undefined' is not assignable to type 'string | null'.
ts-before:3 exit=1
```

### 通过 · G2

- [x] ④ F，tests/unit/shared/plainTaskGoal.test.ts:67–107。七个中文、五个英文开头分别接原三步。实测与期望逐字相同，分别为「按区域汇总销售额并指出最高的区域」和「Total sales by region and name the highest region.」。具体工作「对两份供应商报价做价格对比」和「Compare the following supplier quotes in order」均仅去冒号。保留原表。
- [x] ⑤ F，tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx:83–96、115–151。两种语言 × 三来源 × 有目标或仅工具。实测与期望一致，有目标显示标题与销售目标，仅工具时助手和成员显示本地化标签，委派仅标题。原四种状态及六个回归文件均保留。
- [x] ⑥ 旧渲染两路及提取器原始负控见 66–108 行。r3 未改渲染，新增 G2 提取器负控如下。

同一组固定输入从 22:56:33 至 22:57:46，R → F 的空泛目标从 12/12 降至 0/12（新增单测引导句），组件从 12/12 降至 0/12。具体工作英文对照两次均通过。这些读数仅描述固定输入。完整单测 42 → 55，组件 38 → 50，共 80 → 105，新增 25 项。文件行数依次为 112 → 133、150 → 154，提取器 112 → 121，未改的 MemberConversationView.tsx 为 784 行。

## 反向变异

`npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx`，red 用 R，green 用 F 对应源码。将修复版复制为 fixed，再以 cp 写回 old 备份产生 reverse，退出时以 cp 恢复 fixed 并用 cmp 比对。restored 同命令加 `--reporter=default --reporter=json --outputFile.json=/tmp/member-r3/summary.json`。以下为预期红、绿、反向红、恢复绿。

```text
red:43 AssertionError: expected '收到的任务调研员请按以下步骤完成任务' to be '收到的任务调研员按区域汇总销售额并指出最高的区域' // Object.is equality
red:59 AssertionError: expected '收到的任务调研员请按以下步骤完成任务' to be '收到的任务调研员用 读取文件 找出风险。' // Object.is equality
red:75 AssertionError: expected '收到的任务Analyst请按以下步骤完成任务' to be '收到的任务Analyst按区域汇总销售额并指出最高的区域' // Object.is equality
red:91 AssertionError: expected '收到的任务Analyst请按以下步骤完成任务' to be '收到的任务Analyst用 读取文件 找出风险。' // Object.is equality
red:107 AssertionError: expected '收到的任务Sales请按以下步骤完成任务' to be '收到的任务Sales按区域汇总销售额并指出最高的区域' // Object.is equality
red:123 AssertionError: expected '收到的任务Sales请按以下步骤完成任务' to be '收到的任务Sales' // Object.is equality
red:139 AssertionError: expected 'Received taskResearcherPerform the fo…' to be 'Received taskResearcherTotal sales by…' // Object.is equality
red:155 AssertionError: expected 'Received taskResearcherPerform the fo…' to be 'Received taskResearcherUse Work on a …' // Object.is equality
red:171 AssertionError: expected 'Received taskAnalystPerform the follo…' to be 'Received taskAnalystTotal sales by re…' // Object.is equality
red:187 AssertionError: expected 'Received taskAnalystPerform the follo…' to be 'Received taskAnalystUse Work on a spr…' // Object.is equality
red:203 AssertionError: expected 'Received taskSalesPerform the followi…' to be 'Received taskSalesTotal sales by regi…' // Object.is equality
red:219 AssertionError: expected 'Received taskSalesPerform the followi…' to be 'Received taskSales' // Object.is equality
red:235 AssertionError: expected '请依次执行以下步骤' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:251 AssertionError: expected '请按顺序完成以下步骤' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:267 AssertionError: expected '请按以下步骤完成任务' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:283 AssertionError: expected '你的任务是' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:299 AssertionError: expected '任务说明' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:315 AssertionError: expected '请在后台完成以下任务' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:331 AssertionError: expected '按以下步骤原样执行' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
red:347 AssertionError: expected 'Follow these steps in order' to be 'Total sales by region and name the hi…' // Object.is equality
red:363 AssertionError: expected 'Please complete the following steps i…' to be 'Total sales by region and name the hi…' // Object.is equality
red:379 AssertionError: expected 'Do the following' to be 'Total sales by region and name the hi…' // Object.is equality
red:395 AssertionError: expected 'Your task' to be 'Total sales by region and name the hi…' // Object.is equality
red:411 AssertionError: expected 'Perform the following steps word for …' to be 'Total sales by region and name the hi…' // Object.is equality
red:427  Test Files  2 failed (2)
red:428       Tests  24 failed | 81 passed (105)
red:429    Start at  22:56:33
red:432 exit=1
green:5  Test Files  2 passed (2)
green:6       Tests  105 passed (105)
green:7    Start at  22:57:04
green:10 exit=0
reverse:43 AssertionError: expected '收到的任务调研员请按以下步骤完成任务' to be '收到的任务调研员按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:59 AssertionError: expected '收到的任务调研员请按以下步骤完成任务' to be '收到的任务调研员用 读取文件 找出风险。' // Object.is equality
reverse:75 AssertionError: expected '收到的任务Analyst请按以下步骤完成任务' to be '收到的任务Analyst按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:91 AssertionError: expected '收到的任务Analyst请按以下步骤完成任务' to be '收到的任务Analyst用 读取文件 找出风险。' // Object.is equality
reverse:107 AssertionError: expected '收到的任务Sales请按以下步骤完成任务' to be '收到的任务Sales按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:123 AssertionError: expected '收到的任务Sales请按以下步骤完成任务' to be '收到的任务Sales' // Object.is equality
reverse:139 AssertionError: expected 'Received taskResearcherPerform the fo…' to be 'Received taskResearcherTotal sales by…' // Object.is equality
reverse:155 AssertionError: expected 'Received taskResearcherPerform the fo…' to be 'Received taskResearcherUse Work on a …' // Object.is equality
reverse:171 AssertionError: expected 'Received taskAnalystPerform the follo…' to be 'Received taskAnalystTotal sales by re…' // Object.is equality
reverse:187 AssertionError: expected 'Received taskAnalystPerform the follo…' to be 'Received taskAnalystUse Work on a spr…' // Object.is equality
reverse:203 AssertionError: expected 'Received taskSalesPerform the followi…' to be 'Received taskSalesTotal sales by regi…' // Object.is equality
reverse:219 AssertionError: expected 'Received taskSalesPerform the followi…' to be 'Received taskSales' // Object.is equality
reverse:235 AssertionError: expected '请依次执行以下步骤' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:251 AssertionError: expected '请按顺序完成以下步骤' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:267 AssertionError: expected '请按以下步骤完成任务' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:283 AssertionError: expected '你的任务是' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:299 AssertionError: expected '任务说明' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:315 AssertionError: expected '请在后台完成以下任务' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:331 AssertionError: expected '按以下步骤原样执行' to be '按区域汇总销售额并指出最高的区域' // Object.is equality
reverse:347 AssertionError: expected 'Follow these steps in order' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:363 AssertionError: expected 'Please complete the following steps i…' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:379 AssertionError: expected 'Do the following' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:395 AssertionError: expected 'Your task' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:411 AssertionError: expected 'Perform the following steps word for …' to be 'Total sales by region and name the hi…' // Object.is equality
reverse:427  Test Files  2 failed (2)
reverse:428       Tests  24 failed | 81 passed (105)
reverse:429    Start at  22:57:21
reverse:432 exit=1
restored:4  ✓ tests/unit/shared/plainTaskGoal.test.ts (55 tests) 122ms
restored:5  ✓ tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx (50 tests) 1657ms
restored:7  Test Files  2 passed (2)
restored:8       Tests  105 passed (105)
restored:9    Start at  22:57:35
restored:13 exit=0
```

## 真实运行

### 未运行 · 2fed1706b7335591 [①] G1

按 r3 分工保留 step 2，未启动真实模型会话。三项都没有实机运行 ID、原始行号、审批记录或截图。无可比实机样本，无法估计收益。probe:1 输出 MISSING，仓库根目录仅执行一次规定探针。

- [ ] NOT_RUN ① G1 (0/2). Build unmodified main 84badde2663d7ee3c99552dff93ed02d1f251833 after the original fix. Use the mini runner, recipes, configured dogfood model and both fixtures (季度销售.xlsx, 项目周报.md) with the original ② zh/en prompts. Compare raw tool-bearing spawn_agent.task with Received task in View details to establish reproduction.
- [ ] NOT_RUN ② G1 (0/2). Repeat with the same inputs on delivered HEAD. Expect the helper name and one regional sales goal without tool names, absolute paths or requirement lists. Pair each SSE task with the visible section and screenshot.
- [ ] NOT_RUN ③ G1 (0/2). Use both files and ③ zh/en on delivered HEAD. Match two dispatched_task rows per session to both detail pages (risk and sales goals, 0/4 inspected). Restart on the same data and compare one reopened section per language for equality (0/2).
- [ ] NOT_RUN ①–③ screenshot self-check and UI naming review. Verify locale, names, approvals, wording and workbench card, retain raw run IDs, retry traces and screenshots per brief. Mini focus on tests/unit/shared and tests/renderer/sessionTask with both affected files must pass on delivered HEAD.
- [ ] NOT_RUN gates:fast / private-inputs / mini (probe MISSING). Run the full gate with the downstream inputs on delivered HEAD. Queue prompt gate and receipt pending.

## Screenshot self-check

- [ ] NOT_RUN ①–③。待 mini 逐页核对语言、标题、目标与重启前后文本。UI naming defects: 无真实会话可供判断。

## Siblings

MemberConversationView.tsx:569–570、698 的节点、委派与存档三路由组件测试覆盖。useRunWorkbenchModel.ts:499 仍读原文，仅待观察。

## Acceptance self-check

F 本地测试，全部命令预期退出 0。原六文件回归 195/195。目录命令覆盖 78 个完整文件，1052/1052（包含上述 105 项，未重复累计）。未使用筛选器。下列检查不代替 CI 或 mini。

```text
node scripts/tsc-tests-ratchet.mjs
ratchet:1 [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
ratchet:2 [tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
ratchet:3 exit=0
node node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit --pretty false
diagnostic:1 exit=0
npm run typecheck
type:3 > node node_modules/typescript7/bin/tsc --noEmit
type:5 exit=0
npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
regression:5  Test Files  6 passed (6)
regression:6       Tests  195 passed (195)
regression:14 exit=0
npx vitest run --maxWorkers=2 tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
focus:5  Test Files  78 passed (78)
focus:6       Tests  1052 passed (1052)
focus:14 exit=0
npx eslint src/shared/utils/plainTaskGoal.ts tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
lint:1 exit=0
node scripts/check-design-system.mjs
design:65 ✓ 设计系统门通过
design:66 exit=0
node scripts/check-copy.mjs
copy:7 [check-copy] ✓ 文案门通过
copy:8 exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt:2 exit=0
npm run build:web && npm run build:renderer
build:9   ✓ Web Server → dist/web/webServer.bundle.cjs (37058ms)
build:376 ✓ built in 1m 10s
build:377 exit=0
export E2E_SKIP_BUILD=1; export PLAYWRIGHT_BROWSERS_PATH=/tmp/member-r2/pw FONTCONFIG_FILE=/tmp/member-r2/fonts.conf E2E_DISABLE_VIDEO=1; npm run verify:browser-runtime && npm run test:swarm:e2e
browser:588 Running 34 tests using 1 worker
browser:1721   ✘   4 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (54.4s)
browser:2020   ✓   5 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (retry #1) (58.6s)
browser:3156     Expected: false
browser:3157     Received: true
browser:3161     > 275 |     expect(dispatch.skeletonVisible).toBe(skeletonVisible);
browser:3182   1 flaky
browser:3184   33 passed (16.3m)
browser:3188 Scans: 39; rules with violations: 5; violating nodes: 503.
browser:3199 exit=0
```

### 浏览器首次失败后通过

F 的 Web 与 renderer 预先构建，Playwright 复用同一构建，端口 23089。沿用 r2 临时 Chromium 148 与字体配置，诊断仍提示部分缓存及 ffmpeg 缺失。34 项中 33 项首轮通过，1 项不稳定，0 最终失败，0 跳过。chat-long-session-entry-wheel.spec.ts:275 首次分发滚轮时骨架屏仍可见，内置重试通过。未改超时、断言或快照。axe 五类共 503 个节点，较 r2 多 8 个，含重试的扫描结果未单独归因。恢复工作台套件生成的两张图片。浏览器套件只能证明其自身断言。

## 任务书缺什么、我假设了什么

本轮只做公开 step 1。稳定性目录外的 shared 提取器由成员详情渲染路径共用，故同时运行组件与六文件回归。冒号标题仅在去除顺序、方式、地点和任务指令词后不剩文字或数字时判为空泛，匹配只用于判断，具体工作保留原文。未覆盖的同义词仍可能漏判。无模型可见改动，未改提示、版本或回执。由收集器绑定最终 SHA。

### r3 ①② 原文（③–⑥ 见本文件 15、26–34 行）

```text
① First do one real delegated-task run on a fresh `origin/main` build and check whether "Received task" still shows tool names such as Read or ExcelAutomate. If it does, change it to plain language; if it does not reproduce, write that down and close the ticket. Expected gain: a user who clicks "View details" sees a task description they can understand — proven by the real runs below with the current [MINI PENDING] dogfood model, raw output and screenshots pasted.
   Baseline: run the ② scenario in both languages on the unmodified build, and paste the raw brief next to the visible section text.
② Detached helper, after the fix. Target: the helper-node source in `MemberConversationView`. Stage both files: `[MINI PENDING] fixture 季度销售.xlsx [MINI PENDING] fixture 项目周报.md`, with `workspace` set to the path printed by `[MINI PENDING] local verification start`. Send the ② prompt under Real runs. Open the detail page from the UI. The section shows the helper's name and one goal about totalling sales by region, with no tool name, absolute path or requirement list. Proof of path: the `spawn_agent` call in `run-N.sse` whose `task` contains `Read` or `ExcelAutomate`, plus the page assertion.
```

## Rework r3 · public CI follow-up (2027-01-01)

2fed1706b7335591 [①] measure · PR #5544。沿用上文 737–739、15、26–34 行原条款。启动时 fetch 的分支与本地 HEAD 均为 B = be76aa21e677949162e113c277432886bf5420d7，main = 84badde2663d7ee3c99552dff93ed02d1f251833。未合并 main。T = 0da3c041bc18ebb4a7b8acedcb30b0e120d16a21 只加测试。F = 1ea80cf5fd1d88422b6a4df979b2fbe5d8fe6238 修复展示路径。以下本地运行 ID 为 /tmp/member-ci 日志名，冒号后为原始行号，时间为 UTC。

## 验收条件对照

### 失败 · B 静态扫描

[Swarm smoke 53216115882](https://github.com/neo-cowork/code-agent/actions/runs/53216115882/job/164795926070) 测试类型检查已通过，内部文本门要求零新增。对照 [main 同一 job](https://github.com/neo-cowork/code-agent/actions/runs/53203590004/job/164756156037) 未出现该错误。两次 CI 扫描文件总数不同。只比较同一检查。

```text
164795926070:1156 [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
164795926070:2124 [internal-text-leak-gate] ✗ 1 un-allowlisted internal-text leak(s) detected in renderer/host-copy surfaces:
164795926070:2125   - src/renderer/components/features/expert/MemberConversationView.tsx:570 [rule=call_id] sample="{plainNode ? receivedTask(plainNode.task, name) : receivedTask(plainTask?.title, plainTask?.title ?? '', delegatedTaskGoal(sessionMessages, plainTask?.toolCallId))}"
164756156037:2112 [internal-text-leak-gate] ✓ scanned 1798 renderer files + 150 host-copy files; added roots: src/shared/i18n, src/shared/constants/backgroundTaskPreannounce.ts, src/host/services/sessionAutomation/sessionAutomationService.ts, src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts (63 allowlisted hit(s), 0 new leaks) + 4 legacy dynamic surfaces + 7 exits × zh/en passed.
```

### 通过 · F

- [x] ④ tests/unit/shared/plainTaskGoal.test.ts:67–107 原输入与期望不变，完整文件 55/55，target:4。提取器未改。
- [x] ⑤ tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx:83–96、115–131、133–170。全文件 50 → 52 项，target:5。新增两种语言的查找测试。前一调用要求核对库存，匹配的 call_privateLookup7F3 指向三步销售任务。两种语言均按预期显示标题和「按区域汇总销售额并指出最高的区域」或「Total sales by region and name the highest region.」，完整区域无该 ID。保留节点、存档与委派的原有回退断言。
- [x] ⑥ 历史三路负控见 66–108 行。本轮新增原始 ID 注入负控如下。

## 反向变异

2027-01-01 23:36:43–23:38:52。B → F 同门 `npm run gate:internal-text-leak` 的该处新增命中 1 → 0。T → F 双语固定输入显示原始 ID 的页面 0/2 → 0/2。静态报警不能证明用户看见 ID。以 cp 备份 F 源码，临时在目标区域直接渲染 `{plainTask?.toolCallId}`，injected 命中 1，mutant 两个新用例均显示 ID，连同原委派断言共 18 项失败。用 cp 恢复并以 cmp 核对，再跑完整门和两个完整文件。动态扫描只在静态通过后运行。

```text
npm run gate:internal-text-leak
npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
target additionally used --reporter=default --reporter=json --outputFile.json=/tmp/member-ci/results.json
red:24 [internal-text-leak-gate] ✗ 1 un-allowlisted internal-text leak(s) detected in renderer/host-copy surfaces:
red:25   - src/renderer/components/features/expert/MemberConversationView.tsx:570 [rule=call_id] sample="{plainNode ? receivedTask(plainNode.task, name) : receivedTask(plainTask?.title, plainTask?.title ?? '', delegatedTaskGoal(sessionMessages, plainTask?.toolCallId))}"
red:27 exit=1
before:5  Test Files  2 passed (2)
before:6       Tests  107 passed (107)
before:7    Start at  23:37:13
before:10 exit=0
injected:24 [internal-text-leak-gate] ✗ 1 un-allowlisted internal-text leak(s) detected in renderer/host-copy surfaces:
injected:25   - src/renderer/components/features/expert/MemberConversationView.tsx:570 [rule=call_id] sample="{plainTask?.toolCallId}"
injected:27 exit=1
mutant:31 AssertionError: expected '收到的任务call_privateLookup7F3销售汇总按区域汇总销售…' not to contain 'call_privateLookup7F3'
mutant:33 Expected: "call_privateLookup7F3"
mutant:34 Received: "收到的任务call_privateLookup7F3销售汇总按区域汇总销售额并指出最高的区域"
mutant:130 AssertionError: expected 'Received taskcall_privateLookup7F3Sal…' not to contain 'call_privateLookup7F3'
mutant:132 Expected: "call_privateLookup7F3"
mutant:133 Received: "Received taskcall_privateLookup7F3Sales summaryTotal sales by region and name the highest region."
mutant:199  Test Files  1 failed | 1 passed (2)
mutant:200       Tests  18 failed | 89 passed (107)
mutant:201    Start at  23:38:02
mutant:204 exit=1
green:24 [internal-text-leak-gate] ✓ scanned 1797 renderer files + 148 host-copy files; added roots: src/shared/i18n, src/shared/constants/backgroundTaskPreannounce.ts, src/host/services/sessionAutomation/sessionAutomationService.ts, src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts (63 allowlisted hit(s), 0 new leaks) + 4 legacy dynamic surfaces + 7 exits × zh/en passed.
green:25 exit=0
target:4  ✓ tests/unit/shared/plainTaskGoal.test.ts (55 tests) 174ms
target:5  ✓ tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx (52 tests) 1857ms
target:7  Test Files  2 passed (2)
target:8       Tests  107 passed (107)
target:9    Start at  23:38:41
target:13 exit=0
```

## 真实运行

### 未运行 · G1

本轮按分工未启动 Neo 模型会话。无实机 ID、原始派活、审批记录或可比页面，不能计算真实改善率。probe:1 为 MISSING，仓库根目录按规定仅探测一次。

- [ ] NOT_RUN ① G1 (0/2). Build unmodified main 84badde2663d7ee3c99552dff93ed02d1f251833 after the original fix. Use the mini runner, recipes, configured dogfood model, 季度销售.xlsx and 项目周报.md with both original ② prompts. Compare raw tool-bearing spawn_agent.task with Received task in View details to establish reproduction.
- [ ] NOT_RUN ② G1 (0/2). Repeat on delivered HEAD with the same inputs. Pair each SSE task with the visible section and screenshot. Expect the helper name and one regional sales goal without tools, absolute paths or lists.
- [ ] NOT_RUN ③ G1 (0/2). Both files, original ③ zh/en prompts on delivered HEAD. Pair two dispatched_task rows per session with both detail pages (risk and sales goals, 0/4 inspected). Restart on the same data and expect identical text on one reopened page per language (0/2).
- [ ] NOT_RUN ①–③ screenshot and UI naming self-check. Confirm locale, names, approvals, wording and workbench card. Keep commands, model, run IDs, raw transcripts, retries and screenshots. Mini focus on tests/unit/shared and tests/renderer/sessionTask with both affected files must pass on delivered HEAD.
- [ ] NOT_RUN gates:fast / private-inputs / mini (probe MISSING). Full downstream verification on delivered HEAD and queue prompt gate pending.

## Screenshot self-check

- [ ] NOT_RUN ①–③ 待 mini。UI naming defects: 未观察真实界面，无法评价可见名称。

## Siblings

MemberConversationView.tsx:468 在 JSX 外查找提示。570–571 行节点仍优先读原任务，委派只接收标题和已提取的目标。存档路径 699 行未动。useRunWorkbenchModel.ts:499 按范围仅在 mini 观察。

## Acceptance self-check

F 本地运行，预期全部退出 0。全目录结果包含 107 项目标测试，不重复累计。CI 仅证明对应步骤，本轮因目录检查失败未推送，无 F 的远端运行 ID。

### 首轮失败

```text
npx vitest run --maxWorkers=2 tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
focus:10  FAIL  tests/unit/shared/firstWakeSuggestionsFence.test.ts > firstWakeSuggestionsFence — linear parser & stripper > runs in linear time (< 10ms) on 16k spaces and 1 MiB adversarial inputs
focus:11 AssertionError: expected 110.92672500000003 to be less than 100
focus:12  ❯ tests/unit/shared/firstWakeSuggestionsFence.test.ts:134:22
focus:15     134|     expect(dtOneMib).toBeLessThan(100);
focus:24       Tests  1 failed | 1053 passed (1054)
focus:32 exit=1
```

1 MiB 样例断言上限为 100 ms。未动测试、阈值或实现。浏览器结束后按原命令完整复跑，再串行复跑。三轮均失败，详见下方。

### 公共检查

```text
node scripts/tsc-tests-ratchet.mjs
ratchet:1 [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
ratchet:2 [tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
ratchet:3 exit=0
npm run typecheck
type:3 > node node_modules/typescript7/bin/tsc --noEmit
type:5 exit=0
npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
regression:5  Test Files  6 passed (6)
regression:6       Tests  195 passed (195)
regression:14 exit=0
npx eslint src/renderer/components/features/expert/MemberConversationView.tsx tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
lint:1 exit=0
node scripts/check-design-system.mjs
design:65 ✓ 设计系统门通过
design:66 exit=0
node scripts/check-copy.mjs
copy:7 [check-copy] ✓ 文案门通过
copy:8 exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt:2 exit=0
npm run build:web && npm run build:renderer
build:9   ✓ Web Server → dist/web/webServer.bundle.cjs (15669ms)
build:376 ✓ built in 21.49s
build:377 exit=0
export E2E_SKIP_BUILD=1 PLAYWRIGHT_BROWSERS_PATH=/tmp/member-r2/pw FONTCONFIG_FILE=/tmp/member-r2/fonts.conf E2E_DISABLE_VIDEO=1; npm run verify:browser-runtime && npm run test:swarm:e2e
browser:588 Running 34 tests using 1 worker
browser:1729   ✘   4 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (57.8s)
browser:2030   ✓   5 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (retry #1) (56.9s)
browser:3173     Expected: false
browser:3174     Received: true
browser:3178     > 275 |     expect(dispatch.skeletonVisible).toBe(skeletonVisible);
browser:3199   1 flaky
browser:3201   33 passed (16.1m)
browser:3205 Scans: 39; rules with violations: 5; violating nodes: 503.
browser:3216 exit=0
```

浏览器使用 F 刚完成的构建，端口 26917，沿用临时 Chromium 148 与字体，诊断提示缓存不全和 ffmpeg 缺失。34 项中 33 项首次通过，长会话滚轮测试首次骨架屏可见，内置重试通过，0 最终失败，0 跳过。axe 报告五类共 503 个节点。恢复工作台测试写出的两张图片。

### 未解决的公开失败 · 2027-01-02 UTC

F 无代码改动。rerun 为原命令，serial 为第二次重试，固定 CPU 4 并关闭文件并行。两次均保留 78 个完整文件，1054 项（含 107 项目标测试，较上一轮增加 2），均 1053 通过，1 失败，0 跳过。

```text
npx vitest run --maxWorkers=2 tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
rerun:10  FAIL  tests/unit/shared/firstWakeSuggestionsFence.test.ts > firstWakeSuggestionsFence — linear parser & stripper > runs in linear time (< 10ms) on 16k spaces and 1 MiB adversarial inputs
rerun:11 AssertionError: expected 293.34637900000007 to be less than 100
rerun:12  ❯ tests/unit/shared/firstWakeSuggestionsFence.test.ts:134:22
rerun:15     134|     expect(dtOneMib).toBeLessThan(100);
rerun:23  Test Files  1 failed | 77 passed (78)
rerun:24       Tests  1 failed | 1053 passed (1054)
rerun:32 exit=1
taskset -c 4 npx vitest run --maxWorkers=2 tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx --no-file-parallelism
serial:10  FAIL  tests/unit/shared/firstWakeSuggestionsFence.test.ts > firstWakeSuggestionsFence — linear parser & stripper > runs in linear time (< 10ms) on 16k spaces and 1 MiB adversarial inputs
serial:11 AssertionError: expected 202.16283299999998 to be less than 100
serial:12  ❯ tests/unit/shared/firstWakeSuggestionsFence.test.ts:134:22
serial:15     134|     expect(dtOneMib).toBeLessThan(100);
serial:23  Test Files  1 failed | 77 passed (78)
serial:24       Tests  1 failed | 1053 passed (1054)
serial:32 exit=1
git diff --exit-code origin/main HEAD -- tests/unit/shared/firstWakeSuggestionsFence.test.ts src/shared/utils/firstWakeSuggestionsFence.ts
exit=0
```

compare:1 表明两个文件与 main 相同，未在 main 本地测时。复查 B 的 GitHub run 53216115882 已结束，失败 job 为 164795926070。F 没有远端 CI，未声称 main 有相同超时。重试额度用尽，按硬门保留本地提交，未推送或修改 PR。step 2 尚未交接。

## 任务书缺什么、我假设了什么

收到的任务在 renderer 的 MemberConversationView 渲染，故在稳定性目录外修改该组件和对应测试，回归范围见上方六个原文件。组件 784 → 785 行，测试 154 → 172 行。只将查找提前，未改工具定义、模型输入、提示、回执、存储、门禁或基线。未改范围外性能实现。

## Public verification after #5569 · 2027-01-02

2fed1706b7335591 [①] measure · PR #5544。原文见 737–739、15、26–34 行。日志 ID 为 /tmp/member-5569 下的文件名，冒号后为原始行号。先核对远端 be76aa21e677949162e113c277432886bf5420d7 和本地 b0e02032fcc75dc6a13134d87ffb260f725bcb30（B）。git fetch origin main 后确认 [#5569](https://github.com/neo-cowork/code-agent/pull/5569) 正是 d91ba61a245b10f4ed2c06c66cbcfbf306d70230。git merge --no-edit origin/main 得到 M = 74c17320bf5eea9a19d53f2faa86a875b2c412f3。两父提交即 B 和上述 main。M 的解析器和对应测试与该 main 相同，本单四个源码及测试文件与 B 相同。

## 验收条件对照

### 失败 · 合并前

B 的代码版本 1ea80cf5fd1d88422b6a4df979b2fbe5d8fe6238，原始日志见 832、892、900 行。firstWakeSuggestionsFence.test.ts:134 预期 1 MiB 输入耗时低于 100 ms。保留之前三次失败，未复跑旧环境。

```text
focus:11 AssertionError: expected 110.92672500000003 to be less than 100
rerun:11 AssertionError: expected 293.34637900000007 to be less than 100
serial:11 AssertionError: expected 202.16283299999998 to be less than 100
```

### 通过 · 合并后

M，01:13:45 UTC 起 67.35 秒，原双 worker 命令通过 78 文件 1056/1056，之前为 1053/1054。该范围仅上游测试文件增加两例（12 → 14）。完整 234 行，150 行仍为 100 ms 上限，未输出单例耗时。
- [x] ④⑤ M，完整目标文件 55 + 52 = 107，已计入目录总数。沿用 761–763 行输入和预期，双语均正确选择销售目标，未显示查找 ID。原六文件回归单独运行。组件 785 行，提取器 121 行，单测 133 行，组件测试 172 行。
- [x] ⑥ 见下方历史负控和本轮恢复态复核。

## 反向变异

旧渲染及提取器见 66–108 行。F 的注入详见 765–800 行，injected:25 为 `[rule=call_id] sample="{plainTask?.toolCallId}"`，mutant:200 为 `Tests  18 failed | 89 passed (107)`。M 未重新注入，使用相同修复代码复核下方完整动态门和目标测试。

## 真实运行

### 未运行 · G1

未启动实机模型，无运行 ID、审批卡、原始记录或截图。实机前后可比页面为 0，改善率不可计算。仓库根目录只执行一次指定探针，probe:1 为 MISSING。

- [ ] NOT_RUN ① G1 (0/2) [MINI PENDING]. Build unmodified main d91ba61a245b10f4ed2c06c66cbcfbf306d70230 after the original fix. Use the mini runner, recipes, configured dogfood model, 季度销售.xlsx and 项目周报.md with both original ② prompts. Compare tool-bearing spawn_agent.task and visible Received task to establish reproduction.
- [ ] NOT_RUN ② G1 (0/2) [MINI PENDING]. Repeat on delivered HEAD. Click View details. Pair the SSE task with the section and screenshot. Expect the helper name and one regional sales goal without tool names, absolute paths or lists.
- [ ] NOT_RUN ③ G1 (0/2) [MINI PENDING]. Use both files and ③ zh/en on delivered HEAD. Match two dispatched_task rows to both pages per run (risks and sales, 0/4 inspected). Restart each data directory and verify identical text on one reopened page (0/2).
- [ ] NOT_RUN ①–③ [MINI PENDING]. Separate zh/en outputs, verify locale first, apply original routing and retry limits. Record model, commands, build IDs, approvals, raw traces, screenshot self-check and UI naming defects including workbench. Mini focus covering both directories and target files must pass.
- [ ] NOT_RUN gates:fast / private-inputs / mini [MINI PENDING]. Probe MISSING. Verify the full gate on delivered HEAD. Prompt gate and receipt remain with the queue.

## Acceptance self-check

M 本地命令均要求退出 0，摘要如下。CI 仅证明对应任务，后续 CI 状态单列在 PR。

```text
npx vitest run --maxWorkers=2 tests/unit/shared tests/renderer/sessionTask tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
focus:6       Tests  1056 passed (1056)  focus:14 exit=0
npm run gate:internal-text-leak
gate:24 [internal-text-leak-gate] ✓ scanned 1798 renderer files + 150 host-copy files; added roots: src/shared/i18n, src/shared/constants/backgroundTaskPreannounce.ts, src/host/services/sessionAutomation/sessionAutomationService.ts, src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts (63 allowlisted hit(s), 0 new leaks) + 4 legacy dynamic surfaces + 7 exits × zh/en passed.  gate:25 exit=0
node scripts/tsc-tests-ratchet.mjs
ratchet:1 [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0  ratchet:3 exit=0
npm run typecheck
type:3 > node node_modules/typescript7/bin/tsc --noEmit  type:5 exit=0
npx vitest run --maxWorkers=2 tests/unit/shared/plainTaskGoal.test.ts tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx
target:6       Tests  107 passed (107)  target:10 exit=0
npx vitest run --maxWorkers=2 tests/renderer/components/memberConversationView.test.tsx tests/renderer/components/memberConversationView.duration.test.tsx tests/renderer/components/memberConversationView.standby.test.tsx tests/renderer/components/internalTextExitMatrix.test.tsx tests/renderer/components/teamRecordPanel.test.tsx tests/unit/services/commandCenter/relayedInputArchive.test.ts
regression:6       Tests  195 passed (195)  regression:14 exit=0
npx eslint src/renderer/components/features/expert/MemberConversationView.tsx tests/renderer/sessionTask/memberViewDispatchedGoal.test.tsx src/shared/utils/plainTaskGoal.ts tests/unit/shared/plainTaskGoal.test.ts
lint:1 exit=0
node scripts/check-design-system.mjs
design:65 ✓ 设计系统门通过  design:66 exit=0
node scripts/check-copy.mjs
copy:7 [check-copy] ✓ 文案门通过  copy:8 exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json  receipt:2 exit=0
npm run build:web && npm run build:renderer
build:9   ✓ Web Server → dist/web/webServer.bundle.cjs (16657ms)  build:376 ✓ built in 25.09s  build:377 exit=0
export E2E_SKIP_BUILD=1 PLAYWRIGHT_BROWSERS_PATH=/tmp/member-r2/pw FONTCONFIG_FILE=/tmp/member-r2/fonts.conf E2E_DISABLE_VIDEO=1; npm run verify:browser-runtime && npm run test:swarm:e2e
browser:3175–3176 Expected: false / Received: true  browser:3180 > 275 | expect(dispatch.skeletonVisible).toBe(skeletonVisible);
browser:3231  1 failed  browser:3233  33 passed (17.4m)  browser:3248 exit=1
browser2:1656  skeletonVisible: false,  browser2:1664 gap=1201
browser2:2773  34 passed (15.7m)  browser2:2777 Scans: 39; rules with violations: 5; violating nodes: 507.  browser2:2788 exit=0
```

M 预先构建 Web 和 renderer。首次 browser 端口 31596，chat-long-session-entry-wheel.spec.ts:275 两次均错过骨架屏前窗口。原命令完整复跑 browser2 端口 33283，滚轮间距 1201 ≥ 600，34/34 无跳过。两次均用原临时 Chromium 148 和字体，诊断提示缓存不完整。未改计时或阈值，已恢复两张工作台截图。axe 报告仍有五类问题。

## 任务书缺什么、我假设了什么

沿用上文组件渲染与共享提取器跨目录原因，六文件回归范围见命令。仅合入上游并补证，无本单新增模型可见变更。未改版本或回执。G1、截图自检及工作台 UI naming defects 仍待 mini。Cloud 不写最终绑定行。
