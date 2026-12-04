import type { PermissionRequest } from '../../shared/contract/permission';
import { calendarSchema } from '../tools/modules/connectors/calendar.schema';
import { mailSchema } from '../tools/modules/connectors/mail.schema';
import { remindersSchema } from '../tools/modules/connectors/reminders.schema';
import { remindersCreateSchema } from '../tools/modules/connectors/remindersCreate.schema';
import { RECOMMENDED_MCP_SERVERS } from '../../shared/constants/mcpCatalog';
import { canonicalConnectorActionName, isRedLineConnectorAction } from '../../shared/permissionRuleSyntax';

// Only Neo's catalog is authoritative. Server annotations never enter this index.
const declaredConnectors = new Map(RECOMMENDED_MCP_SERVERS
  .filter((entry) => entry.readOnlyTools !== undefined)
  .map((entry) => [entry.id, entry]));
const readOnlyTools: ReadonlySet<string> = new Set([...declaredConnectors.values()]
  .flatMap((entry) => (entry.readOnlyTools ?? []).map(
    (tool) => canonicalConnectorActionName(`mcp__${entry.id}__${tool}`),
  )));

/** Creates a new local reminder. No existing item or recipient can be changed. */
export function isLocalConnectorCreate(tool: string): boolean {
  return tool === remindersCreateSchema.name;
}

/** The schema and catalog are maintained by Neo. MCP server annotations are advisory. */
export function isConnectorPresetEligible(tool: string): boolean {
  return !isRedLineConnectorAction(tool)
    && (nativeReadSchemas.some((schema) => schema.name === tool)
      || isDeclaredReadOnlyConnectorTool(tool) || isLocalConnectorCreate(tool));
}

const nativeReadSchemas = [calendarSchema, mailSchema, remindersSchema].filter(
  (schema) => schema.readOnly === true && schema.permissionLevel === 'read',
);

export function isNativeReadOnlyConnectorTool(tool: string, action?: unknown): boolean {
  return nativeReadSchemas.some((schema) => schema.name === tool
    && (action === undefined || (typeof action === 'string' && schema.inputSchema.properties?.action?.enum?.includes(action))));
}

export function isDeclaredReadOnlyConnectorTool(runtimeName: string): boolean {
  return readOnlyTools.has(canonicalConnectorActionName(runtimeName));
}

export function classifyConnectorTool(runtimeName: string): NonNullable<PermissionRequest['details']['connectorAccess']> | null {
  const parsed = /^mcp__(.+?)__(.+)$/.exec(runtimeName);
  if (!parsed) return null;
  const entry = declaredConnectors.get(parsed[1]);
  if (!entry) return null;
  // Registry names retain dots; provider tool names replace them with underscores.
  return {
    connectorId: entry.id,
    connectorName: entry.name,
    access: isDeclaredReadOnlyConnectorTool(runtimeName) ? 'read' : 'write',
  };
}

/** Shared by mint and pre-ask. Writes retain the exact tool + target identity. */
export function connectorToolGrantIdentity(tool: string, target: string | null): { tool: string; target: string | null } | null {
  // This is a storage namespace, never an MCP runtime identity. A plugin tool
  // with the same spelling must neither consume nor mint a connector grant.
  if (tool.startsWith('connector-read:')) return null;
  const access = classifyConnectorTool(tool);
  return access?.access === 'read'
    ? { tool: `connector-read:${access.connectorId}`, target: null }
    : { tool, target };
}

export function connectorReadGrantName(key: string): string | undefined {
  return key.startsWith('connector-read:')
    ? declaredConnectors.get(key.slice('connector-read:'.length))?.name
    : undefined;
}
