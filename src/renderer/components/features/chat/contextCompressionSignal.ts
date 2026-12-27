import type { ContextCompressionSignalData, Message } from '@shared/contract';
import type { TraceTurn } from '@shared/contract/trace';
import { generateMessageId } from '@shared/utils/id';

interface ContextCompressionSignalEnvelope {
  __contextCompressionSignal: ContextCompressionSignalData;
}

function encodeContextCompressionSignal(data: ContextCompressionSignalData): string {
  return JSON.stringify({ __contextCompressionSignal: data } satisfies ContextCompressionSignalEnvelope);
}

export function parseContextCompressionSignal(content: string): ContextCompressionSignalData | null {
  try {
    const parsed = JSON.parse(content) as Partial<ContextCompressionSignalEnvelope>;
    const data = parsed?.__contextCompressionSignal;
    if (!data || typeof data !== 'object' || typeof data.signalId !== 'string') return null;
    if (data.surface !== 'conversation' || typeof data.code !== 'string') return null;
    return data as ContextCompressionSignalData;
  } catch {
    return null;
  }
}

export function isContextCompressionSignalContent(content: string): boolean {
  return parseContextCompressionSignal(content) !== null;
}

/** "Cleaning up before continuing" no longer holds once the turn has failed. The error card says what happened. */
export function dropEndedRecoveryNotices(turns: TraceTurn[]): void {
  for (const turn of turns) {
    const failedAt = turn.nodes.findLastIndex((node) => node.metadata?.agentError);
    if (failedAt < 0) continue;
    turn.nodes = turn.nodes.filter((node, index) => index > failedAt
      || node.subtype !== 'context_compression_signal'
      || parseContextCompressionSignal(node.content)?.code !== 'overflow-recovery-started');
  }
}

export function buildContextCompressionSignalMessage(data: ContextCompressionSignalData): Message {
  return {
    id: generateMessageId(),
    role: 'system',
    source: 'system',
    content: encodeContextCompressionSignal(data),
    timestamp: data.timestamp,
  };
}
