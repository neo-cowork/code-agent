import type { TeamRecordPage } from '@shared/contract/teamRecord';
import type { Language } from './index';

const direction = {
  zh: {
    assignment: (name: string) => `给${name}派工`,
    handoff: (name: string) => `把工作交接给${name}`,
    line: (actions: string[]) => `团队在等你调整方向。主理人需要${actions.join('，并')}。请用 @ 选中接手的成员，写明任务范围，按 Cmd/Ctrl+Enter 发送。`,
    finished: (names: string[]) => `${names.join('、')}已经结束工作，没有接手。`,
    unavailable: (names: string[]) => `${names.join('、')}现在不能接新分工，没有接手。`,
    unresolved: '有些选中的成员没有收到这条消息。',
    nobody: '这次分工还没有人接手。',
    pickWaiting: '请用 @ 选一位待命的成员，写明任务范围，按 Cmd/Ctrl+Enter 发送。',
    separator: '',
  },
  en: {
    assignment: (name: string) => `assign work to ${name}`,
    handoff: (name: string) => `hand off to ${name}`,
    line: (actions: string[]) => `The team needs your direction: the lead needs to ${actions.join(' and ')}. Use @ to pick who takes over, describe the scope and press Cmd/Ctrl+Enter.`,
    finished: (names: string[]) => `${names.join(', ')} ${names.length > 1 ? 'have' : 'has'} finished and did not take this on.`,
    unavailable: (names: string[]) => `${names.join(', ')} cannot take new work now and did not take this on.`,
    unresolved: 'Some members you picked did not receive this message.',
    nobody: 'Nobody has taken this on yet.',
    pickWaiting: 'Use @ to pick a member who is waiting, describe the scope and press Cmd/Ctrl+Enter.',
    separator: ' ',
  },
};

interface MissedMembers {
  finished: string[];
  unavailable: string[];
  /** Somebody else was left out who has no name to show. */
  unresolved: boolean;
  /** None of the picked members took over. */
  nobody: boolean;
  /** Somebody is still waiting to be picked. */
  waiting: boolean;
}

/** Says which picked members did not take over a redirect, and what to do when nobody did. */
export function missedMembersNotice(language: Language, { finished, unavailable, unresolved, nobody, waiting }: MissedMembers): string {
  const copy = direction[language];
  return [
    ...(finished.length ? [copy.finished(finished)] : []),
    ...(unavailable.length ? [copy.unavailable(unavailable)] : []),
    ...(unresolved ? [copy.unresolved] : []),
    ...(nobody ? [copy.nobody] : []),
    ...(nobody && waiting ? [copy.pickWaiting] : []),
  ].join(copy.separator);
}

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
