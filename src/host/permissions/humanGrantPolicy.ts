// ============================================================================
// 真人审批应答 → 授权记忆（铸造策略单一真源）
// 在线路径（OrchestratorPermissionIsland）与重启恢复路径（parkedApprovalResume）
// 共用这一份：拒绝铸造的判据（ADR-088 / 可编辑 / forceConfirm / 无 target external）
// 只在此处维护，不许在调用方各抄一份。
// ============================================================================

import type { PermissionRequest, PermissionResponse } from '../../shared/contract';
import { PermissionRequestReason } from '../../shared/contract/permission';
import { isEditableTool } from '../../shared/contract/permissionEdit';
import { isRedLineConnectorAction } from '../../shared/permissionRuleSyntax';
import { getConfirmationGate } from '../agent/confirmationGate';
import { getExecPolicyStore } from '../security/execPolicy';
import { createLogger } from '../services/infra/logger';
import { isExternalSideEffectTool } from '../tools/externalSideEffect';
import { isBashToolName } from '../tools/toolNames';
import { mintAppGrantSession, mintAppGrantStanding } from './appGrantStore';
import { recordPrivateReadGrant } from './privateReadConsent';
import { recordBrowserSessionGrant } from './browserSessionGrant';
import { commandGrantKey, usesCommand24hGrant } from './commandGrantTarget';
import { connectorToolGrantIdentity, isNativeReadOnlyConnectorTool } from './connectorToolAccess';
import { isCuaBundleTarget } from './cuaAppTarget';
import { noteRunScopedApproval, resolveOrBindRunGrantScopeForRequest } from './runGrantScope';
import { mintFolderGrant, mintTool24hGrant, mintToolAlwaysGrant, mintToolRunGrant } from './toolGrantStore';

const logger = createLogger('HumanGrantPolicy');

/** 同样开头的命令能整类记住（exec-policy）。沙盒管不到的命令（如 open）走这条。 */
function learnsCommandPrefix(command: unknown): boolean {
  try {
    return typeof command === 'string' && getExecPolicyStore().canLearn(command);
  } catch {
    return false; // exec policy not initialized
  }
}

/**
 * 这张卡点「允许」能不能长期记住。卡面文案（details.alwaysAllow）和铸造共用这一份判据。
 * 白名单：应用操作、按站点打开/下载、命令（按工作文件夹，沙盒管不到的按前缀）、读取、文件写入、联网搜索、连接器/MCP 工具。
 * 强制确认、可编辑写回、外发/删除/付款、危险命令、认不出的工具都只管这一次。
 */
export function canAlwaysAllow(request: PermissionRequest): boolean {
  const { tool, details, type } = request;
  // 会话任务清单借用文件写入审批类型，不能由此获得跨会话授权。
  if (tool === 'task_create' || tool === 'task_update' || tool === 'TaskManager') return false;
  if (request.handback === true || details.sensitiveStep
    || request.reasonCode === PermissionRequestReason.SensitiveStepHandback) return false;
  // host 已核过：除「写到文件夹外」和通用高危预估外没有别的强制确认。
  if (details.folderGrant) return true;
  if (request.forceConfirm === true
    || request.dangerLevel === 'danger' || type === 'dangerous_command'
    || isEditableTool(tool) || isExternalSideEffectTool(tool) || isRedLineConnectorAction(tool)) return false;
  if (details.targetApp?.name) return true;
  if (details.browserSessionGrant) {
    return Boolean(details.browserSessionGrant.target) && ['open', 'wait_for_download'].includes(String(details.action));
  }
  // grantEligible：询问时没有任何强制确认，记住的授权下次真能放行。
  if (details.grantEligible !== true) return false;
  if (isBashToolName(tool)) {
    return learnsCommandPrefix(details.command);
  }
  return type === 'file_read' || type === 'file_write' || type === 'file_edit'
    || tool === 'WebSearch' || tool.startsWith('mcp__') || isNativeReadOnlyConnectorTool(tool, details.action);
}

/** 真人点的会话/始终/两档工具授权。带 targetApp 时只记该应用，不记工具级放行。
 * plain allow 不记。allow_run/allow_24h 铸进 toolGrantStore。终端和进程的 24h 档
 * 只取 commandGrantTarget，其余档位沿用 standingGrantTarget。
 * 带 updatedArgs 的非 allow 应答会被 toAskResult 整体 fail-closed 拒——那种应答
 * 不铸造任何记忆：用户审的是改后内容，拒绝它不能换算成对原稿的任何档位授权。
 * `now`：24h 档的 grantedAt（重启恢复路径传注入时钟；在线路径缺省走 store 默认）。 */
