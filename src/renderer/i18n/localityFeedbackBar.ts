// 预览定点反馈栏。zh 与迁出前 LocalityFeedbackBar 的可见文案逐字节相同。
export const localityFeedbackBarCopy = {
  zh: {
    send: '发送',
    sending: '发送中',
    title: '把反馈发给 agent，针对选中位置定向修改',
    placeholder: '这里改成…（回车发送）',
    prefix: '定点反馈 · ',
  },
  en: {
    send: 'Send',
    sending: 'Sending',
    title: 'Send this note so the change applies only to the selected spot',
    placeholder: 'Change this to… (Enter to send)',
    prefix: 'Local feedback · ',
  },
} as const;
