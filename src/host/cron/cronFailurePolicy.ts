// ============================================================================
// CronFailurePolicy —— 定时任务失败处置策略（N-CRON-RESILIENCE）
//
// 从 cronService 抽出的失败分档逻辑（cronService.ts 已贴 max-lines 线）：
//   1. 错误分类：capacity-wait（等容量/并发槽被中断，不计失败）/ permanent（重试无用）
//      / transient（默认，走指数退避）。
//   2. 指数退避：第 n 次重试前等待 min(BASE × FACTOR^(n-1), MAX_INTERVAL)。
//   3. 失败通知去重 + 冷却：同 (jobId + 归一化错误) 在冷却窗内只告警一次；
//      最终停用通知不受冷却约束（用户必须知道任务被停了）。
// ============================================================================

import { buildScheduledSessionTitle, type CronNotificationLocale } from '../../shared/i18n/cronNotificationTitle';
import { CRON_MEMORY_CHANGE_NOT_APPROVED, CRON_MEMORY_SAVED } from '../../shared/i18n/cronMemoryOutcome';
import { firstCronReasonSentence } from './cronMemoryOutcome';
import { loadCronExecutionsByJob } from './cronPersistence';
import { countTrailingCronFailures } from './cronFailureStreak';
import { hasRecordedCronAction } from './cronEventDecisionLedger';
import { cronRecordedAction } from '../../shared/i18n/cronRecordedAction';
import { CRON_RUN_INCOMPLETE_SUMMARY } from '../../shared/i18n/cronRunIncomplete';
import { hasCronRunResult, isIncompleteCronExecution, readCronDigestReason } from '../../shared/cronRunDigest';
import { CRON_GUARDRAILS } from '../../shared/constants';
import type { AgentAction, CronJobDefinition, CronJobExecution } from '../../shared/contract/cron';
import { normalizeErrorMessage } from '../lightMemory/failureJournal';
import { redactCommandSecrets } from '../security/secretRedaction';
import { getConfigService } from '../services/core/configService';
import { notificationService } from '../services/infra/notificationService';
import {
  isCronAgentActionResult,
  isCronAgentResultUrgent,
  isNotifySuppressedResult,
  readCronAlertReason,
  readCronPermissionDenied,
} from './cronNormalizers';
import { cronPermissionDeniedRunSentence } from '../../shared/cronPermissionDenied';
import type { CronPermissionDeniedMarker } from '../../shared/contract/sessionAutomation';
import {
  CRON_LOGIN_WALL_STOP,
  parseCronLoginWallStop,
} from '../../shared/utils/browserLoginWall';
import {
  CRON_FAILURE_CODE,
  classifyCronFailure as classifyCronFailurePresentation,
} from '../../shared/utils/cronFailureClassification';
import { cronFailureNoticeSentence } from './cronFailureNoticeCopy';

export type CronFailureKind = 'transient' | 'permanent' | 'capacity-wait' | 'login-wall';

// ----------------------------------------------------------------------------
// 错误分类（集中一处，判据写死在这里，别处只看分类不看原文）
// ----------------------------------------------------------------------------

/** 排队等容量/并发槽时被中断：不是任务本身的失败。ConcurrencyLimiter/ConcurrencyGate 抛的形状。 */
const CAPACITY_WAIT_MESSAGES = new Set([
  'cancelled while waiting',
  'Request was cancelled while waiting',
  ...['write agent', 'agent call'].flatMap((source) => [
    source + ' aborted while queued',
    source + ' aborted before admission',
  ]),
]);

/**
 * permanent 判据（重试无用的确定性失败——重试只会烧钱/刷屏，直接 failed + 停用 + 告知）。
 * 只认**我们自己发出的结构化信号**：自有错误码 / 配置校验文案 / 预算护栏 / 无人值守停车码。
 *
 * 不按 HTTP 状态码、"not found" 这类文本片段判 permanent（R2 审查 Important-1）：
 * cron 的失败 message 里会包含用户 shell 命令原文与外部 stderr（execAsync 把命令和
 * 输出整个拼进 message），401/403、"command not found"、grep 无匹配（退出码 1）都会
 * 出现在任意外部文本里——按文本猜 permanent 会把临时限流/环境未就绪误判成「重试无用」
 * 直接停用任务。鉴权错/资源不存在改走 transient 退避 + 连败停用（基线行为：连败 5 次才停），
 * 宁可多退避几次，不可误停用一个正常任务。
 */
