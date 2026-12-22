export const teamWakeCopy = {
  zh: {
    member: (number: number, name?: string | null) => `成员 ${number}${name ? '（' + name + '）' : ''}`,
    assignmentTo: (label: string) => `负责人向${label}派工`,
    handoffTo: (label: string) => `负责人向${label}交接`,
    actions: (items: string[]) => `请在主对话中调整任务范围，让${items.join('，')}。`,
    received: '已收到调整，尚未执行',
    applied: '已按新范围开始处理',
    title: '团队在等你重新分工',
    body: '请在主对话中调整任务范围，让负责人继续派工。',
    handoff: '团队在等交接。请在主对话中告诉负责人下一步交给谁。',
  },
  en: {
    member: (number: number, name?: string | null) => `Member ${number}${name ? ' (' + name + ')' : ''}`,
    assignmentTo: (label: string) => `the lead assigns work to ${label}`,
    handoffTo: (label: string) => `the lead hands off to ${label}`,
    actions: (items: string[]) => `Revise the scope in the main conversation so ${items.join(' and ')}.`,
    received: 'Revision received, work has not started yet',
    applied: 'Started work on the revised scope',
    title: 'The team needs your direction',
    body: 'Revise the scope in the main conversation so the lead can assign the next task.',
    handoff: 'The team is waiting for a handoff. Tell the lead who should take over in the main conversation.',
  },
};
