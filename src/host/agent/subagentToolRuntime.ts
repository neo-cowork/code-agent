import { mailboxWaitReplyCopy } from '../../shared/i18n/mailboxWaitReply';
import { subagentStepDenial } from '../../shared/i18n/subagentStepDenial';
import { getHostUiLocale } from '../config/hostUiLocale';
import { EXCEL_READ_ACTIONS } from '../../shared/constants/excelActions';
import { createRunContext } from '../runtime/runContext';
import { resolveBackgroundWorkspaceAuthority } from '../runtime/workspaceAuthority';
import { createWorkspaceScope, isPathWithinRoot } from '../runtime/workspaceScope';
import { getMemoryDir } from '../lightMemory/indexLoader';
import { ToolExecutor } from '../tools/toolExecutor';
import type { WorkspaceScope } from '../../shared/contract/project';
import { getPermissionLevel } from './orchestrator/modelConfigResolver';
import { permissionModeAutoApproves, type PermissionMode } from '../permissions/modes';
// N-PERM-POLICYVERSION E6：档位解析统一走 resolveSessionPermissionMode（无 override 时
// 读 run 有效视图；子代理链的 sessionId 在模块内映射到本会话活跃 run 的快照）。
import { resolveSessionPermissionMode } from '../tools/toolPermissionClassification';
import { mustAskUnderAcceptEdits } from '../tools/externalSideEffect';
import { isAgentWorktreePath } from './agentWorktreePath';
import { isFullAccessOrdinaryFileWrite, isTaskOutputFileWriteAuthorized } from '../tools/fileWriteClassification';
import { resolveToolAlias } from '../services/toolSearch/deferredTools';
import type { ToolExecutionRequest } from './subagentPipeline';
import type { SubagentExecutionContext } from './subagentExecutorTypes';
import type { SubagentEventIdentity } from './subagentLifecycleEvents';
import { getBackgroundSubagentRegistry } from './backgroundSubagentRegistry';
import { getSpawnGuard } from './spawnGuard';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('SubagentToolRuntime');

/**
 * N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE 修复轮 2：worktree 子代理重建 scope 时保留
 * 父级已授权的附加根（eval-memory）。父 run 的 workspaceScope 是权威授权面，重建只换
 * primary（worktree 根），父级 additional 根原样继承——否则 worktree 子代理的
 * MemoryWrite(scope="global") 目标 <dataDir>/memory/ 落在 worktree 根外，被判
 * PROJECT_SOURCE_OUTSIDE_WORKSPACE，合法记忆任务假阴性（#1686 第二轮「记忆根」形状
 * 往派生链深一层）。与 worktree 根重叠的附加根跳过：createWorkspaceScope 的
 * assertNonOverlappingRoots 会抛，照 buildEvalRunScoping 的双向检查处理。
 *
 * N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE 修复轮 4：整个继承合成（含修复轮 3 的记忆根）
 * 收进 boundaryEnabled 门内。轮 2 把通用附加根继承写在门外——开关关（生产缺省）时
 * 父级 worktree 外附加根也流进子代理 scope，非评测会话里
 * Bash({working_directory: <附加根>}) 从 RUN_WORKSPACE_BOUNDARY 拒变放行，等于默认
 * 松了目录边界（#1686 头号纪律「新行为只在新开关下生效」的反面教材）。现在开关关 =
 * 原样返回 worktreeScope（一根不多、一字段不变），非评测链路零变化。
 */
