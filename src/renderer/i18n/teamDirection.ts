import type { TeamRecordPage } from '@shared/contract/teamRecord';
import type { Language } from './index';

const direction = {
  zh: {
    assignment: (name: string) => `给${name}派工`,
    handoff: (name: string) => `把工作交接给${name}`,
    line: (actions: string[]) => `团队在等你调整方向。主理人需要${actions.join('，并')}。请用 @ 选中接手的成员，写明任务范围，按 Cmd/Ctrl+Enter 发送。`,
  },
  en: {
    assignment: (name: string) => `assign work to ${name}`,
    handoff: (name: string) => `hand off to ${name}`,
    line: (actions: string[]) => `The team needs your direction: the lead needs to ${actions.join(' and ')}. Use @ to pick who takes over, describe the scope and press Cmd/Ctrl+Enter.`,
  },
};

export function teamDirection(language: Language, blockers: TeamRecordPage['stallBlockers'], names: Map<string, string>) {
  if (!blockers?.length) return;
  const actions: string[] = [];
  for (const { taskId, blocker } of blockers) {
    const member = names.get(taskId);
    if (!member) return;
    actions.push(direction[language][blocker](member));
  }
  return direction[language].line(actions);
}
