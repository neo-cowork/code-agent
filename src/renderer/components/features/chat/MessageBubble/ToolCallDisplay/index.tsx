import { getToolPreflightKind } from '../../../../../utils/toolPreflightPresentation';
// ============================================================================
// ToolCallDisplay - Claude Code terminal style tool execution display
// StatusIndicator (braille spinner) + ToolName + params + ⎿ result summary
// ============================================================================

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { ChevronDown, ChevronRight, Hourglass } from 'lucide-react';
import type { StreamInterruptionReason, ToolCall } from '@shared/contract';
import type { SessionMediaContext } from '@shared/utils/sessionMediaAssets';
import { useAppStore } from '../../../../../stores/appStore';
import { useParkedToolCallIds } from '../../../../../stores/parkedApprovalStore';
import { isToolCallAwaitingApproval } from '../../../../../utils/sessionNeedsInput';
import { useSessionStore } from '../../../../../stores/sessionStore';
import { ToolHeader } from './ToolHeader';
import { ResultSummary } from './ResultSummary';
import { McpAppFrame, readMcpAppLink } from './McpAppFrame';
import { ToolDetails } from './ToolDetails';
import { SubagentImagePreviews } from './SubagentImagePreviews';
import { getStatusColor, type ToolStatus } from './styles';
import {
  buildBrowserComputerActionPreview,
  type BrowserComputerActionPreview,
} from '../../../../../utils/browserComputerActionPreview';
import {
  humanizeToolError,
  humanizeToolFailureReason,
  isEscalatedToolError,
  localizeToolUserMessage,
} from '../../../../../utils/toolExecutionPresentation';
import { hasCompletenessIssues, replaceCompletenessWarningInOutput } from '../../../../../utils/toolOutputCompletenessWarning';
import type { Translations } from '../../../../../i18n';
import { computeBashPreviewLines } from './bashOutputPreview';
import {
  buildAskUserQuestionRecord,
  type AskUserQuestionRecord,
} from '../../../../../utils/askUserQuestionRecord';
import { Button } from '../../../../primitives';
import { neoUIActionRouter } from '../../../../../services/neoUIActionRouter';
import { useToolCallTerminalResolver } from '../../../../../hooks/useToolCallTerminalResolver';
import { useI18n } from '../../../../../hooks/useI18n';
import { useBackgroundTaskStore } from '../../../../../stores/backgroundTaskStore';
import { useDurableSwarmRunDetail } from '../../../../../hooks/useDurableSwarmRunDetail';
import { useAgentTreeSnapshot } from '../../../../../hooks/useAgentTreeSnapshot';
import { isDelegationTool } from '../../../../../utils/agentActivity';
import { backgroundTaskFailureCopy } from '../../../../../utils/agentFailureCopy';
import { DelegationHeader, DelegationReceipt } from './DelegationReceipt';
import { renderSearchHighlightedText, useSearchToolReveal } from '../../searchToolReveal';
import {
  deriveDelegationPresentation,
  resolveAgentActivityTarget,
  toDelegationDisplayToolCall,
} from './delegationPresentation';
import { classifyToolName, humanizeToolStep } from '../../../../../utils/humanizeToolStep';
import { getHumanToolLabel } from '../../../../../utils/toolHumanLabel';
import { useEnvParkedTarget } from '../../../../../hooks/useEnvParkedTarget';
import { interpolate, interpolatePlural } from '../../../../../i18n/interpolate';
import { summarizeTool } from './summarizers';
import { finalizeSessionTaskStatus } from '../../../../../utils/sessionTaskStatusFinalize';

// ============================================================================
// StatusIndicator - Braille spinner for pending, symbols for final states
// ============================================================================

const BRAILLE_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SPINNER_FRAME_INTERVAL_MS = 240;

