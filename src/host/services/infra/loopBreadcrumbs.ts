// ============================================================================
// Loop breadcrumbs — 事件循环卡顿时的现场线索
// ============================================================================
// 服务把最近的操作写在这里；web 层的 event-loop watchdog
// 在打 stall 警告时读出来拼进同一行。纯内存、O(1) 写入，不做任何 I/O。

import { performance } from 'node:perf_hooks';
import { EVENT_LOOP_DIAG_TIMEOUTS } from '../../../shared/constants/timeouts';

const RECENT_SKILL_OPS = 16;
const RECENT_SYNC_OPS = 16;

interface SyncOpRecord {
  source: string;
  op: string;
  start: number;
  end: number;
}

const syncOps: SyncOpRecord[] = [];
let nextSyncOp = 0;

interface SkillWatcherOpRecord {
  op: string;
  startedAt: number;
  /** 未结束的操作为 null（同步卡死时就是这样） */
  endedAt: number | null;
}

const skillWatcherOps: SkillWatcherOpRecord[] = [];
const lspInitializations = new Map<symbol, { workspace: string; startedAt: number }>();
let lspPendingRequests = 0;

/** 记录一次 SkillWatcher 生命周期操作（含同步段）；返回结束回调。 */
export function beginSkillWatcherOp(op: string): () => void {
  const record: SkillWatcherOpRecord = { op, startedAt: Date.now(), endedAt: null };
  skillWatcherOps.push(record);
  if (skillWatcherOps.length > RECENT_SKILL_OPS) skillWatcherOps.shift();
  return () => { record.endedAt = Date.now(); };
}

/** Time the synchronous portion of a host operation, including native calls that initiate async work. */
export function traceLoopSyncOp<T>(source: string, op: string, run: () => T): T {
  const start = performance.now();
  try {
    return run();
  } finally {
    const end = performance.now();
    // Short operations cannot explain a missed probe. Keep them from evicting slower records.
    if (end - start >= EVENT_LOOP_DIAG_TIMEOUTS.SAMPLE_RESOLUTION) {
      syncOps[nextSyncOp] = { source, op, start, end };
      nextSyncOp = (nextSyncOp + 1) % RECENT_SYNC_OPS;
    }
  }
}

export function snapshotLoopSyncOp(start: number, end: number) {
  let best: SyncOpRecord | undefined;
  let bestOverlap = 0;
  for (const record of syncOps) {
    const overlap = Math.min(record.end, end) - Math.max(record.start, start);
    if (overlap > bestOverlap) {
      best = record;
      bestOverlap = overlap;
    }
  }
  return best ? {
    source: best.source,
    op: best.op,
    took_ms: Math.round(best.end - best.start),
    overlap_ms: Math.round(bestOverlap),
  } : null;
}

export function beginLspInitialization(workspace: string): () => void {
  const id = Symbol();
  lspInitializations.set(id, { workspace, startedAt: Date.now() });
  return () => { lspInitializations.delete(id); };
}

export function adjustLspPendingRequests(delta: number): void {
  lspPendingRequests = Math.max(0, lspPendingRequests + delta);
}

function describeOp(record: SkillWatcherOpRecord, now: number): Record<string, unknown> {
  return {
    op: record.op,
    started_ago_ms: now - record.startedAt,
    took_ms: record.endedAt === null ? null : record.endedAt - record.startedAt,
  };
}

/** 供 watchdog 使用：最近一次操作 + 窗口内最慢的一次操作 + LSP 状态。 */
export function snapshotLoopBreadcrumbs(sinceMs: number): Record<string, unknown> {
  const now = Date.now();
  let latestWorkspace: string | null = null;
  for (const { workspace } of lspInitializations.values()) latestWorkspace = workspace;
  const oldestInitialization = lspInitializations.values().next().value;
  const last = skillWatcherOps[skillWatcherOps.length - 1];
  const slowest = skillWatcherOps
    .filter((r) => (r.endedAt ?? now) >= now - sinceMs)
    .reduce<SkillWatcherOpRecord | null>((best, r) => {
      const took = (r.endedAt ?? now) - r.startedAt;
      return !best || took > (best.endedAt ?? now) - best.startedAt ? r : best;
    }, null);
  return {
    skill_watcher_last_op: last ? describeOp(last, now) : null,
    skill_watcher_slowest_op: slowest ? describeOp(slowest, now) : null,
    lsp_initializing_workspace: latestWorkspace,
    lsp_initializing_count: lspInitializations.size,
    lsp_initializing_oldest_age_ms: oldestInitialization ? now - oldestInitialization.startedAt : null,
    lsp_pending_requests: lspPendingRequests,
  };
}
