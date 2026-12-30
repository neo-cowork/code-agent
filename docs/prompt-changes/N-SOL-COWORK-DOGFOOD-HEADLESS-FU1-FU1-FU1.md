# N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1：内置技能临时脚本指引、一次重定向回执与表格工具返回口径

## 改动摘要与原因

1. **内置 Bash 技能共用 `./.work/` 临时目录指引（`src/host/services/skills/skillInvocationResolver.ts`）**
   - 在 `buildSkillInvocationContext` 中，仅对 `source === 'builtin'` 且 `allowedTools` 含 Bash 的技能（覆盖 `/xlsx`、`/ppt`、`/frontend-slides`）统一追加一句指引：临时脚本与中间文件写入当前工作目录下的 `./.work/`，不要写入 `/tmp` 或 `$TMPDIR`，仅将用户要求的交付物保存在 `./.work/` 外。
   - 不含 Bash 的内置技能（`/meeting-summary`、`/research-brief-and-split`）及 `project`/`user` 技能不受影响。
   - 原因：完全访问档仍保留写家目录外路径（含 `/tmp`）的确认审批；若不指明临时脚本落盘位置，模型在 Bash 中写 `/tmp/*.py` 会触发非预期的额外审批卡。

2. **一次性的主机侧临时写重定向结果（`src/host/tools/skillTempWriteRedirect.ts`、`src/host/tools/toolExecutor.ts`）**
   - 当完全访问 + 内置技能边界 + Bash 调用因 `file_write_outside_home` 命中且所有家目录外写目标均位于 `/tmp` 或系统临时目录、用户原话未提及临时路径且本 run 尚未触发过重定向时，主机不执行命令、不弹审批卡，记录一条 `policy-deny` (`skill-temp-write-redirect`) 决策，并向模型返回明确的英文重定向提示，引导其改用 `./.work/` 后重试；同 run 第二次尝试仍落回原有审批卡。

3. **xlsx 技能增加一行重算值核对指引（`src/host/services/skills/builtinSkillsData.ts`）**
   - 在 `xlsx` 技能工作流第 6 步后追加第 7 步：回复中的数字一律取自重算后的公式计算值，并核对公式引用范围覆盖全部源数据行（含首行与末行）。
   - 原因：避免模型仅凭“无公式错误”或手工口算报数，导致回复口径与工作簿重算结果不一致。

4. **表格工具返回模型可见字段补齐（`excelGenerate.ts`、`readXlsx.ts`、`excelAutomate.ts`、`scripts/excel_recalc.py`）**
   - `excel_generate` 返回实际写入的工作表名、表头行号（第 3 行）、数据起止行号（第 4–N 行）及每列字母与数据范围（如 `C (销售额): C4:C15`），不改动既有表格布局，避免公式行号偏移（如误写 2–13 漏行）。
   - `ExcelAutomate` `validate_formulas`（`recalc: true`）返回有界的重算公式值列表（上限 50 条，超限附 `... (N more omitted)`）；未实际执行 LibreOffice 重算时显式标注未重算与原因，不再误报 `✅ 无错误`。
   - `validate_formulas` 的每个公式值后面带上所在行的名称（`[本行: 华北]`，取公式左侧第一个文字单元格）。原因：r14 中文第 3 次 `/xlsx` 会话只拿到 `C3: 101500` 这样的格子号，回复把华北和华南的数写反了。
   - `read_xlsx` 遇到无缓存结果的公式单元格时输出 `=FORMULA (not calculated yet)`，不再输出 `[object Object]`。

