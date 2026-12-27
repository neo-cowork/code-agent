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

## Rework r1 (2026-12-26)

从指定的 `6ae1793c21ef6cdb91721be44cdd6d3042344c5e` 续修。按快门基线要求合入 fetch 得到的 `origin/main`（`22d23ad8b856a0e53682ebb0aeef059a94531059`），合入后基线 `0bb22f2b86f3f10982b4d54d6c24f931de6eb959`。被测代码提交 `035e77465ad782511a10ff8290640ab06c15a557`。此前的 TS7024 和依赖消费问题与本次故障不同。旧回归直接调用适配器，未覆盖 YAML 中固定复制的 setup。

### 验收条件对照

证据档位为 static-contract、hermetic-protocol、fault-injection。下列 Vitest 使用临时 HOME、TMPDIR、XDG_DATA_HOME 和 CODE_AGENT_DATA_DIR。没有外部消息或付费模型调用。

```sh
npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.runner.test.ts tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts tests/unit/testing/testRunner.parallel.test.ts tests/unit/testing/evalCiReport.test.ts tests/scripts/evalConfigIsolation.test.ts
```

| 条款 | 预期与实测 |
| --- | --- |
| AC-1 / G1 | 10 题保留原 ID，9 份训练材料仍可按 ID 检索，59196 示例通过 1/1。默认结果与公式模式各 1 条去重指令、各 3 次独立请求。逐份比对 Sheet1!D2:G5 与原始输入，顺序匹配且每组 3 个不同矩阵。6/6 目录只有 test-59196.xlsx，18/18 目标单元格为空。 |
| AC-2 | 原配对工作簿判题，结果 3/3、公式初算及替换输入后重算 3/3 通过。目标外改动 3/3 为 outside-target。下方另列单源格实验。 |
| AC-3 | 固定复制 DAD 仅第 1 份通过，第 2、3 份均为 wrong-values。丢产物与错文件名各 3/3 为 missing-artifact，未改输入和错表各 3/3 分别为 wrong-values 和 wrong-sheet。 |
| AC-4 / G2 | 入口测试 2 条通过。临时仓库复制原 YAML 与三个原始 input，临时答案侧只声明 max_turns，正常经过 loadAllTestSuites、私档合并、TestRunner.runAll、setup 和 sendMessage。入口测试只观测请求。另由原 12 条回归覆盖示例和判题，公式模式直接写值与常量公式各拒绝 3/3。原配对回归 16 条通过。 |

同名回放用上轮同名文件作哨兵，两种模式都保持其内容不变。6 个本轮目录全部回收，其中隔离执行工厂的 3 次 cleanup 精确对应本轮三个目录。

单源格实验在内存中用独立的逐列比较求最大值，修改一个非赢家使其超过原最大值，清除缓存再计算，要求结果既改变又等于新赢家的第 2 行标题。

```sh
node <<'JS'
const X=require('xlsx'), calc=require('xlsx-calc'), assert=require('node:assert/strict');
for (let i=1;i<=3;i++) {
  const book=X.readFile('benchmarks/excel-benchmark/selected_10/59196/'+i+'_59196_input.xlsx');
  const s=book.Sheets.Sheet1, cols=[...'DEFG'];
  const winner=()=>cols.reduce((a,b)=>s[a+3].v>=s[b+3].v?a:b);
  const before=winner(), next=cols.find(c=>c!==before);
  s.H3={t:'s',f:'INDEX(D2:G2,1,MATCH(MAX(D3:G3),D3:G3,0))'};
  calc(book);
  const first=s.H3.v;
  assert.equal(first,s[before+2].v);
  s[next+3].v=s[before+3].v+1;
  delete s.H3.v;
  calc(book);
  assert.equal(s.H3.v,s[winner()+2].v);
  assert.notEqual(first,s.H3.v);
  console.log(i,next+'3 -> '+winner()+'2 -> H3 OK');
}
JS
```

