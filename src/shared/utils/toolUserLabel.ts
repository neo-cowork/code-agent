// ============================================================================
// toolUserLabel —— 工具名 → 用户语义名（N-FIX-UI-RAW-TOOL-NAMES-EXPOSED）
//
// host 通知、停车收件箱等「不经 renderer i18n」的面向用户文案共用这一处，
// 不再把 Bash / mail_send 之类的内部工具名原样拼进标题或正文。
// 原始命令只放在审批卡的可展开详情里，通知只说动作。
// ============================================================================

import { actionLabel, connectorLabel, externalToolLabel, TOOL_USER_LABELS, TOOL_USER_LABELS_EN } from '../i18n/toolLabels';
import { APPROVAL_NOTIFICATION_TEXT, type ApprovalNotificationContext } from '../i18n/approvalNotification';
import { WAITING_ON_USER_LABELS } from '../i18n/waitingOnUserLabels';
import { findConnectorToolMetadata, isMcpToolName, MCP_META_TOOL_NAMES } from '../contract/workbenchTools';
import { RECOMMENDED_MCP_SERVERS } from '../constants/mcpCatalog';
import { TOOL_ALIASES } from '../constants/toolAliases';
import { formatMcpServerName, isComputerUseMcpServer, knownMcpServerName, parseMcpToolName } from './mcpToolName';
import { catalogConnectorToolPhrase } from './catalogConnectorToolLabel';

const catalogServers = new Map(RECOMMENDED_MCP_SERVERS.map(server => [server.id, server]));
const exactLabels = { zh: TOOL_USER_LABELS, en: TOOL_USER_LABELS_EN };
const normalizeToolLabelKey = (name: string) => name.toLowerCase().replace(/[-_\s]/g, '');
const indexLabels = (labels: Record<string, string>) => new Map(
  Object.entries(labels).map(([name, label]) => [normalizeToolLabelKey(name), label]),
);
const structuredLabels = { zh: indexLabels(exactLabels.zh), en: indexLabels(exactLabels.en) };
const IDENTIFIER_TOOL_NAME_RE = /_|[a-z0-9][A-Z]/;

function lookupStructuredLabel(name: string, language: 'zh' | 'en'): string | undefined {
  const direct = structuredLabels[language].get(normalizeToolLabelKey(name));
  if (direct) return direct;
  const lower = name.toLowerCase();
  const target = Object.hasOwn(TOOL_ALIASES, name)
    ? TOOL_ALIASES[name]
    : Object.hasOwn(TOOL_ALIASES, lower)
      ? TOOL_ALIASES[lower]
      : undefined;
  return target ? structuredLabels[language].get(normalizeToolLabelKey(target)) : undefined;
}

export interface McpToolParts {
  server: string;
  tool: string;
}

// Config-file service names can contain dots even though the add-server form
// is stricter. This only validates display text, not the registration policy.
const mcpDisplayId = /^[\w-]+(?:\.[\w-]+)*$/;

function validMcpParts(parts: McpToolParts): McpToolParts | undefined {
  const server = parts.server.trim();
  const tool = parts.tool.trim();
  return server && tool && mcpDisplayId.test(server) && mcpDisplayId.test(tool)
    ? { server, tool }
    : undefined;
}

/** Only well-formed server/function identifiers may contribute to an approval label. */
function validMcpTool(name: string) {
  const parsed = parseMcpToolName(name);
  return parsed ? validMcpParts(parsed) : undefined;
}

function labelForMcpParts(parts: McpToolParts, language: 'zh' | 'en'): string {
  const en = language === 'en';
  if (isComputerUseMcpServer(parts.server)) {
    return exactLabels[language].computer_use;
  }
  // Structured server names may legitimately contain `__` (e.g. `github__staging`);
  // never re-join and re-split them on `__` inside catalog phrase parsing.
  if (!parts.server.includes('__')) {
    const phrase = catalogConnectorToolPhrase(`mcp__${parts.server}__${parts.tool}`, language);
    if (phrase) return phrase;
  }
  const known = knownMcpServerName(parts.server);
  if (known) return known;
  const server = catalogServers.get(parts.server);
  if (server) return en ? server.displayNameEn ?? formatMcpServerName(parts.server) : server.name;
  const service = formatMcpServerName(parts.server);
  return service ? externalToolLabel.named[language](service) : externalToolLabel[language];
}