const PERMANENT_PATTERNS: RegExp[] = [
  // 自有错误码 / 配置校验（创建/更新/执行时我们自己 throw 的原文）
  /^unsupported_action$/,
  /^Unknown action type$/,
  /unsupported interval unit/i,
  /定时任务时间已过去|定时任务时间无法解析/,
  /runsOn is immutable/,
  // 无人值守停车码：审批等不到人（UNATTENDED_APPROVAL_TIMEOUT）、doom loop handback
  /UNATTENDED_APPROVAL_TIMEOUT|DOOM_LOOP_HANDBACK_STOP/,
  // 预算硬顶：单趟 $ 上限 / scoped cost limit / eval 预算护栏的固定文案（再试一次就是再烧一次钱）
  /exceeded its \$[\d.]+ budget limit|成本超限|EVAL_CASE_COST_LIMIT_EXCEEDED/,
];

/**
 * node child_process exec 失败的固定前缀（cronService 的 execAsync）——我们自己执行器的
 * 结构化标记。shell 退出码与 stderr 是任意外部文本：命中即 transient，一票否决 permanent，
 * 保证以后往 PERMANENT_PATTERNS 加判据也不会被 shell 输出误触发。
 */
const SHELL_EXEC_FAILED_PATTERN = /^Command failed: /;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 不尾锚定：真实管线的 execution.error 是 cause 链拼接（cronFailureSourceText），
// 预算消息后还跟着「成本超限：…」行；只认行首前缀（与 PERMANENT_PATTERNS 同向）。
const CRON_BUDGET_ERROR_PATTERN = /^Cron job run exceeded its \$([0-9]+(?:\.[0-9]+)?) budget limit(?: \(spent \$([0-9]+(?:\.[0-9]+)?)\))?\./;

function parseCronBudgetExceededMessage(message: string | undefined): { cap: string; spent?: string } | undefined {
  const match = message?.match(CRON_BUDGET_ERROR_PATTERN);
  return match ? { cap: match[1], ...(match[2] ? { spent: match[2] } : {}) } : undefined;
}

export function cronDisableReasonForFailure(error: unknown): 'budget' | 'permanent' {
  return parseCronBudgetExceededMessage(errorMessage(error)) ? 'budget' : 'permanent';
}

export function classifyCronFailure(error: unknown | string): CronFailureKind {
  const message = typeof error === 'string' ? error : errorMessage(error);
  if (message.startsWith(`${CRON_LOGIN_WALL_STOP}|`)) return 'login-wall';
  if (CAPACITY_WAIT_MESSAGES.has(message.trim())) return 'capacity-wait';
  if (SHELL_EXEC_FAILED_PATTERN.test(message)) return 'transient';
  if (PERMANENT_PATTERNS.some((pattern) => pattern.test(message))) return 'permanent';
  return 'transient';
}

// ----------------------------------------------------------------------------
// 指数退避
// ----------------------------------------------------------------------------

/**
 * 第 consecutiveFailureCount 次连续失败后的重试间隔（ms）。
 * 序列：30s → 60s → 120s → 240s → … 封顶 15min。count ≤ 0 视为首次，返回基数。
 */
export function cronRetryBackoffMs(consecutiveFailureCount: number): number {
  const exponent = Math.max(0, Math.floor(consecutiveFailureCount) - 1);
  const raw = CRON_GUARDRAILS.RETRY_BACKOFF_BASE_MS
    * Math.pow(CRON_GUARDRAILS.RETRY_BACKOFF_FACTOR, exponent);
  return Math.min(raw, CRON_GUARDRAILS.RETRY_BACKOFF_MAX_INTERVAL_MS);
}

// ----------------------------------------------------------------------------
// 失败通知去重 + 冷却
// ----------------------------------------------------------------------------

