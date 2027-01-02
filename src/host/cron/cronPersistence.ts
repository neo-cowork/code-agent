import type { CronJobDefinition, CronJobExecution } from '../../shared/contract/cron';
import { IPC_CHANNELS } from '../../shared/ipc';
import { broadcastToRenderer } from '../platform/windowBridge';
import { getDatabase } from '../services/core/databaseService';
import { resolveCronEventActionMode } from '../../shared/cronEventActionMode';
import { readDeniedApprovalReplays } from '../../shared/cronDeniedApprovalReplay';
import { minimumIntervalSecondsForLocation } from './cronExecutionPolicy';
import {
  isRecord,
  normalizeCronExecutionRow,
  parseCronExecutionTrigger,
  parseCronPushNote,
  parseJsonValue,
  type CronExecutionRow,
} from './cronNormalizers';

/** 增量成本写的默认节流窗（毫秒）：突发模型调用至多每秒一写 + 一次尾随补写。 */
const CRON_COST_WRITE_THROTTLE_MS = 1_000;

/** 按会话查执行记录时每条 SQL 的 IN 参数个数（低于老版本 SQLite 的 999 个绑定参数上限）。 */
const SESSION_LOOKUP_BATCH_SIZE = 500;

export function upsertCronExecutionInMemory(
  executions: Map<string, CronJobExecution[]>,
  execution: CronJobExecution,
): void {
  const history = executions.get(execution.jobId) ?? [];
  const existingIndex = history.findIndex((item) => item.id === execution.id);
  if (existingIndex >= 0) history[existingIndex] = execution;
  else history.push(execution);
  executions.set(execution.jobId, history.slice(-100));
}

/**
 * 只改写已在内存窗口里的那一条执行的 result（原地改，持有该对象的收尾逻辑再落库也带着新结果）。
 * 不在窗口里的旧执行一律不碰缓存、绝不追加：内存历史的尾部就是「最近一次」，
 * 追加旧执行会让 limit=1 把它当成最新运行，并让连败计数在这条 completed 处断链。库是权威源。
 */
export function patchCachedCronExecutionResult(
  executions: Map<string, CronJobExecution[]>,
  execution: Pick<CronJobExecution, 'id' | 'jobId'>,
  result: unknown,
  status?: CronJobExecution['status'],
  cost?: number,
): void {
  const cached = executions.get(execution.jobId)?.find((item) => item.id === execution.id);
  if (!cached) return;
  cached.result = result;
  if (status !== undefined) cached.status = status;
  // A run that a late approval completed drops the unfinished marker; other notes (a failed push) stay.
  if (status === 'completed' && cached.error === 'cron_not_done') cached.error = undefined;
  if (cost !== undefined) cached.cost = cost;
}

/** 库外收口（如重启后恢复的醒来）改了执行行：把同一条缓存对齐，别让列表继续显示 running。 */
export function patchCachedCronExecutionSettlement(
  executions: Map<string, CronJobExecution[]>,
  execution: Pick<CronJobExecution, 'id' | 'jobId'>,
  patch: Pick<CronJobExecution, 'status' | 'completedAt' | 'duration' | 'sessionId' | 'result' | 'error'>,
): void {
  const cached = executions.get(execution.jobId)?.find((item) => item.id === execution.id);
  if (!cached) return;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) Object.assign(cached, { [key]: value });
  }
}

/**
 * 短缓存（任务列表 limit=1）盖不住请求的窗口时，与库里的页合并。
 * 同 id 保留内存对象：刚跑完、尚未落库，或 executeJob 还在原地改的那一条不能被库里的旧行换掉。
 * 不把合并结果写回内存历史——内存只做展示缓存，停用判定的连败计数直接查库。
 */
export function mergeCronExecutionWindow(
  cached: readonly CronJobExecution[],
  persisted: readonly CronJobExecution[],
  limit: number,
): CronJobExecution[] {
  const byId = new Map<string, CronJobExecution>();
  for (const row of persisted) byId.set(row.id, row);
  for (const row of cached) byId.set(row.id, row);
  const merged = [...byId.values()].sort((a, b) => {
    if (a.scheduledAt !== b.scheduledAt) return a.scheduledAt - b.scheduledAt;
    return (a.startedAt ?? 0) - (b.startedAt ?? 0);
  });
  return merged.slice(-limit);
}

