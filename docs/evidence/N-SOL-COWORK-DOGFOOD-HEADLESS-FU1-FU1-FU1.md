# Evidence: N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1

- **Ticket**: `N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1`
- **Acceptance baseline (`origin/main`)**: `3f98fd84` (`fix(connectors): scope AppleScript unanswered window by question kind (#5479)`)
- **Branch**: `mq/sol-cowork-dogfood-headless-fu1-fu1-fu1`
- **Tested implementation commits**:
  - `65016c4c` — `feat(skills): guide built-in Bash scratch writes to ./.work/ with one-time host redirect`
  - `434a614e` — `feat(excel): report real ranges, bounded recalc values, and clear uncalculated formulas`
  - `07b529a0` — `fix(deliverable): exempt progress verbs and filled pending headings in placeholder scan`
- **Environment**: Linux cloud sandbox (`Node v24.15.0`, `npm 11.12.1`, `CI=true`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`).
- **Private inputs probe**:
  - Command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
  - Observed: `MISSING`
  - Record: `NOT_RUN gates:fast / private-inputs / mini`
- **Prompt receipt path (derived, not manually edited)**: `docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json`

---

## 验收条件对照

### 条款 ① (`466f121e1241c980` | runtime)
> "①完全访问下 /xlsx 在已授权工作目录内完成中英文区域汇总，临时脚本不触发额外审批，覆盖全部 12 笔订单，重算总额 400,000、华东 169,000 与回复一致。"

- **状态**: **代码与单元/安全验证 PASSED；端到端实机/Web 真实模型运行（中英文各 3 次 + `soffice` + `openpyxl` 独立重算）UNRUN（待 mini 验收）**
- **已验证代码与路径（PASSED）**:
  - `src/host/services/skills/skillInvocationResolver.ts:17-18,438-440`：`buildSkillInvocationContext` 为含 Bash 的内置技能（含 `/xlsx`）统一追加 `./.work/` 临时脚本指引。
  - `src/host/tools/skillTempWriteRedirect.ts:183-269` + `src/host/tools/toolExecutor.ts:1992-2011`：在 `fullAccessConfirmationReason` 后一次性拦截内置技能 Bash 写 `/tmp` / OS temp 的操作，不执行命令、不弹卡、记账并引导改写 `./.work/`。
  - `src/host/tools/modules/network/excelGenerate.ts:278-420`：从实际写入行计算并输出工作表名、表头行（第 3 行）、数据起止行（如 12 笔订单为第 4–15 行）和每列 A1 范围（如 `A (订单号): A4:A15`、`B (区域): B4:B15`、`C (销售额): C4:C15`）。
  - `scripts/excel_recalc.py:28-208` + `src/host/tools/modules/excel/excelAutomate.ts:425-465`：`validate_formulas`（`recalc: true`）返回有界重算值列表（上限 50 条，超限附 `more omitted` 提示），并在未执行 LibreOffice 重算时显式标注 `未重算` 与原因，不再误报 `✅ 无错误`。
  - `src/host/tools/modules/network/readXlsx.ts:150-192`：无缓存结果公式渲染为 `=FORMULA (not calculated yet)`，不输出 `[object Object]`。
  - `src/host/services/skills/builtinSkillsData.ts:539`：`/xlsx` 技能工作流增加第 7 条，要求回复数字一律取自重算后的公式计算值并核对公式范围覆盖全部源数据行。
  - **测试结果**:
    - `tests/unit/services/skills/builtinSkillScratchGuidance.test.ts` — 7/7 passed
    - `tests/security/skillTempWriteRedirect.test.ts` — 15/15 passed
    - `tests/unit/tools/modules/network/excelGenerate.test.ts` — 21/21 passed
    - `tests/unit/tools/modules/network/readXlsx.test.ts` — 23/23 passed
    - `tests/unit/tools/modules/excel/excelAutomate.test.ts` — 38/38 passed
    - `python3 -m py_compile scripts/excel_recalc.py` — exit 0
- **未执行项（UNRUN / PENDING_MINI）**:
  - 云端无 `~/work/fleet-console/mini/fixtures/realrun/季度销售.xlsx`、无 `~/.code-agent/.env` 的 Xiaomi 订阅凭证、无 `soffice` 与 `openpyxl`（容器已确认 `openpyxl` 缺失且无 LibreOffice）。中英文各 3 轮全新 Web 会话的实机 `/xlsx` 汇总、审批事件计数、日志核对及 `soffice --headless --convert-to xlsx` + `openpyxl data_only=True` 独立重算留待 mini 实机验收。

---

### 条款 ② (`9f852b5a68454ee4` | storage)
> "②检查四个内置技能共用的临时文件和成品检查路径，真实进度“待补测”和有内容的“待补充”章节不误报，真正未填的占位仍拦截。保留未授权目录写入及默认模式清单外发信审批。"

- **状态**: **PASSED**（全部单测、安全门、未修改基线回归测试均在 commit `07b529a0` 上通过）
- **实现与核对**:
  - 仅修改 `src/host/agent/runtime/deliverablePlaceholderScan.ts`（未触碰 `placeholderMarkers.ts` 与 `deliverableDiskCheck.ts`，兼容当前词表与收窄后的词表）。
  - `PROGRESS_PENDING_PHRASE_RE` + `findPlaceholderMatchIndex`（`deliverablePlaceholderScan.ts:147-183`）：跳过 `待补测`/`待补录`/`待补发`/`待补交`/`待补签` 等真实进度短语的当次匹配，并继续扫描同行/同页后续文本。
  - `isPendingSectionHeadingText` + `hasRealSectionContent` + `isExemptPendingHeading` + `extractDocxSegments`（`deliverablePlaceholderScan.ts:150-258,427-512`）：Markdown ATX 标题（`.md`）、Word 标题样式（`word/document.xml` + `word/styles.xml` 的 `Heading1`–`Heading6`/`标题 1`–`6`/`outlineLvl`）与 PPTX 页标题在仅由待办/待补充词构成且本章节含真实正文时仅跳过该标题本身；空章节、仅含占位标记的章节、非标题段落（如普通段落 `待补充` 或 `结论：待补充`）仍拦截。
- **测试输入与结果（通过 `scanDeliverablesForPlaceholders` 与 `runDeliverableDiskCheckGate` 覆盖 md / docx / pptx）**:
  - `tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts` — **12/12 passed**:
    - PASS cases: `剩余 6 条待补测`（含 `待补录`/`待补发`/`待补交`/`待补签`）；`## 待补充` + 真实条目（`.md`）；Word `Heading2` `待补充` + 真实段落（`.docx`）；PPTX `待补充` 标题 + 真实正文（`.pptx`）→ 均 0 命中且 gate 返回 `pass`。
    - FAIL cases: `结论：待补充`、`待补`、`待补全`、`待补齐`、`【待补内容】`、同行/同页同时含 `待补测` 与后续 `【待补】`（md/docx/pptx）、文件末尾与同级标题前的空 `## 待补充`、仅含占位标记的 `## 待补充`、DOCX 空 Word 标题 `待补充`、DOCX 非标题普通段落 `待补充`、PPTX 空/纯占位 `待补充` 页 → 全部命中且 gate 返回 `repair`。
  - `tests/security/skillTempWriteRedirect.test.ts` — **15/15 passed**:
    - 通过 `ToolExecutor.execute` 验证：一次重定向不写盘不弹卡并记 `policy-deny` (`skill-temp-write-redirect`)；同 run 第二次落回 `FileWriteOutsideHome` 审批卡；新 `runId` 独立计数；用户原话提及 `/tmp` 或 `$TMPDIR` 时照常弹卡；`project`/`user`/`plugin` 技能、`default`/`acceptEdits` 模式、`Write`/`Append` 写 `/tmp`、家目录外非 temp 目录、危险命令（`chmod -R 777 ~/.ssh > /tmp/...`）全部保持既有行为；默认模式下 `/meeting-summary` 清单外调用 `mail_send` 弹审批卡（trace 含 `skill.allowed-tools-boundary`）且拒绝后不执行。
  - **未改动既有基线回归**:
    - `tests/security/skillToolBoundaryFullAccess.test.ts` — 未修改，**16/16 passed**
    - `tests/unit/tools/toolExecutor.tempDirWriteApproval.test.ts` — 未修改，**12/12 passed**
    - `tests/unit/agent/runtime/deliverableDiskCheck.test.ts` — 未修改，**passed**

---

### 条款 ③ (`8666cabd4bd34a70` | visual, test, mutation)
> "③增加回归测试和反向变异，贴原始红行。按原双语材料在 Web 新会话真跑四技能，核模式、审批事件、界面终态、文件及独立重算，默认模式发信弹卡后拒绝并确认未执行。"

- **状态**: **回归测试 + 全部 5 项反向变异 PASSED；Web 真跑四技能 + 截图 + 实机默认模式发信卡 UNRUN（待 mini 验收）**
- **回归测试（PASSED）**:
  - 改动及新增测试文件（10 文件，303 tests）：`10 passed (10), 303 passed (303)`。
  - 扩展回归目录：
    - `npx vitest run tests/security tests/unit/services/skills`：`70 passed (70), 1045 passed | 6 skipped (1051)`（6 skipped 为既有平台/环境跳过用例，无新增 skip）。
    - `npx vitest run tests/unit/agent/runtime tests/unit/tools/modules/excel tests/unit/tools/modules/network/excelGenerate.test.ts tests/unit/tools/modules/network/readXlsx.test.ts tests/unit/tools/modules/network/readXlsx.material.test.ts tests/unit/tools/modules/network/readXlsx.nsRels.test.ts tests/unit/tools/toolExecutor.tempDirWriteApproval.test.ts`：`107 passed (107), 1928 passed (1928)`。
- **反向变异（PASSED）**: 详见下方 `## 反向变异`（5/5 均为备份副本恢复、未用 `git checkout -- <file>`，每项均有原始红行与恢复后全绿输出）。
- **未执行项（UNRUN / PENDING_MINI）**:
  - 云端缺少 `~/work/fleet-console/mini/bin/neo-realrun.mjs`、`~/work/fleet-console/mini/fixtures/realrun/*`、`~/.code-agent/.env` Xiaomi 模型密钥与 LibreOffice/openpyxl；Web 双语四技能实机运行（`/xlsx`、`/ppt`、`/meeting-summary`、`/research-brief-and-split`）、界面截图、独立重算及默认模式 `mail_send` 界面弹卡拒绝留待 mini 验收。

---

### 条款 ④ (`ec72257a3c02e3f5` | measure)
> "④预期收益：用户开启完全访问后无需处理额外审批即可拿到可用的 PPT、表格、纪要和调研报告，文件与完成提示一致。"

- **状态**: **UNRUN（待 mini 实机双语对跑测度）**
- **说明**: 云端已完成所有机制实现与单元/协议/安全/反向变异证明；真实 dogfood 模型下的端到端前后对比计数（零额外审批、重算数值一致、成品零误报截图）需在具备 `neo-realrun.mjs`、私有双语材料与 Xiaomi 模型的 mini 环境执行。

---

## 反向变异

所有 5 项反向变异均按逐项单点变异执行：变异前将目标文件备份至外部临时目录，跑对应测试抓取原始红行，随后通过备份副本 `shutil.copy2(backup, target)` 还原（未使用 `git checkout -- <file>`）并复跑测试确认全绿。测试基准 commit：`07b529a0`。

### M1: remove the redirect call (`src/host/tools/toolExecutor.ts` → `tests/security/skillTempWriteRedirect.test.ts`)
- **RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  2 failed | 13 passed (15)
 FAIL  tests/security/skillTempWriteRedirect.test.ts > skillTempWriteRedirect via ToolExecutor.execute > redirects once for built-in skill Bash write to /tmp in Full access without executing or raising a card, then asks on the second attempt
AssertionError: expected 'Permission denied by user. The user j…' to contain './.work/'
Expected: "./.work/"
 FAIL  tests/security/skillTempWriteRedirect.test.ts > skillTempWriteRedirect via ToolExecutor.execute > redirects writes under os.tmpdir() in a fresh run and isolates redirect usage per runId
AssertionError: expected undefined to be 'SKILL_TEMP_WRITE_REDIRECT' // Object.is equality
```
- **RESTORED GREEN (`exit=0`)**:
```text
 Test Files  1 passed (1)
      Tests  15 passed (15)
```

### M2: remove the returned range (`src/host/tools/modules/network/excelGenerate.ts` → `tests/unit/tools/modules/network/excelGenerate.test.ts`)
- **RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 20 passed (21)
 FAIL  tests/unit/tools/modules/network/excelGenerate.test.ts > excelGenerateModule (native) > real row and column ranges > returns sheet name, header row, data row range, and per-column A1 ranges for 12 orders
AssertionError: expected '✅ Excel 表格已生成！\n\n📄 文件路径: /tmp/work/…' to contain 'A (订单号): A4:A15'
```
- **RESTORED GREEN (`exit=0`)**:
```text
 Test Files  1 passed (1)
      Tests  21 passed (21)
```

### M3: remove the computed values (`src/host/tools/modules/excel/excelAutomate.ts` → `tests/unit/tools/modules/excel/excelAutomate.test.ts`)
- **RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  3 failed | 35 passed (38)
 FAIL  tests/unit/tools/modules/excel/excelAutomate.test.ts > excelAutomateModule (native) > action: validate_formulas > returns recalculated formula values when recalc: true succeeds
AssertionError: expected '📊 公式验证完成\n\n公式总数: 2\n错误数量: 0\n状态: ✅ …' to contain 'Summary!B2: 169000 (=SUMIF(Sales!B4:B…'
 FAIL  tests/unit/tools/modules/excel/excelAutomate.test.ts > excelAutomateModule (native) > action: validate_formulas > bounds returned formula values and prints a clear more omitted note
AssertionError: expected '📊 公式验证完成\n\n公式总数: 65\n错误数量: 0\n状态: ✅…' to contain 'Summary!B2: 4'
 FAIL  tests/unit/tools/modules/excel/excelAutomate.test.ts > excelAutomateModule (native) > action: validate_formulas > reports explicitly when recalc: true did not recalculate instead of reporting a clean result
AssertionError: expected '📊 公式验证完成\n\n公式总数: 4\n错误数量: 0\n状态: ⚠️…' to contain '(not calculated yet)'
```
- **RESTORED GREEN (`exit=0`)**:
```text
 Test Files  1 passed (1)
      Tests  38 passed (38)
```

### M4: restore the bare 待补 match (`src/host/agent/runtime/deliverablePlaceholderScan.ts` → `tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts`)
- **RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  3 failed | 9 passed (12)
 FAIL  tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts > deliverablePlaceholderScan context rules (md, docx, pptx) > PASS: progress verbs after 待补 and pending headings with real section content > passes Markdown with progress phrases (待补测/待补录/待补发/待补交/待补签) and filled ## 待补充 section
AssertionError: expected [ { claimed: 'minutes.md', …(2) } ] to deeply equal []
 FAIL  tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts > deliverablePlaceholderScan context rules (md, docx, pptx) > PASS: progress verbs after 待补 and pending headings with real section content > passes DOCX with 待补测 and Word Heading2 待补充 followed by real content
AssertionError: expected [ { claimed: 'minutes.docx', …(2) } ] to deeply equal []
 FAIL  tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts > deliverablePlaceholderScan context rules (md, docx, pptx) > PASS: progress verbs after 待补 and pending headings with real section content > passes PPTX with 待补测 and pending slide heading 待补充 followed by real content
AssertionError: expected [ { claimed: 'progress.pptx', …(2) } ] to deeply equal []
```
- **RESTORED GREEN (`exit=0`)**:
```text
 Test Files  1 passed (1)
      Tests  12 passed (12)
```

### M5: remove the heading rule (`src/host/agent/runtime/deliverablePlaceholderScan.ts` → `tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts`)
- **RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  2 failed | 10 passed (12)
 FAIL  tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts > deliverablePlaceholderScan context rules (md, docx, pptx) > PASS: progress verbs after 待补 and pending headings with real section content > passes Markdown with progress phrases (待补测/待补录/待补发/待补交/待补签) and filled ## 待补充 section
AssertionError: expected [ { claimed: 'minutes.md', …(2) } ] to deeply equal []
 FAIL  tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts > deliverablePlaceholderScan context rules (md, docx, pptx) > PASS: progress verbs after 待补 and pending headings with real section content > passes DOCX with 待补测 and Word Heading2 待补充 followed by real content
AssertionError: expected [ { claimed: 'minutes.docx', …(2) } ] to deeply equal []
```
- **RESTORED GREEN (`exit=0`)**:
```text
 Test Files  1 passed (1)
      Tests  12 passed (12)
```

### Rework 9-path hermetic suite (`receipt=910c5d09-bd2e-4008-b10f-06bfb8cb2740`)

针对返修增量说明列出的全部 9 个变更路径，新增聚焦的单一自包含 Vitest 套件 `tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`（3 个用例，不 mock 任何被列路径及 `pythonBridge`，通过临时 `CODE_AGENT_DATA_DIR` 托管 Python 包装器 + 标准库 `openpyxl` stub + `LIBREOFFICE_PATH` 仿真脚本真实执行 `scripts/excel_recalc.py`）：

1. `scripts/excel_recalc.py`
2. `src/host/agent/runtime/deliverablePlaceholderScan.ts`
3. `src/host/services/skills/builtinSkillsData.ts`
4. `src/host/services/skills/skillInvocationResolver.ts`
5. `src/host/tools/modules/excel/excelAutomate.ts`
6. `src/host/tools/modules/network/excelGenerate.ts`
7. `src/host/tools/modules/network/readXlsx.ts`
8. `src/host/tools/skillTempWriteRedirect.ts`
9. `src/host/tools/toolExecutor.ts`

逐项单点反向变异（均通过外部备份副本 `shutil.copy2` 恢复，未使用 `git checkout -- <file>`），基准 commit `fde50507`：

- **RM1 (`scripts/excel_recalc.py` — 禁用 `status = 'not_recalculated'`) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers excelGenerate, readXlsx, excelAutomate, and scripts/excel_recalc.py end-to-end without mocking pythonBridge
AssertionError: expected 'clean' to be 'not_recalculated' // Object.is equality
Expected: "not_recalculated"
Received: "clean"
```

- **RM2 (`src/host/agent/runtime/deliverablePlaceholderScan.ts` — 禁用 `PROGRESS_PENDING_PHRASE_RE`) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers deliverablePlaceholderScan progress-verb and filled-heading exemptions while still blocking real placeholders
AssertionError: expected [ …(2) ] to deeply equal []
```

- **RM3 (`src/host/services/skills/builtinSkillsData.ts` — 删除 `xlsx` 重算值核对第 7 步) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers builtinSkillsData, skillInvocationResolver, toolExecutor, and skillTempWriteRedirect together
AssertionError: expected '<required-skill-invocation name="xlsx…' to contain '重算后的公式计算值'
```

- **RM4 (`src/host/services/skills/skillInvocationResolver.ts` — 禁用 `BUILTIN_BASH_SCRATCH_GUIDANCE` 追加) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers builtinSkillsData, skillInvocationResolver, toolExecutor, and skillTempWriteRedirect together
AssertionError: expected '<required-skill-invocation name="xlsx…' to contain './.work/'
```

- **RM5 (`src/host/tools/modules/excel/excelAutomate.ts` — 清空 `formula_values` 展示) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers excelGenerate, readXlsx, excelAutomate, and scripts/excel_recalc.py end-to-end without mocking pythonBridge
AssertionError: expected '📊 公式验证完成\n\n公式总数: 2\n错误数量: 0\n状态: ⚠️…' to contain '(not calculated yet)'
```

- **RM6 (`src/host/tools/modules/network/excelGenerate.ts` — 移除列范围输出行) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers excelGenerate, readXlsx, excelAutomate, and scripts/excel_recalc.py end-to-end without mocking pythonBridge
AssertionError: expected '✅ Excel 表格已生成！\n\n📄 文件路径: ~/…' to contain 'A (订单号): A4:A15'
```

- **RM7 (`src/host/tools/modules/network/readXlsx.ts` — 回退无缓存公式为 `String(cell)`) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers excelGenerate, readXlsx, excelAutomate, and scripts/excel_recalc.py end-to-end without mocking pythonBridge
AssertionError: expected '📊 Excel 内容 (region-summary.xlsx)\n工作…' to contain '=SUMIF(Sales!B4:B15,"华东",Sales!C4:C15…'
```

- **RM8 (`src/host/tools/skillTempWriteRedirect.ts` — 令 `tryRedirectSkillTempWrite` 恒返回 `null`) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers builtinSkillsData, skillInvocationResolver, toolExecutor, and skillTempWriteRedirect together
AssertionError: expected undefined to be 'SKILL_TEMP_WRITE_REDIRECT' // Object.is equality
```

- **RM9 (`src/host/tools/toolExecutor.ts` — 跳过 `tempWriteRedirect` 返回分支) RED (`exit=1`)**:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
 FAIL  tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts > N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration > covers builtinSkillsData, skillInvocationResolver, toolExecutor, and skillTempWriteRedirect together
AssertionError: expected undefined to be 'SKILL_TEMP_WRITE_REDIRECT' // Object.is equality
```

- **RESTORED GREEN (`exit=0`)**:
```text
 ✓ tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts (3 tests) 591ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

---

## 本地检查汇总

- `npm run typecheck` (`node node_modules/typescript7/bin/tsc --noEmit`): **PASSED** (exit 0)
- `npx eslint` (全部 14 个新增/改动 TS 文件): **PASSED** (exit 0, 0 warnings/errors)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`中文 error 字面量 current=138 baseline=146`, `同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`扫描 22 个命中文件、114 个调用`, `无守卫静态总量 current=86 baseline=86`, `实时语音 current=103 baseline=103`)
- `npm run -s check:snapshot-replay-sync`: **PASSED** (`快照基线与模型可见行为面同步，敏感变更 0 个，用例 8 条`)
- `python3 -m py_compile scripts/excel_recalc.py`: **PASSED** (exit 0)
- `npx vitest run` (10 项核心与回归文件): **PASSED** (`10 passed (10), 303 passed (303)`)
- `npx vitest run tests/security tests/unit/services/skills`: **PASSED** (`70 passed (70), 1045 passed | 6 skipped (1051)`)
- `npx vitest run tests/unit/agent/runtime tests/unit/tools/modules/excel ...`: **PASSED** (`107 passed (107), 1928 passed (1928)`)
- **Rework 增量复跑（基于 `fde50507` + 新增 `tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`）**:
  - `npm run typecheck`: **PASSED** (exit 0)
  - `npx eslint tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`: **PASSED** (exit 0, 0 warnings/errors)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`, `实时语音 current=103 baseline=103`)
  - `npm run -s check:snapshot-replay-sync`: **PASSED** (`base=3f98fd847b`, `敏感变更 0 个`, `用例 8 条`)
  - `node scripts/ci/check-repository-structure.mjs`: **PASSED**
  - `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`: `docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json`
  - `npx vitest run` (新增 9 路径自包含套件 + 9 项核心与未改基线回归文件，共 10 文件): **PASSED** (`10 passed (10), 257 passed (257)`)
  - Private inputs probe: `MISSING` → `NOT_RUN gates:fast / private-inputs / mini`
- `gates:fast`: **NOT_RUN** — `NOT_RUN gates:fast / private-inputs / mini`（probe 返回 `MISSING`）。
- 跨目录改动与回归范围说明：
  - `src/host/services/skills`（`skillInvocationResolver.ts`、`builtinSkillsData.ts`）：任务书条目 1 与条目 4 显式要求在共用构建点追加 `./.work/` 临时文件指引，并在 `xlsx` 技能追加 1 行重算值核对指引；已全量回归 `tests/unit/services/skills`（50 文件）。
  - `scripts`（`scripts/excel_recalc.py`）：任务书条目 4 显式要求返回有界公式重算值并在未重算时显式报告而非静默降级为 clean；已做语法编译、`excelAutomate.test.ts` 协议回归及 `fullAccessOfficeSkillsPaths.hermetic.test.ts` 真实执行回归。
  - `tests/security`（`tests/security/skillTempWriteRedirect.test.ts`）：任务书 Write paths 与条目 ② 显式要求新增安全回归并保持 `skillToolBoundaryFullAccess.test.ts` 未改且全绿；已全量回归 `tests/security`（20 文件）。
- 行数约束核查：`toolExecutor.ts` 仅新增 1 条 import 与 1 处调用（+21 行），`builtinSkillsData.ts` 仅新增 1 行；其余全部改动/新增文件均远低于 1000 行（最大 677 行）。
- 无仅用于测试的导出（`skillTempWriteRedirect.ts` 仅导出 `tryRedirectSkillTempWrite` 与其入参类型 `SkillTempWriteRedirectInput`，均由 `toolExecutor.ts` 直接消费）。

---

## Acceptance self-check

- [x] **Item 1 (Scratch guidance)**: `buildSkillInvocationContext` appends shared `./.work/` guidance for built-in Bash skills (`/xlsx`, `/ppt`, `/frontend-slides`), skips non-Bash (`/meeting-summary`, `/research-brief-and-split`) and non-builtin skills — verified by `builtinSkillScratchGuidance.test.ts` (7/7) and `fullAccessOfficeSkillsPaths.hermetic.test.ts`.
- [x] **Item 2 (One-time host redirect)**: `skillTempWriteRedirect.ts` wired right after `fullAccessConfirmationReason`; enforces all 7 preconditions, preserves hard denials, protected paths, sends, Write/Append, other modes, non-builtin sources, user-named temp paths, and non-temp outside-home targets; records decision row + log line — verified by `skillTempWriteRedirect.test.ts` (15/15), `skillToolBoundaryFullAccess.test.ts` (unedited, 16/16), `toolExecutor.tempDirWriteApproval.test.ts` (unedited, 12/12), `fullAccessOfficeSkillsPaths.hermetic.test.ts`, and Mutations M1 / RM8 / RM9.
- [x] **Item 3 (Real ranges)**: `excel_generate` reports sheet name, header row, first/last data row, and column A1 ranges computed from actual written rows without changing layout — verified by `excelGenerate.test.ts` (21/21), `fullAccessOfficeSkillsPaths.hermetic.test.ts`, and Mutations M2 / RM6.
- [x] **Item 4 (Computed values & uncalculated formulas)**: `scripts/excel_recalc.py` + `excelAutomate.ts` return bounded formula values with `more omitted` notice and explicit non-recalculated warning instead of `clean`; `readXlsx.ts` renders uncalculated formulas as `=FORMULA (not calculated yet)` instead of `[object Object]`; `builtinSkillsData.ts` adds 1 line to `xlsx` — verified by `excelAutomate.test.ts` (38/38), `readXlsx.test.ts` (23/23), `builtinSkillScratchGuidance.test.ts`, `fullAccessOfficeSkillsPaths.hermetic.test.ts`, and Mutations M3 / RM1 / RM3 / RM5 / RM7.
- [x] **Item 5 (Placeholder context)**: Only `deliverablePlaceholderScan.ts` modified (`placeholderMarkers.ts` and `deliverableDiskCheck.ts` untouched); progress verbs after `待补` skipped per-match while continuing scan; Markdown/Word/PPTX pending headings exempted only when their own section has real content — verified by `deliverablePlaceholderContext.test.ts` (12/12), `deliverableDiskCheck.test.ts`, `fullAccessOfficeSkillsPaths.hermetic.test.ts`, and Mutations M4 / M5 / RM2.
- [x] **Rework (`receipt=910c5d09-bd2e-4008-b10f-06bfb8cb2740`)**: Added focused hermetic Vitest test `tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts` covering all 9 listed changed paths without mocking any of them (including live execution of `scripts/excel_recalc.py`), plus 9/9 single-point reverse mutations (RM1–RM9) turning the test red and restoring to green from backup copies.
- [ ] **Mini-only live web runs & `gates:fast` (clauses ①/③/④ real-runtime)**: Pending downstream mini execution (`NOT_RUN gates:fast / private-inputs / mini`, missing private fixtures, Xiaomi API credentials, `neo-realrun.mjs`, `soffice`, and `openpyxl`).

---

## 任务书缺什么、我假设了什么

1. **云端沙箱缺少 mini 私有依赖与实机运行材料**:
   - 缺失：`answerSide` 私有评测根（probe 返回 `MISSING`）、`~/work/fleet-console/mini/bin/neo-realrun.mjs`、`~/work/fleet-console/mini/fixtures/realrun/*`、`~/.code-agent/.env` Xiaomi 模型密钥、以及容器内的 `soffice`（LibreOffice）与 Python `openpyxl`。
   - 处理：依据 Cloud Sandbox Execution Rules 与施工环境说明，不伪造任何实机输出或截图，如实登记 `NOT_RUN gates:fast / private-inputs / mini`，并更新原 `--draft` PR #5480，保留 mini-only 实机验收条款为未勾选待下游验收。
2. **提示变更说明文件名与回执规则**:
   - 任务书正文提到 `docs/prompt-changes/sol-cowork-dogfood-headless-fu1-fu1-fu1.md`，而 Cloud Sandbox Execution Rules 明确覆盖为 `docs/prompt-changes/N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1.md` 且禁止手跑 `npm run eval:prompt-gate` 或手改 `PROMPT_VERSION`/回执；按覆盖规则落盘为 `docs/prompt-changes/N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1.md`。
3. **一次性重定向的用户原话来源与 run 作用域判断**:
   - 为严格遵守 Write paths（不改 `toolExecutionEngine.ts`）并保持 `toolExecutor.ts` 最小增量，用户原话复用 `ToolExecutorOptions` 既有字段 `options.spawnNamingUserPrompt ?? options.foregroundUserPrompt`（`toolExecutionEngine.ts:790-791` 在所有常规用户回合均已透传 `ctx.turn.runUserPrompt`），经 `extractUserRequest` 剥离系统脚手架后检测 `/tmp`、`$TMPDIR` 与 `os.tmpdir()`。
   - 当调用方未传 `runId`（例如直接单测调用）时，回落到按 `ToolExecutor` 实例 `WeakMap` 隔离的 `sourceMessageId`/`sessionId` 键，从而既保证每 run 仅触发一次，又避免新增仅测试用的 reset 导出。
4. **Word 标题样式识别**:
   - `mammoth.extractRawText` 会丢失 Word 的 `Heading1`–`Heading6` 样式，因此 `extractDocxSegments` 改用仓内已有的 `jszip` 直接解析 `word/document.xml` 与 `word/styles.xml`（识别 `Heading1..6`、`标题 1..6` 及 `w:outlineLvl`），在缺少 `word/document.xml` 时回退到 `mammoth.extractRawText`。
5. **返修 9 路径自包含测试对 `scripts/excel_recalc.py` 的无外网/无三方依赖执行**:
   - 为让 `executeExcelAutomate` 经由真实 `pythonBridge.ts` 执行真实 `scripts/excel_recalc.py` 且在无 `openpyxl`/无 LibreOffice 的云端容器与装有 LibreOffice 的本机上均稳定确定，测试在临时 `CODE_AGENT_DATA_DIR` 放置托管 Python 包装器（仅注入标准库 `zipfile`+`xml.etree.ElementTree` 实现的最小 `openpyxl` stub），并通过 `LIBREOFFICE_PATH` 切换失败/成功仿真 `soffice` 脚本，完全不修改或 mock 9 个被列路径。

---

## Rework r1 (2026-12-29)

- **Branch / Base**: Continued from `72bcdd54015df1b99938a7040f51490cb0c06c1f` on `mq/sol-cowork-dogfood-headless-fu1-fu1-fu1`; merged `origin/main` (`e9a70f63`) cleanly via `git merge origin/main` (merge commit `ceef2a03`, no rebase, no force push) and updated PR #5480 only.
- **Private inputs probe**:
  - Command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
  - Observed: `MISSING`
  - Record: `NOT_RUN gates:fast / private-inputs / mini`
- **Prompt receipt path (derived after `origin/main` merge, not manually edited)**: `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (`npx tsx scripts/check-prompt-gate-evidence.ts` → `Prompt gate evidence gate passed.`).

### CI 阻塞修复（PR #5480 RED → GREEN）

1. **`tsc-tests-ratchet` 失败（阻塞 `Evidence producer type + contract gates` 与 `Swarm smoke (unit + integration)`）**:
   - **RED（commit `72bcdd54`，CI jobs `162693131772` / `162693274003`，本地复现 `node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit`）**:
     ```text
     [tsc-tests-ratchet] tests+scripts TypeScript errors current=3 baseline=0 delta=+3
     tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts(443,7): error TS2322: Type 'ToolDefinition | undefined' is not assignable to type 'ToolDefinition'.
     tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts(445,7): error TS2820: Type '"file_write_outside_home"' is not assignable to type 'PermissionRequestReason | undefined'.
     tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts(454,7): error TS2322: Type '"main"' is not assignable to type 'ToolLedgerOrigin'.
     ```
   - **修复**: 在 `tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts` 对 `getToolResolver().getDefinition('bash')` 做非空断言收窄，改为 `PermissionRequestReason.FileWriteOutsideHome` 与合法 `ToolLedgerOrigin` `'desktop'`（无 `as any`，无削弱断言）。
   - **GREEN**: `node scripts/tsc-tests-ratchet.mjs` → `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0` / `[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）`。
2. **`Gitleaks PR diff gate (blocking)` 陈旧基线误扫（CI job `162693131216`）**:
   - **RED**: PR #5480 的 `base.sha` 停留在 `3f98fd84`，导致 GitHub 合并 diff 将 `origin/main` 后续合入的 `8758cfd3` 中的 `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json:3` 计入本 PR 差异。
   - **修复**: `git merge origin/main` 同步至 `e9a70f63`，使 `git diff origin/main...HEAD` 仅包含本单 18 个文件，无任何外部提交混入。

### Rework r1 缺口状态（G1 / G2 / G3）与云端环境边界

| Gap | 对应条款 | 状态 | 说明（禁止伪造输入或实机输出） |
|---|---|---|---|
| **G1** | 条款 ① (`466f121e1241c980` \| runtime) | **UNRUN / PENDING_MINI** | 云端 Linux 容器无 `~/work/fleet-console/mini/fixtures/realrun/季度销售.xlsx`、无 `~/work/fleet-console/mini/bin/neo-realrun.mjs`、无 `~/.code-agent/.env`（无 `XIAOMI_API_KEY` / `XIAOMI_MODEL` / `XIAOMI_API_URL`）、无 `soffice` 与 `openpyxl`，且 `resolveAnswerSideRoot` 返回 `MISSING`。中英文各 3 轮新 Web 会话实机 `/xlsx` 及 `soffice --headless --convert-to xlsx` + `openpyxl data_only=True` 独立重算必须在具备私有材料与 dogfood 凭证的 mini 上执行。 |
| **G2** | 条款 ③ (`8666cabd4bd34a70` \| visual, test, mutation) | **代码/回归/变异 PASSED；Web 实机与截图 UNRUN / PENDING_MINI** | 同上，云端缺少私有双语材料、`neo-realrun.mjs`、Xiaomi 模型凭证与 LibreOffice；4 技能双语 Web 真跑、终态截图、默认模式 `mail_send` 审批卡拒绝截图留待 mini 实机验收。原有回归测试与 M1–M5 / RM1–RM9 反向变异证据全部保留且本轮 10 套件（257 用例）在合并 `origin/main` 后复跑全绿。 |
| **G3** | 条款 ④ (`ec72257a3c02e3f5` \| measure) | **UNRUN / PENDING_MINI** | 同版构建四类交付物（PPT、表格、纪要、调研报告）与完成提示端到端前后对比依赖 G1/G2 实机产出，留待 mini 在交付 HEAD 上完成。 |

### Rework r1 本地复跑汇总（合并 `origin/main` `e9a70f63` 后）

- **PASSED**:
  - `npm run typecheck`: **PASSED** (exit 0)
  - `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`current=0 baseline=0 delta=0`)
  - `npx eslint tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`: **PASSED** (0 errors, 0 warnings)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, channel bridge `0/0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`86/86`, live voice `103/103`)
  - `npm run -s check:snapshot-replay-sync`: **PASSED** (`base=e9a70f63ce`, `敏感变更 0 个`, `用例 8 条`)
  - `node scripts/ci/check-repository-structure.mjs`: **PASSED**
  - `node scripts/check-copy.mjs`: **PASSED** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`, `tool-schema-cjk=159 schemas`)
  - `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASSED** (`Prompt gate evidence gate passed.`)
  - `python3 -m py_compile scripts/excel_recalc.py`: **PASSED** (exit 0)
  - `npx vitest run --maxWorkers=2` (10 affected & pinned regression suites: `fullAccessOfficeSkillsPaths.hermetic.test.ts`, `skillTempWriteRedirect.test.ts`, `skillToolBoundaryFullAccess.test.ts`, `toolExecutor.tempDirWriteApproval.test.ts`, `builtinSkillScratchGuidance.test.ts`, `excelGenerate.test.ts`, `readXlsx.test.ts`, `excelAutomate.test.ts`, `deliverablePlaceholderContext.test.ts`, `deliverableDiskCheck.test.ts`): **PASSED** (`10 passed (10), 257 passed (257)`)
- **FAILED**: none (0)
- **UNRUN / PENDING_MINI**:
  - `NOT_RUN gates:fast / private-inputs / mini` (probe `resolveAnswerSideRoot(process.cwd())` → `MISSING`)
  - G1 / G2 / G3 live dogfood Web runs, UI screenshots, independent LibreOffice + openpyxl recalculation, and default-mode `mail_send` UI card denial on mini.

证据档位：static-contract + hermetic-protocol + fault-injection（real-runtime 的 Web 四技能双语实机跑测、独立 LibreOffice 重算与 `gates:fast` 私有评测待 mini 环境在交付 HEAD 上补齐）。
