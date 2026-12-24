import type Database from 'better-sqlite3';
import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import type { PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import type { PermissionResponse } from '../../../shared/contract/permission';
import type { SessionOrigin } from '../../../shared/contract/session';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { resolveAgent } from '../../agent/agentRegistry';
import { closeDeadParkedApproval } from '../../agent/parkedApprovalHydration';
import { resumeSurvivingParkedApproval } from '../../agent/parkedApprovalResume';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getAuditLogger } from '../../security/auditLogger';
import { getSessionManager } from '../../services';
import { getDatabase } from '../../services/core/databaseService';
import { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../services/infra/logger';
import { getTaskManager } from '../../task';
import { getChannelManager } from '../channelManager';
import type { FeishuCardCallbackResponse } from './feishuApprovalCallback';

const logger = createLogger('ApprovalFeishuRelay');
const FEISHU_CHANNEL_TYPES = new Set(['feishu', 'lark']);

export interface DecodedApprovalValue {
  resolution: PermissionResponse;
  approvalId: string;
  sessionId: string;
}

export interface RelaySessionInfo {
  id: string;
  title?: string;
  origin?: SessionOrigin;
  sourceRunId?: string;
}

export interface CronJobMeta {
  name?: string;
  resultChannel?: string;
  roleId?: string;
}

export function tryGetRelayDb(): Database.Database | null {
  try {
    const service = getDatabase() as {
      getDb?: () => Database.Database | null;
      getPendingApprovalRepo?: () => PendingApprovalRepository | null;
    } | null;
    const direct = typeof service?.getDb === 'function' ? service.getDb() : null;
    if (direct) return direct;
    const repo = typeof service?.getPendingApprovalRepo === 'function' ? service.getPendingApprovalRepo() : null;
    return repo?.ledger ?? null;
  } catch {
    return null;
  }
}

export function tryGetPendingApprovalRepo(db?: Database.Database | null): PendingApprovalRepository | null {
  try {
    const service = getDatabase() as {
      getPendingApprovalRepo?: () => PendingApprovalRepository | null;
    } | null;
    if (typeof service?.getPendingApprovalRepo === 'function') {
      const repo = service.getPendingApprovalRepo();
      if (repo) return repo;
    }
  } catch {
    // Fall back to constructing from direct DB handle below.
  }
  const targetDb = db ?? tryGetRelayDb();
  if (!targetDb) return null;
  try {
    const exists = targetDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_approvals'").get();
    return exists ? new PendingApprovalRepository(targetDb) : null;
  } catch {
    return null;
  }
}

export async function loadSessionForRelay(
  sessionId: string,
  db: Database.Database | null,
): Promise<RelaySessionInfo | null> {
  try {
    const sm = getSessionManager();
    if (sm && typeof sm.getSession === 'function') {
      const session = await sm.getSession(sessionId, 1);
      if (session) {
        return {
          id: session.id ?? sessionId,
          title: session.title,
          origin: session.origin,
          sourceRunId: session.sourceRunId,
        };
      }
    }
  } catch {
    // Fall through to direct SQLite session lookup.
  }
  if (!db) return null;
  try {
    const hasSessions = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get();
    if (!hasSessions) return null;
    const row = db
      .prepare('SELECT id, title, origin, source_run_id FROM sessions WHERE id = ?')
      .get(sessionId) as { id: string; title?: string | null; origin?: string | null; source_run_id?: string | null } | undefined;
    if (!row) return null;
    let origin: SessionOrigin | undefined;
    if (typeof row.origin === 'string' && row.origin.trim()) {
      try {
        origin = JSON.parse(row.origin) as SessionOrigin;
      } catch {
        origin = undefined;
      }
    }
    return {
      id: row.id,
      title: row.title ?? undefined,
      origin,
      sourceRunId: row.source_run_id ?? undefined,
    };
  } catch {
    return null;
  }
}

export function loadCronJobMeta(jobId: string, db: Database.Database | null): CronJobMeta | null {
  if (!db) return null;
  try {
    const hasJobs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cron_jobs'").get();
    if (!hasJobs) return null;
    const row = db
      .prepare('SELECT name, result_channel, action, metadata FROM cron_jobs WHERE id = ?')
      .get(jobId) as {
      name?: string | null;
      result_channel?: string | null;
      action?: string | null;
      metadata?: string | null;
    } | undefined;
    if (!row) return null;
    let resultChannel = typeof row.result_channel === 'string' && row.result_channel.trim()
      ? row.result_channel.trim()
      : undefined;
    if (!resultChannel && typeof row.action === 'string') {
      try {
        const action = JSON.parse(row.action) as { type?: string; context?: Record<string, unknown> } | null;
        if (action?.type === 'agent' && action.context?.heartbeatTask && typeof action.context.channel === 'string') {
          resultChannel = action.context.channel.trim() || undefined;
        }
      } catch {
        // Ignore malformed action JSON.
      }
    }
    let roleId: string | undefined;
    if (typeof row.metadata === 'string') {
      try {
        const md = JSON.parse(row.metadata) as Record<string, unknown> | null;
        if (typeof md?.roleId === 'string' && md.roleId.trim()) {
          roleId = md.roleId.trim();
        }
      } catch {
        // Ignore malformed metadata JSON.
      }
    }
    return {
      name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : undefined,
      resultChannel,
      roleId,
    };
  } catch {
    return null;
  }
}

export function resolveExpertDisplayName(roleId: string): string {
  try {
    const agent = resolveAgent(roleId);
    const name = agent?.name?.trim();
    if (name) return name;
  } catch {
    // Registry may not be loaded in isolated unit tests.
  }
  return roleId;
}

export async function resolveChannelFeishuTarget(
  sessionId: string | null,
  db: Database.Database | null,
): Promise<{ accountId: string; chatId: string } | null> {
  if (!sessionId) return null;
  const session = await loadSessionForRelay(sessionId, db);
  const origin = session?.origin;
  if (origin?.kind !== 'channel') return null;
  const md = origin.metadata ?? {};
  const channelType = typeof md.channelType === 'string' ? md.channelType : undefined;
  const accountId = typeof md.accountId === 'string' ? md.accountId : undefined;
  const chatId = typeof md.chatId === 'string' ? md.chatId : undefined;
  if (!channelType || !FEISHU_CHANNEL_TYPES.has(channelType) || !accountId || !chatId) return null;
  return { accountId, chatId };
}

export function isChannelOperatorAllowed(accountId: string, operatorOpenId: string | undefined): boolean {
  const account = getChannelManager().getAccount(accountId);
  const config = account?.config;
  const accountRecord = account as unknown as Record<string, unknown> | undefined;
  const configRecord = config as Record<string, unknown> | undefined;
  const allowlist = config && (config.type === 'feishu' || config.type === 'lark')
    ? config.inboundAllowlist ?? []
    : [];
  const ownerOpenId = config && (config.type === 'feishu' || config.type === 'lark')
    ? (typeof config.ownerOpenId === 'string' ? config.ownerOpenId : undefined)
      ?? (typeof configRecord?.ownerId === 'string' ? configRecord.ownerId : undefined)
      ?? (typeof accountRecord?.ownerOpenId === 'string' ? accountRecord.ownerOpenId : undefined)
      ?? (typeof accountRecord?.ownerId === 'string' ? accountRecord.ownerId : undefined)
      ?? (typeof accountRecord?.owner === 'string' ? accountRecord.owner : undefined)
    : undefined;
  return Boolean(
    operatorOpenId
    && (allowlist.includes(operatorOpenId) || operatorOpenId === ownerOpenId),
  );
}

export function recordApprovalRejectedClick(
  accountId: string,
  decoded: DecodedApprovalValue,
  operatorOpenId: string | undefined,
  chatId: string | undefined,
  reason: string,
): void {
  try {
    getAuditLogger().logSecurityIncident({
      sessionId: decoded.sessionId,
      toolName: 'feishu_approval',
      incident: 'Unauthorised Feishu approval attempt',
      details: {
        accountId,
        approvalId: decoded.approvalId,
        resolution: decoded.resolution,
        operatorOpenId,
        chatId,
        reason,
      },
      riskLevel: 'high',
    });
  } catch (err) {
    logger.warn('Failed to audit rejected Feishu approval click', err);
  }
}

/**
 * Decide a validated unattended Feishu approval click (Item 5):
 *   1. Already handled in ledger → return alreadyHandled and run nothing.
 *   2. Live run holds it → resolve in place, re-check ledger afterwards.
 *      If still pending while live run holds it → transient storage failure → retry toast, leave buttons usable.
 *   3. Still pending and no live run holds it → resumeSurvivingParkedApproval, then closeDeadParkedApproval.
 *   4. Never block the Feishu callback past FEISHU_CARD_CALLBACK_ACK_MS (< 3s).
 */
export async function decideValidatedUnattendedApproval(input: {
  decoded: DecodedApprovalValue;
  db: Database.Database | null;
  inFlightResumes: Set<string>;
  syncCardWithLedger: (approvalId: string) => Promise<void>;
  sendRetryNoticeToDm: (approvalId: string) => Promise<void>;
}): Promise<FeishuCardCallbackResponse> {
  const { decoded, db, inFlightResumes, syncCardWithLedger, sendRetryNoticeToDm } = input;
  const copy = FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()];
  const repo = tryGetPendingApprovalRepo(db);
  if (!repo) {
    return { toast: { type: 'warning', content: copy.toastRetry } };
  }

  let currentRow: PendingApprovalRecord | null;
  try {
    currentRow = repo.getById(decoded.approvalId);
  } catch {
    return { toast: { type: 'warning', content: copy.toastRetry } };
  }

  if (currentRow?.status !== 'pending') {
    void syncCardWithLedger(decoded.approvalId);
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }

  if (inFlightResumes.has(decoded.approvalId)) {
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }

  const orchestrator = getTaskManager().getOrchestrator(decoded.sessionId);
  if (orchestrator) {
    const pendingReader = orchestrator as unknown as {
      getPendingPermissionRequests?: () => Array<{ id: string }>;
    };
    const heldByLiveRun = typeof pendingReader.getPendingPermissionRequests === 'function'
      ? pendingReader.getPendingPermissionRequests().some((req) => req.id === decoded.approvalId)
      : true;
    orchestrator.resolveParkedApproval(decoded.approvalId, decoded.resolution);

    let after: PendingApprovalRecord | null;
    try {
      after = repo.getById(decoded.approvalId);
    } catch {
      return { toast: { type: 'warning', content: copy.toastRetry } };
    }
    if (after && after.status !== 'pending') {
      void syncCardWithLedger(decoded.approvalId);
      return {
        toast: {
          type: decoded.resolution === 'allow' ? 'success' : 'info',
          content: decoded.resolution === 'allow' ? copy.toastApproved : copy.toastRejected,
        },
      };
    }
    if (heldByLiveRun) {
      return { toast: { type: 'warning', content: copy.toastRetry } };
    }
  }

  inFlightResumes.add(decoded.approvalId);
  let timedOutForToast = false;
  const resumePromise = (async (): Promise<'approved' | 'rejected' | 'already_handled' | 'closed' | 'retry'> => {
    try {
      const outcome = await resumeSurvivingParkedApproval({
        requestId: decoded.approvalId,
        response: decoded.resolution,
      });
      if (!outcome.handled) {
        closeDeadParkedApproval(decoded.approvalId);
        await syncCardWithLedger(decoded.approvalId);
        return 'closed';
      }
      if (outcome.status === 'retry') {
        if (timedOutForToast) {
          await sendRetryNoticeToDm(decoded.approvalId);
        }
        return 'retry';
      }
      if (outcome.status === 'lost_race') {
        await syncCardWithLedger(decoded.approvalId);
        return 'already_handled';
      }
      await syncCardWithLedger(decoded.approvalId);
      if (outcome.status === 'closed') return 'closed';
      if (outcome.status === 'denied') return 'rejected';
      return 'approved';
    } catch (err) {
      logger.warn('Post-restart Feishu approval decision failed', {
        approvalId: decoded.approvalId,
        error: err instanceof Error ? err.message : String(err),
      });
      if (timedOutForToast) {
        await sendRetryNoticeToDm(decoded.approvalId);
      }
      return 'retry';
    } finally {
      inFlightResumes.delete(decoded.approvalId);
    }
  })();

  let ackTimer: NodeJS.Timeout | undefined;
  const ackTimeout = new Promise<'ack_timeout'>((resolve) => {
    ackTimer = setTimeout(() => {
      timedOutForToast = true;
      resolve('ack_timeout');
    }, INTERACTION_TIMEOUTS.FEISHU_CARD_CALLBACK_ACK_MS);
    ackTimer.unref();
  });

  const fast = await Promise.race([resumePromise, ackTimeout]);
  if (ackTimer) clearTimeout(ackTimer);

  if (fast === 'ack_timeout') {
    return { toast: { type: 'info', content: copy.toastProcessing } };
  }
  if (fast === 'retry') {
    return { toast: { type: 'warning', content: copy.toastRetry } };
  }
  if (fast === 'already_handled' || fast === 'closed') {
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }
  return {
    toast: {
      type: fast === 'approved' ? 'success' : 'info',
      content: fast === 'approved' ? copy.toastApproved : copy.toastRejected,
    },
  };
}
