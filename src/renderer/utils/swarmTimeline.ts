// ============================================================================
// Swarm 讨论流时间线条目构造与按语言格式化
// ============================================================================
// 存事实（事件类型、成员名、数量、运行期自由文本），渲染时按当前语言拼标题与摘要，
// 切换界面语言时历史条目也立即随语言刷新。
// ============================================================================

import type {
  SwarmAgentState,
  SwarmContextUpdateKind,
  SwarmEvent,
  SwarmStructuredMessageType,
} from '@shared/contract/swarm';
import { defaultLanguage, type Language } from '../i18n';
import { interpolate, interpolatePlural } from '../i18n/interpolate';
import { swarmTimelineCopy } from '../i18n/swarmTimeline';

export interface SwarmTimelineEvent {
  id: string;
  sessionId?: string;
  runId?: string;
  type: SwarmEvent['type'];
  timestamp: number;
  /** Optional explicit override (legacy/fixture entries); normal entries store facts and format at display time. */
  title?: string;
  /** Optional explicit override (legacy/fixture entries); normal entries store facts and format at display time. */
  summary?: string;
  /** Structured facts captured when the event arrives. */
  agentName?: string;
  agentStatus?: SwarmAgentState['status'];
  agentCount?: number;
  actorName?: string;
  /** Free text from the run (reports, errors, messages, plan text); kept verbatim. */
  detail?: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
  agentId?: string;
  /** SharedContext 变更类型（讨论流分类用，P1-3） */
  contextKind?: SwarmContextUpdateKind;
  /** Structured inter-agent message kind (`question`, `merge_ready`, `handoff`) */
  messageType?: SwarmStructuredMessageType | string;
  /** 决策点高亮（P1-3）：agent 关键方案选择 / 分歧，渲染时突出显示 */
  highlight?: boolean;
}

