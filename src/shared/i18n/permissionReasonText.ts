// Some fallback messages historically used English in both locales.
export const permissionReasonCopy = {
  FileWriteOutsideWorkspace: { zh: '写入工作区外的文件', en: 'This writes files outside your workspace.' },
  FileWriteOutsideHome: { zh: 'This writes outside your home folder. Full access still asks before writing there.', en: 'This writes outside your home folder. Full access still asks before writing there.' },
  ProtectedSettingsWrite: { zh: 'This changes files that protect Neo’s settings and permissions. Full access still asks before changing them.', en: 'This changes files that protect Neo’s settings and permissions. Full access still asks before changing them.' },
  OutboundSend: { zh: 'This sends information to someone or to an external service. Full access still asks before sending.', en: 'This sends information to someone or to an external service. Full access still asks before sending.' },
  UncertainWriteTargetWithPathDeny: { zh: '写目标无法解析且已配置路径禁止', en: 'Neo cannot tell where this would write, and some paths are blocked.' },
  ShellHighRisk: { zh: '执行 Shell 命令', en: 'This runs a shell command.' },
  NetworkEgress: { zh: '访问外部网络资源', en: 'This accesses a resource over the network.' },
  McpTool: { zh: '调用 MCP 服务器工具', en: 'This uses a tool from an external connection.' },
  SensitiveStepHandback: { zh: '敏感步骤交回用户', en: 'Complete this sensitive step yourself.' },
  Unknown: { zh: '此操作需要你的确认', en: 'This action needs your confirmation.' },
};
