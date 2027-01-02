import { CronSourceNotice } from '../cron/CronSourceNotice';
import { Badge } from '../../primitives/Badge';
import { presentReplyBody } from '@shared/replyBodyPresentation';
import { HumanizedText } from '../../HumanizedText';
// ============================================================================
// TraceNodeRenderer - Render individual trace nodes by type
// Reuses existing MessageContent, ToolCallDisplay components; UserNode below
// is its own implementation (not MessageBubble/UserMessage.tsx, which was
// dead code removed in ADR-043 T2 遗留刀2).
// ============================================================================

import { resolveRoleLabel, useRoleLabels } from '../../../stores/roleLabelsStore';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import type { TraceNode } from '@shared/contract/trace';
import { useApprovalPresentation } from '../../../hooks/useToolCallTerminalResolver';
import { traceTerminalToolCall } from '../../../utils/toolCallTerminalState';
import type { FileChange } from '../../../utils/turnDiffSummary';
import { stripAppshotBlocks } from '@shared/contract/appshot';
import { stripLegacyTeamRecipeSeed } from '@shared/utils/legacyTeamRecipeDisplay';
import { extractUserRequest, stripSystemReminderBlocks } from '@shared/utils/turnScaffold';
import { normalizeSpokenFileName } from '@shared/utils/normalizeSpokenFileName';
import { isImageAttachmentMissingData } from '@shared/utils/messageAttachments';
import { isTelemetryRecoveredMessage, stripTelemetryRecoveryNotice } from '@shared/telemetryRecovery';
import { MessageContent } from './MessageBubble/MessageContent';
import { restoreNeoTagTokenForDisplay } from './MessageBubble/triggerTokenHighlight';
import { ToolCallDisplay } from './MessageBubble/ToolCallDisplay/index';
import { AttachmentDisplay } from './MessageBubble/AttachmentPreview';
import { ExpandableContent } from './ExpandableContent';
import { LaunchRequestCard } from '../swarm/LaunchRequestCard';
import { undeclaredToolDisplayName } from '../../../utils/humanizeToolStep';
import { SkillStatusMessage } from './MessageBubble/SkillStatusMessage';
import { GoalNoticeMessage } from './MessageBubble/GoalNoticeMessage';
import { FallbackBanner } from './MessageBubble/FallbackBanner';
import { ContextCompressionSignalBanner } from './MessageBubble/ContextCompressionSignalBanner';
import { RouteTraceChip, shouldRenderModelDecisionChip } from './RouteTraceChip';
import { TurnQualityStrip } from './TurnQualityStrip';
import { EnvAssistCard } from './EnvAssistCard';
import { AgentErrorPresentation } from './AgentErrorCard';
import { ProjectTrustConfirmCard } from './ProjectTrustConfirmCard';
import { SessionConflictCard } from './SessionConflictCard';
import { OfflineSendCard } from './OfflineSendCard';
import { OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE, OFFLINE_SEND_FAILED_CODE, OFFLINE_SEND_PENDING_CODE } from '../../../utils/offlineSend';
import { VoiceCallSummaryCard } from '../voice/VoiceCallSummaryCard';
import { useSmoothStreamingText } from '../../../hooks/useSmoothStreamingText';
import { Archive, AudioLines, ChevronDown, ChevronRight, AlertTriangle, Copy, Check, RefreshCw, RotateCcw } from 'lucide-react';
import { UI } from '@shared/constants';
import { humanizeToolError } from '../../../utils/toolExecutionPresentation';
import { useI18n } from '../../../hooks/useI18n';
import { getRoleToolCapabilities } from '../../../utils/roleToolCapabilities';
import { formatEditRoleUserPrompt } from '../../../utils/formatEditRoleUserPrompt';
import { isInternalBackgroundDispatchPrompt } from '../../../utils/userBubbleSanitizer';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { getStreamInterruptionReasonLabel } from '../../../utils/streamInterruptionPresentation';
import { localizeSteerInterruptionTail } from '../../../utils/localizeSteerInterruptionTail';
import { useMessageActionStore } from '../../../stores/messageActionStore';
import { resolveRecoveryInterruptionReason } from '../../../utils/streamRecoveryMessage';
import { useAppStore } from '../../../stores/appStore';
import { useStreamResumeStore } from '../../../stores/streamResumeStore';
import { formatRoleHistoryLine } from '../expert/roleHistoryPresentation';
import { MemberInputNote } from '../expert/MemberInputNote';
import { WakeRationaleNote, wakeRationaleFromMetadata } from './WakeRationaleNote';
import { TurnTimelineNodeRenderer } from './TraceTimelineNodes';
import { MessageContextFrame, MessageContextMenu } from './MessageContextMenu';
import { messageContextMenuId } from './useMessageContextInterventions';
import { BackgroundWakeFailureNote } from './BackgroundWakeFailureNote';
import { mailboxForwardCopy } from '@shared/i18n/mailboxForward';
import { MailboxForwardRedo } from './MailboxForwardRedo';
import { MailboxWaitReceipt } from './MailboxWaitReceipt';
import { MailboxFollowUpCard } from './MailboxFollowUpCard';
import { StepLimitContinue } from './StepLimitContinue';

