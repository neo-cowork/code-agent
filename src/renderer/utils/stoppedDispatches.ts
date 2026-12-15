import { BACKGROUND_TASK_PREANNOUNCE } from '@shared/constants/backgroundTaskPreannounce';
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

// The same partial call can come from the live draft or a recovery snapshot.
export function isStoppedPartialDispatch(node: TraceNode): boolean {
  return node.toolCall?.name === 'delegate_task' && Boolean(node.metadata?.streamRecovery || node.toolCall._streaming)
    && node.metadata?.streamInterruptionReason === 'user';
}

// Unsealed model prose has no preannounce metadata. Limit removal to a
// trailing handoff sentence on the matching Stop row, keeping inspection facts.
function retractHandoffTail(content: string): string {
  const text = content.trim();
  for (const copy of Object.values(BACKGROUND_TASK_PREANNOUNCE)) {
    const [start, end] = copy.named.split('{title}');
    if (text === copy.generic || (text.startsWith(start) && text.endsWith(end))) return '';
  }
  const tail = content.trimEnd().split(/(?<=[.?!。！？\n])\s*/u).at(-1)?.trim();
  if (!tail) return content;
  const english = /^(?:now )?(?:i(?:['’]m| am) )?(?:handing|sending|delegating) .+ to (?:a |the )?background(?: task| agent)?(?: now)?[.!]?$/iu;
  const chinese = /^(?:现在|接下来)?(?:我(?:正在|将|会)|正在)把?[^，,；;]*?(?:交给|移交给|委派给)后台(?:执行|处理)?[。！]?$/u;
  if (!english.test(tail) && !chinese.test(tail)) return content;
  return content.slice(0, content.lastIndexOf(tail)).trimEnd();
}

// A sealed dispatch and its Stop marker can be separate DB rows. The marker
// owns the cause, the tool row owns the preview and the actual call outcome.
export function projectStoppedDispatches(messages: Message[], turns: TraceTurn[]): void {
  const stopped = new Set<string>();
  const stopRows = new Set<string>();
  for (const message of messages) {
    const id = message.metadata?.correlation?.turnId;
    if (id && message.role === 'assistant' && streamInterruptionReasonFromContent(message.content) === 'user') {
      stopped.add(id);
      stopRows.add(message.id);
    }
  }
  if (!stopRows.size) return;

  for (const turn of turns) {
    const partials = new Set<string>();
    const previews = new Map<string, string>();
    const cancelled = new Set<string>();
    for (const node of turn.nodes) {
      const id = node.metadata?.correlation?.turnId;
      const recoveryId = node.metadata?.streamRecovery?.turnId;
      if (recoveryId && stopped.has(recoveryId) && isStoppedPartialDispatch(node)) {
        partials.add(recoveryId);
        if (node.toolCall) cancelled.add(node.toolCall.id);
      }
      if (!id || !stopped.has(id)) continue;
      // A live draft is still present when the separate Stop marker arrives.
      // Only settle its unexecuted call, never a completed handoff.
      const draft = node.toolCall;
      if (node.messageId === id && draft?.name === 'delegate_task' && draft._streaming
        && draft.success === undefined && draft.result === undefined) {
        partials.add(id);
        cancelled.add(draft.id);
        node.metadata = { ...node.metadata, streamInterruptionReason: 'user' };
      }
      const preview = node.metadata?.backgroundTaskPreannounce;
      if (preview?.text) previews.set(id, preview.text);
      const call = node.toolCall;
      if (call && isSealedStoppedDispatch(node)) {
        cancelled.add(call.id);
        node.metadata = { ...node.metadata, streamInterruptionReason: 'user' };
      }
    }
    if (!previews.size && !partials.size) continue;
    turn.nodes = turn.nodes.filter(node => {
      const id = node.metadata?.correlation?.turnId;
      if (node.type !== 'assistant_text' || !id) return true;
      if (partials.has(id) && node.messageId && (node.messageId === id || stopRows.has(node.messageId))) {
        node.content = retractHandoffTail(node.content);
        if (!node.content) return Boolean(node.reasoning || node.thinking);
      }
      if (previews.get(id) !== node.content.trim()) return true;
      const preview = node.metadata?.backgroundTaskPreannounce;
      if (preview && (!preview.toolCallId || !cancelled.has(preview.toolCallId))) return true;
      node.content = ''; // 只收回预告，同一节点上的思考内容照留
      return Boolean(node.reasoning || node.thinking);
    });
  }
}
