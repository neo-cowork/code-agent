import { withConnectorReconnectGuidance } from './connectorReconnectGuidance';
// ============================================================================
// Protocol Adapter — 旧 ToolContext → protocol ToolContext 的桥接 + 执行入口
//
// 历史：原为 shadow-compare 适配层（P0-5 A 阶段），shadow 机制已退役，
// 仅保留 protocol 执行入口（executePocToolViaProtocol）。
// P0-6.3 抽出为独立模块；2026-04-27 从 protocol/dispatch/ 搬到 tools/dispatch/，
// 因为 dispatch 全部是 runtime 逻辑，违反 protocol/ "只放类型和常量" 约束。
// ============================================================================

import { createLogger } from '../../services/infra/logger';
import { commandGrantTarget } from '../../permissions/commandGrantTarget';
import type {
  ToolContext as ProtocolToolContext,
  CanUseToolFn,
  CanUseToolResult,
  FileReadCache,
  PlanModeController,
} from '../../protocol/tools';
import type { AgentEvent } from '../../protocol/events';
import type {
  PermissionRequestData,
  ToolContext as LegacyToolContext,
  ToolExecutionResult,
} from '../types';
import { hasProtocolTool, ProtocolLoadAborted, resolveProtocolTool } from '../protocolToolRegistration';
import { permissionDenialError } from '../toolPermissionClassification';
import { sameToolName } from '../toolNames';
import { getActiveRunTraceContext } from '../../telemetry/runTraceContext';
import { buildTerminalApprovalPreview } from '../modules/terminal/terminalApprovalPreview';

// ----------------------------------------------------------------------------
// FileReadCache — 进程级单例，避免每次构造 ctx 时重建缓存
// ----------------------------------------------------------------------------

class InMemoryFileCache implements FileReadCache {
  private readonly store = new Map<string, { content: string; mtimeMs: number }>();

  get(absPath: string): { content: string; mtimeMs: number } | undefined {
    return this.store.get(absPath);
  }

  set(absPath: string, content: string, mtimeMs: number): void {
    this.store.set(absPath, { content, mtimeMs });
  }
}

const sharedFileCache = new InMemoryFileCache();

function isSameTopLevelInput(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (left === right) return true;

  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);
  if (leftEntries.length !== rightEntries.length) return false;

  for (const [key, value] of leftEntries) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (right[key] !== value) return false;
  }
  return true;
}

// ----------------------------------------------------------------------------
// Protocol ToolContext 构造
// ----------------------------------------------------------------------------

export interface ProtocolContextInput {
  runId?: string;
  sessionId?: string;
  workspace?: string;
  workspaceScope?: import('../../../shared/contract/project').WorkspaceScope;
  restrictWritesToWorkspace?: boolean;
  workingDirectory: string;
  abortSignal?: AbortSignal;
  legacyCtx: LegacyToolContext;
  /**
   * 跨工具调度 resolver。调用方（例如 ProtocolToolResolver.execute）注入，
   * 避免 shadowAdapter 反向 import toolResolver 形成静态 cycle。
   * 外部独立调用 executePocToolViaProtocol 不需要 resolver（无跨工具调度场景）。
   */
  resolver?: unknown;
}

