// ============================================================================
// 电脑操作步骤运行行上的应用名。
//
// 只读 host 在派发前写进 ToolCall.targetContext 的那份：旧链路（computer_use /
// Computer）是 turn lease，cua-driver 后端（mcp__cua-driver__*）是 host 按应用授权
// 的解析结果（驱动反查 + 应用包本地化）。入参里的名字不在这里采信——pid、bundle id、
// 模型给的启动名都不会成为应用名；调用上没有 host 的应用身份时步骤行保持通用文案。
// ============================================================================

import type { ToolCall } from '@shared/contract';
import { computerLabelArgs } from './humanizeToolStep';
import { isComputerUseMcpServer, parseMcpToolName } from './mcpServerLabel';

const LEGACY_COMPUTER_TOOLS = new Set(['computer_use', 'Computer']);

/**
 * Adapt the arguments used for row wording. Native CUA has a host-observed
 * app label; its model arguments are for dispatch and are not display names.
 */
export function computerStepLabelArgs(
  toolCall: Pick<ToolCall, 'name' | 'targetContext'>,
  args: Record<string, unknown> | undefined,
  running: boolean,
): Record<string, unknown> | undefined {
  const label = toolCall.targetContext?.kind === 'app' ? toolCall.targetContext.label?.trim() : undefined;
  if (LEGACY_COMPUTER_TOOLS.has(toolCall.name)) return computerLabelArgs(args, label);
  const mcp = parseMcpToolName(toolCall.name);
  if (!running || !mcp || !isComputerUseMcpServer(mcp.server)) return args;
  return computerLabelArgs(undefined, label);
}
