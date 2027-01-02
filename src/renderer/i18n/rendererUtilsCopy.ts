// ============================================================================
// Renderer utility copy tables (accessControl, browserAnnotation, htmlLocality,
// localBridgeToolResponse, rendererBundleActivation, startMeetingActionTask,
// todoEvidence) — zh/en per-language tables following WAITING_ON_USER_LABELS.
// ============================================================================

import type { MeetingActionItem, MeetingSummaryRecord } from '@shared/contract/audioCapture';
import type { Language } from './index';
import type { TodoEvidence } from '../utils/todoEvidence';

export const ACCESS_CONTROL_LABELS = {
  zh: {
    'settings.plugins': 'Marketplace 源管理',
    'settings.hooks': 'Hook 原始配置',
    'prompt.manager': '提示词',
    'capability.internal': '内部插件',
    'telemetry.replay': '会话回放',
  },
  en: {
    'settings.plugins': 'Marketplace sources',
    'settings.hooks': 'Raw hook configuration',
    'prompt.manager': 'Prompts',
    'capability.internal': 'Internal plugins',
    'telemetry.replay': 'Session replay',
  },
} as const;

export const BROWSER_ANNOTATION_COPY: Record<
  Language,
  {
    noComment: string;
    header: string;
    elementHeader: string;
    areaHeader: string;
    styleDiffHeading: string;
    containedElementsHeading: string;
    selectorLabel: string;
    componentLabel: string;
    rectLabel: string;
    noteLabel: string;
  }
> = {
  zh: {
    noComment: '(无评论)',
    header: '浏览器批注',
    elementHeader: '浏览器元素引用',
    areaHeader: '浏览器区域引用',
    styleDiffHeading: '样式预览调整',
    containedElementsHeading: '区域内元素',
    selectorLabel: '选择器',
    componentLabel: '组件',
    rectLabel: '区域坐标',
    noteLabel: '修改说明',
  },
  en: {
    noComment: '(no comment)',
    header: 'Browser annotation',
    elementHeader: 'Browser element quote',
    areaHeader: 'Browser area quote',
    styleDiffHeading: 'Style preview diff',
    containedElementsHeading: 'Elements in region',
    selectorLabel: 'Selector',
    componentLabel: 'Component',
    rectLabel: 'Region',
    noteLabel: 'Note',
  },
};

export const HTML_LOCALITY_COPY: Record<
  Language,
  {
    uniqueSelectorFailed: string;
  }
> = {
  zh: {
    uniqueSelectorFailed: '无法为选中的 HTML 元素生成唯一 CSS 选择器',
  },
  en: {
    uniqueSelectorFailed: 'Unable to generate a unique CSS selector for the selected HTML element',
  },
};

export const LOCAL_BRIDGE_COPY: Record<
  Language,
  {
    invokeFailed: string;
  }
> = {
  zh: {
    invokeFailed: '桥接服务调用失败',
  },
  en: {
    invokeFailed: 'Local bridge request failed',
  },
};

export const RENDERER_BUNDLE_ACTIVATION_COPY: Record<
  Language,
  {
    activateVersion: (version: string) => string;
    revertBuiltIn: string;
    runningSessions: (count: number) => string;
    runningBackground: (count: number) => string;
    taskRunning: string;
    pageInactive: string;
    userTyping: string;
    waitingForIdle: string;
  }
> = {
  zh: {
    activateVersion: (version) => `刷新界面后使用 v${version}`,
    revertBuiltIn: '刷新界面后回到包内版本',
    runningSessions: (count) => `有 ${count} 个会话正在运行，完成后再刷新`,
    runningBackground: (count) => `有 ${count} 个后台任务正在运行，完成后再刷新`,
    taskRunning: '任务执行中，完成后再刷新',
    pageInactive: '页面未激活，暂不刷新',
    userTyping: '正在输入，暂不刷新',
    waitingForIdle: '页面刚有操作，等待空闲',
  },
  en: {
    activateVersion: (version) => `Reload to use v${version}`,
    revertBuiltIn: 'Reload to return to the built-in version',
    runningSessions: (count) => (
      count === 1
        ? '1 session is running; reload after it finishes'
        : `${count} sessions are running; reload after they finish`
    ),
    runningBackground: (count) => (
      count === 1
        ? '1 background task is running; reload after it finishes'
        : `${count} background tasks are running; reload after they finish`
    ),
    taskRunning: 'A task is running; reload after it finishes',
    pageInactive: 'Page is inactive; deferring reload',
    userTyping: 'Typing in progress; deferring reload',
    waitingForIdle: 'Recent activity detected; waiting until idle',
  },
};

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export const MEETING_ACTION_TASK_COPY: Record<
  Language,
  {
    formatDate: (d: Date, pad: (n: number) => string) => string;
    buildSeed: (
      meeting: Pick<MeetingSummaryRecord, 'id' | 'title' | 'startedAtMs'>,
      item: MeetingActionItem,
      dateText: string,
    ) => string[];
  }
> = {
  zh: {
    formatDate: (d, pad) => `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    buildSeed: (meeting, item, dateText) => [
      `会议「${meeting.title}」（${dateText}）上的一条行动项，请帮我推进：${item.text}`,
      `原话：「${item.quote}」`,
      `负责人：${item.owner ?? '会上没定'}；截止：${item.due ?? '会上没定'}`,
      `可用 meeting_records 查这场会（meeting_id: ${meeting.id}）。`,
    ],
  },
  en: {
    formatDate: (d, pad) => `${EN_MONTHS[d.getMonth()]} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    buildSeed: (meeting, item, dateText) => [
      `Action item from meeting "${meeting.title}" (${dateText}) — please help move this forward: ${item.text}`,
      `Quote: "${item.quote}"`,
      `Owner: ${item.owner ?? 'Not set in meeting'}; Due: ${item.due ?? 'Not set in meeting'}`,
      `Use meeting_records to look up this meeting (meeting_id: ${meeting.id}).`,
    ],
  },
};

export const TODO_EVIDENCE_LABELS: Record<Language, Record<TodoEvidence, string>> = {
  zh: {
    probe: '有记录',
    user: '你改过',
    claimed: '模型说的',
  },
  en: {
    probe: 'Recorded',
    user: 'Edited by you',
    claimed: 'Reported by model',
  },
};
