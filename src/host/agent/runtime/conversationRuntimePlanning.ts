import type { Message, TaskPlan, TodoItem } from '../../../shared/contract';
import { advanceTodoStatus, getSessionTodos, setSessionTodos, syncTodosToSessionTasks } from '../../agent/todoParser';
import type { RuntimeContext } from './runtimeContext';

export function queueRuntimeDiagnostic(ctx: RuntimeContext, message: string): void {
  const trimmed = message.trim();
  if (!trimmed) return;
  ctx.stats.queueDiagnostic(trimmed);
}

export function hasActiveSessionTodos(sessionId?: string): boolean {
  return getSessionTodos(sessionId).some((todo) => todo.status !== 'completed');
}

export function isSessionFirstUserTurn(messages: Message[]): boolean {
  const userTurnCount = messages.filter((message) => (
    message.role === 'user'
    && message.metadata?.workbench?.runtimeInputMode !== 'supplement'
  )).length;
  return userTurnCount <= 1;
}

function todosFromPlan(plan: TaskPlan): TodoItem[] {
  return plan.phases.flatMap((phase) =>
    phase.steps.filter((step) => step.status !== 'pending' || (
      step.metadata?.source !== 'desktop_activity' && step.metadata?.source !== 'workspace_activity'
    )).map((step) => ({
      content: step.content,
      status: step.status === 'completed' || step.status === 'skipped'
        ? 'completed'
        : step.status,
      activeForm: step.activeForm || step.content,
    })),
  );
}

export function seedSessionFromPlan(ctx: RuntimeContext, plan: TaskPlan): void {
  const { todos: seededTodos } = advanceTodoStatus(todosFromPlan(plan));
  if (!seededTodos.length) return;
  setSessionTodos(ctx.sessionId, seededTodos);
  const taskSync = syncTodosToSessionTasks(ctx.sessionId, seededTodos);
  ctx.onEvent({ type: 'todo_update', data: seededTodos });
  ctx.onEvent({
    type: 'task_update',
    data: {
      tasks: taskSync.tasks,
      action: 'sync',
      taskIds: [
        ...taskSync.created.map((task) => task.id),
        ...taskSync.updated.map((task) => task.id),
      ],
      source: 'planning_bootstrap',
    },
  });
  queueRuntimeDiagnostic(
    ctx,
    `已从当前计划同步 ${seededTodos.length} 条待办，右侧进度不再回退成工具活动`,
  );
}