function WaitingIndicator({ label }: { label?: string }) {
  return (
    <span
      className="w-4 flex-shrink-0 grid place-items-center self-center text-[var(--cc-muted)]"
      data-testid="env-waiting-icon"
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      <Hourglass className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

// quietError: 探索性失败（agent 试错，非用户需介入的错误）——用中性、非加粗样式，
// 与成功行视觉权重接近，别让每一次试错都喊得像出了大事。
function StatusIndicator({ status, quietError, envWaiting, unconfirmedWarning }: { status: ToolStatus; quietError?: boolean; envWaiting?: boolean; unconfirmedWarning?: boolean }) {
  const [frame, setFrame] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (status === 'pending') {
      intervalRef.current = setInterval(() => {
        setFrame((f) => (f + 1) % BRAILLE_FRAMES.length);
      }, SPINNER_FRAME_INTERVAL_MS);
      return () => {
        if (intervalRef.current) clearInterval(intervalRef.current);
      };
    }
    // Clear interval when status changes away from pending
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, [status]);

  const statusColor = getStatusColor(status);

  switch (status) {
    case 'pending':
      return (
        <span className={`w-4 flex-shrink-0 text-center font-mono ${statusColor.dot}`}>
          {BRAILLE_FRAMES[frame]}
        </span>
      );
    case 'success':
      return (
        <span className={`w-4 flex-shrink-0 text-center ${statusColor.dot}`}>
          ●
        </span>
      );
    case 'error':
      if (unconfirmedWarning) {
        return (
          <span
            className="w-4 flex-shrink-0 text-center font-bold text-badge-warning"
            data-testid="unconfirmed-warning-icon"
          >
            !
          </span>
        );
      }
      return (
        <span
          className={`w-4 flex-shrink-0 text-center ${quietError ? 'text-[var(--cc-muted)]' : `font-bold ${statusColor.dot}`}`}
        >
          {quietError ? '●' : '✗'}
        </span>
      );
    case 'interrupted':
      // 停车等授权不是中断：用等待的沙漏，不用禁止符号。
      if (envWaiting) return <WaitingIndicator />;
      return (
        <span className={`w-4 flex-shrink-0 text-center ${statusColor.dot}`}>
          ⊘
        </span>
      );
  }
}

interface ToolCallDisplayProps {
  toolCall: ToolCall;
  index: number;
  total: number;
  /** Compact mode for Cowork display - simplified view */
  compact?: boolean;
  mediaContext?: SessionMediaContext;
  /** recovery snapshot 的工具从未执行，后续新 turn 在跑时也必须稳定保持 interrupted。 */
  statusOverride?: ToolStatus;
  interruptionReason?: StreamInterruptionReason;
  receipt?: ToolReceiptPresentation;
  statusCheckCount?: number;
  agentId?: string;
  sessionLive?: boolean;
  /** 单步错误已在父组头展示标题与失败摘要时，展开后仅展示详情区，避免标题与报错重复（NEO-043）。 */
  hideHeaderRow?: boolean;
}

export interface ToolReceiptPresentation {
  status: 'succeeded' | 'failed';
  detail?: string;
  sourceTool: string;
  connector?: string;
  createdAt: number;
}

export function ToolCallDisplay({
  toolCall: originalToolCall,
  index,
  total: _total,
  compact = false,
  mediaContext,
  statusOverride,
  interruptionReason,
  receipt,
  statusCheckCount = 1,
  agentId,
  sessionLive,
  hideHeaderRow = false,
}: ToolCallDisplayProps) {
  const { t, language } = useI18n();
  const toolCall = useMemo(() => getToolPreflightKind(originalToolCall) === 'question' && originalToolCall.result
    ? { ...originalToolCall, result: { ...originalToolCall.result, success: false, error: originalToolCall.result.error ?? originalToolCall.result.output } }
    : originalToolCall, [originalToolCall]);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const pendingPermissionRequest = useAppStore((state) => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore((state) => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore((state) => state.queuedPermissionRequests);
  const backgroundTasks = useBackgroundTaskStore((state) => state.tasks);
  const sessionId = mediaContext?.sessionId || currentSessionId;
  const parkedToolCallIdsBySession = useParkedToolCallIds(sessionId, toolCall.result === undefined);
  const envWaiting = useEnvParkedTarget(sessionId, toolCall.id);
  const awaitingApproval = toolCall.result === undefined
    && isToolCallAwaitingApproval(toolCall.id, sessionId, {
      pendingPermissionRequest,
      pendingPermissionSessionId,
      queuedPermissionRequests,
      parkedToolCallIdsBySession,
    });
  const delegationTool = isDelegationTool(toolCall.name);
  const { snapshot: agentTree } = useAgentTreeSnapshot(
    sessionId ?? null,
    delegationTool && toolCall.name === 'spawn_agent',
  );
  const memberDetail = useDurableSwarmRunDetail(
    delegationTool && agentTree?.nodes.some((node) => node.status === 'unknown') ? sessionId ?? null : null,
  );
  const delegationPresentation = useMemo(() => {
    if (!delegationTool) return null;
    const presentation = deriveDelegationPresentation(
      toolCall,
      backgroundTasks,
      agentTree?.nodes ?? [],
      t,
      sessionId && memberDetail?.run.sessionId === sessionId ? memberDetail.agents : [],
    );
    if (!presentation) return null;
    return {
      ...presentation,
      lastToolStep: resolveAgentActivityTarget(
        presentation.lastToolStep,
        agentTree?.nodes ?? [],
      ),
    };
  }, [agentTree?.nodes, backgroundTasks, delegationTool, memberDetail, sessionId, toolCall, t]);

  const sessionMessages = useSessionStore((state) => state.messages);
  const taskStatusMessages = toolCall.name === 'task_status' && sessionId && sessionId === currentSessionId
    ? sessionMessages
    : undefined;
  const displayToolCall = useMemo(
    () => taskStatusMessages
      ? finalizeSessionTaskStatus(toolCall, taskStatusMessages)
      : toDelegationDisplayToolCall(toolCall, t, delegationPresentation),
    [toolCall, taskStatusMessages, t, delegationPresentation],
  );

  const resolveToolCallTerminalState = useToolCallTerminalResolver(sessionId, [{ toolCall, agentId }]);
  // Local queued tasks are live. Cloud delivery receipts only report a dispatch snapshot.
  const state = delegationPresentation?.state;
  const waitingForStart = state === 'awaitingStart' || (state === 'queued' && toolCall.name !== 'delegate_task');
  const declined = state === 'declined';
  const terminal = resolveToolCallTerminalState(toolCall, interruptionReason, agentId, sessionLive,
    state === 'queued' && toolCall.name === 'delegate_task' ? 'working'
      : state === 'queued' || state === 'awaitingStart' || state === 'declined' ? undefined : state);
  const showRecoveredEdit = toolCall.result?.metadata?.recovered === true
    && toolCall.result.metadata.bounced !== true && !terminal.neverRun && !terminal.handedOff
    && /^(edit|edit_file)$/i.test(toolCall.name);
  // A receipt row renders its own outcome text, so its icon follows the receipt (even past a recovered result).
  const derivedStatus: ToolStatus = statusOverride ?? (receipt && !awaitingApproval
    ? receipt.status === 'failed' ? 'error' : 'success'
    : terminal.displayStatus);
  // 收口时内存消息会先终态，随后持久化列表回填；回填窗口里同一 call 可能短暂缺 result。
  // 一旦同一 toolCall 到达成功/失败，renderer 不再把它降回 pending/interrupted。
  const terminalStatusRef = useRef<{ toolCallId: string; status: ToolStatus | null }>({
    toolCallId: toolCall.id,
    status: null,
  });
  if (terminalStatusRef.current.toolCallId !== toolCall.id) {
    terminalStatusRef.current = { toolCallId: toolCall.id, status: null };
  }
  if (receipt && !waitingForStart && terminalStatusRef.current.status === null && (derivedStatus === 'success' || derivedStatus === 'error')) {
    terminalStatusRef.current.status = derivedStatus;
  }
  const status = terminalStatusRef.current.status ?? derivedStatus;

  // 探索性失败（工具未安装、非零退出码、超时等未分类错误）是 agent 试错的正常一部分，
  // 不是需要用户关注的错误——安静展示，跟成功行视觉权重接近。真正需要用户介入的错误
  // （鉴权失效/额度耗尽/限流）保留醒目红色样式。
  const quietError = status === 'error' && !delegationPresentation && !isEscalatedToolError(toolCall);
  const result = toolCall.result;
  const backgroundShellLaunch = isBashTool(toolCall) && result?.success === true
    && (result.metadata?.background === true
      || (result.metadata?.pty === true && typeof result.metadata.outputFile === 'string'));
  const isQuestion = classifyToolName(toolCall.name) === 'askUser';
  const canExpand = status !== 'interrupted' && !backgroundShellLaunch && !isQuestion;

  // 工具行默认折叠（含 error）：失败回合常常一连十几条同样的报错，全展开会糊成
  // 一面墙（2026-06-25 dogfood：工件修复死锁 trace 不可读）。折叠态仍保留红左边框 +
  // 恢复提示行 + hover 结果摘要，安全信息不丢；用户点击可展开看详情。
  const [expanded, setExpanded] = useState(false);
  // Track if user manually toggled
  const [userToggled, setUserToggled] = useState(false);
  const searchReveal = useSearchToolReveal();
  const isRevealTarget = searchReveal?.toolCallId === toolCall.id;
  const [revealDismissed, setRevealDismissed] = useState(false);
  useEffect(() => {
    setRevealDismissed(false);
  }, [searchReveal]);
  const searchRevealed = canExpand && isRevealTarget && !revealDismissed;
  const isExpanded = hideHeaderRow || expanded || searchRevealed;
  const actionPreview = useMemo(
    () => buildBrowserComputerActionPreview(toolCall, language),
    [toolCall, language],
  );
  const workflowStagePreview = useMemo(
    () => buildWorkflowStagePreview(toolCall),
    [toolCall],
  );
  // G2：AskUserQuestion 的问答记录（问题 + 所选答案），折叠态也常驻——
  // 打断式选项卡回答后，这就是消息流里可回看的那条记录。
  const askUserRecord = useMemo(
    () => buildAskUserQuestionRecord(toolCall),
    [toolCall],
  );
  // 连接器自带界面（MCP Apps）：握手完成前文字结果照常显示，完成后界面卡接替它的位置
  const mcpAppLink = status === 'success' ? readMcpAppLink(toolCall) : null;
  const [mcpAppReady, setMcpAppReady] = useState(false);

  // Auto-collapse on success after 500ms (only if user hasn't manually toggled)
  useEffect(() => {
    if (status === 'success' && expanded && !userToggled && !searchRevealed) {
      const timer = setTimeout(() => setExpanded(false), 500);
      return () => clearTimeout(timer);
    }
  }, [status, expanded, userToggled, searchRevealed]);

  // 仅在 pending 工具产出 live output 时自动展开（流式反馈）；error 不再自动展开，
  // 改为默认折叠，让失败回合的 trace 保持可扫读。
  useEffect(() => {
    if (!toolCall.result && toolCall.liveOutput && !userToggled) {
      setExpanded(true);
    }
  }, [toolCall.result, toolCall.liveOutput, userToggled]);

  const toggleExpanded = () => {
    if (isExpanded) {
      if (expanded) {
        setExpanded(false);
        setUserToggled(true);
      }
      if (searchRevealed) setRevealDismissed(true);
      return;
    }
    setExpanded(true);
    setUserToggled(true);
    setRevealDismissed(false);
  };

  if (terminal.state === 'hidden') return null;
  const disclosedApp = toolCall.guiTakeoverDisclosure?.app;

  return (
    <div
      data-search-reveal-tool-id={searchRevealed ? toolCall.id : undefined}
      className={`group text-sm ${
        status === 'error'
          ? `border-l-2 pl-2 ${
              delegationPresentation?.unconfirmedWrite
                ? 'border-badge-warning'
                : quietError ? 'border-[var(--cc-muted)]/40' : 'border-[var(--cc-error)]'
            }`
          : ''
      }${searchRevealed ? ' rounded-md bg-amber-500/10 ring-1 ring-amber-500/30' : ''}`}
      data-testid={status === 'interrupted' ? 'interrupt-timeline-step' : undefined}
      style={{ animationDelay: `${index * 30}ms` }}
    >
      {/* GUI 接管披露：host 在本 run 首次直接驱动该 app 界面前挂的话，卡前常驻
          （直播与历史重放同渲染），与模型是否开口无关。 */}
      {disclosedApp && (
        <div
          className="mb-0.5 ml-4 whitespace-normal break-words text-xs leading-5 text-zinc-400"
          data-testid="gui-takeover-disclosure"
        >
          {t.guiTakeover.disclosure.replace('{app}', () => disclosedApp)}
        </div>
      )}
      {/* Main row: [StatusIndicator] [ToolName bold] [params muted] [inline file badge for Write] */}
      {!hideHeaderRow && (
      <div
        data-testid={`tool-call-row-${toolCall.name}`}
        role={canExpand ? 'button' : undefined}
        tabIndex={canExpand ? 0 : -1}
        aria-expanded={canExpand ? isExpanded : undefined}
        className={`group/row flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors ${
          status === 'interrupted'
            ? 'cursor-default text-xs text-zinc-500'
            : canExpand ? 'cursor-pointer hover:bg-zinc-800' : ''
        }`}
        onClick={canExpand ? toggleExpanded : undefined}
        onKeyDown={(event) => {
          if (!canExpand) return;
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleExpanded();
          }
        }}
      >
        {declined
          ? <span aria-hidden="true" className="w-4 shrink-0 text-center text-zinc-500">–</span>
          : waitingForStart
            ? <WaitingIndicator label={t.chat.delegationReceipt.waitingForStart} />
            : <StatusIndicator status={status} quietError={quietError} envWaiting={Boolean(envWaiting)} unconfirmedWarning={Boolean(delegationPresentation?.unconfirmedWrite)} />}
        {delegationPresentation
          ? <DelegationHeader presentation={delegationPresentation} />
          : <ToolHeader
              toolCall={displayToolCall}
              status={status}
              awaitingApproval={awaitingApproval}
              interruptionReason={interruptionReason}
              envWaitingTarget={envWaiting?.target}
              envWaitingLogin={envWaiting?.login}
              envWaitingRuntime={envWaiting?.isRuntime}
              handoffTask={terminal.handoffTask}
              showDetailName={canExpand && isExpanded}
              hideStatusLabel={Boolean(receipt) || status === 'error'}
            />}
        {receipt && !declined && (
          <ToolReceiptMeta receipt={receipt} />
        )}
        {!receipt && !isQuestion && !askUserRecord && status !== 'error' && toolCall.result && toolCall.result.metadata?.recovered !== true && !delegationPresentation && !(delegationTool && displayToolCall.result?.output === '') && toolCall.name !== 'list_session_candidates' && !isExpanded && !isBashTool(toolCall) && status !== 'interrupted' && !(mcpAppLink && mcpAppReady) && (
          <span className="min-w-0 max-w-[220px] shrink truncate text-xs text-zinc-500">
            <ResultSummary toolCall={displayToolCall} inline />
          </span>
        )}
        {statusCheckCount > 1 && (
          <span className="shrink-0 text-xs text-zinc-500" data-testid="task-status-check-count">
            {interpolatePlural(t.sessionTaskPresentation.checkedTimes, statusCheckCount)}
          </span>
        )}
      </div>
      )}

      {mcpAppLink && <div className="ml-6"><McpAppFrame toolCall={toolCall} link={mcpAppLink} onReadyChange={setMcpAppReady} /></div>}

      {terminal.handedOff && terminal.handedOffOutcome === 'failed' && terminal.handoffTask && (
        <div className="ml-6 mt-1 whitespace-normal break-words text-xs leading-5 text-badge-danger" data-testid="handoff-task-failure">
          {backgroundTaskFailureCopy(terminal.handoffTask, t)}
        </div>
      )}
      {!hideHeaderRow && status === 'error' && !terminal.handedOff && (!isExpanded || Boolean(receipt) || (toolCall.name !== 'Read' && toolCall.result?.userMessage === undefined)) && !delegationPresentation && (
        <div className="ml-6 mt-1 whitespace-normal break-words text-xs leading-5 text-zinc-400">
          {/* 直接用 humanizeToolFailureReason：它内部已经把顺序排好了（hostReason 登记表 →
              preflight → 其余结构化来源）。这里若先调 toolPreflightCopy 就等于把那个顺序绕过去，
              用户亲手点的拒绝会被渲染成「未能自动批准」，而同一屏上方的组头（走
              humanizeToolFailureReason）显示「审批被拒绝」——同一件事两处自相矛盾。 */}
          {humanizeToolFailureReason(toolCall, t)}
          {showRecoveredEdit && <span className="ml-2 text-badge-success">{t.deliveryExperience.recovered}</span>}
        </div>
      )}

      {/* 已恢复的 Edit 失败行（recovered ⇒ 非 error）的安静脚注：只有后续同一处编辑真成功时才展示；
          检索重试与系统关卡封口（bounced / skipped）虽降级为 recovered，但不是「后续修改已成功」。 */}
      {status !== 'error' && showRecoveredEdit && !delegationPresentation && (
        <div className="ml-6 mt-1 text-xs leading-5 text-badge-success" data-testid="tool-call-recovered-note">
          {t.deliveryExperience.recovered}
        </div>
      )}
      {getToolPreflightKind(toolCall) === 'question' && (
        <Button type="button" variant="secondary" size="sm" className="ml-6 mt-2"
          onClick={() => {
            const raw = toolCall.arguments?.questions;
            const questions = Array.isArray(raw) ? raw as Array<{ question?: string }> : [];
            const question = questions.map((item) => item?.question).filter(Boolean).join('\n');
            // 问题取不到就别灌——只剩前缀的模板对用户没有意义。
            if (question) neoUIActionRouter.fillComposer(t.deliveryExperience.continueDraft.replace('{question}', question));
          }}>{t.deliveryExperience.continueQuestion}</Button>
      )}

      {delegationPresentation && !declined && <DelegationReceipt presentation={delegationPresentation} />}

      <SubagentImagePreviews toolCall={toolCall} />

      {!delegationPresentation && actionPreview && (
        <BrowserComputerActionPreviewLine preview={actionPreview} />
      )}

      {workflowStagePreview && (
        <WorkflowStagePreview preview={workflowStagePreview} />
      )}

      {askUserRecord && (
        <AskUserQuestionRecordBlock record={askUserRecord} />
      )}

      {/* Bash inline output - when collapsed, show command output preview */}
      {backgroundShellLaunch && (
        <div className="ml-6 text-xs text-zinc-500">{t.backgroundPanel.shellTaskStarted}</div>
      )}
      {!backgroundShellLaunch && !isExpanded && isBashTool(toolCall) && toolCall.result && (
        <BashOutputPreview toolCall={displayToolCall} status={status} quietError={quietError} />
      )}

      {/* Expanded details - indented under tool name */}
      {declined && isExpanded && (
        <div className="ml-6 text-xs text-zinc-500">{t.chat.delegationReceipt.declinedDetail}</div>
      )}
      {!declined && !backgroundShellLaunch && isExpanded && receipt && (
        <ReceiptDetail
          receipt={receipt}
          toolCall={displayToolCall}
          highlightText={searchRevealed && searchReveal?.text ? searchReveal.text : undefined}
        />
      )}
      {!declined && !backgroundShellLaunch && !isQuestion && isExpanded && !receipt && (
        <div className="ml-6 animate-fadeIn">
          <ToolDetails
            toolCall={displayToolCall}
            compact={compact}
            mediaContext={{
              ...mediaContext,
              sessionId: mediaContext?.sessionId || currentSessionId || undefined,
            }}
          />
        </div>
      )}
    </div>
  );
}

function ToolReceiptMeta({ receipt }: { receipt: ToolReceiptPresentation }) {
  const { language, t } = useI18n();
  const sourceLabel = getHumanToolLabel({
    connector: receipt.connector,
    toolName: receipt.sourceTool,
    labels: t.receiptPresentation.humanToolLabels,
  });
  const time = new Date(receipt.createdAt).toLocaleTimeString(language === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <span
      className="min-w-0 max-w-[220px] shrink truncate text-right text-[10px] text-zinc-500"
      data-testid="tool-step-receipt-meta"
      title={`${receipt.status === 'failed' ? t.receiptPresentation.failed : t.receiptPresentation.succeeded} · ${sourceLabel} · ${time}`}
    >
      {receipt.status === 'failed' ? t.receiptPresentation.failed : t.receiptPresentation.succeeded} · {sourceLabel} · {time}
    </span>
  );
}

function ReceiptDetail({
  receipt,
  toolCall,
  highlightText,
}: {
  receipt: ToolReceiptPresentation;
  toolCall: ToolCall;
  highlightText?: string;
}) {
  const { t } = useI18n();
  const raw = toolCall.result?.userMessage === undefined
    ? receipt.detail || toolCall.result?.output || toolCall.result?.error
    : localizeToolUserMessage(toolCall.result.userMessage, t);
  const hideCreatedFilePrefix = toolCall.name === 'Write'
    && toolCall.result?.success === true
    && hasCompletenessIssues(toolCall.result.metadata);
  const displayRaw = typeof raw === 'string'
    ? replaceCompletenessWarningInOutput(
        toolCall.name,
        raw,
        toolCall.result?.metadata,
        t.rendererHumanPipe.toolDetails.completenessWarningNote,
        !hideCreatedFilePrefix,
      )
    : raw;
  if (!displayRaw) return null;
  const body = typeof displayRaw === 'string' ? displayRaw : JSON.stringify(displayRaw, null, 2);
  return (
    <pre
      className={`ml-6 mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border px-2.5 py-2 text-[11px] leading-relaxed animate-fadeIn ${
        receipt.status === 'failed'
          ? 'border-red-500/20 bg-red-500/[0.05] text-badge-danger/80'
          : 'border-white/[0.06] bg-black/15 text-zinc-400'
      }`}
      data-testid="tool-step-receipt-detail"
    >
      {highlightText ? renderSearchHighlightedText(body, highlightText) : body}
    </pre>
  );
}

interface WorkflowStagePreviewData {
  completedStages?: number;
  failedStages?: number;
  stages: Array<{
    name: string;
    role?: string;
    success?: boolean;
    duration?: number;
    toolsUsed: string[];
    toolPolicyMode?: string;
    error?: string;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

function buildWorkflowStagePreview(toolCall: ToolCall): WorkflowStagePreviewData | null {
  if (toolCall.name !== 'workflow_orchestrate') {
    return null;
  }

  const metadata = toolCall.result?.metadata;
  const rawStages = isRecord(metadata) && Array.isArray(metadata.stages)
    ? metadata.stages
    : [];
  const stages = rawStages
    .filter(isRecord)
    .map((stage) => {
      const toolPolicy = isRecord(stage.toolPolicy) ? stage.toolPolicy : undefined;
      return {
        name: asString(stage.name) || 'stage',
        role: asString(stage.role),
        success: asBoolean(stage.success),
        duration: asNumber(stage.duration),
        toolsUsed: asStringArray(stage.toolsUsed),
        toolPolicyMode: asString(toolPolicy?.mode),
        error: asString(stage.error),
      };
    });

  if (stages.length === 0) {
    return null;
  }

  return {
    completedStages: asNumber(metadata?.completedStages),
    failedStages: asNumber(metadata?.failedStages),
    stages,
  };
}

function formatWorkflowDuration(duration: number | undefined, t: Translations): string | null {
  if (duration === undefined) {
    return null;
  }
  if (duration < 1000) {
    return interpolate(t.toolResultSummary.workflowDurationMs, { ms: duration });
  }
  return interpolate(t.toolResultSummary.workflowDurationSec, { s: (duration / 1000).toFixed(1) });
}

function formatWorkflowPolicy(
  mode: string | undefined,
  copy: Translations['rendererHumanPipe']['workflowPreview'],
): string | null {
  switch (mode) {
    case 'none':
      return copy.policies.none;
    case 'readonly':
      return copy.policies.readonly;
    case 'allowlist':
      return copy.policies.allowlist;
    case 'inherit':
      return null;
    default:
      return null;
  }
}

function humanizeWorkflowTool(
  toolName: string,
  t: Translations,
  copy: Translations['rendererHumanPipe']['workflowPreview'],
): string {
  const label = humanizeToolStep(toolName, undefined, t);
  return label.includes(toolName) ? copy.genericTool : label;
}

const WorkflowStageError: React.FC<{ error: string }> = ({ error }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const copy = t.rendererHumanPipe.workflowPreview;
  const humanError = humanizeToolError(error, undefined, t);
  return (
    <div className="ml-9 break-words text-badge-danger">
      <div>{humanError?.summary ?? copy.errorSummary}</div>
      <div className="text-[10px] text-badge-danger/70">{humanError?.detail ?? copy.errorDetail}</div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="mt-0.5 h-auto px-1 py-0.5 text-[10px] font-normal text-zinc-300 hover:text-zinc-100"
      >
        {expanded ? t.systemError.hideDetails : copy.viewRawError}
      </Button>
      {expanded && (
        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-zinc-700/60 bg-surface p-2 text-[10px] text-zinc-200">
          {error}
        </pre>
      )}
    </div>
  );
};

const WorkflowStagePreview: React.FC<{ preview: WorkflowStagePreviewData }> = ({ preview }) => {
  const { t } = useI18n();
  const copy = t.rendererHumanPipe.workflowPreview;
  const completed = preview.completedStages ?? preview.stages.filter((stage) => stage.success !== false).length;
  const failed = preview.failedStages ?? preview.stages.filter((stage) => stage.success === false).length;
  const total = preview.stages.length;
  const showSummary = total > 1;

  return (
    <div className="ml-6 mt-1 mb-0.5 space-y-1 text-xs text-zinc-500">
      {showSummary && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={failed > 0 ? 'text-badge-warning' : 'text-zinc-400'}>
            {interpolatePlural(copy.agents, total)}
          </span>
          <span>{copy.completed.replace('{completed}', String(completed)).replace('{total}', String(total))}</span>
          {failed > 0 && (
            <span className="text-badge-danger">{copy.failed.replace('{count}', String(failed))}</span>
          )}
        </div>
      )}
      <div className="space-y-0.5">
        {preview.stages.map((stage, index) => {
          const policy = formatWorkflowPolicy(stage.toolPolicyMode, copy);
          const duration = formatWorkflowDuration(stage.duration, t);
          const tools = stage.toolsUsed.length > 0
            ? [...new Set(stage.toolsUsed.map((toolName) => humanizeWorkflowTool(toolName, t, copy)))].join(t.toolStepHumanize.listSeparator)
            : null;
          return (
            <div
              key={`${stage.name}-${stage.role || 'stage'}`}
              className="space-y-0.5"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className={stage.success === false ? 'text-badge-danger' : 'text-badge-success'}>
                  {stage.success === false ? '✗' : '↳'}
                </span>
                <span className="text-zinc-500">{index + 1}.</span>
                <span className="text-zinc-300">{copy.step.replace('{count}', String(index + 1))}</span>
                {policy && (
                  <span className={stage.toolPolicyMode === 'readonly' ? 'text-badge-success' : 'text-zinc-500'}>
                    {policy}
                  </span>
                )}
                {tools && <span className="truncate">{copy.usedTools.replace('{tools}', tools)}</span>}
                {duration && <span>{duration}</span>}
              </div>
              {stage.error && <WorkflowStageError error={stage.error} />}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// G2：AskUserQuestion 问答记录块默认收成一行，展开后复用原有逐题 Q&A 结构。
const AskUserQuestionRecordBlock: React.FC<{ record: AskUserQuestionRecord }> = ({ record }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const declinedLine = `${t.userQuestion.declinedRecord}${record.declineReason ? t.toolOutputCopy.declineReason.replace('{reason}', () => record.declineReason ?? '') : ''}`;
  const summary = record.kind === 'answered'
    ? t.userQuestion.answeredSummary(record.items.length)
    : declinedLine;
  return (
    <div className="ml-6 mt-1 mb-0.5 text-xs" data-testid="ask-user-question-record">
      <button /* ds-allow:button: 整行摘要是展开/收起开关（图标+动态摘要复合内容） */
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex max-w-full items-center gap-1.5 rounded border border-zinc-800 bg-white/[0.03] px-2 py-1 text-left text-zinc-400 hover:border-zinc-700 hover:text-zinc-300"
      >
        {expanded
          ? <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
          : <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />}
        <span className="truncate">
          <span className={record.kind === 'answered' ? 'text-badge-info' : ''}>{summary}</span>
          {' · '}{expanded ? t.userQuestion.collapseRecord : t.userQuestion.expandRecord}
        </span>
      </button>
      {expanded && (
        <div className="mt-1 space-y-1" data-testid="ask-user-question-record-details">
          {record.items.map((item, index) => (
            <div key={item.header} className="space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="shrink-0 rounded bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-500">
                  {item.header}
                </span>
                <span className="min-w-0 break-words text-zinc-400">{item.question}</span>
              </div>
              <div className="ml-2 break-words whitespace-pre-wrap text-zinc-300">
                {record.kind === 'declined' ? (index === 0 ? declinedLine : null) : item.answer}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

function getActionPreviewRiskClass(risk: BrowserComputerActionPreview['risk']): string {
  switch (risk) {
    case 'read':
      return 'text-badge-success';
    case 'browser_action':
      return 'text-badge-info';
    case 'desktop_input':
      return 'text-badge-warning';
    default:
      return 'text-zinc-400';
  }
}

function BrowserComputerActionPreviewLine({ preview }: { preview: BrowserComputerActionPreview }) {
  const { t } = useI18n();
  return (
    <div className="ml-6 mt-0.5 mb-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
      <span className="text-zinc-600">{t.toolDisplay.action}</span>
      <span className="text-zinc-300">{preview.summary}</span>
      {preview.target && (
        <>
          <span className="text-zinc-700">→</span>
          <span className="max-w-[320px] truncate font-mono" title={preview.target}>{preview.target}</span>
        </>
      )}
      <span className={getActionPreviewRiskClass(preview.risk)}>{preview.riskLabel}</span>
    </div>
  );
}

// ============================================================================
// Bash Output Preview - inline output when Bash is collapsed
// Pending: last 5 lines (streaming feel)
// Completed: first 20 lines + "...+N lines" if truncated
// ============================================================================

const ANSI_ESCAPE_PATTERN = new RegExp(
  String.raw`\u001b\[[0-9;]*[a-zA-Z]|\u001b\].*?\u0007|\u001b\[[?]?[0-9;]*[a-zA-Z]`,
  'g',
);

function isBashTool(toolCall: ToolCall): boolean {
  return toolCall.name === 'Bash' || toolCall.name === 'bash';
}

function stripAnsi(str: string): string {
  if (typeof str !== 'string') return str;
  return str.replace(ANSI_ESCAPE_PATTERN, '');
}

function BashOutputPreview({ toolCall, status, quietError }: { toolCall: ToolCall; status: ToolStatus; quietError?: boolean }) {
  const { t, language } = useI18n();
  const output = toolCall.result?.output;
  if (!output || typeof output !== 'string') return null;

  const cleaned = stripAnsi(output).trim();
  if (!cleaned) return null;

  const isPending = status === 'pending';
  const { displayLines } = computeBashPreviewLines(cleaned, isPending);
  const isError = toolCall.result && !toolCall.result.success && !quietError;
  // 折叠的命令行原先只画输出预览，ls 超过 5 项时的计数摘要到不了屏幕上。
  const command = String(toolCall.arguments?.command || '');
  const summary = /^ls(\s|$)/.test(command) ? summarizeTool(toolCall, t, language) : null;
  const echoed = cleaned.split('\n').filter((line) => line.trim().length > 0).join(', ');
  const countLabel = summary && summary !== echoed ? summary : null;

  return (
    <div className="ml-6 mt-0.5 mb-0.5">
      {countLabel && <div className="text-xs text-zinc-500">{countLabel}</div>}
      <pre
        className={`text-xs font-mono leading-relaxed overflow-x-auto scrollbar-hidden whitespace-pre-wrap break-words ${
          isError ? 'text-badge-danger/80' : 'text-zinc-500'
        }`}
      >
        {displayLines.join('\n')}
      </pre>
    </div>
  );
}
