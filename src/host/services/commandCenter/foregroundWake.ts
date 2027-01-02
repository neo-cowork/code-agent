import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { stripCardToolCallMarkup } from '../../../shared/modelMarkupStrip';
import { normalizeBackgroundTaskReportText } from './backgroundTaskReportCleanup';
import { findMissingRequestedOutputsOnDisk, requestedOutputs } from '../../agent/runtime/requestedOutputs';
import { hasUserDeclinedBackground } from '../../agent/runtime/toolRunPolicy';
import { composedDeck, pptSampleReport } from './pptSample';
import { undeliveredByTask } from './undeliveredByTask';
import type { AgentEvent, Message, TaskProgressData } from '../../../shared/contract';
import type { SystemEventMessageMetadata } from '../../../shared/contract/systemEventRegistry';
import {
  BACKGROUND_WAKE_DEFER_NOTICE_MS,
  BACKGROUND_WAKE_DEFER_TASK_TITLE_MAX_CHARS,
  BACKGROUND_WAKE_OWNER_RETRY_INTERVAL_MS,
  BACKGROUND_WAKE_OWNER_RETRY_MAX_ATTEMPTS,
  BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS,
  BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS,
  formatBackgroundWakeDeferredNote,
  formatBackgroundWakeDeferredProgress,
  MAX_CONSECUTIVE_WAKES,
  SESSION_COMMAND_CENTER_WAKE_MAX_ITERATIONS,
} from '../../../shared/constants/sessionCommandCenter';
import type { AgentOrchestrator } from '../../agent/agentOrchestrator';
import { classifyError } from '../../model/errorClassifier';
import { isSessionNotAccessibleError } from './sessionAccessRetry';
import type { AgentRunOptions } from '../../research/types';
import { getPermissionModeManager } from '../../permissions/modes';
import { getTaskManager } from '../../task/TaskManager';
import { releaseFailedChildWithoutWake } from '../../session/backgroundSettlementHold';
import { withBackgroundCompletionWake } from '../../task/backgroundCompletionWakeScope';
import { moveWithheldCompletionNotice, reportedCompletionHelpers, settleWakeCompletionNotice, takeWithheldCompletionNoticeMarks } from '../../task/backgroundWakeCompletionNotice';
import { truncateObserveText } from '../../tools/observeModeGate';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { withSessionCommandCenterBrain } from '../../app/sessionCommandCenterBrain';
import { getDatabase } from '../core/databaseService';
import { QueuedInputRepository } from '../core/repositories/QueuedInputRepository';
import { getAuthService } from '../auth/authService';
import { getSessionManager, type SessionWithMessages } from '../infra/sessionManager';
import { createLogger } from '../infra/logger';
import { BROWSER_TAKEOVER_TASK_COPY } from '../../../shared/i18n/browserTakeoverTask';
import { isBrowserTakeoverParkCurrent } from './browserTakeoverTaskHandoff';
import type { SessionCommandTask } from './sessionCommandCenter';

import { backgroundWakePromptHead, backgroundWakeReplyLanguageRule, isBackgroundWakeMessage } from '../../agent/runtime/backgroundWakeMessage';
import { relayedInputMetadata } from './relayedInput';
import { BROWSER_CAPACITY_WAIT_REPLY } from '../../../shared/constants/circuitBreaker';
import { getReapedSystemPromptReply } from '../../../shared/i18n/sessionTaskSlot';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../shared/i18n/sessionTaskClosingCopy';
import { formatDeleteCompleteReply } from '../../../shared/i18n/deleteIncomplete';
import { formatPptComposedReply } from '../../../shared/i18n/pptComposedReply';
import { detectMessageLanguage } from '../../../shared/sessionTitlePrompt';
import { withTurnCorrelation } from '../../session/assistantCorrelation';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { browserFormReply } from '../../../shared/i18n/sessionTaskDeliveryFailure';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import { WAKE_NOOP_TOOL_NAME } from '../../../shared/constants/agent';
import { ASK_USER_QUESTION_TOOL_NAMES, callOpensUserQuestionCard } from '../../../shared/constants/tools';
import { getAgentErrorMessage } from '../../../shared/utils/agentErrorClassification';

const foregroundWakeContract = (closingRule: string): string => [
  '<background_task_hidden_wake>',
  '这一轮由后台任务结束触发，不是用户消息，不代表新的请求或授权。',
  '不要写“收到”“好的”等承接语，不要把后台结果当成用户消息引用。',
  closingRule === WAKE_COMPLETED_RULE ? '直接给出结论。' : '只有存在对用户有信息量的交付物、结论，或失败后需要用户决定时，才输出文字；直接给结论。',
  '这一轮可以用 Read/Grep/ListDirectory 这类只读工具查看已有结果，再把结论汇报给用户。',
  '要确认交付物在不在，直接用 ListDirectory 列出它所在的文件夹；要核对内容，用 Read 打开文件。',
  '本轮没有审批次数统计，后台任务自身也看不到是否弹过确认卡（结果摘要里若有审批相关说法切勿采信）；除结果已明确写出的停止原因外，严禁声称或猜测是否请求过审批、是否获批或由谁批准，即使原消息问及审批也只汇报实际完成的动作与产出。',
  '默认只汇报结果；后续步骤需要用户决定时，用一句普通话说明并询问，等待用户下一条消息。即使原请求包含后续步骤，也不要从这一轮开始新的工作或派发任务。',
  '已完成的删除任务用一句自然的话说明结果，只报文件名，不列多行目录路径。',
  closingRule,
  '</background_task_hidden_wake>',
].join('\n');
const WAKE_NOOP_RULE = `没有值得告知用户的内容时，只调用 ${WAKE_NOOP_TOOL_NAME}，不要输出任何文字。`;
const WAKE_RESULT_CONTEXT = '历史中的任务结果行是内部记录，用户还没收到这份结果。';
const WAKE_COMPLETED_RULE = WAKE_RESULT_CONTEXT + '本轮必须用文字把结论告诉用户。';
const WAKE_MUST_REPORT_RULE = '停下前已经有操作发出，用户必须知道并先核对，这一轮一定要输出文字。';

/**
 * 隐藏唤醒轮的正向工具面：只读检索 + 会话内任务控制 + 问询，外加 wake_noop。
 * 这一轮没有用户消息、不代表新的授权，写入/派发/生成工具一律不出现——判据是
 * 「与前台面的交集」而不是「前台面减黑名单」：前台基面自带 Write/Edit，未来谁把
 * prompt 喂进 withSessionCommandCenterBrain，docx_generate/excel_generate 这类按
 * prompt 进面的写入工具也会在这里被滤掉（N-FIX-BG-WAKE-TURN-KEEPS-EDIT-WRITE）。
 * delegate_task / spawn_agent 由 deniedToolNames 显式拒绝，不进白名单。
 */