/** 从 legacy ToolContext 构造 protocol ToolContext，用于 executePocToolViaProtocol */
export function buildProtocolContext(input: ProtocolContextInput): ProtocolToolContext {
  const logger = createLogger('ToolProtocol');
  const legacy = input.legacyCtx as unknown as Record<string, unknown> | undefined;
  const legacyAgentId = legacy?.agentId;
  const agentId = typeof legacyAgentId === 'string' && legacyAgentId.trim().length > 0
    ? legacyAgentId
    : undefined;

  const legacyEmitEvent = legacy?.emitEvent as ((event: string, data: unknown) => void) | undefined;
  const wrapEmit = (eventOrType: AgentEvent | string, data?: unknown) => {
    if (legacyEmitEvent && typeof legacyEmitEvent === 'function') {
      if (typeof eventOrType === 'string') {
        legacyEmitEvent(eventOrType, data);
        return;
      }
      legacyEmitEvent((eventOrType as { type?: string }).type ?? 'unknown', (eventOrType as { data?: unknown }).data);
    }
  };

  const subagent = legacy
    ? {
        agentId: legacy.agentId as string | undefined,
        agentName: legacy.agentName as string | undefined,
        agentRole: legacy.agentRole as string | undefined,
        parentSessionId: legacy.sessionId as string | undefined,
        currentToolCallId: legacy.currentToolCallId as string | undefined,
        modifiedFiles: legacy.modifiedFiles as ReadonlySet<string> | undefined,
        messages: legacy.messages as readonly unknown[] | undefined,
        todos: legacy.todos as readonly unknown[] | undefined,
        attachments: legacy.currentAttachments as readonly unknown[] | undefined,
      }
    : undefined;

  const legacyIsPlanMode = legacy?.isPlanMode as (() => boolean) | undefined;
  const legacySetPlanMode = legacy?.setPlanMode as ((active: boolean) => void) | undefined;
  // 始终提供一个 controller —— 即便 legacy ctx 没有 setPlanMode/isPlanMode
  // （CLI exec-tool / 测试 harness 等场景），返回 no-op controller 以便
  // native plan-mode 工具至少能完成主流程并给模型返回 markdown 输出。
  const planMode: PlanModeController = {
    isActive: () => (legacyIsPlanMode ? legacyIsPlanMode() : false),
    enter: (_reason?: string) => legacySetPlanMode?.(true),
    exit: (_reason?: string) => legacySetPlanMode?.(false),
  };

  return {
    runId: input.runId,
    spawnParentRunId: legacy?.spawnParentRunId as string | undefined,
    questionAgentId: legacy?.questionAgentId as string | undefined,
    waitForBackgroundAnswer: input.legacyCtx.waitForBackgroundAnswer,
    ...(input.legacyCtx.questionTask ? { questionTask: input.legacyCtx.questionTask } : {}),
    // FB-772：委托幂等键（submission_key）按发起轮 origin_turn_id 派生，漏搬 =
    // 协议工具恒看到 undefined，delegate_session 只能落跨轮共享的 'unknown-turn'
    // 常量，同目标第二个不同正文的委托被 G4 误拒。
    turnId: input.legacyCtx.turnId,
    sourceMessageId: input.legacyCtx.sourceMessageId,
    spawnNamingUserPrompt: input.legacyCtx.spawnNamingUserPrompt,
    sessionId: input.sessionId ?? 'protocol-unknown',
    workspace: input.workspace,
    workspaceScope: input.workspaceScope ?? input.legacyCtx.workspaceScope,
    // 漏搬 = 写边界开关断在 protocol 侧：父执行器开着边界，spawn_agent 派生的子代理
    // 照样能往沙箱外写（修复轮 1 ai-review 的断链形状，与 forcePermissionHandler 同理）。
    restrictWritesToWorkspace: input.restrictWritesToWorkspace ?? input.legacyCtx.restrictWritesToWorkspace,
    // Per-call write-fence obligation. Leak-omitting this lets bash recompute and
    // skip the cage after classifier skip-confirm.
    requiresOsWriteFence: input.legacyCtx.requiresOsWriteFence,
    requiresOsSandbox: input.legacyCtx.requiresOsSandbox,
    writeFenceWorkspaceRoot: input.legacyCtx.writeFenceWorkspaceRoot,
    deniedReadRoots: input.legacyCtx.deniedReadRoots,
    // Dropping this lets a click checked on the user's tab run in another browser.
    checkedBrowserTarget: input.legacyCtx.checkedBrowserTarget,
    // 漏搬 = bash 扩权检查拿不到绑定实例，按未核验硬拒（不弹卡）。
    policyEnforcer: input.legacyCtx.policyEnforcer,
    workingDir: input.workingDirectory,
    abortSignal: input.abortSignal && input.legacyCtx.abortSignal && input.abortSignal !== input.legacyCtx.abortSignal
      ? AbortSignal.any([input.abortSignal, input.legacyCtx.abortSignal])
      : input.abortSignal ?? input.legacyCtx.abortSignal ?? new AbortController().signal,
    deniedToolNames: legacy?.deniedToolNames as readonly string[] | undefined,
    allowedToolNames: legacy?.allowedToolNames as readonly string[] | undefined,
    foregroundToolFace: legacy?.foregroundToolFace === true ? true : undefined,
    foregroundAutoMcpServerIds: input.legacyCtx.foregroundAutoMcpServerIds,
    requestToolNames: legacy?.requestToolNames as readonly string[] | undefined,
    channelGuest: input.legacyCtx.channelGuest,
    skillDiscoveryService: legacy?.skillDiscoveryService,
    telemetryCollector: legacy?.telemetryCollector,
    neoTag: input.legacyCtx.neoTag,
    // PTC 再入口原样透传：由 ToolExecutor 绑定，adapter 只搬运不改写
    // （漏搬 = PTC 通道在真实调用路径上恒关闭，而单测里注入 ctx 又永远是通的）。
    executeTool: input.legacyCtx.executeTool,
    program: input.legacyCtx.program,
    agentId,
    // The request's plan for a declared program's parent call: moved as is, like executeTool.
    programCall: input.legacyCtx.programCall,
    logger: {
      debug: (msg, meta) => logger.debug(msg, meta),
      info: (msg, meta) => logger.info(msg, meta),
      warn: (msg, meta) => logger.warn(msg, meta),
      error: (msg, meta) => logger.error(msg, meta as Error | undefined),
    },
    fileCache: sharedFileCache,
    emit: wrapEmit,
    modelCallback: legacy?.modelCallback as ((prompt: string) => Promise<string>) | undefined,
    currentToolCallId: legacy?.currentToolCallId as string | undefined,
    spawnDepth: legacy?.spawnDepth as number | undefined,
    spawnMaxDepth: legacy?.spawnMaxDepth as number | undefined,
    // 漏搬 = 委派链上「一律走审批 handler」的契约断在这里，子代理照旧自动放行，
    // 而单测里直接注入子代理上下文又永远是通的（同 executeTool 那条的教训）。
    forcePermissionHandler: legacy?.forcePermissionHandler as boolean | undefined,
    spawnTreeId: legacy?.spawnTreeId as string | undefined,
    swarmRunScope: legacy?.swarmRunScope as ProtocolToolContext['swarmRunScope'],
    spawnQueueTimeoutMs: legacy?.spawnQueueTimeoutMs as number | undefined,
    spawnParentStartedAt: legacy?.spawnParentStartedAt as number | undefined,
    spawnParentTimeoutMs: legacy?.spawnParentTimeoutMs as number | undefined,
    parentRemainingBudget: legacy?.parentRemainingBudget as number | undefined,
    spawnParentAgentId: legacy?.spawnParentAgentId as string | undefined,
    planMode,
    subagent,
    hookManager: legacy?.hookManager,
    planningService: legacy?.planningService,
    modelConfig: legacy?.modelConfig,
    resolver: input.resolver ?? (legacy?.resolver as unknown),
    toolScope: legacy?.toolScope as ProtocolToolContext['toolScope'],
    executionIntent: legacy?.executionIntent as ProtocolToolContext['executionIntent'],
    traceContext: getActiveRunTraceContext(),
    approvedSandboxWriteFile: input.legacyCtx.approvedToolCall?.sandboxWriteFile,
    directiveMemoryWriteGrant: input.legacyCtx.directiveMemoryWriteGrant,
  };
}

