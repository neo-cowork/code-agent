// ============================================================================
// 飞书审批镜像卡片文案（host 侧 approvalFeishuRelay 用，按 getHostUiLocale() 取语言）
//
// 动作名 {label} 一律由 toolUserLabel 给出——与网页审批卡同一份用户语义名（写入文件 / Write file），
// 卡片上不再出现 Write、mail_send 之类的内部工具名（N-FIX-PARKED-APPROVAL-CHANNEL-WRITE-VOIDED-ON-RESTART-FU1 r2）。
// ============================================================================
import { PARKED_APPROVAL_ENTRY_PATH } from '../parkedApprovalLocation';

interface FeishuApprovalCardCopy {
  heading: string;
  taskLine: string;
  expertLine: string;
  action: string;
  target: string;
  accessReadOnly: string;
  accessReadWrite: string;
  accessReason: string;
  replyTo: string;
  mailTo: string;
  mailCc: string;
  mailBcc: string;
  recipientsNotShown: string;
  viewCommand: string;
  commandTooLong: string;
  external: string;
  entry: string;
  entryNoButtons: string;
  approve: string;
  reject: string;
  approved: string;
  rejected: string;
  doneByUser: string;
  timeout: string;
  waitUnattended: string;
  waitDay: string;
  draftSaved: string;
  stopped: string;
  restarted: string;
  unauthorized: string;
  toastApproved: string;
  toastRejected: string;
  toastProcessing: string;
  toastRetry: string;
  toastAlreadyHandled: string;
  approveAndContinue: string;
  noThanks: string;
  continuationWaiting: string;
  continuationRunning: string;
  continuationFinished: string;
  continuationStopped: string;
  continuationDeclined: string;
  continuationCheckInApp: string;
  toastWaiting: string;
  toastContinuing: string;
  toastDeclined: string;
  toastCheckInApp: string;
  stopReasonRunEnded: string;
  stopReasonFolderGone: string;
  stopReasonExpertGone: string;
  stopReasonBudgetExhausted: string;
  stopReasonInterrupted: string;
  stopReasonSendFailed: string;
  stopReasonUnavailable: string;
  stopReasonStopped: string;
  stopReasonFailed: string;
}

