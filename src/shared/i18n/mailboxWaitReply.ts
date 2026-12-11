export const mailboxWaitReplyCopy = {
  en: {
    approval: 'Send this email and bring the reply back to this task.',
    waiting: 'Waiting for a reply',
    received: 'Reply received',
    cancelled: 'Stopped waiting for a reply',
    replyFrom: 'Reply from',
    noText: 'This email has no readable text.',
    unavailable: 'A connected mailbox is required to send this email and wait for a reply. Nothing was sent.',
    unknownSend: 'The mail server did not confirm delivery. Check whether the email was sent before trying again.',
    waitFailed: 'The email was sent, but Neo could not start waiting for a reply. Do not send it again.',
  },
  zh: {
    approval: '发送这封邮件，并把对方的回复带回当前任务。',
    waiting: '正在等待回复',
    received: '已收到回复',
    cancelled: '已停止等待回复',
    replyFrom: '回复来自',
    noText: '这封邮件没有可读的正文。',
    unavailable: '需要连接邮箱才能发送邮件并等待回复。这封邮件尚未发送。',
    unknownSend: '邮件服务器没有确认是否发送成功。请先确认邮件是否已发出，再决定是否重试。',
    waitFailed: '邮件已发送，但 Neo 未能开始等待回复。请勿重复发送。',
  },
} as const;