/**
 * 同因失败告警的门闸：key = jobId + 归一化错误消息，冷却窗内只放行第一次。
 * 进程内状态，重启归零（重启本身就是一次天然冷却）。
 */
export class CronFailureNoticeGate {
  private readonly lastNotifiedAt = new Map<string, number>();

  shouldNotify(jobId: string, rawMessage: string, now: number = Date.now()): boolean {
    const key = `${jobId}:${normalizeErrorMessage(rawMessage)}`;
    const last = this.lastNotifiedAt.get(key);
    if (last != null && now - last < CRON_GUARDRAILS.FAILURE_NOTICE_COOLDOWN_MS) return false;
    this.lastNotifiedAt.set(key, now);
    return true;
  }
}

// ----------------------------------------------------------------------------
// 通知文案与出口
// ----------------------------------------------------------------------------

function readCronNoticeLocale(): CronNotificationLocale {
  return getConfigService().getSettings().ui?.language === 'en' ? 'en' : 'zh';
}

const cronNoticeCopy = {
  zh: {
    completed: '定时任务已完成',
    failed: '定时任务失败：',
    unknownError: '未知错误',
    consecutive: (count: number, lastError: string) =>
      `连续失败 ${count} 次已自动停用。最后错误：${lastError}`
      + '可在「自动化 → 自动化任务」重新启用。',
    permanent: (lastError: string) =>
      `因配置/鉴权类错误停用（重试无效）。错误：${lastError}`
      + '修正配置后可在「自动化 → 自动化任务」重新启用。',
  },
  en: {
    completed: 'Scheduled task completed',
    failed: 'Scheduled task failed: ',
    unknownError: 'Unknown error',
    consecutive: (count: number, lastError: string) =>
      `The task was disabled after ${count} consecutive failures. `
      + `Re-enable it under Automations → Automation tasks. Last error: ${lastError}`,
    permanent: (lastError: string) =>
      'The task was disabled because of a configuration or authentication error. '
      + `Fix the configuration, then re-enable it under Automations → Automation tasks. Error: ${lastError}`,
  },
};

function disabledNoticeLastError(error: string | undefined, locale: CronNotificationLocale): string {
  const classified = classifyCronFailurePresentation(error);
  if (classified.kind === 'cloud_unavailable') {
    const message = error ?? cronNoticeCopy[locale].unknownError;
    const detail = message.length > 200 ? `${message.slice(0, 200)}…` : message;
    return locale === 'zh' ? `${detail}。` : detail;
  }
  const sentence = cronFailureNoticeSentence(classified.kind, locale, classified);
  return locale === 'zh' && !sentence.endsWith('。') ? `${sentence}。` : sentence;
}

/** 到数停用文案（N-CRON-BUDGET-EXPOSE）：点名上限与重新启用的去处，中英随界面语言。 */
function buildMaxRunsDisabledSummary(definition: CronJobDefinition, locale: CronNotificationLocale): string {
  const maxRuns = definition.maxRuns ?? '?';
  const english = locale === 'en';
  return english
    ? `Run limit reached (${maxRuns} runs); the job has been auto-disabled. `
      + 'Re-enable it under Automations → Automation tasks to reset the counter.'
    : `已达运行次数上限（${maxRuns} 次）已自动停用。`
      + '可在「自动化 → 自动化任务」重新启用，重新启用后计数清零。';
}

