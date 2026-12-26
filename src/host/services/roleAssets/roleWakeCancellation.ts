import type { Database } from 'better-sqlite3';
import type { AgentEvent } from '../../../shared/contract';
import { getRunInterruptCause, type RunEnvelope } from '../../../shared/contract/durableRun';
import type { SessionOrigin } from '../../../shared/contract/session';
import { roleWakeAutomationId } from '../../../shared/unattendedRunIdentity';
import { isWakeApprovalRun, wakeIdentity } from '../../agent/wakeRejoin';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import type { RunHandle } from '../../runtime/runContext';
import type { RunRehydrationPlan } from '../../runtime/durableRunStores';
import type { RunRegistry } from '../../runtime/runRegistry';
import type { TaskManager } from '../../task';
import { getDatabase } from '../core/databaseService';
import { getDaemonQuitIntent } from '../daemon/quitIntent';
import { createLogger } from '../infra/logger';

const logger = createLogger('RoleWakeCancellation');

const SETTLED_WAKE_STATUSES = new Set(['completed', 'pending_review', 'skipped', 'archived']);

/** True when the host is tearing down on "Stop and quit". */
export function isWakeShutdownCancellation(): boolean {
  return getDaemonQuitIntent() === 'stop';
}

function isCancelledEnvelope(envelope: RunEnvelope | null | undefined): boolean {
  if (!envelope) return false;
  if (envelope.status === 'cancelled' || envelope.terminal?.status === 'cancelled') return true;
  return envelope.status === 'waiting' && getRunInterruptCause(envelope) === 'user_stop';
}

function isEnvOrQuotaParkedEnvelope(envelope: RunEnvelope | null | undefined): boolean {
  if (envelope?.status !== 'waiting') return false;
  const cause = getRunInterruptCause(envelope);
  return cause === 'env_blocked' || cause === 'quota_wait';
}

function isCancellationAgentEvent(event: AgentEvent): boolean {
  if (event.type !== 'agent_cancelled') return false;
  const reason = (event.data as { reason?: unknown } | null | undefined)?.reason;
  return reason !== 'offline';
}

/**
 * Observes host-level cancellation state (terminal event, run handle, durable envelope)
 * for a wake run so cancellation never relies on matching persisted message text.
 */
