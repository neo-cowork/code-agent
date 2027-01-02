/**
 * Exits on a failed or cancelled delegation receipt in the chat: look at the member, or send a
 * ready-made retry sentence as an ordinary user message with one click.
 */
export const delegationFailedActionsZh = {
  delegationFailedActions: {
    viewDetails: '查看详情',
    retry: '重试',
    tryAnotherWay: '换个方式',
    deleteRetryDraft: '请在后台再试一次，删除这些还在的文件：{files}。',
    deleteAnotherWayDraft: '上次删除受阻，这些文件还在：{files}。请试试别的办法。',
    remainingFiles: '上次没删掉的那些（只处理它们，别动其他文件，分不清是哪些就先问我）',
    retryDraft: '请重新做一下刚才失败的任务：{task}',
    cancelledRetryDraft: '请重新做一下我刚才取消的任务：{task}',
    retryBusy: '请等当前任务完成后再重试',
  },
};

export const delegationFailedActionsEn = {
  delegationFailedActions: {
    viewDetails: 'View details',
    retry: 'Retry',
    tryAnotherWay: 'Try another way',
    deleteRetryDraft: 'Please try again in the background and delete these remaining files: {files}.',
    deleteAnotherWayDraft: 'The last deletion was blocked and these files are still there: {files}. Please try another way.',
    remainingFiles: 'only the ones the last attempt could not delete (leave every other file alone, and ask me first if you cannot tell which they are)',
    retryDraft: 'Please redo the task that just failed: {task}',
    cancelledRetryDraft: 'Please redo the task I just cancelled: {task}',
    retryBusy: 'Wait for the current task to finish',
  },
};
