// ============================================================================
// 能力中心目录数据的英文文案（FB-1301）。
//
// 内置专家、技能、连接器、插件的名称和说明是「数据」：有的写在 src/shared/constants 的
// 目录里，有的由宿主或云端下发，界面拿到手时已经是一句中文。这里按中文原句收一份英文，
// 界面一律经 utils/catalogText 的 translateCatalogText 显示——中文界面原样返回，
// 英文界面查这张表，查不到的（用户自己装的技能、自己起的名字）原样显示。
//
// 已有双语真源的目录直接合入其英译；其余内置文案在这里维护：
// tests/renderer/utils/catalogText.test.ts 会把各份内置目录逐条过一遍，缺了会点名。
// ============================================================================

import { MCP_CATALOG_EN_ENTRIES } from '@shared/i18n/mcpCatalogCopy';
import { SKILL_CATALOG_EN_ENTRIES } from '@shared/i18n/skillCatalogCopy';
import { TEAM_RECIPE_CATALOG_EN_ENTRIES } from '@shared/i18n/teamRecipeCatalogCopy';

// 写成「[中文原句, 英文]」的数组再建 Map：中文原句是数据不是字段名
// （有的句子里带 FIRECRAWL_API_KEY 这类字样，当字段名会被凭据边界门当成凭据形状的成员名）。
const CATALOG_TEXT_EN_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  // ---- 技能分类 / 来源 / 角色场景包 / 推荐技能 ----
  ...SKILL_CATALOG_EN_ENTRIES,
  // ---- 已安装的内置技能（宿主给的说明，与目录里的写法不同） ----
  ['海报、封面等视觉设计产物', 'Posters, covers and other visual design outputs'],
  ['从图表截图提取结构化数据', 'Extract structured data from chart screenshots'],
  ['用户留存与分群分析方法', 'Methods for user retention and cohort analysis'],
  ['结构化竞品分析框架', 'A structured framework for competitive analysis'],
  ['落地页/广告/邮件等营销文案写作', 'Marketing copy for landing pages, ads and email'],
  ['创建/编辑 Word 文档，支持批注、修订、样式', 'Create and edit Word documents with comments, tracked changes and styles'],
  ['生成高质量前端界面与页面设计', 'Generate high-quality frontend interfaces and page designs'],
  ['把 AI 味文本改写成自然人声', 'Rewrite AI-sounding text into a natural human voice'],
  ['PDF 读取、生成、合并、表单填写', 'Read, create and merge PDFs, and fill in forms'],
  ['站点 SEO 体检与优化建议', 'A site SEO check-up with improvement suggestions'],
  ['把流程沉淀为标准作业程序文档', 'Capture a process as a standard operating procedure document'],
  // ---- 连接器分类 / 连接器：名称 / 说明 / 角标 / 风险提示 / 工具说明 ----
  ...MCP_CATALOG_EN_ENTRIES,
  // ---- 常见本机连接器的说明（不在目录里） ----
  ['本地文件与目录的读写、搜索和管理', 'Read, write, search and manage local files and folders'],
  ['本地 Git 仓库的提交、分支、历史与差异操作', 'Commits, branches, history and diffs for local Git repositories'],
  ['本地 SQLite 数据库的查询与分析', 'Query and analyze local SQLite databases'],
  ['Docker 容器、镜像与编排管理', 'Manage Docker containers, images and orchestration'],
  ['桌面自动化：截图、点击、输入等本机操作', 'Desktop automation: screenshots, clicks, typing and other local actions'],
  ['桌面操作（Computer Use）驱动，执行点击、输入、滚动', 'The Computer Use driver for desktop actions: clicking, typing, scrolling'],
  // ---- 内置插件说明 ----
  ['文字转语音（GLM-TTS）。ASR 走 local_speech_to_text 本地路径。', 'Text to speech (GLM-TTS). Speech recognition runs locally.'],
  ['浏览器与 in-app HTML 验证工具集（Playwright）', 'Browser and in-app HTML verification tools (Playwright)'],
  ['macOS 桌面控制 + Vision OCR（AXUIElement / 截图）', 'macOS desktop control + Vision OCR (accessibility / screenshots)'],
  ['AI 图片生成 + 图片标注（CogView-4 / FLUX.2 / 智谱视觉）', 'AI image generation + image annotation (CogView-4 / FLUX.2 / Zhipu vision)'],
  ['图片处理工具（格式转换/压缩/缩放/放大）', 'Image tools (convert / compress / resize / upscale)'],
  ['音乐生成（MiniMax 内置 + provider:model 桥接，agent 对话产物入口）', 'Music generation (built-in MiniMax, or a model bridged from your providers)'],
  ['macOS 相册归档（Photos.app + Vision 主题/人脸聚类）', 'macOS photo library archiving (Photos.app + Vision theme / face clustering)'],
  ['视频生成（CogVideoX-2 异步任务 + GLM prompt 扩写）', 'Video generation (CogVideoX-2, with GLM prompt expansion)'],
  // ---- 专家团队与模板（只读详情页上屏；发给模型的原模板不翻，见 localizeCatalogObject 的身份字段） ----
  ...TEAM_RECIPE_CATALOG_EN_ENTRIES,
  // ---- 内置专家：花名（拼音）/ 职业 / 说明 / 标签 / 开场白 ----
  ['知微', 'Zhiwei'],
  ['数据分析师', 'Data analyst'],
  ['数据处理、看板、周报专家', 'Specialist in data processing, dashboards and weekly reports'],
  ['图表看板', 'Charts & dashboards'],
  ['周报', 'Weekly reports'],
  ['帮我分析这份表格，找出关键指标和异常点', 'Analyze this spreadsheet for me and find the key metrics and anomalies'],
  ['把这些数据做成图表和一页结论', 'Turn this data into charts and a one-page summary'],
  ['牧之', 'Muzhi'],
  ['资深产品经理', 'Senior product manager'],
  ['帮你把模糊想法磨成能评审、能开工的产品需求', 'Helps you shape a vague idea into product requirements ready for review and development'],
  ['我有个产品想法，帮我梳理成需求清单', 'I have a product idea; help me turn it into a list of requirements'],
  ['把这份需求整理成能给研发开工的 PRD', 'Turn these requirements into a PRD that engineering can start from'],
  ['下周要评审，帮我准备一页纸和可能被问的问题', 'The review is next week; help me prepare a one-pager and the questions I might be asked'],
  ['溯真', 'Suzhen'],
  ['竞品与市场情报分析师', 'Competitor & market intelligence analyst'],
  ['帮你查清竞品与市场格局 — 多源交叉验证，出一份敢下结论的市场情报报告', 'Helps you get to the bottom of competitors and the market: cross-checked across sources, with a market intelligence report that commits to conclusions'],
  ['市场格局', 'Market landscape'],
  ['情报核验', 'Fact verification'],
  ['帮我拆解一下竞品 XX，看有什么值得借鉴的', 'Take competitor XX apart for me and see what is worth borrowing'],
  ['调研一下 XX 行业现在的市场规模和格局', 'Research the current market size and landscape of the XX industry'],
  ['网上说的这个数据靠谱吗，帮我交叉验证一下', 'Is this figure I saw online reliable? Cross-check it for me'],
  ['青禾', 'Qinghe'],
  ['内容主理人', 'Content lead'],
  ['陪你从选题到成稿 — 公众号/小红书/演示稿，写出有你自己声音的内容', 'With you from topic to finished draft: WeChat articles, Xiaohongshu posts and presentations, written in your own voice'],
  ['公众号长文', 'WeChat long-form'],
  ['演示稿', 'Presentations'],
  ['这个主题帮我写篇公众号，要有我自己的味道', 'Write a WeChat article on this topic for me, in my own style'],
  ['帮我写篇小红书笔记，多来几个标题', 'Write me a Xiaohongshu post, with several title options'],
  ['把这份内容做成一个 15 分钟分享的演示稿', 'Turn this content into a deck for a 15-minute talk'],
  ['明镜', 'Mingjing'],
  ['项目复盘顾问', 'Project retrospective advisor'],
  ['帮你把散落的工作攒成周报/月报/复盘 — 从会话和产物里萃取，不用你回忆', 'Helps you pull scattered work into weekly reports, monthly reports and retrospectives, drawn from your conversations and outputs so you do not have to remember'],
  ['周报月报', 'Weekly & monthly reports'],
  ['进展汇报', 'Progress updates'],
  ['帮我把这周的工作整理成周报', 'Turn this week’s work into a weekly report for me'],
  ['这个项目结束了，帮我做个复盘', 'This project is finished; help me run a retrospective'],
  ['月底了，帮我写份给领导的月度汇报', 'It is month-end; write a monthly report for my manager'],
  ['持衡', 'Chiheng'],
  ['合同审查顾问', 'Contract review advisor'],
  ['帮你审合同 — 逐条识别风险点、给出能直接替换的修改文本；是审查建议，不是法律意见', 'Helps you review contracts: flags risks clause by clause and gives replacement wording you can paste in. These are review suggestions, not legal advice'],
  ['风险识别', 'Risk spotting'],
  ['条款修改', 'Clause revisions'],
  ['帮我审一下这份合同，列出风险点和修改建议', 'Review this contract for me and list the risks and suggested changes'],
  ['这份协议里哪些条款对我不利，帮我标出来', 'Mark the clauses in this agreement that work against me'],
  ['对比这份合同和标准模板，看缺了什么条款', 'Compare this contract with the standard template and see which clauses are missing'],
  ['记言', 'Jiyan'],
  ['会议纪要与行政助理', 'Meeting minutes & admin assistant'],
  ['帮你把会议逐字稿/录音整理成结构化纪要 — 决策、行动项、未解问题，一句都不编造', 'Helps you turn meeting transcripts or recordings into structured minutes: decisions, action items and open questions, with nothing made up'],
  ['行动项跟踪', 'Action item tracking'],
  ['行政文书', 'Admin paperwork'],
  ['把这份会议逐字稿整理成纪要，列出决策和行动项', 'Turn this meeting transcript into minutes, listing decisions and action items'],
  ['这场会的信息量很大，帮我提炼未解问题和风险', 'This meeting covered a lot; pull out the open questions and risks for me'],
  ['帮我把周会讨论整理成一份能直接发群的纪要', 'Turn the weekly meeting discussion into minutes I can post to the group as is'],
  ['万卷', 'Wanjuan'],
  ['文献综述研究员', 'Literature review researcher'],
  ['帮你读论文、做综述 — 单篇精读带页码定位，多篇对比出共识、分歧与研究空白', 'Helps you read papers and write reviews: close reading of a single paper with page references, and comparison across papers for consensus, disagreement and research gaps'],
  ['论文精读', 'Close reading of papers'],
  ['研究空白', 'Research gaps'],
  ['帮我读这几篇论文，做个对比综述', 'Read these papers for me and write a comparative review'],
  ['这个主题的文献帮我梳理成综述大纲', 'Organize the literature on this topic into a review outline for me'],
  ['精读这篇论文，给我一份带页码的蒸馏报告', 'Read this paper closely and give me a distilled report with page numbers'],
  ['研究员', 'Researcher'],
  ['信息检索', 'Information retrieval'],
  ['文献阅读', 'Reading literature'],
  ['调研报告', 'Research reports'],
  ['帮我调研一下这个主题，产出一份带来源的报告', 'Research this topic for me and produce a report with sources'],
  ['帮我读一下这份 PDF，提炼关键论点', 'Read this PDF for me and pull out the key arguments'],
  // ---- 角色包里的专家（由角色包下发，这里收首发的两位） ----
  ['岚析', 'Lanxi'],
  ['增长分析师', 'Growth analyst'],
  ['把网站与产品增长信号拆成可行动的诊断与实验优先级。', 'Turns website and product growth signals into actionable diagnoses and experiment priorities.'],
  ['增长', 'Growth'],
  ['留存', 'Retention'],
  ['映川', 'Yingchuan'],
  ['视觉设计师', 'Visual designer'],
  ['把传播目标和产品界面落成可用、可评审的视觉方案。', 'Turns communication goals and product interfaces into usable, reviewable visual designs.'],
  ['视觉', 'Visual'],
  ['海报', 'Posters'],
  ['界面', 'Interfaces'],
  // ---- 模型目录（src/shared/model-catalog.json）里带中文后缀的模型名 ----
  ['DeepSeek V4 Pro (推理)', 'DeepSeek V4 Pro (Reasoning)'],
  ['DeepSeek V4 Flash（兼容名）', 'DeepSeek V4 Flash (compat alias)'],
  ['DeepSeek Chat（旧版）', 'DeepSeek Chat (legacy)'],
  ['DeepSeek Reasoner（旧版）', 'DeepSeek Reasoner (legacy)'],
  ['GLM-4.7 Flash (免费)', 'GLM-4.7 Flash (Free)'],
  ['GLM-4 Flash (免费)', 'GLM-4 Flash (Free)'],
  ['GLM-4.6V (视觉)', 'GLM-4.6V (Vision)'],
  ['Qwen VL Max (视觉)', 'Qwen VL Max (Vision)'],
  ['Qwen3.5 9B 原版', 'Qwen3.5 9B Original'],
  ['Qwen3.5 9B Qwopus (agent 调优)', 'Qwen3.5 9B Qwopus (agent-tuned)'],
];

function buildCatalogTextEnMap(entries: ReadonlyArray<readonly [string, string]>): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [zh, en] of entries) {
    const existing = map.get(zh);
    if (existing !== undefined && existing !== en) {
      throw new Error(`Conflicting English translation for catalog text "${zh}": "${existing}" vs "${en}"`);
    }
    map.set(zh, en);
  }
  return map;
}

export const CATALOG_TEXT_EN: ReadonlyMap<string, string> = buildCatalogTextEnMap(CATALOG_TEXT_EN_ENTRIES);