5. **成品位置写进共用指引（`src/host/services/skills/skillInvocationResolver.ts`、`resources/skills/frontend-slides/SKILL.md`）**
   - 共用的一句临时目录指引补三点：成品写到请求给出的路径（只给文件名就是工作目录根下）；技能自己的工作文件夹（如 `slide-deck/<topic>/`）只放中间文件；把活交给另一个 agent 时要把这几条带过去，并在报完成前自己核对那个位置上的文件。
   - `/ppt` 的硬规则同步：请求点名了文件名或位置时合成命令带 `--output <该路径>`，没有点名才用 `slide-deck/<topic-slug>/<topic-slug>.pptx`。
   - 原因：r13 基线轮（4dccabc3a4）的英文 `/ppt` 会话写出两份同名成品，一份在请求的位置，一份留在 `slide-deck/progress/`。

6. **xlsx 技能的货币格式跟随表头单位，并增加第 8 步收尾核对（`src/host/services/skills/builtinSkillsData.ts`）**
   - 货币两行不再一律给美元格式：人民币用 `¥#,##0`（表头已写“元”时用 `#,##0`），美元才用 `$#,##0`；零值格式串同口径。
   - 第 8 步：收尾前重新打开保存后的文件，回复只写核对到的内容（图表种类和位置、金额单位、公式实际覆盖的行），范围固定时不写“新增行会自动计入”。
   - 原因：r13 基线轮英文 `/xlsx` 会话的公式范围固定在第 2–13 行，回复却说新增行会自动计入汇总。
   - 第 6 步改为先用 `ExcelAutomate` 的 `validate_formulas`（`recalc: true`）重算，原来的脚本路径只作后备，并说明不要和建表命令连成一条。原因：那条路径属于没有预装的技能包，r14 两种语言的首个 `/xlsx` 会话都先失败一步；中文会话把它和建表命令连成一条，整条命令按失败返回。

7. **收尾检查交给模型的材料变准（`artifactRenderReview.ts`、`deliverablePlaceholderScan.ts`、`officeRaster.ts`、`sheetPageFrame.ts`、`xlsxCellView.ts`）**
   - openpyxl 写出的带图表、批注的工作簿以前读不开，模型会收到“xlsx 无法打开”的修复要求，用户会看到“视觉审查未通过”；现在去掉图表、图片、批注部件后只读单元格，仍读不开才报读不开。
   - `read_xlsx` 走同一个读法：模型回读自己保存的带图表表格时拿到单元格内容，不再收到“Excel 读取失败”。原有的 pandas 兜底在产品自带的 Python 环境里没有 pandas，用不上。
   - 行列都不多的工作簿改为每张表整表一页出图并补白边，视觉审查不再把被打印分页切开的图表读成“图表被裁切”。大表仍按打印分页。
   - 审查提示词文字没有改，变的是随提示词送出的页图和读表结果。

8. **过程文件口径（`requestedOutputs.ts`、`commandProducedFiles.ts`、`newOfficeFiles.ts`、`deliverableClassification.ts`）**
   - `./.work/` 和 `prompts/` 里的文件按过程文件处理，不作为成品挂卡，也不算“请求的文件已写出”；用户按路径点名的文件除外。这一条不改提示词文字，影响的是收尾时哪些文件参与核对。

## 关联回归与提示门回执

- 单测覆盖：`tests/unit/services/skills/builtinSkillScratchGuidance.test.ts`、`tests/security/skillTempWriteRedirect.test.ts`、`tests/unit/tools/modules/network/excelGenerate.test.ts`、`tests/unit/tools/modules/network/readXlsx.test.ts`、`tests/unit/tools/modules/excel/excelAutomate.test.ts`、`tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`；第 5–8 条另见 `tests/unit/services/skills/frontendSlidesMerge.test.ts`、`tests/unit/tools/modules/network/xlsxCellView.test.ts`、`tests/unit/tools/modules/network/readXlsx.openpyxl.test.ts`、`tests/unit/agent/runtime/artifactRenderReview.sheetPages.test.ts`、`tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts`、`tests/unit/agent/runtime/requestedOutputs.skillScratch.test.ts`。
- 提示门回执路径（由 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析，不手动编辑）：`docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`。
