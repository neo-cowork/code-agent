// ============================================================================
// AgentWakeRepository — agent 自发挂起-续跑台账（self-wake）
// ============================================================================
// 只做同步 SQLite 读写，不做调度。到点判定与投递在 WakeService。
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import type {
  AgentWakeKind,
  AgentWakeRecord,
  AgentWakeStatus,
  CreateAgentWakeInput,
} from '../../../../shared/contract/agentWake';
import type { WorkbenchToolScope } from '../../../../shared/contract/conversationEnvelope';

type SQLiteRow = Record<string, unknown>;

function normalizeScopeIdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
  return ids.length > 0 ? ids : undefined;
}

/** 只保留 ID 列表（不含任何凭据或附加字段）；全空返回 undefined。 */
function sanitizeToolScope(scope: unknown): WorkbenchToolScope | undefined {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return undefined;
  const record = scope as Record<string, unknown>;
  const allowedSkillIds = normalizeScopeIdList(record.allowedSkillIds);
  const optInPersonalSkillIds = normalizeScopeIdList(record.optInPersonalSkillIds);
  const allowedConnectorIds = normalizeScopeIdList(record.allowedConnectorIds);
  const allowedMcpServerIds = normalizeScopeIdList(record.allowedMcpServerIds);
  if (!allowedSkillIds && !optInPersonalSkillIds && !allowedConnectorIds && !allowedMcpServerIds) {
    return undefined;
  }
  return {
    ...(allowedSkillIds ? { allowedSkillIds } : {}),
    ...(optInPersonalSkillIds ? { optInPersonalSkillIds } : {}),
    ...(allowedConnectorIds ? { allowedConnectorIds } : {}),
    ...(allowedMcpServerIds ? { allowedMcpServerIds } : {}),
  };
}

function parseToolScopeJson(raw: unknown): WorkbenchToolScope | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    return sanitizeToolScope(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function rowToRecord(row: SQLiteRow): AgentWakeRecord {
  const toolScope = parseToolScopeJson(row.tool_scope_json);
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    kind: row.kind as AgentWakeKind,
    dueAt: row.due_at == null ? null : Number(row.due_at),
    jobId: row.job_id == null ? null : String(row.job_id),
    eventName: row.event_name == null ? null : String(row.event_name),
    reason: String(row.reason ?? ''),
    ...(toolScope ? { toolScope } : {}),
    status: row.status as AgentWakeStatus,
    createdAt: Number(row.created_at) || 0,
    firedAt: row.fired_at == null ? null : Number(row.fired_at),
  };
}

export class AgentWakeRepository {
  constructor(private db: BetterSqlite3.Database) {}

  insert(input: CreateAgentWakeInput): AgentWakeRecord {
    const toolScope = sanitizeToolScope(input.toolScope);
    const toolScopeJson = toolScope ? JSON.stringify(toolScope) : null;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_wakes (
          id, session_id, kind, due_at, job_id, event_name, reason, tool_scope_json, status, created_at, fired_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.kind,
        input.dueAt ?? null,
        input.jobId ?? null,
        input.eventName ?? null,
        input.reason,
        toolScopeJson,
        input.createdAt,
      );
    return {
      id: input.id,
      sessionId: input.sessionId,
      kind: input.kind,
      dueAt: input.dueAt ?? null,
      jobId: input.jobId ?? null,
      eventName: input.eventName ?? null,
      reason: input.reason,
      ...(toolScope ? { toolScope } : {}),
      status: 'pending',
      createdAt: input.createdAt,
      firedAt: null,
    };
  }

  /** 该会话累计挂过多少次醒来（含已 fire 的）——配额按累计算，防重试风暴里的反复重挂。 */
  countBySession(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM agent_wakes WHERE session_id = ? AND status != 'cancelled'`)
      .get(sessionId) as SQLiteRow | undefined;
    return Number(row?.n) || 0;
  }

  listPending(): AgentWakeRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM agent_wakes WHERE status = 'pending' ORDER BY created_at ASC`)
      .all() as SQLiteRow[];
    return rows.map(rowToRecord);
  }

  /** 所有已到点的待投递醒来（含被会话忙碌延后而写入 due_at 的 job/event 醒来）。重启后过期照样返回。 */
  listDueWakes(now: number): AgentWakeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_wakes
         WHERE status = 'pending' AND due_at IS NOT NULL AND due_at <= ?
         ORDER BY due_at ASC`,
      )
      .all(now) as SQLiteRow[];
    return rows.map(rowToRecord);
  }

  /** 为已触发但尚未投递的 job/event 醒来写入 due_at，让后续 tick 持续重投。 */
  markDue(id: string, dueAt: number): number {
    return this.db
      .prepare(`UPDATE agent_wakes SET due_at = ? WHERE id = ? AND status = 'pending' AND due_at IS NULL`)
      .run(dueAt, id).changes;
  }

  listPendingByTrigger(kind: Extract<AgentWakeKind, 'job' | 'event'>, key: string): AgentWakeRecord[] {
    const column = kind === 'job' ? 'job_id' : 'event_name';
    const rows = this.db
      .prepare(`SELECT * FROM agent_wakes WHERE status = 'pending' AND kind = ? AND ${column} = ?`)
      .all(kind, key) as SQLiteRow[];
    return rows.map(rowToRecord);
  }

  /**
   * 标记已投递。返回受影响行数——0 表示这条已经被别处 fire 过了，调用方据此做幂等，
   * 别重复投递续跑（同一个 wake 送两次 = 同一句话说两遍）。
   */
  markFired(id: string, firedAt: number): number {
    return this.db
      .prepare(`UPDATE agent_wakes SET status = 'fired', fired_at = ? WHERE id = ? AND status = 'pending'`)
      .run(firedAt, id).changes;
  }

  cancelBySession(sessionId: string, kind?: AgentWakeKind): number {
    return this.db
      .prepare(`UPDATE agent_wakes SET status = 'cancelled' WHERE session_id = ? AND status = 'pending' AND (? IS NULL OR kind = ?)` )
      .run(sessionId, kind ?? null, kind ?? null).changes;
  }

  get(id: string): AgentWakeRecord | null {
    const row = this.db.prepare(`SELECT * FROM agent_wakes WHERE id = ?`).get(id) as SQLiteRow | undefined;
    return row ? rowToRecord(row) : null;
  }
}
