// ============================================================================
// UserQuestionCard 专属词条（ask_user_question 工具的打断式选项卡 + 消息流 Q&A 记录）
// —— 独立文件避免 zh.ts/en.ts 撞 max-lines(1000) 门。
// ============================================================================

import { backgroundQuestionCopy } from '@shared/i18n/backgroundQuestion';

export const userQuestionZh = {
  userQuestion: {
    title: '提问',
    collapse: '收起问题',
    requestedBy: (name: string) => `${name}想问你`,
    delegateChoice: '让助手决定',
    cancelTask: '取消任务',
    helperStopped: backgroundQuestionCopy.zh.stopped,
    noThanks: backgroundQuestionCopy.zh.noThanks,
    responseFailed: '回答未能送达，请再试一次。',
    stepOf: (current: number, total: number) => `第 ${current}/${total} 步`,
    back: '上一步',
    next: '下一步',
    submit: '提交回答',
    skip: '跳过',
    multiSelectHint: '可多选',
    other: '其他',
    otherPlaceholder: '输入你的答案…',
    recommended: '推荐',
    skippedPlaceholder: '你跳过了提问，可以直接说要求',
    declineReasonLabel: '跳过原因（可选）',
    declineReasonPlaceholder: '如需说明为何暂不回答，可在此填写',
    declinedRecord: '已跳过',
    composerHint: '上面的提问还在等你：点选一个选项，或在「其他」里写下答案。',
    composerAnswerPlaceholder: '直接输入你的回答，Enter 提交给上面的提问',
    answeredSummary: (count: number) => `${count} 个问题已回答`,
    expandRecord: '展开查看',
    collapseRecord: '收起',
    keyboardHint: (maxDigit: number) => (
      maxDigit <= 1
        ? '按 1 选择 · ↑↓ 移动 · Enter 确认 · Esc 收起'
        : `按 1-${maxDigit} 选择 · ↑↓ 移动 · Enter 确认 · Esc 收起`
    ),
  },
};

export const userQuestionEn: typeof userQuestionZh = {
  userQuestion: {
    title: 'Question',
    collapse: 'Collapse question',
    requestedBy: (name: string) => `${name} is asking`,
    delegateChoice: 'Let the helper decide',
    cancelTask: 'Cancel task',
    helperStopped: backgroundQuestionCopy.en.stopped,
    noThanks: backgroundQuestionCopy.en.noThanks,
    responseFailed: 'Your response could not be sent. Please try again.',
    stepOf: (current: number, total: number) => `Step ${current} of ${total}`,
    back: 'Back',
    next: 'Next',
    submit: 'Submit answer',
    skip: 'Skip',
    multiSelectHint: 'Multiple answers allowed',
    other: 'Other',
    otherPlaceholder: 'Type your answer…',
    recommended: 'Recommended',
    skippedPlaceholder: 'You skipped the question. You can state what you need directly.',
    declineReasonLabel: 'Reason for skipping (optional)',
    declineReasonPlaceholder: 'Let the agent know why you’re not answering right now',
    declinedRecord: 'Skipped',
    composerHint: 'The question above is still waiting: pick an option, or write your answer under “Other”.',
    composerAnswerPlaceholder: 'Type your answer and press Enter to reply to the question above',
    answeredSummary: (count: number) => `${count} questions answered`,
    expandRecord: 'Expand to view',
    collapseRecord: 'Collapse',
    keyboardHint: (maxDigit: number) => (
      maxDigit <= 1
        ? 'Press 1 to choose · ↑↓ move · Enter confirm · Esc collapse'
        : `Press 1-${maxDigit} to choose · ↑↓ move · Enter confirm · Esc collapse`
    ),
  },
};