```text
1 D3 -> D2 -> H3 OK
2 E3 -> E2 -> H3 OK
3 D3 -> D2 -> H3 OK
```

### 反向变异

在合入基线先加入口测试，执行 `npx vitest run --maxWorkers=2 tests/unit/testing/excel59196.runner.test.ts`。修复后用备份换回旧 YAML 的固定 cp 再执行同一命令，两次均收到仅 1 份且 H3 已填的工作簿。通过 EXIT trap 从修复版备份复制还原，cmp 确认一致后复跑。

```text
 FAIL  tests/unit/testing/excel59196.runner.test.ts > runs loaded 59196 setup at sendMessage (values)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > runs loaded 59196 setup at sendMessage (formulas)
AssertionError: expected [ [ 'D', null, null ] ] to deeply equal [ [ null, null, null ], …(2) ]
 Test Files  1 failed (1)
      Tests  2 failed (2)
 Test Files  7 passed (7)
      Tests  42 passed (42)
```

### Acceptance self-check

- 本地首次上述 7 文件以 `--maxWorkers=2` 与类型检查并行运行，`Tests  6 failed | 36 passed (42)`。调度耗时断言为 `AssertionError: expected 630 to be less than 420`，4 个报告子进程触及 30 秒超时，配置隔离用例在约 60 秒未得到预期诊断。等待重任务结束，启用临时 NODE_COMPILE_CACHE，以单 worker 和原超时、原断言复跑，7 文件 42 通过、0 失败、0 跳过。
- `npm run typecheck` 退出 0。`CI=true node scripts/tsc-tests-ratchet.mjs` 输出 `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`。ESLint 定向检查 0 错误，5 个警告中新增的两处非空断言已改为显式检查。原 TestRunner 三处存量警告未改。未复跑 ESLint。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/f21947130e121c01b69f9370983f66f4729971d05b6d584c06b04d730af7c2fb.json`。提示词评测和回执写入留给队列。
- `npm run gates:fast` 退出 1。原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=eff76991-d7c1-450b-9fa7-1dfbe934ed64`。Cloud 未找到 code-agent-private-archive/eval 的答案侧和 eval-splits.json，inputs 后 11 项 not-run。保留草稿，Swarm CI、私档全量校验待下游执行。
- 无 UI、renderer 或交互变更，Playwright 不适用。按 Cloud 规则未运行 mini 专属 mq-focus.py。检查范围为本单 Excel、配对、执行器、评测报告和配置隔离。未运行付费评测或使用外网题库数据。

### 任务书缺什么、我假设了什么

默认结果模式，Excel 专项入口用 `--formulas` 选择公式模式。单次 59196 盲测包含三份输入，沿用执行器的全通过聚合。普通执行需要能按工作目录创建适配器的工厂，缺工厂时拒绝在共享目录执行。真实私档缺失时仍沿用 not_run 规则。临时答案侧只供入口测试使用，不能证明真实私档断言通过。

## Rework r2 · TestRunner 产物判题

从 #5427 分支顶端 `525eb6b0e13a04edc036199879441bc3b0a9a66c` 续修。fetch 时 origin/main 为 `92fe2a50ade5a200e40df2712e188bf09c30ba05`，快门要求包含基线（scripts/gates-fast.mjs），因此合入这七个主线提交，合并提交为 `4891026816c3c92f31d74c423dbf3b9554b925b3`。被测代码提交 `3fc2727a6b273ac871d77a448e68f7f9242cbb64`。证据档位为 static-contract、hermetic-protocol、fault-injection。

### 验收条件对照

下列命令覆盖 AC-1 至 AC-4。Vitest 使用临时 HOME、TMPDIR、XDG_DATA_HOME、NODE_COMPILE_CACHE 和进程内确定性模型。

```sh
npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.runner.test.ts tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts tests/unit/testing/testRunner.parallel.test.ts tests/unit/testing/evalCiReport.test.ts tests/scripts/evalConfigIsolation.test.ts
```

