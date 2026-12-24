// ============================================================================
// Approval → Feishu relay (B3 + N-CRON-APPROVAL-PARK-RESUME-IMCARD)
// ============================================================================

import type Database from 'better-sqlite3';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { CLOUD_CRON_APPROVAL_COPY } from '../../../shared/i18n/cloudCronApproval';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import type { SendMessageResult } from '../../../shared/contract/channel';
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
} from '../../services/roleAssets/unattendedPrivateChatTarget';
import { stripSystemTitlePrefix } from '../../services/sessionAutomation/parkedCardDisplay';
import { getTaskManager } from '../../task';
import { getChannelManager } from '../channelManager';
import type { FeishuCardCallbackResponse } from './feishuApprovalCallback';
import {
  buildApprovalFinalCardText,
  buildApprovalParkedCardText,
  classifyLedgerApprovalOutcome,
  type FeishuApprovalSendResult,
  type FeishuCardButton,
} from './feishuApprovalCardBuilder';
import {
  claimFeishuApprovalCardForSend,
  getFeishuApprovalCard,
  insertFeishuApprovalCard,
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
  loadCronJobMeta,
  loadSessionForRelay,
  recordApprovalRejectedClick,
  resolveChannelFeishuTarget,
  resolveExpertDisplayName,
  tryGetPendingApprovalRepo,
  tryGetRelayDb,
  type DecodedApprovalValue,
} from './feishuApprovalDecision';
import type { FeishuChannel } from './feishuChannel';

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
  updateCard(messageId: string, text: string): Promise<SendMessageResult>;
  sendApprovalCard?(
    chat: string,
    target: string,
    sender: string,
    text: string,
    buttons?: FeishuCardButton[],
  ): Promise<FeishuApprovalSendResult>;
  status?: string;
}

interface CardActionPayload {
  value?: string;
  operatorOpenId?: string;
  chatId?: string;
  verificationConfigured?: boolean;
}

interface LongConnectionClickInput {
  channel: FeishuChannel;
  rawAction: string;
  decoded: DecodedApprovalValue;
  chatId: string;
  messageId: string;
  operatorOpenId: string;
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

/** 解码飞书按钮回传的 value。非本 relay 的按钮 / 结构不符一律返回 null（忽略，不误裁决）。 */
export function decodeApprovalValue(value: string | undefined | null): DecodedApprovalValue | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.t !== APPROVAL_VALUE_TAG) return null;
  const { r, a, s } = record;
  if ((r !== 'allow' && r !== 'deny') || typeof a !== 'string' || typeof s !== 'string') return null;
  return { resolution: r, approvalId: a, sessionId: s };
}

function buildChannelParkedCardText(tool: string, riskClass: string | null | undefined): string {
  const locale = getHostUiLocale();
  const copy = FEISHU_APPROVAL_CARD_TEXT[locale];
  const lines = [copy.heading, copy.action.replace('{label}', () => toolUserLabel(tool, locale))];
  if (riskClass === 'external') {
    lines.push(copy.external);
  }
  lines.push(copy.entry);
  return lines.join('\n');
}

let activeRelay: ApprovalFeishuRelay | null = null;

function setActiveRelay(relay: ApprovalFeishuRelay | null): void {
  activeRelay = relay;
}

export function getActiveApprovalFeishuRelay(): ApprovalFeishuRelay | null {
  return activeRelay;
}

