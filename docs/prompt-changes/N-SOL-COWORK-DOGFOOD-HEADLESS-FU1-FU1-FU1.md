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
   - `read_xlsx` 遇到无缓存结果的公式单元格时输出 `=FORMULA (not calculated yet)`，不再输出 `[object Object]`。

## 关联回归与提示门回执

- 单测覆盖：`tests/unit/services/skills/builtinSkillScratchGuidance.test.ts`、`tests/security/skillTempWriteRedirect.test.ts`、`tests/unit/tools/modules/network/excelGenerate.test.ts`、`tests/unit/tools/modules/network/readXlsx.test.ts`、`tests/unit/tools/modules/excel/excelAutomate.test.ts`、`tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`。
- 提示门回执路径（由 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析，不手动编辑）：`docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`。
