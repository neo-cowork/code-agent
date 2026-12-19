import type { ToolLedgerOrigin } from '../../shared/constants/toolLedger';
import { recordDecision } from '../tools/toolExecutorDecisionTrace';
import { AgentFailureCode, type PermissionRequest, type PermissionResponse } from '../../shared/contract';
import { hostReasonModelText } from '../../shared/contract/permission';
import { hasInteractiveUi } from '../platform/windowBridge';
import { getDenialRegistry } from '../security/denialRegistry';
import { normalizeCalendarListWindow } from '../tools/calendarEventTime';
import { permissionDenialError } from '../tools/toolPermissionClassification';
import type { PermissionRequestData, ToolContext, ToolExecutionResult } from '../tools/types';
import { isNativeReadOnlyConnectorTool } from './connectorToolAccess';
import { getPermissionModeManager, type PermissionMode } from './modes';
import { matchToolGrant, mintToolSessionGrant } from './toolGrantStore';
import { resolveUserRuleOutcomeForTool } from './userRuleOutcome';

type Scope = NonNullable<PermissionRequest['privateRead']>;
const pending = new Map<string, Promise<ToolExecutionResult | undefined>>();

// Keep these targets separate from generic tool grants. Only the session tier counts.
function target(account?: string): string {
  return account === undefined ? 'private-read:*' : 'private-read:account:' + account;
}

export function recordPrivateReadGrant(response: PermissionResponse, request: PermissionRequest): void {
  const scope = request.privateRead;
  if (scope && request.forceConfirm && request.sessionId && response === 'allow_session'
    && scope.category === request.tool) {
    mintToolSessionGrant(request.sessionId, request.tool, target(scope.account));
  }
}

async function ask(context: ToolContext, request: PermissionRequestData): Promise<ToolExecutionResult | undefined> {
  const sticky = getDenialRegistry().refuseIfGoalDenied({
    ...request, sourceMessageId: context.sourceMessageId, runId: context.runId,
  });
  if (!sticky && await context.requestPermission(request)) return;
  const source = sticky?.denialSource ?? context.permissionAskResults?.get(request)?.denialSource ?? 'user';
  const hostReason = permissionDenialError(request.tool, source);
  return {
    success: false, error: hostReasonModelText(hostReason),
    metadata: { executionStarted: false, failureCode: AgentFailureCode.PermissionDenied, denialSource: source, hostReason },
  };
}

export async function checkPrivateReadConsent(
  context: ToolContext, mode: PermissionMode, tool: string, params: Record<string, unknown>, origin: ToolLedgerOrigin,
): Promise<ToolExecutionResult | undefined> {
  const sessionId = context.sessionId;
  if (mode !== 'default' || !sessionId || (tool !== 'mail' && tool !== 'calendar'
    && tool !== 'reminders' && tool !== 'meeting_records')) return;
  const manager = getPermissionModeManager();
  if (manager.isUnattendedSession(sessionId) || manager.isLiveVoiceSession(sessionId) || !hasInteractiveUi()) return;
  const native = isNativeReadOnlyConnectorTool(tool);
  // A status probe can launch Mail or disclose a connected address. Leave the
  // existing handler gate intact without issuing or consuming read consent.
  if (native && params.action === 'get_status') return;
  const rule = resolveUserRuleOutcomeForTool(sessionId, tool, params, context.runId, native);
  // Explicit stricter rules keep their own approval and cannot be remembered here.
  if (rule.kind === 'ask' || rule.kind === 'handback' || rule.kind === 'denied' || context.forcePermissionHandler) return;

  // list_accounts ignores any supplied account. Only these actions filter by it.
  const filtered = tool === 'mail' && (params.action === 'list_mailboxes'
    || params.action === 'list_messages' || params.action === 'read_message');
  const account = filtered && typeof params.account === 'string' ? params.account.trim() || undefined : undefined;
  const scope: Scope = { category: tool, account };
  const granted = () => matchToolGrant(sessionId, tool, target()) === 'session'
    || (account !== undefined && matchToolGrant(sessionId, tool, target(account)) === 'session');
  const start = Date.now();
  if (rule.kind === 'connector-allow') {
    recordDecision(tool, params, 'auto-approve', 'connector-allow:' + rule.rule, start, undefined, sessionId, origin);
  } else {
    // Concurrent reads wait for the same decision, then recheck the actual grant.
    // A one-shot answer from another surface never authorizes a second call.
    const key = JSON.stringify([sessionId, tool, account]);
    const allKey = JSON.stringify([sessionId, tool, undefined]);
    while (pending.has(key) || pending.has(allKey)) await (pending.get(key) ?? pending.get(allKey));
    if (granted()) {
      recordDecision(tool, params, 'auto-approve', 'private-read-session', start, undefined, sessionId, origin);
    } else {
      const decision = ask(context, {
        tool, sessionId, type: 'command', forceConfirm: true, privateRead: scope,
        details: { action: params.action ?? 'list' },
      });
      pending.set(key, decision);
      try {
        const refusal = await decision;
        if (refusal) return refusal;
      } finally {
        pending.delete(key);
      }
    }
  }

  // Match only the handler's opening canUseTool. Attachment writes still ask.
  const window = tool === 'calendar' && params.action === 'list_events' ? normalizeCalendarListWindow(params) : undefined;
  context.approvedToolCall = { toolName: tool, args: window?.ok ? window.args : params };
}
