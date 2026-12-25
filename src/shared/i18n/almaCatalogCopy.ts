// Chinese copy relocated from the three Alma catalog/policy constants files.
// Not displayed in the UI (ADR-049); kept verbatim for registry audit and policy outputs.

export const ALMA_MCP_FALLBACK_DESCRIPTIONS = {
  context7: '获取最新框架文档和代码示例。',
  fetch: '读取网页并提取内容',
  firecrawl: '免 key 可试用搜索和网页抓取；配置 key 后支持更高额度和完整能力。',
  github: '仓库、Issue、PR 管理。',
  playwright: '浏览器自动化、截图和网页测试。',
  taskMaster: '项目内任务拆解、计划和执行状态管理。',
} as const;

export const ALMA_RECOMMENDATION_COPY = {
  tierLabels: {
    default_visible: '默认展示',
    conditional: '条件推荐',
    not_default: '暂不默认',
    unsupported: '暂不支持',
  },
  coveredLabel: '已覆盖',
  mcpFeaturedReason: '来自 Alma MCP registry featured；安装和启用仍按 code-agent 风险策略处理。',
  mcpCuratedReason: 'code-agent 本地 curated MCP 条目，不属于 Alma 官方精选。',
} as const;

export const ALMA_PLUGIN_COPY = {
  featuredStatus: {
    tokenCounter: '现有 token/cost UI 已覆盖主要需求；可先作为受管 UI asset 安装，运行由 UI slot 授权控制。',
    catppuccinTheme: '可先作为受管 theme asset 安装；应用主题仍由 Appearance/theme API 接管。',
    openaiCodexAuth: '可先作为受管 provider asset 安装；OAuth 和模型接入仍走 provider 设置页。',
    cursorAuth: '可先作为受管 provider asset 安装；面向 Cursor 订阅用户的代理授权仍走 provider 设置页。',
  },
  riskNote: {
    ui: '安装不等于执行第三方 UI 代码；status/sidebar/widget slot 必须单独授予。',
    theme: '安装不等于立即应用主题；主题预览、回滚和变量注入必须在 Appearance surface 完成。',
    providerOAuth: '安装不等于 OAuth 授权；账号 token、quota 和撤销仍必须在 provider 设置页完成。',
    cursorProxy: '安装不等于启动本地 proxy；账号作用域、代理行为和失败隔离必须显式说明。',
    command: '启用后只暴露声明的 command 文件，不执行任意 JS。',
  },
  normalizedStatus: {
    command: 'command 型插件可安装为受管资产，启用后进入文件式 slash command。',
    managedSuffix: ' 型插件可安装为受管资产；真实运行仍由对应 runtime surface 接管。',
  },
  adapterUnsupportedReason: {
    ui: '可先安装为受管资产；真正渲染仍需要 status/sidebar/widget slot 授权和运行时接入。',
    theme: '可先安装为受管资产；应用主题仍需要 Appearance theme API、预览和回滚能力。',
    provider: '可先安装为受管资产；OAuth、secret storage、quota 和撤销入口仍由 provider 设置页处理。',
    command: '可安装为受管资产；启用后只复制声明的 command 文件进入 slash command。',
    unsupported: '当前 code-agent 不支持这个 Alma plugin 类型。',
  },
} as const;
