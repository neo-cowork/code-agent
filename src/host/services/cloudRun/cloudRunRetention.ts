// ============================================================================
// CloudRunRetentionSweep — service-mode sweep for finished cloud run folders
// ============================================================================
// Keeps registered folders of finished cloud runs for 7 days from the first
// notice, sends a first notice at the next tick and a final notice 6 days
// later (only while export_available = 1), and deletes only after both notices
// are valid, 7 days since first, 24h since final, export_available = 1 re-read,
// and full ownership proof passes. Never modifies run state, transitions,
// queue, or budget data.
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import { realpathSync, type Stats } from 'node:fs';
import * as path from 'node:path';
import type { Message } from '../../../shared/contract';
import {
  CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
  CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS,
  CLOUD_RUN_RETENTION_PERIOD_MS,
  CLOUD_RUN_RETENTION_RETRY_INITIAL_MS,
  CLOUD_RUN_RETENTION_RETRY_MAX_CUMULATIVE_MS,
  CLOUD_RUN_RETENTION_RETRY_MAX_MS,
  CLOUD_RUN_RETENTION_SWEEP_INTERVAL_MS,
} from '../../../shared/constants';
import {
  getCloudRunRetentionNoticeCopy,
  type CloudRunRetentionLocale,
} from '../../../shared/i18n/cloudRunRetention';
import { IPC_CHANNELS } from '../../../shared/ipc';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { isPlannedSessionWorkDirectory } from '../../config/sessionWorkDirectory';
import { broadcastToRenderer } from '../../platform';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';
import type { RunRegistry } from '../../runtime/runRegistry';
import {
  CloudRunRetentionRepository,
  type CloudRunCleanedBy,
  type CloudRunCleanupErrorClass,
  type CloudRunRetentionCandidate,
} from '../core/repositories/cloudRunRetentionRepository';
import { listRecordedWorkingDirectories } from '../core/repositories/sessionRepositoryWorkingDirectories';
import { createLogger } from '../infra/logger';
import { notificationService } from '../infra/notificationService';
import { getSessionManager } from '../infra/sessionManager';

const defaultLogger = createLogger('CloudRunRetention');

interface CloudRunRetentionLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

interface CloudRunRetentionFsOps {
  lstat: (targetPath: string) => Promise<Pick<Stats, 'isDirectory' | 'isSymbolicLink' | 'birthtimeMs'>>;
  readdir: (dirPath: string) => Promise<unknown>;
  rm: (targetPath: string, options: { recursive: boolean; force: boolean }) => Promise<void>;
}

interface CloudRunRetentionSweepDeps {
  db: BetterSqlite3.Database;
  runRegistry?: Pick<RunRegistry, 'getBySessionId'>;
  clock?: () => number;
  env?: NodeJS.ProcessEnv;
  locale?: () => CloudRunRetentionLocale;
  saveNoticeMessage?: (sessionId: string, message: Message) => Promise<void>;
  notifyBanner?: (data: { sessionId: string; title: string; body: string }) => boolean | void;
  listOtherSessionWorkingDirectories?: (exceptSessionId: string) => string[];
  fsOps?: Partial<CloudRunRetentionFsOps>;
  logger?: CloudRunRetentionLogger;
}

interface CloudRunRetentionTickResult {
  skipped: boolean;
  firstNoticesSent: number;
  finalNoticesSent: number;
  cleaned: number;
  lost: number;
  failed: number;
}

interface NoticeBatchItem {
  candidate: CloudRunRetentionCandidate;
  basis: number;
  removalAt: number;
  periodKey: number;
}

const DEFAULT_FS_OPS: CloudRunRetentionFsOps = {
  lstat: (targetPath) => fs.lstat(targetPath),
  readdir: (dirPath) => fs.readdir(dirPath),
  rm: (targetPath, options) => fs.rm(targetPath, options),
};

async function defaultSaveNoticeMessage(sessionId: string, message: Message): Promise<void> {
  await getSessionManager().addMessageToSession(sessionId, message);
  try {
    broadcastToRenderer(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, { sessionId, message });
  } catch {
    // Persisted notices appear when the conversation is opened.
  }
}

