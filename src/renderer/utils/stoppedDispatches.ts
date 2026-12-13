import type { Message } from '@shared/contract';
import type { TraceTurn } from '@shared/contract/trace';
import { isToolInterruptionPlaceholder } from './toolExecutionPresentation';
import { streamInterruptionReasonFromContent } from './streamInterruptionPresentation';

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
      if (call?.name === 'delegate_task' && call.success === false && isToolInterruptionPlaceholder(call.result)) {
        cancelled.add(call.id);
        node.metadata = { ...node.metadata, streamInterruptionReason: 'user' };
      }
    }
    if (!previews.size) continue;
    turn.nodes = turn.nodes.filter(node => {
      const id = node.metadata?.correlation?.turnId;
      if (node.type !== 'assistant_text' || !id || previews.get(id) !== node.content.trim()) return true;
      const preview = node.metadata?.backgroundTaskPreannounce;
      return Boolean(preview && (!preview.toolCallId || !cancelled.has(preview.toolCallId)));
    });
  }
}
