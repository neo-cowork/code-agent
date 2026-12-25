import type { PermissionRequest } from '../../shared/contract/permission';
import { getBuiltinInProcessMcpServerIds } from '../mcp/mcpConnectionProbe';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { getSessionAutomationService } from '../services/sessionAutomation/sessionAutomationService';
import { classifyConnectorTool } from './connectorToolAccess';
import { resolveConnectorWriteTarget } from './connectorWriteTarget';

const logger = createLogger('ConnectorApprovalDetails');

type LocalConnectorAction = 'read' | 'write' | 'delete';

const LOCAL_CONNECTOR_TOOL_ACTIONS: Readonly<Record<string, Readonly<Record<string, LocalConnectorAction>>>> = {
  'memory-kv': {
    kv_get: 'read',
    kv_list: 'read',
    kv_set: 'write',
    kv_delete: 'delete',
    kv_clear: 'delete',
  },
  'code-index': {
    code_search: 'read',
    find_symbol: 'read',
    find_references: 'read',
    index_status: 'read',
    code_index: 'write',
  },
};

function classifyLocalConnectorTool(
  runtimeName: string,
): NonNullable<PermissionRequest['details']['localConnector']> | null {
  const parsed = /^mcp__(.+?)__(.+)$/.exec(runtimeName);
  if (!parsed) return null;
  const [, serverId, toolName] = parsed;
  if (!getBuiltinInProcessMcpServerIds().includes(serverId)) return null;
  const action = LOCAL_CONNECTOR_TOOL_ACTIONS[serverId]?.[toolName];
  return action ? { serverId, action } : { serverId };
}

/** Overwrite untrusted lookalike fields before the pending request is stored/emitted. */
export function connectorApprovalDetails(request: Pick<PermissionRequest, 'type' | 'tool' | 'sessionId' | 'details'>): PermissionRequest['details'] {
  const details = { ...request.details };
  delete details.connectorAccess;
  delete details.connectorWriteTarget;
  delete details.localConnector;
  delete details.purpose;
  delete details.calendarBatchReadScopes;
  const localConnector = classifyLocalConnectorTool(request.tool);
  if (localConnector) {
    details.localConnector = localConnector;
  }
  const access = classifyConnectorTool(request.tool);
  if (!access) return details;
  details.connectorAccess = access;
  if (access.access === 'write') {
    const target = resolveConnectorWriteTarget(request.tool, access.connectorId, { ...request.details }, request.sessionId);
    if (target) details.connectorWriteTarget = target;
  }
  if (!request.sessionId) return details;
  try {
    const session = getDatabase().getSession(request.sessionId);
    let title = session?.title;
    if (session?.origin?.id) {
      try {
        title = getSessionAutomationService().getBySourceRefId(session.origin.id)?.title || title;
      } catch {
        logger.warn('Connector approval automation title unavailable; using session title');
      }
    }
    if (title?.trim()) details.purpose = title.trim();
  } catch {
    logger.warn('Connector approval purpose unavailable', { sessionId: request.sessionId });
  }
  return details;
}
