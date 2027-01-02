import { getHeldBackgroundShellCopy, isTimeoutRerunRequest } from '../../../../shared/i18n/heldBackgroundShell';
import { createLogger } from '../../../services/infra/logger';
import { broadcastToRenderer } from '../../../platform';
import { IPC_CHANNELS } from '../../../../shared/ipc';
import { pptSamplePlan, pptSampleReceipt, pptSampleRoute, type PptSampleJob } from '../../../services/commandCenter/pptSample';
import { buildDelegatedTaskPrompt, delegatedPlanText, isDelegatedTaskPrompt, keptBrowserWindowNote } from '../../../services/commandCenter/delegationGuidance';
import { inheritBackgroundToolScope } from '../../../agent/subagentExecutionContext';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../../shared/telemetryRecovery';
import type {
  CanUseToolFn,
  ToolContext,
  ToolHandler,
  ToolModule,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import type { Message, MessageAttachment } from '../../../../shared/contract';
import { isRelayedInputMessage } from '../../../../shared/contract/message';
import { CANCELLATION_TIMEOUTS } from '../../../../shared/constants/timeouts';
import { bindRequestedOutputs } from '../../../task/requestedOutputSlots';
import { approvalReceipt } from '../../../task/backgroundApproval';
import { userWantsApproval } from '../../../task/userApprovalRequest';
import {
  getSessionCommandCenter,
  type SessionCommandTask,
  type SessionTaskReferenceResult,
  type SpawnSessionTaskInput,
  type SpawnSessionTaskResult,
} from '../../../services/commandCenter/sessionCommandCenter';
import { resolveBackgroundWorkspaceAuthority } from '../../../runtime/workspaceAuthority';
import { promptUserInChat, type PromptUserResult } from '../../utils/userQuestionPrompt';
import { resolveChannelOverflowTurn, resolveRunUserRuleContext } from '../../../permissions/runPolicySnapshot';
import {
  bindOverflowCard,
  closeOverflowReceipts,
  openOverflowReceipt,
  takeOverflowReceiptForQueueReply,
} from './overflowQueueChoice';
import { getAgentTreeSnapshot } from '../../../agent/agentTreeService';
import { isAgentAwaitingApproval } from '../../../agent/attendedLiveApprovals';
import { formatBackgroundSubagentRows } from './backgroundSubagentTaskRows';
import {
  commandTimeoutGuidance,
  commandTimeoutRow,
  earlierStopNote,
  dropTaskStatusRecordIfIdle,
  recordTaskStatusAnswer,
  resultAfterTimeout,
  shouldReturnTaskStatusUnchangedHint,
  taskStatusUnchangedHint,
} from './taskStatusDedupe';
import {
  cancelTaskSchema,
  delegateTaskSchema,
  steerTaskSchema,
  taskStatusSchema,
} from './sessionCommandCenter.schema';

import { getSessionManager } from '../../../services/infra/sessionManager';
import { buildBackgroundTaskOverflowQuestion } from '../../../../shared/i18n/backgroundTaskOverflow';
import { formatDelegateTaskReceipt, sessionTaskStatusLabel } from '../../../../shared/i18n/sessionTaskStatus';
import type { SessionTaskResultStatusWordLocale } from '../../../../shared/constants/sessionCommandCenter';
import { resolveSessionTaskResultLocale } from '../../../services/commandCenter/sessionTaskResultLocale';
import { stripInlineFileActionsForPlainText } from '../../../services/commandCenter/backgroundTaskReportCleanup';

const WORKSPACE_REQUIRED_MESSAGE = '没有可写的项目根，请先选择项目或添加目录。';
// Model-facing: the drafted plan may be the drawing the packaged PPT workflow replaces, so it is not run either.
const PPT_STEP_UNRESOLVED_MESSAGE = 'Nothing was started: the host could not confirm which PPT step this task is. '
  + 'Tell the user in their language that the style preview could not start safely this time and can be retried. Do not run the drafted plan another way.';

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? args[key].trim() : '';
}

const MAX_LATIN_SHORT_NAME_LENGTH = 24;

