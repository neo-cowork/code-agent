// ============================================================================
// Sidebar summary, message search, session status, date grouping & replay evidence copy
// zh/en per-language tables following the WAITING_ON_USER_LABELS pattern.
// ============================================================================

import type { ScriptRunSnapshot } from '@shared/contract/scriptRun';
import type { Language } from './index';
import type { DateGroup } from '../utils/dateGrouping';
import type { SessionStatusKind } from '../utils/sessionPresentation';

export const SIDEBAR_PROJECT_SUMMARY_COPY: Record<
  Language,
  {
    extraFolders: (pathLabel: string, extraCount: number) => string;
    activeGoal: (title: string) => string;
    needsInputCount: (count: number) => string;
    runningCount: (count: number) => string;
    attentionCount: (count: number) => string;
    reviewIssueCount: (count: number) => string;
    goalCount: (count: number) => string;
    artifactCount: (count: number) => string;
    sessionCount: (count: number, isFiltered: boolean) => string;
    lastActive: (relative: string) => string;
    justNow: string;
    minutesAgo: (minutes: number) => string;
    hoursAgo: (hours: number) => string;
    daysAgo: (days: number) => string;
    weeksAgo: (weeks: number) => string;
    monthsAgo: (months: number) => string;
  }
> = {
  zh: {
    extraFolders: (pathLabel, extraCount) => `${pathLabel} +${extraCount} 工作区`,
    activeGoal: (title) => `目标：${title}`,
    needsInputCount: (count) => `${count} 待确认`,
    runningCount: (count) => `${count} 执行中`,
    attentionCount: (count) => `${count} 需关注`,
    reviewIssueCount: (count) => `${count} 待审`,
    goalCount: (count) => `${count} 目标`,
    artifactCount: (count) => `${count} 产物`,
    sessionCount: (count, isFiltered) => `${count} ${isFiltered ? '命中' : '会话'}`,
    lastActive: (relative) => `最近 ${relative}`,
    justNow: '刚刚',
    minutesAgo: (minutes) => `${minutes}m`,
    hoursAgo: (hours) => `${hours}h`,
    daysAgo: (days) => `${days}d`,
    weeksAgo: (weeks) => `${weeks}w`,
    monthsAgo: (months) => `${months}mo`,
  },
  en: {
    extraFolders: (pathLabel, extraCount) => `${pathLabel} +${extraCount} ${extraCount === 1 ? 'folder' : 'folders'}`,
    activeGoal: (title) => `Goal: ${title}`,
    needsInputCount: (count) => `${count} awaiting confirmation`,
    runningCount: (count) => `${count} running`,
    attentionCount: (count) => `${count} needs attention`,
    reviewIssueCount: (count) => `${count} to review`,
    goalCount: (count) => (count === 1 ? '1 goal' : `${count} goals`),
    artifactCount: (count) => (count === 1 ? '1 artifact' : `${count} artifacts`),
    sessionCount: (count, isFiltered) => (
      isFiltered
        ? (count === 1 ? '1 match' : `${count} matches`)
        : (count === 1 ? '1 session' : `${count} sessions`)
    ),
    lastActive: (relative) => `Last active ${relative}`,
    justNow: 'just now',
    minutesAgo: (minutes) => `${minutes}m ago`,
    hoursAgo: (hours) => `${hours}h ago`,
    daysAgo: (days) => `${days}d ago`,
    weeksAgo: (weeks) => `${weeks}w ago`,
    monthsAgo: (months) => `${months}mo ago`,
  },
};

export const SIDEBAR_MESSAGE_SEARCH_COPY: Record<
  Language,
  {
    justNow: string;
    minutesAgo: (minutes: number) => string;
    hoursAgo: (hours: number) => string;
    daysAgo: (days: number) => string;
    weeksAgo: (weeks: number) => string;
    monthsAgo: (months: number) => string;
    turnNumber: (turnNumber: number) => string;
    messageFallback: string;
    messageAt: (number: number) => string;
  }
