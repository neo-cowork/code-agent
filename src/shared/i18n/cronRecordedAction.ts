export const cronRecordedAction = {
  zh: {
    disposition: '仅观察 · 动作已记录，未发送。',
    blockedWithoutRecord: '仅观察 · 动作未发送。记录详情暂不可用。',
    target: '原定发送到',
    content: '原定发送内容',
    rule: '匹配规则',
  },
  en: {
    disposition: 'Observe only · Action recorded and left unsent.',
    blockedWithoutRecord: 'Observe only · Action left unsent. Record details unavailable.',
    target: 'Intended destination',
    content: 'Intended content',
    rule: 'Matched rule',
  },
} as const;