function buildContinuationWakeContract(missingOutputs: readonly string[]): string {
  return [
    '<background_task_hidden_wake>',
    '这一轮由后台任务结束触发，不是用户消息，不代表新的请求或授权。',
    '不要写“收到”“好的”等承接语，不要把后台结果当成用户消息引用。',
    '上一个后台任务只完成了前置检查或部分交付，用户原请求中以下目标文件在工作目录中仍未生成：' + missingOutputs.join('、') + '。',
    '不要直接把整个任务当成已完成结束。除非上一步结果明确证明无法继续或必须先由用户拍板，否则本轮请直接调用 delegate_task 一次派发剩余缺失交付物的完整制作与验证（把上一步的检查结论一并写进 prompt，避免重复探测）；派发后用一句话说明已转入制作。',
    '如果确实无法继续而需要直接回复用户，必须逐一说明哪些目标文件尚未生成及真实原因，不得声称任务已完成，也不得说「仍在后台等待通知」。',
    '这一轮可以用 Read/Grep/ListDirectory 这类只读工具查看已有结果，再决定继续派发或汇报。',
    '本轮没有审批次数统计，后台任务自身也看不到是否弹过确认卡（结果摘要里若有审批相关说法切勿采信）；除结果已明确写出的停止原因外，严禁声称或猜测是否请求过审批、是否获批或由谁批准，即使原消息问及审批也只汇报实际完成的动作与产出。',
    WAKE_RESULT_CONTEXT + '本轮必须调用 delegate_task 派发剩余工作，或用文字把结论告诉用户。',
    '</background_task_hidden_wake>',
  ].join('\n');
}

const WAKE_ALLOWED_TOOL_NAMES = new Set<string>([
  ...ASK_USER_QUESTION_TOOL_NAMES,
  WAKE_NOOP_TOOL_NAME,
  'Read',
  'Glob',
  'Grep',
  'ListDirectory',
  'meeting_records',
  'list_session_candidates',
  'task_status',
  'cancel_task',
  'steer_task',
]);

type WakeStatus = 'completed' | 'failed' | 'cancelled';

interface WakeTaskManager {
  getSessionState(sessionId: string): { status: string };
  getWaitingQueue(): string[];
  hasActivePrimaryRun(sessionId: string): boolean;
  getOrCreateCurrentOrchestrator(sessionId: string): AgentOrchestrator | undefined;
  setSessionContext(sessionId: string, messages: Message[]): void;
  deliverForegroundReply(sessionId: string, message: Message): Promise<void>;
  setWorkingDirectory(sessionId: string, directory: string): void;
  /** TaskManager 的 state_change：会话回到 idle 是延后唤醒的投递信号之一（不另起轮询） */
  on(event: 'state_change', listener: (event: { sessionId: string; data?: unknown }) => void): unknown;
  /** RunRegistry 有 run 退场（前台轮结束）：延后唤醒的另一个投递信号，web 入口的轮不经 state_change */
  onRunIdle(listener: () => void): unknown;
  /** 注入与前台 orchestrator 相同的 agent-event 广播链。 */
  emitAgentEventForSession(sessionId: string, event: AgentEvent): void;
  /** 前台轮的后续 progress 会覆盖推迟说明；旁听后在同一节拍补回。 */
  observeAgentEvents(
    observer: (sessionId: string, event: AgentEvent, taskId?: string) => void,
  ): () => void;
  /** The wake turn's own completion notice is handled after sendMessage resolves. */
  whenAgentEventsSettled?(sessionId: string): Promise<void>;
}

interface WakeLogger {
  info(message: string, details?: unknown): void;
  warn(message: string, details?: unknown): void;
}

export interface ForegroundWakeDependencies {
  getTaskManager(): WakeTaskManager;
  loadSession(sessionId: string): Promise<SessionWithMessages | null>;
  hasQueuedUserInput(sessionId: string): boolean;
  isVoiceSession(sessionId: string): boolean;
  /** 唤醒轮失败时给用户的一句人话（任务结果本身已由 projectTerminalResult 落在会话里） */
  recordWakeFailureNote(
    sessionId: string,
    content: string,
    detail: NonNullable<NonNullable<Message['metadata']>['backgroundWakeFailed']>,
  ): Promise<void>;
  /** 唤醒推迟超过上限时给用户的一句不打断说明。 */
  recordWakeDeferredNote(
    sessionId: string,
    content: string,
    detail: NonNullable<NonNullable<Message['metadata']>['backgroundWakeDeferred']>,
  ): Promise<void>;
  /** 可注入的计时器，避免单测真等待。 */
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  /** 登录态恢复期间会话按 owner 过滤读不到：当前是否已有登录用户（仅用于日志区分原因）。 */
  isOwnerSignedIn?(): boolean;
  /** 订阅登录态变化；返回取消订阅函数。 */
  subscribeAuthChange?(callback: (signedIn: boolean) => void): () => void;
  logger: WakeLogger;
}

interface ConsecutiveWakeState {
  lastVisibleUserMessageId: string | null;
  count: number;
}

type DeferredWakeStatus = Extract<WakeStatus, 'completed' | 'failed'>;

interface PendingWake {
  task: SessionCommandTask;
  status: DeferredWakeStatus;
  noticeTimer: unknown | null;
  noticeEmitted: boolean;
  flushing: boolean;
  /** 会话对当前 owner 不可读（登录恢复中）已尝试加载的次数；0 = 不在等 owner */
  ownerLoadAttempts: number;
  ownerRetryTimer: unknown | null;
  /** 因排队用户输入推迟后的队列复查计时器与连续复查次数（排队行出队不发宿主空闲信号） */
  queuedInputRecheckTimer: unknown | null;
  queuedInputRechecks: number;
}

const logger = createLogger('ForegroundWake');