function inheritParentAdditionalRoots(
  worktreeScope: WorkspaceScope | undefined,
  parentScope: WorkspaceScope | undefined,
  options: { boundaryEnabled: boolean },
): WorkspaceScope | undefined {
  if (!worktreeScope || !parentScope || !options.boundaryEnabled) return worktreeScope;
  const inherited = parentScope.roots
    .filter((root) => root.role !== 'primary')
    .filter((root) => !worktreeScope.roots.some((existing) =>
      isPathWithinRoot(root.path, existing.path) || isPathWithinRoot(existing.path, root.path)));
  const roots = [...worktreeScope.roots, ...inherited];
  // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE 修复轮 3：记忆目录被父级 primary 折叠时仍显式保留。
  // CODE_AGENT_DATA_DIR 指进沙箱是合法用法（#1686 第三轮认过），此时父级
  // buildEvalRunScoping 只产 primary 单根（防 createWorkspaceScope 的
  // assertNonOverlappingRoots 抛，agentAdapter.ts 的重叠检查跳过 eval-memory 根），
  // 上面的附加根继承没有根可继承 ⇒ worktree 子代理的 MemoryWrite(scope="global")
  // 目标 <dataDir>/memory/（worktree 根在沙箱外）仍被判 PROJECT_SOURCE_OUTSIDE_WORKSPACE。
  // 口径（爸拍板）：记忆目录始终显式保留——判据是父级授权过它（它落在父级任一根内，
  // 折叠或显式同权）；🚫 不继承父级 primary 本体，worktree 隔离语义不动。记忆目录
  // 出处与写目标解析同源：getMemoryDir()（writeTargets.ts 的 global-memory 分支同一
  // 派生链，CODE_AGENT_DATA_DIR ?? ~/.code-agent），不拼路径。合成随整个函数在
  // boundaryEnabled 门内（修复轮 4 收口）。
  const memoryDir = getMemoryDir();
  const parentAuthorizedMemory = parentScope.roots
    .some((root) => isPathWithinRoot(memoryDir, root.path));
  const childCoversMemory = roots.some((root) =>
    isPathWithinRoot(memoryDir, root.path) || isPathWithinRoot(root.path, memoryDir));
  if (parentAuthorizedMemory && !childCoversMemory) {
    roots.push({ sourceId: 'eval-memory', path: memoryDir, role: 'additional', access: 'read_write' });
  }
  if (roots.length === worktreeScope.roots.length) return worktreeScope;
  return createWorkspaceScope(worktreeScope.projectId, roots);
}

type SubagentPolicyDecision = 'deny' | 'ask' | { decision: 'deny' | 'ask'; reason?: string; policyName?: string; forceConfirm?: boolean };

export interface SubagentToolPolicy {
  allowedTools: Set<string>;
  policyName?: string;
  check: (toolName: string, params: Record<string, unknown>) => SubagentPolicyDecision;
}

