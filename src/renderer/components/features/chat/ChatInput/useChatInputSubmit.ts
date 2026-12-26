import { scheduleActionPlan } from './scheduleActionPlan';
import { CRON_PREAPPROVAL_CHANGED } from '@shared/cronPreapproval';
import { useCallback } from 'react';
import type React from 'react';
import type { MessageAttachment } from '@shared/contract';
import type { QueuedInput, UpdateQueuedInputResult } from '@shared/contract/queuedInput';
import type {
  ComposerAgentSelection,
  ComposerPromptCommandSelection,
  ConversationEnvelope,
  ConversationArtifactReference,
  ConversationSessionReference,
  ConversationVoiceInputMetadata,
  RuntimeInputMode,
} from '@shared/contract/conversationEnvelope';
import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import { buildAppshotXml, buildAppshotAttachment } from '@shared/contract/appshot';
import { buildGoalSeedTodos } from '@shared/utils/goalTodos';
import { CRON_URGENCY_CRITERIA } from '@shared/constants';
import { validateEventScheduleConstraints } from '@shared/cronEventValidation';
import { toast } from '../../../../hooks/useToast';
import { useI18n } from '../../../../hooks/useI18n';
import { useAppStore } from '../../../../stores/appStore';
import { useNeoWorkCardStore } from '../../../../stores/neoWorkCardStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { useAppshotsStore } from '../../../../stores/appshotsStore';
import { useLoopStore } from '../../../../stores/loopStore';
import { CRON_CLOUD_NOT_CONFIGURED, SCHEDULE_GENERATION_FAILURE } from '@shared/constants/cronErrors';
import { cronClient, CronHookError } from '../../../../services/cronClient';
import { createLogger } from '../../../../utils/logger';
import { buildPendingScheduleDraft, type ScheduleDraftController } from './useScheduleDraft';
import { loopClient } from '../../../../services/loopClient';
import { flushPendingSessionPins } from '../../../../services/sessionPinQueue';
import ipcService, { invoke, DomainInvokeError } from '../../../../services/ipcService';
import { enqueueQueuedInput } from '../../../../services/queuedInputClient';
import { consumeDeliveredNextExpert, queuedRecordDelivery } from '../nextExpertDelivery';
import { useComposerStore } from '../../../../stores/composerStore';
import { shouldPreviewDivision, submitComposerTeam } from './submitComposerTeam';
import { buildGoalNoticeMessage } from '../goalNotice';
import { useDoomLoopHandbackStore } from '../DoomLoopHandbackBar';
import type { InputAreaRef } from './InputArea';
import type { BuildEnvelope } from './useChatInputEnvelope';
import { btwCommand } from '@shared/commands/definitions/btwCommands';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { generateMessageId } from '@shared/utils/id';
import {
  consumePendingClientMessageId,
  discardPendingResendClientMessageId,
} from '../../../../utils/chatSendState';
import { replaceOptimisticUserMessage } from '../../../../utils/optimisticUserSend';
import {
  decideSameIdQueueAction,
  queuedRecordMatchesEnvelope,
} from '@shared/queuedInputSameId';
import { parseScheduleCommand, isScheduleCommand } from './parseScheduleCommand';
import { parseLoopCommand, isLoopCommand } from './parseLoopCommand';
import { LOOP_DURABLE_PARENT_MISSING_CODE } from '@shared/contract/loop';
import {
  parseGoalCommand,
  isGoalCommand,
  normalizeGoalCommand,
  type ParsedGoalCommand,
} from './parseGoalCommand';
import { shouldOpenGoalConfirm } from './goalConfirm';
import { buildSeedComposerCommand, getBareSeedComposerKind, type SeedComposerKind } from './SeedComposerCard';
import { getAgentCommandToken, parseAgentSlashCommand } from './agentCommand';
import { applyPendingCommandPrefix } from './pendingCommand';
import { openSideChat as openSideChatLayer } from '../sideChatFloaterState';
import { parseBtwCommand } from './parseBtwCommand';
import { shouldClearComposerAfterSend } from './utils';
import { routeEnvelopeToQuestionCard, routeOverflowReply } from './questionCardAnswer';
import type { ComposerDraftSendOutcome } from './composerDraftStore';
import { useComposerRejectedUploadsStore } from '../../../../stores/composerRejectedUploadsStore';
import { dismissAttachmentLimitToast } from './attachmentMergeToast';
import { useStepLimitContinue } from '../StepLimitContinue';
import { consumeLastSendOfflineFailure, isOfflineTransportError } from '../../../../utils/offlineSend';
import type { OfflineSendFailurePayload } from './useOfflinePendingSend';

const logger = createLogger('ScheduleCreation');

type VoiceInputContextValue = {
  anchor: string;
  metadata: ConversationVoiceInputMetadata;
} | null;

export interface ParsedCompactCommand {
  focusText?: string;
}

export function parseCompactCommand(input: string): ParsedCompactCommand | null {
  const match = input.trim().match(/^\/compact(?:\s+(.*))?$/s);
  if (!match) return null;
  const focusText = match[1]?.trim();
  return focusText ? { focusText } : {};
}

