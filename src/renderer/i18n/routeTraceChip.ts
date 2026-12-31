import type {
  AgentEngineFailureCategory,
  BillingMode,
  ModelCapabilityNeed,
  ModelCostPolicy,
  ModelExternalEngineSnapshot,
  ModelProviderHealthStatus,
  ModelSpeedPolicy,
  ModelTaskClass,
  ModelToolPolicy,
} from '@shared/contract';
import type { PluralTemplates } from './interpolate';

type EngineReliability = NonNullable<ModelExternalEngineSnapshot['reliability']>;

export interface RouteTraceChipCopy {
  taskLabels: Record<ModelTaskClass, string>;
  costLabels: Record<ModelCostPolicy, string>;
  billingLabels: Record<BillingMode, string>;
  speedLabels: Record<ModelSpeedPolicy, string>;
  toolLabels: Record<ModelToolPolicy, string>;
  capabilityLabels: Record<ModelCapabilityNeed, string>;
  healthLabels: Record<ModelProviderHealthStatus, string>;
  engineKindLabels: Record<ModelExternalEngineSnapshot['kind'], string>;
  engineInstallLabels: Record<ModelExternalEngineSnapshot['installState'], string>;
  engineRuntimeLabels: Record<ModelExternalEngineSnapshot['runtimeState'], string>;
  engineCliLabels: Record<EngineReliability['cliStatus'], string>;
  engineAuthLabels: Record<EngineReliability['authState'], string>;
  engineQuotaLabels: Record<EngineReliability['quotaState'], string>;
  engineStreamLabels: Record<EngineReliability['streamingMode'], string>;
  engineToolLabels: Record<EngineReliability['toolSupport'], string>;
  engineTranscriptLabels: Record<EngineReliability['transcriptMode'], string>;
  failureSuggestions: Record<AgentEngineFailureCategory, string>;
  rows: {
    requested: string;
    resolved: string;
    provider: string;
    task: string;
    complexity: string;
    billing: string;
    cost: string;
    speed: string;
    tool: string;
    toolPolicy: string;
    visibleTools: string;
    mcp: string;
    capability: string;
    health: string;
    engine: string;
    reliability: string;
    transcript: string;
    failure: string;
    version: string;
  };
  complexityScore: string;
  sampleAge: {
    justNow: string;
    minutes: PluralTemplates;
    hours: PluralTemplates;
    days: PluralTemplates;
  };
  failureAge: {
    justNow: string;
    minutes: PluralTemplates;
    hours: PluralTemplates;
    days: PluralTemplates;
  };
  providerHealth: {
    recentWindow: string;
    nonRealtimeSla: string;
  };
  providerIdentity: {
    source: string;
    name: string;
    protocol: string;
    endpoint: string;
  };
  visibleTools: PluralTemplates;
  mcpNone: string;
  mcpTools: PluralTemplates;
  toolPolicyDisabled: string;
  toolPolicyUnknown: string;
  executable: string;
  notExecutable: string;
  partialMessages: string;
  mcpBridge: string;
  retryable: string;
  needsAttention: string;
  modelSwitchedLabel: string;
}