function buildBudgetDisabledSummary(definition: CronJobDefinition, error: string | undefined, locale: CronNotificationLocale): string {
  const parsed = parseCronBudgetExceededMessage(error);
  const cap = typeof definition.maxRunBudget === 'number' && Number.isFinite(definition.maxRunBudget)
    ? definition.maxRunBudget.toFixed(2)
    : parsed?.cap ?? '?';
  const english = locale === 'en';
  if (parsed?.spent) {
    return english
      ? `This run spent $${parsed.spent}, over your per-run budget cap of $${cap}, so the task was disabled. `
        + 'Raise "Per-run budget cap (USD)" under Automations → Automation tasks and re-enable it.'
      : `本次运行花费 $${parsed.spent}，超过了你设的单次预算上限 $${cap}，任务已自动停用。`
        + '可在「自动化 → 自动化任务」编辑该任务，调高「单次预算上限 (USD)」后重新启用。';
  }
  return english
    ? `This run went over your per-run budget cap of $${cap}, so the task was disabled. `
      + 'Raise "Per-run budget cap (USD)" under Automations → Automation tasks and re-enable it.'
    : `本次运行超过了你设的单次预算上限 $${cap}，任务已自动停用。`
      + '可在「自动化 → 自动化任务」编辑该任务，调高「单次预算上限 (USD)」后重新启用。';
}

/**
 * 「需处理」完成通知正文：不再引用被拒步骤原文（步骤摘要常是整条 shell 命令，
 * 只在运行详情里给出）。模型摘要里的人话原因只有在干净时才用：过一遍与步骤摘要
 * 同一套脱敏（redactCommandSecrets）后不变、不带代码格式、也不抄步骤原文；
 * 否则用运行记录行同一句（shared/cronPermissionDenied）。
 */
