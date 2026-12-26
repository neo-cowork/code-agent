import { WAITING_ON_USER_LABELS } from './waitingOnUserLabels';

type Locale = 'zh' | 'en';

const messages = {
  zh: {
    groupedTitle: (count: number) => `${count} 项操作等你确认`,
    multiple: (count: number, actions: readonly string[]) => {
      if (!actions.length) return `${count} 项操作等你确认`;
      const remaining = count - actions.length;
      const list = actions.join('、');
      return WAITING_ON_USER_LABELS.zh.approvalWithLabel.replace('{label}', () => list)
        + (remaining ? `，还有 ${remaining} 项` : '');
    },
    untitledSession: '未命名任务',
  },
  en: {
    groupedTitle: (count: number) => `${count} approvals needed`,
    multiple: (count: number, actions: readonly string[]) => {
      if (!actions.length) return `${count} actions are waiting for your confirmation`;
      const remaining = count - actions.length;
      const list = actions.join(', ');
      return WAITING_ON_USER_LABELS.en.approvalWithLabel.replace('{label}', () => list)
        + (remaining ? ` and ${remaining} more` : '');
    },
    untitledSession: 'Untitled task',
  },
};

export function getNeedsInputNativeFallbackText(locale: Locale) {
  return messages[locale];
}
