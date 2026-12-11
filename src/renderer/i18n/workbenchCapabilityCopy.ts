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
    checkStatusHint: '去 MCP Settings 检查服务状态后再试。',
    errorDetail: (label) => `MCP ${label} 当前状态为 error，本轮不会调用。`,
    errorHint: '去 MCP Settings 查看报错并修复后重试。',
    statusDetail: (label, status) => `MCP ${label} 当前状态为 ${STATUS_LABELS_ZH[status]}，本轮不会调用。`,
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
