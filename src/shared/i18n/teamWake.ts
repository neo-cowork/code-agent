import { agentRoleLabelsEn, agentRoleLabelsZh } from './agentRoleLabels';

function memberLabel(language: 'zh' | 'en') {
  const labels = (language === 'zh' ? agentRoleLabelsZh : agentRoleLabelsEn).agentRoleLabels;
  return (role: string, number: number, name?: string | null) => {
    const word = Object.hasOwn(labels.roles, role) ? labels.roles[role as keyof typeof labels.roles] : labels.member;
    const short = word + ' ' + number;
    return !name?.trim() ? short : short + (language === 'zh' ? '（' + name.trim() + '）' : ' (' + name.trim() + ')');
  };
}

export const teamWakeCopy = {
  zh: {
    member: memberLabel('zh'),
    assignmentTo: (label: string) => `主理人向${label}派工`,
    handoffTo: (label: string) => `主理人向${label}交接`,
    actions: (items: string[]) => `请在主对话中用 @ 选中接手的成员并写明任务范围，让${items.join('，')}。`,
    received: '已收到调整，尚未执行',
    applied: '已按新范围开始处理',
    title: '团队在等你重新分工',
  },
  en: {
    member: memberLabel('en'),
    assignmentTo: (label: string) => `the lead assigns work to ${label}`,
    handoffTo: (label: string) => `the lead hands off to ${label}`,
    actions: (items: string[]) => `In the main conversation, use @ to pick who takes over and describe the scope so ${items.join(' and ')}.`,
    received: 'Revision received, work has not started yet',
    applied: 'Started work on the revised scope',
    title: 'The team needs your direction',
  },
};
