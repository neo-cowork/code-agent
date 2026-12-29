// ============================================================================
// MCP Catalog - 推荐 MCP Server 目录（分类 / 条目）
// ============================================================================
// 纯静态数据，main 与 renderer 共用。
// 后续运营化时由 cloudConfigService 云端下发覆盖，此处作为离线兜底默认值。
// 所有 npm 包名 / 远程 URL 均已核实存在（2026-06-03，npm view / 官方文档）。
// builtin: true 的条目对应 cloud/builtinConfig.ts BUILTIN_MCP_SERVERS 中的同 id 预置配置。
// tools 静态策展清单：名录逐字抄自各 server 官方 README / 官方包源码（2026-07-27 核实），
// 宁缺毋滥——名录不确定的条目（tavily / notion / figma / task_master）不填，
// 发现面对缺失清单显示「安装后可见」占位；运行时真实工具以连接后上报为准。
// ============================================================================

import type {
  McpCatalogPayload,
  McpCategoryMeta,
  RecommendedMcpServerEntry,
} from '../contract/mcpCatalog';
import {
  FEISHU_DEFAULT_DOMAIN,
  FEISHU_DEFAULT_HOST,
  FEISHU_READONLY_TOOLS,
  LARK_MCP_PINNED_VERSION,
} from './feishu';
import { KDOCS_CATALOG_COPY } from '../i18n/kdocsCatalog';
import {
  MCP_BADGE_COPY,
  MCP_CATEGORY_COPY,
  MCP_OAUTH_CREDENTIAL_COPY,
  MCP_SERVER_COPY,
} from '../i18n/mcpCatalogCopy';
import { MCP_CATALOG_TOOL_COPY } from '../i18n/mcpCatalogToolsCopy';
import { WPS_PERSONAL, WPS_PERSONAL_AUTH_MODE } from './wpsPersonal';

// ----------------------------------------------------------------------------
// 用途分类
// ----------------------------------------------------------------------------

export const MCP_CATEGORIES: McpCategoryMeta[] = [
  { id: 'search-scrape', label: MCP_CATEGORY_COPY['search-scrape'].label.zh, description: MCP_CATEGORY_COPY['search-scrape'].description.zh },
  { id: 'office-collab', label: MCP_CATEGORY_COPY['office-collab'].label.zh, description: MCP_CATEGORY_COPY['office-collab'].description.zh },
  { id: 'data-table', label: MCP_CATEGORY_COPY['data-table'].label.zh, description: MCP_CATEGORY_COPY['data-table'].description.zh },
  { id: 'browser-auto', label: MCP_CATEGORY_COPY['browser-auto'].label.zh, description: MCP_CATEGORY_COPY['browser-auto'].description.zh },
  { id: 'design-media', label: MCP_CATEGORY_COPY['design-media'].label.zh, description: MCP_CATEGORY_COPY['design-media'].description.zh },
  { id: 'dev-tools', label: MCP_CATEGORY_COPY['dev-tools'].label.zh, description: MCP_CATEGORY_COPY['dev-tools'].description.zh },
];

// ----------------------------------------------------------------------------
// 推荐 MCP Server
// ----------------------------------------------------------------------------

export const MCP_OAUTH_CREDENTIAL = MCP_OAUTH_CREDENTIAL_COPY.zh;

