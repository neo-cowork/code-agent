import { catalogConnectorToolPhrase } from '@shared/utils/catalogConnectorToolLabel';
import { formatMcpServerName, getKnownMcpServerName, parseMcpToolName } from '../../utils/mcpServerLabel';
import type { Translations } from '../../i18n';
import { formatFilePath, type ApprovalPathContext } from './utils';

/** Connectors Neo can classify read as an action (「写入金山文档」); any other server as `Server / tool`. */
export function approvalMcpLabel(
  tool: string,
  { catalogConnectors }: Translations['receiptPresentation']['humanToolLabels'],
  language: 'zh' | 'en',
): string | undefined {
  const phrase = catalogConnectorToolPhrase(tool, language);
  if (phrase) return phrase;
  const parsed = parseMcpToolName(tool);
  if (!parsed?.tool) return undefined;
  const catalogName = Object.hasOwn(catalogConnectors, parsed.server) ? catalogConnectors[parsed.server] : undefined;
  const server = getKnownMcpServerName(parsed.server) ?? catalogName ?? formatMcpServerName(parsed.server);
  return `${server} / ${parsed.tool}`;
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
