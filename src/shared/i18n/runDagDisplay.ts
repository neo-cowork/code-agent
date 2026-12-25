export type RunDagWakeKind = 'completed' | 'stalled' | 'updated';

export const runDagWakeCopy: Record<'zh' | 'en', Record<RunDagWakeKind, { one: string; other: string }>> = {
  zh: {
    completed: { one: '后台任务已完成', other: '后台任务已完成' },
    stalled: { one: '后台任务暂无进展', other: '后台任务暂无进展' },
    updated: { one: '后台任务已更新', other: '后台任务已更新' },
  },
  en: {
    completed: { one: 'Background task completed', other: 'Background tasks completed' },
    stalled: { one: 'Background task stalled', other: 'Background tasks stalled' },
    updated: { one: 'Background task updated', other: 'Background tasks updated' },
  },
};
