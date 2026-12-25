export const backgroundWakeDeferredProgress = {
  zh: {
    completed: '后台任务已完成，等待汇报',
    failed: '后台任务已失败，等待汇报',
  },
  en: {
    completed: 'Background task completed, ready to report',
    failed: 'Background task failed, ready to report',
  },
} as const;

type Outcome = keyof typeof backgroundWakeDeferredProgress.zh;

export const backgroundWakeDeferredNote = {
  zh: (title: string, status: Outcome) => {
    const outcome = status === 'completed' ? '完成' : '失败';
    return `后台任务「${title}」已${outcome}，结果见上方的任务结果；当前步骤结束后，我会继续汇报。`;
  },
  en: (title: string, status: Outcome) =>
    `The background task "${title}" ${status}. See its result above. I'll report back after the current step finishes.`,
};