export function buildTimelineEntry(
  event: SwarmEvent,
  agents: SwarmAgentState[],
  previousAgents: SwarmAgentState[] = agents,
): SwarmTimelineEvent | null {
  // agent 相关事件大部分通过 agentState 携带 id，而不是 event.data.agentId；
  // fallback 到 agentState.id 保证 timeline entry id 带上 agent 后缀，避免
  // appendEventLog 按 id 去重时把 swarm:agent:added-undefined 和
  // swarm:agent:updated-undefined 当成同一条记录。见 ADR-010 #6。
  const agentId = event.data.agentId ?? event.data.agentState?.id;
  const agentName = agentId
    ? agents.find((agent) => agent.id === agentId)?.name ?? agentId
    : undefined;
  const sessionId = event.sessionId;
  const runId = event.runId;

  switch (event.type) {
    case 'swarm:launch:requested':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(event.data.launchRequest?.summary ? { detail: event.data.launchRequest.summary } : {}),
        tone: 'warning',
      };
    case 'swarm:launch:approved':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(event.data.launchRequest?.feedback ? { detail: event.data.launchRequest.feedback } : {}),
        tone: 'success',
      };
    case 'swarm:launch:rejected':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(event.data.launchRequest?.feedback ? { detail: event.data.launchRequest.feedback } : {}),
        tone: 'error',
      };
    case 'swarm:started':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        agentCount: event.data.statistics?.total ?? 0,
        tone: 'neutral',
      };
    case 'swarm:agent:added':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.agentState?.role ? { detail: event.data.agentState.role } : {}),
        tone: 'neutral',
        agentId,
      };
    case 'swarm:agent:updated': {
      // 过滤无信息量心跳：host 进度快照会高频 emit agentUpdated，
      // lastReport 为空且 status 与更新前快照相同 → 不进讨论流（施工单二 A2）。
      // 成员视图轨迹仍走 agents 快照更新，不依赖 timeline。
      const nextStatus = event.data.agentState?.status;
      const nextReport = event.data.agentState?.lastReport;
      if (!nextReport) {
        const previous = agentId
          ? previousAgents.find((agent) => agent.id === agentId)
          : undefined;
        if (previous && nextStatus && previous.status === nextStatus) {
          return null;
        }
      }
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(nextStatus ? { agentStatus: nextStatus } : {}),
        ...(nextReport ? { detail: nextReport } : {}),
        tone: nextStatus === 'running' ? 'warning' : 'neutral',
        agentId,
      };
    }
    case 'swarm:agent:completed':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.agentState?.lastReport ? { detail: event.data.agentState.lastReport } : {}),
        tone: 'success',
        agentId,
      };
    case 'swarm:agent:failed':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.agentState?.error ? { detail: event.data.agentState.error } : {}),
        tone: 'error',
        agentId,
      };
    case 'swarm:agent:plan_review':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.plan?.content ? { detail: event.data.plan.content } : {}),
        tone: 'warning',
        agentId,
      };
    case 'swarm:agent:plan_approved':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.plan?.feedback ? { detail: event.data.plan.feedback } : {}),
        tone: 'success',
        agentId,
      };
    case 'swarm:agent:plan_rejected':
      return {
        id: `evt-${event.timestamp}-${event.type}-${agentId}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(agentName ? { agentName } : {}),
        ...(event.data.plan?.feedback ? { detail: event.data.plan.feedback } : {}),
        tone: 'error',
        agentId,
      };
    case 'swarm:agent:message':
    case 'swarm:user:message': {
      const messageType = event.data.message?.messageType;
      const tone: SwarmTimelineEvent['tone'] = messageType === 'question'
        ? 'warning'
        : messageType === 'merge_ready'
          ? 'success'
          : 'neutral';
      return {
        id: `evt-${event.timestamp}-${event.type}-${event.data.message?.id ?? agentId ?? 'msg'}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        detail: event.data.message?.content || '',
        tone,
        agentId,
        ...(messageType ? { messageType } : {}),
        ...(messageType === 'question' || messageType === 'merge_ready' ? { highlight: true } : {}),
      };
    }
    case 'swarm:completed':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(event.data.result?.aggregation?.summary ? { detail: event.data.result.aggregation.summary } : {}),
        tone: 'success',
      };
    case 'swarm:cancelled':
      return {
        id: `evt-${event.timestamp}-${event.type}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        tone: 'warning',
      };
    case 'swarm:context:update': {
      // SharedContext 协作过程 → 讨论流（P1-3）
      const update = event.data.contextUpdate;
      const actorName = update?.role || agentName;
      const kind: SwarmContextUpdateKind = update?.kind ?? 'status';
      const toneByKind: Record<SwarmContextUpdateKind, SwarmTimelineEvent['tone']> = {
        finding: 'neutral',
        decision: 'warning',
        status: 'neutral',
        result: 'success',
      };
      return {
        id: `evt-${event.timestamp}-${event.type}-${kind}-${update?.key ?? agentId ?? 'ctx'}`,
        sessionId,
        runId,
        type: event.type,
        timestamp: event.timestamp,
        ...(actorName ? { actorName } : {}),
        detail: update?.content || '',
        tone: toneByKind[kind],
        agentId: update?.agentId ?? agentId,
        contextKind: kind,
        highlight: kind === 'decision',
      };
    }
    default:
      return null;
  }
}

export function formatTimelineEntry(
  entry: SwarmTimelineEvent,
  language: Language,
): { title: string; summary: string } {
  const copy = swarmTimelineCopy[language] ?? swarmTimelineCopy[defaultLanguage];
  const name = entry.agentName || copy.defaultActor;
  const runText = entry.detail;

  let title: string;
  let summary: string;

  switch (entry.type) {
    case 'swarm:launch:requested':
      title = copy.launchRequestedTitle;
      summary = runText || copy.launchRequestedFallback;
      break;
    case 'swarm:launch:approved':
      title = copy.launchApprovedTitle;
      summary = runText || copy.launchApprovedFallback;
      break;
    case 'swarm:launch:rejected':
      title = copy.launchRejectedTitle;
      summary = runText || copy.launchRejectedFallback;
      break;
    case 'swarm:started':
      title = copy.startedTitle;
      summary = interpolatePlural(copy.startedSummary, entry.agentCount ?? 0);
      break;
    case 'swarm:agent:added':
      title = interpolate(copy.agentAddedTitle, { name });
      summary = runText || copy.agentAddedFallback;
      break;
    case 'swarm:agent:updated': {
      const statusText = entry.agentStatus
        ? copy.agentUpdatedStatuses[entry.agentStatus]
        : copy.agentUpdatedStatusFallback;
      title = interpolate(copy.agentUpdatedTitle, { name, status: statusText });
      summary = runText || copy.agentUpdatedFallback;
      break;
    }
    case 'swarm:agent:completed':
      title = interpolate(copy.agentCompletedTitle, { name });
      summary = runText || copy.agentCompletedFallback;
      break;
    case 'swarm:agent:failed':
      title = interpolate(copy.agentFailedTitle, { name });
      summary = runText || copy.agentFailedFallback;
      break;
    case 'swarm:agent:plan_review':
      title = interpolate(copy.planReviewTitle, { name });
      summary = runText || copy.planReviewFallback;
      break;
    case 'swarm:agent:plan_approved':
      title = interpolate(copy.planApprovedTitle, { name });
      summary = runText || copy.planApprovedFallback;
      break;
    case 'swarm:agent:plan_rejected':
      title = interpolate(copy.planRejectedTitle, { name });
      summary = runText || copy.planRejectedFallback;
      break;
    case 'swarm:agent:message':
      title = copy.agentMessageTitle;
      summary = runText ?? '';
      break;
    case 'swarm:user:message':
      title = copy.userMessageTitle;
      summary = runText ?? '';
      break;
    case 'swarm:completed':
      title = copy.completedTitle;
      summary = runText || copy.completedFallback;
      break;
    case 'swarm:cancelled':
      title = copy.cancelledTitle;
      summary = copy.cancelledSummary;
      break;
    case 'swarm:context:update': {
      const who = entry.actorName || copy.defaultActor;
      const kind: SwarmContextUpdateKind = entry.contextKind ?? 'status';
      title = interpolate(copy.contextTitles[kind], { who });
      summary = runText ?? '';
      break;
    }
    default:
      title = '';
      summary = runText ?? '';
      break;
  }

  return {
    title: entry.title !== undefined ? entry.title : title,
    summary: entry.summary !== undefined ? entry.summary : summary,
  };
}
