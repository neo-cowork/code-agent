import type Database from 'better-sqlite3';
import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import type { PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import type { SessionOrigin } from '../../../shared/contract/session';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { resolveAgent } from '../../agent/agentRegistry';
import { closeDeadParkedApproval } from '../../agent/parkedApprovalHydration';
import { resumeSurvivingParkedApproval } from '../../agent/parkedApprovalResume';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getSessionManager } from '../../services';
import { getDatabase } from '../../services/core/databaseService';
import { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../services/infra/logger';
import { getTaskManager } from '../../task';
import { getChannelManager } from '../channelManager';
import { classifyLedgerApprovalOutcome } from './feishuApprovalCardBuilder';
import { getFeishuApprovalCard } from './feishuApprovalCardStore';
import type { DecodedApprovalValue, FeishuCardCallbackResponse } from './feishuApprovalCallback';

const logger = createLogger('ApprovalFeishuRelay');
const FEISHU_CHANNEL_TYPES = new Set(['feishu', 'lark']);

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

/**
 * Read a session through the session manager, which hides deleted sessions and those of another
 * signed-in user. Returns null for those; throws when the read itself fails.
 */
export async function loadSessionForRelay(sessionId: string): Promise<RelaySessionInfo | null> {
  const session = await getSessionManager().getSession(sessionId, 1);
  if (!session) return null;
  return {
    id: session.id ?? sessionId,
    title: session.title,
    origin: session.origin,
    sourceRunId: session.sourceRunId,
  };
}

/** Local, immediate form of the same check, for the Feishu callback: it must answer within 3 seconds. */
export function isSessionReachable(sessionId: string): boolean {
  return getSessionManager().sessionExists(sessionId);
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
): Promise<{ accountId: string; chatId: string } | null> {
  if (!sessionId) return null;
  let session: RelaySessionInfo | null;
  try {
    session = await loadSessionForRelay(sessionId);
  } catch (err) {
    logger.warn('Failed to read the session behind a Feishu approval card', err);
    return null;
  }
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

/**
 * Decide a validated unattended Feishu approval click (Item 5):
 *   1. Already handled in ledger → return alreadyHandled and run nothing.
 *   2. Live run holds it → resolve in place, re-check ledger afterwards.
 *      If still pending while live run holds it → transient storage failure → retry toast, leave buttons usable.
 *      A background run of the same session holds it → same first-responder decision through TaskManager.
 *   3. Still pending and no live run holds it → resumeSurvivingParkedApproval, then closeDeadParkedApproval
 *      once the ledger was read and holds nothing to resume. A ledger that cannot be read or written is a retry.
 *   4. Never block the Feishu callback past FEISHU_CARD_CALLBACK_ACK_MS (< 3s).
 */
export async function decideValidatedUnattendedApproval(input: {
  decoded: DecodedApprovalValue;
  db: Database.Database | null;
  inFlightResumes: Set<string>;
  /** Neither of these rejects: once decided, a card or notice that fails must not undo the answer given here. */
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
    const outcome = currentRow ? classifyLedgerApprovalOutcome(currentRow) : null;
    const card = db ? getFeishuApprovalCard(db, decoded.approvalId) : null;
    const canLateAct = (outcome === 'timeout' || outcome === 'draft_saved')
      && card?.routeKind === 'unattended_dm'
      && !card.noButtons
      && !card.isRoleWake;
    if (!canLateAct || !card) {
      void syncCardWithLedger(decoded.approvalId);
      return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
    }
    return decideLateUnattendedApproval({
      decoded,
      db,
      outcome,
      tool: card.tool,
      syncCardWithLedger,
    });
  }

  if (inFlightResumes.has(decoded.approvalId)) {
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }

  const taskManager = getTaskManager();
  const settledToast = (): FeishuCardCallbackResponse => {
    void syncCardWithLedger(decoded.approvalId);
    return {
      toast: {
        type: decoded.resolution === 'allow' ? 'success' : 'info',
        content: decoded.resolution === 'allow' ? copy.toastApproved : copy.toastRejected,
      },
    };
  };
  const orchestrator = taskManager.getOrchestrator(decoded.sessionId);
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
    if (after && after.status !== 'pending') return settledToast();
    if (heldByLiveRun) {
      return { toast: { type: 'warning', content: copy.toastRetry } };
    }
  }

  // A background run of this session (delegated work) owns its approvals in its own
  // orchestrator. Closing the row as "restarted" here would strand that live run.
  if (taskManager.listPendingPermissionRequests().some((request) => request.id === decoded.approvalId)) {
    const outcome = taskManager.handlePermissionResponse(decoded.sessionId, decoded.approvalId, decoded.resolution);
    if (outcome === 'delivered') return settledToast();
    if (outcome === 'storage_unavailable') {
      return { toast: { type: 'warning', content: copy.toastRetry } };
    }
    void syncCardWithLedger(decoded.approvalId);
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }

  inFlightResumes.add(decoded.approvalId);
  let timedOutForToast = false;
  const resumePromise = (async (): Promise<'approved' | 'rejected' | 'already_handled' | 'closed' | 'retry'> => {
    try {
      const outcome = await resumeSurvivingParkedApproval({
        requestId: decoded.approvalId,
        response: decoded.resolution,
      });
      const stillOpen = outcome.handled
        ? outcome.status === 'retry'
        : !closeDeadParkedApproval(decoded.approvalId) && repo.getById(decoded.approvalId)?.status === 'pending';
      if (stillOpen) {
        if (timedOutForToast) {
          await sendRetryNoticeToDm(decoded.approvalId);
        }
        return 'retry';
      }
      await syncCardWithLedger(decoded.approvalId);
      if (!outcome.handled || outcome.status === 'closed') return 'closed';
      if (outcome.status === 'lost_race') return 'already_handled';
      return outcome.status === 'denied' ? 'rejected' : 'approved';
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

async function decideLateUnattendedApproval(input: {
  decoded: DecodedApprovalValue;
  db: Database.Database | null;
  outcome: 'timeout' | 'draft_saved';
  tool: string;
  syncCardWithLedger: (approvalId: string) => Promise<void>;
}): Promise<FeishuCardCallbackResponse> {
  const { decoded, db, outcome, tool, syncCardWithLedger } = input;
  const copy = FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()];
  const {
    claimApprovalContinuation,
    declineLateApprovalContinuation,
    getApprovalContinuation,
    resolveExecutionIdForSession,
  } = await import('../../cron/cronApprovalContinuation');

  if (decoded.resolution === 'deny') {
    // "No thanks" declines continuation and keeps any saved mail draft untouched.
    const result = declineLateApprovalContinuation({
      approvalId: decoded.approvalId,
      sessionId: decoded.sessionId,
      tool,
      source: 'feishu',
      db,
    });
    void syncCardWithLedger(decoded.approvalId);
    return {
      toast: {
        type: 'info',
        content: result.outcome === 'declined' ? copy.toastDeclined : copy.toastAlreadyHandled,
      },
    };
  }

  if (outcome === 'draft_saved') {
    if (db && getApprovalContinuation(db, decoded.approvalId)) {
      void syncCardWithLedger(decoded.approvalId);
      return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
    }
    const { findPendingOutboundDraftByApprovalId, resolveOutboundDraft } = await import('../../agent/outboundDraft');
    const draft = findPendingOutboundDraftByApprovalId(decoded.approvalId);
    if (!draft) {
      void syncCardWithLedger(decoded.approvalId);
      return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
    }
    if (draft.needsReconfirm) {
      return { toast: { type: 'warning', content: copy.toastCheckInApp } };
    }
    const sendPromise = resolveOutboundDraft(draft.id, 'send', draft.revision, Date.now(), {
      source: 'feishu',
      detachContinuation: true,
    }).then((code) => {
      if (code === 'OUTBOUND_DRAFT_SEND_FAILED' && db) {
        claimApprovalContinuation(db, {
          approvalId: decoded.approvalId,
          executionId: resolveExecutionIdForSession(db, decoded.sessionId),
          sessionId: decoded.sessionId,
          answer: 'continue',
          state: 'stopped',
          source: 'feishu',
          reason: 'send_failed',
        });
      }
      void syncCardWithLedger(decoded.approvalId);
      return code;
    });
    let ackTimer: NodeJS.Timeout | undefined;
    const ackTimeout = new Promise<'ack_timeout'>((resolve) => {
      ackTimer = setTimeout(() => resolve('ack_timeout'), INTERACTION_TIMEOUTS.FEISHU_CARD_CALLBACK_ACK_MS);
      ackTimer.unref();
    });
    const fast = await Promise.race([sendPromise, ackTimeout]);
    if (ackTimer) clearTimeout(ackTimer);
    if (fast === 'ack_timeout' || fast === 'OUTBOUND_DRAFT_SENT' || fast === 'OUTBOUND_DRAFT_HANDED_OFF') {
      return { toast: { type: 'success', content: copy.toastContinuing } };
    }
    if (fast === 'OUTBOUND_DRAFT_RECONFIRM' || fast === 'OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE') {
      return { toast: { type: 'warning', content: copy.toastCheckInApp } };
    }
    if (fast === 'OUTBOUND_DRAFT_SEND_FAILED') {
      return { toast: { type: 'warning', content: copy.stopReasonSendFailed } };
    }
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }

  if (db && getApprovalContinuation(db, decoded.approvalId)) {
    void syncCardWithLedger(decoded.approvalId);
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }
  const { replayDeniedApproval } = await import('../../cron/replayDeniedApproval');
  const res = await replayDeniedApproval({
    approvalId: decoded.approvalId,
    sessionId: decoded.sessionId,
    source: 'feishu',
    detach: true,
  });
  void syncCardWithLedger(decoded.approvalId);
  if (res.status === 'queued') {
    return { toast: { type: 'info', content: copy.toastWaiting } };
  }
  if (res.status === 'continuing' || res.status === 'executed') {
    return { toast: { type: 'success', content: copy.toastContinuing } };
  }
  if (res.status === 'already_replayed' || res.status === 'declined') {
    return { toast: { type: 'info', content: copy.toastAlreadyHandled } };
  }
  return {
    toast: {
      type: 'warning',
      content: res.reason === 'run_ended' ? copy.stopReasonRunEnded : copy.stopReasonUnavailable,
    },
  };
}
