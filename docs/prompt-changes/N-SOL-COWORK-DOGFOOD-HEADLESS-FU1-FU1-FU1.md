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
   - `validate_formulas` 在公式值后面写明公式引用了哪些固定行，并提醒在最后一行下面新增的行不会计入；整列引用和单行区域不写。原因：r13 和 r17 的英文 `/xlsx` 会话共 3 次把固定在第 2–13 行的公式说成“新增行会自动更新”，技能第 8 步的那句提醒没有拦住。这条同时管工作表里的说明，已经写错的要改掉再保存。原因：r20 英文第 2 次会话的回复写对了，工作表里的说明却写着“新增数据后会自动更新”。
   - `validate_formulas` 和 `list_sheets` 报出保存后的文件里实际有哪些图表（位置、种类、标题），没有图表时明说没有，读不出来时不提（`workbookCharts.ts`、`xlsxParts.ts`）。原因：r19 中文第 1 次 `/xlsx` 会话的文件里只有一张柱状图，回复写成“附了区域对比柱状图和占比饼图”；r14 中文第 1 次也是同样的错。
   - 同一处还会点名被图表盖住后半句的说明，并给出图表该移到第几行。原因：r13 到 r19 有 5 份工作簿把图表放在长说明右边，技能里的位置要求没有全拦住。
   - `read_xlsx` 遇到无缓存结果的公式单元格时输出 `=FORMULA (not calculated yet)`，不再输出 `[object Object]`。

5. **成品位置写进共用指引（`src/host/services/skills/skillInvocationResolver.ts`、`resources/skills/frontend-slides/SKILL.md`）**
   - 共用的一句临时目录指引补三点：成品写到请求给出的路径（只给文件名就是工作目录根下）；技能自己的工作文件夹（如 `slide-deck/<topic>/`）只放中间文件；把活交给另一个 agent 时要把这几条带过去，并在报完成前自己核对那个位置上的文件。
   - `/ppt` 的硬规则同步：请求点名了文件名或位置时合成命令带 `--output <该路径>`，没有点名才用 `slide-deck/<topic-slug>/<topic-slug>.pptx`。
   - 原因：r13 基线轮（4dccabc3a4）的英文 `/ppt` 会话写出两份同名成品，一份在请求的位置，一份留在 `slide-deck/progress/`。

6. **xlsx 技能的货币格式跟随表头单位，并增加第 8 步收尾核对（`src/host/services/skills/builtinSkillsData.ts`）**
   - 货币两行不再一律给美元格式：人民币用 `¥#,##0`（表头已写“元”时用 `#,##0`），美元才用 `$#,##0`；零值格式串同口径。
   - 第 8 步：收尾前重新打开保存后的文件，回复只写核对到的内容（图表种类和位置、金额单位、公式实际覆盖的行），范围固定时不写“新增行会自动计入”。
   - 原因：r13 基线轮英文 `/xlsx` 会话的公式范围固定在第 2–13 行，回复却说新增行会自动计入汇总。
   - 图表一节加一条位置要求：说明文字在表格下方、图表上方，图表从最后一行说明下面空一行开始放，不放在说明那几行的右边。原因：r13 到 r15 共有 4 份工作簿的长说明被右侧图表盖住后半句。
   - 第 6 步改为先用 `ExcelAutomate` 的 `validate_formulas`（`recalc: true`）重算，原来的脚本路径只作后备，并说明不要和建表命令连成一条。原因：那条路径属于没有预装的技能包，r14 两种语言的首个 `/xlsx` 会话都先失败一步；中文会话把它和建表命令连成一条，整条命令按失败返回。

