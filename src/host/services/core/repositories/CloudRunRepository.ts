// ============================================================================
// CloudRunRepository — 云端 run 账本持久行与准入事务（ADR-087 S1–S3）
// ============================================================================
// 同步 SQLite only（SessionDelegationRepository 形状）。时间戳一律是参数，
// 本层禁裸取当前时间（repositories grep 门）；真钟默认在 CloudRunLedger。
// 迁移合法性不在这一层：账本服务先按合同迁移表判，再用 from_state 做 CAS
// 落库，行更新与迁移记录写进同一个事务。
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import type { CloudRunState, CloudRunTrigger } from '../../../../shared/contract/cloudRun';
import { CLOUD_QUEUE_ETA_SAMPLE_LIMIT, estimateCloudQueueStarts } from './cloudQueueEta';

type SQLiteRow = Record<string, unknown>;

export interface CloudRunRecord {
  runId: string;
  accountId: string;
  sessionId: string;
  trigger: CloudRunTrigger;
  state: CloudRunState;
  workspaceId: string;
  workspaceStatus: string;
  workspacePath: string | null;
  retentionNoticeAt: number | null;
  retentionFinalNoticeAt: number | null;
  exportAvailable: boolean | null;
  workspaceCleanedAt: number | null;
  workspaceCleanedBy: string | null;
  lastCleanupAttemptAt: number | null;
  cleanupErrorClass: string | null;
  cleanupAttemptCount: number | null;
  nextCleanupRetryAt: number | null;
  cleanupExhaustedNotifiedAt: number | null;
  enqueuedSeq: number | null;
  requestJson: string | null;
  clientMessageId: string | null;
  channelDeliveryId: string | null;
  executionRunId: string | null;
  cancelRequestedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CloudRunTransitionRecord {
  seq: number;
  runId: string;
  fromState: CloudRunState;
  toState: CloudRunState;
  at: number;
}

export interface RegisteredCloudRunWorkspace {
  runId: string;
  workspacePath: string;
  startedAt: number;
  /** Earlier session-owned planned folder, not a registered/cleanable run directory. */
  predecessorPath: string | null;
  /** Relative entries observed in the seed, or null if preparation never finished. */
  seedEntries: string[] | null;
}

interface InsertCloudRunInput {
  runId: string;
  accountId: string;
  sessionId: string;
  trigger: CloudRunTrigger;
  workspaceId: string;
  state?: CloudRunState;
  enqueuedSeq?: number;
  requestJson?: string;
  clientMessageId?: string;
  channelDeliveryId?: string;
  now: number;
}

interface AdmitCloudRunInput extends InsertCloudRunInput {
  maxInFlight: number;
}

interface ApplyCloudRunTransitionInput {
  runId: string;
  fromState: CloudRunState;
  toState: CloudRunState;
  now: number;
}

function rowToRecord(row: SQLiteRow): CloudRunRecord {
  return {
    runId: String(row.run_id),
    accountId: String(row.account_id),
    sessionId: String(row.session_id),
    trigger: row.trigger as CloudRunTrigger,
    state: row.state as CloudRunState,
    workspaceId: String(row.workspace_id),
    workspaceStatus: String(row.workspace_status ?? 'active'),
    workspacePath: row.workspace_path == null ? null : String(row.workspace_path),
    retentionNoticeAt: row.retention_notice_at == null ? null : Number(row.retention_notice_at),
    retentionFinalNoticeAt: row.retention_final_notice_at == null ? null : Number(row.retention_final_notice_at),
    exportAvailable: row.export_available == null ? null : Boolean(row.export_available),
    workspaceCleanedAt: row.workspace_cleaned_at == null ? null : Number(row.workspace_cleaned_at),
    workspaceCleanedBy: row.workspace_cleaned_by == null ? null : String(row.workspace_cleaned_by),
    lastCleanupAttemptAt: row.last_cleanup_attempt_at == null ? null : Number(row.last_cleanup_attempt_at),
    cleanupErrorClass: row.cleanup_error_class == null ? null : String(row.cleanup_error_class),
    cleanupAttemptCount: row.cleanup_attempt_count == null ? null : Number(row.cleanup_attempt_count),
    nextCleanupRetryAt: row.next_cleanup_retry_at == null ? null : Number(row.next_cleanup_retry_at),
    cleanupExhaustedNotifiedAt: row.cleanup_exhausted_notified_at == null ? null : Number(row.cleanup_exhausted_notified_at),
    enqueuedSeq: row.enqueued_seq == null ? null : Number(row.enqueued_seq),
    requestJson: row.request_json == null ? null : String(row.request_json),
    clientMessageId: row.client_message_id == null ? null : String(row.client_message_id),
    channelDeliveryId: row.channel_delivery_id == null ? null : String(row.channel_delivery_id),
    executionRunId: row.execution_run_id == null ? null : String(row.execution_run_id),
    cancelRequestedAt: row.cancel_requested_at == null ? null : Number(row.cancel_requested_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * A channel row whose turn ended without a reply and has no cancellation can be reclaimed (ADR-087 delivery key),
 * including one a restart interrupted after its execution was bound. The reclaim clears that dead binding.
 */
function isReclaimableChannelRun(record: CloudRunRecord): boolean {
  return record.trigger === 'channel' && record.cancelRequestedAt === null
    && (record.state === 'interrupted' || record.state === 'abandoned');
}

function rowToTransition(row: SQLiteRow): CloudRunTransitionRecord {
  return {
    seq: Number(row.seq),
    runId: String(row.run_id),
    fromState: row.from_state as CloudRunState,
    toState: row.to_state as CloudRunState,
    at: Number(row.at),
  };
}

function resolveFirstRunningAt(
  state: CloudRunState,
  createdAt: number,
  firstFromState: string | null,
  latestFreshRunningAt: number | null,
): number | null {
  // Re-entries into running from a non-in-flight state (queued / interrupted / abandoned)
  // start a new execution attempt; ignore in-flight pause/resume (waiting-approval / waiting-reconnect).
  if (latestFreshRunningAt !== null) return latestFreshRunningAt;
  if (firstFromState === 'running') return createdAt;
  if (firstFromState === null && state === 'running') return createdAt;
  return null;
}

export class CloudRunRepository {
  constructor(
    private db: BetterSqlite3.Database,
    private checkBudget: (account: string, operation: string) => void,
  ) {}

  insertRun(input: InsertCloudRunInput): CloudRunRecord {
    this.db.prepare(
      `INSERT INTO cloud_runs (
        run_id, account_id, session_id, "trigger", state, workspace_id,
        enqueued_seq, request_json, client_message_id, channel_delivery_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.runId,
      input.accountId,
      input.sessionId,
      input.trigger,
      input.state ?? 'queued',
      input.workspaceId,
      input.enqueuedSeq ?? null,
      input.requestJson ?? null,
      input.clientMessageId ?? null,
      input.channelDeliveryId ?? null,
      input.now,
      input.now,
    );
    const created = this.getRun(input.runId);
    if (!created) throw new Error('cloud run insert did not persist');
    return created;
  }

  admitRun(input: AdmitCloudRunInput): {
    record: CloudRunRecord;
    duplicate: boolean;
    reclaimTransition?: CloudRunTransitionRecord;
  } {
    const admit = this.db.transaction(() => {
      // Channel delivery identity takes precedence over the client message key.
      if (input.channelDeliveryId) {
        const channelExisting = this.db.prepare(
          `SELECT * FROM cloud_runs
           WHERE account_id = ? AND channel_delivery_id = ?`,
        ).get(input.accountId, input.channelDeliveryId) as SQLiteRow | undefined;
        if (channelExisting) {
          const existing = rowToRecord(channelExisting);
          if (input.trigger !== 'channel' || !isReclaimableChannelRun(existing)) {
            return { record: existing, duplicate: true };
          }
          return { ...this.reclaimInTransaction(existing, input.maxInFlight, input.now), duplicate: false };
        }
      }
      if (input.clientMessageId) {
        const existing = this.findByClientMessage(input.accountId, input.sessionId, input.clientMessageId);
        if (existing) return { record: existing, duplicate: true };
      }
      this.checkBudget(input.accountId, 'admit');
      const record = this.insertRun({
        ...input,
        ...this.admissionSlot(input.accountId, input.sessionId, input.maxInFlight),
      });
      return { record, duplicate: false };
    });
    return admit.immediate();
  }

  /**
   * The reclaim a channel redelivery performs in admitRun, addressed by run ID for a turn the startup
   * sweep interrupted. Uses the row's own account; returns null when the row is no longer reclaimable.
   */
  reclaimChannelRun(runId: string, maxInFlight: number, now: number): {
    record: CloudRunRecord;
    reclaimTransition: CloudRunTransitionRecord;
  } | null {
    const reclaim = this.db.transaction(() => {
      const existing = this.getRun(runId);
      return existing && isReclaimableChannelRun(existing)
        ? this.reclaimInTransaction(existing, maxInFlight, now)
        : null;
    });
    return reclaim.immediate();
  }

  /** Account quota and same-session serialization decide running or queued; every admission takes the next sequence. */
  private admissionSlot(accountId: string, sessionId: string, maxInFlight: number): {
    state: CloudRunState;
    enqueuedSeq: number;
  } {
    const inFlight = this.countInFlight(accountId);
    const sessionConflict = this.db.prepare(
      `SELECT 1 FROM cloud_runs
       WHERE account_id = ? AND session_id = ?
         AND state IN ('queued', 'running', 'waiting-approval', 'waiting-reconnect')
       LIMIT 1`,
    ).get(accountId, sessionId);
    const sequence = this.db.prepare(
      'SELECT COALESCE(MAX(enqueued_seq), 0) + 1 AS next_seq FROM cloud_runs WHERE account_id = ?',
    ).get(accountId) as SQLiteRow;
    return {
      state: inFlight < maxInFlight && !sessionConflict ? 'running' : 'queued',
      enqueuedSeq: Number(sequence.next_seq),
    };
  }

  private reclaimInTransaction(existing: CloudRunRecord, maxInFlight: number, now: number): {
    record: CloudRunRecord;
    reclaimTransition: CloudRunTransitionRecord;
  } {
    this.checkBudget(existing.accountId, 'reclaim');
    const { state, enqueuedSeq } = this.admissionSlot(existing.accountId, existing.sessionId, maxInFlight);
    const result = this.db.prepare(
      `UPDATE cloud_runs SET state = ?, enqueued_seq = ?, updated_at = ?
       WHERE run_id = ? AND state = ?`,
    ).run(state, enqueuedSeq, now, existing.runId, existing.state);
    if (result.changes !== 1) throw new Error(`Cloud run ${existing.runId} reclaim did not apply`);
    // The restart killed that execution. Only a reclaim clears it (the set-once trigger allows NULL);
    // recorded usage stays with the run ID and the reclaiming turn binds its own execution before inference.
    if (existing.executionRunId !== null) {
      this.db.prepare('UPDATE cloud_runs SET execution_run_id = NULL WHERE run_id = ?').run(existing.runId);
    }
    const reclaimTransition = this.insertTransition({
      runId: existing.runId,
      fromState: existing.state,
      toState: state,
      now,
    });
    const record = this.getRun(existing.runId);
    if (!record) throw new Error(`Cloud run ${existing.runId} disappeared during reclaim`);
    return { record, reclaimTransition };
  }

  getRun(runId: string): CloudRunRecord | null {
    const row = this.db.prepare('SELECT * FROM cloud_runs WHERE run_id = ?').get(runId) as SQLiteRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  getRunForAccount(runId: string, accountId: string): CloudRunRecord | null {
    const row = this.db.prepare('SELECT * FROM cloud_runs WHERE run_id = ? AND account_id = ?').get(
      runId,
      accountId,
    ) as SQLiteRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  findByClientMessage(accountId: string, sessionId: string, clientMessageId: string): CloudRunRecord | null {
    const row = this.db.prepare(
      `SELECT * FROM cloud_runs
       WHERE account_id = ? AND session_id = ? AND client_message_id = ?`,
    ).get(accountId, sessionId, clientMessageId) as SQLiteRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  getQueuePosition(
    record: CloudRunRecord,
    now: number,
    maxInFlight: number,
    canPromote: (candidate: CloudRunRecord) => boolean = () => true,
  ): { queuePosition: number; ahead: number; estimatedStartAt?: number } | null {
    if (record.state !== 'queued' || record.enqueuedSeq === null) return null;
    const snapshot = this.queuedSnapshot(record.accountId, now, maxInFlight, canPromote);
    const match = snapshot.find((row) => row.runId === record.runId);
    if (!match) return null;
    return match.estimatedStartAt !== undefined
      ? { queuePosition: match.queuePosition, ahead: match.ahead, estimatedStartAt: match.estimatedStartAt }
      : { queuePosition: match.queuePosition, ahead: match.ahead };
  }

  queuedSnapshot(
    accountId: string,
    now: number,
    maxInFlight: number,
    canPromote: (candidate: CloudRunRecord) => boolean = () => true,
  ): Array<{ sessionId: string; runId: string; queuePosition: number; ahead: number; estimatedStartAt?: number }> {
    // Rank counts strictly earlier enqueue sequences, just like getQueuePosition.
    const rows = this.db.prepare(
      `SELECT *,
              RANK() OVER (ORDER BY enqueued_seq) AS queuePosition
       FROM cloud_runs
       WHERE account_id = ? AND state = 'queued' AND enqueued_seq IS NOT NULL
       ORDER BY enqueued_seq`,
    ).all(accountId) as Array<SQLiteRow & { queuePosition: number }>;
    if (rows.length === 0) return [];
    const queuedRecords = rows.map((row) => ({
      record: rowToRecord(row),
      queuePosition: Number(row.queuePosition),
    }));
    const estimates = this.estimateQueueStarts(
      accountId,
      now,
      maxInFlight,
      queuedRecords.map(({ record }) => ({
        runId: record.runId,
        sessionId: record.sessionId,
        promotable: record.requestJson !== null && canPromote(record),
      })),
    );
    return queuedRecords.map(({ record, queuePosition }) => {
      const estimatedStartAt = estimates.get(record.runId);
      const base = {
        sessionId: record.sessionId,
        runId: record.runId,
        queuePosition,
        ahead: queuePosition - 1,
      };
      return estimatedStartAt !== undefined ? { ...base, estimatedStartAt } : base;
    });
  }

  private estimateQueueStarts(
    accountId: string,
    now: number,
    maxInFlight: number,
    queuedRows: ReadonlyArray<{ runId: string; sessionId: string; promotable: boolean }>,
  ): Map<string, number> {
    const completedRows = this.db.prepare(
      `SELECT
         r.created_at AS createdAt,
         s.at AS succeededAt,
         (
           SELECT t.from_state
           FROM cloud_run_transitions t
           WHERE t.run_id = r.run_id
           ORDER BY t.seq ASC
           LIMIT 1
         ) AS firstFromState,
         (
           SELECT t.at
           FROM cloud_run_transitions t
           WHERE t.run_id = r.run_id
             AND t.to_state = 'running'
             AND t.from_state NOT IN ('waiting-approval', 'waiting-reconnect')
           ORDER BY t.seq DESC
           LIMIT 1
         ) AS latestFreshRunningAt
       FROM cloud_runs r
       JOIN cloud_run_transitions s ON s.seq = (
         SELECT t.seq
         FROM cloud_run_transitions t
         WHERE t.run_id = r.run_id AND t.to_state = 'succeeded'
         ORDER BY t.seq DESC
         LIMIT 1
       )
       WHERE r.account_id = ? AND r.state = 'succeeded'
       ORDER BY s.at DESC, s.seq DESC
       LIMIT ?`,
    ).all(accountId, CLOUD_QUEUE_ETA_SAMPLE_LIMIT) as Array<{
      createdAt: number;
      succeededAt: number;
      firstFromState: string | null;
      latestFreshRunningAt: number | null;
    }>;

    const completedDurationsMs: number[] = [];
    for (const row of completedRows) {
      const firstRunningAt = resolveFirstRunningAt(
        'succeeded',
        Number(row.createdAt),
        row.firstFromState,
        row.latestFreshRunningAt === null ? null : Number(row.latestFreshRunningAt),
      );
      if (firstRunningAt !== null) {
        completedDurationsMs.push(Number(row.succeededAt) - firstRunningAt);
      }
    }

    const inFlightRows = this.db.prepare(
      `SELECT
         r.session_id AS sessionId,
         r.state AS state,
         r.created_at AS createdAt,
         (
           SELECT t.from_state
           FROM cloud_run_transitions t
           WHERE t.run_id = r.run_id
           ORDER BY t.seq ASC
           LIMIT 1
         ) AS firstFromState,
         (
           SELECT t.at
           FROM cloud_run_transitions t
           WHERE t.run_id = r.run_id
             AND t.to_state = 'running'
             AND t.from_state NOT IN ('waiting-approval', 'waiting-reconnect')
           ORDER BY t.seq DESC
           LIMIT 1
         ) AS latestFreshRunningAt
       FROM cloud_runs r
       WHERE r.account_id = ?
         AND r.state IN ('running', 'waiting-approval', 'waiting-reconnect')`,
    ).all(accountId) as Array<{
      sessionId: string;
      state: CloudRunState;
      createdAt: number;
      firstFromState: string | null;
      latestFreshRunningAt: number | null;
    }>;

    return estimateCloudQueueStarts({
      now,
      maxInFlight,
      completedDurationsMs,
      inFlightRuns: inFlightRows.map((row) => ({
        sessionId: row.sessionId,
        state: row.state,
        firstRunningAt: resolveFirstRunningAt(
          row.state,
          Number(row.createdAt),
          row.firstFromState,
          row.latestFreshRunningAt === null ? null : Number(row.latestFreshRunningAt),
        ),
      })),
      queuedRuns: queuedRows,
    });
  }

  countInFlight(accountId: string): number {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS total FROM cloud_runs
       WHERE account_id = ? AND state IN ('running', 'waiting-approval', 'waiting-reconnect')`,
    ).get(accountId) as SQLiteRow;
    return Number(row.total ?? 0);
  }

  listInFlightRuns(): CloudRunRecord[] {
    const rows = this.db.prepare(
      `SELECT * FROM cloud_runs
       WHERE state IN ('running', 'waiting-approval', 'waiting-reconnect')
       ORDER BY created_at ASC, run_id ASC`,
    ).all() as SQLiteRow[];
    return rows.map(rowToRecord);
  }

  listQueuedAccountIds(): string[] {
    const rows = this.db.prepare(
      `SELECT DISTINCT account_id FROM cloud_runs
       WHERE state = 'queued' AND request_json IS NOT NULL AND enqueued_seq IS NOT NULL`,
    ).all() as SQLiteRow[];
    return rows.map((row) => String(row.account_id));
  }

  bindExecutionRunId(runId: string, executionRunId: string, now: number): CloudRunRecord {
    this.db.prepare(
      'UPDATE cloud_runs SET execution_run_id = ?, updated_at = ? WHERE run_id = ? AND execution_run_id IS NULL',
    ).run(executionRunId, now, runId);
    const updated = this.getRun(runId);
    if (updated?.executionRunId !== executionRunId) {
      throw new Error(`Cloud run ${runId} already has a different execution run id`);
    }
    return updated;
  }

  setWorkspacePath(runId: string, workspacePath: string, now: number, predecessorPath?: string): CloudRunRecord {
    const trimmed = workspacePath.trim();
    if (!trimmed) {
      throw new Error(`Cloud run ${runId} workspace path must be non-empty`);
    }
    this.db.prepare(
      `UPDATE cloud_runs SET workspace_path = ?, workspace_predecessor_path = ?, updated_at = ?
       WHERE run_id = ? AND state = 'running' AND workspace_path IS NULL`,
    ).run(trimmed, predecessorPath ?? null, now, runId);
    const updated = this.getRun(runId);
    if (!updated) throw new Error(`Unknown cloud run: ${runId}`);
    if (updated.workspacePath === null) throw new Error(`Cloud run ${runId} is not running`);
    if (updated.workspacePath !== trimmed) {
      throw new Error(`Cloud run ${runId} already has a different workspace path`);
    }
    return updated;
  }

  recordWorkspaceSeed(runId: string, entries: ReadonlySet<string>): void {
    const { changes } = this.db.prepare(
      `UPDATE cloud_runs SET workspace_seed_entries_json = ?
       WHERE run_id = ? AND workspace_path IS NOT NULL AND workspace_seed_entries_json IS NULL`,
    ).run(JSON.stringify([...entries]), runId);
    if (changes !== 1) throw new Error(`Cloud run ${runId} cannot record its workspace seed`);
  }

  listSessionWorkspaces(accountId: string, sessionId: string): RegisteredCloudRunWorkspace[] {
    const rows = this.db.prepare(
      `SELECT
         r.run_id AS runId,
         r.workspace_path AS workspacePath,
         r.workspace_predecessor_path AS predecessorPath,
         r.workspace_seed_entries_json AS seedEntriesJson,
         COALESCE((
           SELECT t.at FROM cloud_run_transitions t
           WHERE t.run_id = r.run_id AND t.to_state = 'running'
           ORDER BY t.seq ASC LIMIT 1
         ), r.created_at) AS startedAt
       FROM cloud_runs r
       WHERE r.account_id = ? AND r.session_id = ? AND r.workspace_path IS NOT NULL
       ORDER BY startedAt ASC, r.rowid ASC`,
    ).all(accountId, sessionId) as Array<{
      runId: string;
      workspacePath: string;
      predecessorPath: string | null;
      seedEntriesJson: string | null;
      startedAt: number;
    }>;
    return rows.map(({ runId, workspacePath, predecessorPath, seedEntriesJson, startedAt }) => ({
      runId,
      workspacePath,
      predecessorPath,
      startedAt,
      seedEntries: seedEntriesJson === null ? null : JSON.parse(seedEntriesJson) as string[],
    }));
  }

  listWorkspacePaths(): string[] {
    return (this.db.prepare(
      'SELECT DISTINCT workspace_path AS workspacePath FROM cloud_runs WHERE workspace_path IS NOT NULL',
    ).all() as Array<{ workspacePath: string }>).map((row) => row.workspacePath);
  }

  requestCancel(runId: string, now: number): CloudRunRecord {
    this.db.prepare(
      `UPDATE cloud_runs SET cancel_requested_at = ?, updated_at = ?
       WHERE run_id = ? AND cancel_requested_at IS NULL`,
    ).run(now, now, runId);
    const updated = this.getRun(runId);
    if (!updated) throw new Error(`Unknown cloud run: ${runId}`);
    return updated;
  }

  promoteNext(
    accountId: string,
    maxInFlight: number,
    now: number,
    canPromote: (record: CloudRunRecord) => boolean,
  ): {
    record: CloudRunRecord;
    transition: CloudRunTransitionRecord;
  } | null {
    const promote = this.db.transaction((): {
      record: CloudRunRecord;
      transition: CloudRunTransitionRecord;
    } | null => {
      if (this.countInFlight(accountId) >= maxInFlight) return null;
      const candidates = this.db.prepare(
        `SELECT * FROM cloud_runs
         WHERE account_id = ? AND state = 'queued'
           AND request_json IS NOT NULL AND enqueued_seq IS NOT NULL
         ORDER BY enqueued_seq ASC`,
      ).all(accountId) as SQLiteRow[];
      for (const row of candidates) {
        const candidate = rowToRecord(row);
        const sessionConflict = this.db.prepare(
          `SELECT 1 FROM cloud_runs
           WHERE account_id = ? AND session_id = ? AND run_id != ?
             AND (state IN ('running', 'waiting-approval', 'waiting-reconnect')
               OR (state = 'queued' AND enqueued_seq < ?))
           LIMIT 1`,
        ).get(accountId, candidate.sessionId, candidate.runId, candidate.enqueuedSeq);
        if (sessionConflict || !canPromote(candidate)) continue;
        this.checkBudget(accountId, 'promoteNext');
        const transition = this.applyTransitionInTransaction({
          runId: candidate.runId,
          fromState: 'queued',
          toState: 'running',
          now,
        });
        const record = this.getRun(candidate.runId);
        if (!record) throw new Error(`Cloud run ${candidate.runId} disappeared during promotion`);
        return { record, transition };
      }
      return null;
    });
    return promote.immediate();
  }

  countRuns(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM cloud_runs').get() as SQLiteRow;
    return Number(row.total ?? 0);
  }

  /** 行更新 + 迁移记录同事务；from_state 不匹配（并发改写）即抛错回滚。 */
  applyTransition(input: ApplyCloudRunTransitionInput): CloudRunTransitionRecord {
    return this.db.transaction(() => this.applyTransitionInTransaction(input))();
  }

  private applyTransitionInTransaction(input: ApplyCloudRunTransitionInput): CloudRunTransitionRecord {
    const result = this.db
      .prepare('UPDATE cloud_runs SET state = ?, updated_at = ? WHERE run_id = ? AND state = ?')
      .run(input.toState, input.now, input.runId, input.fromState);
    if (result.changes !== 1) {
      throw new Error(
        `Cloud run ${input.runId} transition ${input.fromState} -> ${input.toState} did not apply; state moved concurrently`,
      );
    }
    return this.insertTransition(input);
  }

  private insertTransition(input: ApplyCloudRunTransitionInput): CloudRunTransitionRecord {
    const inserted = this.db
      .prepare('INSERT INTO cloud_run_transitions (run_id, from_state, to_state, at) VALUES (?, ?, ?, ?)')
      .run(input.runId, input.fromState, input.toState, input.now);
    return {
      seq: Number(inserted.lastInsertRowid),
      runId: input.runId,
      fromState: input.fromState,
      toState: input.toState,
      at: input.now,
    };
  }

  /** seq 全序；afterSeq 供重启后补读增量（ADR-087 失败模式：重启续听）。 */
  listTransitions(afterSeq = 0): CloudRunTransitionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM cloud_run_transitions WHERE seq > ? ORDER BY seq ASC')
      .all(afterSeq) as SQLiteRow[];
    return rows.map(rowToTransition);
  }
}
