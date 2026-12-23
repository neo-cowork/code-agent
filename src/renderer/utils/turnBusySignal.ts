import type { TraceNode, TraceTurn } from '@shared/contract/trace';

/** 同会话后台任务在账本里的事实：id / toolCallId / 创建时间 + 是否仍未结束。 */
export interface BackgroundTaskFact {
  id?: string;
  toolCallId?: string;
  createdAt: number;
  live: boolean;
}

export interface BackgroundBusyFacts {
  tasks: readonly BackgroundTaskFact[];
  /** 已交接调用已出现、任务还没进渲染端账本，且仍在宽限期内：后台通道视为仍持有进行中态。 */
  awaitingLedger?: boolean;
}

export interface TurnHandoffInfo {
  callId: string;
  callIds: ReadonlySet<string>;
  taskIds: ReadonlySet<string>;
  lastNodeIndex: number;
  preannouncedDelegate: boolean;
}

function readAcceptedDelegateTaskIds(node: TraceNode): string[] | null {
  if (node.type !== 'tool_call' || !node.toolCall) return null;
  const { name, result, success, metadata } = node.toolCall;
  if (name !== 'delegate_task' || success === false || (result === undefined && success !== true)) return null;
  const sessionTask = metadata?.sessionTask;
  if (!sessionTask || typeof sessionTask !== 'object' || Array.isArray(sessionTask)) return null;
  const outcome = (sessionTask as { outcome?: unknown }).outcome;
  if (outcome !== 'accepted' && outcome !== 'queued' && outcome !== 'reused') return null;
  const rawTasks = (sessionTask as { tasks?: unknown }).tasks;
  if (!Array.isArray(rawTasks)) return [];
  return rawTasks
    .map((item) => (item && typeof item === 'object' ? (item as { taskId?: unknown }).taskId : undefined))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

function isHandedOffNode(node: TraceNode): boolean {
  if (node.type !== 'tool_call' || !node.toolCall) return false;
  if (node.toolCall.metadata?.code === 'HANDED_OFF_TO_BACKGROUND') return true;
  return readAcceptedDelegateTaskIds(node) !== null;
}

function hasPreannouncedDelegateText(turn: TraceTurn): boolean {
  return turn.nodes.some((node) => {
    const preannounce = node.metadata?.backgroundTaskPreannounce;
    return typeof preannounce?.text === 'string' && preannounce.text.trim().length > 0;
  });
}

function hasTrailingAssistantOutput(turn: TraceTurn, afterIndex: number): boolean {
  for (let index = afterIndex + 1; index < turn.nodes.length; index += 1) {
    const node = turn.nodes[index];
    if (node.type === 'assistant_text' && Boolean(node.content?.trim() || (node.thinking || node.reasoning)?.trim())) {
      return true;
    }
  }
  return false;
}

export function inspectTurnHandoff(turn: TraceTurn): TurnHandoffInfo | undefined {
  let firstCallId: string | undefined;
  let lastNodeIndex = -1;
  let hasDelegate = false;
  const callIds = new Set<string>();
  const taskIds = new Set<string>();

  for (let index = 0; index < turn.nodes.length; index += 1) {
    const node = turn.nodes[index];
    if (!isHandedOffNode(node)) continue;
    const call = node.toolCall;
    if (!call) continue;
    if (firstCallId === undefined) firstCallId = call.id;
    lastNodeIndex = index;
    if (call.id) callIds.add(call.id);
    const handoffTaskToolCallId = call.metadata?.handoffTaskToolCallId;
    if (typeof handoffTaskToolCallId === 'string' && handoffTaskToolCallId.length > 0) {
      callIds.add(handoffTaskToolCallId);
    }
    const delegateTaskIds = readAcceptedDelegateTaskIds(node);
    if (delegateTaskIds !== null) {
      hasDelegate = true;
      for (const id of delegateTaskIds) taskIds.add(id);
    }
  }

  if (firstCallId === undefined) return undefined;
  return {
    callId: firstCallId,
    callIds,
    taskIds,
    lastNodeIndex,
    preannouncedDelegate: hasDelegate && hasPreannouncedDelegateText(turn),
  };
}

export function matchesTurnHandoffTask(
  task: BackgroundTaskFact,
  turnStartTime: number,
  handoff: TurnHandoffInfo,
): boolean {
  if (task.id && handoff.taskIds.has(task.id)) return true;
  if (task.toolCallId && handoff.callIds.has(task.toolCallId)) return true;
  return task.createdAt >= turnStartTime;
}

/** 本轮里第一个已交接后台的调用 id（HANDED_OFF_TO_BACKGROUND 或已受理的 delegate_task）。 */
export function findHandedOffCallId(turn: TraceTurn): string | undefined {
  return inspectTurnHandoff(turn)?.callId;
}

/**
 * 一轮只允许一个进行中信号，由 TurnCard 决定它落在哪个现有组件里。
 * `background`：本轮有已交接后台的调用时，匹配的后台任务仍存活、或任务尚未到账本（宽限内），
 * 后台通道承担进行中态；任务一旦终态就回到通用信号。
 */
export function resolveBusySignal(
  turn: TraceTurn,
  background?: BackgroundBusyFacts,
): 'thinking' | 'text-caret' | 'tool' | 'none' {
  if (turn.status !== 'streaming') return 'none';

  // 工具执行优先于尾部合成的空 assistant 节点：步骤行已经承担进行中态，
  // 此时不能再让通用流式光标补一个「还在忙」信号。
  const hasRunningTool = turn.nodes.some((node) => (
    node.type === 'tool_call'
    && Boolean(node.toolCall)
    && node.toolCall?.result === undefined
  ));
  if (hasRunningTool) return 'tool';

  const handoff = inspectTurnHandoff(turn);
  if (handoff && !hasTrailingAssistantOutput(turn, handoff.lastNodeIndex)) {
    const mine = background
      ? background.tasks.filter((task) => matchesTurnHandoffTask(task, turn.startTime, handoff))
      : [];
    if (mine.some((task) => task.live)) return 'tool';
    if (mine.length === 0 && (background?.awaitingLedger || handoff.preannouncedDelegate)) return 'tool';
  }

  for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
    const node = turn.nodes[index];
    if (node.type === 'assistant_text') {
      if (node.content?.trim()) return 'text-caret';
      if ((node.thinking || node.reasoning)?.trim()) return 'thinking';
      continue;
    }
    // 已完成工具会结束它之前的 reasoning 段；下一阶段是在等模型继续出字。
    if (node.type === 'tool_call') return 'text-caret';
  }

  // 首 token 前、工具收尾后等待模型继续输出，都沿用已有通用文本光标。
  return 'text-caret';
}
