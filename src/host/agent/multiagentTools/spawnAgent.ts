import { readSubagentResultImages } from '../../../shared/contract/subagentResultImage';
import { TEAM_CHECK_GRAPH_INVALID, TEAM_CHECK_MEMBER_USD } from '../../../shared/constants/teamCheck';
import { checkedOutcome, validateCheckedGraph } from '../teamCheck';
import { executeSingleSpawnAgent } from './spawnSingleAgent';
import { withWorkdirPrefix } from '../workdirPrefix';
// ============================================================================
// Spawn Agent — execute helpers
// Gen 7: Multi-Agent capability
//
// P1 Wave 3 multiagent native: 原 spawnAgentTool / agentSpawnTool (legacy Tool)
// 已删除，protocol 入口在 src/host/tools/modules/multiagent/spawnAgent.ts。
// 本文件仅保留：
//   - executeSpawnAgent(params, ctx)  — single + parallel mode 入口
//   - getSpawnedAgent / listSpawnedAgents / SpawnedAgent
//     已拆至 ./spawnAgentStatus.ts（N-SUBAGENT-ZEROTOOLS 返修：max-lines 硬限）
//   - DEFAULT_ISOLATION map
// ============================================================================

import {
  AgentFailureCode,
  inferAgentFailureCode,
} from '../../../shared/contract/agentFailure';
import { routeFailureCode } from '../../../shared/contract/cancellation';
import {
  createScopedSwarmAgentId,
  type SwarmRunScope,
} from '../../../shared/contract/swarm';
import {
  buildAgentTeamFailureRecoveryProposal,
  buildRecoveryPriorProjection,
  recordLongTaskRecoveryProposal,
} from '../../handoff/longTaskRecoveryProposal';
import { bindBrowserPoolReleaseHook } from '../../services/infra/browserPool';
import { bindFileOwnershipReleaseHook } from '../../services/infra/fileOwnershipRegistry';
import { createLogger } from '../../services/infra/logger';
import { getWorkspaceWorktreeService } from '../../services/worktree/workspaceWorktreeService';
import { withRunTraceContext } from '../../telemetry/runTraceContext';
import {
  getAgentMaxBudget,
  getAgentMaxIterations,
  getAgentPrompt,
  getAgentTools,
  getPredefinedAgent,
  getSubagentEngine,
  listPredefinedAgents,
} from '../agentDefinition';
import {
  stableAgentTeamRunId,
} from '../agentTeamDurableAdapter';
import {
  prepareAgentTeamDurableController,
  requestDurableAgentTeamLaunchApproval,
} from '../agentTeamDurableLaunch';
import type { AgentTeamDurableController } from '../agentTeamDurableTypes';
import { createAgentTeamGraphCompatibility } from '../agentTeamGraphCompatibility';
import {
  createCoordinatorSession,
  shouldActivateCoordinator,
} from '../coordinatorMode';
import { applyCacheControl, buildForkContexts, shouldUseForkMode } from '../forkContext.js';
import { SUBAGENT_SUFFIXES, isCoreAgent, type CoreAgentId } from '../hybrid/coreAgents';
import type { MultiagentExecutionResult } from '../multiagentExecutionTypes';
import {
  getParallelAgentCoordinator,
  getParallelAgentCoordinatorRegistry,
  type AgentTask,
  type ParallelCoordinatorTerminalStatus,
} from '../parallelAgentCoordinator';
import { resolveAgentDisplayNames } from '../resolveAgentDisplayNames';
import { aggregateTeamResults } from '../resultAggregator';
import { isToolWriteReadonlyRole } from '../routingToolPolicy';
import { checkRoleCapabilityForTask } from '../../routing/roleCapabilityGate';
import { getSpawnGuard } from '../spawnGuard';
import { FINDINGS_PROMPT } from '../teamSubmission';
import { asksHelperToQuestionUser, helperCannotAskUser } from '../helperQuestionIntent';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../../shared/constants/tools';
import type { SubagentExecutionContext } from '../subagentExecutorTypes';
import { getSwarmEventEmitter } from '../swarmEventPublisher';
import { detectCycles, validateNoCycles } from '../taskDag.js';
import { getParallelCancellationResult, isCancelledTaskError } from './parallelCancellation';
import { SWARM_STATUS_REPORT_SUFFIX } from './statusReport';

const logger = createLogger('SpawnAgent');

/**
 * spawn_agent / AgentSpawn protocol-native execution service.
 */
