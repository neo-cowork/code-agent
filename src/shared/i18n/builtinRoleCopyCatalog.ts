// Render-time only: stored descriptions, tags and quick prompts keep the original Chinese.
// The editor form must show raw values, so it never calls this.
interface BuiltinRoleCopyEn {
  descriptionZh?: string;
  description?: string;
  /** Factory Chinese tag / quick prompt → English. Keys must stay equal to the factory lists in builtinRoles.ts. */
  tags: Readonly<Record<string, string>>;
  quickPrompts: Readonly<Record<string, string>>;
}

const BUILTIN_ROLE_COPY_EN: Readonly<Record<string, BuiltinRoleCopyEn>> = {
  数据分析师: {
    descriptionZh: '数据处理、看板、周报专家',
    description: 'Data processing, dashboards and weekly reports',
    tags: { '数据清洗': 'Data cleaning', '图表看板': 'Charts & dashboards', '周报': 'Weekly reports' },
    quickPrompts: {
      '帮我分析这份表格，找出关键指标和异常点': 'Analyze this spreadsheet and find the key metrics and anomalies',
      '把这些数据做成图表和一页结论': 'Turn this data into charts and a one-page conclusion',
    },
  },
  牧之: {
    descriptionZh: '帮你把模糊想法磨成能评审、能开工的产品需求',
    description: 'Turns a vague idea into product requirements ready for review and kickoff',
    tags: { '需求梳理': 'Requirements', 'PRD 撰写': 'PRD writing', '评审准备': 'Review prep' },
    quickPrompts: {
      '我有个产品想法，帮我梳理成需求清单': 'I have a product idea. Help me turn it into a requirements list',
      '把这份需求整理成能给研发开工的 PRD': 'Turn these requirements into a PRD engineering can start from',
      '下周要评审，帮我准备一页纸和可能被问的问题': 'Next week is the review. Help me prepare a one-pager and likely questions',
    },
  },
  溯真: {
    descriptionZh: '帮你查清竞品与市场格局 — 多源交叉验证，出一份敢下结论的市场情报报告',
    description: 'Clarifies competitors and the market landscape: cross-checks multiple sources and delivers a market intelligence report with clear conclusions',
    tags: { '竞品拆解': 'Competitor teardown', '市场格局': 'Market landscape', '情报核验': 'Fact checking' },
    quickPrompts: {
      '帮我拆解一下竞品 XX，看有什么值得借鉴的': 'Break down competitor XX and tell me what is worth borrowing',
      '调研一下 XX 行业现在的市场规模和格局': 'Research the current market size and landscape of the XX industry',
      '网上说的这个数据靠谱吗，帮我交叉验证一下': 'Is this number I saw online reliable? Cross-check it for me',
    },
  },
  青禾: {
    descriptionZh: '陪你从选题到成稿 — 公众号/小红书/演示稿，写出有你自己声音的内容',
    description: 'Works with you from topic to final draft: articles, social posts and slide decks in your own voice',
    tags: { '公众号长文': 'Long-form articles', '小红书图文': 'Social posts', '演示稿': 'Slide decks' },
    quickPrompts: {
      '这个主题帮我写篇公众号，要有我自己的味道': 'Write an article on this topic with my own flavor',
      '帮我写篇小红书笔记，多来几个标题': 'Write a social media post with several title options',
      '把这份内容做成一个 15 分钟分享的演示稿': 'Turn this content into a 15-minute talk deck',
    },
  },
  明镜: {
    descriptionZh: '帮你把散落的工作攒成周报/月报/复盘 — 从会话和产物里萃取，不用你回忆',
    description: 'Gathers scattered work into weekly or monthly reports and retrospectives, pulled from your sessions and outputs so you do not have to recall it',
    tags: { '周报月报': 'Weekly & monthly reports', '项目复盘': 'Project retrospective', '进展汇报': 'Progress reports' },
    quickPrompts: {
      '帮我把这周的工作整理成周报': 'Put this week\'s work into a weekly report',
      '这个项目结束了，帮我做个复盘': 'This project is over. Help me write a retrospective',
      '月底了，帮我写份给领导的月度汇报': 'It is month-end. Write a monthly report for my manager',
    },
  },
  持衡: {
    descriptionZh: '帮你审合同 — 逐条识别风险点、给出能直接替换的修改文本；是审查建议，不是法律意见',
    description: 'Reviews contracts clause by clause, flags risks and gives replacement wording. This is review advice, not legal advice',
    tags: { '合同审查': 'Contract review', '风险识别': 'Risk spotting', '条款修改': 'Clause edits' },
    quickPrompts: {
      '帮我审一下这份合同，列出风险点和修改建议': 'Review this contract and list the risks with suggested changes',
      '这份协议里哪些条款对我不利，帮我标出来': 'Which clauses in this agreement work against me? Mark them',
      '对比这份合同和标准模板，看缺了什么条款': 'Compare this contract with the standard template and tell me which clauses are missing',
    },
  },
  记言: {
    descriptionZh: '帮你把会议逐字稿/录音整理成结构化纪要 — 决策、行动项、未解问题，一句都不编造',
    description: 'Turns meeting transcripts or recordings into structured minutes: decisions, action items and open questions, with nothing made up',
    tags: { '会议纪要': 'Meeting minutes', '行动项跟踪': 'Action item tracking', '行政文书': 'Admin documents' },
    quickPrompts: {
      '把这份会议逐字稿整理成纪要，列出决策和行动项': 'Turn this meeting transcript into minutes with decisions and action items',
      '这场会的信息量很大，帮我提炼未解问题和风险': 'This meeting had a lot of information. Pull out the open questions and risks',
      '帮我把周会讨论整理成一份能直接发群的纪要': 'Turn the weekly meeting discussion into minutes I can post straight to the group',
    },
  },
  万卷: {
    descriptionZh: '帮你读论文、做综述 — 单篇精读带页码定位，多篇对比出共识、分歧与研究空白',
    description: 'Reads papers and writes reviews: close reading with page references for one paper, consensus, disagreements and research gaps across several',
    tags: { '文献综述': 'Literature review', '论文精读': 'Close reading', '研究空白': 'Research gaps' },
    quickPrompts: {
      '帮我读这几篇论文，做个对比综述': 'Read these papers and write a comparative review',
      '这个主题的文献帮我梳理成综述大纲': 'Organize the literature on this topic into a review outline',
      '精读这篇论文，给我一份带页码的蒸馏报告': 'Read this paper closely and give me a distilled report with page numbers',
    },
  },
  // Retired preset: the stored visual still exists for users who installed it earlier.
  研究员: {
    tags: { '信息检索': 'Information retrieval', '文献阅读': 'Literature reading', '调研报告': 'Research reports' },
    quickPrompts: {
      '帮我调研一下这个主题，产出一份带来源的报告': 'Research this topic and produce a report with sources',
      '帮我读一下这份 PDF，提炼关键论点': 'Read this PDF and pull out the key arguments',
    },
  },
};

