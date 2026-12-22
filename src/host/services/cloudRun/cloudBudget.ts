import type Database from 'better-sqlite3';
import {
  CLOUD_UNATTENDED_DEFAULT_USD, CLOUD_UNATTENDED_UNLIMITED, CLOUD_UNATTENDED_WINDOW_MS as DAY,
} from '../../../shared/constants/cloudRun';
import { computeUsageCostUsd, getCuratedModelPricing } from '../../../shared/constants/pricing';
import { resolveModelPrice } from '../../../shared/pricing/resolveModelPrice';
import type { CloudBudgetBlock, CloudBudgetSetting } from '../../../shared/contract/cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import { createLogger } from '../infra/logger';

const log = createLogger('CloudRunLedger');
type WindowRow = { limit_usd: number; start_ms: number; expected: number; fault: string | null };

export class CloudBudgetError extends Error {
  constructor(readonly block: CloudBudgetBlock, readonly reason: string) {
    super(block.code);
  }
}

function rates({ provider, model }: TokenUsage) {
  const resolved = resolveModelPrice(provider, model);
  if (resolved.inputPerMTok === undefined || resolved.outputPerMTok === undefined) {
    return undefined;
  }
  return getCuratedModelPricing(provider, model) ?? {
    input: resolved.inputPerMTok, output: resolved.outputPerMTok,
  };
}

function price(usage: TokenUsage, live = false) {
  const pricing = rates(usage);
  if (!pricing) return { cost: null, fault: 'unpriced' };
  const counts = [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheCreationTokens ?? 0];
  const cost = computeUsageCostUsd(pricing, usage);
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(cost)) {
    return { cost: null, fault: 'incomplete' };
  }
  // A finalized request on a paid model must carry authoritative provider usage.
  // An estimate is only valid for live in-flight accrual while the request is still running,
  // or on a known-free route where cost is proved zero regardless of token counts.
  if (!live && usage.source === 'estimated' && (pricing.input || pricing.output)) {
    return { cost: null, fault: 'incomplete' };
  }
  return { cost, fault: null };
}

// Only hosts with an active cloud ledger participate. Key by the live database
// handle so isolated runtimes cannot mix owners, clocks or failure state.
export const boundCloudExecutions = new Set<string>();
export const cloudMeters = new WeakMap<Database.Database, CloudBudget>();

export class CloudBudget {
  private readonly failedExecutions = new Map<string, number>();
  private readonly activeLiveRows = new Set<number>();
  private readonly unbounded = new Set<number>();

  constructor(private db: Database.Database, private clock: () => number,
    private released?: (account: string) => void) {
    cloudMeters.set(db, this);
  }

  private window(account: string, now: number): WindowRow {
    const row = this.db.prepare('SELECT * FROM cloud_budget WHERE account_id=?').get(account) as WindowRow | undefined;
    if (!row) {
      // Never infer ownership of old session usage. A pre-meter execution in the
      // current day leaves coverage unknown until the next period.
      const legacy = this.db.prepare(`SELECT 1 FROM cloud_runs WHERE account_id=? AND
        execution_run_id IS NOT NULL AND updated_at > ? LIMIT 1`).get(account, now - DAY);
      const fault = legacy ? 'missing' : null;
      this.db.prepare('INSERT INTO cloud_budget(account_id,limit_usd,start_ms,fault) VALUES(?,?,?,?)')
        .run(account, CLOUD_UNATTENDED_DEFAULT_USD, now, fault);
      return { limit_usd: CLOUD_UNATTENDED_DEFAULT_USD, start_ms: now, expected: 0, fault };
    }
    if (!Number.isFinite(row.limit_usd) || row.limit_usd < 0 || !Number.isSafeInteger(row.start_ms)) {
      throw new Error('invalid budget');
    }
    if (now >= row.start_ms + DAY) {
      row.start_ms += Math.floor((now - row.start_ms) / DAY) * DAY;
      row.expected = 0;
      row.fault = null;
      this.db.prepare('UPDATE cloud_budget SET start_ms=?,expected=0,fault=NULL WHERE account_id=?')
        .run(row.start_ms, account);
    }
    return row;
  }

  setting(accountId: string, limit?: number): CloudBudgetSetting {
    return this.db.transaction(() => {
      const row = this.window(accountId, this.clock());
      if (limit !== undefined) {
        if (!Number.isFinite(limit) || limit < 0) throw new Error('INVALID_CLOUD_LIMIT');
        this.db.prepare('UPDATE cloud_budget SET limit_usd=? WHERE account_id=?').run(limit, accountId);
      }
      return { accountId, limit: limit ?? row.limit_usd, resetAt: row.start_ms + DAY };
    }).immediate();
  }

