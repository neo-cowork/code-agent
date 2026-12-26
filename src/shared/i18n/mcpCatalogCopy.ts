import { FEISHU_CALENDAR_MIN_PAGE_SIZE } from '../constants/feishu';
import { KDOCS_CATALOG_COPY } from './kdocsCatalog';
import {
  MCP_CATALOG_TOOL_EN_ENTRIES,
  type CatalogTextPair,
} from './mcpCatalogToolsCopy';

export const MCP_OAUTH_CREDENTIAL_COPY: CatalogTextPair = {
  zh: 'OAuth 授权',
  en: 'OAuth authorization',
};

export const MCP_CATEGORY_COPY = {
  'search-scrape': {
    label: { zh: '搜索与抓取', en: 'Search & scraping' },
    description: { zh: '联网搜索、网页内容提取', en: 'Web search and page content extraction' },
  },
  'office-collab': {
    label: { zh: '办公协作', en: 'Office & collaboration' },
    description: { zh: 'Notion、飞书等协作平台', en: 'Collaboration platforms such as Notion and Feishu' },
  },
  'data-table': {
    label: { zh: '数据与表格', en: 'Data & spreadsheets' },
    description: { zh: 'Excel、数据库查询', en: 'Excel and database queries' },
  },
  'browser-auto': {
    label: { zh: '浏览器自动化', en: 'Browser automation' },
    description: { zh: '网页操作、截图、表单填写', en: 'Operate web pages, take screenshots, fill in forms' },
  },
  'design-media': {
    label: { zh: '设计与多媒体', en: 'Design & media' },
    description: { zh: 'Figma 设计稿读写', en: 'Read and write Figma designs' },
  },
  'dev-tools': {
    label: { zh: '开发与效率', en: 'Development & productivity' },
    description: { zh: 'GitHub、文档、记忆、地图', en: 'GitHub, docs, memory, maps' },
  },
} as const satisfies Record<string, { readonly label: CatalogTextPair; readonly description: CatalogTextPair }>;

export const MCP_BADGE_COPY = {
  mostUsedWorldwide: { zh: '全球使用量第一', en: 'Most used worldwide' },
  almaOfficialNoSetup: { zh: 'Alma 官方精选·免配置', en: 'Alma official pick · no setup' },
  tryWithoutKey: { zh: '免 key 可试用', en: 'Try without a key' },
  notionOfficial: { zh: 'Notion 官方', en: 'Official from Notion' },
  tencentOfficial: { zh: '腾讯官方', en: 'Official from Tencent' },
  feishuOfficial: { zh: '飞书官方', en: 'Official from Feishu' },
  noSetup: { zh: '免配置', en: 'No setup' },
  official: { zh: '官方', en: 'Official' },
  microsoftOfficialNoSetup: { zh: '微软官方·免配置', en: 'Official from Microsoft · no setup' },
  figmaOfficial: { zh: 'Figma 官方', en: 'Official from Figma' },
  amapOfficial: { zh: '高德官方', en: 'Official from Amap' },
  almaOfficial: { zh: 'Alma 官方精选', en: 'Alma official pick' },
} as const satisfies Record<string, CatalogTextPair>;