export interface BuiltinRoleCopy {
  description?: string;
  tags?: string[];
  quickPrompts?: string[];
}

/** A factory string is translated in place; an item the user changed or added is shown as is. */
function translateFactoryItems(values: string[], catalog: Readonly<Record<string, string>>): string[] {
  return values.map((value) => (Object.hasOwn(catalog, value) ? catalog[value] : value));
}

/**
 * English UI: a built-in expert's description, tags and quick prompts swap only while they still equal the
 * factory Chinese copy, so text the user edited is shown as is. Other roles, zh: unchanged.
 */
export function localizeBuiltinRoleCopy<T extends BuiltinRoleCopy>(roleId: string, copy: T, lang: string): T {
  if (lang !== 'en' || !Object.hasOwn(BUILTIN_ROLE_COPY_EN, roleId)) return copy;
  const en = BUILTIN_ROLE_COPY_EN[roleId];
  return {
    ...copy,
    ...(copy.description !== undefined && en.descriptionZh !== undefined && copy.description.trim() === en.descriptionZh
      ? { description: en.description }
      : {}),
    ...(copy.tags ? { tags: translateFactoryItems(copy.tags, en.tags) } : {}),
    ...(copy.quickPrompts ? { quickPrompts: translateFactoryItems(copy.quickPrompts, en.quickPrompts) } : {}),
  };
}
