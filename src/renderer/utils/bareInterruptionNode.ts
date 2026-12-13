// 重载视图里「只剩中断标记」的助手行（用户在模型首字前停止 / 切换会话）：
// 正文被渲染层剥空，又没有 recovery 快照或工具节点承载中断信号，整轮会是一片空白。
// 这里为它补一个空正文节点，由 TraceNodeRenderer 按本地化“已停止”文案渲染。
import type { Message, StreamInterruptionReason } from '@shared/contract';
import type { TraceNode } from '@shared/contract/trace';
import { resolveToolCallTerminalState } from './toolCallTerminalState';
import { isStreamRecoveryMessage } from './streamRecoveryMessage';
import { isStoppedPartialSuperseded, PROTOCOL_MARKERS } from './stoppedPartialYield';

function hasStreamRecoveryInSameTurn(
  msg: Message,
  all: Message[],
  reason: StreamInterruptionReason,
  stoppedTurnId?: string,
): boolean {
  const messageIndex = all.indexOf(msg);
  if (messageIndex < 0) return false;

  let turnStart = 0;
  for (let index = messageIndex - 1; index >= 0; index -= 1) {
    if (all[index].role === 'user') {
      turnStart = index;
      break;
    }
  }

  let turnEnd = all.length;
  for (let index = messageIndex + 1; index < all.length; index += 1) {
    if (all[index].role === 'user') {
      turnEnd = index;
      break;
    }
  }

  return all.slice(turnStart, turnEnd).some((message) => {
    const recoveryTurnId = message.metadata?.streamRecovery?.turnId;
    if (!isStreamRecoveryMessage(message)) return false;
    // 同一次 Stop 的快照只负责中断工具行，正文由落库行承载。
    if (stoppedTurnId && recoveryTurnId === stoppedTurnId) return false;
    return reason !== 'stream-break' || Boolean(message.content?.trim() || message.toolCalls?.length);
  });
}

export function stoppedPartialText(msg: Message, all: Message[], content: string): string | null {
  if (isStreamRecoveryMessage(msg)) return null;
  const visibleText = content.replace(PROTOCOL_MARKERS, '').trimEnd();
  if (!visibleText || hasStreamRecoveryInSameTurn(msg, all, 'user', msg.metadata?.correlation?.turnId)) return null;
  // 停止后点「继续」：同一条源消息重跑出了正文，半截让位（直播与重载同一判据）。
  if (isStoppedPartialSuperseded(msg, all)) return null;
  // Stop can persist the dispatch preview a second time after the tool
  // message was sealed. Only the original owns the handoff lifecycle.
  const turnId = msg.metadata?.correlation?.turnId;
  if (turnId && all.some(other => other !== msg && other.role === 'assistant'
    && other.metadata?.correlation?.turnId === turnId
    && other.metadata.backgroundTaskPreannounce?.text === visibleText.trimStart()
    && other.content.startsWith(other.metadata.backgroundTaskPreannounce.text))) return null;
  return visibleText;
}

export function bareInterruptionNode(
  msg: Message,
  all: Message[],
  reason: StreamInterruptionReason,
): TraceNode | null {
  if (resolveToolCallTerminalState({ interruptionReason: reason }).state !== 'interrupted') return null;
  if (reason !== 'user' && reason !== 'approval-withdrawn' && reason !== 'session-switch' && reason !== 'stream-break') return null;
  if (isStreamRecoveryMessage(msg) || msg.toolCalls?.length) return null;
  if (msg.content.replace(PROTOCOL_MARKERS, '').trim()) return null;
  if (hasStreamRecoveryInSameTurn(msg, all, reason)) return null;
  return {
    id: `${msg.id}-text`,
    messageId: msg.id,
    type: 'assistant_text',
    content: '',
    timestamp: msg.timestamp,
    metadata: { ...msg.metadata, streamInterruptionReason: reason },
  };
}

// 空正文 + 中断原因 = 只承载“已停止”提示的节点；它不是真正的断流信号，
// TurnCard 判定「本轮是否被中断」时要排除它，否则用户停止过的轮次会丢改动摘要。
export function isBareInterruptionNode(node: TraceNode): boolean {
  return node.type === 'assistant_text'
    && !node.content
    && !node.metadata?.agentError
    && !node.metadata?.streamRecovery
    && Boolean(node.metadata?.streamInterruptionReason);
}
