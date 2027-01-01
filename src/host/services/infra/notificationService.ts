import { voiceWorkNotification } from '../../../shared/i18n/voiceWorkNotification';
import { spawn } from 'node:child_process';
import { NeedsInputNativeFallback } from './needsInputNativeFallback';
import type { ApprovalNotificationContext } from '../../../shared/i18n/approvalNotification';
import { roleWakeFallbackBody } from '../../../shared/i18n/roleWakeNotificationCopy';
import { parseScheduledJobName } from '../../../shared/i18n/cronNotificationTitle';
import { notificationSessionTitle } from '../../../shared/notificationSessionTitle';
// ============================================================================
// Notification Service
// 桌面通知服务 - 在 App 非焦点时发送任务完成通知
// ============================================================================

import { Notification, broadcastToRenderer } from '../../platform';
import { hasInteractiveUi } from '../../platform/windowBridge';
import { BACKGROUND_TASK_CANCELLED, BACKGROUND_TASK_DELETE_INCOMPLETE, NOTIFICATION_BUDGET } from '../../../shared/constants';
import { CRON_CONNECTOR_LOST } from '../../../shared/constants/cronErrors';
import { getCronConnectorLostNotificationText } from '../../../shared/i18n/cronConnectorLostNotification';
import type { DeletePrivacyFolder } from '../../../shared/contract/backgroundTask';
import { getDeleteIncompleteText } from '../../../shared/i18n/deleteIncomplete';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../shared/ipc';
import { cronLoginWallPauseNoticeCopy } from '../../../shared/i18n/cronLoginWallPauseNotice';
import { CRON_LOGIN_WALL_PAUSED_CODE } from '../../../shared/utils/cronLoginWallPause';
import type { CronFailurePresentationKind } from '../../../shared/utils/cronFailureClassification';
import type { ProjectSourceTrustFailureKind } from '../../../shared/contract/project';
import { createLogger } from './logger';
import type { Disposable } from '../serviceRegistry';
import { getServiceRegistry } from '../serviceRegistry';
import {
  evaluateNotificationPolicy,
  sanitizeNotificationText,
  type NotificationIntent,
} from './notificationPolicy';
import { getConfigService } from '../core/configService';
import { getDaemonQuitIntent } from '../daemon/quitIntent';
import { desktopPresence } from '../companion/desktopPresence';
import { getDurableResumeNotificationText } from '../../../shared/i18n/durableResumeNotification';
import { getMeetingReminderNotificationText } from '../../../shared/i18n/meetingReminderNotification';
import {
  getNotificationDigestText,
  type NotificationDigestLocale,
} from '../../../shared/i18n/notificationDigest';
import { readHeldFile, writeHeldFile } from './notificationHeldStore';
import { NotificationBudget, type NotificationBudgetDisposition, type NotificationBudgetItem } from './notificationBudget';
import { recordTaskNotice } from './taskNoticeMarks';

const logger = createLogger('NotificationService');

type Copy = { title: string; body: string };
type Bilingual = Record<NotificationDigestLocale, string>;

function localized(render: (locale: NotificationDigestLocale) => Copy) {
  const renderings = { zh: render('zh'), en: render('en') };
  return { renderings, ...renderings[readNotificationLocale()] };
}

function copyFor(item: BudgetedNotification, locale: NotificationDigestLocale): Copy {
  const pair = item.renderings;
  const valid = (copy?: Copy) => typeof copy?.title === 'string' && typeof copy.body === 'string';
  return pair && valid(pair.zh) && valid(pair.en) ? pair[locale] : item;
}

function notificationKey(item: BudgetedNotification): string {
  return JSON.stringify([item.sessionId, copyFor(item, 'zh').title]);
}

// The session and helper can both contain middle dots. Keep the suffix boundary explicit.
function fitNotificationTitle(title: string, limit: number, helperSuffix?: string): string {
  if (title.length <= limit) return title;
  if (typeof helperSuffix !== 'string' || !helperSuffix || !title.endsWith(helperSuffix)) return sanitizeNotificationText(title, limit);
  const suffix = sanitizeNotificationText(helperSuffix, Math.max(2, limit - 2));
  if (limit <= suffix.length + 1) return suffix;
  return sanitizeNotificationText(title.slice(0, -helperSuffix.length), limit - suffix.length) + suffix;
}

// Sanitize each digest row separately so whitespace folding keeps the list structure.
function notificationBody(body: string, type: RecordedNotification['type']): string {
  return type === 'digest'
    ? body.split('\n').map(row => sanitizeNotificationText(row, 320)).join('\n')
    : sanitizeNotificationText(body, 320);
}

type NativeNotificationPayload = { title: string; body: string; id: string; sessionId: string };

function sendNativeNotification(payload: NativeNotificationPayload, onDelivered?: () => void): void {
  const source = onDelivered ? 'Native notification' : 'Native needs-input notification';
  if (process.platform !== 'darwin') {
    logger.warn(`${source} unavailable`, { reason: 'notify-only-platform-unsupported' });
    return;
  }
  const executable = process.env.CODE_AGENT_SHELL_EXE;
  if (!executable) {
    logger.warn(`${source} unavailable`, { reason: 'notify-only-executable-missing' });
    return;
  }
  try {
    const child = spawn(executable, [
      '--notify-only', '--title', payload.title, '--body', payload.body,
      '--id', payload.id, '--session', payload.sessionId,
    ], { detached: true, stdio: 'ignore', shell: false });
    child.once('error', () => {
      logger.warn(`${source} failed`, { reason: 'notify-only-spawn-error' });
    });
    child.once('exit', (code, signal) => {
      if (code === 0) onDelivered?.();
      else logger.warn(`${source} failed`, { reason: 'notify-only-exit-failed', code, signal });
    });
    child.unref();
  } catch {
    logger.warn(`${source} failed`, { reason: 'notify-only-spawn-threw' });
  }
}