/** Keep the UI/reference key compact and readable (2-4 CJK chars, or 1-2 Latin words up to 24 chars). */
export function normalizeSessionTaskShortName(value: string, title: string): string {
  const compact = value.replace(/\s+/g, '').trim();
  let chars = Array.from(compact);
  if (chars.length >= 2 && chars.length <= 4) return compact;

  if (chars.length > 4) {
    // Kana shares modifier letters across scripts. Also retain its two combining voicing marks.
    const cjkChars = compact.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3099\u309A]|(?=\p{Modifier_Letter})[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/gu,
    );
    if (cjkChars) {
      if (cjkChars.length > 4 && cjkChars.every(char => /\p{Script=Han}/u.test(char))) {
        const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
        let length = 0;
        for (const { segment } of segmenter.segment(cjkChars.join(''))) {
          const next = length + Array.from(segment).length;
          if (next > 4) break;
          length = next;
        }
        if (length >= 2) return cjkChars.slice(0, length).join('');
      }
      if (cjkChars.length >= 2) return cjkChars.slice(0, 4).join('');
      chars = cjkChars;
    } else {
      const words = value.match(/[\p{L}\p{N}]+/gu);
      if (words && words.length > 0) {
        const joined = words.slice(0, 2).join(' ');
        if (Array.from(joined).length <= MAX_LATIN_SHORT_NAME_LENGTH) return joined;
        return Array.from(words[0]).slice(0, MAX_LATIN_SHORT_NAME_LENGTH).join('');
      }
      chars = [];
    }
  }

  const titleChars = Array.from(title.replace(/\s+/g, '').trim());
  const fallback = [...chars, ...titleChars, ...Array.from('任务')].slice(0, 4).join('');
  return Array.from(fallback).length >= 2 ? fallback : '任务';
}

function requireSession(ctx: ToolContext): ToolResult<string> | string {
  return ctx.sessionId?.trim() || { ok: false, error: 'No active session', code: 'DOMAIN_ERROR' };
}

function describeReferenceFailure(result: SessionTaskReferenceResult, action: string, sessionId: string): string {
  if (result.outcome === 'missing') return `没有找到可${action}的活跃任务，什么都没改。请先核对当前任务。`;
  if (result.outcome === 'ambiguous') {
    const active = getSessionCommandCenter().active(sessionId);
    const options = result.candidates.map((task) => `第${active.findIndex((entry) => entry.id === task.id) + 1}个「${task.shortName}」`).join('、');
    return `目标不唯一，什么都没改。请让用户从这些任务中选择（可用序号指定）：${options}。`;
  }
  return '';
}

async function permit(
  schemaName: string,
  args: Record<string, unknown>,
  canUseTool: CanUseToolFn,
): Promise<ToolResult<string> | null> {
  const decision = await canUseTool(schemaName, args);
  return decision.allow
    ? null
    : { ok: false, error: `permission denied: ${decision.reason}`, code: 'PERMISSION_DENIED' };
}

export function describeDelegateTaskResult(
  result: Exclude<SpawnSessionTaskResult, { outcome: 'requires_choice' }>,
  locale: SessionTaskResultStatusWordLocale = resolveSessionTaskResultLocale(),
): string {
  const { task } = result;
  const timeout = commandTimeoutRow(task, locale);
  if (timeout) {
    const helper = task.status === 'running' ? getHeldBackgroundShellCopy(locale).finishing + ' · ' : '';
    return helper + timeout;
  }
  // The ordinary wording ("when an earlier task finishes", "not finished yet") was relayed as if the old command still ran.
  if (task.rerunsStoppedCommand && (result.outcome === 'queued' || result.outcome === 'started')) {
    return getHeldBackgroundShellCopy(locale).rerun(task.shortName, result.outcome === 'queued') + approvalReceipt(task.options, locale);
  }
  const earlier = earlierStopNote(task, locale);
  return (earlier ? earlier + (locale === 'zh' ? '' : ' ') : '') + formatDelegateTaskReceipt(locale, {
    outcome: result.outcome,
    shortName: task.shortName,
    status: task.status,
    detail: task.detail,
    attempt: task.attempt,
    retryOf: task.retryOf,
  }) + approvalReceipt(task.options, locale);
}