export const FEISHU_APPROVAL_CARD_TEXT: Record<'zh' | 'en', FeishuApprovalCardCopy> = {
  zh: {
    heading: '**有操作等你确认**',
    taskLine: '任务：{name}',
    expertLine: '专家：{name}',
    action: '无人值守任务想执行「{label}」。',
    target: '目标：{target}',
    accessReadOnly: '权限：查看这个文件夹里的文件，批准后在这个项目里一直有效。',
    accessReadWrite: '权限：查看和修改这个文件夹里的文件，批准后在这个项目里一直有效。',
    accessReason: '理由：{reason}',
    replyTo: '回复到：{destination}',
    mailTo: '收件人：{list}',
    mailCc: '抄送：{list}',
    mailBcc: '密送：{list}',
    recipientsNotShown: '收件人在这里无法完整显示，请先在电脑上核对。',
    viewCommand: '查看命令',
    commandTooLong: `命令太长，这里放不下。完整命令请到 Neo 的${PARKED_APPROVAL_ENTRY_PATH}查看。`,
    external: '⚠️ 离开本机：该操作会发送到外部，发出后收不回。',
    entry: `在${PARKED_APPROVAL_ENTRY_PATH}也能处理；点下方按钮可直接批准或拒绝。`,
    entryNoButtons: `这一步需要在电脑上的 Neo 中完成，请前往${PARKED_APPROVAL_ENTRY_PATH}处理。`,
    approve: '✅ 批准',
    reject: '⛔ 拒绝',
    approved: '✅ 已批准：{label}',
    rejected: '⛔ 已拒绝：{label}',
    doneByUser: '✅ 这一步已由你亲手完成，Neo 没有执行它：{label}',
    timeout: `⏱️ {wait}内没人批，这一步没做：{label}\n可在 Neo 的${PARKED_APPROVAL_ENTRY_PATH}中查看。`,
    waitUnattended: '30 分钟',
    waitDay: '24 小时',
    draftSaved: `📝 邮件未发送，已保存为草稿：{label}\n可在 Neo 的${PARKED_APPROVAL_ENTRY_PATH}中查看。`,
    stopped: '⏹️ 任务已停止，这一步没有执行：{label}',
    restarted: '🔄 Neo 已重启，这次运行已结束，这一步没有执行：{label}',
    unauthorized: '无权批准',
    toastApproved: '已批准',
    toastRejected: '已拒绝',
    toastProcessing: '已收到，正在处理…',
    toastRetry: '暂时无法处理，请再点一次',
    toastAlreadyHandled: '已处理，无需重复操作',
    approveAndContinue: '✅ 批准并接着做',
    noThanks: '不用了',
    continuationWaiting: '⏳ 已收到批准，等这次运行收尾后就接着做：{label}',
    continuationRunning: '🔄 已批准，正在执行并接着完成剩余步骤：{label}',
    continuationFinished: '✅ 已批准并接着做完：{label}',
    continuationStopped: '⚠️ 未能接着做完：{label}\n原因：{reason}',
    continuationDeclined: '已放弃接着做：{label}',
    continuationCheckInApp: `📝 草稿有变动或附件不可用，请到 Neo 的${PARKED_APPROVAL_ENTRY_PATH}中核对后再发送：{label}`,
    toastWaiting: '已收到，等本次运行结束后接着做',
    toastContinuing: '已批准，正在接着做…',
    toastDeclined: '已取消，不再接着做',
    toastCheckInApp: '请到 Neo 中核对草稿后再发送',
    stopReasonRunEnded: '原运行已结束或未成功，无法接着做',
    stopReasonFolderGone: '原任务文件夹已不存在，未执行任何操作',
    stopReasonExpertGone: '原任务的专家已不存在，未执行任何操作',
    stopReasonBudgetExhausted: '本次运行预算已用完，未继续执行',
    stopReasonInterrupted: 'Neo 重启打断了继续执行，未重复执行',
    stopReasonSendFailed: '邮件发送未成功，未继续执行',
    stopReasonUnavailable: '这一步已无法继续执行',
    stopReasonStopped: '剩下的步骤中途停止了，没有做完',
    stopReasonFailed: '继续执行时出错，请在 Neo 中查看详情',
  },
  en: {
    heading: '**An action needs your approval**',
    taskLine: 'Task: {name}',
    expertLine: 'Expert: {name}',
    action: 'An unattended task wants to: {label}.',
    target: 'Target: {target}',
    accessReadOnly: 'Access: view files in this folder. Once approved, it stays in effect for this project.',
    accessReadWrite: 'Access: view and change files in this folder. Once approved, it stays in effect for this project.',
    accessReason: 'Reason: {reason}',
    replyTo: 'Reply to: {destination}',
    mailTo: 'To: {list}',
    mailCc: 'CC: {list}',
    mailBcc: 'BCC: {list}',
    recipientsNotShown: 'The recipients cannot be shown in full here. Check them on your computer first.',
    viewCommand: 'View command',
    commandTooLong: 'The command is too long to show here. See all of it in Agent Neo under Automations → Run history.',
    external: '⚠️ Leaves this computer: the action sends data outside and cannot be taken back once sent.',
    entry: 'You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject.',
    entryNoButtons: 'This step must be completed in Agent Neo on your computer under Automations → Run history.',
    approve: '✅ Approve',
    reject: '⛔ Reject',
    approved: '✅ Approved: {label}',
    rejected: '⛔ Rejected: {label}',
    doneByUser: '✅ You completed this step yourself; Neo did not perform it: {label}',
    timeout: '⏱️ Nobody approved within {wait}; this step was not done: {label}\nYou can check it in Agent Neo under Automations → Run history.',
    waitUnattended: '30 minutes',
    waitDay: '24 hours',
    draftSaved: '📝 Email not sent; draft saved: {label}\nYou can check it in Agent Neo under Automations → Run history.',
    stopped: '⏹️ Run stopped; this step was not done: {label}',
    restarted: '🔄 Neo restarted and the run ended; this step was not done: {label}',
    unauthorized: 'You are not allowed to approve this.',
    toastApproved: 'Approved',
    toastRejected: 'Rejected',
    toastProcessing: 'Received, processing…',
    toastRetry: 'Could not save yet. Please tap again.',
    toastAlreadyHandled: 'Already handled.',
    approveAndContinue: '✅ Approve and continue',
    noThanks: 'No thanks',
    continuationWaiting: '⏳ Approved. Will continue once this run finishes: {label}',
    continuationRunning: '🔄 Approved. Running this step and finishing the remaining steps: {label}',
    continuationFinished: '✅ Approved and finished: {label}',
    continuationStopped: '⚠️ Could not finish continuing: {label}\nReason: {reason}',
    continuationDeclined: 'Declined to continue: {label}',
    continuationCheckInApp: '📝 The draft changed or an attachment is unavailable. Please review it in Agent Neo under Automations → Run history before sending: {label}',
    toastWaiting: 'Received. Will continue once this run finishes.',
    toastContinuing: 'Approved, continuing…',
    toastDeclined: 'Declined, will not continue.',
    toastCheckInApp: 'Please review the draft in Agent Neo before sending.',
    stopReasonRunEnded: 'The original run ended without completing, so it cannot continue.',
    stopReasonFolderGone: 'The original task folder is no longer available; nothing was run.',
    stopReasonExpertGone: 'The expert for this task is no longer available; nothing was run.',
    stopReasonBudgetExhausted: 'The budget for this run has been reached.',
    stopReasonInterrupted: 'Neo restarted while continuing; it was not repeated.',
    stopReasonSendFailed: 'The email could not be sent; continuation did not run.',
    stopReasonUnavailable: 'This step can no longer be continued.',
    stopReasonStopped: 'The remaining steps were stopped partway.',
    stopReasonFailed: 'Continuation encountered an error; check details in Agent Neo.',
  },
};
