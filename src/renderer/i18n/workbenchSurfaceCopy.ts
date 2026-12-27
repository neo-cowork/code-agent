import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface WorkbenchReferenceCopy {
  invokedLabel: string;
  connected: string;
  disconnected: string;
  mcpDetail: (status: string, transport: string) => string;
  connectorDetail: (connected: boolean) => string;
  skillUnmountedDetail: string;
}

export const workbenchReferenceCopy: Record<Language, WorkbenchReferenceCopy> = {
  zh: {
    invokedLabel: '本轮调用',
    connected: '已连接',
    disconnected: '未连接',
    mcpDetail: (status, transport) => `本轮调用 · 当前状态：${status} · ${transport}`,
    connectorDetail: (connected) => `本轮调用 · 当前状态：${connected ? '已连接' : '未连接'}`,
    skillUnmountedDetail: '本轮调用 · 当前状态：未挂载',
  },
  en: {
    invokedLabel: 'used this turn',
    connected: 'connected',
    disconnected: 'disconnected',
    mcpDetail: (status, transport) => `used this turn · currently ${status} · ${transport}`,
    connectorDetail: (connected) => `used this turn · currently ${connected ? 'connected' : 'disconnected'}`,
    skillUnmountedDetail: 'used this turn · currently not mounted',
  },
};

interface UnsavedCloseDialogCopy {
  title: string;
  message: (label: string) => string;
  confirmText: string;
}

export const unsavedCloseDialogCopy: Record<Language, UnsavedCloseDialogCopy> = {
  zh: {
    title: '关闭未保存的文件？',
    message: (label) => `${label} 的修改尚未保存，关闭后这些修改会丢失。`,
    confirmText: '关闭且不保存',
  },
  en: {
    title: 'Close unsaved file?',
    message: (label) => `Changes to ${label} have not been saved and will be lost if you close it.`,
    confirmText: 'Close without saving',
  },
};

// Host-saved Chinese status token recognized by LEGACY_ACTION_SUMMARY (not display copy).
export const LEGACY_SURFACE_ACTION_SUCCEEDED_TOKEN = '已执行';

interface SurfaceDurationCopy {
  seconds: PluralTemplates;
  minutes: PluralTemplates;
  hours: PluralTemplates;
}

export const surfaceDurationCopy: Record<Language, SurfaceDurationCopy> = {
  zh: {
    seconds: { one: '{count} 秒', other: '{count} 秒' },
    minutes: { one: '{count} 分钟', other: '{count} 分钟' },
    hours: { one: '{count} 小时', other: '{count} 小时' },
  },
  en: {
    seconds: { one: '{count}s', other: '{count}s' },
    minutes: { one: '{count}m', other: '{count}m' },
    hours: { one: '{count}h', other: '{count}h' },
  },
};

export interface ActivityContextCopy {
  sourceLabels: {
    automatic_background: string;
    manual_capture: string;
    meeting_audio: string;
    screenshot_analysis: string;
    unknown: string;
  };
  inferredSummary: {
    automatic_background: string;
    manual_capture: string;
    meeting_audio: string;
    screenshot_analysis: string;
  };
  contextItemsCount: PluralTemplates;
  unknownSourceSummary: string;
  noScreenContext: string;
  noInjectionContent: string;
  noBackendInjectionContent: string;
}

export const activityContextCopy: Record<Language, ActivityContextCopy> = {
  zh: {
    sourceLabels: {
      automatic_background: '自动后台',
      manual_capture: '手动采集',
      meeting_audio: '会议音频',
      screenshot_analysis: '截图分析',
      unknown: '未知来源',
    },
    inferredSummary: {
      automatic_background: '桌面活动摘要',
      manual_capture: '手动采集摘要',
      meeting_audio: '会议音频摘要',
      screenshot_analysis: '截图分析摘要',
    },
    contextItemsCount: { one: '{count} 条上下文', other: '{count} 条上下文' },
    unknownSourceSummary: '后端尚未声明来源',
    noScreenContext: '暂无可用屏幕上下文。',
    noInjectionContent: '暂无内容会注入 agent。',
    noBackendInjectionContent: '后端尚未返回将注入 agent 的内容。',
  },
  en: {
    sourceLabels: {
      automatic_background: 'Background activity',
      manual_capture: 'Manual capture',
      meeting_audio: 'Meeting audio',
      screenshot_analysis: 'Screenshot analysis',
      unknown: 'Unknown source',
    },
    inferredSummary: {
      automatic_background: 'Desktop activity summary',
      manual_capture: 'Manual capture summary',
      meeting_audio: 'Meeting audio summary',
      screenshot_analysis: 'Screenshot analysis summary',
    },
    contextItemsCount: { one: '{count} context item', other: '{count} context items' },
    unknownSourceSummary: 'Source not specified by the backend',
    noScreenContext: 'No screen context available yet.',
    noInjectionContent: 'Nothing will be included in the prompt yet.',
    noBackendInjectionContent: 'The backend has not returned any context to include yet.',
  },
};