| 条件 | 预期和实测 |
| --- | --- |
| AC-1 | 10 题仍经 loader 检查，示例组 1/1。8 个入口场景各轮换 3 份不同输入，每组指令去重后为 1 条。24 次 sendMessage 时目录里均只有目标区为空的输入，结束后全部回收。 |
| AC-2 | 每份从对应答案簿读取 Sheet1!H3:H5。独立求值、换列标题与最大值位置后仍能重算的公式各 3/3。常量公式初值正确，重算后 0/3。同时改写输入与输出的 A1 也只有 0/3，判题基于调用工厂前的快照。 |
| AC-3 | 入口缺文件 0/3，固定 DAD 在结果模式仅首份通过，公式模式 0/3。原辅助回归的错文件、未改输入、错工作表、越界写入各 0/3。 |
| AC-4 | 实际 runAll 两条工厂路径均在 case_end 前判题。逐次核对事件状态、分数与聚合计数。正确工作簿超出 max_turns 仍为 0/3，保留轮次失败原因。原配对测试 16/16。 |

### 反向变异

在返修基线上先加七个入口场景，保留 `max_turns: 1`。执行 `npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.runner.test.ts`。旧入口把以下五个负例均算作 3/3，两种正常解法也为 3/3。接入共享判题后同批七文件 47 项全绿，再补一项超轮次保护。

```text
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, missing)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, DAD)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, constant)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, tamper)
AssertionError: expected 3 to be +0 // Object.is equality
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, DAD)
AssertionError: expected 3 to be 1 // Object.is equality
 Test Files  1 failed (1)
      Tests  5 failed | 2 passed (7)
 Test Files  7 passed (7)
      Tests  47 passed (47)
```

### Acceptance self-check

- 代码提交上 `npm run typecheck` 退出 0，`CI=true node scripts/tsc-tests-ratchet.mjs` 报告 `current=0 baseline=0 delta=0`。上述七文件命令实际输出如下，失败与跳过均为 0。

```text
 Test Files  7 passed (7)
      Tests  48 passed (48)
```

