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

// Blank lines separate items in loose Markdown lists. Keep offsets into the
// original strings so neither the parked prefix nor the new tail is reformatted.
function listLines(text: string) {
  return Array.from(text.matchAll(/[^\r\n]+/g)).filter(match => match[0].trim());
}

function continueList(previous: string, incoming: string): string {
  const replay = incoming.trimStart();
  if (!previous || replay.startsWith(previous)) return incoming;
  // Exact replay can start with a heading or other non-list text.
  if (previous.startsWith(replay)) return previous;
  const lines = listLines(previous);
  // The model may repeat a Markdown heading verbatim but reword item one.
  // Keep offsets in the original strings when aligning the numbered bodies.
  const heading = lines[0]?.[0];
  const titled = heading && /^#{1,6}[ \t]+/.test(heading);
  if (titled) lines.shift();
  // Only align flat, consecutive lists. A stop can split even the next number.
  const last = lines.at(-1)?.[0];
  if (last && String(lines.length).startsWith(last)) lines.pop();
  if (lines.length < 2 || !lines.every(([line], i) => line === `${i + 1}.` || line.startsWith(`${i + 1}. `))) {
    return incoming;
  }
  const rerun = listLines(replay);
  if (titled && rerun.shift()?.[0] !== heading) return incoming;
  for (let i = 0; i < Math.min(lines.length, rerun.length); i++) {
    const marker = `${i + 1}. `;
    const line = rerun[i][0];
    if (i === rerun.length - 1 && marker.startsWith(line)) return previous;
    if (!line.startsWith(marker)) return incoming;
  }
  if (rerun.length < lines.length) return previous;
  const index = lines.length - 1;
  const parked = lines[index];
  const current = rerun[index];
  const end = parked.index + parked[0].length;
  if (end < previous.length && rerun.length === lines.length) return previous;
  // Complete a cut line only if the model actually repeated its visible text.
  const skip = current[0].startsWith(parked[0]) ? parked[0].length : current[0].length;
  return previous.slice(0, end) + replay.slice(current.index + skip);
}
