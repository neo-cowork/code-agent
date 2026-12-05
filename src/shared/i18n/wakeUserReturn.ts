// 用户回来（在这个对话里又发了消息）、撤掉定时唤醒时，会话里留下的一句回执（zh/en）。
// host 用 getHostUiLocale() 取语言；等自动化 / 事件的唤醒不受影响，与 services/wake/userReturn.ts 同口径。

export function timeWakesCancelledNote(locale: 'zh' | 'en', count: number): string {
  if (locale === 'en') {
    const cancelled = count === 1 ? '1 timed wake-up was cancelled' : `${count} timed wake-ups were cancelled`;
    return `You're back, so ${cancelled}; anything waiting for an automation or event is still set.`;
  }
  return `你已回来，已取消 ${count} 个定时唤醒；等待任务或事件的安排继续保留。`;
}
