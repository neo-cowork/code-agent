// ============================================================================
// Swarm 讨论流与时间线词条（swarmTimeline + DiscussionStream）—— zh/en 同文件相邻维护。
// 独立领域文件，避免 zh.ts / en.ts 撞 max-lines 上限。
// ============================================================================

import type { SwarmAgentState, SwarmContextUpdateKind } from '@shared/contract/swarm';
import type { SwarmRunStatus } from '@shared/contract/swarmTrace';
import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface SwarmTraceHistoryCopy {
  statusLabels: Record<SwarmRunStatus, string>;
  title: string;
  refresh: string;
  loadFailed: string;
  empty: string;
  duration: string;
  backToList: string;
  loading: string;
  notFound: string;
  started: string;
  running: string;
  aggregationSummary: string;
  changedFiles: PluralTemplates;
  errorLabel: string;
}

interface SwarmTimelineCopy {
  defaultActor: string;
  launchRequestedTitle: string;
  launchRequestedFallback: string;
  launchApprovedTitle: string;
  launchApprovedFallback: string;
  launchRejectedTitle: string;
  launchRejectedFallback: string;
  startedTitle: string;
  startedSummary: PluralTemplates;
  agentAddedTitle: string;
  agentAddedFallback: string;
  agentUpdatedTitle: string;
  agentUpdatedFallback: string;
  agentUpdatedStatuses: Record<SwarmAgentState['status'], string>;
  agentUpdatedStatusFallback: string;
  agentCompletedTitle: string;
  agentCompletedFallback: string;
  agentFailedTitle: string;
  agentFailedFallback: string;
  planReviewTitle: string;
  planReviewFallback: string;
  planApprovedTitle: string;
  planApprovedFallback: string;
  planRejectedTitle: string;
  planRejectedFallback: string;
  agentMessageTitle: string;
  userMessageTitle: string;
  completedTitle: string;
  completedFallback: string;
  cancelledTitle: string;
  cancelledSummary: string;
  contextTitles: Record<SwarmContextUpdateKind, string>;
  discussionTitle: string;
  expandDiscussion: string;
  collapseDiscussion: string;
  relativeTime: {
    justNow: string;
    secondsAgo: PluralTemplates;
    minutesAgo: PluralTemplates;
    hoursAgo: PluralTemplates;
    daysAgo: PluralTemplates;
  };
  traceHistory: SwarmTraceHistoryCopy;
}

