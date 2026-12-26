// ============================================================================
// CloudRunRetentionRepository — retention queries and workspace column updates
// ============================================================================
// Sync SQLite only. Every mutating method takes `now: number` as a parameter
// (defaults to wall time). Never updates `state`, `cloud_run_transitions`,
// queue (`enqueued_seq`), or budget (`cloud_budget` / `cloud_usage`) data.
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import type { CloudRunState } from '../../../../shared/contract/cloudRun';

type SQLiteRow = Record<string, unknown>;

export type CloudRunCleanupErrorClass = 'storage-unavailable' | 'permission' | 'partial' | 'other';
export type CloudRunCleanedBy = 'retention' | 'retry';

export interface CloudRunRetentionCandidate {
  runId: string;
  accountId: string;
  sessionId: string;
  state: CloudRunState;
  workspaceStatus: 'active' | 'cleanup_failed';
  workspacePath: string;
  retentionNoticeAt: number | null;
  retentionFinalNoticeAt: number | null;
  exportAvailable: number | null;
  lastCleanupAttemptAt: number | null;
  cleanupErrorClass: CloudRunCleanupErrorClass | null;
  cleanupAttemptCount: number;
  nextCleanupRetryAt: number | null;
  cleanupExhaustedNotifiedAt: number | null;
  terminalAt: number;
}

export interface SessionRetentionContext {
  exists: boolean;
  workingDirectory: string | null;
  lastUserMessageAt: number | null;
}

const TERMINAL_STATES_SQL = `'succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted', 'abandoned'`;
const NON_TERMINAL_STATES_SQL = `'queued', 'running', 'waiting-approval', 'waiting-reconnect'`;

const CANDIDATE_SELECT_SQL = `
  SELECT
    r.run_id,
    r.account_id,
    r.session_id,
    r.state,
    r.workspace_status,
    r.workspace_path,
    r.retention_notice_at,
    r.retention_final_notice_at,
    r.export_available,
    r.last_cleanup_attempt_at,
    r.cleanup_error_class,
    r.cleanup_attempt_count,
    r.next_cleanup_retry_at,
    r.cleanup_exhausted_notified_at,
    (
      SELECT t.at
      FROM cloud_run_transitions t
      WHERE t.run_id = r.run_id
        AND t.to_state = r.state
      ORDER BY t.seq DESC
      LIMIT 1
    ) AS terminal_at
  FROM cloud_runs r
`;

function rowToCandidate(row: SQLiteRow): CloudRunRetentionCandidate {
  return {
    runId: String(row.run_id),
    accountId: String(row.account_id),
    sessionId: String(row.session_id),
    state: row.state as CloudRunState,
    workspaceStatus: String(row.workspace_status) as 'active' | 'cleanup_failed',
    workspacePath: String(row.workspace_path),
    retentionNoticeAt: row.retention_notice_at == null ? null : Number(row.retention_notice_at),
    retentionFinalNoticeAt: row.retention_final_notice_at == null ? null : Number(row.retention_final_notice_at),
    exportAvailable: row.export_available == null ? null : Number(row.export_available),
    lastCleanupAttemptAt: row.last_cleanup_attempt_at == null ? null : Number(row.last_cleanup_attempt_at),
    cleanupErrorClass: row.cleanup_error_class == null ? null : (String(row.cleanup_error_class) as CloudRunCleanupErrorClass),
    cleanupAttemptCount: row.cleanup_attempt_count == null ? 0 : Number(row.cleanup_attempt_count),
    nextCleanupRetryAt: row.next_cleanup_retry_at == null ? null : Number(row.next_cleanup_retry_at),
    cleanupExhaustedNotifiedAt: row.cleanup_exhausted_notified_at == null ? null : Number(row.cleanup_exhausted_notified_at),
    terminalAt: row.terminal_at == null ? NaN : Number(row.terminal_at),
  };
}

