// ============================================================================
// ChatView - Main Chat Interface (Enhanced UI/UX - Terminal Noir)
// ============================================================================

import React, { useCallback, useRef, useState, useEffect } from 'react';
import { useShallow } from 'zustand/shallow';
import { useAppStore } from '../stores/appStore';
import { useAuthStore } from '../stores/authStore';
import { useProjectChatSeedConsumption } from './features/chat/useProjectChatSeed';
import { useComposerStore } from '../stores/composerStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSessionUIStore } from '../stores/sessionUIStore';
import { useStreamingMessageAccumulatorStore } from '../stores/streamingMessageAccumulatorStore';
import { selectHasStoppableSwarmWork, useSwarmStore } from '../stores/swarmStore';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { useTaskStore } from '../stores/taskStore';
import { isRewindDoublePress } from '../stores/takeoverStopStore';
import {
  ensureNeoWorkCardLiveUpdates,
  isNeoWorkCardAwaitingRuntimeTerminal,
  NEO_WORK_CARD_LIVE_REFRESH_MS,
  selectNeoWorkCardDetailsForConversation,
  useNeoWorkCardStore,
} from '../stores/neoWorkCardStore';
import { useAgent } from '../hooks/useAgent';
import { useRequireAuth } from '../hooks/useRequireAuth';
import { useTurnProjection } from '../hooks/useTurnProjection';
import { useSessionTurnActive } from '../hooks/useSessionTurnActive';
import { useTurnExecutionClarity } from '../hooks/useTurnExecutionClarity';
import { McpAppConversationProvider } from './features/chat/McpAppConversation';
import { PreMountEntryWheel, usePreMountEntryWheel } from './features/chat/preMountEntryWheel';
import { TurnBasedTraceView } from './features/chat/TurnBasedTraceView';
import { AssistantFeedbackIndicator } from './features/chat/AssistantFeedbackIndicator';
import { NewSessionWelcome } from './features/chat/NewSessionWelcome';
import { OfflineHistoryNotice } from './features/chat/OfflineHistoryNotice';
import { EmptySessionArea } from './features/chat/SessionSwitchSkeleton';
import { MemberConversationView } from './features/expert/MemberConversationView';
import { useMemberViewStore } from '../stores/memberViewStore';
export { buildDefaultSuggestions } from './features/chat/NewSessionWelcome';
import { TurnBrowserActivity } from './features/surfaceExecution/TurnBrowserActivity';
import { SurfaceExecutionChatPanel } from './features/surfaceExecution/SurfaceExecutionChatPanel';
import { detectMessageLanguage } from '@shared/sessionTitlePrompt';
import { BrowserTakeoverParkCard } from './features/surfaceExecution/BrowserTakeoverParkCard';
import { PinnedTodoBar } from './features/chat/PinnedTodoBar';
import { BackgroundSessionPanel } from './features/background';
import { SessionRecapBanner } from './features/chat/SessionRecapBanner';
import { ContextProvenanceBar } from './features/chat/ContextProvenanceBar';
import { RoleFirstWakeThreadBanner } from './features/chat/RoleFirstWakeCard';
import { ForkSourceHint } from './features/chat/ForkSourceHint';
import { CronRunSessionIntro } from './features/chat/CronRunSessionIntro';
import { CronRunSessionStatusBar } from './features/chat/CronRunSessionStatusBar';
import { ActiveConversationRewindBanner } from './features/chat/ActiveConversationRewindBanner';
import { ChatInput, type ChatInputHandle } from './features/chat/ChatInput';
import { applyVoicePartialsToProjection } from '../utils/voicePartialOverlay';
import { compareVersions } from '../utils/versionCompare';
import { useVoiceLiveRuntime } from '../hooks/useVoiceLiveRuntime';
import { FailedTaskNotice } from './features/chat/FailedTaskNotice';
import { GoalStatusBar } from './features/chat/GoalStatusBar';
import { DoomLoopHandbackBar } from './features/chat/DoomLoopHandbackBar';
import { TakeoverStopNotice } from './features/chat/TakeoverStopNotice';
import { buildGoalNoticeMessage } from './features/chat/goalNotice';
import { useFileUpload } from './features/chat/ChatInput/useFileUpload';
import { WorkflowInlineMonitor } from './features/workflow/WorkflowInlineMonitor';
import { WorkflowLaunchCard } from './features/workflow/WorkflowLaunchCard';
import { DecisionSlot } from './features/chat/DecisionSlot';
import { TaskStatusBar } from './features/chat/TaskStatusBar';
import { LocalBridgePrompt } from './features/chat/LocalBridgePrompt';
import { BridgeUpdatePrompt } from './features/chat/BridgeUpdatePrompt';
import { DirectoryPickerModal } from './features/chat/DirectoryPickerModal';
import { useChatSearchState } from './useChatSearchState';
import { ChatSearchBar } from './features/chat/ChatSearchBar';
import { InlineStrip } from './features/chat/InlineStrip';
import { ConfirmDialog } from './composites/ConfirmDialog';
import { useLocalBridgeStore } from '../stores/localBridgeStore';
import { useMessageActionStore } from '../stores/messageActionStore';
import { useModeStore } from '../stores/modeStore';
import { isWebMode } from '../utils/platform';
import { toast } from '../hooks/useToast';
import { ensureModelConfiguredForSend, readSessionRuntimeModelState, validateOfflineRetry } from '../utils/ensureModelConfigured';
import {
  finishOfflineAutoReplayAttempt,
  getOfflineAutoReplaySurface,
  isOfflineSendFailureCode,
  markLastSendOfflineFailure,
  offlinePreflightError,
} from '../utils/offlineSend';
import { useOfflineOutboxReplay } from '../hooks/agent/useOfflineOutboxReplay';
import { buildGoalSeedTodos } from '@shared/utils/goalTodos';