export class ApprovalFeishuRelay {
  private readonly cards = new Map<string, ApprovalCardRecord>();
  private readonly patching = new Set<string>();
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
    void this.onParked(event);
  };

  private readonly resolvedListener = (event: {
    id: string;
    sessionId: string | null;
    status: 'approved' | 'rejected' | 'expired';
  }) => {
    void this.onResolved(event);
  };

  private readonly cardActionListener = (accountId: string, payload: CardActionPayload) => {
    void this.onCardAction(accountId, payload);
  };

  private readonly accountsChangedListener = () => {
    void this.refreshAndReconcile();
  };

  private readonly statusChangeListener = (_accountId: string, status: string) => {
    if (status === 'connected') {
      void this.refreshAndReconcile();
    }
  };

  start(): void {
    if (this.started) return;
    this.started = true;
    setActiveRelay(this);
    approvalParkEvents.on('parked', this.parkedListener);
    approvalParkEvents.on('resolved', this.resolvedListener);
    const channels = getChannelManager();
    channels.on('card_action', this.cardActionListener);
    channels.on('accounts_changed', this.accountsChangedListener);
    channels.on('account_status_change', this.statusChangeListener);
    this.reconcileTimer = setInterval(() => {
      void this.refreshAndReconcile();
    }, ROLE_PROACTIVITY.REPORT_RETRY_MS);
    this.reconcileTimer.unref();
    void this.refreshAndReconcile();
    logger.info('Approval → Feishu relay started');
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (getActiveApprovalFeishuRelay() === this) setActiveRelay(null);
    approvalParkEvents.off('parked', this.parkedListener);
    approvalParkEvents.off('resolved', this.resolvedListener);
    const channels = getChannelManager();
    channels.off('card_action', this.cardActionListener);
    channels.off('accounts_changed', this.accountsChangedListener);
    channels.off('account_status_change', this.statusChangeListener);
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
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

      const session = await loadSessionForRelay(event.sessionId, db);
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
      const repo = tryGetPendingApprovalRepo(db);
      const ledgerRow = repo?.getById(event.id) ?? null;
      const payload = ledgerRow ? parseParkedApprovalPayload(ledgerRow.payloadJson) : null;
      const noButtons = Boolean(payload?.handback || payload?.sensitiveStep);
      const displayAction = typeof payload?.displayAction === 'string' ? payload.displayAction : null;
      const argsPreview = typeof payload?.argsPreview === 'string' ? payload.argsPreview : null;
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
        routeKind: 'unattended_dm',
        tool: event.tool,
        taskName,
        actionLabel: displayAction,
        argsPreview,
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
    const target = await resolveChannelFeishuTarget(event.sessionId, db);
    if (!target) return;
    const channel = getChannelManager().getActiveChannel(target.accountId);
    if (!hasFeishuCardApi(channel)) return;

    const copy = FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()];
    const buttons = [
      { text: copy.approve, value: encodeApprovalValue('allow', event.id, event.sessionId) },
      { text: copy.reject, value: encodeApprovalValue('deny', event.id, event.sessionId) },
    ];
    const request = cloud ? listCloudCronApprovalRequests().find((item) => item.id === event.id) : undefined;
    if (cloud && !request) return;
    const tool = request?.tool ?? event.tool;
    const actionText = buildChannelParkedCardText(tool, event.riskClass);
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
        const channels = getChannelManager();
        for (const card of listPendingFeishuApprovalCards(db)) {
          if (card.routeKind !== 'unattended_dm') continue;
          const ledgerRow = repo?.getById(card.approvalId) ?? null;
          if (ledgerRow && ledgerRow.status !== 'pending') {
            markFeishuApprovalCardClosedWithoutSend(db, card.approvalId);
            continue;
          }
          if (!card.senderId || !card.targetHash) {
            markFeishuApprovalCardFailed(db, card.approvalId);
            continue;
          }
          const account = channels.getAccount(card.accountId);
          const configured = computeConfiguredReportTarget(account, card.accountId, card.chatId, card.senderId);
          const wsEnabled = account?.config.type === 'feishu' && account.config.useWebSocket === true;
          if (configured?.platform !== 'feishu' || configured.target !== card.targetHash || !wsEnabled) {
            markFeishuApprovalCardFailed(db, card.approvalId);
            logger.info('Pending Feishu approval card cancelled: target revoked', {
              approvalId: card.approvalId,
              reason: 'chat_revoked',
            });
            continue;
          }
          const active = channels.getActiveChannel(card.accountId);
          if (!hasFeishuCardApi(active) || active.status !== 'connected') {
            continue;
          }
          if (!isConfirmedFeishuDmAllowed(db, channels, {
            accountId: card.accountId,
            chatId: card.chatId,
            senderId: card.senderId,
            targetHash: card.targetHash,
          })) {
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
          const text = buildApprovalParkedCardText({
            locale,
            tool: card.tool,
            displayAction: card.actionLabel,
            argsPreview: card.argsPreview,
            riskClass: card.riskClass,
            taskName: card.taskName,
            isRoleWake: card.isRoleWake,
            noButtons: card.noButtons,
          });
          const buttons = card.noButtons || !card.sessionId
            ? undefined
            : [
              { text: copy.approve, value: encodeApprovalValue('allow', card.approvalId, card.sessionId) },
              { text: copy.reject, value: encodeApprovalValue('deny', card.approvalId, card.sessionId) },
            ];

          let sendResult: FeishuApprovalSendResult;
          try {
            if (typeof active.sendApprovalCard === 'function') {
              sendResult = await active.sendApprovalCard(card.chatId, card.targetHash, card.senderId, text, buttons);
            } else {
              const res = await active.sendCard(card.chatId, text, buttons);
              sendResult = res.success && res.messageId
                ? { state: 'sent', messageId: res.messageId }
                : { state: 'ambiguous' };
            }
          } catch {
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

  private async syncCardWithLedger(approvalId: string, preloaded?: FeishuApprovalCardRow): Promise<void> {
    if (this.patching.has(approvalId)) return;
    const db = tryGetRelayDb();
    if (!db) return;
    const card = preloaded ?? getFeishuApprovalCard(db, approvalId);
    if (card?.sendState !== 'sent' || !card.messageId || card.finalState !== null) return;
    const ledgerRow = tryGetPendingApprovalRepo(db)?.getById(approvalId) ?? null;
    if (!ledgerRow) return;
    const outcome = classifyLedgerApprovalOutcome(ledgerRow);
    if (!outcome) return;

    const channels = getChannelManager();
    if (card.routeKind === 'unattended_dm') {
      if (!card.senderId || !card.targetHash) return;
      if (!isConfirmedFeishuDmAllowed(db, channels, {
        accountId: card.accountId,
        chatId: card.chatId,
        senderId: card.senderId,
        targetHash: card.targetHash,
      })) {
        return;
      }
    }

    const active = channels.getActiveChannel(card.accountId);
    if (!hasFeishuCardApi(active) || (active.status && active.status !== 'connected')) return;

    this.patching.add(approvalId);
    try {
      const text = buildApprovalFinalCardText({
        locale: getHostUiLocale(),
        outcome,
        tool: card.tool,
        displayAction: card.actionLabel,
        taskName: card.routeKind === 'unattended_dm' ? card.taskName : null,
        isRoleWake: card.isRoleWake,
      });
      const result = await active.updateCard(card.messageId, text);
      if (result.success) {
        markFeishuApprovalCardFinalState(db, approvalId, outcome);
        this.cards.delete(approvalId);
      }
    } catch (err) {
      logger.warn('Failed to patch Feishu approval card from ledger', err);
    } finally {
      this.patching.delete(approvalId);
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
  async handleLongConnectionApprovalClick(input: LongConnectionClickInput): Promise<FeishuCardCallbackResponse> {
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
      if (!stored.targetHash || !isConfirmedFeishuDmAllowed(db, getChannelManager(), {
        accountId: stored.accountId,
        chatId: stored.chatId,
        senderId: stored.senderId,
        targetHash: stored.targetHash,
      })) {
        return deny('pairing_revoked');
      }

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

    const channelTarget = await resolveChannelFeishuTarget(decoded.sessionId, db);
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
      return {
        toast: {
          type: decoded.resolution === 'allow' ? 'success' : 'info',
          content: decoded.resolution === 'allow' ? copy.toastApproved : copy.toastRejected,
        },
      };
    }

    return deny('unknown_card');
  }

  private async sendRetryNoticeToDm(approvalId: string): Promise<void> {
    const db = tryGetRelayDb();
    if (!db) return;
    const card = getFeishuApprovalCard(db, approvalId);
    if (card?.routeKind !== 'unattended_dm' || !card.senderId || !card.targetHash) return;
    const channels = getChannelManager();
    if (!isConfirmedFeishuDmAllowed(db, channels, {
      accountId: card.accountId,
      chatId: card.chatId,
      senderId: card.senderId,
      targetHash: card.targetHash,
    })) {
      return;
    }
    const channel = channels.getActiveChannel(card.accountId);
    if (!channel || typeof channel.sendMessage !== 'function') return;
    try {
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

    const db = tryGetRelayDb();
    const target = await resolveChannelFeishuTarget(decoded.sessionId, db);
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
