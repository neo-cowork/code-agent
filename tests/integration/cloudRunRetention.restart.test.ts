import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { getDefaultWorkDirectory } from '../../src/host/config/configPaths';
import { createCloudRunLedger, type CloudRunLedger } from '../../src/host/services/cloudRun/cloudRunLedger';
import { CloudRunRetentionSweep } from '../../src/host/services/cloudRun/cloudRunRetention';
import { applySchema } from '../../src/host/services/core/database/schema';
import type { Message } from '../../src/shared/contract';
import {
  CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
  CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
  CLOUD_RUN_RETENTION_PERIOD_MS,
} from '../../src/shared/constants';
import type { RunRegistry } from '../../src/host/runtime/runRegistry';

// Port shapes come from the production sweep: fs.promises.lstat is overloaded
// (its untyped ReturnType widens to Stats | BigIntStats), which the port rejects.
type SweepFsOps = NonNullable<ConstructorParameters<typeof CloudRunRetentionSweep>[0]['fsOps']>;
type LstatPort = NonNullable<SweepFsOps['lstat']>;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ACCOUNT = 'acct_retention_restart';

const schemaLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof applySchema>[1];

interface DecisionEvent {
  phase: string;
  runId: string;
  reason: string;
  extra: Record<string, unknown>;
}

interface SaveAttempt {
  phase: string;
  sessionId: string;
  id: string;
  timestamp: number;
  failed: boolean;
}

interface BannerAttempt {
  phase: string;
  sessionId: string;
  threw: boolean;
}

interface RmAttempt {
  phase: string;
  targetPath: string;
}

interface RawRunRow {
  run_id: string;
  session_id: string;
  state: string;
  workspace_status: string;
  workspace_path: string;
  workspace_cleaned_at: number | null;
  workspace_cleaned_by: string | null;
  retention_notice_at: number | null;
  retention_final_notice_at: number | null;
  export_available: number | null;
  last_cleanup_attempt_at: number | null;
  cleanup_error_class: string | null;
  cleanup_attempt_count: number | null;
  next_cleanup_retry_at: number | null;
  cleanup_exhausted_notified_at: number | null;
}

interface RawMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  timestamp: number;
  metadata: string | null;
}

function errnoError(code: string, message = code): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

function queryRunRow(db: BetterSqlite3.Database, runId: string): RawRunRow {
  return db.prepare(`
    SELECT
      run_id,
      session_id,
      state,
      workspace_status,
      workspace_path,
      workspace_cleaned_at,
      workspace_cleaned_by,
      retention_notice_at,
      retention_final_notice_at,
      export_available,
      last_cleanup_attempt_at,
      cleanup_error_class,
      cleanup_attempt_count,
      next_cleanup_retry_at,
      cleanup_exhausted_notified_at
    FROM cloud_runs
    WHERE run_id = ?
  `).get(runId) as RawRunRow;
}

function querySessionNotices(db: BetterSqlite3.Database, sessionId: string): RawMessageRow[] {
  return db.prepare(`
    SELECT id, session_id, role, content, timestamp, metadata
    FROM messages
    WHERE session_id = ? AND id LIKE 'cloud-run-retention:%'
    ORDER BY timestamp ASC, id ASC
  `).all(sessionId) as RawMessageRow[];
}

function queryAllNotices(db: BetterSqlite3.Database): RawMessageRow[] {
  return db.prepare(`
    SELECT id, session_id, role, content, timestamp, metadata
    FROM messages
    WHERE id LIKE 'cloud-run-retention:%'
    ORDER BY timestamp ASC, id ASC
  `).all() as RawMessageRow[];
}

function insertMessageDirect(db: BetterSqlite3.Database, sessionId: string, message: Message): void {
  db.prepare(`
    INSERT INTO messages (id, session_id, role, content, timestamp, metadata, is_meta, visibility)
    VALUES (?, ?, ?, ?, ?, ?, 0, 'active')
  `).run(
    message.id,
    sessionId,
    message.role,
    message.content,
    message.timestamp,
    message.metadata ? JSON.stringify(message.metadata) : null,
  );
}

