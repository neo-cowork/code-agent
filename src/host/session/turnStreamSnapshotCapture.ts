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
  control?: { readonly isCancelled: boolean };
  turn?: {
    currentTurnId?: string;
    turnStartTime?: number;
    emittedDeltaContent?: string;
    emittedDeltaReasoning?: string;
    messageDeltaSeq?: number;
    streamSegment?: number;
    segmentBaseDeltaSeq?: number;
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
  const captureCreatedAt = Date.now();
  const readTurnAnchorTimestamp = (fallbackNow: number): number => {
    const startedAt = runtime.turn?.turnStartTime;
    return typeof startedAt === 'number' && startedAt > 0 ? startedAt : fallbackNow;
  };
  let boundTurnId = runtime.turn?.currentTurnId?.trim() ?? '';
  let turnAnchorTimestamp = readTurnAnchorTimestamp(captureCreatedAt);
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
  let lastPersistedStreamSegment = 0;
  let lastPersistedTimestamp = 0;
  let lastPersistedToolCallsJson = '[]';
  let settledFinal = false;

  const getVisibleTurnState = () => ({
    turnId: runtime.turn?.currentTurnId?.trim() ?? '',
    content: runtime.turn?.emittedDeltaContent ?? '',
    reasoning: runtime.turn?.emittedDeltaReasoning ?? '',
    deltaSeq: runtime.turn?.messageDeltaSeq ?? 0,
    streamSegment: runtime.turn?.streamSegment ?? 0,
    segmentBaseDeltaSeq: runtime.turn?.segmentBaseDeltaSeq ?? 0,
  });

  const syncBoundTurn = (activeTurnId: string): void => {
    if (activeTurnId && activeTurnId !== boundTurnId) {
      boundTurnId = activeTurnId;
      turnAnchorTimestamp = readTurnAnchorTimestamp(Date.now());
      lastPersistedTimestamp = 0;
      handler = createSnapshotHandler(buildIdentity(activeTurnId));
    }
  };

  const persistCurrentVisibleSnapshot = (timestamp: number): void => {
    const visible = getVisibleTurnState();
    const activeTurnId = visible.turnId || boundTurnId;
    syncBoundTurn(activeTurnId);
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
      streamSegment: visible.streamSegment,
      segmentBaseDeltaSeq: visible.segmentBaseDeltaSeq,
      toolCalls: lastRawToolCalls,
      estimatedTokens,
      timestamp,
      isFinal: false,
    });
    lastPersistedTurnId = activeTurnId;
    lastPersistedDeltaSeq = visible.deltaSeq;
    lastPersistedStreamSegment = visible.streamSegment;
    lastPersistedTimestamp = timestamp;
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
          if (settledFinal || runtime.control?.isCancelled) return;
          const visible = getVisibleTurnState();
          const activeTurnId = visible.turnId || boundTurnId;
          syncBoundTurn(activeTurnId);
          const toolCallsJson = JSON.stringify(lastRawToolCalls);
          // Refresh a published snapshot to the read boundary; only shown body text may create the first one.
          const hasProgress = lastPersistedDeltaSeq >= 0
            ? visible.deltaSeq > 0 || lastRawToolCalls.length > 0
            : visible.content.length > 0 || lastRawToolCalls.length > 0;
          const changedSincePersist = activeTurnId !== lastPersistedTurnId
            || visible.deltaSeq > lastPersistedDeltaSeq
            || visible.streamSegment !== lastPersistedStreamSegment
            || toolCallsJson !== lastPersistedToolCallsJson;
          if (hasProgress && changedSincePersist) {
            const anchoredTimestamp = lastPersistedTimestamp > 0
              ? lastPersistedTimestamp
              : readTurnAnchorTimestamp(turnAnchorTimestamp);
            persistCurrentVisibleSnapshot(anchoredTimestamp);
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
          streamSegment: visible.streamSegment,
          segmentBaseDeltaSeq: visible.segmentBaseDeltaSeq,
          isFinal: true,
        });
        return;
      }
      // After a cancel the Stop path has already marked (and reset) the turn; a late
      // abort flush must not overwrite that recovery snapshot with the cleared bytes.
      if (runtime.control?.isCancelled) return;
      persistCurrentVisibleSnapshot(rawSnapshot.timestamp);
    },
    dispose() {
      unregister();
    },
  };
}
