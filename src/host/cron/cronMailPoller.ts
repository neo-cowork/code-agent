// ============================================================================
// CronMailPoller — 'event' 调度的 mail 连接器轮询源（N-TRIGGER-CONNECTOR-MAIL）
// ----------------------------------------------------------------------------
// 从 cronEventTrigger 拆出：按 pollIntervalSec 轮询本地 Mail 账号（macOS Mail，
// 经 connector registry 的 mail 连接器）的未读邮件，把新邮件喂回 CronEventTrigger
// 的同一条 合批/限频/去重/单 run 上限 链路。仍然只进不出：不开端口、不挂 HTTP
// endpoint。语义要点：
//   起播种子 —— 每个绑定 (accountId, mailbox) 的首个「成功」轮询只登记现有未读、
//     不触发（存量未读不洪水；updateJob 改绑账号/邮箱后对新绑定重新播种）；
//   失败不吞 —— 轮询失败会告警，授权拒绝同时记录为任务的运行时状态；
//     不把任何邮件记为已见、不当「没有新邮件」，下一趟照常把期间到达的送进来；
//   幂等去重 —— key = mail 订阅 id + account|mailbox|id，共用 BoundedDedupeSet。
// ============================================================================

import { createHash } from 'crypto';
import { createLogger } from '../services/infra/logger';
import type { CronJobDefinition, EventConnectorMailScheduleConfig } from '../../shared/contract/cron';
import { CRON_EVENT_TRIGGER } from '../../shared/constants';
import { BoundedDedupeSet } from '../channels/inboundDedupe';
import { getConnectorRegistry } from '../connectors/registry';
import { isAppleEventsDenied } from '../connectors/native/appleScriptFailure';
import {
  sqliteCronMailWatermarkStore,
  type CronMailWatermarkStore,
} from './cronMailWatermarkStore';
import { pollMailboxJob, type CronMailboxPollDeps, type CronMailboxReader, type MailForwardFields } from './cronMailboxSource';
import { pollMailboxDigestJob, type CronMailboxDigestPollDeps } from './cronMailboxDigestSource';
import { sqliteCronMailboxDigestStore } from './cronMailboxDigestStore';
import { mailboxDigestBindingKey, normalizeMailboxDigestSubscription } from '../../shared/mailboxDigest';

const logger = createLogger('CronMailPoller');

/** mail 源单次轮询拿到的邮件摘要（mail connector list_messages 的 data 项形状）。 */
interface CronMailPollMessage {
  id: number;
  subject: string;
  sender: string;
  receivedAtMs: number | null;
  read: boolean;
}

/** mail 轮询失败的可区分原因（降级必须留可区分的痕：缺件 ≠ 未就绪 ≠ 读取失败）。 */
type CronMailPollFailureCause = 'connector-missing' | 'connector-not-ready' | 'read-error' | 'not-authorized';

/** mail 轮询错误：cause 携带可区分失败原因（本模块与测试经公开入口观测日志分类）。 */
class CronMailPollError extends Error {
  constructor(
    readonly cause: CronMailPollFailureCause,
    message: string,
  ) {
    super(message);
    this.name = 'CronMailPollError';
  }
}

/** mail 源读取 seam：生产缺省走 connector registry，测试注入假实现（无真实 Mail）。 */
export interface CronMailReader {
  /** 列出 mailbox 内最新邮件摘要（含已读/未读标记）；失败抛 CronMailPollError。 */
  listMessages(account: string, mailbox: string, limit: number): Promise<readonly CronMailPollMessage[]>;
  /** 读取单封邮件正文（截断由调用方负责）；失败抛错，调用方降级为无正文。 */
  readMessage(account: string, mailbox: string, messageId: number): Promise<string>;
}

