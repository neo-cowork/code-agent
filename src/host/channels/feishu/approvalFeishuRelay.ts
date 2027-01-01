// ============================================================================
// Approval → Feishu relay (B3 + N-CRON-APPROVAL-PARK-RESUME-IMCARD)
// ============================================================================

import type Database from 'better-sqlite3';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { CLOUD_CRON_APPROVAL_COPY } from '../../../shared/i18n/cloudCronApproval';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import type { SendMessageResult } from '../../../shared/contract/channel';
import type { ToolApprovalPayload } from '../../../shared/contract/pendingApproval';
import { resolveUnattendedRunIdentity } from '../../../shared/unattendedRunIdentity';
import { toolUserLabel } from '../../../shared/utils/toolUserLabel';
import { approvalParkEvents } from '../../agent/approvalParkEvents';
import { parseParkedApprovalPayload } from '../../agent/parkedApprovalSurvival';
import { getHostUiLocale } from '../../config/hostUiLocale';
import {
  isCloudCronApproval,
  listCloudCronApprovalRequests,
  readCloudCronApprovalSettlement,
  respondToCloudCronApproval,
} from '../../cron/cronApprovalBridge';
import { createLogger } from '../../services/infra/logger';
import {
  computeConfiguredReportTarget,
  isConfirmedFeishuDmAllowed,
  resolveUnattendedPrivateChatTarget,
  type UnattendedFeishuDmTarget,
} from '../../services/roleAssets/unattendedPrivateChatTarget';
import { stripSystemTitlePrefix } from '../../services/sessionAutomation/parkedCardDisplay';
import { getTaskManager } from '../../task';
import { getChannelManager } from '../channelManager';
import {
  decodeApprovalValue,
  recordApprovalRejectedClick,
  registerFeishuApprovalClickHandler,
  type FeishuCardCallbackResponse,
  type LongConnectionApprovalClickInput,
} from './feishuApprovalCallback';
import {
  buildApprovalParkedCard,
  classifyLedgerApprovalOutcome,
  resolveFeishuApprovalCardPatch,
  sanitizeFeishuOutboundText,
  selectParkedStepText,
  selectRecipientFacts,
  type FeishuApprovalSendResult,
  type FeishuCardButton,
} from './feishuApprovalCardBuilder';
import {
  claimFeishuApprovalCardForSend,
  getFeishuApprovalCard,
  insertFeishuApprovalCard,
  isFeishuApprovalCardFinalState,
  listOpenSentFeishuApprovalCards,
  listPendingFeishuApprovalCards,
  markFeishuApprovalCardClosedWithoutSend,
  markFeishuApprovalCardFailed,
  markFeishuApprovalCardFinalState,
  markFeishuApprovalCardRetryPending,
  markFeishuApprovalCardSent,
  type FeishuApprovalCardRow,
} from './feishuApprovalCardStore';
import {
  decideValidatedUnattendedApproval,
  isChannelOperatorAllowed,
  isSessionReachable,
  loadCronJobMeta,
  loadSessionForRelay,
  resolveChannelFeishuTarget,
  resolveExpertDisplayName,
  tryGetPendingApprovalRepo,
  tryGetRelayDb,
} from './feishuApprovalDecision';

export { decodeApprovalValue };

const logger = createLogger('ApprovalFeishuRelay');
const APPROVAL_VALUE_TAG = 'apv';

interface ApprovalCardRecord {
  accountId: string;
  chatId: string;
  messageId: string;
  tool: string;
}

interface FeishuCardApi {
  sendCard(
    chatId: string,
    text: string,
    buttons?: FeishuCardButton[],
  ): Promise<SendMessageResult>;
  updateCard(messageId: string, text: string, buttons?: FeishuCardButton[]): Promise<SendMessageResult>;
  sendApprovalCard?(
    chat: string,
    target: string,
    sender: string,
    card: Record<string, unknown>,
  ): Promise<FeishuApprovalSendResult>;
  status?: string;
}

interface CardActionPayload {
  value?: string;
  operatorOpenId?: string;
  chatId?: string;
  verificationConfigured?: boolean;
}