export async function executeSpawnAgent(
  params: Record<string, unknown>,
  context: SubagentExecutionContext,
): Promise<MultiagentExecutionResult> {
  const { managedAgentId, ...childContext } = context;
  context = childContext;
    const parallel = params.parallel as boolean | undefined;
    const agents = params.agents as Array<{ role: string; task: string; name?: string; maxBudget?: number; waitFor?: AgentTask['waitFor']; dependsOn?: string[]; ownedPaths?: string[] }> | undefined;

    // Check for required context
    if (!context.modelConfig) {
      return {
        success: false,
        error: 'spawn_agent requires modelConfig in context',
        metadata: {
          failureCode: AgentFailureCode.ModelError,
        },
      };
    }

    const guard = getSpawnGuard();
    bindFileOwnershipReleaseHook(guard);
    // Legacy pool keys are the agent id. Release that entry when the agent finishes.
    bindBrowserPoolReleaseHook(guard);

    // ========================================================================
    // spawn 嵌套深度截断（执行层防线）
    // ========================================================================
    const parentDepth = context.spawnDepth ?? 0;
    const childDepth = parentDepth + 1;
    const maxDepth = guard.getMaxDepth(context.spawnMaxDepth);
    if (!guard.checkDepth(childDepth, context.spawnMaxDepth)) {
      return {
        success: false,
        error: `DEPTH_LIMIT: spawn 嵌套深度超限（current depth ${childDepth} exceeds maxDepth ${maxDepth}）。请改用本层已有上下文继续汇总，或让父 agent 重新拆分任务。`,
        metadata: {
          cancellationReason: 'depth-limit',
          failureRouting: routeFailureCode('depth-limit'),
          failureCode: inferAgentFailureCode({ cancellationReason: 'depth-limit' }),
          childDepth,
          maxDepth,
        },
      };
    }
    const treeId = context.swarmRunScope?.treeId || context.spawnTreeId || context.sessionId || 'default';

    // Handle parallel execution mode
    if (parallel && agents && agents.length > 0) {
      return executeParallelAgents(agents, {
        ...context,
        spawnDepth: childDepth,
        spawnMaxDepth: context.spawnMaxDepth,
        spawnTreeId: treeId,
        swarmRunScope: context.swarmRunScope,
        spawnQueueTimeoutMs: context.spawnQueueTimeoutMs,
        spawnParentStartedAt: context.spawnParentStartedAt,
        spawnParentTimeoutMs: context.spawnParentTimeoutMs,
        parentRemainingBudget: context.parentRemainingBudget,
        spawnParentAgentId: context.spawnParentAgentId,
      }, Boolean(managedAgentId));
    }

    return executeSingleSpawnAgent(params, context, childDepth, treeId, managedAgentId);
}

/**
 * Backward-compatible type for spawned agent status.
 * 已拆至 ./spawnAgentStatus.ts（max-lines 硬限），消费方直接从该文件 import。
 */

// AgentSpawn (PascalCase variant) shares execute body with spawn_agent — the
// schema-level distinction is now in spawnAgent.schema.ts. Both protocol entries
// dispatch to executeSpawnAgent above.

// Execute multiple agents in parallel using the ParallelAgentCoordinator
interface TeamCheckPlan {
  division?: { sources: string[]; saveBrief: boolean; hidden: string[] };
  sources: (string | undefined)[];
  openBrief(text: string, onVerified?: (itemId: string) => void): boolean;
}

export async function launchAgentTeam(agents: Array<{ role: string; task: string; name?: string; maxBudget?: number; waitFor?: AgentTask['waitFor']; dependsOn?: string[]; ownedPaths?: string[] }>, context: SubagentExecutionContext, checks?: TeamCheckPlan): Promise<MultiagentExecutionResult> {
  return executeParallelAgents(agents, context, false, checks);
}

