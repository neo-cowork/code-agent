import { hasBackgroundQuestionAtShutdown } from '../../tools/utils/backgroundQuestionLedger';
import { ExecutedTaskActionsTracker, wasActionExecuted } from './executedTaskActions';
import { readableBrowserPage, browserPageFromOutput } from '../../agent/subagentStepCapConclusion';
import { collectDeliverableFileArtifacts } from '../../tools/artifacts/collectDeliverableFileArtifacts';
import { hasApprovedRmSettlementTargets, takeApprovedRmLeftovers } from '../../session/approvedRmSettlementTargets';
import { settleBackgroundOnTaskComplete } from '../../task/backgroundTaskTerminal';
import { settleWakeCompletionNotice, takeWithheldCompletionNoticeMarks } from '../../task/backgroundWakeCompletionNotice';
import { resolveBackgroundRunSettlement } from '../../session/backgroundRunSettlement';
import { releaseFailedChildWithoutWake, backgroundChildAdmitted, backgroundChildSettled, backgroundParentOwnsChildNotice } from '../../session/backgroundSettlementHold';
import { registerBackgroundRunGrantScope, releaseRunGrantScope } from '../../permissions/runGrantScope';
import { notificationService } from '../infra/notificationService';
import { getConfiguredApplicationRunRegistry } from '../../app/applicationRunRegistry';
import { browserFormReply } from '../../../shared/i18n/sessionTaskDeliveryFailure';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import { extractDeletedTargetBasenames, formatDeleteCompleteReply, getDeleteIncompleteText } from '../../../shared/i18n/deleteIncomplete';
import { detectMessageLanguage } from '../../../shared/sessionTitlePrompt';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { isBashToolName } from '../../tools/toolNames';
import { isApprovedRmTaskShellCommand } from '../../security/approvedRmCommandMatch';
import { BACKGROUND_TASK_DELETE_INCOMPLETE, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../shared/constants';
import { getMaxIterations } from '../cloud/featureFlagService';
import { resolveStoppedTaskOutcome } from './sessionTaskStopConclusion';
import type { AgentEvent, Message, MessageAttachment, TaskProgressData, ToolProgressData } from '../../../shared/contract';
import type { Task, TaskFailure, TaskOutcome, TaskProgress } from '../../../shared/contract/backgroundTask';
import type { ToolCall, ToolResult } from '../../../shared/contract/tool';
import type { NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import type { WorkspaceScope } from '../../../shared/contract/project';
import type { BackgroundRunOptions } from '../../task/backgroundApproval';
import { getSessionManager } from '../infra/sessionManager';
import { createLogger } from '../infra/logger';
import { getTaskManager, type TaskManager, type TaskManagerEvent } from '../../task/TaskManager';
import { SESSION_STOP_REQUESTED_EVENT } from '../../task/taskManagerTypes';
import { getBackgroundApprovalWithdrawalText } from '../../../shared/i18n/backgroundApprovalWithdrawal';
import { SessionTaskSlotLedger, getSessionTaskConcurrencyPool, type SessionTaskSlotLedgerOptions, type SessionTaskSlotRecovery } from './sessionTaskSlotLedger';
import { projectSessionCommandTask } from './sessionCommandTaskProjection';
import { registerBrowserTakeoverHandoff } from './browserTakeoverTaskHandoff';
import { createForegroundWake } from './foregroundWake';
import { relayedInputMetadata } from './relayedInput';
import { BackgroundShellHold } from './backgroundShellHold';
import { SessionTaskWaitHold } from './sessionTaskWaitHold';
import { clearSessionCommandTaskMarker, markSessionCommandTaskRunning } from './sessionCommandTaskRestartRecovery';
import { handleTerminalProjectionFailure, noteLimitAfterHelper, projectTerminalResult } from './terminalResultProjection';
import { getConfigService } from '../core/configService';
import { formatSessionCommandTaskIdleFailure, formatSessionTaskApprovalWaitFailure } from '../../../shared/i18n/sessionTaskSlot';
import { SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS, resolveSessionCommandTaskIdleTimeoutMs } from '../../../shared/constants/sessionCommandCenter';
import type { RuntimeInputMode } from '../../../shared/contract/conversationEnvelope';
import { RUNTIME_INPUT_REDIRECT_LINE, RUNTIME_INPUT_SUPPLEMENT_LINE } from '../../../shared/constants/runtimeInput';
import { commandMayAwaitSystemPrompt } from '../../task/macosAutomationPrompt';
import { composeModelResultText, readOutcomeFields, type SessionTaskEventData, CompletionChecks } from './sessionTaskOutcomeFields';
import { clearAllBackgroundRunScreenshotDemotions, collectBackgroundTaskDeliverables, prepareSettledBackgroundTaskReport, projectSettledBackgroundOutputRefs, syncBackgroundTaskScreenshotPolicy } from './backgroundTaskReportCleanup';
import { isBuiltInScreenshotAnalysisResult, screenshotTaskReport, trackScreenshotCall, type ScreenshotTaskState } from '../desktop/screenshotReport';
import { appendBashStep, bashStepFromProgress, withSuccessfulToolCall, withToolCallOutcome } from '../../agent/bashStepOutcome';
import { closePlanningTasksForHandoff, pendingDraftLeftovers, linkPlanningTasksToHandoff } from './sessionWorkHandoff';
import type { EarlierStop } from './timedOutCommandRerun';

import { resolveRunUserRuleContext, type RunUserRuleContext } from '../../permissions/runPolicySnapshot';

const logger = createLogger('SessionCommandCenter');

type SessionCommandTaskStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';

export interface SessionCommandTask extends ScreenshotTaskState, Pick<Task, 'leftoverPaths' | 'deletePrivacyFolder'> {
  id: string;
  sessionId: string;
  title: string;
  shortName: string; givenShortName?: string; // 上屏短名（有损归一化）；派活时写的原名，只供 resolve() 精确点名
  laneKey: string;
  submissionKey: string;
  prompt: string;
  workspaceScope: WorkspaceScope;
  status: SessionCommandTaskStatus;
  attempt: number;
  retryOf?: {
    taskId: string;
    status: Extract<SessionCommandTaskStatus, 'failed' | 'cancelled'>;
    detail?: string;
  };
  createdAt: number;
  updatedAt: number;
  detail?: string;
  outcome?: TaskOutcome; rawDetail?: string; verdict?: TaskFailure['verdict']; conclusion?: string; // 助手自报结局；原始说明只进展开详情；宿主判决码；收尾说明
  summary?: string;
  /** 模型侧结果文本：detail 规范化后按 SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS 封顶（超限带截断标记）；UI/账本仍读 240 字 summary。 */
  resultText?: string;
  resultDisplayText?: string; // Public result when the model result carries private execution details.
  desktopVerification?: 'unverified';
  commandLimitMs?: number; rerunsStoppedCommand?: true; earlierStop?: EarlierStop; // 后两项：这件任务是超时命令的重跑；助手自己的命令到过时限，但它还在继续
  sensitiveStepReport?: string;
  browserTakeoverWaiting?: true;
  browserTakeoverServiceKey?: string;
  stopped?: { content: string; kind: 'step_cap' | 'no_conclusion' | 'error' };
  /** 这个任务自己的工具调用确认产出的文件交付物（按 taskId 归属的 tool_call_end 累积，终态写进 [任务结果]）。 */
  deliverableArtifacts?: NormalizedToolArtifactMeta[];
  attachments?: MessageAttachment[];
  options?: BackgroundRunOptions;
  parentRunId?: string;
  parentTurnId?: string;
  toolCallId?: string;
  /**
   * 审批卡「用户原话」锚点：spawn 时捕获的发起轮用户消息 id（排队任务可能很晚才开工，
   * 届时会话里已有更新的用户消息——必须存任务上随 launch 带走，不能开工时再查）。
   */
  approvalQuoteMessageId?: string;
  pendingDraftPath?: string;
  progress?: TaskProgress;
  /** 用户在成员视图直接给这个任务补话/改道的次数（N-SUBAGENT-INPUT）；终态唤醒摘要据此带一句。 */
  userInputCount?: number;
  /** 宿主内部标记：回收时在途命令可能卡在系统授权框，前台唤醒改投固定回复、不起模型轮（FB-4070）。 */
  reapedAtSystemPrompt?: boolean;
  /** 宿主核验已删掉的受批删除目标文件名（仅 basename，无目录），用于单句完成回执。 */
  deletedTargetBasenames?: string[];
  browserFormReceipt?: 'verified' | 'sent';
  browserFormInterrupted?: boolean;
  /** Safe labels for mutating desktop/browser actions that succeeded before an abnormal stop (FB-6022). */
  executedActions?: string[]; sentActions?: true; // Some of them were clicks, key presses or typing, so the user has to be told to check first.
}

/** 谁在 steer：团长的 steer_task 工具（缺省）还是用户在成员视图亲手补的话。 */
export interface SteerOptions {
  origin: 'user';
  mode: RuntimeInputMode;
  memberName: string;
  /** 渲染层生成的稳定消息 id / 时间戳：排队路径落库用，与乐观展示同一身份 */
  messageId?: string;
  timestamp?: number;
}

export interface SpawnSessionTaskInput extends Pick<SessionCommandTask,
  'sessionId' | 'title' | 'shortName' | 'givenShortName' | 'laneKey' | 'submissionKey' | 'prompt' | 'workspaceScope' | 'pendingDraftPath'
> {
  timeoutRerun?: boolean;
  queueWhenFull?: boolean;
  attachments?: MessageAttachment[];
  options?: BackgroundRunOptions;
  parentRunId?: string;
  parentTurnId?: string;
  toolCallId?: string;
  /** 审批卡「用户原话」锚点：发起这次 spawn 的那一轮的用户消息 id，存入任务随 launch 带走。 */
  approvalQuoteMessageId?: string;
}

export type SpawnSessionTaskResult =
  | { outcome: 'started' | 'queued' | 'reused' | 'already_running'; task: SessionCommandTask }
  | { outcome: 'requires_choice'; active: SessionCommandTask[] };

export type SessionTaskReferenceResult =
  /** recorded=false：指令已进任务书，但主会话记录没写成——回执要告诉用户「已送到、没记下、别重发」 */
  | { outcome: 'resolved'; task: SessionCommandTask; recorded?: boolean }
  | { outcome: 'missing' }
  | { outcome: 'ambiguous'; candidates: SessionCommandTask[] };

const TERMINAL = new Set<SessionCommandTaskStatus>(['completed', 'failed', 'cancelled']);
const TASK_LIFECYCLE_EVENTS = ['task_started', 'task_completed', 'task_waiting_for_user', 'task_error', 'task_cancelled'] as const;

/**
 * progress.lastToolFailure 的准入码表（N-MEDIA-GEN-MUSIC-FALLBACK-FU1）：只登记
 * 「用户能自救」的结构化失败 code，命中才落 lastToolFailure，任务行终态才有人话出路。
 * 渲染端消费登记表：REGISTERED_TOOL_ERROR_CODES
 * （src/renderer/utils/toolExecutionPresentation.ts）+ 文案
 * （src/renderer/i18n/toolErrorCodes.ts）。新增 code 时三处同步。
 */
const LAST_TOOL_FAILURE_CODES: ReadonlySet<string> = new Set([
  'MUSIC_SERVICE_UNAVAILABLE',
  'MUSIC_SERVICE_UNAVAILABLE_NO_ALTERNATIVE',
]);

type TerminalTaskStatus = Extract<SessionCommandTaskStatus, 'completed' | 'failed' | 'cancelled'>;

interface SessionCommandCenterDependencies {
  projectTerminalResult?: (task: SessionCommandTask, status: TerminalTaskStatus) => Promise<void>;
  /** 排队任务收到用户补话时落主会话记录（运行中路径由运行时 injectSteerMessage 落，不在这里重复） */
  persistMemberInput?: (sessionId: string, message: Message) => Promise<void>;
  wakeForegroundBrain?: (task: SessionCommandTask, status: TerminalTaskStatus) => Promise<void>;
  slotLedgerOptions?: Omit<SessionTaskSlotLedgerOptions, 'onRecovery'>;
  slotRecoveryLocale?: 'zh' | 'en';
}

function taskId(): string {
  return `session-work-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function compactSummary(value: string | undefined, fallback: string): string {
  const normalized = value?.replace(/\s+/g, ' ').trim();
  if (!normalized) return fallback;
  return Array.from(normalized).slice(0, 240).join('');
}

export class SessionCommandCenter {
  private readonly completions = new CompletionChecks();
  private readonly startedToolCallsByTask = new Map<string, Set<string>>();
  // Queued tasks have no registry handle. Keep cancellations visible through both message writes.
  private readonly interruptedByQuit = new Set<string>();
  private readonly unprojected = new Map<string, string>();
  get pendingStopTasks(): ReadonlyMap<string, string> { return this.unprojected; }

  private readonly tasksBySession = new Map<string, Map<string, SessionCommandTask>>();
  private readonly ledgers = new Map<string, SessionTaskSlotLedger>();
  /** 在途工具调用的名字（`${taskId}:${toolCallId}` → 工具名）；tool_call_end 即删，只活在途调用。 */
  private readonly toolNamesByCallId = new Map<string, string>();
  /** 每个任务最近一次工具调用带的网址：任务没做完就停时，结论里说「最后停留在哪」。 */
  private readonly lastUrlByTask = new Map<string, string>();
  /** 主循环报过「撞步数上限」的任务（agent error 事件 code）。 */
  private readonly stepCapHitTasks = new Set<string>();
  private readonly nonDeleteActivityTasks = new Set<string>();
  private readonly shellCommandsByTask = new Map<string, Array<{
    callId: string;
    command: string;
    workingDirectory?: string;
    observedCwd?: string;
  }>>();
  /** 在途 shell 调用的命令文本（key 同 toolNamesByCallId），只供回收时判断是否可能卡在系统授权框。 */
  private readonly shellCommandsByCallId = new Map<string, string>();
  private readonly executedActions = new ExecutedTaskActionsTracker();
  /** 子 run 起了后台 Bash 又没再调工具就结束：挂起收尾，等命令退出（见 backgroundShellHold.ts）。 */
  private readonly shellHold = new BackgroundShellHold();
  /** 空闲回收的「在等人」豁免：助手提问未答 / 审批等待未到上限（见 sessionTaskWaitHold.ts）。 */
  private readonly waitHold: SessionTaskWaitHold;
  private readonly manager: TaskManager;
  private readonly projectTerminalResult: NonNullable<SessionCommandCenterDependencies['projectTerminalResult']>;
  private readonly persistMemberInput: NonNullable<SessionCommandCenterDependencies['persistMemberInput']>;
  private readonly wakeForegroundBrain: NonNullable<SessionCommandCenterDependencies['wakeForegroundBrain']>;
  private readonly slotLedgerOptions: NonNullable<SessionCommandCenterDependencies['slotLedgerOptions']>;
  private readonly userRuleContexts = new WeakMap<SessionCommandTask, RunUserRuleContext>();
  private readonly slotRecoveryLocale?: SessionCommandCenterDependencies['slotRecoveryLocale'];
  private readonly stopAgentEventObservation?: () => void;
  private readonly onTaskEvent = (event: TaskManagerEvent): void => {
    void this.handleTaskEvent(event);
  };
  /** 用户 Stop：排队中的任务尚无 run 可 abort，在这里直接终态化，且不得被前序任务的收线再放行启动。 */
  private readonly onSessionStopRequested = (event: { sessionId: string }): void => {
    for (const task of this.tasksBySession.get(event.sessionId)?.values() ?? []) {
      if (task.status === 'queued') void this.settle(task, 'cancelled', '任务在开始前被取消。');
    }
  };

  constructor(
    manager: TaskManager = getTaskManager(),
    dependencies: SessionCommandCenterDependencies = {},
  ) {
    this.manager = manager;
    // The shell already owns the timeout notice. Internal replacement needs no second stop note.
    this.projectTerminalResult = async (task, status) => {
      if (status === 'cancelled' && this.shellHold.commands.isSuperseded(task)) return;
      await (dependencies.projectTerminalResult ?? projectTerminalResult)(task, status);
    };
    this.persistMemberInput = dependencies.persistMemberInput
      ?? ((sessionId, message) => getSessionManager().addMessageToSession(sessionId, message));
    this.wakeForegroundBrain = dependencies.wakeForegroundBrain ?? createForegroundWake();
    this.slotLedgerOptions = dependencies.slotLedgerOptions ?? {};
    this.slotRecoveryLocale = dependencies.slotRecoveryLocale;
    this.waitHold = new SessionTaskWaitHold(this.manager, (slot) => this.ledger(slot.sessionId).touch(slot.workItemId));
    for (const eventName of TASK_LIFECYCLE_EVENTS) {
      this.manager.on(eventName, this.onTaskEvent);
    }
    this.manager.on(SESSION_STOP_REQUESTED_EVENT, this.onSessionStopRequested);
    if (typeof this.manager.observeAgentEvents === 'function') {
      this.stopAgentEventObservation = this.manager.observeAgentEvents((sessionId, event, taskId) => {
        this.handleAgentProgressEvent(sessionId, event, taskId);
      });
    }
  }

  async spawn(input: SpawnSessionTaskInput, priority = false): Promise<SpawnSessionTaskResult> {
    const delegatedUserRuleContext = resolveRunUserRuleContext(input.sessionId, input.parentRunId);
    const tasks = this.list(input.sessionId);
    const alreadyRunning = this.shellHold.commands.findDuplicate(tasks, input);
    const previous = tasks.findLast((task) => task.submissionKey === input.submissionKey);
    const match = alreadyRunning ?? previous;
    const ledger = this.ledger(input.sessionId);
    const open = match && !TERMINAL.has(match.status) ? match : undefined;
    const helperId = open ? (this.shellHold.commands.canRestart(open, input) ? open.id : undefined)
      : this.shellHold.commands.leftoverHelper(input, tasks);
    if (helperId) {
      const live = this.tasks(input.sessionId).get(helperId);
      if (!live) throw new Error('TASK_SETTLEMENT_UNAVAILABLE');
      // The helper gives its slot back first, so a full pool can only mean "wait" here, never "ask".
      return this.shellHold.commands.restart(live, ledger, (detail) => this.settle(live, 'cancelled', detail),
        this.manager, () => this.spawn({ ...input, queueWhenFull: true }, true), (id) => this.launchIfPresent(input.sessionId, id));
    }
    if (alreadyRunning) {
      this.linkPlanningRow(alreadyRunning);
      return { outcome: 'already_running', task: { ...alreadyRunning } };
    }
    const id = taskId();
    const admission = ledger.admit({
      workItemId: id,
      sessionId: input.sessionId,
      laneKey: input.laneKey,
      submissionKey: input.submissionKey,
    }, { queueWhenFull: input.queueWhenFull, priority, timedOutId: this.shellHold.commands.canRestart(previous, input) ? previous?.id : undefined });

    if (admission.outcome === 'requires_choice') return { outcome: 'requires_choice', active: this.active(input.sessionId) };
    if (admission.outcome === 'reused') {
      const reused = tasks.find((task) => task.id === admission.slot.workItemId);
      if (!reused) throw new Error(`Reused task ${admission.slot.workItemId} is missing from the session ledger`);
      this.linkPlanningRow(reused);
      return { outcome: 'reused', task: { ...reused } };
    }

    const now = Date.now();
    const task: SessionCommandTask = {
      id,
      sessionId: input.sessionId,
      title: input.title,
      shortName: input.shortName, givenShortName: input.givenShortName,
      laneKey: input.laneKey,
      submissionKey: input.submissionKey,
      prompt: input.prompt,
      workspaceScope: input.workspaceScope,
      status: admission.outcome === 'started' ? 'running' : 'queued',
      attempt: admission.slot.attempt,
      ...(admission.slot.attempt > 1 && previous && (previous.status === 'failed' || previous.status === 'cancelled')
        ? { retryOf: { taskId: previous.id, status: previous.status, ...(previous.detail ? { detail: previous.detail } : {}) } }
        : {}),
      createdAt: now,
      updatedAt: now,
      attachments: input.attachments,
      options: input.options,
      parentRunId: input.parentRunId,
      parentTurnId: input.parentTurnId,
      toolCallId: input.toolCallId,
      approvalQuoteMessageId: input.approvalQuoteMessageId,
      ...(input.pendingDraftPath ? { pendingDraftPath: input.pendingDraftPath } : {}),
    };
    if (input.timeoutRerun) this.shellHold.commands.bindRetry(task, tasks);
    this.userRuleContexts.set(task, delegatedUserRuleContext);
    this.tasks(input.sessionId).set(id, task);
    this.unprojected.set(id, task.sessionId);
    syncBackgroundTaskScreenshotPolicy(task);
    backgroundChildAdmitted(task);
    registerBackgroundRunGrantScope(task.sessionId, task.id, task.parentRunId);
    this.projectTask(task);
    this.linkPlanningRow(task);
    if (admission.outcome === 'started') this.launch(task);
    return { outcome: admission.outcome, task: { ...task } };
  }

  list(sessionId: string): SessionCommandTask[] {
    return [...this.tasks(sessionId).values()]
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((task) => this.shellHold.commands.snapshot(task));
  }

  heldShellStatusForModel(taskId: string): string | undefined {
    return this.shellHold.runningModelNote(taskId);
  }

  taskAwaitsApproval(taskId: string): boolean {
    return this.waitHold.taskAwaitsApproval(taskId);
  }

  active(sessionId: string): SessionCommandTask[] {
    return this.list(sessionId).filter((task) => !TERMINAL.has(task.status));
  }

  resolve(sessionId: string, target?: string): SessionTaskReferenceResult {
    const active = this.active(sessionId);
    const normalized = target?.trim().toLocaleLowerCase();
    if (!normalized) {
      if (active.length === 1) return { outcome: 'resolved', task: active[0] };
      if (active.length === 0) return { outcome: 'missing' };
      return { outcome: 'ambiguous', candidates: active };
    }

    const ordinal = Number(normalized);
    const exact = active.filter((task, index) => (
      task.id.toLocaleLowerCase() === normalized
      || task.shortName.toLocaleLowerCase() === normalized
      || task.givenShortName?.toLocaleLowerCase() === normalized
      || task.title.toLocaleLowerCase() === normalized
      || (Number.isInteger(ordinal) && ordinal === index + 1)
    ));
    if (exact.length === 1) return { outcome: 'resolved', task: exact[0] };
    if (exact.length > 1) return { outcome: 'ambiguous', candidates: exact };

    const partial = active.filter((task) => (
      task.shortName.toLocaleLowerCase().includes(normalized)
      || task.title.toLocaleLowerCase().includes(normalized)
    ));
    if (partial.length === 1) return { outcome: 'resolved', task: partial[0] };
    if (partial.length > 1) return { outcome: 'ambiguous', candidates: partial };
    return { outcome: 'missing' };
  }

  async steer(
    sessionId: string,
    target: string | undefined,
    instruction: string,
    steerOptions?: SteerOptions,
  ): Promise<SessionTaskReferenceResult> {
    const resolution = this.resolve(sessionId, target);
    if (resolution.outcome !== 'resolved') return resolution;
    if (this.completions.has(resolution.task.id)) return { outcome: 'missing' };
    // resolve() 经 list() 拿到的是快照拷贝；改 prompt / 计数必须落到台账里那份，否则排队任务
    // 开工时读到的还是老任务书（此前团长 steer_task 排队任务就是这样静默丢的）。
    const task = this.tasks(sessionId).get(resolution.task.id) ?? resolution.task;
    if (steerOptions?.origin === 'user') {
      task.userInputCount = (task.userInputCount ?? 0) + 1;
      syncBackgroundTaskScreenshotPolicy(task, instruction);
    }
    if (task.status === 'queued') {
      // 还没开工：写进任务书。改道要带改道指令行，否则开工时仍沿用原思路
      task.prompt = steerOptions?.mode === 'redirect'
        ? `${task.prompt}\n\n改道要求：${instruction}\n${RUNTIME_INPUT_REDIRECT_LINE}`
        : `${task.prompt}\n\n补充要求：${instruction}`;
      task.updatedAt = Date.now();
      if (steerOptions) {
        // 主对话落一条 isMeta+memberInput 记录（刷新/回放/团长汇总都看得见；运行中路径由运行时落）。
        // 任务书已经改了，落库失败不能抛成「没送到」——用户会重发、指令重复追加；降级成「已送到、没记下」。
        const timestamp = steerOptions.timestamp ?? task.updatedAt;
        try {
          await this.persistMemberInput(sessionId, {
          id: steerOptions.messageId ?? `member-input-${task.id}-${timestamp}`,
          role: 'user',
          content: instruction,
          timestamp,
          isMeta: true,
          source: 'system',
          metadata: {
            workbench: { runtimeInputMode: steerOptions.mode },
            memberInput: { memberId: task.id, memberName: steerOptions.memberName, mode: steerOptions.mode },
          },
        });
        } catch (error) {
          logger.warn('Queued task accepted member input but the session record failed', {
            taskId: task.id,
            message: error instanceof Error ? error.message : String(error),
          });
          return { outcome: 'resolved', task: { ...task }, recorded: false };
        }
      }
      return { outcome: 'resolved', task: { ...task } };
    }
    // 用户亲手补的话：与主输入框同一套两档指令行（补充/改道），并把 runtimeInputMode + memberInput
    // 挂到落库元数据上——改道由运行时出回执，主对话按 memberInput 折叠成一行记录。
    const outcome = steerOptions
      ? await this.manager.interruptBackgroundTask(
        task.id,
        instruction,
        task.attachments,
        {
          ...(task.options ?? { mode: 'normal' }),
          turnSystemContext: [
            ...(task.options?.turnSystemContext ?? []),
            steerOptions.mode === 'redirect' ? RUNTIME_INPUT_REDIRECT_LINE : RUNTIME_INPUT_SUPPLEMENT_LINE,
          ],
        },
        {
          workbench: { runtimeInputMode: steerOptions.mode },
          memberInput: { memberId: task.id, memberName: steerOptions.memberName, mode: steerOptions.mode },
        },
      )
      : await this.manager.interruptBackgroundTask(task.id, instruction, task.attachments, task.options, relayedInputMetadata('delegated-task', task));
    if (!outcome) return { outcome: 'missing' };
    task.updatedAt = Date.now();
    return { outcome: 'resolved', task: { ...task } };
  }

  async cancel(sessionId: string, target?: string): Promise<SessionTaskReferenceResult> {
    const resolution = this.resolve(sessionId, target);
    if (resolution.outcome !== 'resolved') return resolution;
    if (this.completions.has(resolution.task.id)) return { outcome: 'missing' };
    const task = resolution.task;
    if (task.status === 'queued') {
      await this.settle(task, 'cancelled', '任务在开始前被取消。');
      return { outcome: 'resolved', task: { ...task } };
    }
    if (this.shellHold.isHeld(task.id)) {
      const live = this.tasksBySession.get(sessionId)?.get(task.id);
      if (live) await this.settle(live, 'cancelled', '任务已取消。');
      return { outcome: 'resolved', task: { ...(live ?? task) } };
    }
    const accepted = await this.manager.cancelBackgroundTask(task.id);
    if (!accepted) return { outcome: 'missing' };
    task.status = 'cancelling';
    task.updatedAt = Date.now();
    return { outcome: 'resolved', task: { ...task } };
  }

  async replace(input: SpawnSessionTaskInput, target: string): Promise<{
    cancellation: SessionTaskReferenceResult;
    replacement?: SpawnSessionTaskResult;
  }> {
    const ledger = this.ledger(input.sessionId);
    ledger.holdDrain();
    try {
      const cancellation = await this.cancel(input.sessionId, target);
      if (cancellation.outcome !== 'resolved') return { cancellation };
      const replacement = await this.spawn({ ...input, queueWhenFull: true }, true);
      return { cancellation, replacement };
    } finally {
      for (const slot of ledger.releaseDrain()) this.launchIfPresent(input.sessionId, slot.workItemId);
    }
  }

  dispose(): void {
    for (const eventName of TASK_LIFECYCLE_EVENTS) {
      this.manager.off(eventName, this.onTaskEvent);
    }
    this.manager.off(SESSION_STOP_REQUESTED_EVENT, this.onSessionStopRequested);
    for (const ledger of this.ledgers.values()) ledger.dispose();
    this.stopAgentEventObservation?.();
    this.shellHold.dispose();
    this.startedToolCallsByTask.clear();
    this.toolNamesByCallId.clear();
    this.shellCommandsByCallId.clear();
    this.nonDeleteActivityTasks.clear();
    this.shellCommandsByTask.clear();
    this.waitHold.clear();
    clearAllBackgroundRunScreenshotDemotions();
  }

  private linkPlanningRow(task: SessionCommandTask): void {
    try {
      linkPlanningTasksToHandoff(task.sessionId, task);
    } catch (error) {
      logger.warn('Failed to link a planning row to its background task', {
        taskId: task.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private closePlanningRow(task: SessionCommandTask): void {
    try {
      closePlanningTasksForHandoff(task);
    } catch (error) {
      logger.warn('Failed to close the planning row for a settled background task', {
        taskId: task.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private tasks(sessionId: string): Map<string, SessionCommandTask> {
    let tasks = this.tasksBySession.get(sessionId);
    if (!tasks) {
      tasks = new Map();
      this.tasksBySession.set(sessionId, tasks);
    }
    return tasks;
  }

  private ledger(sessionId: string): SessionTaskSlotLedger {
    let ledger = this.ledgers.get(sessionId);
    if (!ledger) {
      ledger = new SessionTaskSlotLedger(sessionId, getSessionTaskConcurrencyPool(), {
        slotTimeoutMs: resolveSessionCommandTaskIdleTimeoutMs(undefined, SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS),
        shouldSkipExpiry: (slot) => this.waitHold.shouldSkipIdleExpiry(slot),
        ...this.slotLedgerOptions,
        onCapacityAvailable: (slots) => {
          for (const slot of slots) this.launchIfPresent(sessionId, slot.workItemId);
        },
        onRecovery: (recovery) => this.handleSlotRecovery(sessionId, recovery),
      });
      this.ledgers.set(sessionId, ledger);
    }
    return ledger;
  }

  private handleSlotRecovery(sessionId: string, recovery: SessionTaskSlotRecovery): void {
    let locale = this.slotRecoveryLocale ?? 'zh';
    if (!this.slotRecoveryLocale) {
      try {
        locale = getConfigService().getSettings().ui.language;
      } catch (error) {
        logger.warn('Failed to read UI locale for task slot recovery; using Chinese fallback', {
          sessionId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    try {
      for (const { slot, occupiedMs } of recovery.expired) {
        const task = this.tasksBySession.get(sessionId)?.get(slot.workItemId);
        if (!task || TERMINAL.has(task.status)) continue;
        // 回收此刻审批还挂着 = 这轮到期是「等审批等到上限」造成的（豁免期内审批在，
        // 就不会被静默空闲回收），说审批句；否则按静默空闲句。
        const waitMs = this.waitHold.approvalWaitMs(task.id, Date.now());
        // 结论：macOS 没有公开 API 能关掉系统自己弹出的 TCC 自动化授权框（Apple 论坛
        // thread/666528 里授权调用本身还能无限阻塞）；靠辅助功能替用户点系统框既要多一项
        // 权限、又可能误点「允许」，已否决。所以回收后只能如实告诉用户框可能还在，不假装关掉。
        const mayAwaitSystemPrompt = this.mayAwaitSystemPrompt(task.id);
        if (mayAwaitSystemPrompt) task.reapedAtSystemPrompt = true;
        const detail = waitMs !== undefined
          ? formatSessionTaskApprovalWaitFailure({ waitMs, locale, mayAwaitSystemPrompt })
          : formatSessionCommandTaskIdleFailure({ idleMs: occupiedMs, locale, mayAwaitSystemPrompt });
        void this.settle(task, 'failed', detail);
        this.cancelIdleRun(task.id);
      }
    } finally {
      for (const slot of recovery.startable) {
        const next = this.tasks(sessionId).get(slot.workItemId);
        if (next) this.launch(next);
      }
    }
  }

  private mayAwaitSystemPrompt(taskId: string): boolean {
    const prefix = `${taskId}:`;
    for (const [key, command] of this.shellCommandsByCallId) {
      if (key.startsWith(prefix) && commandMayAwaitSystemPrompt(command)) return true;
    }
    return false;
  }

  // Snapshot before session cancellation can synchronously emit task_cancelled.
  beginStopIntentShutdown(): void {
    for (const [id, sessionId] of this.unprojected) {
      if (this.tasksBySession.get(sessionId)?.get(id)?.status === 'running'
        && this.manager.getBackgroundTaskState(id)?.status !== 'cancelling') this.interruptedByQuit.add(id);
    }
  }

  // All sessions have withdrawn their queues. Persist stop even if a tool never returns.
  settleStoppedDelegations(): void {
    for (const [id, sessionId] of this.unprojected) {
      const task = this.tasksBySession.get(sessionId)?.get(id);
      if (task && !TERMINAL.has(task.status)) void this.settle(task, 'cancelled');
    }
  }

  private launchIfPresent(sessionId: string, id: string): void {
    const next = this.tasks(sessionId).get(id);
    if (next && !TERMINAL.has(next.status)) this.launch(next);
  }

  private launch(task: SessionCommandTask): void {
    task.status = 'running';
    task.updatedAt = Date.now();
    this.projectTask(task);
    const delegatedUserRuleContext = this.userRuleContexts.get(task) ?? {};
    this.userRuleContexts.set(task, { roleId: delegatedUserRuleContext.roleId });
    markSessionCommandTaskRunning({ ...task, permissionRoleId: delegatedUserRuleContext.roleId });
    const failLaunch = (error: unknown): void => {
      void this.settle(task, 'failed', error instanceof Error ? error.message : String(error));
    };
    try {
      void this.manager.startBackgroundTask(
        task.id,
        task.sessionId,
        task.prompt,
        task.attachments,
        {
          ...task.options,
          mode: task.options?.mode ?? 'normal',
          runRegistration: 'auxiliary',
          isLaunchCancelled: () => task.status === 'cancelled',
          delegatedUserRuleContext,
          runId: task.id,
          parentRunId: task.parentRunId,
          approvalQuoteMessageId: task.approvalQuoteMessageId,
        },
        relayedInputMetadata('delegated-task', task),
        task.workspaceScope,
        task.title,
        task.shortName,
      ).catch(failLaunch);
    } catch (error) {
      failLaunch(error);
    }
  }

  private projectProgress(task: SessionCommandTask): void {
    if (!TERMINAL.has(task.status)) this.projectTask(task);
  }

  private async handleTaskEvent(event: TaskManagerEvent): Promise<void> {
    const data = event.data as SessionTaskEventData | undefined;
    const id = typeof data?.taskId === 'string' ? data.taskId : undefined;
    if (!id) return;
    const task = this.tasksBySession.get(event.sessionId)?.get(id);
    if (!task || TERMINAL.has(task.status) || this.completions.has(task.id)) return;

    if (event.type !== 'task_started') Object.assign(task, readOutcomeFields(data));
    if (event.type === 'task_started') {
      task.status = 'running';
      task.updatedAt = Date.now();
      return;
    }
    const stepCap = this.stepCapHitTasks.has(task.id) ? { max: task.options?.maxIterations ?? getMaxIterations() } : undefined;
    if (event.type === 'task_waiting_for_user' && !TERMINAL.has(task.status) && typeof data?.serviceKey === 'string') {
      const status = registerBrowserTakeoverHandoff(task, data.serviceKey);
      await this.settle(task, status, typeof data.detail === 'string' ? data.detail : undefined);
      return;
    }
    if (event.type === 'task_completed') {
      const conclusion = typeof data?.conclusion === 'string' ? data.conclusion : undefined;
      const artifacts = Array.isArray(data?.artifacts) ? data.artifacts as NormalizedToolArtifactMeta[] : undefined;
      const held = this.shellHold.hold(task.id, ({ note, exited, modelNote }) => {
        // 命令已退出：命令结果就是结果，子 run 启动时的说明（「已启动…仍在运行」）已过时，不带入。
        // 到上限仍在运行：说明当前状态，并把启动说明明确标成早先的说明。
        const detail = exited || !conclusion ? note : `${note} 任务启动时的说明：${conclusion}`;
        void this.settle(task, 'completed', detail, artifacts, true, modelNote);
      });
      if (held) {
        logger.info('Deferring task settlement until its background command exits', { taskId: task.id });
        return;
      }
      const input = {
        status: 'completed' as const,
        detail: conclusion,
        requestedFileDelivered: data?.requestedWrite?.outcome === 'written_this_run'
          && collectBackgroundTaskDeliverables(artifacts, task).some((file) => data.requestedWrite?.files.some(({ path }) => path === file.path)),
        lastUrl: this.lastUrlByTask.get(task.id),
        stepCap, sentActions: this.executedActions.sentActions(task.id, resolveSessionTaskResultLocale()),
      };
      let stopped = resolveStoppedTaskOutcome(input);
      const resultCheck = this.completions.check(task, conclusion, stopped.status === 'completed'
        && !input.requestedFileDelivered && !artifacts?.length && !stepCap);
      if (resultCheck) {
        const unfinished = await this.shellHold.commands.trackCheck(task.id, resultCheck);
        if (this.tasksBySession.get(event.sessionId)?.get(id) !== task || TERMINAL.has(task.status)) return;
        if (unfinished) stopped = resolveStoppedTaskOutcome({ ...input, reportedUnfinished: true });
      }
      if (stopped.notice && stopped.kind) task.stopped = { content: stopped.notice, kind: stopped.kind };
      await this.settle(task, stopped.status, stopped.detail, stopped.status === 'completed' ? artifacts : undefined,
        stopped.status === 'completed' && stopped.kind !== 'step_cap');
      return;
    }
    if (event.type === 'task_error') {
      const rawError = typeof data?.error === 'string' ? data.error : '执行失败';
      if (task.verdict === 'browser_capacity') return this.settle(task, 'failed', rawError);
      if (task.browserFormReceipt && !task.verdict && !task.reapedAtSystemPrompt && !stepCap) {
        task.browserFormInterrupted = true;
        const detail = browserFormReply[resolveSessionTaskResultLocale()][task.browserFormReceipt];
        task.stopped = { content: detail, kind: 'error' };
        return this.settle(task, 'failed', detail);
      }
      const lastUrl = this.lastUrlByTask.get(task.id);
      // The model can report unfinished work in its final turn after the host reaches the step cap.
      const stopped = stepCap && task.outcome && task.outcome.status !== 'done' && !task.verdict
        ? resolveStoppedTaskOutcome({ status: 'completed', detail: rawError, lastUrl, stepCap, sentActions: this.executedActions.sentActions(task.id, resolveSessionTaskResultLocale()) })
        : resolveStoppedTaskOutcome({ status: 'failed', detail: rawError, lastUrl, sentActions: this.executedActions.sentActions(task.id, resolveSessionTaskResultLocale()), hostWritten: Boolean(task.verdict || task.outcome || task.rawDetail) });
      if (stopped.notice && stopped.kind) task.stopped = { content: stopped.notice, kind: stopped.kind };
      await this.settle(task, 'failed', rawError, undefined, true);
      return;
    }
    if (event.type === 'task_cancelled') {
      if (!TERMINAL.has(task.status) && typeof data?.conclusion === 'string' && data.conclusion.trim()) task.conclusion = data.conclusion;
      await this.settle(task, 'cancelled', this.shellHold.commands.supersededDetail(task) ?? (data?.cancellationReason === 'approval-withdrawn'
        ? getBackgroundApprovalWithdrawalText(resolveSessionTaskResultLocale())
        : typeof data?.detail === 'string' ? data.detail : '任务已取消。'),
        // A declined tool carries a detail from resolveBackgroundRunCompletion. Manual stops do not.
        undefined, !!task.pendingDraftPath && typeof data?.detail === 'string' && !data.cancellationReason);
    }
  }

  private handleAgentProgressEvent(sessionId: string, event: AgentEvent, taskId?: string): void {
    if (!taskId) return;
    const task = this.tasksBySession.get(sessionId)?.get(taskId);
    if (!task || TERMINAL.has(task.status)) return;

    // tool_progress 是守门器的定时心跳（每 5s 必发，挂死的 Bash 也照发），无条件 touch
    // 会给挂死命令无限续命（FB-451）。inactiveMs 是工具自己的真实进展钟（有真输出才
    // 归零），用它把活跃锚回填到「上次真进展」；其余事件类型一律按当下时刻 touch。
    // 等审批期间的心跳另有一条坑：工具钟把等人时间从 inactiveMs 里扣掉，等审批时
    // inactiveMs 恒≈0，照常回填会把活跃锚推到当下——审批等待永远走不完空闲窗口，
    // 等待上限也就永远轮不到判。等审批时锚冻结在审批起点，由 shouldSkipIdleExpiry 兜。
    const heartbeatInactiveMs = event.type === 'tool_progress'
      ? (event.data as ToolProgressData | undefined)?.inactiveMs
      : undefined;
    if (typeof heartbeatInactiveMs === 'number' && Number.isFinite(heartbeatInactiveMs)) {
      if (!this.waitHold.taskAwaitsApproval(taskId)) this.ledger(sessionId).touch(taskId, Date.now() - Math.max(0, heartbeatInactiveMs));
    } else {
      this.ledger(sessionId).touch(taskId);
    }
    this.waitHold.noteApprovalEvent(taskId, event);
    if (event.type === 'error' && (event.data as { code?: unknown } | undefined)?.code === RUN_ERROR_CODE_MAX_ITERATIONS) {
      this.stepCapHitTasks.add(taskId);
    }

    // Keep the tool name for tool_call_end and publish the disclosure before approval.
    if (event.type === 'tool_call_start') {
      const call = event.data as Partial<ToolCall> | undefined;
      if (typeof call?.id === 'string' && typeof call.name === 'string') {
        this.toolNamesByCallId.set(`${taskId}:${call.id}`, call.name);
        this.executedActions.recordStart(taskId, call.id, call.name, call.arguments as Record<string, unknown> | undefined);
        trackScreenshotCall(task, call.name);
        this.shellHold.commands.noteCallStart(taskId, { ...call, id: call.id, name: call.name }, () => this.projectProgress(task));
        const disclosure = call.guiTakeoverDisclosure;
        const guiDisclosures = task.progress?.guiDisclosures ?? [];
        if (disclosure?.code === 'gui_takeover' && !guiDisclosures.some((entry) => entry.callId === call.id)) {
          task.progress = { ...task.progress, guiDisclosures: [...guiDisclosures, { app: disclosure.app, callId: call.id }] };
          task.updatedAt = Date.now();
          this.projectProgress(task);
        }
        const url = call.arguments?.url;
        if (typeof url === 'string' && url && url !== 'about:blank') this.lastUrlByTask.set(taskId, readableBrowserPage(url));
        const command = call.arguments?.command;
        if (/bash|shell/i.test(call.name) && typeof command === 'string') {
          this.shellCommandsByCallId.set(`${taskId}:${call.id}`, command);
        }
        if (isBashToolName(call.name) && typeof command === 'string') {
          const workingDirectory = typeof call.arguments?.working_directory === 'string' && call.arguments.working_directory.trim()
            ? call.arguments.working_directory.trim()
            : undefined;
          const list = this.shellCommandsByTask.get(taskId) ?? [];
          list.push({ callId: call.id, command, workingDirectory });
          this.shellCommandsByTask.set(taskId, list);
        } else {
          this.nonDeleteActivityTasks.add(taskId);
        }
      }
      return;
    }
    if (event.type === 'tool_call_end') {
      const result = event.data as ToolResult;
      this.executedActions.recordEnd(taskId, result.toolCallId, wasActionExecuted(result));
      const tool = this.toolNamesByCallId.get(`${taskId}:${result.toolCallId}`);
      if (tool === 'screenshot' && !task.nonScreenshotToolSeen && (task.screenshotCallCount ?? 0) <= 1
        && isBuiltInScreenshotAnalysisResult(result)) {
        task.screenshotReport = { success: result.success, content: screenshotTaskReport(result) };
      }
      const meta = result.metadata;
      if ((tool === 'Browser' || tool === 'browser_action') && meta?.action === 'execute_goal'
        && meta.sentFormData === true && meta.fromCache !== true) {
        // A fallback may have success=true. Only the browser verdict certifies the receipt.
        const verified = result.success && meta.status === 'done_verified' && meta.fallback === false;
        task.browserFormReceipt = verified && task.browserFormReceipt !== 'sent' ? 'verified' : 'sent';
      }
      const processCwd = (result.metadata as { process?: { cwd?: unknown } } | undefined)?.process?.cwd;
      if (typeof processCwd === 'string' && processCwd) {
        const entry = this.shellCommandsByTask.get(taskId)?.find((item) => item.callId === result.toolCallId);
        if (entry) entry.observedCwd = processCwd;
      }
      if ((tool === 'Browser' || tool === 'browser_action' || tool === 'browser_navigate') && typeof result.output === 'string') {
        const page = browserPageFromOutput(result.output);
        if (page) this.lastUrlByTask.set(taskId, page);
      }
      const produced = collectBackgroundTaskDeliverables(collectDeliverableFileArtifacts([result]), task);
      if (produced.length) {
        const known = task.deliverableArtifacts ?? [];
        task.deliverableArtifacts = [...known, ...produced.filter((a) => !known.some((k) => k.path === a.path))];
      }
      this.applyToolCallEnd(task, result);
      return;
    }
    if (event.type !== 'task_progress') return;
    const data = event.data as TaskProgressData | undefined;
    if (!data?.tool) return;

    const startedCalls = this.startedToolCallsByTask.get(taskId) ?? new Set<string>();
    if (data.toolCallId) startedCalls.add(data.toolCallId);
    this.startedToolCallsByTask.set(taskId, startedCalls);

    const current = data.toolIndex === undefined ? task.progress?.current : data.toolIndex + 1;
    task.progress = {
      ...task.progress,
      toolSteps: startedCalls.size,
      ...(current === undefined ? {} : { current }),
      ...(data.toolTotal === undefined ? {} : { total: data.toolTotal }),
      ...(data.tool === 'Bash' || data.tool === 'bash'
        ? { bashSteps: appendBashStep(task.progress?.bashSteps, bashStepFromProgress(data)) }
        : {}),
      ...(data.progress === undefined ? {} : { percent: data.progress }),
      ...(data.step ? { label: data.step } : {}),
      lastToolStep: {
        tool: data.tool,
        ...(data.toolIndex === undefined ? {} : { toolIndex: data.toolIndex }),
        ...(data.toolTotal === undefined ? {} : { toolTotal: data.toolTotal }),
        ...(data.target ? { target: data.target } : {}),
        ...(data.action ? { action: data.action } : {}),
        ...(data.description ? { description: data.description } : {}),
        ...(data.toolCallId ? { callId: data.toolCallId } : {}),
        at: Date.now(),
      },
    };
    task.updatedAt = Date.now();
    this.projectProgress(task);
  }

  /**
   * 终局工具失败记录（N-MEDIA-GEN-MUSIC-FALLBACK-FU1）：任务收尾后任务行要能说清
   * 「为什么失败 + 出路」。只对准入码表里的 code 写 progress.lastToolFailure——
   * 渲染端把 code 翻成已登记的人话（登记表在
   * src/renderer/utils/toolExecutionPresentation.ts REGISTERED_TOOL_ERROR_CODES，
   * 文案在 src/renderer/i18n/toolErrorCodes.ts），新增 code 时两边同步。
   * 同一工具后续成功即清除（用户按出路补配后重跑，提示要消失）。
   */
  private applyToolCallEnd(task: SessionCommandTask, result: ToolResult): void {
    const mapKey = `${task.id}:${result.toolCallId}`;
    const tool = this.toolNamesByCallId.get(mapKey) ?? task.progress?.lastToolStep?.tool;
    this.toolNamesByCallId.delete(mapKey);
    this.shellCommandsByCallId.delete(mapKey);
    // The command can outlive its helper. Its row still learns why it ended.
    this.shellHold.noteToolCallEnd(task.id, result, () => { this.projectTask(task); noteLimitAfterHelper(task, this.shellHold.commands); });

    if (result.success) {
      const progress = withSuccessfulToolCall(task.progress, result, tool);
      if (progress !== task.progress) {
        task.progress = progress;
        // 只发布进度、不挪 updatedAt：账本把 running 任务的 startedAt 记成 updatedAt
        // （sessionCommandTaskProjection），挪了就把开始时刻改成结果到达的时刻。
        this.projectProgress(task);
      }
      return;
    }

    task.progress = { ...withToolCallOutcome(task.progress, result), failedToolCalls: (task.progress?.failedToolCalls ?? 0) + 1 };
    task.updatedAt = Date.now();
    const code = result.metadata?.code;
    if (typeof code !== 'string' || !LAST_TOOL_FAILURE_CODES.has(code)) {
      this.projectProgress(task);
      return;
    }
    const alternatives = result.metadata?.alternatives;
    task.progress = {
      ...task.progress,
      lastToolFailure: {
        tool: tool ?? 'unknown',
        code,
        ...(typeof alternatives === 'string' && alternatives ? { alternatives } : {}),
        at: Date.now(),
      },
    };
    task.updatedAt = Date.now();
    this.projectProgress(task);
  }

  private cancelIdleRun(taskId: string): void {
    const warn = (error: unknown) => logger.warn('Failed to cancel a background task after it stopped responding', {
      taskId, reason: 'idle_timeout_cancel_failed', message: error instanceof Error ? error.message : String(error),
    });
    try {
      void Promise.resolve(this.manager.cancelBackgroundTask(taskId, 'idle-reaped')).catch(warn);
    } catch (error) {
      warn(error);
    }
  }

  private async settle(
    task: SessionCommandTask,
    status: TerminalTaskStatus,
    detail?: string,
    artifacts?: NormalizedToolArtifactMeta[],
    checkDelete = status === 'completed',
    modelNote?: string,
  ): Promise<void> {
    if (TERMINAL.has(task.status) || this.completions.has(task.id) || hasBackgroundQuestionAtShutdown(task.id)) return;
    if (status === 'completed' && task.screenshotReport && !task.screenshotReport.success) {
      status = 'failed';
      detail = task.screenshotReport.content;
      modelNote = undefined;
    }
    const ended = this.shellHold.commands.settleAtLimit(task, status, detail);
    if (ended) ({ status, detail, modelNote } = ended);
    const trackedDelete = hasApprovedRmSettlementTargets(task.sessionId, task.id);
    const { leftoverPaths, deletedPaths, deletePrivacyFolder } = takeApprovedRmLeftovers(task.sessionId, task.id, 'delegated', checkDelete, true);
    const settlement = resolveBackgroundRunSettlement({
      status: 'completed', leftoverPaths: pendingDraftLeftovers(task, leftoverPaths, checkDelete && status !== 'failed'),
    });
    if (settlement.leftoverPaths) {
      status = 'failed';
      delete task.browserTakeoverWaiting;
      delete task.browserTakeoverServiceKey;
      Object.assign(task, { leftoverPaths: settlement.leftoverPaths, deletePrivacyFolder });
      task.deliverableArtifacts = undefined;
      const locale = resolveSessionTaskResultLocale();
      const incomplete = getDeleteIncompleteText(locale, deletePrivacyFolder);
      detail = incomplete.reason;
      modelNote = undefined;
      task.stopped = {
        content: locale === 'en' ? `${incomplete.title}: ${incomplete.reason}` : `${incomplete.title}：${incomplete.reason}`,
        kind: 'error',
      };
      logger.warn('Background task failed', { sessionId: task.sessionId, runId: task.id, error: settlement.message });
    }
    if (status === 'failed' && !task.stopped && !task.leftoverPaths && task.verdict !== 'browser_capacity') {
      const stopped = resolveStoppedTaskOutcome({ status: 'failed', detail, lastUrl: this.lastUrlByTask.get(task.id), sentActions: this.executedActions.sentActions(task.id, resolveSessionTaskResultLocale()) });
      task.stopped = { content: stopped.notice ?? stopped.detail, kind: stopped.kind ?? 'error' };
    }
    this.shellHold.drop(task.id);
    this.startedToolCallsByTask.delete(task.id);
    this.waitHold.endApprovalWait(task.id);
    this.lastUrlByTask.delete(task.id);
    this.stepCapHitTasks.delete(task.id);
    const hadNonDeleteTool = this.nonDeleteActivityTasks.delete(task.id);
    const taskShellCommands = this.shellCommandsByTask.get(task.id) ?? [];
    this.shellCommandsByTask.delete(task.id);
    const hadNonDeleteActivity = hadNonDeleteTool
      || (Boolean(deletedPaths?.length) && taskShellCommands.some((entry) => (
        !isApprovedRmTaskShellCommand(entry.command, entry.observedCwd ?? entry.workingDirectory, deletedPaths ?? [])
      )));
    this.userRuleContexts.set(task, { roleId: this.userRuleContexts.get(task)?.roleId });
    releaseRunGrantScope(task.sessionId, task.id);
    const cleaned = prepareSettledBackgroundTaskReport(task, detail, modelNote, artifacts);
    ({ detail, modelNote } = cleaned);
    modelNote = this.executedActions.applyOnSettle(task, status, detail, modelNote, resolveSessionTaskResultLocale());
    const deletedBasenames = status === 'completed' && trackedDelete && deletedPaths?.length
      && !hadNonDeleteActivity && !cleaned.artifacts.length && !task.deliverableArtifacts?.length && !task.userInputCount
      ? extractDeletedTargetBasenames(deletedPaths)
      : undefined;
    const singleSentenceDeleteReceipt = deletedBasenames?.length
      ? formatDeleteCompleteReply(
        detectMessageLanguage(extractUserRequest(task.prompt)) ?? resolveSessionTaskResultLocale(),
        deletedBasenames,
      )
      : undefined;
    if (deletedBasenames?.length) task.deletedTargetBasenames = deletedBasenames;
    task.status = status;
    if (status !== 'cancelled') this.unprojected.delete(task.id);
    task.detail = detail;
    task.summary = compactSummary(
      singleSentenceDeleteReceipt ?? cleaned.plainDetail,
      status === 'completed' ? '任务已完成。' : status === 'cancelled' ? '任务已取消。' : '任务执行失败。',
    );
    this.closePlanningRow(task);
    // 模型侧文本与 UI/账本 summary 分家：240 字硬切会截断 SSRF 拒绝提示里的
    // 「改走 Bash curl 审批」整句，前台拿不到可执行的下一步（FB-577）。
    task.resultText = composeModelResultText(task, modelNote ?? detail);
    if (singleSentenceDeleteReceipt !== undefined) task.resultDisplayText = singleSentenceDeleteReceipt;
    else if (modelNote !== undefined) task.resultDisplayText = detail;
    task.updatedAt = Date.now();
    this.projectTask(task);
    // A delete that left the file behind is a finished (failed) task, not a crash: if the sweeper already
    // parked its durable run as resumable, close it so the "app quit unexpectedly · Continue" banner never shows.
    if (task.leftoverPaths) {
      void getConfiguredApplicationRunRegistry()
        ?.terminalRecoveredWaitingRun({ runId: task.id }, Date.now(), { abandonParked: true })
        .catch((error: unknown) => logger.warn('Failed to close parked durable run of a settled delete-incomplete task', {
          taskId: task.id,
          message: error instanceof Error ? error.message : String(error),
        }));
    }
    if (task.leftoverPaths && !backgroundParentOwnsChildNotice(task.sessionId, task.id)) {
      notificationService.notifyTaskComplete({
        sessionId: task.sessionId,
        sessionTitle: task.title,
        toolsUsed: [],
        succeeded: false,
        code: BACKGROUND_TASK_DELETE_INCOMPLETE,
        deletePrivacyFolder,
      }, { force: true });
    }
    if (status === 'completed' && cleaned.artifacts.length) {
      try {
        projectSettledBackgroundOutputRefs(task, cleaned.artifacts);
      } catch (error) {
        logger.warn('Failed to project text command task output references', {
          taskId: task.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Settle the slot synchronously so a retry cannot reuse an already terminal task.
    // Only then release any waiting parent.
    const startable = this.ledger(task.sessionId).settle(task.id, status);
    if (!backgroundChildSettled(task, status) && trackedDelete && status === 'completed' && !task.browserTakeoverWaiting) {
      void settleBackgroundOnTaskComplete(task.sessionId, task.id, { subTaskName: task.shortName }, () => (
        this.manager.getSessionState(task.sessionId).status === 'running' || this.manager.hasActivePrimaryRun(task.sessionId)
      )).catch((error: unknown) => {
        logger.warn('Unable to send completion notice', { taskId: task.id, message: String(error) });
      });
    }

    if (this.interruptedByQuit.delete(task.id) && status === 'cancelled') {
      // Leave the running marker for startup's localized, idempotent interruption
      // projection. A normal cancellation would also emit a separate stop note.
      this.unprojected.delete(task.id);
      return;
    }

    // 投影与唤醒各用各的 try：投影失败（登录恢复窗口里 addMessageToSession 抛
    // Session not found）绝不能把唤醒一起跳过——旧代码两者同一个 try，一抛就只剩
    // 一行 warn，结果行/唤醒/失败句全丢。settle 也只等投影的首次尝试，重试全部
    // 离线进行，不推迟下面 startable 的下一轮 launch。
    const decision = this.shellHold.commands.retryDecision(task);
    let terminalResultDelivered = false;
    try {
      await this.projectTerminalResult(task, status);
      this.unprojected.delete(task.id);
      terminalResultDelivered = true;
      clearSessionCommandTaskMarker(task.id);
    } catch (error) {
      logger.warn('Failed to project text command task result', {
        reason: 'terminal_projection_failed',
        sessionId: task.sessionId,
        taskId: task.id,
        message: error instanceof Error ? error.message : String(error),
      });
      handleTerminalProjectionFailure(error, task, status, this.projectTerminalResult, () => this.unprojected.delete(task.id));
    }
    const report = () => this.reportSettlement(task, status, terminalResultDelivered);
    if (decision) void decision.then(report);
    else report();
    for (const slot of startable) this.launchIfPresent(task.sessionId, slot.workItemId);
  }

  private reportSettlement(task: SessionCommandTask, status: TerminalTaskStatus, terminalResultDelivered: boolean): void {
    let wakeSkipped = '';
    if (this.shellHold.commands.hasPendingRetry(task.id)) {
      wakeSkipped = 'earlier_command_timed_out';
    } else if (task.leftoverPaths) {
      // Terminal projection owns the parent reply, including retries. No second model turn.
      wakeSkipped = 'delete_incomplete_fixed_reply';
    } else if (task.screenshotReport) {
      wakeSkipped = 'screenshot_report';
    } else if (task.sensitiveStepReport) {
      wakeSkipped = 'wake_skipped_sensitive_step_report';
      logger.info('foreground_wake_skipped_sensitive_step_report', { taskId: task.id });
    } else if (terminalResultDelivered && (task.stopped?.kind === 'step_cap' || task.stopped?.kind === 'no_conclusion' || task.verdict === 'mail_send_blocked')) {
      wakeSkipped = 'wake_skipped_stop_note_delivered';
      logger.info('foreground_wake_skipped_stop_note_delivered', { taskId: task.id });
    } else {
      void Promise.resolve(this.wakeForegroundBrain(task, status)).catch((error) => {
        releaseFailedChildWithoutWake(task.sessionId, task.id);
        logger.warn('Failed to wake text foreground brain after task settlement', {
          taskId: task.id,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }
    // No wake will report this child, so the banner it withheld for one is settled here.
    if (wakeSkipped && !task.browserTakeoverWaiting) {
      releaseFailedChildWithoutWake(task.sessionId, task.id);
      void settleWakeCompletionNotice({
        sessionId: task.sessionId,
        taskId: task.id,
        marks: takeWithheldCompletionNoticeMarks(task.sessionId, task.id),
        reason: wakeSkipped,
        logger,
      });
    }
  }

  private projectTask(task: SessionCommandTask): void {
    projectSessionCommandTask(this.shellHold.commands.display(task), TERMINAL.has(task.status), this.userRuleContexts.get(task)?.roleId);
  }
}

let singleton: SessionCommandCenter | null = null;

export function getSessionCommandCenter(): SessionCommandCenter {
  if (!singleton) singleton = new SessionCommandCenter();
  return singleton;
}

export function resetSessionCommandCenterForTest(): void {
  singleton?.dispose();
  singleton = null;
}
