// ============================================================================
// 自动 agent 路由解析（从 agentOrchestrator.ts 逐字搬出，
// N-MAXLINES-MINEFIELD-2-FU1-S2）。
// ============================================================================

import { checkRoleCapabilityForTask, getRoutingService } from '../../routing';
import type { RoutingContext, RoutingResolution } from '../../../shared/contract/agentRouting';
import { findPredefinedAgentTools } from '../agentDefinition';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('AgentOrchestrator');

export async function resolveAgentRouting(
  userMessage: string,
  sessionId: string | undefined,
  workingDirectory: string,
): Promise<RoutingResolution | null> {
  try {
    const routingService = getRoutingService();

    if (!routingService.isInitialized()) {
      await routingService.initialize(workingDirectory);
    }

    const context: RoutingContext = {
      workingDirectory,
      userMessage,
      sessionId,
    };

    const resolution = routingService.resolve(context);

    if (resolution.agent.id === 'default' && resolution.score <= 0) {
      return null;
    }

    if (resolution.agent.id !== 'default') {
      const effectiveTools = resolution.agent.tools && resolution.agent.tools.length > 0
        ? resolution.agent.tools
        : findPredefinedAgentTools(resolution.agent.id);
      const capabilityCheck = checkRoleCapabilityForTask({
        task: userMessage,
        role: resolution.agent.id,
        roleName: resolution.agent.name,
        tools: effectiveTools,
        allowUnrestrictedWhenEmpty: true,
      });
      if (!capabilityCheck.compatible) {
        logger.info('Auto-routing rejected role due to capability mismatch', {
          agentId: resolution.agent.id,
          reason: capabilityCheck.reason,
        });
        return null;
      }
    }

    return resolution;
  } catch (error) {
    logger.warn('Agent routing failed, using default', { error });
    return null;
  }
}
