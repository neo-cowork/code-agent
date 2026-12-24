import type { PermissionRequest } from '@shared/contract/permission';
import type { ResolvedParkedApprovalReceipt } from '@shared/contract/sessionAutomation';
import { resolveToolUserLabel, toolUserLabel } from '@shared/utils/toolUserLabel';
import { formatFilePath, type ApprovalPathContext } from './utils';

/** The original MCP identifier can arrive in either field of a structured request. */
export function approvalMcpTool({ tool, details }: PermissionRequest): string | undefined {
  if (tool.startsWith('mcp_')) return tool;
  if (details.toolName?.startsWith('mcp_')) return details.toolName;
  return details.server && details.toolName ? `mcp__${details.server}__${details.toolName}` : undefined;
}

export function approvalMcpLabel(tool: string, language: 'zh' | 'en'): string | undefined {
  return tool.trim().startsWith('mcp_') ? toolUserLabel(tool, language) : undefined;
}

export function resolvedApprovalLabel({ toolName, summary }: ResolvedParkedApprovalReceipt, language: 'zh' | 'en'): string {
  const text = summary.trim();
  if (!text || text === toolName) return toolUserLabel(toolName, language);
  // Some older ledger rows stored a bare tool ID instead of a target. Never
  // rewrite a substring: commands, paths and user-written targets are literal.
  if (/^[\w-]+$/.test(text) || text.startsWith('mcp_') && /^[\w.-]+$/.test(text)) {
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
