import type { PermissionRequest } from '../../shared/contract';
import { isDeclaredReadOnlyConnectorTool, isNativeReadOnlyConnectorTool } from './connectorToolAccess';
import { getPermissionModeManager } from './modes';
import { resolveEffectiveSessionMode } from './runPolicySnapshot';
import { resolveUserRuleOutcomeForTool } from './userRuleOutcome';

type OpeningAsk = Pick<PermissionRequest, 'type' | 'details' | 'forceConfirm' | 'reasonCode' | 'sessionId' | 'runId' | 'handback' | 'dangerLevel' | 'boundary'>;

/** Only opening approvals for actions Neo itself classifies as reads qualify. */
export function isTrustedConnectorReadAsk(toolName: string, request: OpeningAsk): boolean {
  if (request.forceConfirm || request.reasonCode || request.handback || request.boundary || request.dangerLevel === 'danger'
    || resolveEffectiveSessionMode(request.sessionId) === 'readOnly') return false;
  const trustedRead = toolName.startsWith('mcp__')
    ? isDeclaredReadOnlyConnectorTool(toolName)
    : request.type === 'command' && request.details.grantEligible === true
      && typeof request.details.action === 'string'
      && isNativeReadOnlyConnectorTool(toolName, request.details.action);
  if (!trustedRead) return false;
  const rule = resolveUserRuleOutcomeForTool(request.sessionId, toolName, request.details, request.runId);
  return rule.kind === 'none' || rule.kind === 'preapproved';
}

export function isUnattendedAllowedReadOnlyTool(toolName: string, request?: OpeningAsk): boolean {
  if (!request) return isDeclaredReadOnlyConnectorTool(toolName);
  return (toolName.startsWith('mcp__') || getPermissionModeManager().isUnattendedSession(request.sessionId))
    && isTrustedConnectorReadAsk(toolName, request);
}
