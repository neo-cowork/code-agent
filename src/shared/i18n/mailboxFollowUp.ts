export const mailboxFollowUpReceiptCopy = {
  en: {
    thread: 'Email follow-ups',
    tracking: 'Noted. I’ll remind you if there’s no reply by then.',
    noDate: 'Noted. I couldn’t find a clear date. Set one to keep track of the deadline.',
    reply: 'A reply arrived in the email thread. I’ve stopped tracking it.',
  },
  zh: {
    thread: '邮件跟进',
    tracking: '记下了。如果到时还没有回复，我会提醒你。',
    noDate: '记下了。邮件里没有找到明确的日期，请设置跟进日期。',
    reply: '收到这封邮件的回复了，已停止跟进。',
  },
} as const;

export const mailboxFollowUpDueTitle = {
  zh: '邮件跟进到期',
  en: 'Email follow-up due',
} as const;

export function formatMailboxFollowUpDue(
  language: keyof typeof mailboxFollowUpDueTitle,
  { counterparty, promise, dueDate }: { counterparty: string | null; promise: string | null; dueDate: string },
): string {
  if (language === 'zh') {
    return counterparty && promise
      ? `${counterparty}答应的「${promise}」${dueDate}到期，还没有回音。`
      : `${counterparty ?? '对方'}还没有回复，${promise ? `「${promise}」的` : ''}跟进日期是${dueDate}。`;
  }
  return counterparty && promise
    ? `${counterparty}'s promised ${promise} was due ${dueDate} and there's no reply yet.`
    : `There's no reply yet${counterparty ? ` from ${counterparty}` : ''}. The follow-up${promise ? ` about ${promise}` : ''} was due ${dueDate}.`;
}