export const routeTraceChipZh: RouteTraceChipCopy = {
  taskLabels: {
    simple: '简单快答',
    coding: '代码任务',
    vision: '视觉任务',
    search: '检索任务',
    artifact: '产物生成',
    'long-context': '长上下文',
    'multi-tool': '多工具',
    unknown: '未识别',
  },
  costLabels: {
    'save-cost': '按量省成本',
    'plan-no-savings': '套餐内不切换',
    'unknown-conservative': '计费未知保守',
    'user-locked': '用户锁定',
    neutral: '常规',
  },
  billingLabels: {
    free: '免费额度',
    plan: '套餐/订阅',
    payg: '按量付费',
    unknown: '未知计费',
  },
  speedLabels: {
    'fast-path': '快模型优先',
    normal: '常规',
    'provider-degraded': '服务商状态异常',
    'fallback-recovery': '回退后恢复',
  },
  toolLabels: {
    'runtime-checked': '执行前复核',
    'disabled-by-model': '模型不支持',
    unknown: '未知',
  },
  capabilityLabels: {
    vision: '视觉',
    code: '代码',
    search: '检索',
    artifact: '产物',
    'long-context': '长上下文',
    'tool-use': '工具',
  },
  healthLabels: {
    healthy: '健康',
    degraded: '不稳定',
    unavailable: '不可用',
    recovering: '恢复中',
    unknown: '暂无样本',
  },
  engineKindLabels: {
    codex_cli: 'Codex CLI',
    claude_code: 'Claude Code',
    mimo_code: 'MiMo Code',
    kimi_code: 'Kimi Code',
    codebuddy_code: 'WorkBuddy',
    grok_cli: 'Grok Build',
    dsh_cli: 'DeepSeek Harness',
    kimi_code_acp: 'Kimi Code (ACP)',
  },
  engineInstallLabels: {
    builtin: '内置',
    installed: '已安装',
    missing: '缺失',
  },
  engineRuntimeLabels: {
    ready: '可用',
    not_configured: '需配置',
    blocked: '阻断',
    error: '异常',
    unknown: '未知',
  },
  engineCliLabels: {
    available: 'CLI 可用',
    missing: 'CLI 缺失',
    error: 'CLI 异常',
    not_checked: 'CLI 未检测',
  },
  engineAuthLabels: {
    authenticated: '已登录',
    needs_login: '需登录',
    not_checked: '登录未检测',
    unknown: '登录未知',
  },
  engineQuotaLabels: {
    available: 'quota 可用',
    limited: 'quota 受限',
    exhausted: 'quota 耗尽',
    not_checked: 'quota 未检测',
    unknown: 'quota 未知',
  },
  engineStreamLabels: {
    stream_json: 'stream-json',
    json: 'json',
    text: 'text',
    none: '无流式',
    unknown: '流式未知',
  },
  engineToolLabels: {
    none: '无工具',
    read_only_cli_tools: '只读 CLI 工具',
    workspace_tools: '工作区工具',
    mcp_bridge: '外部工具桥接',
    unknown: '工具未知',
  },
  engineTranscriptLabels: {
    clean_stream_json: '干净 stream-json transcript',
    raw_terminal: '原始终端 transcript',
    final_text: '仅最终回答 transcript',
    session_import: '历史导入 transcript',
    unknown: 'transcript 未知',
  },
  failureSuggestions: {
    auth: '外部引擎认证失败，请检查 CLI 登录状态或模型凭据后重试。',
    quota: '外部引擎额度受限或已耗尽，请稍后重试或切换其他可用模型。',
    timeout: '外部引擎响应超时，请稍后重试或切回主任务模型。',
    network: '外部引擎网络请求失败，请检查网络或代理设置后重试。',
    permission: '外部引擎权限不足，请检查账号权限或目录权限。',
    missing_cli: '外部 CLI 不可用，请检查是否已安装或切回主任务模型。',
    model_config: '模型配置不可用，请检查模型名称与服务配置后重试。',
    runtime: '外部引擎进程异常退出，请查看日志或切回主任务模型重试。',
    unknown: '外部引擎运行失败，请查看日志或换用其他模型。',
  },
  rows: {
    requested: '请求',
    resolved: '实际',
    provider: 'Provider',
    task: '任务',
    complexity: '复杂度',
    billing: '计费',
    cost: '成本',
    speed: '速度',
    tool: '工具',
    toolPolicy: '工具策略',
    visibleTools: '工具数',
    mcp: 'MCP',
    capability: '能力',
    health: '状态',
    engine: '引擎',
    reliability: '链路',
    transcript: '转写',
    failure: '失败',
    version: '版本',
  },
  complexityScore: '{score} · 规则估计，用于本轮路由解释，不代表模型质量评分',
  sampleAge: {
    justNow: '刚刚采样',
    minutes: { one: '采样 {count} 分钟前', other: '采样 {count} 分钟前' },
    hours: { one: '采样 {count} 小时前', other: '采样 {count} 小时前' },
    days: { one: '采样 {count} 天前', other: '采样 {count} 天前' },
  },
  failureAge: {
    justNow: '刚刚失败',
    minutes: { one: '{count} 分钟前失败', other: '{count} 分钟前失败' },
    hours: { one: '{count} 小时前失败', other: '{count} 小时前失败' },
    days: { one: '{count} 天前失败', other: '{count} 天前失败' },
  },
  providerHealth: {
    recentWindow: '最近窗口 {status}',
    nonRealtimeSla: '非实时 SLA',
  },
  providerIdentity: {
    source: '来源 {value}',
    name: '名称 {value}',
    protocol: '协议 {value}',
    endpoint: '地址 {value}',
  },
  visibleTools: { one: '{count} 个可见工具', other: '{count} 个可见工具' },
  mcpNone: '未使用外部工具',
  mcpTools: { one: '{count} 个外部工具', other: '{count} 个外部工具' },
  toolPolicyDisabled: '当前执行模型不支持工具调用；本轮按纯文本执行，外部工具和程序化工具不会启用。',
  toolPolicyUnknown: '工具能力未知；以运行时实际下发工具为准。',
  executable: '可执行',
  notExecutable: '不可执行',
  partialMessages: '分段输出',
  mcpBridge: '外部工具桥接',
  retryable: '可重试',
  needsAttention: '需处理',
  modelSwitchedLabel: '模型切换',
};

