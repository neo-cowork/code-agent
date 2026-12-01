import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { McpAppToolResult } from '../../shared/contract/mcpApp';
import { getMCPClient } from '../mcp/mcpClient';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('McpAppToolCall', { lane: 'mcp' });
const requestSchema = z.object({
  sessionId: z.string().min(1),
  serverName: z.string().min(1),
  toolName: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()),
  callId: z.string().min(1).optional(),
});
const cancelSchema = z.object({
  sessionId: z.string().min(1),
  serverName: z.string().min(1),
  callId: z.string().min(1),
});

interface AppToolCallSlot {
  controller: AbortController;
  withdraw: () => void;
}

const inflightAppToolCalls = new Map<string, AppToolCallSlot>();
const armedAppToolCancels = new Set<string>();
const ARMED_CANCEL_LIMIT = 100;

function appToolCallKey(sessionId: string, serverName: string, callId: string): string {
  return `${sessionId}\0${serverName}\0${callId}`;
}

function armAppToolCancel(key: string): void {
  armedAppToolCancels.add(key);
  if (armedAppToolCancels.size <= ARMED_CANCEL_LIMIT) return;
  const oldest = armedAppToolCancels.values().next().value;
  if (oldest) armedAppToolCancels.delete(oldest);
}

/** 界面放弃等待：撤回还挂着的审批，并让尚未开始的同一次调用直接结束。 */
export function cancelMcpAppTool(payload: unknown): { cancelled: boolean } {
  const parsed = cancelSchema.safeParse(payload);
  if (!parsed.success) throw new McpAppToolCallError('MCP_APP_INVALID_REQUEST');
  const { sessionId, serverName, callId } = parsed.data;
  const key = appToolCallKey(sessionId, serverName, callId);
  const active = inflightAppToolCalls.get(key);
  if (!active) {
    armAppToolCancel(key);
    logger.info('MCP app tool call cancel armed', { code: 'MCP_APP_TOOL_CANCELLED', sessionId, serverName, callId });
    return { cancelled: true };
  }
  active.controller.abort();
  active.withdraw();
  logger.info('MCP app tool call cancelled', { code: 'MCP_APP_TOOL_CANCELLED', sessionId, serverName, callId });
  return { cancelled: true };
}

export class McpAppToolCallError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export async function callMcpAppTool(payload: unknown): Promise<McpAppToolResult> {
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) throw new McpAppToolCallError('MCP_APP_INVALID_REQUEST');

  const { sessionId, serverName, toolName, callId, arguments: args } = parsed.data;
  const client = getMCPClient();
  const callKey = callId ? appToolCallKey(sessionId, serverName, callId) : undefined;
  const reject = (code: string): never => {
    logger.warn('MCP app tool call rejected', { code, sessionId, serverName, toolName });
    throw new McpAppToolCallError(code);
  };
  const findTool = () => client.getTools().find((tool) => tool.serverName === serverName && tool.name === toolName);
  const tool = findTool() ?? reject('MCP_APP_TOOL_NOT_FOUND');
  if (tool.ui && !tool.ui.visibility.includes('app')) reject('MCP_APP_TOOL_NOT_VISIBLE');

  // MCP settings and discovery can register IPC before the agent runtime is loaded.
  const [{ getSessionManager }, { getTaskManager }, { ToolExecutor }] = await Promise.all([
    import('../services/infra/sessionManager'),
    import('../task/TaskManager'),
    import('../tools/toolExecutor'),
  ]);
  if (!await getSessionManager().getSession(sessionId, 1)) reject('MCP_APP_SESSION_UNAVAILABLE');
  const orchestrator = getTaskManager().getOrCreateCurrentOrchestrator(sessionId)
    ?? reject('MCP_APP_SESSION_UNAVAILABLE');
  const controller = new AbortController();
  let permissionRequestId: string | undefined;
  const slot: AppToolCallSlot = {
    controller,
    withdraw: () => {
      if (permissionRequestId) orchestrator.cancelInteractiveToolPermission(permissionRequestId);
    },
  };
  if (callKey && armedAppToolCancels.delete(callKey)) {
    logger.info('MCP app tool call cancelled before start', { code: 'MCP_APP_TOOL_CANCELLED', sessionId, serverName, toolName, callId });
    reject('MCP_APP_TOOL_CANCELLED');
  }
  if (callKey) {
    inflightAppToolCalls.set(callKey, slot);
    controller.signal.addEventListener('abort', () => slot.withdraw(), { once: true });
  }
  const appToolDefinition = client.getAppToolDefinition(tool);
  const generation = client.getServerConnectionGeneration(serverName);
  const beforeCall = () => {
    // Approval can outlive a tool-list refresh or a connection replacement.
    if (findTool() !== tool || client.getServerConnectionGeneration(serverName) !== generation) {
      reject('MCP_APP_TOOL_CHANGED');
    }
  };
  const toolCallId = randomUUID();
  let appResult: McpAppToolResult | undefined;
  const executor = new ToolExecutor({
    workingDirectory: orchestrator.getWorkingDirectory(),
    ledgerOrigin: 'desktop',
    requestPermission: (request) => {
      if (controller.signal.aborted) return Promise.resolve({ approved: false, denialSource: 'cancelled' as const });
      const before = new Set(orchestrator.getPendingPermissionRequests().map((pending) => pending.id));
      const pending = orchestrator.requestInteractiveToolPermission({ ...request, outsideAgentTurn: true });
      const added = orchestrator.getPendingPermissionRequests().find((item) => !before.has(item.id));
      if (added) permissionRequestId = added.id;
      if (controller.signal.aborted) slot.withdraw();
      return pending;
    },
    appToolDefinition,
    dispatchTool: async (_name, params, context) => {
      if (context.abortSignal?.aborted) throw new McpAppToolCallError('MCP_APP_TOOL_CANCELLED');
      beforeCall();
      const result = await client.callTool(toolCallId, serverName, toolName, params, {
        sessionId,
        abortSignal: context.abortSignal,
        app: {
          beforeCall,
          onResult: ({ content, structuredContent, isError }) => {
            appResult = { content, structuredContent, isError: isError === true };
          },
        },
      });
      return { success: result.success, output: result.output, error: result.error, metadata: result.metadata };
    },
  });
  try {
    const result = await executor.execute(appToolDefinition.name, args, { sessionId, abortSignal: controller.signal });
    if (controller.signal.aborted) reject('MCP_APP_TOOL_CANCELLED');
    if (appResult) return appResult;
    if (!result.success) reject('MCP_APP_TOOL_CALL_FAILED');
    return { content: [{ type: 'text', text: result.output ?? '' }], isError: false };
  } finally {
    if (callKey) inflightAppToolCalls.delete(callKey);
  }
}
