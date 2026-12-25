import { SKILL_CATALOG_IDS } from '../constants/skillCatalogIds';
import type { SkillCategory } from '../contract/skillRepository';

type CatalogTextPair = { readonly zh: string; readonly en: string };
type NamedCopy = { name: CatalogTextPair; description: CatalogTextPair };
type SkillCopy = { displayName: CatalogTextPair; description: CatalogTextPair; badge?: CatalogTextPair };

// Built-in catalog copy. The host keeps the legacy zh payload; the renderer lookup uses these same pairs.
export const SKILL_CATEGORY_COPY = {
  'docs-office': {
    label: { zh: '文档办公', en: 'Documents & office' },
    description: { zh: 'PPT、Excel、Word、PDF、会议纪要', en: 'Slides, Excel, Word, PDF, meeting minutes' },
  },
  'data-analysis': {
    label: { zh: '数据分析', en: 'Data analysis' },
    description: { zh: '数据清洗、图表提取、留存分析', en: 'Data cleaning, chart extraction, retention analysis' },
  },
  'design-creative': {
    label: { zh: '设计创意', en: 'Design & creative' },
    description: { zh: '界面设计、海报、品牌、视频', en: 'UI design, posters, branding, video' },
  },
  'content-marketing': {
    label: { zh: '内容营销', en: 'Content & marketing' },
    description: { zh: '文案、SEO、社媒、竞品情报', en: 'Copywriting, SEO, social media, competitor intel' },
  },
  product: {
    label: { zh: '产品管理', en: 'Product management' },
    description: { zh: '需求梳理、PRD、评审准备', en: 'Requirements, PRDs, review prep' },
  },
  research: {
    label: { zh: '研究调研', en: 'Research' },
    description: { zh: '深度调研、文献综述、用户研究', en: 'Deep research, literature reviews, user research' },
  },
  automation: {
    label: { zh: '效率自动化', en: 'Productivity & automation' },
    description: { zh: '文件整理、流程文档、状态报告', en: 'File organizing, process docs, status reports' },
  },
  development: {
    label: { zh: '开发工程', en: 'Engineering' },
    description: { zh: '调试、测试、代码审查、MCP 构建', en: 'Debugging, testing, code review, building MCP servers' },
  },
} satisfies Record<SkillCategory, { label: CatalogTextPair; description: CatalogTextPair }>;

export const SKILL_REPOSITORY_COPY = {
  'anthropic-skills': {
    name: { zh: 'Anthropic Skills（社区镜像）', en: 'Anthropic Skills (community mirror)' },
    description: { zh: 'Anthropic 文档与创意 Skills（Word/PPT/PDF/前端设计/主题工厂），托管于社区镜像仓库', en: 'Anthropic document and creative skills (Word / slides / PDF / frontend design / theme factory), hosted in a community mirror repository' },
    author: { zh: 'Anthropic（社区镜像）', en: 'Anthropic (community mirror)' },
  },
  superpowers: {
    name: { zh: 'Superpowers Workflow', en: 'Superpowers Workflow' },
    description: { zh: '开发工作流 Skills（TDD、调试、代码审查、实施计划）', en: 'Development workflow skills (TDD, debugging, code review, implementation plans)' },
    author: { zh: 'obra', en: 'obra' },
  },
  'composio-skills': {
    name: { zh: 'Composio Productivity', en: 'Composio Productivity' },
    description: { zh: '生产力 Skills（文件整理, 会议分析, 简历生成）', en: 'Productivity skills (file organizing, meeting analysis, résumé writing)' },
    author: { zh: 'ComposioHQ', en: 'ComposioHQ' },
  },
  'pm-claude-skills': {
    name: { zh: 'PM Professional Skills', en: 'PM Professional Skills' },
    description: { zh: '160+ 职业 Skills（产品/数据/销售/HR/法律/财务/客户成功）', en: '160+ professional skills (product / data / sales / HR / legal / finance / customer success)' },
    author: { zh: 'mohitagw15856', en: 'mohitagw15856' },
  },
  'marketing-skills': {
    name: { zh: 'Marketing Skills', en: 'Marketing Skills' },
    description: { zh: '40+ 营销 Skills（SEO/文案/CRO/增长/定价/竞品）', en: '40+ marketing skills (SEO / copywriting / CRO / growth / pricing / competitors)' },
    author: { zh: 'coreyhaines31', en: 'coreyhaines31' },
  },
  'second-brain-skills': {
    name: { zh: 'Second Brain Skills', en: 'Second Brain Skills' },
    description: { zh: '知识工作 Skills（品牌系统/SOP/程序化视频/PPT 生成）', en: 'Knowledge work skills (brand systems / SOPs / programmatic video / slide generation)' },
    author: { zh: 'coleam00', en: 'coleam00' },
  },
  archify: {
    name: { zh: 'Archify Architecture Diagrams', en: 'Archify Architecture Diagrams' },
    description: { zh: '从系统描述或代码库生成可交互、可分享的架构与流程图', en: 'Generate interactive, shareable architecture and flow diagrams from a system description or a codebase' },
    author: { zh: 'tt-a1i', en: 'tt-a1i' },
  },
} satisfies Record<string, NamedCopy & { author: CatalogTextPair }>;

