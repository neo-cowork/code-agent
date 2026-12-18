// ============================================================================
// 问用户之前的授权消费：先按应用，再按工具授权两档（run/24h），最后按既有 external
// 长期授权。硬门（blocked）一律不消费。分类器 deny 在调用方更早返回，这里碰不到。
// ============================================================================

import { getDenialRegistry } from '../security/denialRegistry';
import { getSessionAutomationService } from '../services/sessionAutomation/sessionAutomationService';
import { matchAppGrant } from './appGrantStore';
import { appGrantKey, type ComputerTargetApp } from './computerAppTarget';
import { resolveUserRuleOutcomeForTool } from './userRuleOutcome';
import { connectorToolGrantIdentity, isConnectorPresetEligible } from './connectorToolAccess';
import { isCuaBundleTarget, requiresCuaBundleBoundGrant } from './cuaAppTarget';
import { resolveRunGrantScopeForLookup } from './runGrantScope';
import { matchFolderGrant, matchToolGrant } from './toolGrantStore';

export function resolvePreAskGrant(input: {
  toolName: string;
  command?: string;
  sessionId: string | undefined;
  sourceMessageId?: string;
  runId?: string;
  turnOrigin?: ReadonlyArray<{ runId?: string }>;
  standingGrantTarget: string | null;
  commandGrantTarget?: string | null;
  /** host 算出的文件夹；只有除文件夹边界外没有别的强制确认时才有值，所以不看 blocked。 */
  folderGrant?: string;
  /** 不联网、只能关在严沙盒里跑的普通命令：不用授权，直接跑。 */
  sandboxOnlyCommand?: boolean;
  computerApp: ComputerTargetApp | null;
  browserSessionTarget?: string | null;
  blocked: boolean;
  connectorPresetParams?: Record<string, unknown>;
  connectorPresetOnly?: boolean;
}): { ledgerReason: string; traceRule: string; traceDetail: string } | null {
  if (input.blocked && !input.folderGrant) return null;
  if (
    getDenialRegistry().refuseIfGoalDenied(
      {
        sessionId: input.sessionId,
        sourceMessageId: input.sourceMessageId,
        runId: input.runId,
        turnOrigin: input.turnOrigin,
        tool: input.toolName,
        details: { command: input.command },
      },
      { log: false },
    )
  ) {
    return null;
  }
  if (input.folderGrant && input.sandboxOnlyCommand) {
    return { ledgerReason: 'sandboxed_command', traceRule: 'sandboxed_command', traceDetail: `Runs only inside the OS sandbox: ${input.folderGrant}` };
  }
  if (input.folderGrant && matchFolderGrant(input.toolName, input.folderGrant)) {
    return { ledgerReason: 'folder_grant', traceRule: 'folder_grant', traceDetail: `始终允许命中：${input.folderGrant}` };
  }
  if (input.blocked) return null;
  if (input.connectorPresetParams && isConnectorPresetEligible(input.toolName)) {
    const rule = resolveUserRuleOutcomeForTool(input.sessionId, input.toolName, input.connectorPresetParams, input.runId, true);
    if (rule.kind === 'denied' || rule.kind === 'ask' || rule.kind === 'handback') return null;
    if (rule.kind === 'connector-allow') {
      return {
        ledgerReason: `connector-allow:${rule.rule}`,
        traceRule: 'connector-allow',
        traceDetail: `Matched user permission rule: ${rule.rule}`,
      };
    }
  }
  if (input.connectorPresetOnly) return null;
  if (input.computerApp) {
    const app = input.computerApp;
    const scope = requiresCuaBundleBoundGrant(app) ? 'cua-bundle-only'
      : isCuaBundleTarget(input.toolName, app) ? 'cua-bundle' : 'legacy';
    if (matchAppGrant(input.sessionId ?? '', app, undefined, scope)) {
      return {
        ledgerReason: `app_grant:${appGrantKey(app)}`,
        traceRule: 'app_grant',
        traceDetail: `app grant hit: ${app.name}`,
      };
    }
  }
  // N-PERM-GRANT-TIERS：host 侧工具授权两档。target 精确一致（null 只匹配 null），
  // run 档只在授权所属会话内命中。排在 standingGrants 之前：时间盒比永久授权窄。
  if (input.browserSessionTarget === null) return null;
  const identity = connectorToolGrantIdentity(input.toolName, input.browserSessionTarget ?? input.standingGrantTarget);
  if (!identity) return null;
  const scopeKey = input.browserSessionTarget ? undefined : resolveRunGrantScopeForLookup(input);
  const toolGrantTier = input.commandGrantTarget
    ? matchToolGrant(input.sessionId, identity.tool, identity.target, undefined, input.commandGrantTarget, scopeKey)
    : scopeKey !== undefined
      ? matchToolGrant(input.sessionId, identity.tool, identity.target, undefined, undefined, scopeKey)
      : matchToolGrant(input.sessionId, identity.tool, identity.target);
  if (toolGrantTier) {
    return {
      ledgerReason: `tool_grant:${toolGrantTier}`,
      traceRule: `tool_grant:${toolGrantTier}`,
      traceDetail: toolGrantTier === 'session' ? 'Session approval matched this action and site' : toolGrantTier === 'run'
        ? `任务内授权命中：${input.toolName}`
        : toolGrantTier === 'always'
        ? `始终允许命中：${input.toolName}`
        : `24 小时授权命中：${input.toolName}`,
    };
  }
  if (!input.standingGrantTarget) return null;
  const hit = getSessionAutomationService().matchStandingGrant(
    input.sessionId,
    input.toolName,
    input.standingGrantTarget,
  );
  if (!hit) return null;
  return {
    ledgerReason: `standing_grant:${input.standingGrantTarget}`,
    traceRule: 'standing_grant',
    traceDetail: `长期授权命中：${input.toolName} → ${input.standingGrantTarget}`,
  };
}