function sessionTaskMeta(
  outcome: 'accepted' | 'queued' | 'reused' | 'status',
  tasks: SessionCommandTask[],
  includeTaskIds = false,
  awaitingApproval?: ReadonlySet<string>,
): Record<string, unknown> {
  return {
    sessionTask: {
      outcome,
      tasks: tasks.map((task) => {
        if (task.commandLimitMs) {
          return { shortName: task.shortName, status: task.status, commandTimedOut: true,
            ...(awaitingApproval?.has(task.id) ? { awaitingApproval: true } : {}),
            ...(task.outcome?.status === 'partial' ? { partial: true } : {}),
            ...(task.status === 'completed' && (task.outcome?.status === 'done' || task.deliverableArtifacts?.length) ? { delivered: true } : {}),
            ...(task.desktopVerification ? { desktopVerification: task.desktopVerification } : {}),
            ...(includeTaskIds ? { taskId: task.id } : {}) };
        }
        const detail = stripInlineFileActionsForPlainText(task.resultDisplayText ?? task.resultText ?? task.detail ?? task.summary);
        return { ...(task.desktopVerification ? { desktopVerification: task.desktopVerification } : {}),
          ...(includeTaskIds ? { taskId: task.id } : {}), shortName: task.shortName, status: task.status, ...(detail ? { detail } : {}) };
      }),
    },
  };
}

function receiptMetaOutcome(
  outcome: 'started' | 'queued' | 'reused' | 'already_running',
): 'accepted' | 'queued' | 'reused' {
  if (outcome === 'started') return 'accepted';
  if (outcome === 'already_running') return 'reused';
  return outcome;
}

function delegateTaskReceipt(
  result: Exclude<SpawnSessionTaskResult, { outcome: 'requires_choice' }>,
  prefix = '',
  includeTaskIds = false,
  pptSample?: PptSampleJob,
): ToolResult<string> {
  return {
    ok: true,
    output: prefix + describeDelegateTaskResult(result),
    // 交接说明是模型读完这条回执才写的，而审批卡出没出由后台那次调用决定（没有项目文件夹的对话里
    // request_directory 根本不出卡）。真跑里交接说明连着三跑让用户「等审批卡确认」，卡从未出现。
    // 指引放回执的 modelGuidance、不放工具说明：只在这一轮进上下文，常驻工具表预算没有余量。
    meta: {
      ...sessionTaskMeta(receiptMetaOutcome(result.outcome), [result.task], includeTaskIds),
      modelGuidance: commandTimeoutGuidance([result.task])
        ?? (result.task.options?.confirmBeforeRun
        ? '交接时只说明任务状态和需要批准才能执行。不要承诺弹卡或让用户等卡，只有该任务已有待批请求时才能提示查看审批卡。聊天确认不算批准。'
        : '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：'
        + '不要让用户去等或确认一张还没出现的审批卡。')
        + (result.task.rerunsStoppedCommand ? ' ' + getHeldBackgroundShellCopy(resolveSessionTaskResultLocale()).rerunGuidance : '')
        + (pptSample ? ' ' + pptSampleReceipt(pptSample) : ''),
    },
  };
}

interface DelegateTaskOptions {
  /** 回执 meta 带任务 id（生产 handler 用）。 */
  includeTaskIds?: boolean;
  /**
   * 宿主内部专用（前台拒绝交接）：交接后面没有模型轮次去转述选择卡，槽位已满时直接排队。
   * 只有宿主代码能传——模型路径的 handler 拿不到这个参数，schema 和调用参数里也没有它。
   */
  handoffQueueWhenFull?: boolean;
  /** Outcome check only. Never read this from model arguments or use it for permission. */
  pendingDraftPath?: string;
}

