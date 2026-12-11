// 后台任务台账的 listTasks 是异步的。点「暂不」之后宿主已经把任务收成终态，
// 但渲染端可能还握着更早一次读到的 running：读失败会冻住轮询，慢返回的那一次
// 又会在终态之后落地。作曲栏的停止键看的就是这份列表（session_command_center
// 且未终态）。这里记下事件流里已经送达的终态，盖住更旧的 running 快照。

import { isTerminalTaskStatus, TERMINAL_TASK_STATUSES, type Task, type TaskStatus } from '@shared/contract/backgroundTask';

export interface SettledTaskFact {
  taskId: string;
  status: TaskStatus;
  updatedAt: number;
}

const STOP_KIND_STATUS = {
  cancelled: 'cancelled',
  error: 'failed',
  step_cap: 'failed',
  no_conclusion: 'failed',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTerminalStatus(status: unknown): status is TaskStatus {
  return typeof status === 'string' && TERMINAL_TASK_STATUSES.some((item) => item === status);
}

/**
 * 事件流里已经写明的终态。
 * 正常完成的 [任务结果] 只落库，不进 agent:event。直播收口看台账推送上的 status：
 * 那条事件宿主本来就会广播，listTasks 持续失败时也能记下完成。
 * 未终态（running / unverified）不是收口。
 */
export function terminalFactFromAgentEvent(event: { type?: string; data?: unknown }): SettledTaskFact | null {
  if (event.type === 'background_task_ledger_changed') {
    if (!isRecord(event.data)) return null;
    const taskId = event.data.taskId;
    if (typeof taskId !== 'string' || taskId.length === 0 || !isTerminalStatus(event.data.status)) return null;
    return {
      taskId,
      status: event.data.status,
      updatedAt: typeof event.data.updatedAt === 'number' ? event.data.updatedAt : 0,
    };
  }
  if (event.type !== 'message' || !isRecord(event.data)) return null;
  const metadata = event.data.metadata;
  if (!isRecord(metadata)) return null;
  const updatedAt = typeof event.data.timestamp === 'number' ? event.data.timestamp : 0;

  const stopped = metadata.backgroundTaskStopped;
  if (isRecord(stopped) && typeof stopped.taskId === 'string' && stopped.taskId.length > 0) {
    const status = STOP_KIND_STATUS[stopped.kind as keyof typeof STOP_KIND_STATUS];
    if (!status) return null;
    return { taskId: stopped.taskId, status, updatedAt };
  }

  const result = metadata.backgroundTaskResult;
  if (!isRecord(result) || typeof result.taskId !== 'string' || result.taskId.length === 0) return null;
  if (result.status !== 'completed' && result.status !== 'failed' && result.status !== 'cancelled') return null;
  return { taskId: result.taskId, status: result.status, updatedAt };
}

function matchesTask(task: Task, taskId: string): boolean {
  return task.id === taskId || task.runId === taskId;
}

/**
 * 用已送达的终态盖住列表里仍显示在跑的同一条任务。
 * 列表行自己已经是终态时保留列表（账本用词优先）。
 * 列表 updatedAt 比终态事实更新，说明这是后来又启动的一次，不盖。
 */
export function overlaySettledTasks(
  tasks: readonly Task[],
  settledByTaskId: Readonly<Record<string, { status: TaskStatus; updatedAt: number }>>,
): Task[] {
  const facts = Object.entries(settledByTaskId);
  if (facts.length === 0) return tasks as Task[];
  let changed = false;
  const next = tasks.map((task) => {
    let fact: { status: TaskStatus; updatedAt: number } | undefined;
    for (const [taskId, candidate] of facts) {
      if (matchesTask(task, taskId)) {
        fact = candidate;
        break;
      }
    }
    if (!fact) return task;
    if (isTerminalTaskStatus(task.status)) return task;
    if (task.updatedAt > fact.updatedAt) return task;
    changed = true;
    return {
      ...task,
      status: fact.status,
      updatedAt: Math.max(task.updatedAt, fact.updatedAt),
      completedAt: task.completedAt ?? (fact.updatedAt > 0 ? fact.updatedAt : task.updatedAt),
    };
  });
  return changed ? next : tasks as Task[];
}