  private markWriteFailed(executionId: string, now: number): void {
    log.warn('[CloudRunLedger] usage write failed', { reason: 'write_failed' });
    this.failedExecutions.set(executionId, now);
    try {
      this.db.prepare(`UPDATE cloud_budget SET fault='write_failed' WHERE account_id=(
        SELECT account_id FROM cloud_runs WHERE execution_run_id=?
      )`).run(executionId);
    } catch { /* The execution remains fenced in memory while SQLite is unavailable. */ }
  }

  record(executionId: string, usage: TokenUsage) {
    const now = this.clock();
    try {
      const run = this.db.prepare('SELECT run_id,account_id FROM cloud_runs WHERE execution_run_id=?')
        .get(executionId) as { run_id: string; account_id: string } | undefined;
      if (!run) return; // Local turn, even when the session previously ran in cloud.
      const { cost, fault } = price(usage, false);
      // Commit the observation count first. A crash or failed append between
      // commits leaves a durable gap, never a successful zero reading.
      this.db.transaction(() => {
        this.window(run.account_id, now);
        this.db.prepare('UPDATE cloud_budget SET expected=expected+1 WHERE account_id=?').run(run.account_id);
      }).immediate();
      this.db.prepare('INSERT INTO cloud_usage(run_id,recorded_ms,cost_usd,fault,in_flight) VALUES(?,?,?,?,0)')
        .run(run.run_id, now, cost, fault);
    } catch {
      this.markWriteFailed(executionId, now);
    }
  }

  // A dispatch owns one row. Serialize the balance read and the initial hold
  // before invoking any provider code, including synchronous stream callbacks.
  reserve(executionId: string, initial: TokenUsage, bounds: () => { promptBound: number; requested: number }) {
    try {
      return this.db.transaction(() => {
        const run = this.db.prepare('SELECT account_id,state FROM cloud_runs WHERE execution_run_id=?')
          .get(executionId) as { account_id: string; state: string } | undefined;
        if (!run) {
          if (boundCloudExecutions.has(executionId)) CloudBudget.deny('request', 'missing', null, null);
          return undefined;
        }
        const account = run.account_id;
        const now = this.clock();
        const row = this.window(account, now);
        if (row.limit_usd === CLOUD_UNATTENDED_UNLIMITED) {
          return { live: this.beginLive(executionId, initial, undefined, now, true), maxTokens: undefined };
        }
        const deny = (reason: string): never => CloudBudget.deny('request', reason, row.limit_usd, row.start_ms + DAY);
        if (run.state !== 'running') deny('inactive');
        const remaining = this.check(account, 'request', now);
        const pricing = rates(initial);
        if (!pricing) return deny('unpriced');
        const bound = bounds();
        const requested = bound.requested;
        const promptBound = pricing.input || pricing.output ? bound.promptBound : 0;
        if (!Number.isSafeInteger(requested) || requested < 1
          || !Number.isSafeInteger(promptBound) || promptBound < 0) return deny('incomplete');
        // Price all input at the most expensive possible cache class. Include
        // the long-context output tier and never assume a service discount.
        const ceiling = (outputTokens: number) => Math.max(
          computeUsageCostUsd(pricing, { inputTokens: promptBound, outputTokens }),
          computeUsageCostUsd(pricing, { inputTokens: 0, cacheReadTokens: promptBound, outputTokens }),
          computeUsageCostUsd(pricing, { inputTokens: 0, cacheCreationTokens: promptBound, outputTokens }),
        );
        let low = 0;
        let high = requested;
        while (low < high) {
          const mid = low + Math.ceil((high - low) / 2);
          if (ceiling(mid) <= remaining) low = mid;
          else high = mid - 1;
        }
        if (!low) return deny('limit_reached');
        const reserved = Number(ceiling(low).toPrecision(15));
        const live = this.beginLive(executionId, initial, reserved, now);
        if (!live) return deny('write_failed');
        return { live, maxTokens: low };
      }).immediate();
    } catch (error) {
      if (error instanceof CloudBudgetError) throw error;
      return CloudBudget.deny('request', 'read_failed', null, null);
    }
  }