/** mail 事件附加字段：account/mailbox/数值 id 供补取正文，主题与发件人同样不可信。 */
export interface MailEventFields {
  account: string;
  mailbox: string;
  /** mail connector 的数值 id（read_message 用）；messageId 是 account|mailbox|id 组合键。 */
  messageId: number;
  subject: string;
  /** 进批后经 read_message 补取的正文（已截断）；取失败留空（降级为主题+发件人）。 */
  body?: string;
  /** read_message 失败：正文「取不到」（不是空正文），预筛据此跳过、整封放行。 */
  bodyUnavailable?: true;
  /** connector 'mailbox'（邮件转交专家）：路由结果，跑之前补上本封邮件的文件夹与附件。 */
  forward?: MailForwardFields;
}

/** mail 轮询喂回合批链路的事件形状（CronEventTrigger 补齐通道侧字段后入队）。 */
export interface MailEventRecord {
  /** account|mailbox|id 组合键（去重与 eventIds 溯源共用）。 */
  messageId: string;
  senderName: string;
  /** 主题（正文进批后才按需补取）。 */
  text: string;
  timestamp: number;
  mail: MailEventFields;
}

/** 错误转可读文本（cronEventTrigger 的 mail 批正文补取降级日志共用）。 */
export function mailErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 生产缺省 mail 读取器：registry 的 mail 连接器（AppleScript，仅 macOS）。
 * 未注册（设置里没启用）= connector-missing；已注册但探测未通过 = connector-not-ready
 * （重启后 readiness 回 unchecked，这里自动补探测，不逼用户每次手动点授权）；
 * list_messages 抛错 = read-error；两处的 Apple Events 授权拒绝单独分类。
 */
export function createDefaultMailReader(): CronMailReader {
  const mailConnector = () => {
    const connector = getConnectorRegistry().get('mail');
    if (!connector) {
      throw new CronMailPollError(
        'connector-missing',
        'Mail connector is not registered (enable the Mail connector in settings first).',
      );
    }
    return connector;
  };
  return {
    async listMessages(account, mailbox, limit) {
      const connector = mailConnector();
      const readiness = connector.getCachedStatus?.().readiness;
      if (readiness !== 'ready') {
        try {
          await connector.execute('probe_access', {});
        } catch (error) {
          const denied = isAppleEventsDenied(error) || connector.getCachedStatus?.().errorCode === 'not_authorized';
          throw new CronMailPollError(
            denied ? 'not-authorized' : 'connector-not-ready',
            `Mail connector is not ready (${readiness ?? 'unknown'}): ${mailErrorMessage(error)}`,
          );
        }
      }
      try {
        const result = await connector.execute('list_messages', { account, mailbox, limit });
        return Array.isArray(result.data) ? (result.data as CronMailPollMessage[]) : [];
      } catch (error) {
        const cause = isAppleEventsDenied(error) ? 'not-authorized' : 'read-error';
        throw new CronMailPollError(cause, `Mail list_messages failed: ${mailErrorMessage(error)}`);
      }
    },
    async readMessage(account, mailbox, messageId) {
      const connector = mailConnector();
      const result = await connector.execute('read_message', { account, mailbox, message_id: messageId });
      const data = result.data as { content?: unknown } | null;
      return typeof data?.content === 'string' ? data.content : '';
    },
  };
}

/** mail 源订阅 id：sha256(jobId|account|mailbox|eventName|mail)，与通道订阅天然不撞。 */
function mailSubscriptionId(jobId: string, schedule: EventConnectorMailScheduleConfig): string {
  const mailbox = schedule.mailbox ?? CRON_EVENT_TRIGGER.DEFAULT_MAILBOX;
  return createHash('sha256')
    .update(`${jobId}|${schedule.accountId}|${mailbox}|${schedule.eventName}|mail`)
    .digest('hex');
}

/** mail 去重/溯源键：account|mailbox|id（id 是 per-mailbox 数值，必须带上定位两元组）。 */
function mailEventKey(account: string, mailbox: string, messageId: number): string {
  return `${account}|${mailbox}|${messageId}`;
}

