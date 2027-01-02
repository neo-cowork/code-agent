// ============================================================================
// Full arguments of file steps that timed out waiting for approval.
//
// The conversation keeps only the beginning and end of long file text, so a longer Write or Edit could be
// approved late but never run. Only that text is kept here, only for unattended runs, and only until the
// step is answered. Arguments the history changed for any other reason were redacted and stay redacted.
// ============================================================================

import type Database from 'better-sqlite3';
import type { ToolApprovalPayload } from '../../shared/contract/pendingApproval';
import { sanitizeLargeTextToolArguments } from '../../shared/utils/browserComputerRedaction';
import { getPermissionModeManager } from '../permissions/modes';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { computeLedgerArgsSurvival } from './parkedApprovalSurvival';

const logger = createLogger('TimedOutStepArgs');
const ensuredDbs = new WeakSet<Database.Database>();

function ensureTable(db: Database.Database): void {
  if (ensuredDbs.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS timed_out_step_args (
    session_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, args_json TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, tool_call_id))`);
  ensuredDbs.add(db);
}

function warn(message: string, ids: Record<string, string>, error: unknown): void {
  logger.warn(message, { ...ids, error: error instanceof Error ? error.message : String(error) });
}

export function keepTimedOutStepArgs(input: {
  sessionId?: string;
  toolCallId?: string;
  tool: string;
  args: Record<string, unknown>;
  now?: number;
}): void {
  const { sessionId, toolCallId, tool, args } = input;
  if (!sessionId || !toolCallId || !getPermissionModeManager().isUnattendedApprovalDegrade(sessionId)) return;
  // The same object comes back for tools whose arguments are never shortened.
  if (sanitizeLargeTextToolArguments(tool, args) === args || computeLedgerArgsSurvival(tool, args).ledgerFaithful) return;
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    ensureTable(db);
    db.prepare('INSERT OR REPLACE INTO timed_out_step_args (session_id, tool_call_id, args_json, created_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, toolCallId, JSON.stringify(args), input.now ?? Date.now());
  } catch (error) {
    warn('Failed to keep the full arguments of a timed-out step', { sessionId, toolCallId }, error);
  }
}

/** The arguments to run for a timed-out step: undefined unless they are exactly what was put up for approval. */
export function readApprovedStepArgs(
  db: Database.Database | null,
  payload: Partial<ToolApprovalPayload> | null,
  ledgerArgs: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!payload?.tool || !payload.argsFingerprint || !payload.argsRef) return undefined;
  if (payload.ledgerFaithful === true) return ledgerArgs;
  if (!db) return undefined;
  const { sessionId, toolCallId } = payload.argsRef;
  try {
    ensureTable(db);
    const row = db.prepare('SELECT args_json FROM timed_out_step_args WHERE session_id = ? AND tool_call_id = ?')
      .get(sessionId, toolCallId) as { args_json: string } | undefined;
    if (!row) return undefined;
    const args = JSON.parse(row.args_json) as Record<string, unknown>;
    return computeLedgerArgsSurvival(payload.tool, args).argsFingerprint === payload.argsFingerprint ? args : undefined;
  } catch (error) {
    warn('Failed to read the full arguments of a timed-out step', { sessionId, toolCallId }, error);
    return undefined;
  }
}

/** Once the step is answered nothing needs its text any more. */
export function dropAnsweredStepArgs(db: Database.Database, approvalId: string): void {
  try {
    ensureTable(db);
    db.prepare(`DELETE FROM timed_out_step_args WHERE (session_id, tool_call_id) IN (
      SELECT json_extract(payload_json, '$.argsRef.sessionId'), json_extract(payload_json, '$.argsRef.toolCallId')
      FROM pending_approvals WHERE id = ?)`).run(approvalId);
  } catch (error) {
    warn('Failed to drop the arguments of an answered step', { approvalId }, error);
  }
}

/** A run whose record is gone can no longer be continued. */
export function dropOrphanedStepArgs(db: Database.Database): void {
  try {
    ensureTable(db);
    db.prepare(`DELETE FROM timed_out_step_args
      WHERE session_id NOT IN (SELECT session_id FROM cron_executions WHERE session_id IS NOT NULL)`).run();
  } catch (error) {
    warn('Failed to drop the arguments of removed runs', {}, error);
  }
}
