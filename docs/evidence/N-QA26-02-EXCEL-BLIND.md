# N-QA26-02-EXCEL-BLIND

- 调研快照 `2fb79fd2906472d925b18849926333b365353f0d`。实际基线为 fetch 后的 `origin/main`，`c28f9579136dc4ca913b4befc68a37386861d0bf`。
- 被测代码提交 `96196c2570770955e6666a12692b21c4ad90f375`。后续提交补交本证据。
- **证据档位** static-contract、hermetic-protocol、fault-injection。运行实际 loader、ExcelJS、公式引擎与产物判题。模型请求发送给进程内确定性替身。

## 验收条件对照

专项命令如下。在临时 HOME 和 TMPDIR 中执行，Vitest 在同一临时根内隔离应用数据。

```sh
npx vitest run tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts
```

| 验收 | 预期 | 实测 |
| --- | --- | --- |
| AC-1 | 示例可填表，同一盲测指令轮换三份输入 | 示例 1/1 通过。loader 读出 10 道清理后的题面。结果模式捕获到 1 条去重后的盲测指令、3 个独立且事后回收的工作区。每轮开始仅有输入文件，H3:H5 均为空。 |
| AC-2 | 分别核对三份工作簿的 H3:H5，公式能根据替换后的输入重算，目标外内容须保留 | 从原配对答案工作簿读取目标区，确定性求解 3/3 匹配。用独立 openpyxl 读取得到任务指定的三组序列。合法公式初算加换输入重算 3/3 通过。每行换赢家且替换列标题。修改目标外 D3 的 3/3 被拦为 `outside-target`。判题比较工作表名称、合并区以及目标外单元格的内容、样式和批注。 |
| AC-3 | 固定复制只中第一份，缺产物、原样提交、错文件或工作表均失败 | 固定写 DAD 为 `pass / wrong-values / wrong-values`。缺产物和文件名错误各 3/3 为 `missing-artifact`，原样另存 3/3 为 `wrong-values`，目标工作表被改名 3/3 为 `wrong-sheet`。 |
| AC-4 | 在模型请求边界读取实际 loader 题面，区分常量与可重算公式，保留题库配对校验 | 新增 12 条测试含 31 次工作簿判定，8 次按预期通过，23 次按预期被拦。公式模式下直接写入正确值 3/3 为 `formula-required`，常量公式 3/3 为 `wrong-recalculation`。现有配对测试 16 条通过。 |

独立基线对照使用已在环境中的 openpyxl。按原文件名配对，从每份 input 和 answer 的 Sheet1 各读取 H3:H5，比较原样提交及固定 DAD。原样对照依次为 `False / False / False`，固定复制对照为 `True / False / False`。基线的通用离线读表脚本在输入读取成功后直接设置 `pass`，所以读表成功无法区分这两种提交。

```sh
python - <<'PY'
from openpyxl import load_workbook
from pathlib import Path
directory = Path('benchmarks/excel-benchmark/selected_10/59196')
for variant in range(1, 4):
    def read(kind):
        file = directory / f'{variant}_59196_{kind}.xlsx'
        cells = load_workbook(file, data_only=True)['Sheet1']['H3:H5']
        return [row[0].value for row in cells]
    expected = read('answer')
    print(variant, read('input') == expected, list('DAD') == expected)
PY
```

## 反向变异

1. 临时把题库 YAML 替换为基线文件，执行 `npx vitest run tests/unit/testing/excel59196.test.ts -t 'loads ten|fresh input'`，验证测试能发现原题面的答案泄漏。过程中测试套件和评分器沿用本提交。
2. 还原 YAML 后，临时删除评分器的 `wrong-recalculation` 比较，执行 `npx vitest run tests/unit/testing/excel59196.test.ts -t 'wrap the correct'`。常量公式全部误判通过，负例断言随即失败。
3. 还原评分器并重跑专项命令，三份文件共 28 条通过，0 失败，0 跳过。

