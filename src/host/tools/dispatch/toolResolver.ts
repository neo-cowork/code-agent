import { withConnectorReconnectGuidance } from './connectorReconnectGuidance';
import { EnvBlockedError } from '../../permissions/envAssist/EnvBlockedError';
import { resolveLoginExpiredTarget, trySilentLoginRecovery } from '../../permissions/envAssist/loginRecovery';
import { envBlockForToolFailure } from '../../agent/runtime/envBlockedTurn';
import { hasFreshNativeRefusal, isNativeRefusalInForce, nativeToolPermissionTarget, observeNativeAutomation, recordFreshNativeRefusal } from '../../permissions/envAssist/nativeToolPermission';
import { setCalendarAutoRecoveryToolCallId } from '../../runtime/calendarAutoRecovery';
import { MCP_AUTHORIZATION_REQUIRED_METADATA_KEY } from '../../mcp/mcpErrors';
import { getPermissionModeManager } from '../../permissions/modes';
// ============================================================================
// Tool Resolver — subagent 使用的工具解析 + dispatch 接口
//
// 历史背景：legacy SubagentContext 持有 toolRegistry: Map<string, Tool>，
// 父 agent 构造 subagent ctx 时把整个 legacy tool 字典拷进去。迁到 protocol
// 之后不再需要 Tool 实例字典，只要：
//   - 知道有哪些 tool（list / getDefinition → LLM tools 列表 + 权限元数据）
//   - 按名字 dispatch（execute → 通过 protocol handler 执行）
//
// 本模块对外暴露 ToolResolver 接口 + 默认实现（单例，走 protocol registry）。
// subagentExecutor / multiagent task / skill / planning.task 拿 resolver 替代
// 原来的 Map<string, Tool>。
//
// 2026-04-27 从 protocol/dispatch/ 搬到 tools/dispatch/，因为 dispatch 全部是
// runtime 逻辑，违反 protocol/ "只放类型和常量" 约束。
// ============================================================================

import type { ToolDefinition } from '../../../shared/contract';
import { isBashToolName } from '../toolNames';
import { resolveBashWorkingDirectory } from '../writeTargets';
import type { ToolContext, ToolExecutionResult } from '../types';
import { hasProtocolTool, ProtocolLoadAborted, resolveProtocolTool } from '../protocolToolRegistration';
import { getToolDefinitionWithCloudMeta, getAllToolDefinitions } from './toolDefinitions';
import { buildProtocolContext, buildCanUseToolFromLegacy } from './shadowAdapter';
import { isToolCallAllowedByWorkbenchScope } from '../workbenchToolScope';
import { getMCPClient } from '../../mcp';
import { CUA_DRIVER_SERVER_NAME } from '../../mcp/types';
import { ensureFailedToolResultError } from '../toolResultError';
import {
  assessDirectiveMemoryWrite,
  hasMatchingDirectiveMemoryWriteGrant,
} from '../../memory/directiveMemoryPathAuthority';
import { DIRECTIVE_MEMORY_WRITE_NO_GRANT_ERROR } from '../../memory/directiveMemoryMessages';
import { validateToolInputSchema, formatToolSchemaValidationError } from '../toolSchemaValidator';

export interface ToolResolver {
  /** 当前 registry 里所有已注册 tool 的 name */
  list(): string[];
  /** 获取 tool definition（LLM tools 列表 / 权限检查元数据） */
  getDefinition(name: string): ToolDefinition | undefined;
  /** 获取所有 tool definition（全量 snapshot） */
  listDefinitions(): ToolDefinition[];
  /** 判断 tool 是否已注册 */
  has(name: string): boolean;
  /**
   * 按名字 dispatch（通过 protocol handler 执行）。
   * 注意：本入口不过 ToolExecutor 的权限闸门 / 审计 / 缓存，是 subagent 内部
   * 快速执行路径。subagent 已经在 pipeline 层做了权限检查。
   */
  execute(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolExecutionResult>;
}

class ProtocolToolResolver implements ToolResolver {
  list(): string[] {
    return this.listDefinitions().map((definition) => definition.name);
  }

  getDefinition(name: string): ToolDefinition | undefined {
    return getToolDefinitionWithCloudMeta(name);
  }

  listDefinitions(): ToolDefinition[] {
    return getAllToolDefinitions();
  }