/**
 * 真权限版 canUseTool — 桥接 legacy ToolContext.requestPermission 到 protocol CanUseToolFn。
 *
 * `reason` 约定：以 "dangerous:" 前缀开头 → 升级为 `dangerous_command`，触发 UI
 * 危险命令二次确认流（toolExecutor 把 dangerous_command 映射到 forceConfirm +
 * dangerLevel='danger'）。协议工具里的危险子操作（例如 github_pr merge）用这个
 * 前缀显式声明。前缀会从 reason 字符串里剥离后传给 legacy。
 */
export function buildCanUseToolFromLegacy(
  legacyCtx: LegacyToolContext,
  toolName: string,
): CanUseToolFn {
  return async (name, input, reason, requestHint): Promise<CanUseToolResult> => {
    const DANGEROUS_PREFIX = 'dangerous:';
    const isDangerous = typeof reason === 'string' && reason.startsWith(DANGEROUS_PREFIX);
    const cleanReason = isDangerous ? reason.slice(DANGEROUS_PREFIX.length).trimStart() : reason;
    const requestedToolName = requestHint?.tool || name || toolName;

    const approvedTopLevelCall = legacyCtx.approvedToolCall;
    if (
      approvedTopLevelCall &&
      !requestHint &&
      !reason &&
      sameToolName(requestedToolName, approvedTopLevelCall.toolName) &&
      isSameTopLevelInput(input, approvedTopLevelCall.args)
    ) {
      return { allow: true };
    }

    const terminalInput = requestedToolName === 'terminal_write' && typeof input.input === 'string'
      ? input.input
      : undefined;
    const details = requestHint?.details ?? input;
    const type: 'file_read' | 'file_write' | 'file_edit' | 'command' | 'network' | 'dangerous_command' | 'directory_access' =
      requestHint?.type ??
      (isDangerous
        ? 'dangerous_command'
        : ('file_path' in input || 'path' in input)
          ? 'file_read'
          : 'url' in input
            ? 'network'
            : 'command');

    // 只有工具开头那次授权（无 reason / 无 hint / 非危险）且不在「一律走审批处理器」的运行里，
    // 才允许被已记住的工具级授权放行；体内的二次确认（如 git push、删工作树）永远问人。
    // 消费与记账在 toolExecutor 的体内 requestPermission 包装器里（那里有账本与 forcePermissionHandler）。
    const grantable = terminalInput === undefined && !isDangerous && !reason && !requestHint && legacyCtx.forcePermissionHandler !== true;
    const sessionId = requestHint?.sessionId ?? legacyCtx.sessionId;

    try {
      const permissionRequest: PermissionRequestData = {
        // 工具体内的审批也要归到本会话（真机第四轮：没传 hint 时 sessionId 为空，停车 / 无人值守 / 收件箱都认不出是谁的）
        sessionId,
        agentId: requestHint?.agentId,
        runId: requestHint?.runId ?? legacyCtx.runId,
        parentToolUseId: requestHint?.parentToolUseId,
        forceConfirm: requestHint?.forceConfirm,
        type,
        tool: requestedToolName,
        // grantEligible 只由 host 写：覆盖参数里同名键，防模型自报。
        details: {
          ...details,
          ...(terminalInput !== undefined ? { preview: buildTerminalApprovalPreview(terminalInput) } : {}),
          commandGrantTarget: !reason && !requestHint && sameToolName(requestedToolName, toolName)
            ? commandGrantTarget(requestedToolName, input)
            : undefined,
          grantEligible: grantable,
          // 按文件夹、按应用的长期授权只认执行器给的；子 agent 的请求由它自己的执行器核过才转发。
          folderGrant: requestHint?.ledgerRecordedByChild ? details.folderGrant as string | undefined : undefined,
          ...(!requestHint && typeof details.targetApp === 'object' ? { targetApp: undefined } : {}),
        },
        reason: requestHint?.reason ?? cleanReason ?? (terminalInput === undefined
          ? `protocol tool ${requestedToolName}`
          : `typing into the user's live terminal: ${terminalInput.slice(0, 200)}`),
        ...(requestHint?.reasonCode ? { reasonCode: requestHint.reasonCode } : {}),
        dangerLevel: requestHint?.dangerLevel,
        decisionTrace: requestHint?.decisionTrace as never,
        ...(requestHint?.origin ? { origin: requestHint.origin } : {}),
        ...(requestHint?.ledgerRecordedByChild ? { ledgerRecordedByChild: true } : {}),
      };
      delete permissionRequest.details.approvedBeforeRestart;
      // 日历原值和快照标记只认宿主查出来的（子 agent 转发的 hint 已由它的执行器核过）；这里的 details 是模型参数。
      if (!requestHint) {
        delete permissionRequest.details.calendarApprovalOriginal;
        delete permissionRequest.details.calendarApprovalSnapshotFields;
      }
      const allowed = await legacyCtx.requestPermission(permissionRequest);
      const ask = legacyCtx.permissionAskResults?.get(permissionRequest);
      return allowed
        ? {
            allow: true,
            ...(ask?.approved && ask.approvalSource ? { approvalSource: ask.approvalSource } : {}),
          }
        : {
            allow: false,
            reason: ask && !ask.approved && ask.denialSource === 'no-approval-ui'
              ? ask.message ?? permissionDenialError(requestedToolName, 'no-approval-ui').modelText
              : reason ?? 'denied by user',
            ...(ask && !ask.approved && ask.denialSource ? { denialSource: ask.denialSource } : {}),
          };
    } catch (err) {
      return {
        allow: false,
        reason: err instanceof Error ? err.message : 'permission check threw',
      };
    }
  };
}

