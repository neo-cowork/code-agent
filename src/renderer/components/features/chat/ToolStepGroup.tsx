import { declinedTaskName } from './MessageBubble/ToolCallDisplay/delegationPresentation';
import { CalendarDeleteUndo, canUndoCalendarDelete } from './MessageBubble/ToolCallDisplay/CalendarDeleteUndo';
import { SubagentImagePreviews } from './MessageBubble/ToolCallDisplay/SubagentImagePreviews';
import { McpAppFrame, readMcpAppLink } from './MessageBubble/ToolCallDisplay/McpAppFrame';
import { backgroundTaskFailureCopy } from '../../../utils/agentFailureCopy';
import {
  describeHelperFailureReasons,
  describeHelperOutcomes,
  describeHelperStepCap,
  readHelperOutcomes,
} from '../../../utils/helperOutcomeCopy';
import { getToolPreflightKind, toolPreflightCopy } from '../../../utils/toolPreflightPresentation';
// ============================================================================
// ToolStepGroup - 把相邻的工具调用折成一行 "Explored 2 files, 2 lists"
// 默认折叠，点击展开显示原 ToolCallDisplay 列表
// ============================================================================

import React, { useEffect, useState, useMemo, useRef } from 'react';
import { ChevronRight, ChevronDown, RotateCcw } from 'lucide-react';
import type { TraceNode } from '@shared/contract/trace';
import type { TurnArtifactOwnershipItem } from '@shared/contract/turnTimeline';
import type { PermissionRequest, ToolCall, ToolLiveOutput, ToolStepStatus } from '@shared/contract';
import { findConnectorIdForToolName } from '@shared/contract/workbenchTools';
import {
  ToolCallDisplay,
  type ToolReceiptPresentation,
} from './MessageBubble/ToolCallDisplay/index';
import { computeBashPreviewLines } from './MessageBubble/ToolCallDisplay/bashOutputPreview';
import {
  classifyToolName,
  humanizeToolGroupLabel,
  humanizeToolStep,
  humanizeApprovedToolAction,
  classifyToolCall,
  parseDelegateSessionReceipt,
  isInternalStreamTool,
} from '../../../utils/humanizeToolStep';
import {
  formatToolDuration,
  humanizeToolFailureReason,
  isAutoLoadedRetry,
  isEscalatedToolError,
} from '../../../utils/toolExecutionPresentation';
import { useI18n } from '../../../hooks/useI18n';
import { getDeferredContentStyle } from '../../../utils/turnContentVisibility';
import { findPendingPlanApproval, getPlanApprovalRecord } from '../../../utils/planApprovalView';
import { PlanApprovalEvidence } from '../../PlanApprovalCard';
import { isDelegationTool } from '../../../utils/agentActivity';
import { getHumanToolLabel } from '../../../utils/toolHumanLabel';
import { computerStepLabelArgs } from '../../../utils/computerStepApp';
import { useSearchToolReveal } from './searchToolReveal';
import { buildToolStatusLineCopy, envWaitingStepText } from '../../../utils/toolStatusLinePresentation';
import { resolveStreamInterruptionOutcomeKey } from '../../../i18n/outcomeWords';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useMessageActionStore } from '../../../stores/messageActionStore';
import { Button } from '../../primitives/Button';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { finalizeSessionTaskStatus } from '../../../utils/sessionTaskStatusFinalize';
import { readSessionTask } from '../../../utils/sessionTaskPresentation';
import { foldSessionTaskStatus, foldTurnSessionTaskStatus } from '../../../utils/foldSessionTaskStatus';
import { useApprovalPresentation, useToolCallTerminalResolver } from '../../../hooks/useToolCallTerminalResolver';
import { traceTerminalToolCall } from '../../../utils/toolCallTerminalState';
import { useEnvParkedStep } from '../../../hooks/useEnvParkedTarget';
import { supersededEnvParkedCalls } from '../../../utils/envParkedTurn';
import { resolveRecoveryInterruptionReason } from '../../../utils/streamRecoveryMessage';
import { interpolatePlural } from '../../../i18n/interpolate';

interface ToolStepGroupProps {
  nodes: TraceNode[];
  /** Full turn context: a permission card or assistant text can separate continuation groups. */
  turnNodes?: TraceNode[];
  sessionId?: string;
  /** Streaming turn: default expanded so user sees live progress */
  defaultExpanded?: boolean;
  /** ADR-043：turn 仍在流式输出中——驱动中间档（Truncated）的自动展示 */
  isStreamingTurn?: boolean;
  /** 由 TurnCard 按 sourceNodeId 归并到本组的外部执行回执。 */
  receipts?: TurnArtifactOwnershipItem[];
  receiptTimestamp?: number;
}

const EMPTY_RESOLVED_PERMISSION_REQUESTS: PermissionRequest[] = [];