// Resolve existing paths before lexical normalization (a link may precede "..").
// Lazy sessions can reserve a directory whose final components don't exist yet.
function canonicalDirectory(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return canonicalizeWorkspacePath(dir);
  }
}

function isSamePathOrInside(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate === resolvedParent) return true;
  const rel = path.relative(resolvedParent, resolvedCandidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function classifyCleanupError(error: unknown): CloudRunCleanupErrorClass {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EACCES' || code === 'EPERM') return 'permission';
  if (code === 'ENOTEMPTY' || code === 'EBUSY' || code === 'EMFILE' || code === 'ENFILE') return 'partial';
  if (
    code === 'EIO'
    || code === 'EROFS'
    || code === 'ENOSPC'
    || code === 'ESTALE'
    || code === 'ENODEV'
    || code === 'ENXIO'
    || code === 'ENOENT'
    || code === 'EHOSTUNREACH'
    || code === 'ENETDOWN'
    || code === 'ETIMEDOUT'
  ) {
    return 'storage-unavailable';
  }
  return 'other';
}

function computeNextRetryAt(attemptCount: number, now: number): number | null {
  let cumulativeMs = 0;
  let delayMs = CLOUD_RUN_RETENTION_RETRY_INITIAL_MS;
  for (let i = 1; i <= attemptCount; i++) {
    delayMs = Math.min(
      CLOUD_RUN_RETENTION_RETRY_INITIAL_MS * Math.pow(2, i - 1),
      CLOUD_RUN_RETENTION_RETRY_MAX_MS,
    );
    cumulativeMs += delayMs;
  }
  if (cumulativeMs >= CLOUD_RUN_RETENTION_RETRY_MAX_CUMULATIVE_MS) {
    return null;
  }
  return now + delayMs;
}

export class CloudRunRetentionSweep {
  private readonly repository: CloudRunRetentionRepository;
  private readonly runRegistry: Pick<RunRegistry, 'getBySessionId'> | undefined;
  private readonly clock: () => number;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly locale: () => CloudRunRetentionLocale;
  private readonly saveNoticeMessage: (sessionId: string, message: Message) => Promise<void>;
  private readonly notifyBanner: (data: { sessionId: string; title: string; body: string }) => boolean | void;
  private readonly listOtherSessionWorkingDirectories: (exceptSessionId: string) => string[];
  private readonly fsOps: CloudRunRetentionFsOps;
  private readonly log: CloudRunRetentionLogger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickInFlight = false;

  constructor(deps: CloudRunRetentionSweepDeps) {
    this.repository = new CloudRunRetentionRepository(deps.db);
    this.runRegistry = deps.runRegistry;
    this.clock = deps.clock ?? Date.now;
    this.env = deps.env;
    this.locale = deps.locale ?? getHostUiLocale;
    this.saveNoticeMessage = deps.saveNoticeMessage ?? defaultSaveNoticeMessage;
    this.notifyBanner = deps.notifyBanner ?? ((data) => notificationService.notifyCloudRunRetention(data));
    this.listOtherSessionWorkingDirectories = deps.listOtherSessionWorkingDirectories
      ?? ((exceptSessionId) => listRecordedWorkingDirectories(deps.db, exceptSessionId));
    this.fsOps = {
      lstat: deps.fsOps?.lstat ?? DEFAULT_FS_OPS.lstat,
      readdir: deps.fsOps?.readdir ?? DEFAULT_FS_OPS.readdir,
      rm: deps.fsOps?.rm ?? DEFAULT_FS_OPS.rm,
    };
    this.log = deps.logger ?? defaultLogger;
  }

  start(intervalMs: number = CLOUD_RUN_RETENTION_SWEEP_INTERVAL_MS): () => void {
    if (this.timer) return () => this.stop();
    void this.runTick();
    this.timer = setInterval(() => {
      void this.runTick();
    }, intervalMs);
    this.timer.unref?.();
    return () => this.stop();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<CloudRunRetentionTickResult> {
    if (this.tickInFlight) {
      return {
        skipped: true,
        firstNoticesSent: 0,
        finalNoticesSent: 0,
        cleaned: 0,
        lost: 0,
        failed: 0,
      };
    }

    this.tickInFlight = true;
    try {
      return await this.runSweepPass();
    } finally {
      this.tickInFlight = false;
    }
  }

  private async runSweepPass(): Promise<CloudRunRetentionTickResult> {
    const result: CloudRunRetentionTickResult = {
      skipped: false,
      firstNoticesSent: 0,
      finalNoticesSent: 0,
      cleaned: 0,
      lost: 0,
      failed: 0,
    };

    const now = this.clock();
    const candidates = this.repository.listCandidates();
    const firstNoticesBySession = new Map<string, NoticeBatchItem[]>();
    const finalNoticesBySession = new Map<string, NoticeBatchItem[]>();
    const deleteDue: CloudRunRetentionCandidate[] = [];

    for (const candidate of candidates) {
      if (!Number.isFinite(candidate.terminalAt)) {
        this.logDecision(candidate.runId, 'missing_terminal_transition');
        continue;
      }
      if (this.hasActiveSessionRun(candidate.sessionId)) {
        this.logDecision(candidate.runId, 'session_has_active_run', { sessionId: candidate.sessionId });
        continue;
      }

      if (candidate.workspaceStatus === 'cleanup_failed') {
        if (candidate.nextCleanupRetryAt === null) {
          if (candidate.cleanupExhaustedNotifiedAt === null) {
            await this.notifyCleanupExhausted(candidate, now);
          } else {
            this.logDecision(candidate.runId, 'cleanup_retries_exhausted', {
              attemptCount: candidate.cleanupAttemptCount,
            });
          }
          continue;
        }
        if (now < candidate.nextCleanupRetryAt) {
          this.logDecision(candidate.runId, 'retry_backoff_pending', {
            nextCleanupRetryAt: candidate.nextCleanupRetryAt,
          });
          continue;
        }
      }

      const clockState = this.computeClockState(candidate);
      if (!clockState) continue;
      const { basis, validFirstNoticeAt, validFinalNoticeAt } = clockState;

      if (validFirstNoticeAt === null) {
        if (candidate.exportAvailable !== 1) {
          this.logDecision(candidate.runId, 'export_unavailable', { stage: 'first_notice' });
          continue;
        }
        const batch = firstNoticesBySession.get(candidate.sessionId) ?? [];
        batch.push({
          candidate,
          basis,
          removalAt: now + CLOUD_RUN_RETENTION_PERIOD_MS,
          periodKey: basis,
        });
        firstNoticesBySession.set(candidate.sessionId, batch);
        continue;
      }

      if (validFinalNoticeAt === null) {
        if (candidate.exportAvailable !== 1) {
          this.logDecision(candidate.runId, 'export_unavailable', { stage: 'final_notice' });
          continue;
        }
        if (now < validFirstNoticeAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS) {
          this.logDecision(candidate.runId, 'retention_period_active', {
            firstNoticeAt: validFirstNoticeAt,
          });
          continue;
        }
        const removalAt = Math.max(
          validFirstNoticeAt + CLOUD_RUN_RETENTION_PERIOD_MS,
          now + CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS,
        );
        const batch = finalNoticesBySession.get(candidate.sessionId) ?? [];
        batch.push({
          candidate,
          basis,
          removalAt,
          periodKey: validFirstNoticeAt,
        });
        finalNoticesBySession.set(candidate.sessionId, batch);
        continue;
      }

      if (
        now < validFirstNoticeAt + CLOUD_RUN_RETENTION_PERIOD_MS
        || now < validFinalNoticeAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS
      ) {
        this.logDecision(candidate.runId, 'awaiting_removal_window', {
          firstNoticeAt: validFirstNoticeAt,
          finalNoticeAt: validFinalNoticeAt,
        });
        continue;
      }

      deleteDue.push(candidate);
    }

    for (const [sessionId, items] of firstNoticesBySession) {
      const sent = await this.sendNoticeBatch(sessionId, 'first', items, now);
      if (sent) result.firstNoticesSent += 1;
    }

    for (const [sessionId, items] of finalNoticesBySession) {
      const sent = await this.sendNoticeBatch(sessionId, 'final', items, now);
      if (sent) result.finalNoticesSent += 1;
    }

    for (const candidate of deleteDue) {
      const outcome = await this.attemptDeletion(candidate, now);
      if (outcome === 'cleaned') result.cleaned += 1;
      else if (outcome === 'lost') result.lost += 1;
      else if (outcome === 'failed') result.failed += 1;
    }

    return result;
  }

  private hasActiveSessionRun(sessionId: string): boolean {
    if (this.runRegistry?.getBySessionId(sessionId)) return true;
    return this.repository.hasNonTerminalCloudRun(sessionId);
  }

  private computeClockState(candidate: CloudRunRetentionCandidate): {
    basis: number;
    validFirstNoticeAt: number | null;
    validFinalNoticeAt: number | null;
  } | null {
    let basis = candidate.terminalAt;
    const session = this.repository.getSessionRetentionContext(candidate.sessionId);
    if (
      session.exists
      && session.workingDirectory
      && session.lastUserMessageAt !== null
      && session.lastUserMessageAt > basis
    ) {
      try {
        if (path.resolve(session.workingDirectory) === path.resolve(candidate.workspacePath)
          || canonicalDirectory(session.workingDirectory) === canonicalDirectory(candidate.workspacePath)) {
          basis = session.lastUserMessageAt;
        }
      } catch {
        this.logDecision(candidate.runId, 'session_directory_unresolved');
        return null;
      }
    }

    const validFirstNoticeAt = candidate.retentionNoticeAt !== null && candidate.retentionNoticeAt >= basis
      ? candidate.retentionNoticeAt
      : null;
    const validFinalNoticeAt = (
      validFirstNoticeAt !== null
      && candidate.retentionFinalNoticeAt !== null
      && candidate.retentionFinalNoticeAt >= validFirstNoticeAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_OFFSET_MS
      && candidate.retentionFinalNoticeAt >= basis
    )
      ? candidate.retentionFinalNoticeAt
      : null;

    return { basis, validFirstNoticeAt, validFinalNoticeAt };
  }

  private async sendNoticeBatch(
    sessionId: string,
    kind: 'first' | 'final',
    items: readonly NoticeBatchItem[],
    now: number,
  ): Promise<boolean> {
    const session = this.repository.getSessionRetentionContext(sessionId);
    if (!session.exists) {
      for (const item of items) {
        this.logDecision(item.candidate.runId, 'session_inaccessible', { sessionId, kind });
      }
      return false;
    }

    const removalAt = Math.min(...items.map((item) => item.removalAt));
    const periodKey = kind === 'first'
      ? Math.max(...items.map((item) => item.periodKey))
      : Math.min(...items.map((item) => item.periodKey));
    const locale = this.locale();
    const copy = getCloudRunRetentionNoticeCopy(locale, kind, removalAt);
    const message: Message = {
      id: `cloud-run-retention:${sessionId}:${kind}:${periodKey}:${items[0].candidate.runId}`,
      role: 'assistant',
      source: 'automation',
      content: copy.body,
      timestamp: now,
      metadata: { memoryTainted: true },
    };

    try {
      await this.saveNoticeMessage(sessionId, message);
    } catch (error) {
      for (const item of items) {
        this.logDecision(item.candidate.runId, 'notice_save_failed', {
          sessionId,
          kind,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return false;
    }

    const runIds = items.map((item) => item.candidate.runId);
    if (kind === 'first') {
      this.repository.recordFirstNotice(runIds, now);
    } else {
      this.repository.recordFinalNotice(runIds, now);
    }

    try {
      this.notifyBanner({ sessionId, title: copy.title, body: copy.body });
    } catch (error) {
      this.log.warn('[CloudRunRetention] Banner notification failed after notice persisted', {
        sessionId,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    for (const runId of runIds) {
      this.logDecision(runId, kind === 'first' ? 'first_notice_sent' : 'final_notice_sent', {
        sessionId,
        removalAt,
      });
    }
    return true;
  }

  private async attemptDeletion(
    initial: CloudRunRetentionCandidate,
    now: number,
  ): Promise<'cleaned' | 'lost' | 'failed' | 'skipped'> {
    const targetPath = initial.workspacePath;
    if (!isPlannedSessionWorkDirectory(targetPath, this.env)) {
      this.logDecision(initial.runId, 'not_planned_work_directory');
      return 'skipped';
    }

    // Finish asynchronous inspection before the final synchronous eligibility checks.
    const inspection = await this.fsOps.lstat(targetPath).then(
      stat => ({ stat }),
      async (error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return { error };
        // An unavailable parent can look like a completed removal after a crash.
        try {
          await this.fsOps.readdir(path.dirname(targetPath));
          return { missing: true };
        } catch (parentError) {
          return { error: parentError };
        }
      },
    );

    if (this.hasActiveSessionRun(initial.sessionId)) {
      this.logDecision(initial.runId, 'session_has_active_run_before_delete', {
        sessionId: initial.sessionId,
      });
      return 'skipped';
    }

    const fresh = this.repository.getCandidate(initial.runId);
    if (fresh?.workspacePath !== targetPath || !Number.isFinite(fresh.terminalAt)
      || !this.repository.getSessionRetentionContext(fresh.sessionId).exists) {
      this.logDecision(initial.runId, 'candidate_no_longer_eligible');
      return 'skipped';
    }

    const clockState = this.computeClockState(fresh);
    if (!clockState) return 'skipped';
    const { validFirstNoticeAt, validFinalNoticeAt } = clockState;
    if (validFirstNoticeAt === null || validFinalNoticeAt === null) {
      this.logDecision(fresh.runId, 'notices_not_valid');
      return 'skipped';
    }
    if (
      now < validFirstNoticeAt + CLOUD_RUN_RETENTION_PERIOD_MS
      || now < validFinalNoticeAt + CLOUD_RUN_RETENTION_FINAL_NOTICE_MIN_AGE_MS
    ) {
      this.logDecision(fresh.runId, 'notice_window_not_elapsed');
      return 'skipped';
    }
    if (fresh.exportAvailable !== 1) {
      this.logDecision(fresh.runId, 'export_unavailable_before_delete');
      return 'skipped';
    }

    if ('error' in inspection) {
      await this.handleCleanupFailure(fresh, inspection.error, now);
      return 'failed';
    }

    let otherSessionDirs: string[];
    try {
      otherSessionDirs = this.listOtherSessionWorkingDirectories(fresh.sessionId);
    } catch (error) {
      this.logDecision(fresh.runId, 'ownership_query_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return 'skipped';
    }

    try {
      // Keep lexical reservations too, including links inside the tree pointing out.
      const canonicalTarget = otherSessionDirs.length ? canonicalDirectory(targetPath) : null;
      if (canonicalTarget && otherSessionDirs.some((dir) =>
        isSamePathOrInside(targetPath, dir) || isSamePathOrInside(canonicalTarget, canonicalDirectory(dir)))) {
        this.logDecision(fresh.runId, 'used_by_other_session');
        return 'skipped';
      }
    } catch {
      this.logDecision(fresh.runId, 'ownership_directory_unresolved');
      return 'skipped';
    }

    const cleanedBy: CloudRunCleanedBy = fresh.workspaceStatus === 'cleanup_failed' ? 'retry' : 'retention';

    if ('missing' in inspection) {
      const hadInFlightRemoval = fresh.workspaceStatus === 'active'
        ? fresh.lastCleanupAttemptAt !== null
        : fresh.lastCleanupAttemptAt !== null
          && fresh.nextCleanupRetryAt !== null
          && fresh.lastCleanupAttemptAt >= fresh.nextCleanupRetryAt;
      if (hadInFlightRemoval) {
        this.repository.markCleaned(fresh.runId, cleanedBy, now);
        this.logDecision(fresh.runId, 'cleaned_after_prior_attempt', { cleanedBy });
        return 'cleaned';
      }
      this.repository.markLost(fresh.runId, now);
      this.logDecision(fresh.runId, 'lost_missing_folder');
      return 'lost';
    }

    const { stat } = inspection;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      this.logDecision(fresh.runId, 'not_real_directory');
      return 'skipped';
    }

    if (!Number.isFinite(stat.birthtimeMs) || stat.birthtimeMs <= 0) {
      this.logDecision(fresh.runId, 'unverifiable_creation_time');
      return 'skipped';
    }

    if (stat.birthtimeMs > fresh.terminalAt) {
      try {
        await this.fsOps.readdir(path.dirname(targetPath));
      } catch (error) {
        await this.handleCleanupFailure(fresh, error, now);
        return 'failed';
      }
      this.repository.markLost(fresh.runId, now);
      this.logDecision(fresh.runId, 'lost_recreated_after_terminal', {
        birthtimeMs: stat.birthtimeMs,
        terminalAt: fresh.terminalAt,
      });
      return 'lost';
    }

    this.repository.recordCleanupAttempt(fresh.runId, now);

    try {
      await this.fsOps.rm(targetPath, { recursive: true, force: false });
    } catch (error) {
      await this.handleCleanupFailure(fresh, error, now);
      return 'failed';
    }

    this.repository.markCleaned(fresh.runId, cleanedBy, now);
    this.logDecision(fresh.runId, 'cleaned', { cleanedBy });
    return 'cleaned';
  }

  private async handleCleanupFailure(
    candidate: CloudRunRetentionCandidate,
    error: unknown,
    now: number,
  ): Promise<void> {
    const errorClass = classifyCleanupError(error);
    const attemptCount = candidate.cleanupAttemptCount + 1;
    const nextRetryAt = computeNextRetryAt(attemptCount, now);

    this.repository.recordCleanupFailure(candidate.runId, errorClass, attemptCount, nextRetryAt, now);
    this.logDecision(candidate.runId, 'cleanup_failed', {
      errorClass,
      attemptCount,
      nextRetryAt,
      error: error instanceof Error ? error.message : String(error),
    });

    if (nextRetryAt === null && candidate.cleanupExhaustedNotifiedAt === null) {
      await this.notifyCleanupExhausted(candidate, now);
    }
  }

  private async notifyCleanupExhausted(
    candidate: CloudRunRetentionCandidate,
    now: number,
  ): Promise<void> {
    const session = this.repository.getSessionRetentionContext(candidate.sessionId);
    if (!session.exists) {
      this.logDecision(candidate.runId, 'cleanup_exhausted_session_inaccessible', {
        sessionId: candidate.sessionId,
      });
      return;
    }

    const locale = this.locale();
    const copy = getCloudRunRetentionNoticeCopy(locale, 'cleanup-exhausted');
    const message: Message = {
      id: `cloud-run-retention:${candidate.runId}:cleanup-exhausted`,
      role: 'assistant',
      source: 'automation',
      content: copy.body,
      timestamp: now,
      metadata: { memoryTainted: true },
    };

    try {
      await this.saveNoticeMessage(candidate.sessionId, message);
    } catch (error) {
      this.logDecision(candidate.runId, 'cleanup_exhausted_notice_failed', {
        sessionId: candidate.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    this.repository.recordCleanupExhaustedNotified(candidate.runId, now);
    try {
      this.notifyBanner({ sessionId: candidate.sessionId, title: copy.title, body: copy.body });
    } catch (error) {
      this.log.warn('[CloudRunRetention] Exhausted cleanup banner failed after notice persisted', {
        runId: candidate.runId,
        sessionId: candidate.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    this.logDecision(candidate.runId, 'cleanup_exhausted_notified', {
      sessionId: candidate.sessionId,
    });
  }

  private logDecision(runId: string, reason: string, extra?: Record<string, unknown>): void {
    this.log.info('[CloudRunRetention] decision', { runId, reason, ...extra });
  }

  private async runTick(): Promise<void> {
    try {
      await this.tick();
    } catch (error) {
      this.log.error('[CloudRunRetention] tick failed', error);
    }
  }
}
