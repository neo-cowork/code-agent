import { defaultLaunchSummary } from '../../shared/constants/pendingApproval';
import type { SwarmRunScope } from '../../shared/contract/swarm';
import { normalizeCancellationReason } from '../../shared/contract/cancellation';
import { stableAgentTeamApprovalId } from './agentTeamDurableAdapter';
import { getHostUiLocale } from '../config/hostUiLocale';
import { divisionCopy } from '../../shared/i18n/taskDivision';
import { stripWorkdirPrefix } from './workdirPrefix';
import {
  agentTeamTaskPermissionProfile,
  getAgentTeamDurableRuntime,
} from './agentTeamDurableAdapter';
import type { AgentTeamDurableController, AgentTeamDurableStartInput } from './agentTeamDurableTypes';
import type { AgentTask } from './parallelAgentCoordinatorTypes';
import type { ModelConfig } from '../../shared/contract';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import type { MultiagentExecutionResult } from './multiagentExecutionTypes';
import {
  getSwarmLaunchApprovalGate,
  type SwarmLaunchApprovalResult,
} from './swarmLaunchApproval';

export async function requestDurableAgentTeamLaunchApproval(input: {
  controller: AgentTeamDurableController;
  scope: SwarmRunScope;
  tasks: AgentTask[];
  readonlyRoles: readonly string[];
  abortSignal?: AbortSignal;
}): Promise<SwarmLaunchApprovalResult> {
  const launchGate = getSwarmLaunchApprovalGate();
  const cancelPendingLaunch = () => {
    const reason = normalizeCancellationReason(input.abortSignal?.reason, 'parent-cancel');
    launchGate.cancelRun(input.scope, reason);
  };
  input.abortSignal?.addEventListener('abort', cancelPendingLaunch, { once: true });
  const approvalId = stableAgentTeamApprovalId(input.scope.runId);
  try {
    await input.controller.markApprovalWaiting(approvalId);
    const approval = await launchGate.requestApproval({
      scope: input.scope,
      requestId: approvalId,
      summary: input.tasks.some(t => t.division === 'library')
        ? divisionCopy[getHostUiLocale()].save
        : defaultLaunchSummary(input.tasks.length),
      tasks: input.tasks.map((task) => ({
        id: task.id,
        role: task.role,
        ...(task.explicitName ? { explicitName: task.explicitName } : {}),
        task: task.division ? stripWorkdirPrefix(task.task).split('\n')[0] : stripWorkdirPrefix(task.task),
        ...(task.division ? { divisionDuty: task.check?.kind } : {}),
        dependsOn: task.dependsOn,
        tools: [...task.tools],
        writeAccess: !input.readonlyRoles.includes(task.role.toLowerCase()),
      })),
    });
    await input.controller.resolveApproval(
      approvalId,
      approval.approved ? 'approved' : 'rejected',
    );
    return approval;
  } finally {
    input.abortSignal?.removeEventListener('abort', cancelPendingLaunch);
  }
}

export function startAgentTeamDurableController(input: {
  scope: SwarmRunScope;
  parentRunId: string;
  logicalOperationId: string;
  tasks: AgentTask[];
  modelConfig: ModelConfig;
  resume?: AgentTeamDurableStartInput['resume'];
}): Promise<AgentTeamDurableController> {
  return getAgentTeamDurableRuntime().start({
    scope: input.scope,
    parentRunId: input.parentRunId,
    logicalOperationId: input.logicalOperationId,
    sideEffect: input.tasks.some((task) => agentTeamTaskPermissionProfile(task) !== 'readonly'),
    tasks: input.tasks,
    resume: input.resume,
    model: {
      provider: String(input.modelConfig.provider),
      model: String(input.modelConfig.model),
    },
  });
}

export async function prepareAgentTeamDurableController(input: {
  scope: SwarmRunScope;
  parentRunId: string;
  logicalOperationId: string;
  tasks: AgentTask[];
  modelConfig: ModelConfig;
  resume?: AgentTeamDurableStartInput['resume'];
}): Promise<
  | { controller: AgentTeamDurableController }
  | { result: MultiagentExecutionResult }
> {
  try {
    return { controller: await startAgentTeamDurableController(input) };
  } catch (error) {
    console.warn('[AgentTeam] durable 准备失败', error);
    return {
      result: {
        success: false,
        error: `Agent Team durable preparation failed: ${error instanceof Error ? error.message : String(error)}`,
        metadata: { failureCode: AgentFailureCode.ModelError },
      },
    };
  }
}