/** 取定义里的 mail 源调度；不是 connector:mail|mailbox + message 的事件源返回 undefined。 */
function mailScheduleOf(definition: CronJobDefinition): EventConnectorMailScheduleConfig | undefined {
  const schedule = definition.schedule;
  if (schedule?.type !== 'event' || schedule.source !== 'connector') return undefined;
  if ((schedule.connector !== 'mail' && schedule.connector !== 'mailbox') || schedule.eventName !== 'message') return undefined;
  return schedule;
}

/** mail 轮询间隔（毫秒）：缺省 DEFAULT_POLL_INTERVAL_SEC，下限 MIN_POLL_INTERVAL_SEC 不放低。 */
function scheduleMailPollIntervalMs(schedule: EventConnectorMailScheduleConfig): number {
  const seconds = Math.max(
    schedule.pollIntervalSec ?? CRON_EVENT_TRIGGER.DEFAULT_POLL_INTERVAL_SEC,
    CRON_EVENT_TRIGGER.MIN_POLL_INTERVAL_SEC,
  );
  return seconds * 1000;
}

interface DigestPollState {
  bindingKey: string;
  nextPollAt: number;
}

function digestSubscriptionOf(definition: CronJobDefinition) {
  if (definition.runsOn !== 'local' || definition.action.type !== 'agent') return undefined;
  return normalizeMailboxDigestSubscription(definition.action.mailboxDigest);
}

/** mail 源轮询状态（per job；失败轮询不推进种子，也不把任何邮件记为已见）。 */
interface MailPollState {
  subscriptionId: string;
  issue?: CronJobDefinition['mailSourceIssue'];
  /** 下次轮询时刻（ms epoch）；到点由轮询 tick 驱动。 */
  nextPollAt: number;
  /**
   * 已完成起播种子的绑定二元组（`account|mailbox`）；undefined = 尚未播种。种子按
   * 绑定键控：updateJob 改绑账号/邮箱后二元组变了 → 对新绑定重新播种（只记水位、
   * 不触发），否则新邮箱的存量未读会被当新邮件触发一次 run 耗预算。
   */
  seededFor?: string;
  /** 已成功观察过的 unread mail keys，按观察顺序保留最近上限条。 */
  seenKeys: string[];
}

export interface CronMailPollerOptions {
  host: { getJobDefinitions(): CronJobDefinition[] };
  /** 与通道事件共用的有界去重集（mail key 已含独立订阅 id，不与通道 key 相撞）。 */
  dedupe: BoundedDedupeSet;
  /** 新邮件入队回调：进 CronEventTrigger 的合批/限频链路（与通道事件同一条路）。 */
  enqueue: (definition: CronJobDefinition, record: MailEventRecord) => void;
  mailReader: CronMailReader;
  /** connector 'mailbox' 任务的直连邮箱读取 seam（cronMailboxSource）。 */
  mailboxReader: CronMailboxReader;
  /** 进了任务但没放行的邮件（发件人不在名单里）记一条 dropped 决策。 */
  recordDropped: CronMailboxPollDeps['recordDropped'];
  now: () => number;
  setTimer: (callback: () => void, delayMs: number) => { clear(): void };
  watermarkStore?: CronMailWatermarkStore;
}

/**
 * mail 轮询器：固定粒度 tick 扫描到期任务（任务增删改不需要通知——下一个 tick
 * 重读任务表自然生效）。tick 单链：上一趟扫描结束才挂下一个，轮询卡死不堆并发。
 */
export class CronMailPoller {
  private readonly host: CronMailPollerOptions['host'];
  private readonly dedupe: BoundedDedupeSet;
  private readonly enqueue: CronMailPollerOptions['enqueue'];
  private readonly mailReader: CronMailReader;
  private readonly now: () => number;
  private readonly setTimer: CronMailPollerOptions['setTimer'];
  private readonly watermarkStore: CronMailWatermarkStore;
  private readonly mailboxDeps: CronMailboxPollDeps;
  private readonly digestDeps: CronMailboxDigestPollDeps;
  private readonly states = new Map<string, MailPollState>();
  private readonly digestStates = new Map<string, DigestPollState>();
  private pollTimer?: { clear(): void };
  /** 终态：dispose 后在飞轮询的 finally 不得再排新 tick（实例不重启，cronService 弃后重建）。 */
  private disposed = false;

