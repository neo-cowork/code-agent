// 工作卡「接着做」续接标记与发送校验词条。独立词条避免 chatInput.ts 撞 max-lines 棘轮。

export const neoContinuationZh = {
  neoContinuation: {
    continuePrefix: '续接 · ',
    removeAria: '移除续接',
    waitForReply: '等当前回复结束后，再发送这条续接消息。',
    attachmentsUnsupported: '续接消息暂时无法发送附件。请移除附件，或退出续接后再发送。',
    referencesUnsupported: '续接消息暂时无法附带引用。请移除引用，或退出续接后再发送。',
    selectionsUnsupported: '续接消息暂时无法指定技能、连接器、扩展服务或专家。请取消这些选择，或退出续接后再发送。',
  },
};

export const neoContinuationEn: typeof neoContinuationZh = {
  neoContinuation: {
    continuePrefix: 'Continuing · ',
    removeAria: 'Remove continuation',
    waitForReply: 'Wait for the current reply to finish before sending this follow-up.',
    attachmentsUnsupported: 'Work card follow-ups cannot send attachments yet. Remove the attachments or exit the follow-up and send again.',
    referencesUnsupported: 'Work card follow-ups cannot include references yet. Remove the references or exit the follow-up and send again.',
    selectionsUnsupported: 'Work card follow-ups cannot use selected skills, connectors, MCP servers or experts yet. Clear the selections or exit the follow-up and send again.',
  },
};
