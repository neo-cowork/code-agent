import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface TimeCapabilityCopy {
  pageTitle: string;
  pageDescription: string;
  timeWorkbenchHeading: string;
  newTaskButton: string;
  metrics: {
    activeJobs: string;
    totalJobs: string;
    failedJobs: string;
    successRate: string;
  };
  nextRunsHeading: string;
  enabledJobsCount: PluralTemplates;
  loadingJobs: string;
  noActiveJobs: string;
  failedJobsHeading: string;
  noFailedJobs: string;
  nextLabel: string;
  triggerNow: string;
  notReturned: string;
  invalidTime: string;
  notEnabled: string;
  enabled: string;
  noNextRun: string;
  notChecked: string;
  calendarHeading: string;
  calendarLoading: string;
  calendarConnectorCell: string;
  calendarPermissionCell: string;
  calendarRows: {
    read: string;
    create: string;
    update: string;
  };
  calendarCellAvailable: string;
  calendarCellUnavailable: string;
  calendarStatus: {
    notFound: string;
    notEnabled: string;
    statusNotReturned: string;
    ready: string;
    permissionError: string;
    envUnavailable: string;
    pendingCheck: string;
  };
  calendarActions: {
    retry: string;
    probe: string;
    repairPermission: string;
    openApp: string;
  };
  capabilityFixHeading: string;
  fixNeededCount: PluralTemplates;
  currentlyAvailable: string;
  currentTurnScopeHeading: string;
  scopeCounts: (selected: number, allowed: number, blocked: number, invoked: number) => string;
  pendingCapabilities: PluralTemplates;
  noExplicitScopeCapabilities: string;
  openSkillsButton: string;
  openConnectorsButton: string;
  noBlockedCapabilities: string;
  noDirectFixAction: string;
  issues: {
    skillMissing: string;
    skillUnmounted: string;
    notInCurrentTurn: string;
    skillNeedsAttention: string;
    mcpError: string;
    mcpDisconnected: string;
    mcpNeedsAttention: string;
    nativePermissionMissing: string;
    connectorDisconnected: string;
    connectorNeedsAttention: string;
  };
}

const TIME_CAPABILITY_ZH: TimeCapabilityCopy = {
  pageTitle: 'Time & Capability',
  pageDescription: '任务时间、Cron 运行、Calendar 状态和现场修复',
  timeWorkbenchHeading: 'Time Workbench',
  newTaskButton: '新建',
  metrics: {
    activeJobs: '活跃任务',
    totalJobs: '全部任务',
    failedJobs: '失败任务',
    successRate: '成功率',
  },
  nextRunsHeading: '下一批运行',
  enabledJobsCount: { one: '{count} 个启用', other: '{count} 个启用' },
  loadingJobs: '正在加载定时任务',
  noActiveJobs: '当前没有启用的 Cron 任务。',
  failedJobsHeading: '失败任务',
  noFailedJobs: '最近执行没有失败任务。',
  nextLabel: '下次',
  triggerNow: '手动触发',
  notReturned: '未返回',
  invalidTime: '无效时间',
  notEnabled: '未启用',
  enabled: '已启用',
  noNextRun: '暂无下次运行',
  notChecked: '未检查',
  calendarHeading: 'Calendar connector',
  calendarLoading: '正在读取 Calendar 状态',
  calendarConnectorCell: 'Connector',
  calendarPermissionCell: '权限',
  calendarRows: {
    read: '读取事件',
    create: '创建事件',
    update: '更新事件',
  },
  calendarCellAvailable: '可用',
  calendarCellUnavailable: '当前不可用',
  calendarStatus: {
    notFound: '未发现 Calendar connector',
    notEnabled: '未启用',
    statusNotReturned: '状态未返回',
    ready: '可用',
    permissionError: '权限异常',
    envUnavailable: '当前环境不可用',
    pendingCheck: '待检查',
  },
  calendarActions: {
    retry: '启用/重试',
    probe: '检查',
    repairPermission: '修复权限',
    openApp: '打开 Calendar',
  },
  capabilityFixHeading: 'Capability Fix',
  fixNeededCount: { one: '{count} 项需处理', other: '{count} 项需处理' },
  currentlyAvailable: '当前可用',
  currentTurnScopeHeading: '本轮 toolScope',
  scopeCounts: (selected, allowed, blocked, invoked) =>
    `已选 ${selected} · 放行 ${allowed} · 阻塞 ${blocked} · 调用 ${invoked}`,
  pendingCapabilities: { one: '待发送能力 {count}', other: '待发送能力 {count}' },
  noExplicitScopeCapabilities: '本轮 toolScope 未包含显式能力',
  openSkillsButton: 'Skills',
  openConnectorsButton: 'MCP / Connectors',
  noBlockedCapabilities: '当前任务没有被 registry 标记为阻塞的 skill、MCP 或 connector。',
  noDirectFixAction: '没有可直接执行的修复动作。',
  issues: {
    skillMissing: 'Skill 未安装',
    skillUnmounted: 'Skill 未启用',
    notInCurrentTurn: '不在本轮 toolScope',
    skillNeedsAttention: 'Skill 需处理',
    mcpError: 'MCP server 异常',
    mcpDisconnected: 'MCP server 停止',
    mcpNeedsAttention: 'MCP 需处理',
    nativePermissionMissing: 'Native permission 缺失',
    connectorDisconnected: 'Connector 未连接',
    connectorNeedsAttention: 'Connector 需处理',
  },
};