  constructor(options: CronMailPollerOptions) {
    this.host = options.host;
    this.dedupe = options.dedupe;
    this.enqueue = options.enqueue;
    this.mailReader = options.mailReader;
    this.now = options.now;
    this.setTimer = options.setTimer;
    this.watermarkStore = options.watermarkStore ?? sqliteCronMailWatermarkStore;
    this.mailboxDeps = {
      reader: options.mailboxReader,
      dedupe: this.dedupe,
      watermarkStore: this.watermarkStore,
      now: this.now,
      enqueue: this.enqueue,
      recordDropped: options.recordDropped,
    };
    this.digestDeps = {
      reader: options.mailboxReader,
      store: sqliteCronMailboxDigestStore,
      now: this.now,
    };
  }

  start(): void {
    this.scheduleTick();
  }

  getMailSourceIssue(jobId: string): CronJobDefinition['mailSourceIssue'] {
    return this.states.get(jobId)?.issue;
  }

  syncJob(jobId: string, definition?: CronJobDefinition): void {
    const digestState = this.digestStates.get(jobId);
    if (digestState) {
      const digestSub = definition?.enabled ? digestSubscriptionOf(definition) : undefined;
      if (!digestSub || mailboxDigestBindingKey(digestSub) !== digestState.bindingKey) {
        this.digestStates.delete(jobId);
      }
    }
    const state = this.states.get(jobId);
    if (!state) return;
    const schedule = definition && mailScheduleOf(definition);
    // 邮件转交专家关掉期间不留内存水位：再打开时从持久水位重来（打开那一刻收件箱里的邮件只播种）。
    if (!schedule || (schedule.connector === 'mailbox' && !definition?.enabled)) {
      this.states.delete(jobId);
      return;
    }
    const subscriptionId = mailSubscriptionId(jobId, schedule);
    if (state.subscriptionId !== subscriptionId) {
      // Keep the poll cadence, but detach any pending read for the old mailbox.
      this.states.set(jobId, { ...state, subscriptionId, issue: undefined });
    }
  }

  dispose(): void {
    // 先立终态标志再清 timer：dispose 只能清掉「当前挂着的」tick，挡不住已进入
    // list_messages（osascript 秒级）的在飞轮询——那趟 settle 后若再 scheduleTick，
    // 5s tick 链会复活，事件循环被钉住进程退不出。scheduleTick 与轮询路径都看它。
    this.disposed = true;
    this.pollTimer?.clear();
    this.pollTimer = undefined;
    this.states.clear();
    this.digestStates.clear();
  }

  private scheduleTick(): void {
    if (this.disposed || this.pollTimer !== undefined) return;
    this.pollTimer = this.setTimer(() => {
      this.pollTimer = undefined;
      void this.pollDueJobs();
    }, CRON_EVENT_TRIGGER.MAIL_POLL_TICK_MS);
  }

