// ============================================================================
// Shared login-wall pause state helpers for recurring cron jobs.
// Stored in job.metadata so pause remains separate from enabled/disabled while
// preserving schedule, history, and cross-process DB reconciliation.
// ============================================================================

import type { CronJobDefinition } from '../contract/cron';
import { siteOriginFromUrl } from './browserLoginWall';

export const CRON_LOGIN_WALL_PAUSED_CODE = 'CRON_LOGIN_WALL_PAUSED' as const;
export const CRON_LOGIN_WALL_PAUSE_REASON = 'login_wall' as const;

export interface CronLoginWallPauseState {
  reason: typeof CRON_LOGIN_WALL_PAUSE_REASON;
  siteOrigin: string;
  pausedAt: number;
  executionId?: string;
}

export interface CronLoginWallStreakReset {
  at: number;
  afterExecutionId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Return the persisted login-wall pause state when an enabled job is paused
 * waiting for the user to sign in. Disabled jobs are never treated as paused.
 */
export function getCronLoginWallPause(
  job: Pick<CronJobDefinition, 'enabled' | 'metadata'> | null | undefined,
): CronLoginWallPauseState | undefined {
  if (!job?.enabled) return undefined;
  const raw = job.metadata?.loginWallPause;
  if (!isRecord(raw)) return undefined;
  if (raw.reason !== CRON_LOGIN_WALL_PAUSE_REASON) return undefined;
  if (typeof raw.siteOrigin !== 'string' || !raw.siteOrigin.trim()) return undefined;
  const pausedAt = typeof raw.pausedAt === 'number' && Number.isFinite(raw.pausedAt) ? raw.pausedAt : 0;
  const executionId = typeof raw.executionId === 'string' && raw.executionId.trim() ? raw.executionId : undefined;
  return {
    reason: CRON_LOGIN_WALL_PAUSE_REASON,
    siteOrigin: siteOriginFromUrl(raw.siteOrigin.trim()),
    pausedAt,
    ...(executionId ? { executionId } : {}),
  };
}

export function isCronJobLoginWallPaused(
  job: Pick<CronJobDefinition, 'enabled' | 'metadata'> | null | undefined,
): boolean {
  return getCronLoginWallPause(job) !== undefined;
}

/** True when a job is both enabled and not paused on a website login wall. */
export function isCronJobRunnable(
  job: Pick<CronJobDefinition, 'enabled' | 'metadata'> | null | undefined,
): boolean {
  return Boolean(job?.enabled) && !isCronJobLoginWallPaused(job);
}

export function getCronLoginWallStreakReset(
  job: Pick<CronJobDefinition, 'metadata'> | null | undefined,
): CronLoginWallStreakReset | undefined {
  const raw = job?.metadata?.loginWallStreakReset;
  if (!isRecord(raw)) return undefined;
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return undefined;
  const afterExecutionId = typeof raw.afterExecutionId === 'string' && raw.afterExecutionId.trim()
    ? raw.afterExecutionId
    : undefined;
  return {
    at: raw.at,
    ...(afterExecutionId ? { afterExecutionId } : {}),
  };
}

export function withCronLoginWallPauseMetadata(
  metadata: Record<string, unknown> | undefined,
  pause: CronLoginWallPauseState,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    loginWallPause: {
      reason: CRON_LOGIN_WALL_PAUSE_REASON,
      siteOrigin: siteOriginFromUrl(pause.siteOrigin.trim()),
      pausedAt: pause.pausedAt,
      ...(pause.executionId ? { executionId: pause.executionId } : {}),
    },
  };
}

export function clearCronLoginWallPauseMetadata(
  metadata: Record<string, unknown> | undefined,
  reset?: CronLoginWallStreakReset,
): Record<string, unknown> | undefined {
  const next = { ...(metadata ?? {}) };
  delete next.loginWallPause;
  if (reset) {
    next.loginWallStreakReset = {
      at: reset.at,
      ...(reset.afterExecutionId ? { afterExecutionId: reset.afterExecutionId } : {}),
    };
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function stripLoginWallPauseMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  if (!('loginWallPause' in metadata) && !('loginWallStreakReset' in metadata)) return metadata;
  const { loginWallPause: _p, loginWallStreakReset: _r, ...rest } = metadata;
  return Object.keys(rest).length > 0 ? rest : undefined;
}
