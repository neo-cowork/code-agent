export const parkedDecisionNotificationCopy = {
  zh: {
    workflowTitle: '工作流等待启动确认',
    workflowBodyFallback: (n: number) => `预计启动 ${n} 个子任务`,
    elicitationTitle: '外部工具需要输入',
    connectorOAuthTitle: '连接器需要授权',
    toolOAuthTitle: '外部工具需要授权',
    oauthBody: (serverName: string) => `${serverName} 请求打开授权页面`,
  },
  en: {
    workflowTitle: 'Workflow needs your approval to start',
    workflowBodyFallback: (n: number) => n === 1 ? 'Will start 1 subtask' : `Will start ${n} subtasks`,
    elicitationTitle: 'External tool needs your input',
    connectorOAuthTitle: 'Connector needs authorization',
    toolOAuthTitle: 'External tool needs authorization',
    oauthBody: (serverName: string) => `${serverName} wants to open an authorization page`,
  },
};
