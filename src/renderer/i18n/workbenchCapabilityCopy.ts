// workbenchCapabilityRegistry 的 MCP 阻断说明（语言包；原文从 utils/workbenchCapabilityRegistry.ts 原样迁入）。
export const workbenchMcpBlockedCopyZh = {
  disabledDetail: (label: string) => `${label} 已停用，本轮不会调用。`,
  disabledHint: '在连接器页重新启用后再试。',
  lazyDetail: (label: string) => `${label} 需要时自动连接，目前还没连上。`,
  checkStatusHint: '去 MCP Settings 检查服务状态后再试。',
} as const;