import { SemanticResearchIndicator } from './features/chat/SemanticResearchIndicator';
import { RewindPanel } from './RewindPanel';
// Pending PermissionCard lives in the fixed DecisionSlot above ChatInput.
import type {
  Message,
  MessageAttachment,
  StreamRecoverySnapshot,
  TaskPlan,
  UserQuestionRequest,
} from '../../shared/contract';
import { generateMessageId } from '@shared/utils/id';
import type { RewindConversationResult } from '@shared/contract/sessionRewind';
import type { TurnCheckoutResult } from '@shared/contract/turnCheckout';
import type { ConversationEnvelope, ConversationEnvelopeContext } from '@shared/contract/conversationEnvelope';
import { ExpertHomeBar } from './features/expert/ExpertHomeBar';
import { useI18n } from '../hooks/useI18n';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../services/ipcService';
import { formatChannelSessionSource } from './features/chat/chatViewSessionSource';
import { submitSteerEnvelope } from './features/chat/chatViewSteer';
import { useChatGlobalFileDrop } from './features/chat/useChatGlobalFileDrop';
import { useChatGlobalDragState } from './features/chat/useChatGlobalDragState';
import { projectContinuedChat } from '../utils/continuedListProjection';
import { getStreamRecoveryTurnEnd, isStreamRecoveryMessage } from '../utils/streamRecoveryMessage';
import { deriveStreamInterruptionDecision } from '../utils/streamInterruptionDecision';
import { isPersistedStreamInterruptionMessage } from '../utils/streamInterruptionPresentation';
import { recordStreamingPerformanceCounter } from '../utils/streamingPerformanceMetrics';
import { findSearchMatchForPendingJump } from '../utils/sessionSearchJump';
import { buildProjectGoalChatStart } from '../utils/projectGoalChatSeed';
import { isTerminalTaskStatus } from '@shared/contract/backgroundTask';
import { findPendingPlanApproval, hasPlanApproval } from '../utils/planApprovalView';
import { Image, MessageSquare } from 'lucide-react';
import {
  sendWithImmediateAssistantFeedback,
  transitionAssistantFeedback,
  type AssistantFeedbackState,
} from '../utils/sendWithImmediateAssistantFeedback';
import { isChatSendAccepted } from '../utils/chatSendState';
import { addressToNextExpert, consumeDeliveredNextExpert } from './features/chat/nextExpertDelivery';
import { useImportedSessionResumeSend } from '../hooks/useImportedSessionResume';
import { useCronRunFollowUpSend } from '../hooks/useCronRunFollowUpSend';
import { useNeoWorkCardContinuationSend } from './features/chat/useNeoWorkCardContinuationSend';
import { useAssistantFeedbackEvents } from './features/chat/useAssistantFeedbackEvents';
import { DurableParkedNotice, DurableResumeNotice, isParkedForUser, shouldShowParkedNotice, useParkedNoticeYields, suppressLegacyInterruptionDecision, useAbandonParkedRun, useDurableContinueVisible, useDurableResumeContinuation, useGuardedDurableContinue } from './features/chat/durableResume';
import { QuotaWaitNotice } from './features/chat/quotaWaitNotice';
import { ConnectorRequiredCards } from './features/chat/connectorRequiredCard';
import { interpolatePlural } from '../i18n/interpolate';
// Zustand selectors must return a referentially stable fallback. A fresh [] here makes
// useSyncExternalStore treat every snapshot as changed and can loop before ChatView mounts.
const EMPTY_PENDING_USER_QUESTIONS: UserQuestionRequest[] = [];