/** Localized label for a structured MCP request whose server and tool fields arrived separately. */
export function mcpToolPartsLabel(parts: McpToolParts, language: 'zh' | 'en' = 'zh'): string {
  const valid = validMcpParts(parts);
  return valid ? labelForMcpParts(valid, language) : externalToolLabel[language];
}

/** Closed approval detail: a service name or generic action is not the function being authorized. */
export function externalApprovalFunction(name: string | McpToolParts): string | undefined {
  if (typeof name !== 'string') {
    const server = name.server.trim();
    const tool = name.tool.trim();
    if (!tool || MCP_META_TOOL_NAMES.has(tool)) return undefined;
    const valid = validMcpParts({ server, tool });
    if (!valid) return server ? `mcp__${server}__${tool}` : undefined;
    if (!valid.server.includes('__') && catalogConnectorToolPhrase(`mcp__${valid.server}__${valid.tool}`)) {
      return undefined;
    }
    return valid.tool;
  }
  const trimmed = name.trim();
  if (MCP_META_TOOL_NAMES.has(trimmed) || findConnectorToolMetadata(trimmed)?.action) return undefined;
  const parsed = validMcpTool(trimmed);
  if (!parsed) return parseMcpToolName(trimmed)?.tool ? trimmed : undefined;
  if (catalogConnectorToolPhrase(`mcp__${parsed.server}__${parsed.tool}`)) return undefined;
  return parsed.tool;
}

/** 用户看得懂的动作名；连接器工具返回连接器名（邮件/日历…），未知工具返回「操作」而不是原名。 */
export function toolUserLabel(toolName?: string, language: 'zh' | 'en' = 'zh'): string {
  const name = toolName?.trim();
  // Some existing notice/grant callers supply an already presented Chinese label.
  return resolveToolUserLabel(name, language)
    ?? (name && /\p{Script=Han}/u.test(name) && !name.includes('mcp__') ? name : actionLabel[language]);
}

/** A label suitable for naming an action in approval copy, if one is known. */
export function resolveToolUserLabel(
  toolName: string | undefined,
  language: 'zh' | 'en',
  mode: 'structured' | 'reference' = 'structured',
): string | undefined {
  const en = language === 'en';
  const name = (toolName ?? '').trim();
  if (!name || name === actionLabel.zh) return undefined;
  const mcp = isMcpToolName(name) && !MCP_META_TOOL_NAMES.has(name);
  const parsed = mcp ? validMcpTool(name) : undefined;
  if (mcp && !parsed) {
    // The explicit double prefix denotes an internal ID even when incomplete.
    // In prose an ambiguous single-prefix word (e.g. mcp_client) does not.
    return mode === 'structured' || name.startsWith('mcp__') ? externalToolLabel[language] : undefined;
  }
  const connector = findConnectorToolMetadata(name);
  if (connector) {
    const displayName = en ? connector.connectorNameEn : connector.connectorName;
    return connector.action ? connectorLabel[language](displayName, connector.action[language]) : displayName;
  }
  if (parsed) {
    return labelForMcpParts(parsed, language);
  }
  // Only exact registered spellings and identifier-shaped declared aliases count in prose
  // (read_file / web_search are tools; readFile may be a user's function; search is prose).
  if (mode === 'reference') {
    const labels = exactLabels[language];
    if (Object.hasOwn(labels, name)) return labels[name];
    if (!IDENTIFIER_TOOL_NAME_RE.test(name) || !Object.hasOwn(TOOL_ALIASES, name)) return undefined;
    return resolveToolUserLabel(TOOL_ALIASES[name], language, 'structured');
  }
  return lookupStructuredLabel(name, language);
}

/** Approval copy for host banners; only localized actions, never commands or tool ids. */
export function permissionNotice(
  toolName: string | undefined,
  language: 'zh' | 'en',
  context: ApprovalNotificationContext = 'approval',
  sessionTitle?: string,
): { title: string; body: string } {
  const copy = APPROVAL_NOTIFICATION_TEXT[language];
  // Keep Chinese titles with product names, but avoid appending an English chat title to a Chinese banner.
  const omitEnglishTitle = language === 'zh' && !!sessionTitle
    && /\p{Script=Latin}/u.test(sessionTitle)
    && !/\p{Script=Han}/u.test(sessionTitle);
  const title = sessionTitle && !omitEnglishTitle ? copy.namedTitle(sessionTitle) : copy.title;
  const label = resolveToolUserLabel(toolName, language);
  const body = label
    ? WAITING_ON_USER_LABELS[language].approvalWithLabel.replace('{label}', () => label)
    : copy.noTool;
  return { title, body: body + copy[context] };
}
