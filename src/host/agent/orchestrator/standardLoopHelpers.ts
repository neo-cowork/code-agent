// ============================================================================
// standardLoopHelpers - runStandardAgentLoop 的无状态/小依赖辅助函数（自 agentOrchestrator.ts 拆出）
// ============================================================================

import type { AgentEvent, ModelConfig } from '../../../shared/contract';
import type { EffortLevel } from '../../../shared/contract/agent';
import type { RoutingResolution } from '../../../shared/contract/agentRouting';
import type { ProjectMemoryPolicy } from '../../../shared/contract/project';
import type { SessionMemoryMode } from '../../../shared/contract/session';
import { taskComplexityAnalyzer } from '../../planning/taskComplexityAnalyzer';
import type { AgentRunOptions } from '../../research/types';
import { getSessionManager } from '../../services';
import { createLogger } from '../../services/infra/logger';
import { buildRoutingResolvedEventData } from '../routingResolvedEvent';
import { resolveEffectiveMemoryMode, resolveProjectMemoryPolicySafe } from '../sessionMemoryPolicy';
import { broadcastAgentNotice } from './agentNotice';

const logger = createLogger('AgentOrchestrator');

export function selectAutomaticEffort(
  content: string,
  effortLevel: AgentRunOptions['effortLevel'],
): EffortLevel | undefined {
  // UI effort previously never reached a real request because this analyzer overwrote every
  // newly-created loop. Legacy users therefore remain automatic; an explicit envelope value
  // is the user's per-turn decision and takes priority over automatic complexity selection.
  return effortLevel === undefined
    ? (() => {
      const complexityAnalysis = taskComplexityAnalyzer.analyze(content);
      const effortMap: Record<string, EffortLevel> = {
        simple: 'low',
        moderate: 'medium',
        complex: 'high',
      };
      const effort = effortMap[complexityAnalysis.complexity] || 'high';
      logger.info(`[EffortLevel] complexity=${complexityAnalysis.complexity} → effort=${effort}`);
      return effort;
    })()
    : undefined;
}

export function announceRoutingResolution(input: {
  routingResolution: RoutingResolution | null;
  requestedAgentId?: string;
  neoTagFixedModel: boolean;
  effectiveModelConfig: ModelConfig;
  workCardId?: string;
  onEvent: (event: AgentEvent) => void;
}): void {
  const { routingResolution, requestedAgentId, neoTagFixedModel, effectiveModelConfig, workCardId, onEvent } = input;
  if (routingResolution) {
    logger.info('Agent routing resolved', {
      agentId: routingResolution.agent.id,
      agentName: routingResolution.agent.name,
      score: routingResolution.score,
      reason: routingResolution.reason,
    });

    if (routingResolution.agent.modelOverride && !neoTagFixedModel) {
      logger.debug('Model config overridden by agent', {
        provider: effectiveModelConfig.provider,
        model: effectiveModelConfig.model,
      });
    } else if (routingResolution.agent.modelOverride && neoTagFixedModel) {
      logger.info('Neo Tag fixed_model is active; agent routing model override skipped', {
        workCardId,
        provider: effectiveModelConfig.provider,
        model: effectiveModelConfig.model,
      });
    }

    if (routingResolution.agent.systemPrompt) {
      logger.debug('System prompt overridden by agent', {
        agentId: routingResolution.agent.id,
      });
    }

    onEvent({
      type: 'routing_resolved',
      data: buildRoutingResolvedEventData(routingResolution, { requestedAgentId, timestamp: Date.now() }),
    });

    void broadcastAgentNotice({
      reasonCode: 'agent_routed',
      params: { agentName: routingResolution.agent.name },
    });
  } else {
    onEvent({
      type: 'routing_resolved',
      data: buildRoutingResolvedEventData(null, { requestedAgentId, timestamp: Date.now() }),
    });
  }
}

export async function readSessionMemoryPreferences(sessionId?: string): Promise<{
  sessionMemoryMode: SessionMemoryMode;
  projectMemoryPolicy: ProjectMemoryPolicy;
  suppressedMemoryEntryIds: string[] | undefined;
}> {
  let sessionMemoryMode: SessionMemoryMode = 'auto';
  let projectMemoryPolicy: ProjectMemoryPolicy = 'default';
  let suppressedMemoryEntryIds: string[] | undefined;
  if (sessionId) {
    try {
      const session = await getSessionManager().getSession(sessionId);
      projectMemoryPolicy = resolveProjectMemoryPolicySafe(session?.projectId);
      sessionMemoryMode = resolveEffectiveMemoryMode(session?.memoryMode, projectMemoryPolicy);
      suppressedMemoryEntryIds = session?.suppressedMemoryEntryIds?.length ? [...session.suppressedMemoryEntryIds] : undefined;
    } catch (error) {
      logger.warn('Failed to read session memory preferences; using defaults', { sessionId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { sessionMemoryMode, projectMemoryPolicy, suppressedMemoryEntryIds };
}