function mapCronExecutionRows(rows: unknown[]): CronJobExecution[] {
  return rows.map(normalizeCronExecutionRow).filter((row): row is CronExecutionRow => row !== null).map((row) => ({
    id: row.id,
    jobId: row.job_id,
    runsOn: row.runs_on,
    sessionId: row.session_id || undefined,
    status: row.status,
    scheduledAt: row.scheduled_at,
    startedAt: row.started_at ?? undefined,
    completedAt: row.completed_at ?? undefined,
    duration: row.duration ?? undefined,
    result: parseJsonValue(row.result),
    error: row.error || undefined,
    retryAttempt: row.retry_attempt,
    exitCode: row.exit_code ?? undefined,
    trigger: parseCronExecutionTrigger(row.trigger_json),
    cost: row.cost_usd ?? undefined,
    ...(row.flat_fee === 1 ? { flatFee: true as const } : {}),
    pushNote: parseCronPushNote(row.push_note),
  }));
}

export async function saveCronJob(
  job: CronJobDefinition,
  cloudJobId?: string,
): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare(`
      INSERT INTO cron_jobs
      (id, name, description, schedule_type, schedule, action, runs_on, max_run_budget, max_runs, run_count, min_interval_seconds, result_channel, cloud_job_id, enabled, max_retries, retry_delay, timeout, tags, metadata, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        schedule_type = excluded.schedule_type,
        schedule = excluded.schedule,
        action = excluded.action,
        runs_on = excluded.runs_on,
        max_run_budget = excluded.max_run_budget,
        max_runs = excluded.max_runs,
        run_count = excluded.run_count,
        min_interval_seconds = excluded.min_interval_seconds,
        result_channel = excluded.result_channel,
        cloud_job_id = excluded.cloud_job_id,
        enabled = excluded.enabled,
        max_retries = excluded.max_retries,
        retry_delay = excluded.retry_delay,
        timeout = excluded.timeout,
        tags = excluded.tags,
        metadata = excluded.metadata,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at
    `).run(
      job.id, job.name, job.description || null,
      job.scheduleType, JSON.stringify(job.schedule), JSON.stringify(job.action),
      job.runsOn, job.maxRunBudget ?? null,
      job.maxRuns ?? null, job.runCount ?? 0,
      minimumIntervalSecondsForLocation(job.runsOn),
      job.resultChannel ?? null, cloudJobId ?? null,
      job.enabled ? 1 : 0, job.maxRetries || 0, job.retryDelay ?? null,
      (typeof job.timeout === 'number' && Number.isFinite(job.timeout) && job.timeout > 0 ? job.timeout : undefined) ?? null, job.tags ? JSON.stringify(job.tags) : null,
      job.metadata ? JSON.stringify(job.metadata) : '{}',
      job.createdAt, job.updatedAt,
    );
  } catch (error) {
    console.error('[CronService] Failed to save job to database:', error);
    return;
  }
  saveCronJobActionMode(job);
}

/**
 * 事件任务执行档单列窄写（N-TRIGGER-OBSERVE-MODE）：只有显式 auto 落 auto，其余 event 任务
 * 落 observe。单独一条语句而不并进上面的整行 upsert：action_mode 列
 * 万一没迁移成功，任务本身照常保存，读回时 NULL 按 observe 处理（fail-closed，只收窄）。
 */
function saveCronJobActionMode(job: CronJobDefinition): void {
  // 非 event 任务不写：读侧只对 event 任务解释该列；改回 event 时 carryEventActionMode 必给出值并写入。
  const mode = resolveCronEventActionMode(job);
  if (mode === null) return;
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare('UPDATE cron_jobs SET action_mode = ? WHERE id = ?').run(mode, job.id);
  } catch (error) {
    console.error('[CronService] Failed to save job action mode (event job reads back as observe):', error);
  }
}

/**
 * 只更新运行计数列（N-CRON-BUDGET-EXPOSE R1，PR#2208 ai-review Important）：
 * 次数结算每趟都要记数，走 saveCronJob 整行 upsert 会顺改 updated_at 造成无意义
 * churn；单列 UPDATE 不碰其它字段。与 saveCronJob 同款：落库失败只记日志，
 * 由内存计数继续撑着，不许把异常甩回 executeJob 的 finally。
 */
