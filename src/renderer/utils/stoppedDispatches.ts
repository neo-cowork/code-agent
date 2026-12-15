import type { Message } from '@shared/contract';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { isToolInterruptionPlaceholder } from './toolExecutionPresentation';
import { streamInterruptionReasonFromContent } from './streamInterruptionPresentation';

// 已落库的派发被用户停止：中断标记只说明这一行没跑，不代表整轮断流。
// TurnCard 判定「本轮是否被中断」时要排除它，否则同轮已完成的文件改动卡会消失。
export function isSealedStoppedDispatch(node: TraceNode): boolean {
  return node.toolCall?.name === 'delegate_task' && node.toolCall.success === false
    && !node.metadata?.streamRecovery && isToolInterruptionPlaceholder(node.toolCall.result);
}

// A sealed dispatch and its Stop marker can be separate DB rows. The marker
// owns the cause, the tool row owns the preview and the actual call outcome.
export function projectStoppedDispatches(messages: Message[], turns: TraceTurn[]): void {
  const stopped = new Set<string>();
  for (const message of messages) {
    const id = message.metadata?.correlation?.turnId;
    if (id && message.role === 'assistant' && streamInterruptionReasonFromContent(message.content) === 'user') {
      stopped.add(id);
    }
  }
  if (!stopped.size) return;

  for (const turn of turns) {
    const previews = new Map<string, string>();
    const cancelled = new Set<string>();
    for (const node of turn.nodes) {
      const id = node.metadata?.correlation?.turnId;
      if (!id || !stopped.has(id)) continue;
      const preview = node.metadata?.backgroundTaskPreannounce;
      if (preview?.text) previews.set(id, preview.text);
      const call = node.toolCall;
      if (call && isSealedStoppedDispatch(node)) {
        cancelled.add(call.id);
        node.metadata = { ...node.metadata, streamInterruptionReason: 'user' };
      }
    }
    if (!previews.size) continue;
    turn.nodes = turn.nodes.filter(node => {
      const id = node.metadata?.correlation?.turnId;
      if (node.type !== 'assistant_text' || !id || previews.get(id) !== node.content.trim()) return true;
      const preview = node.metadata?.backgroundTaskPreannounce;
      if (preview && (!preview.toolCallId || !cancelled.has(preview.toolCallId))) return true;
      node.content = ''; // 只收回预告，同一节点上的思考内容照留
      return Boolean(node.reasoning || node.thinking);
    });
  }
}