```text
AssertionError: expected '打开 test-59196.xlsx。\n我需要一个公式，在 H 列(H3…' not to match /预期|例如|示例/u
Tests  2 failed | 10 skipped (12)
AssertionError: expected [ 'pass', 'pass', 'pass' ] to deeply equal [ 'wrong-recalculation', …(2) ]
Tests  1 failed | 11 skipped (12)
Test Files  3 passed (3)
Tests  28 passed (28)
```

## Acceptance self-check

- `npm run typecheck` 通过，退出 0。提交钩子检查通过。原有配对逻辑与工作簿文件保持原样。
- `npm run gates:fast` 在 `inputs` 退出 1。原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=0f2d3bd8-b62b-473b-b94b-47ed2ae2b096`。Cloud 缺少 `code-agent-private-archive/eval` 及其中的答案和分组清单，后续快门格未执行。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。由队列管理此回执。
- UI、渲染和交互路径无变更，Playwright E2E 不适用。无付费模型、外部消息或社区数据执行依赖。LibreOffice 无头探测超时且未产出结果，已回收探测进程。最终公式验证使用本地 Node 引擎。

## 任务书缺什么、我假设了什么

- 实际基线中有 8 道题带「预期」答案或公式，另有 1 道带随日期变化的示例。保留全部 9 道的训练材料。
- 59196 原输入已预填 H3。盲测在临时副本中清空 H3:H5，并要求另存 `result.xlsx`。示例组使用第 1 份输入。结果和公式是盲测组的两种提交模式。
- 公式模式覆盖该题的本地引擎可计算公式，包括已有答案使用的横向 INDEX/MATCH/MAX。引擎不支持的 Excel 函数会得到判题失败。
- 首次 `npm ci --replace-registry-host=always` 因 NuGet DNS 返回 `getaddrinfo EAI_AGAIN api.nuget.org`。使用 `ONNXRUNTIME_NODE_INSTALL=skip npm ci --replace-registry-host=always` 完成安装。ONNX 可选下载与本专项无关。

## PR #5427 返修复验（Actions job 160653744644）

本次 fetch 的 origin/main 仍为 `c28f9579136dc4ca913b4befc68a37386861d0bf`。从原分支头 `34a1fe7c33a62e993cb8393ac50c070952fe889e` 复现，被测代码提交为 `14bd2af256b2d7b4c82d6be077aeb9222a14dfbd`。只给返回文件名的三个回调标注 `string`。保留原负例、断言和零错误基线。证据档位为 static-contract、hermetic-protocol、fault-injection。

### 反向变异复验

直接使用未标注返回类型的原分支头作为负对照。执行 `node node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit --pretty false` 退出 1，仅报以下三处。修复后运行 `CI=true node scripts/tsc-tests-ratchet.mjs`，使用相同配置和引擎，退出 0。

```text
tests/unit/testing/excel59196.test.ts(101,20): error TS7024: Function implicitly has return type 'any' because it does not have a return type annotation and is referenced directly or indirectly in one of its return expressions.
tests/unit/testing/excel59196.test.ts(103,21): error TS7024: Function implicitly has return type 'any' because it does not have a return type annotation and is referenced directly or indirectly in one of its return expressions.
tests/unit/testing/excel59196.test.ts(108,24): error TS7024: Function implicitly has return type 'any' because it does not have a return type annotation and is referenced directly or indirectly in one of its return expressions.
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
```

### 验收条件复跑

在临时 HOME、TMPDIR、XDG_DATA_HOME 下执行 `npx vitest run tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts`。原表四项预期均满足。

```text
Test Files  3 passed (3)
Tests  28 passed (28)
```

- AC-1 示例 1/1 通过。loader 读出 10 题，结果盲测 1 条指令、3 个仅含输入的独立工作区。
- AC-2 H3:H5 按原配对判定，结果和可重算公式各 3/3 通过，越界改写 3/3 被拒。
- AC-3 固定复制仅首份通过。缺产物、错文件名、未改输入、错工作表各拒绝 3/3。
- AC-4 模型请求及判题相关 12 条、配对相关 16 条，失败和跳过均为 0。公式模式直接写值和包装常量各拒绝 3/3。

### 交付检查

- `npm run typecheck`、`git diff --check` 均退出 0。提示词无增量，按上文命令解析出的回执路径不变。未运行提示词评测或编辑回执。无 UI 改动，Playwright 不适用。
- `npm run gates:fast` 退出 1，原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=88c099fd-93ba-457d-b01f-a7d280d30d63`。Cloud 仍缺上文私档，inputs 失败，余下 11 项未运行，待下游补验。
- npm 安装再次遇到 NuGet DNS 错误，沿用上文 ONNX 可选下载处理后安装成功。提交钩子报告缺少 gitleaks 和敏感字符串哈希配置，这两项扫描未执行。

