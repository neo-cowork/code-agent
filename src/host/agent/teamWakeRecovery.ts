import type { RunRehydrationPlan } from '../runtime/durableRunStores';
import type { RunRegistry } from '../runtime/runRegistry';
import { isRunPathInsideWorkspace, resolveCanonicalRunPath } from '../runtime/runContext';
import { getSessionManager } from '../services/infra/sessionManager';
import { resolveSessionDefaultModelConfig } from '../services/core/sessionDefaults';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { getEventBus } from '../services/eventing/bus';
import type { AgentTeamCheckpointState } from './agentTeamDurableTypes';
import type { SubagentExecutionContext } from './subagentExecutorTypes';
import { getParallelAgentCoordinatorRegistry, type ParallelAgentCoordinator } from './parallelAgentCoordinator';
import { stableAgentTeamApprovalId, stableAgentTeamRunId } from './agentTeamDurableAdapter';
import { awaitsLeadRevision } from './teamWake';
import { createAgentTeamGraphCompatibility } from './agentTeamGraphCompatibility';
import { aggregateTeamResults } from './resultAggregator';
import { getSwarmEventEmitter } from './swarmEventPublisher';
import { closeInterruptedSwarmRun } from './swarmTraceStartupRecovery';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('TeamWakeRecovery');

export async function recoveryContext(state: AgentTeamCheckpointState, plan: RunRehydrationPlan,
  registry: RunRegistry): Promise<SubagentExecutionContext | undefined> {
  const { scope, resume, parentRunId, taskGraph, pendingApprovalRefs } = state;
  const { runId, sessionId, treeId } = scope;
  // Dispatch drops the model of an external-engine member. A member that has not started still has it.
  const model = taskGraph.find(n => n.model)?.model;
  if (!resume?.workspace || !resume.currentToolCallId || !model || !plan.envelope.owner
    || !registry.hasDurableOwner(parentRunId) || registry.get(parentRunId)?.cancellationRequested
    || (resume.parentRemainingBudget !== undefined && resume.parentRemainingBudget <= 0)
    || (resume.spawnParentStartedAt !== undefined && resume.spawnParentTimeoutMs !== undefined
      && Date.now() >= resume.spawnParentStartedAt + resume.spawnParentTimeoutMs)
    || plan.envelope.status !== 'recovering' || plan.resumeBlocked || state.cancelled
    || plan.envelope.sessionId !== sessionId || plan.envelope.runId !== runId
    || plan.envelope.engine.kind !== 'agent_team' || plan.envelope.engine.treeId !== treeId
    || plan.envelope.parentRunId !== parentRunId || stableAgentTeamRunId(parentRunId, resume.currentToolCallId) !== runId
    || registry.getTraceContext(runId)?.ownerEpoch !== plan.envelope.owner.epoch
    || pendingApprovalRefs.length !== 1 || pendingApprovalRefs[0].approvalId !== stableAgentTeamApprovalId(runId)
    || pendingApprovalRefs[0].status !== 'approved' || plan.requiresHumanConfirmation.length
    // The launching run cannot be steered after a restart: its next message starts a new run. Resuming would wait forever.
    || taskGraph.some(awaitsLeadRevision)
    || taskGraph.some(n => n.definition?.id !== n.id || n.status === 'dispatched'
      || n.status === 'cancelled' || (n.status === 'completed' && !n.result))) return;
  const session = await getSessionManager().getSession(sessionId);
  if (!session?.workingDirectory || session.modelConfig.provider !== model.provider || session.modelConfig.model !== model.model) return;
  const workspace = resolveCanonicalRunPath(resume.workspace);
  const cwd = resolveCanonicalRunPath(resume.cwd);
  if (workspace !== resolveCanonicalRunPath(session.workingDirectory) || !isRunPathInsideWorkspace(cwd, workspace)) return;
  const modelConfig = resolveSessionDefaultModelConfig(model);
  if (modelConfig.provider !== model.provider || modelConfig.model !== model.model) return;
  return {
    ...resume, cwd, workspace, modelConfig, sessionId, runId: parentRunId,
    spawnTreeId: treeId, swarmRunScope: scope, traceContext: registry.getTraceContext(runId),
    resolver: getToolResolver(), restrictWritesToWorkspace: true, forcePermissionHandler: true,
    // A lost interactive permission handler cannot grant new tool requests.
    permission: { request: async () => false },
    events: { emit: (type, data) => getEventBus().publish('agent', type, { type, data }, { sessionId, bridgeToRenderer: false }) },
    abortSignal: new AbortController().signal,
  };
}

export async function resumeTeam(coordinator: ParallelAgentCoordinator, registry: RunRegistry,
  state: AgentTeamCheckpointState, plan: RunRehydrationPlan, executionContext: SubagentExecutionContext) {
  const scope = state.scope;
  const teams = getParallelAgentCoordinatorRegistry();
  const emitter = getSwarmEventEmitter();
  let compatibility: ReturnType<typeof createAgentTeamGraphCompatibility> | undefined;
  let projected = false;
  try {
    const controller = registry.resumeAgentTeam(plan, state);
    coordinator.initialize({ executionContext, scope, durableController: controller });
    const tasks = state.taskGraph.flatMap(n => n.definition ? [n.definition] : []);
    // Same projection as the launch path, so the panel and saved history follow the resumed members.
    compatibility = createAgentTeamGraphCompatibility({
      emitter, scope, tasks, coordinator,
      settled: state.taskGraph.filter(n => n.definition?.waitFor !== 'observe' && n.status !== 'prepared' && n.status !== 'pending'),
    });
    const result = await coordinator.executeParallel(tasks, compatibility.adapter);
    const status = executionContext.abortSignal.aborted || result.results.some(r => r.cancelled)
      ? 'cancelled' : result.success ? 'completed' : 'failed';
    compatibility.setTerminalProjection({
      cancelled: status === 'cancelled', result, aggregation: aggregateTeamResults(result.results, result.totalDuration),
    });
    await compatibility.adapter.flushTerminals();
    projected = true;
    if (status === 'cancelled') await controller.cancel('parent-cancel');
    await controller.terminal(status);
    if (teams.get(scope) === coordinator) teams.finalize(scope, status);
  } catch (error) {
    logger.error('Team recovery interrupted', { error: String(error) });
    if (teams.get(scope) === coordinator) teams.delete(scope);
    if (!projected) {
      // Nothing executes any more. Do not leave members shown as working.
      emitter.cancelled(scope);
      closeInterruptedSwarmRun(scope);
    }
  } finally {
    compatibility?.dispose();
  }
}
