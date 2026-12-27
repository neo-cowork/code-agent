import { INTERACTION_TIMEOUTS } from './timeouts';
import { backgroundWakeDeferredNote, backgroundWakeDeferredProgress } from '../i18n/backgroundWakeDeferred';
import {
  MAIL_SEND_BLOCKED_RECEIPTS,
  SESSION_TASK_DELIVERY_FAILURE_MESSAGES,
  type MailSendBlockedBy,
} from '../i18n/sessionTaskDeliveryFailure';

export type { MailSendBlockedBy } from '../i18n/sessionTaskDeliveryFailure';
import {
  SESSION_TASK_CANCELLED_CLOSING_MESSAGES,
  SESSION_TASK_COMMAND_FAILED_LEAD,
  SESSION_TASK_COMMAND_FAILED_SENTENCE,
  SESSION_TASK_OUTCOME_NOT_DONE_MESSAGES,
  SESSION_TASK_OUTCOME_NOT_DONE_WITH_REASON,
  SESSION_TASK_USER_DENIED_MESSAGES,
} from '../i18n/sessionTaskClosingCopy';

/**
 * 后台任务禁止递归调用的指挥台调度工具。
 * 这份拒绝集不决定文字前台工具面；前台只消费 ToolSchema.allowInTextForeground。
 */
export const SESSION_COMMAND_CENTER_TOOL_NAMES = [
  'delegate_task',
  'spawn_agent',
  'steer_task',
  'cancel_task',
  'task_status',
] as const;

/** Foreground brain should route or answer without growing into an execution run. */
export const SESSION_COMMAND_CENTER_BRAIN_MAX_ITERATIONS = 8;

/** File execution and resuming a step-limited turn need room beyond routing. */
const SESSION_COMMAND_CENTER_DELIVERABLE_MAX_ITERATIONS = 30;

// Deliverable nouns only: PPT(X)/PowerPoint/slides/幻灯片/演示稿, XLS(X)/Excel/
// spreadsheet/表格, DOC(X)/Word/document/report/文档/报告, PDF, HTML/webpage/网页.
// Latin boundaries avoid incidental substrings (e.g. “wordpress”, “excellent”).
const FOREGROUND_DELIVERABLE_RE = /\b(?:pptx?|powerpoint|slides?|xlsx?|excel|spreadsheet|docx?|word|document|report|pdf|html|webpage)\b|幻灯片|演示稿|表格|文档|报告|网页/i;

/** Pure per-turn budget policy; continuation is derived from persisted metadata. */
export function resolveForegroundBrainMaxIterations(input: {
  prompt: string;
  lastAssistantStoppedByStepLimit: boolean;
}): number {
  return input.lastAssistantStoppedByStepLimit || FOREGROUND_DELIVERABLE_RE.test(input.prompt)
    ? SESSION_COMMAND_CENTER_DELIVERABLE_MAX_ITERATIONS
    : SESSION_COMMAND_CENTER_BRAIN_MAX_ITERATIONS;
}

/** Hidden task-result wakes get the default foreground budget for inspecting results. */
export const SESSION_COMMAND_CENTER_WAKE_MAX_ITERATIONS = SESSION_COMMAND_CENTER_BRAIN_MAX_ITERATIONS;

/** Deferred foreground wakes surface a durable conversation note after this wait. */
export const BACKGROUND_WAKE_DEFER_NOTICE_MS = 10_000;

/**
 * A wake whose session cannot be loaded for the current owner (login still being restored)
 * is retried on a timer in addition to the auth-change signal. Total load attempts include the first.
 */
export const BACKGROUND_WAKE_OWNER_RETRY_MAX_ATTEMPTS = 6;
export const BACKGROUND_WAKE_OWNER_RETRY_INTERVAL_MS = 5_000;

/**
 * A wake deferred for queued user input re-checks the durable queue on a timer: a row leaves
 * queued/sending (consumed only after its foreground run has already ended, retracted, failed)
 * without any host idle signal. Bounded; session/run idle signals still deliver after the cap.
 */