export function createSubagentToolRuntime(input: {
  context: SubagentExecutionContext;
  sessionId: string;
  effectiveMode: string;
  identity: SubagentEventIdentity;
  allowedToolNames: Set<string>;
  policyName?: string;
  checkToolExecution(request: ToolExecutionRequest): boolean | { allowed: boolean; reason?: string; forceConfirm?: boolean };
}) {
  const { context } = input;
  const worktreeWorkspace = isAgentWorktreePath(context.cwd) ? context.cwd : undefined;
  const runWorkspace = worktreeWorkspace ?? context.workspace;
  const runWorkspaceScope = worktreeWorkspace
    ? inheritParentAdditionalRoots(
      resolveBackgroundWorkspaceAuthority({ workspace: worktreeWorkspace }),
      context.workspaceScope,
      { boundaryEnabled: context.restrictWritesToWorkspace === true },
    )
    : context.workspaceScope;
  const nativeRunContext = context.runId && input.sessionId && runWorkspace
    ? createRunContext({
      runId: context.runId,
      sessionId: input.sessionId,
      workspace: runWorkspace,
      workspaceScope: runWorkspaceScope,
      cwd: context.cwd,
    })
    : undefined;
  const workingDirectory = nativeRunContext?.cwd ?? context.cwd;
  // Resolved lazily on Full Access write checks so non-Full-Access callers (and tests with
  // partial configPaths mocks) match ToolExecutor.writeWorkspaceRoot's lazy getter behavior.
  let writeWorkspaceRoot: string | undefined;
  let writeWorkspaceRootResolved = false;
  const resolveWriteWorkspaceRoot = (): string | undefined => {
    if (!writeWorkspaceRootResolved) {
      writeWorkspaceRootResolved = true;
      writeWorkspaceRoot = nativeRunContext
        ? nativeRunContext.workspaceScope?.primaryRoot
        : resolveBackgroundWorkspaceAuthority({ workspace: workingDirectory })?.primaryRoot;
    }
    return writeWorkspaceRoot;
  };
  const executor = new ToolExecutor({
    workingDirectory,
    runContext: nativeRunContext,
    spawnParentRunId: context.parentNativeRunId,
    // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE：这里不走 forRun 派生，父执行器的写边界
    // 开关必须显式继承——漏传等于子代理绕过写边界（#1686 第四轮 ai-review 形状）。
    restrictWritesToWorkspace: context.restrictWritesToWorkspace === true,
    permissionModeOverride: input.effectiveMode as PermissionMode,
    permissionModeOverrideIsInheritedCeiling: true,
    // 拓扑由构造点显式标注（SubagentExecutionContext.executionTopology），缺省 main：
    // 未标注的子 agent 路径不受 TOPOLOGY_RULES 约束（Option A 保守默认）。
    executionTopology: context.executionTopology ?? 'main',
    ledgerOrigin: 'subagent',
    questionAgentId: context.spawnGuardId && context.events.detached ? context.spawnGuardId : undefined,
    // 继承父执行器的契约：父级强制走 handler 时，子代理里分类器自动放行的工具
    // 也必须落到 context.permission.request，否则父级的 scripted 策略对它们是瞎的。
    forcePermissionHandler: context.forcePermissionHandler,
    telemetryCollector: context.telemetryCollector,
    requestPermission: async (rawRequest) => {
      const policyAlwaysConfirm = rawRequest.decisionTrace?.steps.some(
        (step) => step.layer === 'policy_enforcer' && step.rule === 'tools.always_confirm' && step.result === 'ask',
      ) === true;
      const forceConfirm = rawRequest.forceConfirm === true || policyAlwaysConfirm;
      const request = forceConfirm ? { ...rawRequest, forceConfirm: true } : rawRequest;
      const executorRetainedAsk = context.forcePermissionHandler === true
        || request.decisionTrace?.finalOutcome === 'ask';
      // 限流在 spawn 之后才置位，不能用构造时的 effectiveMode 决定免确认。
      const mode = resolveSessionPermissionMode(
        input.effectiveMode as PermissionMode,
        input.sessionId,
        true,
      );
      if (
        !forceConfirm
        && !executorRetainedAsk
        && (
          mode === 'bypassPermissions'
          || permissionModeAutoApproves(mode, getPermissionLevel(request.type))
        )
        // acceptEdits 下连接器写以 type:'file_write' 进来，档位判据只看 type 会放过工具名——
        // 出站 / 不可逆 / 进程类工具（mustAskUnderAcceptEdits）仍要落到 permission.request。
        && !(mode === 'acceptEdits' && (mustAskUnderAcceptEdits(request.tool) || request.tool === 'ExcelAutomate'))
      ) return true;
      // 已被停下的子代理（用户停止 / 审批被拒或收回后经 SpawnGuard abort）不再出新卡：同一条模型回复里排在后面的
      // 工具调用照样会走到这里，此时挂卡没人能应答、子代理也到不了收尾（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1 r1）。
      if (context.abortSignal?.aborted) return { approved: false, denialSource: 'cancelled' };
      const result = await context.permission.request({ ...request, sessionId: input.sessionId, ...input.identity });
      // 只记真人的决定：批准看 approvalSource==='user'，拒绝只认显式的 denialSource==='user'（裸 false 来源不明，不记）。
      const agentId = input.identity.agentId;
      if (agentId && typeof result === 'object') {
        if (result.approved && result.approvalSource === 'user') {
          getBackgroundSubagentRegistry().recordUserApprovalDecision(agentId, 'approved');
        } else if (!result.approved && result.denialSource === 'user') {
          context.completionFacts?.recordDenial(request.details);
          getBackgroundSubagentRegistry().recordUserApprovalDecision(agentId, 'denied');
        }
        // 审批属于发起它的 run（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1）：后台子代理的卡被真人拒绝，
        // 或因用户停止/发新消息被整岛收回（cancelled），这个子代理就此结束，不再换个命令重问。走 SpawnGuard
        // 既有 abort 句柄，执行器下一轮按正常取消路径收线并发 subagent_run_end。前台子代理与机器拒绝保持原样。
        // abort 原因带失败码：被拒 = 没拿到许可（照常唤醒父级说明这步没做），被收回 = 用户改向（按取消收尾）。
        const end = result.approved ? undefined
          : result.denialSource === 'user' ? { reason: 'approval-denied', code: AgentFailureCode.PermissionDenied }
            : result.denialSource === 'cancelled' ? { reason: 'approval-withdrawn', code: AgentFailureCode.CancelledByUser } : undefined;
        const guard = end ? getSpawnGuard() : undefined;
        if (end && guard?.get(agentId)?.background === true) {
          const ended = guard.cancel(agentId, undefined, end.code);
          logger.info('Background sub-agent ended: its approval was not granted', { agentId, reason: end.reason, ended });
        }
      }
      return result;
    },
  });
  const policyName = input.policyName || 'subagent pipeline';
  const policy = {
    allowedTools: input.allowedToolNames,
    policyName,
    check: (
      toolName: string,
      params: Record<string, unknown>,
    ): SubagentPolicyDecision => {
      const aliased = resolveToolAlias(toolName);
      const definition = context.resolver.getDefinition(toolName)
        ?? (aliased !== toolName ? context.resolver.getDefinition(aliased) : undefined);
      // The child's live effective mode under its inherited ceiling, re-read per call, so a mode
      // the user tightens mid-run applies to the next write.
      const classification = {
        sessionId: input.sessionId,
        permissionMode: resolveSessionPermissionMode(input.effectiveMode as PermissionMode, input.sessionId, true),
        workingDirectory,
        permissionLevel: toolName === 'ExcelAutomate' && EXCEL_READ_ACTIONS.has(String(params.action ?? '')) ? 'read' : definition?.permissionLevel ?? 'read',
        toolDefinition: definition,
      };
      const request: ToolExecutionRequest = {
        taskOutputAuthorized: isTaskOutputFileWriteAuthorized(toolName, params, classification),
        // N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT: a local write the existing Full Access
        // policy releases by itself must not pick up the child's outside-cwd forced ask — that
        // ask reached the executor as tools.always_confirm and outranked the mode's own release.
        fullAccessOrdinaryWrite:
          definition !== undefined
          && classification.permissionMode === 'bypassPermissions'
          && classification.permissionLevel === 'write'
          && isFullAccessOrdinaryFileWrite(toolName, params, {
            ...classification,
            workspaceRoot: resolveWriteWorkspaceRoot(),
          }),
        toolName,
        permissionLevel: classification.permissionLevel,
        path: (params.path as string | undefined) ?? (params.file_path as string | undefined),
        command: params.command as string | undefined,
        url: params.url as string | undefined,
      };
      const outcome = input.checkToolExecution(request);
      if (typeof outcome === 'boolean') {
        return outcome ? 'ask' : { decision: 'deny', reason: 'Permission denied', policyName };
      }
      if (outcome.allowed) return outcome.forceConfirm ? { decision: 'ask', forceConfirm: true } : 'ask';
      return { decision: 'deny', reason: outcome.reason || 'Permission denied', policyName };
    },
  };
  return { executor, policy };
}

