import { useCallback, useEffect, useMemo, useState } from 'react';
import { APPROVAL_ANSWER_RESULT_GRACE_MS } from '@shared/constants';
import { AgentFailureCode, HostReasonCode, type PermissionRequest, type StreamInterruptionReason, type ToolCall } from '@shared/contract';
import type { TraceNode } from '@shared/contract/trace';
import { isDelegationTool } from '../utils/agentActivity';
import { isToolInterruptionPlaceholder } from '../utils/toolExecutionPresentation';
import { useAppStore } from '../stores/appStore';
import { useParkedToolCallIds } from '../stores/parkedApprovalStore';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { isToolCallAwaitingApproval } from '../utils/sessionNeedsInput';
import { resolveToolCallTerminalState, toolCallNeedsAgentRows } from '../utils/toolCallTerminalState';
import { useAgentTreeSnapshot } from './useAgentTreeSnapshot';
import { buildAgentRows } from '../utils/agentRows';

export function useToolCallTerminalResolver(
  sessionId: string | null | undefined,
  calls: readonly { toolCall?: ToolCall; agentId?: string }[],
) {
  const tasks = useBackgroundTaskStore(state => state.tasks);
  // Same session-scoped snapshot and row builder as useSessionAgentRows, without
  // pulling the member bar's recipe/preselection UI into every historical tool row.
  // Settled history never subscribes: only a call an agent row could still settle does.
  const needsAgentRows = Boolean(sessionId) && calls.some(call => toolCallNeedsAgentRows({ ...call, sessionId, tasks }));
  const { snapshot } = useAgentTreeSnapshot(sessionId ?? null, needsAgentRows);
  const rows = useMemo(() => {
    const nodes = sessionId ? (snapshot?.nodes ?? []).filter(node => node.sources.some(source =>
      source !== 'parallelCoordinator' && source !== 'agentWorktree')) : [];
    return nodes.length ? buildAgentRows({ members: [], tasks: [], nodes }) : [];
  }, [sessionId, snapshot]);
  const live = useAppStore(state => Boolean(sessionId && state.processingSessionIds.has(sessionId)));
  const pendingPermissionRequest = useAppStore(state => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore(state => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore(state => state.queuedPermissionRequests);
  const resolvedPermissionRequests = useAppStore(state => state.resolvedPermissionRequests);
  const answeredRequests = sessionId ? resolvedPermissionRequests?.[sessionId] : undefined;
  // 宽限到点要让行重算一次，否则没有任何状态变化去触发重渲染。
  const [graceTick, setGraceTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    let next = Infinity;
    for (const { answeredAt } of answeredRequests ?? []) {
      if (answeredAt === undefined) continue;
      const deadline = answeredAt + APPROVAL_ANSWER_RESULT_GRACE_MS;
      if (deadline > now && deadline < next) next = deadline;
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setGraceTick(tick => tick + 1), next - now);
    return () => clearTimeout(timer);
  }, [answeredRequests, graceTick]);
  const parkedToolCallIdsBySession = useParkedToolCallIds(sessionId, calls.some(call => call.toolCall?.result === undefined));
  return useCallback((toolCall: ToolCall, interruptionReason?: StreamInterruptionReason, agentId?: string, sessionLive?: boolean,
    delegatedWork?: 'working' | 'completed' | 'failed' | 'cancelled') =>
    resolveToolCallTerminalState({ toolCall, sessionId, tasks, agentRows: rows, agentId, sessionLive: sessionLive ?? live,
      interruptionReason, delegatedWork,
      // 审批刚答完、结果还没到：旁观他端发起的 run 时本页收不到该 run 的 tool_result，不能因终态广播清了 live 就读成「已中断」。
      approvalAnswered: Boolean(answeredRequests?.some(request => request.parentToolUseId === toolCall.id
        && request.answeredAt !== undefined && Date.now() - request.answeredAt < APPROVAL_ANSWER_RESULT_GRACE_MS)),
      awaitingApproval: isToolCallAwaitingApproval(toolCall.id, sessionId, {
        pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests, parkedToolCallIdsBySession,
      }) }), [sessionId, tasks, rows, live, pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests, parkedToolCallIdsBySession, answeredRequests, graceTick]);
}

/** Project confirmed decisions only into the trace being rendered. Never mutate the transcript. */
export function useApprovalPresentation(
  sessionId: string | null | undefined, sessionLive: boolean, nodes: TraceNode[],
) {
  const answers = useAppStore(state => sessionId ? state.resolvedPermissionRequests?.[sessionId] : undefined);
  const pendingPermissionRequest = useAppStore(state => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore(state => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore(state => state.queuedPermissionRequests);
  const tasks = useBackgroundTaskStore(state => state.tasks);
  const parkedToolCallIdsBySession = useParkedToolCallIds(sessionId, Boolean(answers?.length && nodes.some(
    ({ toolCall }) => toolCall && (toolCall.result === undefined || isToolInterruptionPlaceholder(toolCall.result)),
  )));
  return useMemo(() => {
    if (!sessionId || sessionLive || !answers?.length) return nodes;
    const latest = new Map<string, PermissionRequest>();
    for (const answer of answers) {
      const id = answer.parentToolUseId;
      if (id && (answer.answeredAt ?? 0) >= (latest.get(id)?.answeredAt ?? 0)) latest.set(id, answer);
    }
    return nodes.map(node => {
      const call = node.toolCall;
      if (!call) return node;
      const decision = latest.get(call.id)?.decision;
      if (decision !== 'deny' && decision !== 'never' && decision !== 'timeout') return node;
      const placeholder = call.success !== true && isToolInterruptionPlaceholder(call.result);
      if (!placeholder && (call.result !== undefined || call.success !== undefined)) return node;
      if (isDelegationTool(call.name) || call.metadata?.code === 'HANDED_OFF_TO_BACKGROUND'
        || tasks.some(task => task.sessionId === sessionId && task.toolCallId === call.id)) return node;
      if (isToolCallAwaitingApproval(call.id, sessionId, {
        pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests, parkedToolCallIdsBySession,
      })) {
        return placeholder ? { ...node, toolCall: { ...call, success: undefined, result: undefined } } : node;
      }
      const code = decision === 'timeout' ? HostReasonCode.PermissionDeniedTimeout : HostReasonCode.PermissionDeniedByUser;
      return {
        ...node,
        toolCall: {
          ...call, success: false, result: '', recovered: false,
          metadata: { failureCode: AgentFailureCode.PermissionDenied, executionStarted: false, hostReason: { code, modelText: '' } },
        },
      };
    });
  }, [sessionId, sessionLive, nodes, answers, tasks, pendingPermissionRequest, pendingPermissionSessionId,
    queuedPermissionRequests, parkedToolCallIdsBySession]);
}
