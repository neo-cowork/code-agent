import { BACKGROUND_TASK_PREANNOUNCE } from '@shared/constants/backgroundTaskPreannounce';
import { SESSION_TASK_CANCELLED_CLOSING_MESSAGES } from '@shared/i18n/sessionTaskClosingCopy';
import type { AgentTreeNode } from '@shared/contract/agentTree';
import type { Task } from '@shared/contract/backgroundTask';
import type { MessageMetadata } from '@shared/contract/message';
import type { TraceNode, TraceProjection } from '@shared/contract/trace';
import {
  declinedTaskName,
  delegatedBackgroundTaskId,
  deriveDelegationPresentation,
} from '../components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import type { Translations } from '../i18n';
import { isTaskTerminalStatus } from './agentActivity';
import { traceTerminalToolCall } from './toolCallTerminalState';

type HandoffEnd = NonNullable<MessageMetadata['backgroundHandoffEnded']>;

const STALE_HANDOFF_PROMISE_RE = /^(?:(?:后台.{0,24}(?:任务|替换|处理|制作|生成|执行)?(?:已开始|已启动|正在执行|处理中)|我先把.{0,20}交给后台(?:执行|处理)|已转后台(?:执行|处理)?).{0,48}(?:完成后会(?:汇报|通知|回到这里|交付|告诉).{0,32}|稍后会(?:汇报|通知).{0,32}|等待通知.{0,16})[。！!. ]*|Started in the background[^.\n]{0,80}(?:will report|notify you|when done)[^.\n]{0,40}[.!]?)$/iu;

const CANCELLED_CLOSING_VALUES = Object.values(SESSION_TASK_CANCELLED_CLOSING_MESSAGES);

function isGenericCancelledStopNote(content: string): boolean {
  const trimmed = content.trim();
  return CANCELLED_CLOSING_VALUES.some((closing) => {
    if (trimmed === closing) return true;
    if (!trimmed.endsWith(closing)) return false;
    const prefix = trimmed.slice(0, trimmed.length - closing.length).trimEnd();
    return prefix.endsWith(':') || prefix.charCodeAt(prefix.length - 1) === 0xff1a;
  });
}

