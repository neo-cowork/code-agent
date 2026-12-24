// ============================================================================
// PendingApprovalRepository — ADR-010 #2
// ============================================================================
//
// 一张 `pending_approvals` 表统一持久化两类 gate 的待决请求。
// kind 列区分 plan / launch；payload_json 存完整序列化的 PlanSubmission /
// SwarmLaunchRequest 用于 hydrate 时回填 gate 的内存 Map。
//
// 写入路径要求 fire-and-forget 不阻塞主流程，外层 gate 在自身的 try/catch
// 里调用本 repo 的方法。本 repo 内部不做异步调度，只做同步 SQLite 操作。
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import type {
  PendingApprovalKind,
  PendingApprovalRecord,
  PendingApprovalStatus,
} from '../../../../shared/contract/pendingApproval';

type SQLiteRow = Record<string, unknown>;

function rowToRecord(row: SQLiteRow): PendingApprovalRecord {
  return {
    id: String(row.id),
    kind: row.kind as PendingApprovalKind,
    agentId: row.agent_id == null ? null : String(row.agent_id),
    agentName: row.agent_name == null ? null : String(row.agent_name),
    coordinatorId: row.coordinator_id == null ? null : String(row.coordinator_id),
    payloadJson: String(row.payload_json ?? ''),
    status: row.status as PendingApprovalStatus,
    submittedAt: Number(row.submitted_at) || 0,
    resolvedAt: row.resolved_at == null ? null : Number(row.resolved_at),
    feedback: row.feedback == null ? null : String(row.feedback),
  };
}

export interface InsertPendingApprovalInput {
  id: string;
  kind: PendingApprovalKind;
  agentId: string | null;
  agentName: string | null;
  coordinatorId: string | null;
  payload: unknown;
  submittedAt: number;
}

export interface ResolvePendingApprovalInput {
  id: string;
  status: Exclude<PendingApprovalStatus, 'pending'>;
  feedback: string | null;
  resolvedAt: number;
}

export class PendingApprovalRepository {
  constructor(private db: BetterSqlite3.Database) {}

  /** Read and fence the owning run in the same SQLite transaction as the card. */
  get ledger(): BetterSqlite3.Database {
    return this.db;
  }

  /**
   * 插入一条新的 pending 记录。
   * 同 id 已存在时（极少数 race / 同 process 内重启）覆盖旧行——上层不应
   * 依赖此行为做幂等，但需要保证 schema 的最终一致。
   */
  insert(input: InsertPendingApprovalInput): void {
    let payloadJson: string;
    try {
      payloadJson = JSON.stringify(input.payload ?? null);
    } catch {
      payloadJson = 'null';
    }

    this.db
      .prepare(
        `INSERT OR REPLACE INTO pending_approvals (
          id, kind, agent_id, agent_name, coordinator_id,
          payload_json, status, submitted_at, resolved_at, feedback
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL)`,
      )
      .run(
        input.id,
        input.kind,
        input.agentId,
        input.agentName,
        input.coordinatorId,
        payloadJson,
        input.submittedAt,
      );
  }

