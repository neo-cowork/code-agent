import type { AgentEvent } from '../../shared/contract';
import { EventBatcher } from '../../host/agent/eventBatcher';
import { getApplicationRunRegistry } from '../../host/app/applicationRunRegistry';
import { registerActiveStreamBatchParticipant } from '../../host/session/activeStreamBatchRegistry';
import { executingBackgroundPrimaryRunId } from '../../host/session/backgroundSettlementHold';
import {
  getWebStreamEpoch,
  nextWebAgentEventSeq,
  resetWebAgentEventSequencesForTests,
} from './agentStreamCursor';

const activeSSEBatcherCleanupCallbacks = new Set<() => void>();

export type AgentRunSSEWriter = (event: string, data: unknown) => void;

export function attachSessionIdToAgentEventData(
  data: unknown,
  sessionId: string,
  seq: number,
): unknown {
  const envelope = { streamEpoch: getWebStreamEpoch(), sessionId, seq };
  if (Array.isArray(data)) {
    return { items: data, ...envelope };
  }
  if (data && typeof data === 'object') {
    return { ...data, ...envelope };
  }
  return envelope;
}

export function createAgentRunSSEBatcher(
  writeEvent: AgentRunSSEWriter,
  sessionId: string,
  runId?: string,
): {
  emit: (event: AgentEvent) => void;
  flush: () => void;
  destroy: () => void;
} {
  const explicitRunId = runId?.trim() || undefined;
  const initialRegistryRunId = explicitRunId
    ? undefined
    : getApplicationRunRegistry().getBySessionId(sessionId)?.context.runId;
  const batcher = new EventBatcher<AgentEvent>({
    flushInterval: 16,
    maxBatchSize: 50,
    onFlush: (events) => {
      for (const event of events) {
        writeEvent(event.type, attachSessionIdToAgentEventData(
          event.data,
          sessionId,
          nextWebAgentEventSeq(sessionId),
        ));
      }
    },
  });

  const unregister = registerActiveStreamBatchParticipant({
    matchesRun(target) {
      if (target.sessionId !== sessionId) return false;
      if (explicitRunId) return explicitRunId === target.runId;
      const registry = getApplicationRunRegistry();
      const foregroundRunId = registry.getBySessionId(sessionId)?.context.runId;
      if (initialRegistryRunId) {
        return initialRegistryRunId === target.runId && foregroundRunId === initialRegistryRunId;
      }
      return Boolean(
        (foregroundRunId && foregroundRunId === target.runId)
        || registry.get(target.runId)?.context.sessionId === sessionId
        || executingBackgroundPrimaryRunId(sessionId) === target.runId,
      );
    },
    seal() {
      batcher.sealMatching();
    },
    flush() {
      batcher.flush();
    },
  });
  const cleanup = (): void => {
    unregister();
    activeSSEBatcherCleanupCallbacks.delete(cleanup);
  };
  activeSSEBatcherCleanupCallbacks.add(cleanup);

  return {
    emit: (event) => batcher.emit(event),
    flush: () => batcher.flush(),
    destroy: () => {
      cleanup();
      batcher.destroy();
    },
  };
}

export function resetAgentRunSSESequencesForTests(): void {
  for (const cleanup of [...activeSSEBatcherCleanupCallbacks]) {
    cleanup();
  }
  resetWebAgentEventSequencesForTests();
}