interface TraceNodeRendererProps {
  node: TraceNode;
  sessionId?: string;
  /** Message attachments for user nodes */
  attachments?: import('@shared/contract').MessageAttachment[];
  /** Whether this node is in a currently streaming turn */
  isStreaming?: boolean;
  /** The external run ledger confirms an unfinished persisted tool is still live. */
  unfinishedToolIsLive?: boolean;
  /**
   * X5.5-D4/D6：节点处于语音派活任务卡内。徽标已上提到轮层（卡头 AudioLines
   * 图标是这通派活唯一的语音标记），轮内节点级的「语音」小标全部抑制。
   */
  inVoiceDispatchCard?: boolean;
  onStreamingDisplayUpdate?: (nodeId: string, displayLength: number, isAnimating: boolean) => void;
  onRewindUserPrompt?: (messageId: string, content: string) => void;
  rewindDisabled?: boolean;
  /** 旧项目待确认轮：用户气泡不挂「没发出去 · 编辑重发」（见 utils/projectTrustTurn）。 */
  suppressSendFailedBadge?: boolean;
  fileChangesByPath?: ReadonlyMap<string, FileChange>;
  /** 记忆芯片只挂在本轮 chip owner 上；不传则 TurnQualityStrip 按默认显示。 */
  showMemoryChip?: boolean;
  /** 本轮已有降级横幅时隐藏仅因降级而存在的路由 chip。 */
  hideRouteChip?: boolean;
  /** 本轮处于失败/中断终态：产物区不得展示绿色成功框（NEO-090）。 */
  turnFailed?: boolean;
  /** 当前会话/轮次的工作目录，用于按相对路径区分交付物与过程子目录。 */
  workingDirectory?: string | null;
  /** 当前轮次用户原始请求，用于尊重用户显式点名的交付文件名或格式。 */
  userPrompt?: string;
}

export const TraceNodeRenderer: React.FC<TraceNodeRendererProps> = ({
  node,
  sessionId,
  attachments,
  isStreaming,
  unfinishedToolIsLive,
  inVoiceDispatchCard,
  onStreamingDisplayUpdate,
  onRewindUserPrompt,
  rewindDisabled,
  suppressSendFailedBadge,
  fileChangesByPath,
  showMemoryChip,
  hideRouteChip,
  turnFailed,
  workingDirectory,
  userPrompt,
}) => {
  const { t } = useI18n();
  let content: React.ReactNode;

  if (node.metadata?.mailboxWait) {
    return <MailboxWaitReceipt receipt={node.metadata.mailboxWait} />;
  }

  switch (node.type) {
    case 'user':
      content = (
        <UserNode
          messageId={messageContextMenuId(node) ?? node.id}
          sessionId={sessionId}
          content={node.content}
          metadata={node.metadata}
          attachments={attachments}
          sourceType={node.metadata?.source}
          mcpAppSource={node.metadata?.workbench?.mcpAppSource}
          delegationTitle={node.metadata?.delegationSource?.title}
          sendFailed={node.metadata?.sendFailed === true && !suppressSendFailedBadge}
          imageDataLost={node.metadata?.sendFailed === true && Boolean(attachments?.some(isImageAttachmentMissingData))}
          telemetryRecovered={isTelemetryRecoveredMessage({ role: 'user', content: node.content, metadata: node.metadata })}
          suppressVoiceBadge={Boolean(inVoiceDispatchCard)}
          isNeoTagMessage={Boolean(node.metadata?.neoTag)}
          streaming={isStreaming}
          onRewind={onRewindUserPrompt}
          rewindDisabled={rewindDisabled}
        />
      );
      break;
    case 'assistant_text':
      if (node.metadata?.mailboxFollowUp && sessionId) {
        content = <MailboxFollowUpCard receipt={node.metadata.mailboxFollowUp} sessionId={sessionId} />;
        break;
      }
      // 用户给成员补话的折叠记录（isMeta + memberInput）：一行灰字，不走助手气泡
      if (node.metadata?.memberInput) {
        content = <MemberInputNote node={node} />;
        break;
      }
      if (node.metadata?.automation?.event === 'completed' && node.messageId?.startsWith('automation:execution:')) {
        content = (
          <CronSourceNotice node={node}>
            {(notice) => <AssistantTextNode node={notice} sessionId={sessionId} />}
          </CronSourceNotice>
        );
        break;
      }
      content = (
        <AssistantTextNode
          node={node.metadata?.automation?.automationType === 'role_wake'
            ? { ...node, content: formatRoleHistoryLine(node.content, t.expert.roleDetail.historyDecision, t.expert.roleDetail.historyWake) }
            : node}
          sessionId={sessionId}
          isStreaming={isStreaming}
          inVoiceDispatchCard={inVoiceDispatchCard}
          onStreamingDisplayUpdate={onStreamingDisplayUpdate}
          showMemoryChip={showMemoryChip}
          hideRouteChip={hideRouteChip}
        />
      );
      break;
    case 'tool_call':
      content = <ToolCallNode node={node} sessionId={sessionId} unfinishedToolIsLive={unfinishedToolIsLive} />;
      break;
    case 'system':
      content = <SystemNode node={node} sessionId={sessionId} />;
      break;
    case 'neo_work_card':
      // 轻量化重设计：@neo = 正常 agent 聊天,会话里不再渲染独立工作卡(2026-07-02 产品负责人拍板)。
      // 历史/产物在账号菜单「Neo 协同」topic 目录看。
      return null;
    case 'swarm_launch_request':
      content = <LaunchRequestNode node={node} />;
      break;
    case 'turn_timeline':
      if (!node.turnTimeline) return null;
      if (
        node.turnTimeline.kind === 'workbench_snapshot' ||
        node.turnTimeline.kind === 'capability_scope'
      ) {
        return null;
      }
      content = (
        <TurnTimelineNodeRenderer
          node={node}
          sessionId={sessionId}
          isStreaming={isStreaming}
          turnFailed={turnFailed}
          fileChangesByPath={fileChangesByPath}
          workingDirectory={workingDirectory}
          userPrompt={userPrompt}
        />
      );
      break;
    default:
      return null;
  }

  return (
    <div data-trace-node-id={node.id} data-trace-node-type={node.type}>
      {content}
      {node.type === 'assistant_text' && node.feedbackEligible && node.metadata?.stoppedByStepLimit && (
        <StepLimitContinue sessionId={sessionId} messageId={node.messageId ?? node.id} />
      )}
    </div>
  );
};