  /**
   * 把 pending 行收尾为 approved / rejected / orphaned。
   * 不存在或已 resolved 的 id 静默忽略，保持调用方的 fire-and-forget 语义。
   *
   * 返回受影响行数（`WHERE status='pending'` 守卫下的 UPDATE changes）：
   * B2 停车审批用它做 first-responder-wins 裁决——changes=0 表示该行已被
   * 抢答/过期/orphaned，第二个应答口据此静默 no-op，不二次 resolve 内存 Promise。
   */
  resolve(input: ResolvePendingApprovalInput): number {
    const info = this.db
      .prepare(
        `UPDATE pending_approvals
           SET status = ?, feedback = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(input.status, input.feedback, input.resolvedAt, input.id);
    return info.changes;
  }

  /**
   * 无人值守超时降级拒绝后的「批准并重跑这一步」原子认领：
   * 单条 UPDATE 校验 id + kind='tool_approval' + status='rejected' + feedback LIKE 'UNATTENDED_APPROVAL_TIMEOUT%'；
   * changes === 1 的调用方独占执行权，其余并发或重复点击得 0，保证至多执行一次。
   */
  claimTimedOutDenialForReplay(input: {
    id: string;
    feedback: string;
    resolvedAt: number;
  }): number {
    const info = this.db
      .prepare(
        `UPDATE pending_approvals
            SET status = 'approved', feedback = ?, resolved_at = ?
          WHERE id = ?
            AND kind = 'tool_approval'
            AND status = 'rejected'
            AND feedback LIKE 'UNATTENDED_APPROVAL_TIMEOUT%'`,
      )
      .run(input.feedback, input.resolvedAt, input.id);
    return info.changes;
  }

  /** The timer wins the original approval and creates its draft in the same SQLite transaction. */
  replaceTimedOutApprovalWithDraft(input: ResolvePendingApprovalInput, draft: InsertPendingApprovalInput): number {
    return this.db.transaction(() => {
      const changes = this.resolve(input);
      if (changes > 0) this.insert(draft);
      return changes;
    })();
  }

  /**
   * Remove a still-pending attended tool-approval mirror when its waiter is
   * withdrawn before execution. Unlike resolve(), this records neither an
   * approval nor a denial; parked approval rows must use resolve() instead.
   */
  deleteLiveToolApprovalMirror(id: string): number {
    return this.db
      .prepare(`DELETE FROM pending_approvals WHERE id = ? AND kind = 'tool_approval' AND status = 'pending'`)
      .run(id).changes;
  }

  /** Compare the payload too, so a send can only claim the exact version it read. */
  transitionOutboundDraft(
    expected: PendingApprovalRecord,
    status: PendingApprovalStatus,
    feedback: string,
    payloadJson: string,
    now: number,
  ): boolean {
    return this.db.prepare(`
      UPDATE pending_approvals SET status = ?, feedback = ?, payload_json = ?, resolved_at = ?
      WHERE kind = 'outbound_draft' AND id = ? AND status = ? AND payload_json = ? AND feedback IS ?
    `).run(status, feedback, payloadJson, status === 'pending' ? null : now,
      expected.id, expected.status, expected.payloadJson, expected.feedback).changes === 1;
  }

  expireOutboundDrafts(cutoff: number, now: number): void {
    this.db.prepare(`
      UPDATE pending_approvals SET status = 'rejected', feedback = 'OUTBOUND_DRAFT_EXPIRED',
        payload_json = 'null', resolved_at = ?
      WHERE kind = 'outbound_draft' AND status = 'pending' AND submitted_at <= ?
    `).run(now, cutoff);
  }

  /** Verification happens before the irreversible send claim and can be reviewed again. */
  recoverOutboundDraftVerification(): void {
    this.db.prepare(`
      UPDATE pending_approvals SET status = 'pending', feedback = NULL, resolved_at = NULL
      WHERE kind = 'outbound_draft' AND status = 'approved' AND feedback GLOB 'OUTBOUND_DRAFT_VERIFYING:*'
    `).run();
  }

  private markPendingRowsAsOrphaned(whereClause: string, params: unknown[], now: number): PendingApprovalRecord[] {
    const before = this.db
      .prepare(`SELECT * FROM pending_approvals WHERE ${whereClause}`)
      .all(...params) as SQLiteRow[];

    if (before.length === 0) return [];

    this.db
      .prepare(
        `UPDATE pending_approvals
           SET status = 'orphaned', resolved_at = ?, feedback = 'Orphaned by process restart'
         WHERE ${whereClause}`,
      )
      .run(now, ...params);

    return before.map((row) =>
      rowToRecord({
        ...row,
        status: 'orphaned',
        resolved_at: now,
        feedback: 'Orphaned by process restart',
      }),
    );
  }

  /**
   * 上次进程崩溃后还卡在 pending 的行：启动 hydrate 时按 kind 标 orphaned
   * 并返回，避免 plan / launch 两类 gate 互相抢走对方的待决请求。
   */
  markPendingAsOrphaned(kind: PendingApprovalKind, now: number): PendingApprovalRecord[] {
    return this.markPendingRowsAsOrphaned(`kind = ? AND status = 'pending'`, [kind], now);
  }

  /**
   * 停车审批的宿主 Promise 无法跨进程恢复，启动时直接 fail-closed 收尾。
   * keepIds 里的行不动（N-PARKED-APPROVAL-SURVIVE-RESTART-RESUME：跨重启幸存的
   * tool_approval 保持 pending，批准走台账单发执行器）。
   */
  rejectPendingAfterRestart(kind: PendingApprovalKind, now: number, keepIds: string[] = []): PendingApprovalRecord[] {
    const before = this.db
      .prepare(`SELECT * FROM pending_approvals WHERE kind = ? AND status IN ('pending', 'orphaned')`)
      .all(kind) as SQLiteRow[];
    const toReject = before.filter((row) => !keepIds.includes(String(row.id)));
    if (toReject.length === 0) return [];

    const feedback = 'Auto-rejected after process restart: owning run is no longer alive';
    const placeholders = toReject.map(() => '?').join(', ');
    this.db
      .prepare(
        `UPDATE pending_approvals
         SET status = 'rejected', resolved_at = ?, feedback = ?
         WHERE kind = ? AND status IN ('pending', 'orphaned') AND id IN (${placeholders})`,
      )
      .run(now, feedback, kind, ...toReject.map((row) => String(row.id)));

    return toReject.map((row) => rowToRecord({
      ...row,
      status: 'rejected',
      resolved_at: now,
      feedback,
    }));
  }

  /**
   * 仅保留给维护工具 / 旧测试路径。业务 hydrate 必须使用 markPendingAsOrphaned。
   */
  markAllPendingAsOrphaned(now: number): PendingApprovalRecord[] {
    return this.markPendingRowsAsOrphaned(`status = 'pending'`, [], now);
  }

  listByKindAndStatus(
    kind: PendingApprovalKind,
    status: PendingApprovalStatus,
  ): PendingApprovalRecord[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM pending_approvals
             WHERE kind = ? AND status = ?
             ORDER BY submitted_at DESC`,
        )
        .all(kind, status) as SQLiteRow[]
    ).map(rowToRecord);
  }

  hasRecoveredQuestionDisposition(agentId: string, outcome?: 'handoff'): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM pending_approvals
      WHERE kind = 'user_question' AND agent_id = ? AND feedback IN ('handoff', ?)
      LIMIT 1
    `).get(agentId, outcome ?? 'dismissed'));
  }

  getById(id: string): PendingApprovalRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pending_approvals WHERE id = ?`)
      .get(id) as SQLiteRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  listLaunchRowsBySession(sessionId: string): PendingApprovalRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM pending_approvals
      WHERE kind = 'launch' AND status IN ('pending', 'approved', 'rejected')
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.sessionId') END = ?
      ORDER BY submitted_at DESC, id DESC
    `).all(sessionId) as SQLiteRow[];
    return rows.map(rowToRecord);
  }

  listClosedToolApprovalsWithPrefixStack(prefix: string): PendingApprovalRecord[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM pending_approvals
             WHERE kind = 'tool_approval' AND status != 'pending' AND payload_json LIKE ?
             ORDER BY submitted_at DESC`,
        )
        .all(`%${prefix}${prefix}%`) as SQLiteRow[]
    ).map(rowToRecord);
  }

  updatePayloadJson(id: string, payloadJson: string): void {
    this.db
      .prepare(`UPDATE pending_approvals SET payload_json = ? WHERE id = ?`)
      .run(payloadJson, id);
  }

  /**
   * 仅用于测试 / 维护工具，业务路径不应使用。
   */
  clearAll(): void {
    this.db.exec(`DELETE FROM pending_approvals`);
  }
}
