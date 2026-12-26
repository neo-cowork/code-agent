// ============================================================================
// CronLoginWallPause — Pause recurring tasks after 3 consecutive login-wall stops.
// Persists pause state separately from enabled/disabled while keeping schedule
// and execution history intact.
// ============================================================================

import { CRON_GUARDRAILS } from '../../shared/constants';
import type { CronJobDefinition, CronJobExecution } from '../../shared/contract/cron';
import { IPC_CHANNELS } from '../../shared/ipc';
import { cronLoginWallPauseNoticeCopy } from '../../shared/i18n/cronLoginWallPauseNotice';
import { buildScheduledSessionTitle } from '../../shared/i18n/cronNotificationTitle';
import { parseCronLoginWallStop } from '../../shared/utils/browserLoginWall';
import {
  clearCronLoginWallPauseMetadata,
  CRON_LOGIN_WALL_PAUSE_REASON,
  CRON_LOGIN_WALL_PAUSED_CODE,
  getCronLoginWallStreakReset,
  isCronJobLoginWallPaused,
  withCronLoginWallPauseMetadata,
} from '../../shared/utils/cronLoginWallPause';
import { getHostUiLocale } from '../config/hostUiLocale';
import { getChannelManager } from '../channels/channelManager';
import { sanitizeFeishuOutboundText } from '../channels/feishu/feishuApprovalCardBuilder';
import { broadcastToRenderer } from '../platform';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { notificationService } from '../services/infra/notificationService';
import {
  isConfirmedFeishuDmAllowed,
  resolveUnattendedPrivateChatTarget,
} from '../services/roleAssets/unattendedPrivateChatTarget';
import { countTrailingCronLoginWallStops } from './cronFailureStreak';
import { loadCronExecutionsByJob } from './cronPersistence';
import type { ActiveJob } from './cronRuntimeScheduleState';

const logger = createLogger('CronLoginWallPause');

export interface CronLoginWallPauseHooks {
  getActiveJob: (jobId: string) => ActiveJob | undefined;
  persistJob: (job: CronJobDefinition) => Promise<void>;
  registerJob: (job: CronJobDefinition) => void;
  syncAutomation: (job: CronJobDefinition) => void;
  notifyJobsChanged: () => void;
}

function notifyCronJobLoginWallPaused(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  siteOrigin: string,
): void {
  const locale = getHostUiLocale();
  const copy = cronLoginWallPauseNoticeCopy[locale];
  try {
    notificationService.notifyTaskComplete(
      {
        sessionId: execution.sessionId ?? '',
        sessionTitle: buildScheduledSessionTitle(locale, definition.name),
        jobId: definition.id,
        summary: copy.summary(siteOrigin),
        duration: execution.duration ?? 0,
        toolsUsed: [],
        succeeded: false,
        code: CRON_LOGIN_WALL_PAUSED_CODE,
        siteOrigin,
      },
      { force: true },
    );
  } catch (error) {
    console.error('[CronService] Failed to send login-wall pause notification:', error);
  }
}

function resolveJobResultChannel(definition: CronJobDefinition): string | undefined {
  const explicit = definition.resultChannel?.trim();
  if (explicit) return explicit;
  const ctx = definition.action.type === 'agent'
    ? definition.action.context as Record<string, unknown> | undefined
    : undefined;
  return ctx?.heartbeatTask && typeof ctx.channel === 'string' && ctx.channel.trim()
    ? ctx.channel.trim()
    : undefined;
}