export async function executeDelegateTask(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
  options: DelegateTaskOptions = {},
): Promise<ToolResult<string>> {
  const denied = await permit(delegateTaskSchema.name, args, canUseTool);
  if (denied) return denied;
  const session = requireSession(ctx);
  if (typeof session !== 'string') return session;
  const title = stringArg(args, 'title');
  const rawShortName = stringArg(args, 'short_name');
  const laneKey = stringArg(args, 'lane_key');
  const submissionKey = stringArg(args, 'submission_key');
  const rawPrompt = stringArg(args, 'prompt');
  if (!title || !rawShortName || !laneKey || !submissionKey || !rawPrompt) {
    return { ok: false, error: 'title, short_name, lane_key, submission_key and prompt are required', code: 'INVALID_ARGS' };
  }
  const shortName = normalizeSessionTaskShortName(rawShortName, title);
  if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };
  const workspaceScope = resolveBackgroundWorkspaceAuthority({
    workspace: ctx.workspace,
    workspaceScope: ctx.workspaceScope,
  });
  if (!workspaceScope) {
    return {
      ok: false,
      error: WORKSPACE_REQUIRED_MESSAGE,
      code: 'WORKSPACE_REQUIRED',
    };
  }

  let pptSample: PptSampleJob | undefined;
  let pptRunning: SessionCommandTask | undefined;
  let pptUnresolved: string | undefined;
  let originalRequest: string | undefined;
  let namingRequest = ctx.spawnNamingUserPrompt;
  let confirmBeforeRun = args.confirm_before_run === true;
  if (ctx.sourceMessageId) {
    try {
      const messages = await getSessionManager().getMessages(session);
      const source = messages.find((message) => message.id === ctx.sourceMessageId);
      let route: ReturnType<typeof pptSampleRoute> | undefined;
      if (source?.role === 'user' && !source.isMeta && source.visibility !== 'rewound') {
        // 库内还原消息整段以恢复提示开头：剥掉后才算 <original_user_request> 的用户原话，
        // 只剩提示残留时当没有原文（不以免责声明充数）。
        const cleanedSource = stripTelemetryRecoveryNoticeOrResidue(source.content);
        if (cleanedSource.trim()) {
          originalRequest = cleanedSource;
          if (!isRelayedInputMessage(source) && !source.metadata?.delegationSource) namingRequest ??= cleanedSource;
        }
        if (originalRequest && !ctx.spawnParentRunId && !ctx.questionTask && !ctx.spawnDepth && !options.pendingDraftPath) {
          route = pptSampleRoute(originalRequest, source.id, messages, workspaceScope,
            () => getSessionCommandCenter().list(session), { title, plan: rawPrompt, laneKey, submissionKey }, { signal: ctx.abortSignal, logger: ctx.logger })
            .catch((error: unknown) => {
              ctx.logger.warn('PPT step routing failed; not starting the delegation', { error: String(error) });
              return { unresolved: String(error) };
            });
        }
      }
      // 要不要先问以用户原话为准，不看前台模型标没标；判断不了才用它标的。删除、外发等另由权限规则逐次问。
      const [routed, wanted] = await Promise.all([
        route,
        source && userWantsApproval(messages, rawPrompt, { working: ctx.workingDir, project: workspaceScope.primaryRoot }, session, ctx.abortSignal),
      ]);
      if (routed && 'job' in routed) pptSample = routed.job;
      else if (routed && 'running' in routed) pptRunning = routed.running;
      else pptUnresolved = routed?.unresolved;
      if (wanted !== undefined && wanted !== confirmBeforeRun) {
        confirmBeforeRun = wanted;
        ctx.logger.info('delegate_task confirm_before_run corrected from the user\'s own words', { sessionId: session, laneKey, confirmBeforeRun });
      }
    } catch (error) {
      ctx.logger.warn('Delegation original request lookup failed', { reason: 'source-request-unavailable', error: String(error) });
    }
  }
  if (pptUnresolved !== undefined) {
    return { ok: false, code: 'PPT_STEP_UNRESOLVED', error: PPT_STEP_UNRESOLVED_MESSAGE };
  }
  if (pptRunning) {
    // The same packaged step of this request is already open: reuse it rather than start the model's own plan.
    ctx.logger.info('PPT delegation', { taskId: pptRunning.id, stage: pptRunning.options?.pptSample?.stage, reused: true });
    return delegateTaskReceipt({ outcome: 'already_running', task: pptRunning }, '', options.includeTaskIds === true, pptRunning.options?.pptSample);
  }
  // The scoped execution plan contains internal commands and paths. Keep those out of the visible task row.
  const prompt = pptSample ? title : rawPrompt;
  let plan = pptSample ? pptSamplePlan(pptSample) : prompt;
  if (!pptSample && !isDelegatedTaskPrompt(prompt)) {
    // The host handoff writes its own kept-window paragraph; a model-written plan needs the note here.
    // Dynamic: loading the registry initializes the browser pool.
    const { getKeptBrowserRegistry } = await import('../../../services/surfaceExecution/keptBrowserRegistry');
    const parked = getKeptBrowserRegistry().getParkedAlive(session);
    if (parked) {
      plan += keptBrowserWindowNote(parked);
      ctx.logger.info('Delegated task told about the browser window kept for the user', { sessionId: session, laneKey });
    }
  }
  // 上面的判断要等几秒，期间用户可能点了停止；任务还没登记，停止取消不到它，所以这里不能再建。
  if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };
  // 模型说「用户要排队」不算数：本轮发起话得是用户照未答回执回的一句「排队」，且对得上同一件任务。
  // 宿主交接自带授权（handoffQueueWhenFull），不经这道核对。
  let queueWhenFull = options.handoffQueueWhenFull === true;
  if (args.queue_when_full === true && !queueWhenFull) {
    const isDirectForegroundTurn = !ctx.spawnParentRunId && !ctx.questionTask && (ctx.spawnDepth ?? 0) === 0;
    const channel = isDirectForegroundTurn && !ctx.channelGuest ? resolveChannelOverflowTurn(session, ctx.runId) : undefined;
    const reply = takeOverflowReceiptForQueueReply({
      sessionId: session,
      runId: ctx.runId,
      channel,
      initiatingText: isDirectForegroundTurn && !ctx.channelGuest ? resolveRunUserRuleContext(session, ctx.runId).initiatingText : undefined,
      laneKey,
      submissionKey,
    });
    queueWhenFull = reply.authorized;
    if (!reply.authorized) {
      // 部分服务层单测构造最小 ToolContext 时未注入 logger，这里保留可选链。
      ctx.logger?.warn('delegate_task queue_when_full ignored', {
        reason: reply.reason,
        sessionId: session,
        runId: ctx.runId,
        turnId: ctx.turnId,
        toolCallId: ctx.currentToolCallId,
      });
    }
  }
  onProgress?.({ stage: 'starting', detail: shortName });
  const spawnInput: SpawnSessionTaskInput = {
    sessionId: session,
    timeoutRerun: args.read_only !== true && !pptSample && !ctx.spawnParentRunId && !ctx.spawnDepth && !options.pendingDraftPath
      && isTimeoutRerunRequest(originalRequest),
    title,
    shortName,
    givenShortName: rawShortName,
    laneKey,
    submissionKey,
    prompt: !pptSample && isDelegatedTaskPrompt(prompt) ? prompt : buildDelegatedTaskPrompt(plan, originalRequest),
    workspaceScope,
    queueWhenFull,
    ...(options.pendingDraftPath ? { pendingDraftPath: options.pendingDraftPath } : {}),
    attachments: ctx.subagent?.attachments as MessageAttachment[] | undefined,
    options: {
      mode: 'normal',
      ...(confirmBeforeRun ? { confirmBeforeRun: true } : {}),
      requestedOutputs: bindRequestedOutputs(args),
      ...(pptSample ? { pptSample } : {}),
      displayContent: delegatedPlanText(prompt),
      browserShellDetourUserPrompt: originalRequest ?? '',
      ...(namingRequest ? { spawnNamingUserPrompt: namingRequest } : {}),
      toolScope: inheritBackgroundToolScope(ctx),
      executionIntent: ctx.executionIntent,
    },
    parentRunId: ctx.runId,
    parentTurnId: ctx.turnId,
    toolCallId: ctx.currentToolCallId,
    // 审批卡「用户原话」锚点在 spawn 这一刻捕获：排队任务可能等会话里又进了新话才开工，
    // 开工时再查最新消息就会引用到别轮的话。
    approvalQuoteMessageId: ctx.sourceMessageId,
  };
  const includeTaskIds = options.includeTaskIds === true;
  const result = await getSessionCommandCenter().spawn(spawnInput);
  if (pptSample && result.outcome !== 'requires_choice') {
    ctx.logger.info('PPT delegation', {
      taskId: result.task.id, stage: pptSample.stage, theme: pptSample.stage === 'compose' ? pptSample.theme : undefined,
    });
  }
  if (result.outcome === 'requires_choice') {
    const choiceResult = await resolveOverflowChoiceInHost(spawnInput, result.active, ctx, includeTaskIds, onProgress);
    onProgress?.({ stage: 'completing', percent: 100 });
    return choiceResult;
  }
  onProgress?.({ stage: 'completing', percent: 100 });
  return delegateTaskReceipt(result, '', includeTaskIds, pptSample);
}