- `npm run gates:fast` 在 inputs 退出 1，`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=cc3982ba-68d8-4fb9-baca-fc15c7968b0b`。Cloud 缺 code-agent-private-archive/eval 下的配对答案和 eval-splits.json，后续 11 项未执行。最终提交的重跑结果与回执由 PR 记录。
- 合入主线后 `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 得到 `docs/eval/prompt-receipts/f697492dfba98e8fa8add89445cb4d3b471a57226390f847efa0015da433ffa5.json`。本轮未改模型可见请求。未运行提示词评测或写回执，留给队列。
- 首次 npm ci 遇到 ONNX 安装脚本无法解析 api.nuget.org。按仓库云端配置执行 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 成功。PR 无 UI 或交互改动，Playwright 不适用。未跑全量 CI、真实模型或外部消息。

### 任务书缺什么、我假设了什么

沿用既有判题引擎、两种模式和三份全通过规则。临时仓库仅复制已有配对工作簿，答案位于模型工作目录之外。临时答案侧继续使用 max_turns 为 1 的断言，真实私档仍需下游校验。

## Rework r2 (2026-12-26)

接受 PR #5427 审查 8111043011 的 I1。从指定分支头 `b71a528c8590ffa96d326d990f296e4e1ab0cb54` 续修，已包含 fetch 的 origin/main `7803b77c5dfdb136d1cb8bdccee2dba146daa2ef`。被测代码提交 `118a25b484f7512437908ed8d32255b543613811`。证据档位为 static-contract、hermetic-protocol、fault-injection。

### 验收条件对照

以下命令覆盖四项，使用临时 HOME、TMPDIR、XDG_DATA_HOME、CODE_AGENT_DATA_DIR、NODE_COMPILE_CACHE 和进程内本地模型。

```sh
npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.test.ts tests/unit/testing/excel59196.runner.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts
```

| 条款 | 预期与实测 |
| --- | --- |
| AC-1 | loader 检查 10 题及 9 个训练 ID，示例 1/1 通过。8 个入口场景各复用同一指令轮换三份输入，24/24 次请求工作区只含目标区为空的输入。 |
| AC-2 | 按原配对核对 Sheet1!H3:H5，结果 3/3 通过，公式初算与换输入重算 3/3 通过。改写 D3 全部 3/3 被拒。 |
| AC-3 | 固定 DAD 只过第一份。缺文件、错文件名、原样另存、错表各 0/3 通过。普通错误仍报告原有原因。 |
| AC-4 | TestRunner 入口 8 条、评分与题面 16 条、题库配对 16 条。常量公式 3/3 报 wrong-recalculation。新增四种故障各 3/3 返回独立原因，每次恰好一条脱敏 warn。 |

### 反向变异

先备份旧评分器并只添加测试，运行 `npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.test.ts`。权限拒绝注入 ExcelJS 读取方法，损坏产物和未知函数走真实解析与计算，INDEX 故障仅在替换标题后触发。旧实现四组 warn 调用均为空。下列为原始输出摘录，最后两组计数分别为修复后单文件和最终四文件。

```text
AssertionError: expected [ 'invalid-artifact', …(2) ] to deeply equal [ 'artifact-read-error', …(2) ]
AssertionError: expected [] to deeply equal [ …(3) ]
AssertionError: expected [ 'invalid-artifact', …(2) ] to deeply equal [ 'artifact-parse-error', …(2) ]
AssertionError: expected [] to deeply equal [ …(3) ]
AssertionError: expected [ Array(3) ] to deeply equal [ 'unsupported-formula', …(2) ]
+   "wrong-values",
+   "wrong-values",
+   "wrong-values",
AssertionError: expected [] to deeply equal [ …(3) ]
AssertionError: expected [ 'wrong-recalculation', …(2) ] to deeply equal [ 'formula-engine-error', …(2) ]
AssertionError: expected [] to deeply equal [ …(3) ]
 Test Files  1 failed (1)
      Tests  4 failed | 12 passed (16)
 Test Files  1 passed (1)
      Tests  16 passed (16)
 Test Files  4 passed (4)
      Tests  40 passed (40)
```

### Acceptance self-check

- `npm run typecheck`、`git diff --check` 通过。`CI=true node scripts/tsc-tests-ratchet.mjs` 输出 `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`。定向 40 通过、0 失败、0 跳过。
- `npm run gates:fast` 退出 1，`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=483f2931-356b-482b-9483-14bfe4ef062f`。Cloud 无 code-agent-private-archive/eval 的配对答案和 eval-splits.json。inputs 后 11 项未运行。保留原草稿，最终回执见 PR，完整 Swarm CI 与私档待下游。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/1b39240490e604e974000acfae5689b905a70f6fd434d6c1ab574dd78ac42284.json`。本轮无模型可见增量，沿用已有提示词说明。未运行提示词评测或编辑回执。无 UI 改动，Playwright 不适用。按 Cloud 规则未执行 mini 专用交付命令。
- npm ci 的 ONNX 安装报 `getaddrinfo EAI_AGAIN api.nuget.org`。按云端环境配置改用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 成功。

### 任务书缺什么、我假设了什么

复核 src/host/testing 下 readWorkbook、xlsx-calc 与 gradeArtifact 调用。输入和答案读取异常原本向上抛出，本轮仅修评分器的产物读取和公式异常。保留缺文件判定，系统错误只记录 errno 名称。公式引擎没有统一的未知函数错误码，按锁定版本的报错格式识别，其余计算异常归入引擎故障并记录初算或重算阶段。四类故障均不通过，日志不含原始异常、路径或公式。

## Rework 2026-12-27 · PR #5427 Swarm smoke

