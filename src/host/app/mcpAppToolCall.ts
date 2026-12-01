import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { McpAppToolResult } from '../../shared/contract/mcpApp';
import { getMCPClient } from '../mcp/mcpClient';
import { getSessionManager } from '../services';
import { createLogger } from '../services/infra/logger';
import { getTaskManager } from '../task/TaskManager';
import { ToolExecutor } from '../tools/toolExecutor';

const logger = createLogger('McpAppToolCall', { lane: 'mcp' });
const requestSchema = z.object({
  sessionId: z.string().min(1),
  serverName: z.string().min(1),
  toolName: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()),
});

export class McpAppToolCallError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export async function callMcpAppTool(payload: unknown): Promise<McpAppToolResult> {
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) throw new McpAppToolCallError('MCP_APP_INVALID_REQUEST');

  const { sessionId, serverName, toolName, arguments: args } = parsed.data;
  const client = getMCPClient();
  const reject = (code: string): never => {
    logger.warn('MCP app tool call rejected', { code, sessionId, serverName, toolName });
    throw new McpAppToolCallError(code);
  };
  const findTool = () => client.getTools().find((tool) => tool.serverName === serverName && tool.name === toolName);
  const tool = findTool() ?? reject('MCP_APP_TOOL_NOT_FOUND');
  if (tool.ui && !tool.ui.visibility.includes('app')) reject('MCP_APP_TOOL_NOT_VISIBLE');
  if (!await getSessionManager().getSession(sessionId, 1)) reject('MCP_APP_SESSION_UNAVAILABLE');
  const orchestrator = getTaskManager().getOrCreateCurrentOrchestrator(sessionId)
    ?? reject('MCP_APP_SESSION_UNAVAILABLE');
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
    requestPermission: (request) => orchestrator.requestInteractiveToolPermission({ ...request, outsideAgentTurn: true }),
    appToolDefinition,
    dispatchTool: async (_name, params, context) => {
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
  const result = await executor.execute(appToolDefinition.name, args, { sessionId });
  if (appResult) return appResult;
  if (!result.success) reject('MCP_APP_TOOL_CALL_FAILED');
  return { content: [{ type: 'text', text: result.output ?? '' }], isError: false };
}