export async function updateCronJobRunCount(jobId: string, runCount: number): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare('UPDATE cron_jobs SET run_count = ? WHERE id = ?').run(runCount, jobId);
  } catch (error) {
    console.error('[CronService] Failed to update job run count:', error);
  }
}

export async function deleteCronJob(jobId: string): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare('DELETE FROM cron_jobs WHERE id = ?').run(jobId);
  } catch (error) {
    console.error('[CronService] Failed to delete job from database:', error);
  }
}

/**
 * A late approval can be answered before its run ends. That answer is on the stored row only, and the run's
 * own result knows nothing of it: saving over it would offer a declined step for approval again.
 */
function keepEarlyApprovalAnswers(execution: CronJobExecution): void {
  if (!isRecord(execution.result)) return;
  const stored = readDeniedApprovalReplays(loadCronExecutionById(execution.id)?.result);
  if (stored.length === 0) return;
  const answered = new Set(stored.map((replay) => replay.approvalId));
  const own = readDeniedApprovalReplays(execution.result).filter((replay) => !answered.has(replay.approvalId));
  execution.result = { ...execution.result, deniedApprovalReplays: [...own, ...stored] };
}

export async function saveCronExecution(execution: CronJobExecution, cloudManualRunId?: string, scheduledStart = false): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    keepEarlyApprovalAnswers(execution);
    const writeExecution = () => db.prepare(`
      INSERT OR REPLACE INTO cron_executions
      (id, job_id, session_id, status, scheduled_at, started_at, completed_at, duration, result, error, retry_attempt, exit_code, trigger_json, cost_usd, flat_fee, push_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      execution.id, execution.jobId, execution.sessionId || null, execution.status,
      execution.scheduledAt, execution.startedAt || null,
      execution.completedAt || null, execution.duration || null,
      execution.result ? JSON.stringify(execution.result) : null,
      execution.error || null, execution.retryAttempt,
      execution.exitCode || null,
      execution.trigger ? JSON.stringify(execution.trigger) : null,
      execution.cost ?? null,
      execution.flatFee ? 1 : null,
      execution.pushNote ?? null,
    );
    if (cloudManualRunId) {
      db.transaction(() => {
        writeExecution();
        db.prepare('INSERT OR REPLACE INTO cron_cloud_manual_runs (job_id, run_id, execution_id) VALUES (?, ?, ?)')
          .run(execution.jobId, cloudManualRunId, execution.id);
      })();
    } else {
      writeExecution();
    }
  } catch (error) {
    console.error('[CronService] Failed to save execution to database:', error);
    return;
  }

  const { sessionId, id: executionId, status } = execution;
  if (scheduledStart && status === 'running') {
    try {
      broadcastToRenderer(IPC_CHANNELS.CRON_EXECUTION_STARTED, { executionId, jobId: execution.jobId });
    } catch (error) {
      console.warn('[CronService] Failed to notify renderer of scheduled start:', error);
    }
  }
  if (!sessionId || status === 'running' || status === 'pending') return;
  try {
    broadcastToRenderer(IPC_CHANNELS.CRON_EXECUTION_SETTLED, { sessionId, executionId, status });
  } catch (error) {
    console.warn('[CronService] Failed to notify renderer of settled execution:', error);
  }
  void import('./cronApprovalContinuation')
    .then(({ onCronExecutionSettledForContinuations }) => onCronExecutionSettledForContinuations(execution))
    .catch((error) => {
      console.warn('[CronService] Failed to notify approval continuations of settled execution:', error);
    });
}

/** Atomically reserve the one outbound attempt for this run before calling the channel. */
export function reserveCronResultPush(execution: CronJobExecution): boolean {
  const db = getDatabase().getDb();
  if (!db) return false;
  // A local action can be done while its channel is still awaiting an ACK.
  // Commit both facts together. Already settled rows (cloud or replay) only need the note.
  const checkpoint = execution.completedAt == null
    && (execution.status === 'completed' || execution.status === 'incomplete');
  const now = Date.now();
  const values = checkpoint ? [
    execution.status, JSON.stringify(execution.result) ?? null, execution.sessionId ?? null,
    now, now - (execution.startedAt ?? now), execution.error ?? null, execution.retryAttempt,
    execution.cost ?? null, execution.flatFee ? 1 : null,
  ] : [];
  const reserved = db.prepare(`
    UPDATE cron_executions SET push_note = 'delivery-unconfirmed'
      ${checkpoint ? `, status = ?, result = ?, session_id = ?, completed_at = ?, duration = ?,
        error = ?, retry_attempt = ?, cost_usd = ?, flat_fee = ?` : ''}
    WHERE id = ? AND job_id = ?
      AND push_note IS NOT 'pushed' AND push_note IS NOT 'delivery-unconfirmed'
  `).run(...values, execution.id, execution.jobId).changes === 1;
  if (reserved && checkpoint) {
    execution.completedAt = now;
    execution.duration = now - (execution.startedAt ?? now);
  }
  return reserved;
}

/**
 * 运行中执行的增量成本窄写（N-CRON-RUN-LEDGER-VISIBLE-FU1）：计量器每记一笔真实
 * usage 就把增量累进仍处于 running 的执行行 cost_usd。此前成本只在 run 结束时写，
 * 进程被杀/挂死后 markInterruptedCronExecutions 只翻状态，账本是 dash——现在
 * 已发生的成本中途就落了库。约束：
 * - 只碰 cost_usd 一列，且 WHERE 限定 status='running'：收尾的整行写入（完成/失败/
 *   interrupted）天然赢过这里，迟到的尾随写也不会覆盖终态。
 * - 增量累加（COALESCE + delta）而非整额覆盖：同一条执行记录的重试链每趟一个计量器，
 *   各写各的增量，中途被杀不冲销前几趟已花的钱。
 * - 节流：至多每 throttleMs 一写 + 一次尾随补写，模型调用突发不会连打 SQLite；
 *   now 可注入（测试用），默认 Date.now（本文件在 src/host/cron，不受 repositories
 *   禁直接 Date.now 的约束）。
 */
export function createCronExecutionCostWriter(
  executionId: string,
  options?: { now?: () => number; throttleMs?: number },
): (costUsd: number) => void {
  const now = options?.now ?? Date.now;
  const throttleMs = options?.throttleMs ?? CRON_COST_WRITE_THROTTLE_MS;
  let meterTotalUsd = 0;
  let unflushedUsd = 0;
  let lastFlushAt = Number.NEGATIVE_INFINITY;
  let trailingTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    trailingTimer = null;
    lastFlushAt = now();
    const deltaUsd = unflushedUsd;
    unflushedUsd = 0;
    if (deltaUsd <= 0) return;
    try {
      const db = getDatabase().getDb();
      if (!db) return;
      db.prepare(`
        UPDATE cron_executions
        SET cost_usd = COALESCE(cost_usd, 0) + ?
        WHERE id = ? AND status = 'running'
      `).run(deltaUsd, executionId);
    } catch (error) {
      // 落库失败把增量还回去，等下一笔/尾随写补上；写库本身 best-effort，不外抛。
      unflushedUsd = deltaUsd + unflushedUsd;
      console.error('[CronService] Failed to persist incremental run cost:', error);
    }
  };

  return (costUsd: number): void => {
    if (!Number.isFinite(costUsd) || costUsd <= 0) return;
    const deltaUsd = Math.round((costUsd - meterTotalUsd) * 1e6) / 1e6;
    meterTotalUsd = costUsd;
    if (deltaUsd <= 0) return;
    unflushedUsd = Math.round((unflushedUsd + deltaUsd) * 1e6) / 1e6;
    const sinceLastFlush = now() - lastFlushAt;
    if (sinceLastFlush >= throttleMs) {
      if (trailingTimer !== null) clearTimeout(trailingTimer);
      flush();
      return;
    }
    if (trailingTimer !== null) return;
    trailingTimer = setTimeout(flush, Math.max(throttleMs - sinceLastFlush, 0));
    // 尾随写不拖住进程退出（Node Timeout 才有 unref；别处运行时兜底）。
    (trailingTimer as { unref?: () => void }).unref?.();
  };
}

/** 单任务执行历史（倒序取 limit 后翻回时间正序）。 */
export function loadCronExecutionsByJob(jobId: string, limit: number): CronJobExecution[] {
  try {
    const db = getDatabase().getDb();
    if (!db) {
      console.warn('[CronService] Failed to load executions from database: database unavailable');
      return [];
    }
    const rows = db.prepare(`
      SELECT cron_executions.*, cron_jobs.runs_on AS runs_on
      FROM cron_executions
      JOIN cron_jobs ON cron_jobs.id = cron_executions.job_id
      WHERE cron_executions.job_id = ?
      ORDER BY cron_executions.scheduled_at DESC, cron_executions.rowid DESC
      LIMIT ?
    `).all(jobId, limit) as unknown[];
    return mapCronExecutionRows(rows.reverse());
  } catch (error) {
    console.warn('[CronService] Failed to load executions from database:', error);
    return [];
  }
}

/** 跨任务执行流（自动化页「运行记录」tab）：全部任务的执行按时间倒序。DB 是权威源。 */
export function loadRecentCronExecutions(limit: number): CronJobExecution[] {
  try {
    const db = getDatabase().getDb();
    if (!db) return [];
    const rows = db.prepare(`
      SELECT cron_executions.*, cron_jobs.runs_on AS runs_on
      FROM cron_executions
      JOIN cron_jobs ON cron_jobs.id = cron_executions.job_id
      ORDER BY cron_executions.scheduled_at DESC
      LIMIT ?
    `).all(limit) as unknown[];
    return mapCronExecutionRows(rows);
  } catch (error) {
    console.error('[CronService] Failed to load recent executions from database:', error);
    return [];
  }
}

/**
 * 按会话取「这次运行自己」的执行记录：侧栏行与项目抽屉的逐行终态从这里来，冷启动后也查得到旧运行。
 * 执行行写了 session_id 就按它认；运行刚起、session_id 还没回填时按会话自己记下的
 * sessions.source_run_id 认（那条执行若已归属别的会话则不认）。同一任务的其它运行一律不拿来顶替。
 * 没有记录的会话不出现在返回里。
 */
export function loadCronExecutionsForSessions(sessionIds: readonly string[]): Record<string, CronJobExecution> {
  const db = getDatabase().getDb();
  if (!db) return {};
  // 查库出错不吞成「没有记录」：抛给 IPC 路由回 CRON_ERROR，渲染端保留已缓存的结果，不把行标签抹掉。
  const bySession = new Map<string, CronJobExecution>();
  for (let start = 0; start < sessionIds.length; start += SESSION_LOOKUP_BATCH_SIZE) {
    const batch = sessionIds.slice(start, start + SESSION_LOOKUP_BATCH_SIZE);
    const rows = db.prepare(`
      SELECT sessions.id AS lookup_session_id,
        CASE WHEN cron_executions.session_id = sessions.id THEN 0 ELSE 1 END AS lookup_rank,
        cron_executions.*, cron_jobs.runs_on AS runs_on
      FROM sessions
      JOIN cron_executions
        ON cron_executions.session_id = sessions.id
        OR (cron_executions.id = sessions.source_run_id
          AND (cron_executions.session_id IS NULL OR cron_executions.session_id = sessions.id))
      LEFT JOIN cron_jobs ON cron_jobs.id = cron_executions.job_id
      WHERE sessions.id IN (${batch.map(() => '?').join(', ')})
      ORDER BY lookup_rank ASC, cron_executions.scheduled_at DESC
    `).all(...batch) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const sessionId = row.lookup_session_id;
      if (typeof sessionId !== 'string' || bySession.has(sessionId)) continue;
      const [execution] = mapCronExecutionRows([row]);
      if (execution) bySession.set(sessionId, execution);
    }
  }
  return Object.fromEntries(bySession);
}

export function loadCloudManualExecutionId(jobId: string, runId: string): string | undefined {
  try {
    const db = getDatabase().getDb();
    if (!db) return undefined;
    const row = db.prepare(`
      SELECT m.execution_id FROM cron_cloud_manual_runs m
      JOIN cron_executions e ON e.id = m.execution_id AND e.job_id = m.job_id
      WHERE m.job_id = ? AND m.run_id = ?
    `).get(jobId, runId) as { execution_id: string } | undefined;
    return row?.execution_id;
  } catch (error) {
    console.error('[CronService] Failed to look up cloud manual execution:', error);
    return undefined;
  }
}

/** 按执行 id 读取单条执行记录（DB 权威源，供批准重跑单步后回写结果用）。 */
export function loadCronExecutionById(executionId: string): CronJobExecution | null {
  try {
    const db = getDatabase().getDb();
    if (!db) return null;
    const row = db.prepare(`
      SELECT cron_executions.*, cron_jobs.runs_on AS runs_on
      FROM cron_executions
      LEFT JOIN cron_jobs ON cron_jobs.id = cron_executions.job_id
      WHERE cron_executions.id = ?
    `).get(executionId);
    return row ? mapCronExecutionRows([row])[0] ?? null : null;
  } catch (error) {
    console.error('[CronService] Failed to load execution by id from database:', error);
    return null;
  }
}

/** Resolve older review records that identify their execution by result session. */
export function loadCronExecutionForSession(jobId: string, sessionId: string): CronJobExecution | null {
  try {
    const db = getDatabase().getDb();
    if (!db) return null;
    const row = db.prepare(`
      SELECT cron_executions.*, cron_jobs.runs_on AS runs_on
      FROM cron_executions
      LEFT JOIN cron_jobs ON cron_jobs.id = cron_executions.job_id
      WHERE cron_executions.session_id = ? AND cron_executions.job_id = ?
      LIMIT 2
    `).all(sessionId, jobId);
    return row.length === 1 ? mapCronExecutionRows(row)[0] ?? null : null;
  } catch (error) {
    console.error('[CronService] Failed to load execution by session from database:', error);
    return null;
  }
}

/** 更新单条执行记录的 result JSON 列；给了 cost 就同一条语句一起写。不动状态/耗时，也不广播。 */
export function updateCronExecutionResult(executionId: string, result: unknown, cost?: number): boolean {
  try {
    const db = getDatabase().getDb();
    if (!db) return false;
    const info = db.prepare('UPDATE cron_executions SET result = ?, cost_usd = COALESCE(?, cost_usd) WHERE id = ?')
      .run(result === undefined ? null : JSON.stringify(result), cost ?? null, executionId);
    return info.changes === 1;
  } catch (error) {
    console.error('[CronService] Failed to update execution result in database:', error);
    return false;
  }
}

/** 续跑合并写回同一条执行记录（result + 可选 status / cost_usd），并广播刷新。 */
export function updateCronExecutionContinuation(
  executionId: string,
  patch: { result: unknown; status?: CronJobExecution['status']; cost?: number },
): boolean {
  try {
    const db = getDatabase().getDb();
    if (!db) return false;
    const fields: string[] = ['result = ?'];
    const params: unknown[] = [patch.result === undefined ? null : JSON.stringify(patch.result)];
    if (patch.status !== undefined) {
      fields.push('status = ?');
      params.push(patch.status);
      if (patch.status === 'completed') fields.push("error = NULLIF(error, 'cron_not_done')");
    }
    if (patch.cost !== undefined) {
      fields.push('cost_usd = ?');
      params.push(patch.cost);
    }
    params.push(executionId);
    const info = db.prepare(`UPDATE cron_executions SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    if (info.changes === 1) {
      const row = db.prepare('SELECT session_id, status FROM cron_executions WHERE id = ?').get(executionId) as {
        session_id?: string | null;
        status?: CronJobExecution['status'];
      } | undefined;
      if (row?.session_id && row.status) {
        try {
          broadcastToRenderer(IPC_CHANNELS.CRON_EXECUTION_SETTLED, {
            sessionId: row.session_id,
            executionId,
            status: row.status,
          });
        } catch {
          // Ignore renderer broadcast errors in headless contexts.
        }
      }
      return true;
    }
    return false;
  } catch (error) {
    console.error('[CronService] Failed to update execution continuation in database:', error);
    return false;
  }
}

