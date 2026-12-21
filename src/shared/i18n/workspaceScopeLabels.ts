// 摘要以中文构建，英文界面在 IPC 出口统一替换。
export const workspaceScopeLabels = {
  memory: { zh: '个人记忆', en: 'Light Memory' },
  localConnector: { zh: '本机连接器设置', en: 'Local connector settings' },
  localClaude: { zh: 'Claude 本机设置', en: 'Claude local settings' },
} as const;
