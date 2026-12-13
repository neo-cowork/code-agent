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
  const turns = projection.turns.map((turn) => {
    let updated = false;
    const consumed = new Set<string>();
    const nodes = turn.nodes.map((node) => {
      const previous = prefixes.get(node.id);
      if (!previous || node.type !== 'assistant_text') return node;
      // A timeline node after the answer makes the accumulator put the newest
      // delta in a separate tail. Match the whole replay before rendering it.
      const tail = turn.nodes.find(candidate => candidate.id === `${previous.messageId}-content-live`);
      const incoming = node.content + (tail?.content ?? '');
      if (!incoming.trim()) return node;
      const content = continueList(previous.text, incoming);
      if (content === incoming) return node;
      if (tail) consumed.add(tail.id);
      updated = true;
      // Reuse the parked bubble, not the empty reasoning node: its typewriter
      // would otherwise animate the replay from zero. Actions target the rerun.
      return { ...node, id: previous.id, messageId: previous.messageId, content };
    });
    if (!updated) return turn;
    changed = true;
    return { ...turn, nodes: nodes.filter(node => !consumed.has(node.id)) };
  });
  return changed ? { ...projection, turns } : projection;
}

function continueList(previous: string, incoming: string): string {
  const replay = incoming.trimStart();
  if (!previous || replay.startsWith(previous)) return incoming;
  const lines = previous.split(/\r?\n/);
  // Only align flat, consecutive lists. A stop can split even the next number.
  const last = lines.at(-1);
  if (last && String(lines.length).startsWith(last)) lines.pop();
  if (lines.length < 2 || !lines.every((line, i) => line === `${i + 1}.` || line.startsWith(`${i + 1}. `))) {
    return incoming;
  }
  if (previous.startsWith(replay)) return previous;
  const rerun = replay.split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, rerun.length); i++) {
    const marker = `${i + 1}. `;
    if (i === rerun.length - 1 && marker.startsWith(rerun[i])) return previous;
    if (!rerun[i].startsWith(marker)) return incoming;
  }
  if (rerun.length < lines.length) return previous;
  // Complete a cut line only if the model actually repeated its visible text.
  const index = lines.length - 1;
  if (rerun[index].startsWith(lines[index])) lines[index] = rerun[index];
  return [...lines, ...rerun.slice(lines.length)].join('\n');
}