export function loadCronExecutionStatus(
  executionId: string,
): CronJobExecution['status'] | undefined {
  try {
    const db = getDatabase().getDb();
    if (!db) return undefined;
    const row = db.prepare('SELECT status FROM cron_executions WHERE id = ?').get(executionId) as
      | { status?: CronJobExecution['status'] }
      | undefined;
    return row?.status;
  } catch {
    return undefined;
  }
}

/**
 * 云端运行幽灵 started 行清算（N-FIX-CLOUD-RUN-DUPLICATE-EXECUTION-STUCK-RUNNING）：
 * 无 runId 的 started 帧写 `cloud:<jobId>:<runAtMs>`，带 runId 的 finished 帧写 `cloud:<runId>`——
 * 旧版本同一次云端运行落两行，started 行永远停在 running（重启后变 interrupted）。
 * 启动时删掉「同 job_id、同 started_at、已有终态兄弟行」的 cloud: running/interrupted 残留；
 * 没有终态兄弟的孤行留给 markInterruptedCronExecutions 处理。
 */
export function deleteSettledCloudGhostExecutions(): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return Promise.resolve();
    const result = db.prepare(`
        DELETE FROM cron_executions
        WHERE id LIKE 'cloud:%'
          AND status IN ('running', 'interrupted')
          AND EXISTS (
            SELECT 1 FROM cron_executions sibling
            WHERE sibling.job_id = cron_executions.job_id
              AND sibling.started_at IS cron_executions.started_at
              AND sibling.id != cron_executions.id
              AND sibling.status IN ('completed', 'failed', 'cancelled')
          )
      `).run();
    if (result.changes > 0) {
      console.error(`[CronService] Deleted ${result.changes} superseded cloud execution ghost row(s)`);
    }
  } catch (error) {
    console.error('[CronService] Failed to delete superseded cloud execution ghosts:', error);
  }
  return Promise.resolve();
}

