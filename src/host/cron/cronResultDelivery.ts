import { CRON_RESULT_PUSH_FAILURE_PREFIX } from '../../shared/i18n/storedLabels';
import { createHash } from 'node:crypto';
import type { JevSystemOneCall } from '../../shared/constants/jevQuestions';
import { guardLongReport, isCronPushUnchanged } from './cronPushChangeGate';
import { Cron } from 'croner';
import type { ChannelAccount, ChannelAccountStatus } from '../../shared/contract/channel';
import type { CronJobAction, CronJobDefinition, CronJobExecution, CronPushNote } from '../../shared/contract/cron';
import {
  CHANNEL_CONNECT_RETRY,
  CHANNEL_CONNECT_RETRY_INITIAL_MS_ENV,
  CRON_AGENT_SNAPSHOT,
  CRON_GUARDRAILS,
  CRON_RESULT_PUSH,
} from '../../shared/constants';
import { isChannelConnectFailureRetryable } from '../channels/channelReconnectScheduler';
import { intervalToCron } from './cronExecutionPolicy';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CronResultDelivery');
import { guardOutboundText } from '../security/sensitiveDataGuard';
import { loadCronExecutionById, reserveCronResultPush, saveCronExecution, upsertCronExecutionInMemory } from './cronPersistence';
import { resolveCronReplyLanguage, truncateUtf8Snapshot } from './cronAgentPrompt';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
import { CRON_SUMMARY_TAG_PATTERN, extractCronAlertText, isIncompleteCronResult, parseCronRunDigest, stripCronOutcomeLine } from '../../shared/cronRunDigest';
import { CRON_EVENT_DECISION_BLOCK_PATTERN } from './cronEventDecisions';
import { isCronObserveMode, recordObservedChannelReply } from './cronObserveMode';

interface CronResultDeliveryOutcome {
  delivered: boolean;
  /** 仅记录实际推送失败的原因。 */
  reason?: string;
  /** 真推成功时回传用于写回 lastPushed 的去重键（按 CRON_AGENT_SNAPSHOT.MAX_BYTES 截断；≤8KB 时与发出正文一字不差）。 */
  pushedBody?: string;
  /** 观察档（N-TRIGGER-OBSERVE-MODE）：本会推送，已拦下记 would_act，什么都没发。 */
  observed?: boolean;
  /** 推送去向码（含「没推」的原因）。不是失败，不进 error。 */
  note?: CronPushNote;
}

/** Quiet rounds skip delivery. Incomplete rounds skip only the comparison. */
export type CronResultDeliverySkip =
  | { skip: 'quiet-watch-round' | 'notify-quiet-round' }
  | { incomplete: true };

function resolveTargetChannel(definition: CronJobDefinition): string | undefined {
  const actionContext = definition.action.type === 'agent'
    ? definition.action.context as Record<string, unknown> | undefined
    : undefined;
  const heartbeatChannel = actionContext?.heartbeatTask && typeof actionContext.channel === 'string'
    ? actionContext.channel
    : undefined;
  return definition.resultChannel?.trim() || heartbeatChannel;
}

export interface CronResultDeliveryPersistence {
  /** 以 jobs 里的最新定义为底合并，避免并发编辑被覆盖（与快照写回同一套路）。 */
  getLatestDefinition: (jobId: string) => CronJobDefinition | undefined;
  /** 真推成功后把合并好的 action（含 lastPushed）落库，即 CronService.updateJob。 */
  persistAction: (jobId: string, action: CronJobAction) => Promise<unknown>;
}

/**
 * 推送目标的字符串形态：`<账号 type 或 name>:<会话 id>`。
 *
 * 为什么需要后半段：`ChannelAccount` 上**没有**任何「默认发到哪个会话」的字段，而通道的
 * sendMessage 第二个参数是平台侧的收件人 id（飞书 receive_id，`oc_` 群 / `ou_` 单聊）。
 * 只知道「用哪个账号」是发不出去的——原实现把账号 id 当 chatId 传，飞书实测回
 * `230001 invalid receive_id`（2026-08-24 实测），且返回值被丢掉 ⇒ 无人值守下静默失败。
 */