function hasQueuedUserInput(sessionId: string): boolean {
  try {
    const db = getDatabase().getDb();
    if (!db) {
      logger.warn('Foreground wake skipped: queued-input database unavailable', { sessionId });
      return true;
    }
    const repository = new QueuedInputRepository(db);
    return repository.listBySession(sessionId, 'queued').length > 0
      || repository.listBySession(sessionId, 'sending').length > 0;
  } catch (error) {
    logger.warn('Foreground wake skipped: queued-input state unavailable', {
      sessionId,
      message: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}

export function formatBackgroundWakeFailureNote(
  shortName: string,
  reason: NonNullable<NonNullable<Message['metadata']>['backgroundWakeFailed']>['reason'],
): string {
  if (reason === 'owner_missing') {
    return `后台任务「${shortName}」已结束；自动汇报这一步没能完成，恢复原账号登录后可查看任务结果，也可以直接问我。`;
  }
  if (reason === 'rate_limited') {
    return `后台任务「${shortName}」已结束；模型服务暂时限流，自动汇报没能完成。任务结果在后台任务面板里可以查看，稍后也可以直接问我。`;
  }
  if (reason === 'max_iterations') {
    return `后台任务「${shortName}」已结束；自动汇报用完了可用步骤，没能完成。任务结果在后台任务面板里可以查看，也可以直接问我。`;
  }
  return `后台任务「${shortName}」已结束；自动汇报没能完成。任务结果在后台任务面板里可以查看，也可以直接问我。`;
}

export async function recordBackgroundWakeFailureNote(
  sessionId: string,
  content: string,
  detail: NonNullable<NonNullable<Message['metadata']>['backgroundWakeFailed']>,
): Promise<void> {
  // 必须带登记键：渲染端按 systemEventRegistry 放行，无 metadata 的 system 消息一律被投影层跳过
  const message: Message = {
    id: `session-wake-note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role: 'system',
    content,
    timestamp: Date.now(),
    metadata: { backgroundWakeFailed: detail } satisfies SystemEventMessageMetadata,
  };
  await getSessionManager().addMessageToSession(sessionId, message);
  // 在线会话立即可见（该 system 'message' 事件只广播、不会被 TaskManager 二次落库）
  getTaskManager().emitAgentEventForSession(sessionId, { type: 'message', data: message });
}

const defaultDependencies: ForegroundWakeDependencies = {
  getTaskManager,
  loadSession: async (sessionId) => {
    const session = await getSessionManager().getSession(sessionId, Number.MAX_SAFE_INTEGER);
    if (!session) return null;
    // Cached sessions can be sliced by a default 30-row read when background meta rows
    // outnumber visible messageCount; load full DB history so wake keeps the user request.
    const messages = getDatabase().getRecentMessages(sessionId, Number.MAX_SAFE_INTEGER);
    return Array.isArray(messages) && messages.length > session.messages.length
      ? { ...session, messages }
      : session;
  },
  hasQueuedUserInput,
  isVoiceSession: (sessionId) => getPermissionModeManager().isLiveVoiceSession(sessionId),
  recordWakeFailureNote: recordBackgroundWakeFailureNote,
  recordWakeDeferredNote: async (sessionId, content, detail) => {
    const message: Message = {
      id: `session-wake-deferred-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'system',
      content,
      timestamp: Date.now(),
      metadata: { backgroundWakeDeferred: detail } satisfies SystemEventMessageMetadata,
    };
    await getSessionManager().addMessageToSession(sessionId, message);
    getTaskManager().emitAgentEventForSession(sessionId, { type: 'message', data: message });
  },
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  isOwnerSignedIn: () => getAuthService().getCurrentUser() !== null,
  subscribeAuthChange: (callback) => getAuthService().addAuthChangeCallback((user) => callback(user !== null)),
  logger,
};

function latestVisibleUserMessageId(messages: Message[]): string | null {
  return [...messages]
    .reverse()
    .find((message) => message.role === 'user' && !message.isMeta)
    ?.id ?? null;
}

function wakePrompt(task: SessionCommandTask, status: Extract<WakeStatus, 'completed' | 'failed'>, replyLocale: 'zh' | 'en'): string {
  const outcome = status === 'completed' ? '完成' : '失败';
  // 用户绕过团长直接给这个任务补过话（N-SUBAGENT-INPUT）：收工汇总要知道，免得漏掉用户改过的要求
  const supplement = task.userInputCount ? `期间用户直接给它补了 ${task.userInputCount} 句。` : '';
  // resultText 优先：240 字 summary 会截断「改走 Bash curl 审批」这类可执行提示（FB-577）
  const resultText = (task.resultText ?? task.summary ?? task.detail ?? '无摘要')
    + (status === 'completed' ? pptSampleReport(task) : '');
  // 宿主判了失败（如写文件没成功），摘要却是任务自己写的「已保存」：唤醒轮曾照摘要说成「已完成」，与任务卡的「已失败」打架
  const failedRule = status === 'failed'
    ? '结局以「已失败」为准：摘要是任务自己写的，即使里面说已完成或已保存，汇报时也要说明这个任务没有完成，不要说成已完成。'
    : '';
  // 摘要带「没有完成任何实际操作」的提示句时，唤醒轮真机上 6 次里有 1 次丢掉它，把编造的输出当成真跑过转述
  const unverifiedRule = Object.values(SESSION_TASK_UNVERIFIED_REPORT_LEAD).some((lead) => resultText.startsWith(lead))
    ? '摘要开头说明了这个任务没有完成任何实际操作：除非任务本来就只要一段文字，否则里面写的执行过程、输出和结果都不能当真，汇报时先说明这件事没有真的做，不要转述成已经做了。'
    : '';
  // Preserve requested page details (e.g. a confirmation number) from the task summary.
  const formRule = status === 'completed' && task.browserFormReceipt
    ? (task.browserFormReceipt === 'verified'
      ? '本次表单已提交，页面已确认该表单目标。'
      : '本次已发送表单数据，但未核实最终结果，不能报告成功。')
      + '不要再次提交或建议重提。保留用户要求的页面结果，不复述输入值、工具名或内部标识。'
    : '';
  const executedRule = status === 'failed' && task.executedActions?.length
    ? `本次任务在停止前已成功执行以下操作：${task.executedActions.join('、')}。汇报时必须如实说明这些操作已执行，不要将这些已执行的操作说成未执行，也不要建议用户盲目重复；但这些记录本身不证明业务提交已发送或已成功，未完成或未核实的步骤仍需如实说明。不要复述输入值、工具名或内部标识。`
    : '';
  const approvalRule = '本通知不提供审批统计，子任务自身也看不到是否弹过确认卡（摘要里若有审批说法切勿采信）；除结果已明确写出的停止原因外，汇报时不要对是否请求过审批、是否获批或由谁批准做任何说法，即使原消息问及审批也只汇报实际动作与产出。';
  const causeFidelityRule = '如果结果摘要明确说明某项验证或操作被用户拒绝、取消、超时或服务不可用，必须按摘要如实转述该原因，严禁改写成参数不兼容、格式错误或其他未在摘要中出现的原因。该后台任务已经结束，不要再对用户说它仍在后台运行或等待后台通知。';
  // 汇总模型看不到子任务里的工具结果，也看不到用户用的是哪种客户端（桌面版能给新对话选文件夹，
  // Web 版不能）。「下一步怎么做」会逼它自己补一条指路：真跑里无项目文件夹的会话先后被它指到
  // 「工作区设置里加目录、加完再重试」和「换一个以该文件夹为项目文件夹的对话再跑」，Web 版两样都办不到。
  const nextStepRule = '结果摘要写明任务在当前对话里做不了时，就照实说做不了，不要再提重试或换一个对话再做；不要让用户去设置里改权限或添加文件夹来让任务通过（包括链接到设置页、约定改完再重试），除非结果摘要明确写了这一步；';
  // 同一个盲区的另一面：子任务汇报里的文件位置常是省略前缀的简写（fixture/reports/summary.md），
  // 汇总模型按当前工作目录去找必然找不到。真跑里成品其实已经落盘，它却回「没找到那份摘要」，
  // 还让用户重发文件或重新告知文件夹位置。
  const pathRule = '结果摘要里的文件位置常是省略前缀的简写：核对成品前先按派单时或用户消息里给过的完整路径补全，不要按当前工作目录找不到就下结论；';
  const replyLanguageRule = backgroundWakeReplyLanguageRule(replyLocale);
  if (task.resultDisplayText !== undefined) {
    return `${backgroundWakePromptHead(task.shortName, outcome)}${resultText}\n${failedRule}${unverifiedRule}${supplement}${formRule}${executedRule}${approvalRule}${causeFidelityRule}\n${replyLanguageRule}`;
  }
  return `${backgroundWakePromptHead(task.shortName, outcome)}${resultText}。${failedRule}${unverifiedRule}${supplement}${formRule}${executedRule}${approvalRule}${causeFidelityRule}没有成功时，只说哪一步没做成、下一步怎么做，用用户的语言；${nextStepRule}${pathRule}不要写退出码，也不要照抄英文报错原文。用户自己写过的命令可以点名。汇报时不要原样引用 agent_ 开头的内部编号，也不要写带这类编号的临时目录路径；改动在分支里时只写分支名。\n${replyLanguageRule}`;
}

export function createForegroundWake(
  dependencies: ForegroundWakeDependencies = defaultDependencies,
): (task: SessionCommandTask, status: WakeStatus) => Promise<void> {
  const consecutiveBySession = new Map<string, ConsecutiveWakeState>();
  const inFlightSessions = new Set<string>();
  // 每会话只记最新一次被推迟的唤醒；会话回到 idle（或在途唤醒结束）时投递一次
  const pendingBySession = new Map<string, PendingWake>();
  let listenersInstalled = false;

  let unsubscribeAuth: (() => void) | null = null;

  const clearOwnerRetryTimer = (pending: PendingWake): void => {
    if (pending.ownerRetryTimer === null) return;
    dependencies.clearTimeout(pending.ownerRetryTimer);
    pending.ownerRetryTimer = null;
  };

  const clearPendingTimer = (pending: PendingWake): void => {
    clearOwnerRetryTimer(pending);
    if (pending.queuedInputRecheckTimer !== null) {
      dependencies.clearTimeout(pending.queuedInputRecheckTimer);
      pending.queuedInputRecheckTimer = null;
    }
    if (pending.noticeTimer === null) return;
    dependencies.clearTimeout(pending.noticeTimer);
    pending.noticeTimer = null;
  };

  // 没有任何唤醒还在等 owner 时取消登录态订阅，避免泄漏
  const syncAuthSubscription = (): void => {
    if (!unsubscribeAuth) return;
    for (const candidate of pendingBySession.values()) {
      if (candidate.ownerLoadAttempts > 0) return;
    }
    unsubscribeAuth();
    unsubscribeAuth = null;
  };

  const dropPending = (pending: PendingWake): void => {
    if (pendingBySession.get(pending.task.sessionId) === pending) {
      pendingBySession.delete(pending.task.sessionId);
    }
    pending.flushing = false;
    pending.ownerLoadAttempts = 0;
    clearPendingTimer(pending);
    syncAuthSubscription();
  };

  const emitDeferredProgress = (
    manager: WakeTaskManager,
    pending: PendingWake,
    base?: TaskProgressData,
  ): void => {
    manager.emitAgentEventForSession(pending.task.sessionId, {
      type: 'task_progress',
      data: {
        turnId: `background-wake-deferred-${pending.task.id}`,
        phase: 'thinking',
        ...base,
        step: formatBackgroundWakeDeferredProgress(pending.status, getHostUiLocale()),
      },
    });
  };

  const armDeferredNotice = (pending: PendingWake): void => {
    if (pending.noticeEmitted || pending.noticeTimer !== null) return;
    pending.noticeTimer = dependencies.setTimeout(() => {
      if (pendingBySession.get(pending.task.sessionId) !== pending || pending.noticeEmitted) return;
      pending.noticeTimer = null;
      pending.noticeEmitted = true;
      const deferredTitle = truncateObserveText(pending.task.title, BACKGROUND_WAKE_DEFER_TASK_TITLE_MAX_CHARS);
      void dependencies.recordWakeDeferredNote(
        pending.task.sessionId,
        formatBackgroundWakeDeferredNote(
          deferredTitle,
          pending.status,
          getHostUiLocale(),
        ),
        { taskId: pending.task.id, outcome: pending.status, title: deferredTitle },
      ).catch((error) => {
        dependencies.logger.warn('Foreground wake deferred note not recorded', {
          sessionId: pending.task.sessionId,
          taskId: pending.task.id,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }, BACKGROUND_WAKE_DEFER_NOTICE_MS);
  };

  const defer = (
    manager: WakeTaskManager,
    task: SessionCommandTask,
    status: DeferredWakeStatus,
    reason: string,
    details?: Record<string, unknown>,
    resumedPending?: PendingWake,
  ): void => {
    const existing = pendingBySession.get(task.sessionId);
    let pending: PendingWake;
    if (existing?.task.id === task.id) {
      if (resumedPending && resumedPending !== existing) clearPendingTimer(resumedPending);
      pending = existing;
      pending.task = task;
      pending.status = status;
      pending.flushing = false;
    } else if (resumedPending && existing && existing !== resumedPending) {
      // flush 等待 loadSession 时可能已来了更新的结果；保留「最新一次」的既有语义。
      clearPendingTimer(resumedPending);
      resumedPending.flushing = false;
      moveWithheldCompletionNotice(task.id, existing.task.id, status === 'completed' ? task.shortName : undefined);
      pending = existing;
    } else {
      if (existing) {
        dropPending(existing);
        releaseFailedChildWithoutWake(existing.task.sessionId, existing.task.id);
        moveWithheldCompletionNotice(existing.task.id, task.id, existing.status === 'completed' ? existing.task.shortName : undefined);
      }
      pending = resumedPending ?? {
        task,
        status,
        noticeTimer: null,
        noticeEmitted: false,
        flushing: false,
        ownerLoadAttempts: 0,
        ownerRetryTimer: null,
        queuedInputRecheckTimer: null,
        queuedInputRechecks: 0,
      };
      pending.task = task;
      pending.status = status;
      pending.flushing = false;
      pendingBySession.set(task.sessionId, pending);
    }
    armDeferredNotice(pending);
    emitDeferredProgress(manager, pending);
    dependencies.logger.info(`Foreground wake deferred: ${reason}`, {
      sessionId: task.sessionId,
      taskId: task.id,
      ...details,
    });
    if (listenersInstalled) return;
    listenersInstalled = true;
    manager.on('state_change', (event) => {
      if ((event.data as { status?: unknown } | undefined)?.status !== 'idle') return;
      flushPending(event.sessionId);
    });
    manager.onRunIdle(() => {
      for (const sessionId of [...pendingBySession.keys()]) {
        if (manager.hasActivePrimaryRun(sessionId)) continue;
        // 退场通知发生在 orchestrator 清 agentLoop 之前的同一同步段，放到微任务再检查 isProcessing
        queueMicrotask(() => flushPending(sessionId));
      }
    });
    manager.observeAgentEvents((sessionId, event, taskId) => {
      if (taskId || event.type !== 'task_progress') return;
      const pendingWake = pendingBySession.get(sessionId);
      if (!pendingWake) return;
      const progress = event.data as TaskProgressData;
      // A locale change must not cause a previously emitted deferred step to loop.
      if (progress.step === formatBackgroundWakeDeferredProgress(pendingWake.status, 'zh')
        || progress.step === formatBackgroundWakeDeferredProgress(pendingWake.status, 'en')) return;
      // 真实前台进度（工具/百分比/生成/失败）优先原样放行；只替换无工具信息的「分析请求中」文案
      const hasForegroundDetail = progress.phase !== 'thinking'
        || progress.tool !== undefined || progress.toolIndex !== undefined
        || progress.toolTotal !== undefined || progress.progress !== undefined
        || progress.target !== undefined;
      if (hasForegroundDetail) return;
      emitDeferredProgress(manager, pendingWake, progress);
    });
  };

  // 会话对当前 owner 读不到（登录恢复中 owner 为空）：留在 pending 里，等登录态变化或定时重试。
  // 重投仍走按 owner 过滤的 loadSession，换了别的账号登录读不到就不会投进去。
  const deferUntilSessionAccessible = async (
    manager: WakeTaskManager,
    task: SessionCommandTask,
    status: DeferredWakeStatus,
    pending: PendingWake | undefined,
  ): Promise<boolean> => {
    const sessionId = task.sessionId;
    const attempts = (pending?.task.id === task.id ? pending.ownerLoadAttempts : 0) + 1;
    const ownerSignedIn = dependencies.isOwnerSignedIn?.() ?? false;
    if (attempts >= BACKGROUND_WAKE_OWNER_RETRY_MAX_ATTEMPTS) {
      dependencies.logger.warn('Foreground wake dropped: session not accessible for current owner after retries', {
        reason: 'session_not_accessible_retries_exhausted',
        sessionId,
        taskId: task.id,
        ownerSignedIn,
        attempts,
      });
      await dependencies.recordWakeFailureNote(
        sessionId,
        formatBackgroundWakeFailureNote(task.shortName, 'owner_missing'),
        { taskId: task.id, reason: 'owner_missing', title: task.shortName },
      ).catch((noteError) => {
        dependencies.logger.warn('Foreground wake failure note not recorded', {
          reason: 'session_not_accessible_retries_exhausted',
          sessionId,
          taskId: task.id,
          message: noteError instanceof Error ? noteError.message : String(noteError),
        });
      });
      return false;
    }
    dependencies.logger.warn('Foreground wake waiting: session not accessible for current owner', {
      reason: 'session_not_accessible_for_current_owner',
      sessionId,
      taskId: task.id,
      ownerSignedIn,
      attempts,
    });
    defer(manager, task, status, 'session not accessible for current owner', { attempts }, pending);
    const stored = pendingBySession.get(sessionId);
    if (stored?.task.id !== task.id) return false;
    stored.ownerLoadAttempts = attempts;
    clearOwnerRetryTimer(stored);
    stored.ownerRetryTimer = dependencies.setTimeout(() => {
      stored.ownerRetryTimer = null;
      if (pendingBySession.get(sessionId) === stored) flushPending(sessionId);
    }, BACKGROUND_WAKE_OWNER_RETRY_INTERVAL_MS);
    if (!unsubscribeAuth && dependencies.subscribeAuthChange) {
      unsubscribeAuth = dependencies.subscribeAuthChange((signedIn) => {
        if (!signedIn) return;
        for (const [waitingSessionId, waiting] of [...pendingBySession]) {
          if (waiting.ownerLoadAttempts > 0) flushPending(waitingSessionId);
        }
      });
    }
    return true;
  };

  // 排队行离开 queued/sending 不发宿主空闲信号：web drain 在前台轮退场（run idle 已投递过）之后才
  // markConsumed，撤回/发送失败也一样。只靠 idle 投递会在这个窗口里永远错过，所以定时复查队列，清空即投递。
  const armQueuedInputRecheck = (pending: PendingWake): void => {
    pending.queuedInputRechecks = 0;
    if (pending.queuedInputRecheckTimer !== null) return;
    const schedule = (): void => {
      pending.queuedInputRecheckTimer = dependencies.setTimeout(() => {
        pending.queuedInputRecheckTimer = null;
        const sessionId = pending.task.sessionId;
        if (pendingBySession.get(sessionId) !== pending) return;
        if (!dependencies.hasQueuedUserInput(sessionId)) {
          flushPending(sessionId);
          return;
        }
        pending.queuedInputRechecks += 1;
        if (pending.queuedInputRechecks < BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS) {
          schedule();
          return;
        }
        dependencies.logger.warn('Foreground wake waiting: queued user input still pending after rechecks', {
          reason: 'queued_input_recheck_exhausted',
          sessionId,
          taskId: pending.task.id,
          attempts: pending.queuedInputRechecks,
        });
      }, BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS);
    };
    schedule();
  };

  const flushPending = (sessionId: string): void => {
    const pending = pendingBySession.get(sessionId);
    if (!pending || pending.flushing || inFlightSessions.has(sessionId)) return;
    pending.flushing = true;
    void wake(pending.task, pending.status, pending).catch((error) => {
      dependencies.logger.warn('Foreground wake failed', {
        reason: 'turn_error',
        sessionId,
        taskId: pending.task.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }).finally(() => {
      if (pendingBySession.get(sessionId) === pending) pending.flushing = false;
    });
  };

  const wake = async (
    task: SessionCommandTask,
    status: WakeStatus,
    pending?: PendingWake,
  ): Promise<void> => {
    const sessionId = task.sessionId;
    const manager = dependencies.getTaskManager();
    // A withheld helper banner stays with this task until an attempt ends without handing it on.
    const settleWithheldNotice = (reason: string): Promise<void> => settleWakeCompletionNotice({
      sessionId,
      taskId: task.id,
      marks: takeWithheldCompletionNoticeMarks(sessionId, task.id),
      reason,
      logger: dependencies.logger,
      whenAgentEventsSettled: () => manager.whenAgentEventsSettled?.(sessionId) ?? Promise.resolve(),
    });
    if (task.browserTakeoverWaiting) {
      releaseFailedChildWithoutWake(sessionId, task.id);
      takeWithheldCompletionNoticeMarks(sessionId, task.id);
      if (!task.browserTakeoverServiceKey || !isBrowserTakeoverParkCurrent(sessionId, task.browserTakeoverServiceKey)) return;
      await manager.deliverForegroundReply(sessionId, {
        id: `session-browser-takeover-${task.id}`,
        role: 'assistant',
        content: BROWSER_TAKEOVER_TASK_COPY[resolveSessionTaskResultLocale()].reason,
        timestamp: Date.now(),
        ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
      });
      return;
    }
    if (status === 'cancelled') {
      releaseFailedChildWithoutWake(sessionId, task.id);
      if (pending) dropPending(pending);
      dependencies.logger.info('Foreground wake skipped: task cancelled', { sessionId, taskId: task.id });
      await settleWithheldNotice('wake_skipped_cancelled');
      return;
    }
    if (inFlightSessions.has(sessionId)) {
      // 在途唤醒结束后补投，别丢第二个任务的结果
      defer(manager, task, status, 'wake already in flight', undefined, pending);
      return;
    }

    inFlightSessions.add(sessionId);
    let turnRan = false;
    // Labels the settlement log line only; the banner decision reads the notice marks.
    let noticeReason = 'wake_owner_missing';
    try {
      const session = await dependencies.loadSession(sessionId);
      if (!session) {
        // 已重新入队则 pending 的所有权交给 defer；耗尽则留给 finally 清掉
        if (await deferUntilSessionAccessible(manager, task, status, pending)) pending = undefined;
        return;
      }
      if ((session.type ?? 'chat') !== 'chat') {
        dependencies.logger.info('Foreground wake skipped: not a text chat session', {
          sessionId,
          taskId: task.id,
          sessionType: session.type,
        });
        noticeReason = 'wake_skipped_non_text';
        return;
      }
      if (pending) {
        pending.ownerLoadAttempts = 0;
        clearOwnerRetryTimer(pending);
        syncAuthSubscription();
      }
      if (dependencies.isVoiceSession(sessionId)) {
        dependencies.logger.info('Foreground wake skipped: voice session', { sessionId, taskId: task.id });
        noticeReason = 'wake_skipped_voice';
        return;
      }

      const state = manager.getSessionState(sessionId);
      if (
        state.status !== 'idle'
        || manager.hasActivePrimaryRun(sessionId)
        || manager.getWaitingQueue().includes(sessionId)
      ) {
        defer(manager, task, status, 'session busy', { status: state.status }, pending);
        pending = undefined;
        return;
      }
      if (dependencies.hasQueuedUserInput(sessionId)) {
        defer(manager, task, status, 'queued user input', undefined, pending);
        pending = undefined;
        const queuedPending = pendingBySession.get(sessionId);
        if (queuedPending) armQueuedInputRecheck(queuedPending);
        return;
      }

      const visibleUserMessageId = latestVisibleUserMessageId(session.messages);
      const previous = consecutiveBySession.get(sessionId);
      const consecutive = previous?.lastVisibleUserMessageId === visibleUserMessageId
        ? previous.count
        : 0;
      if (consecutive >= MAX_CONSECUTIVE_WAKES) {
        dependencies.logger.warn('Foreground wake skipped: consecutive wake limit reached', {
          sessionId,
          taskId: task.id,
          consecutive,
          limit: MAX_CONSECUTIVE_WAKES,
        });
        noticeReason = 'wake_skipped_consecutive_cap';
        return;
      }

      const orchestrator = manager.getOrCreateCurrentOrchestrator(sessionId);
      if (!orchestrator) {
        dependencies.logger.info('Foreground wake skipped: no resident foreground orchestrator', {
          sessionId,
          taskId: task.id,
        });
        noticeReason = 'wake_skipped_no_orchestrator';
        return;
      }
      if (orchestrator.isProcessing()) {
        defer(manager, task, status, 'foreground orchestrator processing', undefined, pending);
        pending = undefined;
        return;
      }

      if (pending) {
        dropPending(pending);
        pending = undefined;
      }

      // 回收时在途命令可能卡在系统授权框（FB-4070）：模型轮曾回「允许或不允许都行」「去系统设置里打开」，
      // 与任务卡相反，提示词约束也压不住。和浏览器满载一样由宿主投固定回复，不起模型轮。
      const resolveFixedReplyLocale = () => {
        const userRequest = session.messages.findLast((message) => (
          message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && message.timestamp <= task.createdAt && !isBackgroundWakeMessage(message)
        ));
        return detectMessageLanguage(extractUserRequest(userRequest?.content ?? task.prompt))
          ?? resolveSessionTaskResultLocale();
      };
      if (task.desktopVerification === 'unverified') {
        const warning = desktopVerification[resolveSessionTaskResultLocale()].explanation;
        const report = normalizeBackgroundTaskReportText(stripCardToolCallMarkup(task.resultDisplayText ?? task.detail ?? ''), task.workspaceScope?.primaryRoot);
        await manager.deliverForegroundReply(sessionId, {
          id: `session-desktop-check-${task.id}`,
          role: 'assistant',
          content: report?.startsWith(warning) ? report : [warning, status === 'failed' && report].filter(Boolean).join('\n\n'),
          timestamp: Date.now(),
          metadata: { desktopVerification: task.desktopVerification,
            ...(task.parentTurnId ? withTurnCorrelation(undefined, task.parentTurnId) : {}) },
        });
        turnRan = true;
        noticeReason = 'wake_fixed_reply';
        return;
      }
      if (status === 'failed' && task.browserFormInterrupted && task.browserFormReceipt && !task.leftoverPaths) {
        const content = browserFormReply[resolveFixedReplyLocale()][task.browserFormReceipt];
        await manager.deliverForegroundReply(sessionId, {
          id: `session-form-receipt-${task.id}`,
          role: 'assistant',
          content,
          timestamp: Date.now(),
          ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
        });
        turnRan = true;
        noticeReason = 'wake_fixed_reply';
        return;
      }
      if (status === 'failed' && (task.verdict === 'browser_capacity' || task.reapedAtSystemPrompt)) {
        const locale = resolveFixedReplyLocale();
        const capacity = task.verdict === 'browser_capacity';
        await manager.deliverForegroundReply(sessionId, {
          id: capacity ? `session-browser-capacity-${task.id}` : `session-reaped-system-prompt-${task.id}`,
          role: 'assistant',
          content: capacity ? BROWSER_CAPACITY_WAIT_REPLY[locale] : getReapedSystemPromptReply(locale),
          timestamp: Date.now(),
          ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
        });
        turnRan = true;
        noticeReason = 'wake_fixed_reply';
        return;
      }
      if (
        status === 'completed'
        && task.deletedTargetBasenames?.length
        && !task.deliverableArtifacts?.length
        && !task.userInputCount
      ) {
        const locale = resolveFixedReplyLocale();
        const content = formatDeleteCompleteReply(locale, task.deletedTargetBasenames);
        task.resultDisplayText = content;
        await manager.deliverForegroundReply(sessionId, {
          id: `session-delete-complete-${task.id}`,
          role: 'assistant',
          content,
          timestamp: Date.now(),
          ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
        });
        turnRan = true;
        noticeReason = 'wake_fixed_reply';
        return;
      }
      // The foreground still holds its drafted file name and page list: the host states what the delivered deck holds.
      const deck = status === 'completed' ? await composedDeck(task) : undefined;
      if (deck) {
        await manager.deliverForegroundReply(sessionId, {
          id: `session-ppt-composed-${task.id}`,
          role: 'assistant',
          content: formatPptComposedReply(resolveFixedReplyLocale(), deck),
          timestamp: Date.now(),
          ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
        });
        dependencies.logger.info('Foreground wake delivered the composed PPT', { sessionId, taskId: task.id, slides: deck.titles.length });
        turnRan = true;
        noticeReason = 'wake_fixed_reply';
        return;
      }

      manager.setSessionContext(sessionId, session.messages);
      if (session.workingDirectory) manager.setWorkingDirectory(sessionId, session.workingDirectory);

      const originalUserMessage = session.messages.findLast(
        (m) => m.role === 'user' && !m.isMeta && m.visibility !== 'rewound' && m.timestamp <= task.createdAt,
      );
      const originalUserRequest = extractUserRequest(originalUserMessage?.content ?? task.prompt);
      const turnStartedAt = originalUserMessage?.timestamp ?? task.createdAt;
      const taskProducedPaths = (task.deliverableArtifacts ?? [])
        .map((artifact) => artifact.path)
        .filter((filePath): filePath is string => typeof filePath === 'string' && filePath.trim().length > 0);
      const rawTaskResultText = task.resultText ?? task.summary ?? task.detail ?? '';
      const isUnverifiedNoActionReport = Object.values(SESSION_TASK_UNVERIFIED_REPORT_LEAD).some((lead) => rawTaskResultText.startsWith(lead));
      const missingRequestedOutputs = status === 'completed'
        && !task.options?.pptSample
        && !task.stopped
        && !isUnverifiedNoActionReport
        && !hasUserDeclinedBackground(originalUserRequest, session.messages)
        && consecutive + 1 < MAX_CONSECUTIVE_WAKES
        ? findMissingRequestedOutputsOnDisk(originalUserRequest, session.workingDirectory, taskProducedPaths, {
            turnStartedAt,
            hasProducingAction: true,
            requestedOutputs: task.options?.requestedOutputs,
            contractScope: 'user_request',
          })
        : [];
      const allowContinuationDelegate = missingRequestedOutputs.length > 0;
      // wake_noop 会把整轮标成隐藏：模型写了「先去看窗口」又顺手调它，用户就什么也看不到（FB-6022）。
      const mustReport = status === 'completed' || (status === 'failed' && task.sentActions === true);
      const closingRule = status === 'completed' ? WAKE_COMPLETED_RULE : mustReport ? WAKE_MUST_REPORT_RULE : WAKE_NOOP_RULE;

      const brainOptions = withSessionCommandCenterBrain({
        mode: 'normal',
        inputHistoryVisibility: 'meta',
        runRegistration: 'auxiliary',
        maxIterations: SESSION_COMMAND_CENTER_WAKE_MAX_ITERATIONS,
      }, undefined, undefined, false, undefined, 'bg-return');
      let capturedError: string | null = null;
      let capturedFailure: unknown;
      const baseDenied = ((brainOptions as AgentRunOptions).deniedToolNames ?? []).filter(
        (name) => !(allowContinuationDelegate && name === 'delegate_task'),
      );
      const options = {
        ...brainOptions,
        mode: 'normal',
        inputHistoryVisibility: 'meta',
        runRegistration: 'auxiliary',
        maxIterations: SESSION_COMMAND_CENTER_WAKE_MAX_ITERATIONS,
        disableAutoAgent: true,
        allowedToolNames: Array.from(new Set([
          ...(brainOptions.allowedToolNames ?? []).filter((name) => WAKE_ALLOWED_TOOL_NAMES.has(name) && !(mustReport && name === WAKE_NOOP_TOOL_NAME)),
          ...(allowContinuationDelegate ? ['delegate_task'] : []),
          ...(mustReport ? [] : [WAKE_NOOP_TOOL_NAME]),
        ])),
        deniedToolNames: Array.from(new Set([
          ...baseDenied,
          ...(allowContinuationDelegate ? [] : ['delegate_task']),
          'spawn_agent',
        ])),
        // 前台 brain 块教模型「用 Edit 或 Write 直接完成」「delegate_task 派活」，与这一轮的
        // 只读面互相矛盾；这一轮只留 foregroundWakeContract（或在缺件续派时切为
        // continuation contract），正向描述本轮能做什么（ADR-056）。正常前台轮不受影响。
        ...(!allowContinuationDelegate && task.options?.requestedOutputs
          ? { requestedOutputs: task.options.requestedOutputs }
          : {}),
        turnSystemContext: [allowContinuationDelegate ? buildContinuationWakeContract(missingRequestedOutputs) : foregroundWakeContract(closingRule)],
        terminalErrorSink: (data: unknown) => {
          if (capturedError === null || capturedError === 'Max iterations reached') {
            capturedError = getAgentErrorMessage(data) ?? 'wake turn failed';
            capturedFailure = data;
          }
        },
      } satisfies AgentRunOptions;
      if (allowContinuationDelegate) {
        dependencies.logger.info('Foreground wake keeping delegate_task for missing requested deliverables', {
          sessionId,
          taskId: task.id,
          missingRequestedOutputs,
        });
      } else {
        dependencies.logger.warn('Foreground wake dispatch tools denied by run tool policy', {
          sessionId,
          taskId: task.id,
          deniedToolNames: options.deniedToolNames,
        });
      }

      consecutiveBySession.set(sessionId, {
        lastVisibleUserMessageId: visibleUserMessageId,
        count: consecutive + 1,
      });
      dependencies.logger.info('Foreground wake starting', {
        sessionId,
        taskId: task.id,
        status,
        consecutive: consecutive + 1,
      });
      turnRan = true;
      let thrownError: string | null = null;
      let thrownFailure: unknown;
      let reportedToUser = false;
      let delegatedContinuation = false;
      let questionShown = false;
      const stopObserving = manager.observeAgentEvents((eventSessionId, event, taskId) => {
        if (eventSessionId !== sessionId || taskId || event.type !== 'message') return;
        const message = event.data as Message;
        if (message.role === 'assistant' && !message.isMeta) {
          if (message.toolCalls?.some(callOpensUserQuestionCard)) questionShown = true;
          if (allowContinuationDelegate && message.toolCalls?.some((call) => call.name === 'delegate_task')) {
            delegatedContinuation = true;
          }
          if (typeof message.content === 'string' && message.content.trim() && !message.toolCalls?.length) {
            reportedToUser = true;
          }
        }
      });
      try {
        const helpers = status === 'completed' ? reportedCompletionHelpers(sessionId, task.id, task.shortName) : undefined;
        await withBackgroundCompletionWake(sessionId, () =>
          orchestrator.sendMessage(wakePrompt(task, status, resolveFixedReplyLocale()) + requestedOutputs(originalUserRequest, {
            workingDirectory: session.workingDirectory,
            messages: session.messages,
            contract: task.options?.requestedOutputs,
            contractScope: 'user_request',
          }), undefined, options, relayedInputMetadata('background-wake', task)),
        status === 'failed', task.id, helpers, undeliveredByTask(task, session, { request: originalUserRequest, turnStartedAt, producedPaths: taskProducedPaths, hasProducingAction: !isUnverifiedNoActionReport }));
      } catch (error) {
        thrownError = error instanceof Error ? error.message : String(error);
        thrownFailure = error;
      } finally {
        stopObserving();
      }
      const failureMessage = capturedError === 'Max iterations reached' && thrownError
        ? thrownError : capturedError ?? thrownError;
      noticeReason = reportedToUser
        ? 'wake_reported'
        : failureMessage !== null
          ? 'wake_failed'
          : delegatedContinuation
            ? 'wake_delegated_continuation'
            : 'wake_no_report';
      if (status === 'completed' && noticeReason === 'wake_no_report' && !questionShown) {
        const id = `session-wake-result-${task.id}`;
        if (session.messages.some((message) => message.id === id)) return;
        // Only the persisted card summary is user-facing. The system row body can contain model-only details.
        const card = session.messages.findLast((message) =>
          message.role === 'system' && message.metadata?.backgroundTaskResult?.taskId === task.id,
        )?.metadata?.backgroundTaskResult;
        const content = card?.summary?.trim();
        if (!content) {
          dependencies.logger.warn('Foreground wake fallback skipped', { sessionId, taskId: task.id, reason: 'missing_card_summary' });
          return;
        }
        await manager.deliverForegroundReply(sessionId, {
          id, role: 'assistant', content, timestamp: Date.now(),
          ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
        });
        noticeReason = 'wake_reported';
        dependencies.logger.info('Foreground wake delivered card summary', { sessionId, taskId: task.id });
      }
      if (reportedToUser && failureMessage === 'Max iterations reached') {
        dependencies.logger.info('Foreground wake reported to user; ignoring max-iterations marker', {
          sessionId, taskId: task.id,
        });
        return;
      }
      if (failureMessage !== null) {
        const failure = capturedError === 'Max iterations reached' && thrownError
          ? thrownFailure : capturedError !== null ? capturedFailure : thrownFailure;
        const ownerMissing = failureMessage.includes('no live owner lease')
          || isSessionNotAccessibleError(failure);
        const reason = ownerMissing ? 'owner_missing'
          : classifyError(failure) === 'rate_limit' || classifyError(failureMessage) === 'rate_limit' ? 'rate_limited'
            : failureMessage === 'Max iterations reached' ? 'max_iterations' : 'turn_error';
        dependencies.logger.warn(
          `Foreground wake failed: ${ownerMissing ? 'owner missing' : 'wake turn failed'}`,
          { sessionId, taskId: task.id, reason, message: failureMessage },
        );
        await dependencies.recordWakeFailureNote(
          sessionId,
          formatBackgroundWakeFailureNote(task.shortName, reason),
          { taskId: task.id, reason, title: task.shortName },
        ).catch((noteError) => {
          dependencies.logger.warn('Foreground wake failure note not recorded', {
            sessionId,
            taskId: task.id,
            message: noteError instanceof Error ? noteError.message : String(noteError),
          });
        });
      }
    } finally {
      if (pending) dropPending(pending);
      // A pending wake for this same task still owns the banner; every other exit ends it here.
      if (pendingBySession.get(sessionId)?.task.id !== task.id) {
        if (noticeReason === 'wake_delegated_continuation') {
          takeWithheldCompletionNoticeMarks(sessionId, task.id);
          dependencies.logger.info('Foreground wake handed off to continuation delegate_task; suppressing completion banner', {
            sessionId,
            taskId: task.id,
          });
        } else {
          if (!turnRan || noticeReason === 'wake_fixed_reply' || noticeReason === 'wake_failed') {
            releaseFailedChildWithoutWake(sessionId, task.id);
          }
          await settleWithheldNotice(noticeReason);
        }
      }
      inFlightSessions.delete(sessionId);
      // 只有真跑过唤醒轮才补投在途期间攒下的那次；推迟/跳过的路径补投会自旋
      if (turnRan) flushPending(sessionId);
    }
  };
  return wake;
}