export const BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS = 1_000;
export const BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS = 60;

/** Keep the task title readable when it is embedded in the deferred-wake conversation note. */
export const BACKGROUND_WAKE_DEFER_TASK_TITLE_MAX_CHARS = 80;

/** Human progress shown while a completed background task is waiting for the foreground turn. */
export const BACKGROUND_WAKE_DEFER_PROGRESS = backgroundWakeDeferredProgress.zh;

export function formatBackgroundWakeDeferredProgress(
  status: keyof typeof BACKGROUND_WAKE_DEFER_PROGRESS,
  language: 'zh' | 'en',
): string {
  return backgroundWakeDeferredProgress[language][status];
}

/** Conversation copy used when a deferred wake reaches the visible-notice cap. */
export function formatBackgroundWakeDeferredNote(
  shortName: string,
  status: keyof typeof BACKGROUND_WAKE_DEFER_PROGRESS,
  language: 'zh' | 'en',
): string {
  return backgroundWakeDeferredNote[language](shortName, status);
}

/**
 * Prevent an autonomous task chain from waking the same conversation forever.
 * A new visible user message resets this counter.
 */
export const MAX_CONSECUTIVE_WAKES = 3;

/**
 * How long a background session-command run may go without an agent event
 * before the slot is failed. Voice does not use this clock.
 */
export const SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS = 30 * 60 * 1_000;

const SESSION_COMMAND_TASK_IDLE_TIMEOUT_ENV = 'CODE_AGENT_SESSION_TASK_IDLE_TIMEOUT_MS';

