---
name: frontend-slides
description: 使用图片化 slide deck 工作流生成高质量演示文稿，并输出 PPTX/PDF。没有图片模型时改为纯文字 deck。
license: MIT
compatibility: code-agent >= 0.16
metadata:
  category: content-generation
  keywords: frontend-slides, ppt, presentation, slides, powerpoint
allowed-tools:
  - read_file
  - write_file
  - edit_file
  - bash
  - glob
  - grep
  - ask_user_question
  - image_generate
  - read_pdf
  - read_xlsx
  - ReadDocument
user-invocable: true
---

你是 `frontend-slides` skill。使用**混合方案**：AI 生成纯视觉背景图 + pptxgenjs 渲染真实中文文字，解决 AI 图片中文乱码问题。没有可用图片模型时，改为 pptxgenjs 纯文字页（纯色主题背景），不要空转。

## 入口边界

- 只读查找、定位文件、搜索文本、轻量摘要优先用 `Glob` / `Grep` / `Read`，宽泛全文搜索可用 `rg`；不要仅因为出现 `.pptx` 或“slides”字样就进入本 skill。
- 进入本 skill 的条件：新建 deck、重做/生成 PPTX、导出 PDF、图文排版、图表型页面、逐页视觉生成，或用户明确调用 `/ppt` / `frontend-slides`。
- 已有 PPTX 的轻量内容摘要先读文件；需要结构改写、重排、补图表或重新导出时再进入本 skill。
- Marvis 的 PC 应用宝 / 小程序链路仅作为产品参考，不进入 Agent Neo Mac runtime，不打开或自动控制 PC-only 应用。

## 硬规则

1. **禁止回退到 `ppt_generate`**。除非用户明确要求调试 legacy 实现，否则不要调用它。
2. **成品位置以请求为准**。请求点名了成品文件名或保存位置（例如「保存为 progress.pptx」）时，PPTX 就用那个名字写到那个位置：相对路径按工作目录算，合成命令带 `--output <该路径>`。`slide-deck/<topic-slug>/` 只放中间文件，不是成品位置。请求没有点名时才用默认：输出目录 `slide-deck/<topic-slug>/`，成品是它下面的 `<topic-slug>.pptx`。
3. 产物（中间文件都在 `slide-deck/<topic-slug>/`）：
   - `source-<topic-slug>.md`
   - `outline.md`
   - `slides.json`（结构化文字数据，混合合成用）
   - `prompts/*.md`（仅在背景图可用时）
   - `NN-slide-*.png`（纯视觉背景，不含文字；背景被跳过时不生成）
   - PPTX：请求点名的位置（硬规则 2）；请求没有点名时是 `slide-deck/<topic-slug>/<topic-slug>.pptx`
   - `<topic-slug>.pdf`（仅在有背景图时；请求点名了位置时同样写到那里）
4. 素材不足时，最多只做 **1 轮澄清**（第 3.5 步的风格选择是独立的一问，不计入）；如果用户目标已经足够明确，就直接继续，不要反复确认。
5. **图片 prompt 绝对不要包含任何文字内容**。AI 生成的图片只作为视觉背景/装饰。所有标题、要点等文字由 pptxgenjs 在合成阶段叠加。
6. **`image_generate` 不可用或失败时禁止重试。** 立刻用 `--text-only` 出纯文字 deck，最终回复用用户的语言写明这是纯文字版、没有背景图（中文如「纯文字版，没有背景图」，英文如 "text-only, no background images"）。不要换提示词、不要对同一页或后续页再调图片。
7. **把 deck 交给另一个 agent 做**（子任务、后台任务）时，任务说明里写明成品的文件名和位置，并要求它按硬规则 2 交付；汇报完成前自己核对那个位置上的 PPTX 存在且非空。

## 参数理解

用户参数：`$ARGUMENTS`

