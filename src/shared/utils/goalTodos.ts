import { goalTodoLabels } from '../i18n/goalTodos';
import type { TodoItem } from '../contract/planning';

function truncateGoal(goal: string, max = 120): string {
  const trimmed = goal.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}...` : trimmed;
}

export function buildGoalSeedTodos(goal: string, language: 'zh' | 'en'): TodoItem[] {
  const copy = goalTodoLabels[language];
  const title = truncateGoal(goal);
  return [
    {
      content: copy.goal(title),
      status: 'completed',
      activeForm: copy.goalActive(title),
    },
    {
      content: copy.plan,
      status: 'in_progress',
      activeForm: copy.planning,
    },
    {
      content: copy.produce,
      status: 'pending',
      activeForm: copy.producing,
    },
    {
      content: copy.check,
      status: 'pending',
      activeForm: copy.checking,
    },
    {
      content: copy.confirm,
      status: 'pending',
      activeForm: copy.confirming,
    },
  ];
}