async function executeParallelAgents(
  agents: Array<{ role: string; task: string; name?: string; maxBudget?: number; waitFor?: AgentTask['waitFor']; dependsOn?: string[]; ownedPaths?: string[] }>,
  context: SubagentExecutionContext,
  background = false,
  checks?: TeamCheckPlan,
): Promise<MultiagentExecutionResult> {
  if (!background && agents.some(agent => asksHelperToQuestionUser(agent))) {
    return helperCannotAskUser();
  }

  if (!context.sessionId) {
    return {
      success: false,
      error: 'Parallel Agent Team requires a sessionId for run isolation.',
      metadata: { failureCode: AgentFailureCode.ModelError },
    };
  }

  if (context.swarmRunScope && context.swarmRunScope.sessionId !== context.sessionId) {
    return {
      success: false,
      error: 'Inherited Agent Team scope does not match the active session.',
      metadata: { failureCode: AgentFailureCode.ModelError },
    };
  }
  const parentNativeRunId = context.swarmRunScope?.parentNativeRunId ?? context.runId;
  if (!parentNativeRunId) {
    return {
      success: false,
      error: 'Parallel Agent Team requires a Native Run identity.',
      metadata: { failureCode: AgentFailureCode.ModelError },
    };
  }
  if (context.runId && context.runId !== parentNativeRunId) {
    return {
      success: false,
      error: 'Inherited Agent Team scope does not match the active Native Run.',
      metadata: { failureCode: AgentFailureCode.ModelError },
    };
  }
  const logicalOperationId = context.currentToolCallId?.trim();
  if (!logicalOperationId) {
    return {
      success: false,
      error: 'Parallel Agent Team requires a stable logical tool call id for Durable Run recovery.',
      metadata: { failureCode: AgentFailureCode.ModelError },
    };
  }
  const newRunId = stableAgentTeamRunId(parentNativeRunId, logicalOperationId);
  const runScope: SwarmRunScope = {
    sessionId: context.sessionId,
    runId: newRunId,
    treeId: context.swarmRunScope?.treeId ?? newRunId,
    parentNativeRunId,
  };
  const emitter = getSwarmEventEmitter();
  const guard = getSpawnGuard();

  // ========================================================================
  // Task DAG: 依赖环检测（在 spawn 之前验证）
  // ========================================================================
  const hasDependencies = agents.some(a => a.dependsOn && a.dependsOn.length > 0);
  if (hasDependencies) {
    // 构建 dependencies map: taskId -> Set<blockerIds>
    // 使用 role_index 作为 taskId（与下方 tasks 映射一致）
    const depMap = new Map<string, Set<string>>();
    for (let i = 0; i < agents.length; i++) {
      const agent = agents[i];
      const taskId = createScopedSwarmAgentId(runScope, `agent_${agent.role}_${i}`);
      const blockers = new Set<string>();
      if (agent.dependsOn) {
        for (const dep of agent.dependsOn) {
          // 尝试将 role 名解析为 taskId（与下方 Phase 2 解析逻辑一致）
          const resolvedIdx = agents.findIndex(a => a.role === dep);
          const resolvedId = resolvedIdx >= 0
            ? createScopedSwarmAgentId(runScope, `agent_${dep}_${resolvedIdx}`)
            : dep;
          blockers.add(resolvedId);
        }
      }
      depMap.set(taskId, blockers);
    }

    if (!validateNoCycles(depMap)) {
      const cycles = detectCycles(depMap);
      const cycleStr = cycles.map(c => c.join(' → ')).join('; ');
      return {
        success: false,
        error: `Cannot spawn parallel agents: dependency cycle detected. Cycles: ${cycleStr}`,
      };
    }
  }

  // Convert to AgentTask format
  // Phase 1: 生成稳定的 ID 并建立 role→id 映射（用于解析 dependsOn）
  const roleToId = new Map<string, string>();
  const cwd = context.cwd;

  // Disabled tools lists
  const disabledTools = guard.getDisabledTools(background);
  const readonlyDisabledTools = guard.getReadonlyDisabledTools(background);
  // 工具写只读的角色名（供审批卡显示 writeAccess，与下面的工具过滤同一判定，避免两处口径不一）。
  const toolReadonlyRoleNames = new Set<string>();
  // A4：实例显示名 —— 模型 name 优先，同批 role 重复才 role-1/role-2
  const displayNames = resolveAgentDisplayNames(agents);

  const tasks: AgentTask[] = agents.map((agent, index) => {
    const agentConfig = getPredefinedAgent(agent.role);
    if (!agentConfig) {
      const availableIds = listPredefinedAgents().map(a => a.id);
      throw new Error(
        `Unknown agent: ${agent.role}. Available agents: ${availableIds.join(', ')}`
      );
    }

    // 使用 role_index 作为稳定 ID，避免 Date.now() 导致 dependsOn 无法匹配
    const taskId = createScopedSwarmAgentId(runScope, `agent_${agent.role}_${index}`);
    roleToId.set(agent.role, taskId);
    // 也支持 "role-index" 格式引用
    roleToId.set(`${agent.role}-${index}`, taskId);

    // 根据 task 内容过滤文档工具 — 代码任务不需要文档/Excel 专用读取工具
    const DOCUMENT_TOOLS = ['read_pdf', 'read_docx', 'read_xlsx', 'ReadDocument', 'ExcelAutomate'];
    const taskLower = agent.task.toLowerCase();
    const needsDocTools = DOCUMENT_TOOLS.some(t => taskLower.includes(t.toLowerCase()))
      || /\.(pdf|docx|xlsx|doc|xls)\b/.test(taskLower);
    let tools = getAgentTools(agentConfig);
    if (background) tools = [...new Set([...tools, ASK_USER_QUESTION_TOOL_NAMES[0]])];
    if (!needsDocTools) {
      tools = tools.filter(t => !DOCUMENT_TOOLS.includes(t));
    }

    // SpawnGuard: filter disabled tools (P2 + P3 readonly enforcement)
    // 工具写只读判定走单一真源，与单发路径 (site 1) 共用同一 helper。
    const isReadonly = isToolWriteReadonlyRole(agent.role, agentConfig);
    if (isReadonly) toolReadonlyRoleNames.add(agent.role.toLowerCase());
    const toolsToDisable = isReadonly ? readonlyDisabledTools : disabledTools;
    tools = tools.filter(t => !toolsToDisable.includes(t));

    // 注入 subagent suffix
    let systemPrompt = getAgentPrompt(agentConfig);
    if (isCoreAgent(agent.role)) {
      const suffix = SUBAGENT_SUFFIXES[agent.role as CoreAgentId];
      if (suffix) {
        systemPrompt += suffix;
      }
    }
    // 协作可见性（P1-3）：所有并行子代理统一自报 STATUS/DECISION，喂给讨论流
    systemPrompt += SWARM_STATUS_REPORT_SUFFIX;

    return {
      id: taskId,
      role: agent.role,
      name: displayNames[index],
      explicitName: typeof agent.name === 'string' ? agent.name.trim() || null : null,
      task: withWorkdirPrefix(cwd, agent.task),
      systemPrompt,
      tools,
      maxIterations: getAgentMaxIterations(agentConfig),
      dependsOn: agent.dependsOn,
      waitFor: agent.waitFor,
      engine: getSubagentEngine(agent.role),
      maxBudget: agent.maxBudget,
      ownedPaths: agent.ownedPaths,
      readonly: isReadonly,
    };
  });

  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index];
    const capabilityCheck = checkRoleCapabilityForTask({
      task: agents[index].task,
      role: task.role,
      roleName: task.name,
      tools: task.tools,
    });
    if (!capabilityCheck.compatible) {
      return {
        success: false,
        error: capabilityCheck.error,
        metadata: {
          code: 'ROLE_CAPABILITY_MISMATCH',
          role: task.role,
          missingCapability: capabilityCheck.missingCapability,
          failureCode: AgentFailureCode.ToolUnavailable,
        },
      };
    }
  }

  // Phase 2: 解析 dependsOn — 将 role 名称映射到实际 task ID
  for (const task of tasks) {
    if (task.dependsOn) {
      task.dependsOn = task.dependsOn.map(dep => {
        // 优先精确匹配 task ID
        if (tasks.some(t => t.id === dep)) return dep;
        // 再尝试 role→id 映射
        return roleToId.get(dep) || dep;
      });
    }
  }

  // Only host-compiled recipes supply this argument. Never trust a model's tool parameters for review authority.
  if (checks) {
    const lead = tasks[tasks.length - 1];
    lead.check = { kind: 'lead' };
    lead.dependsOn = [];
    checks.sources.forEach((source, index) => {
      if (!source) return;
      const reviewer = tasks[index];
      const author = tasks.find(t => t.id === reviewer.dependsOn?.[0]);
      if (!author) throw new Error(TEAM_CHECK_GRAPH_INVALID);
      author.check = { kind: 'author', source, hidden: checks.division?.hidden };
      reviewer.check = { kind: 'review', source, authorId: author.id };
      if (checks.division) {
        reviewer.check.additional = checks.division.sources.slice(1).map((label, i) => {
          const next = tasks.find(t => t.id === reviewer.dependsOn?.[i + 1]);
          if (!next) throw new Error(TEAM_CHECK_GRAPH_INVALID);
          next.check = { kind: 'author', source: label, hidden: checks.division?.hidden };
          return { source: label, authorId: next.id };
        });
      }
      reviewer.waitFor = 'handoff';
      lead.dependsOn?.push(reviewer.id);
    });
    for (const task of tasks) {
      const config = getPredefinedAgent(task.role);
      if (!config) throw new Error(TEAM_CHECK_GRAPH_INVALID);
      if (checks.division) task.division = checks.division.saveBrief ? 'library' : 'chat';
      task.systemPrompt = checks.division && task.check?.kind === 'author' ? FINDINGS_PROMPT : String(getAgentPrompt(config));
      task.tools = task.check?.kind === 'author' && (!checks.division || context.allowedToolNames?.includes('Read'))
        ? task.tools.filter(t => t === 'Read') : [];
      // No checked member writes the workspace. The lead's one write is the brief the host saves to the library.
      task.readonly = true;
      if (task.check?.kind === 'lead' && task.division === 'library') toolReadonlyRoleNames.delete(task.role.toLowerCase());
      else toolReadonlyRoleNames.add(task.role.toLowerCase());
      task.maxBudget = Math.min(TEAM_CHECK_MEMBER_USD, task.maxBudget ?? Infinity, getAgentMaxBudget(config) ?? Infinity);
    }
    validateCheckedGraph(tasks);
  }

  const durablePreparation = await prepareAgentTeamDurableController({
    scope: runScope, parentRunId: parentNativeRunId, logicalOperationId, tasks,
    modelConfig: context.modelConfig,
    resume: !background && !context.spawnParentAgentId ? {
      spawnQueueTimeoutMs: context.spawnQueueTimeoutMs, spawnParentStartedAt: context.spawnParentStartedAt,
      spawnParentTimeoutMs: context.spawnParentTimeoutMs, parentRemainingBudget: context.parentRemainingBudget,
      workspaceScope: context.workspaceScope, toolScope: context.toolScope, capabilityManifest: context.capabilityManifest,
      allowedToolNames: context.allowedToolNames, deniedToolNames: context.deniedToolNames,
      executionTopology: context.executionTopology,
      cwd: context.cwd, workspace: context.workspace ?? context.cwd, sourceMessageId: context.sourceMessageId,
      spawnDepth: context.spawnDepth, spawnMaxDepth: context.spawnMaxDepth, currentToolCallId: logicalOperationId,
    } : undefined,
  });
  if ('result' in durablePreparation) return durablePreparation.result;
  const durableController: AgentTeamDurableController = durablePreparation.controller;

  // ========================================================================
  // Coordinator Mode: 3+ agent 时自动激活任务编排
  // ========================================================================
  let coordSession: ReturnType<typeof createCoordinatorSession> | undefined;
  if (shouldActivateCoordinator(tasks.length)) {
    coordSession = createCoordinatorSession();
    try {
      coordSession.decompose(
        tasks.map(t => t.task).join('\n'),
        tasks.map(t => ({
          id: t.id,
          description: t.task,
          dependsOn: t.dependsOn,
        }))
      );
    } catch {
      // decompose 失败（如循环依赖）不阻塞执行，上面已有独立的环检测
      coordSession = undefined;
    }
  }

  const cancelledBeforeApproval = getParallelCancellationResult(context.abortSignal);
  if (cancelledBeforeApproval) {
    await durableController.cancel('parent-cancel');
    await durableController.terminal('cancelled', 'parent-cancel');
    return cancelledBeforeApproval;
  }
  const coordinatorRegistry = getParallelAgentCoordinatorRegistry();
  const coordinator = getParallelAgentCoordinator(runScope);
  try {
    coordinator.initialize({
      background,
      waiterAgentId: context.spawnParentAgentId,
      executionContext: {
        ...context,
        spawnTreeId: runScope.treeId,
        swarmRunScope: runScope,
        // A nested parallel Team is a new run root. Parent cancellation is bridged
        // through abortSignal; carrying the parent run's agent id would create a
        // cross-run SpawnGuard edge.
        spawnParentAgentId: undefined,
      },
      scope: runScope,
      durableController,
      onMemberWorktreeCreated: async (event) => {
        try {
          await getWorkspaceWorktreeService().registerExistingMemberWorktree({
            sessionId: runScope.sessionId,
            ownerMemberId: event.taskId,
            worktreePath: event.worktreePath,
            branchName: event.worktreeBranch,
            parentWorktreePath: event.parentWorktreePath,
          });
        } catch (err) {
          logger.debug('Failed to register member worktree', {
            taskId: event.taskId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    });
  } catch (error) {
    coordinatorRegistry.finalize(runScope, 'failed');
    await durableController.terminal('failed', error instanceof Error ? error.message : String(error));
    throw error;
  }
  let launchApproval;
  try {
    launchApproval = await requestDurableAgentTeamLaunchApproval({
      controller: durableController,
      scope: runScope,
      tasks,
      readonlyRoles: [...toolReadonlyRoleNames],
      abortSignal: context.abortSignal,
    });
  } catch (error) {
    coordinatorRegistry.finalize(runScope, 'failed');
    await durableController.terminal('failed', error instanceof Error ? error.message : String(error));
    throw error;
  }

  const cancelledAfterApproval = getParallelCancellationResult(context.abortSignal);
  if (cancelledAfterApproval) {
    await durableController.cancel('parent-cancel');
    await durableController.terminal('cancelled', 'parent-cancel');
    coordinatorRegistry.finalize(runScope, 'cancelled');
    return cancelledAfterApproval;
  }

  if (!launchApproval.approved) {
    const reason = launchApproval.feedback?.trim();
    await durableController.cancel(reason || 'launch-rejected');
    await durableController.terminal('cancelled', reason || 'launch-rejected');
    coordinatorRegistry.finalize(runScope, 'cancelled');
    return {
      success: false,
      error: checks?.division ? 'declined' : reason ? `Parallel launch rejected: ${reason}` : 'Parallel launch rejected by user',
    };
  }

  // ========================================================================
  // Fork Cache: 多 subagent 共享前缀，最大化 Prompt Cache 命中
  // ========================================================================
  if (shouldUseForkMode(tasks.length) && context.messages && context.messages.length > 0) {
    try {
      const childPrompts = tasks.map(t => t.task);
      const forkContexts = buildForkContexts({
        systemPrompt: tasks[0].systemPrompt || '',
        tools: [], // 工具定义由 executor 注入，此处仅用于缓存前缀
        messages: context.messages,
        childPrompts,
      });

      // 将 fork 后的 childDirective 回写到各 task
      for (let i = 0; i < tasks.length && i < forkContexts.length; i++) {
        tasks[i].task = forkContexts[i].childDirective;
      }

      // 对共享消息应用 cache_control 标记
      applyCacheControl(context.messages);
    } catch (err) {
      // Fork cache 失败不应阻止任务执行
      console.warn('[SpawnAgent] Fork cache setup failed, continuing without cache optimization:', err);
    }
  }

  const compatibility = createAgentTeamGraphCompatibility({ emitter, scope: runScope, tasks, coordinator, coordSession });

  const onRunAbort = () => coordinator.abortAllRunning('run_cancelled');
  if (context.abortSignal?.aborted) {
    onRunAbort();
  } else {
    context.abortSignal?.addEventListener('abort', onRunAbort, { once: true });
  }

  let pauseReason: string | undefined;
  let terminalStatus: ParallelCoordinatorTerminalStatus | undefined;
  try {
    const result = durableController.traceContext
      ? await withRunTraceContext(durableController.traceContext, () => coordinator.executeParallel(tasks, compatibility.adapter))
      : await coordinator.executeParallel(tasks, compatibility.adapter);

    // Aggregate results
    const aggregation = aggregateTeamResults(result.results, result.totalDuration);
    const totalTokensUsed = result.results.reduce((sum, taskResult) => sum + (taskResult.tokensUsed ?? 0), 0);
    const resultByTaskId = new Map(result.results.map((taskResult) => [taskResult.taskId, taskResult]));
    const wasCancelled = Boolean(context.abortSignal?.aborted)
      || result.results.some((taskResult) => taskResult.cancelled || isCancelledTaskError(taskResult.error))
      || result.errors.some((error) => isCancelledTaskError(error.error));
    compatibility.setTerminalProjection({ cancelled: wasCancelled, result, aggregation });

    const images = readSubagentResultImages(result.results.flatMap(member => member.success ? member.images ?? [] : []));
    if (checks) {
      // Corrections carry the prior draft in the durable definition, never in the new result.
      const definitions = new Map(durableController.getState().taskGraph.map(n => [n.id, n.definition]));
      const outcome = checkedOutcome(tasks.map(t => definitions.get(t.id) ?? t), result.results, wasCancelled);
      const ready = result.success && !!outcome.output;
      let itemId: string | undefined;
      const success = ready && !!outcome.output && checks.openBrief(outcome.output, id => { itemId = id; });
      if (success && checks.division?.saveBrief && itemId) await durableController.recordBrief?.(itemId);
      if (ready && !success) outcome.reason = 'file';
      compatibility.setTerminalProjection({ cancelled: wasCancelled, result: { ...result, success }, aggregation,
        verification: {
          passed: outcome.checks.every(c => c.passed), taskType: 'attribution',
          score: outcome.checks.filter(c => c.passed).length / outcome.checks.length,
          checks: outcome.checks.map((c, i) => ({ ...c, name: String(i + 1) })), durationMs: result.totalDuration,
        },
      });
      terminalStatus = wasCancelled ? 'cancelled' : success ? 'completed' : 'failed';
      if (!success && !wasCancelled) pauseReason = outcome.reason;
      await compatibility.adapter.flushTerminals();
      return {
        success, output: success ? outcome.output : undefined, error: success ? undefined : outcome.reason,
        metadata: { ...runScope, cost: aggregation.totalCost, tokensUsed: totalTokensUsed,
          ...(success && images.length ? { images } : {}),
          drafts: outcome.drafts, outstanding: outcome.checks.filter(c => !c.passed).map(c => c.name) },
      };
    }
    if (wasCancelled) {
      terminalStatus = 'cancelled';
      await compatibility.adapter.flushTerminals();
      logger.info('Parallel team members cancelled and tool result returned to parent run', {
        milestone: 'parallel_team_cancelled_returned',
        sessionId: context.sessionId,
        runId: newRunId,
        parentRunId: parentNativeRunId,
        totalMembers: tasks.length,
        completedMembers: result.results.filter((r) => r.success).length,
        failedMembers: result.errors.length,
        durationMs: result.totalDuration,
        background,
      });
      return {
        success: false,
        error: `Parallel execution cancelled: ${result.errors.length} tasks did not complete.`,
        output: aggregation.agentResults.length > 0 ? aggregation.agentResults.map((entry) => {
          const taskResult = resultByTaskId.get(entry.agentId);
          const status = taskResult?.cancelled || isCancelledTaskError(taskResult?.error)
            ? 'cancelled'
            : entry.status;
          return `[${entry.role}] ${status}\n${entry.resultPreview || taskResult?.error || ''}`;
        }).join('\n\n---\n\n') : undefined,
        metadata: {
          cost: aggregation.totalCost,
          tokensUsed: totalTokensUsed,
          ...runScope,
        },
      };
    }

    terminalStatus = result.success ? 'completed' : 'failed';
    await compatibility.adapter.flushTerminals();

    // Format output for main agent (richer than before)
    const agentSummaries = aggregation.agentResults.map((entry) => {
      const filesNote = entry.filesChanged.length > 0
        ? `\nFiles: ${entry.filesChanged.join(', ')}`
        : '';
      const costNote = entry.stats.cost !== undefined
        ? ` · $${entry.stats.cost.toFixed(4)}`
        : '';
      return `[${entry.role}] ${entry.status} in ${entry.stats.durationMs}ms · ${entry.stats.iterations} iter · ${entry.stats.toolCalls ?? 'unavailable'} tool attempts${costNote}\n${entry.resultPreview}${filesNote}`;
    }).join('\n\n---\n\n');

    const filesNote = aggregation.filesChanged.length > 0
      ? `\nFiles changed (${aggregation.filesChanged.length}):\n${aggregation.filesChanged.map(f => `  ${f}`).join('\n')}`
      : '';

    const coordNote = coordSession
      ? `\n- Coordinator mode: active (${coordSession.getStats().completed}/${coordSession.getStats().total} tasks orchestrated)`
      : '';

    if (result.success) {
      logger.info('Parallel team members completed and tool result returned to parent run', {
        milestone: 'parallel_team_completed_returned',
        sessionId: context.sessionId,
        runId: newRunId,
        parentRunId: parentNativeRunId,
        totalMembers: tasks.length,
        completedMembers: result.results.filter((r) => r.success).length,
        failedMembers: result.errors.length,
        durationMs: result.totalDuration,
        background,
        success: true,
      });
      return {
        success: true,
        output: `${aggregation.summary}

Stats:
- Total duration: ${result.totalDuration}ms (${aggregation.speedup.toFixed(1)}x parallel speedup)
- Max parallelism: ${result.parallelism}
- Success rate: ${(aggregation.successRate * 100).toFixed(0)}% (${result.results.filter(r => r.success).length}/${result.results.length})
- Total cost: $${aggregation.totalCost.toFixed(4)}
- Total iterations: ${aggregation.totalIterations} · Total tool attempts (terminal events, including failures/rejections): ${aggregation.unreportedToolCallAgents > 0 ? `at least ${aggregation.totalToolCalls} (${aggregation.unreportedToolCallAgents} agent(s) did not report)` : aggregation.totalToolCalls}${coordNote}
${filesNote}

Agent Results:
${agentSummaries}${coordSession ? '\n\n---\n\n' + coordSession.synthesize() : ''}`,
        metadata: {
          cost: aggregation.totalCost,
          tokensUsed: totalTokensUsed,
          ...(images.length ? { images } : {}),
          ...runScope,
        },
      };
    } else {
      const failedTaskIds = new Set(result.errors.map((entry) => entry.taskId));
      const failedTasks = result.results
        .filter((taskResult) => !taskResult.success || failedTaskIds.has(taskResult.taskId))
        .map((taskResult) => {
          const task = tasks.find((candidate) => candidate.id === taskResult.taskId);
          return {
            taskId: taskResult.taskId,
            role: taskResult.role,
            task: task?.task,
            error: taskResult.error,
          };
        });
      if (failedTasks.length === 0) {
        failedTasks.push(...result.errors.map((entry) => {
          const task = tasks.find((candidate) => candidate.id === entry.taskId);
          return {
            taskId: entry.taskId,
            role: task?.role ?? entry.taskId,
            task: task?.task,
            error: entry.error,
          };
        }));
      }
      recordLongTaskRecoveryProposal(buildAgentTeamFailureRecoveryProposal({
        sessionId: context.sessionId,
        sourceMessageId: context.currentToolCallId ? `agent-team:${context.currentToolCallId}:failure` : undefined,
        totalTasks: tasks.length,
        failedTasks,
        summary: aggregation.summary,
        priorProjection: buildRecoveryPriorProjection(context.sessionId),
      }));
      logger.warn('Parallel team members finished with errors and tool result returned to parent run', {
        milestone: 'parallel_team_completed_returned',
        sessionId: context.sessionId,
        runId: newRunId,
        parentRunId: parentNativeRunId,
        totalMembers: tasks.length,
        completedMembers: result.results.filter((r) => r.success).length,
        failedMembers: result.errors.length,
        durationMs: result.totalDuration,
        background,
        success: false,
      });
      return {
        success: false,
        error: `Parallel execution failed: ${result.errors.length} errors. ${aggregation.summary}`,
        output: agentSummaries + (coordSession ? '\n\n' + coordSession.synthesize() : ''),
        metadata: {
          cost: aggregation.totalCost,
          tokensUsed: totalTokensUsed,
          // 每个助手各自的真实结局：整批 success:false 不能把已完成的助手也读成失败。
          helperOutcomes: tasks.map((task) => {
            const taskResult = resultByTaskId.get(task.id);
            const success = taskResult?.success === true;
            return {
              name: task.name ?? task.role,
              success,
              ...(success ? {} : {
                failureCode: taskResult?.failureCode ?? inferAgentFailureCode({
                  error: taskResult?.error ?? result.errors.find((entry) => entry.taskId === task.id)?.error,
                }),
              }),
            };
          }),
          ...runScope,
        },
      };
    }
  } catch (error) {
    terminalStatus = context.abortSignal?.aborted ? 'cancelled' : 'failed';
    await compatibility.adapter.flushTerminals();
    logger.warn('Parallel team execution threw and error result returned to parent run', {
      milestone: 'parallel_team_failed_returned',
      sessionId: context.sessionId,
      runId: newRunId,
      parentRunId: parentNativeRunId,
      totalMembers: tasks.length,
      background,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      success: false,
      error: `Parallel execution failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  } finally {
    compatibility.dispose();
    context.abortSignal?.removeEventListener('abort', onRunAbort);
    if (terminalStatus === 'cancelled') {
      await durableController.cancel('parent-cancel').catch(() => undefined);
    }
    try {
      if (pauseReason && durableController.requireReview) await durableController.requireReview(pauseReason);
      else await durableController.terminal(terminalStatus ?? 'failed', terminalStatus ? undefined : 'Agent Team exited without terminal classification');
    } finally {
      coordinatorRegistry.finalize(runScope, terminalStatus ?? 'failed');
    }
  }
}
