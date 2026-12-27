import { WAITING_ON_USER_LABELS } from '@shared/i18n/waitingOnUserLabels';
import { outcomeWordsEn, outcomeWordsZh } from './outcomeWords';

export const delegationReceiptZh = {
  waitingForStart: '等待开始',
  failureDetail: '{status}：{reason}',
  declinedDetail: '你选择了暂不创建，这项任务未加入排队。',
  headlines: { declined: '未创建后台任务：{name}', working: '{name} · 正在处理', waitingApproval: `{name} · ${WAITING_ON_USER_LABELS.zh.approval}`, queued: '{name} · 已排队（第 {n} 位），轮到会自动开始', awaitingStart: '{name} · 已送达，等待开始', completed: '{name} · 已完成', failed: '{name} · 没有完成', unconfirmed: '{name} · 未确认', cancelled: '{name} · 已取消' },
  queuedWithAhead: {
    one: '{name} · 已排队（第 {n} 位，前面还有 {count} 条），轮到会自动开始',
    other: '{name} · 已排队（第 {n} 位，前面还有 {count} 条），轮到会自动开始',
  },
  working: '代理工作中',
  completed: outcomeWordsZh.outcomeWords.completed.timeline.label,
  failed: outcomeWordsZh.outcomeWords['failed-unknown'].timeline.label,
  cancelled: outcomeWordsZh.outcomeWords['cancelled-by-user'].detail.label,
  dispatched: '已派出',
  steps: { one: '做了 {count} 步', other: '做了 {count} 步' },
  stepsNotDone: { one: '做了 {count} 步', other: '做了 {count} 步' },
  output: '产出',
  mergeBranch: '改动在分支 {branch}，合并后才会生效',
  viewTargetSession: '查看目标会话',
  leftoverShells: {
    stillRunning: '仍在运行：{title}',
    stopped: '已停止',
    stop: '停止',
    stopping: '正在停止…',
    stopFailed: '未能停止，请稍后重试。',
    runningSeconds: '已运行 {count} 秒',
    runningMinutes: '已运行 {count} 分钟',
    runningHours: '已运行 {count} 小时',
  },
};

export const delegationReceiptEn = {
  waitingForStart: 'Waiting to start',
  failureDetail: '{status}: {reason}',
  declinedDetail: 'You chose Not now. This task was not queued.',
  headlines: { declined: 'Background task not created: {name}', working: '{name} · is working', waitingApproval: `{name} · ${WAITING_ON_USER_LABELS.en.approval}`, queued: '{name} · queued (position {n}), starts automatically when its turn comes', awaitingStart: '{name} · delivered, waiting for it to start', completed: '{name} · finished', failed: "{name} · didn't finish", unconfirmed: '{name} · unconfirmed', cancelled: '{name} · was cancelled' },
  queuedWithAhead: {
    one: '{name} · queued (position {n}, {count} task ahead), starts automatically when its turn comes',
    other: '{name} · queued (position {n}, {count} tasks ahead), starts automatically when its turn comes',
  },
  working: 'Agent working',
  completed: 'Completed',
  failed: 'Not completed',
  cancelled: outcomeWordsEn.outcomeWords['cancelled-by-user'].detail.label,
  dispatched: 'Dispatched',
  steps: { one: 'Completed {count} step', other: 'Completed {count} steps' },
  stepsNotDone: { one: 'Ran {count} step', other: 'Ran {count} steps' },
  output: 'Output',
  mergeBranch: 'Changes are on branch {branch}; merge it to apply them',
  viewTargetSession: 'View target chat',
  leftoverShells: {
    stillRunning: 'Still running: {title}',
    stopped: 'Stopped',
    stop: 'Stop',
    stopping: 'Stopping…',
    stopFailed: 'Could not stop this command. Please try again.',
    runningSeconds: 'running {count} sec',
    runningMinutes: 'running {count} min',
    runningHours: 'running {count} hr',
  },
};