export const RECOMMENDED_MCP_SERVERS: RecommendedMcpServerEntry[] = [
  // ---- 搜索与抓取 ----
  {
    id: 'exa',
    name: MCP_SERVER_COPY.exa.name.zh,
    displayNameEn: MCP_SERVER_COPY.exa.name.en,
    logo: 'exa',
    description: MCP_SERVER_COPY.exa.description.zh,
    category: 'search-scrape',
    builtin: true,
    requiredCredentials: ['EXA_API_KEY'],
    badge: MCP_BADGE_COPY.mostUsedWorldwide.zh,
    // 内置配置 URL 已用 ?tools= 锁定这两个（见 builtinConfig BUILTIN_MCP_SERVERS.exa）
    tools: [
      { name: 'web_search_exa', description: MCP_CATALOG_TOOL_COPY.exa.web_search_exa.zh },
      { name: 'web_fetch_exa', description: MCP_CATALOG_TOOL_COPY.exa.web_fetch_exa.zh },
    ],
  },
  {
    id: 'tavily',
    name: MCP_SERVER_COPY.tavily.name.zh,
    displayNameEn: MCP_SERVER_COPY.tavily.name.en,
    logo: 'tavily',
    description: MCP_SERVER_COPY.tavily.description.zh,
    category: 'search-scrape',
    builtin: true,
    requiredCredentials: ['TAVILY_API_KEY'],
    // hosted mcp.tavily.com 的工具名录未经官方 README 证实，宁缺毋滥
  },
  {
    id: 'fetch',
    name: 'Fetch',
    description: MCP_SERVER_COPY.fetch.description.zh,
    category: 'search-scrape',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'uvx',
      args: ['mcp-server-fetch'],
    },
    badge: MCP_BADGE_COPY.almaOfficialNoSetup.zh,
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'conditional',
    riskNote: MCP_SERVER_COPY.fetch.riskNote.zh,
    tools: [
      { name: 'fetch', description: MCP_CATALOG_TOOL_COPY.fetch.fetch.zh },
    ],
  },
  {
    id: 'firecrawl',
    name: MCP_SERVER_COPY.firecrawl.name.zh,
    displayNameEn: MCP_SERVER_COPY.firecrawl.name.en,
    logo: 'firecrawl',
    description: MCP_SERVER_COPY.firecrawl.description.zh,
    category: 'search-scrape',
    builtin: true,
    requiredCredentials: [],
    badge: MCP_BADGE_COPY.tryWithoutKey.zh,
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'default_visible',
    riskNote: MCP_SERVER_COPY.firecrawl.riskNote.zh,
    // 名录抄自 firecrawl/firecrawl-mcp-server README「Available Tools」（2026-07-27）
    tools: [
      { name: 'firecrawl_scrape', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_scrape.zh },
      { name: 'firecrawl_map', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_map.zh },
      { name: 'firecrawl_search', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_search.zh },
      { name: 'firecrawl_search_feedback', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_search_feedback.zh },
      { name: 'firecrawl_feedback', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_feedback.zh },
      { name: 'firecrawl_crawl', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_crawl.zh },
      { name: 'firecrawl_check_crawl_status', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_check_crawl_status.zh },
      { name: 'firecrawl_parse', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_parse.zh },
      { name: 'firecrawl_extract', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_extract.zh },
      { name: 'firecrawl_agent', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_agent.zh },
      { name: 'firecrawl_agent_status', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_agent_status.zh },
      { name: 'firecrawl_interact', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_interact.zh },
      { name: 'firecrawl_interact_stop', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_interact_stop.zh },
      { name: 'firecrawl_research_search_papers', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_research_search_papers.zh },
      { name: 'firecrawl_research_inspect_paper', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_research_inspect_paper.zh },
      { name: 'firecrawl_research_related_papers', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_research_related_papers.zh },
      { name: 'firecrawl_research_read_paper', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_research_read_paper.zh },
      { name: 'firecrawl_research_search_github', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_research_search_github.zh },
      { name: 'firecrawl_monitor_create', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_create.zh },
      { name: 'firecrawl_monitor_list', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_list.zh },
      { name: 'firecrawl_monitor_get', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_get.zh },
      { name: 'firecrawl_monitor_update', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_update.zh },
      { name: 'firecrawl_monitor_run', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_run.zh },
      { name: 'firecrawl_monitor_delete', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_delete.zh },
      { name: 'firecrawl_monitor_checks', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_checks.zh },
      { name: 'firecrawl_monitor_check', description: MCP_CATALOG_TOOL_COPY.firecrawl.firecrawl_monitor_check.zh },
    ],
  },
  {
    id: 'brave-search',
    name: MCP_SERVER_COPY.braveSearch.name.zh,
    displayNameEn: MCP_SERVER_COPY.braveSearch.name.en,
    logo: 'brave',
    description: MCP_SERVER_COPY.braveSearch.description.zh,
    category: 'search-scrape',
    builtin: true,
    requiredCredentials: ['BRAVE_API_KEY'],
    tools: [
      { name: 'brave_web_search', description: MCP_CATALOG_TOOL_COPY.braveSearch.brave_web_search.zh },
      { name: 'brave_local_search', description: MCP_CATALOG_TOOL_COPY.braveSearch.brave_local_search.zh },
    ],
  },

  // ---- 办公协作 ----
  {
    id: 'notion',
    name: 'Notion',
    logo: 'notion',
    description: MCP_SERVER_COPY.notion.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.notionOfficial.zh,
    // hosted Notion MCP 工具名录未公开稳定文档，宁缺毋滥
  },
  {
    id: 'tencent-docs',
    name: MCP_SERVER_COPY.tencentDocs.name.zh,
    displayNameEn: MCP_SERVER_COPY.tencentDocs.name.en,
    logo: 'tencent-docs',
    description: MCP_SERVER_COPY.tencentDocs.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://docs.qq.com/openapi/mcp',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.tencentOfficial.zh,
    chinaDirect: true,
  },
  {
    id: 'tencent-docs-oa',
    name: MCP_SERVER_COPY.tencentDocsOa.name.zh,
    displayNameEn: MCP_SERVER_COPY.tencentDocsOa.name.en,
    logo: 'tencent-docs',
    description: MCP_SERVER_COPY.tencentDocsOa.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://saas.docs.qq.com/api/v6/open/agent/mcp',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.tencentOfficial.zh,
    chinaDirect: true,
  },
  {
    id: 'kdocs',
    name: KDOCS_CATALOG_COPY.name.zh,
    displayNameEn: KDOCS_CATALOG_COPY.name.en,
    description: KDOCS_CATALOG_COPY.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: WPS_PERSONAL.MCP_ENDPOINT,
      auth: WPS_PERSONAL_AUTH_MODE,
      headers: { [WPS_PERSONAL.SKILL_VERSION_HEADER]: WPS_PERSONAL.SKILL_VERSION },
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    chinaDirect: true,
    // 服务端把 242 个工具里的 241 个标成 destructive（含纯读），读写只认这份清单。
    readOnlyTools: [
      'search_files',
      'get_file_info',
      'read_file',
      'sheet.get_sheets_info',
      'sheet.get_range_data',
    ],
  },
  {
    id: 'tencent-survey',
    name: MCP_SERVER_COPY.tencentSurvey.name.zh,
    displayNameEn: MCP_SERVER_COPY.tencentSurvey.name.en,
    logo: 'tencent-survey',
    description: MCP_SERVER_COPY.tencentSurvey.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://wj.qq.com/api/v2/mcp',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.tencentOfficial.zh,
    chinaDirect: true,
  },
  {
    id: 'tencent-weiyun',
    name: MCP_SERVER_COPY.tencentWeiyun.name.zh,
    displayNameEn: MCP_SERVER_COPY.tencentWeiyun.name.en,
    logo: 'tencent-weiyun',
    description: MCP_SERVER_COPY.tencentWeiyun.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://www.weiyun.com/api/v3/mcpserver',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.tencentOfficial.zh,
    chinaDirect: true,
  },
  {
    id: 'lark',
    name: MCP_SERVER_COPY.lark.name.zh,
    displayNameEn: MCP_SERVER_COPY.lark.name.en,
    logo: 'feishu',
    description: MCP_SERVER_COPY.lark.description.zh,
    category: 'office-collab',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', `@larksuiteoapi/lark-mcp@${LARK_MCP_PINNED_VERSION}`, 'mcp', '-l', 'zh'],
      env: {
        APP_ID: '',
        APP_SECRET: '',
        LARK_TOKEN_MODE: 'tenant_access_token',
        LARK_TOOLS: FEISHU_READONLY_TOOLS.join(','),
        LARK_DOMAIN: FEISHU_DEFAULT_DOMAIN,
        MCP_NO_PROXY_HOSTS: FEISHU_DEFAULT_HOST,
      },
    },
    requiredCredentials: ['APP_ID', 'APP_SECRET'],
    badge: MCP_BADGE_COPY.feishuOfficial.zh,
    chinaDirect: true,
    // 全 6 个都是只读（LARK_TOOLS 已锁死只读集，server 只能暴露这些）。
    // 无人值守 cron 里免审批放行，否则读日历/表格会撞 60s 交互权限门被拖死。
    readOnlyTools: [...FEISHU_READONLY_TOOLS],
    // 与 readOnlyTools 同源：LARK_TOOLS 锁死后 server 只暴露这 6 个
    tools: [
      { name: 'bitable.v1.appTableRecord.search', description: MCP_CATALOG_TOOL_COPY.lark.recordSearch.zh },
      { name: 'bitable.v1.appTableField.list', description: MCP_CATALOG_TOOL_COPY.lark.fieldList.zh },
      { name: 'bitable.v1.appTable.list', description: MCP_CATALOG_TOOL_COPY.lark.tableList.zh },
      { name: 'calendar.v4.calendar.primary', description: MCP_CATALOG_TOOL_COPY.lark.calendarPrimary.zh },
      { name: 'calendar.v4.calendarEvent.list', description: MCP_CATALOG_TOOL_COPY.lark.calendarEventList.zh },
      { name: 'calendar.v4.freebusy.list', description: MCP_CATALOG_TOOL_COPY.lark.freebusyList.zh },
    ],
  },

  // ---- 数据与表格 ----
  {
    id: 'excel',
    name: MCP_SERVER_COPY.excel.name.zh,
    displayNameEn: MCP_SERVER_COPY.excel.name.en,
    logo: 'excel',
    description: MCP_SERVER_COPY.excel.description.zh,
    category: 'data-table',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@negokaz/excel-mcp-server'],
    },
    badge: MCP_BADGE_COPY.noSetup.zh,
    chinaDirect: true,
    // 名录抄自 negokaz/excel-mcp-server README「Tools」（2026-07-27）
    tools: [
      { name: 'excel_describe_sheets', description: MCP_CATALOG_TOOL_COPY.excel.excel_describe_sheets.zh },
      { name: 'excel_read_sheet', description: MCP_CATALOG_TOOL_COPY.excel.excel_read_sheet.zh },
      { name: 'excel_screen_capture', description: MCP_CATALOG_TOOL_COPY.excel.excel_screen_capture.zh },
      { name: 'excel_write_to_sheet', description: MCP_CATALOG_TOOL_COPY.excel.excel_write_to_sheet.zh },
      { name: 'excel_create_table', description: MCP_CATALOG_TOOL_COPY.excel.excel_create_table.zh },
      { name: 'excel_copy_sheet', description: MCP_CATALOG_TOOL_COPY.excel.excel_copy_sheet.zh },
      { name: 'excel_format_range', description: MCP_CATALOG_TOOL_COPY.excel.excel_format_range.zh },
    ],
  },
  {
    id: 'supabase',
    name: 'Supabase',
    logo: 'supabase',
    description: MCP_SERVER_COPY.supabase.description.zh,
    category: 'data-table',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@supabase/mcp-server-supabase'],
      env: {
        SUPABASE_ACCESS_TOKEN: '',
      },
    },
    requiredCredentials: ['SUPABASE_ACCESS_TOKEN'],
    badge: MCP_BADGE_COPY.official.zh,
    // 名录抄自 supabase-community/supabase-mcp main 源码 tools 目录（2026-07-27）
    tools: [
      { name: 'list_organizations', description: MCP_CATALOG_TOOL_COPY.supabase.list_organizations.zh },
      { name: 'get_organization', description: MCP_CATALOG_TOOL_COPY.supabase.get_organization.zh },
      { name: 'list_projects', description: MCP_CATALOG_TOOL_COPY.supabase.list_projects.zh },
      { name: 'get_project', description: MCP_CATALOG_TOOL_COPY.supabase.get_project.zh },
      { name: 'get_cost', description: MCP_CATALOG_TOOL_COPY.supabase.get_cost.zh },
      { name: 'confirm_cost', description: MCP_CATALOG_TOOL_COPY.supabase.confirm_cost.zh },
      { name: 'create_project', description: MCP_CATALOG_TOOL_COPY.supabase.create_project.zh },
      { name: 'pause_project', description: MCP_CATALOG_TOOL_COPY.supabase.pause_project.zh },
      { name: 'restore_project', description: MCP_CATALOG_TOOL_COPY.supabase.restore_project.zh },
      { name: 'create_branch', description: MCP_CATALOG_TOOL_COPY.supabase.create_branch.zh },
      { name: 'list_branches', description: MCP_CATALOG_TOOL_COPY.supabase.list_branches.zh },
      { name: 'delete_branch', description: MCP_CATALOG_TOOL_COPY.supabase.delete_branch.zh },
      { name: 'merge_branch', description: MCP_CATALOG_TOOL_COPY.supabase.merge_branch.zh },
      { name: 'reset_branch', description: MCP_CATALOG_TOOL_COPY.supabase.reset_branch.zh },
      { name: 'rebase_branch', description: MCP_CATALOG_TOOL_COPY.supabase.rebase_branch.zh },
      { name: 'list_tables', description: MCP_CATALOG_TOOL_COPY.supabase.list_tables.zh },
      { name: 'list_extensions', description: MCP_CATALOG_TOOL_COPY.supabase.list_extensions.zh },
      { name: 'list_migrations', description: MCP_CATALOG_TOOL_COPY.supabase.list_migrations.zh },
      { name: 'apply_migration', description: MCP_CATALOG_TOOL_COPY.supabase.apply_migration.zh },
      { name: 'execute_sql', description: MCP_CATALOG_TOOL_COPY.supabase.execute_sql.zh },
      { name: 'get_advisors', description: MCP_CATALOG_TOOL_COPY.supabase.get_advisors.zh },
      { name: 'get_logs', description: MCP_CATALOG_TOOL_COPY.supabase.get_logs.zh },
      { name: 'get_project_url', description: MCP_CATALOG_TOOL_COPY.supabase.get_project_url.zh },
      { name: 'get_publishable_keys', description: MCP_CATALOG_TOOL_COPY.supabase.get_publishable_keys.zh },
      { name: 'generate_typescript_types', description: MCP_CATALOG_TOOL_COPY.supabase.generate_typescript_types.zh },
      { name: 'search_docs', description: MCP_CATALOG_TOOL_COPY.supabase.search_docs.zh },
      { name: 'list_edge_functions', description: MCP_CATALOG_TOOL_COPY.supabase.list_edge_functions.zh },
      { name: 'get_edge_function', description: MCP_CATALOG_TOOL_COPY.supabase.get_edge_function.zh },
      { name: 'deploy_edge_function', description: MCP_CATALOG_TOOL_COPY.supabase.deploy_edge_function.zh },
      { name: 'list_storage_buckets', description: MCP_CATALOG_TOOL_COPY.supabase.list_storage_buckets.zh },
      { name: 'get_storage_config', description: MCP_CATALOG_TOOL_COPY.supabase.get_storage_config.zh },
      { name: 'update_storage_config', description: MCP_CATALOG_TOOL_COPY.supabase.update_storage_config.zh },
    ],
  },

  // ---- 浏览器自动化 ----
  {
    id: 'playwright',
    name: 'Playwright',
    logo: 'playwright',
    description: MCP_SERVER_COPY.playwright.description.zh,
    category: 'browser-auto',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@playwright/mcp'],
    },
    badge: MCP_BADGE_COPY.microsoftOfficialNoSetup.zh,
    chinaDirect: true,
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'default_visible',
    riskNote: MCP_SERVER_COPY.playwright.riskNote.zh,
    // 名录抄自 microsoft/playwright-mcp README（2026-07-27）：只收默认启用组
    //（Core 23 个 + browser_tabs；--caps 的 storage/devtools/vision 等 opt-in 组不收）
    tools: [
      { name: 'browser_click', description: MCP_CATALOG_TOOL_COPY.playwright.browser_click.zh },
      { name: 'browser_close', description: MCP_CATALOG_TOOL_COPY.playwright.browser_close.zh },
      { name: 'browser_console_messages', description: MCP_CATALOG_TOOL_COPY.playwright.browser_console_messages.zh },
      { name: 'browser_drag', description: MCP_CATALOG_TOOL_COPY.playwright.browser_drag.zh },
      { name: 'browser_drop', description: MCP_CATALOG_TOOL_COPY.playwright.browser_drop.zh },
      { name: 'browser_evaluate', description: MCP_CATALOG_TOOL_COPY.playwright.browser_evaluate.zh },
      { name: 'browser_file_upload', description: MCP_CATALOG_TOOL_COPY.playwright.browser_file_upload.zh },
      { name: 'browser_fill_form', description: MCP_CATALOG_TOOL_COPY.playwright.browser_fill_form.zh },
      { name: 'browser_find', description: MCP_CATALOG_TOOL_COPY.playwright.browser_find.zh },
      { name: 'browser_handle_dialog', description: MCP_CATALOG_TOOL_COPY.playwright.browser_handle_dialog.zh },
      { name: 'browser_hover', description: MCP_CATALOG_TOOL_COPY.playwright.browser_hover.zh },
      { name: 'browser_navigate', description: MCP_CATALOG_TOOL_COPY.playwright.browser_navigate.zh },
      { name: 'browser_navigate_back', description: MCP_CATALOG_TOOL_COPY.playwright.browser_navigate_back.zh },
      { name: 'browser_network_request', description: MCP_CATALOG_TOOL_COPY.playwright.browser_network_request.zh },
      { name: 'browser_network_requests', description: MCP_CATALOG_TOOL_COPY.playwright.browser_network_requests.zh },
      { name: 'browser_press_key', description: MCP_CATALOG_TOOL_COPY.playwright.browser_press_key.zh },
      { name: 'browser_resize', description: MCP_CATALOG_TOOL_COPY.playwright.browser_resize.zh },
      { name: 'browser_run_code_unsafe', description: MCP_CATALOG_TOOL_COPY.playwright.browser_run_code_unsafe.zh },
      { name: 'browser_select_option', description: MCP_CATALOG_TOOL_COPY.playwright.browser_select_option.zh },
      { name: 'browser_snapshot', description: MCP_CATALOG_TOOL_COPY.playwright.browser_snapshot.zh },
      { name: 'browser_take_screenshot', description: MCP_CATALOG_TOOL_COPY.playwright.browser_take_screenshot.zh },
      { name: 'browser_type', description: MCP_CATALOG_TOOL_COPY.playwright.browser_type.zh },
      { name: 'browser_wait_for', description: MCP_CATALOG_TOOL_COPY.playwright.browser_wait_for.zh },
      { name: 'browser_tabs', description: MCP_CATALOG_TOOL_COPY.playwright.browser_tabs.zh },
    ],
  },
  {
    id: 'puppeteer',
    name: 'Puppeteer',
    logo: 'puppeteer',
    description: MCP_SERVER_COPY.puppeteer.description.zh,
    category: 'browser-auto',
    builtin: true,
    tools: [
      { name: 'puppeteer_navigate', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_navigate.zh },
      { name: 'puppeteer_screenshot', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_screenshot.zh },
      { name: 'puppeteer_click', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_click.zh },
      { name: 'puppeteer_fill', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_fill.zh },
      { name: 'puppeteer_select', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_select.zh },
      { name: 'puppeteer_hover', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_hover.zh },
      { name: 'puppeteer_evaluate', description: MCP_CATALOG_TOOL_COPY.puppeteer.puppeteer_evaluate.zh },
    ],
  },

  // ---- 设计与多媒体 ----
  {
    id: 'figma',
    name: 'Figma',
    logo: 'figma',
    description: MCP_SERVER_COPY.figma.description.zh,
    category: 'design-media',
    builtin: false,
    connection: {
      type: 'http',
      url: 'https://mcp.figma.com/mcp',
      auth: 'oauth',
    },
    requiredCredentials: [MCP_OAUTH_CREDENTIAL],
    badge: MCP_BADGE_COPY.figmaOfficial.zh,
    // hosted Figma MCP 工具名录未公开稳定文档，宁缺毋滥
  },

  // ---- 开发与效率 ----
  {
    id: 'github',
    name: 'GitHub',
    logo: 'github',
    description: MCP_SERVER_COPY.github.description.zh,
    category: 'dev-tools',
    builtin: true,
    requiredCredentials: ['GITHUB_TOKEN'],
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'conditional',
    riskNote: MCP_SERVER_COPY.github.riskNote.zh,
    // 内置配置用的是 @modelcontextprotocol/server-github（归档参考 server），
    // 名录抄自 servers-archived/src/github README「Tools」（2026-07-27）
    tools: [
      { name: 'create_or_update_file', description: MCP_CATALOG_TOOL_COPY.github.create_or_update_file.zh },
      { name: 'push_files', description: MCP_CATALOG_TOOL_COPY.github.push_files.zh },
      { name: 'search_repositories', description: MCP_CATALOG_TOOL_COPY.github.search_repositories.zh },
      { name: 'create_repository', description: MCP_CATALOG_TOOL_COPY.github.create_repository.zh },
      { name: 'get_file_contents', description: MCP_CATALOG_TOOL_COPY.github.get_file_contents.zh },
      { name: 'create_issue', description: MCP_CATALOG_TOOL_COPY.github.create_issue.zh },
      { name: 'create_pull_request', description: MCP_CATALOG_TOOL_COPY.github.create_pull_request.zh },
      { name: 'fork_repository', description: MCP_CATALOG_TOOL_COPY.github.fork_repository.zh },
      { name: 'create_branch', description: MCP_CATALOG_TOOL_COPY.github.create_branch.zh },
      { name: 'list_issues', description: MCP_CATALOG_TOOL_COPY.github.list_issues.zh },
      { name: 'update_issue', description: MCP_CATALOG_TOOL_COPY.github.update_issue.zh },
      { name: 'add_issue_comment', description: MCP_CATALOG_TOOL_COPY.github.add_issue_comment.zh },
      { name: 'search_code', description: MCP_CATALOG_TOOL_COPY.github.search_code.zh },
      { name: 'search_issues', description: MCP_CATALOG_TOOL_COPY.github.search_issues.zh },
      { name: 'search_users', description: MCP_CATALOG_TOOL_COPY.github.search_users.zh },
      { name: 'list_commits', description: MCP_CATALOG_TOOL_COPY.github.list_commits.zh },
      { name: 'get_issue', description: MCP_CATALOG_TOOL_COPY.github.get_issue.zh },
      { name: 'get_pull_request', description: MCP_CATALOG_TOOL_COPY.github.get_pull_request.zh },
      { name: 'list_pull_requests', description: MCP_CATALOG_TOOL_COPY.github.list_pull_requests.zh },
      { name: 'create_pull_request_review', description: MCP_CATALOG_TOOL_COPY.github.create_pull_request_review.zh },
      { name: 'merge_pull_request', description: MCP_CATALOG_TOOL_COPY.github.merge_pull_request.zh },
      { name: 'get_pull_request_files', description: MCP_CATALOG_TOOL_COPY.github.get_pull_request_files.zh },
      { name: 'get_pull_request_status', description: MCP_CATALOG_TOOL_COPY.github.get_pull_request_status.zh },
      { name: 'update_pull_request_branch', description: MCP_CATALOG_TOOL_COPY.github.update_pull_request_branch.zh },
      { name: 'get_pull_request_comments', description: MCP_CATALOG_TOOL_COPY.github.get_pull_request_comments.zh },
      { name: 'get_pull_request_reviews', description: MCP_CATALOG_TOOL_COPY.github.get_pull_request_reviews.zh },
    ],
  },
  {
    id: 'context7',
    name: 'Context7',
    logo: 'context7',
    description: MCP_SERVER_COPY.context7.description.zh,
    category: 'dev-tools',
    builtin: true,
    badge: MCP_BADGE_COPY.noSetup.zh,
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'default_visible',
    riskNote: MCP_SERVER_COPY.context7.riskNote.zh,
    // 名录抄自 upstash/context7 README「Available Tools」（2026-07-27）；工具名是连字符风格
    tools: [
      { name: 'resolve-library-id', description: MCP_CATALOG_TOOL_COPY.context7.resolveLibraryId.zh },
      { name: 'query-docs', description: MCP_CATALOG_TOOL_COPY.context7.queryDocs.zh },
    ],
  },
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    logo: 'deepwiki',
    description: MCP_SERVER_COPY.deepwiki.description.zh,
    category: 'dev-tools',
    builtin: true,
    badge: MCP_BADGE_COPY.noSetup.zh,
    tools: [
      { name: 'read_wiki_structure', description: MCP_CATALOG_TOOL_COPY.deepwiki.read_wiki_structure.zh },
      { name: 'read_wiki_contents', description: MCP_CATALOG_TOOL_COPY.deepwiki.read_wiki_contents.zh },
      { name: 'ask_question', description: MCP_CATALOG_TOOL_COPY.deepwiki.ask_question.zh },
    ],
  },
  {
    id: 'memory',
    name: MCP_SERVER_COPY.memory.name.zh,
    displayNameEn: MCP_SERVER_COPY.memory.name.en,
    description: MCP_SERVER_COPY.memory.description.zh,
    category: 'dev-tools',
    builtin: true,
    badge: MCP_BADGE_COPY.noSetup.zh,
    tools: [
      { name: 'create_entities', description: MCP_CATALOG_TOOL_COPY.memory.create_entities.zh },
      { name: 'create_relations', description: MCP_CATALOG_TOOL_COPY.memory.create_relations.zh },
      { name: 'add_observations', description: MCP_CATALOG_TOOL_COPY.memory.add_observations.zh },
      { name: 'delete_entities', description: MCP_CATALOG_TOOL_COPY.memory.delete_entities.zh },
      { name: 'delete_observations', description: MCP_CATALOG_TOOL_COPY.memory.delete_observations.zh },
      { name: 'delete_relations', description: MCP_CATALOG_TOOL_COPY.memory.delete_relations.zh },
      { name: 'read_graph', description: MCP_CATALOG_TOOL_COPY.memory.read_graph.zh },
      { name: 'search_nodes', description: MCP_CATALOG_TOOL_COPY.memory.search_nodes.zh },
      { name: 'open_nodes', description: MCP_CATALOG_TOOL_COPY.memory.open_nodes.zh },
    ],
  },
  {
    id: 'sequential-thinking',
    name: MCP_SERVER_COPY.sequentialThinking.name.zh,
    displayNameEn: MCP_SERVER_COPY.sequentialThinking.name.en,
    description: MCP_SERVER_COPY.sequentialThinking.description.zh,
    category: 'dev-tools',
    builtin: true,
    badge: MCP_BADGE_COPY.noSetup.zh,
    tools: [
      { name: 'sequentialthinking', description: MCP_CATALOG_TOOL_COPY.sequentialThinking.sequentialthinking.zh },
    ],
  },
  {
    id: 'tencent-map',
    name: MCP_SERVER_COPY.tencentMap.name.zh,
    displayNameEn: MCP_SERVER_COPY.tencentMap.name.en,
    logo: 'tencent-map',
    description: MCP_SERVER_COPY.tencentMap.description.zh,
    category: 'dev-tools',
    builtin: false,
    connection: {
      type: 'sse',
      url: 'https://mcp.map.qq.com/sse?key=${TENCENT_MAP_KEY}&format=0',
      // 远程 URL 模板从同名 header 凭据取值；host 解析后不会把该模板变量发成请求头。
      headers: {
        TENCENT_MAP_KEY: '',
      },
    },
    requiredCredentials: ['TENCENT_MAP_KEY'],
    badge: MCP_BADGE_COPY.tencentOfficial.zh,
    chinaDirect: true,
  },
  {
    id: 'amap',
    name: MCP_SERVER_COPY.amap.name.zh,
    displayNameEn: MCP_SERVER_COPY.amap.name.en,
    logo: 'amap',
    description: MCP_SERVER_COPY.amap.description.zh,
    category: 'dev-tools',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@amap/amap-maps-mcp-server'],
      env: {
        AMAP_MAPS_API_KEY: '',
      },
    },
    requiredCredentials: ['AMAP_MAPS_API_KEY'],
    badge: MCP_BADGE_COPY.amapOfficial.zh,
    chinaDirect: true,
    // 高德无公开 GitHub 仓库；名录抄自 npm 包 amap-maps-mcp-server@0.0.8 源码（2026-07-27）
    tools: [
      { name: 'maps_geo', description: MCP_CATALOG_TOOL_COPY.amap.maps_geo.zh },
      { name: 'maps_regeocode', description: MCP_CATALOG_TOOL_COPY.amap.maps_regeocode.zh },
      { name: 'maps_ip_location', description: MCP_CATALOG_TOOL_COPY.amap.maps_ip_location.zh },
      { name: 'maps_weather', description: MCP_CATALOG_TOOL_COPY.amap.maps_weather.zh },
      { name: 'maps_bicycling', description: MCP_CATALOG_TOOL_COPY.amap.maps_bicycling.zh },
      { name: 'maps_direction_walking', description: MCP_CATALOG_TOOL_COPY.amap.maps_direction_walking.zh },
      { name: 'maps_direction_driving', description: MCP_CATALOG_TOOL_COPY.amap.maps_direction_driving.zh },
      { name: 'maps_direction_transit_integrated', description: MCP_CATALOG_TOOL_COPY.amap.maps_direction_transit_integrated.zh },
      { name: 'maps_distance', description: MCP_CATALOG_TOOL_COPY.amap.maps_distance.zh },
      { name: 'maps_text_search', description: MCP_CATALOG_TOOL_COPY.amap.maps_text_search.zh },
      { name: 'maps_around_search', description: MCP_CATALOG_TOOL_COPY.amap.maps_around_search.zh },
      { name: 'maps_search_detail', description: MCP_CATALOG_TOOL_COPY.amap.maps_search_detail.zh },
    ],
  },
  {
    id: 'task_master',
    name: 'Task Master',
    description: MCP_SERVER_COPY.taskMaster.description.zh,
    category: 'dev-tools',
    builtin: false,
    connection: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'task-master-ai'],
      env: {
        ANTHROPIC_API_KEY: '',
      },
    },
    requiredCredentials: ['ANTHROPIC_API_KEY'],
    badge: MCP_BADGE_COPY.almaOfficial.zh,
    officialFeatured: true,
    featuredSource: 'alma-mcp-registry',
    recommendationTier: 'not_default',
    riskNote: MCP_SERVER_COPY.taskMaster.riskNote.zh,
    // 工具名录随版本变动大，宁缺毋滥
  },
];

