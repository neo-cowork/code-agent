// workbenchCapabilityRegistry 的 MCP 阻断说明（语言包；中文原文从 utils/workbenchCapabilityRegistry.ts 原样迁入）。
import type { Language } from './index';

type McpBlockedStatus = 'connected' | 'connecting' | 'disconnected' | 'error' | 'lazy';

interface WorkbenchMcpBlockedCopy {
  disabledDetail: (label: string) => string;
  disabledHint: string;
  lazyDetail: (label: string) => string;
  checkStatusHint: string;
  errorDetail: (label: string) => string;
  errorHint: string;
  statusDetail: (label: string, status: McpBlockedStatus) => string;
}

const STATUS_LABELS_ZH: Record<McpBlockedStatus, string> = {
  connected: '已连接',
  connecting: '连接中',
  disconnected: '未连接',
  error: '错误',
  lazy: '需要时自动连接',
};

const STATUS_PHRASES_EN: Record<McpBlockedStatus, string> = {
  connected: 'connected',
  connecting: 'still connecting',
  disconnected: 'not connected',
  error: 'reporting an error',
  lazy: 'set to connect when needed',
};

export const workbenchMcpBlockedCopy: Record<Language, WorkbenchMcpBlockedCopy> = {
  zh: {
    disabledDetail: (label) => `${label} 已停用，本轮不会调用。`,
    disabledHint: '在连接器页重新启用后再试。',
    lazyDetail: (label) => `${label} 需要时自动连接，目前还没连上。`,
    checkStatusHint: '去连接器页检查服务状态后再试。',
    errorDetail: (label) => `${label} 当前出错，本轮不会调用。`,
    errorHint: '去连接器页查看报错，修复后再试。',
    statusDetail: (label, status) => `${label} 当前状态为 ${STATUS_LABELS_ZH[status]}，本轮不会调用。`,
  },
  en: {
    disabledDetail: (label) => `${label} is turned off, so this message will not use it.`,
    disabledHint: 'Turn it back on in Connectors, then try again.',
    lazyDetail: (label) => `${label} connects when needed and is not connected yet.`,
    checkStatusHint: 'Check its status in Connectors, then try again.',
    errorDetail: (label) => `${label} is reporting an error, so this message will not use it.`,
    errorHint: 'Open Connectors to see the error, fix it, then try again.',
    statusDetail: (label, status) => `${label} is ${STATUS_PHRASES_EN[status]}, so this message will not use it.`,
  },
};

// catalog 之外的补充描述：英文翻译通过 translateCatalogText 精确匹配这里的中文字节，保持原样。
export const EXTRA_MCP_DESCRIPTIONS: Record<string, string> = {
  filesystem: '本地文件与目录的读写、搜索和管理',
  git: '本地 Git 仓库的提交、分支、历史与差异操作',
  sqlite: '本地 SQLite 数据库的查询与分析',
  docker: 'Docker 容器、镜像与编排管理',
  argus: '桌面自动化：截图、点击、输入等本机操作',
  'cua-driver': '桌面操作（Computer Use）驱动，执行点击、输入、滚动',
};