  has(name: string): boolean {
    return this.getDefinition(name) !== undefined;
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolExecutionResult> {
    const definition = this.getDefinition(name);
    if (!definition) {
      return { success: false, error: `tool not registered: ${name}` };
    }
    const dispatchName = definition.name;

    const directiveMemoryAssessment = assessDirectiveMemoryWrite({
      definition,
      params: args,
      workingDirectory: isBashToolName(dispatchName)
        ? resolveBashWorkingDirectory(ctx.workingDirectory, args.working_directory)
        : ctx.workingDirectory,
      agentRole: ctx.agentRole,
      // 与 toolExecutor 确认门同一份 env 基准：fingerprint 含 targets，两边口径
      // 必须一致，否则 grant 对不上被误拒（PR #1790）。
      env: process.env,
    });
    if (!hasMatchingDirectiveMemoryWriteGrant(
      directiveMemoryAssessment,
      ctx.directiveMemoryWriteGrant,
    )) {
      return {
        success: false,
        // 文案唯一来源在 memory/directiveMemoryMessages.ts
        error: DIRECTIVE_MEMORY_WRITE_NO_GRANT_ERROR,
        metadata: {
          code: 'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
          targets: directiveMemoryAssessment.targets,
        },
      };
    }

    // Schema 护栏：docEdit 等路径直接调 resolver.execute，绕过 ToolExecutor 的
    // 校验（toolExecutor.ts 里那道），这里与 directive-memory 门同层重做一次
    // （防御纵深，与 executor 侧有意重复）。删掉工具内部手写校验的前提是本门必跑。
    const schemaIssues = validateToolInputSchema(definition.inputSchema, args);
    if (schemaIssues.length > 0) {
      return {
        success: false,
        error: formatToolSchemaValidationError(dispatchName, schemaIssues),
        metadata: { code: 'ARG_VALIDATION_FAILED' },
      };
    }

    // args 也要过：mcp / MCPUnified 这类元工具把 server 放在参数里，名字那道判不到
    if (!isToolCallAllowedByWorkbenchScope(dispatchName, args, ctx.toolScope)) {
      return {
        success: false,
        error: `tool blocked by current workbench scope: ${dispatchName}`,
        metadata: { code: 'WORKBENCH_SCOPE_DENIED' },
      };
    }

    try {
      const mcpClient = getMCPClient();
      const mcpToolName = mcpClient.parseMCPToolName(dispatchName);
      if (mcpToolName) {
        const callMcp = () => mcpClient.callTool(
          ctx.currentToolCallId ?? `mcp-${Date.now()}`,
          mcpToolName.serverName,
          mcpToolName.toolName,
          args,
          {
            abortSignal: ctx.abortSignal,
            // GAP-009: 超阈值输出落盘到 session 临时目录
            sessionId: (ctx as { sessionId?: string }).sessionId,
            ...(mcpToolName.serverName === CUA_DRIVER_SERVER_NAME ? {
              cuaTakeover: { sessionId: (ctx as { sessionId?: string }).sessionId, runId: ctx.runId, agentId: ctx.agentId, emit: ctx.emitEvent },
            } : {}),
          },
        );
        let result = await callMcp();
        if (!result.success && !ctx.abortSignal?.aborted && result.metadata?.[MCP_AUTHORIZATION_REQUIRED_METADATA_KEY]) {
          const recovered = await trySilentLoginRecovery({ kind: 'mcp', target: mcpToolName.serverName });
          if (recovered.recovered && !ctx.abortSignal?.aborted) {
            result = await callMcp();
          }
        }
        const metadata = {
          ...(result.metadata ?? {}),
          serverName: mcpToolName.serverName,
          toolName: mcpToolName.toolName,
          duration: result.duration,
        };
        if (!result.success) {
          const envBlock = envBlockForToolFailure({
            toolName: dispatchName,
            code: undefined,
            metadata,
            runId: ctx.runId,
            toolCallId: ctx.currentToolCallId,
          });
          if (envBlock) throw envBlock;
        }
        return ensureFailedToolResultError(dispatchName, {
          success: result.success,
          output: result.output,
          error: result.error,
          outputPath: result.outputPath,
          result: result.output,
          metadata,
        });
      }

      if (!hasProtocolTool(dispatchName)) {
        return { success: false, error: `tool not registered: ${dispatchName}` };
      }

      const permissionTarget = nativeToolPermissionTarget(dispatchName);
      // `mail` also reads a separately connected mailbox, which this refusal does not cover; its Mac Mail path fails on its own.
      if (permissionTarget && dispatchName !== 'mail' && await isNativeRefusalInForce(ctx.runId, permissionTarget)) {
        return { success: false, error: 'This step was not run because the user declined system access.', metadata: { code: 'not_authorized' } };
      }
      const handler = await resolveProtocolTool(dispatchName, ctx.abortSignal);
      const protoCtx = buildProtocolContext({
        runId: ctx.runId,
        sessionId: (ctx as { sessionId?: string }).sessionId,
        workspace: ctx.workspace,
        workspaceScope: ctx.workspaceScope,
        restrictWritesToWorkspace: ctx.restrictWritesToWorkspace,
        workingDirectory: ctx.workingDirectory,
        legacyCtx: ctx,
        abortSignal: ctx.abortSignal,
        resolver: this,
      });
      const canUseTool = buildCanUseToolFromLegacy(ctx, dispatchName);

      // 记下本次调用已拿到的放行：前台直接弹框授权后重做同一次调用时沿用，不再让用户点第二次「允许一次」
      let firstPermit: Awaited<ReturnType<typeof canUseTool>> | undefined;
      const recordingCanUseTool: typeof canUseTool = async (...callArgs) => (firstPermit = await canUseTool(...callArgs));
      if (dispatchName === 'calendar') {
        setCalendarAutoRecoveryToolCallId(ctx.runId, ctx.currentToolCallId);
      }
      if (protoCtx.abortSignal.aborted) return { success: false, error: 'ABORTED', metadata: { code: 'ABORTED' } };
      const initialResult = await observeNativeAutomation(dispatchName, ctx.runId, protoCtx.abortSignal,
        () => handler.execute(args, protoCtx, recordingCanUseTool));
      let protoResult = withConnectorReconnectGuidance(dispatchName, initialResult, ctx.requestLanguage);
      // ADR-090 修订：用户本人前台这一轮碰到日历「未决定」→ 直接弹一次系统框；允许了就当轮重做这次调用，不出卡
      if (!protoResult.ok && protoResult.code === 'not_authorized' && !ctx.abortSignal?.aborted
        && permissionTarget === 'calendar' && !hasFreshNativeRefusal(ctx.runId, permissionTarget) && isUserPresentForegroundTurn(ctx)) {
        const { grantCalendarForForegroundRequest } = await import('../../ipc/envAssist.ipc');
        const { access, prompted } = await grantCalendarForForegroundRequest(ctx.currentToolCallId ?? dispatchName, ctx.abortSignal);
        if (prompted && access === 'denied' && !ctx.abortSignal?.aborted) recordFreshNativeRefusal(ctx.runId, 'calendar');
        if (access === 'aborted' || ctx.abortSignal?.aborted) {
          return { success: false, error: 'Tool execution aborted', metadata: { code: 'ABORTED' } };
        }
        if (access === 'granted') {
          const permit = firstPermit;
          const reuseCanUseTool: typeof canUseTool = permit?.allow ? async () => permit : canUseTool;
          protoResult = withConnectorReconnectGuidance(dispatchName, await handler.execute(args, protoCtx, reuseCanUseTool), ctx.requestLanguage);
        }
      }
      if (!protoResult.ok && !ctx.abortSignal?.aborted) {
        const loginTarget = resolveLoginExpiredTarget(dispatchName, protoResult.code, protoResult.meta);
        if (loginTarget) {
          const recovered = await trySilentLoginRecovery(loginTarget);
          if (recovered.recovered && !ctx.abortSignal?.aborted) {
            const permit = firstPermit;
            const reuseCanUseTool: typeof canUseTool = permit?.allow ? async () => permit : canUseTool;
            protoResult = withConnectorReconnectGuidance(dispatchName, await handler.execute(args, protoCtx, reuseCanUseTool), ctx.requestLanguage);
          }
        }
      }
      if (protoResult.ok) {
        // Hooks and content checks see the serialized page, exactly what the program gets.
        const value = protoResult.page ?? protoResult.output;
        const output = typeof value === 'string' ? value : JSON.stringify(value);
        return {
          success: true,
          output,
          result: value,
          metadata: protoResult.meta,
        };
      }
      const envBlock = envBlockForToolFailure({
        toolName: dispatchName,
        code: protoResult.code,
        metadata: protoResult.meta,
        runId: ctx.runId,
        toolCallId: ctx.currentToolCallId,
      });
      if (envBlock) throw envBlock;
      return {
        success: false,
        error: protoResult.error,
        ...(protoResult.userMessage !== undefined ? { userMessage: protoResult.userMessage } : {}),
        metadata: { code: protoResult.code, ...(protoResult.meta ?? {}) },
      };
    } catch (err) {
      if (ctx.abortSignal?.aborted && err instanceof ProtocolLoadAborted) return err.result();
      if (err instanceof EnvBlockedError) throw err;
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/** 用户在场：本轮来自用户自己的前台消息（前台工具面），且不是无人值守会话（定时/渠道/心跳）；子代理不继承前台工具面。 */
export function isUserPresentForegroundTurn(ctx: Pick<ToolContext, 'foregroundToolFace' | 'sessionId'>): boolean {
  return ctx.foregroundToolFace === true && !getPermissionModeManager().isUnattendedSession(ctx.sessionId);
}

let singleton: ToolResolver | null = null;

export function getToolResolver(): ToolResolver {
  if (!singleton) {
    singleton = new ProtocolToolResolver();
  }
  return singleton;
}

/** 测试用：重置单例 */
export function resetToolResolver(): void {
  singleton = null;
}