function extractOverflowAnswer(result: PromptUserResult, header: string): string | undefined {
  if (result.status !== 'answered' || !result.response || result.response.declined === true) {
    return undefined;
  }
  const raw = result.response.answers?.[header];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function applyOverflowChoice(
  input: SpawnSessionTaskInput,
  card: ReturnType<typeof buildBackgroundTaskOverflowQuestion>,
  choice: 'queue' | 'decline',
  includeTaskIds: boolean,
): Promise<ToolResult<string>> {
  if (choice === 'decline') {
    return {
      ok: true,
      output: card.declinedReceipt,
      meta: { sessionTask: { outcome: 'declined', shortName: input.shortName, tasks: [] } },
    };
  }
  const queued = await getSessionCommandCenter().spawn({ ...input, queueWhenFull: true });
  if (queued.outcome === 'requires_choice') return { ok: true, output: card.unansweredFallback };
  createLogger('SessionCommandCenter').info('Overflow decision', {
    sessionId: input.sessionId, submissionKey: input.submissionKey, taskId: queued.task.id, choice, outcome: queued.outcome,
  });
  return delegateTaskReceipt(queued, card.queuedChoicePrefix, includeTaskIds);
}

async function resolveOverflowChoiceInHost(
  spawnInput: SpawnSessionTaskInput,
  active: SessionCommandTask[],
  ctx: ToolContext,
  includeTaskIds: boolean,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const { abortSignal } = ctx;
  const { shortName, sessionId } = spawnInput;
  const locale = resolveSessionTaskResultLocale();
  const replaceableTasks = active.slice(0, 2);
  const card = buildBackgroundTaskOverflowQuestion({
    locale,
    shortName,
    replaceableNames: replaceableTasks.map((task) => task.shortName),
  });
  const replaceable = replaceableTasks.map((task) => ({
    label: `${card.replacePrefix}${task.shortName}`,
    task,
  }));
  const separator = locale === 'zh' ? '：' : ': ';

  onProgress?.({
    stage: 'running',
    detail: `${card.header}${separator}${card.question} ${card.options.map((option) => option.label).join(' / ')}`,
  });
  const direct = !resolveChannelOverflowTurn(sessionId, ctx.runId) && !ctx.spawnParentRunId && !ctx.questionTask && !ctx.channelGuest && (ctx.spawnDepth ?? 0) === 0
    && Boolean(resolveRunUserRuleContext(sessionId, ctx.runId).initiatingText);
  const promptResult = await promptUserInChat([{
    header: card.header,
    question: card.question,
    options: card.options,
  }], {
    sessionId,
    abortSignal,
    bindOverflow: direct ? (id, answer) => bindOverflowCard(sessionId, id, ctx.turnId, (choice) => {
      answer(choice === 'queue' ? card.queueLabel : card.declineLabel);
    }) : undefined,
    notify: {
      title: card.header,
      body: card.question,
    },
  });

  const answer = extractOverflowAnswer(promptResult, card.header);
  if (!answer) {
    const content = card.unansweredFallback;
    // Persist the actionable receipt itself: a model paraphrase may omit the next step.
    const message: Message = { id: crypto.randomUUID(), role: 'assistant', content, timestamp: Date.now() };
    await getSessionManager().addMessageToSession(sessionId, message);
    // 卡超时、被取消或没处显示都不是用户的选择；只有用户之后照这张回执回「排队」才算。
    const channel = resolveChannelOverflowTurn(sessionId, ctx.runId);
    openOverflowReceipt(sessionId, {
      id: message.id,
      laneKey: spawnInput.laneKey,
      submissionKey: spawnInput.submissionKey,
      openedByRunId: ctx.runId,
      channelAuthor: channel?.senderId,
      channelMessage: channel?.messageId,
      reply: direct && !channel ? async (choice) => {
        const result = await applyOverflowChoice(spawnInput, card, choice, includeTaskIds);
        if (!result.ok) return;
        const receipt: Message = { id: crypto.randomUUID(), role: 'assistant', content: result.output, timestamp: Date.now() };
        await getSessionManager().addMessageToSession(sessionId, receipt);
        broadcastToRenderer(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, { sessionId, message: receipt });
      } : undefined,
    });
    ctx.emit({ type: 'message', data: message });
    return { ok: true, output: content };
  }
  // 这件任务的选择卡已被回答：它的未答回执不能再当授权。
  closeOverflowReceipts(sessionId, spawnInput);
  if (answer === card.declineLabel || answer === card.queueLabel) {
    return applyOverflowChoice(spawnInput, card, answer === card.queueLabel ? 'queue' : 'decline', includeTaskIds);
  }

  const matchedReplace = replaceable.find((entry) => entry.label === answer)
    ?? (answer.startsWith(card.replacePrefix)
      ? replaceable.find((entry) => entry.task.shortName === answer.slice(card.replacePrefix.length).trim())
      : undefined);

  if (matchedReplace) {
    const center = getSessionCommandCenter();
    const { cancellation, replacement } = await center.replace(spawnInput, matchedReplace.task.id);
    if (cancellation.outcome !== 'resolved' || !replacement || replacement.outcome === 'requires_choice') {
      return { ok: true, output: card.unansweredFallback };
    }
    const deadline = Date.now() + CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT;
    let stopped = center.list(sessionId).find((task) => task.id === cancellation.task.id)?.status === 'cancelled';
    while (!stopped && !abortSignal?.aborted && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL));
      stopped = center.list(sessionId).find((task) => task.id === cancellation.task.id)?.status === 'cancelled';
    }
    const cancellationReceipt = `${stopped ? '已停止' : '已请求停止'}「${cancellation.task.shortName}」。这是你刚才选择的替换，无需恢复原任务。`;
    const current = center.list(sessionId).find((task) => task.id === replacement.task.id);
    const receipt = delegateTaskReceipt(
      replacement.outcome === 'already_running'
        ? replacement
        : current?.status === 'running'
          ? { outcome: 'started', task: current }
          : replacement,
      cancellationReceipt,
      includeTaskIds,
    );
    if (receipt.ok) receipt.meta = { ...receipt.meta, sessionTaskReplacement: { shortName: cancellation.task.shortName, stopped } };
    return receipt;
  }

  return { ok: true, output: card.unansweredFallback };
}

