import type { AgentEvent, Message } from '../../../shared/contract';
import { isTerminalAgentError } from '../../../shared/utils/agentErrorClassification';
import { resolveStoredRunTerminalConclusion } from '../../task/runTerminalConclusion';
import { recordChatRevision } from './sessionItems';

type Authority = NonNullable<Parameters<typeof recordChatRevision>[5]>;

/**
 * Record what a web turn changed, unless it parked at a browser sign-in. The route settles a parked turn
 * the way it settles a finished one, but the user finishes that work in the browser: what the turn wrote
 * by then is still a draft.
 */
export function recordWebChatRevision(sessionId: string, runId: string, startedAt: number, parked: boolean, callIds: string[], authority?: Authority) {
  if (!parked) recordChatRevision(sessionId, runId, startedAt, undefined, callIds, authority);
}

interface TurnEvents {
  observeAgentEvents(observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void;
  whenAgentEventsSettled(sessionId: string): Promise<void>;
}

/**
 * Run one desktop turn, then record the delivered files its own tool calls changed.
 * A background run shares the session and can write or fail while the turn is open, and a failed
 * turn can still return normally. So neither the time window nor the return value decides.
 * `history` carries the calls a resumed turn finished before the restart.
 */
export async function withChatRevision(
  tasks: TurnEvents,
  turn: { sessionId: string; runId: string; startedAt: number; history?: Message[] },
  run: () => Promise<void>,
): Promise<void> {
  const { sessionId, runId, startedAt, history = [] } = turn;
  // Messages of a background run are stored in the same session, marked as meta.
  const calls = new Set(history.filter(message => !message.isMeta && message.timestamp >= startedAt)
    .flatMap(message => message.toolResults ?? []).filter(result => result.success).map(result => result.toolCallId));
  let unfinished = false;
  const stop = tasks.observeAgentEvents((id, event, taskId) => {
    if (id !== sessionId || taskId) return;
    if (event.type === 'tool_call_end' && event.data.success) calls.add(event.data.toolCallId);
    else if (event.type === 'agent_cancelled' || (event.type === 'error' && isTerminalAgentError(event.data))) unfinished = true;
  });
  try {
    await run();
    if (unfinished || !calls.size) return;
    await tasks.whenAgentEventsSettled(sessionId);
    const { status } = await resolveStoredRunTerminalConclusion(sessionId, runId);
    if (status !== 'error') recordChatRevision(sessionId, runId, startedAt, undefined, [...calls]);
  } finally {
    stop();
  }
}