export const ToolStepGroup: React.FC<ToolStepGroupProps> = ({
  nodes: sourceNodes,
  turnNodes = sourceNodes,
  sessionId,
  defaultExpanded = false,
  isStreamingTurn = false,
  receipts = [],
  receiptTimestamp,
}) => {
  const { t } = useI18n();
  const supersededCalls = useMemo(() => isStreamingTurn ? new Set<string>() : supersededEnvParkedCalls(turnNodes), [turnNodes, isStreamingTurn]);
  // Filter before deriving both the heading and the expandable rows of a mixed group.
  const filteredNodes = useMemo(() => sourceNodes.filter(node =>
    !supersededCalls.has(node.toolCall?.id ?? '') && !isInternalStreamTool(node.toolCall?.name ?? '')
  ).map((node) => {
    const tc = node.toolCall;
    if (!tc || getToolPreflightKind({ name: tc.name, result: tc.result === undefined ? undefined : {
      toolCallId: tc.id, success: tc.success ?? true, output: tc.result, metadata: tc.metadata,
    } }) !== 'question') return node;
    return { ...node, toolCall: { ...tc, success: false } };
  }), [sourceNodes, supersededCalls]);
  const sendPrompt = useMessageActionStore((state) => state.sendPrompt);
  const resolvedPermissionRequests = useAppStore((state) => (
    sessionId ? state.resolvedPermissionRequests?.[sessionId] : undefined
  )) ?? EMPTY_RESOLVED_PERMISSION_REQUESTS;
  const sessionProcessing = useAppStore(state => Boolean(sessionId && state.processingSessionIds.has(sessionId)));
  const sessionLive = isStreamingTurn || sessionProcessing;
  const nodes = useApprovalPresentation(sessionId, sessionLive, filteredNodes);
  const terminalCalls = useMemo(() => nodes.flatMap(node => node.toolCall
    ? [{ node, toolCall: traceTerminalToolCall(node.toolCall), agentId: node.metadata?.agentTeam?.agentId }] : []), [nodes]);
  const resolveToolCallTerminalState = useToolCallTerminalResolver(sessionId, terminalCalls);
  const terminalById = useMemo(() => new Map(terminalCalls.map(({ node, toolCall, agentId }) => [toolCall.id,
    resolveToolCallTerminalState(toolCall, resolveRecoveryInterruptionReason(node.metadata, sessionLive),
      agentId, sessionLive)] as const)), [terminalCalls, resolveToolCallTerminalState, sessionLive]);
  const streamVisibleNodes = useMemo(
    () => nodes.filter(n => terminalById.get(n.toolCall?.id ?? '')?.state !== 'hidden'),
    [nodes, terminalById],
  );
  const envParkedStep = useEnvParkedStep(sessionId);
  const label = useMemo(() => {
    if (streamVisibleNodes.length === 0) return '';
    const declinedLabel = (tc: NonNullable<TraceNode['toolCall']>) => {
      const name = tc.success && declinedTaskName(tc.name, tc.metadata);
      return name ? t.chat.delegationReceipt.headlines.declined.replace('{name}', () => name) : undefined;
    };
    if (streamVisibleNodes.length === 1) {
      const tc = streamVisibleNodes[0].toolCall;
      if (tc) {
        const declined = declinedLabel(tc);
        if (declined) return declined;
        const connectorId = findConnectorIdForToolName(tc.name);
        const terminal = terminalById.get(tc.id);
        if (!terminal) return '';
        // 陈旧未完成（会话已离线）：与展开行同一句中断文案（buildToolStatusLineCopy
        // 就是 ToolHeader 渲染 interrupted 态用的那个装配器），不进进行时词表。
        // 中断行自带动作（连接器名已在动作里），不再另加连接器前缀——否则成了
        // 「日历 · 已中断 · 日历 · 查询日程未成功」（N-FIX-STEP-HEADER-AND-STOPPED-ROW-REPEAT）。
        if (terminal.state === 'interrupted') {
          return buildToolStatusLineCopy({
            status: 'interrupted',
            toolCall: {
              name: tc.name,
              arguments: tc.args,
              shortDescription: tc.shortDescription,
              stepLabel: tc.stepLabel,
            },
            envWaitingTarget: envParkedStep?.toolCallId === tc.id ? envParkedStep.target : undefined,
            envWaitingLogin: envParkedStep?.toolCallId === tc.id ? envParkedStep.login : undefined,
            envWaitingRuntime: envParkedStep?.toolCallId === tc.id ? envParkedStep.isRuntime : undefined,
          }, t).line;
        }
        const stepStatus = terminal.neverRun ? 'failed' : terminal.stepStatus;
        const preflight = toolPreflightCopy({ name: tc.name, arguments: tc.args, result: tc.result === undefined ? undefined : {
          toolCallId: tc.id, success: tc.success ?? true, error: tc.success === false ? tc.result : undefined, output: tc.result,
          metadata: tc.recovered ? { ...tc.metadata, recovered: true } : tc.metadata,
        } }, t);
        const step = preflight?.action ?? humanizeToolStep(
          tc.name,
          computerStepLabelArgs(tc, tc.args as Record<string, unknown> | undefined, stepStatus === 'running'),
          t,
          tc.shortDescription,
          stepStatus,
          tc.stepLabel,
          { notRun: terminal.notRun, skipped: terminal.skipped, handedOff: terminal.handedOff, handoffTask: terminal.handoffTask, helperOutcomes: readHelperOutcomes(tc.metadata), connectorPrefixRendered: Boolean(connectorId), delegationReceipt: tc.name === 'delegate_session'
            ? parseDelegateSessionReceipt({ success: tc.success, output: tc.result, metadata: tc.metadata }) : undefined, resultMetadata: tc.metadata },
        );
        if (!connectorId) return step;
        const connector = getHumanToolLabel({
          toolName: tc.name,
          labels: t.receiptPresentation.humanToolLabels,
        });
        return `${connector} · ${step}`;
      }
    }
    const names = streamVisibleNodes.flatMap((node) => node.toolCall ? [node.toolCall.name] : []);
    const connectorIds = new Set(names.map(findConnectorIdForToolName).filter(Boolean));
    if (connectorIds.size === 1 && names.every((name) => findConnectorIdForToolName(name))
      && streamVisibleNodes.every((node) => node.toolCall?.success === true)) {
      const connector = getHumanToolLabel({ toolName: names[0], labels: t.receiptPresentation.humanToolLabels });
      return `${connector} · ${t.toolGroup.executedSteps.replace('{count}', String(names.length))}`;
    }
    const byStatus = new Map<ToolStepStatus, string[]>();
    const helperOutcomeLabels: string[] = [];
    let blockedCommands = 0;
    let blockedSteps = 0;
    let skippedBash = 0;
    let skippedSteps = 0;
    let staleUnfinished = 0;
    const notRunNames: string[] = [];
    let envWaiting: { target: string; login: boolean; isRuntime: boolean } | undefined;
    for (const node of streamVisibleNodes) {
      const tc = node.toolCall;
      if (!tc) continue;
      const declined = declinedLabel(tc);
      if (declined) {
        helperOutcomeLabels.push(declined);
        continue;
      }
      // recovered 可以让整组安静收口，但不能把未执行的步骤计入已完成次数。
      const terminal = terminalById.get(tc.id);
      if (terminal?.neverRun) {
        if (classifyToolName(tc.name) === 'bash') skippedBash += 1;
        else skippedSteps += 1;
        continue;
      }
      // 只有交接回执时不能声称运行过。已有后台任务记录的调用仍按任务状态汇总。
      if (terminal?.handedOffOutcome === 'neutral') {
        helperOutcomeLabels.push(t.toolStepHumanize.handedOffStep);
        continue;
      }
      // 自动加载重试和已恢复的失败是良性/已收尾状态：**不按失败计**，但**仍要计数**。
      //  · 不按失败计——否则组状态是 ok（无红点、无原因行），组头却写「…未成功」，
      //    正好是 status 那边注释要防的「把成功的一轮演成翻车」。
      //  · 仍要计数——直接 continue 会让「WebSearch 失败 → WebFetch 失败 → 模型给出答案」
      //    这种整组都被过滤的情形 label 变成空串，撞上下面 `!label` 的守卫，整个工具组
      //    从时间线上消失，用户连「搜索发生过」都不知道。
      const benign = isAutoLoadedRetry(tc.metadata) || (tc.recovered && !terminal?.handedOff);
      const preflight = benign ? null : getToolPreflightKind({ name: tc.name, result: tc.result === undefined ? undefined : {
        toolCallId: tc.id, success: tc.success ?? true, error: tc.success === false ? tc.result : undefined, output: tc.result, metadata: tc.metadata,
      } });
      if (preflight) {
        if (classifyToolName(tc.name) === 'bash') blockedCommands += 1;
        else blockedSteps += 1;
        continue;
      }
      // 陈旧未完成（会话已离线）：不进进行时/未成功词表，统一用展开行同源的
      // 中断结局词收口（多步组没有逐条人话行，只报结局词，明细展开可看）。
      if (terminal?.state === 'interrupted') {
        if (envParkedStep?.toolCallId === tc.id) envWaiting = { target: envParkedStep.target, login: envParkedStep.login, isRuntime: envParkedStep.isRuntime };
        else staleUnfinished += 1;
        continue;
      }
      const stepStatus = benign
        ? 'completed'
        : terminal?.stepStatus ?? 'completed';
      const notRun = !benign && Boolean(terminal?.notRun);
      if (stepStatus === 'failed' && !notRun && tc.name === 'spawn_agent') {
        const helperOutcomes = readHelperOutcomes(tc.metadata);
        const helperLabel = helperOutcomes ? describeHelperOutcomes(helperOutcomes, t) : null;
        if (helperLabel) {
          helperOutcomeLabels.push(helperLabel);
          continue;
        }
      }
      byStatus.set(stepStatus, [...(byStatus.get(stepStatus) ?? []), tc.name]);
      if (notRun) notRunNames.push(tc.name);
    }
    if (!skippedSteps && skippedBash && !byStatus.has('completed')) byStatus.set('completed', []);
    const summarize = (names: string[], stepStatus: ToolStepStatus, notRun = false, skipped = 0) => {
      const activityNames = names.filter(name => classifyToolName(name) !== 'taskStatus');
      const query = names.find(name => classifyToolName(name) === 'taskStatus');
      return [
        humanizeToolGroupLabel(activityNames, t, stepStatus, notRun, skipped),
        query ? humanizeToolStep(query, undefined, t, undefined, stepStatus, undefined, { notRun }) : '',
      ].filter(Boolean).join(t.deliveryExperience.labelSeparator);
    };
    return [
      ...Array.from(byStatus, ([stepStatus, names]) => {
        if (stepStatus === 'completed') return summarize(names, stepStatus, false, skippedSteps ? 0 : skippedBash);
        if (stepStatus !== 'failed' || notRunNames.length === 0) return summarize(names, stepStatus);
        const rest = [...names];
        for (const name of notRunNames) rest.splice(rest.indexOf(name), 1);
        return [summarize(notRunNames, 'failed', true), summarize(rest, 'failed')]
          .filter(Boolean).join(t.deliveryExperience.labelSeparator);
      }),
      skippedSteps ? interpolatePlural(t.toolStepHumanize.skippedCount, skippedSteps + skippedBash) : '',
      ...helperOutcomeLabels,
      staleUnfinished ? t.outcomeWords[resolveStreamInterruptionOutcomeKey(undefined)].timeline.label : '',
      envWaiting ? (envWaiting.isRuntime ? t.durableStopped.envPreparingStep.replace('{target}', envWaiting.target) : envWaitingStepText(t, envWaiting.target, envWaiting.login)) : '',
      blockedCommands ? interpolatePlural(t.deliveryExperience.blockedCommands, blockedCommands) : '',
      blockedSteps ? interpolatePlural(t.deliveryExperience.blockedSteps, blockedSteps) : '',
    ].filter(Boolean).join(t.deliveryExperience.labelSeparator);
  }, [terminalById, streamVisibleNodes, t, envParkedStep]);

  const status = useMemo<'pending-approval' | 'streaming' | 'partial' | 'error' | 'ok'>(() => {
    let hasError = false;
    let hasSuccess = false;
    let hasRunning = false;
    for (const n of nodes) {
      const tc = n.toolCall;
      if (!tc) continue;
      // 自动加载重试 + 已恢复的失败都是良性/已收尾状态，不参与组状态判定
      // （否则组会卡 error/partial、顶红、一直展开，把成功的一轮演成翻车）。
      const terminal = terminalById.get(tc.id);
      if (isAutoLoadedRetry(tc.metadata) || (tc.recovered && !terminal?.handedOff)) continue;
      if (!terminal) continue;
      if (terminal.stepStatus === 'pending-approval') return 'pending-approval';
      if (terminal.state === 'running') hasRunning = true;
      if (terminal.state === 'failed') hasError = true;
      if (terminal.state === 'completed' || terminal.state === 'hidden') hasSuccess = true;
    }
    if (hasError && (hasSuccess || hasRunning)) return 'partial';
    if (hasError) return 'error';
    return hasRunning ? 'streaming' : 'ok';
  }, [nodes, terminalById]);

  // 构造 ToolCallDisplay 需要的 ToolCall 对象
  const toolCalls = useMemo<ToolCall[]>(() => {
    return nodes
      .map((n) => {
        if (!n.toolCall) return null;
        if (terminalById.get(n.toolCall.id)?.state === 'hidden') return null;
        return traceTerminalToolCall(n.toolCall);
      })
      .filter((x): x is ToolCall => !!x);
  }, [nodes, terminalById]);
  const turnStatusFold = useMemo(() => foldTurnSessionTaskStatus(turnNodes), [turnNodes]);
  const toolCallGroups = useMemo(() => {
    const groups: ReturnType<typeof foldSessionTaskStatus> = [];
    let visible: ToolCall[] = [];
    for (const { toolCall } of terminalCalls) {
      if (terminalById.get(toolCall.id)?.state === 'hidden') {
        if (toolCall.name === 'task_status') {
          groups.push(...foldSessionTaskStatus(visible));
          visible = [];
        }
      } else {
        visible.push(toolCall);
      }
    }
    groups.push(...foldSessionTaskStatus(visible));
    return groups.map((group) => {
      const turnCount = turnStatusFold.countsByCallId.get(group.toolCall.id);
      return turnCount !== undefined && turnCount > group.count
        ? { ...group, count: turnCount }
        : group;
    });
  }, [terminalCalls, terminalById, turnStatusFold]);
  const receiptCacheRef = useRef(new Map<string, ToolReceiptPresentation>());
  const receiptByToolCallId = (() => {
    const liveToolCallIds = new Set(toolCalls.map((toolCall) => toolCall.id));
    for (const cachedToolCallId of receiptCacheRef.current.keys()) {
      if (!liveToolCallIds.has(cachedToolCallId)) receiptCacheRef.current.delete(cachedToolCallId);
    }
    for (const item of receipts) {
      const receipt = item.receipt;
      if (!receipt || receipt.status === 'handed_off' || !item.sourceNodeId) continue;
      const node = nodes.find((candidate) => candidate.id === item.sourceNodeId);
      const toolCallId = node?.toolCall?.id;
      if (!toolCallId) continue;
      receiptCacheRef.current.set(toolCallId, {
        status: receipt.status,
        detail: receipt.detail,
        sourceTool: receipt.sourceTool,
        connector: receipt.connector,
        createdAt: receiptTimestamp ?? node.timestamp,
      });
    }
    return new Map(receiptCacheRef.current);
  })();
  const interruptedNode = useMemo(
    () => nodes.find((node) => Boolean(
      node.toolCall
      && resolveRecoveryInterruptionReason(node.metadata, sessionLive),
    )),
    [nodes, sessionLive],
  );
  const permissionEvidence = useMemo(() => resolvedPermissionRequests.flatMap((request) => {
    if (!request.parentToolUseId) return [];
    const node = nodes.find((candidate) => candidate.toolCall?.id === request.parentToolUseId);
    const toolCall = node?.toolCall;
    if (!toolCall) return [];

    const p = t.decisionCard.permission;
    const requestDetails = request.details as Record<string, unknown>;
    const denied = request.decision === 'deny' || request.decision === 'never';
    const deniedOnce = request.decision === 'deny';
    const timedOut = request.decision === 'timeout';
    const superseded = request.decision === 'superseded';
    const statusLabel = superseded
      ? `${p.settledSuperseded} · ${p.settledSupersededHint}`
      : timedOut ? p.settledTimeout : denied ? p.settledDenied : p.settledAllowed;
    // 批了但没成功（失败或还没结果）：回执只说批准了什么，不用完成时；结论由失败行给一次。
    const humanizedStep = denied || timedOut || toolCall.success === true
      ? humanizeToolStep(
        request.tool,
        requestDetails,
        t,
        toolCall.shortDescription,
        denied || timedOut ? 'failed' : 'completed',
        toolCall.stepLabel,
        { resultMetadata: toolCall.metadata },
      )
      : humanizeApprovedToolAction(request.tool, requestDetails, t, toolCall.stepLabel);
    // Only connector identity supplements a specific action; a generic tool
    // label would duplicate (and can contradict) the action in the receipt.
    const connectorLabel = findConnectorIdForToolName(request.tool) ? getHumanToolLabel({
      toolName: request.tool,
      labels: t.receiptPresentation.humanToolLabels,
    }) : undefined;
    const subject = typeof requestDetails.subject === 'string' ? requestDetails.subject.trim() : '';
    const stepLabel = request.tool === 'tmeetMeetingCreate'
      ? `${p.writeback.tmeetCreateTitle}${subject ? ` ${subject}` : ''}`
      : connectorLabel && connectorLabel !== request.tool && !humanizedStep.includes(connectorLabel)
        ? `${connectorLabel} · ${humanizedStep}`
        : humanizedStep;
    const details = redactCredentialText(JSON.stringify(request.details, null, 2));

    const allowed = !denied && !timedOut && !superseded;
    return [{ request, statusLabel, stepLabel, details, timedOut, denied, deniedOnce, nodeIndex: nodes.indexOf(node), foldKey: allowed && request.tool === 'ExcelAutomate' ? `${request.tool}:${classifyToolCall(request.tool, requestDetails)}` : null }];
  }), [nodes, resolvedPermissionRequests, t]);
  // 连续、同工具同步骤类的「你已允许」折成一行带次数；拒绝 / 超时 / 被顶替从不折叠。
  const permissionEvidenceRows = useMemo(() => permissionEvidence.reduce<Array<typeof permissionEvidence[number] & { count: number }>>((rows, item) => {
    const last = rows[rows.length - 1];
    if (last && item.foldKey && last.foldKey === item.foldKey && last.nodeIndex + last.count === item.nodeIndex) {
      last.count += 1;
      last.details = `${last.details}\n${item.details}`;
      return rows;
    }
    rows.push({ ...item, count: 1 });
    return rows;
  }, []), [permissionEvidence]);
  // 来自本组里一条已解析的 PermissionRequest——真的「有人/有界面做了这个决定」。
  // 只有它才可以抢在 failureReason 之前：仅凭 metadata.failureCode 的那种猜测（很可能是
  // CLI auto 档 fail-closed、从没到过人眼）由 humanizeToolFailureReason / preflight
  // 分类得更准，不该顶掉逐 toolCall 的原因。
  // （原先还挂了一档 toolFailureCode 兜底，已删：它不可达——那一行只在 status 为
  //   partial/error 时渲染，而那两种状态成立就必然存在 success===false 的 toolCall，
  //   failureReason 于是必非空，永远轮不到那一档。）
  const permissionRequestReason = permissionEvidence.some(({ deniedOnce }) => deniedOnce)
    ? t.decisionCard.permission.deniedReasonWithNextStep
      .replace('{reason}', t.outcomeWords['failed-approval-denied'].timeline.reason)
      .replace('{nextStep}', t.decisionCard.permission.deniedNextStep)
    : permissionEvidence.some(({ denied }) => denied)
      ? t.outcomeWords['failed-approval-denied'].timeline.reason
      : permissionEvidence.some(({ timedOut }) => timedOut)
        ? t.outcomeWords['failed-timeout'].timeline.reason
        : null;
  const planApproval = useMemo(
    () => toolCalls.map(getPlanApprovalRecord).find((record) => record !== null) ?? null,
    [toolCalls],
  );
  // 待决交互卡槽一次只挂最新一张可决定的卡（ChatView 的 findPendingPlanApproval 同款
  // 计算）：被更新的 pending/failed 顶替的旧 failed 卡没有任何表面接管——无交互卡也
  // 无存证条，整条从聊天里消失。用它判「这张 failed 卡归谁」。组里没有 failed 计划卡
  // 时选择器 O(1) 返回，不随每次 store 更新扫全量消息。
  const pendingPlanApprovalToolCallId = useSessionStore((state) => (
    planApproval?.status === 'failed'
      ? findPendingPlanApproval(state.messages, state.currentSessionId)?.toolCallId ?? null
      : null
  ));

  // 组里是否存在需要用户介入的失败（鉴权失效/额度耗尽/限流），而非 agent 试错的
  // 探索性失败（工具未安装、非零退出码、反爬墙/限流类瞬态噪音等未分类错误）。
  // 产品拍板（正式推翻旧的"除纯网络抓取组外一律强制展开"设计）：只有需要用户介入
  // 的失败才默认展开+醒目；探索性失败一律默认折叠成一行，跟成功行视觉权重接近——
  // 折叠态下点开仍能看到完整的脱敏恢复步骤/成败明细，信息不丢，只是不强制摊开。
  const hasEscalatedError = useMemo(
    () => toolCalls.some((tc) => isEscalatedToolError(tc)),
    [toolCalls],
  );
  const forceExpandOnFailure = (status === 'error' || status === 'partial') && hasEscalatedError;
  const [expanded, setExpanded] = useState(defaultExpanded || forceExpandOnFailure || Boolean(interruptedNode));
  // 用户手动点过展开/收起后冻结自动档，不再被流式中间档/流式收尾自动切换抢走（ADR-043 决策 2/3）。
  const [userToggled, setUserToggled] = useState(false);
  useEffect(() => {
    if (forceExpandOnFailure) {
      setExpanded(true);
    }
  }, [forceExpandOnFailure]);

  // 正在运行的那一步 = 组内最后一个还没有 result 的 toolCall（真实"在跑"信号，
  // 不是 tc._streaming 参数流标记——同一工具参数流完时 result 仍未到位也算在跑）。
  const runningToolCall = useMemo<ToolCall | null>(() => {
    for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
      if (terminalById.get(toolCalls[i].id)?.state === 'running') return toolCalls[i];
    }
    return null;
  }, [toolCalls, terminalById]);
  const completedStepsCount = useMemo(
    () => toolCalls.filter((tc) => {
      const terminal = terminalById.get(tc.id);
      return terminal?.state === 'completed' && !terminal.neverRun && terminal.handedOffOutcome !== 'neutral';
    }).length,
    [toolCalls, terminalById],
  );
  const isFailureStatus = status === 'error' || status === 'partial';
  const needsUserActionShell = isFailureStatus && hasEscalatedError;
  const searchReveal = useSearchToolReveal();
  const hasSearchReveal = Boolean(searchReveal && toolCalls.some((tc) => tc.id === searchReveal.toolCallId));
  // 三态档位（ADR-043）：需介入失败/搜索命中揭示/用户已展开 → 全展开；未冻结且流式中且有正在跑的
  // 一步且组内还没出现失败 → 中间档；其余 → 收起。中间档不进 aria-expanded 语义。
  const tier: 'collapsed' | 'truncated' | 'expanded' = forceExpandOnFailure || hasSearchReveal || expanded
    ? 'expanded'
    : !userToggled && isStreamingTurn && runningToolCall && !isFailureStatus
      ? 'truncated'
      : 'collapsed';
  const ariaExpanded = tier === 'expanded';
  const unverified = useSessionStore(state => sessionId === state.currentSessionId && toolCalls.some(call => {
    if (call.name !== 'task_status') return false;
    const result = finalizeSessionTaskStatus(call, state.messages).result;
    return readSessionTask(result?.metadata)?.tasks.some(task => task.desktopVerification);
  }));

  // 中间档专用：实时输出截尾 5 行（ADR-043 决策 4，复用 bashOutputPreview 里
  // isPending=true 的现成尾部截断，不新造截断逻辑）。全展开态用原始 runningToolCall——
  // 这里不重复截断，但 LiveToolOutput 自身现在也做同一套尾截断（遗留刀1），
  // 所以两层截断在全展开态下是等效的，不是"不受影响/无上限"。
  const truncatedRunningToolCall = useMemo<ToolCall | null>(() => {
    if (tier !== 'truncated' || !runningToolCall) return null;
    return { ...runningToolCall, liveOutput: tailTruncateLiveOutput(runningToolCall.liveOutput) };
  }, [tier, runningToolCall]);

  const { failureReason, stepCapHelperReason } = useMemo(() => {
    // 与组头 label 同口径：已恢复/自动重试的失败不算数，否则会出现 label 说「1 条未成功」、
    // 原因行说「2 失败」这种自相矛盾。
    // 已交给后台任务的调用不是它自己的失败：任务失败时读任务的人话原因，其余情况不报失败。
    const handedOffFailure = toolCalls.map((toolCall) => terminalById.get(toolCall.id))
      .find((terminal) => terminal?.handedOffOutcome === 'failed' && terminal.handoffTask);
    const unsettled = toolCalls.filter((toolCall) => toolCall.result?.success === false
      && !terminalById.get(toolCall.id)?.handedOff
      && !isAutoLoadedRetry(toolCall.result?.metadata) && toolCall.result?.metadata?.recovered !== true);
    // 从未执行的作废步不是失败：不进失败计数；全是作废步时只读第一条「未执行 · 原因」。
    const failedCalls = unsettled.filter((toolCall) => !terminalById.get(toolCall.id)?.notRun);
    const stepCapOutcomes = failedCalls.flatMap((toolCall) => {
      if (toolCall.name !== 'spawn_agent') return [];
      const outcomes = readHelperOutcomes(toolCall.result?.metadata);
      return outcomes && describeHelperStepCap(outcomes, t) ? outcomes : [];
    });
    const stepCapReason = stepCapOutcomes.length > 0
      ? describeHelperFailureReasons(stepCapOutcomes, t)
      : null;
    if (failedCalls.length === 0 && handedOffFailure?.handoffTask) {
      return { failureReason: backgroundTaskFailureCopy(handedOffFailure.handoffTask, t), stepCapHelperReason: null };
    }
    if (failedCalls.length === 0) {
      return { failureReason: unsettled.length > 0 ? humanizeToolFailureReason(unsettled[0], t) : null, stepCapHelperReason: null };
    }
    if (failedCalls.length === 1) {
      return { failureReason: humanizeToolFailureReason(failedCalls[0], t), stepCapHelperReason: stepCapReason };
    }
    const countLabel = t.toolGroup.summaryFailed.replace('{count}', String(failedCalls.length));
    return {
      failureReason: stepCapReason ? `${countLabel} · ${stepCapReason}` : countLabel,
      stepCapHelperReason: stepCapReason,
    };
  }, [t, toolCalls, terminalById]);
  const outputCount = useMemo(() => {
    return toolCalls.filter((toolCall) => hasToolOutputArtifact(toolCall)).length;
  }, [toolCalls]);
  // 结局优先：这组里有多少次失败已被后续成功恢复——只用于安静地标个「已恢复」，不顶红。
  // neverRun（审批拒绝、关卡拦截或批次跳过）会被投影层
  // 降级成 recovered，但都不是「失败后恢复」，不计入。已交给后台的调用另计。
  const recoveredCount = useMemo(
    () => nodes.filter((n) => {
      const terminal = n.toolCall ? terminalById.get(n.toolCall.id) : undefined;
      return n.toolCall?.recovered && !terminal?.handedOff && !terminal?.neverRun;
    }).length,
    [nodes, terminalById],
  );
  const totalDuration = useMemo(() => {
    const total = toolCalls.reduce((sum, toolCall) => sum + (toolCall.result?.duration ?? 0), 0);
    return total > 0 ? formatToolDuration(total) : null;
  }, [toolCalls]);

  // 纯内部动作组：不渲染主流行（对齐「内部流水不进用户主视角」）。
  // 必须放在全部 hooks 之后，避免条件性调用 hooks。
  // pending 与「是当前待决目标」的 failed 交还交互卡（带失败原因、可重试），不落成
  // 只读存证；被更新 pending 顶替的旧 failed 卡补一条只读终态存证，别整条消失。
  if (planApproval && toolCalls.length === 1) {
    if (planApproval.status === 'pending') return null;
    if (planApproval.status === 'failed' && toolCalls[0].id === pendingPlanApprovalToolCallId) {
      return null;
    }
    return <PlanApprovalEvidence approval={planApproval} />;
  }
  if (streamVisibleNodes.length === 0 || !label) {
    return null;
  }
  // 单步中断（含陈旧未完成、等环境授权）只出一行：不再套一层组头，组头和展开行就不会逐字重复。
  if (toolCalls.length === 1 && terminalById.get(toolCalls[0].id)?.state === 'interrupted') {
    const toolCall = toolCalls[0];
    return (
      <div className="my-0.5">
        <ToolCallDisplay
          sessionLive={isStreamingTurn || undefined}
          agentId={nodes.find(node => node.toolCall?.id === toolCall.id)?.metadata?.agentTeam?.agentId}
          toolCall={toolCall}
          index={0}
          total={1}
          compact
          interruptionReason={resolveRecoveryInterruptionReason(interruptedNode?.metadata, sessionLive)}
          mediaContext={{
            sessionId,
            messageId: interruptedNode?.messageId || nodes.find((node) => node.toolCall?.id === toolCall.id)?.messageId || toolCall.id,
          }}
        />
      </div>
    );
  }

  if ((nodes.length === 1 && toolCalls.length === 1 && isDelegationTool(toolCalls[0].name))
    || (nodes.length === toolCalls.length && toolCallGroups.length === 1 && toolCallGroups[0].count > 1)) {
    const toolCall = toolCalls[0];
    return (
      <div
        className="my-0.5"
        data-deferred-content={!isStreamingTurn && !hasSearchReveal ? 'tool-card' : undefined}
        style={!isStreamingTurn && !hasSearchReveal ? getDeferredContentStyle('toolCard') : undefined}
      >
        <ToolCallDisplay
          sessionLive={isStreamingTurn || undefined}
          agentId={nodes.find(node => node.toolCall?.id === toolCall.id)?.metadata?.agentTeam?.agentId}
          toolCall={toolCall}
          statusCheckCount={toolCallGroups[0].count}
          index={0}
          total={1}
          compact
          mediaContext={{
            sessionId,
            messageId: nodes.find((node) => node.toolCall?.id === toolCall.id)?.messageId || toolCall.id,
          }}
        />
      </div>
    );
  }

  return (
    <div
      className="my-0.5"
      data-deferred-content={!isStreamingTurn && !hasSearchReveal ? 'tool-card' : undefined}
      style={!isStreamingTurn && !hasSearchReveal ? getDeferredContentStyle('toolCard') : undefined}
    >
      <button
        onClick={() => {
          setUserToggled(true);
          setExpanded((value) => !value);
        }}
        // leading-4：行内文字行高压到 16px，chevron（12px）与文字视觉中线对齐——
        // 此前继承祖先的宽松行高，文字 glyph 在更高的行盒里下沉，chevron 看起来上飘。
        // UX round2 20i：ok 行文字从 zinc-600 提到 zinc-400（「搜索通话字幕原文」这类行太暗看不清）。
        className={`flex w-full min-w-0 items-center gap-1.5 rounded-md text-left text-[11px] leading-4 transition-colors group ${
          needsUserActionShell
            ? 'border border-badge-danger/30 bg-red-400/[0.05] px-2 py-1 text-zinc-500 hover:border-badge-danger/45 hover:bg-red-400/[0.08] hover:text-zinc-300'
            : 'px-1 py-0.5 text-zinc-400 hover:bg-surface-subtle hover:text-zinc-300'
        }`}
        aria-expanded={ariaExpanded}
        data-recovered-count={recoveredCount}
      >
        {ariaExpanded ? (
          <ChevronDown className="w-3 h-3 flex-shrink-0 self-center text-zinc-500" />
        ) : (
          <ChevronRight className="w-3 h-3 flex-shrink-0 self-center text-zinc-500" />
        )}
        {!ariaExpanded && unverified && <span>{t.sessionTaskPresentation.unverified}</span>}
        {status === 'error' && (
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${hasEscalatedError ? 'bg-mark-danger' : 'bg-zinc-500'}`}
            aria-label={t.toolGroup.statusFailed}
          />
        )}
        {status === 'partial' && (
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${hasEscalatedError ? 'bg-mark-warning' : 'bg-zinc-500'}`}
            aria-label={t.toolGroup.statusPartial}
          />
        )}
        <span className="min-w-0 flex-1">
          {/* data-testid 是给 tests/e2e/tool-group-header-alignment.spec.ts（#1002 的排版几何
              护栏）用的稳定锚点。原先那条 spec 按 truncate / flex-shrink-0 两个**样式类**定位，
              组头一改版就找不到元素、静默失效——而 test:swarm:e2e 不含它，PR CI 也不会红。
              锚点要钉在身份上，不是钉在它此刻长什么样。 */}
          <span data-testid="tool-group-head-label" className="block break-words text-xs leading-5">{status === 'pending-approval' ? <span data-testid="tool-group-head-status">{`${t.toolStepHumanize.pendingApprovalStatus} · `}</span> : status === 'streaming' ? <span data-testid="tool-group-head-status">{`${t.toolGroup.statusRunning} · `}</span> : ''}{label}</span>
          {(status === 'partial' || status === 'error') && (
            <span className={`mt-0.5 block whitespace-normal break-words text-xs leading-5 ${hasEscalatedError ? 'text-badge-danger' : 'text-zinc-400'}`}>
              {permissionRequestReason
                ? (stepCapHelperReason ? `${permissionRequestReason} · ${stepCapHelperReason}` : permissionRequestReason)
                : (failureReason ?? t.toolStepHumanize.failureReasonMissing)}
            </span>
          )}
        </span>
        {recoveredCount > 0 && (
          <span
            className="flex-shrink-0 rounded bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-500 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
            title={t.toolGroup.recoveredTitle}
          >
            {t.toolGroup.recovered}
          </span>
        )}
        {status !== 'ok' && outputCount > 0 && (
          <span className="flex-shrink-0 rounded bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-500">{interpolatePlural(t.toolGroup.outputCount, outputCount)}</span>
        )}
        {totalDuration && (
          <span
            className="min-w-[4ch] flex-shrink-0 text-right text-[10px] text-zinc-600"
            title={t.toolGroup.durationTitle}
          >
            {totalDuration}
          </span>
        )}
      </button>

      {permissionEvidenceRows.map(({ request, statusLabel, stepLabel, details, timedOut, denied, deniedOnce, count }) => (
        <div
          key={request.id}
          className="ml-4 flex items-start gap-2 pl-3 text-[11px] leading-5 text-zinc-500"
          data-testid="permission-decision-evidence"
        >
          <details className="min-w-0 flex-1" data-testid="permission-decision-details">
            <summary className="cursor-pointer list-none truncate hover:text-zinc-300">
              {denied
                ? `${t.outcomeWords['failed-approval-denied'].timeline.label} · ${t.outcomeWords['failed-approval-denied'].timeline.reason} · ${stepLabel}`
                : timedOut
                  ? `${t.outcomeWords['failed-timeout'].timeline.label} · ${t.outcomeWords['failed-timeout'].timeline.reason} · ${stepLabel}`
                  : `${statusLabel} · ${stepLabel}${count > 1 ? ` · ${t.decisionCard.permission.settledAllowedFolded.replace('{count}', String(count))}` : ''}`}
            </summary>
            {deniedOnce && (
              <p
                className="mt-1 whitespace-normal break-words text-[11px] leading-4 text-zinc-400"
                data-testid="permission-decision-denied-next-step"
              >
                {t.decisionCard.permission.deniedNextStep}
              </p>
            )}
            <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-[10px] leading-4 text-zinc-500">
              {details}
            </pre>
          </details>
          {timedOut && (
            <Button
              size="sm"
              variant="ghost"
              className="h-5 shrink-0 px-1.5 py-0 text-[10px]"
              leftIcon={<RotateCcw className="h-3 w-3" />}
              onClick={() => void sendPrompt(t.decisionCard.permission.retryPrompt)}
            >
              {t.decisionCard.permission.retry}
            </Button>
          )}
        </div>
      ))}

      {/* 删一条日程后的「撤销」挂在组这一层：步骤组默认收起，挂在展开后的步骤里用户找不到（真机第四轮） */}
      {toolCalls.filter(canUndoCalendarDelete).map((toolCall) => (
        <div key={`undo-${toolCall.id}`} className="ml-4 pl-3">
          <CalendarDeleteUndo toolCall={toolCall} sessionId={sessionId ?? undefined} />
        </div>
      ))}

      {/* 连接器自带界面同理挂在组这一层：组默认收起，界面卡藏进展开后的步骤里就等于没出现；
          展开后由 ToolCallDisplay 自己渲染，这里不重复。 */}
      {tier !== 'expanded' && toolCalls.map((toolCall) => {
        const link = readMcpAppLink(toolCall);
        return link ? (
          <div key={`mcp-app-${toolCall.id}`} className="ml-4 pl-3">
            <McpAppFrame toolCall={toolCall} link={link} />
          </div>
        ) : null;
      })}

      {tier !== 'expanded' && toolCalls.map((toolCall) => (
        toolCall.id !== truncatedRunningToolCall?.id && (
          <SubagentImagePreviews key={toolCall.id} toolCall={toolCall} />
        )
      ))}

      {tier === 'truncated' && (
        <div className="ml-4 mt-1 space-y-1 pl-3">
          {truncatedRunningToolCall && (
            <ToolCallDisplay
                sessionLive={isStreamingTurn || undefined}
              toolCall={truncatedRunningToolCall}
              index={0}
              total={1}
              compact
              mediaContext={{
                sessionId,
                messageId:
                  nodes.find((node) => node.toolCall?.id === truncatedRunningToolCall.id)?.messageId ||
                  truncatedRunningToolCall.id,
              }}
            />
          )}
          {completedStepsCount > 0 && (
            <div className="pl-1 text-[10px] text-zinc-600">
              {interpolatePlural(t.toolGroup.completedSteps, completedStepsCount)}
            </div>
          )}
        </div>
      )}

      {tier === 'expanded' && (
        <div className="ml-4 mt-1 space-y-1 border-l border-zinc-800 pl-3">
          {toolCallGroups.map(({ toolCall: tc, count }, i) => (
            <div
              key={tc.id}
              data-trace-id={typeof tc.result?.metadata?.traceId === 'string' ? tc.result.metadata.traceId : undefined}
            >
              <ToolCallDisplay
                sessionLive={isStreamingTurn || undefined}
                agentId={nodes.find(node => node.toolCall?.id === tc.id)?.metadata?.agentTeam?.agentId}
                toolCall={tc}
                statusCheckCount={count}
                index={i}
                total={toolCallGroups.length}
                compact
                hideHeaderRow={
                  nodes.length === 1
                  && toolCalls.length === 1
                  && status === 'error'
                  && !hasEscalatedError
                  && permissionEvidenceRows.length === 0
                  && !receiptByToolCallId.has(tc.id)
                  && tc.name === 'Read'
                }
                mediaContext={{
                  sessionId,
                  messageId: nodes.find((node) => node.toolCall?.id === tc.id)?.messageId || tc.id,
                }}
                receipt={receiptByToolCallId.get(tc.id)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

function hasToolOutputArtifact(toolCall: ToolCall): boolean {
  if (toolCall.result?.outputPath) return true;
  const metadata = toolCall.result?.metadata;
  if (!metadata) return false;

  // `Read`/search tools often attach `metadata.filePath` for evidence context.
  // That is an input/evidence path, not a newly produced output artifact.
  if (isReadOrSearchTool(toolCall.name)) return false;

  return ['filePath', 'imagePath', 'videoPath', 'outputPath', 'pptxPath', 'pdfPath']
    .some((key) => typeof metadata[key] === 'string' && metadata[key]);
}

function isReadOrSearchTool(name: string): boolean {
  return [
    'Read',
    'read_file',
    'Grep',
    'Glob',
    'LS',
    'list_directory',
    'ListDirectory',
  ].includes(name);
}

/**
 * 中间档实时输出截尾（ADR-043 决策 4）：stdout/stderr 各自只留最后 5 行，
 * 复用 bashOutputPreview.ts 的 isPending=true 分支（"运行中尾 5 行"），不新造截断逻辑。
 * 纯函数，便于单测。
 */
export function tailTruncateLiveOutput(live: ToolLiveOutput | undefined): ToolLiveOutput | undefined {
  if (!live) return live;
  return {
    ...live,
    stdout: live.stdout ? computeBashPreviewLines(live.stdout, true).displayLines.join('\n') : live.stdout,
    stderr: live.stderr ? computeBashPreviewLines(live.stderr, true).displayLines.join('\n') : live.stderr,
  };
}
