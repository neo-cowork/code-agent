// ============================================================================
// 电脑操作步骤运行行上的应用名。
//
// 只读 host 在派发前写进 ToolCall.targetContext 的那份：旧链路（computer_use /
// Computer）是 turn lease，cua-driver 后端（mcp__cua-driver__*）是 host 按应用授权
// 的解析结果（驱动反查 + 应用包本地化）。入参里的名字不在这里采信——pid、bundle id、
// 模型给的启动名都不会成为应用名；调用上没有 host 的应用身份时步骤行保持通用文案。
// ============================================================================

import type { ToolCall } from '@shared/contract';
import { isComputerUseMcpServer, parseMcpToolName } from './mcpServerLabel';

const LEGACY_COMPUTER_TOOLS = new Set(['computer_use', 'Computer']);

function isComputerStep(name: string): boolean {
  if (LEGACY_COMPUTER_TOOLS.has(name)) return true;
  const mcp = parseMcpToolName(name);
  return Boolean(mcp && isComputerUseMcpServer(mcp.server));
}

/**
 * App the host observed for a computer step, for its step row. Only the host's
 * label on the call counts; a step that carries none stays generic.
 */
export function computerStepApp(
  toolCall: Pick<ToolCall, 'name' | 'targetContext'>,
): string | undefined {
  if (!isComputerStep(toolCall.name)) return undefined;
  if (toolCall.targetContext?.kind !== 'app') return undefined;
  return toolCall.targetContext.label?.trim() || undefined;
}
