import type { PermissionRequest } from '../../shared/contract';
import { calendarSchema } from '../tools/modules/connectors/calendar.schema';
import { mailSchema } from '../tools/modules/connectors/mail.schema';
import { remindersSchema } from '../tools/modules/connectors/reminders.schema';
import { isDeclaredReadOnlyConnectorTool } from './connectorToolAccess';
import { getPermissionModeManager } from './modes';
import { resolveEffectiveSessionMode } from './runPolicySnapshot';
import { resolveUserRuleOutcomeForTool } from './userRuleOutcome';

const nativeConnectorSchemas = [calendarSchema, mailSchema, remindersSchema];

export function isNativeReadOnlyConnectorTool(toolName: string): boolean {
  return nativeConnectorSchemas.some((schema) =>
    schema.name === toolName && schema.readOnly === true && schema.permissionLevel === 'read',
  );
}

type OpeningAsk = Pick<PermissionRequest, 'type' | 'details' | 'forceConfirm' | 'reasonCode' | 'sessionId' | 'runId'>;

/** Trust Neo's own MCP catalog or native connector schema. Native reads only qualify at the opening ask. */
export function isUnattendedAllowedReadOnlyTool(toolName: string, request?: OpeningAsk): boolean {
  if (toolName.startsWith('mcp__')) return isDeclaredReadOnlyConnectorTool(toolName);
  if (request?.type !== 'command' || request.forceConfirm === true
    || request.reasonCode !== undefined || request.details.grantEligible !== true
    || !isNativeReadOnlyConnectorTool(toolName)
    || !getPermissionModeManager().isUnattendedSession(request.sessionId)
    || resolveEffectiveSessionMode(request.sessionId) === 'readOnly') {
    return false;
  }
  const rule = resolveUserRuleOutcomeForTool(request.sessionId, toolName, request.details, request.runId);
  return rule.kind === 'none' || rule.kind === 'preapproved';
}