## PR #5427 依赖门返修（Actions job 160717620585）

从指定分支头 `403757567a7b5122b1fc878231587cc660fbff8d` 续修，代码提交 `ada494e1689b349d47f91e2a6a6bf40d10fd55d0`。快门要求包含基线，合入本次 fetch 的 `origin/main`（`cf373bb54f4a578d77ac69defe6a11899f952011`）后在 `e93c0ac3346480b033ef5a7686a709f58fba99d3` 复验。证据档位为 static-contract、hermetic-protocol、fault-injection。

### 反向变异复验

以原分支头为负对照。修复前后均运行 `node scripts/knip-dependency-gate.mjs`。原评分器位于扫描区外，退出 1。将评分器移至 `tests/helpers/excel59196.ts`，由原测试直接导入。通过本地 require 加载公式引擎，初算和换输入重算继续调用同一实现。门、基线、依赖清单和断言均未改动。

```text
[knip-dependency-gate] ✗ 有 1/163 个已声明包解析不出消费方；不能当作没问题：
  - xlsx-calc
[knip-dependency-gate] ✓ 依赖维度 0 处，档位 0 处错档（声明 163 包，运行时非 bundle 9 包，消费解析 163/163 包·12367 文件，knip 豁免 2 项均在册）
```

### 验收条件复跑

在临时 HOME、TMPDIR 和 XDG_DATA_HOME 下运行 `npx vitest run tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts --reporter=verbose`。合入主线前后均为 3 文件、28 通过、0 失败、0 跳过。

| 验收 | 预期和观察 |
| --- | --- |
| AC-1 | 10 道盲测题面通过 loader 检查，示例组 1/1 通过。结果盲测只收到 1 条去重指令，3/3 工作区仅有清空目标区的输入且均已回收。 |
| AC-2 | 用 Python zipfile 和 ElementTree 独立读取三份答案 Sheet1 的 H3:H5，顺序与工单一致。结果和换输入重算的公式各通过 3/3，改写 D3 被判 outside-target 3/3。 |
| AC-3 | 固定 DAD 得到 pass / wrong-values / wrong-values。缺产物和错文件各 3/3 为 missing-artifact，原样输入 3/3 为 wrong-values，错表 3/3 为 wrong-sheet。 |
| AC-4 | 12 条模型请求和判题测试、16 条配对测试全部通过。公式模式直接交值 3/3 为 formula-required，常量公式 3/3 为 wrong-recalculation。 |

### 交付复核

- `npm run gates:fast` 在 inputs 退出 1。合入前回执为 `4b3e1e0d-e0cf-45b2-9214-6373a96d3912`。合入后原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=9e9798a2-e7e9-4d8c-98c0-9e4c8321d05d`。Cloud 缺少 `code-agent-private-archive/eval` 下的配对答案和 `eval-splits.json`，后续 11 项未执行，保留草稿待下游补验。
- 返修未改模型可见内容。按上文命令解析的提示词回执路径不变，未运行提示词评测或写入回执。相对主线无 UI 或交互改动，Playwright 不适用。仅用本地测试模型。提交钩子缺 gitleaks 和敏感字符串哈希配置，两项扫描未执行。
- `npm run typecheck`、`git diff --check origin/main...HEAD` 均退出 0。
- `CI=true node scripts/tsc-tests-ratchet.mjs` 合入前后均退出 0，输出 `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`。
