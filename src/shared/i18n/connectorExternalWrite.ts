export const nativeConnectorNames: Record<'zh' | 'en', Record<string, string>> = {
  zh: { mail: '邮件', calendar: '日历', reminders: '提醒事项' },
  en: { mail: 'Mail', calendar: 'Calendar', reminders: 'Reminders' },
};

export const externalWriteReason = {
  zh: (name: string, action: string) => `要在外部系统里写入（${name}：${action}），需要你确认`,
  en: (name: string, action: string) => `Writing to an external system (${name}: ${action}) requires your confirmation`,
};