async function resolveNotificationSessionTitle(sessionId: string): Promise<string | undefined> {
  const { getDatabase } = await import('../core/databaseService');
  const { getAuthService } = await import('../auth/authService');
  // Read only the local session row; loading a conversation can restore cloud history.
  const userId = getAuthService().getCurrentUser()?.id ?? null;
  return notificationSessionTitle(getDatabase().getSession(sessionId, { userId })?.title ?? '', readNotificationLocale()) || undefined;
}

/**
 * needs-input 去重键容量：同一 dedupeKey 只投递一次，超限丢最旧（Set 保持插入序，
 * 首元素即最旧）。有界内存，防长跑进程无限膨胀。
 */
const NEEDS_INPUT_DEDUPE_KEY_LIMIT = 200;

/** 通知文案语言跟随用户设置（ui.language）；读取失败按中文兜底，通知本身不许把恢复路径炸掉。 */
function readNotificationLocale(): NotificationDigestLocale {
  try {
    return getConfigService().getSettings().ui.language === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export interface TaskNotificationData {
  subTaskName?: string;
  sessionId: string;
  sessionTitle: string;
  /** Source cron job for explicit login-wall consent from the notification. */
  jobId?: string;
  summary?: string | Bilingual;
  localizedSessionTitle?: Bilingual;
  localizedSummary?: Bilingual;
  duration?: number;
  toolsUsed: string[];
  /** false 表示任务失败——通知标题用「任务失败」而非「任务完成」。缺省视为成功。 */
  succeeded?: boolean;
  /** Failure of a manual chat moved into the background, distinct from automation failures. */
  backgroundChatFailure?: boolean;
  incomplete?: boolean;
  code?: string;
  deletePrivacyFolder?: DeletePrivacyFolder;
  siteOrigin?: string;
  failureKind?: CronFailurePresentationKind;
  resetAt?: string;
  trustKind?: ProjectSourceTrustFailureKind;
  folderName?: string;
}

interface TaskResumingNotificationData {
  sessionId: string;
  sessionTitle: string;
  autoResumeCount: number;
}

/** 只在本文件内当 notifyVoiceWorkSettled 的参数类型用；导出无人引用会顶爆 knip 零余量棘轮。 */
interface VoiceWorkSettledNotificationData {
  sessionId: string;
  taskTitle: string;
  status: 'done' | 'unverified' | 'failed';
  detail?: string;
}

export interface RecordedNotification extends Pick<NotificationShowEvent, 'sessionIds'> {
  id: string;
  type: 'needs_input' | 'task_complete' | 'task_failed' | 'task_resuming' | 'plugin' | 'digest' | 'cron_connector_lost';
  sessionId: string;
  jobId?: string;
  title: string;
  body: string;
  code?: string;
  siteOrigin?: string;
  createdAt: number;
  delivery: 'sent' | 'dry_run';
}

interface NotificationDeliveryPayload extends Pick<NotificationShowEvent, 'sessionIds' | 'chatNotice' | 'meetingReminder'> {
  id: string;
  title: string;
  body: string;
  sessionId: string;
  jobId?: string;
  connectorId?: string;
  markSessionUnread?: boolean;
  code?: string;
  siteOrigin?: string;
  failureKind?: CronFailurePresentationKind;
  resetAt?: string;
  trustKind?: ProjectSourceTrustFailureKind;
  folderName?: string;
  /** 失败类 / 需要输入类通知：renderer 端即使窗口聚焦也要弹。 */
  urgent?: boolean;
  /** 仅任务失败；renderer 聚焦时据此补应用内错误 toast（needs-input 不带）。 */
  failure?: boolean;
  /** needs-input 去重键：随通知带给 renderer，裁决后按它撤回（retractNeedsInput）。 */
  dedupeKey?: string;
  /** needs-input 请求审批的工具名：renderer 折叠横幅时列操作名。 */
  tool?: string;
}

interface BudgetedNotification extends NotificationBudgetItem {
  renderings?: Record<NotificationDigestLocale, Copy>;
  needsAttention?: boolean;
  omitTitleFromLogs?: boolean;
  /** Only plain successes can drop the completion prefix. Older persisted items keep their full titles. */
  plainScheduledCompletion?: boolean;
  helperSuffix?: string;
  id: string;
  type: RecordedNotification['type'];
  body: string;
  delivery: Omit<NotificationDeliveryPayload, 'id' | 'title' | 'body' | 'sessionId'>;
  /** 首次暂存时间（落盘用，补发日志报最老一条的年龄）。 */
  enqueuedAt?: number;
}

// The native card fits roughly four lines. Only pair adjacent, short successes.
// Keep exceptional titles intact and in order, including their status.
function compactScheduledDigest(
  items: BudgetedNotification[], titles: string[], locale: NotificationDigestLocale,
): string | undefined {
  if (items.length < 3 || items.some(item => !item.delivery.jobId || item.helperSuffix)) return;
  const names = titles.map(title => parseScheduledJobName(title));
  if (names.some(name => !name) || new Set(names).size !== names.length) return;
  const rows = titles.map((title, i) => items[i].plainScheduledCompletion ? names[i]! : title);
  if (items.some(item => !item.plainScheduledCompletion) && items.length <= 4) return;
  const separator = locale === 'zh' ? '、' : ', ';
  const lines: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const needsSpace = lines.length + rows.length - i > 4;
    if (needsSpace && items[i].plainScheduledCompletion && items[i + 1]?.plainScheduledCompletion
      && !rows[i].includes(separator) && !rows[i + 1].includes(separator)) {
      const pair = rows[i] + separator + rows[i + 1];
      if (pair.length <= 19) {
        lines.push(pair);
        i++;
        continue;
      }
    }
    lines.push(rows[i]);
  }
  const body = lines.join('\n');
  return body.length <= 320 ? body : undefined;
}

class NotificationService implements Disposable {
  private enabled: boolean = true;
  private disposed = false;
  private recentNotifications: RecordedNotification[] = [];
  /** 已按 dedupeKey 投递过的 needs-input 键（有界，见 NEEDS_INPUT_DEDUPE_KEY_LIMIT）。 */
  private deliveredNeedsInputKeys: Set<string> = new Set();
  private readonly completionDedupeExpiry = new Map<string, number>();
  private readonly budget = new NotificationBudget<BudgetedNotification>({
    deliver: (item, via) => this.deliverNow(item, via),
    deliverDigest: (items) => this.deliverDigest(items),
    onHeldChange: (held) => this.persistHeld(held),
  });
  /** 上次进程遗留、尚未补发的暂存项（懒加载自磁盘）；与本进程的 held 一起落盘，防新暂存覆盖旧文件。 */
  private carriedOver: BudgetedNotification[] = [];
  private carriedOverLoaded = false;
  private lastHeld: BudgetedNotification[] = [];

  private loadCarriedOver(): void {
    if (this.carriedOverLoaded) return;
    this.carriedOverLoaded = true;
    this.carriedOver = readHeldFile() as unknown as BudgetedNotification[];
  }

  private persistHeld(held: readonly BudgetedNotification[]): void {
    this.loadCarriedOver();
    const now = Date.now();
    for (const item of held) item.enqueuedAt ??= now;
    this.lastHeld = [...held];
    const all = [...this.carriedOver, ...held];
    writeHeldFile(all);
    if (held.length > 0) logger.info('Held notifications persisted', { reason: 'budget-persisted', count: all.length });
  }

  /**
   * 下次启动、首个 renderer 就绪后补发上次遗留的暂存通知：1 条原样投递，2+ 条折成一条汇总。
   * 先摘队列再投递，保证只补发一次。
   */
  replayPersistedHeld(): void {
    this.loadCarriedOver();
    const items = this.carriedOver;
    if (items.length === 0) return;
    this.carriedOver = [];
    writeHeldFile(this.lastHeld);
    const now = Date.now();
    const oldestAgeMs = Math.max(0, ...items.map((item) => (item.enqueuedAt ? now - item.enqueuedAt : 0)));
    if (!this.enabled) {
      logger.info('Held notifications dropped', { reason: 'notifications-disabled', count: items.length });
      return;
    }
    logger.info('Held notifications replayed', { reason: 'budget-replayed', count: items.length, oldestAgeMs });
    if (items.length === 1) this.deliverNow(items[0], 'window-end');
    else this.deliverDigest(items);
  }

  private nativeNotificationSender = sendNativeNotification;
  private sessionTitleResolver = resolveNotificationSessionTitle;
  private readonly nativeNeedsInput = new NeedsInputNativeFallback({
    locale: readNotificationLocale,
    sessionTitle: (sessionId) => this.sessionTitleResolver(sessionId),
    canDeliver: () => this.enabled && getDaemonQuitIntent() === 'background',
    folded: (sessionId) => logger.info('Native needs-input notification skipped', { reason: 'native-folded', sessionId }),
    failed: () => logger.warn('Native needs-input notification failed', { reason: 'native-sender-threw' }),
    deliver: (payload) => {
      if (this.isDryRun()) logger.info('Native needs-input notification skipped', { reason: 'dry-run', ...payload });
      else this.nativeNotificationSender(payload);
    },
  });

  /** Inject a title lookup; null restores the lazy session-manager lookup. */
  setNotificationSessionTitleResolver(resolver: ((sessionId: string) => Promise<string | undefined>) | null): void {
    this.sessionTitleResolver = resolver ?? resolveNotificationSessionTitle;
  }

  /** Inject a native sender; null restores the bundled shell launch path. */
  setNativeNotificationSender(sender: ((payload: NativeNotificationPayload) => void) | null): void {
    this.nativeNotificationSender = sender ? (payload, onDelivered) => {
      sender(payload);
      onDelivered?.();
    } : sendNativeNotification;
  }

  private isDryRun(): boolean {
    return process.env.CODE_AGENT_NOTIFICATION_DRY_RUN === '1';
  }

  private record(notification: Omit<RecordedNotification, 'createdAt' | 'delivery'>): RecordedNotification {
    const entry: RecordedNotification = {
      ...notification,
      title: sanitizeNotificationText(notification.title, 120, { omitIds: true }),
      body: notificationBody(notification.body, notification.type),
      createdAt: Date.now(),
      delivery: this.isDryRun() ? 'dry_run' : 'sent',
    };
    this.recentNotifications.push(entry);
    if (this.recentNotifications.length > 50) {
      this.recentNotifications.shift();
    }
    return entry;
  }

  getRecentNotifications(): RecordedNotification[] {
    return [...this.recentNotifications];
  }

  clearRecentNotifications(): void {
    this.recentNotifications = [];
    this.completionDedupeExpiry.clear();
    this.deliveredNeedsInputKeys.clear();
    this.nativeNeedsInput.clear();
    this.carriedOver = [];
    this.carriedOverLoaded = true;
    this.logDropped(this.budget.clear(), 'budget-cleared');
  }

  /**
   * 检查是否应该发送通知
   * 默认只在 App 窗口非焦点时发送；needs_input / 失败类 / force 绕过焦点门
   */
  private shouldNotify(force = false): boolean {
    if (!this.enabled) {
      logger.info('Notification not delivered', { reason: 'notifications-disabled' });
      return false;
    }
    if (this.isDryRun()) return true;
    if (!Notification.isSupported()) {
      logger.info('Notification not delivered', { reason: 'notifications-unsupported' });
      return false;
    }

    // force：后台任务（loop/定时任务）完成——绕过焦点门，无论 app 前台/后台都提醒。
    // 这类任务是用户主动发起、默默长跑、完成才冒头，提醒符合预期，不算打扰。
    // 「切到别的会话」≠「app 失焦」，普通焦点门会漏掉这种完成提醒。
    if (force) return true;

    // 前台 agent 任务：仅在 app 整体失焦时提醒，避免你正盯着看时被打扰。
    const focused = desktopPresence.isWindowFocused();
    if (focused === null) {
      logger.warn('Notification focus unknown', { reason: 'no fresh presence report' });
      return true;
    }
    if (focused) {
      logger.info('Notification not delivered', { reason: 'app-focused', source: 'desktop-presence' });
      return false;
    }
    logger.info('Notification focus gate passed', { reason: 'app-blurred', source: 'desktop-presence' });
    return true;
  }

  /**
   * 记录预算放行的通知，再按当前窗口状态选择投递路径。
   * dry-run 下只记录不投递（E2E 用 getRecent 断言，不真弹）。
   */
  private deliverNow(
    item: BudgetedNotification,
    via: 'immediate' | 'window-end' | 'digest',
    nativeSessionId?: string,
  ): void {
    if (this.isDuplicateCompletion(item)) return;
    this.rememberCompletion(item);
    const copy = copyFor(item, readNotificationLocale());
    const entry = this.record({
      id: item.id,
      type: item.type,
      sessionId: item.sessionId,
      title: copy.title,
      body: copy.body,
      ...(item.delivery.sessionIds ? { sessionIds: item.delivery.sessionIds } : {}),
      ...(item.delivery.jobId ? { jobId: item.delivery.jobId } : {}),
      ...(item.delivery.code ? { code: item.delivery.code } : {}),
      ...(item.delivery.siteOrigin ? { siteOrigin: item.delivery.siteOrigin } : {}),
    });
    this.deliver({
      id: entry.id,
      title: entry.title,
      body: entry.body,
      sessionId: entry.sessionId,
      ...item.delivery,
    }, { intent: item.intent, type: item.type, via }, nativeSessionId, item.omitTitleFromLogs);
  }

  private logDropped(items: readonly BudgetedNotification[], reason: 'budget-cleared'): void {
    for (const item of items) logger.info('Notification dropped', { notificationId: item.id, reason });
  }

  private deliverDigest(held: readonly BudgetedNotification[]): boolean {
    const seen = new Set<string>();
    const items = held.filter((item) => {
      const key = notificationKey(item);
      if (seen.has(key)) {
        logger.info('Notification dropped', { notificationId: item.id, reason: 'budget-digest-duplicate' });
        return false;
      }
      seen.add(key);
      return !this.isDuplicateCompletion(item);
    });
    if (items.length === 0) return false;
    if (items.length === 1) {
      this.deliverNow(items[0], 'window-end');
      return false;
    }
    const locale = readNotificationLocale();
    const text = getNotificationDigestText(locale);
    const sessionIds = [...new Set(items.map((item) => item.sessionId).filter(Boolean))];
    const unique = new Map<string, { suffix?: string; count: number }>();
    for (const item of items) {
      const title = sanitizeNotificationText(copyFor(item, locale).title, 120, { omitIds: true });
      if (!title) continue;
      const group = unique.get(title);
      if (group) {
        group.count++;
        group.suffix ??= item.helperSuffix;
      } else {
        unique.set(title, { suffix: item.helperSuffix, count: 1 });
      }
    }
    // Share the banner's 320 characters across rows so a long title cannot hide later rows.
    if (!unique.size) {
      for (const item of items) logger.info('Notification dropped', { notificationId: item.id, reason: 'empty-digest' });
      return false;
    }
    const groups = Array.from(unique, ([title, { suffix, count }]) => ({
      title, suffix, count, marker: suffix && count > 1 ? text.multiplicity(count) : '',
    }));
    const available = 320 - text.body([], items.length).length;
    const rowLimit = Math.floor((available + 1) / groups.length) - 1;
    const titles: string[] = [];
    const visible = new Set<string>();
    let shown = 0;
    for (const { title, suffix, count, marker } of groups) {
      const limit = rowLimit - marker.length;
      if (limit < 2) break;
      const fitted = fitNotificationTitle(title, limit, suffix);
      const row = fitted + marker;
      if (visible.has(row) || (suffix && !fitted.endsWith(suffix))) break;
      visible.add(row);
      titles.push(row);
      shown += count;
    }
    // If fitting obscures distinct tasks, reserve the overflow hint before accepting each intact row.
    if (shown < items.length) {
      titles.length = 0;
      shown = 0;
      for (const { title, count, marker } of groups) {
        const next = shown + count;
        const row = title + marker;
        if (text.body([...titles, row], next, items.length - next).length > 320) break;
        titles.push(row);
        shown = next;
      }
    }
    const omitted = items.length - shown;
    const compact = !omitted && titles.length === items.length
      ? compactScheduledDigest(items, groups.map(group => group.title), locale) : undefined;
    const body = compact ?? text.body(titles, shown, omitted);
    const digestNotificationId = `notification_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    logger.info('Notification folded into digest', {
      reason: 'budget-digest', count: items.length, ...(omitted ? { omitted } : {}),
      digestNotificationId, heldNotificationIds: items.map((item) => item.id),
    });
    for (const item of items) this.rememberCompletion(item);
    this.deliverNow({
      id: digestNotificationId,
      intent: 'task_complete',
      type: 'digest',
      sessionId: '',
      title: text.title(items.length),
      body: !omitted && groups.length === 1 && !groups[0].suffix ? body.replace('\n', ' ') : body,
      delivery: { sessionIds },
    }, 'digest', sessionIds.at(-1));
    return true;
  }

  private deliver(
    payload: NotificationDeliveryPayload,
    trace: { intent: NotificationIntent; type: RecordedNotification['type']; via: 'immediate' | 'window-end' | 'digest' },
    nativeSessionId = payload.sessionId,
    omitTitleFromLogs = false,
  ): void {
    if (this.isDryRun()) return;
    const delivery = {
      ...payload,
      title: sanitizeNotificationText(payload.title, 120, { omitIds: true }),
      body: notificationBody(payload.body, trace.type),
    };
    const fields = { notificationId: delivery.id, sessionId: delivery.sessionId, ...(omitTitleFromLogs ? {} : { title: delivery.title }), ...trace };
    if (!hasInteractiveUi()) {
      if (getDaemonQuitIntent() !== 'background') {
        logger.warn('Notification has no interactive window', { ...fields, reason: 'no-window-not-background' });
      } else if (trace.type !== 'needs_input') {
        if (nativeSessionId && delivery.title) {
          this.nativeNotificationSender({
            title: delivery.title,
            // The shell requires a non-empty body argument even for a title-only notification.
            body: delivery.body || ' ',
            id: delivery.id,
            sessionId: nativeSessionId,
          }, () => logger.info('Notification delivered natively', {
            ...fields, sessionId: nativeSessionId, reason: 'no-window-background',
          }));
          return;
        }
        logger.warn('Notification has no native delivery target', { ...fields, reason: 'notify-only-incomplete-payload' });
      }
    }
    broadcastToRenderer(IPC_CHANNELS.NOTIFICATION_SHOW, delivery);
    logger.info('Notification dispatched to renderer', fields);
  }

  /**
   * 预算把通知折进窗口时，其未读标记不能跟着等窗口收尾：暂存当下就单独广播一条
   * attentionOnly 事件（渲染端只接未读圆点、不弹 OS 通知），之后的窗尾投递不再重复标记。
   */
  private broadcastSessionAttentionMark(sessionId: string): void {
    if (this.isDryRun()) return;
    broadcastToRenderer(IPC_CHANNELS.NOTIFICATION_SHOW, {
      id: `notification_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      title: '',
      body: '',
      sessionId,
      markSessionUnread: true,
      attentionOnly: true,
    });
  }

  private isDuplicateCompletion(item: BudgetedNotification): boolean {
    if (item.type !== 'task_complete') return false;
    const key = notificationKey(item);
    const expiry = this.completionDedupeExpiry.get(key);
    if (expiry === undefined || expiry <= Date.now()) return false;
    logger.info('Notification dropped', { notificationId: item.id, reason: 'completion-duplicate', sessionId: item.sessionId });
    return true;
  }

  private rememberCompletion(item: BudgetedNotification): void {
    if (item.type !== 'task_complete') return;
    const now = Date.now();
    for (const [key, expiry] of this.completionDedupeExpiry) {
      if (expiry <= now) this.completionDedupeExpiry.delete(key);
    }
    this.completionDedupeExpiry.set(notificationKey(item), now + NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS);
  }

  private enqueueBudgeted(notification: Omit<BudgetedNotification, 'id'>, id = `notification_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`): NotificationBudgetDisposition | 'duplicate' {
    const item: BudgetedNotification = {
      ...notification,
      id,
    };
    if (this.isDuplicateCompletion(item)) return 'duplicate';
    const disposition = this.budget.enqueue(item);
    if (disposition !== 'held') return disposition;
    logger.info('Notification held by budget', {
      reason: 'budget-held', notificationId: item.id, intent: item.intent, sessionId: item.sessionId,
      windowRemainingMs: this.budget.getWindowRemainingMs(), heldCount: this.budget.getHeldCount(),
      note: 'folded by budget, not delivered individually',
    });
    // Approval may already have been read. A held scheduled result needs a fresh
    // sidebar dot now, without sending a banner or marking it again at window end.
    const scheduledResult = item.type === 'task_complete' && item.delivery.jobId && item.sessionId.trim();
    if (!item.delivery.markSessionUnread && !scheduledResult) return disposition;
    this.broadcastSessionAttentionMark(item.sessionId);
    delete item.delivery.markSessionUnread;
    return disposition;
  }

  private isIntentAllowed(intent: NotificationIntent): boolean {
    const decision = evaluateNotificationPolicy(intent);
    if (!decision.allowed) {
      logger.debug('Notification blocked by policy', { intent, reason: decision.reason });
    }
    return decision.allowed;
  }

  /**
   * 格式化时长显示
   */
  private formatDuration(ms: number, locale: NotificationDigestLocale = 'zh'): string {
    if (locale === 'en') {
      if (ms < 1000) return 'under 1 sec';
      const secs = Math.round(ms / 1000);
      if (secs < 60) return `${secs} sec`;
      const mins = Math.floor(secs / 60);
      return secs % 60 === 0 ? `${mins} min` : `${mins} min ${secs % 60} sec`;
    }
    if (ms < 1000) return '不到 1 秒';
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    if (remainingSeconds === 0) return `${minutes} 分钟`;
    return `${minutes} 分 ${remainingSeconds} 秒`;
  }

  /**
   * 发送 "需要输入" 通知（权限请求、用户提问）
   * 一律 urgent：绕过 host 焦点门与 renderer 普通焦点门。renderer 仅在 app 聚焦且用户
   * 正看着该 sessionId 对应会话时不弹横幅（卡片已在屏幕上）；看别的会话/失焦/隐藏仍弹。
   * dedupeKey：同一条逻辑请求可能从两个发送口到达（停车通知 + 事件落库通知），
   * 携带同一键的第二次调用在门后、投递前被丢弃；无键 = 行为不变。
   */
  notifyNeedsInput(data: {
    sessionId: string;
    title: string;
    body: string;
    dedupeKey?: string;
    tool?: string;
    context?: ApprovalNotificationContext;
  }): void {
    if (!this.isIntentAllowed('needs_input')) return;
    if (!this.shouldNotify(true)) return;

    if (data.dedupeKey) {
      if (this.deliveredNeedsInputKeys.has(data.dedupeKey)) {
        logger.info('Notification not delivered', { reason: 'dedupe-duplicate', dedupeKey: data.dedupeKey });
        return;
      }
      this.deliveredNeedsInputKeys.add(data.dedupeKey);
      if (this.deliveredNeedsInputKeys.size > NEEDS_INPUT_DEDUPE_KEY_LIMIT) {
        const oldest = this.deliveredNeedsInputKeys.values().next().value;
        if (oldest !== undefined) this.deliveredNeedsInputKeys.delete(oldest);
      }
    }

    const id = `notification_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.enqueueBudgeted({
      intent: 'needs_input',
      type: 'needs_input',
      sessionId: data.sessionId,
      title: data.title,
      body: data.body,
      delivery: {
        urgent: true,
        markSessionUnread: true,
        chatNotice: { kind: 'decision' },
        ...(data.dedupeKey ? { dedupeKey: data.dedupeKey } : {}),
        ...(data.tool ? { tool: data.tool } : {}),
      },
    }, id);
    // Fallback B: the shell declared background continuation; fold native banners per session.
    // Caller copy stays on the renderer path; native copy uses the session title and action label.
    if (getDaemonQuitIntent() === 'background') this.nativeNeedsInput.enqueue({ ...data, id });
    logger.info('Needs-input notification sent', { title: data.title });
  }

  /**
   * 撤回一条已投递的 needs-input 通知（审批裁决后调用，N-FIX-PARKED-BANNER-STALE-AFTER-RESOLVE）：
   * 在同一 NOTIFICATION_SHOW 通道广播一条带 retract 标记、携带原 dedupeKey 的事件，
   * renderer 据此把「离开期间的提醒」队列里那条移掉——用户回来不再被一条已处理完的
   * 「有操作等你确认」补提醒误导。没投递过的键是 no-op（不广播）；重复撤回幂等。
   * 已知局限：桌面壳已弹出的系统横幅撤不回（tauri-plugin-notification desktop 端无
   * remove_active），只收回 renderer 侧的补提醒队列。
   */
  retractNeedsInput(dedupeKey: string, options?: { reusable?: boolean }): void {
    this.nativeNeedsInput.retract(dedupeKey);
    if (!this.deliveredNeedsInputKeys.has(dedupeKey)) {
      logger.debug('Skip retract for a needs-input key that was never delivered', { dedupeKey });
      return;
    }
    if (options?.reusable) this.deliveredNeedsInputKeys.delete(dedupeKey);
    if (this.isDryRun()) return;
    broadcastToRenderer(IPC_CHANNELS.NOTIFICATION_SHOW, {
      id: `notification_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      title: '',
      body: '',
      sessionId: '',
      dedupeKey,
      retract: true,
    });
    logger.info('Needs-input notification retracted', { dedupeKey });
  }

  /**
   * 发送任务完成通知
   * @param options.force 后台任务（loop/定时任务）完成时传 true，绕过焦点门强制提醒
   */
  notifyTaskComplete(data: TaskNotificationData, options?: { force?: boolean; urgent?: boolean; userInitiated?: boolean }): void {
    // Every hand-off counts, including ones the gates below hold back: a background wake
    // only sends its fallback when nothing reached this point for the session.
    recordTaskNotice(data.sessionId);
    const intent: NotificationIntent = data.succeeded === false ? 'task_failed' : 'task_complete';
    if (!this.isIntentAllowed(intent)) {
      logger.info('Notification not delivered', { reason: 'intent-blocked-by-policy', intent });
      return;
    }
    // A focused window may be showing a different conversation. The renderer owns that check.
    const chatTurn = !!data.sessionId && !data.jobId && !data.code && !data.incomplete
      && (options?.userInitiated === true || data.backgroundChatFailure === true);
    if (!this.shouldNotify(options?.force || chatTurn || intent === 'task_failed')) return;

    const { sessionTitle, duration, toolsUsed } = data;
    const summary = data.localizedSummary ?? data.summary;

    const locale = readNotificationLocale();
    const failed = data.succeeded === false;
    const name = !failed && data.code !== BACKGROUND_TASK_DELETE_INCOMPLETE && data.subTaskName?.trim();
    const helperSuffix = name ? sanitizeNotificationText(`·${name}`, 118, { omitIds: true }) : undefined;
    const copy = localized(locale => {
      const en = locale === 'en';
      const incomplete = data.code === BACKGROUND_TASK_DELETE_INCOMPLETE ? getDeleteIncompleteText(locale, data.deletePrivacyFolder) : undefined;
      let body = '';
      if (incomplete) {
        body = incomplete.reason;
      } else if (summary) {
        body = typeof summary === 'string' ? summary : summary[locale];
      } else if (toolsUsed.length > 0) {
        body = en
          ? `Used ${toolsUsed.length} ${toolsUsed.length === 1 ? 'tool' : 'tools'}`
          : `使用了 ${toolsUsed.length} 个工具`;
      }
      if (duration !== undefined && Number.isFinite(duration) && duration > 0) {
        body += en
          ? `\nDuration: ${this.formatDuration(duration, 'en')}`
          : `\n耗时: ${this.formatDuration(duration)}`;
      }

      let shell = en ? (failed ? 'Task failed' : 'Task completed') : (failed ? '任务失败' : '任务完成');
      if (data.code === BACKGROUND_TASK_CANCELLED) {
        shell = en ? 'Task stopped' : '任务已停止';
      } else if (data.code === CRON_LOGIN_WALL_PAUSED_CODE) {
        shell = cronLoginWallPauseNoticeCopy[locale].shellTitle;
      } else if (data.incomplete) {
        shell = getDeleteIncompleteText(locale).title;
      }
      const title = incomplete?.title ?? `${shell} - ${data.localizedSessionTitle?.[locale] ?? notificationSessionTitle(sessionTitle, locale)}`;
      return {
        title: helperSuffix ? fitNotificationTitle(title + helperSuffix, 120, helperSuffix) : title,
        body: body.trim(),
      };
    });
    this.enqueueBudgeted({
      intent,
      urgent: options?.urgent,
      ...(data.jobId && !failed && !data.incomplete && !data.code && !helperSuffix
        ? { plainScheduledCompletion: true } : {}),
      budgetExempt: intent === 'task_complete' && options?.userInitiated === true,
      type: intent,
      sessionId: data.sessionId,
      ...copy,
      ...(helperSuffix ? { helperSuffix } : {}),
      ...(data.incomplete || data.code === BACKGROUND_TASK_DELETE_INCOMPLETE ? { needsAttention: true } : {}),
      delivery: {
        ...(chatTurn ? {
          chatNotice: failed ? { kind: 'failed' as const } : {
            kind: 'completed' as const,
            title: sanitizeNotificationText(notificationSessionTitle(sessionTitle, locale), 120, { omitIds: true }),
            ...(duration && Number.isFinite(duration) && duration > 0 ? { duration: this.formatDuration(duration, locale) } : {}),
          },
        } : {}),
        ...(data.jobId ? { jobId: data.jobId } : {}),
        ...(data.code ? { code: data.code } : {}),
        ...(data.siteOrigin ? { siteOrigin: data.siteOrigin } : {}),
        ...(data.failureKind ? { failureKind: data.failureKind } : {}),
        ...(data.resetAt ? { resetAt: data.resetAt } : {}),
        ...(data.trustKind ? { trustKind: data.trustKind } : {}),
        ...(data.folderName ? { folderName: data.folderName } : {}),
        ...(intent === 'task_failed' ? { urgent: true, failure: true, markSessionUnread: true } : {}),
      },
    });
  }

  /** Background restart-resume is silent in the chat surface, so expose one system signal. */
  notifyTaskResuming(data: TaskResumingNotificationData): void {
    if (!this.isIntentAllowed('task_resuming')) return;
    if (!this.shouldNotify(true)) return;
    const copy = localized(locale => {
      const text = getDurableResumeNotificationText(locale);
      return {
        title: text.resumingTitle(notificationSessionTitle(data.sessionTitle, locale) || text.untitledSession),
        body: text.resumingBody(data.autoResumeCount),
      };
    });
    const disposition = this.enqueueBudgeted({
      intent: 'task_resuming',
      type: 'task_resuming',
      sessionId: data.sessionId,
      ...copy,
      delivery: { markSessionUnread: true },
    });
    if (disposition === 'delivered') logger.info('Task resume notification sent', { sessionId: data.sessionId, autoResumeCount: data.autoResumeCount });
  }

  /** Realtime role output keeps its wake session as the notification click target. */
  notifyRoleWakeOutput(data: { sessionId: string; title: string; body: string; roleId: string }): void {
    if (!this.isIntentAllowed('task_complete')) return;
    if (!this.shouldNotify()) return;

    // Advance summaries contain an internal goal state/proposal, not a user-facing result.
    const goalStatus = /^\[goal:(met|aborted)\]/.exec(data.body)?.[1];
    const copy = localized(locale => {
      const en = locale === 'en';
      const body = goalStatus === 'aborted'
        ? (en ? 'The check did not finish. Open the conversation to review progress.' : '本次巡检未完成，打开会话查看已有进展。')
        : goalStatus === 'met'
          ? (en ? 'The check is complete. Open the conversation to see the results.' : '巡检已完成，打开会话查看结果。')
          : data.body || roleWakeFallbackBody(locale, data.roleId);
      return {
        title: sanitizeNotificationText(notificationSessionTitle(data.title, locale), 120, { omitIds: true }),
        body: sanitizeNotificationText(body, 320),
      };
    });
    const disposition = this.enqueueBudgeted({
      intent: 'task_complete',
      type: 'task_complete',
      sessionId: data.sessionId,
      ...copy,
      ...(goalStatus === 'aborted' ? { needsAttention: true } : {}),
      delivery: {},
    });
    if (disposition === 'delivered') {
      logger.info('Notification dispatched', { intent: 'task_complete', sessionId: data.sessionId });
    }
  }

  /**
   * 会前提醒（N-MEETING-SESSION）：日历上的会快开始了，问用户要不要记这场会。
   * 要用户决定，按 needs_input 放行、绕过焦点门；没有目标会话，点击只唤起应用（录制条上点开始）。
   */
  notifyMeetingStarting(data: { meetingTitle: string; meetingId?: string; meetingStartAtMs?: number }): NotificationBudgetDisposition | 'duplicate' | 'intent-blocked-by-policy' | 'not-delivered' {
    if (!this.isIntentAllowed('needs_input')) return 'intent-blocked-by-policy';
    if (!this.shouldNotify(true)) return 'not-delivered';
    // 文案跟随 ui.language；没标题的会用同语言兜底（调用方传原始标题）
    const text = getMeetingReminderNotificationText(readNotificationLocale(), data.meetingTitle);
    return this.enqueueBudgeted({
      intent: 'needs_input',
      type: 'plugin',
      omitTitleFromLogs: true,
      sessionId: '',
      title: text.title,
      body: text.body,
      delivery: {
        urgent: true,
        ...(data.meetingId
          ? {
              meetingReminder: {
                id: data.meetingId,
                ...(data.meetingStartAtMs !== undefined ? { startAtMs: data.meetingStartAtMs } : {}),
              },
            }
          : {}),
      },
    });
  }

  notifyMailboxFollowUpDue(data: { sessionId: string; title: string; body: string }): boolean {
    if (!this.isIntentAllowed('needs_input') || !this.shouldNotify(true)) return false;
    const disposition = this.enqueueBudgeted({
      intent: 'needs_input',
      type: 'plugin',
      sessionId: data.sessionId,
      title: data.title,
      body: sanitizeNotificationText(data.body, 320, { omitIds: true }),
      delivery: { urgent: true },
    });
    logger.info('Mailbox follow-up due notification', { sessionId: data.sessionId, disposition });
    return disposition === 'delivered';
  }

  notifyCloudRunRetention(data: { sessionId: string; title: string; body: string }): boolean {
    if (!this.isIntentAllowed('needs_input') || !this.shouldNotify(true)) return false;
    const disposition = this.enqueueBudgeted({
      intent: 'needs_input',
      type: 'plugin',
      sessionId: data.sessionId,
      title: data.title,
      body: sanitizeNotificationText(data.body, 320, { omitIds: true }),
      delivery: { urgent: true },
    });
    logger.info('Cloud run retention notification', { sessionId: data.sessionId, disposition });
    return disposition === 'delivered';
  }

  notifyCronConnectorLost(data: { connectorId: string }): void {
    if (!this.isIntentAllowed('needs_input')) return;
    if (!this.shouldNotify(true)) return;
    const text = getCronConnectorLostNotificationText(readNotificationLocale(), data.connectorId);
    if (!text) return;
    this.enqueueBudgeted({
      intent: 'needs_input',
      type: 'cron_connector_lost',
      sessionId: '',
      ...text,
      delivery: { urgent: true, code: CRON_CONNECTOR_LOST, connectorId: data.connectorId },
    });
  }

  /**
   * 发送插件主动请求的系统通知。插件没有目标会话，因此通知点击只负责唤起应用，
   * 不会尝试切换到不存在的会话。
   */
  notifyPlugin(data: { title: string; body: string }): void {
    if (!this.isIntentAllowed('plugin')) {
      logger.info('Notification not delivered', { reason: 'intent-blocked-by-policy', intent: 'plugin' });
      return;
    }
    if (!this.shouldNotify()) return;

    const disposition = this.enqueueBudgeted({
      intent: 'plugin',
      type: 'plugin',
      sessionId: '',
      title: data.title,
      body: data.body,
      delivery: {},
    });
    if (disposition === 'delivered') logger.info('Plugin notification sent', { title: data.title });
  }

  /**
   * 语音派出的活在通话挂断后才落终态：强制投递一条带任务名的通知，并让侧栏
   * 把目标会话接到既有未读圆点。调用方负责用通话账本判定是否已经挂断。
   */
  notifyVoiceWorkSettled(data: VoiceWorkSettledNotificationData): void {
    // 待核验按「完成类」投递（它不是失败，别用红色语气吓人），但标题正文一个字都不许
    // 说「完成了」——通知是第四条用户可见出口，与卡片/播报同口径（X5.5-A2-a）。
    const intent: NotificationIntent = data.status === 'failed' ? 'task_failed' : 'task_complete';
    if (!this.isIntentAllowed(intent)) return;
    if (!this.shouldNotify(true)) {
      logger.debug('Skip voice work notification - notifications unavailable');
      return;
    }

    const disposition = this.enqueueBudgeted({
      intent,
      type: intent,
      sessionId: data.sessionId,
      ...localized(locale => voiceWorkNotification(locale, data)),
      ...(data.status === 'unverified' ? { needsAttention: true } : {}),
      delivery: {
        markSessionUnread: true,
        ...(intent === 'task_failed' ? { urgent: true, failure: true } : {}),
      },
    });
    if (disposition === 'delivered') logger.info('Voice work settlement notification sent', {
      sessionId: data.sessionId,
      taskTitle: data.taskTitle,
      status: data.status,
    });
  }

  /**
   * 启用/禁用通知
   */
  /**
   * Disposable implementation for ServiceRegistry
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.nativeNeedsInput.clear();
    // 暂存队列每次暂存时已落盘；退出不是丢弃，留给下次启动补发（见 replayPersistedHeld）。
    for (const item of this.budget.dispose()) {
      logger.info('Notification persisted for next start', { notificationId: item.id, reason: 'service-disposed' });
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    logger.info('Notifications', { enabled });
  }

  /**
   * 获取通知状态
   */
  isEnabled(): boolean {
    return this.enabled && (this.isDryRun() || Notification.isSupported());
  }
}

// 单例导出
const notificationServiceInstance = new NotificationService();
getServiceRegistry().register('NotificationService', notificationServiceInstance);
export const notificationService = notificationServiceInstance;