  private async pollDueJobs(): Promise<void> {
    try {
      const now = this.now();
      const definitions = this.host.getJobDefinitions();
      const byId = new Map(definitions.map((definition) => [definition.id, definition]));
      for (const jobId of this.states.keys()) this.syncJob(jobId, byId.get(jobId));
      for (const jobId of this.digestStates.keys()) this.syncJob(jobId, byId.get(jobId));
      const due = definitions.flatMap((definition) => {
        const schedule = mailScheduleOf(definition);
        if (!definition.enabled || !schedule || now < (this.states.get(definition.id)?.nextPollAt ?? 0)) return [];
        return [{ definition, state: this.stateFor(definition.id, mailSubscriptionId(definition.id, schedule)) }];
      });
      for (const { definition, state } of due) {
        // dispose 发生在某个任务轮询在飞时：同趟剩余任务不再发起新轮询。
        if (this.disposed) return;
        if (this.states.get(definition.id) === state) await this.pollJob(definition, state);
      }
      const dueDigests = definitions.flatMap((definition) => {
        if (!definition.enabled) return [];
        const subscription = digestSubscriptionOf(definition);
        if (!subscription) return [];
        const bindingKey = mailboxDigestBindingKey(subscription);
        const existing = this.digestStates.get(definition.id);
        if (existing?.bindingKey === bindingKey && now < existing.nextPollAt) return [];
        const state: DigestPollState = existing?.bindingKey === bindingKey
          ? existing
          : { bindingKey, nextPollAt: 0 };
        this.digestStates.set(definition.id, state);
        return [{ definition, subscription, state }];
      });
      for (const { definition, subscription, state } of dueDigests) {
        if (this.disposed) return;
        if (this.digestStates.get(definition.id) !== state) continue;
        state.nextPollAt = this.now() + CRON_EVENT_TRIGGER.DEFAULT_POLL_INTERVAL_SEC * 1000;
        try {
          await pollMailboxDigestJob(
            this.digestDeps,
            definition,
            subscription,
            () => !this.disposed && this.digestStates.get(definition.id) === state,
          );
        } catch (error) {
          // Storage can fail even while recording a poll error. Leave this job
          // due at its next interval and continue the tick without another write.
          const cause = error instanceof Error ? error.name : typeof error;
          logger.warn(`mailbox-digest background poll failed job=${definition.id} cause=${cause}`);
        }
      }
    } finally {
      // 无论本轮成败，链不断（失败任务的下一次轮询照常到点重试）；dispose 是例外。
      this.scheduleTick();
    }
  }

