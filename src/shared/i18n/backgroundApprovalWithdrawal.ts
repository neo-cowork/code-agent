const withdrawalText = {
  zh: '收到新消息，已取消等待确认的后台任务',
  en: 'A new message cancelled the background task awaiting approval',
} as const;

export function getBackgroundApprovalWithdrawalText(locale: keyof typeof withdrawalText): string {
  return withdrawalText[locale];
}