7. **收尾检查交给模型的材料变准（`artifactRenderReview.ts`、`deliverablePlaceholderScan.ts`、`officeRaster.ts`、`sheetPageFrame.ts`、`sheetSpillPage.ts`、`xlsxCellView.ts`）**
   - openpyxl 写出的带图表、批注的工作簿以前读不开，模型会收到“xlsx 无法打开”的修复要求，用户会看到“视觉审查未通过”；现在去掉图表、图片、批注部件后只读单元格，仍读不开才报读不开。
   - `read_xlsx` 走同一个读法：模型回读自己保存的带图表表格时拿到单元格内容，不再收到“Excel 读取失败”。原有的 pandas 兜底在产品自带的 Python 环境里没有 pandas，用不上。
   - 行列都不多的工作簿改为每张表整表一页出图并补白边，视觉审查不再把被打印分页切开的图表读成“图表被裁切”。大表仍按打印分页。
   - 整表一页按已用列裁边，写得比表格宽的说明会在页图里被切掉，而表格应用里整句都看得到。出图前在临时副本里把页宽撑到放得下整句（`sheetSpillPage.ts`），原文件不动；右边格子有内容、真会挡住的不撑。原因：r18 中文第 1 次 `/xlsx` 会话因此被报“最后一个字只显示了左半边”。
   - 表格改用自己的审查提示词：先列要报的问题（字缺一截、`####`、图表盖住文字等），再写明哪些是表格的正常样子不要报（右对齐的日期紧挨下一列左对齐的文字、没有竖线、旁边有空白），每个字、每句话都完整就不报；一句话写到图表边上断掉算被盖住，要报。文档、图片、视频的审查提示词没有改。原因：r15 中文第 1 次 `/xlsx` 会话的明细表排版正常，审查却以“疑似文字溢出”连打三轮，用户最后看到“视觉审查未通过”。
   - 返修要求加一句“先用工具改动文件本身并重新保存，再收尾。只重写回复、没有改文件，不算修复。”原因：r15 有两次会话三轮返修都只重写了回复，文件没有改动。
   - 退回的修复要求除了写进历史，还放在每次请求的末尾，直到下一次检查通过（`turnState.ts` 的 `delivery-repair`、`messageProcessor.ts`）。末尾那份多几句：上次回复已经撤下、用户没有看到；文件还没改就先动手改；改好以后重新写完整的交付说明，不要只写修了什么。原因：历史里的系统消息在发请求时会合并到最前面，模型看到的最后一条仍是工具结果；r13 到 r19 有 11 个 `/xlsx` 会话共被退回 29 次，其中 19 次模型没有用任何工具，只把回复重写了一遍。落盘核对那道闸的退回要求走同一条路，一起改了。“重新写完整的交付说明”来自 r20 中文 `/ppt` 会话：退回后文件真的改了，最后的回复却只写“已修复，第 3 页标题缩短为……”，没有交代整份演示稿。

8. **过程文件口径（`requestedOutputs.ts`、`commandProducedFiles.ts`、`newOfficeFiles.ts`、`deliverableClassification.ts`）**
   - `./.work/` 和 `prompts/` 里的文件按过程文件处理，不作为成品挂卡，也不算“请求的文件已写出”；用户按路径点名的文件除外。这一条不改提示词文字，影响的是收尾时哪些文件参与核对。

9. **r21、r22 两轮之后的口径（`skillInvocationResolver.ts`、`builtinSkillsData.ts`、`frontend-slides/SKILL.md`、`workbookHeaders.ts`、`excelEdit.ts`）**
   - 会写文件的内置技能（含 `/xlsx`、`/ppt`、`/meeting-summary`、`/research-brief-and-split`）末尾共用一句：收尾回复、文件链接上的字、步骤标题都用用户请求的语言，不写工具名和脚本输出。原因：r21 英文 `/ppt` 的步骤清单是中文还夹着工具名；r21 英文 `/ppt`、r22 英文 `/xlsx` 的回复把链接写成“打开 region-summary.xlsx”。
   - `/ppt`：没有背景图时用用户的语言写“纯文字版，没有背景图”，脚本输出里的 `backgrounds were skipped` 不抄进回复；文件链接上的字也用用户的语言。原因：r21 中文回复照抄了这句英文，英文回复的链接写成“打开 progress.pptx”。
   - `/research-brief-and-split` 加第 6 步：brief 保存后重读一遍，日期、星期、人名、数字逐个对照引用的那一行。原因：r21 中文 brief 同一件事一处写“周一”、一处写“周日”。
   - `validate_formulas` 点名“下面有数、标题却空着”的表头格。原因：r21 英文第 3 次 `/xlsx` 会话的占比列没有标题，回复里却写着 Share。
   - 带图表或批注的工作簿用 `ExcelAutomate` 编辑失败时，返回里直接写文件没有改动、改用生成它的脚本重新保存、对用户只说表格改了什么。原因：r21 中文第 1 次会话把内部工具名和报错说给了用户。
   - 不改提示词文字的两处：`patch` 收到没带编号但标题相同的步骤时更新原来那一条（`taskManager.ts`），中文标题不再被加上 ing（`taskStore.ts`）；内置预览给没有存结果的公式补上重算值（`workbookDisplay.ts`），第一行是大标题时也显示全部列（`excelSheetPreview.ts`）。
   - 合成脚本（`merge-to-pptx-hybrid.mjs`）按字宽估算行数，长标题、长要点缩到放得进自己的位置，短文字字号不变；不改技能说明。原因：标题要求写成结论句，经常超过一行，r13 中文和 r23 英文 `/ppt` 的成品里第二行标题压在副标题上。

