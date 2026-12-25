import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { createLogger } from '../infra/logger';
import { SessionRepository } from '../core/repositories/SessionRepository';
import { PendingApprovalRepository } from '../core/repositories/PendingApprovalRepository';
import { classifyParkedToolApprovalForSurvival, parseParkedApprovalPayload } from '../../agent/parkedApprovalSurvival';
import type { WakeRecoveryData } from './roleWakeAutomation';
import type { RoleWakeResult } from '../../../shared/contract/roleAssets';
import type BetterSqlite3 from 'better-sqlite3';
import type { SessionAutomationConfig } from '../../../shared/contract/sessionAutomation';
import { parseLoopOwnerStamp, resolveLoopOwnerLiveness } from '../../loop/loopOwnership';
import { getDatabase } from '../core/databaseService';

type WakeRow = { id: string; config_json: string | null };

/** CLI and desktop share a DB. Only close wakes whose original owner is gone. */
export function markInterruptedRoleWakes(db: BetterSqlite3.Database | null = getDatabase().getDb(), now?: number): number {
  if (!db) return 0;
  const rows = db.prepare<[], WakeRow>(`
    SELECT id, config_json FROM session_automations
    WHERE type = 'role_wake' AND status = 'running'
  `).all();
  return settleDeadWakes(db, rows, now);
}

function settleDeadWakes(db: BetterSqlite3.Database, rows: WakeRow[], now?: number): number {
  if (!rows.length) return 0;
  const settle = db.prepare(`
    UPDATE session_automations SET status = 'failed', config_json = ?, updated_at = ?
    WHERE id = ? AND status = 'running' AND config_json IS ? AND type = 'role_wake'
  `);
  let count = 0;
  for (const row of rows) {
    const owner = parseLoopOwnerStamp(row.config_json);
    if (resolveLoopOwnerLiveness(owner) !== 'dead') continue;
    const config = JSON.parse(row.config_json ?? '{}') as SessionAutomationConfig;
    const recovery = config.wakeRecovery as WakeRecoveryData | undefined;
    if (recovery && !config.wakeClaim && hasRejoinableCard(db, row.id, now ?? Date.now())) continue;
    delete config.ownerProcess;
    delete config.wakeRecovery;
    config.interruptedByRestart = true;
    const changed = settle.run(JSON.stringify(config), now ?? Date.now(), row.id, row.config_json).changes;
    count += changed;
    if (changed && recovery?.executionId) finishWakeExecution(db, recovery.executionId, 'interrupted', now ?? Date.now());
  }
  return count;
}

function hasRejoinableCard(db: BetterSqlite3.Database, id: string, now: number): boolean {
  const sessionId = db.prepare<[string], { result_session_id: string }>(
    'SELECT result_session_id FROM session_automations WHERE id=?').get(id)?.result_session_id;
  if (!sessionId) return false;
  const approvals = new PendingApprovalRepository(db);
  const sessions = new SessionRepository(db);
  const session = sessions.getSession(sessionId);
  for (const row of approvals.listByKindAndStatus('tool_approval', 'pending')) {
    const payload = parseParkedApprovalPayload(row.payloadJson);
    if (payload?.sessionId !== sessionId) continue;
    const verdict = classifyParkedToolApprovalForSurvival({ db, payload, now,
      sessionOriginKind: 'cron', workingDirectory: session?.workingDirectory || null,
      messages: sessions.getMessages(sessionId) });
    if (verdict.survive && verdict.wake) return true;
    approvals.resolve({ id: row.id, status: 'rejected', resolvedAt: now,
      feedback: 'Auto-rejected after restart: ' + (verdict.survive ? 'run_ended_after_restart' : verdict.reason) });
  }
  return false;
}

export function finishWakeExecution(db: BetterSqlite3.Database, id: string | undefined,
  status: 'completed' | 'failed' | 'interrupted' | 'cancelled', now: number, result?: RoleWakeResult, error?: string, sessionId?: string): void {
  if (!id) return;
  const resolvedSessionId = result?.sessionId ?? sessionId ?? null;
  const row = db.prepare<[string, number, number, string | null, string | null, string | null, string], { job_id: string; duration: number | null }>(
    `UPDATE cron_executions SET status=?, completed_at=?, duration=?-started_at,
    session_id=COALESCE(?,session_id), result=?, error=COALESCE(?,error) WHERE id=? AND status='running'
    RETURNING job_id, duration`)
    .get(status, now, now, resolvedSessionId, result ? JSON.stringify(result) : null, error ?? null, id);
  if (!row) return;
  // The cron list caches executions in memory; a wake settled outside CronService must update that copy too.
  void import('../../cron/cronService').then(({ peekCronService }) => peekCronService()?.syncCachedExecutionSettlement(
    { id, jobId: row.job_id },
    { status, completedAt: now, duration: row.duration ?? undefined, sessionId: resolvedSessionId ?? undefined, result, error },
  )).catch((cause: unknown) => createLogger('WakeApproval').warn('Wake execution cache sync failed', { id, cause: String(cause) }));
}

export function hasPendingWake(roleId: string): boolean {
  const db = getDatabase().getDb();
  if (!db) return false;
  const rows = db.prepare<[string], WakeRow>(`SELECT id, config_json FROM session_automations
    WHERE type='role_wake' AND status='running'
    AND json_valid(config_json) AND json_extract(config_json,'$.roleId')=?
    AND json_extract(config_json,'$.trigger') IN ('cadence','event')
    AND json_extract(config_json,'$.ownerProcess.pid') > 0
    AND json_extract(config_json,'$.wakeRecovery.startedAt') IS NOT NULL`).all(roleId);
  // A CLI owner may have exited since desktop startup. A live owner, a
  // rejoinable card or a concurrent claim (lost compare-and-set) still blocks.
  return settleDeadWakes(db, rows) < rows.length;
}

// Only restored approvals have lost their live timeout. Stop polling as soon
// as the card is claimed, the run ends or the database closes.
export function watchRestoredWake(repo: PendingApprovalRepository, requestId: string, runId: string, expiresAt: number): void {
  const db = repo.ledger;
  function check() {
    if (!db.open) return;
    try {
      markInterruptedRoleWakes(db);
      const row = repo.getById(requestId);
      if (row?.status === 'pending') return schedule();
      if (row?.feedback?.startsWith('Auto-rejected after restart:')) {
        const registry = getConfiguredApplicationRunRegistry();
        if (registry?.hasDurableOwner(runId)) {
          void registry.terminalRecoveredWaitingRun({ runId }, Date.now(), { abandonParked: true }).catch(error =>
            createLogger('WakeApproval').warn('Wake closure failed', { runId, error: String(error) }));
        }
      }
    } catch (error) {
      createLogger('WakeApproval').warn('Wake recheck failed', { runId, error });
      schedule();
    }
  }
  function schedule(): void {
    const delay = Math.min(INTERACTION_TIMEOUTS.WAKE_APPROVAL_RECHECK, Math.max(1000, expiresAt - Date.now()));
    setTimeout(check, delay).unref();
  }
  schedule();
}