  /**
   * 轮询单个 mail 任务。失败按间隔重试：不标记任何邮件
   * 已见、不当「没有新邮件」，下一趟轮询照常把期间到达的邮件送进来。
   */
  private async pollJob(definition: CronJobDefinition, state: MailPollState): Promise<void> {
    const schedule = mailScheduleOf(definition);
    if (!schedule) return;
    const { subscriptionId } = state;
    const mailbox = schedule.mailbox ?? CRON_EVENT_TRIGGER.DEFAULT_MAILBOX;
    // 先排下一趟：成败都按节奏走（失败按原间隔重试，不空转也不把失败当空轮询）。
    state.nextPollAt = this.now() + scheduleMailPollIntervalMs(schedule);
    if (schedule.connector === 'mailbox') {
      // 直连邮箱（邮件转交专家）：UIDVALIDITY+UID 水位、不看已读标记，见 cronMailboxSource。
      await pollMailboxJob(this.mailboxDeps, definition, schedule, state, () => !this.disposed && this.states.get(definition.id) === state);
      return;
    }

    let messages: readonly CronMailPollMessage[];
    try {
      messages = await this.mailReader.listMessages(schedule.accountId, mailbox, CRON_EVENT_TRIGGER.MAIL_POLL_LIST_LIMIT);
    } catch (error) {
      const cause = error instanceof CronMailPollError
        ? error.cause
        : isAppleEventsDenied(error) ? 'not-authorized' : 'read-error';
      if (cause === 'not-authorized') state.issue = cause;
      console.error(`[CronMailPoller] Mail poll failed for job ${definition.id} (cause: ${cause}): ${mailErrorMessage(error)}`);
      return;
    }
    // Drop the result if the job was removed or rebound, or the poller was disposed.
    if (this.disposed || this.states.get(definition.id) !== state) return;
    state.issue = undefined;
    const unread = messages.filter((message) => message.read === false);
    // 起播种子：每个绑定 (accountId, mailbox) 的首个成功轮询只登记现有未读、不触发
    // （存量未读不洪水）。种子按绑定键控——updateJob 改绑账号/邮箱后二元组变了，
    // 对新绑定重新播种（只记水位、不触发）。失败轮询不推进种子——基线以最终成功
    // 的那一趟为准。
    const binding = `${schedule.accountId}|${mailbox}`;
    if (state.seededFor === undefined) {
      let loaded: ReturnType<CronMailWatermarkStore['load']>;
      try {
        loaded = this.watermarkStore.load(definition.id);
      } catch (error) {
        console.error(`[CronMailPoller] Mail watermark load failed for job ${definition.id}:`, mailErrorMessage(error));
        loaded = { status: 'unavailable' };
      }
      if (loaded.status === 'found' && loaded.watermark.binding === binding) {
        state.seededFor = binding;
        state.seenKeys = loaded.watermark.seenKeys.slice(-CRON_EVENT_TRIGGER.MAIL_WATERMARK_MAX_KEYS);
        for (const key of state.seenKeys) this.dedupe.markSeen(`${subscriptionId}:${key}`);
      } else {
        const cause = loaded.status === 'unavailable'
          ? 'store-unavailable'
          : loaded.status === 'found'
            ? 'binding-changed'
            : 'no-watermark';
        console.warn(`[CronMailPoller] Mail watermark fallback for job ${definition.id} (cause: ${cause})`);
        state.seededFor = binding;
        state.seenKeys = [];
        for (const message of unread) {
          this.dedupe.markSeen(`${subscriptionId}:${mailEventKey(schedule.accountId, mailbox, message.id)}`);
        }
        this.rememberUnread(state, schedule.accountId, mailbox, unread);
        this.saveWatermark(definition.id, binding, state);
        return;
      }
    } else if (state.seededFor !== binding) {
      console.warn(`[CronMailPoller] Mail watermark fallback for job ${definition.id} (cause: binding-changed)`);
      state.seededFor = binding;
      state.seenKeys = [];
      for (const message of unread) {
        this.dedupe.markSeen(`${subscriptionId}:${mailEventKey(schedule.accountId, mailbox, message.id)}`);
      }
      this.rememberUnread(state, schedule.accountId, mailbox, unread);
      this.saveWatermark(definition.id, binding, state);
      return;
    }
    for (const message of unread) {
      const eventKey = mailEventKey(schedule.accountId, mailbox, message.id);
      if (!this.dedupe.markSeen(`${subscriptionId}:${eventKey}`)) continue;
      this.enqueue(definition, {
        messageId: eventKey,
        senderName: message.sender,
        text: message.subject,
        timestamp: message.receivedAtMs ?? this.now(),
        mail: { account: schedule.accountId, mailbox, messageId: message.id, subject: message.subject },
      });
    }
    this.rememberUnread(state, schedule.accountId, mailbox, unread);
    this.saveWatermark(definition.id, binding, state);
  }

  private rememberUnread(
    state: MailPollState,
    account: string,
    mailbox: string,
    unread: readonly CronMailPollMessage[],
  ): void {
    const known = new Set(state.seenKeys);
    for (const message of unread) {
      const key = mailEventKey(account, mailbox, message.id);
      if (known.has(key)) continue;
      known.add(key);
      state.seenKeys.push(key);
    }
    if (state.seenKeys.length > CRON_EVENT_TRIGGER.MAIL_WATERMARK_MAX_KEYS) {
      state.seenKeys = state.seenKeys.slice(-CRON_EVENT_TRIGGER.MAIL_WATERMARK_MAX_KEYS);
    }
  }

  private saveWatermark(jobId: string, binding: string, state: MailPollState): void {
    try {
      this.watermarkStore.save(jobId, binding, state.seenKeys, this.now());
    } catch (error) {
      console.error(`[CronMailPoller] Mail watermark save failed for job ${jobId}:`, mailErrorMessage(error));
    }
  }

  private stateFor(jobId: string, subscriptionId: string): MailPollState {
    let state = this.states.get(jobId);
    if (!state) {
      state = { subscriptionId, nextPollAt: 0, seenKeys: [] };
      this.states.set(jobId, state);
    }
    return state;
  }
}