10. **r23 一轮之后的口径（`artifactRenderReview.ts`、`turnState.ts`、`skillInvocationResolver.ts`、`builtinSkillsData.ts`）**
   - 收尾检查退回的要求仍放在请求末尾，但只在点名的文件还没有重新保存时原样重复。文件都重新保存过以后，换成一句“那份结果说的是当时的文件，改完就重新收尾，没改完先改完”。原因：r23 中文第 3 次 `/xlsx` 会话第一次改列宽就修好了，末尾的旧要求仍说日期列是 `####`，模型又改了 5 次同一列，二十多分钟没有收尾。
   - 会写文件的内置技能末尾再共用一句：收尾回复写文件现在保存着的内容，发现要改就先用工具保存再回复，没有保存过的改动不能说改过。`/research-brief-and-split` 第 6 步同样写明先重新保存再收尾。原因：r23 中文 brief 的回复写“三处已修正后保存”，实际只保存过一次，文件里三处都没有改。
   - `/xlsx` 数字格式加一条日期：单元格写明日期格式，列宽按格式留够。原因：同一次会话把日期复制过去时没有写格式，按“日期加时间”显示，窄列整列是 `####`。

11. **r25 一轮之后的口径（`skillInvocationResolver.ts`、`builtinSkillsData.ts`、`deliverablePlaceholderScan.ts`）**
   - 会写文件的内置技能末尾那句收尾要求再补一条：写“缺、没定”之前，先在保存的文件和原始材料里找；材料给了的条件、日期、负责人照样写出，只把真正没有的细节说成缺；文件列了几件待定就说几件，不把其中一件说成唯一。原因：r25 中文 brief 引了逐字稿“如果旧表还有失败……扩大试用先往后推”，回复却写“后推触发条件两份材料都没有”；同一轮英文回复把两件待核对的事说成“the one open verification”。
   - `/research-brief-and-split` 加第 7 步：回复里的方向、状态、待定事项用 brief 的原话，不加 brief 里没有的判断；已知条件和缺的细节分开写，brief 里也这样写。真没写的（名单、复评时间）仍然要说缺。
   - 不改提示词文字的一处：落盘检查不再把写明了要补什么的句子（“待补的是「6 条流程」”“待补的 6 条”）当成占位。原因：r25 中文 brief 因为这一句被退回一次，模型把“待补测”也一起改成了别的说法。“【待补的内容】”、后面没有内容的“待补的是：”仍然退回。