export function recordHumanGrant(
  response: PermissionResponse,
  request: PermissionRequest,
  updatedArgs?: Record<string, unknown>,
  now?: number,
): void {
  // ADR-088 §4 三层保证之 3（host 侧永不铸造）：敏感步骤交回的应答**整体**跳过铸造——
  // 包括 allow_session 在无 targetApp 时回落 recordApproval 的会话级工具放行记录
  // （那同样是本流程不许产生的授权）。任何形态的记住应答都降级为一次性语义。
  if (
    request.reasonCode === PermissionRequestReason.SensitiveStepHandback
    || request.details?.sensitiveStep
  ) {
    logger.warn('Sensitive step hand-back answer never mints a grant', {
      tool: request.tool,
      response,
    });
    return;
  }
  if (updatedArgs && response !== 'allow') return;
  if (request.privateRead) return recordPrivateReadGrant(response, request);
  // ADR-093: allow_run ("Allow for this task") must never persist an exec-policy prefix rule across sentences/sessions.
  if (response === 'allow_run') noteRunScopedApproval(request);
  // 与聊天卡 hideStandingGrants 等价的收口：可编辑写回工具 / forceConfirm / 无 target 的 external
  // 只能一次性放行，两档工具授权（run/24h）一律不铸，避免收件箱点击放大成全局免审。
  if (
    (response === 'allow_run' || response === 'allow_24h')
    && (
      isEditableTool(request.tool)
      || request.forceConfirm === true
      || (isExternalSideEffectTool(request.tool) && !request.details?.standingGrantTarget)
    )
  ) {
    logger.warn('Tier grant refused for editable/forceConfirm/untargeted-external request: treated as allow once', {
      tool: request.tool,
      requestId: request.id,
      response,
    });
    return;
  }
  if (recordBrowserSessionGrant(response, request)) {
    if (response === 'allow_24h') {
      logger.warn('24h tier grant not available for browser tools: treated as allow once', {
        tool: request.tool,
        requestId: request.id,
      });
    }
    return;
  }
  const identity = connectorToolGrantIdentity(request.tool, request.details?.standingGrantTarget ?? null);
  if (!identity) return;
  // In-app isolated HTML validation: once the user explicitly approves validating a specific
  // in-workspace HTML file, remember it for the remainder of the current run only (never permanent,
  // never outside workspace) so repeated validation passes on the same file do not nag the user.
  if (
    request.tool === 'validate_html_in_app'
    && response === 'allow'
    && request.forceConfirm !== true
    && request.sessionId
    && identity.target
  ) {
    const scope = resolveOrBindRunGrantScopeForRequest(request);
    if (scope) {
      mintToolRunGrant(request.sessionId, identity.tool, identity.target, now, scope);
    }
    return;
  }
  const app = request.details?.targetApp;
  const cuaBundleBound = Boolean(app && isCuaBundleTarget(request.tool, app));
  if (response === 'allow_session' && request.sessionId) {
    if (app?.name) mintAppGrantSession(request.sessionId, app, undefined, cuaBundleBound);
    else getConfirmationGate().recordApproval(request.sessionId, request.tool);
  } else if (response === 'allow_standing' && app?.name) {
    mintAppGrantStanding(app, undefined, undefined, cuaBundleBound);
  } else if (response === 'allow_standing') {
    // 外发工具的长期授权仍只归 automation；按前缀记的命令由 exec-policy 落盘。
    if (!canAlwaysAllow(request)) return;
    if (request.details.folderGrant) mintFolderGrant(request.tool, request.details.folderGrant, now);
    else if (!isBashToolName(request.tool)) mintToolAlwaysGrant(identity.tool, identity.target, now);
  } else if (response === 'allow_run' && !app?.name) {
    // run 档没有会话就无处归属（重启恢复/无会话应答）：不落任何记忆，warn 留痕，
    // 下一次同类调用照常询问——fail-safe 而非静默放大成全局。
    const scope = resolveOrBindRunGrantScopeForRequest(request);
    if (!request.sessionId || !scope) {
      logger.warn('allow_run response without a run scope: next call will ask again', {
        tool: request.tool,
        requestId: request.id,
      });
    } else {
      mintToolRunGrant(request.sessionId, identity.tool, identity.target, undefined, scope);
    }
  } else if (response === 'allow_24h' && !app?.name) {
    const scoped = usesCommand24hGrant(request.tool);
    const commandTarget = request.details?.commandGrantTarget;
    const target = scoped
      ? commandGrantKey(request.tool, commandTarget, request.sessionId, request.details)
      : identity.target;
    if (scoped && !target) {
      logger.warn('24h command grant treated as allow once', {
        tool: request.tool,
        requestId: request.id,
        reason: commandTarget === null ? 'command_redaction_or_invalid_text' : 'exact_command_scope_unavailable',
      });
      return;
    }
    mintTool24hGrant(identity.tool, target ?? null, now);
  } else if (response === 'allow_24h') {
    logger.warn('24h tier grant not minted for computer-use app target: treated as allow once', {
      tool: request.tool,
      requestId: request.id,
      targetApp: app?.name,
    });
  }
}
