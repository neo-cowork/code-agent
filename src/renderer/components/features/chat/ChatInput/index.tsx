import { useUploadDestination } from './useUploadDestination';
import { getDisplaySessionTitle } from '../../../../utils/sessionPresentation';
// ============================================================================
// ChatInput - 消息输入组件主入口
// 支持多模态输入：文本、图片、代码、PDF、文件夹
// 深度研究通过语义自动检测触发，无需手动切换
// ============================================================================

import React, { useState, useRef, useCallback, useEffect, useImperativeHandle, forwardRef, useMemo, useSyncExternalStore } from 'react';
import { Image, FileText } from 'lucide-react';
import type { MessageAttachment } from '../../../../../shared/contract';
import type {
  ComposerAgentSelection,
  ComposerPromptCommandSelection,
  ConversationArtifactReference,
  ConversationEnvelope,
  ConversationSessionReference,
  ConversationVoiceInputMetadata,
} from '@shared/contract/conversationEnvelope';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '@shared/contract/speech';
import type { SteerOrQueueOutcome } from '@shared/contract/appService';
import { UI } from '@shared/constants';
import { IPC_DOMAINS } from '@shared/ipc';

import { InputArea, InputAreaRef } from './InputArea';
import { TaskNotice } from './TaskNotice';
import { ComposerSlot, SlotEntry } from './ComposerSlot';
import { DivisionPreview } from './DivisionPreview';
import { InputAddMenu } from './InputAddMenu';
import { SuggestionBar, keepRenderableSuggestions } from './SuggestionBar';
import { ComposerCoreActions, type ComposerCoreAction } from './ComposerCoreActions';
import { BackgroundHandoffButton } from './BackgroundHandoffButton';
import { DraftingStopButton } from './DraftingStopButton';
import { useBackgroundHandoffSubmit } from './useBackgroundHandoffSubmit';
import { DictationRecordingBar } from './DictationRecordingBar';
import {
  applyDictationPartial,
  beginDictationAnchor,
  cancelDictationAnchor,
  markDictationUserEdit,
  settleDictationFinal,
  type DictationComposerAnchor,
} from './dictationComposerAnchor';
import type { UseVoiceInputReturn } from '../../../../hooks/useVoiceInput';
import { VoiceInputController } from './VoiceInputController';
import { useVoiceLiveAvailability } from '../../voice/useVoiceLiveAvailability';
import type { VoiceCallPhase } from '../../../../stores/voiceCallStore';
import { useVoiceLiveRuntime } from '../../../../hooks/useVoiceLiveRuntime';
import { PermissionToggle } from './PermissionToggle';
import { ContextUsagePill } from '../ContextUsagePill';
import { CommandPalette } from '../../../CommandPalette';
import { SlashCommandPopover } from './SlashCommandPopover';
import { useFileUpload } from './useFileUpload';
import { usePendingUploadSend } from './usePendingUploadSend';
import { useChatInputSessionScope } from './useChatInputSessionScope';
import {
  useAtMentionPanel,
  type AtMentionArtifactRow,
  type AtMentionFileRow,
  type AtMentionLibraryRow,
  type AtMentionSessionRow,
} from './useAtMentionPanel';
import { AtMentionPopover } from './AtMentionPopover';
import { useWorkbenchBrowserSession } from '../../../../hooks/useWorkbenchBrowserSession';
import { useSessionUIStore } from '../../../../stores/sessionUIStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { isAgentEventForCurrentSession } from '../../../../hooks/agent/agentEventSession';
import { usePublishComposerContent } from '../../../../stores/composerContentStore';
import { useComposerStore } from '../../../../stores/composerStore';
import { useSwarmStore } from '../../../../stores/swarmStore';
import { useAgentRegistryStore } from '../../../../stores/agentRegistryStore';
import { ComboSkillCard } from './ComboSkillCard';
import { SkillDraftNotifications } from './SkillDraftCard';
import { RoleDraftNotifications } from './RoleDraftCard';
import { TeamRecipeDraftNotifications } from './TeamRecipeDraftCard';
import { SessionMemberBar } from '../../expert/SessionMemberBar';
import { useMemberViewStore } from '../../../../stores/memberViewStore';
import { computeSlashMenuValue } from '../../../../utils/composerShortcuts';
import { useSkillRecommendations } from './useSkillRecommendations';
import { CapabilitySuggestionStrip } from './CapabilitySuggestionStrip';
import { buildIactChipSendText } from './iactChipConfirmation';
import { useI18n } from '../../../../hooks/useI18n';
import { useAppStore } from '../../../../stores/appStore';
import { useAppshotsStore } from '../../../../stores/appshotsStore';
import { ComposerChipsRow } from './ComposerChipsRow';
import { useWorkbenchCapabilityRegistry } from '../../../../hooks/useWorkbenchCapabilityRegistry';
import { ModelSlot } from '../../../StatusBar/ModelSlot';
import { toast, useToastStore } from '../../../../hooks/useToast';
import ipcService, { DomainInvokeError } from '../../../../services/ipcService';
import { invokeNativeCommandAction, isNativeCommandRuntimeAvailable } from '../../../../services/nativeCommandFacade';
import { goalComposerDraftToParsed } from './parseGoalCommand';
import { LoopStatusBar } from './LoopStatusBar';
import { MeetingBar } from './MeetingBar';
import { ScheduleComposerCard } from './ScheduleComposerCard';
import { ScheduleConfirmCard } from './ScheduleConfirmCard';
import { GoalConfirmCard } from './GoalConfirmCard';
import { SeedComposerCard, type SeedComposerKind } from './SeedComposerCard';
import { buildVerifyCandidates } from './goalConfirm';
import { readWorkspaceFile } from '../../../design/designFiles';
import { buildDirectRoutingPlaceholder, getPreferredAgentMentionToken, isLeadingAgentMentionInput } from './agentMentionRouting';
import { useDragAndDrop } from './useDragAndDrop';
import { useChatInputEnvelope } from './useChatInputEnvelope';
import { useChatInputAgentCommand } from './useChatInputAgentCommand';
import { useComposerPopoverMaxHeight } from './useComposerPopoverMaxHeight';
import { useChatInputSlashCommands } from './useChatInputSlashCommands';
import { useComposerFocusRequest } from './useComposerFocusRequest';
import { useComposerPrefill } from './useComposerPrefill';
import { useChatInputSubmit } from './useChatInputSubmit';
import { useQuestionCardPlaceholder } from './questionCardAnswer';
import { readComposerRoundtripText, useComposerDraftPersistence } from './useComposerDraftPersistence';
import { ComposerDraftNotices } from './OfflinePendingSendNotice';
import { useOfflinePendingSend, type OfflinePendingSendController } from './useOfflinePendingSend';
import { PendingStopNotice } from './PendingStopNotice';
import { AgentCommandAutocomplete } from './AgentCommandAutocomplete';
import { useScheduleDraftRequest } from './useScheduleDraftRequest';
import { useScheduleDraft } from './useScheduleDraft';
import { useChatInputComposerActions } from './useChatInputComposerActions';
import { clearDebugDraftParamsFromCurrentUrl, readDebugDraftFromLocation } from './debugDraftUrl';
import { mergeAttachments } from './attachmentDedupe';
import { notifyAttachmentMerge } from './attachmentDiscard';
import { getTrailingSlashToken } from './slashPickerModel';
import type { InlineChipRef } from './composerRichTextModel';
import type { InlineChipView } from './InlineComposerChip';
import { compactPdfPageSentence, pdfPageSentence } from './pdfPageSentence';
import { usePinnedLibraryItems } from './PinnedLibraryChips';
import { useSelectionChipDelete } from './useSelectionChipDelete';
import { buildMentionAttachment } from './mentionAttachment';
import { getAttachmentDisplayName, getCollisionHoverTitles } from './attachmentDisplayName';
import { AgentChip } from './AgentChip';
import { WorkbenchConnectorRecoverySheet } from '../../../workbench/WorkbenchConnectorRecoverySheet';
import { MountedConnectorIcons } from './MountedConnectorIcons';
import { ComposerUploadStatus } from './ComposerUploadStatus';
import { ComposerRejectedUploadsNotice } from './ComposerRejectedUploadsNotice';
import { ComposerAttachmentLimitNotice } from './ComposerAttachmentLimitNotice';
import { useQueuedEditStatus } from './useQueuedEditStatus';
import { QueuedInputTray } from './QueuedInputTray';
import { composerEditModeState } from './composerEditMode';
import { useBundledCapabilityStore } from '../../../../stores/bundledCapabilityStore';
import { ReadOnlySessionNotice } from './ReadOnlySessionNotice';
import { ImportedSessionNotice } from './ImportedSessionNotice';
import { useImportedSessionNotice } from '../../../../hooks/useImportedSessionResume';
import { useSendDoubleClickGuard } from './useSendDoubleClickGuard';
import { useComposerAppEvents } from './useComposerAppEvents';
import {
  deriveCronRunStatusLine,
  findCronExecutionForSession,
  getObservedCronRunStatusForSession,
  subscribeObservedCronRunStatus,
} from '../cronRunSessionStatus';
import { useCronStore } from '../../../../stores/cronStore';

// ============================================================================
// 类型定义
// ============================================================================

export interface ChatInputProps {
  onSend: (envelope: ConversationEnvelope) => boolean | Promise<boolean>;
  onSteer?: (envelope: ConversationEnvelope) => Promise<SteerOrQueueOutcome | undefined>;
  disabled?: boolean;
  /** 是否正在处理（用于显示停止按钮） */
  isProcessing?: boolean;
  /**
   * 主 loop 已 idle 但本会话仍有可停的后台工作（swarm 成员）。只影响主操作按钮形态，
   * 不进 isProcessing —— isProcessing 还决定发送走 steer/排队分支，混进去会让
   * 「主 loop 空闲时发新消息」被误路由成运行中补充。
   */
  hasStoppableBackgroundWork?: boolean;
  /** 运行中输入正在接入 */
  isInterrupting?: boolean;
  /** 用户已请求停止，等待前后台任务全部收线 */
  isStopping?: boolean;
  /** 停止处理回调 */
  onStop?: () => void;
  /** parked durable run 的用户继续回调 */
  onContinue?: () => void;
  /** 放弃停靠的 durable run（与「继续」同处，输入框上方不再另放一组） */
  onAbandonContinuation?: () => void;
  /** 停着但不给「继续」的 run（等环境授权）：发送键旁留「放弃」 */
  canAbandonParked?: boolean;
  /** 当前会话有可手动继续的 durable run */
  hasContinuation?: boolean;
  /** 是否有 Plan */
  hasPlan?: boolean;
  /** 点击 Plan 入口 */
  onPlanClick?: () => void;
  /** 决策拒绝/跳过后的出口文案；只改空输入态提示，不改变发送协议。 */
  placeholder?: string;
  /**
   * 无会话语境（如协作空间页 composer）：按主界面新会话草稿同款语义处理——
   * 会话作用域视为 null，会话绑定部件（/loop、记忆开关、资料库 pin、实时通话）
   * 走既有草稿态降级，不会绑到页面背后那个会话上发错配置。
   */
  sessionless?: boolean;
  /**
   * sessionless 时的项目 id（协作空间页）：@ 面板 pin 候选口径 = 本项目 ∪ 全局架。
   * 有会话时忽略，改用 session.projectId。
   */
  scopeProjectId?: string | null;
}