describe('CloudRunRetentionSweep durable restart integration', () => {
  let tmpRoot: string;
  let dataDir: string;
  let workRoot: string;
  let dbPath: string;
  let env: NodeJS.ProcessEnv;
  let db: BetterSqlite3.Database | null;
  let now: number;
  let allowedTargets: Set<string>;
  let saveAttempts: SaveAttempt[];
  let bannerAttempts: BannerAttempt[];
  let rmAttempts: RmAttempt[];
  let decisions: DecisionEvent[];
  let warnings: Array<{ phase: string; message: string; payload: unknown }>;
  let orderTrace: string[];

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-retention-restart-'));
    dataDir = path.join(tmpRoot, '.code-agent');
    env = { HOME: tmpRoot, CODE_AGENT_DATA_DIR: dataDir };
    workRoot = getDefaultWorkDirectory(env);
    dbPath = path.join(dataDir, 'code-agent.db');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(workRoot, { recursive: true });
    db = null;
    now = Date.now() + 60_000;
    allowedTargets = new Set<string>();
    saveAttempts = [];
    bannerAttempts = [];
    rmAttempts = [];
    decisions = [];
    warnings = [];
    orderTrace = [];
  });

  afterEach(async () => {
    if (db && db.open) {
      db.close();
    }
    db = null;
    await fs.rm(tmpRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const clock = () => now;

  function openDatabaseAndLedger(): { db: BetterSqlite3.Database; ledger: CloudRunLedger } {
    if (db && db.open) {
      db.close();
    }
    const opened = new Database(dbPath);
    applySchema(opened, schemaLogger);
    db = opened;
    const ledger = createCloudRunLedger({
      db: opened,
      clock,
      accountResolver: () => ACCOUNT,
    });
    return { db: opened, ledger };
  }

  function closeCurrentDb(): void {
    if (db && db.open) {
      db.close();
    }
    db = null;
  }

  function insertSession(targetDb: BetterSqlite3.Database, sessionId: string, workingDirectory: string | null = null): void {
    targetDb.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at, is_deleted)
      VALUES (?, ?, 'anthropic', 'claude', ?, ?, ?, 0)
    `).run(sessionId, `Session ${sessionId}`, workingDirectory, now, now);
  }

  async function createPlannedFolder(
    suffix: string,
    sentinelBytes: Buffer,
  ): Promise<{ dir: string; sentinelPath: string; birthtimeMs: number }> {
    const dir = path.join(workRoot, `任务_1201_${suffix}`);
    await fs.mkdir(dir, { recursive: true });
    const sentinelPath = path.join(dir, 'sentinel.bin');
    await fs.writeFile(sentinelPath, sentinelBytes);
    const stat = await fs.lstat(dir);
    return { dir, sentinelPath, birthtimeMs: stat.birthtimeMs };
  }

  function seedTerminalRun(
    targetDb: BetterSqlite3.Database,
    ledger: CloudRunLedger,
    options: {
      sessionId: string;
      folderPath: string;
      exportAvailable?: number | null;
      firstNoticeAt?: number | null;
      finalNoticeAt?: number | null;
      workspaceStatus?: 'active' | 'cleanup_failed';
      cleanupAttemptCount?: number | null;
      cleanupErrorClass?: string | null;
      lastCleanupAttemptAt?: number | null;
      nextCleanupRetryAt?: number | null;
      cleanupExhaustedNotifiedAt?: number | null;
    },
  ): string {
    const runId = ledger.createRun({ sessionId: options.sessionId, trigger: 'manual' }).runId;
    ledger.transition(runId, 'running');
    ledger.setWorkspacePath(runId, options.folderPath);
    ledger.transition(runId, 'succeeded');
    targetDb.prepare(`
      UPDATE cloud_runs
      SET export_available = ?,
          retention_notice_at = ?,
          retention_final_notice_at = ?,
          workspace_status = ?,
          cleanup_attempt_count = ?,
          cleanup_error_class = ?,
          last_cleanup_attempt_at = ?,
          next_cleanup_retry_at = ?,
          cleanup_exhausted_notified_at = ?
      WHERE run_id = ?
    `).run(
      options.exportAvailable ?? 1,
      options.firstNoticeAt ?? null,
      options.finalNoticeAt ?? null,
      options.workspaceStatus ?? 'active',
      options.cleanupAttemptCount ?? null,
      options.cleanupErrorClass ?? null,
      options.lastCleanupAttemptAt ?? null,
      options.nextCleanupRetryAt ?? null,
      options.cleanupExhaustedNotifiedAt ?? null,
      runId,
    );
    return runId;
  }

  function buildSweep(
    targetDb: BetterSqlite3.Database,
    phase: string,
    options: {
      failSave?: (sessionId: string, message: Message) => Error | null;
      failBanner?: (data: { sessionId: string; title: string; body: string }) => Error | null;
      onRm?: (targetPath: string, opts: { recursive: boolean; force: boolean }) => Promise<void>;
      onLstat?: LstatPort;
    } = {},
  ): CloudRunRetentionSweep {
    const runRegistry: Pick<RunRegistry, 'getBySessionId'> = {
      getBySessionId: () => undefined,
    };
    return new CloudRunRetentionSweep({
      db: targetDb,
      runRegistry,
      clock,
      env,
      locale: () => 'zh',
      saveNoticeMessage: async (sessionId, message) => {
        const injectedError = options.failSave?.(sessionId, message) ?? null;
        saveAttempts.push({
          phase,
          sessionId,
          id: message.id,
          timestamp: message.timestamp,
          failed: injectedError !== null,
        });
        orderTrace.push(`${phase}:save_attempt:${message.id}`);
        if (injectedError) {
          orderTrace.push(`${phase}:save_rejected:${message.id}`);
          throw injectedError;
        }
        // Write directly to the real isolated messages table with actual ID; no deduplication here.
        insertMessageDirect(targetDb, sessionId, message);
        orderTrace.push(`${phase}:save_committed:${message.id}`);
      },
      notifyBanner: (data) => {
        const injectedError = options.failBanner?.(data) ?? null;
        bannerAttempts.push({ phase, sessionId: data.sessionId, threw: injectedError !== null });
        orderTrace.push(`${phase}:banner_call:${data.sessionId}`);
        if (injectedError) {
          throw injectedError;
        }
        return true;
      },
      fsOps: {
        lstat: options.onLstat ?? ((targetPath) => fs.lstat(targetPath)),
        readdir: (dirPath) => fs.readdir(dirPath),
        rm: async (targetPath, opts) => {
          rmAttempts.push({ phase, targetPath });
          if (options.onRm) {
            await options.onRm(targetPath, opts);
            return;
          }
          if (!allowedTargets.has(path.resolve(targetPath))) {
            throw new Error(`Refusing unexpected removal target: ${targetPath}`);
          }
          await fs.rm(targetPath, opts);
        },
      },
      logger: {
        info: (message: string, ...args: unknown[]) => {
          if (message === '[CloudRunRetention] decision' && args[0] && typeof args[0] === 'object') {
            const record = args[0] as Record<string, unknown>;
            decisions.push({
              phase,
              runId: String(record.runId ?? ''),
              reason: String(record.reason ?? ''),
              extra: record,
            });
          }
        },
        warn: (message: string, ...args: unknown[]) => {
          warnings.push({ phase, message, payload: args[0] });
        },
        error: () => {},
      },
    });
  }

  it('persists exhausted save failure across restart, retries once with throwing banner, and stays silent after restart', async () => {
    const firstSentinel = Buffer.from('FIRST-NOTICE-SENTINEL-BYTES\n');
    const exhaustedSentinel = Buffer.from('EXHAUSTED-RESTART-SENTINEL-BYTES\n');
    const firstFolder = await createPlannedFolder('first-valid', firstSentinel);
    const exhaustedFolder = await createPlannedFolder('exhausted-restart', exhaustedSentinel);
    const base = Math.ceil(Math.max(firstFolder.birthtimeMs, exhaustedFolder.birthtimeMs));
    now = base;

    const boot = openDatabaseAndLedger();
    insertSession(boot.db, 'sess-first-valid', firstFolder.dir);
    insertSession(boot.db, 'sess-exhausted-restart', exhaustedFolder.dir);
    const firstRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-first-valid',
      folderPath: firstFolder.dir,
      exportAvailable: 1,
    });
    const exhaustedRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-exhausted-restart',
      folderPath: exhaustedFolder.dir,
      exportAvailable: 1,
      firstNoticeAt: base,
      finalNoticeAt: base + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
      workspaceStatus: 'cleanup_failed',
      cleanupAttemptCount: 11,
      cleanupErrorClass: 'storage-unavailable',
      lastCleanupAttemptAt: base + CLOUD_RUN_RETENTION_PERIOD_MS,
      nextCleanupRetryAt: null,
      cleanupExhaustedNotifiedAt: null,
    });

    // Phase 1: exhausted save rejects while valid first notice succeeds.
    const t1 = base + CLOUD_RUN_RETENTION_PERIOD_MS + HOUR_MS;
    now = t1;
    await buildSweep(boot.db, 'phase1', {
      failSave: (sessionId) => (sessionId === 'sess-exhausted-restart' ? new Error('db write failed') : null),
    }).tick();

    const exhaustedMsgId = `cloud-run-retention:${exhaustedRunId}:cleanup-exhausted`;
    expect(querySessionNotices(boot.db, 'sess-exhausted-restart')).toHaveLength(0);
    expect(queryRunRow(boot.db, exhaustedRunId).cleanup_exhausted_notified_at).toBeNull();
    expect(bannerAttempts.filter((b) => b.sessionId === 'sess-exhausted-restart')).toHaveLength(0);
    expect(decisions.some((d) => d.phase === 'phase1' && d.runId === exhaustedRunId && d.reason === 'cleanup_exhausted_notice_failed')).toBe(true);
    expect(querySessionNotices(boot.db, 'sess-first-valid')).toHaveLength(1);
    expect(queryRunRow(boot.db, firstRunId).retention_notice_at).toBe(t1);
    expect(rmAttempts).toHaveLength(0);
    closeCurrentDb();

    // Phase 2: restart DB, save succeeds once while banner throws.
    const reopened1 = openDatabaseAndLedger();
    const t2 = t1 + HOUR_MS;
    now = t2;
    let stampDuringBanner: number | null = null;
    await buildSweep(reopened1.db, 'phase2', {
      failBanner: (data) => {
        if (data.sessionId === 'sess-exhausted-restart') {
          stampDuringBanner = queryRunRow(reopened1.db, exhaustedRunId).cleanup_exhausted_notified_at;
          return new Error('banner unavailable');
        }
        return null;
      },
    }).tick();

    expect(stampDuringBanner).toBe(t2);
    expect(querySessionNotices(reopened1.db, 'sess-exhausted-restart').map((r) => r.id)).toEqual([exhaustedMsgId]);
    expect(queryRunRow(reopened1.db, exhaustedRunId).cleanup_exhausted_notified_at).toBe(t2);
    expect(saveAttempts.filter((a) => a.sessionId === 'sess-exhausted-restart')).toHaveLength(2);
    expect(saveAttempts.filter((a) => a.sessionId === 'sess-exhausted-restart' && a.failed)).toHaveLength(1);
    expect(bannerAttempts.filter((b) => b.sessionId === 'sess-exhausted-restart')).toHaveLength(1);
    expect(warnings.some((w) => w.phase === 'phase2' && w.message.includes('Exhausted cleanup banner failed'))).toBe(true);
    expect(decisions.some((d) => d.phase === 'phase2' && d.runId === exhaustedRunId && d.reason === 'cleanup_exhausted_notified')).toBe(true);
    expect(rmAttempts).toHaveLength(0);
    closeCurrentDb();

    // Phase 3: restart DB again; no duplicate save, no banner, no deletion.
    const reopened2 = openDatabaseAndLedger();
    now = t2 + 2 * DAY_MS;
    await buildSweep(reopened2.db, 'phase3').tick();

    const finalExhaustedRow = queryRunRow(reopened2.db, exhaustedRunId);
    expect(saveAttempts.filter((a) => a.sessionId === 'sess-exhausted-restart')).toHaveLength(2);
    expect(bannerAttempts.filter((b) => b.sessionId === 'sess-exhausted-restart')).toHaveLength(1);
    expect(querySessionNotices(reopened2.db, 'sess-exhausted-restart')).toHaveLength(1);
    expect(querySessionNotices(reopened2.db, 'sess-first-valid')).toHaveLength(1);
    expect(finalExhaustedRow.cleanup_exhausted_notified_at).toBe(t2);
    expect(finalExhaustedRow.workspace_status).toBe('cleanup_failed');
    expect(finalExhaustedRow.cleanup_attempt_count).toBe(11);
    expect(finalExhaustedRow.next_cleanup_retry_at).toBeNull();
    expect(decisions.some((d) => d.phase === 'phase3' && d.runId === exhaustedRunId && d.reason === 'cleanup_retries_exhausted')).toBe(true);
    expect(rmAttempts).toHaveLength(0);
    expect(await fs.readFile(exhaustedFolder.sentinelPath)).toEqual(exhaustedSentinel);
    expect(await fs.readFile(firstFolder.sentinelPath)).toEqual(firstSentinel);
  });

  it('covers original attempt-11 exhaustion path across restart with failed save then throwing banner', async () => {
    const sentinel = Buffer.from('ATTEMPT-11-ORIGINAL-PATH-SENTINEL\n');
    const folder = await createPlannedFolder('attempt-11-path', sentinel);
    const base = Math.ceil(folder.birthtimeMs);
    now = base;

    const boot = openDatabaseAndLedger();
    insertSession(boot.db, 'sess-attempt-11', folder.dir);
    const dueAt = base + CLOUD_RUN_RETENTION_PERIOD_MS;
    const runId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-attempt-11',
      folderPath: folder.dir,
      exportAvailable: 1,
      firstNoticeAt: base,
      finalNoticeAt: base + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
      workspaceStatus: 'cleanup_failed',
      cleanupAttemptCount: 10,
      cleanupErrorClass: 'storage-unavailable',
      lastCleanupAttemptAt: dueAt - DAY_MS,
      nextCleanupRetryAt: dueAt,
      cleanupExhaustedNotifiedAt: null,
    });

    // Phase 1: attempt 11 fails with EIO and exhausted notice save fails.
    now = dueAt;
    const res1 = await buildSweep(boot.db, 'exhaust-p1', {
      onRm: async () => {
        throw errnoError('EIO', 'storage offline');
      },
      failSave: () => new Error('messages table locked'),
    }).tick();

    const afterP1 = queryRunRow(boot.db, runId);
    expect(res1.failed).toBe(1);
    expect(afterP1.workspace_status).toBe('cleanup_failed');
    expect(afterP1.cleanup_attempt_count).toBe(11);
    expect(afterP1.cleanup_error_class).toBe('storage-unavailable');
    expect(afterP1.last_cleanup_attempt_at).toBe(dueAt);
    expect(afterP1.next_cleanup_retry_at).toBeNull();
    expect(afterP1.cleanup_exhausted_notified_at).toBeNull();
    expect(querySessionNotices(boot.db, 'sess-attempt-11')).toHaveLength(0);
    expect(bannerAttempts).toHaveLength(0);
    expect(decisions.filter((d) => d.phase === 'exhaust-p1').map((d) => d.reason)).toEqual([
      'cleanup_failed',
      'cleanup_exhausted_notice_failed',
    ]);
    closeCurrentDb();

    // Phase 2: restart, retry save succeeds, banner throws.
    const reopened1 = openDatabaseAndLedger();
    const notifyAt = dueAt + HOUR_MS;
    now = notifyAt;
    await buildSweep(reopened1.db, 'exhaust-p2', {
      failBanner: () => new Error('banner port failed'),
    }).tick();

    const afterP2 = queryRunRow(reopened1.db, runId);
    expect(afterP2.cleanup_exhausted_notified_at).toBe(notifyAt);
    expect(afterP2.cleanup_attempt_count).toBe(11);
    expect(afterP2.next_cleanup_retry_at).toBeNull();
    expect(querySessionNotices(reopened1.db, 'sess-attempt-11')).toHaveLength(1);
    expect(saveAttempts).toHaveLength(2);
    expect(bannerAttempts).toHaveLength(1);
    expect(rmAttempts).toHaveLength(1);
    closeCurrentDb();

    // Phase 3: restart again; stays exhausted without re-saving or deleting.
    const reopened2 = openDatabaseAndLedger();
    now = notifyAt + 2 * DAY_MS;
    await buildSweep(reopened2.db, 'exhaust-p3').tick();

    expect(saveAttempts).toHaveLength(2);
    expect(bannerAttempts).toHaveLength(1);
    expect(rmAttempts).toHaveLength(1);
    expect(querySessionNotices(reopened2.db, 'sess-attempt-11')).toHaveLength(1);
    expect(queryRunRow(reopened2.db, runId).cleanup_exhausted_notified_at).toBe(notifyAt);
    expect(await fs.readFile(folder.sentinelPath)).toEqual(sentinel);
  });

  it('replays final notice save failure across restart, delays deadline on late write, and checks fresh export before delete', async () => {
    const controlSentinel = Buffer.from('FINAL-CONTROL-DISPOSABLE\n');
    const withdrawnSentinel = Buffer.from('FINAL-EXPORT-WITHDRAWN\n');
    const controlFolder = await createPlannedFolder('final-control', controlSentinel);
    const withdrawnFolder = await createPlannedFolder('final-withdrawn', withdrawnSentinel);
    allowedTargets.add(path.resolve(controlFolder.dir));

    const firstAt = Math.ceil(Math.max(controlFolder.birthtimeMs, withdrawnFolder.birthtimeMs));
    now = firstAt;

    const boot = openDatabaseAndLedger();
    insertSession(boot.db, 'sess-final-control', controlFolder.dir);
    insertSession(boot.db, 'sess-final-withdrawn', withdrawnFolder.dir);
    const controlRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-final-control',
      folderPath: controlFolder.dir,
      exportAvailable: 1,
    });
    const withdrawnRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-final-withdrawn',
      folderPath: withdrawnFolder.dir,
      exportAvailable: 1,
    });

    // Phase 1: send first notices at firstAt.
    await buildSweep(boot.db, 'final-p1').tick();
    expect(queryRunRow(boot.db, controlRunId).retention_notice_at).toBe(firstAt);
    expect(queryRunRow(boot.db, withdrawnRunId).retention_notice_at).toBe(firstAt);
    closeCurrentDb();

    // Phase 2: restart and fail final save for control at 6 days; withdrawn succeeds at 6 days.
    const reopened1 = openDatabaseAndLedger();
    const sixDaysAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
    now = sixDaysAt;
    await buildSweep(reopened1.db, 'final-p2', {
      failSave: (sessionId) => (sessionId === 'sess-final-control' ? new Error('final write rejected') : null),
    }).tick();
    expect(queryRunRow(reopened1.db, controlRunId).retention_final_notice_at).toBeNull();
    expect(querySessionNotices(reopened1.db, 'sess-final-control')).toHaveLength(1);
    expect(queryRunRow(reopened1.db, withdrawnRunId).retention_final_notice_at).toBe(sixDaysAt);
    expect(querySessionNotices(reopened1.db, 'sess-final-withdrawn')).toHaveLength(2);
    closeCurrentDb();

    // Phase 3: restart and succeed delayed final notice for control with throwing banner.
    const reopened2 = openDatabaseAndLedger();
    const delayedFinalAt = sixDaysAt + 10 * HOUR_MS;
    now = delayedFinalAt;
    await buildSweep(reopened2.db, 'final-p3', {
      failBanner: (data) => (data.sessionId === 'sess-final-control' ? new Error('banner failed') : null),
    }).tick();
    const expectedControlFinalId = `cloud-run-retention:sess-final-control:final:${firstAt}:${controlRunId}`;
    expect(queryRunRow(reopened2.db, controlRunId).retention_final_notice_at).toBe(delayedFinalAt);
    expect(querySessionNotices(reopened2.db, 'sess-final-control').map((r) => r.id)).toContain(expectedControlFinalId);
    closeCurrentDb();

    // Phase 4: restart at 7 days; withdrawn loses export during inspection and is skipped; control still awaits 24h after delayed final.
    const reopened3 = openDatabaseAndLedger();
    now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS;
    const resAt7d = await buildSweep(reopened3.db, 'final-p4', {
      onLstat: async (targetPath) => {
        const stat = await fs.lstat(targetPath);
        if (targetPath === withdrawnFolder.dir) {
          reopened3.db.prepare('UPDATE cloud_runs SET export_available = 0 WHERE run_id = ?').run(withdrawnRunId);
        }
        return stat;
      },
    }).tick();
    expect(resAt7d.cleaned).toBe(0);
    expect(rmAttempts).toHaveLength(0);
    expect(decisions.some((d) => d.phase === 'final-p4' && d.runId === withdrawnRunId && d.reason === 'export_unavailable_before_delete')).toBe(true);
    expect(decisions.some((d) => d.phase === 'final-p4' && d.runId === controlRunId && d.reason === 'awaiting_removal_window')).toBe(true);
    closeCurrentDb();

    // Phase 5: restart at max(first + 7d, delayedFinal + 24h) - 1ms -> still retained.
    const reopened4 = openDatabaseAndLedger();
    const deadline = Math.max(
      firstAt + CLOUD_RUN_RETENTION_PERIOD_MS,
      delayedFinalAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
    );
    now = deadline - 1;
    const resBefore = await buildSweep(reopened4.db, 'final-p5').tick();
    expect(resBefore.cleaned).toBe(0);
    expect(rmAttempts).toHaveLength(0);
    expect(await fs.readFile(controlFolder.sentinelPath)).toEqual(controlSentinel);
    closeCurrentDb();

    // Phase 6: restart at exact deadline -> only eligible control is cleaned once.
    const reopened5 = openDatabaseAndLedger();
    now = deadline;
    const resAtDue = await buildSweep(reopened5.db, 'final-p6').tick();
    expect(resAtDue.cleaned).toBe(1);
    expect(rmAttempts.map((r) => r.targetPath)).toEqual([controlFolder.dir]);
    expect(await pathExists(controlFolder.dir)).toBe(false);
    expect(queryRunRow(reopened5.db, controlRunId).workspace_status).toBe('cleaned');
    expect(queryRunRow(reopened5.db, controlRunId).workspace_cleaned_by).toBe('retention');
    expect(queryRunRow(reopened5.db, withdrawnRunId).workspace_status).toBe('active');
    expect(await fs.readFile(withdrawnFolder.sentinelPath)).toEqual(withdrawnSentinel);
    expect(queryAllNotices(reopened5.db)).toHaveLength(4);
    expect(saveAttempts.filter((a) => a.sessionId === 'sess-final-control')).toHaveLength(3);
  });

  it('never touches recreated directories or other sessions reservations after restart', async () => {
    const recreatedSentinel = Buffer.from('RECREATED-LOCAL-SENTINEL-BYTES\n');
    const sharedExactSentinel = Buffer.from('OTHER-SESSION-EXACT-SENTINEL\n');
    const sharedChildSentinel = Buffer.from('OTHER-SESSION-CHILD-SENTINEL\n');
    const controlSentinel = Buffer.from('OWNED-DISPOSABLE-SENTINEL\n');

    const recreatedFolder = await createPlannedFolder('protect-recreated', Buffer.from('old-cloud-copy\n'));
    const sharedExactFolder = await createPlannedFolder('protect-exact', sharedExactSentinel);
    const sharedChildFolder = await createPlannedFolder('protect-child', sharedChildSentinel);
    const childDir = path.join(sharedChildFolder.dir, 'nested-session');
    await fs.mkdir(childDir, { recursive: true });
    const controlFolder = await createPlannedFolder('protect-control', controlSentinel);
    allowedTargets.add(path.resolve(controlFolder.dir));

    const terminalAt = Math.ceil(Math.max(
      recreatedFolder.birthtimeMs,
      sharedExactFolder.birthtimeMs,
      sharedChildFolder.birthtimeMs,
      controlFolder.birthtimeMs,
    ));
    now = terminalAt;

    const boot = openDatabaseAndLedger();
    insertSession(boot.db, 'sess-rec-owner', recreatedFolder.dir);
    insertSession(boot.db, 'sess-exact-owner', sharedExactFolder.dir);
    insertSession(boot.db, 'sess-exact-other', sharedExactFolder.dir);
    insertSession(boot.db, 'sess-child-owner', sharedChildFolder.dir);
    insertSession(boot.db, 'sess-child-other', childDir);
    insertSession(boot.db, 'sess-ctrl-owner', controlFolder.dir);

    const common = {
      exportAvailable: 1,
      firstNoticeAt: terminalAt,
      finalNoticeAt: terminalAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
    };
    const recreatedRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-rec-owner',
      folderPath: recreatedFolder.dir,
      ...common,
    });
    const sharedExactRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-exact-owner',
      folderPath: sharedExactFolder.dir,
      ...common,
    });
    const sharedChildRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-child-owner',
      folderPath: sharedChildFolder.dir,
      ...common,
    });
    const controlRunId = seedTerminalRun(boot.db, boot.ledger, {
      sessionId: 'sess-ctrl-owner',
      folderPath: controlFolder.dir,
      ...common,
    });
    closeCurrentDb();

    // Recreate folder strictly after terminalAt so birthtimeMs > terminalAt.
    await fs.rm(recreatedFolder.dir, { recursive: true, force: true });
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(terminalAt + 2));
    await fs.mkdir(recreatedFolder.dir, { recursive: true });
    await fs.writeFile(recreatedFolder.sentinelPath, recreatedSentinel);
    const recreatedStat = await fs.lstat(recreatedFolder.dir);
    expect(recreatedStat.birthtimeMs).toBeGreaterThan(terminalAt);

    // Phase 1 after restart at exact 7-day deadline.
    const reopened1 = openDatabaseAndLedger();
    now = terminalAt + CLOUD_RUN_RETENTION_PERIOD_MS;
    const res1 = await buildSweep(reopened1.db, 'protect-p1').tick();

    expect(res1.cleaned).toBe(1);
    expect(res1.lost).toBe(1);
    expect(rmAttempts.map((r) => r.targetPath)).toEqual([controlFolder.dir]);
    expect(await pathExists(controlFolder.dir)).toBe(false);
    expect(queryRunRow(reopened1.db, controlRunId).workspace_status).toBe('cleaned');
    expect(queryRunRow(reopened1.db, recreatedRunId).workspace_status).toBe('lost');
    expect(queryRunRow(reopened1.db, recreatedRunId).workspace_cleaned_at).toBeNull();
    expect(queryRunRow(reopened1.db, sharedExactRunId).workspace_status).toBe('active');
    expect(queryRunRow(reopened1.db, sharedChildRunId).workspace_status).toBe('active');
    expect(decisions.some((d) => d.phase === 'protect-p1' && d.runId === recreatedRunId && d.reason === 'lost_recreated_after_terminal')).toBe(true);
    expect(decisions.some((d) => d.phase === 'protect-p1' && d.runId === sharedExactRunId && d.reason === 'used_by_other_session')).toBe(true);
    expect(decisions.some((d) => d.phase === 'protect-p1' && d.runId === sharedChildRunId && d.reason === 'used_by_other_session')).toBe(true);
    expect(await fs.readFile(recreatedFolder.sentinelPath)).toEqual(recreatedSentinel);
    expect(await fs.readFile(sharedExactFolder.sentinelPath)).toEqual(sharedExactSentinel);
    expect(await fs.readFile(sharedChildFolder.sentinelPath)).toEqual(sharedChildSentinel);
    closeCurrentDb();

    // Phase 2 after another restart: protected folders remain untouched with exact bytes.
    const reopened2 = openDatabaseAndLedger();
    now = terminalAt + CLOUD_RUN_RETENTION_PERIOD_MS + HOUR_MS;
    const res2 = await buildSweep(reopened2.db, 'protect-p2').tick();

    expect(res2.cleaned).toBe(0);
    expect(res2.lost).toBe(0);
    expect(rmAttempts.map((r) => r.targetPath)).toEqual([controlFolder.dir]);
    expect(queryRunRow(reopened2.db, recreatedRunId).workspace_status).toBe('lost');
    expect(queryRunRow(reopened2.db, sharedExactRunId).workspace_status).toBe('active');
    expect(queryRunRow(reopened2.db, sharedChildRunId).workspace_status).toBe('active');
    expect(await fs.readFile(recreatedFolder.sentinelPath)).toEqual(recreatedSentinel);
    expect(await fs.readFile(sharedExactFolder.sentinelPath)).toEqual(sharedExactSentinel);
    expect(await fs.readFile(sharedChildFolder.sentinelPath)).toEqual(sharedChildSentinel);
  });
});