function hasFeishuCardApi(channel: unknown): channel is FeishuCardApi {
  return (
    !!channel
    && typeof (channel as FeishuCardApi).sendCard === 'function'
    && typeof (channel as FeishuCardApi).updateCard === 'function'
  );
}

function encodeApprovalValue(
  resolution: 'allow' | 'deny',
  approvalId: string,
  sessionId: string,
): string {
  return JSON.stringify({ t: APPROVAL_VALUE_TAG, r: resolution, a: approvalId, s: sessionId });
}

function buildChannelParkedCardText(tool: string, riskClass: string | null | undefined, noButtons: boolean): string {
  const locale = getHostUiLocale();
  const copy = FEISHU_APPROVAL_CARD_TEXT[locale];
  const lines = [copy.heading, copy.action.replace('{label}', () => toolUserLabel(tool, locale))];
  if (riskClass === 'external') {
    lines.push(copy.external);
  }
  lines.push(noButtons ? copy.entryNoButtons : copy.entry);
  return lines.join('\n');
}

function readParkedPayload(db: Database.Database | null, approvalId: string): Partial<ToolApprovalPayload> | null {
  const row = db ? tryGetPendingApprovalRepo(db)?.getById(approvalId) : null;
  return row ? parseParkedApprovalPayload(row.payloadJson) : null;
}

/** Steps the user must do by hand cannot be approved from a phone, so their cards carry no buttons. */
function needsUserAtComputer(payload: Partial<ToolApprovalPayload> | null): boolean {
  return Boolean(payload?.handback || payload?.sensitiveStep);
}