export class CloudRunRetentionRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  listCandidates(): CloudRunRetentionCandidate[] {
    const rows = this.db.prepare(`
      ${CANDIDATE_SELECT_SQL}
      WHERE r.state IN (${TERMINAL_STATES_SQL})
        AND r.workspace_path IS NOT NULL
        AND TRIM(r.workspace_path) <> ''
        AND r.workspace_status IN ('active', 'cleanup_failed')
      ORDER BY r.created_at ASC, r.run_id ASC
    `).all() as SQLiteRow[];
    return rows.map(rowToCandidate);
  }

  getCandidate(runId: string): CloudRunRetentionCandidate | null {
    const row = this.db.prepare(`
      ${CANDIDATE_SELECT_SQL}
      WHERE r.run_id = ?
        AND r.state IN (${TERMINAL_STATES_SQL})
        AND r.workspace_path IS NOT NULL
        AND TRIM(r.workspace_path) <> ''
        AND r.workspace_status IN ('active', 'cleanup_failed')
    `).get(runId) as SQLiteRow | undefined;
    return row ? rowToCandidate(row) : null;
  }

  hasNonTerminalCloudRun(sessionId: string): boolean {
    const row = this.db.prepare(`
      SELECT 1 FROM cloud_runs
      WHERE session_id = ? AND state IN (${NON_TERMINAL_STATES_SQL})
      LIMIT 1
    `).get(sessionId);
    return row !== undefined;
  }

  getSessionRetentionContext(sessionId: string): SessionRetentionContext {
    const session = this.db.prepare(`
      SELECT working_directory
      FROM sessions
      WHERE id = ? AND is_deleted = 0
    `).get(sessionId) as SQLiteRow | undefined;
    if (!session) {
      return { exists: false, workingDirectory: null, lastUserMessageAt: null };
    }
    const lastUser = this.db.prepare(`
      SELECT MAX(timestamp) AS last_user_at
      FROM messages
      WHERE session_id = ? AND role = 'user' AND is_meta = 0 AND visibility = 'active'
    `).get(sessionId) as SQLiteRow | undefined;
    return {
      exists: true,
      workingDirectory: session.working_directory == null ? null : String(session.working_directory),
      lastUserMessageAt: lastUser?.last_user_at == null ? null : Number(lastUser.last_user_at),
    };
  }

  recordFirstNotice(runIds: readonly string[], now: number = Date.now()): void {
    const stmt = this.db.prepare(`
      UPDATE cloud_runs
      SET retention_notice_at = ?, retention_final_notice_at = NULL, updated_at = ?
      WHERE run_id = ?
    `);
    this.db.transaction(() => {
      for (const runId of runIds) {
        stmt.run(now, now, runId);
      }
    })();
  }

  recordFinalNotice(runIds: readonly string[], now: number = Date.now()): void {
    const stmt = this.db.prepare(`
      UPDATE cloud_runs
      SET retention_final_notice_at = ?, updated_at = ?
      WHERE run_id = ?
    `);
    this.db.transaction(() => {
      for (const runId of runIds) {
        stmt.run(now, now, runId);
      }
    })();
  }

  recordCleanupAttempt(runId: string, now: number = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_runs
      SET last_cleanup_attempt_at = ?, updated_at = ?
      WHERE run_id = ?
    `).run(now, now, runId);
  }

  markCleaned(runId: string, cleanedBy: CloudRunCleanedBy, now: number = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_runs
      SET workspace_status = 'cleaned',
          workspace_cleaned_at = ?,
          workspace_cleaned_by = ?,
          next_cleanup_retry_at = NULL,
          updated_at = ?
      WHERE run_id = ?
    `).run(now, cleanedBy, now, runId);
  }

  markLost(runId: string, now: number = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_runs
      SET workspace_status = 'lost',
          next_cleanup_retry_at = NULL,
          updated_at = ?
      WHERE run_id = ?
    `).run(now, runId);
  }

  recordCleanupFailure(
    runId: string,
    errorClass: CloudRunCleanupErrorClass,
    attemptCount: number,
    nextRetryAt: number | null,
    now: number = Date.now(),
  ): void {
    this.db.prepare(`
      UPDATE cloud_runs
      SET workspace_status = 'cleanup_failed',
          last_cleanup_attempt_at = ?,
          cleanup_error_class = ?,
          cleanup_attempt_count = ?,
          next_cleanup_retry_at = ?,
          updated_at = ?
      WHERE run_id = ?
    `).run(now, errorClass, attemptCount, nextRetryAt, now, runId);
  }

  recordCleanupExhaustedNotified(runId: string, now: number = Date.now()): void {
    this.db.prepare(`
      UPDATE cloud_runs
      SET cleanup_exhausted_notified_at = ?, updated_at = ?
      WHERE run_id = ?
    `).run(now, now, runId);
  }
}