function parseTarget(raw: string): { account: string; chatId?: string } {
  const separator = raw.indexOf(':');
  if (separator < 0) return { account: raw.trim() };
  return {
    account: raw.slice(0, separator).trim(),
    chatId: raw.slice(separator + 1).trim() || undefined,
  };
}

function stripBlockquoteLines(text: string): string {
  return text.split(/\r?\n/).filter((line) => !/^\s*>\s+/.test(line)).join('\n').trim();
}

/**
 * 推送正文清洗（PR#2060 ai-review Important 第二轮）：内置飞书监听模板让模型把对比状态
 * 包进 <cron_snapshot>、新发现包进 <cron_alert>，原文照推会把内部状态和标签壳怼到群里。
 * 规则：任何推送先剥全部 <cron_snapshot> 块；出现 <cron_alert> 时只推标签内正文
 * （多块拼接），摘要块不参与这条路径。没有 alert 时再剥 <cron_summary>；
 * 剥完为空才回退成去掉标签的摘要正文。剥完仍为空 = 没东西要发，按安静处理不推。
 * alert 分支走 shared/cronRunDigest.extractCronAlertText（与完成系统通知共用同一提取，
 * N-CRON-RESTATE-HUMAN-WHEN-FU1）；快照正则复用 shared/constants 的 pattern source。
 * 个人技能任务只允许 alert 或摘要，剥掉引用行。非空输入缺少可推正文时返回 null，
 * 由通道出口生成打开应用的提示。
 */
export function sanitizePushBody(rawWithDecisions: string, personalSkillPush = false): string | null {
  // 逐事件决策标签（N-TRIGGER-OBSERVE-MODE）是台账数据，不进通道。
  const raw = stripCronOutcomeLine(rawWithDecisions.replace(CRON_EVENT_DECISION_BLOCK_PATTERN, ''));
  const alerts = extractCronAlertText(raw);
  const alertBody = personalSkillPush ? stripBlockquoteLines(alerts) : alerts;
  if (alertBody) return alertBody;
  const snapshotBlocks = new RegExp(CRON_AGENT_SNAPSHOT.TAG_PATTERN.source, 'gi');
  const withoutSnapshots = raw.replace(snapshotBlocks, '');
  const summaryBlocks = new RegExp(CRON_SUMMARY_TAG_PATTERN.source, 'gi');
  const summaries = [...withoutSnapshots.matchAll(summaryBlocks)]
    .map((match) => stripCronOutcomeLine(match[1]).replace(/^[^\S\r\n]*urgency[^\S\r\n]*:[^\r\n]*(?:\r?\n|$)/gim, '').trim())
    .filter(Boolean);
  if (personalSkillPush) {
    const digest = stripBlockquoteLines(summaries.join('\n'));
    return digest || (withoutSnapshots.trim() ? null : '');
  }
  const plainBody = withoutSnapshots.replace(summaryBlocks, '').trim();
  return plainBody || summaries.join('\n');
}

const CHANNEL_ACCOUNTS_STORAGE_KEY = 'channel.accounts';
const NEXT_TICK_HEADROOM_MS = 5_000;
const RETRY_IN_PROGRESS_PATTERN = /\u6b63\u5728\u81ea\u52a8\u91cd\u8bd5|\u91cd\u8fde\u4e2d|\bretry(?:ing)?\b|\breconnect(?:ing)?\b/i;
const RECONNECT_BACKOFF_ATTEMPT_PATTERN = /\u91cd\u8fde\u4e2d\uff08\u7b2c\s*(\d+)\s*\u6b21\uff09/;

/** Accounts that already timed out while sitting in `disconnected` (e.g. manual disconnect); cleared once status changes. */
const timedOutDisconnectedByManager = new WeakMap<object, Set<string>>();