/** The private chat a stored card belongs to, with the expert's chat choice that picked it, if any. */
function cardDmTarget(card: FeishuApprovalCardRow): UnattendedFeishuDmTarget | null {
  if (!card.senderId || !card.targetHash) return null;
  return {
    accountId: card.accountId,
    chatId: card.chatId,
    senderId: card.senderId,
    targetHash: card.targetHash,
    ...(card.bindingRole
      ? { binding: { role: card.bindingRole, generation: card.bindingGeneration ?? '' } }
      : {}),
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class ApprovalFeishuRelay {
  private readonly cards = new Map<string, ApprovalCardRecord>();
  private readonly patching = new Set<string>();
  private readonly patchAgain = new Set<string>();
  private readonly inFlightResumes = new Set<string>();
  private started = false;
  private flushing = false;
  private flushRequested = false;
  private reconcileTimer?: NodeJS.Timeout;

  private readonly parkedListener = (event: {
    id: string;
    sessionId: string | null;
    tool: string;
    riskClass?: string | null;
  }) => {
    this.runDetached('parked', () => this.onParked(event));
  };

  private readonly resolvedListener = (event: {
    id: string;
    sessionId: string | null;
    status: 'approved' | 'rejected' | 'expired';
  }) => {
    this.runDetached('resolved', () => this.onResolved(event));
  };

  private readonly continuationListener = (event: { approvalId: string }) => {
    this.runDetached('continuation', () => this.syncCardWithLedger(event.approvalId));
  };

  private readonly cardActionListener = (accountId: string, payload: CardActionPayload) => {
    this.runDetached('card_action', () => this.onCardAction(accountId, payload));
  };

  private readonly accountsChangedListener = () => {
    this.runDetached('accounts_changed', () => this.refreshAndReconcile());
  };

  private readonly statusChangeListener = (_accountId: string, status: string) => {
    if (status === 'connected') {
      this.runDetached('connected', () => this.refreshAndReconcile());
    }
  };

  private readonly clickHandler = async (input: LongConnectionApprovalClickInput): Promise<FeishuCardCallbackResponse> => {
    try {
      return await this.handleLongConnectionApprovalClick(input);
    } catch (err) {
      // A check that could not be made has not failed: no refusal, no audit entry. Another tap reads the ledger again.
      logger.warn('Feishu approval click could not be handled', { approvalId: input.decoded.approvalId, error: errorText(err) });
      return { toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()].toastRetry } };
    }
  };

  start(): void {
    if (this.started) return;
    this.started = true;
    registerFeishuApprovalClickHandler(this.clickHandler);
    approvalParkEvents.on('parked', this.parkedListener);
    approvalParkEvents.on('resolved', this.resolvedListener);
    approvalParkEvents.on('continuation', this.continuationListener);
    const channels = getChannelManager();
    channels.on('card_action', this.cardActionListener);
    channels.on('accounts_changed', this.accountsChangedListener);
    channels.on('account_status_change', this.statusChangeListener);
    this.reconcileTimer = setInterval(() => {
      this.runDetached('timer', () => this.refreshAndReconcile());
    }, ROLE_PROACTIVITY.REPORT_RETRY_MS);
    this.reconcileTimer.unref();
    this.runDetached('start', () => this.refreshAndReconcile());
    logger.info('Approval → Feishu relay started');
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    registerFeishuApprovalClickHandler(null);
    approvalParkEvents.off('parked', this.parkedListener);
    approvalParkEvents.off('resolved', this.resolvedListener);
    approvalParkEvents.off('continuation', this.continuationListener);
    const channels = getChannelManager();
    channels.off('card_action', this.cardActionListener);
    channels.off('accounts_changed', this.accountsChangedListener);
    channels.off('account_status_change', this.statusChangeListener);
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
  }

  /**
   * Event listeners and timers await nothing, so a failure must end here: an escaped rejection would end
   * the whole process. Cards left open or unsent stay in SQLite and the next reconcile takes them up again.
   */
  private runDetached(stage: string, step: () => Promise<void>): void {
    step().catch((err: unknown) => logger.warn('Feishu approval step failed', { stage, error: errorText(err) }));
  }

  private async refreshAndReconcile(): Promise<void> {
    await this.flushPendingCards();
    await this.reconcileOpenCards();
  }

  private async onParked(event: {
    id: string;
    sessionId: string | null;
    tool: string;
    riskClass?: string | null;
  }): Promise<void> {
    try {
      if (!event.sessionId) return;
      const db = tryGetRelayDb();

      // Cloud-task approvals keep their relay branch unchanged.
      if (isCloudCronApproval(event.id)) {
        await this.mirrorChannelOriginParked(event, db, true);
        return;
      }

      const session = await loadSessionForRelay(event.sessionId);
      if (session?.origin?.kind === 'channel') {
        await this.mirrorChannelOriginParked(event, db, false);
        return;
      }

      const identity = resolveUnattendedRunIdentity(
        session
          ? { id: session.id, origin: session.origin, sourceRunId: session.sourceRunId }
          : null,
      );
      if (!identity) return;

      const isRoleWake = identity.kind === 'role_wake';
      const originMd = session?.origin?.metadata ?? {};
      const sessionRoleId = typeof originMd.roleId === 'string' && originMd.roleId.trim()
        ? originMd.roleId.trim()
        : undefined;
      const jobMeta = identity.kind === 'cron' ? loadCronJobMeta(identity.jobId, db) : null;
      const roleId = sessionRoleId ?? jobMeta?.roleId;

      const resolution = resolveUnattendedPrivateChatTarget({
        db,
        channelManager: getChannelManager(),
        roleId,
        resultChannel: jobMeta?.resultChannel,
      });
      if (!resolution.ok) {
        logger.info('Unattended approval not mirrored to Feishu', {
          approvalId: event.id,
          reason: resolution.reason,
        });
        return;
      }

      if (!db) return;
      const ledgerRow = tryGetPendingApprovalRepo(db)?.getById(event.id);
      if (ledgerRow?.status !== 'pending') {
        // Without its stored approval a card could be tapped but never decided.
        logger.warn('Unattended approval not mirrored to Feishu', { approvalId: event.id, reason: 'no_pending_approval' });
        return;
      }
      const payload = parseParkedApprovalPayload(ledgerRow.payloadJson);
      // Mask before storing: the record of secrets seen in a session does not survive a restart, the card does.
      const mask = (text: string | null | undefined) => (text ? sanitizeFeishuOutboundText(text, event.sessionId) : null);
      const recipientFacts = selectRecipientFacts(event.tool, payload, event.sessionId);
      const noButtons = needsUserAtComputer(payload) || recipientFacts.recipientsNotShown === true;
      const { displayAction, argsPreview } = selectParkedStepText(event.tool, payload);
      const riskClass = event.riskClass ?? payload?.riskClass ?? null;
      const taskName = isRoleWake
        ? (roleId ? resolveExpertDisplayName(roleId) : stripSystemTitlePrefix(session?.title ?? '') || null)
        : (payload?.scheduledTaskName?.trim()
          || jobMeta?.name?.trim()
          || stripSystemTitlePrefix(session?.title ?? '')
          || null);

      insertFeishuApprovalCard(db, {
        approvalId: event.id,
        sessionId: event.sessionId,
        accountId: resolution.target.accountId,
        chatId: resolution.target.chatId,
        senderId: resolution.target.senderId,
        targetHash: resolution.target.targetHash,
        bindingRole: resolution.target.binding?.role ?? null,
        bindingGeneration: resolution.target.binding?.generation ?? null,
        routeKind: 'unattended_dm',
        tool: event.tool,
        taskName: mask(taskName),
        actionLabel: mask(displayAction),
        argsPreview: mask(argsPreview),
        facts: {
          requestedAccess: payload?.requestedAccess,
          accessReason: mask(payload?.accessReason) ?? undefined,
          replyDestination: mask(payload?.replyDestination) ?? undefined,
          ...recipientFacts,
        },
        riskClass,
        noButtons,
        isRoleWake,
        sendState: 'pending',
      });
      await this.flushPendingCards();
    } catch (err) {
      logger.warn('Failed to mirror parked approval to Feishu', err);
    }
  }

  private async mirrorChannelOriginParked(
    event: { id: string; sessionId: string | null; tool: string; riskClass?: string | null },
    db: Database.Database | null,
    cloud: boolean,
  ): Promise<void> {
    if (!event.sessionId) return;
    const target = await resolveChannelFeishuTarget(event.sessionId);
    if (!target) return;
    const channel = getChannelManager().getActiveChannel(target.accountId);
    if (!hasFeishuCardApi(channel)) return;

    const copy = FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()];
    const noButtons = !cloud && needsUserAtComputer(readParkedPayload(db, event.id));
    const buttons = noButtons ? undefined : [
      { text: copy.approve, value: encodeApprovalValue('allow', event.id, event.sessionId) },
      { text: copy.reject, value: encodeApprovalValue('deny', event.id, event.sessionId) },
    ];
    const request = cloud ? listCloudCronApprovalRequests().find((item) => item.id === event.id) : undefined;
    if (cloud && !request) return;
    const tool = request?.tool ?? event.tool;
    const actionText = buildChannelParkedCardText(tool, event.riskClass, noButtons);
    const taskName = request?.details.scheduledTaskName;
    const result = await channel.sendCard(
      target.chatId,
      taskName ? `${taskName}\n${actionText}` : actionText,
      buttons,
    );
    if (result.success && result.messageId) {
      this.cards.set(event.id, {
        accountId: target.accountId,
        chatId: target.chatId,
        messageId: result.messageId,
        tool,
      });
      if (!cloud && db) {
        insertFeishuApprovalCard(db, {
          approvalId: event.id,
          sessionId: event.sessionId,
          accountId: target.accountId,
          chatId: target.chatId,
          senderId: null,
          targetHash: null,
          routeKind: 'channel',
          tool,
          riskClass: event.riskClass ?? null,
          noButtons,
          messageId: result.messageId,
          sendState: 'sent',
        });
      }
      if (cloud) {
        const status = readCloudCronApprovalSettlement(event.id);
        if (status) await this.onResolved({ id: event.id, sessionId: event.sessionId, status });
      }
    }
  }

  async flushPendingCards(): Promise<void> {
    if (this.flushing) {
      this.flushRequested = true;
      return;
    }
    this.flushing = true;
    try {
      do {
        this.flushRequested = false;
        const db = tryGetRelayDb();
        if (!db) break;
        const repo = tryGetPendingApprovalRepo(db);
        if (!repo) break;
        const channels = getChannelManager();
        for (const card of listPendingFeishuApprovalCards(db)) {
          if (card.routeKind !== 'unattended_dm') continue;
          if (repo.getById(card.approvalId)?.status !== 'pending') {
            markFeishuApprovalCardClosedWithoutSend(db, card.approvalId);
            continue;
          }
          // Keep the card queued while its session is out of reach (deleted, or another user is signed in).
          if (!card.sessionId || !isSessionReachable(card.sessionId)) {
            logger.info('Pending Feishu approval card held back', {
              approvalId: card.approvalId,
              reason: 'session_unavailable',
            });
            continue;
          }
          const target = cardDmTarget(card);
          if (!target) {
            markFeishuApprovalCardFailed(db, card.approvalId);
            continue;
          }
          const account = channels.getAccount(card.accountId);
          const configured = computeConfiguredReportTarget(account, target.accountId, target.chatId, target.senderId);
          const wsEnabled = account?.config.type === 'feishu' && account.config.useWebSocket === true;
          if (configured?.platform !== 'feishu' || configured.target !== target.targetHash || !wsEnabled) {
            markFeishuApprovalCardFailed(db, card.approvalId);
            logger.info('Pending Feishu approval card cancelled: target revoked', {
              approvalId: card.approvalId,
              reason: 'chat_revoked',
            });
            continue;
          }
          const active = channels.getActiveChannel(card.accountId);
          if (!hasFeishuCardApi(active) || !active.sendApprovalCard || active.status !== 'connected') {
            continue;
          }
          if (!isConfirmedFeishuDmAllowed(db, channels, target)) {
            markFeishuApprovalCardFailed(db, card.approvalId);
            logger.info('Pending Feishu approval card cancelled: target no longer allowed', {
              approvalId: card.approvalId,
              reason: 'chat_revoked',
            });
            continue;
          }

          if (!claimFeishuApprovalCardForSend(db, card.approvalId)) continue;

          const locale = getHostUiLocale();
          const copy = FEISHU_APPROVAL_CARD_TEXT[locale];
          const buttons = card.noButtons
            ? undefined
            : [
              { text: copy.approve, value: encodeApprovalValue('allow', card.approvalId, card.sessionId) },
              { text: copy.reject, value: encodeApprovalValue('deny', card.approvalId, card.sessionId) },
            ];
          const content = buildApprovalParkedCard({
            locale,
            tool: card.tool,
            displayAction: card.actionLabel,
            argsPreview: card.argsPreview,
            riskClass: card.riskClass,
            taskName: card.taskName,
            isRoleWake: card.isRoleWake,
            sessionId: card.sessionId,
            facts: card.facts,
            buttons,
          });

          let sendResult: FeishuApprovalSendResult;
          try {
            sendResult = await active.sendApprovalCard(target.chatId, target.targetHash, target.senderId, content);
          } catch (err) {
            logger.warn('Feishu approval card send result uncertain', {
              approvalId: card.approvalId,
              reason: 'send_threw',
              error: err instanceof Error ? err.name : 'unknown',
            });
            sendResult = { state: 'ambiguous' };
          }

          if (sendResult.state === 'sent') {
            markFeishuApprovalCardSent(db, card.approvalId, sendResult.messageId);
            await this.syncCardWithLedger(card.approvalId);
          } else if (sendResult.state === 'pending') {
            const retryAt = Date.now() + Math.max(ROLE_PROACTIVITY.REPORT_RETRY_MS, (sendResult.retry ?? 0) * 1000);
            markFeishuApprovalCardRetryPending(db, card.approvalId, retryAt);
          } else if (sendResult.state === 'failed') {
            markFeishuApprovalCardFailed(db, card.approvalId);
          }
        }
      } while (this.flushRequested);
    } catch (err) {
      logger.warn('Failed to flush pending Feishu approval cards', err);
    } finally {
      this.flushing = false;
    }
  }

  async reconcileOpenCards(): Promise<void> {
    const db = tryGetRelayDb();
    if (!db) return;
    try {
      for (const card of listOpenSentFeishuApprovalCards(db)) {
        await this.syncCardWithLedger(card.approvalId, card);
      }
    } catch (err) {
      logger.warn('Failed to reconcile open Feishu approval cards', err);
    }
  }

  /**
   * Bring one card in line with its ledger row. Never throws: the decision is already made, so a card that
   * cannot be updated now must not turn into a failed decision. It stays open for the next reconcile.
   */
  private async syncCardWithLedger(approvalId: string, preloaded?: FeishuApprovalCardRow): Promise<void> {
    try {
      await this.patchCardFromLedger(approvalId, preloaded);
    } catch (err) {
      logger.warn('Failed to patch Feishu approval card from ledger', { approvalId, error: errorText(err) });
    }
  }

  private async patchCardFromLedger(approvalId: string, preloaded?: FeishuApprovalCardRow): Promise<void> {
    if (this.patching.has(approvalId)) {
      this.patchAgain.add(approvalId);
      return;
    }
    const db = tryGetRelayDb();
    if (!db) return;
    const card = preloaded ?? getFeishuApprovalCard(db, approvalId);
    if (card?.sendState !== 'sent' || !card.messageId || isFeishuApprovalCardFinalState(card.finalState)) return;
    const ledgerRow = tryGetPendingApprovalRepo(db)?.getById(approvalId) ?? null;
    if (!ledgerRow) return;
    const outcome = classifyLedgerApprovalOutcome(ledgerRow);
    if (!outcome) return;

    this.patching.add(approvalId);
    try {
      // Looked up for every outcome: a late approval also turns the ledger row into a plain "approved".
      const hasContinuationTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cron_approval_continuations'").get());
      const continuation = hasContinuationTable
        ? (await import('../../cron/cronApprovalContinuation')).getApprovalContinuation(db, approvalId)
        : null;
      const patch = resolveFeishuApprovalCardPatch({
        locale: getHostUiLocale(),
        outcome,
        routeKind: card.routeKind,
        noButtons: card.noButtons,
        isRoleWake: card.isRoleWake,
        tool: card.tool,
        displayAction: card.actionLabel,
        taskName: card.taskName,
        sessionId: card.sessionId,
        approvalId,
        encodeButtonValue: encodeApprovalValue,
        continuation,
      });
      if (card.finalState === patch.stateKey) return;

      const channels = getChannelManager();
      if (card.routeKind === 'unattended_dm') {
        // Closing an old card only needs the pairing: after the expert moves to another chat,
        // the card left behind still has to lose its buttons.
        const target = cardDmTarget(card);
        if (!target || !isConfirmedFeishuDmAllowed(db, channels, { ...target, binding: undefined })) return;
      }

      const active = channels.getActiveChannel(card.accountId);
      if (!hasFeishuCardApi(active) || (active.status && active.status !== 'connected')) return;

      const result = patch.buttons?.length
        ? await active.updateCard(card.messageId, patch.text, patch.buttons)
        : await active.updateCard(card.messageId, patch.text);
      if (result.success) {
        markFeishuApprovalCardFinalState(db, approvalId, patch.stateKey);
        if (isFeishuApprovalCardFinalState(patch.stateKey)) {
          this.cards.delete(approvalId);
        }
      }
    } finally {
      this.patching.delete(approvalId);
      // The state moved on while Feishu was taking this update: show the newer one now, not at the next timer.
      if (this.patchAgain.delete(approvalId)) await this.syncCardWithLedger(approvalId);
    }
  }

  private async onResolved(event: {
    id: string;
    sessionId: string | null;
    status: 'approved' | 'rejected' | 'expired';
  }): Promise<void> {
    if (isCloudCronApproval(event.id)) {
      await this.patchInMemoryCard(event);
      return;
    }

    const db = tryGetRelayDb();
    const stored = db ? getFeishuApprovalCard(db, event.id) : null;
    if (db && stored) {
      if (stored.sendState === 'pending') {
        markFeishuApprovalCardClosedWithoutSend(db, event.id);
        return;
      }
      await this.syncCardWithLedger(event.id, stored);
      return;
    }

    await this.patchInMemoryCard(event);
  }

  private async patchInMemoryCard(event: {
    id: string;
    sessionId: string | null;
    status: 'approved' | 'rejected' | 'expired';
  }): Promise<void> {
    const record = this.cards.get(event.id);
    if (!record) return;
    this.cards.delete(event.id);
    try {
      const channel = getChannelManager().getActiveChannel(record.accountId);
      if (!hasFeishuCardApi(channel)) return;
      const locale = getHostUiLocale();
      const copy = FEISHU_APPROVAL_CARD_TEXT[locale];
      const verdict = event.status === 'expired' ? CLOUD_CRON_APPROVAL_COPY[locale].expired
        : event.status === 'approved' ? copy.approved : copy.rejected;
      await channel.updateCard(record.messageId, verdict.replace('{label}', () => toolUserLabel(record.tool, locale)));
    } catch (err) {
      logger.warn('Failed to update resolved approval card', err);
    }
  }

  /** Handle validated long-connection `card.action.trigger` clicks for approval buttons. */
  private async handleLongConnectionApprovalClick(input: LongConnectionApprovalClickInput): Promise<FeishuCardCallbackResponse> {
    const { channel, rawAction, decoded, chatId, messageId, operatorOpenId } = input;
    const copy = FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()];
    const db = tryGetRelayDb();

    const deny = (reason: string): FeishuCardCallbackResponse => {
      logger.info('Feishu approval callback handled', { messageId, allowed: false, reason });
      recordApprovalRejectedClick(channel.accountId, decoded, operatorOpenId, chatId, reason);
      return { toast: { type: 'warning', content: copy.unauthorized } };
    };

    const stored = db ? getFeishuApprovalCard(db, decoded.approvalId) : null;
    if (stored?.routeKind === 'unattended_dm') {
      if (!channel.isReportCallbackActive()) return deny('channel_inactive');
      if (stored.accountId !== channel.accountId) return deny('account_mismatch');
      if (stored.sessionId !== decoded.sessionId) return deny('session_mismatch');
      if (stored.chatId !== chatId) return deny('chat_mismatch');
      if (!stored.messageId || stored.messageId !== messageId) return deny('message_mismatch');
      if (!stored.senderId || operatorOpenId !== stored.senderId) return deny('operator_mismatch');
      const target = cardDmTarget(stored);
      if (!target || !isConfirmedFeishuDmAllowed(db, getChannelManager(), target)) return deny('pairing_revoked');
      if (!isSessionReachable(decoded.sessionId)) return deny('session_unavailable');

      logger.info('Feishu approval callback handled', {
        messageId,
        approvalId: decoded.approvalId,
        resolution: decoded.resolution,
        allowed: true,
        reason: 'ok',
      });
      return decideValidatedUnattendedApproval({
        decoded,
        db,
        inFlightResumes: this.inFlightResumes,
        syncCardWithLedger: (id) => this.syncCardWithLedger(id),
        sendRetryNoticeToDm: (id) => this.sendRetryNoticeToDm(id),
      });
    }

    const channelTarget = await resolveChannelFeishuTarget(decoded.sessionId);
    if (channelTarget) {
      channel.emit('card_action', {
        value: rawAction,
        operatorOpenId,
        chatId,
        verificationConfigured: true,
      });
      const authorized = channelTarget.accountId === channel.accountId
        && isChannelOperatorAllowed(channel.accountId, operatorOpenId);
      if (!authorized) {
        return { toast: { type: 'warning', content: copy.unauthorized } };
      }
      // The card_action route decides after this callback returns, so do not claim an outcome here.
      const row = db ? tryGetPendingApprovalRepo(db)?.getById(decoded.approvalId) : null;
      return {
        toast: { type: 'info', content: row && row.status !== 'pending' ? copy.toastAlreadyHandled : copy.toastProcessing },
      };
    }

    if (!db) return { toast: { type: 'warning', content: copy.toastRetry } };
    return deny('unknown_card');
  }

  private async sendRetryNoticeToDm(approvalId: string): Promise<void> {
    try {
      const db = tryGetRelayDb();
      if (!db) return;
      const card = getFeishuApprovalCard(db, approvalId);
      if (card?.routeKind !== 'unattended_dm') return;
      const target = cardDmTarget(card);
      const channels = getChannelManager();
      if (!target || !isConfirmedFeishuDmAllowed(db, channels, target)) return;
      const channel = channels.getActiveChannel(card.accountId);
      if (!channel || typeof channel.sendMessage !== 'function') return;
      await channel.sendMessage({
        chatId: card.chatId,
        content: FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()].toastRetry,
      });
    } catch (err) {
      logger.warn('Failed to send Feishu approval retry notice', err);
    }
  }

  private async onCardAction(accountId: string, payload: CardActionPayload): Promise<void> {
    const decoded = decodeApprovalValue(payload?.value);
    if (!decoded) return;

    if (payload.verificationConfigured === false
      || (isCloudCronApproval(decoded.approvalId) && payload.verificationConfigured !== true)) {
      recordApprovalRejectedClick(accountId, decoded, payload.operatorOpenId, undefined, 'verification credential missing');
      return;
    }

    const target = await resolveChannelFeishuTarget(decoded.sessionId);
    if (target?.accountId !== accountId) {
      recordApprovalRejectedClick(accountId, decoded, payload.operatorOpenId, payload.chatId, 'account mismatch');
      await this.sendUnauthorizedReply(accountId, payload.chatId);
      return;
    }

    if (!isChannelOperatorAllowed(accountId, payload.operatorOpenId)) {
      recordApprovalRejectedClick(accountId, decoded, payload.operatorOpenId, payload.chatId, 'operator not paired or owner');
      await this.sendUnauthorizedReply(accountId, payload.chatId ?? target.chatId);
      return;
    }

    if (isCloudCronApproval(decoded.approvalId)) {
      const card = this.cards.get(decoded.approvalId);
      if (card?.accountId !== accountId || card.chatId !== target.chatId || payload.chatId !== target.chatId) return;
      const outcome = await respondToCloudCronApproval(decoded.approvalId, decoded.sessionId, decoded.resolution, 'feishu');
      if (outcome === 'retryable') {
        const channel = getChannelManager().getActiveChannel(accountId);
        try {
          await channel?.sendMessage({ chatId: target.chatId, content: CLOUD_CRON_APPROVAL_COPY[getHostUiLocale()].retry });
        } catch {
          logger.warn('Failed to send cloud schedule approval retry notice');
        }
      }
      return;
    }

    const orchestrator = getTaskManager().getOrchestrator(decoded.sessionId);
    if (!orchestrator) {
      logger.info('Parked approval orchestrator gone, ignoring Feishu button', {
        sessionId: decoded.sessionId,
      });
      return;
    }
    orchestrator.resolveParkedApproval(decoded.approvalId, decoded.resolution);
  }

  private async sendUnauthorizedReply(accountId: string, chatId: string | undefined): Promise<void> {
    if (!chatId) return;
    const channel = getChannelManager().getActiveChannel(accountId);
    if (!channel || typeof channel.sendMessage !== 'function') return;
    try {
      await channel.sendMessage({ chatId, content: FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()].unauthorized });
    } catch (err) {
      logger.warn('Failed to reply to unauthorised Feishu approval click', err);
    }
  }
}

let relaySingleton: ApprovalFeishuRelay | null = null;

/** 进程级单例启动。createAgentRuntime 在 channel bridge 之后调用一次。 */
export function initApprovalFeishuRelay(): ApprovalFeishuRelay {
  if (!relaySingleton) {
    relaySingleton = new ApprovalFeishuRelay();
    relaySingleton.start();
  }
  return relaySingleton;
}