export const swarmTimelineCopy: Record<Language, SwarmTimelineCopy> = {
  zh: {
    defaultActor: 'Agent',
    launchRequestedTitle: '等待启动确认',
    launchRequestedFallback: '待确认并行编排',
    launchApprovedTitle: '启动已确认',
    launchApprovedFallback: '准备开始执行',
    launchRejectedTitle: '启动已取消',
    launchRejectedFallback: '并行编排被取消',
    startedTitle: '编排开始',
    startedSummary: {
      one: '启动 {count} 个并行 agent',
      other: '启动 {count} 个并行 agent',
    },
    agentAddedTitle: '{name} 已加入',
    agentAddedFallback: '等待分配任务',
    agentUpdatedTitle: '{name} {status}',
    agentUpdatedFallback: '状态已刷新',
    agentUpdatedStatuses: {
      pending: 'pending',
      ready: 'ready',
      running: 'running',
      completed: 'completed',
      failed: 'failed',
      cancelled: 'cancelled',
    },
    agentUpdatedStatusFallback: 'updated',
    agentCompletedTitle: '{name} 已完成',
    agentCompletedFallback: '任务交付完成',
    agentFailedTitle: '{name} 失败',
    agentFailedFallback: '执行异常',
    planReviewTitle: '{name} 请求审批',
    planReviewFallback: '等待用户确认计划',
    planApprovedTitle: '{name} 审批通过',
    planApprovedFallback: '继续执行',
    planRejectedTitle: '{name} 审批驳回',
    planRejectedFallback: '等待调整方案',
    agentMessageTitle: 'Agent 协作消息',
    userMessageTitle: '用户介入',
    completedTitle: '编排完成',
    completedFallback: '并行任务已汇总',
    cancelledTitle: '编排已取消',
    cancelledSummary: '任务被中止',
    contextTitles: {
      finding: '{who} 发现',
      decision: '{who} 决策',
      status: '{who} 进展',
      result: '{who} 交付',
    },
    discussionTitle: '讨论流',
    expandDiscussion: '展开完整讨论流',
    collapseDiscussion: '折叠讨论流',
    relativeTime: {
      justNow: '刚刚',
      secondsAgo: { one: '{count} 秒前', other: '{count} 秒前' },
      minutesAgo: { one: '{count} 分钟前', other: '{count} 分钟前' },
      hoursAgo: { one: '{count} 小时前', other: '{count} 小时前' },
      daysAgo: { one: '{count} 天前', other: '{count} 天前' },
    },
    traceHistory: {
      statusLabels: {
        running: '运行中',
        completed: '已完成',
        failed: '失败',
        cancelled: '已取消',
      },
      title: '历史 Swarm 运行',
      refresh: '刷新',
      loadFailed: '加载失败: ',
      empty: '暂无历史 swarm 运行',
      duration: '耗时',
      backToList: '返回列表',
      loading: '加载中…',
      notFound: '未找到该 run',
      started: '开始',
      running: '运行中',
      aggregationSummary: '聚合摘要',
      changedFiles: {
        one: '变更文件 {count}',
        other: '变更文件 {count}',
      },
      errorLabel: '错误',
    },
  },
  en: {
    defaultActor: 'Assistant',
    launchRequestedTitle: 'Waiting for launch approval',
    launchRequestedFallback: 'Waiting to approve parallel run',
    launchApprovedTitle: 'Launch approved',
    launchApprovedFallback: 'Getting ready to start',
    launchRejectedTitle: 'Launch cancelled',
    launchRejectedFallback: 'Parallel run cancelled',
    startedTitle: 'Parallel run started',
    startedSummary: {
      one: 'Started {count} parallel assistant',
      other: 'Started {count} parallel assistants',
    },
    agentAddedTitle: '{name} joined',
    agentAddedFallback: 'Waiting for a task',
    agentUpdatedTitle: '{name} {status}',
    agentUpdatedFallback: 'Status updated',
    agentUpdatedStatuses: {
      pending: 'is waiting',
      ready: 'is ready',
      running: 'is working',
      completed: 'finished',
      failed: 'failed',
      cancelled: 'was cancelled',
    },
    agentUpdatedStatusFallback: 'updated',
    agentCompletedTitle: '{name} finished',
    agentCompletedFallback: 'Task completed',
    agentFailedTitle: '{name} failed',
    agentFailedFallback: 'Execution failed',
    planReviewTitle: '{name} requested approval',
    planReviewFallback: 'Waiting for plan approval',
    planApprovedTitle: '{name} plan approved',
    planApprovedFallback: 'Continuing',
    planRejectedTitle: '{name} plan rejected',
    planRejectedFallback: 'Waiting for plan changes',
    agentMessageTitle: 'Assistant message',
    userMessageTitle: 'User note',
    completedTitle: 'Parallel run completed',
    completedFallback: 'Results combined',
    cancelledTitle: 'Parallel run cancelled',
    cancelledSummary: 'Task stopped',
    contextTitles: {
      finding: '{who} finding',
      decision: '{who} decision',
      status: '{who} update',
      result: '{who} delivered',
    },
    discussionTitle: 'Discussion',
    expandDiscussion: 'Expand full discussion',
    collapseDiscussion: 'Collapse discussion',
    relativeTime: {
      justNow: 'Just now',
      secondsAgo: { one: '{count} second ago', other: '{count} seconds ago' },
      minutesAgo: { one: '{count} minute ago', other: '{count} minutes ago' },
      hoursAgo: { one: '{count} hour ago', other: '{count} hours ago' },
      daysAgo: { one: '{count} day ago', other: '{count} days ago' },
    },
    traceHistory: {
      statusLabels: {
        running: 'Running',
        completed: 'Completed',
        failed: 'Failed',
        cancelled: 'Cancelled',
      },
      title: 'Swarm run history',
      refresh: 'Refresh',
      loadFailed: 'Failed to load: ',
      empty: 'No past swarm runs',
      duration: 'Duration',
      backToList: 'Back to list',
      loading: 'Loading…',
      notFound: 'Run not found',
      started: 'Started',
      running: 'Running',
      aggregationSummary: 'Summary',
      changedFiles: {
        one: '{count} changed file',
        other: '{count} changed files',
      },
      errorLabel: 'Error',
    },
  },
};
