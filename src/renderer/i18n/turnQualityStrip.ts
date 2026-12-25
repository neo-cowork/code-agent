import type { PluralTemplates } from './interpolate';

export interface TurnQualityStripCopy {
  memoryOff: string;
  memoryHint: string;
  memoryCount: PluralTemplates;
  strategy: {
    fast: string;
    deep: string;
    vision: string;
    main: string;
    adaptive: string;
    default: string;
  };
  expandTitle: string;
  collapseTitle: string;
  noMemoryInjectedPrefix: string;
  memoryOffReasons: {
    isolated: string;
    sessionOff: string;
  };
  suppressSuccess: string;
  suppressError: string;
  archiveSuccess: string;
  archiveError: string;
  unknownError: string;
  suppressed: string;
  suppressAction: string;
  archived: string;
  archiveAction: string;
  strategyFallbackReason: string;
  scoreReasons: {
    strategyProfile: string;
    strategyFallback: string;
    strategyRouteReason: string;
    strategyDefault: string;
    memoryOff: string;
    memoryItems: PluralTemplates;
    memoryBlocks: PluralTemplates;
    memoryNone: string;
    memorySuppressed: PluralTemplates;
    toolingUsed: PluralTemplates;
    toolingNone: string;
    capabilityFallback: string;
    capabilityNone: string;
    deliveryWarnings: PluralTemplates;
    deliveryNone: string;
  };
}

export const turnQualityStripZh: TurnQualityStripCopy = {
  memoryOff: '记忆关闭',
  memoryHint: '记忆提示',
  memoryCount: { one: '记忆 {count}', other: '记忆 {count}' },
  strategy: {
    fast: '快速策略',
    deep: '深度策略',
    vision: '视觉策略',
    main: '主任务策略',
    adaptive: '自动策略',
    default: '模型策略',
  },
  expandTitle: '展开本轮质量信息',
  collapseTitle: '收起本轮质量信息',
  noMemoryInjectedPrefix: '本轮没有注入记忆：',
  memoryOffReasons: {
    isolated: '项目记忆已隔离',
    sessionOff: '本会话已关闭记忆',
  },
  suppressSuccess: '这条记忆已在本会话忽略',
  suppressError: '忽略记忆失败：{error}',
  archiveSuccess: '记忆已归档',
  archiveError: '归档记忆失败：{error}',
  unknownError: '未知错误',
  suppressed: '本会话已忽略',
  suppressAction: '本会话忽略这条记忆',
  archived: '已归档',
  archiveAction: '归档这条记忆',
  strategyFallbackReason: '策略目标模型不可用并回退',
  scoreReasons: {
    strategyProfile: '命中 {profile} 策略',
    strategyFallback: '策略目标模型不可用并回退',
    strategyRouteReason: '路由原因 {reason}',
    strategyDefault: '使用当前模型配置',
    memoryOff: '本轮关闭记忆',
    memoryItems: { one: '注入 {count} 条可见记忆', other: '注入 {count} 条可见记忆' },
    memoryBlocks: { one: '注入 {count} 个记忆块', other: '注入 {count} 个记忆块' },
    memoryNone: '未命中可见记忆',
    memorySuppressed: { one: '本会话忽略 {count} 条记忆', other: '本会话忽略 {count} 条记忆' },
    toolingUsed: { one: '使用 {count} 个工具', other: '使用 {count} 个工具' },
    toolingNone: '本轮无工具调用',
    capabilityFallback: '发生模型 fallback: {category}',
    capabilityNone: '未发生能力 fallback',
    deliveryWarnings: { one: '{count} 条运行警告', other: '{count} 条运行警告' },
    deliveryNone: '无运行警告',
  },
};

export const turnQualityStripEn: TurnQualityStripCopy = {
  memoryOff: 'Memory off',
  memoryHint: 'Memory hint',
  memoryCount: { one: 'Memory {count}', other: 'Memory {count}' },
  strategy: {
    fast: 'Fast strategy',
    deep: 'Deep strategy',
    vision: 'Vision strategy',
    main: 'Main strategy',
    adaptive: 'Auto strategy',
    default: 'Model strategy',
  },
  expandTitle: 'Expand turn quality details',
  collapseTitle: 'Collapse turn quality details',
  noMemoryInjectedPrefix: 'No memory injected this turn: ',
  memoryOffReasons: {
    isolated: 'Project memory is isolated',
    sessionOff: 'Memory is turned off for this conversation',
  },
  suppressSuccess: 'Memory ignored for this conversation',
  suppressError: 'Could not ignore memory: {error}',
  archiveSuccess: 'Memory archived',
  archiveError: 'Could not archive memory: {error}',
  unknownError: 'Unknown error',
  suppressed: 'Ignored in this conversation',
  suppressAction: 'Ignore this memory in this conversation',
  archived: 'Archived',
  archiveAction: 'Archive this memory',
  strategyFallbackReason: 'Target strategy model was unavailable and fell back to the current model.',
  scoreReasons: {
    strategyProfile: 'Matched {profile} strategy',
    strategyFallback: 'Target strategy model was unavailable and fell back',
    strategyRouteReason: 'Route reason: {reason}',
    strategyDefault: 'Using current model configuration',
    memoryOff: 'Memory is turned off for this turn',
    memoryItems: { one: 'Injected {count} visible memory item', other: 'Injected {count} visible memory items' },
    memoryBlocks: { one: 'Injected {count} memory block', other: 'Injected {count} memory blocks' },
    memoryNone: 'No visible memory matched',
    memorySuppressed: {
      one: 'Ignored {count} memory item in this conversation',
      other: 'Ignored {count} memory items in this conversation',
    },
    toolingUsed: { one: 'Used {count} tool', other: 'Used {count} tools' },
    toolingNone: 'No tools used this turn',
    capabilityFallback: 'Model fallback occurred: {category}',
    capabilityNone: 'No capability fallback',
    deliveryWarnings: { one: '{count} runtime warning', other: '{count} runtime warnings' },
    deliveryNone: 'No runtime warnings',
  },
};