起点 `ccb7fc6f38f111e5b1ffb2ff519fd1502142c2a4`。fetch 后 origin/main 与 merge-base 均为 `7803b77c5dfdb136d1cb8bdccee2dba146daa2ef`。本节绿线来自随文提交的代码。最终 HEAD 的 13 条退出码、定向测试与快门回执由 [PR #5427](https://github.com/neo-cowork/code-agent/pull/5427) 正文绑定，采集器记录交付 SHA。

### 反向变异

原分支头作为负对照。gh run view 下载日志返回 Forbidden，改用 GitHub Actions job logs API 读取 [160951288331](https://github.com/neo-cowork/code-agent/actions/runs/52053927222/job/160951288331)。失败步骤为 Knip production dead-export ratchet。

```text
2026-12-27T04:08:26.2766541Z [knip-ratchet] ✗ 发现 1 个新增 dead export/type，不能由存量清理抵消：
2026-12-27T04:08:26.2767019Z   src/host/testing/excel59196.ts: stageBlindInput (export)
2026-12-27T04:08:26.2845744Z ##[error]Process completed with exit code 1.
```

本地修复前 11/13 通过。另有同一作业后续的依赖检查失败，仅在本地复现。各命令左列为原提交退出码。

```text
0  npm run typecheck
0  node scripts/tsc-tests-ratchet.mjs
0  node scripts/host-chinese-error-ratchet.mjs
0  node scripts/ci/host-user-copy-cjk-ratchet.mjs
0  npm run check:snapshot-replay-sync
0  npm run check:context-overhead
0  node scripts/ci/host-esm-cjs-lint.mjs
0  node scripts/knip-ratchet.mjs
1  node scripts/knip-ratchet.mjs --profile production
0  node scripts/knip-production-ratchet.mjs
1  node scripts/knip-dependency-gate.mjs
0  NODE_OPTIONS=--max-old-space-size=6144 node scripts/eslint-ratchet.mjs
0  node scripts/architecture-debt-report.mjs --gate --skip-eslint
```

`node scripts/knip-ratchet.mjs --profile production` 从 1 到 0。原来只有测试助手跨模块导入 stageBlindInput。现在工作簿模块复用 readWorkbook 和 targetCells 清空目标区，生产 runBlindVariant 和测试助手都调用该函数。仍在创建模型前保存快照，由 TestRunner 在 case_end 前判题。

```text
[knip-ratchet] ✗ 发现 1 个新增 dead export/type，不能由存量清理抵消：
  src/host/testing/excel59196.ts: stageBlindInput (export)

[knip-ratchet] production dead-export 扫描完成：1025 个命中文件；当前 3065 个符号，基线 3194 个符号
[knip-ratchet] 生产不可达文件：当前 36 个，基线 38 个
[knip-ratchet] ✓ 未新增；有 133 个存量符号已清理，可运行 --update-baseline 从基线移除：
```

`node scripts/knip-dependency-gate.mjs` 从 1 到 0。xlsx-calc 0.9.2 已在清单与锁文件中，loadModule 别名使使用点不可见。改为静态导入，将原类型移到本地声明，仍随评分器按需加载。未改门禁、基线、依赖版本或测试断言。

```text
[knip-dependency-gate] 依赖维度发现 1 处：
  - devDependencies: xlsx-calc (package.json)
[knip-dependency-gate] ✗ 依赖维度必须为 0，实际 1。

[knip-dependency-gate] ✓ 依赖维度 0 处，档位 0 处错档（声明 163 包，运行时非 bundle 9 包，消费解析 163/163 包·12421 文件，knip 豁免 2 项均在册）
```

### 验收条件对照

隔离 HOME、XDG 和临时目录，使用本地确定性模型。证据档位为 static-contract、hermetic-protocol、fault-injection。

```sh
npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.runner.test.ts tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts tests/unit/testing/testRunner.parallel.test.ts tests/unit/testing/evalCiReport.test.ts tests/scripts/evalConfigIsolation.test.ts --reporter=verbose
```

```text
 Test Files  7 passed (7)
      Tests  52 passed (52)
```

| 条件 | 上述命令的预期与实测一致 |
| --- | --- |
| AC-1 | 10 题提示和示例 ID 回归通过。示例组独立运行，盲测同模式三次请求题面相同，工作区仅输入，目标格为空。 |
| AC-2 | 三份 H3:H5 按原配对判题，正确值和换输入后重算的公式各 3/3，越界写入 0/3。 |
| AC-3 | 缺产物、错文件名、未改输入、错表各 0/3。固定 DAD 仅第一份通过，公式模式复制 DAD 和常量公式各 0/3。 |
| AC-4 | 入口 8、题面与评分 16、配对 16、并行 5、报告 5、配置隔离 2。原 48 项加 r2 的 4 项，0 失败、0 跳过。artifact-read-error、artifact-parse-error、unsupported-formula、formula-engine-error 各 3/3 拒绝并核对脱敏警告。 |

### Acceptance self-check

- Node v24.22.3。npm ci 在 ONNX 安装遇到 `getaddrinfo EAI_AGAIN api.nuget.org`，按云端配置执行 `npm ci --ignore-scripts --replace-registry-host=always` 与 `npm run rebuild-native:system` 成功。修复后 npm run typecheck 退出 0。
- `npm run gates:fast` 退出 1，`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=9d3afc42-d750-4115-aa95-f2e6b998a1e9`。缺 code-agent-private-archive/eval 私档配对和 eval-splits.json，无法全量验私档。快门 inputs 后未运行 provider、private、src-typecheck、shell、no-direct-app-exec、commit-checks、vitest、package-typechecks、tests-typecheck、shared-host-boundary、user-visible-leak。独立运行的检查另计。
- `mq-gate.sh --check N-QA26-02-EXCEL-BLIND` 返回 127，`mq-gate.sh: command not found`，无摘要。无 UI 改动，Playwright 不适用。未跑全量 Swarm、付费模型或真实消息通道。

### 任务书缺什么、我假设了什么

按施工环境规则续用原草稿。此次没有模型可见变化，沿用原提示词说明。`PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/1b39240490e604e974000acfae5689b905a70f6fd434d6c1ab574dd78ac42284.json`。未运行提示词门或编辑回执。

## 返修 r3 · 59196 固定答案误拒

`git fetch origin main mq/qa26-02-excel-blind` 取得 main `7803b77c5dfdb136d1cb8bdccee2dba146daa2ef`，从 PR #5427 原分支尖端 `25f06ee676410dad507d8fa38163bd8e65108236` 续做。被测代码为 `3c059a08ed32bc6242d7d0a32f218e8ca18c131c`，后续提交仅追加证据。

## 验收条件对照

证据档位为 static-contract、hermetic-protocol、fault-injection。下表各项均运行命令 A，临时 HOME、TMPDIR、XDG 数据与配置目录，进程内确定性模型。Loader 从临时答案根合并合成 sidecar，求解器根据输入逐行取最大值对应的列标题，回传实际三字符并写工作簿。只在判题侧读配对答案。

```sh
# A
npx vitest run --maxWorkers=1 tests/unit/testing/excel59196.runner.test.ts tests/unit/testing/excel59196.test.ts tests/unit/testing/answerSide.test.ts tests/scripts/checkCasebankAnswers.test.ts tests/unit/testing/testRunner.parallel.test.ts tests/unit/testing/evalCiReport.test.ts tests/scripts/evalConfigIsolation.test.ts --reporter=verbose
```

| 条件 | 预期与观察 |
| --- | --- |
| AC-1 | 10 道题面和示例 ID 保持通过，训练示例 1/1。每种模式三份输入各自隔离，sendMessage 看到同一指令、仅输入文件、目标三格为空。 |
| AC-2 | H3:H5 三份分别得到 DAD、AAD、BBB。正确值与可重算公式各由 [1,1,0] 恢复至 [1,1,1]。替换输入重算 3/3，越界写入 0/3。 |
| AC-3 | 固定 DAD 在值模式 [1,0,0]，在公式模式 [0,0,0]。回复含 D 却缺文件、错文件、原样另存、错工作表、常量公式均 0/3。 |
| AC-4 | 入口 13、工作簿与题面 16、配对 16、并行 5、报告 5、配置隔离 2。逐次分数、聚合 c/n、最终得分、通过与失败数、每轮及聚合 case_end 状态一致。两组 solve 各 4 次 passed，固定复制值模式只有首次 passed，缺文件无成功事件。超轮、混合超轮、缺工具、运行错误各 0/3。非盲测同题号和无关题仍因文本不匹配失败 2/2。I1 读取、解析、公式不支持、引擎异常四种诊断均通过。 |

## 反向变异

在原分支代码上仅改测试，保留 max_turns=1，增加 critical response_contains 文本 D。命令 `npx vitest run tests/unit/testing/excel59196.runner.test.ts --reporter=verbose`。第三份正确回复没有 D。原逻辑还允许文本断言覆盖超轮次失败。原始节选如下。

```text
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, solve)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, solve)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, legacy-fields)
AssertionError: expected [ 1, 1, +0 ] to deeply equal [ 1, 1, 1 ]
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, over-limit)
 FAIL  tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, mixed-limit)
AssertionError: expected [ 1, 1, +0 ] to deeply equal [ +0, +0, +0 ]
      Tests  5 failed | 8 passed (13)
```

修复后命令 A 的原始节选如下。

```text
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, missing) 2378ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, DAD) 1211ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, DAD) 622ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, constant) 739ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, solve) 372ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (formulas, solve) 645ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, tamper) 1305ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, over-limit) 354ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, mixed-limit) 601ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, missing-tool) 1153ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, agent-error) 980ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > grades loaded 59196 at sendMessage (values, legacy-fields) 1225ms
 ✓ tests/unit/testing/excel59196.runner.test.ts > keeps the response assertion for the example and unrelated cases 180ms
 Test Files  7 passed (7)
      Tests  57 passed (57)
```

## Acceptance self-check

Node v24.22.3。初次 npm ci 在 onnxruntime-node 报 `getaddrinfo EAI_AGAIN api.nuget.org`，按云端配置执行 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 成功。定向回归 57 通过，0 失败，0 跳过。以下为独立运行的检查。

```text
0  npm run typecheck
0  npx eslint src/host/testing/testRunner.ts tests/unit/testing/excel59196.runner.test.ts
   ✖ 3 problems (0 errors, 3 warnings)
0  node scripts/knip-ratchet.mjs
0  node scripts/knip-ratchet.mjs --profile production
0  node scripts/knip-production-ratchet.mjs
0  node scripts/knip-dependency-gate.mjs
0  node scripts/tsc-tests-ratchet.mjs
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
1  npm run gates:fast
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=98b4cc58-9ff9-4eac-9359-c403b54acd5f
```

ESLint 三项为未改行的原有警告。Knip 普通导出 1833/1954，生产导出 3065/3194，严格生产不可达 36/38，无新增；依赖和档位错误各 0。Cloud 缺少 code-agent-private-archive/eval 配对答案与 eval-splits.json。快门 inputs 后的 provider、private、src-typecheck、shell、no-direct-app-exec、commit-checks、vitest、package-typechecks、tests-typecheck、shared-host-boundary、user-visible-leak 均未运行。全私档校验和完整 CI 留待下游，保留 #5427 草稿。无 UI 改动，Playwright 不适用。未调用付费模型或真实消息通道。

## 任务书缺什么、我假设了什么

题库没有单独标记固定样例文本。在题号与盲测 setup 同时匹配时，视静态 response_contains 和 final_answer 为旧样例答案。保留动态 text_from_json、负向约束及其他判据。仅修改请求副本，示例和其他题沿用原评分。模型可见内容未变，沿用本单提示词说明。`PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 输出 `docs/eval/prompt-receipts/1b39240490e604e974000acfae5689b905a70f6fd434d6c1ab574dd78ac42284.json`。未执行提示词门或编辑回执。
