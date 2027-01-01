// ============================================================================
// 无人值守审批超时降级拒绝后的「批准后补跑这一步」文案。
// 单独成文件：cronCenter.ts 已在行数上限。
// ============================================================================

interface CronDeniedReplayCopy {
  bannerSingle: string;
  bannerMultiple: string;
  stepSentence: string;
  stepList: string;
  stepListHere: string;
  stepRead: string;
  stepSearch: string;
  stepToolTarget: string;
  stepCompound: string;
  checkBeforeApprove: string;
  actionButton: string;
  stateWaiting: string;
  stateRunning: string;
  stateDone: string;
  stateFailed: string;
  stateDeclined: string;
  unavailable: string;
  replaySectionTitle: string;
  earlierReport: string;
  replayEmptyOutput: string;
  replayFailedGeneric: string;
  stepDoneRestUnfinished: string;
  resultListingOne: string;
  resultListingOther: string;
  resultListingEmpty: string;
  resultListingMore: string;
  resultDoneSummary: string;
  technicalDetails: string;
}

export const cronDeniedReplayZh: { cronDeniedReplay: CronDeniedReplayCopy } = {
  cronDeniedReplay: {
    bannerSingle: '有 1 条审批没批，批准后可接着做',
    bannerMultiple: '有 {count} 条审批没批，批准后可分别接着做',
    stepSentence: '需要你批准的一步：{step}',
    stepList: '查看文件夹「{name}」里的文件',
    stepListHere: '查看当前文件夹里的文件',
    stepRead: '读取文件「{name}」',
    stepSearch: '在「{name}」里查找内容',
    stepToolTarget: '{tool}「{name}」',
    stepCompound: '运行一组连在一起的命令，批准前可展开核对',
    checkBeforeApprove: '批准前核对要执行的内容',
    actionButton: '批准并接着做',
    stateWaiting: '等本次运行结束后接着做…',
    stateRunning: '正在接着做…',
    stateDone: '已接着做完',
    stateFailed: '未能接着做完',
    stateDeclined: '已放弃接着做',
    unavailable: '这一步已无法继续执行，你可以重新运行整个任务',
    replaySectionTitle: '继续执行结果',
    earlierReport: '批准前的报告',
    replayEmptyOutput: '已完成，没有返回文字内容',
    replayFailedGeneric: '这一步没有成功，你可以重新运行整个任务',
    stepDoneRestUnfinished: '这一步已经执行，剩下的步骤没有做完',
    resultListingOne: '文件夹里有 1 项：',
    resultListingOther: '文件夹里有 {count} 项：',
    resultListingEmpty: '这个文件夹是空的',
    resultListingMore: '另有 {count} 项未列出',
    resultDoneSummary: '已完成，完整结果在技术详情里',
    technicalDetails: '查看技术详情',
  },
};

export const cronDeniedReplayEn: { cronDeniedReplay: CronDeniedReplayCopy } = {
  cronDeniedReplay: {
    bannerSingle: 'One approval was not given; approve to continue',
    bannerMultiple: '{count} approvals were not given; approve to continue each',
    stepSentence: 'Step that needs your approval: {step}',
    stepList: 'List the files in folder “{name}”',
    stepListHere: 'List the files in the current folder',
    stepRead: 'Read file “{name}”',
    stepSearch: 'Search in “{name}”',
    stepToolTarget: '{tool} “{name}”',
    stepCompound: 'Run several chained commands; expand to check before approving',
    checkBeforeApprove: 'Check what will run before approving',
    actionButton: 'Approve and continue',
    stateWaiting: 'Waiting for this run to finish…',
    stateRunning: 'Continuing…',
    stateDone: 'Continued and finished',
    stateFailed: 'Could not finish',
    stateDeclined: 'Declined',
    unavailable: 'This step can no longer be continued; you can run the whole task again',
    replaySectionTitle: 'Continuation results',
    earlierReport: 'Report before approval',
    replayEmptyOutput: 'Completed with no text output',
    replayFailedGeneric: 'The step did not succeed; you can run the whole task again',
    stepDoneRestUnfinished: 'This step was done, but the remaining steps were not finished',
    resultListingOne: 'The folder has 1 item:',
    resultListingOther: 'The folder has {count} items:',
    resultListingEmpty: 'This folder is empty',
    resultListingMore: '{count} more not listed',
    resultDoneSummary: 'Done; the full result is in the technical details',
    technicalDetails: 'Technical details',
  },
};
