import * as fs from 'fs';
import * as path from 'path';

export interface ActiveStreamRunTarget {
  workspace?: string;
  sessionId: string;
  runId: string;
}

export interface ActiveStreamBatchParticipant {
  matchesRun(target: ActiveStreamRunTarget): boolean;
  /** Enforce a batch boundary so buffered chunks cannot coalesce across a published snapshot watermark. */
  seal?(target: ActiveStreamRunTarget): void;
  /** Flush pending stream batches for this active run before reading its recovery snapshot. */
  flush?(target: ActiveStreamRunTarget): void;
  /** Persist any newer emitted turn watermark + visible bytes before reading the recovery snapshot. */
  syncCaptureBeforeRead?(target: ActiveStreamRunTarget): void;
}

const participants = new Set<ActiveStreamBatchParticipant>();
const drainingRunKeys = new Set<string>();
const sealingRunKeys = new Set<string>();

export function normalizeSnapshotWorkspace(workingDir?: string): string | undefined {
  if (!workingDir) return undefined;
  try {
    return fs.realpathSync(path.resolve(workingDir));
  } catch {
    return path.resolve(workingDir);
  }
}

function normalizeTarget(target: ActiveStreamRunTarget): ActiveStreamRunTarget | null {
  const sessionId = target.sessionId.trim();
  const runId = target.runId.trim();
  if (!sessionId || !runId) return null;
  return {
    workspace: normalizeSnapshotWorkspace(target.workspace),
    sessionId,
    runId,
  };
}

export function registerActiveStreamBatchParticipant(participant: ActiveStreamBatchParticipant): () => void {
  participants.add(participant);
  return () => {
    participants.delete(participant);
  };
}

export function sealActiveRunStreamBatches(target: ActiveStreamRunTarget): void {
  const normalized = normalizeTarget(target);
  if (!normalized) return;
  const key = `${normalized.sessionId}:${normalized.runId}`;
  if (sealingRunKeys.has(key)) return;
  sealingRunKeys.add(key);
  try {
    for (const participant of [...participants]) {
      try {
        if (participant.matchesRun(normalized)) {
          participant.seal?.(normalized);
        }
      } catch {
        // Best effort: never fail inference or snapshot persistence on a batcher observer error.
      }
    }
  } finally {
    sealingRunKeys.delete(key);
  }
}

export function drainActiveRunStreamBeforeSnapshotRead(target: ActiveStreamRunTarget): void {
  const normalized = normalizeTarget(target);
  if (!normalized) return;
  const key = `${normalized.sessionId}:${normalized.runId}`;
  if (drainingRunKeys.has(key)) return;
  drainingRunKeys.add(key);
  try {
    const active = [...participants].filter((participant) => {
      try {
        return participant.matchesRun(normalized);
      } catch {
        return false;
      }
    });
    for (const participant of active) {
      try {
        participant.flush?.(normalized);
      } catch {
        // Best effort: continue to snapshot read even if a transport writer already closed.
      }
    }
    for (const participant of active) {
      try {
        participant.syncCaptureBeforeRead?.(normalized);
      } catch {
        // Best effort: fall back to the last persisted periodic snapshot on disk.
      }
    }
  } finally {
    drainingRunKeys.delete(key);
  }
}
