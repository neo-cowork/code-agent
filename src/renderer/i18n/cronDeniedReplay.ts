// ============================================================================
// 无人值守审批超时降级拒绝后的「批准并重跑这一步」文案。
// 单独成文件：cronCenter.ts 已在行数上限。
// ============================================================================

interface CronDeniedReplayCopy {
  bannerSingle: string;
  bannerMultiple: string;
  stepSentence: string;
  actionButton: string;
  stateRunning: string;
  stateDone: string;
  stateFailed: string;
  unavailable: string;
  replaySectionTitle: string;
  replayEmptyOutput: string;
  replayFailedGeneric: string;
}

export const cronDeniedReplayZh: { cronDeniedReplay: CronDeniedReplayCopy } = {
  cronDeniedReplay: {
    bannerSingle: '有 1 项批准未通过，批准后可单独重跑这一步',
    bannerMultiple: '有 {count} 项批准未通过，批准后可分别单独重跑',
    stepSentence: '未获批准的步骤：{step}',
    actionButton: '批准并重跑这一步',
    stateRunning: '正在重跑…',
    stateDone: '重跑完成',
    stateFailed: '重跑未成功',
    unavailable: '这一步已无法单独重跑，你可以重新运行整个任务',
    replaySectionTitle: '补充重跑结果',
    replayEmptyOutput: '已完成，未返回文本内容',
    replayFailedGeneric: '执行未成功，你可以重新运行整个任务',
  },
};

export const cronDeniedReplayEn: { cronDeniedReplay: CronDeniedReplayCopy } = {
  cronDeniedReplay: {
    bannerSingle: 'One approval was not given; approve to re-run',
    bannerMultiple: '{count} approvals were not given; approve to re-run',
    stepSentence: 'Step not approved: {step}',
    actionButton: 'Approve and re-run this step',
    stateRunning: 'Re-running…',
    stateDone: 'Re-run done',
    stateFailed: 'Re-run failed',
    unavailable: 'This step can no longer be re-run; you can run the whole task again',
    replaySectionTitle: 'Re-run results',
    replayEmptyOutput: 'Completed with no text output',
    replayFailedGeneric: 'The step did not succeed; you can run the whole task again',
  },
};