function resolveJobRoleId(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  db: ReturnType<ReturnType<typeof getDatabase>['getDb']>,
): string | undefined {
  const mdRole = definition.metadata?.roleId;
  if (typeof mdRole === 'string' && mdRole.trim()) return mdRole.trim();
  if (!db || !execution.sessionId) return undefined;
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get()) return undefined;
    const row = db
      .prepare('SELECT origin FROM sessions WHERE id = ?')
      .get(execution.sessionId) as { origin?: string | null } | undefined;
    if (!row?.origin) return undefined;
    const origin = JSON.parse(row.origin) as { metadata?: Record<string, unknown> } | null;
    const roleId = origin?.metadata?.roleId;
    return typeof roleId === 'string' && roleId.trim() ? roleId.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function notifyCronJobLoginWallPausedFeishu(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  siteOrigin: string,
): Promise<void> {
  try {
    const db = getDatabase().getDb?.() ?? null;
    const channelManager = getChannelManager();
    if (!db || !channelManager || typeof channelManager.getAccount !== 'function') return;

    const resolution = resolveUnattendedPrivateChatTarget({
      db,
      channelManager,
      roleId: resolveJobRoleId(definition, execution, db),
      resultChannel: resolveJobResultChannel(definition),
    });
    if (!resolution.ok) {
      logger.info('Login-wall pause notice not sent to Feishu', {
        jobId: definition.id,
        reason: resolution.reason,
      });
      return;
    }

    const active = channelManager.getActiveChannel?.(resolution.target.accountId);
    if (active?.status !== 'connected' || typeof active.sendMessage !== 'function') {
      logger.info('Login-wall pause notice not sent to Feishu', {
        jobId: definition.id,
        reason: 'channel_offline',
      });
      return;
    }

    if (!isConfirmedFeishuDmAllowed(db, channelManager, resolution.target)) {
      logger.info('Login-wall pause notice not sent to Feishu', {
        jobId: definition.id,
        reason: 'chat_revoked',
      });
      return;
    }

    const locale = getHostUiLocale();
    const content = sanitizeFeishuOutboundText(
      cronLoginWallPauseNoticeCopy[locale].feishuMessage(definition.name, siteOrigin),
    );
    const result = await active.sendMessage({
      chatId: resolution.target.chatId,
      content,
    });
    if (!result?.success) {
      logger.warn('Failed to send login-wall pause notice to Feishu', {
        jobId: definition.id,
      });
    }
  } catch (error) {
    logger.warn('Failed to send login-wall pause notice to Feishu', {
      jobId: definition.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Evaluate trailing persisted login-wall stops after a terminal execution is saved.
 * On the third consecutive stop for an enabled recurring task, persist the login
 * pause state, stop the active timer, dispatch one pause notice, and return true
 * so the caller suppresses the ordinary login-wall notice on that round.
 */
export async function settleCronLoginWallPause(
  jobId: string,
  execution: CronJobExecution,
  disableNotified: boolean,
  hooks: CronLoginWallPauseHooks,
  now: number = Date.now(),
): Promise<boolean> {
  try {
    if (disableNotified || execution.status !== 'failed') return disableNotified;
    const loginWall = parseCronLoginWallStop(execution.error);
    if (!loginWall) return disableNotified;

    const active = hooks.getActiveJob(jobId);
    if (!active) return disableNotified;
    const current = active.definition;
    if (!current.enabled || current.scheduleType === 'at') return disableNotified;
    // Idempotent: concurrent or stale settlements on an already-paused job do not re-pause or re-notify.
    if (isCronJobLoginWallPaused(current)) return disableNotified;

    const history = loadCronExecutionsByJob(jobId, 100);
    const streak = countTrailingCronLoginWallStops(history, getCronLoginWallStreakReset(current));
    if (current.action.type !== 'demonstration' && streak < CRON_GUARDRAILS.MAX_CONSECUTIVE_LOGIN_WALL_STOPS) return disableNotified;

    // Synchronously transition active.definition before awaiting persistence so
    // concurrent settlements cannot pass the isCronJobLoginWallPaused guard twice.
    active.cronInstance?.stop();
    active.cronInstance = undefined;
    active.nextRun = undefined;
    const paused: CronJobDefinition = {
      ...current,
      metadata: withCronLoginWallPauseMetadata(current.metadata, {
        reason: CRON_LOGIN_WALL_PAUSE_REASON,
        siteOrigin: loginWall.siteOrigin,
        pausedAt: now,
        executionId: execution.id,
      }),
      updatedAt: now,
    };
    active.definition = paused;

    console.warn(
      `[CronService] Job ${jobId} paused after ${streak} consecutive login-wall stops (${loginWall.siteOrigin})`,
    );
    await hooks.persistJob(paused);
    hooks.syncAutomation(paused);
    hooks.notifyJobsChanged();
    try {
      broadcastToRenderer(IPC_CHANNELS.CRON_EXECUTION_SETTLED, {
        sessionId: execution.sessionId ?? '',
        executionId: execution.id,
        status: 'paused',
      });
    } catch (error) {
      console.warn('[CronService] Failed to notify renderer of login-wall pause:', error);
    }
    notifyCronJobLoginWallPaused(paused, execution, loginWall.siteOrigin);
    // Not awaited: the caller keeps the job in flight until this settles, and a stalled network send must not hold it.
    void notifyCronJobLoginWallPausedFeishu(paused, execution, loginWall.siteOrigin);
    return true;
  } catch (error) {
    console.error(`[CronService] Job ${jobId} login-wall pause settle failed:`, error);
    return disableNotified;
  }
}

/** Clear login-wall pause on disable, or reset an active login-wall streak on re-enable. */
export function syncLoginWallPauseOnEnabledChange(
  updatedJob: CronJobDefinition,
  wasEnabled: boolean,
  enabledUpdate: boolean | undefined,
): void {
  if (enabledUpdate === false) {
    if (updatedJob.metadata && 'loginWallPause' in updatedJob.metadata) {
      updatedJob.metadata = clearCronLoginWallPauseMetadata(updatedJob.metadata);
    }
  } else if (enabledUpdate === true && !wasEnabled) {
    const hadPause = Boolean(updatedJob.metadata && 'loginWallPause' in updatedJob.metadata);
    const history = loadCronExecutionsByJob(updatedJob.id, 100);
    const hasWallStreak = countTrailingCronLoginWallStops(history, getCronLoginWallStreakReset(updatedJob)) > 0;
    if (hadPause || hasWallStreak) {
      updatedJob.metadata = clearCronLoginWallPauseMetadata(updatedJob.metadata, {
        at: updatedJob.updatedAt,
        afterExecutionId: history.at(-1)?.id,
      });
    }
  }
}

/**
 * Clear a login-wall pause, start a fresh streak from the latest persisted
 * execution, and re-register the normal next tick without replaying missed ticks.
 * Idempotent for unpaused or disabled jobs.
 */
export async function resumeJobFromLoginWallPause(
  jobId: string,
  hooks: CronLoginWallPauseHooks,
  now: number = Date.now(),
): Promise<CronJobDefinition | null> {
  const active = hooks.getActiveJob(jobId);
  if (!active) return null;
  if (!isCronJobLoginWallPaused(active.definition)) return active.definition;

  const latestExecution = loadCronExecutionsByJob(jobId, 1).at(-1);
  const resumed: CronJobDefinition = {
    ...active.definition,
    metadata: clearCronLoginWallPauseMetadata(active.definition.metadata, {
      at: now,
      afterExecutionId: latestExecution?.id,
    }),
    updatedAt: now,
  };
  // Update synchronously before awaiting DB write so concurrent resumes are idempotent.
  active.definition = resumed;
  await hooks.persistJob(resumed);
  if (resumed.enabled) {
    hooks.registerJob(resumed);
  }
  hooks.syncAutomation(resumed);
  hooks.notifyJobsChanged();
  return resumed;
}