  beginLive(executionId: string, initial: TokenUsage, reserved?: number, now = this.clock(), unlimited = false) {
    try {
      const run = this.db.prepare('SELECT run_id,account_id FROM cloud_runs WHERE execution_run_id=?')
        .get(executionId) as { run_id: string; account_id: string } | undefined;
      if (!run) return undefined; // Local turn, even when the session previously ran in cloud.
      const first = price(initial, true);
      // Commit the observation count first. A crash or failed append between
      // commits leaves a durable gap, never a successful zero reading.
      const start = this.db.transaction(() => {
        const window = this.window(run.account_id, now);
        this.db.prepare('UPDATE cloud_budget SET expected=expected+1 WHERE account_id=?').run(run.account_id);
        return window.start_ms;
      }).immediate();
      const insert = (at: number, cost: number | null, fault: string | null, live: boolean, hold?: number) => {
        const result = this.db.prepare(
          'INSERT INTO cloud_usage(run_id,recorded_ms,cost_usd,fault,in_flight,reserved_usd) VALUES(?,?,?,?,?,?)'
        ).run(run.run_id, at, cost, fault, Number(live), hold ?? null);
        if (result.changes !== 1) throw new Error('CLOUD_USAGE_INSERT_FAILED');
        return Number(result.lastInsertRowid);
      };

      // Provider totals are cumulative for one invocation. Freeze each closed
      // window and store only the excess over its cumulative price in the next.
      let slice = { id: insert(now, first.cost, first.fault, true, reserved), start, at: now, prior: 0 };
      this.activeLiveRows.add(slice.id);
      if (unlimited) this.unbounded.add(slice.id);
      let last = first;
      let finalized = false;
      const write = (usage: TokenUsage, phase: 'live' | 'finish' | 'reconcile') => {
        const live = phase === 'live';
        const repair = phase === 'reconcile';
        if (repair ? !finalized || last.fault !== 'incomplete' : finalized) return;
        const at = this.clock();
        const next = price(usage, live);
        // Late reports correct the terminal observation, never the day of delivery.
        const rotate = !repair && at >= slice.start + DAY;
        if (live && !rotate && next.cost === last.cost && next.fault === last.fault) return;
        const prior = rotate ? Math.max(slice.prior, last.cost ?? 0) : slice.prior;
        const cost = next.cost === null ? null : Number(Math.max(0, next.cost - prior).toPrecision(15));
        try {
          if (rotate) {
            const replacement = this.db.transaction(() => {
              const window = this.window(run.account_id, at);
              const closed = this.db.prepare(`UPDATE cloud_usage SET in_flight=0,reserved_usd=NULL
                WHERE id=? AND run_id=? AND recorded_ms=? AND in_flight=1`)
                .run(slice.id, run.run_id, slice.at);
              if (closed.changes !== 1) throw new Error('CLOUD_USAGE_SLICE_MISSING');
              this.db.prepare('UPDATE cloud_budget SET expected=expected+1 WHERE account_id=?').run(run.account_id);
              return { id: insert(at, cost, next.fault, live,
                live && reserved !== undefined ? Math.max(0, reserved - prior) : undefined), start: window.start_ms, at, prior };
            }).immediate();
            this.activeLiveRows.delete(slice.id);
            this.unbounded.delete(slice.id);
            slice = replacement;
            if (live && unlimited) this.unbounded.add(slice.id);
            if (live) this.activeLiveRows.add(slice.id);
          } else {
            const updated = this.db.prepare(`UPDATE cloud_usage SET cost_usd=?, fault=?, in_flight=?,
                reserved_usd=CASE WHEN ? THEN reserved_usd END
              WHERE id=? AND run_id=? AND recorded_ms=? AND in_flight=? AND (in_flight=1 OR fault='incomplete')`)
              .run(cost, next.fault, Number(live), Number(live), slice.id, run.run_id, slice.at, Number(!repair));
            if (updated.changes !== 1) throw new Error('CLOUD_USAGE_SLICE_MISSING');
          }
          if (!live && next.fault === 'incomplete') {
            log.warn('[CloudRunLedger] incomplete stream usage', { reason: next.fault });
          }
          last = next;
          if (!live && (reserved !== undefined || unlimited) && !next.fault) {
            queueMicrotask(() => this.released?.(run.account_id));
          }
        } catch {
          this.markWriteFailed(executionId, at);
        } finally {
          if (!live) {
            finalized = true;
            this.unbounded.delete(slice.id);
            this.activeLiveRows.delete(slice.id);
          }
        }
      };
      return {
        update: (usage: TokenUsage) => {
          write(usage, 'live');
          if (reserved === undefined) return;
          if (this.failedExecutions.has(executionId) || last.fault) {
            CloudBudget.deny('stream', last.fault ?? 'write_failed', null, slice.start + DAY);
          }
          // A relay ignoring its output cap must not continue delivering
          // billable chunks. Keep the observed cost, never clamp the bill.
          if (last.cost !== null && Number(last.cost.toPrecision(15)) > reserved) {
            CloudBudget.deny('stream', 'incomplete', null, slice.start + DAY);
          }
        },
        finish: (usage: TokenUsage) => write(usage, 'finish'),
        reconcile: (usage: TokenUsage) => write(usage, 'reconcile'),
      };
    } catch {
      this.markWriteFailed(executionId, now);
      return undefined;
    }
  }

