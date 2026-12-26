import { localizeBuiltinRole } from '../localizeBuiltinRole';

/** Body used when a realtime role wake produced output without a summary line. */
export function roleWakeFallbackBody(locale: 'zh' | 'en', roleId: string): string {
  return locale === 'en'
    ? `${localizeBuiltinRole(roleId, { name: roleId }, 'en').name} produced new output`
    : `角色 ${roleId} 醒来产出了新内容`;
}

export const ROLE_REPORT_COPY = {
  en: {
    view: 'View original report',
    unavailable: 'This report is no longer available.',
    channel: { telegram: 'Telegram', feishu: 'Feishu' },
  },
  zh: {
    view: '查看原报告',
    unavailable: '这份报告已不可用。',
    channel: { telegram: 'Telegram', feishu: '飞书' },
  },
};