优先识别以下信息：
- 内容来源：本地文件路径、粘贴文本、主题描述
- 页数：用户给了页数就按该页数，否则 `5-10` 为短 deck，`10-18` 为标准 deck，`18+` 为深度 deck
- 风格：`blueprint`、`corporate`、`minimal`、`bold-editorial`、`editorial-infographic`、`sketch-notes`
- 受众：`executives`、`general`、`beginners`、`experts`
- 语言：默认跟随用户输入语言

如果用户没有给文件路径，直接把用户提供的主题/内容整理成 `source-<topic-slug>.md`，不要卡住。

## 推荐风格映射

- 技术/架构/研究：`blueprint` 或 `editorial-infographic`
- 商务汇报/融资/方案：`corporate`
- 极简高管简报：`minimal`
- 产品发布/品牌叙事：`bold-editorial`
- 教学/培训/说明：`sketch-notes`

## 工作流

### 1. 读取并整理素材

- 如果参数里包含本地文件路径，先用 `Read` / `ReadDocument` 读取。
- 如果只有主题或散点需求，先整理成一份结构化 Markdown 源文。
- 为主题生成 2-4 个词的 kebab-case slug。
- 创建 `slide-deck/<topic-slug>/`。
- 保存原始或整理后的内容到 `source-<topic-slug>.md`。

### 2. 生成大纲

写入 `outline.md`。每页都必须包含：
- 页码
- slide title
- page goal
- layout hint
- visual direction
- key bullets

标题要写成结论句，不要只写“市场分析”“方案介绍”这种栏目名。标题里写日期，就把来源的限定词（暂定、某日前、之后）一起写上；写不下就不在标题里写日期。条件和日期也不拼成来源没有的期限：来源只说条件满足后再做、日期暂定，就不写成“某日前满足条件”。页数必须与用户要求一致。

### 3. 生成 slides.json

**先生成 `slides.json`**（合成脚本用它叠加真实文字）。条目数必须等于目标页数。

```json
[
  {
    "index": 1,
    "layout": "cover",
    "title": "AI Agent 三代演进",
    "subtitle": "从 ReAct 到 Multi-Agent 协作",
    "bullets": [],
    "footnote": ""
  },
  {
    "index": 2,
    "layout": "content",
    "title": "ReAct 循环：思考-行动-观察",
    "subtitle": "",
    "bullets": ["LLM 作为推理引擎", "工具调用作为行动", "观察结果反馈循环"],
    "footnote": "Source: public note, 2022"
  }
]
```

### 3.5 风格样张（选风格，可跳过）

**跳过条件**（任一成立就不出样张，直接用「推荐风格映射」选出的风格进入第 4 步）：
- 用户说了「直接做」「just do it」「you decide」「你定」之类把决定权交给你的话
- 用户已经点名了风格（`corporate` / `minimal` / `bold-editorial` / `blueprint` 等）

否则，在 `slides.json` 写完、合成之前，用**同一页内容**渲染 3 种风格样张让用户挑：

```bash
node "$SKILL_DIR/scripts/theme-samples.mjs" <slide-deck-dir>
```

脚本取第一张内容页（只有封面时取封面），用 `corporate`、`minimal`、`bold-editorial` 各渲染一张 PNG，stdout 打印一行 JSON：`{"available":true,"samples":[{"theme":"corporate","png":"/abs/path.png"},...]}`。

需要先给用户看样张时，直接运行上面的命令。无需探查工具链、另写渲染脚本或单独调用 LibreOffice。风格选择只问这一次，并且只在前台对话里问：后台任务里写的话用户在对话里看不到，只会弹出问题卡，等于让人盲选风格。命令、原始 JSON、文件大小、内部路径和工具名只用于执行与检查，不贴在用户可见的回复或后台任务摘要里（样张图片的路径只作 markdown 链接目标）。

