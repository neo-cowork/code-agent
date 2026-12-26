import type { LongTaskUiStatus } from '../contract/productClosure';

export const longTaskStatusLabels = {
  zh: {
    queued: '等待启动',
    running: '执行中',
    waiting_approval: '等待确认',
    paused: '已暂停',
    completed: '已完成',
    failed: '执行失败',
    cancelled: '已取消',
    blocked: '阻塞中',
  },
  en: {
    queued: 'Waiting to start',
    running: 'Running',
    waiting_approval: 'Waiting for confirmation',
    paused: 'Paused',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
    blocked: 'Blocked',
  },
} satisfies Record<'zh' | 'en', Record<LongTaskUiStatus, string>>;

export const runningWorkflowPhase = {
  zh: (status: string, phase: string) => `${status}：${phase}`,
  en: (status: string, phase: string) => `${status}: ${phase}`,
};

export const workflowMemberCountLabels = {
  zh: {
    running: '执行中',
    done: '已完成',
    error: '执行失败',
  },
  en: {
    running: 'running',
    done: 'done',
    error: 'failed',
  },
} as const;