interface ChannelAccountLike {
  id: string;
  name: string;
  type: string;
  status?: ChannelAccountStatus;
  enabled?: boolean;
  errorMessage?: string;
}

interface ChannelManagerLike {
  getAllAccounts: () => ChannelAccountLike[];
  sendMessage: (
    accountId: string,
    chatId: string,
    content: string,
  ) => Promise<{ success: boolean; error?: string }>;
  getActiveChannel?: (accountId: string) => unknown;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

type ChannelReadyResult =
  | { ok: true; account: ChannelAccountLike }
  | { ok: false; reason: string };

function isChannelAccountReady(
  channelManager: ChannelManagerLike,
  account: ChannelAccountLike,
  statusOverride?: ChannelAccountStatus,
): boolean {
  // ChannelManager.sendMessage only checks activeChannels; an inbound handler error can set
  // account.status = 'error' without tearing down the live channel, so an active channel must
  // still deliver immediately just like before this change.
  if (typeof channelManager.getActiveChannel === 'function') {
    return Boolean(channelManager.getActiveChannel(account.id));
  }
  const status = statusOverride ?? account.status;
  return status === 'connected';
}

function findTargetAccount(
  channelManager: ChannelManagerLike,
  accountRef: string,
): ChannelAccountLike | undefined {
  return channelManager
    .getAllAccounts()
    .find((account) => account.type === accountRef || account.name === accountRef);
}

function hasPendingChannelRetry(error?: string): boolean {
  if (!error) return false;
  return isChannelConnectFailureRetryable(error) || RETRY_IN_PROGRESS_PATTERN.test(error);
}

function parseReconnectBackoffAttempt(error?: string): number | undefined {
  if (!error) return undefined;
  const match = RECONNECT_BACKOFF_ATTEMPT_PATTERN.exec(error);
  if (!match) return undefined;
  const attempt = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(attempt) && attempt >= 1 ? attempt : undefined;
}

function scheduledBackoffDelayMs(attempt: number): number {
  const envRaw = process.env[CHANNEL_CONNECT_RETRY_INITIAL_MS_ENV];
  const envParsed = envRaw ? Number.parseInt(envRaw, 10) : Number.NaN;
  const initialDelayMs = Number.isFinite(envParsed) && envParsed > 0
    ? envParsed
    : CHANNEL_CONNECT_RETRY.INITIAL_DELAY_MS;
  return Math.min(initialDelayMs * 2 ** (attempt - 1), CHANNEL_CONNECT_RETRY.MAX_DELAY_MS);
}

function backoffExceedsWait(error: string | undefined, waitMs: number): boolean {
  const attempt = parseReconnectBackoffAttempt(error);
  return attempt !== undefined && scheduledBackoffDelayMs(attempt) >= waitMs;
}

/**
 * Bound channel readiness wait against the real wall-clock next tick computed the same way as
 * CronService.registerJob (`intervalToCron` + `Cron`), so a recurring local job never holds
 * `inFlightJobIds` across its next scheduled tick.
 */
function computeChannelReadyWaitMs(definition: CronJobDefinition): number {
  const maxWait = CRON_GUARDRAILS.CHANNEL_READY_WAIT_MS;
  const now = Date.now();
  let nextTickAt: number | undefined;

  if (definition.schedule.type === 'every') {
    try {
      const cronExpr = intervalToCron(definition.schedule.interval, definition.schedule.unit, definition.id);
      const next = new Cron(cronExpr, {
        ...(definition.schedule.startAt != null ? { startAt: new Date(definition.schedule.startAt) } : {}),
        ...(definition.schedule.endAt != null ? { stopAt: new Date(definition.schedule.endAt) } : {}),
      }).nextRun(new Date(now));
      if (next) nextTickAt = next.getTime();
    } catch {
      // Invalid schedule falls back to the default bounded wait.
    }
  } else if (definition.schedule.type === 'cron') {
    try {
      const next = new Cron(definition.schedule.expression, {
        timezone: definition.schedule.timezone,
      }).nextRun(new Date(now));
      if (next) nextTickAt = next.getTime();
    } catch {
      // Invalid expression falls back to the default bounded wait.
    }
  }

  if (nextTickAt === undefined) return maxWait;
  const remainingBeforeNextTick = Math.max(0, nextTickAt - now - NEXT_TICK_HEADROOM_MS);
  return Math.min(maxWait, remainingBeforeNextTick);
}

function markTimedOutDisconnected(channelManager: ChannelManagerLike, accountId: string): void {
  let set = timedOutDisconnectedByManager.get(channelManager);
  if (!set) {
    set = new Set<string>();
    timedOutDisconnectedByManager.set(channelManager, set);
  }
  set.add(accountId);
}

function clearTimedOutDisconnected(channelManager: ChannelManagerLike, accountId: string): void {
  timedOutDisconnectedByManager.get(channelManager)?.delete(accountId);
}

function isTimedOutDisconnected(channelManager: ChannelManagerLike, accountId: string): boolean {
  return timedOutDisconnectedByManager.get(channelManager)?.has(accountId) === true;
}

async function hasEnabledAccountOnDisk(accountRef: string): Promise<boolean> {
  try {
    const { getSecureStorage } = await import('../services/core/secureStorage');
    const raw = getSecureStorage().get(CHANNEL_ACCOUNTS_STORAGE_KEY as never);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return false;
    return parsed.some((candidate) => {
      if (!candidate || typeof candidate !== 'object') return false;
      const account = candidate as Partial<ChannelAccount>;
      return (account.type === accountRef || account.name === accountRef) && account.enabled !== false;
    });
  } catch (error) {
    logger.warn('Failed to inspect persisted channel accounts', {
      accountRef,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function waitForChannelAccountReady(
  channelManager: ChannelManagerLike,
  accountRef: string,
  initialAccount: ChannelAccountLike | undefined,
  waitMs: number,
): Promise<ChannelReadyResult> {
  return new Promise((resolve) => {
    let settled = false;
    let seenInMemory = Boolean(initialAccount);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const unsubscribe = (event: string, listener: (...args: unknown[]) => void): void => {
      if (typeof channelManager.off === 'function') {
        channelManager.off(event, listener);
      } else if (typeof channelManager.removeListener === 'function') {
        channelManager.removeListener(event, listener);
      }
    };

    const finish = (outcome: ChannelReadyResult): void => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsubscribe('account_status_change', onStatusChange);
      unsubscribe('accounts_changed', onAccountsChanged);
      resolve(outcome);
    };

    const evaluate = (
      statusEvent?: { accountId: string; status: ChannelAccountStatus; error?: string },
    ): ChannelReadyResult | null => {
      const account = findTargetAccount(channelManager, accountRef);
      if (!account) {
        return seenInMemory
          ? { ok: false, reason: `channel account "${accountRef}" is not configured` }
          : null;
      }
      seenInMemory = true;
      if (account.enabled === false) {
        return { ok: false, reason: `channel account "${accountRef}" is disabled` };
      }
      const matchedEvent = statusEvent?.accountId === account.id ? statusEvent : undefined;
      const effectiveStatus = matchedEvent?.status ?? account.status;
      const effectiveError = matchedEvent?.error ?? account.errorMessage;
      if (effectiveStatus && effectiveStatus !== 'disconnected') {
        clearTimedOutDisconnected(channelManager, account.id);
      }
      if (isChannelAccountReady(channelManager, account, effectiveStatus)) {
        return { ok: true, account };
      }
      if (effectiveStatus === 'error' && !hasPendingChannelRetry(effectiveError)) {
        return {
          ok: false,
          reason: `channel account "${accountRef}" failed to connect: ${effectiveError || 'error'}`,
        };
      }
      if (backoffExceedsWait(effectiveError, waitMs)) {
        return {
          ok: false,
          reason: `channel account "${accountRef}" is waiting in reconnect backoff: ${effectiveError}`,
        };
      }
      return null;
    };

    const onStatusChange = (...args: unknown[]): void => {
      const [accountId, status, error] = args as [string, ChannelAccountStatus, string | undefined];
      const resolution = evaluate({ accountId, status, error });
      if (resolution) {
        if (resolution.ok) {
          logger.info('Channel ready for cron result push', { accountRef, accountId: resolution.account.id });
        }
        finish(resolution);
      }
    };

    const onAccountsChanged = (): void => {
      const resolution = evaluate();
      if (resolution) {
        if (resolution.ok) {
          logger.info('Channel ready for cron result push', { accountRef, accountId: resolution.account.id });
        }
        finish(resolution);
      }
    };

    channelManager.on?.('account_status_change', onStatusChange);
    channelManager.on?.('accounts_changed', onAccountsChanged);

    const immediate = evaluate();
    if (immediate) {
      finish(immediate);
      return;
    }

    if (waitMs <= 0) {
      const latest = findTargetAccount(channelManager, accountRef);
      finish({
        ok: false,
        reason: `channel account "${accountRef}" is not connected (status: ${latest?.status ?? 'not_loaded'})`,
      });
      return;
    }

    logger.info('Waiting for channel to become ready before pushing cron result', {
      accountRef,
      initialStatus: initialAccount?.status ?? 'not_loaded',
      waitMs,
    });

    timer = setTimeout(() => {
      const finalCheck = evaluate();
      if (finalCheck) {
        finish(finalCheck);
        return;
      }
      const latest = findTargetAccount(channelManager, accountRef);
      if (!latest) {
        finish({
          ok: false,
          reason: `channel account "${accountRef}" did not load within ${waitMs}ms`,
        });
        return;
      }
      if (latest.status === 'disconnected') {
        markTimedOutDisconnected(channelManager, latest.id);
      }
      finish({
        ok: false,
        reason: `channel account "${accountRef}" did not connect within ${waitMs}ms (status: ${latest.status ?? 'unknown'})`,
      });
    }, waitMs);
    timer.unref?.();
  });
}

async function resolveReadyChannelAccount(
  channelManager: ChannelManagerLike,
  accountRef: string,
  waitMs: number,
): Promise<ChannelReadyResult> {
  const initialAccount = findTargetAccount(channelManager, accountRef);
  const canListen = typeof channelManager.on === 'function';
  if (!canListen) {
    if (!initialAccount) return { ok: false, reason: `channel account "${accountRef}" is not configured` };
    return { ok: true, account: initialAccount };
  }

  if (!initialAccount) {
    if (!(await hasEnabledAccountOnDisk(accountRef))) {
      return { ok: false, reason: `channel account "${accountRef}" is not configured` };
    }
    return waitForChannelAccountReady(channelManager, accountRef, undefined, waitMs);
  }

  // Non-stateful test doubles that stub `.on` without populating `status` bypass lifecycle waiting.
  if (initialAccount.status === undefined) {
    return { ok: true, account: initialAccount };
  }
  if (initialAccount.status !== 'disconnected') {
    clearTimedOutDisconnected(channelManager, initialAccount.id);
  }
  if (isChannelAccountReady(channelManager, initialAccount)) {
    return { ok: true, account: initialAccount };
  }
  if (initialAccount.enabled === false) {
    return { ok: false, reason: `channel account "${accountRef}" is disabled` };
  }
  if (initialAccount.status === 'disconnected' && isTimedOutDisconnected(channelManager, initialAccount.id)) {
    return { ok: false, reason: `channel account "${accountRef}" is disconnected` };
  }
  if (initialAccount.status === 'error' && !hasPendingChannelRetry(initialAccount.errorMessage)) {
    return {
      ok: false,
      reason: `channel account "${accountRef}" failed to connect: ${initialAccount.errorMessage || 'error'}`,
    };
  }
  if (backoffExceedsWait(initialAccount.errorMessage, waitMs)) {
    return {
      ok: false,
      reason: `channel account "${accountRef}" is waiting in reconnect backoff: ${initialAccount.errorMessage}`,
    };
  }
  return waitForChannelAccountReady(channelManager, accountRef, initialAccount, waitMs);
}

function extractPushText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object' && 'stdout' in result) {
    const stdout = (result as { stdout?: unknown }).stdout;
    if (typeof stdout === 'string') return stdout;
  }
  return String(result);
}

function foldWhitespace(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

function reportDigest(body: string): string {
  return createHash('sha256').update(foldWhitespace(body)).digest('hex');
}

async function pushCronResult(
  definition: CronJobDefinition,
  result: unknown,
  executionId: string | undefined,
  targetChannel: string | undefined,
  incomplete: boolean,
  call: JevSystemOneCall | undefined,
  executionSessionId: string | undefined,
  beforeSend?: () => CronResultDeliveryOutcome | undefined,
): Promise<CronResultDeliveryOutcome & { longBody?: string }> {
  if (!targetChannel) return { delivered: false, note: 'no_delivery_channel' };
  if (!result) return { delivered: false, note: 'empty-result' };

  const { action } = definition;
  const personalSkillPush = action.type === 'agent' && Boolean(normalizePersonalSkillIds(action.allowedPersonalSkillIds)?.length);
  const raw = extractPushText(result);
  const digest = sanitizePushBody(raw, personalSkillPush);
  const body = digest ?? (action.type === 'agent' && resolveCronReplyLanguage(action.prompt) === 'zh'
    ? '任务已结束。请打开 Agent Neo 查看事项摘要。'
    : 'The task has finished. Open Agent Neo to view the item summary.');
  if (!body) return { delivered: false, note: 'empty-body' };
  const { value: dedupBody, truncated } = truncateUtf8Snapshot(body);
  if (action.type === 'agent') {
    const last = action.context?.[CRON_RESULT_PUSH.LAST_PUSHED_CONTEXT_KEY];
    const target = action.context?.[CRON_RESULT_PUSH.LAST_PUSHED_TARGET_CONTEXT_KEY];
    const lastDigest = action.context?.[CRON_RESULT_PUSH.LAST_PUSHED_DIGEST_CONTEXT_KEY];
    const jobId = definition.id;
    if (incomplete || isIncompleteCronResult(result) || parseCronRunDigest(raw).notDone) {
      logger.warn('Cron comparison bypassed', { jobId, reason: 'not_done' });
    } else if (/<cron_alert\s*>/i.test(raw)) {
      logger.warn('Cron comparison bypassed', { jobId, reason: 'alert' });
    } else if (typeof last !== 'string' || !last.trim() || target !== targetChannel) {
      logger.warn('Cron comparison bypassed', { jobId, reason: target && target !== targetChannel ? 'target-changed' : 'no-baseline' });
    } else {
      const longReport = truncated || lastDigest !== undefined;
      const previous = lastDigest === undefined ? last : action.context?.[CRON_RESULT_PUSH.LONG_REPORT_CONTEXT_KEY];
      if (lastDigest === undefined ? foldWhitespace(body) === foldWhitespace(last) : lastDigest === reportDigest(body)) {
        logger.info('Cron duplicate push skipped', { jobId });
        return { delivered: false, note: 'duplicate' };
      }
      if (typeof previous !== 'string' || !previous) {
        logger.warn('Cron comparison bypassed', { jobId, reason: 'missing-long-report' });
      } else if (!isCronObserveMode(definition) && await isCronPushUnchanged(jobId, action.prompt, previous, body, call, longReport)) {
        logger.info('Cron unchanged push skipped', { jobId });
        return { delivered: false, note: 'unchanged' };
      }
    }
  }

  // 观察档拦截（宿主执行路径，不靠提示词）：本会推送的正文只记一条 would_act，
  // 通道管理器一下都不碰——账号解析/发送都在这之后。
  if (isCronObserveMode(definition)) {
    recordObservedChannelReply(definition, executionId, targetChannel, body);
    return { delivered: false, observed: true, note: 'observe-mode' };
  }

  const { account: accountRef, chatId } = parseTarget(targetChannel);
  try {
    const { getChannelManager } = await import('../channels/channelManager');
    const channelManager = getChannelManager() as unknown as ChannelManagerLike;
    if (!chatId) {
      const existing = findTargetAccount(channelManager, accountRef);
      if (!existing && (typeof channelManager.on !== 'function' || !(await hasEnabledAccountOnDisk(accountRef)))) {
        return fail(`channel account "${accountRef}" is not configured`);
      }
      // 🚫 不许猜一个会话 id 顶上：猜错就是把任务结果发给了错误的人。
      return fail(`push target "${targetChannel}" has no conversation id (expected "<channel>:<chatId>")`);
    }

    const ready = await resolveReadyChannelAccount(
      channelManager,
      accountRef,
      computeChannelReadyWaitMs(definition),
    );
    if (!ready.ok) return fail(ready.reason);
    const targetAccount = ready.account;

    // 出站掩码（N-OUTBOUND-SENSITIVE-GUARD）：真发出去的正文过 shape-only 掩码；
    // 去重键 dedupBody 与 execution.result 仍持原文——原文只留本地，出口只见掩码。
    const resultSessionId = result && typeof result === 'object'
      && typeof (result as { sessionId?: unknown }).sessionId === 'string'
      ? (result as { sessionId: string }).sessionId
      : undefined;
    const sessionId = resultSessionId || executionSessionId;
    const outboundText = guardOutboundText(body, sessionId ? { sessionId } : undefined).text;
    const blocked = beforeSend?.();
    if (blocked) return blocked;
    const sent = await channelManager.sendMessage(targetAccount.id, chatId, outboundText);
    // 🔴 返回值必须看：原实现忽略它，发送被平台拒绝（无效 receive_id / 不在出站白名单）时
    // 表现为「任务成功、结果没到」，而无人值守场景没有人会发现。
    if (!sent.success) return fail(`channel did not confirm delivery: ${sent.error ?? 'unknown error'}`);

    logger.info('Job result pushed to channel', { jobId: definition.id, executionId });
    return {
      delivered: true, pushedBody: dedupBody, note: 'pushed',
      ...(truncated ? { longBody: body } : {}),
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  function fail(reason: string): CronResultDeliveryOutcome {
    console.error(`[CronService] Failed to push job result to ${targetChannel}: ${reason}`);
    return { delivered: false, reason };
  }
}

/**
 * 推结果 + 失败留痕 + 去重写回（FB-239）。
 * 推送失败原来只有一行 console.warn，无人值守场景等于没有信号；这里把原因写进
 * 该次执行记录的 error 字段（执行历史已经在展示它），不新造告警面。
 * 🚫 不改 status：任务本身确实跑成功了，改成 failed 会谎报执行结果。
 * 返回投递 outcome 供调用方/测试核对；生产调用方（CronService）只看副作用。
 */
export async function deliverCronResultToChannel(
  definition: CronJobDefinition,
  result: unknown,
  executions: Map<string, CronJobExecution[]>,
  executionId: string | undefined,
  persistence: CronResultDeliveryPersistence,
  gate?: CronResultDeliverySkip,
  call?: JevSystemOneCall,
): Promise<CronResultDeliveryOutcome> {
  // Capture the destination before asynchronous comparison and channel readiness.
  const targetChannel = resolveTargetChannel(definition);
  const execution = executionId
    ? executions.get(definition.id)?.find((candidate) => candidate.id === executionId)
      ?? loadCronExecutionById(executionId)
    : undefined;
  const readAttemptNote = (): 'pushed' | 'delivery-unconfirmed' | undefined => {
    if (!executionId) return undefined;
    const persisted = loadCronExecutionById(executionId);
    const note = persisted?.jobId === definition.id ? persisted.pushNote : execution?.pushNote;
    return note === 'pushed' || note === 'delivery-unconfirmed' ? note : undefined;
  };
  const readPreviousAttempt = (): CronResultDeliveryOutcome | undefined => {
    const note = targetChannel ? readAttemptNote() : undefined;
    return note ? { delivered: false, note } : undefined;
  };
  const previous = readPreviousAttempt();
  if (previous) return previous;
  // A send already on record stays there when the destination has since been removed.
  if (!targetChannel && readAttemptNote()) return { delivered: false };

  let attempted = false;
  const beforeSend = executionId ? () => {
    if (execution?.jobId !== definition.id || !reserveCronResultPush(execution)) {
      return readPreviousAttempt() ?? { delivered: false, reason: 'could not record the result push attempt' };
    }
    execution.pushNote = 'delivery-unconfirmed';
    attempted = true;
    return undefined;
  } : undefined;
  const { longBody, ...outcome }: CronResultDeliveryOutcome & { longBody?: string } = gate && 'skip' in gate
    ? { delivered: false, ...(targetChannel ? { note: gate.skip } : {}) }
    : await pushCronResult(definition, result, executionId, targetChannel, gate?.incomplete ?? false, call, execution?.sessionId, beforeSend);

  if (!attempted) {
    // A concurrent attempt may have claimed the run while this call awaited readiness.
    const concurrent = readPreviousAttempt();
    if (concurrent) return concurrent;
  } else if (!outcome.delivered) {
    // The channel's failure result can also represent an exception after acceptance.
    outcome.note = 'delivery-unconfirmed';
  }
  if ((outcome.reason || outcome.note) && execution?.jobId === definition.id) {
    if (outcome.delivered && execution.error) {
      execution.error = execution.error.split('\n').filter((line) => !line.startsWith(CRON_RESULT_PUSH_FAILURE_PREFIX)).join('\n') || undefined;
    }
    if (outcome.note) execution.pushNote = outcome.note;
    if (outcome.reason) {
      const note = CRON_RESULT_PUSH_FAILURE_PREFIX + outcome.reason;
      execution.error = execution.error ? `${execution.error}\n${note}` : note;
    }
    upsertCronExecutionInMemory(executions, execution);
    await saveCronExecution(execution);
  }
  if (outcome.delivered) {
    await rememberPushedBody(definition, targetChannel, outcome.pushedBody, longBody, persistence);
  }
  return outcome;
}

/** lastPushed 只在真推成功后写回：推失败不写——下一轮正文不变也还会再试。写库失败不拖垮本次执行。 */
async function rememberPushedBody(
  definition: CronJobDefinition,
  targetChannel: string | undefined,
  pushedBody: string | undefined,
  longBody: string | undefined,
  persistence: CronResultDeliveryPersistence,
): Promise<void> {
  if (pushedBody === undefined) return;
  const latest = persistence.getLatestDefinition(definition.id) ?? definition;
  if (latest.action.type !== 'agent') return;
  try {
    const context: Record<string, unknown> = { ...latest.action.context, [CRON_RESULT_PUSH.LAST_PUSHED_CONTEXT_KEY]: pushedBody };
    context[CRON_RESULT_PUSH.LAST_PUSHED_TARGET_CONTEXT_KEY] = targetChannel;
    delete context[CRON_RESULT_PUSH.LONG_REPORT_CONTEXT_KEY];
    if (longBody) {
      context[CRON_RESULT_PUSH.LAST_PUSHED_DIGEST_CONTEXT_KEY] = reportDigest(longBody);
      const guarded = guardLongReport(longBody);
      if (guarded) context[CRON_RESULT_PUSH.LONG_REPORT_CONTEXT_KEY] = guarded;
    } else {
      delete context[CRON_RESULT_PUSH.LAST_PUSHED_DIGEST_CONTEXT_KEY];
    }
    await persistence.persistAction(definition.id, { ...latest.action, context });
  } catch (error) {
    console.warn(`[CronService] Failed to persist last pushed body (job=${definition.id})`, error);
  }
}