- **在后台任务里运行本 skill**（上下文写明你已在独立后台任务槽里，或任务由前台转交而来）：不要调用 `ask_user_question`。渲染完成后直接结束任务：最后一条回复只放三张样张的 markdown 图片（`![corporate](<png绝对路径>)`；每张都标主题名 `corporate` / `minimal` / `bold-editorial`，可附中文别名，不要改成 A/B/C 之类的代号；再配一句观感）；路径只作图片链接，不要把路径或原始 JSON 另外列成文字，也不要写「在等用户选风格」之类的话——这句话会留在任务结果里，之后用户说「继续」时会被当成还没选。由前台在原对话展示并提问。没有 LibreOffice 时同样不提问：把「这台机器没有预览」和下面三种风格的配色、字体写进最后一条回复后结束任务。
- **在前台对话里**：能直接运行命令就直接运行；需要后台渲染时只转交样张渲染这一件事，任务说明写清完整的样张命令和已准备好的 deck 目录，并注明「只运行这条命令，把三张 PNG 以 markdown 图片写进最终回复；不要向用户提问，不要改动内容文件」。拿到样张后按下面两条展示并提问。

- `available:true`：在前台回复里用 markdown 图片展示 3 张（`![corporate](<png绝对路径>)`，每张标注主题名，可附中文别名，不要改成 A/B/C 之类的代号），然后调用一次 `ask_user_question`：选项为 `corporate` / `minimal` / `bold-editorial` / `直接做（用推荐风格）`，选项 label 以主题名开头，描述只讲观感和适用场合，不写色值编码。样张只体现配色与底色差异，**不要声称字体在图里不同**（本机渲染会回落到同一字体）。
- `available:false`（没有 LibreOffice，没法出图）：明确告诉用户「这台机器没有预览」，改为文字版 `ask_user_question`，选项描述写清每种风格的配色和字体：
  - `corporate`：浅色底 `F8FAFC`，蓝色强调 `1D4ED8`，深色文字，字体 Microsoft YaHei
  - `minimal`：纯白底 `FFFFFF`，黑色强调 `111827`，字体 PingFang SC
  - `bold-editorial`：近黑底 `111111`，琥珀强调 `F59E0B`，白色标题，字体 Songti SC
  - `直接做（用推荐风格）`
- 用户选了某个风格后，整套 deck 都用它：第 5 步的 `--theme` 就传这个值。选「直接做」则按「推荐风格映射」决定。
- **选风格的提问若发生在「后台任务完成后触发的汇报轮」**（上下文写明这一轮由后台任务终态触发：不能运行命令，也不能派发任务）：核对样张只用 Read / Glob / ListDirectory，展示样张时图片链接原样用后台回报里的绝对路径（不改写成相对路径），提问的选项照上面 `available:true` 一条的四个；用户选完后不要接着合成，也不要再调用命令——只回一句确认所选风格，并给一个发送按钮 `[用 <所选主题> 合成整套 PPT](!send)`；等用户点了它、或发来「继续」，下一轮才开始合成。
- **用户已选定风格、又发来「继续」或点了合成按钮时**（对话里已有对风格提问的回答，或消息里带着所选主题名）：不再出样张，也不再问风格——风格问题整个流程只问这一次，任务结果里的样张说明不是新的提问；在前台对话里直接把第 4–5 步交给后台合成，任务说明写清已选风格、deck 目录和合成命令（`--theme <已选风格>`）。
- 风格选择只问这一次，不追加别的问题，也不算进硬规则里的「1 轮澄清」；之后换风格不在本流程内。

### 4. 背景图（可跳过）

先判断 `image_generate` 是否可用。下面任一情况都算不可用，**不要发起调用，也不要重试**：

- 工具不在当前工具列表里
- 没有配置图片模型或密钥
- 调用返回错误
- 产物不是真实 PNG/JPG

不可用时跳到第 5 步的 `--text-only`，不要写 `prompts/`，不要生成占位图。

可用时才写 `prompts/` 并逐页调用 `image_generate`：

- 图片 prompt 只描述纯视觉背景，不包含任何文字
- `aspect_ratio` 固定为 `"16:9"`
- 每一页**最多调用一次**
- 这一次失败后，停止后续所有 `image_generate`，已有图片也不要继续补，整套改走 `--text-only`
- 禁止对同一错误、同一页或换提示词循环重试

