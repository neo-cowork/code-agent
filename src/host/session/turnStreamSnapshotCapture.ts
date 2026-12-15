import type { StreamSnapshot } from '../model/providers/sseStream';
import {
  normalizeSnapshotWorkspace,
  registerActiveStreamBatchParticipant,
  sealActiveRunStreamBatches,
} from './activeStreamBatchRegistry';
import { createSnapshotHandler, type StreamSnapshotIdentity } from './streamSnapshot';

export interface TurnStreamSnapshotRuntimeSource {
  sessionId?: string;
  runId?: string;
  workingDirectory?: string;
  turn?: {
    currentTurnId?: string;
    emittedDeltaContent?: string;
    emittedDeltaReasoning?: string;
    messageDeltaSeq?: number;
  };
}

/**
 * Captures the turn's renderer-visible bytes and their exact message_delta
 * watermark together, preventing raw provider accumulators (which can lead
 * buffered narration or sentence filters) from drifting ahead of deltaSeq.
 */
export function createTurnStreamSnapshotCapture(
  runtime: TurnStreamSnapshotRuntimeSource,
): {
  onSnapshot: (rawSnapshot: StreamSnapshot) => void;
  dispose: () => void;
} {
  const workspace = normalizeSnapshotWorkspace(runtime.workingDirectory || process.cwd());
  const sessionId = runtime.sessionId?.trim() ?? '';
  const runId = runtime.runId?.trim() ?? '';
  let boundTurnId = runtime.turn?.currentTurnId?.trim() ?? '';
  const buildIdentity = (turnId: string): StreamSnapshotIdentity => ({
    sessionId: runtime.sessionId ?? '',
    runId: runtime.runId ?? '',
    turnId,
    workingDir: runtime.workingDirectory,
  });
  let handler = createSnapshotHandler(buildIdentity(runtime.turn?.currentTurnId ?? ''));
  let lastRawToolCalls: StreamSnapshot['toolCalls'] = [];
  let lastEstimatedTokens = 0;
  let lastPersistedTurnId = '';
  let lastPersistedDeltaSeq = -1;
  let lastPersistedToolCallsJson = '[]';
  let settledFinal = false;

  const getVisibleTurnState = () => ({
    turnId: runtime.turn?.currentTurnId?.trim() ?? '',
    content: runtime.turn?.emittedDeltaContent ?? '',
    reasoning: runtime.turn?.emittedDeltaReasoning ?? '',
    deltaSeq: runtime.turn?.messageDeltaSeq ?? 0,
  });

  const persistCurrentVisibleSnapshot = (timestamp: number): void => {
    const visible = getVisibleTurnState();
    const activeTurnId = visible.turnId || boundTurnId;
    if (activeTurnId && activeTurnId !== boundTurnId) {
      boundTurnId = activeTurnId;
      handler = createSnapshotHandler(buildIdentity(activeTurnId));
    }
    if (sessionId && runId) {
      sealActiveRunStreamBatches({
        workspace,
        sessionId,
        runId,
      });
    }
    const estimatedTokens = Math.max(
      lastEstimatedTokens,
      Math.ceil((visible.content.length + visible.reasoning.length) / 4),
    );
    handler({
      content: visible.content,
      reasoning: visible.reasoning,
      deltaSeq: visible.deltaSeq,
      toolCalls: lastRawToolCalls,
      estimatedTokens,
      timestamp,
      isFinal: false,
    });
    lastPersistedTurnId = activeTurnId;
    lastPersistedDeltaSeq = visible.deltaSeq;
    lastPersistedToolCallsJson = JSON.stringify(lastRawToolCalls);
  };

  const unregister = sessionId && runId
    ? registerActiveStreamBatchParticipant({
        matchesRun(target) {
          if (settledFinal) return false;
          if (target.sessionId !== sessionId || target.runId !== runId) return false;
          if (target.workspace && workspace && target.workspace !== workspace) return false;
          return true;
        },
        syncCaptureBeforeRead() {
          if (settledFinal) return;
          const visible = getVisibleTurnState();
          const activeTurnId = visible.turnId || boundTurnId;
          const toolCallsJson = JSON.stringify(lastRawToolCalls);
          const hasProgress = visible.deltaSeq > 0 || lastRawToolCalls.length > 0;
          const changedSincePersist = activeTurnId !== lastPersistedTurnId
            || visible.deltaSeq > lastPersistedDeltaSeq
            || toolCallsJson !== lastPersistedToolCallsJson;
          if (hasProgress && changedSincePersist) {
            persistCurrentVisibleSnapshot(Date.now());
          }
        },
      })
    : () => {};

  return {
    onSnapshot(rawSnapshot: StreamSnapshot) {
      lastRawToolCalls = rawSnapshot.toolCalls;
      lastEstimatedTokens = rawSnapshot.estimatedTokens;
      if (rawSnapshot.isFinal) {
        settledFinal = true;
        const visible = getVisibleTurnState();
        handler({
          ...rawSnapshot,
          content: visible.content || rawSnapshot.content,
          reasoning: visible.reasoning || rawSnapshot.reasoning,
          deltaSeq: visible.deltaSeq,
          isFinal: true,
        });
        return;
      }
      persistCurrentVisibleSnapshot(rawSnapshot.timestamp);
    },
    dispose() {
      unregister();
    },
  };
}
