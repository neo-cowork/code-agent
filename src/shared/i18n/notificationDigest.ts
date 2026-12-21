export type NotificationDigestLocale = 'zh' | 'en';

export interface NotificationDigestText {
  title: (count: number) => string;
  multiplicity: (count: number) => string;
  body: (titles: readonly string[], count: number, omitted?: number) => string;
}

const messages: Record<NotificationDigestLocale, NotificationDigestText> = {
  zh: {
    title: (count) => `另有 ${count} 条通知`,
    multiplicity: (count) => ` ×${count}`,
    body: (titles, count, omitted) => `${omitted ? `列出 ${count} 条通知（另有 ${omitted} 条未列出）` : `共 ${count} 条通知`}：\n${titles.join('\n')}`,
  },
  en: {
    title: (count) => `${count} more notifications`,
    multiplicity: (count) => ` ×${count}`,
    body: (titles, count, omitted) => `${count} notifications${omitted ? ` (${omitted} more not shown)` : ''}:\n${titles.join('\n')}`,
  },
};

export function getNotificationDigestText(locale: NotificationDigestLocale): NotificationDigestText {
  return messages[locale];
}