export async function executeSteerTask(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
): Promise<ToolResult<string>> {
  const denied = await permit(steerTaskSchema.name, args, canUseTool);
  if (denied) return denied;
  const session = requireSession(ctx);
  if (typeof session !== 'string') return session;
  const instruction = stringArg(args, 'instruction');
  if (!instruction) return { ok: false, error: 'instruction is required', code: 'INVALID_ARGS' };
  const result = await getSessionCommandCenter().steer(session, stringArg(args, 'target') || undefined, instruction);
  if (result.outcome !== 'resolved') return { ok: true, output: describeReferenceFailure(result, '转向', session) };
  return { ok: true, output: `已把新要求投递给「${result.task.shortName}」；它是否完成仍以后台结果回来为准。` };
}

export async function executeCancelTask(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
): Promise<ToolResult<string>> {
  const denied = await permit(cancelTaskSchema.name, args, canUseTool);
  if (denied) return denied;
  const session = requireSession(ctx);
  if (typeof session !== 'string') return session;
  const result = await getSessionCommandCenter().cancel(session, stringArg(args, 'target') || undefined);
  if (result.outcome !== 'resolved') return { ok: true, output: describeReferenceFailure(result, '取消', session) };
  const verb = result.task.status === 'cancelled' ? '已取消' : '正在取消';
  return { ok: true, output: `${verb}「${result.task.shortName}」；只有后台结果回来后才能说它已经停下。` };
}