function normalizeForDedup(value: string): string {
  return value.replace(/[\s`*_「」『』“”‘’。，、：；,.:;!?！？()（）[\]【】]+/gu, '').toLocaleLowerCase();
}

export function projectBackgroundReceipts(
  projection: TraceProjection,
  tasks: Task[],
  agents: AgentTreeNode[],
  t: Translations,
): TraceProjection {
  const nodes = projection.turns.flatMap((turn) => turn.nodes);
  if (!tasks.some(({ status }) => isTaskTerminalStatus(status))
    && !nodes.some(({ metadata, toolCall }) => metadata?.backgroundTaskStopped || metadata?.backgroundTaskInterrupted
      || metadata?.backgroundTaskPreannounce || (toolCall?.success && declinedTaskName(toolCall.name, toolCall.metadata)))) {
    return projection;
  }

  const terminalReceiptIds = new Set<string>();
  const stoppedTaskIds = new Set<string>();
  const interruptionReceiptIds = new Set<string>();
  const interruptedTaskIds = new Set<string>();
  const declinedCallIds = new Set<string>();
  const failedCallIds = new Set<string>();
  const delegateCallsByMessage = new Map<string, string[]>();
  const handoffEndedByMessage = new Map<string, HandoffEnd>();
  const delegateCountByMessage = new Map<string, number>();
  const interruptedCountByMessage = new Map<string, number>();
  const lastTextByMessage = new Map<string, TraceNode>();
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const terminalFailureNormalizedTexts = new Set<string>();
  const turnsWithTerminalDelegation = new Set<string>();
  for (const node of nodes) {
    const { metadata } = node;
    const taskId = metadata?.backgroundTaskStopped?.taskId ?? metadata?.backgroundTaskInterrupted?.taskId;
    if (taskId) stoppedTaskIds.add(taskId);
    if (metadata?.backgroundTaskInterrupted) interruptedTaskIds.add(metadata.backgroundTaskInterrupted.taskId);
    if (node.type === 'assistant_text' && node.messageId && node.content.trim()) lastTextByMessage.set(node.messageId, node);
  }

  for (const turn of projection.turns) {
    for (const node of turn.nodes) {
      const traceCall = node.toolCall;
      if (!traceCall || (traceCall.name !== 'spawn_agent' && traceCall.name !== 'delegate_task')) continue;
      const call = traceTerminalToolCall(traceCall);
      const receipt = deriveDelegationPresentation(call, tasks, agents, t);
      const stopped = receipt?.state === 'failed' || receipt?.state === 'cancelled';
      if (stopped || receipt?.state === 'completed') {
        turnsWithTerminalDelegation.add(turn.turnId);
      }
      if (stopped && !receipt?.unconfirmedWrite && receipt?.failure) {
        const normalizedFailure = normalizeForDedup(receipt.failure);
        if (normalizedFailure.length >= 8) terminalFailureNormalizedTexts.add(normalizedFailure);
      }
      if (stopped && receipt.memberId) {
        terminalReceiptIds.add(receipt.memberId);
        const alias = agentsById.get(receipt.memberId)?.backgroundAgentId;
        if (call.name === 'spawn_agent' && alias) terminalReceiptIds.add(alias);
      }
      if (call.name !== 'delegate_task') continue;
      if (receipt?.memberId && receipt.failure === t.backgroundPanel.interrupted) interruptionReceiptIds.add(receipt.memberId);
      if (node.messageId) {
        const calls = delegateCallsByMessage.get(node.messageId) ?? [];
        calls.push(call.id);
        delegateCallsByMessage.set(node.messageId, calls);
      }
      const taskId = receipt?.memberId ?? delegatedBackgroundTaskId(call);
      if (receipt?.state === 'declined') declinedCallIds.add(call.id);
      if (stopped || (taskId && stoppedTaskIds.has(taskId))) failedCallIds.add(call.id);
      if (!node.messageId) continue;
      // Only a restart interruption means nothing more will arrive; an ordinary failure
      // still wakes the foreground brain with the outcome. One live/finished/failed call
      // in the same message also keeps the handoff open, so every call must be interrupted.
      const interrupted = receipt?.failure === t.backgroundPanel.interrupted || (taskId && interruptedTaskIds.has(taskId));
      delegateCountByMessage.set(node.messageId, (delegateCountByMessage.get(node.messageId) ?? 0) + 1);
      if (interrupted && receipt?.state !== 'cancelled' && receipt?.state !== 'completed') {
        interruptedCountByMessage.set(node.messageId, (interruptedCountByMessage.get(node.messageId) ?? 0) + 1);
      }
    }
  }
  for (const [messageId, count] of delegateCountByMessage) {
    if (interruptedCountByMessage.get(messageId) === count) handoffEndedByMessage.set(messageId, 'interrupted');
  }

  function presentNode(node: TraceNode, turnId: string, assistantTextCountInTurn: number): TraceNode[] {
    const stopNote = node.metadata?.backgroundTaskStopped;
    const interrupted = node.metadata?.backgroundTaskInterrupted;
    if ((stopNote && !stopNote.keepInTranscript && terminalReceiptIds.has(stopNote.taskId)
      && (stopNote.kind !== 'cancelled' || isGenericCancelledStopNote(node.content)))
      || (interrupted && interruptionReceiptIds.has(interrupted.taskId))) return [];
    if (node.type !== 'assistant_text') return [node];

    const trimmedContent = node.content.trim();
    // NEO-045：后台任务已达终态（失败/取消/完成）后，同轮中残留的「后台任务已开始，完成后会汇报…」过渡承诺
    // 以及与红卡完全重复的同一段失败正文予以收敛，避免状态矛盾与正文重复。
    if (trimmedContent && turnsWithTerminalDelegation.has(turnId)) {
      if (STALE_HANDOFF_PROMISE_RE.test(trimmedContent) && assistantTextCountInTurn > 1) {
        return [];
      }
      if (assistantTextCountInTurn > 1 && terminalFailureNormalizedTexts.has(normalizeForDedup(trimmedContent))) {
        return [];
      }
    }

    const preannounce = node.metadata?.backgroundTaskPreannounce;
    const calls = node.messageId ? delegateCallsByMessage.get(node.messageId) : undefined;
    const callId = preannounce?.toolCallId ?? (calls?.length === 1 ? calls[0] : undefined);
    if (!callId) return [node];
    const declined = declinedCallIds.has(callId);
    if (!declined && !failedCallIds.has(callId)) return [node];
    // A model may repeat the generic preview without the host marker. Only
    // retract that exact sentence on the same unambiguous declined dispatch.
    if (!preannounce?.text) {
      return declined && Object.values(BACKGROUND_TASK_PREANNOUNCE).some(copy => copy.generic === trimmedContent)
        ? [{ ...node, content: '' }] : [node];
    }
    if (!node.content.startsWith(preannounce.text)) return [node];
    return [{
      ...node,
      content: node.content.slice(preannounce.text.length).trimStart(),
      metadata: { ...node.metadata, backgroundTaskPreannounce: undefined },
    }];
  }

  const activeTurn = projection.turns[projection.activeTurnIndex];
  const turns = projection.turns.flatMap((turn) => {
    let pending: { messageId: string; traceId: string; end: HandoffEnd } | undefined;
    const assistantTextCount = turn.nodes.filter((n) => n.type === 'assistant_text' && n.content.trim().length > 0).length;
    const visibleNodes = turn.nodes.flatMap((original) => presentNode(original, turn.turnId, assistantTextCount).map((node) => {
      const messageId = node.messageId;
      if (node.toolCall && pending?.messageId !== messageId) pending = undefined;
      if (!messageId || node.type !== 'assistant_text') return node;

      const end = lastTextByMessage.get(messageId) === original ? handoffEndedByMessage.get(messageId) : undefined;
      const traceId = node.metadata?.correlation?.traceId;
      if (!node.content.trim()) {
        // The preview can be the dispatch message's only text. In that case the
        // confirmed handoff is the next model reply in the same foreground run.
        if (end && traceId && original.metadata?.backgroundTaskPreannounce) pending = { messageId, traceId, end };
        return node;
      }
      const backgroundHandoffEnded = end ?? (pending?.traceId === traceId ? pending?.end : undefined);
      pending = undefined;
      return backgroundHandoffEnded ? { ...node, metadata: { ...node.metadata, backgroundHandoffEnded } } : node;
    }));
    if (turn.nodes.length && !visibleNodes.length) return [];
    return visibleNodes.length === turn.nodes.length && visibleNodes.every((node, index) => node === turn.nodes[index])
      ? [turn] : [{ ...turn, nodes: visibleNodes }];
  });
  return {
    ...projection,
    turns,
    activeTurnIndex: activeTurn ? turns.findIndex((turn) => turn.turnId === activeTurn.turnId) : -1,
  };
}