export function createWakeRunCancellationTracker(input: {
  sessionId: string;
  runId?: string;
  taskManager?: Partial<Pick<TaskManager, 'observeAgentEvents'>>;
  runStartedAt: number;
}) {
  let eventCancelled = false;
  let observedHandle: RunHandle | undefined;
  const captureHandle = () => {
    if (observedHandle) return;
    const registry = getConfiguredApplicationRunRegistry();
    observedHandle = (input.runId ? registry?.get(input.runId) : undefined)
      ?? registry?.getBySessionId(input.sessionId);
  };
  const unsubscribe = input.taskManager?.observeAgentEvents?.((sessionId, event, taskId) => {
    if (sessionId !== input.sessionId || taskId) return;
    captureHandle();
    if (isCancellationAgentEvent(event)) eventCancelled = true;
  });

  return {
    observeCliEvent(event: AgentEvent): void {
      if (isCancellationAgentEvent(event)) eventCancelled = true;
    },
    dispose(): void {
      unsubscribe?.();
    },
    async resolve(): Promise<{ cancelled: boolean; runId?: string }> {
      captureHandle();
      const registry = getConfiguredApplicationRunRegistry();
      const handle = observedHandle
        ?? (input.runId ? registry?.get(input.runId) : undefined)
        ?? registry?.getBySessionId(input.sessionId);
      // A request can land after the conversation has already settled. Only the
      // reason accepted by the runtime is evidence of cancellation on the handle.
      const acceptedReason = handle?.acceptedCancelReason;
      const candidateRunId = input.runId
        ?? handle?.context.runId
        ?? registry?.findRecoveredWaitingRun({ sessionId: input.sessionId })?.runId;
      const liveEnvelope = candidateRunId ? registry?.getDurableEnvelope(candidateRunId) : undefined;
      let dbEnvelope: RunEnvelope | null = null;
      if (!liveEnvelope) {
        try {
          const dbService = getDatabase();
          if (dbService.isReady) {
            const repo = dbService.getDurableRunRepository();
            if (candidateRunId) {
              dbEnvelope = await repo.get(candidateRunId);
            } else {
              const latest = await repo.getLatestBySession(input.sessionId);
              if (latest && !latest.parentRunId && latest.createdAt >= input.runStartedAt - 1000) {
                dbEnvelope = latest;
              }
            }
          }
        } catch (error) {
          logger.warn('Failed to inspect durable envelope after wake run', {
            sessionId: input.sessionId,
            runId: candidateRunId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const envelope = liveEnvelope ?? dbEnvelope;
      const cancelled = acceptedReason !== 'time-limit'
        && envelope?.status !== 'completed'
        && !isEnvOrQuotaParkedEnvelope(envelope)
        && (eventCancelled || acceptedReason !== undefined || isCancelledEnvelope(envelope));
      return { cancelled, runId: candidateRunId ?? dbEnvelope?.runId };
    },
  };
}

/**
 * Ends an un-rejoinable wake's parked waiting root run as cancelled with an end time,
 * only when this process owns it, no active RunHandle exists, and the session and
 * wake-approval identity match.
 */
export async function closeOwnedWakeDurableRun(
  runId: string,
  sessionId: string,
  now = Date.now(),
): Promise<boolean> {
  const registry = getConfiguredApplicationRunRegistry();
  if (!registry?.hasDurableOwner(runId) || registry.get(runId)) return false;
  const envelope = registry.getDurableEnvelope(runId);
  if (envelope?.status !== 'waiting' || envelope.terminal || envelope.parentRunId || envelope.sessionId !== sessionId) {
    return false;
  }
  const db = getDatabase().isReady ? getDatabase().getDb() : null;
  if (db && !isWakeApprovalRun(db, sessionId, runId)) return false;
  try {
    return Boolean(await registry.terminalRecoveredWaitingRun({ runId, sessionId }, now, { abandonParked: true }));
  } catch (error) {
    logger.warn('Failed to close wake durable run', {
      runId,
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function hasPendingRejoinableWakeCard(db: Database, sessionId: string, runId: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM pending_approvals
    WHERE kind='tool_approval' AND status='pending' AND json_valid(payload_json)
      AND json_extract(payload_json,'$.nativeRunId')=?
      AND json_extract(payload_json,'$.sessionId')=? LIMIT 1`).get(runId, sessionId));
}

function isSettledBeforeLaterPark(db: Database, sessionId: string, runId: string, createdAt: number, settledAt: number): boolean {
  const earliest = db.prepare<[string], { run_id: string }>(`SELECT run_id FROM durable_runs
    WHERE session_id=? AND parent_run_id IS NULL
    ORDER BY created_at ASC, rowid ASC LIMIT 1`).get(sessionId);
  if (earliest?.run_id !== runId || createdAt > settledAt) return false;
  // Preserve runs that were manually continued or re-parked after the wake settled.
  const latestResumeOrPark = db.prepare<[string], { latest_at: number | null }>(`SELECT MAX(recorded_at) AS latest_at
    FROM durable_run_events
    WHERE run_id=? AND event_type IN ('manual_resume_requested', 'run_interrupted')`).get(runId);
  return latestResumeOrPark?.latest_at == null || latestResumeOrPark.latest_at <= settledAt;
}

function shouldCloseWakeDurableRunOnStartup(
  db: Database,
  sessionId: string,
  runId: string,
  envelope: RunEnvelope,
  checkpointState: unknown,
): boolean {
  const sessionRow = db.prepare<[string], { origin: string | null }>(
    'SELECT origin FROM sessions WHERE id = ?',
  ).get(sessionId);
  if (!sessionRow?.origin) return false;
  let origin: SessionOrigin | null;
  try {
    origin = JSON.parse(sessionRow.origin) as SessionOrigin;
  } catch {
    return false;
  }
  if (!wakeIdentity(origin)) return false;

  const automation = db.prepare<[string], {
    status: string;
    config_json: string | null;
    last_run_at: number | null;
    updated_at: number;
  }>(`SELECT status, config_json, last_run_at, updated_at FROM session_automations
    WHERE id = ? AND type = 'role_wake'`).get(roleWakeAutomationId(sessionId));

  let hasWakeClaim = false;
  if (automation?.config_json) {
    try {
      const config = JSON.parse(automation.config_json) as { wakeClaim?: unknown };
      hasWakeClaim = config.wakeClaim != null;
    } catch {
      hasWakeClaim = false;
    }
  }
  // Keep parked while the wake is still running with an approvable pending card.
  if (automation?.status === 'running' && !hasWakeClaim && hasPendingRejoinableWakeCard(db, sessionId, runId)) {
    return false;
  }
  // Any wake approval run (claimed approval or auto-rejected card) can never be Continued.
  if (isWakeApprovalRun(db, sessionId, runId)) return true;
  // An old build could settle the wake record as completed after a real user stop.
  // Without an approval, Continue can still use a checkpoint with a source message
  // (durableRunContinuation.ts); the record's status alone cannot revoke that path.
  if (checkpointState && typeof checkpointState === 'object' && 'sourceMessageId' in checkpointState
    && typeof checkpointState.sourceMessageId === 'string') return false;
  // Limit non-approval healing to user_stop so env_blocked/quota_wait keep recovery.
  if (automation && SETTLED_WAKE_STATUSES.has(automation.status) && getRunInterruptCause(envelope) === 'user_stop') {
    const settledAt = automation.last_run_at ?? automation.updated_at;
    return isSettledBeforeLaterPark(db, sessionId, runId, envelope.createdAt, settledAt);
  }
  return false;
}

/**
 * Startup closure for owned waiting wake runs that can no longer be rejoined
 * (rejected card or settled wake record, including rows left by older builds).
 * Leaves approvable wakes and ordinary stopped wakes untouched.
 */
export async function closeUnrejoinableWakeRuns(
  registry: RunRegistry,
  plans: readonly RunRehydrationPlan[],
  now = Date.now(),
): Promise<number> {
  let db: Database | null;
  try {
    const dbService = getDatabase();
    if (!dbService.isReady) return 0;
    db = dbService.getDb();
  } catch {
    return 0;
  }
  if (!db) return 0;

  let closed = 0;
  for (const plan of plans) {
    const { runId, sessionId, parentRunId } = plan.envelope;
    if (parentRunId || !registry.hasDurableOwner(runId) || registry.get(runId)) continue;
    const current = registry.getDurableEnvelope(runId);
    if (current?.status !== 'waiting' || current.terminal) continue;
    let shouldClose: boolean;
    try {
      shouldClose = shouldCloseWakeDurableRunOnStartup(db, sessionId, runId, current, registry.getDurableCheckpointState(runId));
    } catch (error) {
      logger.warn('Failed to evaluate wake durable run closure', {
        runId,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!shouldClose) continue;
    try {
      const settled = await registry.terminalRecoveredWaitingRun({ runId }, now, { abandonParked: true });
      if (settled) closed += 1;
    } catch (error) {
      logger.warn('Failed to close un-rejoinable wake durable run on startup', {
        runId,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return closed;
}

/** Returns the cancelled/interrupted terminal status when a role-wake action stopped early. */
export function wakeStoppedExecutionStatus(
  actionType: string,
  result: unknown,
): 'cancelled' | 'interrupted' | undefined {
  if (actionType !== 'role-wake' || !result || typeof result !== 'object' || !('status' in result)) {
    return undefined;
  }
  const status = (result as { status?: unknown }).status;
  return status === 'cancelled' || status === 'interrupted' ? status : undefined;
}
