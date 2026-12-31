import { desktopVerification } from '../../shared/i18n/desktopVerification';
import { outcomeWordsEn, outcomeWordsZh } from './outcomeWords';
import { steerInterruptionTailEn, steerInterruptionTailZh } from './steerInterruptionTail';

export const sessionTaskPresentationZh = {
  ...steerInterruptionTailZh,
  sessionTaskPresentation: {
    unverified: desktopVerification.zh.label,
    awaitingApproval: '等待用户确认',
    partial: '已完成一部分',
    commandTimedOut: outcomeWordsZh.outcomeWords['failed-command-timeout'].badge.reason,
    helperFinishing: '助手在收尾',
    helperFinished: '助手已结束',
    replaced: '已停止「{name}」。',
    stopping: '已请求停止「{name}」。',
    accepted: '已在后台开始：{name}，完成后会告诉你。',
    queued: '已排队：{name}，轮到它时会自动开始。',
    reused: '继续跟踪后台任务：{name}　{status}',
    statusLine: '{name}　{status}{detail}',
    detail: '：{detail}',
    checkedTimes: { one: '已查看 {count} 次', other: '已查看 {count} 次' },
    status: {
      queued: '等待开始',
      running: '进行中',
      cancelling: '正在中断',
      completed: outcomeWordsZh.outcomeWords.completed.timeline.label,
      failed: outcomeWordsZh.outcomeWords['failed-unknown'].badge.label,
      cancelled: outcomeWordsZh.outcomeWords['interrupted-unknown'].badge.label,
    },
  },
};

export const sessionTaskPresentationEn: typeof sessionTaskPresentationZh = {
  ...steerInterruptionTailEn,
  sessionTaskPresentation: {
    unverified: desktopVerification.en.label,
    awaitingApproval: 'Waiting for approval',
    partial: 'Partly completed',
    commandTimedOut: outcomeWordsEn.outcomeWords['failed-command-timeout'].badge.reason,
    helperFinishing: 'Helper wrapping up',
    helperFinished: 'Helper finished',
    replaced: 'Stopped “{name}”. ',
    stopping: 'Requested stopping “{name}”. ',
    accepted: "Started in the background: {name}. I'll tell you when it's done.",
    queued: 'Queued: {name}. It will start automatically when its turn comes.',
    reused: 'Continuing to track: {name} — {status}',
    statusLine: '{name} — {status}{detail}',
    detail: ': {detail}',
    checkedTimes: { one: 'checked {count} time', other: 'checked {count} times' },
    status: {
      queued: 'Waiting to start',
      running: 'Running',
      cancelling: 'Stopping',
      completed: outcomeWordsEn.outcomeWords.completed.timeline.label,
      failed: outcomeWordsEn.outcomeWords['failed-unknown'].badge.label,
      cancelled: outcomeWordsEn.outcomeWords['interrupted-unknown'].badge.label,
    },
  },
};
