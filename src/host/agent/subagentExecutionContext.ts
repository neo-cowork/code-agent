import type {
  CanUseToolFn,
  ToolContext as ProtocolToolContext,
} from '../protocol/tools';
import type { ModelConfig } from '../../shared/contract';
import { PermissionRequestReason } from '../../shared/contract/permission';
import { normalizeWorkbenchToolScope } from '../tools/workbenchToolScope';
import type { RunTraceContext } from '../telemetry/runTraceContext';
import type { TelemetryCollector } from '../telemetry/telemetryCollector';
import type {
  SubagentExecutionContext,
  SubagentEventPort,
  SubagentHookPort,
  SubagentPermissionRequest,
  SubagentToolResolverPort,
} from './subagentExecutorTypes';

export interface ProtocolSubagentExecutionOverrides {
  modelConfig?: ModelConfig;
  resolver?: SubagentToolResolverPort;
  abortSignal?: AbortSignal;
  currentToolCallId?: string;
  agentId?: string;
  agentName?: string;
  agentRole?: string;
  spawnDepth?: number;
  spawnMaxDepth?: number;
  spawnTreeId?: string;
  spawnParentAgentId?: string;
  parentRemainingBudget?: number;
  suppressBackgroundSubagentIdleWake?: boolean;
  progress?: SubagentEventPort['progress'];
}

function permissionReason(request: SubagentPermissionRequest): string | undefined {
  return request.type === 'dangerous_command' && request.reason
    ? `dangerous:${request.reason}`
    : request.reason;
}

export function inheritBackgroundToolScope(
  { foregroundToolFace, foregroundAutoMcpServerIds, toolScope }:
  Pick<ProtocolToolContext, 'foregroundToolFace' | 'foregroundAutoMcpServerIds' | 'toolScope'>,
): ProtocolToolContext['toolScope'] {
  if (!foregroundToolFace || !foregroundAutoMcpServerIds?.length || !toolScope?.allowedMcpServerIds?.length) {
    return toolScope;
  }

  // The automatic foreground exemptions would act as a server restriction in the child.
  const automaticIds = new Set(foregroundAutoMcpServerIds);
  return normalizeWorkbenchToolScope({
    ...toolScope,
    allowedMcpServerIds: toolScope.allowedMcpServerIds.filter((id) => !automaticIds.has(id)),
  });
}

export function createProtocolSubagentExecutionContext(
  ctx: ProtocolToolContext,
  canUseTool: CanUseToolFn,
  overrides: ProtocolSubagentExecutionOverrides = {},
): SubagentExecutionContext {
  const modelConfig = overrides.modelConfig ?? ctx.modelConfig as ModelConfig | undefined;
  const resolver = overrides.resolver ?? ctx.resolver as SubagentToolResolverPort | undefined;
  if (!modelConfig) {
    throw new Error('Subagent execution requires modelConfig in protocol context');
  }
  if (!resolver) {
    throw new Error('Subagent execution requires resolver in protocol context');
  }

  // Surface ownership may be auxiliary; child-agent lifetime stays under the native parent.
  return {
    runId: ctx.spawnParentRunId ?? ctx.runId,
    sourceMessageId: ctx.sourceMessageId,
    spawnNamingUserPrompt: ctx.spawnNamingUserPrompt,
    sessionId: ctx.sessionId,
    workspace: ctx.workspace,
    workspaceScope: ctx.workspaceScope,
    // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE：写边界开关随 spawn 链下传（只在开着时出现）。
    ...(ctx.restrictWritesToWorkspace ? { restrictWritesToWorkspace: true } : {}),
    cwd: ctx.workingDir,
    modelConfig,
    resolver,
    permission: {
      request: async (request) => {
        const reasonCode = Object.values(PermissionRequestReason).find((code) => code === request.reasonCode);
        const result = await canUseTool(
          request.tool,
          request.details,
          permissionReason(request),
          {
            sessionId: request.sessionId,
            agentId: request.agentId,
            runId: request.runId,
            parentToolUseId: request.parentToolUseId,
            forceConfirm: request.forceConfirm,
            type: request.type,
            tool: request.tool,
            details: request.details,
            reason: request.reason,
            ...(reasonCode ? { reasonCode } : {}),
            dangerLevel: request.dangerLevel,
            decisionTrace: request.decisionTrace,
            ...(request.origin ? { origin: request.origin } : {}),
            ledgerRecordedByChild: true,
          },
        );
        if (!result.allow) {
          return result.denialSource ? { approved: false, denialSource: result.denialSource } : false;
        }
        return result.approvalSource
          ? { approved: true, approvalSource: result.approvalSource }
          : true;
      },
    },
    hooks: ctx.hookManager as SubagentHookPort | undefined,
    events: {
      emit: (event, data) => ctx.emit({ type: event, data } as never),
      progress: overrides.progress,
    },
    abortSignal: overrides.abortSignal ?? ctx.abortSignal,
    traceContext: ctx.traceContext as RunTraceContext | undefined,
    currentToolCallId: overrides.currentToolCallId ?? ctx.currentToolCallId,
    agentId: overrides.agentId ?? ctx.agentId ?? ctx.subagent?.agentId,
    agentName: overrides.agentName ?? ctx.subagent?.agentName,
    agentRole: overrides.agentRole ?? ctx.subagent?.agentRole,
    messages: ctx.subagent?.messages as SubagentExecutionContext['messages'],
    modifiedFiles: ctx.subagent?.modifiedFiles as Set<string> | undefined,
    todos: ctx.subagent?.todos as SubagentExecutionContext['todos'],
    attachments: ctx.subagent?.attachments as SubagentExecutionContext['attachments'],
    spawnDepth: overrides.spawnDepth ?? ctx.spawnDepth,
    spawnMaxDepth: overrides.spawnMaxDepth ?? ctx.spawnMaxDepth,
    forcePermissionHandler: ctx.forcePermissionHandler,
    spawnTreeId: overrides.spawnTreeId ?? ctx.spawnTreeId,
    swarmRunScope: ctx.swarmRunScope,
    parentNativeRunId: ctx.swarmRunScope?.parentNativeRunId ?? ctx.spawnParentRunId ?? ctx.runId,
    spawnQueueTimeoutMs: ctx.spawnQueueTimeoutMs,
    spawnParentStartedAt: ctx.spawnParentStartedAt,
    spawnParentTimeoutMs: ctx.spawnParentTimeoutMs,
    parentRemainingBudget: overrides.parentRemainingBudget ?? ctx.parentRemainingBudget,
    spawnParentAgentId: overrides.spawnParentAgentId ?? ctx.spawnParentAgentId,
    suppressBackgroundSubagentIdleWake: overrides.suppressBackgroundSubagentIdleWake
      ?? ctx.suppressBackgroundSubagentIdleWake,
    toolScope: inheritBackgroundToolScope(ctx),
    executionIntent: ctx.executionIntent,
    // Run 级工具面（CLI --tools/--disallowed-tools）：spawn 链硬边界，子代理只能收窄。
    // 前台 brain 的本轮工具面不算硬边界（爸 2026-09-16 真机：研究子助手被收窄到只剩本地读写、拿不到 WebSearch）；
    // deniedToolNames、toolScope、角色边界与审批照旧生效。
    allowedToolNames: ctx.foregroundToolFace ? undefined : ctx.allowedToolNames,
    deniedToolNames: ctx.deniedToolNames,
    telemetryCollector: ctx.telemetryCollector as TelemetryCollector | undefined,
  };
}