// ----------------------------------------------------------------------------
// Protocol 执行入口
// ----------------------------------------------------------------------------

export interface ExecuteProtocolInput {
  toolName: string;
  params: Record<string, unknown>;
  workingDirectory: string;
  requestPermission: LegacyToolContext['requestPermission'];
  sessionId?: string;
  abortSignal?: AbortSignal;
}

/**
 * LLM 选中已在 protocol registry 里的 tool 名字时，toolExecutor 调本函数走 protocol 路径。
 * 把 ProtocolToolResult 适配回 ToolExecutionResult，让上层 streaming/cache/audit 不感知。
 */
export async function executePocToolViaProtocol(
  input: ExecuteProtocolInput,
): Promise<ToolExecutionResult> {
  try {
    if (!hasProtocolTool(input.toolName)) {
      return { success: false, error: `protocol tool not registered: ${input.toolName}` };
    }

    const handler = await resolveProtocolTool(input.toolName, input.abortSignal);

    const legacyCtx = {
      workingDirectory: input.workingDirectory,
      requestPermission: input.requestPermission,
    } as unknown as LegacyToolContext;

    const ctx = buildProtocolContext({
      sessionId: input.sessionId,
      workingDirectory: input.workingDirectory,
      legacyCtx,
      abortSignal: input.abortSignal,
    });

    const canUseTool = buildCanUseToolFromLegacy(legacyCtx, input.toolName);

    if (ctx.abortSignal.aborted) return { success: false, error: 'ABORTED', metadata: { code: 'ABORTED' } };
    const protoResult = withConnectorReconnectGuidance(input.toolName, await handler.execute(input.params, ctx, canUseTool));

    if (protoResult.ok) {
      const output = typeof protoResult.output === 'string'
        ? protoResult.output
        : JSON.stringify(protoResult.output);
      return {
        success: true,
        output,
        result: protoResult.output,
        metadata: protoResult.meta,
      };
    } else {
      return {
        success: false,
        error: protoResult.error,
        ...(protoResult.userMessage !== undefined ? { userMessage: protoResult.userMessage } : {}),
        metadata: { code: protoResult.code, ...(protoResult.meta ?? {}) },
      };
    }
  } catch (err) {
    if (input.abortSignal?.aborted && err instanceof ProtocolLoadAborted) return err.result();
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
