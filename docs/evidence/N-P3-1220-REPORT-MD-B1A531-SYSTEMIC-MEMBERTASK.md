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
