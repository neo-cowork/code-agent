import type { RunRehydrationPlan } from '../runtime/durableRunStores';
import type { RunRegistry } from '../runtime/runRegistry';
import { isRunPathInsideWorkspace, resolveCanonicalRunPath } from '../runtime/runContext';
import { isTerminalRunStatus } from '../../shared/contract/durableRun';
import { getDatabase } from '../services/core/databaseService';
import { getSessionManager } from '../services/infra/sessionManager';
import { resolveSessionDefaultModelConfig } from '../services/core/sessionDefaults';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { getEventBus } from '../services/eventing/bus';
import type { AgentTeamCheckpointState } from './agentTeamDurableTypes';
import type { SubagentExecutionContext } from './subagentExecutorTypes';
import { getParallelAgentCoordinatorRegistry, type ParallelAgentCoordinator } from './parallelAgentCoordinator';
import { stableAgentTeamApprovalId, stableAgentTeamRunId } from './agentTeamDurableAdapter';
import { unreachableMembers } from './teamWake';
import { createAgentTeamGraphCompatibility } from './agentTeamGraphCompatibility';
import { aggregateTeamResults } from './resultAggregator';
import { getSwarmEventEmitter } from './swarmEventPublisher';
import { closeInterruptedSwarmRun } from './swarmTraceStartupRecovery';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('TeamWakeRecovery');

/**
 * The lead run and its Team hold separate leases, so after a crash the Team can be claimed first.
 * Returns when the lead becomes claimable, or undefined if it is claimed, has ended or is alive elsewhere.
 * Only the process that lost this Team can still hold a lapsing lead lease, so a Team waits at most once.
 */
export async function leadClaimableAt(state: AgentTeamCheckpointState, plan: RunRehydrationPlan,
  registry: RunRegistry, now: number): Promise<number | undefined> {
  if (registry.hasDurableOwner(state.parentRunId)) return;
  const lead = await getDatabase().getDurableRunRepository().get(state.parentRunId);
  if (!lead?.owner || isTerminalRunStatus(lead.status) || lead.owner.leaseExpiresAt <= now
    || lead.owner.processInstanceId !== plan.previousAttempt.processInstanceId) return;
  return lead.owner.leaseExpiresAt;
}

export async function recoveryContext(state: AgentTeamCheckpointState, plan: RunRehydrationPlan,
  registry: RunRegistry): Promise<SubagentExecutionContext | undefined> {
  const { scope, resume, parentRunId, taskGraph, pendingApprovalRefs } = state;
  const { runId, sessionId, treeId } = scope;
  // Dispatch drops the model of an external-engine member. A member that has not started still has it.
  const model = taskGraph.find(n => n.model)?.model;
  const unreachable = unreachableMembers(taskGraph);
  // A recovered graph has no live lead settlement to publish the checked file.
  // Preserve the private checkpoint for review; never replay a paid correction.
  if (taskGraph.some(n => n.definition?.check)) return;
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
    // Nobody else is left to continue.
    || (unreachable.size && !taskGraph.some(n => n.status === 'prepared' && n.definition?.waitFor !== 'observe' && !unreachable.has(n.id)))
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
  const standDown = () => {
    if (teams.get(scope) === coordinator) teams.delete(scope);
    if (projected) return;
    // Nothing executes any more. Do not leave members shown as working.
    emitter.cancelled(scope);
    closeInterruptedSwarmRun(scope);
  };
  try {
    const unreachable = unreachableMembers(state.taskGraph);
    const controller = registry.resumeAgentTeam(plan, {
      ...state, taskGraph: state.taskGraph.map(n => unreachable.has(n.id) ? { ...n, unreachable: true } : n),
    });
    coordinator.initialize({ executionContext, scope, durableController: controller });
    const tasks = state.taskGraph.flatMap(n => n.definition ? [n.definition] : []);
    // Same projection as the launch path, so the panel and saved history follow the resumed members.
    compatibility = createAgentTeamGraphCompatibility({
      emitter, scope, tasks, coordinator,
      settled: state.taskGraph.filter(n => n.definition?.waitFor !== 'observe' && n.status !== 'prepared' && n.status !== 'pending'),
    });
    const result = await coordinator.executeParallel(tasks.filter(t => !unreachable.has(t.id)), compatibility.adapter);
    const status = executionContext.abortSignal.aborted || result.results.some(r => r.cancelled)
      ? 'cancelled' : result.success ? 'completed' : 'failed';
    if (unreachable.size && status !== 'cancelled') {
      await controller.requireReview?.('TEAM_LEAD_UNREACHABLE');
      return standDown();
    }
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
    standDown();
  } finally {
    compatibility?.dispose();
  }
}
