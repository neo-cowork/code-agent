// 停止时已有正文的半截回答：正文下方那行「你停止了这次执行」由谁说、什么时候说。
// 投影层先给每条 [cancelled] 半截正文记下停止原因，这里在整轮节点定稿后收口；
// TurnCard 再按当前界面状态（输入框上方通知、重跑中、折叠、定时唤醒被重启打断）决定显示。
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { resolveStreamInterruptionOutcomeKey } from '../i18n/outcomeWords';
import { isBareInterruptionNode } from './bareInterruptionNode';
import { resolveRecoveryInterruptionReason } from './streamRecoveryMessage';
import { resolveToolCallTerminalState, traceTerminalToolCall } from './toolCallTerminalState';
import { resolveToolTerminalOutcomeKey } from './toolExecutionPresentation';

/** 工具行自己就画成「已取消」。同一条停止消息里已跑完的工具也带停止原因，不能只看 metadata。 */
function rendersAsUserCancelled(node: TraceNode): boolean {
  if (!node.toolCall) return false;
  const toolCall = traceTerminalToolCall(node.toolCall);
  const interruptionReason = resolveRecoveryInterruptionReason(node.metadata, false);
  const { state } = resolveToolCallTerminalState({ toolCall, interruptionReason });
  if (state === 'interrupted') return resolveStreamInterruptionOutcomeKey(interruptionReason) === 'cancelled-by-user';
  return state === 'failed' && resolveToolTerminalOutcomeKey(toolCall) === 'cancelled-by-user';
}

/** 空闲回收、连接断开落的也是停止行，但不是用户按的。直播时原因记在用户消息上，落库时记在停止行上。 */
function stoppedByOtherCause(turn: TraceTurn, partial: TraceNode): boolean {
  return turn.nodes.some((node) => {
    if (node.type !== 'user' && node.messageId !== partial.messageId) return false;
    const reason = node.metadata?.workbench?.runCancellation?.reason;
    return reason === 'idle_reaped' || reason === 'client_disconnect';
  });
}

/** 须在 projectStoppedDispatches 等会清空正文、改写工具结局的步骤之后调用。 */
export function settleStoppedPartialNotes(turns: TraceTurn[]): void {
  for (const turn of turns) {
    const settledMessages = new Set<string | undefined>();
    for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
      const node = turn.nodes[index];
      if (!node.stoppedPartialReason) continue;
      // 一条消息拆成多段正文时只留最后一段；被收回成空的预告不算。
      if (!node.content.trim() || settledMessages.has(node.messageId) || stoppedByOtherCause(turn, node)) {
        delete node.stoppedPartialReason;
        continue;
      }
      settledMessages.add(node.messageId);
      // 排在半截之前的裸停止行说的是上一次停止，不能替这段正文说明。
      if (turn.nodes.some((other, otherIndex) => rendersAsUserCancelled(other)
        || (otherIndex > index && isBareInterruptionNode(other) && other.metadata?.streamInterruptionReason === 'user'))) {
        node.stoppedPartialCovered = true;
      }
    }
  }
}

/** 按当前界面状态给出要渲染的节点；不是停止半截的节点原样返回。 */
export function presentStoppedPartial(
  node: TraceNode,
  view: { hidden: boolean; folded: boolean; wakeRestart: boolean },
): TraceNode {
  if (!node.stoppedPartialReason) return node;
  return {
    ...node,
    stoppedPartialReason: view.hidden ? undefined : view.wakeRestart ? 'app-restart' : node.stoppedPartialReason,
    // 折叠把另一行停止说明藏起来时，由正文自己说。
    stoppedPartialCovered: node.stoppedPartialCovered && !view.folded,
  };
}