> = {
  zh: {
    justNow: '刚刚',
    minutesAgo: (minutes) => `${minutes}分钟前`,
    hoursAgo: (hours) => `${hours}小时前`,
    daysAgo: (days) => `${days}天前`,
    weeksAgo: (weeks) => `${weeks}周前`,
    monthsAgo: (months) => `${months}月前`,
    turnNumber: (turnNumber) => `第 ${turnNumber} 轮`,
    messageFallback: '消息',
    messageAt: (number) => `消息 ${number}`,
  },
  en: {
    justNow: 'Just now',
    minutesAgo: (minutes) => `${minutes}m ago`,
    hoursAgo: (hours) => `${hours}h ago`,
    daysAgo: (days) => `${days}d ago`,
    weeksAgo: (weeks) => `${weeks}w ago`,
    monthsAgo: (months) => `${months}mo ago`,
    turnNumber: (turnNumber) => `Turn ${turnNumber}`,
    messageFallback: 'Message',
    messageAt: (number) => `Message ${number}`,
  },
};

export const SESSION_STATUS_LABELS: Record<Language, Record<SessionStatusKind, string>> = {
  zh: {
    error: '出错',
    background: '执行中',
    paused: '已暂停',
    live: '执行中',
    approval: '待确认',
    done: '已完成',
    incomplete: '未完成',
    idle: '就绪',
  },
  en: {
    error: 'Error',
    background: 'Running',
    paused: 'Paused',
    live: 'Running',
    approval: 'Awaiting confirmation',
    done: 'Completed',
    incomplete: 'Incomplete',
    idle: 'Ready',
  },
};

export const DATE_GROUP_LABELS_BY_LANGUAGE: Record<Language, Record<DateGroup, string>> = {
  zh: {
    pinned: '已置顶',
    today: '今天',
    yesterday: '昨天',
    thisWeek: '本周',
    earlier: '更早',
  },
  en: {
    pinned: 'Pinned',
    today: 'Today',
    yesterday: 'Yesterday',
    thisWeek: 'This week',
    earlier: 'Earlier',
  },
};

export const WORKFLOW_REPLAY_STATUS_LABELS: Record<
  Language,
  Record<ScriptRunSnapshot['status'], string>
> = {
  zh: {
    running: '执行中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
    pending: '待开始',
  },
  en: {
    running: 'Running',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
    pending: 'Pending',
  },
};

export const OPEN_REPLAY_EVIDENCE_COPY: Record<
  Language,
  {
    noOpenablePath: string;
    openedEvidence: (kind: string) => string;
    pathCopiedSuffix: string;
    openFailed: (message: string, suffix: string) => string;
    openedLink: (kind: string) => string;
    copiedLink: string;
    failedLink: string;
    copiedLocation: string;
    failedLocation: string;
  }
> = {
  zh: {
    noOpenablePath: '这个 Replay/Trace 证据没有可打开的路径',
    openedEvidence: (kind) => `已打开 ${kind} 证据`,
    pathCopiedSuffix: '，已复制路径',
    openFailed: (message, suffix) => `打开证据失败：${message}${suffix}`,
    openedLink: (kind) => `已打开 ${kind} 链接`,
    copiedLink: '已复制证据链接',
    failedLink: '无法打开或复制证据链接',
    copiedLocation: '已复制证据位置',
    failedLocation: '无法复制证据位置',
  },
  en: {
    noOpenablePath: 'This Replay/Trace evidence has no path to open',
    openedEvidence: (kind) => `Opened ${kind} evidence`,
    pathCopiedSuffix: ', path copied',
    openFailed: (message, suffix) => `Failed to open evidence: ${message}${suffix}`,
    openedLink: (kind) => `Opened ${kind} link`,
    copiedLink: 'Copied evidence link',
    failedLink: 'Unable to open or copy evidence link',
    copiedLocation: 'Copied evidence location',
    failedLocation: 'Unable to copy evidence location',
  },
};