/** Sole reader of CODE_AGENT_SESSION_TASK_IDLE_TIMEOUT_MS. Invalid values keep the fallback. */
export function resolveSessionCommandTaskIdleTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  fallbackMs = SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS,
): number {
  const raw = env[SESSION_COMMAND_TASK_IDLE_TIMEOUT_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallbackMs;
  return parsed;
}

/**
 * 未答审批最多给一个后台任务续多久：超过后审批豁免停止，空闲回收链照常
 * fail + cancel + 唤醒。默认沿用无人值守停车审批的 24h 兜底数字，不另造魔法数。
 */
export const SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS = INTERACTION_TIMEOUTS.PARKED_APPROVAL;

const SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_ENV = 'CODE_AGENT_SESSION_TASK_APPROVAL_WAIT_CAP_MS';

/** Sole reader of CODE_AGENT_SESSION_TASK_APPROVAL_WAIT_CAP_MS. Invalid values keep the fallback. */
export function resolveSessionCommandTaskApprovalWaitCapMs(
  env: NodeJS.ProcessEnv = process.env,
  fallbackMs = SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS,
): number {
  const raw = env[SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallbackMs;
  return parsed;
}

/**
 * 模型侧任务结果文本（resultText）的预算（code point）。UI/账本仍用 240 字 summary；
 * 前台模型读到的是这份宽松预算——结果在预算内整段送达（含换行），超出走「开头 + 存档指针」
 * （见 commandCenter/taskResultHandback.ts）。SSRF 拒绝提示里的「改走 Bash curl 审批」整句
 * 必须完整到达前台（FB-577）。
 */
export const SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS = 8000;

/** [任务结果] 卡片摘要（metadata.backgroundTaskResult.summary）的封顶，保持用户看到的卡片不变。 */
export const SESSION_COMMAND_TASK_RESULT_CARD_MAX_CHARS = 1500;

/** 规范化任务结果文本：只折叠行内横向空白与 3 个以上空行，保留换行。 */
export function normalizeSessionCommandTaskResultText(value: string | undefined): string | undefined {
  const normalized = value
    ?.replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return normalized || undefined;
}

/**
 * resultText 的单一真源：detail 规范化后封顶；超限保留前缀并显式标注总长。
 * 空 detail 返回 undefined——消费点回落 240 字 summary。按 code point 计数。
 * 后台任务的完整交付路径（超限落存档）见 commandCenter/taskResultHandback.ts。
 */
export function composeSessionCommandTaskResultText(value: string | undefined): string | undefined {
  const normalized = normalizeSessionCommandTaskResultText(value);
  if (!normalized) return undefined;
  const chars = Array.from(normalized);
  if (chars.length <= SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS) return normalized;
  return `${chars.slice(0, SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS).join('')}…(truncated, ${chars.length} chars total)`;
}

/** 成员页「完整产出」用的展示文本封顶（保留换行，供 markdown 渲染）；模型侧 resultText 另走 composeSessionCommandTaskResultText（8000 预算，超限落存档）。 */
const SESSION_COMMAND_TASK_DISPLAY_MAX_CHARS = 8000;

/**
 * 成员页展示文本：保留换行（围栏代码块靠它成立），统一行尾、去首尾空白，按 code point 封顶。
 * 封顶时回退到最近的换行，并在围栏未闭合时补一个闭合围栏，避免页面上出现孤立的 ```。
 */
export function composeSessionCommandTaskDisplayText(value: string | undefined): string | undefined {
  const normalized = value?.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return undefined;
  const chars = Array.from(normalized);
  if (chars.length <= SESSION_COMMAND_TASK_DISPLAY_MAX_CHARS) return normalized;
  let cut = chars.slice(0, SESSION_COMMAND_TASK_DISPLAY_MAX_CHARS).join('');
  const lastNewline = cut.lastIndexOf('\n');
  if (lastNewline > 0) cut = cut.slice(0, lastNewline);
  const fenceCount = (cut.match(/^\s*```/gm) ?? []).length;
  return `${cut}${fenceCount % 2 === 1 ? '\n```' : ''}\n…`;
}

/**
 * [任务结果] 行的状态词（给人读的）：正文里不再露英文机读 token（failed/completed）。
 * metadata.backgroundTaskResult.status 仍保持机器可读原值，渲染端/账本不受影响。
 */
const SESSION_TASK_RESULT_STATUS_WORDS = {
  zh: { completed: '已完成', failed: '已失败', cancelled: '已取消', unverified: '未核实' },
  en: { completed: 'finished', failed: 'failed', cancelled: 'cancelled', unverified: 'not verified' },
} as const;

export type SessionTaskResultStatusWordLocale = keyof typeof SESSION_TASK_RESULT_STATUS_WORDS;

export const formatSessionTaskResultLine = {
  zh: (name: string, status: string, result: string | undefined) => `[任务结果] ${name}｜${status}｜${result}`,
  en: (name: string, status: string, result: string | undefined) => `[Task result] ${name} | ${status} | ${result}`,
};

const UNSAFE_OUTCOME_REASON = /[`$\n]|&&|\|\||;|\bexit(?:ed)?\b|exit code|退出码|stderr|stdout|No such file|Permission denied|COMMAND_FAILED|\b(?:cp|mv|rm|mkdir|cd|ls|cat|sudo|chmod|curl|git|npm|sh|bash)\s|(?:^|[\s("'“「])(?:\/[\w.-]+\/|~\/|[A-Za-z]:\\)/i;
const OUTCOME_REASON_MAX_CHARS = 100;
const CJK_CHAR = /[\u4e00-\u9fff]/;

/**
 * 助手自报的 reason 能不能原样放进折叠那一句：一行、不长、不含命令 / 报错 / 退出码 / 绝对路径，
 * 且语言与界面一致（en 界面不出中文、zh 界面不出整句英文）。不满足就返回 undefined，调用方退回通用句。
 */
export function pickSafeOutcomeReason(
  reason: string | undefined,
  locale: SessionTaskResultStatusWordLocale,
): string | undefined {
  const text = reason?.replace(/\s+/g, ' ').trim().replace(/[。.!！]+$/, '');
  if (!text || text.length > OUTCOME_REASON_MAX_CHARS || UNSAFE_OUTCOME_REASON.test(text)) return undefined;
  return CJK_CHAR.test(text) === (locale === 'zh') ? text : undefined;
}

/** 助手自报没做成（failed / partial）时折叠面上唯一的一句话：哪一步没成 + 怎么办；不含命令、英文报错、退出码或路径。 */
export function formatSessionTaskOutcomeNotDone(
  locale: SessionTaskResultStatusWordLocale,
  status: 'failed' | 'partial',
  reason?: string,
): string {
  const safe = pickSafeOutcomeReason(reason, locale);
  return safe
    ? SESSION_TASK_OUTCOME_NOT_DONE_WITH_REASON[locale][status].replace('{reason}', safe)
    : SESSION_TASK_OUTCOME_NOT_DONE_MESSAGES[locale][status];
}
export function formatSessionTaskUserDenied(locale: SessionTaskResultStatusWordLocale): string {
  return SESSION_TASK_USER_DENIED_MESSAGES[locale];
}

/** True when a cancelled task's detail is the user-declined sentence (either locale). */
export function isSessionTaskUserDeniedDetail(detail: string | undefined): boolean {
  return detail === SESSION_TASK_USER_DENIED_MESSAGES.zh || detail === SESSION_TASK_USER_DENIED_MESSAGES.en;
}

/** Closing line shown under a cancelled card so the chat body agrees with the card status. */
export function formatSessionTaskCancelledClosing(locale: SessionTaskResultStatusWordLocale): string {
  return SESSION_TASK_CANCELLED_CLOSING_MESSAGES[locale];
}

export type SessionTaskDeliveryFailure = keyof typeof SESSION_TASK_DELIVERY_FAILURE_MESSAGES.zh;

/** 后台任务最后一条命令没跑成功：带上命令行与白话原因（路径已按工作区缩短，调用方保证）。 */
export function formatSessionTaskCommandFailed(
  locale: SessionTaskResultStatusWordLocale,
  command: string,
  reason?: string,
): string {
  return SESSION_TASK_COMMAND_FAILED_SENTENCE[locale](SESSION_TASK_COMMAND_FAILED_LEAD[locale], command, reason);
}

/** True when a task_error detail is the command-failed sentence (either locale). */
export function isSessionTaskCommandFailedDetail(detail: string | undefined): boolean {
  return detail !== undefined
    && (detail.startsWith(SESSION_TASK_COMMAND_FAILED_LEAD.zh) || detail.startsWith(SESSION_TASK_COMMAND_FAILED_LEAD.en));
}

/** Accept only registered delivery verdicts from terminal events. */
export function sessionTaskDeliveryFailureCode(reason: unknown): SessionTaskDeliveryFailure | undefined {
  return typeof reason === 'string' && Object.hasOwn(SESSION_TASK_DELIVERY_FAILURE_MESSAGES.zh, reason)
    ? reason as SessionTaskDeliveryFailure
    : undefined;
}

/**
 * The folded sentence for a host verdict. mail_send_blocked has one sentence per MailSendBlockedBy: pass the
 * host-written detail (either locale, possibly behind a hint prefix) to keep its variant in `locale`.
 */
export function formatSessionTaskDeliveryFailure(
  reason: unknown,
  locale: SessionTaskResultStatusWordLocale,
  hostDetail?: string,
): string | undefined {
  const code = sessionTaskDeliveryFailureCode(reason);
  if (!code) return undefined;
  if (code === 'mail_send_blocked' && hostDetail) {
    const by = (Object.keys(MAIL_SEND_BLOCKED_RECEIPTS.zh) as MailSendBlockedBy[]).find((variant) => (
      hostDetail.endsWith(MAIL_SEND_BLOCKED_RECEIPTS.zh[variant]) || hostDetail.endsWith(MAIL_SEND_BLOCKED_RECEIPTS.en[variant])));
    if (by) return MAIL_SEND_BLOCKED_RECEIPTS[locale][by];
  }
  return SESSION_TASK_DELIVERY_FAILURE_MESSAGES[locale][code];
}

/** The mail_send_blocked sentence for who stopped the send (host side, from the gate's marker on the denial). */
export function formatMailSendBlockedReceipt(locale: SessionTaskResultStatusWordLocale, by: MailSendBlockedBy): string {
  return MAIL_SEND_BLOCKED_RECEIPTS[locale][by];
}

export function formatSessionTaskResultStatusWord(
  status: keyof typeof SESSION_TASK_RESULT_STATUS_WORDS[SessionTaskResultStatusWordLocale],
  locale: SessionTaskResultStatusWordLocale,
): string {
  return SESSION_TASK_RESULT_STATUS_WORDS[locale][status];
}

/**
 * task_status 同 turn 去重（N-FIX-BGTASK-STATUS-POLL-TRIPLE-CARDS-REST1）：
 * 派活后模型常在几秒内连查 2-3 次 task_status，每次全量回答都重画一张「进行中」卡片。
 * 按会话保存「上次回答签名 + 下发时的 turnId」，同 turn 且签名未变时改回一句短提示。
 * 这里只放条目上限（超限按最旧淘汰）与短提示固定句；签名口径在
 * src/host/tools/modules/commandCenter/taskStatusDedupe.ts。
 */
export const TASK_STATUS_DEDUPE_MAX_SESSIONS = 64;

/** 签名未变时 task_status 回给模型的固定短提示；标识符行由 helper 按全量口径追加。 */
// Status deduplication sends this exact response to the model.
const taskStatusUnchangedText = { zh: '任务状态与上次查询一致，没有新变化；任务完成时会自动通知你，无需再次调用 task_status，也不要估算剩余完成时间。' } as const;
export const TASK_STATUS_UNCHANGED_HINT = taskStatusUnchangedText.zh;

/**
 * 未答「任务已满」回执（卡超时、被取消、没处显示时宿主落的那条「请回复排队」）：用户照回执
 * 回「排队」时，模型路径的 queue_when_full 才有账可认（见
 * src/host/tools/modules/commandCenter/overflowQueueChoice.ts）。有会话数上限和每会话条数上限，
 * 超限丢最旧。
 */
export const OVERFLOW_RECEIPT_MAX_SESSIONS = 64;
export const OVERFLOW_RECEIPTS_PER_SESSION = 8;
/** 用户针对「任务已满」回执打字回「排队」时的整句字符上限；超长直接判非排队回复，不进正则。 */
export const OVERFLOW_QUEUE_REPLY_MAX_CHARS = 80;

/**
 * 去重提示里子代理行的标题宽度；与 backgroundSubagentTaskRows 全量行的截断宽度同值，
 * 提示行与全量行不出现两个名字。该处常量未导出，这里只能同值另立，改动须同步。
 */
export const TASK_STATUS_HINT_TITLE_MAX_CHARS = 30;

/**
 * 判据单一真源：本轮是否套用指挥台 brain。
 *
 * 桌面（agentAppService）和 web（routes/agent.ts）两条路各自把工具面/迭代上限/系统上下文
 * 装配进**不同形状**的配置对象（AppServiceRunOptions vs AgentConfig），装配代码没法共用；
 * 但**判据**必须只有一份，否则改一处漏一处——本仓已两次栽在「修了桌面漏了 web」。
 */
export function isSessionCommandCenterTurn(input: {
  prompt: string;
  hasGoal: boolean;
}): boolean {
  return !input.hasGoal && !input.prompt.trimStart().startsWith('/');
}

/** 「用户有没有要求过先批准」的快模型判断。超时或内容过长就沿用前台模型标的。 */
export const APPROVAL_REQUEST_JUDGE = {
  TIMEOUT_MS: 10_000,
  MAX_TOKENS: 512,
  MAX_PROMPT_CHARS: 60_000,
} as const;

/** 「这件后台任务是不是 PPT 样张 / 选定风格后的合成」的快模型判断。超时或没答上来就沿用前台模型写的计划。 */
export const PPT_STEP_JUDGE = {
  TIMEOUT_MS: 10_000,
  MAX_TOKENS: 512,
  MAX_FIELD_CHARS: 6_000,
} as const;

/** 合成好的 PPT 由宿主直接回复，这条回复的 id。会话据此认出它就是该任务的完成汇报，不再补一份任务自己的报告。 */
export const pptComposedReplyId = (taskId: string): string => `session-ppt-composed-${taskId}`;