const BADGE_COPY = {
  productionGrade: { zh: '官方生产级', en: 'Official, production-grade' },
  official: { zh: '官方', en: 'Official' },
  officialPopular: { zh: '官方热门', en: 'Official, popular' },
  communityFavorite: { zh: '社区热门', en: 'Community favorite' },
  communityMostPopular: { zh: '社区最热', en: 'Most popular in the community' },
} satisfies Record<string, CatalogTextPair>;

export const RECOMMENDED_SKILL_COPY = {
  [SKILL_CATALOG_IDS.pptx]: {
    displayName: { zh: 'PPT 演示文稿', en: 'PowerPoint slides' },
    description: { zh: '创建/编辑 PowerPoint，支持模板、版式、演讲备注', en: 'Create and edit PowerPoint decks with templates, layouts and speaker notes' },
    badge: BADGE_COPY.productionGrade,
  },
  [SKILL_CATALOG_IDS.docx]: {
    displayName: { zh: 'Word 文档', en: 'Word documents' },
    description: { zh: '创建/编辑 Word 文档，支持目录、表格、批注、修订', en: 'Create and edit Word documents with tables of contents, tables, comments and tracked changes' },
    badge: BADGE_COPY.productionGrade,
  },
  [SKILL_CATALOG_IDS.pdf]: {
    displayName: { zh: 'PDF 处理', en: 'PDF tools' },
    description: { zh: '提取文本/表格、合并拆分、表单填写、OCR', en: 'Extract text and tables, merge and split, fill forms, OCR' },
    badge: BADGE_COPY.productionGrade,
  },
  [SKILL_CATALOG_IDS.xlsx]: {
    displayName: { zh: 'Excel 表格', en: 'Excel spreadsheets' },
    description: { zh: '创建/编辑电子表格，公式、图表、数据转换', en: 'Create and edit spreadsheets: formulas, charts, data conversion' },
  },
  [SKILL_CATALOG_IDS.meetingSummary]: {
    displayName: { zh: '会议纪要', en: 'Meeting minutes' },
    description: { zh: '会议录音/转录整理为结构化纪要与待办', en: 'Turn meeting recordings or transcripts into structured minutes and action items' },
  },
  [SKILL_CATALOG_IDS.docCoauthoring]: {
    displayName: { zh: '文档共创', en: 'Document co-writing' },
    description: { zh: '引导式协作撰写提案、技术规范、决策文档', en: 'Guided co-writing of proposals, technical specs and decision documents' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.internalComms]: {
    displayName: { zh: '内部沟通', en: 'Internal communications' },
    description: { zh: '撰写状态报告、领导层更新、公告、FAQ', en: 'Write status reports, leadership updates, announcements and FAQs' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.reviewerFacingDelivery]: {
    displayName: { zh: '面向评审的交付', en: 'Reviewer-ready delivery' },
    description: { zh: '把表格、PR、handoff、审批材料整理成一眼可审的产物', en: 'Shape spreadsheets, PRs, handoffs and approval materials into something reviewable at a glance' },
  },
  [SKILL_CATALOG_IDS.dataCleaning]: {
    displayName: { zh: '数据清洗', en: 'Data cleaning' },
    description: { zh: '去重、缺失值、异常值处理与数据规整', en: 'Deduplicate, handle missing values and outliers, tidy data' },
  },
  [SKILL_CATALOG_IDS.dataAnalysisHelper]: {
    displayName: { zh: '数据分析助手', en: 'Data analysis helper' },
    description: { zh: '探索性分析、统计洞察、自动可视化', en: 'Exploratory analysis, statistical insights, automatic charts' },
  },
  [SKILL_CATALOG_IDS.chartDataExtractor]: {
    displayName: { zh: '图表数据提取', en: 'Chart data extraction' },
    description: { zh: '从图表截图中提取出结构化数据表格', en: 'Extract a structured data table from a chart screenshot' },
  },
  [SKILL_CATALOG_IDS.cohortAnalysis]: {
    displayName: { zh: '留存分群分析', en: 'Cohort retention analysis' },
    description: { zh: 'Cohort 留存分析框架与解读', en: 'A cohort retention analysis framework and how to read it' },
  },
  [SKILL_CATALOG_IDS.sqlQueryExplainer]: {
    displayName: { zh: 'SQL 解释器', en: 'SQL explainer' },
    description: { zh: '把 SQL 查询翻译成业务语言，辅助非技术人员理解', en: 'Translate SQL queries into business language for non-technical readers' },
  },
  [SKILL_CATALOG_IDS.dashboardBrief]: {
    displayName: { zh: '仪表盘设计', en: 'Dashboard design' },
    description: { zh: '指标看板的设计 brief 与指标框架', en: 'A design brief and metric framework for a KPI dashboard' },
  },
  [SKILL_CATALOG_IDS.frontendDesign]: {
    displayName: { zh: '前端界面设计', en: 'Frontend UI design' },
    description: { zh: '生成有辨识度的生产级 Web 界面，摆脱 AI 模板审美', en: 'Generate distinctive, production-grade web interfaces that do not look like AI templates' },
    badge: BADGE_COPY.officialPopular,
  },
  [SKILL_CATALOG_IDS.canvasDesign]: {
    displayName: { zh: '视觉海报设计', en: 'Poster & visual design' },
    description: { zh: '用设计哲学生成海报、封面等静态视觉作品', en: 'Create posters, covers and other static visuals from a design philosophy' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.themeFactory]: {
    displayName: { zh: '主题工厂', en: 'Theme factory' },
    description: { zh: '给幻灯片/文档/落地页套用 10 套字体配色主题', en: 'Apply one of 10 font and color themes to slides, documents or landing pages' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.brandVoiceGenerator]: {
    displayName: { zh: '品牌系统生成', en: 'Brand system generator' },
    description: { zh: '一次定义品牌色/语气，供其他产物复用保持一致', en: 'Define brand colors and voice once so every other output stays consistent' },
  },
  [SKILL_CATALOG_IDS.remotion]: {
    displayName: { zh: '程序化视频', en: 'Programmatic video' },
    description: { zh: '用 Remotion + React 以代码生成视频', en: 'Generate video from code with Remotion + React' },
  },
  [SKILL_CATALOG_IDS.slackGifCreator]: {
    displayName: { zh: 'GIF 动图制作', en: 'GIF maker' },
    description: { zh: '制作适配聊天工具的小尺寸动画 GIF', en: 'Make small animated GIFs sized for chat apps' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.copywriting]: {
    displayName: { zh: '营销文案', en: 'Marketing copy' },
    description: { zh: '落地页、广告、邮件等营销文案撰写', en: 'Write marketing copy for landing pages, ads and email' },
    badge: BADGE_COPY.communityFavorite,
  },
  [SKILL_CATALOG_IDS.contentStrategy]: {
    displayName: { zh: '内容策略', en: 'Content strategy' },
    description: { zh: '内容规划、选题、分发渠道策略', en: 'Content planning, topic selection and distribution strategy' },
  },
  [SKILL_CATALOG_IDS.seoAudit]: {
    displayName: { zh: 'SEO 审计', en: 'SEO audit' },
    description: { zh: '网站 SEO 问题诊断与优化建议', en: 'Diagnose website SEO issues and suggest fixes' },
  },
  [SKILL_CATALOG_IDS.socialMediaStrategy]: {
    displayName: { zh: '社媒策略', en: 'Social media strategy' },
    description: { zh: '社交媒体运营策略与内容日历', en: 'Social media strategy and a content calendar' },
  },
  [SKILL_CATALOG_IDS.notesHumanizer]: {
    displayName: { zh: '去 AI 腔', en: 'Humanize AI writing' },
    description: { zh: '改写 AI 生成内容，保留个人声音去除机器感', en: 'Rewrite AI-generated text to keep your own voice and lose the machine feel' },
  },
  [SKILL_CATALOG_IDS.competitorProfiling]: {
    displayName: { zh: '竞品画像', en: 'Competitor profiling' },
    description: { zh: '竞争对手定位、信息流与营销策略画像', en: 'Profile a competitor’s positioning, messaging and marketing strategy' },
  },
  [SKILL_CATALOG_IDS.topicToDraft]: {
    displayName: { zh: '公众号成稿', en: 'WeChat article drafting' },
    description: { zh: '选题收窄到成稿，打磨钩子去 AI 腔', en: 'From narrowing a topic to a finished draft, with a sharper hook and no AI tone' },
  },
  [SKILL_CATALOG_IDS.xhsPostCrafting]: {
    displayName: { zh: '小红书图文', en: 'Xiaohongshu posts' },
    description: { zh: '多角度标题、短平快正文、配图规划', en: 'Titles from several angles, short punchy body text, image planning' },
  },
  [SKILL_CATALOG_IDS.deckOutline]: {
    displayName: { zh: '演示稿大纲', en: 'Presentation outline' },
    description: { zh: '叙事线到内容稿，一页一点带备注', en: 'From storyline to content draft: one point per slide, with notes' },
  },
  [SKILL_CATALOG_IDS.requirementElicitation]: {
    displayName: { zh: '需求澄清', en: 'Requirement clarification' },
    description: { zh: '把模糊想法澄清成结构化需求清单', en: 'Turn a vague idea into a structured list of requirements' },
  },
  [SKILL_CATALOG_IDS.prdAuthoring]: {
    displayName: { zh: 'PRD 撰写', en: 'PRD writing' },
    description: { zh: '需求写成能过评审、能开工的 PRD', en: 'Write requirements into a PRD that can pass review and start development' },
  },
  [SKILL_CATALOG_IDS.reviewPrep]: {
    displayName: { zh: '评审准备', en: 'Review prep' },
    description: { zh: 'PRD 压成一页纸，预演各方质疑', en: 'Condense the PRD to one page and rehearse likely objections' },
  },
  [SKILL_CATALOG_IDS.competitorTeardown]: {
    displayName: { zh: '竞品拆解', en: 'Competitor teardown' },
    description: { zh: '拆穿竞品，输出该不该借鉴与成本档位', en: 'Take a competitor apart and say what is worth borrowing and at what cost' },
  },
  [SKILL_CATALOG_IDS.multiSourceVerification]: {
    displayName: { zh: '多源核实', en: 'Multi-source verification' },
    description: { zh: '交叉验证一个说法，判证实/证伪/存疑', en: 'Cross-check a claim and rule it confirmed, refuted or uncertain' },
  },
  [SKILL_CATALOG_IDS.industryScan]: {
    displayName: { zh: '行业调研', en: 'Industry scan' },
    description: { zh: '拆子问题分级信源，合成趋势判断', en: 'Break the question down, grade sources and synthesize a trend assessment' },
  },
  [SKILL_CATALOG_IDS.literatureReview]: {
    displayName: { zh: '文献综述', en: 'Literature review' },
    description: { zh: '多来源文献检索、对比与综述生成', en: 'Search, compare and summarize literature from multiple sources' },
  },
  [SKILL_CATALOG_IDS.paperDistillation]: {
    displayName: { zh: '论文蒸馏', en: 'Paper distillation' },
    description: { zh: '长论文提炼核心论点、方法与数据', en: 'Distill the core claims, methods and data from a long paper' },
  },
  [SKILL_CATALOG_IDS.researchMonitor]: {
    displayName: { zh: '研究监控', en: 'Research monitoring' },
    description: { zh: '跟踪研究领域的最新进展', en: 'Track the latest developments in a research field' },
  },
  [SKILL_CATALOG_IDS.researchBriefAndSplit]: {
    displayName: { zh: '研究拆题', en: 'Research brief & split' },
    description: { zh: '把竞品、版本、模型、能力对标拆成可审阅研究 brief', en: 'Split competitor, version, model and capability comparisons into reviewable research briefs' },
  },
  [SKILL_CATALOG_IDS.opencliSearch]: {
    displayName: { zh: 'OpenCLI 复杂搜索', en: 'OpenCLI advanced search' },
    description: { zh: '用本机 OpenCLI 处理登录态网站、社交平台、反爬页面和站点专用抓取', en: 'Use OpenCLI on this computer for signed-in sites, social platforms, anti-scraping pages and site-specific extraction' },
  },
  [SKILL_CATALOG_IDS.competitiveAnalysis]: {
    displayName: { zh: '竞品分析', en: 'Competitive analysis' },
    description: { zh: '结构化竞品对比分析与战略建议', en: 'Structured competitor comparison with strategic recommendations' },
  },
  [SKILL_CATALOG_IDS.userResearchSynthesis]: {
    displayName: { zh: '用户研究综合', en: 'User research synthesis' },
    description: { zh: '访谈/调研原始数据综合成洞察报告', en: 'Synthesize raw interview and survey data into an insights report' },
  },
  [SKILL_CATALOG_IDS.customerResearch]: {
    displayName: { zh: '客户调研', en: 'Customer research' },
    description: { zh: '客户需求挖掘与调研方案设计', en: 'Uncover customer needs and design a research plan' },
  },
  [SKILL_CATALOG_IDS.weeklyReportSynthesis]: {
    displayName: { zh: '周报萃取', en: 'Weekly report synthesis' },
    description: { zh: '从会话/文件/任务捞证据攒周报', en: 'Assemble a weekly report from evidence in conversations, files and tasks' },
  },
  [SKILL_CATALOG_IDS.projectRetro]: {
    displayName: { zh: '项目复盘', en: 'Project retrospective' },
    description: { zh: '还原时间线对目标，每个坑配 action', en: 'Rebuild the timeline against the goals and attach an action to every pitfall' },
  },
  [SKILL_CATALOG_IDS.monthlyReview]: {
    displayName: { zh: '月报汇报', en: 'Monthly report' },
    description: { zh: '聚合周报升维度，量化成果对里程碑', en: 'Roll weekly reports up a level and quantify results against milestones' },
  },
  [SKILL_CATALOG_IDS.computerHousekeeper]: {
    displayName: { zh: '电脑管家', en: 'Computer housekeeping' },
    description: { zh: '本机文件整理、磁盘清理、重复文件检测', en: 'Organize local files, clean up disk space, find duplicate files' },
  },
  [SKILL_CATALOG_IDS.photoArchive]: {
    displayName: { zh: '照片整理', en: 'Photo organizing' },
    description: { zh: '照片按时间/主题自动归档整理', en: 'Automatically archive photos by date or theme' },
  },
  [SKILL_CATALOG_IDS.imageOcrSearch]: {
    displayName: { zh: '图片文字搜索', en: 'Search text in images' },
    description: { zh: 'OCR 识别图片文字并建立可搜索索引', en: 'OCR the text in images and build a searchable index' },
  },
  [SKILL_CATALOG_IDS.contractReview]: {
    displayName: { zh: '合同审查', en: 'Contract review' },
    description: { zh: '合同条款风险识别与审查要点', en: 'Spot risky contract clauses and key review points' },
  },
  [SKILL_CATALOG_IDS.sopCreator]: {
    displayName: { zh: 'SOP 流程文档', en: 'SOP documents' },
    description: { zh: '把口述流程整理成标准操作程序文档', en: 'Turn a spoken process into a standard operating procedure document' },
  },
  [SKILL_CATALOG_IDS.projectStatusReport]: {
    displayName: { zh: '项目状态报告', en: 'Project status report' },
    description: { zh: '生成结构化项目进展报告', en: 'Generate a structured project progress report' },
  },
  [SKILL_CATALOG_IDS.taskBriefBuilder]: {
    displayName: { zh: '任务简报', en: 'Task brief' },
    description: { zh: '先明确目标、现场、边界和验收，再选择研究或实现路线', en: 'Pin down the goal, current state, boundaries and acceptance first, then choose a research or implementation route' },
  },
  [SKILL_CATALOG_IDS.archify]: {
    displayName: { zh: 'Archify 架构图', en: 'Archify architecture diagrams' },
    description: { zh: '从系统描述或代码库生成架构、流程、时序、数据流和生命周期图，并导出独立 HTML 文件', en: 'Generate architecture, flow, sequence, data-flow and lifecycle diagrams from a system description or codebase, exported as a standalone HTML file' },
  },
  [SKILL_CATALOG_IDS.systematicDebugging]: {
    displayName: { zh: '系统化调试', en: 'Systematic debugging' },
    description: { zh: '先定位根因再修复的四阶段调试流程', en: 'A four-stage debugging process: find the root cause before fixing' },
    badge: BADGE_COPY.communityMostPopular,
  },
  [SKILL_CATALOG_IDS.testDrivenDevelopment]: {
    displayName: { zh: '测试驱动开发', en: 'Test-driven development' },
    description: { zh: 'TDD 工作流：先写测试再写实现', en: 'TDD workflow: write the test first, then the implementation' },
  },
  [SKILL_CATALOG_IDS.implementationClosure]: {
    displayName: { zh: '实现闭环', en: 'Implementation follow-through' },
    description: { zh: '读代码、最小改动、跑验证，避免停在方案或未证实的修复', en: 'Read the code, make the smallest change and run verification, instead of stopping at a plan or an unproven fix' },
  },
  [SKILL_CATALOG_IDS.brainstorming]: {
    displayName: { zh: '需求梳理', en: 'Requirement shaping' },
    description: { zh: '动手前先梳理意图、需求与设计', en: 'Clarify intent, requirements and design before starting work' },
  },
  [SKILL_CATALOG_IDS.writingPlans]: {
    displayName: { zh: '实施计划', en: 'Implementation plan' },
    description: { zh: '把需求拆解成可执行的多步实施计划', en: 'Break requirements down into an executable multi-step plan' },
  },
  [SKILL_CATALOG_IDS.webappTesting]: {
    displayName: { zh: 'Web 应用测试', en: 'Web app testing' },
    description: { zh: '用 Playwright 真实浏览器测试本地应用', en: 'Test a local app in a real browser with Playwright' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.mcpBuilder]: {
    displayName: { zh: 'MCP 构建器', en: 'MCP builder' },
    description: { zh: '引导构建高质量 MCP Server（Python/TS）', en: 'Guided building of a high-quality MCP server (Python / TS)' },
    badge: BADGE_COPY.official,
  },
  [SKILL_CATALOG_IDS.skillCreator]: {
    displayName: { zh: 'Skill 创建器', en: 'Skill creator' },
    description: { zh: '创建和改进你自己的 Skill', en: 'Create and improve your own skills' },
    badge: BADGE_COPY.official,
  },
} satisfies Record<string, SkillCopy>;

export const SKILL_ROLE_BUNDLE_COPY = {
  'product-manager': {
    name: { zh: '产品经理包', en: 'Product manager pack' },
    description: { zh: 'PRD、竞品分析、用户研究、OKR、路线图一站式', en: 'PRDs, competitive analysis, user research, OKRs and roadmaps in one place' },
  },
  'growth-ops': {
    name: { zh: '运营增长包', en: 'Growth & operations pack' },
    description: { zh: '内容、SEO、社媒、A/B 测试、数据分析全链路', en: 'Content, SEO, social media, A/B testing and data analysis end to end' },
  },
  'office-worker': {
    name: { zh: '职场办公包', en: 'Office work pack' },
    description: { zh: 'PPT、Word、Excel、会议纪要、周报日常全覆盖', en: 'Slides, Word, Excel, meeting minutes and weekly reports for everyday work' },
  },
  researcher: {
    name: { zh: '研究者包', en: 'Researcher pack' },
    description: { zh: '文献综述、论文蒸馏、深度调研、竞品研究', en: 'Literature reviews, paper distillation, deep research, competitor research' },
  },
} satisfies Record<string, NamedCopy>;

export const BUNDLE_ONLY_SKILL_COPY = {
  [SKILL_CATALOG_IDS.prdTemplate]: {
    displayName: { zh: 'PRD 模板', en: 'PRD template' },
  },
  [SKILL_CATALOG_IDS.okrBuilder]: {
    displayName: { zh: 'OKR 制定', en: 'OKR planning' },
  },
  [SKILL_CATALOG_IDS.roadmapNarrative]: {
    displayName: { zh: '路线图叙事', en: 'Roadmap narrative' },
  },
  [SKILL_CATALOG_IDS.ricePrioritisation]: {
    displayName: { zh: 'RICE 优先级', en: 'RICE prioritization' },
  },
  [SKILL_CATALOG_IDS.abTesting]: {
    displayName: { zh: 'A/B 测试', en: 'A/B testing' },
  },
} satisfies Record<string, Pick<SkillCopy, 'displayName'>> & Partial<Record<keyof typeof RECOMMENDED_SKILL_COPY, never>>;

const pairEntry = ({ zh, en }: CatalogTextPair): readonly [string, string] => [zh, en];

export const SKILL_CATALOG_EN_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ...Object.values(SKILL_CATEGORY_COPY).flatMap((copy) => Object.values(copy).map(pairEntry)),
  ...Object.values(SKILL_REPOSITORY_COPY).flatMap((copy) => Object.values(copy).map(pairEntry)),
  ...Object.values(RECOMMENDED_SKILL_COPY).flatMap((copy) => Object.values(copy).map(pairEntry)),
  ...Object.values(SKILL_ROLE_BUNDLE_COPY).flatMap((copy) => Object.values(copy).map(pairEntry)),
  ...Object.values(BUNDLE_ONLY_SKILL_COPY).map((copy) => pairEntry(copy.displayName)),
];
