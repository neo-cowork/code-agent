import type { Message } from '@shared/contract';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { isToolInterruptionPlaceholder } from './toolExecutionPresentation';

function parkedSteps(nodes: readonly TraceNode[]) {
  return nodes.flatMap((node, index) => {
    const callId = node.metadata?.envAssist?.parkedToolCallId;
    if (!callId) return [];
    const call = nodes.slice(0, index).find(candidate => candidate.toolCall?.id === callId)?.toolCall;
    return call ? [{ call, index, node }] : [];
  });
}

/** Only the exact parked call yields to a successful continuation of its action in this turn. */
export function supersededEnvParkedCalls(nodes: readonly TraceNode[]): Set<string> {
  const superseded = new Set<string>();
  for (const { call, index } of parkedSteps(nodes)) {
    if ((call.result !== undefined || call.success !== undefined) && !isToolInterruptionPlaceholder(call.result)) continue;
    const continued = nodes.slice(index + 1).some(node => {
      const next = node.toolCall;
      return next?.id !== call.id && next?.name === call.name && next.success === true
        && next.args.action === call.args.action && next.args.calendar === call.args.calendar;
    });
    if (continued) superseded.add(call.id);
  }
  return superseded;
}

/**
 * The wait starts when the parked call was issued, not when the notice was written (the notice lands after the
 * OS dialog and its confirm window). The carrier may be absent from the trace (the parked row is dropped when
 * its result carries the env notice, or when only a recovery message carries the call), so look in raw messages too.
 */
function parkedCallIssuedAt(callId: string, node: TraceNode, index: number, turn: TraceTurn, messages: readonly Message[]): number {
  const stamps = [
    ...turn.nodes.slice(0, index).filter(candidate => candidate.toolCall?.id === callId).map(candidate => candidate.timestamp),
    ...messages.filter(message => message.role === 'assistant' && message.timestamp >= turn.startTime
      && message.toolCalls?.some(call => call.id === callId)).map(message => message.timestamp),
  ];
  const carrier = stamps.length ? Math.min(...stamps) : undefined;
  return Math.min(carrier ?? node.timestamp, node.timestamp);
}

export type ParkedSpan = readonly [start: number, end: number];

/**
 * Merged, non-overlapping parked wait intervals for this turn.
 * While a park is still open on a streaming turn (`turn.endTime === undefined`), its end stays unbounded
 * (`Infinity`) until a resumed message/node or resolved notice closes it, so live timers freeze during the park.
 */
export function envParkedSpans(turn: TraceTurn, messages: readonly Message[]): ParkedSpan[] {
  const endLimit = turn.endTime;
  const spans = turn.nodes.flatMap((node, index) => {
    const notice = node.metadata?.envAssist;
    const callId = notice?.parkedToolCallId;
    if (!callId) return [];
    // EventKit keeps the run active through the confirm window and publishes the card when it parks.
    const parkedAt = notice.class === 'perm_calendars'
      ? node.timestamp
      : parkedCallIssuedAt(callId, node, index, turn, messages);
    const start = Math.max(turn.startTime, parkedAt);
    const resumedToolMessage = messages.find(message => message.timestamp > node.timestamp
      && (endLimit === undefined || message.timestamp <= endLimit)
      && message.role === 'tool'
      && message.toolResults?.some(result => result.toolCallId === callId)
      && !message.metadata?.envAssist);
    const resumedAssistantMessage = messages.find(message => message.timestamp > node.timestamp
      && (endLimit === undefined || message.timestamp <= endLimit)
      && message.role === 'assistant'
      && !message.metadata?.envAssist);
    // A trace supplied without its raw history can still bound the wait by its first resumed node.
    const resumedNode = turn.nodes.slice(index + 1).find(candidate => candidate.timestamp > node.timestamp
      && (endLimit === undefined || candidate.timestamp <= endLimit)
      && !candidate.metadata?.envAssist && (candidate.type === 'assistant_text' || candidate.type === 'tool_call'));
    const resolvedAt = notice.phase === 'resolved'
      && typeof notice.updatedAt === 'number'
      && notice.updatedAt > node.timestamp
      ? notice.updatedAt
      : undefined;
    // A later reply after a resolved Calendar park must not stretch the wait past the known resolution time,
    // while earlier resume evidence and unknown resolution times keep their existing bounds.
    const resumedFallback = resumedAssistantMessage?.timestamp ?? resumedNode?.timestamp;
    const boundedFallback = notice.class === 'perm_calendars' && resolvedAt !== undefined
      ? (resumedFallback !== undefined ? Math.min(resumedFallback, resolvedAt) : resolvedAt)
      : (resumedFallback ?? resolvedAt);
    const resumedAt = resumedToolMessage && resumedAssistantMessage
      ? (resumedToolMessage.timestamp <= resumedAssistantMessage.timestamp
        ? resumedToolMessage.timestamp
        : boundedFallback)
      : (resumedToolMessage?.timestamp ?? boundedFallback);
    const rawEnd = resumedAt ?? (endLimit ?? Number.POSITIVE_INFINITY);
    const clampedEnd = endLimit === undefined ? rawEnd : Math.min(endLimit, rawEnd);
    return clampedEnd > start ? [[start, clampedEnd] as const] : [];
  }).sort((a, b) => a[0] - b[0]);

  const merged: Array<readonly [number, number]> = [];
  for (const [start, end] of spans) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], end)];
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/** Excludes only the portion of `spans` overlapping `[start, end]`. */
export function subtractParkedSpans(start: number, end: number, spans: readonly ParkedSpan[]): number {
  if (end <= start) return 0;
  let active = end - start;
  for (const [parkStart, parkEnd] of spans) {
    if (parkEnd <= start) continue;
    if (parkStart >= end) break;
    const overlapStart = Math.max(start, parkStart);
    const overlapEnd = Math.min(end, parkEnd);
    if (overlapEnd > overlapStart) active -= (overlapEnd - overlapStart);
  }
  return Math.max(0, active);
}

/** Message timestamps include recovery tool receipts, which have no standalone trace node. */
export function envParkedTurnDuration(turn: TraceTurn, messages: readonly Message[]): number | null {
  if (turn.endTime === undefined) return null;
  return subtractParkedSpans(turn.startTime, turn.endTime, envParkedSpans(turn, messages));
}
