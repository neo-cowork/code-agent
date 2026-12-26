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
  CLOUD_RUN_RETENTION_RETRY_INITIAL_MS,
  CLOUD_RUN_RETENTION_RETRY_MAX_MS,
  WEB_SERVER_SERVICE,
} from '../../../src/shared/constants';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { createAgentRouter } from '../../../src/web/routes/agent';
import * as databaseServiceModule from '../../../src/host/services/core/databaseService';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ACCOUNT = 'acct_retention';

const schemaLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof applySchema>[1];

interface TestLogger {
  info: (message: string, ...args: unknown[]) => void;
  warn: (message: string, ...args: unknown[]) => void;
  error: (message: string, ...args: unknown[]) => void;
  debug: (message: string, ...args: unknown[]) => void;
}

function makeLogger(): TestLogger {
  const noop = (_message: string, ..._args: unknown[]) => {};
  return {
    info: vi.fn(noop),
    warn: vi.fn(noop),
    error: vi.fn(noop),
    debug: vi.fn(noop),
  };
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

describe('CloudRunRetentionSweep', () => {
  let db: BetterSqlite3.Database;
  let tmpRoot: string;
  let workRoot: string;
  let env: NodeJS.ProcessEnv;
  let now: number;
  let logs: TestLogger;
  let savedMessages: Array<{ sessionId: string; message: Message }>;
  let banners: Array<{ sessionId: string; title: string; body: string }>;
  let runRegistry: RunRegistry;
  let activeSessions: Set<string>;
  let seq = 0;

  beforeEach(async () => {
    db = new Database(':memory:');
    applySchema(db, schemaLogger);
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-retention-'));
    env = { HOME: tmpRoot, CODE_AGENT_DATA_DIR: path.join(tmpRoot, '.code-agent') };
    workRoot = getDefaultWorkDirectory(env);
    await fs.mkdir(workRoot, { recursive: true });
    // Anchor injected clock slightly ahead of real filesystem birthtime.
    now = Date.now() + 60_000;
    logs = makeLogger();
    savedMessages = [];
    banners = [];
    activeSessions = new Set<string>();
    runRegistry = {
      getBySessionId: (sessionId: string) => (activeSessions.has(sessionId) ? ({} as never) : undefined),
    } as unknown as RunRegistry;
    seq = 0;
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

  function insertSession(sessionId: string, workingDirectory: string | null = null, deleted = false): void {
    db.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at, is_deleted)
      VALUES (?, ?, 'anthropic', 'claude', ?, ?, ?, ?)
    `).run(sessionId, `Session ${sessionId}`, workingDirectory, now, now, deleted ? 1 : 0);
  }

  function insertUserMessage(sessionId: string, content: string, timestamp: number): void {
    seq += 1;
    db.prepare(`
      INSERT INTO messages (id, session_id, role, content, timestamp, is_meta, visibility)
      VALUES (?, ?, 'user', ?, ?, 0, 'active')
    `).run(`msg-${seq}`, sessionId, content, timestamp);
  }

  async function createPlannedFolder(suffix: string, fileName = 'report.txt'): Promise<string> {
    const dir = path.join(workRoot, `任务_1201_${suffix}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, fileName), `content-${suffix}`);
    return dir;
  }

  function seedRun(
    ledger: CloudRunLedger,
    options: {
      sessionId: string;
      folderPath?: string | null;
      finalState?: 'running' | 'queued' | 'waiting-approval' | 'waiting-reconnect' | 'succeeded' | 'failed';
      exportAvailable?: number | null;
      firstNoticeAt?: number | null;
      finalNoticeAt?: number | null;
      workspaceStatus?: string;
    },
  ): string {
    const created = ledger.createRun({ sessionId: options.sessionId, trigger: 'manual' });
    const runId = created.runId;
    if (options.finalState !== 'queued') {
      ledger.transition(runId, 'running');
      if (options.folderPath) {
        ledger.setWorkspacePath(runId, options.folderPath);
      }
      if (options.finalState && options.finalState !== 'running') {
        ledger.transition(runId, options.finalState);
      }
    } else if (options.folderPath) {
      db.prepare('UPDATE cloud_runs SET workspace_path = ? WHERE run_id = ?').run(options.folderPath, runId);
    }

    if (options.exportAvailable !== undefined) {
      db.prepare('UPDATE cloud_runs SET export_available = ? WHERE run_id = ?').run(options.exportAvailable, runId);
    }
    if (options.firstNoticeAt !== undefined) {
      db.prepare('UPDATE cloud_runs SET retention_notice_at = ? WHERE run_id = ?').run(options.firstNoticeAt, runId);
    }
    if (options.finalNoticeAt !== undefined) {
      db.prepare('UPDATE cloud_runs SET retention_final_notice_at = ? WHERE run_id = ?').run(options.finalNoticeAt, runId);
    }
    if (options.workspaceStatus !== undefined) {
      db.prepare('UPDATE cloud_runs SET workspace_status = ? WHERE run_id = ?').run(options.workspaceStatus, runId);
    }
    return runId;
  }

  function makeSweep(overrides: Partial<ConstructorParameters<typeof CloudRunRetentionSweep>[0]> = {}): CloudRunRetentionSweep {
    return new CloudRunRetentionSweep({
      db,
      runRegistry,
      clock,
      env,
      locale: () => 'zh',
      saveNoticeMessage: async (sessionId, message) => {
        savedMessages.push({ sessionId, message });
      },
      notifyBanner: (data) => {
        banners.push(data);
        return true;
      },
      logger: logs,
      ...overrides,
    });
  }

  describe('① Parked and live runs do not expire', () => {
    it('keeps folders and active status for queued, running, waiting-approval, waiting-reconnect, and live-session terminal runs 30 days later', async () => {
      const ledger = makeLedger();
      const states: Array<{ name: string; state: 'queued' | 'running' | 'waiting-approval' | 'waiting-reconnect' }> = [
        { name: 'queued', state: 'queued' },
        { name: 'running', state: 'running' },
        { name: 'approval', state: 'waiting-approval' },
        { name: 'reconnect', state: 'waiting-reconnect' },
      ];

      const tracked: Array<{ runId: string; dir: string }> = [];
      for (const item of states) {
        const sid = `sess-${item.name}`;
        const dir = await createPlannedFolder(item.name);
        insertSession(sid, dir);
        const runId = seedRun(ledger, {
          sessionId: sid,
          folderPath: dir,
          finalState: item.state,
          exportAvailable: 1,
          firstNoticeAt: now,
          finalNoticeAt: now + 6 * DAY_MS,
        });
        tracked.push({ runId, dir });
      }

      const liveSid = 'sess-live-registry';
      const liveDir = await createPlannedFolder('live-term');
      insertSession(liveSid, liveDir);
      const liveTermRunId = seedRun(ledger, {
        sessionId: liveSid,
        folderPath: liveDir,
        finalState: 'succeeded',
        exportAvailable: 1,
        firstNoticeAt: now,
        finalNoticeAt: now + 6 * DAY_MS,
      });
      activeSessions.add(liveSid);

      const nonTermSid = 'sess-other-nonterm';
      const nonTermDir = await createPlannedFolder('nonterm-sibling');
      insertSession(nonTermSid, nonTermDir);
      const nonTermTermRunId = seedRun(ledger, {
        sessionId: nonTermSid,
        folderPath: nonTermDir,
        finalState: 'succeeded',
        exportAvailable: 1,
        firstNoticeAt: now,
        finalNoticeAt: now + 6 * DAY_MS,
      });
      seedRun(ledger, { sessionId: nonTermSid, finalState: 'waiting-approval' });

      now += 30 * DAY_MS;
      const result = await makeSweep().tick();

      expect(result.cleaned).toBe(0);
      expect(savedMessages).toHaveLength(0);
      for (const { runId, dir } of [...tracked, { runId: liveTermRunId, dir: liveDir }, { runId: nonTermTermRunId, dir: nonTermDir }]) {
        expect(await pathExists(dir)).toBe(true);
        expect(ledger.getRun(runId)?.workspaceStatus).toBe('active');
      }
    });

    it('leaves countInFlight and queue positions identical across a tick that deletes, fails, and retries', async () => {
      const ledger = makeLedger();
      // 2 in-flight runs + 2 queued runs to exercise quota and queue positions
      insertSession('sess-q1');
      insertSession('sess-q2');
      insertSession('sess-q3');
      insertSession('sess-q4');
      ledger.admit({ sessionId: 'sess-q1', trigger: 'manual', requestJson: '{}' });
      ledger.admit({ sessionId: 'sess-q2', trigger: 'manual', requestJson: '{}' });
      const q3 = ledger.admit({ sessionId: 'sess-q3', trigger: 'manual', requestJson: '{}' }).record;
      const q4 = ledger.admit({ sessionId: 'sess-q4', trigger: 'manual', requestJson: '{}' }).record;

      const delDir = await createPlannedFolder('q-del');
      const failDir = await createPlannedFolder('q-fail');
      const retryDir = await createPlannedFolder('q-retry');
      insertSession('sess-del', delDir);
      insertSession('sess-fail', failDir);
      insertSession('sess-retry', retryDir);

      const delRun = seedRun(ledger, {
        sessionId: 'sess-del', folderPath: delDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
      });
      const failRun = seedRun(ledger, {
        sessionId: 'sess-fail', folderPath: failDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
      });
      const retryRun = seedRun(ledger, {
        sessionId: 'sess-retry', folderPath: retryDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
        workspaceStatus: 'cleanup_failed',
      });
      db.prepare(`
        UPDATE cloud_runs
        SET cleanup_attempt_count = 1, cleanup_error_class = 'other', last_cleanup_attempt_at = ?, next_cleanup_retry_at = ?
        WHERE run_id = ?
      `).run(now + 7 * DAY_MS, now + 7 * DAY_MS + HOUR_MS, retryRun);

      now += 8 * DAY_MS;

      const inFlightBefore = ledger.countInFlight(ACCOUNT);
      const queueBefore = ledger.queuedSnapshot();
      expect(queueBefore.map((r) => ({ runId: r.runId, queuePosition: r.queuePosition }))).toEqual([
        { runId: q3.runId, queuePosition: 1 },
        { runId: q4.runId, queuePosition: 2 },
      ]);

      const sweep = makeSweep({
        fsOps: {
          rm: async (target, opts) => {
            if (target === failDir) throw errnoError('EIO');
            await fs.rm(target, opts);
          },
        },
      });
      const result = await sweep.tick();

      expect(result.cleaned).toBe(2);
      expect(result.failed).toBe(1);
      expect(ledger.getRun(delRun)?.workspaceStatus).toBe('cleaned');
      expect(ledger.getRun(retryRun)?.workspaceStatus).toBe('cleaned');
      expect(ledger.getRun(failRun)?.workspaceStatus).toBe('cleanup_failed');
      expect(ledger.countInFlight(ACCOUNT)).toBe(inFlightBefore);
      expect(ledger.queuedSnapshot()).toEqual(queueBefore);
    });
  });

  describe('② No path to cleaned without both gates', () => {
    const blockedCases = [
      { name: 'no notice', firstOffset: null, finalOffset: null, exportAvailable: 1, failSave: false, laterUserMsg: false, withdrawExport: false },
      { name: 'only first notice', firstOffset: 0, finalOffset: null, exportAvailable: 1, failSave: false, laterUserMsg: false, withdrawExport: false },
      { name: 'final notice under 24h old', firstOffset: 0, finalOffset: 7 * DAY_MS + 2 * HOUR_MS, exportAvailable: 1, failSave: false, laterUserMsg: false, withdrawExport: false },
      { name: 'failed message save', firstOffset: null, finalOffset: null, exportAvailable: 1, failSave: true, laterUserMsg: false, withdrawExport: false },
      { name: 'notice older than basis', firstOffset: 0, finalOffset: 6 * DAY_MS, exportAvailable: 1, failSave: false, laterUserMsg: true, withdrawExport: false },
      { name: 'export NULL', firstOffset: 0, finalOffset: 6 * DAY_MS, exportAvailable: null, failSave: false, laterUserMsg: false, withdrawExport: false },
      { name: 'export 0', firstOffset: 0, finalOffset: 6 * DAY_MS, exportAvailable: 0, failSave: false, laterUserMsg: false, withdrawExport: false },
      { name: 'export withdrawn after notices', firstOffset: 0, finalOffset: 6 * DAY_MS, exportAvailable: 1, failSave: false, laterUserMsg: false, withdrawExport: true },
    ] as const;

    it.each(blockedCases)('does not delete when: $name', async (tc) => {
      const ledger = makeLedger();
      const base = now;
      const sid = `sess-gate-${tc.name.replace(/\W+/g, '-')}`;
      const dir = await createPlannedFolder(`gate-${tc.name.replace(/\W+/g, '-')}`);
      insertSession(sid, dir);
      const runId = seedRun(ledger, {
        sessionId: sid,
        folderPath: dir,
        finalState: 'succeeded',
        exportAvailable: tc.exportAvailable,
        firstNoticeAt: tc.firstOffset === null ? null : base + tc.firstOffset,
        finalNoticeAt: tc.finalOffset === null ? null : base + tc.finalOffset,
      });

      if (tc.laterUserMsg) {
        insertUserMessage(sid, 'keep going', base + 6 * DAY_MS + HOUR_MS);
      }
      if (tc.withdrawExport) {
        db.prepare('UPDATE cloud_runs SET export_available = 0 WHERE run_id = ?').run(runId);
      }

      now = base + 8 * DAY_MS;
      const sweep = makeSweep({
        saveNoticeMessage: async (sessionId, message) => {
          if (tc.failSave) throw new Error('disk full');
          savedMessages.push({ sessionId, message });
        },
      });
      const result = await sweep.tick();

      expect(result.cleaned).toBe(0);
      expect(await pathExists(dir)).toBe(true);
      expect(ledger.getRun(runId)?.workspaceStatus).toBe('active');
      if (tc.failSave) {
        expect(ledger.getRun(runId)?.retentionNoticeAt).toBeNull();
      }
    });

    it('batches notices per session and kind, tolerates banner failure, formats zh/en without paths/ids, and cleans when all gates pass', async () => {
      const ledger = makeLedger();
      const sid = 'sess-happy';
      const dir1 = await createPlannedFolder('happy-1');
      const dir2 = await createPlannedFolder('happy-2');
      insertSession(sid, dir2);

      const run1 = seedRun(ledger, { sessionId: sid, folderPath: dir1, finalState: 'succeeded', exportAvailable: 1 });
      const run2 = seedRun(ledger, { sessionId: sid, folderPath: dir2, finalState: 'succeeded', exportAvailable: 1 });

      const transitionsBefore = ledger.listTransitions();
      const sweep = makeSweep({
        notifyBanner: () => {
          throw new Error('banner unavailable');
        },
      });

      // Tick 1: one batched first notice for both runs; banner failure does not undo recorded timestamp.
      const t1 = await sweep.tick();
      expect(t1.firstNoticesSent).toBe(1);
      expect(savedMessages).toHaveLength(1);
      expect(savedMessages[0].message.content).not.toContain(dir1);
      expect(savedMessages[0].message.content).not.toContain(run1);
      expect(savedMessages[0].message.content).not.toContain(sid);
      expect(ledger.getRun(run1)?.retentionNoticeAt).toBe(now);
      expect(ledger.getRun(run2)?.retentionNoticeAt).toBe(now);

      // Tick 2: 6 days later -> one batched final notice (test English locale too).
      now += CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
      const enSweep = makeSweep({ locale: () => 'en' });
      const t2 = await enSweep.tick();
      expect(t2.finalNoticesSent).toBe(1);
      expect(savedMessages).toHaveLength(2);
      expect(savedMessages[1].message.content).toContain('24 hours');
      expect(savedMessages[1].message.content).not.toContain(dir2);
      expect(savedMessages[1].message.content).not.toContain(run2);

      // Tick 3: 24 hours later (7 days since first, 24h since final) -> both cleaned.
      now += CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS;
      const t3 = await enSweep.tick();
      expect(t3.cleaned).toBe(2);
      expect(await pathExists(dir1)).toBe(false);
      expect(await pathExists(dir2)).toBe(false);

      for (const [runId, dir] of [[run1, dir1], [run2, dir2]] as const) {
        const rec = ledger.getRun(runId)!;
        expect(rec.workspaceStatus).toBe('cleaned');
        expect(rec.workspaceCleanedAt).toBe(now);
        expect(rec.workspaceCleanedBy).toBe('retention');
        expect(rec.state).toBe('succeeded');
        expect(rec.workspacePath).toBe(dir);
      }
      expect(ledger.listTransitions()).toEqual(transitionsBefore);
    });

    it('gives no notice for missing session and skips overlapping ticks', async () => {
      const ledger = makeLedger();
      const dir = await createPlannedFolder('missing-sess');
      const runId = seedRun(ledger, { sessionId: 'sess-missing', folderPath: dir, finalState: 'succeeded', exportAvailable: 1 });
      const res = await makeSweep().tick();
      expect(res.firstNoticesSent).toBe(0);
      expect(ledger.getRun(runId)?.retentionNoticeAt).toBeNull();
      expect(await pathExists(dir)).toBe(true);

      // Overlap guard
      insertSession('sess-overlap', dir);
      const dir2 = await createPlannedFolder('overlap');
      seedRun(ledger, { sessionId: 'sess-overlap', folderPath: dir2, finalState: 'succeeded', exportAvailable: 1 });
      let releaseSave!: () => void;
      const saveBlocked = new Promise<void>((resolve) => { releaseSave = resolve; });
      const overlapSweep = makeSweep({
        saveNoticeMessage: async (sessionId, message) => {
          await saveBlocked;
          savedMessages.push({ sessionId, message });
        },
      });
      const firstTick = overlapSweep.tick();
      const secondTick = await overlapSweep.tick();
      expect(secondTick.skipped).toBe(true);
      releaseSave();
      const firstRes = await firstTick;
      expect(firstRes.skipped).toBe(false);
      expect(firstRes.firstNoticesSent).toBe(1);
    });
  });

  describe('③ lost is not cleaned', () => {
    it('marks missing folder as lost, crash-after-removal as cleaned, and unreadable parent as cleanup_failed', async () => {
      const ledger = makeLedger();
      const base = now;

      // Case A: folder missing beforehand, parent readable -> lost
      const missingDir = await createPlannedFolder('missing');
      insertSession('sess-missing-dir', missingDir);
      const missingRun = seedRun(ledger, {
        sessionId: 'sess-missing-dir', folderPath: missingDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      await fs.rm(missingDir, { recursive: true, force: true });

      // Case B: crash after removal before status write -> cleaned on next tick
      const crashDir = await createPlannedFolder('crash');
      insertSession('sess-crash', crashDir);
      const crashRun = seedRun(ledger, {
        sessionId: 'sess-crash', folderPath: crashDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });

      // Case C: folder missing + parent unreadable -> cleanup_failed
      const unreadableDir = await createPlannedFolder('unreadable-parent');
      insertSession('sess-unreadable', unreadableDir);
      const unreadableRun = seedRun(ledger, {
        sessionId: 'sess-unreadable', folderPath: unreadableDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      await fs.rm(unreadableDir, { recursive: true, force: true });

      now = base + 8 * DAY_MS;

      // Run tick for Case A
      await makeSweep({
        fsOps: {
          readdir: async (p) => {
            if (p === workRoot) return [];
            return fs.readdir(p);
          },
        },
      }).tick();
      expect(ledger.getRun(missingRun)?.workspaceStatus).toBe('lost');
      expect(ledger.getRun(missingRun)?.workspaceCleanedAt).toBeNull();

      // Re-test Case C with unreadable parent (reset unreadableRun to active first)
      db.prepare(`
        UPDATE cloud_runs SET workspace_status = 'active', last_cleanup_attempt_at = NULL, next_cleanup_retry_at = NULL
        WHERE run_id = ?
      `).run(unreadableRun);
      await makeSweep({
        fsOps: {
          readdir: async () => {
            throw errnoError('EACCES');
          },
        },
      }).tick();
      expect(ledger.getRun(unreadableRun)?.workspaceStatus).toBe('cleanup_failed');
      expect(ledger.getRun(unreadableRun)?.cleanupErrorClass).toBe('permission');

      // Case B: simulate crash after rm succeeded (attempt recorded, folder gone, status still active)
      now = base;
      const crashDir2 = await createPlannedFolder('crash2');
      insertSession('sess-crash2', crashDir2);
      const crashRun2 = seedRun(ledger, {
        sessionId: 'sess-crash2', folderPath: crashDir2, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      now = base + 8 * DAY_MS;
      // Inject a crash right after rm removes the folder by throwing an error in markCleaned?
      // Simpler: verify recordCleanupAttempt happens before rm, and if process dies right after rm, next tick marks cleaned.
      let attemptRecordedBeforeRm = false;
      const crashSweep = makeSweep({
        fsOps: {
          rm: async (target, opts) => {
            attemptRecordedBeforeRm = ledger.getRun(crashRun2)?.lastCleanupAttemptAt !== null;
            await fs.rm(target, opts);
            throw new Error('simulated crash before markCleaned');
          },
        },
      });
      await crashSweep.tick().catch(() => {});
      expect(attemptRecordedBeforeRm).toBe(true);
      expect(await pathExists(crashDir2)).toBe(false);
      // Restore active status as if process crashed right after rm (before either markCleaned or recordCleanupFailure ran)
      db.prepare(`
        UPDATE cloud_runs
        SET workspace_status = 'active', cleanup_error_class = NULL, cleanup_attempt_count = NULL, next_cleanup_retry_at = NULL
        WHERE run_id = ?
      `).run(crashRun2);
      expect(ledger.getRun(crashRun)?.workspaceStatus).toBe('cleaned');

      now += HOUR_MS;
      const recoveryRes = await makeSweep().tick();
      expect(recoveryRes.cleaned).toBe(1);
      expect(ledger.getRun(crashRun2)?.workspaceStatus).toBe('cleaned');
      expect(ledger.getRun(crashRun2)?.workspaceCleanedBy).toBe('retention');
    });
  });

  describe('④ Failure classes, backoff, 7-day stop, and eventual retry success', () => {
    it('classifies all four error classes, enforces doubling backoff to 24h, stops at 7 days with one notice, and allows retry success', async () => {
      const ledger = makeLedger();
      const base = now;

      const classes: Array<{ name: string; err: Error; expected: string }> = [
        { name: 'storage', err: errnoError('EIO'), expected: 'storage-unavailable' },
        { name: 'perm', err: errnoError('EACCES'), expected: 'permission' },
        { name: 'partial', err: errnoError('ENOTEMPTY'), expected: 'partial' },
        { name: 'other', err: new Error('boom'), expected: 'other' },
      ];

      for (const item of classes) {
        now = base;
        const sid = `sess-err-${item.name}`;
        const dir = await createPlannedFolder(`err-${item.name}`);
        insertSession(sid, dir);
        const runId = seedRun(ledger, {
          sessionId: sid, folderPath: dir, finalState: 'succeeded',
          exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
        });
        now = base + 8 * DAY_MS;
        await makeSweep({
          fsOps: { rm: async () => { throw item.err; } },
        }).tick();
        const rec = ledger.getRun(runId)!;
        expect(rec.workspaceStatus).toBe('cleanup_failed');
        expect(rec.cleanupErrorClass).toBe(item.expected);
        expect(rec.cleanupAttemptCount).toBe(1);
        expect(rec.lastCleanupAttemptAt).toBe(now);
        expect(rec.nextCleanupRetryAt).toBe(now + CLOUD_RUN_RETENTION_RETRY_INITIAL_MS);
        // Mark lost so it does not interfere with subsequent loop iterations
        db.prepare(`UPDATE cloud_runs SET workspace_status = 'lost' WHERE run_id = ?`).run(runId);
      }

      // Full backoff schedule until 7-day cap
      now = base;
      const capDir = await createPlannedFolder('backoff-cap');
      insertSession('sess-cap', capDir);
      const capRun = seedRun(ledger, {
        sessionId: 'sess-cap', folderPath: capDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });

      const expectedDelays = [
        1 * HOUR_MS, 2 * HOUR_MS, 4 * HOUR_MS, 8 * HOUR_MS, 16 * HOUR_MS,
        CLOUD_RUN_RETENTION_RETRY_MAX_MS, CLOUD_RUN_RETENTION_RETRY_MAX_MS,
        CLOUD_RUN_RETENTION_RETRY_MAX_MS, CLOUD_RUN_RETENTION_RETRY_MAX_MS,
        CLOUD_RUN_RETENTION_RETRY_MAX_MS,
      ];

      now = base + 8 * DAY_MS;
      const alwaysFail = makeSweep({
        fsOps: { rm: async () => { throw errnoError('EIO'); } },
      });

      for (let i = 0; i < expectedDelays.length; i++) {
        await alwaysFail.tick();
        const rec = ledger.getRun(capRun)!;
        expect(rec.cleanupAttemptCount).toBe(i + 1);
        expect(rec.nextCleanupRetryAt).toBe(now + expectedDelays[i]);
        // Calling tick before nextCleanupRetryAt does nothing
        now += expectedDelays[i] - 1000;
        await alwaysFail.tick();
        expect(ledger.getRun(capRun)?.cleanupAttemptCount).toBe(i + 1);
        now += 1000;
      }

      // Attempt 11 pushes cumulative delays to 175h >= 168h (7 days) -> stop retrying and tell user once
      savedMessages.length = 0;
      await alwaysFail.tick();
      const stopped = ledger.getRun(capRun)!;
      expect(stopped.workspaceStatus).toBe('cleanup_failed');
      expect(stopped.cleanupAttemptCount).toBe(11);
      expect(stopped.cleanupErrorClass).toBe('storage-unavailable');
      expect(stopped.lastCleanupAttemptAt).toBe(now);
      expect(stopped.nextCleanupRetryAt).toBeNull();
      expect(stopped.cleanupExhaustedNotifiedAt).toBe(now);
      expect(savedMessages).toHaveLength(1);

      // Further ticks do not retry and do not send a second message
      now += 2 * DAY_MS;
      await alwaysFail.tick();
      expect(ledger.getRun(capRun)?.cleanupAttemptCount).toBe(11);
      expect(savedMessages).toHaveLength(1);

      // A later retry that succeeds ends as cleaned with cause 'retry'
      now = base;
      const recoverDir = await createPlannedFolder('retry-ok');
      insertSession('sess-recover', recoverDir);
      const recoverRun = seedRun(ledger, {
        sessionId: 'sess-recover', folderPath: recoverDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      now = base + 8 * DAY_MS;
      await makeSweep({ fsOps: { rm: async () => { throw errnoError('EBUSY'); } } }).tick();
      expect(ledger.getRun(recoverRun)?.workspaceStatus).toBe('cleanup_failed');
      now += HOUR_MS;
      const okRes = await makeSweep().tick();
      expect(okRes.cleaned).toBe(1);
      expect(await pathExists(recoverDir)).toBe(false);
      expect(ledger.getRun(recoverRun)?.workspaceStatus).toBe('cleaned');
      expect(ledger.getRun(recoverRun)?.workspaceCleanedBy).toBe('retry');
    });
  });

  describe('⑤ Only registered run folders are deleted', () => {
    it.each(['exact', 'child', 'planned', 'loop', 'owner'])(
      'I1 protects a workspace alias (%s)', async (kind) => {
        const ledger = makeLedger();
        const dir = await createPlannedFolder('alias');
        const alias = path.join(tmpRoot, 'alias');
        await fs.symlink(kind === 'loop' ? alias : dir, alias);
        if (kind === 'child') await fs.mkdir(path.join(dir, 'child'));
        insertSession('owner', kind === 'owner' ? alias : dir);
        const id = seedRun(ledger, {
          sessionId: 'owner', folderPath: dir, finalState: 'succeeded',
          exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
        });
        now += 8 * DAY_MS;
        if (kind === 'owner') {
          insertUserMessage('owner', 'continue', now - HOUR_MS);
        } else {
          insertSession('fork', kind === 'child' || kind === 'planned' ? path.join(alias, kind) : alias);
        }

        const result = await makeSweep().tick();
        expect(result.firstNoticesSent).toBe(kind === 'owner' ? 1 : 0);
        expect(result.cleaned).toBe(0);
        expect(ledger.getRun(id)?.workspaceStatus).toBe('active');
        expect(await fs.readFile(path.join(dir, 'report.txt'), 'utf8')).toBe('content-alias');
        if (kind === 'owner') {
          expect(ledger.getRun(id)?.retentionNoticeAt).toBe(now);
        } else {
          // An unrelated planned directory must not prevent cleanup indefinitely.
          db.prepare('UPDATE sessions SET working_directory = ? WHERE id = ?')
            .run(path.join(tmpRoot, 'unrelated'), 'fork');
          expect((await makeSweep().tick()).cleaned).toBe(1);
        }
      },
    );

    it.each(['live', 'fork', 'export', 'session', 'notice', 'transition'])(
      'rechecks %s after directory inspection on retry', async (change) => {
        const ledger = makeLedger();
        const dir = await createPlannedFolder('race');
        insertSession('owner', dir);
        const id = seedRun(ledger, {
          sessionId: 'owner', folderPath: dir, finalState: 'succeeded',
          exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
        });
        now += 8 * DAY_MS;
        await makeSweep({ fsOps: { rm: async () => { throw errnoError('EIO'); } } }).tick();
        expect(ledger.getRun(id)?.cleanupAttemptCount).toBe(1);
        now += HOUR_MS;
        const inspect = vi.fn(async (target: string) => {
          const stat = await fs.lstat(target);
          if (change === 'live') activeSessions.add('owner');
          if (change === 'fork') insertSession('fork', path.join(dir, 'sub'));
          if (change === 'export') db.exec('UPDATE cloud_runs SET export_available = NULL');
          if (change === 'session') db.exec('UPDATE sessions SET is_deleted = 1');
          if (change === 'notice') db.exec('UPDATE cloud_runs SET retention_notice_at = NULL');
          if (change === 'transition') db.exec('DELETE FROM cloud_run_transitions');
          return stat;
        });
        await makeSweep({ fsOps: { lstat: inspect } }).tick();
        expect(inspect).toHaveBeenCalledOnce();
        expect(await pathExists(dir)).toBe(true);
        expect(ledger.getRun(id)?.workspaceStatus).toBe('cleanup_failed');
      },
    );

    it.each([false, true])('FB-6166 protects a local replacement with the same name (retry=%s)', async (retry) => {
      const ledger = makeLedger();
      const dir = await createPlannedFolder('replacement');
      insertSession('cloud', dir);
      now = Math.ceil((await fs.lstat(dir)).birthtimeMs);
      const terminal = now;
      const id = seedRun(ledger, {
        sessionId: 'cloud', folderPath: dir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
      });
      now += 8 * DAY_MS;
      if (retry) {
        await makeSweep({ fsOps: { rm: async () => { throw errnoError('EIO'); } } }).tick();
        expect(ledger.getRun(id)?.workspaceStatus).toBe('cleanup_failed');
        now += HOUR_MS;
      }
      await fs.rm(dir, { recursive: true });
      insertSession('local', dir);
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(terminal));
      await fs.mkdir(dir);
      const file = path.join(dir, 'local.txt');
      await fs.writeFile(file, 'precious');
      expect((await fs.lstat(dir)).birthtimeMs).toBeGreaterThan(terminal);
      await makeSweep().tick();
      expect(await fs.readFile(file, 'utf8')).toBe('precious');
      // Moving the local session elsewhere must not make its files disposable.
      db.exec("UPDATE sessions SET working_directory = NULL WHERE id = 'local'");
      await makeSweep().tick();
      expect(await pathExists(file)).toBe(true);
      expect(await fs.readFile(file, 'utf8')).toBe('precious');
      expect(ledger.getRun(id)?.workspaceStatus).toBe('lost');
    });

    it('preserves NULL path, work root, outside path, symlink, user-named folder, other-session folder/subfolder, throwing ownership query, and recreated folders (first delete and retry)', async () => {
      const ledger = makeLedger();
      const base = now;

      const outsideDir = path.join(tmpRoot, '任务_1201_outside');
      await fs.mkdir(outsideDir, { recursive: true });
      const userNamedDir = path.join(workRoot, 'my-custom-project');
      await fs.mkdir(userNamedDir, { recursive: true });
      const symlinkTarget = path.join(tmpRoot, 'real-target');
      await fs.mkdir(symlinkTarget, { recursive: true });
      const symlinkDir = path.join(workRoot, '任务_1201_symlink');
      await fs.symlink(symlinkTarget, symlinkDir);

      const sharedDir = await createPlannedFolder('shared-exact');
      const parentOfForkDir = await createPlannedFolder('shared-inside');
      const forkSubdir = path.join(parentOfForkDir, 'sub');
      await fs.mkdir(forkSubdir, { recursive: true });

      insertSession('sess-null');
      insertSession('sess-root', workRoot);
      insertSession('sess-outside', outsideDir);
      insertSession('sess-user-named', userNamedDir);
      insertSession('sess-symlink', symlinkDir);
      insertSession('sess-owner-1', sharedDir);
      insertSession('sess-other-1', sharedDir);
      insertSession('sess-owner-2', parentOfForkDir);
      insertSession('sess-other-2', forkSubdir);

      const runs = [
        seedRun(ledger, { sessionId: 'sess-null', folderPath: null, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-root', folderPath: workRoot, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-outside', folderPath: outsideDir, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-user-named', folderPath: userNamedDir, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-symlink', folderPath: symlinkDir, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-owner-1', folderPath: sharedDir, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
        seedRun(ledger, { sessionId: 'sess-owner-2', folderPath: parentOfForkDir, finalState: 'succeeded', exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS }),
      ];

      now = base + 8 * DAY_MS;
      const res = await makeSweep().tick();
      expect(res.cleaned).toBe(0);
      for (const dir of [workRoot, outsideDir, userNamedDir, symlinkDir, symlinkTarget, sharedDir, parentOfForkDir]) {
        expect(await pathExists(dir)).toBe(true);
      }
      for (const runId of runs) {
        expect(ledger.getRun(runId)?.workspaceStatus).toBe('active');
      }

      // Throwing ownership query deletes nothing
      now = base;
      const throwDir = await createPlannedFolder('throw-own');
      insertSession('sess-throw-own', throwDir);
      const throwRun = seedRun(ledger, {
        sessionId: 'sess-throw-own', folderPath: throwDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      now = base + 8 * DAY_MS;
      await makeSweep({
        listOtherSessionWorkingDirectories: () => { throw new Error('sqlite busy'); },
      }).tick();
      expect(await pathExists(throwDir)).toBe(true);
      expect(ledger.getRun(throwRun)?.workspaceStatus).toBe('active');

      // Folder rebuilt by a local session after terminalAt survives at first deletion AND at retry
      now = base;
      const rebuiltFirstDir = await createPlannedFolder('rebuilt-first');
      insertSession('sess-rebuilt-first', rebuiltFirstDir);
      const pastTerminal = Date.now() - 60_000;
      const rebuiltFirstRun = seedRun(ledger, {
        sessionId: 'sess-rebuilt-first', folderPath: rebuiltFirstDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      db.prepare('UPDATE cloud_run_transitions SET at = ? WHERE run_id = ?').run(pastTerminal, rebuiltFirstRun);

      const rebuiltRetryDir = await createPlannedFolder('rebuilt-retry');
      insertSession('sess-rebuilt-retry', rebuiltRetryDir);
      const rebuiltRetryRun = seedRun(ledger, {
        sessionId: 'sess-rebuilt-retry', folderPath: rebuiltRetryDir, finalState: 'succeeded',
        exportAvailable: 1, firstNoticeAt: base, finalNoticeAt: base + 6 * DAY_MS,
      });
      // First attempt fails while folder is original (birthtime <= terminalAt)
      now = base + 8 * DAY_MS;
      await makeSweep({
        fsOps: { rm: async () => { throw errnoError('EIO'); } },
      }).tick();
      expect(ledger.getRun(rebuiltRetryRun)?.workspaceStatus).toBe('cleanup_failed');
      // Now simulate local session rebuilding rebuiltRetryDir after terminalAt
      db.prepare('UPDATE cloud_run_transitions SET at = ? WHERE run_id = ?').run(pastTerminal, rebuiltRetryRun);
      await fs.rm(rebuiltRetryDir, { recursive: true, force: true });
      await fs.mkdir(rebuiltRetryDir, { recursive: true });
      await fs.writeFile(path.join(rebuiltRetryDir, 'local-user-file.txt'), 'precious');

      now += HOUR_MS;
      await makeSweep().tick();

      expect(await pathExists(path.join(rebuiltFirstDir, 'report.txt'))).toBe(true);
      expect(ledger.getRun(rebuiltFirstRun)?.workspaceStatus).toBe('lost');
      expect(await pathExists(path.join(rebuiltRetryDir, 'local-user-file.txt'))).toBe(true);
      expect(ledger.getRun(rebuiltRetryRun)?.workspaceStatus).toBe('lost');
    });
  });

  describe('⑥ Wiring through createAgentRouter startup hook', () => {
    it('starts CloudRunRetentionSweep in service mode after startup sweep settles, and not in desktop mode', async () => {
      const prevMode = process.env[WEB_SERVER_SERVICE.MODE_ENV];
      const startSpy = vi.spyOn(CloudRunRetentionSweep.prototype, 'start').mockImplementation(() => () => {});
      vi.spyOn(databaseServiceModule, 'getDatabase').mockReturnValue({
        getDb: () => db,
        getCloudRunLedger: () => makeLedger(),
      } as unknown as ReturnType<typeof databaseServiceModule.getDatabase>);

      try {
        const baseRouterDeps = {
          pendingLocalToolCalls: new Map(),
          tryGetSessionManager: async () => null,
          getSupabaseForSession: async () => null,
          logger: logs,
        };

        // Desktop mode: should NOT start
        delete process.env[WEB_SERVER_SERVICE.MODE_ENV];
        let desktopHook: (() => void) | undefined;
        createAgentRouter({
          ...baseRouterDeps,
          runRegistry: new RunRegistry(),
          getCloudRunLedger: () => makeLedger(),
          registerQueuedInputStartupSweep: (fn) => { desktopHook = fn; },
        });
        expect(desktopHook).toBeDefined();
        desktopHook!();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(startSpy).not.toHaveBeenCalled();

        // Service mode: SHOULD start after startup sweep settles
        process.env[WEB_SERVER_SERVICE.MODE_ENV] = '1';
        let serviceHook: (() => void) | undefined;
        createAgentRouter({
          ...baseRouterDeps,
          runRegistry: new RunRegistry(),
          getCloudRunLedger: () => makeLedger(),
          registerQueuedInputStartupSweep: (fn) => { serviceHook = fn; },
        });
        expect(serviceHook).toBeDefined();
        serviceHook!();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(startSpy).toHaveBeenCalledTimes(1);
      } finally {
        if (prevMode === undefined) {
          delete process.env[WEB_SERVER_SERVICE.MODE_ENV];
        } else {
          process.env[WEB_SERVER_SERVICE.MODE_ENV] = prevMode;
        }
      }
    });
  });

  it('records storage failure if the parent disappears after a recorded attempt', async () => {
    const ledger = makeLedger();
    const dir = await createPlannedFolder('crash-offline');
    insertSession('offline', dir);
    const id = seedRun(ledger, {
      sessionId: 'offline', folderPath: dir, finalState: 'succeeded',
      exportAvailable: 1, firstNoticeAt: now, finalNoticeAt: now + 6 * DAY_MS,
    });
    now += 8 * DAY_MS;
    db.prepare('UPDATE cloud_runs SET last_cleanup_attempt_at = ? WHERE run_id = ?').run(now, id);
    await fs.rename(workRoot, workRoot + '-offline');
    now += HOUR_MS;
    await makeSweep().tick();
    expect(ledger.getRun(id)).toMatchObject({
      workspaceStatus: 'cleanup_failed', workspaceCleanedAt: null,
      cleanupErrorClass: 'storage-unavailable', cleanupAttemptCount: 1,
      lastCleanupAttemptAt: now, nextCleanupRetryAt: now + CLOUD_RUN_RETENTION_RETRY_INITIAL_MS,
    });
    await fs.rename(workRoot + '-offline', workRoot);
    now += CLOUD_RUN_RETENTION_RETRY_INITIAL_MS;
    expect((await makeSweep().tick()).cleaned).toBe(1);
    expect(await pathExists(dir)).toBe(false);
  });

  it('labels both deadlines with the time zone and keeps separate final messages for split batches', async () => {
    const ledger = makeLedger();
    insertSession('split');
    const ids = [];
    for (const name of ['one', 'two']) {
      ids.push(seedRun(ledger, {
        sessionId: 'split', folderPath: await createPlannedFolder(name),
        finalState: 'succeeded', exportAvailable: 1,
      }));
    }
    await makeSweep().tick();
    expect(savedMessages[0].message.content).toContain('GMT');
    now += CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS;
    const toggle = db.prepare('UPDATE cloud_runs SET export_available = ? WHERE run_id = ?');
    toggle.run(0, ids[1]);
    const sweep = makeSweep({ locale: () => 'en' });
    await sweep.tick();
    expect(savedMessages[1].message.content).toContain('GMT');
    toggle.run(1, ids[1]);
    now += HOUR_MS;
    await sweep.tick();
    expect(savedMessages[2].message.id).not.toBe(savedMessages[1].message.id);
  });
});