12. **材料里的时间怎么抄、什么算日期冲突（`skillInvocationResolver.ts`、`builtinSkillsData.ts`、`resources/skills/frontend-slides/SKILL.md`、`resources/skill-sources/frontend-slides/merge-to-pptx-hybrid.mjs`）**
   - 会写文件的内置技能末尾再共用一段：跟着一件事走的时间（“检查通过后”“签完再做”）算材料写了时间，成品和回复都照原话写，不说缺，也不换算成材料没有的日期或时刻，只缺具体时刻就只说缺具体时刻；日期的限定词（before、by、on、after、no later than）照抄，材料只写哪天做的不加限定词；没有哪一天能同时满足两处说法，或者材料自相矛盾，才算冲突。真没写的负责人和截止仍然标待定，真冲突仍然要报，两件事是不是同一件没写明就写没写明。
   - `/meeting-summary`：待办表的“截止”和处理原则各补一句同样的口径。原来只写了“来源没说的截止标待定”和“下周三”这类相对日期，没有说跟着一件事走的时间怎么写。“输出后”加两句：回复用用户的语言列出全部待定项和来源自相矛盾的地方；待办时间照搬“截止”一栏。原因：r26 英文纪要把“周二验证完再贴结果”的截止标成来源未定，回复也说缺；r27 英文回复把“周一补齐”写成 by Monday；r28 两份对照材料的回复都没提培训缺截止，中文纪要的“未解决问题”把“等清单核对无误后”说成没有时间。
   - `/research-brief-and-split`：保存后重读时限定词和它出自哪份材料也要对上；“证据优先级”一节写明两处时间先看有没有一天能同时满足。原因：r26 英文 brief 把“某日前”当成“某日当天”，说它和会上的星期几冲突；r11、r19 英文和 r20、r23 中文也报过同样的假冲突；r27 中文 brief 把周报里的“某日前”写成会上说的。
   - 共用的那一段和 `/ppt` 的“交付”再补两条：放进括号、标题或一行小结时限定词也要留；提到前置条件时，后面接的必须是材料列出的那几个条件，某人要做的事另起一句。原因：r29 中文演示稿第 3 页写的是“某日前补齐”“某日前复核”，回复缩成“某人 月/日”，还把这两件待办写成了两个前置条件（页面上的两个条件是补完测试和负责人确认指引）；r8、r12、r14、r26 英文回复也这样缩写过。
   - `/meeting-summary` 末尾的待定行写明：“讨论中”“未解决问题”里没给的时间、没点名的跟进人也算待定。原因：r29 英文第 2 次纪要在“未解决问题”里写了扩大试用没有新时间、没人跟进，末尾待定行和回复却没有列。
   - “暂定”（tentatively）也列进限定词清单；材料没写明两件事是不是同一件时，只写没写明，不写成“时点不一致”“以哪份为准”，两处确实没有一天能同时满足才补一句“如果是同一件，日期对不上”。原因：r30 中文 brief 的风险一栏把“周三只给试用团队开、周三发通知”和“灰度暂定某日、条件满足后再发通知”写成时点不一致，而材料没说是同一次开放，发通知的两处说法也能同时满足；另一份把已经定下的周三开放写成“暂定”；r30 英文演示稿第 3 页标题漏了灰度日期的“暂定”，只写在脚注里。
   - 上一条的边界：只用于材料里叫法不同的两件事；两处写的是同一个人做同一项工作，就是同一件事，没有哪一天能同时满足就要报冲突，两处原话都列出来。没写明是不是同一件时，标题和状态栏也不写成冲突。原因：上一条收紧后，r31 英文对照 brief 把同一个人的“某日前完成导入”和“更晚的一天才能导完”写成“没说是不是同一件，不算冲突”，漏报了真冲突。
   - 前置条件只有材料给了日期才有日期，不借用相关待办的日子。原因：r31 中文 brief 的回复说“两个前置条件安排在周一和周二”，那是两个人待办的日子。
   - `/meeting-summary` 写末尾待定行之前把上面各表过一遍，写着“待定”“待指定”“未指定”的格子都要列进来。原因：r30、r31 的中文纪要表格里标了未指定，末尾待定行和回复没有列。
   - `/ppt` 逐页介绍时照合成脚本打印的文字写。合成脚本 `merge-to-pptx-hybrid.mjs` 在输出末尾按页打印成品里的文字（`Text on each page`）。原因：写进 `slides.json` 的内容在对话历史里会被截短，模型收尾时看不到自己写的页标题；r31 英文回复给封面编了一个标题，还把“工单升级说明等测试结束后校对”说成回退指引；r30 英文回复把页码也说错了。只加一句“照页面写”没有用，重放 5 份里仍有 4 份编标题；把文字打印出来以后，重放 14 份没有再编。

13. **r32 一轮之后的口径（`skillInvocationResolver.ts`、`builtinSkillsData.ts`、`resources/skills/frontend-slides/SKILL.md`、`merge-to-pptx-hybrid.mjs`）**
   - 前置条件和待办分开。原来的例子写“条件可以在那天之前满足”就算一致，等于叫模型替条件找日子，它就把两个人待办的日子当成了两个条件的日子（r32 六份 brief 里四份，一份回复也这样写）。例子删掉，改成固定写法：一处写“条件满足后再做”、另一处写了计划哪天做，两处照写，到那天条件满足了才做；每个条件单独一行，写材料给这个条件本身的完成日期，没给就写没给，不推算来不来得及；待办的日子只写在待办自己那里。只加“不要借”时，重放出稿的四份里仍有两份借；改成固定写法后没有再借。
   - “某天才能做完”（not until）也列进限定词，是最早那天，不写成“某天前”；`/meeting-summary` 的 TL;DR 和“截止”一栏同样照抄。原因：r32 英文对照纪要的小结把“周四才能导完”写成“周四前”，和自己的待办表对不上。
   - 来源说推迟、却没给新日期的事，新日期算待定，不论写在哪一节，连同推迟的条件一起列进末尾待定行和回复。原因：r32 英文第 2 份、中文第 3 份纪要把“如果旧表还有失败……扩大试用先往后推”写进了决策表，末尾待定行和回复都没列新日期未定。
   - `/ppt` 标题里写日期时带上来源的限定词，写不下就不写日期，也不把条件和日期拼成来源没有的期限。合成脚本另加一个检查：标题写了日期，而同一套稿子的文字说这个日期是暂定的，就在输出里点名这一页，要求改标题重新合成。原因：r26–r32 的 24 份成品里有 3 份末页标题丢了“暂定”（r30 中英文各一份、r32 英文一份），其中一份还写成“某日前的两个前置条件”；文字规则已经写过标题也要留，仍然会丢，所以加一个不靠模型自觉的检查。