export const routeTraceChipEn: RouteTraceChipCopy = {
  taskLabels: {
    simple: 'Quick reply',
    coding: 'Coding',
    vision: 'Vision',
    search: 'Search',
    artifact: 'Artifact',
    'long-context': 'Long context',
    'multi-tool': 'Multi-tool',
    unknown: 'Unclassified',
  },
  costLabels: {
    'save-cost': 'Cost-saving',
    'plan-no-savings': 'Plan kept',
    'unknown-conservative': 'Conservative billing',
    'user-locked': 'Locked by user',
    neutral: 'Standard',
  },
  billingLabels: {
    free: 'Free tier',
    plan: 'Plan / subscription',
    payg: 'Pay as you go',
    unknown: 'Unknown billing',
  },
  speedLabels: {
    'fast-path': 'Fast model first',
    normal: 'Standard',
    'provider-degraded': 'Provider degraded',
    'fallback-recovery': 'Recovered after fallback',
  },
  toolLabels: {
    'runtime-checked': 'Checked before running',
    'disabled-by-model': 'Not supported by model',
    unknown: 'Unknown',
  },
  capabilityLabels: {
    vision: 'Vision',
    code: 'Code',
    search: 'Search',
    artifact: 'Artifact',
    'long-context': 'Long context',
    'tool-use': 'Tools',
  },
  healthLabels: {
    healthy: 'Healthy',
    degraded: 'Unstable',
    unavailable: 'Unavailable',
    recovering: 'Recovering',
    unknown: 'No samples yet',
  },
  engineKindLabels: {
    codex_cli: 'Codex CLI',
    claude_code: 'Claude Code',
    mimo_code: 'MiMo Code',
    kimi_code: 'Kimi Code',
    codebuddy_code: 'WorkBuddy',
    grok_cli: 'Grok Build',
    dsh_cli: 'DeepSeek Harness',
    kimi_code_acp: 'Kimi Code (ACP)',
  },
  engineInstallLabels: {
    builtin: 'Built-in',
    installed: 'Installed',
    missing: 'Missing',
  },
  engineRuntimeLabels: {
    ready: 'Ready',
    not_configured: 'Needs setup',
    blocked: 'Blocked',
    error: 'Error',
    unknown: 'Unknown',
  },
  engineCliLabels: {
    available: 'CLI available',
    missing: 'CLI missing',
    error: 'CLI error',
    not_checked: 'CLI not checked',
  },
  engineAuthLabels: {
    authenticated: 'Signed in',
    needs_login: 'Sign-in required',
    not_checked: 'Sign-in not checked',
    unknown: 'Sign-in unknown',
  },
  engineQuotaLabels: {
    available: 'Usage limit available',
    limited: 'Usage limit restricted',
    exhausted: 'Usage limit exhausted',
    not_checked: 'Usage limit not checked',
    unknown: 'Usage limit unknown',
  },
  engineStreamLabels: {
    stream_json: 'stream-json',
    json: 'json',
    text: 'text',
    none: 'No streaming',
    unknown: 'Streaming unknown',
  },
  engineToolLabels: {
    none: 'No tools',
    read_only_cli_tools: 'Read-only CLI tools',
    workspace_tools: 'Project tools',
    mcp_bridge: 'External tool bridge',
    unknown: 'Tool support unknown',
  },
  engineTranscriptLabels: {
    clean_stream_json: 'Clean stream-json conversation record',
    raw_terminal: 'Raw terminal conversation record',
    final_text: 'Final reply only conversation record',
    session_import: 'Imported conversation record',
    unknown: 'Conversation record unknown',
  },
  failureSuggestions: {
    auth: 'Sign-in failed for the external engine. Check your CLI sign-in or API credentials and try again.',
    quota: 'The external engine hit a usage limit or billing restriction. Try again later or switch to another model.',
    timeout: 'The external engine timed out. Try again later or switch back to the main model.',
    network: 'The external engine could not reach the network. Check your connection or proxy settings and try again.',
    permission: 'The external engine lacks permission. Check your account access, folder permissions, or CLI permission mode.',
    missing_cli: 'The external CLI is unavailable. Check that it is installed on PATH or switch back to the main model.',
    model_config: 'The selected model configuration is unavailable. Check the model name and provider settings and try again.',
    runtime: 'The external engine exited with an error. Check the logs or switch back to the main model and try again.',
    unknown: 'The external engine failed for an unclassified reason. Check the logs or try another model.',
  },
  rows: {
    requested: 'Asked',
    resolved: 'Used',
    provider: 'Service',
    task: 'Task',
    complexity: 'Effort',
    billing: 'Billing',
    cost: 'Cost',
    speed: 'Speed',
    tool: 'Tools',
    toolPolicy: 'Policy',
    visibleTools: 'Count',
    mcp: 'MCP',
    capability: 'Needs',
    health: 'Status',
    engine: 'Engine',
    reliability: 'Link',
    transcript: 'Record',
    failure: 'Failure',
    version: 'Version',
  },
  complexityScore: '{score} · Rule estimate for routing, not a model quality score',
  sampleAge: {
    justNow: 'Sampled just now',
    minutes: { one: 'Sampled {count} minute ago', other: 'Sampled {count} minutes ago' },
    hours: { one: 'Sampled {count} hour ago', other: 'Sampled {count} hours ago' },
    days: { one: 'Sampled {count} day ago', other: 'Sampled {count} days ago' },
  },
  failureAge: {
    justNow: 'Failed just now',
    minutes: { one: 'Failed {count} minute ago', other: 'Failed {count} minutes ago' },
    hours: { one: 'Failed {count} hour ago', other: 'Failed {count} hours ago' },
    days: { one: 'Failed {count} day ago', other: 'Failed {count} days ago' },
  },
  providerHealth: {
    recentWindow: 'Recent window: {status}',
    nonRealtimeSla: 'Not real-time SLA',
  },
  providerIdentity: {
    source: 'Source {value}',
    name: 'Name {value}',
    protocol: 'Protocol {value}',
    endpoint: 'Endpoint {value}',
  },
  visibleTools: { one: '{count} visible tool', other: '{count} visible tools' },
  mcpNone: 'No external tools used',
  mcpTools: { one: '{count} external tool', other: '{count} external tools' },
  toolPolicyDisabled: 'This model does not support tools; this turn ran as plain text without external or scripted tools.',
  toolPolicyUnknown: 'Tool support is unknown; actual tools depend on what the runtime provides.',
  executable: 'Runnable',
  notExecutable: 'Not runnable',
  partialMessages: 'Partial output',
  mcpBridge: 'External tool bridge',
  retryable: 'Retryable',
  needsAttention: 'Action needed',
  modelSwitchedLabel: 'Model switched',
};