/**
 * 启动时把残留的 running 执行记录标记为 interrupted（maka 护栏自查 A5-④）：
 * 上次进程退出前没跑完的执行会永远停在 running，误导用户以为还在跑。
 * 单条 UPDATE，幂等（重复跑不会二次改动已是 interrupted 的行），不影响启动耗时。
 */
export async function markInterruptedCronExecutions(): Promise<void> {
  try {
    const db = getDatabase().getDb();
    if (!db) return;
    const hasAutomations = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_automations'").get();
    const liveWakes = hasAutomations ? `AND id NOT IN (
      SELECT json_extract(config_json,'$.wakeRecovery.executionId') FROM session_automations
      WHERE type='role_wake' AND status='running' AND json_valid(config_json)
      AND json_extract(config_json,'$.wakeRecovery.executionId') IS NOT NULL)` : '';
    const now = Date.now();
    const result = db.prepare(`
        UPDATE cron_executions
        SET status = 'interrupted', completed_at = COALESCE(completed_at, ?)
        WHERE status = 'running' ${liveWakes}
      `).run(now);
    if (result.changes > 0) {
      console.error(`[CronService] Marked ${result.changes} stale running execution(s) as interrupted`);
    }
    const { recoverInterruptedApprovalContinuations } = await import('./cronApprovalContinuation');
    const recovered = recoverInterruptedApprovalContinuations(db, now);
    if (recovered > 0) {
      console.error(`[CronService] Marked ${recovered} interrupted approval continuation(s) as stopped`);
    }
    (await import('../agent/timedOutStepArgs')).dropOrphanedStepArgs(db);
  } catch (error) {
    console.error('[CronService] Failed to mark interrupted executions:', error);
  }
}

/** 任务最近一次执行开始时间（ms）；没有执行记录时 undefined。 */
export function loadCronLastRunAt(jobId: string): number | undefined {
  try {
    const db = getDatabase().getDb();
    if (!db) return undefined;
    const row = db.prepare(`
        SELECT MAX(started_at) AS last_run_at
        FROM cron_executions
        WHERE job_id = ? AND started_at IS NOT NULL
      `).get(jobId) as { last_run_at?: number | null } | undefined;
    return typeof row?.last_run_at === 'number' ? row.last_run_at : undefined;
  } catch (error) {
    console.error('[CronService] Failed to load cron last-run timestamp:', error);
    return undefined;
  }
}