export const ChatView: React.FC = () => {
  const { t, language } = useI18n();
  const searchEnabled = useModeStore((state) => state.searchEnabled);
  const thinkingEnabled = useModeStore((state) => state.thinkingEnabled);
  const effortLevel = useModeStore((state) => state.effortLevel);
  const effortLevelExplicit = useModeStore((state) => state.effortLevelExplicit);
  const appWorkingDirectory = useAppStore((state) => state.workingDirectory);
  const setAppWorkingDirectory = useAppStore((state) => state.setWorkingDirectory);
  // 首次醒来卡可见时，空会话的欢迎空态让位（RoleFirstWakeCard 挂载时写入）
  const firstWakeCardRoleId = useAppStore((state) => state.firstWakeCardRoleId);
  const setComposerWorkingDirectory = useComposerStore((state) => state.setWorkingDirectory);
  const viewingMemberId = useMemberViewStore((state) => state.viewingMemberId);
  const setTaskPlan = useAppStore((state) => state.setTaskPlan);
  const {
    currentSessionId,
    sessions,
    hasOlderMessages,
    isLoading: isSessionLoading,
    isHydratingSession,
    isCreatingSession,
    isLoadingOlder,
    loadOlderMessages,
    setMessages,
    streamSnapshot,
  } = useSessionStore();
  const currentSession = sessions.find((session) => session.id === currentSessionId);
  const durableResume = currentSession?.durableResume;
  const isDurableAutoResuming = durableResume?.mode === 'auto-resuming';
  const isDurableResumeQueued = durableResume?.mode === 'queued';
  const channelSessionSource = formatChannelSessionSource(currentSession, t.automationPresentation);
  const launchRequests = useSwarmStore((state) => state.launchRequests);
  // 订阅节流快照而非原始 entries：原始 entries 每 token 变一次，会把投影重算推到 token 频率
  const streamingMessageEntries = useStreamingMessageAccumulatorStore((state) => state.visibleEntries);
  const neoWorkCards = useNeoWorkCardStore(useShallow((state) =>
    selectNeoWorkCardDetailsForConversation(state, currentSessionId),
  ));
  const loadNeoWorkCardsForConversation = useNeoWorkCardStore((state) => state.loadForConversation);
  const {
    messages,
    sendMessage,
    cancel,
    researchDetected,
    dismissResearchDetected,
    isInterrupting,
    taskProgress,
  } = useAgent();
  const buildComposerContext = useComposerStore((state) => state.buildContext);
  const hydrateComposer = useComposerStore((state) => state.hydrateFromSession);
  // 待答问题进入 DecisionSlot；composer 始终保留，普通消息不会被当成答案。
  const pendingUserQuestions = useSessionStore((state) =>
    currentSessionId
      ? (state.pendingUserQuestionsBySessionId?.get(currentSessionId) ?? EMPTY_PENDING_USER_QUESTIONS)
      : EMPTY_PENDING_USER_QUESTIONS,
  );
  const pendingUserQuestion = pendingUserQuestions[0] ?? null;
  const pendingPlanApproval = findPendingPlanApproval(messages, currentSessionId);
  const hasPlanApprovalEvidence = hasPlanApproval(messages);
  const currentSessionWorkingDirectory = currentSession
    ? currentSession.workingDirectory ?? null
    : appWorkingDirectory ?? null;

  useEffect(() => {
    ensureNeoWorkCardLiveUpdates();
  }, []);

  useEffect(() => {
    hydrateComposer(currentSessionId, appWorkingDirectory);
  }, [appWorkingDirectory, currentSessionId, hydrateComposer]);

  useEffect(() => {
    if (!currentSessionId) return;
    void loadNeoWorkCardsForConversation(currentSessionId).catch((error) => {
      console.warn('Failed to load Neo work cards:', error);
    });
  }, [currentSessionId, loadNeoWorkCardsForConversation]);

  const hasNeoWorkCardAwaitingRuntimeTerminal = neoWorkCards.some((detail) =>
    isNeoWorkCardAwaitingRuntimeTerminal(detail.workCard.status)
  );

  useEffect(() => {
    if (!currentSessionId || !hasNeoWorkCardAwaitingRuntimeTerminal) return;
    const interval = window.setInterval(() => {
      void loadNeoWorkCardsForConversation(currentSessionId).catch((error) => {
        console.warn('Failed to refresh Neo work cards:', error);
      });
    }, NEO_WORK_CARD_LIVE_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [currentSessionId, hasNeoWorkCardAwaitingRuntimeTerminal, loadNeoWorkCardsForConversation]);

  const buildEnvelope = useCallback((
    content: string,
    attachments?: MessageAttachment[],
    clientMessageId?: string,
  ): ConversationEnvelope => ({
    content,
    ...(attachments?.length ? { attachments } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
    searchEnabled,
    thinkingEnabled,
    ...(effortLevelExplicit ? { effortLevel } : {}),
    context: buildComposerContext(),
  }), [buildComposerContext, effortLevel, effortLevelExplicit, searchEnabled, thinkingEnabled]);

  // Register message action store (edit / regenerate)
  const messageActionRegister = useMessageActionStore((s) => s.register);
  const messageActionUnregister = useMessageActionStore((s) => s.unregister);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // 稳定访问器：导入会话的发送包装按需现读消息（引用恒定，避免下游 effect 重订阅）。
  const getVisibleMessagesForSend = useCallback(() => messagesRef.current, []);
  const chatInputRef = useRef<ChatInputHandle>(null);
  useEffect(() => {
    messageActionRegister(
      (content: string, context?: Pick<ConversationEnvelopeContext, 'localityAnchor'> & {
        attachments?: MessageAttachment[];
        clientMessageId?: string;
      }) => {
        const retryId = context?.clientMessageId;
        const isOfflineRetry = retryId && (
          getOfflineAutoReplaySurface(retryId) === 'outbox' || messagesRef.current.some((message) =>
            message.metadata?.retryClientMessageId === retryId
            && isOfflineSendFailureCode(message.metadata?.sendFailureCode ?? ''),
          )
        );
        const retrySessionId = useSessionStore.getState().currentSessionId;
        const builtEnvelope = buildEnvelope(content, context?.attachments, retryId);
        const envelope = retryId ? addressToNextExpert(builtEnvelope, retrySessionId) : builtEnvelope;
        if (isOfflineRetry) envelope.sessionId = useSessionStore.getState().currentSessionId ?? undefined;
        // ADR-040：定点反馈的结构化锚点并进 composer context，host 侧补 revision 后
        // 落 user message metadata，供写前 guard 对账。不带锚点时 envelope 一字不变。
        void Promise.resolve(sendMessage(
          context?.localityAnchor
            ? { ...envelope, context: { ...envelope.context, localityAnchor: context.localityAnchor } }
            : envelope,
          isOfflineRetry ? { validateRetry: validateOfflineRetry } : undefined,
        )).then((delivery) => {
          if (isChatSendAccepted(delivery)) consumeDeliveredNextExpert(retrySessionId, envelope);
        }).finally(() => {
          if (context?.clientMessageId && getOfflineAutoReplaySurface(context.clientMessageId) === 'outbox') {
            finishOfflineAutoReplayAttempt(context.clientMessageId);
          }
        });
      },
      () => messagesRef.current,
      (draft) => {
        chatInputRef.current?.setDraft({
          content: draft.content,
          attachments: draft.attachments,
          clientMessageId: draft.clientMessageId,
        });
      },
    );
    return () => messageActionUnregister();
  }, [buildEnvelope, sendMessage, messageActionRegister, messageActionUnregister]);

  // Plan 状态
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  // Plan is now inline in TurnBasedTraceView (no modal state needed)

  // Rewind Panel 状态 (Esc+Esc)
  const [showRewindPanel, setShowRewindPanel] = useState(false);
  const [skippedQuestionSessionId, setSkippedQuestionSessionId] = useState<string | null>(null);
  const lastEscRef = useRef<number>(0);

  // Search 状态
  const { showSearch, setShowSearch, searchMatches, setSearchMatches, activeMatchIndex, setActiveMatchIndex, searchSeedQuery, setSearchSeedQuery, searchSeedMatch, setSearchSeedMatch, handleSearchMatchesChange, handleActiveMatchChange } = useChatSearchState(currentSessionId);
  const pendingSearchJump = useSessionUIStore((state) => state.pendingSearchJump);
  const [searchJumpTick, setSearchJumpTick] = useState(0);
  const setPendingSearchJump = useSessionUIStore((state) => state.setPendingSearchJump);
  const [pendingPromptRewind, setPendingPromptRewind] = useState<{
    messageId: string;
    content: string;
  } | null>(null);
  const [isPromptRewinding, setIsPromptRewinding] = useState(false);
  const [rewindRefreshToken, setRewindRefreshToken] = useState(0);
  const [pendingAssistantFeedback, setPendingAssistantFeedback] = useState<AssistantFeedbackState | null>(null);

  // Esc+Esc 检测 + Cmd+F 搜索
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl+F: 打开搜索
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        setShowSearch(true);
        return;
      }
      if (e.key === 'Escape') {
        if (showSearch) {
          setShowSearch(false);
          return;
        }
        if (isRewindDoublePress(lastEscRef)) setShowRewindPanel(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showSearch]);

  // 获取 Plan 数据
  useEffect(() => {
    const fetchPlan = async () => {
      if (!currentSessionId) {
        setPlan(null);
        setTaskPlan(null);
        return;
      }

      setPlan(null);
      setTaskPlan(null);

      try {
        const response = await window.domainAPI?.invoke<TaskPlan | null>(
          IPC_DOMAINS.PLANNING,
          'getPlan',
          { sessionId: currentSessionId },
        );
        if (!response?.success) {
          throw new Error(response?.error?.message || 'Failed to fetch plan');
        }
        const nextPlan = response.data || null;
        setPlan(nextPlan);
        setTaskPlan(nextPlan);
      } catch (error) {
        console.error('Failed to fetch plan:', error);
        setPlan(null);
        setTaskPlan(null);
      }
    };

    fetchPlan();

    // 监听 Plan 更新事件
    const unsubscribe = ipcService.on(IPC_CHANNELS.PLANNING_EVENT, () => {
      fetchPlan();
    });

    return () => {
      unsubscribe?.();
    };
  }, [currentSessionId, setTaskPlan]);

  // Wave 5: 使用 taskStore 判断当前会话是否在处理中（支持多任务并行）
  const effectiveIsProcessing = useSessionTurnActive(currentSessionId);
  // 当前 session 没有 taskStore 记录 = 这个 session 没在跑（新建/未发消息），不能继承全局 isProcessing
  // 否则别的 session 在 in-flight 时切到新 session，新 session 的 ChatInput 会错误显示运行中引导态
  // 历史选择：原 fallback 用全局 isProcessing 是为了向后兼容 Wave 5 之前的单任务模型，
  // 但多任务并行后这个 fallback 反而成了 state 跨 session 泄漏的源头

  // D1 停止全部：spawn_agent 超前台预算会把成员转后台，主 loop 本轮正常收尾 →
  // 主会话回落 idle → 发送键变回发送形态，「停止全部」的入口就此消失，
  // agentAppService.cancel 里现成的级联（planApproval/launchApproval/spawnGuard.cancelSession/
  // parallelCoordinators）根本没人触发。所以按钮形态要额外看「本会话还有活着的成员」。
  // 只喂按钮形态，不并进 effectiveIsProcessing —— 后者还管 steer 路由、seed 消费、
  // 回溯横幅禁用，并进去会把「主 loop 空闲时发新消息」误路由成运行中补充。
  const hasStoppableSwarmWork = useSwarmStore((state) =>
    selectHasStoppableSwarmWork(state, currentSessionId));
  const hasStoppableCommandCenterWork = useBackgroundTaskStore((state) => (
    Boolean(currentSessionId) && state.tasks.some((task) => (
      task.sessionId === currentSessionId
      && task.source === 'session_command_center'
      && !isTerminalTaskStatus(task.status)
    ))
  ));
  // 点过 Stop 且后台任务还没全部收线：按钮显示「正在停止」但保持可点（前台 idle 时 TaskManager 不会进 cancelling）。
  const [stopRequestedSessionId, setStopRequestedSessionId] = useState<string | null>(null);
  const isStopping = useTaskStore((state) => (
    currentSessionId ? state.sessionStates[currentSessionId]?.status === 'cancelling' : false
  )) || (Boolean(currentSessionId) && stopRequestedSessionId === currentSessionId && hasStoppableCommandCenterWork);
  useEffect(() => {
    if (stopRequestedSessionId && !hasStoppableCommandCenterWork) setStopRequestedSessionId(null);
  }, [stopRequestedSessionId, hasStoppableCommandCenterWork]);
  const handleStop = useCallback(() => {
    setStopRequestedSessionId(currentSessionId ?? null);
    return cancel();
  }, [cancel, currentSessionId]);
  const hasStoppableBackgroundWork = hasStoppableSwarmWork || hasStoppableCommandCenterWork;

  // Bridge 拦截状态 (Phase 4)
  const [bridgePrompt, setBridgePrompt] = useState<{ toolName: string } | null>(null);
  const [bridgeUpdatePrompt, setBridgeUpdatePrompt] = useState<{ currentVersion: string; requiredVersion: string } | null>(null);
  const [showDirPicker, setShowDirPicker] = useState(false);
  const { status: bridgeStatus, version: bridgeVersion, workingDirectory } = useLocalBridgeStore();
  const { setShowSettings } = useAppStore();

  // Bridge 最低版本要求
  const MIN_BRIDGE_VERSION = '0.1.0';

  // 前往设置页 MCP tab
  const handleGoToSettings = useCallback(() => {
    setBridgePrompt(null);
    setBridgeUpdatePrompt(null);
    setShowSettings(true);
    // 延迟派发导航事件，等 Modal 挂载
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('settings-navigate', { detail: { tab: 'mcp' } }));
    }, 100);
  }, [setShowSettings]);

  // 监听 bridge-tool-call 事件（Web 模式下拦截本地工具调用）
  useEffect(() => {
    if (!isWebMode()) return;

    const handler = (e: Event) => {
      const tool = (e as CustomEvent<{ tool?: unknown } | undefined>).detail?.tool;
      const toolName = typeof tool === 'string' && tool ? tool : t.chat.unknownTool;

      // 1. Bridge 未连接
      if (bridgeStatus !== 'connected') {
        setBridgePrompt({ toolName });
        return;
      }

      // 2. 版本过低
      if (bridgeVersion && compareVersions(bridgeVersion, MIN_BRIDGE_VERSION) < 0) {
        setBridgeUpdatePrompt({
          currentVersion: bridgeVersion,
          requiredVersion: MIN_BRIDGE_VERSION,
        });
        return;
      }

      // 3. 未选择工作目录
      if (!workingDirectory) {
        setShowDirPicker(true);
        return;
      }

      // 4. 一切就绪 - 正常执行（后续 Phase 会实现实际调用）
    };

    window.addEventListener('bridge-tool-call', handler);
    return () => window.removeEventListener('bridge-tool-call', handler);
  }, [bridgeStatus, bridgeVersion, workingDirectory, t]);

  const { isAuthenticated, requireAuthAsync } = useRequireAuth();

  // 目录选择并入新任务流程（批C2）：沿用原 SidebarWorkspaceRow 的同一条数据通道——
  // composer + appStore 同写，并持久化到当前会话，让工作区分组归位、agent 拿到正确 cwd。
  const applyWorkingDirectory = React.useCallback(async (selectedPath: string) => {
    setComposerWorkingDirectory(selectedPath);
    setAppWorkingDirectory(selectedPath);
    const sessionId = useSessionStore.getState().currentSessionId;
    if (sessionId) {
      try {
        await window.domainAPI?.invoke(IPC_DOMAINS.SESSION, 'update', {
          sessionId,
          updates: { workingDirectory: selectedPath },
        });
      } catch (err) {
        console.error('Failed to persist session workingDirectory:', err);
      }
    }
  }, [setAppWorkingDirectory, setComposerWorkingDirectory]);

  // Turn-based trace projection
  const baseProjection = useTurnProjection(messages, currentSessionId, effectiveIsProcessing, launchRequests, neoWorkCards);
  const clarityProjection = useTurnExecutionClarity(baseProjection);
  // 通话 partial：只叠加在「正在通话的那条会话」上，且不写任何 store（§7.5）
  const voiceRuntime = useVoiceLiveRuntime();
  const voiceCallPhase = voiceRuntime.phase;
  const voiceCallSessionId = voiceRuntime.sessionId;
  const voicePartialUser = voiceRuntime.partialUser;
  const voicePartialAssistant = voiceRuntime.partialAssistant;
  const voiceStartedAt = voiceRuntime.startedAt;
  // 必须 memo：这个元素是 TurnBasedTraceView 的 itemContent 依赖，每渲染新建一个
  // 就等于每次 ChatView 重渲染都往 react-virtuoso 的 store 里发布一份新 itemContent。
  // virtuoso 每渲染在 layout effect 里全量发布 props，发布即通知订阅者
  // （useSyncExternalStore → forceStoreRerender），于是"ChatView 渲染"被放大成
  // 同步嵌套更新；只要上游有一条高频重渲染源，就会打满 React 的 50 层嵌套上限。
  // 定时任务运行记录的首气泡上方另挂一行「定时任务自动运行」小标
  // （N-UI-CRON-RUN-RECORD-CLEAR），与分叉提示共用同一 memo 槽位。
  const forkSourceHint = React.useMemo(
    () => (
      <>
        <OfflineHistoryNotice />
        <CronRunSessionIntro sessionId={currentSessionId} />
        <ForkSourceHint sessionId={currentSessionId} />
      </>
    ),
    [currentSessionId],
  );
  const isCronRunSession = useSessionStore((state) => {
    if (!currentSessionId) return false;
    const kind = state.sessions?.find((session) => session.id === currentSessionId)?.origin?.kind;
    return kind === 'cron' || kind === 'heartbeat';
  });
  // 同一 memo 纪律：状态行也是 itemContent 依赖（首条用户消息下方），
  // 数据轮询/计时都收在组件内部，这里的引用只随会话切换变化。非定时运行会话传 undefined，
  // 让 TurnCard 知道只有定时运行首轮才由外部状态行接管过程与用时。
  const cronRunStatusBar = React.useMemo(
    () => (currentSessionId && isCronRunSession) ? <CronRunSessionStatusBar sessionId={currentSessionId} /> : undefined,
    [currentSessionId, isCronRunSession],
  );
  const projection = React.useMemo(
    () => applyVoicePartialsToProjection(
      projectContinuedChat(clarityProjection, messages, streamingMessageEntries),
      {
        live: voiceCallPhase === 'live' && voiceCallSessionId === currentSessionId,
        user: voicePartialUser,
        assistant: voicePartialAssistant,
        startedAt: voiceStartedAt,
      },
    ),
    [
      clarityProjection, messages, streamingMessageEntries, currentSessionId,
      voiceCallPhase, voiceCallSessionId, voicePartialUser, voicePartialAssistant, voiceStartedAt,
    ],
  );
  const { wheel, shellRef } = usePreMountEntryWheel(viewingMemberId ? null : currentSessionId, isHydratingSession, projection.turns.length);
  // EmptySessionArea 真正展示 NewSessionWelcome 的同一条件。专家空态已经把 pending
  // wake proposals 画成起手卡，此时顶部 banner 必须让位，避免同一提议出现两次。
  const isEmptySessionWelcomeVisible = projection.turns.length === 0
    && !isHydratingSession
    && Boolean(currentSessionId)
    && !isSessionLoading
    && !firstWakeCardRoleId;

  useEffect(() => {
    recordStreamingPerformanceCounter('stream.projection.base_commit');
  }, [baseProjection]);

  useEffect(() => {
    if (Object.keys(streamingMessageEntries).length === 0) return;
    recordStreamingPerformanceCounter('stream.projection.overlay_commit');
  }, [projection, streamingMessageEntries]);

  useEffect(() => {
    if (pendingSearchJump?.sessionId !== currentSessionId) return;

    const match = findSearchMatchForPendingJump(projection, pendingSearchJump);
    if (match) {
      setSearchSeedQuery(pendingSearchJump.query);
      setSearchSeedMatch(match);
      setShowSearch(true);
      setSearchMatches([match]);
      setActiveMatchIndex(0);
      setPendingSearchJump(null);
      return;
    }

    if (!projection.turns.length) {
      if (!isHydratingSession && !isSessionLoading && !pendingSearchJump.query.trim()) setPendingSearchJump(null);
      return;
    }
    const remaining = 3000 - (Date.now() - pendingSearchJump.createdAt);
    if (remaining > 0) {
      const timer = setTimeout(() => setSearchJumpTick((tick) => tick + 1), remaining);
      return () => clearTimeout(timer);
    }
    setPendingSearchJump(null);
    if (!pendingSearchJump.query.trim()) return;
    setSearchSeedQuery(pendingSearchJump.query);
    setShowSearch(true);
  }, [currentSessionId, isHydratingSession, isSessionLoading, pendingSearchJump, projection, setPendingSearchJump, searchJumpTick]);

  // Global drop zone state（N-MAXLINES-MINEFIELD-2-FU1-S10 抽到 features/chat/useChatGlobalDragState，
  // 回调体与依赖数组逐字保留；drop 处理仍走 useChatGlobalFileDrop）
  const { processFile, processFolderEntry } = useFileUpload();
  const {
    globalDropZoneRef,
    isGlobalDragOver,
    clearGlobalDragState,
    handleGlobalDragEnter,
    handleGlobalDragOver,
    handleGlobalDragLeave,
  } = useChatGlobalDragState();

  const handleGlobalDrop = useChatGlobalFileDrop({
    processFile, processFolderEntry, sessionId: currentSessionId,
    successPrefix: t.slashSelect.skillZipInstalledPrefix, failPrefix: t.slashSelect.skillZipInstallFailedPrefix,
    confirmPrompt: t.slashSelect.skillZipInstallConfirm,
    onDropStart: clearGlobalDragState,
    onAttachments: (attachments) => chatInputRef.current?.addAttachments(attachments),
  });
  const checkModelForSend = useCallback((sessionId: string | null, envelope?: ConversationEnvelope) => ensureModelConfiguredForSend(t, language, sessionId, envelope), [t, language]);
  useOfflineOutboxReplay({ currentSessionId, effectiveIsProcessing });
  const handleSendEnvelope = useCallback(async (envelope: ConversationEnvelope): Promise<boolean> => {
    const clientMessageId = envelope.clientMessageId ?? generateMessageId();
    const feedbackSessionId = envelope.sessionId ?? currentSessionId;
    const outboundEnvelope = { ...envelope, clientMessageId };
    const isBlankOrNewSession = !feedbackSessionId || messagesRef.current.length === 0;
    const sent = await sendWithImmediateAssistantFeedback({
      showFeedback: () => {
        if (!feedbackSessionId) return;
        setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
          type: 'send_started',
          startedAt: Date.now(),
          clientMessageId,
          sessionId: feedbackSessionId,
        }));
      },
      clearFeedback: () => setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
        type: 'send_failed',
        clientMessageId,
        sessionId: feedbackSessionId ?? undefined,
      })),
      send: async () => {
        const dispatchToAgent = async (preflightError?: Error) => {
          if (preflightError && useSessionStore.getState().currentSessionId !== feedbackSessionId) return false;
          const delivery = preflightError
            ? await sendMessage({ ...outboundEnvelope, sessionId: feedbackSessionId ?? undefined }, { preflightError })
            : await sendMessage(outboundEnvelope);
          if (isChatSendAccepted(delivery)) consumeDeliveredNextExpert(feedbackSessionId, envelope);
          if (delivery?.outcome === 'queued' && feedbackSessionId) {
            setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
              type: 'enqueue_succeeded',
              clientMessageId: delivery.queuedInputId,
              sessionId: feedbackSessionId,
            }));
          }
          if (!isChatSendAccepted(delivery)) {
            // 投递被拒：显式收掉「正在发送」的反馈（本单症状①要的就是这个）。
            setPendingAssistantFeedback((current) => transitionAssistantFeedback(current, {
              type: 'send_failed',
              clientMessageId,
              sessionId: feedbackSessionId ?? undefined,
            }));
            if (envelope.context?.mcpAppSource || getOfflineAutoReplaySurface(clientMessageId) === 'composer') {
              return false;
            }
          }
          return true;
        };
        const sendConfiguredMessage = async () => {
          const modelState = await checkModelForSend(feedbackSessionId, isBlankOrNewSession ? undefined : envelope);
          if (modelState === 'unconfigured') return false;
          if (modelState === 'offline') {
            if (isBlankOrNewSession) {
              markLastSendOfflineFailure(clientMessageId);
              return false;
            }
            return dispatchToAgent(offlinePreflightError());
          }
          return dispatchToAgent();
        };
        if (!isAuthenticated) {
          const localModelState = await readSessionRuntimeModelState(feedbackSessionId, { allowCloudManaged: false });
          if (localModelState === 'offline') {
            // 离线不误判为「未登录 / 未配模型」：新会话走 Surface A 回滚挂起，已有会话进 sendMessage 走 Surface B。
            if (isBlankOrNewSession) {
              markLastSendOfflineFailure(clientMessageId);
              return false;
            }
            return dispatchToAgent(offlinePreflightError());
          }
          if (localModelState === 'ready') return (await sendConfiguredMessage()) === true;
          if (useAuthStore.getState().signInSkipped && await checkModelForSend(feedbackSessionId) === 'unconfigured') return false;
          return (await requireAuthAsync(sendConfiguredMessage)) === true;
        }
        return (await requireAuthAsync(sendConfiguredMessage)) === true;
      },
    });
    // 跳过提问后的 placeholder 出口（R5 帧 8）：下一条普通消息真的发出去了才恢复常规文案。
    if (sent && currentSessionId !== null && currentSessionId === skippedQuestionSessionId) {
      setSkippedQuestionSessionId(null);
    }
    return sent;
  }, [
    currentSessionId,
    checkModelForSend, isAuthenticated,
    requireAuthAsync,
    sendMessage,
    skippedQuestionSessionId,
  ]);

  // 导入的外部历史会话：发送即 fork 出 Neo 原生子会话再投递（原记录只读）。
  const handleSendEnvelopeWithImportResume = useImportedSessionResumeSend(
    handleSendEnvelope,
    getVisibleMessagesForSend,
  );
  // 定时任务运行记录会话：发送同样 fork 出子会话带走任务+结果再投递（原记录只读）。
  const handleSendEnvelopeWithCronFollowUp = useCronRunFollowUpSend(
    handleSendEnvelopeWithImportResume,
    getVisibleMessagesForSend,
  );
  const sendWithWorkCardContinuation = useNeoWorkCardContinuationSend(handleSendEnvelopeWithCronFollowUp);

  useAssistantFeedbackEvents(setPendingAssistantFeedback);

  useEffect(() => {
    setPendingAssistantFeedback(null);
  }, [currentSessionId]);

  const handleSteerEnvelope = useCallback(async (envelope: ConversationEnvelope) => {
    const outcome = await submitSteerEnvelope(
      envelope,
      currentSessionId,
      streamSnapshot?.turnId,
    );
    return outcome;
  }, [currentSessionId, streamSnapshot?.turnId]);

  const handleSendMessage = useCallback(async (content: string, attachments?: MessageAttachment[]) => {
    return handleSendEnvelopeWithCronFollowUp(addressToNextExpert(buildEnvelope(content, attachments), currentSessionId));
  }, [buildEnvelope, currentSessionId, handleSendEnvelopeWithCronFollowUp]);

  const durableContinue = useGuardedDurableContinue(durableResume?.interruptCause, useDurableResumeContinuation(currentSessionId, durableResume?.runId));
  const showDurableContinue = useDurableContinueVisible(durableResume, effectiveIsProcessing);
  const durableAbandon = useAbandonParkedRun(currentSessionId, durableResume?.runId);
  const parkedNoticeYields = useParkedNoticeYields(durableResume);

  const interruptionDecision = deriveStreamInterruptionDecision(
    streamSnapshot,
    deriveRetryTurnMessage(streamSnapshot, messages),
    effectiveIsProcessing,
    messages, streamingMessageEntries,
  );
  const [interruptionPointInViewport, setInterruptionPointInViewport] = useState(true);
  useEffect(() => {
    // Virtuoso 首次回报可见范围前 fail closed：有中断快照时先当作中断点仍在视口，
    // 避免追赶条抢在列表测量前闪现。
    setInterruptionPointInViewport(Boolean(streamSnapshot));
  }, [currentSessionId, streamSnapshot?.turnId]);
  const streamInterruptionDecision = suppressLegacyInterruptionDecision(interruptionDecision ? { ...interruptionDecision, onContinue: async (message: Message) => handleSendMessage(message.content, message.attachments) } : null, durableResume?.mode);

  // 对话式建角色：入口（能力中心 · 专家 / AgentSwitcher）起新会话后写入种子消息，
  // 这里在新会话就绪后自动发出可见的种子消息，触发 create-role skill。
  const pendingRoleChatSeed = useAppStore((state) => state.pendingRoleChatSeed);
  useEffect(() => {
    if (!pendingRoleChatSeed || !currentSessionId || effectiveIsProcessing) return;
    const seed = pendingRoleChatSeed;
    useAppStore.getState().setPendingRoleChatSeed(null);
    void handleSendMessage(seed);
  }, [pendingRoleChatSeed, currentSessionId, effectiveIsProcessing, handleSendMessage]);

  const pendingProjectGoalChatSeed = useAppStore((state) => state.pendingProjectGoalChatSeed);
  useEffect(() => {
    if (!pendingProjectGoalChatSeed || !currentSessionId || effectiveIsProcessing) return;
    if (pendingProjectGoalChatSeed.sessionId !== currentSessionId) return;

    const seed = pendingProjectGoalChatSeed;
    useAppStore.getState().setPendingProjectGoalChatSeed(null);
    const start = buildProjectGoalChatStart(seed, buildEnvelope(seed.content));
    useAppStore.getState().startGoalRun(currentSessionId, start.runInit);
    useSessionStore.getState().setTodos(buildGoalSeedTodos(start.goalText, language));
    useSessionStore.getState().addMessage(buildGoalNoticeMessage({ kind: 'start', goal: start.goalText }, start.clientMessageId));
    void handleSendEnvelopeWithCronFollowUp(start.envelope).then((sent) => {
      if (!sent) {
        useAppStore.getState().clearGoalRun(currentSessionId);
      }
    }).catch(() => {
      useAppStore.getState().clearGoalRun(currentSessionId);
    });
  }, [pendingProjectGoalChatSeed, language, currentSessionId, effectiveIsProcessing, buildEnvelope, handleSendEnvelopeWithCronFollowUp]);

  // 项目协作空间底部输入框：composer 已建好新会话、乐观上屏首条用户消息（落地即在
  // 时间线上）并落 seed（完整 envelope，clientMessageId 与乐观消息同 id）。
  // 消费端抽到 useProjectChatSeed（可单测）：目标会话就绪后把 envelope 真正发给 agent
  // （sendMessage 按 id 去重不双份）；发送失败回滚乐观消息。
  useProjectChatSeedConsumption({ currentSessionId, effectiveIsProcessing, handleSendEnvelope: handleSendEnvelopeWithCronFollowUp });

  const handleRequestPromptRewind = useCallback((messageId: string, content: string) => {
    if (!currentSessionId) return;
    if (effectiveIsProcessing) {
      toast.warning(t.chat.rewindWhileRunning);
      return;
    }
    setPendingPromptRewind({ messageId, content });
  }, [currentSessionId, effectiveIsProcessing, t]);

  const handleConfirmConversationOnlyRewind = useCallback(async () => {
    if (!currentSessionId || !pendingPromptRewind || isPromptRewinding) return;
    setIsPromptRewinding(true);
    try {
      const result = await ipcService.invokeDomain<RewindConversationResult>(
        IPC_DOMAINS.SESSION,
        'rewindConversation',
        {
          sessionId: currentSessionId,
          anchorUserMessageId: pendingPromptRewind.messageId,
          idempotencyKey: `rewind:${currentSessionId}:${pendingPromptRewind.messageId}:${crypto.randomUUID()}`,
        },
      );
      setMessages(result.activeMessages);
      chatInputRef.current?.setDraft(result.draft);
      setPendingPromptRewind(null);
      setRewindRefreshToken((token) => token + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setIsPromptRewinding(false);
    }
  }, [currentSessionId, isPromptRewinding, pendingPromptRewind, setMessages, t]);

  const handleConfirmPromptRewind = useCallback(async () => {
    if (!currentSessionId || !pendingPromptRewind || isPromptRewinding) return;
    setIsPromptRewinding(true);
    try {
      const result = await ipcService.invokeDomain<TurnCheckoutResult>(
        IPC_DOMAINS.SESSION,
        'turnCheckout',
        {
          sessionId: currentSessionId,
          userMessageId: pendingPromptRewind.messageId,
          idempotencyKey: `turn-checkout:${currentSessionId}:${pendingPromptRewind.messageId}:${crypto.randomUUID()}`,
        },
      );
      setMessages(result.activeMessages);
      setPendingPromptRewind(null);
      setRewindRefreshToken((token) => token + 1);
      const summary = result.state === 'success' ? t.chat.turnCheckoutSuccess : t.chat.turnCheckoutPartial;
      const message = `${summary} ${t.chat.turnCheckoutExternalEffects}`;
      if (result.state === 'success') toast.success(message);
      else toast.warning(message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setIsPromptRewinding(false);
    }
  }, [currentSessionId, isPromptRewinding, pendingPromptRewind, setMessages, t]);

  return (
    <div
        ref={globalDropZoneRef}
        data-current-session-id={currentSessionId ?? undefined}
        data-composer-popover-boundary
        className="flex-1 min-h-0 flex overflow-hidden relative"
        onDragEnter={handleGlobalDragEnter}
        onDragOver={handleGlobalDragOver}
        onDragLeave={handleGlobalDragLeave}
        onDrop={handleGlobalDrop}
      >
      {/* Global drag overlay — captures events directly to avoid iframe drag counter desync */}
      {isGlobalDragOver && (
        <div
          className="absolute inset-0 flex items-center justify-center bg-zinc-900/80 backdrop-blur-sm z-50 border-2 border-dashed border-accent-accessible rounded-xl"
          onDragOver={handleGlobalDragOver}
          onDragLeave={handleGlobalDragLeave}
          onDrop={handleGlobalDrop}
        >
          <div className="flex flex-col items-center gap-3 text-accent-accessible pointer-events-none">
            <Image className="w-12 h-12" />
            <span className="text-lg font-medium">{t.chat.dropFilesHere}</span>
          </div>
        </div>
      )}
      {/* Main Chat
          pr 让出一条滚动条宽的窄带（现象 9 右轨对齐，Sidebar 2026-07-27 同款先例）：
          消息列表滚动、底栏/横幅不滚动——全局 6px 占位式滚动条一出现，
          滚动区内容盒就比兄弟块窄 6px，摘要卡 ∨ / 错误条 ✕ / 发送 ↑ 于是不同轴。
          主栏统一缩到内轨，trace 滚动容器再用负 margin 把窄带要回（见下）。 */}
      <div className="flex-1 min-h-0 flex flex-col min-w-0 pr-[var(--scrollbar-size)]">
        {/* Task Status Bar - 显示多任务状态 */}
        <div className="shrink-0 chat-col-pad pt-2">
          <TaskStatusBar className="mx-auto w-full max-w-3xl" />
        </div>
        {/* Todo Progress Panel 已移至右侧 TaskInfo 面板 */}

        {/* In-session search bar (Cmd+F) */}
        <ChatSearchBar
          key={currentSessionId}
          visible={showSearch}
          seedQuery={searchSeedQuery}
          seedMatch={searchSeedMatch}
          projection={projection}
          onClose={() => { setShowSearch(false); setSearchSeedQuery(''); setSearchSeedMatch(undefined); }}
          onMatchesChange={handleSearchMatchesChange}
          onActiveMatchChange={handleActiveMatchChange}
        />

        {channelSessionSource && (
          <div className="chat-col-pad mt-2">
            <div className="mx-auto flex w-full max-w-3xl items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400">
              <MessageSquare className="h-3.5 w-3.5 text-zinc-500" />
              <span className="truncate">{channelSessionSource}</span>
            </div>
          </div>
        )}

        {/* 回会话追赶提示（A6）：离开期间产出变了什么，一句话 */}
        <SessionRecapBanner
          sessionId={currentSessionId}
          interruptionPointInViewport={streamSnapshot ? interruptionPointInViewport : false}
        />

        <ContextProvenanceBar sessionId={currentSessionId} />

        <ActiveConversationRewindBanner
          sessionId={currentSessionId}
          refreshToken={rewindRefreshToken}
          disabled={effectiveIsProcessing}
          onRestored={(result) => {
            setMessages(result.activeMessages);
            if (
              result.state === 'success'
              && result.failed.length === 0
              && result.done.length === 0
              && result.restoredMessageCount === 0
            ) return;
            const restored = interpolatePlural(t.chat.rewindRestored, result.restoredMessageCount);
            const message = `${restored} ${t.chat.turnCheckoutExternalEffects}`;
            if (result.state === 'success') toast.success(message);
            else toast.warning(`${t.chat.turnCheckoutNoteRedoPartial} ${message}`);
          }}
        />

        <SurfaceExecutionChatPanel conversationId={currentSessionId} />
        {currentSessionId && <TurnBrowserActivity conversationId={currentSessionId} turns={viewingMemberId ? [] : projection.turns} />}
        {/* N-FIX-FIX-BROWSER-SECRETREF-HARDEN（FB-578）：secretRef 接管停靠的聊天「继续」卡。
            「继续」发送一条用户消息开启下一轮（下一段任务在 ensureBinding 认领停靠窗），
            不 resume 已完结的会话。 */}
        <BrowserTakeoverParkCard
          conversationId={currentSessionId}
          workspace={currentSessionWorkingDirectory}
          messageLanguage={detectMessageLanguage(messages.findLast((message) => message.role === 'user' && !message.isMeta)?.content ?? '')}
          onContinue={handleSendMessage}
        />

        <RoleFirstWakeThreadBanner suppressWakeProposals={isEmptySessionWelcomeVisible} />

        {currentSessionId && currentSession?.metadata?.expertThread && !viewingMemberId
          ? <ExpertHomeBar key={currentSessionId} sessionId={currentSessionId} /> : null}
        {/* Messages - Turn-based trace view（查看某位成员时整块换成他的对话）
            负 margin 把主栏让出的滚动条窄带要回：Virtuoso 滚动条摆进窄带，
            内容盒回到与 composer/横幅相同的内轨；配合 global.css 对该 scroller 的
            overflow-y:scroll 恒定占位，右轨与「列表是否溢出」无关（现象 9）。
            负 margin 只能加在这层——它自己有 overflow-hidden，加到子级会被裁掉。 */}
        <div className="relative flex-1 min-h-0 overflow-hidden mr-[calc(var(--scrollbar-size)*-1)]" ref={shellRef}>
          <PreMountEntryWheel.Provider value={wheel}>
          {viewingMemberId ? (
            <MemberConversationView sessionId={currentSessionId} />
          ) : projection.turns.length === 0 ? (
            // 三态分明（工单 2026-08-01）：加载中（hydration 未完）→ 骨架屏；
            // 真空会话（hydration 完成且零消息）→ #874 的「继续上次的会话」空态；
            // 冷启动未定会话 → 空白占位。加载中绝不能误渲染成空态/欢迎页。
            // 首次醒来卡在场时空态让位（2026-11-05 owner 返修）：不要再叠
            // 「继续上次的会话」标题和四张起手卡，卡消失后恢复原空态。
            <EmptySessionArea
              isHydratingSession={isHydratingSession}
              settled={!!currentSessionId && !isSessionLoading}
              welcome={isEmptySessionWelcomeVisible ? (
                <NewSessionWelcome
                  onSend={handleSendMessage}
                  // FB-580：composer 有字/附件/chip 时点示例卡改为填充草稿（不发送、
                  // 不丢已有内容，模板空行接在现有文本后）；空 composer 保持一键直发。
                  isComposerOccupied={() => Boolean(chatInputRef.current?.hasDraftOccupancy())}
                  onFillDraft={(prompt) => chatInputRef.current?.appendDraftPrompt(prompt)}
                  workingDirectory={currentSessionWorkingDirectory}
                  workbenchSnapshot={currentSession?.workbenchSnapshot}
                  session={currentSession}
                />
              ) : null}
            />
          ) : (
            // 会话级错误边界：消息区一旦渲染失败（如虚拟列表反馈环打满 React 嵌套
            // 更新上限），只塌陷这一块并允许重试，不再让 App 级边界罩死整个应用。
            // key 绑会话 —— 切走再切回自动复位，不用用户手动点重试。
            <McpAppConversationProvider sessionId={currentSessionId} buildEnvelope={buildEnvelope} send={handleSendEnvelopeWithCronFollowUp}>
              <TurnBasedTraceView
                projection={projection}
                hasOlderMessages={hasOlderMessages}
                isLoadingOlder={isLoadingOlder}
                onLoadOlder={loadOlderMessages}
                searchMatches={searchMatches}
                activeMatchIndex={activeMatchIndex}
                onRewindUserPrompt={handleRequestPromptRewind}
                beforeFirstUserMessage={forkSourceHint}
                afterFirstUserMessage={cronRunStatusBar}
                onInterruptionPointVisibilityChange={setInterruptionPointInViewport}
                suppressActiveBusySignal={pendingAssistantFeedback !== null}
                userSendAt={pendingAssistantFeedback?.startedAt ?? null}
              />
            </McpAppConversationProvider>
          )}
          </PreMountEntryWheel.Provider>
        </div>

        <div className="shrink-0">
          {/* 发送中占位行占自己的高度，排在消息区之下：叠在消息区上的绝对定位会压住
              最后一张卡片（「正在发送消息…」压在「查询日程未成功」那行上，
              N-FIX-TURN-DURATION-ZERO-AND-SENDING-OVERLAP）。 */}
          {pendingAssistantFeedback !== null && (
            <div className="w-full chat-col-pad" data-testid="assistant-send-placeholder">
              <div className="mx-auto max-w-3xl px-4">
                <AssistantFeedbackIndicator feedback={pendingAssistantFeedback} />
              </div>
            </div>
          )}
          {/* Semantic Research Indicator - 检测到需要深度研究时显示 */}
          {researchDetected && (
            <div className="w-full chat-col-pad">
              <div className="mx-auto max-w-3xl">
                <SemanticResearchIndicator
                  intent={researchDetected.intent}
                  confidence={researchDetected.confidence}
                  suggestedDepth={researchDetected.suggestedDepth}
                  reasoning={researchDetected.reasoning}
                  visible={true}
                  onDismiss={dismissResearchDetected}
                />
              </div>
            </div>
          )}

          {/* Bridge 拦截提示 (Phase 4) */}
          {bridgePrompt && (
            <LocalBridgePrompt
              toolName={bridgePrompt.toolName}
              onGoToSettings={handleGoToSettings}
              onDismiss={() => setBridgePrompt(null)}
            />
          )}
          {bridgeUpdatePrompt && (
            <BridgeUpdatePrompt
              currentVersion={bridgeUpdatePrompt.currentVersion}
              requiredVersion={bridgeUpdatePrompt.requiredVersion}
              onGoToSettings={handleGoToSettings}
              onDismiss={() => setBridgeUpdatePrompt(null)}
            />
          )}

          {/* 工作目录选择弹窗 (Phase 4) */}
          {/* onSelect 真正落盘（此前只关弹窗把选择丢掉了——批C2 顺带修正） */}
          <DirectoryPickerModal
            isOpen={showDirPicker}
            onSelect={(directory) => {
              setShowDirPicker(false);
              void applyWorkingDirectory(directory);
            }}
            onClose={() => setShowDirPicker(false)}
          />

          {/* Context inline strip - shows when > 50% */}
          <InlineStrip />

          {/* Pinned todo progress bar — visible above the input */}
          {!hasPlanApprovalEvidence && <PinnedTodoBar plan={plan} sessionId={currentSessionId} />}

          {/* 待决卡共用一个固定槽位；一次只展示一张，输入区始终保留。 */}
          <DecisionSlot
            streamInterruption={streamInterruptionDecision}
            userQuestion={pendingUserQuestion}
            userQuestionCount={pendingUserQuestions.length}
            planApproval={pendingPlanApproval}
            onUserQuestionSkipped={() => setSkippedQuestionSessionId(currentSessionId)}
          />

          {isDurableAutoResuming && <DurableResumeNotice text={t.chat.durableResumeNotice} />}
          {isDurableResumeQueued && <DurableResumeNotice text={t.chat.durableResumeQueuedNotice} />}
          {shouldShowParkedNotice(durableResume, effectiveIsProcessing, parkedNoticeYields) && <DurableParkedNotice interruptCause={durableResume?.interruptCause} envBlocked={durableResume?.envBlocked} canContinue={durableResume?.canContinue} onRetry={durableContinue.onContinue} />}
          <ConnectorRequiredCards />
          {durableResume?.quotaWait && <QuotaWaitNotice dueAt={durableResume.quotaWait.dueAt} duePassed={durableResume.quotaWait.duePassed} onCancel={() => { cancel(); }} onRetryNow={() => { durableContinue.onContinue(); }} />}

          {/* 讨论流浮层已收进右侧「本会话的代理」面板的「事件」折叠区（N-L6-AGENTVIEW S2），
              输入框上方不再另起浮层 */}

          {/* dynamic-workflow 启动审批卡（仅有 pending 审批时显示，跑前确认） */}
          <WorkflowLaunchCard />

          {/* dynamic-workflow 进度树（≈ /workflows，仅 workflow run 中/失败时显示） */}
          <WorkflowInlineMonitor />

          {/* /goal 运行进度条（独立一行，仅 goal 运行中显示） */}
          <GoalStatusBar />
          <FailedTaskNotice progress={taskProgress} />
          <DoomLoopHandbackBar sessionId={currentSessionId} />
          <TakeoverStopNotice sessionId={currentSessionId} />
          {durableContinue.confirmDialog}
          {durableAbandon.confirmDialog}

          {/* 后台任务面板（2026-10-11 rework）：composer 正上方的列内文档流块。
              原全局 fixed bottom-4 浮层会盖住发送键/模型切换/上下文表（无槽验收实测），
              迁入聊天列后参与布局，几何上不可能再压 composer。 */}
          <BackgroundSessionPanel />

          <ChatInput ref={chatInputRef} onSend={sendWithWorkCardContinuation} onSteer={handleSteerEnvelope}
            disabled={effectiveIsProcessing || isCreatingSession} isProcessing={effectiveIsProcessing}
            hasStoppableBackgroundWork={hasStoppableBackgroundWork} isInterrupting={isInterrupting} isStopping={isStopping}
            onStop={handleStop} hasContinuation={showDurableContinue}
            onContinue={durableContinue.onContinue} onAbandonContinuation={durableAbandon.onAbandon} canAbandonParked={durableResume?.envBlocked?.class !== 'offline' && isParkedForUser(durableResume, effectiveIsProcessing)} hasPlan={false} placeholder={currentSessionId !== null && currentSessionId === skippedQuestionSessionId ? t.userQuestion.skippedPlaceholder : undefined} />
        </div>
      </div>

      {/* Plan is now inline in TurnBasedTraceView */}

      {/* Rewind Panel (Esc+Esc) */}
      <RewindPanel
        isOpen={showRewindPanel}
        onClose={() => setShowRewindPanel(false)}
        onCheckedOut={(result) => {
          setMessages(result.activeMessages);
          setRewindRefreshToken((token) => token + 1);
          if (result.state === 'partial') toast.warning(t.taskStatusPanels.rewind.checkoutPartial);
        }}
      />
      <ConfirmDialog
        isOpen={Boolean(pendingPromptRewind)}
        title={t.chat.rewindConfirmTitle}
        message={
          <div className="space-y-3 text-sm text-zinc-400 leading-relaxed">
            <p>{t.chat.rewindConfirmLine1}</p>
            <p>{t.chat.rewindConfirmLine2}</p>
            <button
              type="button"
              onClick={() => void handleConfirmConversationOnlyRewind()}
              disabled={isPromptRewinding}
              className="text-xs text-zinc-500 underline-offset-2 hover:text-zinc-300 hover:underline disabled:opacity-50"
            >
              {t.chat.rewindConversationOnlyAction}
            </button>
          </div>
        }
        variant="warning"
        confirmText={isPromptRewinding ? t.chat.rewindInProgress : t.chat.rewindConfirmAction}
        cancelText={t.common.cancel}
        confirmDisabled={isPromptRewinding}
        onConfirm={handleConfirmPromptRewind}
        onCancel={() => {
          if (!isPromptRewinding) setPendingPromptRewind(null);
        }}
      />
    </div>
  );
};

/** Retry the user message in the snapshot's turn, skipping the interruption rows. */
export function deriveRetryTurnMessage(
  streamSnapshot: StreamRecoverySnapshot | null,
  messages: Message[],
): Message | null {
  if (!streamSnapshot || messages.length === 0) return null;
  for (let index = getStreamRecoveryTurnEnd(messages, streamSnapshot) - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isStreamRecoveryMessage(message, streamSnapshot.turnId)) continue;
    if (isPersistedStreamInterruptionMessage(message)) continue;
    return message.role === 'user' ? message : null;
  }
  return null;
}