14. **r33 一轮之后的口径（`skillInvocationResolver.ts`、`builtinSkillsData.ts`、`resources/skills/frontend-slides/SKILL.md`）**
   - “某日前”在英文里写 before，不写 by。by 把当天也算进去，比原文松；材料写“最晚某日”“含当天”才用 by 或 no later than。原因：r33 英文第 1、2 份 brief 和英文第 2 份演示稿的回复都把“某日前”写成了 by。原来的缩写例子自己就写着“by the 8th”，等于在教这种写法，例子一并改掉。
   - 一个日期只属于材料给了它日期的那件事。比较两个日期之前，先看写的是不是同一件事；只有条件、没有日期的一方不会和哪一天对不上。原因：r33 英文第 1 份 brief 拿“灰度日期暂定某日”当成发通知的日子，去和计划发通知的那天比，写成“如果是同一份通知，没有哪一天能同时满足”。材料只说通知要等条件满足，没有给日期。
   - 条件只管材料说它管的那一步，产品含义、风险和下一步里也一样。原因：r33 英文第 3 份 brief 把灰度开放的前置条件扩到了试用开放，中文对照 brief 补了一条材料没写的先后依赖。
   - 人只对来源交给他的事负责：领了待办，不等于是相关问题的跟进人；提议或讨论一件事，不等于是决策人或跟进人。来源没点名就写未指定，末尾待定行和回复也列出来；来源明说谁跟进的照写。`/meeting-summary` 表格的“决策人”和问题“跟进人”两格也写明填什么。原因：r33 中文第 1、2 份和英文第 2、3 份纪要把领了待办的人填成“旧表没读出来”的跟进人，末尾待定行因此漏了这一项；英文第 2 份还把发通知的人写成“旧入口先留着”的决策人。

15. **r34 一轮之后的口径（`skillInvocationResolver.ts`、`builtinSkillsData.ts`）**
   - 日子和事情连着说的（“周五签完再寄”）两样都写全；`/meeting-summary` 把先后两个动作分成两条待办，回复里写待办一条一行，抄“截止”一栏的原文，不把两条并成一句。原因：r34 英文第 3 份纪要的“截止”只写了“周二”，“验证完”留在事项里，回复把两条待办并成一句，“验证之后”就没了。
   - `/meeting-summary` 末尾待定行一格一项、带上行号。原因：r34 中文第 3 份纪要表里两个跟进人写着“未指定”，待定行和回复都没列。只写“都要列进来”压不住；改成按行号逐格列以后，重放 15 份没有再漏。
   - `/research-brief-and-split` 要写“谁决定谁、谁等谁”，先在材料里找到把两件事说在一起的那句话，照它写；找不到就只写这件事本身。原因：r34 中文第 1 份 brief 写“兜底是否成立决定能不能给试用团队开放”，中文第 3 份把相关待办写成测试和确认的“前置工作”，材料都没这么说。上一版写的是“不扩到别的步骤”，仍然有两份越界。
   - 材料没写明两件事是不是同一件时，只写没写明，不再推想“如果是同一件会怎样”。第 12 条里那句“如果是同一件，日期对不上”删掉。原因：r34 中文第 1 份 brief 又用这个句式把发通知的日子和灰度日期放在一起比。去掉以后两个日期照样各写各的，读的人看得到。

