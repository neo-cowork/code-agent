export type RunDagWakeKind =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'killed'
  | 'stalled'
  | 'mixed_failed'
  | 'updated';

export const runDagWakeCopy: Record<'zh' | 'en', Record<RunDagWakeKind, { one: string; other: string }>> = {
  zh: {
    completed: { one: '后台任务已完成', other: '后台任务已完成' },
    failed: { one: '后台任务执行失败', other: '后台任务执行失败' },
    cancelled: { one: '后台任务已取消', other: '后台任务已取消' },
    killed: { one: '后台任务已中止', other: '后台任务已中止' },
    stalled: { one: '后台任务暂无进展', other: '后台任务暂无进展' },
    mixed_failed: { one: '后台任务有更新（含失败）', other: '后台任务有更新（含失败）' },
    updated: { one: '后台任务已更新', other: '后台任务已更新' },
  },
  en: {
    completed: { one: 'Background task completed', other: 'Background tasks completed' },
    failed: { one: 'Background task failed', other: 'Background tasks failed' },
    cancelled: { one: 'Background task cancelled', other: 'Background tasks cancelled' },
    killed: { one: 'Background task stopped', other: 'Background tasks stopped' },
    stalled: { one: 'Background task stalled', other: 'Background tasks stalled' },
    mixed_failed: {
      one: 'Background tasks updated with failures',
      other: 'Background tasks updated with failures',
    },
    updated: { one: 'Background task updated', other: 'Background tasks updated' },
  },
};