/** The click on the notice that this turn answers. A status check or a reply alone does not run anything again. */
export async function clickedRerun(session: string, sourceMessageId: string | undefined, logger?: Pick<ToolContext['logger'], 'warn'>) {
  if (!sourceMessageId) return;
  try {
    const source = (await getSessionManager().getMessages(session)).find((message) => message.id === sourceMessageId);
    if (source?.role === 'user' && !source.isMeta && source.visibility !== 'rewound'
      && isTimeoutRerunRequest(stripTelemetryRecoveryNoticeOrResidue(source.content))) return source;
  } catch (error) {
    logger?.warn('Could not read the original request', { reason: 'source-request-unavailable', error: String(error) });
  }
}

export async function executeTaskStatus(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
): Promise<ToolResult<string>> {
  const denied = await permit(taskStatusSchema.name, args, canUseTool);
  if (denied) return denied;
  const session = requireSession(ctx);
  if (typeof session !== 'string') return session;
  const center = getSessionCommandCenter();
  const tasks = center.list(session);
  const snapshot = getAgentTreeSnapshot({ sessionId: session });
  const backgroundSubagents = snapshot.nodes.filter((node) => node.background);
  if (tasks.length === 0 && backgroundSubagents.length === 0) {
    dropTaskStatusRecordIfIdle(session, tasks, backgroundSubagents);
    return { ok: true, output: '当前会话还没有后台任务。' };
  }
  // 挂起中的后台命令：模型侧行与去重签名读实时说明；卡片 meta 仍用 tasks 的公开文本
  const modelTasks = tasks.map((task) => {
    const held = center.heldShellStatusForModel(task.id);
    return held === undefined ? task : { ...task, resultText: held };
  });
  // 还挂着审批卡的任务 / 助手：说成「等待用户确认」，不混进「进行中」。
  const awaitingApproval = new Set([
    ...tasks.filter((task) => task.status === 'running' && center.taskAwaitsApproval(task.id)),
    ...backgroundSubagents.filter((node) => ['running', 'running-recovered'].includes(node.status) && isAgentAwaitingApproval(node.id)),
  ].map((item) => item.id));
  // 序号口径必须与 resolve() 一致：只有活跃任务编号（cancel_task/steer 的 target 序号），已结束的不编号
  const activeIds = center.active(session).map((task) => task.id);
  const taskRows = modelTasks.map((task) => {
    // resultText 优先：240 字 summary 会截断「改走 Bash curl 审批」这类可执行提示（FB-577）
    const resultText = task.resultText ?? task.summary;
    const activeIndex = activeIds.indexOf(task.id);
    const label = activeIndex >= 0 ? `${activeIndex + 1}.` : '-';
    const timeout = commandTimeoutRow(task, undefined, awaitingApproval.has(task.id));
    if (timeout) {
      // Keep terminal results in the model response. Never copy raw command output into the card.
      const terminal = task.status === 'failed' || task.status === 'cancelled' || task.status === 'completed';
      const rest = terminal && resultAfterTimeout(task, resultText);
      const outcome = rest ? `\n${rest}` : '';
      return `${label} ${task.shortName} — ${timeout}${outcome}`;
    }
    const status = `${label} ${task.shortName}：${sessionTaskStatusLabel(awaitingApproval.has(task.id) ? 'awaiting_approval' : task.status)}`;
    const earlier = earlierStopNote(task);
    if (earlier) return `${status} · ${earlier}${resultText ? `\n${resultText}` : ''}`;
    return `${status}${resultText ? `：${resultText}` : ''}`;
  });
  const roots = tasks.filter((task) => !task.commandLimitMs).map((task) => task.workspaceScope.primaryRoot);
  const modelGuidance = commandTimeoutGuidance(tasks, tasks.some((task) => task.commandLimitMs) && Boolean(await clickedRerun(session, ctx.sourceMessageId, ctx.logger)));
  const result: ToolResult<string> = {
    ok: true,
    output: [...taskRows, ...formatBackgroundSubagentRows(backgroundSubagents, snapshot.generatedAt, tasks.some((task) => task.status === 'running'), awaitingApproval)].join('\n'),
    meta: {
      ...sessionTaskMeta('status', tasks, false, awaitingApproval),
      ...(roots.length ? { sessionTaskWorkspaceRoots: [...new Set(roots)] } : {}),
      ...(modelGuidance ? { modelGuidance } : {}),
    },
  };
  // 一条用户消息可触发多轮模型迭代。只缩短模型输出，保留卡片展示与折叠所用的 meta。
  if (!ctx.sourceMessageId) {
    ctx.logger?.debug('task_status dedupe skipped: no sourceMessageId in tool context', { sessionId: session });
    recordTaskStatusAnswer(session, ctx.sourceMessageId, modelTasks, backgroundSubagents, awaitingApproval);
    return result;
  }
  if (shouldReturnTaskStatusUnchangedHint(session, ctx.sourceMessageId, modelTasks, backgroundSubagents, awaitingApproval)) {
    return { ok: true, output: taskStatusUnchangedHint(modelTasks, backgroundSubagents, awaitingApproval), meta: result.meta };
  }
  recordTaskStatusAnswer(session, ctx.sourceMessageId, modelTasks, backgroundSubagents, awaitingApproval);
  return result;
}

type CommandToolExecutor = (
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
) => Promise<ToolResult<string>>;

class Handler implements ToolHandler<Record<string, unknown>, string> {
  constructor(
    readonly schema: typeof delegateTaskSchema,
    private readonly executeFn: CommandToolExecutor,
  ) {}

  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return this.executeFn(args, ctx, canUseTool, onProgress);
  }
}

function moduleFor(
  schema: typeof delegateTaskSchema,
  executeFn: CommandToolExecutor,
): ToolModule<Record<string, unknown>, string> {
  return { schema, createHandler: () => new Handler(schema, executeFn) };
}

export const delegateTaskModule = moduleFor(delegateTaskSchema, (args, ctx, canUseTool, onProgress) =>
  executeDelegateTask(args, ctx, canUseTool, onProgress, { includeTaskIds: true }));
export const steerTaskModule = moduleFor(steerTaskSchema, executeSteerTask);
export const cancelTaskModule = moduleFor(cancelTaskSchema, executeCancelTask);
export const taskStatusModule = moduleFor(taskStatusSchema, executeTaskStatus);