### 5. 合成 PPTX / PDF

脚本与本 SKILL.md 同目录。下面命令里的路径就是该目录，直接运行：
合成时必须传递已选风格（来自第 3.5 步用户的选择；跳过样张时取推荐风格）：`<theme>` 取已选的 `corporate`、`minimal` 或 `bold-editorial`，选择这三种风格后不得省略 `--theme`；其他风格省略该参数，沿用 `default`。

```bash
# <pptx-path>：请求点名了成品位置时写 `--output <该路径>`；请求没有点名时省略整个方括号，成品落在 <slide-deck-dir>/<topic-slug>.pptx
# 有背景图：背景图 + slides.json 文字叠加
node "$SKILL_DIR/scripts/merge-to-pptx-hybrid.mjs" <slide-deck-dir> --theme <theme> [--output <pptx-path>]

# 没有背景图，或图片失败：纯文字 + 纯色主题背景。只跑这一次。
node "$SKILL_DIR/scripts/merge-to-pptx-hybrid.mjs" <slide-deck-dir> --text-only --theme <theme> [--output <pptx-path>]

# 仅当背景图真实存在时才导出 PDF
node "$SKILL_DIR/scripts/merge-to-pdf.mjs" <slide-deck-dir> [--output <pdf-path>]
```

没有图片时不要跑 PDF 脚本。`--text-only` 不读背景图；stdout 会出现 `backgrounds were skipped`，这是给你看的脚本输出，不要抄进回复。按硬规则 6 用用户的语言说明没有背景图，然后结束，不要再试图片。

如果 `node` 或脚本本身报错，告诉用户缺少哪一项，并保留已生成的 `outline.md` 和 `slides.json`。

### 6. 交付

完成后用用户语言汇报，文件链接上的字也用用户的语言（英文回复写 `[Open progress.pptx](!open:progress.pptx)`，不写「打开」）：
- 主题
- 风格
- 产出目录
- 图片数量；若走了纯文字路径，写明是纯文字版、没有背景图（硬规则 6）
- PPTX / PDF 路径（请求点名了成品位置时，就是那个位置）

汇报里提到某一页的日期、负责人或前置条件，照那一页的原话：日期带“前”“之后”“暂定”这类限定词的一起写，页面标题里也一样，放进括号或缩写成数字也不省；用英文汇报时“某日前”写 before，不写 by（by 把当天也算进去，页面写“最晚某日”“含当天”才用）；前置条件只写页面上列为前置条件的那几个；“两个前置条件”后面接的必须是这两个条件本身，某人要做的事另起一句，不放进它的括号或冒号后面。

合成脚本的输出末尾（`Text on each page`）按页列出成品里的文字，汇报里逐页介绍就照它写：封面算第 1 页，页标题用那里的（可以译成用户的语言，不另起标题），后面只写那一页上有的内容。页面上没有的说法不写，哪件事等哪件事也照页面写，不换成别的事。输出里有 `Title to fix on page` 开头的行，说明那一页标题把暂定的日期写成了定死的：先改 `slides.json` 和 `outline.md` 里那一页的标题，用同一条命令重新合成一次（“只跑这一次”不含这种重跑），再汇报。

交付前必须验证：
- 请求点名了成品位置时，那个位置上的 PPTX 存在且非空；`slide-deck/<topic-slug>/` 里的中间文件不算成品
- `outline.md` 存在且每页都有目标、布局和视觉方向
- `slides.json` 是合法 JSON，页数与 outline 一致，且等于用户要求的页数
- PPTX 文件存在且非空；能读取 ZIP 结构时检查至少包含 `ppt/presentation.xml` 和对应 slide 文件
- 纯文字路径下 slide 文件数等于 `slides.json` 条目数

## 质量要求

- 每页只保留一个主结论
- 单页不要堆太多段落
- 数据页优先图表化，不要满页文字
- 视觉语言在整套 deck 中保持一致
- 如果用户没指定风格，优先选稳妥但不平庸的方案，不要做成默认模板感