const TIME_CAPABILITY_EN: TimeCapabilityCopy = {
  pageTitle: 'Time & Capabilities',
  pageDescription: 'Scheduled tasks, run status, Calendar connection, and quick fixes',
  timeWorkbenchHeading: 'Scheduled Tasks',
  newTaskButton: 'New',
  metrics: {
    activeJobs: 'Active tasks',
    totalJobs: 'Total tasks',
    failedJobs: 'Failed tasks',
    successRate: 'Success rate',
  },
  nextRunsHeading: 'Upcoming runs',
  enabledJobsCount: { one: '{count} enabled', other: '{count} enabled' },
  loadingJobs: 'Loading scheduled tasks',
  noActiveJobs: 'No active scheduled tasks.',
  failedJobsHeading: 'Failed tasks',
  noFailedJobs: 'No failed tasks in recent runs.',
  nextLabel: 'Next',
  triggerNow: 'Run now',
  notReturned: 'Not returned',
  invalidTime: 'Invalid time',
  notEnabled: 'Not enabled',
  enabled: 'Enabled',
  noNextRun: 'No upcoming run',
  notChecked: 'Not checked',
  calendarHeading: 'Calendar',
  calendarLoading: 'Reading Calendar status',
  calendarConnectorCell: 'Connector',
  calendarPermissionCell: 'Permission',
  calendarRows: {
    read: 'Read events',
    create: 'Create events',
    update: 'Update events',
  },
  calendarCellAvailable: 'Available',
  calendarCellUnavailable: 'Currently unavailable',
  calendarStatus: {
    notFound: 'Calendar connector not found',
    notEnabled: 'Not enabled',
    statusNotReturned: 'Status not returned',
    ready: 'Available',
    permissionError: 'Permission error',
    envUnavailable: 'Unavailable in this environment',
    pendingCheck: 'Needs check',
  },
  calendarActions: {
    retry: 'Enable / Retry',
    probe: 'Check',
    repairPermission: 'Fix permission',
    openApp: 'Open Calendar',
  },
  capabilityFixHeading: 'Quick Fixes',
  fixNeededCount: { one: '{count} item needs attention', other: '{count} items need attention' },
  currentlyAvailable: 'Available',
  currentTurnScopeHeading: 'Capabilities for this turn',
  scopeCounts: (selected, allowed, blocked, invoked) =>
    `Selected ${selected} · Allowed ${allowed} · Blocked ${blocked} · Used ${invoked}`,
  pendingCapabilities: {
    one: '{count} capability ready to send',
    other: '{count} capabilities ready to send',
  },
  noExplicitScopeCapabilities: 'No specific capabilities selected for this turn',
  openSkillsButton: 'Skills',
  openConnectorsButton: 'Connectors',
  noBlockedCapabilities: 'No skills, external tools, or connectors are currently blocked for this task.',
  noDirectFixAction: 'No direct fix action available.',
  issues: {
    skillMissing: 'Skill not installed',
    skillUnmounted: 'Skill not enabled',
    notInCurrentTurn: 'Not included in this turn',
    skillNeedsAttention: 'Skill needs attention',
    mcpError: 'Tool service error',
    mcpDisconnected: 'Tool service stopped',
    mcpNeedsAttention: 'Tool service needs attention',
    nativePermissionMissing: 'System permission missing',
    connectorDisconnected: 'Connector not connected',
    connectorNeedsAttention: 'Connector needs attention',
  },
};

export const timeCapabilityCopy: Record<Language, TimeCapabilityCopy> = {
  zh: TIME_CAPABILITY_ZH,
  en: TIME_CAPABILITY_EN,
};

interface QuickActionRunnerCopy {
  reconnectFailed: (serverName: string) => string;
  signOutFailed: (serverName: string) => string;
  notCompleted: string;
  actionFailed: string;
}

export const quickActionRunnerCopy: Record<Language, QuickActionRunnerCopy> = {
  zh: {
    reconnectFailed: (serverName) => `${serverName} 重连失败`,
    signOutFailed: (serverName) => `${serverName} 退出授权失败`,
    notCompleted: '这个动作没有执行成功，请检查设置后再试。',
    actionFailed: '动作执行失败',
  },
  en: {
    reconnectFailed: (serverName) => `Failed to reconnect ${serverName}`,
    signOutFailed: (serverName) => `Failed to sign out of ${serverName}`,
    notCompleted: 'That action did not succeed. Check your settings and try again.',
    actionFailed: 'Action failed',
  },
};