export const MCP_SERVER_COPY = {
  exa: {
    name: { zh: 'Exa AI 搜索', en: 'Exa AI Search' },
    description: {
      zh: 'AI 驱动的语义搜索，支持代码搜索',
      en: 'AI-powered semantic search, including code search',
    },
  },
  tavily: {
    name: { zh: 'Tavily 搜索', en: 'Tavily Search' },
    description: {
      zh: '实时网络搜索与新闻，支持域名过滤',
      en: 'Real-time web and news search with domain filtering',
    },
  },
  fetch: {
    description: {
      zh: '读取网页并提取内容',
      en: 'Read web pages and extract their content',
    },
    riskNote: {
      zh: '普通网页读取已由内置 web fetch 覆盖；需要标准 MCP workflow 时再连接。',
      en: 'Ordinary page reading is already covered by the built-in web fetch; connect this only when you need a standard MCP workflow.',
    },
  },
  firecrawl: {
    name: { zh: 'Firecrawl 抓取', en: 'Firecrawl Scraping' },
    description: {
      zh: '默认网页数据层：免 key 试用搜索、网页抓取和公开 PDF 转 markdown',
      en: 'The default web data layer: try search, page scraping and public PDF-to-Markdown without a key',
    },
    riskNote: {
      zh: '免 key 模式有额度和工具范围限制；配置 FIRECRAWL_API_KEY 后获得更高额度和完整能力。',
      en: 'Keyless mode has quota and tool limits; set FIRECRAWL_API_KEY for a higher quota and the full feature set.',
    },
  },
  braveSearch: {
    name: { zh: 'Brave 搜索', en: 'Brave Search' },
    description: {
      zh: '带免费额度的网页搜索',
      en: 'Web search with a free quota',
    },
  },
  notion: {
    description: {
      zh: '读写 Notion 页面和数据库',
      en: 'Read and write Notion pages and databases',
    },
  },
  tencentDocs: {
    name: { zh: '腾讯文档', en: 'Tencent Docs' },
    description: {
      zh: '读写腾讯文档、表格和协作内容',
      en: 'Read and write Tencent Docs documents, sheets and shared content',
    },
  },
  tencentDocsOa: {
    name: { zh: '腾讯文档企业版', en: 'Tencent Docs Enterprise' },
    description: {
      zh: '读写腾讯文档企业版的文档与协作内容',
      en: 'Read and write documents and shared content in Tencent Docs Enterprise',
    },
  },
  kdocs: KDOCS_CATALOG_COPY,
  tencentSurvey: {
    name: { zh: '腾讯问卷', en: 'Tencent Survey' },
    description: {
      zh: '创建、读取和管理腾讯问卷与答卷',
      en: 'Create, read and manage Tencent surveys and responses',
    },
  },
  tencentWeiyun: {
    name: { zh: '腾讯微云', en: 'Tencent Weiyun' },
    description: {
      zh: '管理腾讯微云文件、目录和分享链接',
      en: 'Manage Tencent Weiyun files, folders and share links',
    },
  },
  lark: {
    name: { zh: '飞书', en: 'Feishu' },
    description: {
      zh: `飞书多维表格与日历（只读）。需先在飞书开放平台建自建应用、开多维表格与日历的只读权限、启用机器人能力（日历接口的必要条件）、创建版本并发布，再把应用加进目标表格的协作者。日历要监听哪一本需自己提供日历 ID（应用身份列不出你新建的日历），取日程时每次至少取 ${FEISHU_CALENDAR_MIN_PAGE_SIZE} 条。`,
      en: `Feishu Base and Calendar (read-only). First create a custom app on the Feishu Open Platform, grant read-only access to Base and Calendar, enable the bot capability (required by the calendar API), create a version and publish it, then add the app as a collaborator on the target Base. You must provide the ID of the calendar to watch yourself (the app identity cannot list calendars you created), and at least ${FEISHU_CALENDAR_MIN_PAGE_SIZE} events are fetched each time.`,
    },
  },
  excel: {
    name: { zh: 'Excel 表格', en: 'Excel spreadsheets' },
    description: {
      zh: '不装 Office 直接创建/读写 .xlsx 文件',
      en: 'Create, read and write .xlsx files without Office installed',
    },
  },
  supabase: {
    description: {
      zh: '数据库管理、SQL 查询、日志分析',
      en: 'Database management, SQL queries, log analysis',
    },
  },
  playwright: {
    description: {
      zh: '浏览器自动化：打开网页、点击、截图、测试',
      en: 'Browser automation: open pages, click, take screenshots, test',
    },
    riskNote: {
      zh: '和内置 Browser/Computer Use 有重叠；适合标准 MCP 浏览器自动化工作流。',
      en: 'Overlaps with the built-in Browser / Computer Use; suited to standard MCP browser automation workflows.',
    },
  },
  puppeteer: {
    description: {
      zh: '网页截图、PDF 生成、表单填充',
      en: 'Page screenshots, PDF generation, form filling',
    },
  },
  figma: {
    description: {
      zh: '读写 Figma 设计稿，从设计生成代码',
      en: 'Read and write Figma designs and generate code from them',
    },
  },
  github: {
    description: {
      zh: '仓库、Issue、PR 管理',
      en: 'Manage repositories, issues and pull requests',
    },
    riskNote: {
      zh: '涉及仓库 token 和写权限；建议优先配置只读或最小权限 token。',
      en: 'Involves a repository token and write access; prefer a read-only or least-privilege token.',
    },
  },
  context7: {
    description: {
      zh: '获取最新框架文档和代码示例',
      en: 'Get up-to-date framework docs and code examples',
    },
    riskNote: {
      zh: '适合框架文档和 API 示例查询，凭证负担低。',
      en: 'Good for looking up framework docs and API examples; needs little in the way of credentials.',
    },
  },
  deepwiki: {
    description: {
      zh: '解读 GitHub 项目架构和文档',
      en: 'Explain the architecture and docs of a GitHub project',
    },
  },
  memory: {
    name: { zh: '知识图谱记忆', en: 'Knowledge graph memory' },
    description: {
      zh: '跨会话的持久知识图谱记忆',
      en: 'Persistent knowledge-graph memory across conversations',
    },
  },
  sequentialThinking: {
    name: { zh: '分步推理', en: 'Sequential thinking' },
    description: {
      zh: '复杂任务的动态分解和逐步推理',
      en: 'Dynamically break down complex tasks and reason step by step',
    },
  },
  tencentMap: {
    name: { zh: '腾讯地图', en: 'Tencent Maps' },
    description: {
      zh: '地点搜索、地理编码、天气与路线规划',
      en: 'Place search, geocoding, weather and route planning',
    },
  },
  amap: {
    name: { zh: '高德地图', en: 'Amap' },
    description: {
      zh: '地图、位置查询、路径规划',
      en: 'Maps, location lookup, route planning',
    },
  },
  taskMaster: {
    description: {
      zh: '项目内任务拆解、计划和执行状态管理',
      en: 'Break down tasks, plan and track execution within a project',
    },
    riskNote: {
      zh: '和 code-agent 的计划/任务体系重叠；只建议已有 Task Master 项目的用户连接。',
      en: 'Overlaps with the built-in planning and task system; recommended only if you already have a Task Master project.',
    },
  },
} as const satisfies Record<string, {
  readonly name?: CatalogTextPair;
  readonly description: CatalogTextPair;
  readonly riskNote?: CatalogTextPair;
}>;

const pairEntry = (pair: CatalogTextPair): readonly [string, string] => [pair.zh, pair.en];

export const MCP_CATALOG_EN_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  pairEntry(MCP_OAUTH_CREDENTIAL_COPY),
  ...Object.values(MCP_CATEGORY_COPY).flatMap((category) => [
    pairEntry(category.label),
    pairEntry(category.description),
  ]),
  ...Object.values(MCP_BADGE_COPY).map(pairEntry),
  ...Object.values(MCP_SERVER_COPY).flatMap((server) => {
    const out: Array<readonly [string, string]> = [pairEntry(server.description)];
    if ('name' in server && server.name) out.push(pairEntry(server.name));
    if ('riskNote' in server && server.riskNote) out.push(pairEntry(server.riskNote));
    return out;
  }),
  ...MCP_CATALOG_TOOL_EN_ENTRIES,
];
