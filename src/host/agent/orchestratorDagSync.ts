// ============================================================================
// Orchestrator DAG Sync - DAG visualization and explicit routing helpers
// ============================================================================

import { randomUUID } from 'node:crypto';
import type { AgentEvent } from '../../shared/contract';
import type { DAGVisualizationEvent } from '../../shared/contract/dagVisualization';
import type { RoutingResolution } from '../../shared/contract/agentRouting';
import { getPredefinedAgent } from './agentDefinition';
import { createLogger } from '../services/infra/logger';
import { TaskDAG } from '../scheduler/TaskDAG';
import { sendDAGInitEvent, sendDAGToRenderer } from '../scheduler/dagEventBridge';
import { stripLoopTurnDirectives } from '../loop/loopPrompt';
import {
  mapAgentEventToDAGStatus,
  mapAutoAgentStatusToDAGStatus,
  buildDAGStatusEvent,
} from './orchestrator/dagManager';

const logger = createLogger('AgentOrchestrator');

type BroadcastDAGEvent = (event: DAGVisualizationEvent) => void;

export function resolveExplicitAgentRouting(agentId: string): RoutingResolution | null {
  try {
    const agent = getPredefinedAgent(agentId);
    return {
      agent: {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        systemPrompt: agent.prompt,
        tools: agent.tools,
        readonly: agent.coordination?.readonly === true,
        enabled: true,
        tags: agent.tags,
      },
      score: 1000,
      reason: `Explicit agent selected: ${agent.id}`,
    };
  } catch (error) {
    logger.warn('Explicit agent selection failed, falling back to auto routing', {
      agentId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

let lastInitTime = 0;

export function syncDAGStatus(
  dagId: string,
  event: Pick<AgentEvent, 'type'> & { data?: unknown },
  broadcastDAGEvent: BroadcastDAGEvent = sendDAGToRenderer,
): void {
  const statusUpdate = mapAgentEventToDAGStatus(event);
  if (statusUpdate) {
    const vizEvent = buildDAGStatusEvent(dagId, statusUpdate);
    broadcastDAGEvent?.(vizEvent);
  }
}

/**
 * 建一轮 run 的可视化 DAG（单 main 节点）并发初始化事件，返回 dagId + dagAwareOnEvent——
 * 后者在原样透传 onEvent 之外，把每个事件映射进 DAG 状态广播。从 run 主线抽出（F-4c）。
 */
export function initRunDag(input: {
  sessionId: string | undefined;
  content: string;
  runId?: string;
  messageId?: string;
  onEvent?: (event: AgentEvent) => void;
  broadcastDAGEvent?: BroadcastDAGEvent;
}): { dagId: string; dagAwareOnEvent: (event: AgentEvent) => void } {
  const { content, onEvent, broadcastDAGEvent } = input;
  const displayContent = stripLoopTurnDirectives(content);
  const dagId = `conv-${input.sessionId ?? ''}:${input.runId ?? randomUUID()}`;
  const dag = new TaskDAG(dagId, displayContent.substring(0, 50) + (displayContent.length > 50 ? '...' : ''));
  dag.addAgentTask('main', {
    role: 'general-purpose',
    prompt: content,
  }, {
    name: '对话处理',
    description: displayContent.substring(0, 100),
  });

  lastInitTime = Math.max(Date.now(), lastInitTime + 1);
  sendDAGInitEvent(dag, input.sessionId ? {
    sessionId: input.sessionId,
    messageId: input.messageId,
    initializedAt: lastInitTime,
  } : undefined);

  const dagAwareOnEvent = (event: AgentEvent) => {
    onEvent?.(event);
    syncDAGStatus(dagId, event, broadcastDAGEvent);
  };

  return { dagId, dagAwareOnEvent };
}

export function syncAutoAgentDAGStatus(
  dagId: string,
  agentId: string,
  status: string,
  broadcastDAGEvent?: BroadcastDAGEvent,
): void {
  const statusUpdate = mapAutoAgentStatusToDAGStatus(agentId, status);
  const vizEvent = buildDAGStatusEvent(dagId, statusUpdate);
  broadcastDAGEvent?.(vizEvent);
}