// ----------------------------------------------------------------------------
// Helper
// ----------------------------------------------------------------------------

/**
 * 运行时徽标语义：从既有 builtin/connection 字段推导，不新增目录字段。
 * - builtin：应用预置 server（随应用下发，只需启用）
 * - npx/uvx：stdio 本地运行时，按启动命令区分
 * - remote：sse/http 远程 server
 * 返回 null 表示无法推导（如未知 stdio 命令），前端不显示徽标。
 */
export type McpRuntimeBadge = 'builtin' | 'npx' | 'uvx' | 'remote';

export function getMcpRuntimeBadge(entry: RecommendedMcpServerEntry): McpRuntimeBadge | null {
  if (entry.builtin) return 'builtin';
  const connection = entry.connection;
  if (!connection) return null;
  if (connection.type === 'stdio') {
    if (connection.command === 'npx') return 'npx';
    if (connection.command === 'uvx') return 'uvx';
    return null;
  }
  return 'remote';
}

/** 内置 MCP 推荐目录载荷（云端未下发时的兜底） */
export function getBuiltinMcpCatalogPayload(): McpCatalogPayload {
  return {
    categories: MCP_CATEGORIES,
    servers: RECOMMENDED_MCP_SERVERS,
  };
}

/** 按分类分组推荐 MCP server（保持分类顺序）；不传 catalog 时用内置目录 */
export function groupRecommendedMcpServersByCategory(
  catalog: McpCatalogPayload = getBuiltinMcpCatalogPayload()
): Array<{
  category: McpCategoryMeta;
  servers: RecommendedMcpServerEntry[];
}> {
  return catalog.categories.map((category) => ({
    category,
    servers: catalog.servers.filter((server) => server.category === category.id),
  })).filter((group) => group.servers.length > 0);
}

/** 根据 ID 查找推荐 MCP server；不传 servers 时在内置目录中查找 */
export function findRecommendedMcpServer(
  id: string,
  servers: RecommendedMcpServerEntry[] = RECOMMENDED_MCP_SERVERS
): RecommendedMcpServerEntry | undefined {
  return servers.find((server) => server.id === id);
}

export function getAlmaFeaturedMcpServers(
  catalog: McpCatalogPayload = getBuiltinMcpCatalogPayload()
): RecommendedMcpServerEntry[] {
  return catalog.servers.filter((server) => server.officialFeatured && server.featuredSource === 'alma-mcp-registry');
}

export function mergeMcpCatalogWithBuiltinOfficialFeatured(
  catalog: McpCatalogPayload,
): McpCatalogPayload {
  const existingIds = new Set(catalog.servers.map((server) => server.id));
  const missingFeatured = getAlmaFeaturedMcpServers(getBuiltinMcpCatalogPayload())
    .filter((server) => !existingIds.has(server.id));

  if (missingFeatured.length === 0) {
    return catalog;
  }

  return {
    ...catalog,
    servers: [
      ...catalog.servers,
      ...missingFeatured,
    ],
  };
}
