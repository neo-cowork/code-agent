import { isMcpToolName, MCP_META_TOOL_NAMES } from '@shared/contract/workbenchTools';
import type { PermissionRequest } from './types';
import type { ResolvedParkedApprovalReceipt } from '@shared/contract/sessionAutomation';
import { mcpToolPartsLabel, resolveToolUserLabel, toolUserLabel, type McpToolParts } from '@shared/utils/toolUserLabel';
import { formatFilePath, type ApprovalPathContext } from './utils';

// The host builds only these wrapper requests with the server and function that will run
// (permissionRequestBuilder.ts). Anywhere else `server`/`toolName` are ordinary tool arguments.
const MCP_WRAPPER_TOOLS: ReadonlySet<string> = new Set(['mcp', 'mcpunified', 'mcp_read_resource']);

/** The original MCP identifier can arrive in either field of a structured request. */
export function approvalMcpTool({ tool, type, details }: PermissionRequest): string | McpToolParts | undefined {
  const server = typeof details.server === 'string' ? details.server.trim() : '';
  const detailTool = typeof details.toolName === 'string' ? details.toolName.trim() : '';
  let structured: McpToolParts | undefined;
  if (server && detailTool && !MCP_META_TOOL_NAMES.has(detailTool)) {
    const prefix = `mcp__${server}__`;
    if (detailTool.startsWith(prefix)) {
      const bare = detailTool.slice(prefix.length).trim();
      if (bare) structured = { server, tool: bare };
    } else if (!isMcpToolName(detailTool)) {
      structured = { server, tool: detailTool };
    }
  }
  // Directly registered MCP tools carry the real executed identity in `tool`.
  // Only adopt separate `details.server`/`details.toolName` when they match `tool`,
  // so attacker-controlled tool parameters can never spoof another server/function.
  if (isMcpToolName(tool) && !MCP_META_TOOL_NAMES.has(tool)) {
    if (structured && tool === `mcp__${structured.server}__${structured.tool}`) {
      return structured;
    }
    return tool;
  }
  // Separate fields name the action only on the MCP wrapper request, or on one the host
  // already typed as MCP. On any other request the model wrote them as tool arguments.
  if (type !== 'mcp' && !MCP_WRAPPER_TOOLS.has(tool.trim().toLowerCase())) return undefined;
  if (structured) return structured;
  if (server && detailTool && !MCP_META_TOOL_NAMES.has(detailTool)) {
    // The wrapper names the server that will run the function. A function name that
    // merely looks qualified for another server does not override it.
    return { server, tool: detailTool };
  }
  if (detailTool && isMcpToolName(detailTool) && !MCP_META_TOOL_NAMES.has(detailTool)) return detailTool;
  return undefined;
}

export function approvalMcpLabel(tool: string | McpToolParts, language: 'zh' | 'en'): string | undefined {
  if (typeof tool !== 'string') return mcpToolPartsLabel(tool, language);
  const name = tool.trim();
  return isMcpToolName(name) && !MCP_META_TOOL_NAMES.has(name) ? toolUserLabel(name, language) : undefined;
}

export function resolvedApprovalLabel({ toolName, summary, summaryIsTarget }: ResolvedParkedApprovalReceipt, language: 'zh' | 'en'): string {
  const text = summary.trim();
  if (summaryIsTarget && text) return text;
  if (!text || text === toolName) return toolUserLabel(toolName, language);
  // A legacy wrapper could store the fully-qualified function in its place.
  // Other nonempty values belong to the target (even a file called mail_send).
  if ((isMcpToolName(toolName) || toolName.toLowerCase() === 'mcpunified') && /^mcp__[\w.-]+$/.test(text)) {
    return resolveToolUserLabel(text, language) ?? text;
  }
  return text;
}

// Consume URLs whole so their query parameters cannot be mistaken for local paths.
// Include prose punctuation as well as shell separators and PATH list delimiters.
const absoluteArgument = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>，。；！？、」』）】”’]+|(^|[\s:=,;|&()<>{}[\]"'`，。；：！？、「」『』（）【】“”‘’])(\p{Script=Han}*)((?:[a-z]:[\\/]|\/(?!\/))(?:\\ |[^\s"'\x60:,;|&()<>{}[\]，。；：！？、「」『』（）【】“”‘’])*)/giu;

function formatPaths(text: string, context: ApprovalPathContext, mode: 'prose' | 'command'): string {
  return text.replace(absoluteArgument, (match, boundary: string, prose: string, path?: string) => {
    // In a shell word, a leading verb is part of the argument, not a path boundary.
    if (!path || (prose && mode === 'command')) return match;
    return boundary + prose + formatFilePath(path, context);
  });
}

export function formatApprovalText(text: string, context: ApprovalPathContext): string {
  return formatPaths(text, context, 'prose');
}

// A command can change directory (cd, git -C, subshells). A workspace-relative
// target would imply a different location after that change.
export function formatApprovalCommand(command: string, { homeDir }: ApprovalPathContext): string {
  return formatPaths(command, { homeDir }, 'command');
}
