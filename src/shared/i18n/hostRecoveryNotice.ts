import type { SessionTaskStatus } from '../contract/planning';
import { sessionTaskStatusLabel } from './sessionTaskStatus';

export const hostRecoveryNotice = {
  zh: {
    artifactStreamRetry: '生成文件时模型流中断，正在切换到更稳的非流式方式重试。',
    unresolvedHeader: (count: number) => `⚠️ ${count} 个显式任务未完成`,
    reasonSeparator: '：',
    waitLabel: {
      needs_decision: '等你拍板',
      user_action: '等你操作',
      blocked: '卡住',
      in_progress: '进行中',
      pending: '待开始',
      completed: '已完成',
      failed: sessionTaskStatusLabel('failed'),
      cancelled: '已取消',
    } satisfies Record<SessionTaskStatus, string>,
  },
  en: {
    artifactStreamRetry: 'The connection dropped while the file was being generated. Retrying a more reliable way.',
    unresolvedHeader: (count: number) => count === 1 ? "⚠️ 1 task isn't finished" : `⚠️ ${count} tasks aren't finished`,
    reasonSeparator: ': ',
    waitLabel: {
      needs_decision: 'waiting for your decision',
      user_action: 'waiting for you to take action',
      blocked: 'blocked',
      in_progress: 'in progress',
      pending: 'waiting to start',
      completed: 'finished',
      failed: sessionTaskStatusLabel('failed', 'en'),
      cancelled: 'cancelled',
    } satisfies Record<SessionTaskStatus, string>,
  },
};