// Imperative handle exposed to parent (e.g. ChatView drop zone)
export interface ChatInputHandle {
  addAttachments: (items: MessageAttachment[]) => void;
  setDraft: (draft: {
    content: string;
    attachments?: MessageAttachment[];
    /** 失败气泡编辑重发：绑在这份草稿上，普通发送/排队/插话分流前写入 envelope。 */
    clientMessageId?: string;
  }) => void;
  focus: () => void;
  /** FB-580 欢迎页示例卡：composer 是否已有内容（文本 / 内联 chip 含附件 / 待发 appshot）。 */
  hasDraftOccupancy: () => boolean;
  /**
   * FB-580 欢迎页示例卡：模板追加到现有文本之后（空行分隔），附件与 chip 原样保留，
   * 聚焦输入框。不发送。
   */
  appendDraftPrompt: (prompt: string) => void;
}

// ============================================================================
// composer 核心操作区判定（单真源，组件外可测）
// ============================================================================
//   primary = 占输入框右侧主按钮位；
//   none    = 通话中（VoiceChrome 接管）/ 无会话 / 总开关关 / 有草稿 / 正在跑，
//             或已有消息但从未进行过实时通话的文字会话。
export type LiveVoiceSlot = 'primary' | 'none';

export function resolveLiveVoiceSlot(params: {
  hasContent: boolean;
  isProcessing: boolean;
  sessionId: string | null;
  enabled: boolean;
  phase: VoiceCallPhase;
  hasMessages: boolean;
  hadLiveVoice: boolean;
  /**
   * 主 loop 已 idle，但本会话还有能被停掉的后台工作（swarm 成员在跑）。
   * 没有它时主 loop 一收尾按钮就变回发送键，用户再也点不到「停止全部」。
   */
  hasStoppableBackgroundWork?: boolean;
  hasContinuation?: boolean;
}): LiveVoiceSlot {
  if (!params.sessionId || !params.enabled || params.phase !== 'idle') return 'none';
  if (params.hasContinuation) return 'none';
  if (params.hasContent || params.isProcessing || params.hasStoppableBackgroundWork) return 'none';
  if (params.hasMessages && !params.hadLiveVoice) return 'none';
  return 'primary';
}

export const COMPOSER_CORE_ACTION_LIMIT = 2 as const;

export function resolveComposerCoreActions(params: Parameters<typeof resolveLiveVoiceSlot>[0] & {
  /** 缺 Provider key 仍占 live-voice 主位，只改变按钮为配置引导态。 */
  configured: boolean;
  voiceInputInstalled?: boolean;
  hasContinuation?: boolean;
}): readonly ComposerCoreAction[] {
  const liveVoiceSlot = resolveLiveVoiceSlot(params);
  const primaryAction: ComposerCoreAction = params.hasContinuation && !params.hasContent
    ? 'continue'
    : liveVoiceSlot === 'primary'
    ? 'live-voice'
    : (params.isProcessing || params.hasStoppableBackgroundWork) && !params.hasContent
      ? 'stop'
      : 'send';

  // 核心操作区只指 composer 工具栏右端两个同级操作项：口述输入 + 主操作。
  // 附件「+」、身份/连接器/权限/模型、审批与提示 chip、VoiceChrome 状态条都不在此边界内。
  // JSX 必须逐项消费这份列表，禁止在映射外另塞同级核心按钮。
  return params.voiceInputInstalled === false ? [primaryAction] : ['voice-input', primaryAction];
}

// ============================================================================
// 欢迎页示例卡 × 草稿保育（FB-580，2026-11-05 真机复现）
// ============================================================================
// 用户已在 composer 打字/挂附件/摆 chip 时点欢迎页示例卡：不发送、不丢弃，
// 模板追加进输入框（空行分隔），发送时机由用户决定。占用判定与追加语义放纯函数，
// handle（hasDraftOccupancy / appendDraftPrompt）与单测共用同一份口径——两个函数
// 只在本文件消费（handle 是唯一出口），不导出（knip production 档不把测试当消费方）。
// 占用的「chip」口径 = inlineChips 全集（命令 / 当轮 skill / @文件附件 / 资料库 pin /
// 会话与产物引用）+ 待发 appshot——即输入区里用户摆进来的任何东西。
function resolveDraftOccupancy(params: {
  text: string;
  inlineChipCount: number;
  hasPendingAppshot: boolean;
}): boolean {
  return params.text.trim().length > 0 || params.inlineChipCount > 0 || params.hasPendingAppshot;
}

/** 模板追加语义：现有文本收掉尾随空白，空一行再接模板；空文本直接给模板。 */
function appendComposerPrompt(currentText: string, prompt: string): string {
  const base = currentText.replace(/\s+$/, '');
  return base ? `${base}\n\n${prompt}` : prompt;
}

const ignoreVoiceInput = () => undefined;
const UNAVAILABLE_VOICE_INPUT: UseVoiceInputReturn = {
  status: 'idle',
  duration: 0,
  isSupported: false,
  isEnabled: false,
  settings: DEFAULT_SPEECH_INPUT_SETTINGS,
  start: ignoreVoiceInput,
  stop: ignoreVoiceInput,
  retry: ignoreVoiceInput,
  canRetry: false,
  toggle: ignoreVoiceInput,
  clearError: ignoreVoiceInput,
  error: null,
  errorCode: null,
  missingComponent: null,
  lastResult: null,
  inputLevel: 0,
  partialText: '',
  silenceWarning: false,
};

// ============================================================================
// 主组件
// ============================================================================

