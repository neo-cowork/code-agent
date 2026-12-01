type Locale = 'zh' | 'en';

const messages = {
  zh: {
    multiple: (count: number, actions: readonly string[]) => {
      if (!actions.length) return `${count} 项操作等你确认`;
      const remaining = count - actions.length;
      return `等你确认：${actions.join('、')}${remaining ? `，还有 ${remaining} 项` : ''}`;
    },
    untitledSession: '未命名任务',
  },
  en: {
    multiple: (count: number, actions: readonly string[]) => {
      if (!actions.length) return `${count} actions are waiting for your confirmation`;
      const remaining = count - actions.length;
      return `Waiting for your confirmation: ${actions.join(', ')}${remaining ? ` and ${remaining} more` : ''}`;
    },
    untitledSession: 'Untitled task',
  },
};

export function getNeedsInputNativeFallbackText(locale: Locale) {
  return messages[locale];
}
