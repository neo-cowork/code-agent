import { formatMcpServerName, parseMcpToolName } from '../../utils/mcpServerLabel';
import { formatFilePath, type ApprovalPathContext } from './utils';

export function approvalMcpLabel(tool: string): string | undefined {
  const parsed = parseMcpToolName(tool);
  return parsed?.tool ? `${formatMcpServerName(parsed.server)} / ${parsed.tool}` : undefined;
}

// Preserve shell syntax and whitespace. Only match paths at argument boundaries,
// never a home-looking suffix of another absolute path or a URL.
const absoluteArgument = /(^|[\s=,;|&()<>{}[\]"'`])((?:[a-z]:[\\/]|\/(?!\/))(?:\\ |[^\s"'\x60,;|&()<>{}[\]])*)/gi;

export function formatApprovalText(text: string, context: ApprovalPathContext): string {
  return text.replace(absoluteArgument, (_, prefix: string, path: string) =>
    prefix + formatFilePath(path, context));
}