export const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(({
  onSend,
  onSteer,
  disabled,
  isProcessing,
  hasStoppableBackgroundWork,
  isInterrupting,
  isStopping,
  onStop,
  onContinue,
  onAbandonContinuation,
  canAbandonParked,
  hasContinuation,
  hasPlan,
  onPlanClick,
  placeholder,
  sessionless = false,
  scopeProjectId = null,
}, ref) => {
  const { guardActions, guardSamePosition } = useSendDoubleClickGuard();
  const { t, language } = useI18n();
  const [value, setValue] = useState(() => readComposerRoundtripText(
    sessionless ? null : useSessionStore.getState().currentSessionId,
    sessionless,
    scopeProjectId,
  ));
  const inputMemoryTainted = useRef(false);
  useEffect(() => { if (!value) inputMemoryTainted.current = false; }, [value]);
  // @ 文件附件是异步读盘构建的，chip 替换触发词时需要此刻的最新文本（闭包里的 value 可能已旧）
  const latestValueRef = useRef('');
  latestValueRef.current = value;
  const [voiceInputContext, setVoiceInputContext] = useState<{
    anchor: string;
    metadata: ConversationVoiceInputMetadata;
  } | null>(null);
  const voiceInputInstalled = useBundledCapabilityStore((state) => state.installed['builtin.voice-input']);
  const voiceLiveInstalled = useBundledCapabilityStore((state) => state.installed['builtin.voice-live']);
  const [voice, setVoice] = useState<UseVoiceInputReturn>(UNAVAILABLE_VOICE_INPUT);
  const [isFocused, setIsFocused] = useState(false);
  const editNotice = useRef<string | null>(null);
  const [queuedInputRevision, setQueuedInputRevision] = useState(0);
  const [editingQueuedInputId, setEditingQueuedInputId] = useState<string | null>(null);

  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const attachmentsRef = useRef(attachments); attachmentsRef.current = attachments;
  const [sessionReferences, setSessionReferences] = useState<ConversationSessionReference[]>([]);
  const [artifactReferences, setArtifactReferences] = useState<ConversationArtifactReference[]>([]);
  const pendingResendClientMessageIdRef = useRef<string | null>(null);
  const clearPendingResendClientMessageId = useCallback(() => {
    pendingResendClientMessageIdRef.current = null;
  }, []);
  // 会话作用域：currentSessionId / engine 类型 / 切换会话时清空草稿
  // （sessionless 时强制 null——项目页等无会话语境，见 ChatInputProps.sessionless）
  const { currentSessionId } = useChatInputSessionScope(
    setValue,
    setAttachments,
    sessionless,
    clearPendingResendClientMessageId,
  );
  const routeUpload = useUploadDestination(currentSessionId, sessionless, scopeProjectId, editingQueuedInputId);
  const composerDraft = useComposerDraftPersistence({
    sessionId: currentSessionId,
    sessionless,
    scopeProjectId,
    value,
    setValue,
    attachments,
    setAttachments,
    references: useMemo(() => ({ sessions: sessionReferences, artifacts: artifactReferences }), [sessionReferences, artifactReferences]),
    restoreReferences: (refs) => { setSessionReferences(refs.sessions ?? []); setArtifactReferences(refs.artifacts ?? []); },
    suspend: editingQueuedInputId !== null,
  });

  useEffect(() => {
    editNotice.current = null;
    setEditingQueuedInputId(null);
    setSessionReferences([]);
    setArtifactReferences([]);
  }, [currentSessionId]);
  const pendingAppshot = useAppshotsStore((s) =>
    s.pendingSessionId === currentSessionId ? s.pending : null
  );
  const clearAppshot = useAppshotsStore((s) => s.clear);
  const appshotSlotRef = useRef<HTMLDivElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  // 本轮上传是否有文件没读出来：processFile / processFolderEntry 返回 null 记一次，
  // 上传回合结束时汇成 uploadFailed，交给挂起发送分流（见 usePendingUploadSend）。
  const [uploadFailed, setUploadFailed] = useState(false);
  const uploadFailureCountRef = useRef(0), runningUploads = useRef(0);
  const [suggestions, setSuggestions] = useState<Array<{ id: string; text: string; source: string }>>([]);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [slashFilter, setSlashFilter] = useState('');
  const [showSlashPopover, setShowSlashPopover] = useState(false);
  const currentSessionProjectId = useSessionStore((s) => s.sessions.find((x) => x.id === currentSessionId)?.projectId ?? null);
  const lastTurnStatus = useSessionStore((s) => (
    s.sessions.find((session) => session.id === currentSessionId)?.status
  ));
  // 会话优先；草稿/空间用 scopeProjectId（空间页传入 project.id）
  const pinScopeProjectId = currentSessionId ? currentSessionProjectId : scopeProjectId;
  const currentSessionHadLiveVoice = useSessionStore((s) => (
    s.sessions.find((session) => session.id === currentSessionId)?.metadata?.hadLiveVoice === true
  ));
  // 只读判定放在顶层 selector。条件只出现在最后的 JSX，避免提前 return 打乱 hook 顺序。
  const currentSessionReadOnly = useSessionStore((s) => (
    s.sessions.find((session) => session.id === currentSessionId)?.readOnly === true
  ));
  // 定时任务运行记录（N-UI-CRON-RUN-RECORD-CLEAR）：readOnly 只是「记录不改写」的内部
  // 标志，对用户不出现「只读」。composer 照常可用，发送经 useCronRunFollowUpSend
  // fork 出新对话带走任务+结果，placeholder 直接说清去向。
  const isCronRunRecordSession = useSessionStore((s) => {
    const kind = s.sessions.find((session) => session.id === currentSessionId)?.origin?.kind;
    return kind === 'cron' || kind === 'heartbeat';
  });
  const cronRunFollowUpMode = currentSessionReadOnly && isCronRunRecordSession;
  const observedCronRunStatus = useSyncExternalStore(
    subscribeObservedCronRunStatus,
    () => getObservedCronRunStatusForSession(currentSessionId),
    () => null,
  );
  const cronStoreStatusKind = useCronStore((state) => {
    if (!cronRunFollowUpMode || !currentSessionId) return null;
    const session = useSessionStore.getState().sessions.find((item) => item.id === currentSessionId);
    const jobId = session?.origin?.id?.trim();
    if (!jobId) return null;
    const latestForJob = state.latestExecutions[jobId];
    const candidates = [
      ...(state.executionsByJobId[jobId] ?? []),
      ...(latestForJob ? [latestForJob] : []),
      ...state.recentExecutions.filter((item) => item.jobId === jobId),
    ];
    const execution = findCronExecutionForSession(candidates, { executionId: session?.sourceRunId, sessionId: currentSessionId });
    return deriveCronRunStatusLine({ execution, pendingApproval: null })?.kind ?? null;
  });
  const cronRunStatusKind = observedCronRunStatus?.kind ?? cronStoreStatusKind;
  // 导入的外部历史会话：composer 保持可用，上方挂一行「发送即开新会话续聊」说明。
  const importedSessionNotice = useImportedSessionNotice();
  const [pendingPromptCommand, setPendingPromptCommand] = useState<ComposerPromptCommandSelection | null>(null);
  const [pendingAgentSelection, setPendingAgentSelection] = useState<ComposerAgentSelection | null>(null);
  const [comboSuggestion, setComboSuggestion] = useState<{
    sessionId: string;
    suggestedName: string;
    suggestedDescription: string;
    turnCount: number;
    stepCount: number;
    toolNames: string[];
  } | null>(null);
  const { scheduleComposerOpen, setScheduleComposerOpen, creatingSchedule, setCreatingSchedule, pendingScheduleDraft, storePendingScheduleDraft, discardPendingScheduleDraft, clearRequestDraft } = useScheduleDraft(currentSessionId);
  // /goal 安静确认卡（主路径：自然语言 → 提炼草案 → 轻确认启动）
  const [goalConfirm, setGoalConfirm] = useState<{ initialGoal: string } | null>(null);
  const [goalVerifyCandidates, setGoalVerifyCandidates] = useState<string[]>([]);
  const [submittingGoal, setSubmittingGoal] = useState(false);
  const [seedComposer, setSeedComposer] = useState<{ kind: SeedComposerKind; initialText: string } | null>(null);
  const [submittingSeedComposer, setSubmittingSeedComposer] = useState(false);
  const inputAreaRef = useRef<InputAreaRef>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const agentMentionListRef = useRef<HTMLDivElement>(null);
  const debugDraftAppliedRef = useRef(false);

  useComposerAppEvents(setShowCommandPalette, setSeedComposer);

  // /goal 确认卡打开时探测项目 package.json scripts 作为验证命令候选
  // （fail-closed：候选只来自项目真实脚本，读不到就空）。
  // 会话尚未落 workingDirectory（首轮前为 null）时兜底问主进程当前工作目录。
  useEffect(() => {
    if (!goalConfirm) return;
    let cancelled = false;
    void (async () => {
      let workingDirectory = useAppStore.getState().workingDirectory;
      if (!workingDirectory && currentSessionId) {
        workingDirectory = useSessionStore.getState().sessions
          .find((session) => session.id === currentSessionId)?.workingDirectory ?? null;
      }
      if (!workingDirectory) {
        try {
          const res = await window.domainAPI?.invoke<string | null>(IPC_DOMAINS.WORKSPACE, 'getCurrent');
          workingDirectory = (res?.success ? res.data : null) ?? null;
        } catch {
          workingDirectory = null;
        }
      }
      if (!workingDirectory) {
        if (!cancelled) setGoalVerifyCandidates([]);
        return;
      }
      const raw = await readWorkspaceFile(`${workingDirectory}/package.json`);
      if (!cancelled) setGoalVerifyCandidates(buildVerifyCandidates(raw));
    })();
    return () => {
      cancelled = true;
    };
  }, [goalConfirm, currentSessionId]);

  useEffect(() => {
    const handleOpenSlashMenu = () => {
      setValue((current) => computeSlashMenuValue(current));
      setSlashFilter('');
      setShowSlashPopover(true);
      requestAnimationFrame(() => inputAreaRef.current?.focus());
    };
    window.addEventListener('app:openSlashMenu', handleOpenSlashMenu);
    return () => {
      window.removeEventListener('app:openSlashMenu', handleOpenSlashMenu);
    };
  }, []);

  const { processFile: processFileRaw, processFolderEntry: processFolderEntryRaw } = useFileUpload();
  // 包一层记失败：附件没读出来（返回 null）计一次，FB-579 的挂起发送据此「不发并告知」。
  const processFile = useCallback(async (file: File) => {
    const attachment = await processFileRaw(file).catch((error: unknown) => {
      uploadFailureCountRef.current += 1;
      throw error;
    });
    if (!attachment) uploadFailureCountRef.current += 1;
    return attachment;
  }, [processFileRaw]);
  const processFolderEntry = useCallback(async (dirEntry: FileSystemDirectoryEntry, folderName: string) => {
    const attachment = await processFolderEntryRaw(dirEntry, folderName).catch((error: unknown) => {
      uploadFailureCountRef.current += 1;
      throw error;
    });
    if (!attachment) uploadFailureCountRef.current += 1;
    return attachment;
  }, [processFolderEntryRaw]);
  const handleUploadStateChange = useCallback((uploading: boolean) => {
    if (uploading) {
      runningUploads.current += 1;
      if (runningUploads.current !== 1) return;
      uploadFailureCountRef.current = 0;
      setUploadFailed(false);
      setIsUploading(true);
    } else {
      runningUploads.current -= 1;
      if (runningUploads.current !== 0) return;
      setUploadFailed(uploadFailureCountRef.current > 0);
      setIsUploading(false);
    }
  }, []);
  const handleDroppedSkillZips = useCallback(async (files: File[]) => {
    const { divertDroppedSkillZips } = await import('../../../../services/skillLocalZip');
    return divertDroppedSkillZips(files, {
      sessionId: currentSessionId,
      successPrefix: t.slashSelect.skillZipInstalledPrefix,
      failPrefix: t.slashSelect.skillZipInstallFailedPrefix,
      confirmPrompt: t.slashSelect.skillZipInstallConfirm,
    });
  }, [currentSessionId, t.slashSelect.skillZipInstallConfirm, t.slashSelect.skillZipInstallFailedPrefix, t.slashSelect.skillZipInstalledPrefix]);
  // 拖放附件处理（高亮状态 + 文件/文件夹拖入转附件）
  const { isDragOver, handleDragOver, handleDragLeave, handleDrop } = useDragAndDrop({
    processFile,
    processFolderEntry,
    setAttachments,
    setIsUploading: handleUploadStateChange, routeUpload,
    onDroppedSkillZips: handleDroppedSkillZips,
  });
  // Composer typing stays passive for generic heuristics; only official registry skill
  // keyword/domain hits surface here, and only for not-yet-installed marketplace skills.
  const {
    recommendations: skillRecommendations,
    installingSkillName,
    mountRecommendedSkill,
    installRecommendedSkill,
  } = useSkillRecommendations(currentSessionId, value);
  const capabilityRegistry = useWorkbenchCapabilityRegistry();
  const capabilitySuggestions = useMemo(() => [], []);
  const browserSession = useWorkbenchBrowserSession();
  const buildContext = useComposerStore((state) => state.buildContext);
  const routingMode = useComposerStore((state) => state.routingMode);
  const targetAgentIds = useComposerStore((state) => state.targetAgentIds);
  const pendingCommand = useComposerStore((state) => state.pendingCommand);
  const selectedSkillIds = useComposerStore((state) => state.selectedSkillIds);
  const agentEntries = useAgentRegistryStore((state) => state.entries);
  const activeAgentId = useAppStore((state) => state.activeAgentId);
  const viewingMemberId = useMemberViewStore((state) => state.viewingMemberId);
  const setActiveAgentId = useAppStore((state) => state.setActiveAgentId);
  const hasMessages = useSessionStore((state) => (
    sessionless
      ? false
      : (
        state.messages.length > 0
        || (state.sessions.find((session) => session.id === currentSessionId)?.messageCount ?? 0) > 0
      )
  ));
  const swarmAgents = useSwarmStore((state) => state.agents);
  const selectedDirectAgents = useMemo(
    () => swarmAgents.filter((agent) => targetAgentIds.includes(agent.id)),
    [swarmAgents, targetAgentIds],
  );
  const inputPlaceholder = useMemo(() => {
    if (routingMode === 'direct') {
      return buildDirectRoutingPlaceholder(selectedDirectAgents, swarmAgents, t);
    }
    return undefined;
  }, [routingMode, selectedDirectAgents, swarmAgents, t]);

  // 文字流内联 chip（WorkBuddy phrase chip 模型）：chip 是 store 的渲染，不是数据源。
  // 命令 → pendingCommand（teal）；当轮 skill → selectedSkillIds（sparkle）；
  // @ 文件 → attachments（文件类型图标）。视觉顺序由编辑器 DOM 里的挂载点位置决定。
  // 本会话 pin 的资料并入文字流（产品负责人 2026-08-05：不再独立一行）
  const { pinnedItems: pinnedLibraryItems, removePin: removeLibraryPin } = usePinnedLibraryItems(currentSessionId ?? null);
  // store→DOM 对账 epoch：框选/⌘A+粘贴等原生编辑把 chip 挂载点从 DOM 吞掉后推一档，
  // 让 inlineChips 重算出新数组身份，InputArea 的 syncChipMounts 对账 effect 才会重跑
  // （补回缺席挂载点）。引用条目不按 DOM 在场与否裁剪，见 handleInlineChipsChanged。
  const [chipReconcileEpoch, setChipReconcileEpoch] = useState(0);
  const inlineChips = useMemo<InlineChipView[]>(() => {
    void chipReconcileEpoch; // 只触发重算，不参与内容
    const chips: InlineChipView[] = [];
    if (pendingCommand) {
      chips.push({ key: `command:${pendingCommand.id}`, kind: 'command', id: pendingCommand.id, label: pendingCommand.name });
    }
    for (const skillId of selectedSkillIds) {
      const item = capabilityRegistry.items.find((entry) => entry.kind === 'skill' && entry.id === skillId);
      chips.push({ key: `skill:${skillId}`, kind: 'skill', id: skillId, label: item?.label ?? skillId });
    }
    const hoverTitles = getCollisionHoverTitles(attachments, useAppStore.getState().workingDirectory ?? null);
    for (const attachment of attachments) {
      chips.push({
        key: `file:${attachment.id}`,
        kind: 'file',
        id: attachment.id,
        label: getAttachmentDisplayName(attachment.name),
        title: hoverTitles.get(attachment.id),
        category: attachment.category,
        thumbnail: attachment.category === 'image' ? attachment.thumbnail : undefined,
        description: attachment.category === 'pdf'
          ? pdfPageSentence(t.chatInput, attachment.pageCount)
          : undefined,
        compactDescription: attachment.category === 'pdf'
          ? compactPdfPageSentence(t.chatInput, attachment.pageCount)
          : undefined,
      });
    }
    for (const item of pinnedLibraryItems) {
      chips.push({ key: `library:${item.id}`, kind: 'library', id: item.id, label: item.title });
    }
    for (const reference of sessionReferences) {
      chips.push({ key: `session:${reference.id}`, kind: 'session', id: reference.id, label: getDisplaySessionTitle(reference.title, language) });
    }
    for (const reference of artifactReferences) {
      chips.push({ key: `artifact:${reference.id}`, kind: 'artifact', id: reference.id, label: reference.name });
    }
    return chips;
  }, [pendingCommand, selectedSkillIds, attachments, pinnedLibraryItems, sessionReferences, artifactReferences, capabilityRegistry.items, language, t, chipReconcileEpoch]);
  const inlineChipsRef = useRef(inlineChips);
  inlineChipsRef.current = inlineChips;

  // slash 面板选中后：光标前的触发词（/goal、/sk…）原位替换成 chip 挂载点。
  // 无触发词（+ 菜单等无光标来源）时 no-op——store 更新后编辑器对账会把 chip 补到末尾。
  const insertInlineChip = useCallback((chip: InlineChipRef) => {
    const editor = inputAreaRef.current;
    if (!editor) return;
    const caret = editor.getCaretOffset();
    const token = getTrailingSlashToken(latestValueRef.current.slice(0, caret));
    if (!token) return;
    editor.replaceRangeWithChip(token.start, token.end, chip);
  }, []);

  // 内联 chip 删除（× / chip 聚焦 Delete / Backspace 紧贴删除）：从对应 store 移除，
  // DOM 挂载点由编辑器的对账 effect 摘除（Backspace 路径已在键处理里先摘了）。
  const handleRemoveInlineChip = useCallback((chip: InlineChipView) => {
    if (chip.kind === 'command') {
      const store = useComposerStore.getState();
      if (store.pendingCommand?.id === chip.id) store.setPendingCommand(null);
      return;
    }
    if (chip.kind === 'skill') {
      const store = useComposerStore.getState();
      store.setTurnCapabilityScopeMode('manual');
      store.setSelectedSkillIds(store.selectedSkillIds.filter((id) => id !== chip.id));
      return;
    }
    if (chip.kind === 'library') {
      removeLibraryPin(chip.id);
      return;
    }
    if (chip.kind === 'session') {
      setSessionReferences((prev) => prev.filter((reference) => reference.id !== chip.id));
      return;
    }
    if (chip.kind === 'artifact') {
      setArtifactReferences((prev) => prev.filter((reference) => reference.id !== chip.id));
      return;
    }
    setAttachments((prev) => prev.filter((attachment) => attachment.id !== chip.id));
  }, [removeLibraryPin]);

  // 浏览器侧删了 chip（框选删除 / 剪切 / ⌘A+粘贴）：DOM 现存 chip key 回传。
  // 只有 command 还按 DOM 在场与否移除；skill / library / session / artifact / 附件
  // 五类不裁剪——⌘A+粘贴/剪切会连带吞掉 chip 挂载点（attachment 前例
  // N-FIX-COMPOSER-SELECT-ALL-PASTE-DROPS-ATTACHMENT），按 DOM 裁剪会静默丢掉用户
  // 摆进来的引用。缺席挂载点推对账 epoch 由 syncChipMounts 补回；显式删除走
  // handleRemoveInlineChip（chip × 按钮 / Backspace·Delete 紧贴 chip），那才是移除意图。
  const handleInlineChipsChanged = useCallback((presentKeys: string[]) => {
    const present = new Set(presentKeys);
    const store = useComposerStore.getState();
    if (store.pendingCommand && !present.has(`command:${store.pendingCommand.id}`)) {
      store.setPendingCommand(null);
    }
    if (inlineChipsRef.current.some((chip) => !present.has(chip.key))) {
      setChipReconcileEpoch((epoch) => epoch + 1);
    }
  }, []);
  // FB-3308：框选删除 / 剪切连同 chip 一起删（逐类走 handleRemoveInlineChip），紧接着 ⌘Z 一步撤销
  const selectionChipDelete = useSelectionChipDelete({
    sessionId: currentSessionId ?? null, scopeProjectId, value, inlineChips, attachments, sessionReferences, artifactReferences,
    removeInlineChip: handleRemoveInlineChip, setAttachments, setSessionReferences, setArtifactReferences,
  });
  // 用户发起的 chip 变更和草稿操作显式作废撤销快照；文字变化另由 hook 统一检查。
  const markUserDraftEdit = selectionChipDelete.invalidateChipUndoSnapshot;
  const handleUserRemoveInlineChip = useCallback((chip: InlineChipView) => {
    markUserDraftEdit();
    handleRemoveInlineChip(chip);
  }, [handleRemoveInlineChip, markUserDraftEdit]);

  const buildEnvelope = useChatInputEnvelope({
    inputMemoryTainted,
    swarmAgents,
    agentEntries,
    activeAgentId,
    browserSession,
    voiceInputContext,
    buildContext,
    pendingPromptCommand,
    pendingAgentSelection,
    sessionReferences,
    artifactReferences,
  });

  // 上报 composer 槽位给 Rust，作为 Appshot 飞入动画的落点。
  // 锚点渲染在 ComposerChipsRow 内（chip 缩略图位置），这里只负责测量上报：
  // 只报「窗口视口内坐标」（getBoundingClientRect），不加 window.screenX/screenY——
  // 它们在部分 macOS 环境是物理像素，与 CSS 逻辑像素混算会把落点打出屏幕；
  // 屏幕坐标由 Rust 侧用主窗口 outer_position 换算（单位一致）。
  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;
    const report = () => {
      const el = appshotSlotRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      invokeNativeCommandAction('reportAppshotComposerSlot', {
          slot: { x: r.left, y: r.top, width: r.width, height: r.height },
        })
        .catch((error) => {
          console.warn('[appshot] Failed to report composer slot to native shell', error);
        });
    };
    const timer = window.setTimeout(report, 300);
    window.addEventListener('resize', report);
    const composerEl = formRef.current;
    const observer = typeof ResizeObserver !== 'undefined' && composerEl
      ? new ResizeObserver(report)
      : null;
    if (observer && composerEl) observer.observe(composerEl);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', report);
      observer?.disconnect();
    };
  }, []);

  // Expose addAttachments to parent via ref (for global drop zone)
  useImperativeHandle(ref, () => ({
    addAttachments: (items: MessageAttachment[]) => {
      if (items.length === 0) return;
      markUserDraftEdit();
      const result = mergeAttachments(attachmentsRef.current, items, UI.MAX_ATTACHMENTS);
      setAttachments(result.attachments);
      notifyAttachmentMerge(result, t.chatInput);
    },
    setDraft: (draft) => {
      markUserDraftEdit();
      const mode = composerEditModeState(
        draft.clientMessageId
          ? { kind: 'failed-resend', clientMessageId: draft.clientMessageId }
          : { kind: 'idle' },
      );
      inputMemoryTainted.current = true;
      setValue(draft.content);
      setAttachments((draft.attachments ?? []).slice(0, UI.MAX_ATTACHMENTS));
      pendingResendClientMessageIdRef.current = mode.pendingResendClientMessageId;
      setEditingQueuedInputId(mode.editingQueuedInputId);
      setVoiceInputContext(null);
      inputAreaRef.current?.focus();
    },
    focus: () => {
      inputAreaRef.current?.focus();
    },
    // FB-580 欢迎页示例卡：占位探针读 latestValueRef（避免逐键重建 handle），chip /
    // appshot 计数走依赖数组保持新鲜——空 composer 的「一键直发」与「有内容改填充」
    // 都以用户此刻输入区里的真实状态为准。
    hasDraftOccupancy: () => resolveDraftOccupancy({
      text: latestValueRef.current,
      inlineChipCount: inlineChips.length,
      hasPendingAppshot: pendingAppshot !== null,
    }),
    appendDraftPrompt: (prompt) => {
      if (!prompt) return;
      markUserDraftEdit();
      // 与 setDraft 同款口径：程序写入的文本不算用户亲手输入，envelope 记 memoryTainted。
      inputMemoryTainted.current = true;
      setValue((prev) => appendComposerPrompt(prev, prompt));
      inputAreaRef.current?.focus();
    },
  }), [inlineChips, markUserDraftEdit, pendingAppshot, t.chatInput]);

  useEffect(() => {
    setVoiceInputContext(null);
  }, [currentSessionId]);

  useEffect(() => {
    if (debugDraftAppliedRef.current) return;
    const draft = readDebugDraftFromLocation(window.location);
    if (!draft) return;

    debugDraftAppliedRef.current = true;
    setValue(draft.content);
    setAttachments([]);
    setVoiceInputContext(null);
    clearDebugDraftParamsFromCurrentUrl(window);
    window.setTimeout(() => {
      inputAreaRef.current?.focus();
    }, 0);
  }, []);

  // Listen for context-aware suggestions from agent (pushed after each turn)
  useEffect(() => {
    const unsubscribe = ipcService.on('agent:event', (event: { type: string; data: unknown; sessionId?: string }) => {
      // 芯片属于事件里的那个会话。agent:event 是全局广播（收线后补播、镜像轮、别的窗口的轮都
      // 走它），停在别的会话上的输入框不能收：点了就把与当前会话无关的指令发了出去。
      // 收线前发出的（拒绝后的固定建议不等快模型）走直连响应流，数组载荷被包成 { items, sessionId, seq }。
      const items = Array.isArray(event.data) ? event.data : (event.data as { items?: unknown } | null)?.items;
      if (
        event.type === 'suggestions_update'
        && Array.isArray(items)
        && isAgentEventForCurrentSession(event, sessionless ? null : useSessionStore.getState().currentSessionId)
      ) {
        setSuggestions(keepRenderableSuggestions(items as Array<{ id: string; text: string; source: string }>));
      }
      // Combo Skill suggestion from backend
      if (event.type === 'combo_skill_suggestion' && event.data) {
        setComboSuggestion(event.data as typeof comboSuggestion);
      }
    });
    return () => { unsubscribe?.(); };
  }, [sessionless]);

  // 切换会话：上一个会话的芯片不留在新会话的输入框里
  useEffect(() => {
    setSuggestions([]);
  }, [currentSessionId]);

  // IACT protocol: listen for inline interaction events from message bubbles
  // （!run 的执行不走这里：RunCommandCard 自己就地执行 + 渲染结果。但它的「发给 Neo」
  // 交接走这里的 iact:handoff：正文已是完整的「命令+结果」汇报，直接发，不套
  // buildIactChipSendText 的表态模板——N-IACT-RUN-HANDOFF-NEO。）
  useEffect(() => {
    const handleSend = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (text?.trim()) {
        void onSend(buildEnvelope(buildIactChipSendText(t, text.trim())));
      }
    };
    const handleHandoff = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (text?.trim()) {
        void onSend(buildEnvelope(text.trim()));
      }
    };
    const handleAdd = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (text?.trim()) {
        markUserDraftEdit();
        setValue(prev => prev.trim() ? `${prev} ${text}` : text);
        inputAreaRef.current?.focus();
      }
    };
    window.addEventListener('iact:send', handleSend);
    window.addEventListener('iact:handoff', handleHandoff);
    window.addEventListener('iact:add', handleAdd);
    return () => {
      window.removeEventListener('iact:send', handleSend);
      window.removeEventListener('iact:handoff', handleHandoff);
      window.removeEventListener('iact:add', handleAdd);
    };
  }, [buildEnvelope, markUserDraftEdit, onSend, t]);

  // Clear suggestions when user starts typing
  useEffect(() => {
    if (value.trim().length > 0) {
      setSuggestions([]);
    }
  }, [value]);

  // Handle suggestion selection
  const handleSuggestionSelect = useCallback((text: string) => {
    markUserDraftEdit();
    setValue(text);
    inputAreaRef.current?.focus();
  }, [markUserDraftEdit]);

  // @ 触发面板（任务 14：资料库 pin + 工作区文件分组；任务 15：query echo + 键盘导航）
  // 文件/目录行选中 = 触发词原位变 chip + 构建附件（文本类内联内容，二进制/目录只带路径）；
  // 资料库行只清掉尾部 @query，chip 由 pin 对账补到末尾。
  const handleAtFileSelect = useCallback((row: AtMentionFileRow) => {
    const editor = inputAreaRef.current;
    if (!editor) return;
    markUserDraftEdit();

    const workingDirectory = useAppStore.getState().workingDirectory
      ?? useSessionStore.getState().sessions.find((session) => session.id === currentSessionId)?.workingDirectory
      ?? null;
    void (async () => {
      const attachment = await buildMentionAttachment({
        path: row.path,
        name: row.name,
        workingDirectory,
        isDirectory: row.isDirectory,
      });
      // 读盘期间用户可能继续输入：以最新文本重定位触发词，找不到就交给对账把 chip 补到末尾
      const result = mergeAttachments(attachmentsRef.current, [attachment], UI.MAX_ATTACHMENTS);
      const freshCaret = editor.getCaretOffset();
      const freshBefore = latestValueRef.current.slice(0, freshCaret);
      const freshMatch = freshBefore.match(/@([^\s@]*)$/);
      if (freshMatch) {
        const triggerStart = freshCaret - freshMatch[0].length;
        if (result.addedCount === 0) editor.replaceRangeWithText(triggerStart, freshCaret, '');
        else editor.replaceRangeWithChip(triggerStart, freshCaret, {
          key: `file:${attachment.id}`,
          kind: 'file',
          id: attachment.id,
        });
      }
      setAttachments(result.attachments);
      notifyAttachmentMerge(result, t.chatInput);
    })();
    editor.focus();
  }, [currentSessionId, markUserDraftEdit, t.chatInput]);
  const replaceAtTriggerWithChip = useCallback((chip: InlineChipRef) => {
    const editor = inputAreaRef.current;
    if (!editor) return;
    const caret = editor.getCaretOffset();
    const triggerMatch = latestValueRef.current.slice(0, caret).match(/@([^\s@]*)$/);
    const triggerStart = triggerMatch ? caret - triggerMatch[0].length : caret;
    editor.replaceRangeWithChip(triggerStart, caret, chip);
    editor.focus();
  }, []);
  const handleAtSessionSelect = useCallback((row: AtMentionSessionRow) => {
    markUserDraftEdit();
    setSessionReferences((prev) => prev.some((reference) => reference.id === row.id)
      ? prev
      : [...prev, { id: row.id, title: row.title }]);
    replaceAtTriggerWithChip({ key: `session:${row.id}`, kind: 'session', id: row.id });
  }, [markUserDraftEdit, replaceAtTriggerWithChip]);
  const handleAtArtifactSelect = useCallback((row: AtMentionArtifactRow) => {
    markUserDraftEdit();
    setArtifactReferences((prev) => prev.some((reference) => reference.id === row.id)
      ? prev
      : [...prev, {
          id: row.id,
          name: row.name,
          sessionId: row.sessionId,
          sessionTitle: row.sessionTitle,
          path: row.path,
          url: row.url,
        }]);
    replaceAtTriggerWithChip({ key: `artifact:${row.id}`, kind: 'artifact', id: row.id });
  }, [markUserDraftEdit, replaceAtTriggerWithChip]);
  const handleAtLibrarySelect = useCallback((row: AtMentionLibraryRow) => {
    const editor = inputAreaRef.current;
    if (!editor || row.kind !== 'library') return;
    markUserDraftEdit();
    // 光标可能不在触发词末尾（← 后再 Enter）：向后吞掉词尾残字，向前找 @ 起点
    const caret = editor.getCaretOffset();
    const text = latestValueRef.current;
    const tail = text.slice(caret).match(/^@?[^\s@]*/)?.[0] ?? '';
    const end = caret + tail.length;
    const triggerMatch = text.slice(0, end).match(/@([^\s@]*)$/);
    if (!triggerMatch) { editor.focus(); return; }
    editor.replaceRangeWithText(end - triggerMatch[0].length, end, '');
    editor.focus();
  }, [markUserDraftEdit]);
  const atMention = useAtMentionPanel({
    sessionId: currentSessionId ?? null,
    projectId: pinScopeProjectId,
    onFileSelect: handleAtFileSelect,
    onSessionSelect: handleAtSessionSelect,
    onArtifactSelect: handleAtArtifactSelect,
    onLibrarySelect: handleAtLibrarySelect,
  });
  // 提交链路清草稿：@ 面板收起，删除 chip 的撤销快照作废（发送后 ⌘Z 不把旧 chip 带进新草稿）
  const handleDraftCleared = useCallback(() => {
    atMention.dismiss();
    markUserDraftEdit();
  }, [atMention.dismiss, markUserDraftEdit]);
  // Track input changes for @ autocomplete and / command palette
  const handleValueChange = useCallback((newValue: string) => {
    setValue(newValue);
    if (pendingPromptCommand && !newValue.trimStart().startsWith(`/${pendingPromptCommand.name}`)) {
      setPendingPromptCommand(null);
    }
    if (newValue.toLowerCase().startsWith('/agent ')) {
      setShowSlashPopover(false);
      atMention.dismiss();
      return;
    }
    // 触发词识别是光标位置感知的：只看光标前的纯文本算尾 token
    const caret = inputAreaRef.current?.getCaretOffset() ?? newValue.length;
    const beforeCaret = newValue.slice(0, caret);
    const slashToken = getTrailingSlashToken(beforeCaret);
    // Composer-native slash picker: supports leading "/" and tail tokens like "帮我整理 /sum".
    if (slashToken) {
      setShowSlashPopover(true);
      setSlashFilter(slashToken.query);
      atMention.dismiss();
      return;
    }
    setShowSlashPopover(false);
    if (isLeadingAgentMentionInput(newValue, swarmAgents, agentEntries)) {
      atMention.dismiss();
      return;
    }
    // Check for @ pattern at cursor position
    atMention.search(newValue, caret);
  }, [atMention.dismiss, atMention.search, pendingPromptCommand, swarmAgents, agentEntries]);

  const focusComposer = useCallback(() => {
    requestAnimationFrame(() => inputAreaRef.current?.focus());
  }, []);

  useComposerFocusRequest(focusComposer);

  // 预填只填不发：已有草稿时拼在后面（iact:add 同口径），空草稿直接放进去
  const applyComposerPrefill = useCallback((text: string) => {
    markUserDraftEdit();
    setValue((current) => current.trim() ? `${current} ${text}` : text);
  }, [markUserDraftEdit]);
  useComposerPrefill(applyComposerPrefill, focusComposer);

  // Agent 自动补全单元：@ mention 与 /agent 命令的 state / 派生 / 键盘导航 / 选择 handler
  const {
    selectedAgentMentionIndex,
    selectedAgentCommandIndex,
    agentMentionAutocomplete,
    agentCommandOptions,
    agentCommandQuery,
    isAgentMentionAutocompleteOpen,
    isAgentCommandAutocompleteOpen,
    openAgentCommand,
    openAgentCommandFromSlash,
    handleAgentMentionSelect,
    handleAgentCommandOptionSelect,
    handleAutocompleteKeyDown,
  } = useChatInputAgentCommand({
    value,
    swarmAgents,
    agentEntries,
    inputAreaRef,
    focusComposer,
    setValue,
    setShowSlashPopover,
    setSlashFilter,
    setPendingAgentSelection, setActiveAgentId,
    dismissAtMention: atMention.dismiss,
    onComposerDraftDiscarded: clearPendingResendClientMessageId,
  });
  const agentMentionMaxHeight = useComposerPopoverMaxHeight(
    agentMentionListRef,
    240,
    isAgentMentionAutocompleteOpen,
  );

  // 斜杠命令 / 能力选择单元：slash popover 选择分发 + skill/connector/mcp 当轮挂载
  const {
    deniedConnectorId,
    setDeniedConnectorId,
    handleSlashCommandSelect,
    selectWorkbenchCapabilityForCurrentTurn,
  } = useChatInputSlashCommands({
    value,
    currentSessionId,
    // 无会话语境（协作空间页）：未挂载 skill 只记选择，挂载推迟到发送时落进新会话
    deferMountUntilSend: sessionless,
    skillRecommendations,
    mountRecommendedSkill,
    installRecommendedSkill,
    capabilityItems: capabilityRegistry.items,
    openAgentCommand: openAgentCommandFromSlash,
    focusComposer,
    insertInlineChip,
    setValue,
    setShowSlashPopover,
    setSlashFilter,
    setPendingPromptCommand,
    setPendingAgentSelection,
    setActiveAgentId,
    openSeedComposer: (kind) => setSeedComposer({ kind, initialText: '' }),
    onComposerDraftDiscarded: clearPendingResendClientMessageId,
  });

  // 历史命令功能
  const { addToInputHistory, getPreviousInput, getNextInput, resetInputHistoryIndex } = useSessionUIStore();

  // 键盘分发：agent 行（swarm/专家）已显示时先于 @ 引用搜索消费按键，否则搜索计时器/加载态吞 Enter
  const handleComposerAutocompleteKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => (
    handleAutocompleteKeyDown(e) || atMention.handleKeyDown(e)
  ), [atMention.handleKeyDown, handleAutocompleteKeyDown]);

  const questionCardPlaceholder = useQuestionCardPlaceholder(currentSessionId);
  const resolvedPlaceholder = useMemo(() => {
    if (placeholder) return placeholder;
    if (cronRunFollowUpMode) {
      // 只有 finished 有结果可带；中断/没跑成/取消/进行中一律不承诺「带上这次的结果」。
      return cronRunStatusKind === 'finished'
        ? t.chatInput.cronFollowUpPlaceholder
        : t.chatInput.cronFollowUpPlaceholderNoResult;
    }
    // 卡片打开时占位随行为改口：单问题=Enter 作答；多问题=引导回卡片（不再说「排队」）
    if (inputPlaceholder || !isProcessing) return inputPlaceholder;
    return questionCardPlaceholder ?? t.chatInputSubmit.runtimeInputPlaceholder;
  }, [cronRunFollowUpMode, cronRunStatusKind, inputPlaceholder, isProcessing, placeholder, questionCardPlaceholder, t]);

  const offlineSendRef = useRef<OfflinePendingSendController | null>(null);
  const { handleSubmit, runScheduleCreation, confirmScheduleCreation, startGoalRun, submitSeedComposer } = useChatInputSubmit({
    value,
    attachments,
    voiceInputContext,
    pendingAppshot,
    pendingPromptCommand,
    pendingAgentSelection,
    sessionReferences,
    artifactReferences,
    currentSessionId,
    isProcessing,
    neverQueueToSession: cronRunFollowUpMode,
    disabled,
    isUploading,
    onSend,
    onSteer,
    onComposerDraftOptimisticClear: composerDraft.noteOptimisticClear,
    onComposerDraftSendSettled: composerDraft.noteSendSettled,
    onOfflineSendFailed: (info) => offlineSendRef.current?.recordOfflineFailure(info),
    onDraftCleared: handleDraftCleared,
    onQueuedInputChanged: () => setQueuedInputRevision((value) => value + 1),
    agentEntries,
    buildEnvelope,
    openAgentCommand: openAgentCommandFromSlash,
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
    scheduleDraft: { pendingScheduleDraft, storePendingScheduleDraft, discardPendingScheduleDraft, setCreatingSchedule, clearRequestDraft },
    openGoalConfirm: (initialGoal: string) => setGoalConfirm({ initialGoal }),
    closeGoalConfirm: () => setGoalConfirm(null),
    openSeedComposer: (kind) => setSeedComposer({ kind, initialText: '' }),
    setActiveAgentId,
    pendingResendClientMessageIdRef,
  });
  useScheduleDraftRequest(currentSessionId, creatingSchedule, { pendingScheduleDraft, storePendingScheduleDraft, clearRequestDraft }, formRef);
  // 「转后台继续聊」：当前会话转后台 + 新前台会话发草稿（排队/改道默认路径不动）
  const submitBackgroundHandoff = useBackgroundHandoffSubmit({ currentSessionId, handleSubmit });

  // FB-579：上传中的提交不丢——先挂起（提示「正在上传，完成后自动发送」），
  // 上传结束自动重放；失败 / 等待期间改草稿则作废并告知（见 usePendingUploadSend）。
  const pendingUploadReplayRef = useRef<((opts?: { steer?: boolean; content?: string }) => unknown) | null>(null);
  const { pending: pendingUploadSend, park: parkUploadSend } = usePendingUploadSend({
    isUploading,
    uploadFailed,
    disabled,
    isProcessing: Boolean(isProcessing),
    value,
    attachments,
    hasPendingCommand: Boolean(pendingCommand),
    editingQueuedInputId, sessionId: currentSessionId,
    replayRef: pendingUploadReplayRef,
  });

  const finishQueuedEdit = useCallback((reason: 'withdrawn' | 'gone') => {
    setEditingQueuedInputId(null);
    clearPendingResendClientMessageId();
    inputAreaRef.current?.focus();
    if (reason !== 'withdrawn') editNotice.current = toast.info(t.waitingInputTray.editGone);
  }, [clearPendingResendClientMessageId, t.waitingInputTray.editGone]);

  const { activeEdit, sending: editSending, recheckEdit, leaveEdit, onEditingStatus } =
    useQueuedEditStatus(editingQueuedInputId, finishQueuedEdit, setQueuedInputRevision);

  const submitWithRuntimeChoice = useCallback(async (event?: React.FormEvent, opts?: { steer?: boolean; content?: string; clientMessageId?: string; replayAttachments?: MessageAttachment[] }) => {
    event?.preventDefault();
    if (editingQueuedInputId) {
      if (editSending) return;
      if (isUploading) {
        parkUploadSend(opts);
        return;
      }
      const content = (opts?.content ?? value).trim();
      const nextAttachments = opts?.replayAttachments ?? attachments;
      if (!content && nextAttachments.length === 0) return;
      try {
        const result = await ipcService.invokeDomain<{ updated: boolean }>(
          IPC_DOMAINS.QUEUED_INPUT, 'update', { id: editingQueuedInputId, content, attachments: nextAttachments },
        );
        if (activeEdit.current !== editingQueuedInputId) return;
        if (!result.updated) return recheckEdit();
        activeEdit.current = null;
        markUserDraftEdit();
        setEditingQueuedInputId(null);
        setValue((current) => current === value && current.trim() === content ? '' : current);
        setAttachments((current) => current.filter((file) => !nextAttachments.some((sent) => sent.id === file.id)));
        setQueuedInputRevision((current) => current + 1);
        inputAreaRef.current?.focus();
      } catch (error) {
        if (activeEdit.current !== editingQueuedInputId) return;
        if (error instanceof DomainInvokeError && error.code === 'INVALID_STATE') return recheckEdit();
        toast.error(t.waitingInputTray.editFailed);
        inputAreaRef.current?.focus();
      }
      return;
    }
    // 上传还没结束：提交先挂起，草稿原地不动；上传结束由 usePendingUploadSend 重放本函数。
    if (isUploading) {
      parkUploadSend(opts);
      return;
    }
    const notice = editNotice.current;
    const sent = await handleSubmit(undefined, opts);
    if (sent && notice) useToastStore.getState().removeToast(notice);
    if (sent && editNotice.current === notice) editNotice.current = null;
    return sent;
  }, [activeEdit, attachments, editingQueuedInputId, editSending, handleSubmit, isUploading, recheckEdit, markUserDraftEdit, parkUploadSend, t.waitingInputTray.editFailed, value]);
  // 重放入口给 effect 用 ref 拿最新闭包：重放当刻的 value / attachments / isUploading 都是最新的。
  pendingUploadReplayRef.current = (replayOpts) => {
    void submitWithRuntimeChoice(undefined, replayOpts);
  };

  // 附件 / 语音动作单元
  const {
    handleFileSelect,
    handleImagePaste,
    handleVoiceTranscript,
  } = useChatInputComposerActions({
    processFile,
    inputAreaRef,
    setIsUploading: handleUploadStateChange, routeUpload,
    attachmentCount: attachments.length,
    setAttachments,
    setValue,
    setVoiceInputContext,
  });

  const modelConfig = useAppStore((s) => s.modelConfig);

  // G4 Dictation 录音态：hook 提到 ChatInput 层，录音条（波形铺满输入行）与语音按钮共享
  // 同一路采集状态。录音条的发送按钮 = 停止录音 + 转写完成后自动提交；停止 = 文本落回可编辑。
  const handleVoiceTranscriptRef = useRef(handleVoiceTranscript);
  handleVoiceTranscriptRef.current = handleVoiceTranscript;
  const handleSubmitRef = useRef(submitWithRuntimeChoice);
  handleSubmitRef.current = submitWithRuntimeChoice;
  const offlineSend = useOfflinePendingSend({ sessionId: currentSessionId, sessionless, scopeProjectId, value, attachments, setValue, setAttachments, disabled: disabled || isUploading, isProcessing: Boolean(isProcessing), replayRef: handleSubmitRef, onDiscardDraft: composerDraft.discard, onClaimRestoredDraft: composerDraft.claimRestoredDraft });
  offlineSendRef.current = offlineSend;
  // 浏览器批注（N3）：appshotsStore 已写 pending 后，把 pin 文案塞进输入框并走主提交链路
  // （appshot 附件/XML 与用户手动发送同路径）；必须挂在 handleSubmitRef 之后。
  useEffect(() => {
    const handleBrowserAnnotationSubmit = (e: Event) => {
      const text = (e as CustomEvent<{ text?: string }>).detail?.text?.trim();
      if (!text) return;
      setValue(text);
      window.setTimeout(() => {
        void handleSubmitRef.current(undefined, { content: text });
      }, 0);
    };
    window.addEventListener('browser-annotation:submit', handleBrowserAnnotationSubmit);
    return () => {
      window.removeEventListener('browser-annotation:submit', handleBrowserAnnotationSubmit);
    };
  }, [setValue]);
  const valueRef = useRef(value);
  valueRef.current = value;
  const dictationSendAfterTranscriptRef = useRef(false);
  const dictationAnchorRef = useRef<DictationComposerAnchor | null>(null);
  const writeDictationValue = useCallback((next: string) => {
    markUserDraftEdit();
    valueRef.current = next;
    setValue(next);
  }, [markUserDraftEdit, setValue]);
  const handleVoiceStreamStart = useCallback(() => {
    dictationAnchorRef.current = beginDictationAnchor(valueRef.current);
  }, []);
  const handleVoicePartialTranscript = useCallback((text: string) => {
    const anchor = dictationAnchorRef.current;
    if (!anchor) return;
    const applied = applyDictationPartial(anchor, text);
    dictationAnchorRef.current = applied.state;
    if (applied.value !== null) writeDictationValue(applied.value);
  }, [writeDictationValue]);
  const handleVoiceFinalTranscript = useCallback((text: string, result?: import('@shared/contract').SpeechTranscribeResult) => {
    markUserDraftEdit();
    const anchor = dictationAnchorRef.current;
    if (anchor) {
      const settled = settleDictationFinal(anchor, valueRef.current, text);
      dictationAnchorRef.current = settled.state;
      writeDictationValue(settled.value);
      setVoiceInputContext({
        anchor: text.slice(0, 64),
        metadata: {
          inputSource: 'voice',
          transcriptionMode: 'cloud',
          transcriptChars: text.length,
          rawTranscriptChars: result?.rawText?.length,
          postProcessed: false,
        },
      });
      return;
    }

    const sendAfter = dictationSendAfterTranscriptRef.current;
    dictationSendAfterTranscriptRef.current = false;
    handleVoiceTranscriptRef.current(text, result);
    const transcript = text.trim();
    if (sendAfter && transcript) {
      const current = valueRef.current.trimEnd();
      const merged = current ? `${current}\n\n${transcript}` : transcript;
      void handleSubmitRef.current(undefined, { content: merged });
    }
  }, [markUserDraftEdit, setVoiceInputContext, writeDictationValue]);
  useEffect(() => {
    if (!voiceInputInstalled) setVoice(UNAVAILABLE_VOICE_INPUT);
  }, [voiceInputInstalled]);
  const handleDictationAwareValueChange = useCallback((newValue: string) => {
    if (dictationAnchorRef.current) {
      dictationAnchorRef.current = markDictationUserEdit(
        dictationAnchorRef.current,
        newValue,
      );
    }
    valueRef.current = newValue;
    handleValueChange(newValue);
  }, [handleValueChange]);
  const isDictationActive = voice.status === 'recording' || voice.status === 'transcribing';
  // 录音失败（如太短）不会触发 onTranscript——滞留的 send-after 旗标必须在出错时清掉，
  // 否则下一次成功转写会被意外自动发送。
  useEffect(() => {
    if (voice.status === 'error') {
      const anchor = dictationAnchorRef.current;
      if (anchor) {
        writeDictationValue(cancelDictationAnchor(anchor, valueRef.current));
        dictationAnchorRef.current = null;
      }
      dictationSendAfterTranscriptRef.current = false;
      return;
    }
    if (voice.status === 'idle' && dictationAnchorRef.current) {
      dictationAnchorRef.current = null;
      if (dictationSendAfterTranscriptRef.current) {
        dictationSendAfterTranscriptRef.current = false;
        const content = valueRef.current.trim();
        if (content) void handleSubmitRef.current(undefined, { content });
      }
    }
  }, [voice.status, writeDictationValue]);
  // 累计费用已收进 ContextUsagePill 的 hover 面板（底栏收敛拍板 2026-07-26），底栏不常驻成本数字。
  // useBudgetStatus 不是定时轮询：仅在成本前进 / 流式结束时各拉一次，挂在 pill 侧。

  const hasContent = value.trim().length > 0 || attachments.length > 0 || Boolean(pendingCommand);
  usePublishComposerContent(currentSessionId, hasContent);
  // 右侧主按钮的归属：空会话和已有实时通话身份的会话，在输入框为空、未运行时
  // 可以显示通话；纯文字会话一旦有消息，入口整个隐藏。其余状态由发送/停止兜底。
  // 不看 `configured`（2026-07-30 缺 key 降级）：没配 key 时主位照让，LiveVoiceButton
  // 自己渲染成「点我配 key」的引导态——能力不可用要降级提示不是消失，否则新用户发现不了入口。
  // 刻意不看 `disabled`（2026-07-27 真机：切到新会话时底栏按钮闪变）：`disabled =
  // isProcessing || isCreatingSession`，而 `!isProcessing` 上面已经拦了，多出来的只有
  // 「正在建会话」那一小段。建会话跟「有没有通话入口」无关，这段窗口按钮照常在位只是置灰。
  //
  const liveVoiceAvailability = useVoiceLiveAvailability();
  const liveVoiceCallPhase = useVoiceLiveRuntime().phase;
  const composerCoreActions = resolveComposerCoreActions({
    hasContent,
    isProcessing: Boolean(isProcessing),
    sessionId: currentSessionId ?? null,
    enabled: voiceLiveInstalled && liveVoiceAvailability.enabled,
    configured: liveVoiceAvailability.configured,
    phase: liveVoiceCallPhase,
    hasMessages,
    hadLiveVoice: currentSessionHadLiveVoice,
    hasStoppableBackgroundWork: Boolean(hasStoppableBackgroundWork),
    hasContinuation: Boolean(hasContinuation),
    voiceInputInstalled,
  });

  const deniedConnector = capabilityRegistry.connectors.find((connector) => connector.id === deniedConnectorId);

  return (
    // 看某位成员时主输入框整块让位给成员视图自己的输入条（N-SUBAGENT-INPUT），状态与排队托盘都留着
    <div
      hidden={Boolean(viewingMemberId)}
      className={`chat-col-pad pb-[18.5px] pt-0 transition-colors ${isDragOver ? 'bg-primary-500/5' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => { markUserDraftEdit(); handleDrop(event); }}
    >
      <DivisionPreview sessionId={currentSessionId} scopeProjectId={scopeProjectId} disabled={!!(isProcessing || disabled || isUploading)}
        onStarted={(goal) => {
          addToInputHistory(goal);
          setValue('');
          handleDraftCleared();
          setPendingAgentSelection(null);
        }} />
      {deniedConnector && (
        <WorkbenchConnectorRecoverySheet capability={deniedConnector} onClose={() => setDeniedConnectorId(null)} />
      )}
      {voiceInputInstalled && (
        <VoiceInputController
          onStreamStart={handleVoiceStreamStart}
          onPartialTranscript={handleVoicePartialTranscript}
          onTranscript={handleVoiceFinalTranscript}
          onStateChange={setVoice}
        />
      )}
      {/* Command Palette triggered by / */}
      <CommandPalette isOpen={showCommandPalette} onClose={() => setShowCommandPalette(false)} />
      <form
        ref={formRef}
        onSubmit={(event) => {
          void submitWithRuntimeChoice(event);
        }}
        className="max-w-3xl mx-auto"
      >
        {/* 输入框上方那一格：全部占用者统一走 <ComposerSlot>/<SlotEntry id>；层级登记与
            让位规则在 composerNoticeStore 的 COMPOSER_SLOT_LAYER，裸挂未登记组件会被拒渲染。
            拖放遮罩是绝对定位盖层、不参与这一格的堆叠，故留在容器外。 */}
        <ComposerSlot>
          {/* 会话内循环（/loop）运行状态条（L3 上下文层，组件自闸） */}
          <SlotEntry id="loop-status">
            <LoopStatusBar sessionId={currentSessionId} />
          </SlotEntry>

          {/* 「记这场会」录制条（L3 上下文层，组件自闸；入口在 + 菜单） */}
          <SlotEntry id="meeting-status">
            <MeetingBar />
          </SlotEntry>

          {/* 定时任务对话式创建卡片（/schedule 不带参数时）（L1 阻塞决策层） */}
          <SlotEntry id="schedule-composer" active={scheduleComposerOpen}>
            {scheduleComposerOpen && (
              <ScheduleComposerCard
                creating={creatingSchedule}
                onSubmit={async (description, options) => {
                  const ok = await runScheduleCreation(description, options);
                  if (ok) setScheduleComposerOpen(false);
                }}
                onDismiss={() => setScheduleComposerOpen(false)}
              />
            )}
          </SlotEntry>
          <SlotEntry id="schedule-confirm" active={Boolean(pendingScheduleDraft)}>{pendingScheduleDraft && <ScheduleConfirmCard draft={pendingScheduleDraft} confirming={creatingSchedule} onConfirm={confirmScheduleCreation} onDismiss={discardPendingScheduleDraft} onDraftChange={storePendingScheduleDraft} />}</SlotEntry>

          <SlotEntry id="goal-confirm" active={Boolean(goalConfirm)}>
            {goalConfirm && (
              <GoalConfirmCard
                initialGoal={goalConfirm.initialGoal}
                verifyCandidates={goalVerifyCandidates}
                submitting={submittingGoal}
                onSubmit={async (draft) => {
                  setSubmittingGoal(true);
                  const parsed = goalComposerDraftToParsed(draft, t);
                  const ok = await startGoalRun(parsed, `/goal ${parsed.goal}`);
                  setSubmittingGoal(false);
                  if (!ok) setGoalConfirm({ initialGoal: parsed.goal });
                }}
                onDismiss={() => setGoalConfirm(null)}
              />
            )}
          </SlotEntry>

          <SlotEntry id="seed-composer" active={Boolean(seedComposer)}>
            {seedComposer && (
              <SeedComposerCard
                kind={seedComposer.kind}
                title={seedComposer.kind === 'team' ? t.seedComposer.teamTitle : t.seedComposer.roleTitle}
                placeholder={seedComposer.kind === 'team' ? t.seedComposer.teamPlaceholder : t.seedComposer.rolePlaceholder}
                initialText={seedComposer.initialText}
                submitting={submittingSeedComposer}
                onSubmit={async (text) => {
                  setSubmittingSeedComposer(true);
                  await submitSeedComposer(seedComposer.kind, text);
                  setSubmittingSeedComposer(false);
                  setSeedComposer(null);
                }}
                onDismiss={() => setSeedComposer(null)}
              />
            )}
          </SlotEntry>

          {/* Plan 入口按钮 - 仅当有 Plan 时显示（L4 建议层） */}
          <SlotEntry id="plan-entry" active={Boolean(hasPlan && onPlanClick)}>
            <button
              type="button"
              onClick={onPlanClick}
              className="flex items-center gap-2 px-3 py-2 mb-2 bg-indigo-500/10 border border-badge-accent/20 rounded-lg hover:bg-indigo-500/20 transition-colors w-full text-left"
            >
              <FileText className="w-4 h-4 text-badge-accent" />
              <span className="text-sm text-badge-accent">{t.chatInput.viewPlan}</span>
            </button>
          </SlotEntry>

          {/* 文件处理中提示（L2 进行中层，组件自闸 + 自己走互斥表）；挂起发送时换成「完成后自动发送」 */}
          <SlotEntry id="upload">
            <ComposerUploadStatus active={isUploading} pendingSend={pendingUploadSend} />
          </SlotEntry>

          <SlotEntry id="rejected-uploads"><ComposerRejectedUploadsNotice /></SlotEntry>
          <SlotEntry id="attachment-limit"><ComposerAttachmentLimitNotice /></SlotEntry>

          {/* Combo Skill suggestion card（L4 建议层） */}
          <SlotEntry id="combo-skill" active={Boolean(comboSuggestion)}>
            {comboSuggestion && (
              <ComboSkillCard
                suggestion={comboSuggestion}
                onDismiss={() => setComboSuggestion(null)}
                onSaved={() => setComboSuggestion(null)}
              />
            )}
          </SlotEntry>

          {/* 三张草稿确认卡（L1 阻塞决策层，组件自闸并自登记 notices） */}
          <SlotEntry id="skill-draft">
            <SkillDraftNotifications />
          </SlotEntry>
          <SlotEntry id="role-draft">
            <RoleDraftNotifications />
          </SlotEntry>
          <SlotEntry id="team-recipe-draft">
            <TeamRecipeDraftNotifications />
          </SlotEntry>

          {/* 成员条（L3 上下文层，组件自闸；被 L1 挤时自己收成摘要） */}
          <SlotEntry id="member-bar">
            <SessionMemberBar sessionId={currentSessionId ?? null} />
          </SlotEntry>

          {/* Suggestion Bar - 只在本轮正常完成且输入为空时显示（L4 建议层） */}
          <SlotEntry
            id="suggestion-bar"
            active={lastTurnStatus === 'completed' && value.trim().length === 0 && suggestions.length > 0}
          >
            <SuggestionBar
              suggestions={suggestions}
              onSelect={handleSuggestionSelect}
              lastTurnStatus={lastTurnStatus}
            />
          </SlotEntry>

          {/* 能力建议条（L4 建议层） */}
          <SlotEntry
            id="capability-strip"
            active={skillRecommendations.length > 0 || capabilitySuggestions.length > 0}
          >
            <CapabilitySuggestionStrip
              skillRecommendations={skillRecommendations}
              capabilitySuggestions={capabilitySuggestions}
              onSkillMount={(recommendation) => {
                markUserDraftEdit();
                void mountRecommendedSkill(recommendation);
              }}
              onSkillInstall={(recommendation) => {
                markUserDraftEdit();
                void installRecommendedSkill(recommendation);
              }}
              onCapabilitySelect={() => {}}
              installingSkillName={installingSkillName}
            />
          </SlotEntry>

          {/* 实时通话 chrome：live 时底栏扩展（打字/附件入口保留在下方原处，§7.2）
              （L2 进行中层，组件自闸 + 自己走互斥表） */}
          <SlotEntry id="voice">
            {voiceLiveInstalled && (
              <React.Suspense fallback={null}>
                <VoiceChrome sessionId={currentSessionId ?? null} />
              </React.Suspense>
            )}
          </SlotEntry>
          <SlotEntry id="task-notice"><TaskNotice currentSessionId={currentSessionId} /></SlotEntry>
        </ComposerSlot>

        {/* 拖放提示：盖在输入区上的绝对定位遮罩，不是堆叠占用者，不进 ComposerSlot。
            瞬时操作提示保留虚线但降为 1px + 遮罩底色加深（2026-08-04 §3.1）——
            composer 此时无边框，两者不同屏叠加。 */}
        {isDragOver && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl border border-dashed border-accent-accessible bg-zinc-950/95 backdrop-blur-sm">
            <div className="flex flex-col items-center gap-2 text-accent-accessible">
              <Image className="w-8 h-8" />
              <span className="text-sm">{t.chat.dropFilesHere}</span>
            </div>
          </div>
        )}

        {editSending && (
          <div role="status" className="px-3 py-2 text-xs text-text-secondary">{t.waitingInputTray.editSending}</div>
        )}
        <QueuedInputTray
          sessionId={currentSessionId}
          revision={queuedInputRevision}
          editingId={editingQueuedInputId}
          onEditingStatus={onEditingStatus}
          onEditingGone={leaveEdit}
          onEdit={(input) => {
            markUserDraftEdit();
            const mode = composerEditModeState({ kind: 'queued-edit', queuedInputId: input.id });
            setEditingQueuedInputId(mode.editingQueuedInputId);
            pendingResendClientMessageIdRef.current = mode.pendingResendClientMessageId;
            inputMemoryTainted.current = input.envelope.context?.memoryTainted === true
              || Boolean(input.envelope.context?.voiceInput)
              || Boolean(input.envelope.attachments?.length);
            setValue(input.envelope.content);
            setAttachments(input.envelope.attachments ? [...input.envelope.attachments] : []);
            setVoiceInputContext(null);
            inputAreaRef.current?.focus();
          }}
        />

        <PendingStopNotice sessionId={currentSessionId} onRetryStop={onStop} />
        <ComposerDraftNotices visible={!currentSessionReadOnly || cronRunFollowUpMode} offlineStatus={offlineSend.status} suppressGenericDraftNotice={offlineSend.suppressGenericDraftNotice} onCancelAutoSend={offlineSend.cancelAutoSend} draftNotice={composerDraft.notice} onPutBackDraft={() => { markUserDraftEdit(); composerDraft.putBack(); inputAreaRef.current?.focus(); }} onDiscardDraft={offlineSend.discardWithDraft} />
        {!currentSessionReadOnly && importedSessionNotice && (
          <ImportedSessionNotice state={importedSessionNotice} />
        )}
        {currentSessionReadOnly && !cronRunFollowUpMode ? (
          <ReadOnlySessionNotice />
        ) : (
        // composer 浮起（2026-08-04 §3.1）：L2 底 + 投影，默认无边框、聚焦描边显现，
        // 与聊天内容拉开亮度层级，样式真源在 global.css .composer-elevated
        <div className="relative composer-elevated rounded-2xl">
          {/* Slash command inline popover */}
          <SlashCommandPopover
            isOpen={showSlashPopover}
            filter={slashFilter}
            agents={agentEntries}
            skillRecommendations={skillRecommendations}
            capabilityItems={capabilityRegistry.items}
            capabilitySuggestions={capabilitySuggestions}
            onClose={() => {
              setShowSlashPopover(false);
              setSlashFilter('');
            }}
            onSelect={(...args: Parameters<typeof handleSlashCommandSelect>) => { markUserDraftEdit(); handleSlashCommandSelect(...args); }}
            composerValue={value}
            composerSessionId={currentSessionId}
          />
          {isAgentCommandAutocompleteOpen && (
            <AgentCommandAutocomplete
              query={agentCommandQuery}
              options={agentCommandOptions}
              selectedIndex={selectedAgentCommandIndex}
              onSelect={handleAgentCommandOptionSelect}
              onDraftCleared={() => {
                markUserDraftEdit();
                setValue('');
                clearPendingResendClientMessageId();
              }}
            />
          )}
          {/* @ File autocomplete dropdown */}
          {!isAgentCommandAutocompleteOpen && isAgentMentionAutocompleteOpen && agentMentionAutocomplete && (
            <div
              ref={agentMentionListRef}
              data-agent-mention-autocomplete
              style={{ maxHeight: agentMentionMaxHeight }}
              className="absolute bottom-full left-0 right-0 mb-1 elevation-l2 popover-enter rounded-lg z-20 overflow-y-auto"
            >
              {agentMentionAutocomplete.matches.map((agent, index) => {
                const agentRole = (agent as { role?: string }).role;
                // Neo 合成候选（工作卡 / 续接 topic）自带 role：主文案直接用 name
                // （「Neo 工作卡」/「Neo · {标题}」），@token 降为次要信息，两行一眼可辨。
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => handleAgentMentionSelect(agent.id)}
                    className={`w-full px-3 py-2 text-left transition-colors ${
                      index === selectedAgentMentionIndex
                        ? 'bg-zinc-700'
                        : 'hover:bg-zinc-800'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-zinc-200 truncate">
                        {agentRole ? agent.name : `@${getPreferredAgentMentionToken(agent)}`}
                      </span>
                      <span className="text-xs text-zinc-500 truncate">
                        {agentRole ? `@${getPreferredAgentMentionToken(agent)}` : agent.name}
                      </span>
                      {agentRole ? (
                        <span className="ml-auto text-[11px] text-zinc-600 truncate">{agentRole}</span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {(!isAgentMentionAutocompleteOpen && atMention.isOpen) && (
            <AtMentionPopover
              query={atMention.query}
              libraryRows={atMention.libraryRows}
              fileRows={atMention.fileRows}
              sessionRows={atMention.sessionRows}
              artifactRows={atMention.artifactRows}
              activeTab={atMention.activeTab}
              selectedIndex={atMention.selectedIndex}
              onTabChange={atMention.setActiveTab}
              onSelect={atMention.selectRow}
              onHover={atMention.setSelectedIndex}
            />
          )}
          {/* @neo 交互已从 composer 移除（2026-07-29 拍板）：工作卡/续接改从 Neo 协同页发起 */}
          <InputArea
            ref={inputAreaRef}
            value={value}
            sideChatSessionId={currentSessionId}
            onChange={handleDictationAwareValueChange}
            onSubmit={(opts) => { void submitWithRuntimeChoice(undefined, opts); }}
            onFileSelect={(files) => { markUserDraftEdit(); handleFileSelect(files); }}
            onImagePaste={(file) => { markUserDraftEdit(); handleImagePaste(file); }}
            onTextPaste={() => { inputMemoryTainted.current = true; }}
            disabled={disabled && !isProcessing}
            hasAttachments={attachments.length > 0}
            hasMessages={hasMessages}
            isFocused={isFocused}
            onFocusChange={setIsFocused}
            placeholder={resolvedPlaceholder}
            onHistoryPrev={(current) => {
              const previous = getPreviousInput(current);
              if (previous) inputMemoryTainted.current = true;
              return previous;
            }}
            onHistoryNext={() => {
              const next = getNextInput();
              if (next) inputMemoryTainted.current = true;
              return next;
            }}
            onHistoryReset={resetInputHistoryIndex}
            onAutocompleteKeyDown={handleComposerAutocompleteKeyDown}
            chips={(
              <ComposerChipsRow
                pendingAppshot={pendingAppshot}
                clearAppshot={clearAppshot}
                appshotSlotRef={appshotSlotRef}
              />
            )}
            inlineChips={inlineChips}
            onRemoveInlineChip={handleUserRemoveInlineChip}
            onInlineChipsChanged={handleInlineChipsChanged}
            onInlineChipsEdited={selectionChipDelete.handleInlineChipsEdited}
          />
          {/* 底部工具栏。录音中这一行**原地变成波形条**（`+` 留在最左，波形铺中间，右侧
              时长 + 停止 + 发送）——不在输入框上方另悬浮一条，也就不会出现两个发送键
              （产品负责人 2026-07-27 真机反馈，形态对齐 Codex composer）；输入框本体全程可见可编辑。 */}
          <div className="flex items-center gap-1 px-4 pb-2 max-sm:has-[.composer-drafting-stop]:flex-wrap">
            {/* pb-2(8) 不是 16 的笔误：16px 字形居中在 32px 可见盒里，44px 伪元素命中区不改布局，
                盒底自带 8px 隐形 chrome，8+8=16 才是「图标到下边框」距离，与左轨的 16 一致。 */}
            {/* "+" 二级菜单（Codex 风格 B+）— 收纳上传附件 + 能力入口 + 交互模式 */}
            <InputAddMenu draft={value}
              onFileSelect={(files) => { markUserDraftEdit(); handleFileSelect(files); }}
              onSelectCapability={(capability) => { markUserDraftEdit(); selectWorkbenchCapabilityForCurrentTurn(capability); }}
            />

            {isDictationActive ? (
              <DictationRecordingBar
                status={voice.status}
                duration={voice.duration}
                inputLevel={voice.inputLevel}
                silenceWarning={voice.silenceWarning}
                onStop={voice.stop}
                onSend={() => {
                  dictationSendAfterTranscriptRef.current = true;
                  voice.stop();
                }}
              />
            ) : (
            <>
            {/* 专家有专门位置：底栏最左（头像+花名）。它不跟着单轮 chip 走，
                是这场对话「在跟谁协作」的常驻身份。 */}
            <AgentChip onOpenAgentCommand={openAgentCommand} />

            {/* 运行权限模式 chip（高频，保留独立位置） */}
            <PermissionToggle disabled={disabled && !isProcessing} />

            {/* 当前会话挂载的连接器 / MCP chip 放在权限档右侧；无挂载不占位 */}
            <MountedConnectorIcons />

            {/* B+ 移除: AbilityMenu (Routing/Browser/Live Preview) — 挪到 Settings；
                Live Preview 后续挪到 SessionWorkspaceBar 顶栏 */}

            {/* 弹性空白 */}
            <div className="flex-1" />

            {/* 累计费用：底栏不常驻，收进 ContextUsagePill hover 面板（2026-07-26 底栏收敛） */}

            <div className="contents" onClickCapture={guardSamePosition}>
              {/* 上下文使用 pill — 模型选择器左边，Codex 风格 */}
              <ContextUsagePill />

              {/* 模型选择器（已合并 Agent Engine 选择到下拉框顶部 chip 行） */}
              {/* min-w-0：窄屏（390）时模型名先截断，让给右端「放弃 / 继续」，不把主操作挤出输入框 */}
              <div className="flex min-w-0 text-xs">
                <ModelSlot currentModel={modelConfig.model} />
              </div>
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1" onClickCapture={guardActions}>
              <DraftingStopButton
                isProcessing={isProcessing}
                hasStoppableBackgroundWork={hasStoppableBackgroundWork}
                hasContent={hasContent}
                isStopping={isStopping} onStop={onStop}
              />
              <BackgroundHandoffButton
                isProcessing={Boolean(isProcessing)}
                draftText={value}
                attachmentCount={attachments.length}
                sessionId={currentSessionId}
                editingQueuedInput={Boolean(editingQueuedInputId)}
                onTrigger={() => { void submitBackgroundHandoff(); }}
              />
              {/* 核心操作区 = 工具栏右端同级的「口述输入 + 主操作」，上限 2 项；逐项消费
                resolveComposerCoreActions。附件 +、身份/连接器/权限/模型、审批与提示 chip 不在核心操作区。 */}
              <ComposerCoreActions
                actions={composerCoreActions}
                voice={voice}
                disabled={disabled}
                sessionId={currentSessionId ?? null}
                hasMessages={hasMessages}
                configured={liveVoiceAvailability.configured}
                isProcessing={Boolean(isProcessing)}
                isInterrupting={isInterrupting}
                isStopping={isStopping}
                hasContent={hasContent}
                hasContinuation={Boolean(hasContinuation)}
                onStop={onStop}
                onContinue={onContinue}
                onAbandon={onAbandonContinuation}
                canAbandon={canAbandonParked}
              />
            </div>
            </>
            )}
          </div>
        </div>
        )}
      </form>
    </div>
  );
});

ChatInput.displayName = 'ChatInput';

export default ChatInput;
const VoiceChrome = React.lazy(() => import('../../voice/VoiceChrome').then((module) => ({
  default: module.VoiceChrome,
})));