function buildPermissionDeniedNoticeSummary(
  marker: CronPermissionDeniedMarker,
  digest: unknown,
): string | Record<CronNotificationLocale, string> {
  if (marker.steps.every((step) => step.tool === 'MemoryWrite')) return CRON_MEMORY_CHANGE_NOT_APPROVED;
  const reason = readCronDigestReason(digest);
  const quotesStep = (text: string) => marker.steps.some((step) => {
    const raw = step.summary.replace(/…$/, '').trim();
    return raw.length > 0 && text.includes(raw);
  });
  return reason && redactCommandSecrets(reason) === reason && !/[`|]|&&/.test(reason) && !quotesStep(reason)
    ? reason
    : { zh: cronPermissionDeniedRunSentence(marker, 'zh'), en: cronPermissionDeniedRunSentence(marker, 'en') };
}

/**
 * 最终停用通知（不受冷却约束）：必须带上出路——去哪重新启用、看什么错误。
 * 所有动作类型都发（不止 agent 任务）：用户不知道任务被停了正是本次回归的痛点。
 */
export function notifyCronJobDisabled(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  reason: 'consecutive' | 'permanent' | 'max_runs' | 'budget',
): void {
  const locale = readCronNoticeLocale();
  const copy = cronNoticeCopy[locale];
  const summary = reason === 'consecutive'
    ? copy.consecutive(CRON_GUARDRAILS.MAX_CONSECUTIVE_FAILURES, disabledNoticeLastError(execution.error, locale))
    : reason === 'budget'
      ? buildBudgetDisabledSummary(definition, execution.error, locale)
      : reason === 'max_runs'
        ? buildMaxRunsDisabledSummary(definition, locale)
        : copy.permanent(disabledNoticeLastError(execution.error, locale));
  try {
    notificationService.notifyTaskComplete(
      {
        sessionId: execution.sessionId ?? '',
        sessionTitle: buildScheduledSessionTitle(locale, definition.name),
        // 停用通知必须带 jobId：无会话执行（如云端 run）的点击落 Cron Center 选中该任务，
        // 那里才有「重新启用」；不带 jobId 时 renderer 的点击是无操作的 dismiss。
        jobId: definition.id,
        summary,
        duration: execution.duration ?? 0,
        toolsUsed: [],
        succeeded: false,
      },
      { force: true }, // 停用必须让用户看见：绕过焦点门
    );
  } catch (err) {
    console.error('[CronService] Failed to send job-disabled notification:', err);
  }
}

/**
 * notifyWhen 安静轮判定（N-CRON-RESTATE-HUMAN-WHEN）：任务带 notifyWhen 判据且本次
 * 成功运行的最终正文没有 <cron_alert> 时，这轮不打扰用户——完成系统通知与通道推送
 * 都跳过（hasAlert 的计算与推送门在 cronService.executeAction；本函数只判 + 留痕）。
 * 仅带 urgencyCriteria 的任务同门（N-CRON-URGENCY-NOTIFY）：结果显式声明 can_wait/fyi
 * 的成功轮同样安静；notifyWhen 与 urgencyCriteria 同设时 notifyWhen 独自决定
 * （hasAlert 只看 alert 标记，urgency 头不参与）。执行本身不受影响：仍 completed、
 * 仍进历史与待过目收件箱。判据未设置的任务恒 false，行为零变化；失败/登录墙通知
 * 走 notifyCronAgentExecution 的失败分支，永不经过本判定（标记只在成功路径打上）。
 */
export function cronNotifyQuietRound(
  action: Pick<AgentAction, 'notifyWhen' | 'urgencyCriteria'>,
  hasAlert: boolean,
  jobId: string,
): boolean {
  if (hasAlert) return false;
  const reason = action.notifyWhen?.trim()
    ? 'notifyWhen not met'
    : action.urgencyCriteria?.trim() ? 'urgency can_wait/fyi' : null;
  if (!reason) return false;
  console.warn(`[CronService] notify suppressed: ${reason} job=${jobId}`);
  return true;
}

/**
 * 定时 agent 任务结束、或本地 shell 任务失败后发送通知。
 * agent action 的通知优先跳到本地会话。没有本地会话的手动失败（含云端执行）、
 * 云端调度不可用和运行时启动超时可用 jobId 跳到自动化中心。
 * 自动失败告警走 noticeGate（jobId+归一化错误 + 1h 冷却）。
 * notifyWhen 未满足的安静成功轮除外（N-CRON-RESTATE-HUMAN-WHEN）：结果带
 * notifySuppressed 标记时跳过完成通知——安静正是用户要的行为。
 * 满足判据的成功轮（N-CRON-RESTATE-HUMAN-WHEN-FU1）正文改用结果里的 alertReason
 * 一句话原因；没有原因的（无 notifyWhen、external-watch、空 alert 标签）保持通用文案。
 */
export function notifyCronAgentExecution(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  noticeGate: CronFailureNoticeGate,
  options?: { manual?: boolean },
): void {
  const shellFailure = definition.action.type === 'shell' && definition.runsOn !== 'cloud'
    && execution.status === 'failed';
  if (!shellFailure && definition.action.type !== 'agent' && definition.action.type !== 'demonstration') return;
  // Shell errors can contain commands, paths and stderr. Use them only for the cooldown key.
  const noticeError = shellFailure ? undefined : execution.error;
  if (!execution.sessionId && !shellFailure) {
    if (execution.status !== 'failed') return;
    const kind = classifyCronFailurePresentation(noticeError).kind;
    if (!options?.manual && kind !== 'cloud_unavailable' && kind !== 'runtime_starting') return;
  }
  // cancelled = 等容量被中断，不是失败，不发失败告警
  // Transport succeeded for an incomplete run. Keep quiet-round and budget rules.
  const succeeded = hasCronRunResult(execution.status);
  if (!succeeded && execution.status !== 'failed') return;
  try {
    if (succeeded && isNotifySuppressedResult(execution.result)) {
      return; // notifyWhen 未满足：本轮不打扰（留痕在 cronNotifyQuietRound）
    }
    // Keep the dedupe key stable if the UI language changes during the cooldown.
    if (!succeeded && !options?.manual
      && !noticeGate.shouldNotify(definition.id, execution.error ?? cronNoticeCopy.zh.unknownError)) {
      console.warn(`[CronService] Job ${definition.id} failure notice suppressed by same-cause cooldown`);
      return;
    }
    const locale = readCronNoticeLocale();
    const copy = cronNoticeCopy[locale];
    const loginWall = parseCronLoginWallStop(noticeError);
    const presentation = !succeeded && !loginWall
      ? classifyCronFailurePresentation(noticeError)
      : undefined;
    // 需处理标记：被拒且无产出的完成轮，正文说没获批准与原因，不带被拒命令原文。
    const permissionDenied = succeeded ? readCronPermissionDenied(execution.result) : undefined;
    const incomplete = definition.runsOn !== 'cloud' && isIncompleteCronExecution(execution);
    const digest = (execution.result as { digest?: unknown } | undefined)?.digest;
    // 模型写的原因（未完成时先摘要原因、再打扰原因）进系统通知前，过与被拒步骤摘要同一套脱敏。
    const digestReason = incomplete ? readCronDigestReason(digest) : undefined;
    const sentence = definition.action.type === 'demonstration' || digestReason === undefined
      ? digestReason : firstCronReasonSentence(digestReason);
    const modelReason = sentence === undefined
      ? readCronAlertReason(execution.result)
      : sentence;
    const result = isCronAgentActionResult(execution.result) ? execution.result : undefined;
    const recorded = succeeded && execution.sessionId && definition.runsOn !== 'cloud'
      && hasRecordedCronAction(definition.id, execution.id, execution.sessionId);
    const confirmedSummary = recorded ? {
      zh: cronRecordedAction.zh.disposition, en: cronRecordedAction.en.disposition,
    } : definition.runsOn !== 'cloud' && !incomplete
      ? result?.memorySaved === true ? CRON_MEMORY_SAVED
        : typeof result?.readFinding === 'string' ? result.readFinding : undefined
      : undefined;
    const summary = succeeded
      ? permissionDenied
        ? buildPermissionDeniedNoticeSummary(permissionDenied, digest)
        : confirmedSummary ?? (modelReason
          ? redactCommandSecrets(modelReason)
          : incomplete ? CRON_RUN_INCOMPLETE_SUMMARY : { zh: cronNoticeCopy.zh.completed, en: cronNoticeCopy.en.completed })
      : presentation
        ? `${copy.failed}${presentation.kind === 'cloud_unavailable'
          ? noticeError ?? copy.unknownError
          : cronFailureNoticeSentence(presentation.kind, locale, presentation)}`
        : undefined;
    notificationService.notifyTaskComplete(
      {
        sessionId: execution.sessionId ?? '',
        sessionTitle: buildScheduledSessionTitle(locale, definition.name),
        jobId: definition.id,
        // Keep the current-language preview for notification observers.
        ...(typeof summary === 'object' ? { summary: summary[locale], localizedSummary: summary } : { summary }),
        duration: !permissionDenied && digestReason !== undefined ? undefined : execution.duration ?? 0,
        toolsUsed: [],
        succeeded,
        ...(incomplete ? { incomplete: true } : {}),
        ...(loginWall ? { code: CRON_LOGIN_WALL_STOP, siteOrigin: loginWall.siteOrigin } : {}),
        ...(presentation
          ? {
              code: CRON_FAILURE_CODE,
              failureKind: presentation.kind,
              ...(presentation.resetAt ? { resetAt: presentation.resetAt } : {}),
              ...(presentation.trustKind ? { trustKind: presentation.trustKind } : {}),
              ...(presentation.folderName ? { folderName: presentation.folderName } : {}),
            }
          : {}),
      },
      {
        force: true,
        urgent: succeeded && isCronAgentResultUrgent(execution.result),
      }, // 后台定时任务完成：绕过焦点门，app 前台/后台都提醒
    );
  } catch (err) {
    console.error('[CronService] notifyAgentExecution failed:', err);
  }
}

/** 停用判定的连败窗口读执行历史库：重启后内存尾部为空，SQLite 才是权威源。 */
export function countPersistedTrailingCronFailures(jobId: string, limit = 100): number {
  return countTrailingCronFailures(loadCronExecutionsByJob(jobId, limit));
}

/**
 * 失败的 agent 运行也要能关联到半成品 cron 会话：executeAction 的 agent 分支
 * 会把 cronSessionId 挂在抛出的 error 上，这里收进执行记录——失败告警的点击
 * 跳转和执行台账都靠它。
 */
export function adoptFailedAgentSession(execution: CronJobExecution, error: unknown): void {
  if (execution.sessionId) return;
  const sessionId = error instanceof Error && 'cronSessionId' in error
    ? (error as Error & { cronSessionId?: unknown }).cronSessionId
    : undefined;
  if (typeof sessionId === 'string' && sessionId) execution.sessionId = sessionId;
}