export interface UseChatInputSubmitParams {
  value: string;
  attachments: MessageAttachment[];
  voiceInputContext: VoiceInputContextValue;
  pendingAppshot: Parameters<typeof buildAppshotAttachment>[0] | null;
  pendingPromptCommand: ComposerPromptCommandSelection | null;
  pendingAgentSelection: ComposerAgentSelection | null;
  sessionReferences?: ConversationSessionReference[];
  artifactReferences?: ConversationArtifactReference[];
  currentSessionId: string | null;
  isProcessing?: boolean;
  /**
   * 定时任务运行记录会话（readOnly + origin cron/heartbeat）：发送永远走 onSend
   * （fork 出新对话投递），绝不排进本会话的 queued_inputs——运行记录一行不改。
   * 运行中在记录会话里发话也一样：排队会把消息写进记录会话。
   */
  neverQueueToSession?: boolean;
  disabled?: boolean;
  isUploading: boolean;
  onSend: (envelope: ConversationEnvelope) => boolean | Promise<boolean>;
  onSteer?: (envelope: ConversationEnvelope) => Promise<SteerOrQueueOutcome | undefined>;
  /** Flush the idle draft and hold it across the optimistic clear. */
  onComposerDraftOptimisticClear?: (refillText?: string | null) => number | void;
  /** Drop the stored draft only after success (onSend true or a queued row persisted). */
  onComposerDraftSendSettled?: (outcome: ComposerDraftSendOutcome, sendToken?: number) => void;
  /** Surface A 离线发送回滚后登记挂起自动重放或附件未发送提示。 */
  onOfflineSendFailed?: (info: OfflineSendFailurePayload) => void;
  /** 草稿被提交清空的瞬间回调（FB-586：@ 面板借它随手关闭，别盖住后面的确认卡）。 */
  onDraftCleared?: () => void;
  onQueuedInputChanged?: () => void;
  agentEntries: Parameters<typeof parseAgentSlashCommand>[1];
  buildEnvelope: BuildEnvelope;
  openAgentCommand: () => void;
  addToInputHistory: (entry: string) => void;
  clearAppshot: () => void;
  inputAreaRef: React.RefObject<InputAreaRef | null>;
  setValue: React.Dispatch<React.SetStateAction<string>>;
  setAttachments: React.Dispatch<React.SetStateAction<MessageAttachment[]>>;
  setVoiceInputContext: React.Dispatch<React.SetStateAction<VoiceInputContextValue>>;
  setPendingPromptCommand: React.Dispatch<React.SetStateAction<ComposerPromptCommandSelection | null>>;
  setPendingAgentSelection: React.Dispatch<React.SetStateAction<ComposerAgentSelection | null>>;
  setSessionReferences?: React.Dispatch<React.SetStateAction<ConversationSessionReference[]>>;
  setArtifactReferences?: React.Dispatch<React.SetStateAction<ConversationArtifactReference[]>>;
  setScheduleComposerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  scheduleDraft?: ScheduleDraftController;
  /** 打开 /goal 安静确认卡（initialGoal = 用户自然语言原话，空串 = 引导态） */
  openGoalConfirm: (initialGoal: string) => void;
  closeGoalConfirm: () => void;
  openSeedComposer: (kind: SeedComposerKind) => void;
  setActiveAgentId: (id: string | null) => void;
  /**
   * 失败气泡「编辑重发」绑在草稿上的原 clientMessageId。
   * 必须在普通发送 / 排队 / 插话分流之前写入 envelope，不能只在 ChatView.onSend 里消费。
   */
  pendingResendClientMessageIdRef?: { current: string | null };
}

/**
 * ChatInput 的提交发送管线（全 app 最高风险路径）：
 * - runScheduleCreation：/schedule 自然语言 → 定时任务草案
 * - startGoalRun：/goal 自治模式启动
 * - handleSubmit：发送主链路（schedule/loop/goal/agent 命令分支 → appshot 注入
 *   → ! shell 快捷 → onSend → 失败 restoreDraft 回滚）
 * 纯结构性抽取自 index.tsx，零行为改动。
 */
/**
 * composer 是「乐观清空 + 失败回滚」：先 setValue('')，onSend 返回 false 或抛错才 restoreDraft。
 * 缺的一档是「永远不返回」——那样草稿再也回不来，用户看到输入框空了、以为发出去了，
 * 而屏幕、messages、queued_inputs 三处都没有这条，刷新也不恢复（2026-08-01 真机取证：
 * 侧栏请求风暴打满连接池 → ensureModelConfigured 的 settings/get 挂死 → sendMessage
 * 从未被调用）。那条根因已修，但发送链路上任何一处挂住都会重演同一个「零痕迹」，
 * 所以这里留一道兜底：超时就把草稿还回去并出声。
 *
 * 注意措辞：超时时我们并不知道它到底发没发出去，所以文案说的是「迟迟没有发出去」+
 * 「如果稍后自己出现就不用再发」，不能承诺「没发出去」。重复远好于静默丢失——
 * 重复用户看得见、能删；丢失看不见。
 */
const SEND_SETTLE_TIMEOUT_MS = 15_000;

const SEND_TIMED_OUT = Symbol('send-timed-out');

