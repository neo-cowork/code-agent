// N-MAXLINES-MINEFIELD-2-FU1-S6 move-only extraction: stateless tool-call
// helpers moved byte-identical from mcpClient.ts. mcpClient.ts re-exports
// shouldSuppressCuaAutoReplay / shouldBlockRawCuaInvocation so existing
// importers keep their original import paths.
import type { ToolResult } from '../../shared/contract';
import { CUA_DRIVER_SERVER_NAME } from './types';
import { CUA_READONLY_TOOLS } from './cuaSessionLock';
import type { CuaTakeoverOwner } from './cuaTakeoverWindow';
import { isCuaStateV2Enabled } from './cuaStateConfig';

import type { McpAppToolResult } from '../../shared/contract/mcpApp';

export interface McpAppToolCallObserver {
  beforeCall(): void;
  onResult(result: Omit<McpAppToolResult, 'isError'> & { isError?: boolean }): void;
}

export interface MCPToolCallOptions {
  app?: McpAppToolCallObserver;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  /** 会话 ID（GAP-009: 超阈值输出落盘到 session 临时目录） */
  sessionId?: string;
  /** Internal capability: only the stateful CUA facade may invoke raw driver tools. */
  cuaStatefulFacade?: boolean;
  cuaPrivateGoalPayload?: boolean;
  cuaLockScope?: string; // Surface Session owner for input lock and trajectory budget.
  cuaTakeover?: CuaTakeoverOwner; // Run that operates the desktop, and where its takeover signal goes.
}

export function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'AbortError' || error.message.toLowerCase().includes('abort');
}

export function buildCancelledToolResult(toolCallId: string): ToolResult {
  return {
    toolCallId,
    success: false,
    error: 'cancelled',
    metadata: {
      cancelledByRun: true,
    },
  };
}

export function shouldSuppressCuaAutoReplay(
  serverName: string,
  toolName: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return serverName === CUA_DRIVER_SERVER_NAME
    && isCuaStateV2Enabled(env)
    && !CUA_READONLY_TOOLS.has(toolName);
}

export function shouldBlockRawCuaInvocation(
  serverName: string,
  options: MCPToolCallOptions | number,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return serverName === CUA_DRIVER_SERVER_NAME
    && isCuaStateV2Enabled(env)
    && (typeof options === 'number' || options.cuaStatefulFacade !== true);
}