export function evaluateSubagentPolicyDenial(
  subagentPolicy: SubagentToolPolicy,
  toolName: string,
  params: Record<string, unknown>,
): { denial: { error: string; reason: string; policyName: string } | null; forceConfirm: boolean } {
  // Only the original turn can persist a reply wait and stop on uncertain SMTP delivery.
  // Refuse before approval so a helper cannot send and silently lose the requested wait.
  if (toolName === 'mail_send' && params.waitForReply === true) {
    return {
      forceConfirm: false,
      denial: {
        policyName: 'mailbox-reply-wait',
        reason: 'original-turn-required',
        error: mailboxWaitReplyCopy[getHostUiLocale()].originalTaskRequired,
      },
    };
  }
  const result = subagentPolicy.check(toolName, params);
  if (result === 'ask') return { denial: null, forceConfirm: false };
  if (result !== 'deny' && result.decision === 'ask') return { denial: null, forceConfirm: result.forceConfirm === true };
  const denial = result === 'deny' ? undefined : result;
  return {
    forceConfirm: false,
    denial: {
      policyName: denial?.policyName || subagentPolicy.policyName || 'subagent pipeline',
      reason: denial?.reason || 'Permission denied',
      error: subagentStepDenial(getHostUiLocale(), toolName, params),
    },
  };
}