async function settleSendWithinTimeout(
  send: boolean | Promise<boolean>,
): Promise<boolean | typeof SEND_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(send),
      new Promise<typeof SEND_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(SEND_TIMED_OUT), SEND_SETTLE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function useChatInputSubmit(params: UseChatInputSubmitParams) {
  const { t, language } = useI18n();
  const stepLimitContinuation = useStepLimitContinue(params.currentSessionId);
  const {
    value,
    attachments,
    voiceInputContext,
    pendingAppshot,
    pendingPromptCommand,
    pendingAgentSelection,
    sessionReferences = [],
    artifactReferences = [],
    currentSessionId,
    isProcessing,
    neverQueueToSession,
    disabled,
    isUploading,
    onSend,
    onSteer,
    onComposerDraftOptimisticClear,
    onComposerDraftSendSettled,
    onDraftCleared,
    onQueuedInputChanged,
    agentEntries,
    buildEnvelope,
    openAgentCommand,
    addToInputHistory,
    clearAppshot,
    inputAreaRef,
    setValue,
    setAttachments,
    setVoiceInputContext,
    setPendingPromptCommand,
    setPendingAgentSelection,
    setSessionReferences,
    setArtifactReferences,
    setScheduleComposerOpen,
    scheduleDraft,
    openGoalConfirm,
    closeGoalConfirm,
    openSeedComposer,
    setActiveAgentId,
    pendingResendClientMessageIdRef,
  } = params;
  const {
    pendingScheduleDraft = null,
    clearRequestDraft,
    storePendingScheduleDraft = () => true,
    discardPendingScheduleDraft = () => undefined,
    setCreatingSchedule = () => undefined,
  } = scheduleDraft ?? {};

  // 提交链路统一从这里清草稿：程序化 setValue('') 不经 handleValueChange，@ 面板
  // 收不到任何信号会留在原地（FB-586），所以清空的同时把 onDraftCleared 叫上。
  const clearDraft = useCallback(() => {
    setValue('');
    onDraftCleared?.();
  }, [onDraftCleared, setValue]);

  // 版本同时绑定能力选择和会话；handoff 保留同一轮版本，切槽或再选择都会失效。
  const captureSuccessfulSendReset = useCallback(() => {
    const revision = useComposerStore.getState().selectionRevision;
    return () => useComposerStore.getState().resetForSuccessfulSend(revision);
  }, []);

  // 定时任务统一先生成草案，内联 /schedule 和对话式卡片随后共用确认卡。
  const runScheduleCreation = useCallback(async (
    description: string,
    options: { handoffPrompt?: string } = {},
  ): Promise<boolean> => {
    const cs = t.chatInputSubmit;
    setCreatingSchedule(true);
    toast.info(cs.scheduleParsingToast);
    let draftInvalid = false;
    try {
      const draft = await cronClient.generateFromPrompt(description, language);
      const pending = buildPendingScheduleDraft(draft, description, currentSessionId, options.handoffPrompt);
      if (!pending) {
        draftInvalid = true;
        throw new Error(cs.scheduleDraftInvalid);
      }
      return storePendingScheduleDraft(pending);
    } catch (error) {
      // 草案无效是我们自己抛的可读文案；其余（IPC/模型）错误不透传内部 message，只给可读提示。
      // 截断（重试后仍撞输出上限）/ 回复解析不了 / 解析出来不是定时任务，三类分开留痕。
      const code = error instanceof CronHookError ? error.code : undefined;
      const truncated = code === SCHEDULE_GENERATION_FAILURE.TRUNCATED;
      const reason = draftInvalid ? 'no_schedule_intent'
        : truncated ? 'truncated'
          : code === SCHEDULE_GENERATION_FAILURE.PARSE ? 'parse_failed' : 'generate_failed';
      logger.warn('Schedule draft not created', { reason, code });
      toast.error(cs.scheduleCreateFailedPrefix + (draftInvalid
        ? cs.scheduleDraftInvalid
        : truncated ? cs.scheduleTruncatedReason : cs.scheduleGenerateFailedReason));
      return false;
    } finally {
      setCreatingSchedule(false);
    }
  }, [currentSessionId, language, setCreatingSchedule, storePendingScheduleDraft, t]);

  const confirmScheduleCreation = useCallback(async (preapprovalConfirmation?: string): Promise<boolean> => {
    const pending = pendingScheduleDraft;
    if (!pending) return false;
    const cs = t.chatInputSubmit;
    const request = pending.requestId && pending.sourceSessionId
      ? { requestId: pending.requestId, sessionId: pending.sourceSessionId }
      : undefined;
    setCreatingSchedule(true);
    try {
      let input = pending.input;
      const handoffPrompt = pending.handoffPrompt;
      // event 草案（N-CRON-EVENT-CREATE-CHAT）确认前的纵深防御：卡上已按共享校验器
      // 禁用确认按钮，这里再拦一次（卡不可交互/草案被外部改写的路径）。同时剥掉
      // chatId 空串（= 任意会话；空串下发给 host 会绑死一个不存在的会话，静默永不触发）
      // 与 mail 草案的 mailbox 空串（= 缺省 INBOX；空串会被 host 当字面量邮箱名）。
      if (input.schedule.type === 'event') {
        let schedule = input.schedule;
        if (schedule.source === 'channel' && !schedule.chatId) {
          const { chatId: _droppedEmptyChatId, ...channelSchedule } = schedule;
          schedule = channelSchedule;
        }
        if (schedule.source === 'connector' && schedule.connector === 'mail' && !schedule.mailbox) {
          const { mailbox: _droppedEmptyMailbox, ...mailSchedule } = schedule;
          schedule = mailSchedule;
        }
        input = { ...input, schedule };
        const violation = validateEventScheduleConstraints({
          schedule,
          runsOn: input.runsOn,
          action: input.action,
          maxRunBudget: input.maxRunBudget,
        });
        if (violation) {
          toast.error(t.cronCenter.eventValidation[violation.reason]);
          return false;
        }
      }
      // 通知判据（N-CRON-RESTATE-HUMAN-WHEN）：确认时把（可能已在卡内编辑过的）
      // restatement.notifyWhen 写进 agent action——host 侧 prompt 注入 + 通知门都读它。
      // 空判据不写字段：保持「每次都通知」的旧行为，prompt 字节不变。截断口径与
      // host normalizeAction 相同（CRON_URGENCY_CRITERIA.MAX_CHARS）。
      const notifyWhenRule = pending.restatement?.notifyWhen?.trim()
        .slice(0, CRON_URGENCY_CRITERIA.MAX_CHARS);
      const actionBase = input.action.type === 'agent' && notifyWhenRule
        ? { ...input.action, notifyWhen: notifyWhenRule }
        : input.action;
      const action = actionBase.type === 'agent' && currentSessionId
        ? {
            ...actionBase,
            context: {
              ...(actionBase.context ?? {}),
              sourceSessionId: currentSessionId,
            },
          }
        : actionBase;
      const plannedActionIds = scheduleActionPlan(action);
      const inputForCreate = {
        ...input,
        action,
        metadata: {
          ...(currentSessionId ? { sourceSessionId: currentSessionId } : {}),
          createdVia: 'slash_schedule',
          originalDescription: pending.description,
          ...(plannedActionIds.length ? { plannedActionIds } : {}),
          ...(handoffPrompt ? {
            handoffPrompt,
            nextStage: { prompt: handoffPrompt, title: cs.resumeAfterWakeTitle },
          } : {}),
        },
      } satisfies Parameters<typeof cronClient.createJob>[0];
      const job = preapprovalConfirmation !== undefined
        ? await cronClient.createJob(inputForCreate, request, preapprovalConfirmation)
        : request
          ? await cronClient.createJob(inputForCreate, request)
          : await cronClient.createJob(inputForCreate);
      // 创建通知只由 host 侧 recordCronAutomationCreated 落库并广播（含下次运行时间）；
      // 这里不再乐观插入同 id 通知，否则广播先落、乐观后插会双条（FB-327）。
      toast.success(`${cs.scheduleCreatedToastPrefix}${job.name || cs.unnamedSchedule}${cs.scheduleCreatedToastSuffix}`);
      if (request && clearRequestDraft) clearRequestDraft(request);
      else discardPendingScheduleDraft();
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === CRON_CLOUD_NOT_CONFIGURED) {
        storePendingScheduleDraft({ ...pending, creationErrorCode: error.code });
        return false;
      }
      // host 拒绝时的内部异常 message（如 "Cannot read properties of ..."）不直接上屏：
      // 走可读文案 + 出路；确认卡保留，用户可重试确认或取消后重新发起。
      toast.error(error instanceof Error && 'code' in error && error.code === CRON_PREAPPROVAL_CHANGED
        ? t.cronPreapproval.preapprovalChanged
        : cs.scheduleConfirmCreateFailed);
      return false;
    } finally {
      setCreatingSchedule(false);
    }
  }, [clearRequestDraft, currentSessionId, discardPendingScheduleDraft, pendingScheduleDraft, setCreatingSchedule, storePendingScheduleDraft, t]);

  const startGoalRun = useCallback(async (
    parsed: ParsedGoalCommand,
    historyEntry: string,
  ): Promise<boolean> => {
    const base = buildEnvelope(parsed.goal, attachments);
    // 开始卡与宿主落库的开始行同 id，都由开启话的消息 id（clientMessageId）派生。
    const clientMessageId = base.clientMessageId ?? generateMessageId();
    const goalEnvelope: ConversationEnvelope = {
      ...base,
      clientMessageId,
      options: {
        ...(base.options ?? {}),
        goal: {
          goal: parsed.goal,
          verify: parsed.verify,
          review: parsed.review,
          budget: parsed.budget,
          maxTurns: parsed.maxTurns,
          wallClockBudgetMs: parsed.wallClockBudgetMs,
        },
      },
    };
    if (currentSessionId) {
      useAppStore.getState().startGoalRun(currentSessionId, {
        goal: parsed.goal,
        maxTurns: parsed.maxTurns,
        tokenBudget: parsed.budget,
        wallClockBudgetMs: parsed.wallClockBudgetMs,
      });
      useSessionStore.getState().setTodos(buildGoalSeedTodos(parsed.goal, language));
    }
    useSessionStore.getState().addMessage(buildGoalNoticeMessage({ kind: 'start', goal: parsed.goal }, clientMessageId));
    addToInputHistory(historyEntry);
    const rawDraftSendToken = onComposerDraftOptimisticClear?.(null); // Goal failure leaves the box empty.
    const draftSendToken = typeof rawDraftSendToken === 'number' ? rawDraftSendToken : undefined;
    clearDraft();
    discardPendingResendClientMessageId(pendingResendClientMessageIdRef);
    setAttachments([]);
    closeGoalConfirm();
    const resetSentSelection = captureSuccessfulSendReset();
    try {
      const pinFlush = flushPendingSessionPins(currentSessionId);
      if (pinFlush) await pinFlush;
      const sent = await onSend(goalEnvelope);
      if (sent === false) {
        onComposerDraftSendSettled?.('failure', draftSendToken);
        if (currentSessionId) useAppStore.getState().clearGoalRun(currentSessionId);
        return false;
      }
      onComposerDraftSendSettled?.('success', draftSendToken);
      resetSentSelection();
      return true;
    } catch {
      onComposerDraftSendSettled?.('failure', draftSendToken);
      if (currentSessionId) useAppStore.getState().clearGoalRun(currentSessionId);
      return false;
    }
  }, [addToInputHistory, attachments, buildEnvelope, captureSuccessfulSendReset, clearDraft, closeGoalConfirm, currentSessionId, language, onComposerDraftOptimisticClear, onComposerDraftSendSettled, onSend, pendingResendClientMessageIdRef, setAttachments]);

  // 处理提交
  // 运行中允许提交，把新输入排到当前回复结束后发送。
  // toBackground：「转后台继续聊」——草稿发去新前台会话，按空闲发送处理（不排队不改道）。
  // P3-18: ! prefix executes shell command directly
  const handleSubmit = async (
    e?: React.FormEvent,
    opts?: { steer?: boolean; content?: string; toBackground?: boolean; clientMessageId?: string; replayAttachments?: MessageAttachment[] },
  ): Promise<boolean | void> => {
    e?.preventDefault();
    discardPendingScheduleDraft();
    const trimmedValue = (opts?.content ?? value).trim();
    if (!trimmedValue && attachments.length === 0 && !pendingAppshot && !pendingPromptCommand
      && !pendingAgentSelection && sessionReferences.length === 0 && artifactReferences.length === 0
      && !useComposerStore.getState().pendingCommand && !disabled && !isProcessing && !isUploading
      && stepLimitContinuation.available) {
      await stepLimitContinuation.continueTurn();
      return;
    }
    let preferredAgentIdOverride: string | null | undefined;
    let selectedAgentOverride: ComposerAgentSelection | null | undefined;
    // 任务 17：命令 chip（/goal /schedule /loop /workflow）发送时拼回 `/${id} ` 前缀，
    // 之后的解析/分支与手打「/goal xxx」逐字一致。
    const pendingCommand = useComposerStore.getState().pendingCommand;
    const clearPendingCommand = () => {
      if (pendingCommand) useComposerStore.getState().setPendingCommand(null);
    };
    const discardPendingResend = () => {
      discardPendingResendClientMessageId(pendingResendClientMessageIdRef);
    };

    const composer = useComposerStore.getState();
    if (composer.divisionGoal != null) return;
    if (composer.selectedTeamRecipeId && trimmedValue) {
      if (await submitComposerTeam(composer.selectedTeamRecipeId, trimmedValue, currentSessionId, t, () => {
        addToInputHistory(trimmedValue);
        clearDraft();
        discardPendingResend();
      }, () => setValue(trimmedValue))) return;
    } else if (!pendingCommand && !pendingAgentSelection && !useAppStore.getState().activeAgentId
      && !isProcessing && !disabled && !isUploading && !attachments.length && !pendingAppshot && !pendingPromptCommand
      && !sessionReferences.length && !artifactReferences.length && !opts?.toBackground && shouldPreviewDivision(trimmedValue)) {
      composer.previewDivision(trimmedValue);
      return;
    }

    // 命令 chip 在这里拼回前缀（配方分支只吃用户原话当主题，不看 chip）
    const commandValue = pendingCommand ? applyPendingCommandPrefix(trimmedValue, pendingCommand) : trimmedValue;
    let contentToSend = commandValue;

    const btwParsed = parseBtwCommand(commandValue);
    if (btwParsed) {
      if (!btwParsed.question) {
        toast.warning(t.sideChat.missingQuestion);
        return;
      }
      if (!currentSessionId) return;
      addToInputHistory(commandValue);
      clearDraft();
      discardPendingResend();
      clearPendingCommand();
      setVoiceInputContext(null);
      await btwCommand.handler(
        {
          surface: 'gui',
          output: { info() {}, success() {}, warn() {}, error() {} },
          openSideChat: (question: string) => {
            openSideChatLayer(currentSessionId, question);
          },
        },
        [btwParsed.question],
      );
      return;
    }

    const compactCommand = parseCompactCommand(commandValue);
    if (compactCommand) {
      addToInputHistory(commandValue);
      clearDraft();
      discardPendingResend();
      clearPendingCommand();
      setVoiceInputContext(null);
      try {
        const result = await invoke(IPC_CHANNELS.CONTEXT_COMPACT_CURRENT, currentSessionId ?? undefined, compactCommand.focusText);
        if (result?.success) {
          toast.success(t.chatInputSubmit.contextCompactedToast);
        } else if (result?.reason) {
          toast.warning(t.chatInputSubmit.contextCompactNotExecutedPrefix + result.reason);
        }
      } catch (err) {
        toast.error(t.chatInputSubmit.contextCompactFailedPrefix + (err instanceof Error ? err.message : t.chatInput.unknownError));
      }
      return;
    }

    // /schedule：自然语言 → 定时任务。复用 cron:generateFromPrompt（LLM 出配置）+ createJob。
    if (isScheduleCommand(commandValue)) {
      const parsed = parseScheduleCommand(commandValue);
      if (!parsed?.description) {
        // 不带描述 → 打开对话式创建卡片（解释怎么运作 + 模板/自定义），而非直接报错
        clearDraft();
        discardPendingResend();
        clearPendingCommand();
        closeGoalConfirm();
        setScheduleComposerOpen(true);
        return;
      }
      addToInputHistory(commandValue);
      // 与普通发送同一套草稿保管：解析期间存稿不被当成「上次输入框里还有一段内容」亮出来，
      // 出了确认卡才删稿，失败保留（还回输入框的原命令重发时也不会闪那条提示）。
      const rawDraftSendToken = onComposerDraftOptimisticClear?.(commandValue);
      const draftSendToken = typeof rawDraftSendToken === 'number' ? rawDraftSendToken : undefined;
      clearDraft();
      discardPendingResend();
      clearPendingCommand();
      setVoiceInputContext(null);
      const sessionAtSubmit = useSessionStore.getState().currentSessionId;
      const created = await runScheduleCreation(parsed.description);
      onComposerDraftSendSettled?.(created ? 'success' : 'failure', draftSendToken);
      if (!created && useSessionStore.getState().currentSessionId === sessionAtSubmit) {
        // 没出确认卡：原命令还回输入框，用户改短后可直接重发。等待期间已经打了新字不覆盖；
        // 已切到别的会话不还（输入框按会话清空，见 useChatInputSessionScope）。
        setValue((current) => (current.trim() ? current : commandValue));
      }
      return;
    }

    // /loop：会话内循环——在当前 session 反复执行同一 prompt，直到达成软条件 / 喊停 / 触到轮次上限。
    if (isLoopCommand(commandValue)) {
      const parsed = parseLoopCommand(commandValue);
      if (!parsed?.prompt) {
        toast.warning(t.chatInputSubmit.loopUsageWarning);
        inputAreaRef.current?.focus();
        return;
      }
      if (!currentSessionId) {
        toast.warning(t.chatInputSubmit.loopNeedSessionWarning);
        inputAreaRef.current?.focus();
        return;
      }
      addToInputHistory(commandValue);
      clearDraft();
      discardPendingResend();
      clearPendingCommand();
      setVoiceInputContext(null);
      try {
        const state = await loopClient.start({
          sessionId: currentSessionId,
          prompt: parsed.prompt,
          intervalMs: parsed.intervalMs,
          maxTurns: parsed.maxTurns,
          until: parsed.until,
          handoffPrompt: parsed.handoffPrompt,
          ...(parsed.ephemeral ? { durable: false } : {}),
        });
        useLoopStore.getState().track(state);
        // 创建通知只由 host 侧 loopController.recordAutomationCreated 落库并广播
        //（start() 对 durable/--ephemeral 一视同仁都会发）；这里不再乐观插入同 id 通知。
        toast.success(
          parsed.intervalMs
            ? t.chatInputSubmit.loopStartedIntervalToast.replace('{s}', String(Math.round(parsed.intervalMs / 1000)))
            : t.chatInputSubmit.loopStartedSelfPacedToast,
        );
      } catch (err) {
        const code = err instanceof DomainInvokeError ? err.code : undefined;
        if (code === LOOP_DURABLE_PARENT_MISSING_CODE) {
          toast.error(t.chatInputSubmit.loopDurableParentMissing);
        } else if (code === 'DURABLE_RUN_PERSISTENCE_UNAVAILABLE') {
          toast.error(t.chatInputSubmit.loopDurableUnavailable);
        } else {
          toast.error(t.chatInputSubmit.loopStartFailedPrefix + (err instanceof Error ? err.message : t.chatInput.unknownError));
        }
      }
      return;
    }

    // /goal 自治模式：主路径 = 自然语言 → 安静确认卡（提炼草案 + 一键启动）；
    // 显式 --verify/--review/预算 flags = power-user 合同，跳过确认直接启动。
    if (isGoalCommand(commandValue)) {
      const rawParsed = parseGoalCommand(commandValue);
      if (!rawParsed || shouldOpenGoalConfirm(rawParsed)) {
        clearDraft();
        discardPendingResend();
        clearPendingCommand();
        setScheduleComposerOpen(false);
        openGoalConfirm(rawParsed?.goal ?? '');
        return;
      }
      const parsed = normalizeGoalCommand(rawParsed, t);
      clearPendingCommand();
      await startGoalRun(parsed, commandValue);
      return;
    }

    const seedComposerKind = getBareSeedComposerKind(commandValue);
    if (seedComposerKind) {
      clearDraft();
      discardPendingResend();
      clearPendingCommand();
      setScheduleComposerOpen(false);
      closeGoalConfirm();
      openSeedComposer(seedComposerKind);
      return;
    }

    const agentCommand = parseAgentSlashCommand(commandValue, agentEntries);
    if (agentCommand.kind === 'prompt') {
      openAgentCommand();
      return;
    }
    if (agentCommand.kind === 'unknown') {
      toast.warning(`${t.agentCommand.notFoundPrefix}${agentCommand.token}`);
      inputAreaRef.current?.focus();
      return;
    }
    const { activeAgentId: previousActiveAgentId, activeAgentSessionKey: previousActiveAgentSessionKey, activeAgentOwnerId } = useAppStore.getState();
    let mutatedActiveAgent = false;
    if (agentCommand.kind === 'clear') {
      setActiveAgentId(null);
      mutatedActiveAgent = true;
      setPendingAgentSelection({ id: null, name: 'Default', token: 'default', via: 'agent_command' });
      preferredAgentIdOverride = null;
      selectedAgentOverride = { id: null, name: 'Default', token: 'default', via: 'agent_command' };
      contentToSend = agentCommand.content;
      if (!contentToSend && attachments.length === 0) {
        clearDraft();
        discardPendingResend();
        setVoiceInputContext(null);
        toast.info(t.agentCommand.restoredAuto);
        return;
      }
    }
    if (agentCommand.kind === 'select') {
      const agentToken = getAgentCommandToken(agentCommand.agent);
      setActiveAgentId(agentCommand.agent.id);
      mutatedActiveAgent = true;
      setPendingAgentSelection({
        id: agentCommand.agent.id,
        name: agentCommand.agent.name,
        token: agentToken,
        via: 'agent_command',
      });
      preferredAgentIdOverride = agentCommand.agent.id;
      selectedAgentOverride = {
        id: agentCommand.agent.id,
        name: agentCommand.agent.name,
        token: agentToken,
        via: 'agent_command',
      };
      contentToSend = agentCommand.content;
      if (!contentToSend && attachments.length === 0) {
        clearDraft();
        discardPendingResend();
        setVoiceInputContext(null);
        toast.info(`${t.agentCommand.switchedToPrefix}${agentCommand.agent.name || agentCommand.agent.id}`);
        return;
      }
    }

    const activeRuntimeInputMode: RuntimeInputMode | undefined = isProcessing && !opts?.toBackground
      ? (opts?.steer ? 'redirect' : 'supplement')
      : undefined;
    // Appshot：截图作为图片附件追加；窗口文本作为隐藏 XML 前置到消息内容。
    const appshotAttachment = pendingAppshot ? buildAppshotAttachment(pendingAppshot) : null;
    const effectiveAttachments = opts?.replayAttachments ?? (appshotAttachment ? [...attachments, appshotAttachment] : attachments);
    const appshotXml = pendingAppshot ? buildAppshotXml(pendingAppshot) : '';
    const baseEnvelope = buildEnvelope(
      contentToSend,
      effectiveAttachments,
      activeRuntimeInputMode,
      preferredAgentIdOverride,
      selectedAgentOverride,
    );
    // XML 在 envelope 构建后注入 content，避开 buildEnvelope 内的 @mention 解析。
    const nextEnvelope = {
      ...(appshotXml
        ? {
            ...baseEnvelope,
            content: appshotXml + (baseEnvelope.content.trim() ? `\n\n${baseEnvelope.content}` : ''),
          }
        : baseEnvelope),
      ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}),
    };
    const canSubmit = ((nextEnvelope.content.trim().length > 0) || effectiveAttachments.length > 0) && (!disabled || isProcessing) && !isUploading;
    if (canSubmit) {
      const draftSnapshot = {
        value,
        attachments,
        voiceInputContext,
        appshot: pendingAppshot,
        pendingPromptCommand,
        pendingAgentSelection,
        sessionReferences,
        artifactReferences,
        resendClientMessageId: pendingResendClientMessageIdRef?.current ?? null,
      };
        const restoreDraft = () => {
          setValue(draftSnapshot.value);
          setAttachments(draftSnapshot.attachments);
          setPendingPromptCommand(draftSnapshot.pendingPromptCommand);
          setPendingAgentSelection(draftSnapshot.pendingAgentSelection);
          if (mutatedActiveAgent && !activeAgentOwnerId) {
            useAppStore.getState().setActiveAgentForSession(previousActiveAgentSessionKey, previousActiveAgentId);
          }
          if (typeof setSessionReferences === 'function') setSessionReferences(draftSnapshot.sessionReferences);
          if (typeof setArtifactReferences === 'function') setArtifactReferences(draftSnapshot.artifactReferences);
          setVoiceInputContext(draftSnapshot.voiceInputContext);
          // 命令 chip 也随草稿一起还回来，跟文本输入框的回滚口径一致
          if (pendingCommand) useComposerStore.getState().setPendingCommand(pendingCommand);
          if (draftSnapshot.appshot) {
            useAppshotsStore.getState().setPending(draftSnapshot.appshot, currentSessionId);
          }
          if (pendingResendClientMessageIdRef) {
            pendingResendClientMessageIdRef.current = draftSnapshot.resendClientMessageId;
          }
      };

      // 添加到输入历史
      if (contentToSend) {
        addToInputHistory(contentToSend);
      }
      // Hold the stored draft across this clear. Only a success outcome deletes it.
      const rawDraftSendToken = onComposerDraftOptimisticClear?.();
      const draftSendToken = typeof rawDraftSendToken === 'number' ? rawDraftSendToken : undefined;
      clearDraft();
      setVoiceInputContext(null);
      setAttachments([]);
      useComposerRejectedUploadsStore.getState().clear();
      dismissAttachmentLimitToast();
      setPendingPromptCommand(null);
      setPendingAgentSelection(null);
      if (typeof setSessionReferences === 'function') setSessionReferences([]);
      if (typeof setArtifactReferences === 'function') setArtifactReferences([]);
      clearPendingCommand();
      clearAppshot();
      const resetSentSelection = captureSuccessfulSendReset();

      // 发送没走完（返回 false / 抛错 / 超时不返回）都走同一条回滚：草稿还回输入框。
      // 只有超时那一档额外出声——另外两档调用方自己已经给了用户可见反馈。
      const rollback = (timedOut: boolean): void => {
        restoreDraft();
        if (timedOut) toast.warning(t.chatInputSubmit.sendStuckDraftRestored);
        inputAreaRef.current?.focus();
      };

      const submitEnvelope = async (envelope: ConversationEnvelope): Promise<boolean | typeof SEND_TIMED_OUT> => {
        const clientMessageId = consumePendingClientMessageId(
          envelope.clientMessageId,
          pendingResendClientMessageIdRef ?? { current: null },
          generateMessageId,
        );
        const stamped: ConversationEnvelope = { ...envelope, clientMessageId };
        if (!opts?.toBackground) {
          const overflow = routeOverflowReply(currentSessionId, stamped);
          if (overflow && await overflow) return true;
        }
        if (!opts?.steer && !opts?.toBackground) {
          const routing = routeEnvelopeToQuestionCard(currentSessionId, stamped, t.userQuestion.composerHint);
          if (routing) return routing;
        }
        const continuation = useNeoWorkCardStore.getState().continuationTarget;
        if (
          currentSessionId && continuation?.conversationId === currentSessionId
          && (stamped.sessionId ?? currentSessionId) === currentSessionId && !opts?.toBackground
        ) {
          if (isProcessing) {
            toast.error(t.neoContinuation.waitForReply);
            return false;
          }
          return settleSendWithinTimeout(onSend(stamped));
        }
        if (isProcessing && !neverQueueToSession && !opts?.steer && !opts?.toBackground) {
          if (!currentSessionId) return false;
          const queuedEnvelope: ConversationEnvelope = {
            ...stamped,
            sessionId: stamped.sessionId ?? currentSessionId,
          };
          const record = await enqueueQueuedInput(
            clientMessageId,
            currentSessionId,
            queuedEnvelope,
          );
          const samePayload = queuedRecordMatchesEnvelope(record, queuedEnvelope);
          const action = decideSameIdQueueAction(record.status, samePayload);
          const applyRecord = (next: QueuedInput): true => {
            replaceOptimisticUserMessage({
              id: clientMessageId,
              content: next.envelope.content,
              attachments: next.envelope.attachments,
            });
            consumeDeliveredNextExpert(currentSessionId, queuedEnvelope, queuedRecordDelivery(next));
            onQueuedInputChanged?.();
            return true;
          };
          const forkNewId = async (): Promise<boolean> => {
            try {
              const freshId = generateMessageId();
              const forked = await enqueueQueuedInput(freshId, currentSessionId, queuedEnvelope);
              consumeDeliveredNextExpert(currentSessionId, queuedEnvelope, queuedRecordDelivery(forked));
              onQueuedInputChanged?.();
              return true;
            } catch {
              return false;
            }
          };
          const readQueuedById = async (): Promise<QueuedInput | null> => {
            try {
              const listed = await ipcService.invokeDomain<QueuedInput[]>(
                IPC_DOMAINS.QUEUED_INPUT,
                'list',
                { sessionId: currentSessionId },
              );
              if (!Array.isArray(listed)) return null;
              return listed.find((item) => item.id === clientMessageId) ?? null;
            } catch {
              return null;
            }
          };
          const reconcileAfterMutation = async (): Promise<boolean> => {
            const current = await readQueuedById();
            if (!current) return false;
            const reconciled = decideSameIdQueueAction(
              current.status,
              queuedRecordMatchesEnvelope(current, queuedEnvelope),
            );
            if (reconciled === 'keep') return applyRecord(current);
            if (reconciled === 'fork') return forkNewId();
            return false;
          };
          if (action === 'update') {
            try {
              const updated = await ipcService.invokeDomain<UpdateQueuedInputResult>(
                IPC_DOMAINS.QUEUED_INPUT,
                'update',
                {
                  id: clientMessageId,
                  content: queuedEnvelope.content,
                  attachments: queuedEnvelope.attachments ?? [],
                },
              );
              if (!updated.updated || !updated.input) return reconcileAfterMutation();
              return applyRecord(updated.input);
            } catch {
              return reconcileAfterMutation();
            }
          }
          if (action === 'requeue') {
            try {
              const revived = await ipcService.invokeDomain<QueuedInput>(
                IPC_DOMAINS.QUEUED_INPUT,
                'requeue',
                { id: clientMessageId, envelope: queuedEnvelope },
              );
              if (!revived) return reconcileAfterMutation();
              return applyRecord(revived);
            } catch {
              return reconcileAfterMutation();
            }
          }
          if (action === 'fork') return forkNewId();
          return applyRecord(record);
        }
        if (isProcessing && opts?.steer && onSteer) {
          const offered = useDoomLoopHandbackStore.getState().sessionId;
          if (offered && offered === currentSessionId) useDoomLoopHandbackStore.getState().clear();
          const outcome = await onSteer(stamped);
          if (outcome?.outcome === 'queued') onQueuedInputChanged?.();
          return outcome !== undefined;
        }
        // 发送前等 @ 引用的 pin 落库；等待也算在 15 秒发送窗口内，pin 迟迟不返回时走同一条超时回滚。
        // 超时后放弃这次发送，避免 pin 之后落库又把已回滚的消息补发出去
        let abandoned = false;
        const sendAfterPins = async (): Promise<boolean> => {
          const pinFlush = flushPendingSessionPins(currentSessionId);
          if (pinFlush) await pinFlush;
          return abandoned ? false : onSend(stamped);
        };
        const settled = await settleSendWithinTimeout(sendAfterPins());
        if (settled === SEND_TIMED_OUT) abandoned = true;
        return settled;
      };

      const settleComposerSend = async (envelope: ConversationEnvelope): Promise<boolean> => {
        const stampedId = consumePendingClientMessageId(
          envelope.clientMessageId,
          pendingResendClientMessageIdRef ?? { current: null },
          generateMessageId,
        );
        const stampedEnvelope: ConversationEnvelope = { ...envelope, clientMessageId: stampedId };
        const notifyIfOffline = (caughtError?: unknown): void => {
          if (consumeLastSendOfflineFailure(stampedId) || isOfflineTransportError(caughtError)) {
            params.onOfflineSendFailed?.({
              text: opts?.content ?? draftSnapshot.value,
              clientMessageId: stampedId,
              attachments: stampedEnvelope.attachments, composerAttachments: draftSnapshot.attachments,
            });
          }
        };
        try {
          const sent = await submitEnvelope(stampedEnvelope);
          if (sent === SEND_TIMED_OUT) {
            onComposerDraftSendSettled?.('timeout', draftSendToken);
            rollback(true);
            return false;
          }
          if (!shouldClearComposerAfterSend(sent)) {
            onComposerDraftSendSettled?.('failure', draftSendToken);
            rollback(false);
            notifyIfOffline();
            return false;
          }
          onComposerDraftSendSettled?.('success', draftSendToken);
          return true;
        } catch (err) {
          onComposerDraftSendSettled?.('failure', draftSendToken);
          rollback(false);
          notifyIfOffline(err);
          return false;
        }
      };

      // P3-18: Shell shortcut - ! prefix sends command to agent as bash request
      let sentOk = true;
      if (nextEnvelope.content.startsWith('!')) {
        const shellCmd = nextEnvelope.content.slice(1).trim();
        if (shellCmd) {
          sentOk = await settleComposerSend({
            content: `Execute this shell command and show the output: \`${shellCmd}\``,
            context: nextEnvelope.context,
            ...(nextEnvelope.clientMessageId ? { clientMessageId: nextEnvelope.clientMessageId } : {}),
          });
        } else {
          // Box already cleared and nothing is in flight to roll back. Drop the hold.
          onComposerDraftSendSettled?.('success', draftSendToken);
        }
      } else {
        sentOk = await settleComposerSend(nextEnvelope);
      }
      if (!sentOk) return false;
      resetSentSelection();
      return true;
    }
  };

  const submitSeedComposer = useCallback((kind: SeedComposerKind, text: string) => (
    handleSubmit(undefined, { content: buildSeedComposerCommand(kind, text) })
  ), [handleSubmit]);

  return { handleSubmit, runScheduleCreation, confirmScheduleCreation, startGoalRun, submitSeedComposer };
}