  private hasFailedExecution(account: string, start: number): boolean {
    for (const [id, at] of this.failedExecutions) {
      if (at < start) continue;
      if (this.db.prepare('SELECT 1 FROM cloud_runs WHERE execution_run_id=? AND account_id=?').get(id, account)) return true;
    }
    return false;
  }

  check(account: string, operation: string, now = this.clock()): number {
    let limit: number | null = null;
    let resetAt: number | null = null;
    let reason: string;
    try {
      const row = this.window(account, now);
      limit = row.limit_usd;
      if (limit === CLOUD_UNATTENDED_UNLIMITED) return Infinity;
      resetAt = row.start_ms + DAY;
      const totals = this.db.prepare(`SELECT COUNT(*) AS n, SUM(u.cost_usd) AS spent,
        COUNT(u.cost_usd) AS priced, MAX(u.fault) AS fault, MAX(u.recorded_ms) AS latest
        FROM cloud_usage u JOIN cloud_runs r ON r.run_id=u.run_id
        WHERE r.account_id=? AND u.recorded_ms>=?`).get(account, row.start_ms) as
          { n: number; spent: number | null; priced: number; fault: string | null; latest: number | null } | undefined;
      const inFlight = this.db.prepare(`SELECT u.id, r.state, u.recorded_ms, u.reserved_usd, u.cost_usd
        FROM cloud_usage u JOIN cloud_runs r ON r.run_id=u.run_id
        WHERE r.account_id=? AND u.in_flight=1`).all(account) as
          Array<{ id: number; state: string; recorded_ms: number; reserved_usd: number | null; cost_usd: number | null }>;
      const hasOrphanInFlight = inFlight.some(item =>
        this.unbounded.has(item.id) || (item.recorded_ms >= row.start_ms
          && (item.state !== 'running' || !this.activeLiveRows.has(item.id))));
      // Live cost is already in SUM. Only hold the unused part, including
      // that of a stream whose last observation was in the previous window.
      const held = inFlight.reduce((sum, item) =>
        sum + (item.recorded_ms < row.start_ms && !this.activeLiveRows.has(item.id)
          ? 0 : Math.max(0, (item.reserved_usd ?? 0) - (item.cost_usd ?? 0))), 0);
      if (!totals) reason = 'missing';
      else if (now < row.start_ms || (totals.latest ?? now) > now) reason = 'stale';
      else if (this.hasFailedExecution(account, row.start_ms)) reason = 'write_failed';
      else if (row.fault || totals.fault) {
        const fault = row.fault ?? totals.fault;
        reason = fault === 'missing' || fault === 'unpriced' || fault === 'write_failed' ? fault : 'incomplete';
      }
      else if (hasOrphanInFlight || totals.n !== row.expected || totals.priced !== totals.n
        || (totals.n && !Number.isFinite(totals.spent))) reason = 'incomplete';
      else {
        const committed = Number(((totals.spent ?? 0) + held).toPrecision(15));
        if (!Number.isFinite(committed)) reason = 'incomplete';
        else if (committed >= limit) reason = 'limit_reached';
        else return Number((limit - committed).toPrecision(15));
      }
    } catch {
      reason = 'read_failed';
    }
    return CloudBudget.deny(operation, reason, limit, resetAt);
  }

  static deny(operation: string, reason: string, limit: number | null, resetAt: number | null): never {
    const block: CloudBudgetBlock = {
      code: reason === 'limit_reached' ? 'CLOUD_BUDGET_REACHED' : 'CLOUD_USAGE_UNAVAILABLE', limit, resetAt,
    };
    log.warn('[CloudRunLedger] budget denied', { operation, reason, ...block });
    throw new CloudBudgetError(block, reason);
  }
}
