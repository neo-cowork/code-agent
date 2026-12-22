import type { TeamRecordPage } from '@shared/contract/teamRecord';
import type { Language } from './index';

export function teamDirection(language: Language, blockers: TeamRecordPage['stallBlockers'], names: Map<string, string>) {
  if (!blockers?.length) return;
  const actions = blockers.map(({ blocker, taskId }) => {
    const member = names.get(taskId);
    if (!member) return;
    if (language === 'zh') return blocker === 'assignment' ? `给${member}派工` : `把工作交接给${member}`;
    return blocker === 'assignment' ? `assign work to ${member}` : `hand off to ${member}`;
  });
  if (actions.includes(undefined)) return;
  return language === 'zh'
    ? `团队在等你调整方向。主理人需要${actions.join('，并')}。请输入新的任务范围，按 Cmd/Ctrl+Enter 发送。`
    : `The team needs your direction: the lead needs to ${actions.join(' and ')}. Describe the new scope and press Cmd/Ctrl+Enter.`;
}