// ---- User Node ----
const UserNode: React.FC<{
  messageId: string;
  sessionId?: string;
  content: string;
  metadata?: import('@shared/contract').MessageMetadata;
  attachments?: import('@shared/contract').MessageAttachment[];
  /** 输入来源（§8.2）：voice/dictation 的气泡加来源小标 */
  sourceType?: 'voice' | 'dictation' | 'typed';
  delegationTitle?: string;
  /** 发送失败后留在时间线上的乐观用户气泡 */
  sendFailed?: boolean;
  /** 超配额持久化导致失败轮次的图片附件丢失字节（无 data 且无 path） */
  imageDataLost?: boolean;
  /** 由运行记录还原的消息（新标记或旧前缀行）：气泡旁加一句说明 */
  telemetryRecovered?: boolean;
  /** X5.5-D4：语音任务卡内抑制节点级「语音」小标（轮头已显示一次） */
  suppressVoiceBadge?: boolean;
  mcpAppSource?: string;
  isNeoTagMessage?: boolean;
  onRewind?: (messageId: string, content: string) => void;
  rewindDisabled?: boolean;
  streaming?: boolean;
}> = ({ messageId, sessionId, content, metadata, attachments, sourceType, delegationTitle, sendFailed, imageDataLost, telemetryRecovered, suppressVoiceBadge, mcpAppSource, isNeoTagMessage, onRewind, rewindDisabled, streaming }) => {
  const { t, language } = useI18n();
  const roleLabels = useRoleLabels();
  const editAndResendMessage = useMessageActionStore((state) => state.editAndResendMessage);
  // 展示面还原：带 turnSystemContext 脚手架（<user_request> 包裹）的历史/泄漏消息只显示
  // 用户原话——包装是模型面，用户界面显示原话（UX round2 20f，定义在 shared/utils/turnScaffold）。
  // @neo 落库正文被剥了前缀（它兼任模型 prompt），渲染时补回展示，重启后也能看到带色的 @neo
  const rawDisplayContent = restoreNeoTagTokenForDisplay(
    stripLegacyTeamRecipeSeed(stripSystemReminderBlocks(stripAppshotBlocks(extractUserRequest(stripTelemetryRecoveryNotice(content || ''))))),
    Boolean(isNeoTagMessage),
  );
  const displayContent = sourceType === 'voice'
    ? normalizeSpokenFileName(rawDisplayContent)
    : rawDisplayContent;
  const shownContent = formatEditRoleUserPrompt(displayContent, t.roleEditReceipt.userPrompt, roleLabels, language);
  // NEO-087 渲染层兜底：仅按可信元数据、消息开头协议信封与历史 telemetryRecovered 标记拦截内部后台指令，不误杀真实用户气泡。
  if (
    (
      isInternalBackgroundDispatchPrompt(content, metadata, { messageId })
      || isInternalBackgroundDispatchPrompt(shownContent, metadata, { messageId })
    )
    && !attachments?.length
  ) {
    return null;
  }
  const showUserChrome = Boolean(shownContent) || sendFailed || imageDataLost;

  return (
    <div>
      {/* 轮次 chip 行已移除（2026-07-29 产品反馈）：专家/skill/连接器/pin/命令不在
          消息上方独立展示，由模型在回答里自然说明用了什么；metadata 仍落库备遥测。 */}
      {attachments && attachments.length > 0 && (
        <div className="mb-2">
          <AttachmentDisplay
            attachments={attachments}
            mediaContext={{ sessionId, messageId }}
          />
        </div>
      )}
      {showUserChrome && (
        <div className="flex justify-end">
          <div className="max-w-[86%]">
            {mcpAppSource && (
              <div className="mb-1 flex justify-end">
                <Badge data-testid="mcp-app-message-source" className="border-border-muted text-2xs text-zinc-400">
                  {t.mcpAppView.messageSource.replace('{name}', () => mcpAppSource)}
                </Badge>
              </div>
            )}
            {delegationTitle && (
              <div data-testid="delegation-source-label" className="mb-1 break-words text-right text-2xs text-zinc-500">
                {t.chat.delegationSource.replace('{title}', () => delegationTitle)}
              </div>
            )}
            {sourceType === 'voice' && !suppressVoiceBadge && (
              <div data-testid="voice-source-badge" className="mb-1 flex items-center justify-end gap-1 text-2xs text-zinc-500">
                <AudioLines className="h-3 w-3" />
                <span>{t.voice.sourceBadge}</span>
              </div>
            )}
            {sendFailed && (
              <div
                data-testid="user-message-send-failed"
                className="mb-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-2xs text-badge-danger/90"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>{t.turnCard.sendFailed}</span>
                {imageDataLost && (
                  <span data-testid="user-message-image-data-lost">{t.turnCard.failedImageDataLost}</span>
                )}
                <button
                  type="button"
                  data-testid="user-message-edit-resend"
                  onClick={() => editAndResendMessage(messageId)}
                  className="rounded-md px-1.5 py-0.5 font-medium text-badge-danger/80 transition-colors hover:bg-red-500/10 hover:text-badge-danger focus:outline-hidden focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
                >
                  {t.turnCard.editAndResend}
                </button>
              </div>
            )}
            {!sendFailed && imageDataLost && (
              <div
                data-testid="user-message-image-data-lost"
                className="mb-1 flex items-center justify-end gap-1.5 text-2xs text-badge-danger/90"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>{t.turnCard.failedImageDataLost}</span>
              </div>
            )}
            {telemetryRecovered && shownContent && (
              <div data-testid="user-message-recovered-note" className="mb-1 text-right text-2xs text-zinc-500">
                {t.turnCard.recoveredFromRecord}
              </div>
            )}
            {shownContent && (
              <div className={`group/user-prompt flex items-start gap-1.5${delegationTitle ? ' justify-end' : ''}`}>
                {onRewind && (
                  <button
                    type="button"
                    onClick={() => onRewind(messageId, displayContent)}
                    disabled={rewindDisabled}
                    className="mt-1 flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 opacity-0 pointer-events-none transition-colors group-hover/user-prompt:opacity-100 group-hover/user-prompt:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline-hidden hover:text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:text-zinc-600 disabled:hover:bg-transparent"
                    title={rewindDisabled ? t.turnCard.rewindPromptUnavailable : t.turnCard.rewindPrompt}
                    aria-label={t.turnCard.rewindPrompt}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
                <MessageContextMenu sessionId={sessionId} messageId={messageId} placement="user" streaming={streaming} />
                <MessageContextFrame sessionId={sessionId} messageId={messageId}>
                <div className={`rounded-2xl px-4 py-2.5 bg-zinc-800/60 border ${sendFailed ? 'border-red-500/40' : 'border-border-muted'}`}>
                  <div className="text-zinc-200 leading-relaxed select-text">
                    <MessageContent
                      content={shownContent}
                      isUser={true}
                      messageId={messageId}
                      mediaContext={{ sessionId, messageId }}
                    />
                  </div>
                </div>
                </MessageContextFrame>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ---- Assistant Text Node ----
interface SelectionCopyState {
  text: string;
  top: number;
  left: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getSelectionCopyState(root: HTMLElement | null, content: HTMLElement | null): SelectionCopyState | null {
  if (!root || !content || typeof window === 'undefined') return null;

  const selection = window.getSelection?.();
  const selectedText = selection?.toString() || '';
  if (!selection || selection.rangeCount === 0 || selectedText.trim().length === 0) {
    return null;
  }

  if (!selection.anchorNode || !selection.focusNode) return null;
  if (!content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const selectionRect = range.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  if (!selectionRect.width && !selectionRect.height) return null;

  const buttonWidth = 32;
  const buttonHeight = 30;
  const offset = 6;
  const maxLeft = Math.max(0, rootRect.width - buttonWidth);
  const topAboveSelection = selectionRect.top - rootRect.top - buttonHeight - offset;
  const topBelowSelection = selectionRect.bottom - rootRect.top + offset;

  return {
    text: selectedText,
    left: clamp(selectionRect.right - rootRect.left - buttonWidth, 0, maxLeft),
    // 放到选区下方时允许超出消息底边（外层 absolute + z-20）：一两行的短消息若按消息高度收回，按钮会压住选中的文字
    top: topAboveSelection >= 0 ? topAboveSelection : topBelowSelection,
  };
}

const AssistantTextNode: React.FC<{
  node: TraceNode;
  sessionId?: string;
  isStreaming?: boolean;
  /** X5.5-D4/D6：语音任务卡内抑制节点级语音小标与派活 label（轮头已讲） */
  inVoiceDispatchCard?: boolean;
  onStreamingDisplayUpdate?: (nodeId: string, displayLength: number, isAnimating: boolean) => void;
  showMemoryChip?: boolean;
  hideRouteChip?: boolean;
}> = ({ node, sessionId, isStreaming: turnStreaming, inVoiceDispatchCard, onStreamingDisplayUpdate, showMemoryChip, hideRouteChip }) => {
  const { t, language } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const wasReportingStreamingDisplayRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [selectionCopy, setSelectionCopy] = useState<SelectionCopyState | null>(null);
  const messageId = node.messageId || (node.id.endsWith('-text') ? node.id.slice(0, -5) : node.id);
  const contextMenuId = messageContextMenuId(node);
  // ADR-068 刀 4：断流续接信号只挂断流那一刻的 streaming 消息（一屏一个信号；B2 分段后
  // 即定格的断点段），续答 delta 到达即消除（store 侧 resolveIfActivityOn）。
  const resumeSignal = useStreamResumeStore(
    (state) => (state.signal?.messageId === messageId ? state.signal : null),
  );
  // 一次性续接说明只在该会话仍在处理（流中）时渲染（ai-review Important）：metadata 本身
  // 不保证「仅流中」——任何持久化/回灌路径带上它时，空闲/重载视图也不许再显示说明。
  const sessionLive = useAppStore((state) => (sessionId ? state.processingSessionIds.has(sessionId) : false));
  const resumeNote = sessionLive ? node.metadata?.streamResumeNote : undefined;
  const keptBreakSegment = node.metadata?.streamInterruptionReason === 'stream-break';
  const metadataWakeFields = wakeRationaleFromMetadata(node.metadata);

  const preannounce = node.metadata?.backgroundTaskPreannounce;
  const handoffEnded = node.metadata?.backgroundHandoffEnded;
  const preannounceCopy = preannounce?.title
    ? interpolate(t.backgroundPanel.preannounce.named, { title: preannounce.title })
    : t.backgroundPanel.preannounce.generic;
  const preannouncedContent = preannounce?.text && node.content.startsWith(preannounce.text)
    ? preannounceCopy + node.content.slice(preannounce.text.length) : node.content;
  const localizedContent = localizeSteerInterruptionTail(preannouncedContent, t.steerInterruptionTail);
  const automationType = node.metadata?.automation?.automationType;
  const protocol = node.metadata?.wakeRationale || automationType === 'role_wake'
    ? 'wake' : automationType === 'cron' ? 'cron' : undefined;
  const reply = presentReplyBody(localizedContent, language, { protocol, isStreaming: Boolean(turnStreaming) });
  const wakeFields = metadataWakeFields ?? (reply.rationale || reply.evidence
    ? { rationale: reply.rationale, evidence: reply.evidence, missing: !reply.rationale }
    : null);
  const { displayContent, isAnimating, tailStartIndex } = useSmoothStreamingText({
    content: reply.text || '',
    isStreaming: Boolean(turnStreaming),
  });

  useEffect(() => {
    const isDisplayingStream = Boolean(turnStreaming || isAnimating);

    if (isDisplayingStream) {
      wasReportingStreamingDisplayRef.current = true;
      onStreamingDisplayUpdate?.(node.id, displayContent.length, isAnimating);
      return;
    }

    if (!wasReportingStreamingDisplayRef.current) return;
    wasReportingStreamingDisplayRef.current = false;
    onStreamingDisplayUpdate?.(node.id, displayContent.length, false);
  }, [displayContent.length, isAnimating, node.id, onStreamingDisplayUpdate, turnStreaming]);

  const updateSelectionCopy = useCallback(() => {
    setSelectionCopy(getSelectionCopyState(rootRef.current, contentRef.current));
  }, []);

  useEffect(() => {
    if (!selectionCopy) return;
    const handleSelectionChange = () => {
      setSelectionCopy(getSelectionCopyState(rootRef.current, contentRef.current));
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [selectionCopy]);

  const handleCopySelection = useCallback(async () => {
    if (!selectionCopy?.text.trim()) return;
    await navigator.clipboard.writeText(selectionCopy.text);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setSelectionCopy(null);
    }, UI.COPY_FEEDBACK_DURATION);
  }, [selectionCopy]);

  // 空壳守卫：空正文 + 无路由/质量信号 = 没有任何可渲染内容，整节点跳过，避免线性
  // trace 里出现无法解释的空白行。思考不在这里渲染——一个回合内所有思考段已经在
  // TurnCard 合并成一个「思考」折叠块（ThinkingDigestBanner），纯思考节点因此
  // 在这条独立路径上正确地渲染成"无"，不是遗漏。
  const hasRenderableContent = Boolean(
    node.content
    || (node.modelDecision && !hideRouteChip && shouldRenderModelDecisionChip(node.modelDecision))
    || node.metadata?.turnQuality
    || node.metadata?.agentError
    || node.metadata?.envAssist
    || node.metadata?.sendFailureCode === OFFLINE_SEND_PENDING_CODE
    || node.metadata?.sendFailureCode === OFFLINE_SEND_FAILED_CODE
    || node.metadata?.sendFailureCode === OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE
    // ADR-068 刀 4：B2 续答段刚起头时正文还空，一次性续接说明先于首字渲染
    || resumeNote
    || resumeSignal,
  );
  // 排查报告 §2 序列②：活动轮里「thinking 已结束但 content 尚空」的窗口——思考指示已经
  // 灭了（TurnCard.tsx 的 isThinkingPhase 判定同一节点 thinking 也空），这条守卫又让节点
  // 整节点不渲染，用户看到的是彻底的空白。只在这条活动轮窗口渲染一个轻占位，别的空壳
  // （历史消息、仍在思考中的节点）保持原样不渲染，不动既有折叠/思考展示逻辑。
  const isActiveEmptyGap =
    turnStreaming && !hasRenderableContent && !(node.thinking || node.reasoning)?.trim();
  const bareStopReason = !node.content && !node.metadata?.agentError ? node.metadata?.streamInterruptionReason : undefined;
  if (bareStopReason) {
    return <div data-testid="bare-interruption-note" className="py-1 text-xs leading-5 text-zinc-500">{getStreamInterruptionReasonLabel(bareStopReason, t)}</div>;
  }
  if (!hasRenderableContent) {
    if (!isActiveEmptyGap) return null;
    return (
      <div className="py-1" aria-label={t.chat.organizingReply}>
        <span className="streaming-thinking-shimmer text-xs font-medium">{t.chat.organizingReply}</span>
      </div>
    );
  }

  const assistantTextBody = node.content ? (
    <div ref={contentRef} className="text-zinc-200 leading-relaxed select-text">
      <MessageContent
        content={displayContent}
        isUser={false}
        isStreaming={Boolean(turnStreaming || isAnimating)}
        messageId={messageId}
        streamingTailStart={tailStartIndex}
        mediaContext={{ sessionId, messageId }}
      />
      {(turnStreaming || isAnimating) && (
        <span className="sr-only">{t.chatTrace.generatingSrOnly}</span>
      )}
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      role="article"
      aria-label={t.assistantMessageAria}
      className="relative group/msg"
      onMouseUp={updateSelectionCopy}
      onKeyUp={updateSelectionCopy}
    >
      {selectionCopy && (
        <div
          className="absolute z-20"
          style={{ top: selectionCopy.top, left: selectionCopy.left }}
        >
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleCopySelection}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-700 bg-zinc-800/95 text-zinc-300 shadow-lg transition-colors hover:bg-zinc-700 hover:text-zinc-100"
            title={t.chatTrace.copySelection}
            aria-label={t.chatTrace.copySelection}
          >
            {copied ? <Check className="w-3.5 h-3.5 text-badge-success" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      )}

      {node.modelDecision && !hideRouteChip && shouldRenderModelDecisionChip(node.modelDecision) && (
        <div className="mb-2 flex min-w-0">
          <RouteTraceChip
            decision={node.modelDecision}
            defaultExpanded={Boolean(node.modelDecision.externalEngine?.failure)}
          />
        </div>
      )}

      {node.metadata?.turnQuality && (
        <TurnQualityStrip summary={node.metadata.turnQuality} showMemoryChip={showMemoryChip} />
      )}

      {node.metadata?.source === 'voice' && !node.metadata?.voiceDispatch && !inVoiceDispatchCard && (
        <div data-testid="voice-source-badge" className="mb-1 flex items-center gap-1 text-2xs text-zinc-500">
          <AudioLines className="h-3 w-3" />
          <span>{t.voice.sourceBadge}</span>
        </div>
      )}

      {/* 通话 brain 改写后发给执行引擎的指令——不是用户说的话，必须写明来源。
          X5.5-D6：语音任务卡内整条不渲染——卡头已显示同一个 title，
          label 里的「{title}」与卡头读同一字段，必然重复。 */}
      {node.metadata?.voiceDispatch && !inVoiceDispatchCard && (
        <div data-testid="voice-dispatch-label" className="mb-1 flex items-center gap-1 text-2xs text-zinc-500">
          <AudioLines className="h-3 w-3" />
          <span>{t.voice.dispatchLabel.replace('{title}', node.metadata.voiceDispatch.title)}</span>
        </div>
      )}

      {/* ADR-068 刀 4：B2 续答段的一次性续接说明（仅流中，host 不落库、重载不出现） */}
      {resumeNote && (
        <div data-testid="stream-resume-note" className="mb-1 flex items-center gap-1 text-2xs text-zinc-500">
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          <span>{t.chat.streamResumeSegmentNote}</span>
        </div>
      )}

      {/* Text content. Badge only on the feedback-eligible final reply; the frame stays
          mounted when the reply becomes eligible at completion, so the body is not remounted. */}
      {node.content && (
        <MessageContextFrame sessionId={sessionId} messageId={contextMenuId}>
          {assistantTextBody}
        </MessageContextFrame>
      )}

      {/* 用户停掉的半截回答：正文之外的一行说明，不进复制内容 */}
      {node.content && node.stoppedPartialReason && !node.stoppedPartialCovered && !turnStreaming && !isAnimating && (
        <div data-testid="stopped-partial-note" className="py-1 text-xs text-zinc-500">{getStreamInterruptionReasonLabel(node.stoppedPartialReason, t)}</div>
      )}

      {handoffEnded && (
        <div data-testid="background-handoff-ended-note" className="mt-1 text-xs leading-5 text-zinc-500">
          {t.backgroundPanel.handoffEnded[handoffEnded]}
        </div>
      )}

      {/* ADR-068 刀 4（D5）：断流续接状态行——同一 streaming 消息内嵌，一屏一个信号；
          续答恢复（B1 无缝续打 / B2 落到续答段）或终态一到即消除。 */}
      {resumeSignal && (
        <div
          data-testid="stream-resume-status"
          role="status"
          className="mt-1 flex items-center gap-1.5 text-2xs text-zinc-400"
        >
          <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
          <span>
            {interpolate(t.chat.streamResumeReconnecting, {
              n: resumeSignal.attempt,
              N: resumeSignal.maxReconnects,
            })}
          </span>
        </div>
      )}

      {/* B2 断点段（重载视图）：中断语义样式行——裸协议标记已在投影层剥掉不上屏 */}
      {keptBreakSegment && !resumeSignal && (
        <div data-testid="stream-break-kept-segment" className="mt-1 text-2xs text-zinc-500">
          {t.chat.streamBreakKeptSegment}
        </div>
      )}

      {/* 运行失败的结构化错误卡片（替代旧版 merge 进正文的 ⚠ 文本）。
          run 是投影层推导的同因连续段：早先的失败轮降为灰字行，只有最新一轮整卡。 */}
      {node.metadata?.envAssist && !node.metadata.agentError?.envAssist && <EnvAssistCard notice={node.metadata.envAssist} />}
      {node.metadata?.agentError && (
        <AgentErrorPresentation
          error={node.metadata.agentError}
          messageId={messageId}
          sessionId={sessionId}
          run={node.agentErrorRun}
          lastFailure={node.agentErrorLast}
        />
      )}

      {/* 旧项目 Source 快照缺失的发送失败：正文已是人话句子，这里补「确认并重发」 */}
      {node.metadata?.sendFailureCode === 'PROJECT_SOURCE_TRUST' && (
        <ProjectTrustConfirmCard node={node} sessionId={sessionId} />
      )}

      {/* 会话被没结束的旧任务占着：说明句点名的「放弃 / 重试」在这里真有按钮 */}
      {node.metadata?.sendFailureCode === 'RUN_SESSION_CONFLICT' && (
        <SessionConflictCard node={node} sessionId={sessionId} />
      )}

      {/* 离线发送挂起与自动重放失败卡片 */}
      {(node.metadata?.sendFailureCode === OFFLINE_SEND_PENDING_CODE
        || node.metadata?.sendFailureCode === OFFLINE_SEND_FAILED_CODE
        || node.metadata?.sendFailureCode === OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE) && (
        <OfflineSendCard node={node} sessionId={sessionId} />
      )}

      {wakeFields ? <WakeRationaleNote fields={wakeFields} /> : null}
      {reply.technicalDetails && (
        <details className="mt-2 text-xs text-zinc-500" data-testid="reply-technical-details">
          <summary className="cursor-pointer">{t.agentError.details.technical}</summary>
          <pre className="whitespace-pre-wrap break-words">{reply.technicalDetails}</pre>
        </details>
      )}

    </div>
  );
};

// ---- Tool Call Node ----
const ToolCallNode: React.FC<{ node: TraceNode; sessionId?: string; unfinishedToolIsLive?: boolean }> = ({ node, sessionId, unfinishedToolIsLive }) => {
  const sessionProcessing = useAppStore(state => Boolean(sessionId && state.processingSessionIds.has(sessionId)));
  const sessionLive = Boolean(unfinishedToolIsLive || sessionProcessing);
  const [presented] = useApprovalPresentation(sessionId, sessionLive, [node]);
  if (!presented.toolCall) return null;

  // Reconstruct ToolCall object for ToolCallDisplay
  // 必须把语义字段（shortDescription / targetContext / expectedOutcome）一起带回来，
  // 否则 ToolCallDisplay / ToolHeader 拿不到，会 fallback 到机械路径并多渲染重复信息
  const toolCall = traceTerminalToolCall(presented.toolCall);

  return (
    <ToolCallDisplay
      toolCall={toolCall}
      index={0}
      total={1}
      sessionLive={sessionLive}
      agentId={node.metadata?.agentTeam?.agentId}
      interruptionReason={resolveRecoveryInterruptionReason(node.metadata, sessionLive)}
      mediaContext={{ sessionId, messageId: node.messageId || node.id }}
    />
  );
};

const LaunchRequestNode: React.FC<{ node: TraceNode }> = ({ node }) => {
  if (!node.launchRequest) return null;

  return (
    <div className="py-1" tabIndex={-1} id={`team-launch-${node.launchRequest.id}`}>
      <LaunchRequestCard request={node.launchRequest} />
    </div>
  );
};

// ---- System error node ----
// 系统错误原文(往往是堆栈/工程报错)对非程序员用户是噪音：先给一句人话+建议，
// 原文进「查看详情」折叠。分类复用 humanizeToolError（quota/rate_limit/auth/
// overloaded/timeout/network 已有文案），分不出类别时给通用兜底。
const SystemErrorNode: React.FC<{ node: TraceNode }> = ({ node }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const failureDetail = node.metadata?.voiceWorkFailure?.detail;
  const humanized = failureDetail === undefined ? humanizeToolError(node.content, undefined, t) : null;
  const summary = failureDetail === undefined
    ? humanized?.summary ?? t.systemError.fallbackSummary
    : t.rendererHumanPipe.systemError.voiceFailureSummary;
  const detail = failureDetail === undefined
    ? humanized?.detail ?? t.systemError.fallbackDetail
    : t.rendererHumanPipe.systemError.voiceFailureDetail;
  const expandableDetail = failureDetail ?? node.content;

  return (
    <div className="py-1">
      <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20">
        <AlertTriangle className="w-4 h-4 text-badge-danger mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-xs text-badge-danger">{summary}</div>
          {detail && <div className="mt-0.5 text-[11px] text-badge-danger/70">{detail}</div>}
        </div>
        <button
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className="shrink-0 text-[11px] text-badge-danger/70 hover:text-badge-danger transition-colors"
        >
          {expanded ? t.systemError.hideDetails : t.systemError.viewDetails}
        </button>
      </div>
      {expanded && expandableDetail && (
        <div className="mt-2 px-3 py-2.5 rounded-md bg-red-500/5 border border-red-500/10">
          <ExpandableContent content={expandableDetail} maxLines={30} />
        </div>
      )}
    </div>
  );
};

// ---- System Node ----
const SystemNode: React.FC<{ node: TraceNode; sessionId?: string }> = ({ node, sessionId }) => {
  const [expanded, setExpanded] = useState(false);
  const { t, language } = useI18n();
  const roleLabels = useRoleLabels();

  if (node.metadata?.backgroundWakeFailed) {
    return (
      <BackgroundWakeFailureNote
        detail={node.metadata.backgroundWakeFailed}
        content={node.content}
        sessionId={sessionId}
      />
    );
  }

  const receipt = node.metadata?.roleEditReceipt;
  if (receipt) {
    const copy = t.roleEditReceipt;
    const unchanged = !receipt.addedTools.length && !receipt.removedTools.length
      && !receipt.descriptionChanged && !receipt.promptChanged;
    const title = (receipt.diffAvailable === false ? copy.unavailable : unchanged ? copy.unchanged : copy.updated)
      .replace('{role}', () => resolveRoleLabel(receipt.roleId, language, roleLabels));
    const capabilities = (toolNames: string[]) => getRoleToolCapabilities({
      toolNames,
      capabilityLabels: t.receiptPresentation.roleCapabilityLabels,
      humanToolLabels: t.receiptPresentation.humanToolLabels,
    }).join(t.receiptPresentation.roleCapabilityLabels.separator);
    return (
      <div className="shrink-0 mx-3 my-1.5 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-400">
        <div className="font-medium text-zinc-300">{title}</div>
        {receipt.diffAvailable !== false && !unchanged && (
          <div className="mt-1">
            {receipt.addedTools.length > 0 && <div>{copy.added.replace('{tools}', capabilities(receipt.addedTools))}</div>}
            {receipt.removedTools.length > 0 && <div>{copy.removed.replace('{tools}', capabilities(receipt.removedTools))}</div>}
            <div>{receipt.descriptionChanged ? copy.descriptionChanged : copy.descriptionUnchanged}</div>
            <div>{receipt.promptChanged ? copy.promptChanged : copy.promptUnchanged}</div>
          </div>
        )}
      </div>
    );
  }

  const checkoutNote = node.metadata?.turnCheckoutNote;
  if (checkoutNote) {
    const title = checkoutNote.operation === 'redo'
      ? checkoutNote.state === 'success'
        ? t.chat.turnCheckoutNoteRedoSuccess
        : t.chat.turnCheckoutNoteRedoPartial
      : checkoutNote.state === 'success'
        ? t.chat.turnCheckoutSuccess
        : t.chat.turnCheckoutPartial;
    const skipped = checkoutNote.skippedFiles.map((item) => {
      // uncertain 披露键是合成串（uncertain-redirection:$OUT/a.txt）不是路径，
      // 取 basename 会剪出误导片段，整串展示
      const file = item.reason === 'uncertain_write_target'
        ? item.filePath
        : item.filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? item.filePath;
      // 未声明工具写盘（undeclared-tool:<name>）按工具披露，不剪路径
      if (item.reason === 'undeclared_tool_write') return t.chat.turnCheckoutNoteUndeclaredTool.replace('{tool}', undeclaredToolDisplayName(item.toolName ?? item.filePath));
      const template = item.reason === 'human_edit'
        ? t.chat.turnCheckoutNoteHumanEdit
        : item.reason === 'missing_post_write_digest'
          ? t.chat.turnCheckoutNoteLegacyDigest
          : item.reason === 'uncertain_write_target'
            ? t.chat.turnCheckoutNoteUncertainTarget
            : t.chat.turnCheckoutNoteSnapshotFailed;
      return template.replace('{file}', file);
    });
    const otherFailures = checkoutNote.failed
      .filter((item) => item.step !== 'workspace')
      .map((item) => `${item.step}: ${item.reason}`);
    return (
      <div className="mx-3 my-1.5 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-400">
        <div className="font-medium text-zinc-300">{title}</div>
        <div className="mt-1">
          {interpolatePlural(t.chat.turnCheckoutNoteChanged, checkoutNote.changedFileCount)}
        </div>
        {[...skipped, ...otherFailures].map((line) => <div key={line} className="mt-1">{line}</div>)}
        <div className="mt-1 text-zinc-500">{t.chat.turnCheckoutExternalEffects}</div>
      </div>
    );
  }

  if (node.subtype === 'compaction') {
    return (
      <div className="py-1">
        <button
          onClick={() => setExpanded(!expanded)}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-amber-500/10 border border-badge-warning/20 hover:bg-amber-500/15 transition-colors"
        >
          <Archive className="w-4 h-4 text-badge-warning" />
          <span className="text-xs font-medium text-badge-warning">{t.chatTrace.compaction.compacted}</span>
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-badge-warning ml-auto" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-badge-warning ml-auto" />
          )}
        </button>
        {expanded && (
          <div className="mt-2 px-3 py-2.5 rounded-md bg-amber-500/5 border border-badge-warning/10">
            <ExpandableContent content={node.content} maxLines={30} />
          </div>
        )}
      </div>
    );
  }

  if (node.subtype === 'error') {
    return <SystemErrorNode node={node} />;
  }

  if (node.subtype === 'skill_status') {
    return <SkillStatusMessage content={node.content} />;
  }

  if (node.subtype === 'goal_notice') {
    const notice = node.metadata?.goalNotice;
    if (!notice) return null;
    return (
      <GoalNoticeMessage
        notice={notice}
        messageId={node.messageId ?? node.id}
        sessionId={sessionId}
      />
    );
  }

  if (node.subtype === 'model_fallback') {
    return <FallbackBanner content={node.content} />;
  }

  if (node.subtype === 'context_compression_signal') {
    return <ContextCompressionSignalBanner content={node.content} />;
  }

  if (node.subtype === 'voice_call_summary' && node.metadata?.voiceCallSummary) {
    return <VoiceCallSummaryCard summary={node.metadata.voiceCallSummary} />;
  }

  // 后台任务提前停下的结论句：是会话末尾的结论行，不是过程噪音——正常字号/字重、不斜体。
  if (node.metadata?.backgroundTaskStopped) {
    return (
      <div className="py-1.5 text-sm leading-relaxed text-zinc-300" data-testid="background-task-stopped-note">
        {node.content}
      </div>
    );
  }

  if (node.metadata?.mailForwardReplyWithheld && node.metadata.mailForwardReference && sessionId) {
    const messageId = node.messageId ?? node.id;
    return (
      <div className="space-y-2 px-3 py-1.5 text-xs text-muted-foreground">
        <p><HumanizedText text={mailboxForwardCopy[language === 'en' ? 'en' : 'zh'].replyWithheldNotice} /></p>
        <MailboxForwardRedo key={messageId} sessionId={sessionId} messageId={messageId} />
      </div>
    );
  }

  // generic system
  return (
    <div className="px-3 py-1.5 text-xs text-zinc-500 italic">
      <HumanizedText text={node.metadata?.backgroundTaskInterrupted ? t.backgroundPanel.interrupted : node.content} />
    </div>
  );
};
