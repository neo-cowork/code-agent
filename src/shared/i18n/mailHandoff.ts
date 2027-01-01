export const mailHandoff = {
  zh: {
    summary: '已交给「邮件」应用，尚未确认发出',
    guidance: '请告诉用户：「已交给邮件应用，尚未确认发出。请在应用里查看发件箱和已发送。」不要声称邮件已发出，不要自行查邮箱或重发。',
    missing: '附件不存在或无法读取，邮件未发送。请补齐附件后重新确认：',
    refused: '「邮件」应用报告发送失败。请先查看发件箱和已发送，不要自动重发。',
    unknown: '无法确认「邮件」应用的发送结果。请先查看发件箱和已发送，不要自动重发。',
    next: '请继续完成剩下的步骤。',
  },
  en: {
    summary: 'Handed to the Mail app, not yet confirmed as sent',
    guidance: 'Ask the user to check Outbox and Sent in Mail. Do not claim the email was sent, inspect the mailbox or retry automatically.',
    missing: 'Attachment not found or unreadable. The email was not sent. Restore the files and approve again: ',
    refused: 'The Mail app reported a failure. Check Outbox and Sent first. Do not retry automatically.',
    unknown: 'The Mail app returned no clear result. Check Outbox and Sent first. Do not retry automatically.',
    next: 'Please finish the remaining steps.',
  },
};