16. **r35 一轮之后换做法：不再往技能正文里加规则（`sourceReadingNotes.ts`、`sourceNotesAttachment.ts`、`sourceFactReview.ts`、`skillInvocationResolver.ts`、`builtinSkillsData.ts`）**
   - 共同原因：第 12–15 条每轮都在同一段里加规则，共用段涨到 4,284 字符，模型每次都要自己把抽象规则套到材料上，总会漏一两处；产品里也没有一步拿原材料核对成品。r35 英文第 1 份 brief 把“待补测”写成失败、英文第 2 份纪要把“同意”接到了错的决定上、中文第 3 份 brief 把一份材料的条件套到另一份材料的通知上，都是这么漏的。
   - 读材料时附要点（模型可见）：会写文件的内置技能用 Read 读 `.md`、`.txt` 材料时，主机按原文逐句算出容易看错的地方，放在原文后面的 `<source-notes>` 里，每条带文件名、行号和原话。包括：“同意”接的是哪一句、谁提的事没有人接话、条件管哪一步、时间跟着哪件事、同一行的日期属于哪件事、两份材料里叫法相近的两件事、日期限定词、还没做不等于失败、没给时间或没给新日期。不调用模型，拿不准就不写。界面和会话搜索不显示这一段；本轮自己写出来的文件、用户自装的技能、普通聊天都不附。
   - 收尾核对（退回时模型可见）：成品过了落盘和视觉检查以后，由代码按要点挑出可能写反的行（带“同意”“共识”“失败”这类词的行，和放进决策小节的行；小标题和表头不算），逐条问快模型，三次里两次点到同一行才退回，最多退回两轮。每条都带上相邻的事实（同一个人还提过、说过什么，材料里另一处真失败），免得把写对了的行当成写反。退回的要求以 `<source-fact-check>` 开头，写明成品哪一行、原材料哪一行。只有回复写错时，只要求重写回复；回复里不提这次核对。快模型用不了、超时就放行并留日志。
   - 共用段从 4,284 字符减到 2,009，只留六条原则和“附了要点就逐条对”，并有字数上限的测试。`/research-brief-and-split` 第 6、7 步和“证据优先级”后面那一大段同样减短。
   - `/meeting-summary` 决策表的“决策人”原来写的是“拍板或明确同意这件事的人”，等于叫模型把说“同意”的人填进来，改成只填拍板的人，只有人提议、没人定的放到“讨论中”；处理原则加一条：同意只算同意他接的那句话，连同条件。“关键讨论点”里固定的一行“共识：...”改成“定下的：{谁定了什么；没有就删掉这一行}”——原来每份纪要都会照着写一句“共识”，r35 英文第 3 份的“Consensus: Keep the old entry”就是这么来的。
   - 不改提示词文字的一处：落盘检查不再把指向“待补充”一节的话（“待补充里的会议具体时刻”“已在“待补充”里标注”“详见「待补充」”）当成占位，前提是那一节真有内容。同类的还有文件自己写明要补齐的东西（“样例待补齐”）、写着数量的“剩 6 条待补”。空的那一节、只写着标记的那一节、同一行后面真的占位照样退回。原因：r35 英文第 2 份纪要因为这一句被退回重写；r28、r29、r32、r33 也各有同类误拦。

## 关联回归与提示门回执

- 单测覆盖：`tests/unit/services/skills/builtinSkillScratchGuidance.test.ts`、`tests/security/skillTempWriteRedirect.test.ts`、`tests/unit/tools/modules/network/excelGenerate.test.ts`、`tests/unit/tools/modules/network/readXlsx.test.ts`、`tests/unit/tools/modules/excel/excelAutomate.test.ts`、`tests/unit/tools/modules/excel/workbookCharts.test.ts`、`tests/unit/tools/fullAccessOfficeSkillsPaths.hermetic.test.ts`；第 5–8 条另见 `tests/unit/services/skills/frontendSlidesMerge.test.ts`、`tests/unit/tools/modules/network/xlsxCellView.test.ts`、`tests/unit/tools/modules/network/readXlsx.openpyxl.test.ts`、`tests/unit/agent/runtime/artifactRenderReview.sheetPages.test.ts`、`tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts`、`tests/unit/agent/runtime/requestedOutputs.skillScratch.test.ts`；第 12–15 条见 `tests/unit/services/skills/builtinSkillSourceTiming.test.ts` 和 `tests/unit/services/skills/frontendSlidesMerge.test.ts`；第 11 条见 `tests/unit/services/skills/builtinSkillScratchGuidance.test.ts` 和 `tests/unit/agent/runtime/deliverablePlaceholderContext.test.ts`；第 9 条见 `tests/unit/tools/modules/planning/taskManager.test.ts`、`tests/unit/services/planningTaskStore.tree.test.ts`、`tests/unit/tools/modules/excel/workbookHeaders.test.ts`、`tests/unit/tools/excel/excelEdit.test.ts`、`tests/unit/ipc/settings.excelJson.ipc.test.ts`。
- 提示门回执路径（由 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析，不手动编辑）：`docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`。
