import { continueList } from '@shared/utils/continuedList';
import type { Message } from '@shared/contract';
import type { TraceProjection } from '@shared/contract/trace';
import type { StreamingMessageDelta } from '../stores/streamingMessageAccumulatorStore';
import { applyStreamingMessageDeltasToProjection } from './streamingProjectionOverlay';

// The rerun owns the single text node from its first delta (#4332). Keep the
// already displayed list in that node while the model replays its prefix.
// Do this after the accumulator overlay so buffered and flushed frames agree.
export function projectContinuedChat(
  base: TraceProjection,
  messages: Message[],
  entries: Record<string, StreamingMessageDelta>,
): TraceProjection {
  const projection = applyStreamingMessageDeltasToProjection(base, messages, entries);
  const prefixes = new Map<string, { id: string; text: string; messageId: string }>();
  let prefix: { id: string; text: string } | undefined;
  for (const message of messages) {
    if (message.role === 'user' && message.metadata?.workbench?.runtimeInputMode === 'supplement') continue;
    if (message.role !== 'assistant' || message.isMeta || message.source || message.toolCalls?.length
      || message.metadata?.agentError || message.metadata?.automation || message.metadata?.envAssist) {
      prefix = undefined;
      continue;
    }
    if (prefix) prefixes.set(`${message.id}-text`, { ...prefix, messageId: message.id });
    const stopped = message.content?.match(/\[cancelled\]\s*$/i);
    if (!stopped) {
      prefix = undefined;
      continue;
    }
    const text = message.content.slice(0, stopped.index).trim();
    if (text) prefix = { id: prefix?.id ?? `${message.id}-text`, text: continueList(prefix?.text ?? '', text) };
  }
  if (!prefixes.size) return projection;

  let changed = false;
  const turns = projection.turns.map((turn, index) => {
    // Prefix retention only bridges a live replay. Once the turn ends, the
    // stored answer is authoritative, even if it is shorter than the stop.
    const replaying = index === projection.activeTurnIndex;
    let updated = false;
    const consumed = new Set<string>();
    const ids = new Set(turn.nodes.map(node => node.id));
    const nodes = turn.nodes.map((node) => {
      const previous = prefixes.get(node.id);
      if (!previous || node.type !== 'assistant_text') return node;
      // A timeline node after the answer makes the accumulator put the newest
      // delta in a separate tail. Match the whole replay before rendering it.
      const tail = replaying
        ? turn.nodes.find(candidate => candidate.id === `${previous.messageId}-content-live`)
        : undefined;
      const incoming = node.content + (tail?.content ?? '');
      // Until the rerun shows text, the parked bubble still holds its own id (#4332).
      if (!incoming.trim() || ids.has(previous.id)) return node;
      ids.add(previous.id);
      const content = replaying ? continueList(previous.text, incoming) : incoming;
      const retained = content !== incoming;
      if (retained && tail) consumed.add(tail.id);
      updated = true;
      // Reuse the parked bubble, not the empty reasoning node: its typewriter
      // would otherwise animate the replay from zero. Keep that id after the
      // commit swaps in the saved row, or the bubble remounts and blanks.
      // Actions target the rerun.
      return { ...node, id: previous.id, messageId: previous.messageId, content: retained ? content : node.content };
    });
    if (!updated) return turn;
    changed = true;
    return { ...turn, nodes: nodes.filter(node => !consumed.has(node.id)) };
  });
  return changed ? { ...projection, turns } : projection;
}
