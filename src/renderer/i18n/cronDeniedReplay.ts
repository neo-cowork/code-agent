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
  stateRunning: string;
  stateDone: string;
  stateFailed: string;
  unavailable: string;
  replaySectionTitle: string;
  replayEmptyOutput: string;
  replayFailedGeneric: string;
  resultListingOne: string;
  resultListingOther: string;
  resultListingEmpty: string;
  resultListingMore: string;
  resultDoneSummary: string;
  technicalDetails: string;
}

export const cronDeniedReplayZh: { cronDeniedReplay: CronDeniedReplayCopy } = {
  cronDeniedReplay: {
    bannerSingle: '有 1 条审批没批，批准后可补跑',
    bannerMultiple: '有 {count} 条审批没批，批准后可分别补跑',
    stepSentence: '需要你批准的一步：{step}',
    stepList: '查看文件夹「{name}」里的文件',
    stepListHere: '查看当前文件夹里的文件',
    stepRead: '读取文件「{name}」',
    stepSearch: '在「{name}」里查找内容',
    stepToolTarget: '{tool}「{name}」',
    stepCompound: '运行一组连在一起的命令，批准前可展开核对',
    checkBeforeApprove: '批准前核对要补跑的内容',
    actionButton: '批准后补跑这一步',
    stateRunning: '正在补跑…',
    stateDone: '补跑完成',
    stateFailed: '补跑没成功',
    unavailable: '这一步已无法单独补跑，你可以重新运行整个任务',
    replaySectionTitle: '补跑结果',
    replayEmptyOutput: '已完成，没有返回文字内容',
    replayFailedGeneric: '这一步没有成功，你可以重新运行整个任务',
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
    bannerSingle: 'One approval was not given; approve to re-run',
    bannerMultiple: '{count} approvals were not given; approve to re-run each',
    stepSentence: 'Step that needs your approval: {step}',
    stepList: 'List the files in folder “{name}”',
    stepListHere: 'List the files in the current folder',
    stepRead: 'Read file “{name}”',
    stepSearch: 'Search in “{name}”',
    stepToolTarget: '{tool} “{name}”',
    stepCompound: 'Run several chained commands; expand to check before approving',
    checkBeforeApprove: 'Check what will re-run before approving',
    actionButton: 'Approve and re-run this step',
    stateRunning: 'Re-running…',
    stateDone: 'Re-run done',
    stateFailed: 'Re-run failed',
    unavailable: 'This step can no longer be re-run; you can run the whole task again',
    replaySectionTitle: 'Re-run results',
    replayEmptyOutput: 'Completed with no text output',
    replayFailedGeneric: 'The step did not succeed; you can run the whole task again',
    resultListingOne: 'The folder has 1 item:',
    resultListingOther: 'The folder has {count} items:',
    resultListingEmpty: 'This folder is empty',
    resultListingMore: '{count} more not listed',
    resultDoneSummary: 'Done; the full result is in the technical details',
    technicalDetails: 'Technical details',
  },
};
