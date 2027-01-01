import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { getDefaultWorkDirectory } from '../../../src/host/config/configPaths';
import { createCloudRunLedger, type CloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { CloudRunRetentionSweep } from '../../../src/host/services/cloudRun/cloudRunRetention';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { Message } from '../../../src/shared/contract';
import {
  CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
  CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
  CLOUD_RUN_RETENTION_PERIOD_MS,
} from '../../../src/shared/constants';
import type { RunRegistry } from '../../../src/host/runtime/runRegistry';

// Port shapes come from the production sweep: fs.promises.lstat is overloaded
// (its untyped ReturnType widens to Stats | BigIntStats), which the port rejects.
type SweepFsOps = NonNullable<ConstructorParameters<typeof CloudRunRetentionSweep>[0]['fsOps']>;
type LstatPort = NonNullable<SweepFsOps['lstat']>;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ACCOUNT = 'acct_retention_notices';

const schemaLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof applySchema>[1];

interface DecisionEvent {
  runId: string;
  reason: string;
  extra: Record<string, unknown>;
}

interface RawNoticeRunRow {
  run_id: string;
  session_id: string;
  state: string;
  workspace_status: string;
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

function queryRunRow(db: BetterSqlite3.Database, runId: string): RawNoticeRunRow {
  return db.prepare(`
    SELECT
      run_id,
      session_id,
      state,
      workspace_status,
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
  `).get(runId) as RawNoticeRunRow;
}

function queryNoticeRows(db: BetterSqlite3.Database, sessionId: string): RawMessageRow[] {
  return db.prepare(`
    SELECT id, session_id, role, content, timestamp, metadata
    FROM messages
    WHERE session_id = ? AND id LIKE 'cloud-run-retention:%'
    ORDER BY timestamp ASC, id ASC
  `).all(sessionId) as RawMessageRow[];
}

function insertPersistedMessage(db: BetterSqlite3.Database, sessionId: string, message: Message): void {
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

describe('CloudRunRetentionSweep notice save vs banner paths', () => {
  let db: BetterSqlite3.Database;
  let tmpRoot: string;
  let workRoot: string;
  let env: NodeJS.ProcessEnv;
  let now: number;
  let decisions: DecisionEvent[];
  let warnings: Array<{ message: string; payload: unknown }>;
  let saveAttempts: Array<{ sessionId: string; id: string; timestamp: number }>;
  let bannerCalls: Array<{ sessionId: string; title: string; body: string }>;
  let rmAttempts: string[];
  let events: string[];
  let runRegistry: Pick<RunRegistry, 'getBySessionId'>;

  beforeEach(async () => {
    db = new Database(':memory:');
    applySchema(db, schemaLogger);
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-retention-notices-'));
    env = { HOME: tmpRoot, CODE_AGENT_DATA_DIR: path.join(tmpRoot, '.code-agent') };
    workRoot = getDefaultWorkDirectory(env);
    await fs.mkdir(workRoot, { recursive: true });
    now = Date.now() + 60_000;
    decisions = [];
    warnings = [];
    saveAttempts = [];
    bannerCalls = [];
    rmAttempts = [];
    events = [];
    runRegistry = {
      getBySessionId: () => undefined,
    };
  });

  afterEach(async () => {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const clock = () => now;
  const makeLedger = (): CloudRunLedger => createCloudRunLedger({
    db,
    clock,
    accountResolver: () => ACCOUNT,
  });

  const testLogger = {
    info: (message: string, ...args: unknown[]) => {
      if (message === '[CloudRunRetention] decision' && args[0] && typeof args[0] === 'object') {
        const record = args[0] as Record<string, unknown>;
        decisions.push({
          runId: String(record.runId ?? ''),
          reason: String(record.reason ?? ''),
          extra: record,
        });
      }
    },
    warn: (message: string, ...args: unknown[]) => {
      warnings.push({ message, payload: args[0] });
    },
    error: () => {},
  };

  function insertSession(sessionId: string, workingDirectory: string | null = null): void {
    db.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at, is_deleted)
      VALUES (?, ?, 'anthropic', 'claude', ?, ?, ?, 0)
    `).run(sessionId, `Session ${sessionId}`, workingDirectory, now, now);
  }

  async function createPlannedFolder(suffix: string, sentinelBytes: Buffer): Promise<{ dir: string; sentinelPath: string }> {
    const dir = path.join(workRoot, `任务_1201_${suffix}`);
    await fs.mkdir(dir, { recursive: true });
    const sentinelPath = path.join(dir, 'sentinel.bin');
    await fs.writeFile(sentinelPath, sentinelBytes);
    const stat = await fs.lstat(dir);
    now = Math.max(now, Math.ceil(stat.birthtimeMs));
    return { dir, sentinelPath };
  }

  function seedSucceededRun(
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
    db.prepare(`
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

  function makeSweep(options: {
    failSave?: () => Error | null;
    onBanner?: (data: { sessionId: string; title: string; body: string }) => boolean | void;
    onRm?: (targetPath: string, opts: { recursive: boolean; force: boolean }) => Promise<void>;
    onLstat?: LstatPort;
  } = {}): CloudRunRetentionSweep {
    return new CloudRunRetentionSweep({
      db,
      runRegistry,
      clock,
      env,
      locale: () => 'zh',
      saveNoticeMessage: async (sessionId, message) => {
        saveAttempts.push({ sessionId, id: message.id, timestamp: message.timestamp });
        events.push(`save_attempt:${message.id}`);
        const injectedError = options.failSave?.();
        if (injectedError) {
          events.push(`save_rejected:${message.id}`);
          throw injectedError;
        }
        insertPersistedMessage(db, sessionId, message);
        events.push(`save_committed:${message.id}`);
      },
      notifyBanner: (data) => {
        bannerCalls.push(data);
        events.push(`banner_call:${data.sessionId}`);
        return options.onBanner ? options.onBanner(data) : true;
      },
      fsOps: {
        lstat: options.onLstat ?? ((targetPath) => fs.lstat(targetPath)),
        readdir: (dirPath) => fs.readdir(dirPath),
        rm: async (targetPath, opts) => {
          rmAttempts.push(targetPath);
          if (options.onRm) {
            await options.onRm(targetPath, opts);
            return;
          }
          await fs.rm(targetPath, opts);
        },
      },
      logger: testLogger,
    });
  }

  describe('cleanup-exhausted notice', () => {
    it('unsaved exhaustion stays unmarked', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('EXHAUSTED-UNSAVED-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('exhausted-unsaved', sentinel);
      const firstAt = now;
      const finalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const sessionId = 'sess-exhausted-unsaved';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: finalAt,
        workspaceStatus: 'cleanup_failed',
        cleanupAttemptCount: 11,
        cleanupErrorClass: 'storage-unavailable',
        lastCleanupAttemptAt: firstAt + CLOUD_RUN_RETENTION_PERIOD_MS,
        nextCleanupRetryAt: null,
        cleanupExhaustedNotifiedAt: null,
      });

      now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS + HOUR_MS;
      const sweep = makeSweep({
        failSave: () => new Error('exhausted save rejected'),
      });
      await sweep.tick();

      const expectedMsgId = `cloud-run-retention:${runId}:cleanup-exhausted`;
      const row = queryRunRow(db, runId);
      expect(saveAttempts).toEqual([{ sessionId, id: expectedMsgId, timestamp: now }]);
      expect(events).toEqual([`save_attempt:${expectedMsgId}`, `save_rejected:${expectedMsgId}`]);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(0);
      expect(bannerCalls).toHaveLength(0);
      expect(rmAttempts).toHaveLength(0);
      expect(row.cleanup_exhausted_notified_at).toBeNull();
      expect(row.workspace_status).toBe('cleanup_failed');
      expect(row.cleanup_attempt_count).toBe(11);
      expect(row.next_cleanup_retry_at).toBeNull();
      expect(decisions.some((d) => d.runId === runId && d.reason === 'cleanup_exhausted_notice_failed')).toBe(true);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });

    it('keeps exhausted row and stamp after throwing banner and never saves or deletes again', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('EXHAUSTED-BANNER-THROW-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('exhausted-banner-throw', sentinel);
      const firstAt = now;
      const finalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const sessionId = 'sess-exhausted-banner';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: finalAt,
        workspaceStatus: 'cleanup_failed',
        cleanupAttemptCount: 11,
        cleanupErrorClass: 'storage-unavailable',
        lastCleanupAttemptAt: firstAt + CLOUD_RUN_RETENTION_PERIOD_MS,
        nextCleanupRetryAt: null,
        cleanupExhaustedNotifiedAt: null,
      });

      const notifyAt = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS + HOUR_MS;
      now = notifyAt;
      let stampObservedInBanner: number | null = null;
      const sweep = makeSweep({
        onBanner: () => {
          stampObservedInBanner = queryRunRow(db, runId).cleanup_exhausted_notified_at;
          throw new Error('exhausted banner threw');
        },
      });
      await sweep.tick();

      const expectedMsgId = `cloud-run-retention:${runId}:cleanup-exhausted`;
      expect(saveAttempts).toHaveLength(1);
      expect(saveAttempts[0].id).toBe(expectedMsgId);
      expect(events).toEqual([
        `save_attempt:${expectedMsgId}`,
        `save_committed:${expectedMsgId}`,
        `banner_call:${sessionId}`,
      ]);
      expect(stampObservedInBanner).toBe(notifyAt);
      expect(bannerCalls).toHaveLength(1);
      expect(warnings.some((w) => w.message.includes('Exhausted cleanup banner failed after notice persisted'))).toBe(true);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(1);
      expect(queryRunRow(db, runId).cleanup_exhausted_notified_at).toBe(notifyAt);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'cleanup_exhausted_notified')).toBe(true);
      expect(rmAttempts).toHaveLength(0);

      // Subsequent tick must not re-save, re-banner, or resume deletion.
      now = notifyAt + 2 * DAY_MS;
      decisions.length = 0;
      await sweep.tick();

      expect(saveAttempts).toHaveLength(1);
      expect(bannerCalls).toHaveLength(1);
      expect(rmAttempts).toHaveLength(0);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(1);
      expect(queryRunRow(db, runId).cleanup_exhausted_notified_at).toBe(notifyAt);
      expect(queryRunRow(db, runId).workspace_status).toBe('cleanup_failed');
      expect(queryRunRow(db, runId).cleanup_attempt_count).toBe(11);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'cleanup_retries_exhausted')).toBe(true);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });

    it('records normal exhausted notice once in order and logs cleanup_retries_exhausted afterward', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('EXHAUSTED-CONTROL-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('exhausted-control', sentinel);
      const firstAt = now;
      const finalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const sessionId = 'sess-exhausted-control';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: finalAt,
        workspaceStatus: 'cleanup_failed',
        cleanupAttemptCount: 11,
        cleanupErrorClass: 'permission',
        lastCleanupAttemptAt: firstAt + CLOUD_RUN_RETENTION_PERIOD_MS,
        nextCleanupRetryAt: null,
        cleanupExhaustedNotifiedAt: null,
      });

      const notifyAt = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS + HOUR_MS;
      now = notifyAt;
      let stampAtBanner: number | null = null;
      const sweep = makeSweep({
        onBanner: () => {
          stampAtBanner = queryRunRow(db, runId).cleanup_exhausted_notified_at;
          return true;
        },
      });
      await sweep.tick();

      const expectedMsgId = `cloud-run-retention:${runId}:cleanup-exhausted`;
      expect(events).toEqual([
        `save_attempt:${expectedMsgId}`,
        `save_committed:${expectedMsgId}`,
        `banner_call:${sessionId}`,
      ]);
      expect(stampAtBanner).toBe(notifyAt);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(1);
      expect(queryRunRow(db, runId).cleanup_exhausted_notified_at).toBe(notifyAt);
      expect(warnings).toHaveLength(0);
      expect(rmAttempts).toHaveLength(0);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'cleanup_exhausted_notified')).toBe(true);

      now = notifyAt + DAY_MS;
      decisions.length = 0;
      await sweep.tick();

      expect(saveAttempts).toHaveLength(1);
      expect(bannerCalls).toHaveLength(1);
      expect(rmAttempts).toHaveLength(0);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'cleanup_retries_exhausted')).toBe(true);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });

    it('reaches exhaustion naturally on attempt 11 and keeps stamp null when save rejects', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('NATURAL-EXHAUSTION-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('natural-exhaustion', sentinel);
      const firstAt = now;
      const finalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const dueAt = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS;
      const sessionId = 'sess-natural-exhaustion';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: finalAt,
        workspaceStatus: 'cleanup_failed',
        cleanupAttemptCount: 10,
        cleanupErrorClass: 'storage-unavailable',
        lastCleanupAttemptAt: dueAt - DAY_MS,
        nextCleanupRetryAt: dueAt,
        cleanupExhaustedNotifiedAt: null,
      });

      now = dueAt;
      const sweep = makeSweep({
        failSave: () => new Error('natural exhausted save failed'),
        onRm: async () => {
          throw errnoError('EIO', 'disk offline');
        },
      });
      const result = await sweep.tick();

      const row = queryRunRow(db, runId);
      expect(result.failed).toBe(1);
      expect(rmAttempts).toEqual([dir]);
      expect(row.workspace_status).toBe('cleanup_failed');
      expect(row.cleanup_attempt_count).toBe(11);
      expect(row.cleanup_error_class).toBe('storage-unavailable');
      expect(row.next_cleanup_retry_at).toBeNull();
      expect(row.cleanup_exhausted_notified_at).toBeNull();
      expect(queryNoticeRows(db, sessionId)).toHaveLength(0);
      expect(bannerCalls).toHaveLength(0);
      expect(decisions.map((d) => d.reason)).toEqual(['cleanup_failed', 'cleanup_exhausted_notice_failed']);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });
  });

  describe('ordinary final notice', () => {
    it('leaves final stamp null, no banner, no rows and no deletion when final save rejects', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('FINAL-UNSAVED-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('final-unsaved', sentinel);
      const firstAt = now;
      const sessionId = 'sess-final-unsaved';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: null,
      });

      now = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const sweep = makeSweep({
        failSave: () => new Error('final save rejected'),
      });
      const tickAt6d = await sweep.tick();

      const expectedMsgId = `cloud-run-retention:${sessionId}:final:${firstAt}:${runId}`;
      expect(tickAt6d.finalNoticesSent).toBe(0);
      expect(tickAt6d.cleaned).toBe(0);
      expect(saveAttempts).toEqual([{ sessionId, id: expectedMsgId, timestamp: now }]);
      expect(events).toEqual([`save_attempt:${expectedMsgId}`, `save_rejected:${expectedMsgId}`]);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(0);
      expect(queryRunRow(db, runId).retention_final_notice_at).toBeNull();
      expect(bannerCalls).toHaveLength(0);
      expect(rmAttempts).toHaveLength(0);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'notice_save_failed' && d.extra.kind === 'final')).toBe(true);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);

      // Even past 7 days, failed final save blocks deletion.
      now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS + DAY_MS;
      const tickPast7d = await sweep.tick();
      expect(tickPast7d.finalNoticesSent).toBe(0);
      expect(tickPast7d.cleaned).toBe(0);
      expect(queryRunRow(db, runId).retention_final_notice_at).toBeNull();
      expect(rmAttempts).toHaveLength(0);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });

    it('keeps final row and stamp after throwing banner without duplicate saves', async () => {
      const ledger = makeLedger();
      const sentinel = Buffer.from('FINAL-BANNER-THROW-SENTINEL\n');
      const { dir, sentinelPath } = await createPlannedFolder('final-banner-throw', sentinel);
      const firstAt = now;
      const sessionId = 'sess-final-banner';
      insertSession(sessionId, dir);
      const runId = seedSucceededRun(ledger, {
        sessionId,
        folderPath: dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: null,
      });

      const finalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      now = finalAt;
      let stampAtBanner: number | null = null;
      const sweep = makeSweep({
        onBanner: () => {
          stampAtBanner = queryRunRow(db, runId).retention_final_notice_at;
          throw new Error('final banner threw');
        },
      });
      const tick1 = await sweep.tick();

      const expectedMsgId = `cloud-run-retention:${sessionId}:final:${firstAt}:${runId}`;
      expect(tick1.finalNoticesSent).toBe(1);
      expect(tick1.cleaned).toBe(0);
      expect(events).toEqual([
        `save_attempt:${expectedMsgId}`,
        `save_committed:${expectedMsgId}`,
        `banner_call:${sessionId}`,
      ]);
      expect(stampAtBanner).toBe(finalAt);
      expect(queryNoticeRows(db, sessionId)).toHaveLength(1);
      expect(queryRunRow(db, runId).retention_final_notice_at).toBe(finalAt);
      expect(warnings.some((w) => w.message.includes('Banner notification failed after notice persisted'))).toBe(true);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'final_notice_sent')).toBe(true);

      // 1ms before deadline: retained and not saved a second time.
      now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS - 1;
      decisions.length = 0;
      const tickBeforeDue = await sweep.tick();
      expect(tickBeforeDue.finalNoticesSent).toBe(0);
      expect(tickBeforeDue.cleaned).toBe(0);
      expect(saveAttempts).toHaveLength(1);
      expect(bannerCalls).toHaveLength(1);
      expect(rmAttempts).toHaveLength(0);
      expect(decisions.some((d) => d.runId === runId && d.reason === 'awaiting_removal_window')).toBe(true);
      expect(await fs.readFile(sentinelPath)).toEqual(sentinel);
    });

    it('sends normal final notice at 6 days, delays deadline on late retry, and blocks deletion when export is withdrawn during inspection', async () => {
      const ledger = makeLedger();
      const firstAt = now;

      // Control run: normal 6-day final offset -> 7-day deletion boundary.
      const controlSentinel = Buffer.from('CONTROL-6D-SENTINEL\n');
      const controlFolder = await createPlannedFolder('control-6d', controlSentinel);
      insertSession('sess-control-6d', controlFolder.dir);
      const controlRun = seedSucceededRun(ledger, {
        sessionId: 'sess-control-6d',
        folderPath: controlFolder.dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: null,
      });

      // Delayed final run: fails at 6d, succeeds at 6d + 12h -> deadline is 7d + 12h.
      const delayedSentinel = Buffer.from('DELAYED-FINAL-SENTINEL\n');
      const delayedFolder = await createPlannedFolder('delayed-final', delayedSentinel);
      insertSession('sess-delayed-final', delayedFolder.dir);
      const delayedRun = seedSucceededRun(ledger, {
        sessionId: 'sess-delayed-final',
        folderPath: delayedFolder.dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: null,
      });

      // Withdraw-on-inspect run: already has valid notices and export=1 until lstat fires.
      const withdrawSentinel = Buffer.from('WITHDRAW-EXPORT-SENTINEL\n');
      const withdrawFolder = await createPlannedFolder('withdraw-export', withdrawSentinel);
      insertSession('sess-withdraw-export', withdrawFolder.dir);
      const withdrawRun = seedSucceededRun(ledger, {
        sessionId: 'sess-withdraw-export',
        folderPath: withdrawFolder.dir,
        exportAvailable: 1,
        firstNoticeAt: firstAt,
        finalNoticeAt: firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
      });

      // 1ms before 6 days: no final notice attempted yet.
      now = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS - 1;
      await makeSweep().tick();
      expect(saveAttempts).toHaveLength(0);
      expect(decisions.some((d) => d.runId === controlRun && d.reason === 'retention_period_active')).toBe(true);

      // At 6 days: control succeeds, delayed fails save.
      now = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      await makeSweep({
        failSave: () => {
          const last = saveAttempts[saveAttempts.length - 1];
          return last?.sessionId === 'sess-delayed-final' ? new Error('transient save failure') : null;
        },
      }).tick();
      expect(queryRunRow(db, controlRun).retention_final_notice_at).toBe(now);
      expect(queryRunRow(db, delayedRun).retention_final_notice_at).toBeNull();
      expect(queryNoticeRows(db, 'sess-control-6d')).toHaveLength(1);
      expect(queryNoticeRows(db, 'sess-delayed-final')).toHaveLength(0);

      // At 6d + 12h: delayed final notice succeeds.
      const delayedFinalAt = firstAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS + 12 * HOUR_MS;
      now = delayedFinalAt;
      await makeSweep().tick();
      expect(queryRunRow(db, delayedRun).retention_final_notice_at).toBe(delayedFinalAt);
      expect(queryNoticeRows(db, 'sess-delayed-final')).toHaveLength(1);

      // At 7d - 1ms: control and withdraw are still retained.
      now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS - 1;
      decisions.length = 0;
      const beforeDue = await makeSweep().tick();
      expect(beforeDue.cleaned).toBe(0);
      expect(rmAttempts).toHaveLength(0);
      expect(await fs.readFile(controlFolder.sentinelPath)).toEqual(controlSentinel);
      expect(await fs.readFile(delayedFolder.sentinelPath)).toEqual(delayedSentinel);
      expect(await fs.readFile(withdrawFolder.sentinelPath)).toEqual(withdrawSentinel);

      // At exact 7d: control is cleaned once; withdraw loses export during lstat and is skipped; delayed awaits 24h after final.
      now = firstAt + CLOUD_RUN_RETENTION_PERIOD_MS;
      decisions.length = 0;
      const at7d = await makeSweep({
        onLstat: async (targetPath) => {
          const stat = await fs.lstat(targetPath);
          if (targetPath === withdrawFolder.dir) {
            db.prepare('UPDATE cloud_runs SET export_available = 0 WHERE run_id = ?').run(withdrawRun);
          }
          return stat;
        },
      }).tick();
      expect(at7d.cleaned).toBe(1);
      expect(rmAttempts).toEqual([controlFolder.dir]);
      expect(await pathExists(controlFolder.dir)).toBe(false);
      expect(queryRunRow(db, controlRun).workspace_status).toBe('cleaned');
      expect(queryRunRow(db, controlRun).workspace_cleaned_by).toBe('retention');
      expect(queryRunRow(db, withdrawRun).workspace_status).toBe('active');
      expect(decisions.some((d) => d.runId === withdrawRun && d.reason === 'export_unavailable_before_delete')).toBe(true);
      expect(decisions.some((d) => d.runId === delayedRun && d.reason === 'awaiting_removal_window')).toBe(true);
      expect(await fs.readFile(withdrawFolder.sentinelPath)).toEqual(withdrawSentinel);
      expect(await fs.readFile(delayedFolder.sentinelPath)).toEqual(delayedSentinel);

      // At max(first+7d, delayedFinal+24h) - 1ms: delayed still retained.
      const delayedDeadline = Math.max(
        firstAt + CLOUD_RUN_RETENTION_PERIOD_MS,
        delayedFinalAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
      );
      now = delayedDeadline - 1;
      const beforeDelayedDue = await makeSweep().tick();
      expect(beforeDelayedDue.cleaned).toBe(0);
      expect(rmAttempts).toEqual([controlFolder.dir]);
      expect(await fs.readFile(delayedFolder.sentinelPath)).toEqual(delayedSentinel);

      // At exact delayedDeadline: delayed control is cleaned once.
      now = delayedDeadline;
      const atDelayedDue = await makeSweep().tick();
      expect(atDelayedDue.cleaned).toBe(1);
      expect(rmAttempts).toEqual([controlFolder.dir, delayedFolder.dir]);
      expect(await pathExists(delayedFolder.dir)).toBe(false);
      expect(queryRunRow(db, delayedRun).workspace_status).toBe('cleaned');
      expect(await fs.readFile(withdrawFolder.sentinelPath)).toEqual(withdrawSentinel);
    });
  });
});
