import { checkPrivateReadConsent } from '../permissions/privateReadConsent';
import { EnvBlockedError } from '../permissions/envAssist/EnvBlockedError';
import { normalizeReminderCreateTime } from './reminderCreateTime';
import { omitUnrequestedReminderNotes } from './reminderUnrequestedNotes';
import { normalizeCalendarEventTime } from './calendarEventTime';
import { isEmergencyStopActive } from '../security/emergencyStop';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { resolveSpawnDisplayArgs } from '../agent/spawnDisplayNamePolicy';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { emergencyStopMessage } from '../../shared/i18n/emergencyStop';
import { getLocale } from '../platform/appPaths';
// ============================================================================
// Tool Executor - Executes tools with permission handling
// ============================================================================

import { refuseUnprovidedLoginInput } from '../permissions/cuaLoginInputProvenance';
import type { ToolContext, ToolExecutionResult, PermissionRequestData } from './types';
import * as nodePath from 'path';
import * as nodeOs from 'node:os';
import * as nodeFs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { AgentFailureCode, type ToolDefinition } from '../../shared/contract';
import type { PermissionBoundaryId } from '../../shared/contract/permissionBoundary';
import {
  createHostReason,
  hostReasonModelText,
  HostReasonCode,
  PermissionRequestReason,
  permissionReasonText,
} from '../../shared/contract/permission';
import { getToolCache } from '../services/infra/toolCache';
import { extractComputerTargetApp } from '../permissions/computerAppTarget';
import { waitForCuaGrace } from '../permissions/cuaIrreversibleGrace';
import { cuaToolNeedsAppGrant, parseCuaToolName, resolveCuaAppTarget } from '../permissions/cuaAppTarget';
import { preflightBeforeCuaApproval } from '../mcp/cuaPointClickPreflight';
import {
  classifyCuaSensitiveStep,
  decorateSensitiveStepRequest,
  sensitiveStepHandbackResolution,
  stripSensitiveStepParams,
} from '../permissions/cuaSensitiveStep';
import { resolveBrowserSessionGrant, stripBrowserGrantFields } from '../permissions/browserSessionGrant';
import { commandGrantKey, commandGrantTarget } from '../permissions/commandGrantTarget';
import { commandFolder, resolveHtmlValidationPath, resolveInWorkspaceHtmlValidationTarget, saveFolder } from '../permissions/folderGrant';
import { resolveSandboxNetworkPolicy } from '../sandbox/networkPolicy';
import { isLocalConnectorCreate, isNativeReadOnlyConnectorTool } from '../permissions/connectorToolAccess';
import { CONNECTOR_EXTERNAL_WRITE_RULE } from './connectorTokenWrite';
import { resolvePreAskGrant } from '../permissions/preAskGrant';
import { consumeRunScopedApproval } from '../permissions/runGrantScope';
import { canRecordParkedCallApproval, consumeRestartApprovalNote, isParkedWriteConfirmationRequired, publishParkedReuseNotice, resolveParkedCallApproval } from '../permissions/parkedCallApproval';
import { classifyFileWrite, fullAccessConfirmationReason } from './fileWriteClassification';
import { BROWSER_TIMEOUTS } from '../../shared/constants/timeouts';
import { withTimeout } from '../services/infra/timeoutController';
import { createLogger } from '../services/infra/logger';
import { getAuditLogger, maskSensitiveData, isKnownSafeCommand, validateCommand, getShellSafetyMode, getExecPolicyStore, getPolicyEnforcer, type PolicyEnforcer, type PolicyCheckResult, type ValidationResult } from '../security';
import { evaluateBashMemoryWrites, evaluateToolSlotDataDirAccess, FOREIGN_SLOT_DATA_DIR_CODE, type SlotDataDirAccess } from '../security/slotDataDirGuard';
import { createFileCheckpointIfNeeded } from './middleware/fileCheckpointMiddleware';
import { getFileCheckpointService } from '../services/checkpoint';
import { getConfirmationGate } from '../agent/confirmationGate';
import { resolveDelegationApprovalTarget } from '../services/delegation/delegationApprovalTarget';
import type { ConfirmationPreview } from '../../shared/contract/confirmation';
import {
  bashCommandRequiresPermission,
  readArgumentsRequirePermission,
  type ClassificationResult,
} from './permissionClassifier';
import type { SkillToolBoundary } from '../../shared/contract/agentSkill';
import type { NeoTagRunContext } from '../../shared/contract/tag';
import type { SwarmRunScope } from '../../shared/contract/swarm';
import { createTraceBuilder } from '../security/decisionTraceBuilder';
import { denyConcreteShellWritePath } from './shell/writePathPolicyDeny';
import { rememberSteerWorkingDirectory } from '../agent/steerSupersedeRegistry';
import { approvedSingleFileRmGrantForToolApproval } from './shell/approvedRmGrant';
import { isApprovedRmVerifyProbe } from './shell/approvedRmVerifyProbe';
import { getPluginIdForTool, getPluginOriginForTool } from '../plugins/pluginToolOrigin';
import { getWriteIsolationManager, getWriteIsolationScope, type WriteIsolationMetadata } from '../security/writeIsolation';
import type { HookManager } from '../hooks/hookManager';
import { matchesForegroundPage } from './web/foregroundPage';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { findResourceScopeMismatch } from '../tools/dispatch/resolveToolCallAccess';
import { lookupMcpToolAfterReapedReconnect } from './mcpReapedToolLookup';
import type { ConversationExecutionIntent, WorkbenchToolScope } from '../../shared/contract/conversationEnvelope';
import { isBashToolName, normalizeToolName } from './toolNames';
import { callOpensUserQuestionCard } from '../../shared/constants/tools';
import { SCRIPT_RUNTIME } from '../../shared/constants/scriptRuntime';
import { INTERACTIVE_SCRIPT } from '../../shared/constants/interactiveScript';
import { isToolDeniedByRunPolicy } from './runToolPolicy';
import { formatRunPolicyDenial, isForegroundExcelNonReadParams } from './runPolicyBounceText';
import { evaluateSubagentPolicyDenial, type SubagentToolPolicy } from '../agent/subagentToolRuntime';
import { finalizeSurfaceAwareToolResult } from './artifacts/surfaceExecutionToolResultPipeline';
import { denyUnanalyzableCommand, recordDecision, recordInToolPermissionAsk, subagentDenialTrace } from './toolExecutorDecisionTrace';
import { checkBrowserShellDetour, checkKeptWindowShellFetch, recordBrowserShellNavigation } from './browserShellDetourGate';
import { checkConnectorScriptBypass, trackConnectorAccess } from './connectorScriptBypassGate';
import { checkNeoTagFileTools, checkNeoTagToolGuard, recordNeoTagFileToolResult } from './neoTagToolGuard';
import type { PermissionMode } from '../permissions/modes';
import {
  browserComputerConsequenceForcesClassification,
  CLASSIFIER_ERROR_TRACE_RULE,
  INJECTED_PERMISSION_HANDLER_TRACE_RULE,
  commandAnalysisRepeatDenialError,
  peerOriginUnattendedDenialError,
  peermsgLaunderDenialError,
  permissionDenialError,
  readOnlyDenialError,
  readOnlyForcesConfirmationFor,
  fullAccessTerminalClassifierApproval,
  resolveSessionPermissionMode,
  resolveToolPermissionClassification,
  isStickyUserDenial,
  userDeniedStickyError,
} from './toolPermissionClassification';
import { getPermissionModeManager } from '../permissions/modes';
import { pickLeastTrustedOrigin, type AgentMessageOrigin } from '../agent/messageOrigin';
import { computeActionFingerprint, getDenialRegistry } from '../security/denialRegistry';
import { computePolicyHash } from '../permissions/policyHash';
import { normalizePermissionAskResult, type RequestPermissionResult } from '../../shared/contract/permission';
import { applyEditedArgs } from '../../shared/contract/permissionEdit';
import { appendUserEditedArgsNote } from './userEditedArgsNote';
import { interceptObserveModeToolCall } from './observeModeGate';
import { EXTERNAL_SIDE_EFFECT_TRACE_RULE, EXTERNAL_SIDE_EFFECT_TRACE_REASON, isExternalSideEffectTool, extractStandingGrantTarget } from './externalSideEffect';
import { maskMailSendOutboundParams, omitMailBodyFromDiagnostics } from './outboundGuard';
import { resolveCanonicalRunPath, type RunContext } from '../runtime/runContext';
import { isUnattendedRoleOwnMemoryWrite, ROLE_OWN_MEMORY_UNATTENDED_REASON } from './roleOwnMemoryAllow';
import { writeFenceObligationRoot } from '../sandbox/writeFence';
import { resolveBackgroundWorkspaceAuthority } from '../runtime/workspaceAuthority';
import { resolveWorkspacePath } from '../runtime/workspaceScope';
import { skillBoundaryAllowsTool } from './skillBoundaryScope';
import { sanitizeToolParams, toolMatchesPatternSet, truncateToolOutput } from './toolExecutorHelpers';
import { prepareNativeToolCheckpoint } from './nativeToolCheckpoint';
import { observeInToolApproval } from './inToolApprovalObserve';
import { attachEnvBlockedToolBatchOrigin, wasEnvBlockedSiblingWithdrawn } from '../agent/runtime/envBlockedToolBatch';
import { annotateToolExecution, beginApprovalWait, endApprovalWait, getApprovalWaitMs, reportUndeclaredToolParams, requestPermissionWithTelemetry } from './toolExecutionTelemetry';
import type { ToolLedgerOrigin } from '../../shared/constants/toolLedger';
import { recordCachedToolReplay } from './cachedToolReplay';
import { createToolExecutionLedger } from './toolExecutionLedger';
import { classifyToolReplaySafety } from './toolReplaySafety';
import { type ExecutionTopology } from '../permissions';
import { findConnectorTokenWrite } from './connectorTokenWrite';
import {
  buildPermissionRequest,
  fileWriteReasonCode,
  getFileBoundaryId,
  type PermissionRequestBuilderContext,
} from './permissionRequestBuilder';
import { decorateApprovalRequest } from './approvalRequestDetails';
import { keepTimedOutStepArgs } from '../agent/timedOutStepArgs';
import { matchUserAskRule } from './userAskRuleGate';
import { evaluateGuardFabricGate } from './guardFabricGate';
import { USER_PERMISSION_REPLY_PRIVACY_GUIDANCE } from './toolResultMessageContent';
import { getPolicyEngine, isUserDenyRule } from '../permissions/policyEngine';
import { hasRestrictiveFileRule, resolveUserRuleOutcomeForTool, handbackDoneModelText } from '../permissions/userRuleOutcome';
import { builtInRulesDeny, denyByExecPolicy, nlPreapprovalExecPolicy } from './nlPreapproveBuiltInDeny';
import { askInsteadOfApprove, readOnlyLookupMustAsk } from './readOnlyLookupAsk';
import { compileReadOnlyProbePlan } from '../security/readOnlyProbePlan';
import { resolvePermissionShortcut, type PermissionEscalations } from './permissionShortcutResolver';
import { noteReadOnlyProbeSkipped, tryReadOnlyProbeBehindGates } from './readOnlyProbeGate';
import { classifyShellDesktopAutomation } from '../permissions/shellDesktopAutomation';
import { completeArtifactLocatorGuardedWrite } from './artifacts/artifactLocatorHost';
import { ensureFailedToolResultError } from './toolResultError';
import { probeHeadlessPermission, requestDirectiveMemoryConfirmation } from '../memory/directiveMemoryConfirmation';
import {
  DIRECTIVE_MEMORY_HEADLESS_NO_UI_ERROR,
  directiveMemoryConfirmationFailureError,
} from '../memory/directiveMemoryMessages';
import { hasInteractiveUi } from '../platform/windowBridge';
import { guardTaskMemoryWrite } from './taskMemoryWriteGuard';
import { getMemoryDir } from '../lightMemory/indexLoader';
import {
  assessDirectiveMemoryWrite,
  createDirectiveMemoryWriteGrant,
} from '../memory/directiveMemoryPathAuthority';
import type { DirectiveMemoryClassifierAuthorization } from '../memory/directiveMemoryOutsideWriteExemption';
import { memoryWriteSchema } from './modules/lightMemory/memoryWrite.schema';
import { recordGrantedMemoryWritePointer } from '../memory/grantedMemoryIndexPointer';
import { resolveBashWorkingDirectory, resolveToolWriteTargets } from './writeTargets';
import { isProtectedWritePath } from '../sandbox/sensitivePaths';
import { parseShellCommand } from '../security/commandParse';
// N-PERM-POLICYVERSION E2/E4/E5/E6：run 有效视图（外部放宽冻结、收紧与 UI 放宽即时）
import { matchEffectiveExecPolicy, resolveEffectivePolicyEnforcer, resolveEffectivePolicyRules } from '../permissions/runPolicySnapshot';
import {
  createFileOwnershipActor,
  getFileOwnershipRegistry,
} from '../services/infra/fileOwnershipRegistry';
import { getResourceLockManager } from '../services/infra/resourceLockManager';
import { parseEmbeddedParams, resolveInputPath } from './utils/resolveInputPath';
import { definitionOrigin } from './dispatch/toolDefinitions';
import { nestedApproval } from './nestedApproval';
import { bindNestedTool } from './nestedToolCall';
import { isolatedProgramTest } from './programmaticDeclaration';
import { buildProgramOutcome } from '../agent/scriptRuntime/programOutcome';
import { resolveArchivePermissionScope, resolveArchivePrincipal } from '../utils/toolResultSpill';
import { fileReadTracker } from './fileReadTracker';
import { checkExternalModification } from './utils/externalModificationDetector';
import { getFileMutationActorId } from './modules/file/fileMutationIdentity';
import { guardShellOfficialSkillWrites } from '../security/skillOfficialShellGuard';
import {
  createChildRunTraceContext,
  getActiveRunTraceContext,
  withRunTraceContext,
} from '../telemetry/runTraceContext';
import type { TurnTraceRecorder } from '../agent/runtime/turnTrace';
import type { SkillDiscoveryService } from '../services/skills/skillDiscoveryService';
import type { TelemetryCollector } from '../telemetry/telemetryCollector';
import type { BrowserSubmitProbeResolver } from './browserSubmitApprovalCheck';

const logger = createLogger('ToolExecutor');

async function probeApprovalBrowser(context: ToolContext) {
  const { getManagedBrowserProviderAdapter, surfaceIdentityFromToolContext } =
    await import('../services/surfaceExecution/ManagedBrowserProviderAdapter');
  const identity = surfaceIdentityFromToolContext(context);
  if (identity) return getManagedBrowserProviderAdapter().probeBrowserService(identity);
  const { browserPool } = await import('../services/infra/browserPool');
  return browserPool.peek(context.agentId);
}

async function resolveApprovalBrowserTarget(
  tool: string,
  params: Record<string, unknown>,
  context: ToolContext,
): Promise<{
  engine: 'managed' | 'relay';
  probe: BrowserSubmitProbeResolver;
  checked: ToolContext['checkedBrowserTarget'];
} | undefined> {
  if (tool !== 'Browser' && tool !== 'browser_action') return undefined;
  const action = typeof params.action === 'string' ? params.action : '';
  if (action !== 'click' && action !== 'click_text' && action !== 'press_key' && action !== 'type') {
    return undefined;
  }
  const { resolveLiveBrowserEngineRoute } = await import('./vision/browserEngineDispatch');
  const routeContext = resolveLiveBrowserEngineRoute({
    action,
    params,
    url: typeof params.url === 'string' ? params.url : undefined,
    executionIntent: context.executionIntent,
    context,
  });
  if (routeContext.route.selectedEngine === 'relay') {
    return {
      engine: 'relay',
      checked: routeContext.browserTarget,
      probe: async () => {
        const { probeRelayBrowserSubmitAction } = await import('../services/infra/browser/relaySubmitClickProbe');
        return {
          probeSubmitClick: (probeParams) => probeRelayBrowserSubmitAction(probeParams, routeContext, context.abortSignal),
        };
      },
    };
  }
  return {
    engine: 'managed',
    checked: routeContext.browserTarget,
    probe: () => probeApprovalBrowser(context),
  };
}

async function browserReferencePreviewArgs(
  tool: string,
  params: Record<string, unknown>,
  context: ToolContext,
  formSubmit?: { controlLabel?: string },
  resolvedEngine?: 'managed' | 'relay',
) {
  if (tool !== 'Browser' && tool !== 'browser_action') return params;
  const { action, text, targetRef, secretRef, selector } = params;
  const savedSecret = action === 'type' && typeof secretRef === 'string' && secretRef.length > 0;
  const referenceAction = (action === 'click' || action === 'type') && targetRef;
  if (!referenceAction && !formSubmit && !savedSecret) return params;
  const candidates: Array<string | null | undefined> = [formSubmit?.controlLabel];
  if (savedSecret && !targetRef && typeof selector === 'string') candidates.push(selector);
  // Read the name from the action's browser because the model can mislabel a reference.
  const canProbeManaged = resolvedEngine
    ? resolvedEngine === 'managed'
    : (params.engine !== 'relay'
      && (params.engine === 'managed' || context.executionIntent?.browserSessionMode !== 'desktop'));
  if (referenceAction && canProbeManaged) {
    const timeoutMessage = 'Browser approval target lookup timed out';
    try {
      const tabId = typeof params.tabId === 'string' ? params.tabId : undefined;
      const lookup = probeApprovalBrowser(context).then(browser => browser?.resolveTargetRef(targetRef, tabId));
      const target = (await withTimeout(lookup, BROWSER_TIMEOUTS.APPROVAL_TARGET_LOOKUP, timeoutMessage))?.targetRef;
      const snapshotName = formSubmit && target?.name === target?.selector ? undefined : target?.name;
      candidates.push(snapshotName, target?.textHint, formSubmit ? undefined : target?.selector);
    } catch (error) {
      logger.warn('Browser approval preview target reference could not be resolved', {
        reason: error instanceof Error && error.message === timeoutMessage ? 'timeout' : 'error',
      });
    }
  }
  const label = candidates
    .map((value) => value?.replace(/\p{Bidi_Control}/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim())
    .find((value) => value && !/\btref_[\w-]+/iu.test(value));
  if (savedSecret && !formSubmit) return { action, targetRef: label, secretRef };
  return formSubmit ? { action, formSubmitTarget: label, text: action === 'click_text' ? text : undefined } : { action, text, targetRef: label };
}

// 规则 matcher.tool 是精确比较：Bash(...) 命令规则只认 'Bash'，用户手写的小写裸
// 'bash' 规则认 'bash'。两种拼写各评一次，deny 任一命中即拒。
const BASH_RULE_TOOL_SPELLINGS = ['Bash', 'bash'] as const;

function sandboxAuditMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const sandbox = metadata.sandbox;
  const sandboxed = metadata.sandboxed;
  if (typeof sandboxed !== 'boolean' && (sandbox === undefined || sandbox === null)) return undefined;
  return {
    ...(typeof sandboxed === 'boolean' ? { sandboxed } : {}),
    ...(sandbox && typeof sandbox === 'object' ? { sandbox } : {}),
  };
}

const FILE_MUTATION_LOCK_HOLD_TIMEOUT_MS = 60_000;
const FILE_MUTATION_LOCK_WAIT_TIMEOUT_MS = 10_000;
const MAX_INVALID_ARG_SCOPES = 64;
const MAX_INVALID_ARG_FINGERPRINTS_PER_SCOPE = 32;

function serializeStableForFingerprint(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (seen.has(value)) return '"[Circular]"';
  seen.add(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeStableForFingerprint(item, seen)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${serializeStableForFingerprint(v, seen)}`);
  return `{${entries.join(',')}}`;
}

function invalidArgsFingerprint(toolName: string, params: Record<string, unknown>): string {
  const payload = `${toolName}\u0000${serializeStableForFingerprint(params)}`;
  return createHash('sha256').update(payload).digest('hex');
}

// $HOME / $PWD are the two variables the host itself sets and knows the value of, so a target
// written as "$HOME/.ssh/authorized_keys" can be resolved exactly rather than waved through as
// dynamic. Without this the parser marks it uncertain and the deny check below skips it entirely.
// Arbitrary variables ($SSHDIR/...) stay unresolvable: if a path deny is configured they become
// an approval card, otherwise they keep the skip (N-WRITETARGET-UNRESOLVED).
function expandControlledShellVars(rawPath: string, workingDirectory: string): string | null {
  const expanded = rawPath
    .replaceAll(/\$\{HOME\}|\$HOME\b/g, nodeOs.homedir())
    .replaceAll(/\$\{PWD\}|\$PWD\b/g, workingDirectory);
  return /[$`*?{}]/.test(expanded) ? null : expanded;
}

function resolveShellTarget(rawPath: string, workingDirectory: string): string {
  const expanded = rawPath === '~'
    ? nodeOs.homedir()
    : rawPath.startsWith('~/')
      ? nodePath.join(nodeOs.homedir(), rawPath.slice(2))
      : rawPath;
  return resolveCanonicalRunPath(nodePath.isAbsolute(expanded)
    ? expanded
    : nodePath.resolve(workingDirectory, expanded));
}

type ShellWritePathPolicyOutcome =
  | { kind: 'allow' }
  | { kind: 'deny'; check: PolicyCheckResult }
  | { kind: 'ask'; uncertain: string[] };

function hasConfiguredWritePathDeny(policyEnforcer: PolicyEnforcer | null | undefined, sessionId?: string, runId?: string): boolean {
  // Active policy files union-merge with defaults that always include denied_paths
  // (~/.ssh/**, ~/.aws/**, /etc/**). No file → getPolicyEnforcer returns null.
  if (policyEnforcer?.isActive) return true;
  return resolveEffectivePolicyRules(sessionId, runId).some((rule) =>
    isUserDenyRule(rule)
    && rule.matcher.toolSpecifier?.specifierType === 'path'
    && Boolean(rule.matcher.toolSpecifier.specifier)
  );
}

function shellWritePathPolicyCheck(
  command: string,
  workingDirectory: string,
  policyEnforcer: PolicyEnforcer | null | undefined, sessionId?: string, runId?: string,
): ShellWritePathPolicyOutcome {
  const parsed = parseShellCommand(command);
  const unresolved: string[] = [];
  for (const target of parsed.writeTargets) {
    if (!target.path) continue;
    let targetPath = target.path;
    if (target.uncertain) {
      const expanded = expandControlledShellVars(target.path, workingDirectory);
      if (!expanded) {
        unresolved.push(target.path);
        continue;
      }
      targetPath = expanded;
    }
    const resolved = resolveShellTarget(targetPath, workingDirectory);
    const denied = denyConcreteShellWritePath({
      resolvedPath: resolved,
      workingDirectory,
      policyEnforcer,
      pathCandidates: [target.path, targetPath],
      displayPath: target.path,
      sessionId, runId,
    });
    if (denied) return { kind: 'deny', check: denied };
  }
  if (unresolved.length > 0 && hasConfiguredWritePathDeny(policyEnforcer, sessionId, runId)) {
    return { kind: 'ask', uncertain: unresolved };
  }
  return { kind: 'allow' };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await nodeFs.access(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

import { validateToolInputSchema, formatToolSchemaValidationError, stripUndeclaredToolParams } from './toolSchemaValidator';
import { trimIdentifierArgs } from './trimIdentifierArgs';

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

/**
 * Tool Executor 配置
 * @internal
 */
export interface ToolExecutorConfig {
  /**
   * 审批处理器。返回裸 boolean 仍然合法（false 等价「真人拒绝」）；返回
   * `PermissionAskResult` 时必须自报 `denialSource`——账本与给模型的文案都靠它区分
   * 「人拒的」与「机器拒的」（见 `PermissionDenialSource`）。
   */
  requestPermission: (request: PermissionRequestData, childSignal?: AbortSignal) => Promise<RequestPermissionResult>;
  /** Route every permissioned tool through requestPermission, bypassing auto-approve shortcuts. */
  forcePermissionHandler?: boolean;
  workingDirectory: string;
  /** Topology used by GuardFabric. Defaults to main for zero behavior change. */
  executionTopology?: ExecutionTopology;
  /**
   * 权限档覆盖：subagent 传父子收缩后的 effectiveMode，禁止回读父会话档
   * （否则父会话开 bypass 时被收缩的子 agent 会借会话档扩权）。主 agent 不传。
   */
  permissionModeOverride?: PermissionMode;
  /** Treat permissionModeOverride as an inherited ceiling and apply later session tightening. */
  permissionModeOverrideIsInheritedCeiling?: boolean;
  /** Present only for immutable per-run executors. */
  runContext?: RunContext;
  /** Preserve child-agent Stop ancestry when this executor owns an auxiliary surface run. */
  spawnParentRunId?: string;
  questionAgentId?: string;
  questionTask?: ToolContext['questionTask'];
  /** Optional final dispatch hop. Returning null falls back to the protocol resolver. */
  dispatchTool?: ToolExecutionDelegate;
  /** A single host-resolved MCP App tool, scoped to this executor. */
  appToolDefinition?: ToolDefinition;
  /** 账本来源由所有构造入口显式声明。 */
  ledgerOrigin?: ToolLedgerOrigin;
  /** Run-scoped telemetry owner propagated through subagent tools. */
  telemetryCollector?: TelemetryCollector;
  /**
   * Run 级 spawn 深度上限，作为每次 execute 的缺省值（0 = 不许扇出）。
   * 主 agent 路径从来没人给 ExecuteOptions.spawnMaxDepth 赋值——它只在 subagent
   * 上下文里逐层透传，所以「会话级覆盖」在主 agent 上一直是死的。构造期声明一次，
   * 整个 run 的工具调用都吃得到。
   */
  spawnMaxDepth?: number;
  /**
   * 写目标必须落在 workspaceScope 的可写根内，落不进去就拒（fail-closed）。
   *
   * 缺省 false = 存量行为：scope 里找不到这个目标就不管它（只拦「命中了但只读」的源）。
   * 评测跑显式开成 true——沙箱是这轮唯一该被写的地方，指到沙箱外就是越界。
   * 🔴 别顺手把它改成默认 true：生产会话带着 scope 往项目外写（临时目录、导出路径）
   * 是正常路径，全局收紧是产品级决策，不在评测边界这张单的范围里。
   */
  restrictWritesToWorkspace?: boolean;
}

export type ToolExecutionDelegate = (toolName: string, params: Record<string, unknown>, context: ToolContext, options: ExecuteOptions) => Promise<ToolExecutionResult | null>;

/**
 * 工具执行选项
 * @internal
 */
export interface ExecuteOptions {
  /** Bound by the session engine, never exposed on the tool context. */
  hookChangedInput?: boolean;
  nestedOwner?: { stop: () => void; parentId?: string };
  nestedStopped?: () => boolean;
  /** Issued per attempt to a program's child, never taken from its arguments. */
  program?: import('../protocol/tools').ProgramPort;
  sessionLifecycle?: import('../agent/runtime/toolResultLifecycle').SessionToolLifecycle;
  /** Native Run identity only. Never substitute sessionId or Team runId. */
  runId?: string; turnId?: string;
  /** Stable user message that originated this native turn. */
  sourceMessageId?: string;
  /**
   * 审批卡「用户原话」锚点覆盖：后台 lane（command-center 任务）在 spawn 时捕获发起轮
   * 的用户消息 id 一路透传到本执行；缺省回落 sourceMessageId。与 grants/parking 的
   * sourceMessageId 语义不同——那边仍认本 lane 自己的用户行，不许混用。
   */
  approvalQuoteMessageId?: string;
  /** 当前 agent run 的 JSONL trace；补偿登记必须与所属 turn 同账。 */
  turnTrace?: TurnTraceRecorder;
  planningService?: unknown; // PlanningService instance for persistent planning
  modelConfig?: unknown; // ModelConfig for subagent execution
  // Plan Mode support (borrowed from Claude Code v2.0)
  setPlanMode?: (active: boolean) => void;
  isPlanMode?: () => boolean;
  emitEvent?: (event: string, data: unknown) => void;
  forceFinalResponse?: (reason: string, prompt?: string) => void;
  // Session ID for cross-session isolation
  sessionId?: string;
  // Agent ID for per-agent BrowserPool / ComputerSurface isolation。子 agent 派活
  // 时由 subagent pipeline 灌入；主 agent 留 undefined → default agent。
  agentId?: string;
  /** Per-call GuardFabric topology. Defaults to the executor topology, then main. */
  executionTopology?: ExecutionTopology;
  // 当前 agent 在 spawn 链路中的嵌套深度（主 agent = 0）。
  spawnDepth?: number;
  // 会话级 spawn 深度覆盖，执行层会 clamp 到硬上限。
  spawnMaxDepth?: number;
  // 根 agent / 根 session 的 spawn tree id，整棵树共享同一并发槽位池。
  spawnTreeId?: string;
  // Agent Team 的不可变 run/tree scope；嵌套工具调用必须原样透传。
  swarmRunScope?: SwarmRunScope;
  // 超额 spawn 等待 tree 槽位的超时时间。
  spawnQueueTimeoutMs?: number;
  // 父 agent 启动时间，用于按父剩余时间收紧子 agent 执行窗口。
  spawnParentStartedAt?: number;
  // 父 agent 执行超时时间，用于计算子 agent 可用剩余窗口。
  spawnParentTimeoutMs?: number;
  // 父 agent 当前剩余预算，作为子 agent 的预算上限。
  parentRemainingBudget?: number;
  // SpawnGuard tree parent id；不同于 agentId，后者用于工具隔离。
  spawnParentAgentId?: string;
  // goal loop 等受控循环内的后台子 agent 不主动唤醒 idle 父会话。
  suppressBackgroundSubagentIdleWake?: boolean;
  // 持久化角色 ID（agent 注册 id）。subagent 执行时由 subagentExecutor 灌入，
  // MemoryWrite/Read 的 scope='role' 路由按这个 id 定位 roles/<id>/ 目录。
  agentRole?: string;
  // Skill 系统支持：预授权工具列表（跳过权限确认）
  preApprovedTools?: Set<string>;
  // GAP-001: Skill allowed-tools 限权边界。设置后，边界外的工具调用强制用户审批
  //（不能被预授权/安全白名单/classifier 自动放行）。
  skillToolBoundary?: SkillToolBoundary;
  // Current message attachments for multi-agent workflows
  currentAttachments?: Array<{ type: string; category?: string; name?: string; path?: string; data?: string; mimeType?: string }>;
  // 当前工具调用 ID（用于 subagent 追踪）
  currentToolCallId?: string;
  // 模型回调（工具内二次调用模型，如 PPT 内容生成）
  modelCallback?: (prompt: string) => Promise<string>;
  // Hook 系统：传递给工具上下文（subagent/permission 事件触发）
  hookManager?: HookManager;
  // 当前 turn 的显式工具作用域
  toolScope?: WorkbenchToolScope;
  // 当前 turn 的结构化执行意图
  executionIntent?: ConversationExecutionIntent;
  // Approved Neo Tag work card runtime context.
  neoTag?: NeoTagRunContext;
  // Run-level cancellation signal propagated from the agent loop.
  abortSignal?: AbortSignal;
  // Run-level tool denylist. Dynamic discovery must inherit the same boundary.
  deniedToolNames?: readonly string[];
  // Run-level tool allowlist（CLI --tools 等）。非空 = 精确白名单：名单外工具
  // 在执行层同样硬拒（schema 面过滤之外的兜底闸，覆盖嵌套/直接 executor 调用）。
  allowedToolNames?: readonly string[];
  // 本轮 allowedToolNames 只是会话指挥台前台 brain 自己的工具面（ADR-059），不是 run 级硬边界：子代理不继承它，按角色声明拿工具（N-SUBAGENT-WEBSEARCH-INHERIT）。
  foregroundToolFace?: boolean;
  foregroundUserPrompt?: string;
  /** Original request for display-name policy, including user turns outside the foreground tool face. */
  spawnNamingUserPrompt?: string;
  foregroundAutoMcpServerIds?: readonly string[];
  requestToolNames?: readonly string[];
  // 通道访客轮标记：ToolSearch 据此不搜出白名单外的工具。
  channelGuest?: import('../../shared/contract/channel').ChannelGuestTurn;
  // strict skill 流程面（create-role/edit-role）的 canonical 工具名：白名单判定的
  // 合法补充（与 toolScope 同档，不放宽显式 deny）。边界内工具不被前台白名单拦（FB-327）。
  skillBoundaryAllowedTools?: readonly string[];
  skillDiscoveryService?: SkillDiscoveryService;
  // 内部标记：本次调用由 ctx.executeTool 发起（PTC 脚本里的一次 tools.X()）。
  // 子调用不再签发 executeTool，且在权限检查后复核当前授权。
  nestedToolCall?: boolean;
  /**
   * The request's plan for a declared program's parent call. Issued by the engine for
   * the outermost call only; a nested call never carries it.
   */
  programCall?: import('../protocol/tools').ProgramCall;
  /** Optional explicit remaining output budget override (UTF-8 bytes, capped at 32 KiB) for run_code. */
  remainingOutputBytes?: number;
  // Subagent 执行策略 — 存在即表示这是 subagent 调用。
  // ToolExecutor 在权限决策前先过这道闸：工具白名单 + 收缩策略。
  // 策略只能收紧（deny），不能放宽：'deny' 直接拒，'ask' 继续走常规管道
  // （validateCommand / classifyPermission / exec policy / 审计 / cache）。
  // 这保证 subagent 与主 agent 走同一条 ToolExecutor 管道，而非绕过权限的旁路。
  subagentPolicy?: SubagentToolPolicy;
  /**
   * ADR-067 D3：本轮最新输入的 origin 链（可多条，判定取最不可信者）。
   * 子代理 loop 在 drain 注入时挂载；主 agent 常规用户输入铸 user 起源。
   * 含 peer-agent 时写/执行类一律 forceConfirm；无人值守 fail-closed 拒绝。
   */
  turnOrigin?: AgentMessageOrigin[];
}

// ----------------------------------------------------------------------------
// Tool Executor
// ----------------------------------------------------------------------------

/**
 * Tool Executor - 工具执行器
 *
 * 负责工具的实际执行，包括：
 * - 权限检查（根据 requiresPermission 和 permissionLevel）
 * - 危险命令检测（rm -rf、git push --force 等）
 * - 结果缓存（通过 ToolCache）
 * - 执行上下文构建
 *
 * @example
 * ```typescript
 * const executor = new ToolExecutor({
 *   toolRegistry,
 *   requestPermission: async (req) => confirm(req.reason),
 *   workingDirectory: '/path/to/project',
 * });
 *
 * const result = await executor.execute('bash', { command: 'ls' }, {
 * });
 * ```
 *
 * @see ToolRegistry - 工具注册表
 * @see ToolCache - 工具结果缓存
 */
export class ToolExecutor {
  private requestPermission: (request: PermissionRequestData, childSignal?: AbortSignal) => Promise<RequestPermissionResult>;
  private workingDirectory: string;
  private readonly runContext?: RunContext;
  private readonly spawnParentRunId?: string;
  private readonly questionAgentId?: string;
  private readonly questionTask?: ToolContext['questionTask'];
  private readonly restrictWritesToWorkspace: boolean;
  private readonly dispatchTool?: ToolExecutionDelegate;
  private executionTopology: ExecutionTopology;
  private auditEnabled = true;
  private permissionModeOverride?: PermissionMode;
  private readonly permissionModeOverrideIsInheritedCeiling: boolean;
  private readonly forcePermissionHandler: boolean;
  private readonly ledgerOrigin: ToolLedgerOrigin;
  private readonly telemetryCollector?: TelemetryCollector;
  private readonly spawnMaxDepth?: number;

  private readonly appToolDefinition?: ToolDefinition;
  // R2-I5: track consecutive identical schema-invalid tool calls per run/session scope
  // so repeated malformed payloads (e.g. empty `{}` actions) are circuit-broken with DUPLICATE_INVALID_ARGS.
  private readonly invalidArgStreaks = new Map<string, Map<string, number>>();

  constructor(config: ToolExecutorConfig) {
    this.appToolDefinition = config.appToolDefinition;
    this.restrictWritesToWorkspace = config.restrictWritesToWorkspace === true;
    this.requestPermission = config.requestPermission;
    this.workingDirectory = nodePath.resolve(config.workingDirectory);
    this.permissionModeOverride = config.permissionModeOverride;
    this.permissionModeOverrideIsInheritedCeiling = config.permissionModeOverrideIsInheritedCeiling === true;
    this.forcePermissionHandler = config.forcePermissionHandler === true;
    this.runContext = config.runContext;
    this.spawnParentRunId = config.spawnParentRunId;
    this.questionAgentId = config.questionAgentId;
    this.questionTask = config.questionTask;
    this.dispatchTool = config.dispatchTool;
    this.executionTopology = config.executionTopology ?? 'main';
    this.ledgerOrigin = config.ledgerOrigin ?? 'desktop';
    this.telemetryCollector = config.telemetryCollector;
    this.spawnMaxDepth = config.spawnMaxDepth;
    if (this.runContext && this.workingDirectory !== this.runContext.cwd) {
      throw new Error(
        `Run-scoped ToolExecutor cwd mismatch for ${this.runContext.runId}: ${this.workingDirectory}`,
      );
    }
  }

  /** 事后标注拓扑（cron 等构造时不知拓扑的路径用）；须在首次执行/forRun 派生前调用。 */
  setExecutionTopology(topology: ExecutionTopology): void {
    this.executionTopology = topology;
  }

  /** 当前执行拓扑。requestPermission 用它判断无人值守场景下能否免审批放行只读 MCP 工具。 */
  getExecutionTopology(): ExecutionTopology {
    return this.executionTopology;
  }

  /** 旁路账本沿用工具执行入口已声明的来源，避免再从用户文本猜测试会话。 */
  getLedgerOrigin(): ToolLedgerOrigin {
    return this.ledgerOrigin;
  }

  /** Create an executor whose workspace/cwd cannot be changed after construction. */
  forRun(
    runContext: RunContext,
    dispatchTool?: ToolExecutionDelegate,
    requestPermission?: ToolExecutorConfig['requestPermission'],
    forcePermissionHandler = false,
  ): ToolExecutor {
    const executor = new ToolExecutor({
      requestPermission: requestPermission ?? this.requestPermission,
      forcePermissionHandler: forcePermissionHandler || this.forcePermissionHandler,
      workingDirectory: runContext.cwd,
      // run-scoped 派生必须继承收缩档，否则子 agent 的 effectiveMode 在此丢失、扩权洞重开
      permissionModeOverride: this.permissionModeOverride,
      permissionModeOverrideIsInheritedCeiling: this.permissionModeOverrideIsInheritedCeiling,
      executionTopology: this.executionTopology,
      runContext,
      dispatchTool: dispatchTool ?? this.dispatchTool,
      ledgerOrigin: this.ledgerOrigin,
      spawnMaxDepth: this.spawnMaxDepth,
      spawnParentRunId: this.spawnParentRunId,
      questionAgentId: this.questionAgentId,
      ...(this.questionTask ? { questionTask: this.questionTask } : {}),
      // 写边界同样必须继承：子代理走 forRun 派生，漏传就等于子调用绕过边界
      // （#1686 ai-review 第三轮）。与上面的收缩档同理——边界只在主 executor 上生效不算边界。
      restrictWritesToWorkspace: this.restrictWritesToWorkspace,
    });
    executor.setAuditEnabled(this.auditEnabled);
    return executor;
  }

  getRunContext(): RunContext | undefined {
    return this.runContext;
  }

  /**
   * Enable or disable audit logging
   */
  setAuditEnabled(enabled: boolean): void {
    this.auditEnabled = enabled;
  }

  /**
   * 设置工作目录
   *
   * @param path - 新的工作目录路径
   */
  setWorkingDirectory(path: string): void {
    if (this.runContext) {
      throw new Error(`Run-scoped ToolExecutor workspace is immutable: ${this.runContext.runId}`);
    }
    this.workingDirectory = nodePath.resolve(path);
  }

  /**
   * 执行指定工具
   *
   * 执行流程：
   * 1. 查找工具定义
   * 2. 构建执行上下文
   * 3. 检查权限（如需要）
   * 4. 检查缓存（如适用）
   * 5. 执行工具并返回结果
   *
   * @param toolName - 工具名称
   * @param params - 工具参数
   * @param options - 执行选项（规划服务、模型配置等）
   * @returns 工具执行结果
   */
  async execute(
    toolName: string,
    rawParams: Record<string, unknown>,
    options: ExecuteOptions
  ): Promise<ToolExecutionResult> {
    const invoke = async (): Promise<ToolExecutionResult> => {
      const result = await trackConnectorAccess(toolName, this.runContext?.sessionId ?? options.sessionId,
        this.executeInCorrelationContext(toolName, rawParams, options));
      recordNeoTagFileToolResult(options.neoTag, toolName, rawParams, this.executionCwd, result);
      recordBrowserShellNavigation(this.runContext?.browserShellDetour, toolName, rawParams, result);
      return { ...result, metadata: { ...result.metadata,
        executionStarted: result.fromCache ? false : result.metadata?.executionStarted === true } };
    };
    const active = getActiveRunTraceContext();
    if (!active) return invoke();
    const toolTraceContext = createChildRunTraceContext(active, {
      turnId: options.turnId?.trim() || active.turnId,
      toolCallId: options.currentToolCallId?.trim() || null,
    });
    return withRunTraceContext(
      toolTraceContext,
      invoke,
    );
  }

  private async executeInCorrelationContext(
    toolName: string,
    rawParams: Record<string, unknown>,
    options: ExecuteOptions,
  ): Promise<ToolExecutionResult> {
    if (this.runContext && options.runId && options.runId !== this.runContext.runId) {
      return {
        success: false,
        error: `Run context mismatch: expected ${this.runContext.runId}, received ${options.runId}`,
        metadata: { code: 'RUN_CONTEXT_MISMATCH' },
      };
    }
    if (this.runContext && options.sessionId && options.sessionId !== this.runContext.sessionId) {
      return {
        success: false,
        error: `Run session mismatch: expected ${this.runContext.sessionId}, received ${options.sessionId}`,
        metadata: { code: 'RUN_CONTEXT_MISMATCH' },
      };
    }
    const effectiveRunId = this.runContext?.runId ?? options.runId;
    const effectiveSessionId = this.runContext?.sessionId ?? options.sessionId;
    // 审批卡「用户原话」锚点：发起这次工具调用的那一轮的用户消息 id。host 从执行选项
    // 锚定并盖到每条上抛的审批请求上；后台 lane 由 spawn 时捕获的 approvalQuoteMessageId
    // 提供，缺省回落本 lane 的 sourceMessageId。工具参数里的同名值一律不信。
    const approvalQuoteMessageId = options.approvalQuoteMessageId ?? options.sourceMessageId;
    const parentNativeRunId = options.swarmRunScope?.parentNativeRunId;
    if (parentNativeRunId && parentNativeRunId !== effectiveRunId) {
      return {
        success: false,
        error: `Agent Team parent run mismatch: expected ${parentNativeRunId}, received ${effectiveRunId ?? 'none'}`,
        metadata: { code: 'RUN_CONTEXT_MISMATCH' },
      };
    }
    const owner = options.nestedOwner;
    const requestPermission = owner && options.abortSignal
      ? nestedApproval(this.requestPermission, owner.parentId, options.abortSignal, owner.stop)
      : this.requestPermission;
    const requestedToolName = toolName;
    const normalizedRequestedToolName = normalizeToolName(requestedToolName);
    // A declared program runs only inside an isolated test run, only as the outermost
    // call and only on a plan the host issued for this live call. Nothing below asks
    // the user before this holds; a nested call never carries a plan.
    const declaredProgram = normalizedRequestedToolName.trim().toLowerCase() === SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
    if (declaredProgram) {
      const held = options.programCall;
      const standing = !held || held.spent() || !isolatedProgramTest() || options.nestedToolCall ? undefined
        : held.parentCallId === options.currentToolCallId ? held.state() : undefined;
      if (standing !== 'valid') {
        const closed = standing === 'drift' || standing === 'revoked' ? `PROGRAM_${standing.toUpperCase()}` : 'TOOL_DISABLED_FOR_RUN';
        const programOutcome = buildProgramOutcome({
          ok: false,
          errorCode: closed,
          terminal: closed,
          settled: true,
          cancelled: false,
        });
        return { success: false, error: closed, metadata: { code: closed, programOutcome } };
      }
      // The purpose is one short sentence for the person who decides. No schema
      // validator enforces its length, so an overlong one is refused here, before
      // anyone is asked.
      if (typeof rawParams.purpose === 'string' && rawParams.purpose.length > INTERACTIVE_SCRIPT.purposeChars) {
        const programOutcome = buildProgramOutcome({
          ok: false,
          errorCode: 'INVALID_ARGS',
          terminal: 'INVALID_ARGS',
          settled: true,
          cancelled: false,
        });
        return { success: false, error: 'INVALID_ARGS', metadata: { code: 'INVALID_ARGS', programOutcome } };
      }
    }
    const boundParams = this.bindRunScopedParams(
      normalizedRequestedToolName,
      // 先裁路径键再做 workspace 边界检查：判定、授权、执行看到同一个值（command 不裁，!run 逐字节）
      trimIdentifierArgs(rawParams, { includeCommand: false }),
    );
    if ('error' in boundParams) {
      return {
        success: false,
        error: boundParams.error,
        metadata: { code: 'RUN_WORKSPACE_BOUNDARY' },
      };
    }
    let params = stripBrowserGrantFields(boundParams.params);
    logger.debug('Executing tool', {
      toolName: requestedToolName,
      normalizedToolName: normalizedRequestedToolName,
      params: JSON.stringify(omitMailBodyFromDiagnostics(normalizedRequestedToolName, params)).substring(0, 200),
    });

    const resolver = getToolResolver();
    let toolDef = this.appToolDefinition?.name === requestedToolName
      ? this.appToolDefinition
      : resolver.getDefinition(requestedToolName)
      ?? (normalizedRequestedToolName !== requestedToolName
        ? resolver.getDefinition(normalizedRequestedToolName)
        : undefined);

    if (!toolDef) {
      toolDef = await lookupMcpToolAfterReapedReconnect(
        requestedToolName,
        (name) => resolver.getDefinition(name),
      ) ?? (
        normalizedRequestedToolName !== requestedToolName
          ? await lookupMcpToolAfterReapedReconnect(
            normalizedRequestedToolName,
            (name) => resolver.getDefinition(name),
          )
          : undefined
      );
    }

    if (!toolDef) {
      logger.debug('Tool not found', { toolName: requestedToolName });
      return {
        success: false,
        error: `Unknown tool: ${requestedToolName}`,
      };
    }

    // Check before approval, caches, locks and dispatch; in-flight calls keep running.
    if (toolDef.requiresPermission && isEmergencyStopActive()) {
      return { success: false, error: emergencyStopMessage(getLocale()),
        metadata: { code: 'ESTOP' } };
    }

    const executionToolName = toolDef.name;
    const namingRequest = options.spawnNamingUserPrompt ?? options.foregroundUserPrompt;
    params = resolveSpawnDisplayArgs(executionToolName, params, namingRequest);
    // Bind the path the handler will actually open, including inline line ranges.
    // Keep ordinary direct calls on their existing path and permission policy.
    const guardedRead = executionToolName === 'Read' && (options.hookChangedInput || options.nestedToolCall);
    let readTarget: string | undefined;
    if (guardedRead && typeof params.file_path === 'string') {
      const parsed = parseEmbeddedParams(params.file_path, NaN, NaN);
      if (parsed.inputPath !== params.file_path) {
        if (parseEmbeddedParams(parsed.inputPath, NaN, NaN).inputPath !== parsed.inputPath) {
          return { success: false, error: 'AMBIGUOUS_READ_PATH' };
        }
        params = { ...params, file_path: parsed.inputPath,
          ...(!Number.isNaN(parsed.offset) && { offset: parsed.offset }),
          ...(!Number.isNaN(parsed.limit) && { limit: parsed.limit }) };
      }
      readTarget = resolveCanonicalRunPath(resolveInputPath(parsed.inputPath, this.executionCwd));
      if (this.runContext?.workspaceScope && !resolveWorkspacePath(this.runContext.workspaceScope, readTarget, 'read')) {
        return { success: false, error: 'RUN_WORKSPACE_BOUNDARY' };
      }
    }
    const pageRead = options.foregroundToolFace && executionToolName === 'web_fetch';
    if (pageRead && !matchesForegroundPage(options.foregroundUserPrompt, params.url)) {
      return { success: false, error: 'FOREGROUND_PAGE_MISMATCH' };
    }
    // 这类调用自己会在对话里出带报价的确认（视频、配图演示稿）：不再先弹一张权限卡。急停已在上面查过。
    if (toolDef.requiresPermission && callOpensUserQuestionCard({ name: executionToolName, arguments: params })) {
      toolDef = { ...toolDef, requiresPermission: false };
    }
    const reminderTime = normalizeReminderCreateTime(executionToolName, params);
    if (!reminderTime.ok) {
      return { success: false, error: reminderTime.error, metadata: { code: reminderTime.code } };
    }
    params = reminderTime.args;
    // The approval card is built from these params, before the tool handler runs.
    // Only reminders_create: calendar_create_event also has title+notes, and a
    // note that repeats the title is still the user's event body.
    if (executionToolName === 'reminders_create') {
      const unrequestedNotes = omitUnrequestedReminderNotes(params);
      if (unrequestedNotes.dropped) {
        logger.debug('reminders_create dropped notes', { reason: unrequestedNotes.reason });
        params = unrequestedNotes.args;
      }
    }
    const calendarTime = normalizeCalendarEventTime(executionToolName, params);
    if (!calendarTime.ok) {
      return { success: false, error: calendarTime.error, metadata: { code: calendarTime.code } };
    }
    params = calendarTime.args;
    const pluginOrigin = getPluginOriginForTool(executionToolName);
    const pluginId = getPluginIdForTool(executionToolName);
    const policyToolName = normalizeToolName(executionToolName);
    // 出站掩码（N-OUTBOUND-SENSITIVE-GUARD）：mail_send 正文进权限管道前先掩，
    // 审批卡/短路匹配/真实发送三方一致（见 outboundGuard.ts 头注）。
    const outboundMask = maskMailSendOutboundParams(
      executionToolName,
      params,
      effectiveSessionId ? { sessionId: effectiveSessionId } : undefined,
    );
    if (outboundMask.redacted) params = outboundMask.params;
    // N-TRIGGER-OBSERVE-MODE：观察档事件运行的对外副作用调用在审批/缓存/派发前拦下记 would_act（只加 deny）。
    const observeModeResult = interceptObserveModeToolCall(effectiveSessionId, executionToolName, params);
    if (observeModeResult) return observeModeResult;
    const escalations: PermissionEscalations = {
      writeWithoutWorkspaceAuthority: Boolean(this.runContext && !this.runContext.workspaceScope && toolDef.permissionLevel === 'write'),
      subagentForcesConfirmation: false, guardFabricForcesApproval: false, guardFabricAskRuleOnly: false,
      unresolvedWriteTargetForcesAsk: false, policyForcesConfirmation: false, actionForcesConfirmation: false, readOnlyForcesConfirmation: false,
      peerOriginForcesConfirmation: false, launderRetryForcesAsk: false, consequenceForcesClassification: false,
      bashArgumentForcesClassification: false, readArgumentForcesClassification: false, readOnlyLookupAsk: false, connectorTokenWriteForcesClassification: false,
      argumentForcesClassification: false, cuaAppGrantForcesClassification: false, nlForcesAsk: false, scheduleWriteGrantRequired: false,
      boundaryAskForcesConfirmation: false, shouldForceConfirm: false,
    };

    if (this.runContext?.workspaceScope && toolDef.permissionLevel === 'write' && !isBashToolName(policyToolName)) {
      const resolvedTargets = resolveToolWriteTargets({
        definition: toolDef, params, workingDirectory: this.executionCwd,
      }).targets;
      // 🔴 逐个查，不是只查 targets[0]：targets 是**排序去重**后的数组，取第 0 个等于
      // 「按字母序挑一个」——同一次调用带两个路径参数时（一个在工作区内、一个在工作区外），
      // 排在前面的那个能把真正的越界目标遮住（#1686 ai-review）。
      const scope = this.runContext.workspaceScope;
      // 只读源判定**维持存量语义**（只看 targets[0]）：targets 里混着只读的*输入*路径，
      // 逐个查会把「从只读源读、写到可写源」的正常操作判成写只读源
      // （pdf_compress 那类，#1686 第四轮实测生产回归）。
      const target = resolvedTargets[0] ?? this.executionCwd;
      const readableMatch = resolveWorkspacePath(scope, target, 'read');
      // 「落在工作区外」这一条才逐个查——它是严格档专有的判定，
      // 且只有逐个查才挡得住「靠前的合法路径遮住靠后的越界目标」。
      const outsideTarget = this.restrictWritesToWorkspace
        ? (resolvedTargets.length > 0 ? resolvedTargets : [this.executionCwd])
          .find((candidate) => !resolveWorkspacePath(scope, candidate, 'read'))
        : undefined;
      if (outsideTarget !== undefined || (readableMatch && readableMatch.root.access !== 'read_write')) {
        return {
          success: false,
          error: outsideTarget !== undefined
            ? `Write target is outside the writable workspace of this run: ${outsideTarget}`
            : `Project Source is read-only: ${readableMatch?.root.path}`,
          metadata: {
            code: outsideTarget !== undefined ? 'PROJECT_SOURCE_OUTSIDE_WORKSPACE' : 'PROJECT_SOURCE_READ_ONLY',
            projectId: this.runContext.workspaceScope.projectId,
            ...(outsideTarget === undefined && readableMatch ? {
              sourceId: readableMatch.root.sourceId,
              sourceRole: readableMatch.root.role,
              sourceAccess: readableMatch.root.access,
              relativePathWithinSource: readableMatch.relativePath,
            } : {}),
            workspaceScopeVersion: this.runContext.workspaceScope.version,
          },
        };
      }
    }

    // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE2 缺口②：Bash 路的写目标边界（只在开关开着时）。
    // 存量闸（上面）把 bash 排除在外——#1686 证据档声明「Bash 一类：本单不做」，bash 的
    // permissionLevel 是 'execute' 也不进 'write' 闸。本单在 restrictWritesToWorkspace
    // 开着时接上 shellWriteTargets 派生链（writeTargets.ts 的 shell descriptor：
    // `>`/`>>`/`&>` 重定向 + cp/mv/tee 的目标位，fd 复制不算）；解析不出的写法
    // （变量/通配目标、其它写盘命令）不在拦截面内，清单见证据档「仍不解析的 shell 形态」。
    // 🔴 只在开关开着时执行：关着时这段一行不跑，Bash 路与改前一字不差。
    if (
      this.restrictWritesToWorkspace
      && this.runContext?.workspaceScope
      && isBashToolName(policyToolName)
    ) {
      // 相对写目标锚 bash 的真实执行基准（working_directory），不是会话 cwd——
      // bindRunScopedParams 已把它约束进 scope 并规范化成绝对路径。
      const bashWorkingDirectory = resolveBashWorkingDirectory(this.executionCwd, params.working_directory);
      const bashTargets = resolveToolWriteTargets({
        definition: toolDef, params, workingDirectory: bashWorkingDirectory,
      });
      const scope = this.runContext.workspaceScope;
      // /dev/null 豁免：`2>/dev/null` 是压倒性的惯用法（真跑 79 题实测 26/101 次 bash
      // 调用带它），写入位是空汇、无数据落盘，不豁免会把正常探索流打成假阴性。
      // 只豁免这一个字符设备，/dev/ 其它不豁免。
      const outsideTarget = bashTargets.targets
        .find((candidate) => candidate !== '/dev/null'
          && !resolveWorkspacePath(scope, candidate, 'read'));
      if (outsideTarget !== undefined) {
        return {
          success: false,
          error: `Bash write target is outside the writable workspace of this run: ${outsideTarget}`,
          metadata: {
            code: 'PROJECT_SOURCE_OUTSIDE_WORKSPACE',
            projectId: scope.projectId,
            workspaceScopeVersion: scope.version,
          },
        };
      }
      // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE2 缺口③：uncertain 写目标口径 = 放行 + 留痕。
      // 真跑 79 题 268 调用实测 uncertain 命中 4 次（1.49%），12 条 entry 全部是
      // 多行 python heredoc 体的解析伪影（正则碎片进 uncertain-redirection），其中含
      // 成功完成修复的调用——拒会把真实修复流打成假阴性（excel-bench-59196 实测）。
      // `$VAR` 目标型解析逃逸真跑 0 命中，兜底仍有审批面与沙箱工作目录约束。
      // 留痕=结构化 warn（独立档，事后可从运行日志数出来），失败不留痕等于黑箱。
      if (bashTargets.uncertain.length > 0) {
        logger.warn('Write boundary: Bash call with uncertain write targets allowed (缺口③口径：放行+留痕)', {
          runId: this.runContext.runId,
          uncertain: bashTargets.uncertain,
          command: typeof params.command === 'string'
            ? params.command.slice(0, 200)
            : String(params.command).slice(0, 200),
        });
      }
    }

    annotateToolExecution({
      toolCallId: options.currentToolCallId,
      toolName: executionToolName,
      permissionClass: toolDef.permissionLevel,
      runId: effectiveRunId,
      bridged: Boolean(this.dispatchTool),
    });

    logger.debug('Tool found', { toolName: executionToolName, requestedToolName });

    // Run 级工具面兜底闸（CLI --tools/--disallowed-tools 及等价宿主收窄）。
    // AgentLoop 已在 schema 面过滤 + messageProcessor 拦截模型直调；这里兜底
    // 嵌套调用（PTC executeTool）与直接 executor 调用，保证被裁剪工具永不静默执行。
    // 与 recordDecision 配对（policy-deny），权限账本不断流。
    const runPolicy = { deniedToolNames: options.deniedToolNames, allowedToolNames: options.allowedToolNames, channelGuest: options.channelGuest, toolScope: options.toolScope, skillBoundaryAllowedTools: options.skillBoundaryAllowedTools };
    if (isToolDeniedByRunPolicy(runPolicy, executionToolName) || isForegroundExcelNonReadParams(options.foregroundToolFace, executionToolName, params)) {
      logger.warn('Tool blocked by run tool policy', { toolName: executionToolName });
      recordDecision(executionToolName, params, 'policy-deny', 'run tool policy (--tools/--disallowed-tools)', Date.now(), undefined, effectiveSessionId, this.ledgerOrigin);
      const canHandOff = options.foregroundToolFace === true && !getPermissionModeManager().isUnattendedSession(effectiveSessionId) && !isToolDeniedByRunPolicy(runPolicy, 'delegate_task');
      return { success: false, error: formatRunPolicyDenial(executionToolName, canHandOff), metadata: { code: 'TOOL_DISABLED_FOR_RUN', bounced: true } };
    }

    // Subagent 收缩闸：subagent 调用必须先过工具白名单 + 收缩策略。
    // 策略只能收紧不能放宽——'deny' 直接拒，'ask' 继续走下面的常规管道。
    if (options.subagentPolicy) {
      if (!options.subagentPolicy.allowedTools.has(executionToolName)) {
        logger.warn('Tool not in subagent allowlist', { toolName: executionToolName });
        return { success: false, error: `Tool not allowed for subagent: ${executionToolName}` };
      }
      const { denial: subagentDenial, forceConfirm } = evaluateSubagentPolicyDenial(options.subagentPolicy, executionToolName, params);
      escalations.subagentForcesConfirmation = forceConfirm;
      if (subagentDenial) {
        logger.warn(subagentDenial.error, { toolName: executionToolName, policy: subagentDenial.policyName, reason: subagentDenial.reason });
        const start = Date.now();
        const trace = subagentDenialTrace(executionToolName, subagentDenial, start);
        recordDecision(executionToolName, params, 'policy-deny', subagentDenial.reason, start, trace, effectiveSessionId, this.ledgerOrigin);
        return {
          success: false, error: subagentDenial.error,
          metadata: { hostReason: createHostReason(HostReasonCode.SubagentStepDenied, subagentDenial.error) },
        };
      }
    }

    // Executor-level schema guardrail: direct ToolExecutor callers may bypass the
    // agent runtime's lighter validator, so keep this fail-closed before permission/dispatch.
    // 分档（2026-08-07）：type/enum/format/required 照旧硬拒；未声明字段改成剥离放行
    // + 上报——真库实测那类"多余字段"里 84% 是我们自己没剥干净的 `_meta`（#985），
    // 硬拒等于把内部 bug 的代价转嫁成用户看见的工具报错。
    const invalidArgsScopeKey = effectiveRunId || effectiveSessionId
      ? `${effectiveSessionId ?? ''}::${effectiveRunId ?? ''}`
      : '__executor__';
    const schemaIssues = validateToolInputSchema(toolDef.inputSchema, params);
    const blockingIssues = schemaIssues.filter((issue) => issue.category !== 'additional_property'
      && !(executionToolName === 'mail_send' && issue.category === 'missing_required' && issue.field_path === 'to'));
    if (blockingIssues.length > 0) {
      logger.warn('Tool call failed schema validation', { toolName: executionToolName, requestedToolName, issues: blockingIssues });
      const baseError = formatToolSchemaValidationError(executionToolName, blockingIssues);
      let scopeBucket = this.invalidArgStreaks.get(invalidArgsScopeKey);
      if (!scopeBucket) {
        if (this.invalidArgStreaks.size >= MAX_INVALID_ARG_SCOPES) {
          const oldestScope = this.invalidArgStreaks.keys().next().value;
          if (oldestScope !== undefined) this.invalidArgStreaks.delete(oldestScope);
        }
        scopeBucket = new Map<string, number>();
        this.invalidArgStreaks.set(invalidArgsScopeKey, scopeBucket);
      }
      const fingerprint = `${executionToolName}::${invalidArgsFingerprint(executionToolName, params)}`;
      const attempt = (scopeBucket.get(fingerprint) ?? 0) + 1;
      if (!scopeBucket.has(fingerprint) && scopeBucket.size >= MAX_INVALID_ARG_FINGERPRINTS_PER_SCOPE) {
        const oldestKey = scopeBucket.keys().next().value;
        if (oldestKey !== undefined) scopeBucket.delete(oldestKey);
      }
      scopeBucket.set(fingerprint, attempt);
      if (attempt >= 2) {
        const missingRequiredFields = blockingIssues
          .filter((issue) => issue.category === 'missing_required')
          .map((issue) => issue.field_path);
        const missingHint = missingRequiredFields.length > 0
          ? ` Missing required field(s): ${missingRequiredFields.join(', ')}.`
          : '';
        const guidance = executionToolName === 'validate_html_in_app'
          ? ' Provide a complete action object before retrying, e.g. {"action":{"type":"click-selector","selector":"#start"}} or {"action":{"type":"wait","ms":200}}.'
          : ' Fix the missing or invalid fields before retrying; do not repeat identical invalid arguments.';
        return {
          success: false,
          error: `Duplicate invalid ${executionToolName} arguments skipped (attempt ${attempt}): ${baseError}.${missingHint}${guidance}`,
          metadata: {
            code: 'DUPLICATE_INVALID_ARGS',
            duplicateAttempt: attempt,
            ...(missingRequiredFields.length > 0 ? { missingRequiredFields } : {}),
          },
        };
      }
      return {
        success: false,
        error: baseError,
        metadata: { code: 'ARG_VALIDATION_FAILED' },
      };
    }
    // Reset consecutive invalid-arg streak for this tool once a valid call passes schema validation.
    const activeInvalidBucket = this.invalidArgStreaks.get(invalidArgsScopeKey);
    if (activeInvalidBucket) {
      const toolPrefix = `${executionToolName}::`;
      for (const key of activeInvalidBucket.keys()) {
        if (key.startsWith(toolPrefix)) activeInvalidBucket.delete(key);
      }
      if (activeInvalidBucket.size === 0) this.invalidArgStreaks.delete(invalidArgsScopeKey);
    }
    if (executionToolName === 'terminal_write') {
      if (params.input === '') {
        return { success: false, error: 'input is required', metadata: { code: 'INVALID_ARGS' } };
      }
      const { checkTerminalWriteTarget } = await import('./modules/terminal/terminal');
      const terminalTarget = checkTerminalWriteTarget(params, effectiveSessionId);
      if (!terminalTarget.ok) {
        return { success: false, error: terminalTarget.error, metadata: { code: terminalTarget.code } };
      }
    }
    // 未声明字段不硬拒：剥离后放行 + 上报（生产档），开发档额外 fail-loud。
    if (schemaIssues.length > 0) {
      const stripped = stripUndeclaredToolParams(toolDef.inputSchema, params);
      logger.warn('Tool call carried undeclared params', {
        toolName: executionToolName,
        requestedToolName,
        removedPaths: stripped.removedPaths,
      });
      reportUndeclaredToolParams({
        toolName: executionToolName,
        removedPaths: stripped.removedPaths,
        toolCallId: options.currentToolCallId,
      });
      params = stripped.params as Record<string, unknown>;
    }

    if (executionToolName === 'validate_html_in_app' && typeof params.htmlPath === 'string' && params.htmlPath.trim()) {
      const htmlWorkspaceRoot = this.writeWorkspaceRoot ?? this.runtimeWorkspace;
      const htmlResolution = resolveHtmlValidationPath(params.htmlPath, this.executionCwd, htmlWorkspaceRoot);
      if (
        htmlResolution.reason === 'outside_workspace'
        || htmlResolution.reason === 'symlink_escape'
        || htmlResolution.reason === 'sensitive_path'
      ) {
        return {
          success: false,
          error: `validate_html_in_app cannot read HTML outside the current workspace: ${params.htmlPath}`,
          metadata: { code: 'RUN_WORKSPACE_BOUNDARY' },
        };
      }
      const boundHtmlPath = htmlResolution.canonicalPath ?? htmlResolution.candidatePath;
      if (boundHtmlPath) params = { ...params, htmlPath: boundHtmlPath };
    }

    // Bash 的 working_directory 是命令真实执行基准；所有相对路径安全判断必须复用它。
    // runContext 下 bindRunScopedParams 已把它约束并规范化到 workspace 内；基座 executor
    // 仍允许显式 cwd，因此不能继续拿会话 cwd 代替实际 cwd 做 rm/凭据路径分类。
    const bashWorkingDirectory = isBashToolName(normalizedRequestedToolName)
      ? resolveBashWorkingDirectory(this.executionCwd, params.working_directory)
      : this.executionCwd;

    const browserShellDetour = checkBrowserShellDetour(this.runContext?.browserShellDetour, policyToolName, params.command, bashWorkingDirectory);
    if (browserShellDetour) return browserShellDetour;
    const keptWindowDetour = await checkKeptWindowShellFetch(policyToolName, params.command, async () => {
      if (!effectiveSessionId) return undefined;
      // Dynamic: loading the registry initializes the browser pool.
      const { getKeptBrowserRegistry } = await import('../services/surfaceExecution/keptBrowserRegistry');
      return getKeptBrowserRegistry().getParkedAlive(effectiveSessionId)?.url;
    }, this.runContext?.browserShellDetour?.userShellFetchOrigins);
    if (keptWindowDetour) return keptWindowDetour;
    const connectorScript = await checkConnectorScriptBypass(policyToolName, params, bashWorkingDirectory, effectiveSessionId);
    if (connectorScript) return connectorScript;

    // 槽隔离：默认拒读其它 CODE_AGENT_HOME / 数据目录槽。folder-trust 不管这件事。
    // 放在审批之前，避免先弹确认再硬拒；覆盖 Read/Glob/Grep/LS 这类结构化参数工具。
    // Bash 只拦可确定的跨槽记忆写入，跨槽读和动态目标仍需沙箱。
    const slotAccess: SlotDataDirAccess = isBashToolName(policyToolName)
      ? evaluateBashMemoryWrites({ definition: toolDef, params, workingDirectory: this.executionCwd })
      : evaluateToolSlotDataDirAccess(executionToolName, params, this.executionCwd, {
        writing: toolDef.permissionLevel === 'write',
      });
    if (!slotAccess.allowed) {
      logger.warn('Blocked by slot data dir isolation', {
        toolName: executionToolName,
        slotName: slotAccess.slotName,
        slotRoot: slotAccess.slotRoot,
      });
      recordDecision(
        executionToolName,
        params,
        'policy-deny',
        slotAccess.reason,
        Date.now(),
        undefined,
        effectiveSessionId,
        this.ledgerOrigin,
      );
      return {
        success: false,
        error: slotAccess.reason,
        ...(slotAccess.userMessage !== undefined ? { userMessage: slotAccess.userMessage } : {}),
        metadata: {
          code: FOREIGN_SLOT_DATA_DIR_CODE,
          failureCode: AgentFailureCode.PermissionDenied,
          slotName: slotAccess.slotName,
          slotRoot: slotAccess.slotRoot,
          hostReason: createHostReason(HostReasonCode.ForeignDataDir, slotAccess.reason),
        },
      };
    }

    const memoryDenial = guardTaskMemoryWrite(effectiveSessionId, { definition: toolDef, params, workingDirectory: this.executionCwd });
    if (memoryDenial) return memoryDenial;
    // Hard command denials precede every approval request, including uncertain memory writes.
    const permStartTime = Date.now();
    // Security: Pre-execution validation for bash commands
    let commandValidation: ValidationResult | undefined;
    let commandAnalysisFailedReason: string | undefined;
    let deferredRepeatedAnalysisDenial: (() => ToolExecutionResult) | undefined;
    if (isBashToolName(policyToolName) && params.command) {
      commandValidation = validateCommand(params.command as string, undefined, {
        workingDirectory: bashWorkingDirectory,
        workspaceRoot: this.writeWorkspaceRoot,
      });

      // Block critical risk commands
      if (!commandValidation.allowed) {
        logger.warn('Command blocked by security', {
          command: maskSensitiveData((params.command as string).substring(0, 100)),
          reason: commandValidation.reason,
          flags: commandValidation.securityFlags,
        });

        // Log security incident
        if (this.auditEnabled) {
          const auditLogger = getAuditLogger();
          auditLogger.logSecurityIncident({
            sessionId: effectiveSessionId || 'unknown',
            toolName: executionToolName,
            incident: `Blocked command: ${commandValidation.reason}`,
            details: {
              command: maskSensitiveData((params.command as string).substring(0, 200)),
              securityFlags: commandValidation.securityFlags,
            },
            riskLevel: commandValidation.riskLevel,
          });
        }

        // Fire-and-forget: emit PermissionDenied hook
        options.hookManager?.triggerPermissionDenied(
          executionToolName, commandValidation.reason || 'security policy', 'policy',
          effectiveSessionId || 'unknown',
        ).catch(() => {});
        recordDecision(executionToolName, params, 'monitor-blocked', commandValidation.reason || 'security', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);

        return {
          success: false,
          error: `Security: Command blocked - ${commandValidation.reason}`,
        };
      }

      if (commandValidation.parsingFailed) {
        commandAnalysisFailedReason = commandValidation.parsingFailureReason ?? 'command tokenization failed';
        const fingerprint = createHash('sha256')
          .update(commandValidation.canonicalCommand)
          .digest('hex');
        const repeated = effectiveSessionId
          ? getPermissionModeManager().rememberCommandAnalysisFailure(effectiveSessionId, fingerprint)
          : false;
        // 重复的不可拆词命令照旧硬拒；但若它能编译成只读计划，先交给进程内探测，探测没成功再补这次拒绝。
        const probeMayRescue = repeated && compileReadOnlyProbePlan(params.command as string, { homeDir: nodeOs.homedir(), platform: process.platform }) !== null;
        const denyRepeatedAnalysis = (): ToolExecutionResult => {
          const hostReason = commandAnalysisRepeatDenialError(executionToolName);
          const error = hostReason.modelText;
          logger.warn('Repeated unanalyzable command denied before permission request', {
            tool: executionToolName,
            sessionId: effectiveSessionId,
            fingerprint,
          });
          options.hookManager?.triggerPermissionDenied(
            executionToolName, error, 'runtime', effectiveSessionId || 'unknown',
          ).catch(() => {});
          recordDecision(
            executionToolName,
            params,
            'policy-deny',
            'command_analysis_sticky',
            permStartTime,
            undefined,
            effectiveSessionId,
            this.ledgerOrigin,
          );
          return {
            success: false,
            error,
            metadata: {
              code: 'COMMAND_ANALYSIS_STICKY_DENY',
              failureCode: AgentFailureCode.PermissionDenied,
              hostReason,
            },
          };
        };
        if (repeated && !probeMayRescue) return denyRepeatedAnalysis();
        if (probeMayRescue) deferredRepeatedAnalysisDenial = denyRepeatedAnalysis;
      }

      // Warn about high-risk commands but allow them
      if (commandValidation.riskLevel === 'high') {
        logger.warn('High-risk command detected', {
          command: maskSensitiveData((params.command as string).substring(0, 100)),
          flags: commandValidation.securityFlags,
        });
      }
    }

    // 记忆目录是 directive authority 边界。按 schema 声明的写 effect 判定，
    // 必须先于 Skill 预授权、安全命令和 classifier，任何自动放行都不能越过。
    const directiveMemoryAssessment = assessDirectiveMemoryWrite({
      definition: toolDef,
      params,
      workingDirectory: bashWorkingDirectory,
      agentRole: options.agentRole,
      // 门跑在 dispatch 前，bash 子进程的 sanitized env 尚未组装；传它的基准
      // process.env 供 uncertain 写目标里的 $VAR 展开核验（PR #1790）。
      env: process.env,
    });
    let directiveMemoryWriteGrant: import('../../shared/contract').DirectiveMemoryWriteGrant | undefined;
    // 机器合成的 headless 放行不是用户确认：不得借它跳过 W3 项目外审批。
    let directiveGrantIsUserConfirmed = false;
    if (directiveMemoryAssessment.requiresConfirmation) {
      if (!hasInteractiveUi()) {
        // headless/非交互：确认窗不存在，绝不挂 DIRECTIVE_CONFIRM（120s）。
        // 策略与 CLI 权限门同源——问一次 run 级 requestPermission（带上限：
        // skip/devModeAutoApprove/scripted 同步可答；web 停车审批、无 UI 超时
        // 定时器这类在等人类通道的，按 fail-fast 处理，不陪等）。
        const headlessAsk = await probeHeadlessPermission(requestPermission, {
          type: 'file_write',
          tool: executionToolName,
          sourceMessageId: approvalQuoteMessageId,
          details: { path: getMemoryDir(), preview: directiveMemoryAssessment.preview },
          reason: `全局记忆写入需要用户确认（${executionToolName}）`,
        });
        if (!headlessAsk?.approved) {
          recordDecision(
            executionToolName, params, 'ask-denied',
            headlessAsk?.denialSource ?? 'no-approval-ui',
            Date.now(), undefined, effectiveSessionId, this.ledgerOrigin,
          );
          return {
            success: false,
            // 文案唯一来源在 memory/directiveMemoryMessages.ts（headless 分流）
            error: DIRECTIVE_MEMORY_HEADLESS_NO_UI_ERROR,
            metadata: {
              code: 'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
              targets: directiveMemoryAssessment.targets,
            },
          };
        }
        // skip 模式放行：合成确认授权并写 permission ledger（全局记忆写入必须留痕，
        // 设计意图是「用户知情」——skip flag 本身就是用户的显式知情授权）。
        recordDecision(
          executionToolName, params, 'auto-approve',
          'directive-memory-headless-skip-permissions',
          Date.now(), undefined, effectiveSessionId, this.ledgerOrigin,
        );
        directiveMemoryWriteGrant = createDirectiveMemoryWriteGrant(
          directiveMemoryAssessment,
          {
            requestId: `headless-skip-${randomUUID()}`,
            confirmed: true,
            respondedAt: Date.now(),
            timedOut: false,
          },
        );
      } else {
        const confirmation = await requestDirectiveMemoryConfirmation({
          content: directiveMemoryAssessment.preview,
          view: directiveMemoryAssessment.buildConfirmView(),
        });
        if (!confirmation.confirmed) {
          const error = directiveMemoryConfirmationFailureError(confirmation);
          // Only a user's response to the save card can mark the optional step declined.
          const declined = executionToolName === memoryWriteSchema.name && confirmation.confirmed === false
            && confirmation.timedOut === false && !confirmation.headlessNoUi;
          if (declined) {
            recordDecision(executionToolName, params, 'ask-denied', 'user', permStartTime,
              undefined, effectiveSessionId, this.ledgerOrigin);
          }
          return {
            success: false,
            error,
            metadata: {
              code: 'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
              // Cron needs the explicit choice, but this is not a general tool permission denial.
              ...(declined ? { directiveMemorySaveDeclined: true } : {}),
              targets: directiveMemoryAssessment.targets,
            },
          };
        }
        directiveMemoryWriteGrant = createDirectiveMemoryWriteGrant(
          directiveMemoryAssessment,
          confirmation,
        );
        directiveGrantIsUserConfirmed = true;
      }
    }
    const directiveMemoryAuthorization: DirectiveMemoryClassifierAuthorization | undefined = directiveMemoryWriteGrant
      ? { grant: directiveMemoryWriteGrant, assessment: directiveMemoryAssessment }
      : undefined;
    const classifierDirectiveAuthorization = directiveGrantIsUserConfirmed ? directiveMemoryAuthorization : undefined;

    const writeTargets = toolDef.permissionLevel !== 'read'
      ? resolveToolWriteTargets({
        definition: toolDef,
        params,
        workingDirectory: this.executionCwd,
        agentRole: options.agentRole,
      })
      : { targets: [], uncertain: [], mutations: {} };
    const mutationActorId = effectiveSessionId
      ? getFileMutationActorId({ sessionId: effectiveSessionId, agentId: options.agentId })
      : undefined;
    const acquiredMutationTargets: string[] = [];
    const mutationLockManager = getResourceLockManager();
    const usesDedicatedMemorySerialization = toolDef.pathAuthority?.some(
      (descriptor) => descriptor.kind === 'global-memory',
    ) ?? false;

    const initialMode = owner && resolveSessionPermissionMode(
      this.permissionModeOverride, effectiveSessionId, this.permissionModeOverrideIsInheritedCeiling,
    );
    const recheck = owner && setInterval(() => {
      if (options.abortSignal?.aborted) return clearInterval(recheck);
      try {
        if (isEmergencyStopActive() || options.sessionLifecycle?.denied(executionToolName)
          || isToolDeniedByRunPolicy(runPolicy, executionToolName)
          || (options.subagentPolicy && !options.subagentPolicy.allowedTools.has(executionToolName))
          || resolveSessionPermissionMode(this.permissionModeOverride, effectiveSessionId, this.permissionModeOverrideIsInheritedCeiling) !== initialMode
          || resolveUserRuleOutcomeForTool(effectiveSessionId, policyToolName, params, effectiveRunId).kind === 'denied') owner.stop();
      } catch {
        owner.stop();
      }
    }, SCRIPT_RUNTIME.PROGRAMMATIC_RECHECK_MS);
    try {
      if (toolDef.permissionLevel !== 'read') {
      // A tool that never touches the working directory and declares no path authority
      // (e.g. delegate_task's outputs[].file) only names files for someone else to write.
      const skipsOwnershipClaim = toolDef.touchesWorkDirectory === false
        && (toolDef.pathAuthority?.length ?? 0) === 0;
      const ownershipActor = effectiveSessionId && !skipsOwnershipClaim
        ? createFileOwnershipActor({
          sessionId: effectiveSessionId,
          agentId: options.agentId,
          swarmRunScope: options.swarmRunScope,
          workingDirectory: this.executionCwd,
        })
        : undefined;
      if (skipsOwnershipClaim) {
        logger.debug('Skipping file ownership claim for a tool outside the working directory', {
          toolName: executionToolName,
          sessionId: effectiveSessionId,
        });
      } else if (!ownershipActor) {
        logger.debug('Skipping file ownership claim without parallel agent identity', {
          toolName: executionToolName,
          sessionId: effectiveSessionId,
        });
      } else {
        const ownershipRegistry = getFileOwnershipRegistry();
        ownershipRegistry.recordUncertain(ownershipActor, writeTargets.uncertain);
        if (writeTargets.uncertain.length > 0) {
          logger.debug('File ownership write targets remain uncertain', {
            toolName: executionToolName,
            agentId: ownershipActor.agentId,
            uncertain: writeTargets.uncertain,
          });
        }
        for (const target of writeTargets.targets) {
          const claim = ownershipRegistry.checkAndClaim(ownershipActor, target, {
            runId: effectiveRunId,
            toolName: executionToolName,
          });
          if (!claim.ok) {
            const { conflict } = claim;
            logger.warn('File ownership claim refused', {
              toolName: executionToolName,
              path: conflict.path,
              kind: conflict.kind,
              ownerActorId: conflict.ownerActor,
              ownerAgentId: conflict.ownerAgentId,
              ownerRunIds: claim.ownerClaim?.runIds ?? [],
              registeredBy: conflict.kind === 'declared' ? ['ownedPaths'] : claim.ownerClaim?.toolNames ?? [],
              requesterActorId: conflict.requesterActor,
              requesterAgentId: conflict.requesterAgentId,
              requesterRunId: effectiveRunId,
            });
            return {
              success: false,
              error: `Sibling agent ${conflict.ownerAgentId} currently owns this file. Wait for it to finish, delegate the edit to it, or report the merge need to the parent agent; do not rename the file to bypass ownership.`,
              metadata: {
                code: 'WRITE_OWNERSHIP_CONFLICT',
                path: conflict.path,
                ownerAgentId: conflict.ownerAgentId,
                requesterAgentId: conflict.requesterAgentId,
              },
            };
          }
        }
      }

      if (usesDedicatedMemorySerialization) {
        logger.debug('Skipping generic mutation locks for memory-service target', {
          toolName: executionToolName,
          targets: writeTargets.targets,
        });
      } else if (!mutationActorId) {
        logger.debug('Skipping file mutation locks without agent identity', {
          toolName: executionToolName,
          sessionId: effectiveSessionId,
          targets: writeTargets.targets,
        });
      } else {
        for (const target of writeTargets.targets) {
          const lockResult = await mutationLockManager.acquire(
            mutationActorId,
            target,
            'exclusive',
            {
              type: 'file',
              timeout: FILE_MUTATION_LOCK_HOLD_TIMEOUT_MS,
              wait: true,
              waitTimeout: FILE_MUTATION_LOCK_WAIT_TIMEOUT_MS,
              signal: options.abortSignal,
            },
          );
          if (!lockResult.acquired) {
            for (const acquiredTarget of acquiredMutationTargets.reverse()) {
              mutationLockManager.release(mutationActorId, acquiredTarget);
            }
            acquiredMutationTargets.length = 0;
            return {
              success: false,
              error: 'This file is currently in use by another operation. Retry shortly or choose a different output path.',
              metadata: { code: 'FILE_LOCK_BUSY', path: target },
            };
          }
          acquiredMutationTargets.push(target);
        }
      }

      for (const target of writeTargets.targets) {
        const mutation = writeTargets.mutations[target];
        if (!mutation) continue;
        const existed = await fileExists(target);
        if (existed && (mutation === 'create' || (mutation === 'overwrite' && params.overwrite !== true))) {
          return {
            success: false,
            error: 'Output file already exists. Pass overwrite=true to confirm overwriting it, or choose a different output name.',
            metadata: { code: 'TARGET_EXISTS', path: target },
          };
        }
        if (existed && mutation === 'overwrite' && params.overwrite === true) {
          logger.warn('Tool target overwrite safety explicitly confirmed', {
            action: 'tool_target_overwrite',
            toolName: executionToolName,
            path: target,
            actorId: mutationActorId,
          });
        }
        if (existed && mutation === 'edit' && mutationActorId) {
          const readRecord = fileReadTracker.getReadRecord(target, mutationActorId);
          if (readRecord) {
            const modification = await checkExternalModification(target, mutationActorId);
            if (modification.modified) {
              return {
                success: false,
                error: `${modification.message}. Re-read the file before editing it.`,
                metadata: {
                  code: 'STALE_FILE',
                  path: target,
                  modification: modification.details,
                  evidenceRef: readRecord.evidenceRef,
                },
              };
            }
          }
        }
      }
      }

    const executionTopology = options.executionTopology ?? this.executionTopology;
    let guardFabricTraceStep: import('../../shared/contract/decisionTrace').DecisionStep | undefined;
    const guardFabricGate = evaluateGuardFabricGate({
      executionToolName,
      policyToolName,
      params,
      topology: executionTopology,
      sessionId: effectiveSessionId,
      agentId: options.agentId,
      permissionLevel: toolDef.permissionLevel,
    });
    if (guardFabricGate.deny) {
      recordDecision(
        executionToolName,
        params,
        'policy-deny',
        guardFabricGate.deny.reason,
        permStartTime,
        guardFabricGate.deny.trace,
        effectiveSessionId,
        this.ledgerOrigin,
      );
      return {
        success: false,
        error: guardFabricGate.deny.error,
        metadata: guardFabricGate.deny.hostReason
          ? { hostReason: guardFabricGate.deny.hostReason }
          : undefined,
      };
    }
    if (guardFabricGate.forceApproval) {
      escalations.guardFabricForcesApproval = true;
      escalations.guardFabricAskRuleOnly = guardFabricGate.userAskRuleOnly === true;
      guardFabricTraceStep = guardFabricGate.traceStep;
    }

    const executeNestedTool = options.nestedToolCall ? undefined : bindNestedTool(
      this, executionToolName, { ...options, sessionId: effectiveSessionId, runId: effectiveRunId },
      this.runtimeWorkspace, this.executionCwd, definitionOrigin(toolDef), this.runContext?.workspaceScope,
    );

    // Root executions have a stable agent identity across turns. Spawned executions must
    // supply their concrete agent id; leaving it undefined makes file mutations fail loud.
    const contextAgentId = options.agentId?.trim()
      || ((options.spawnDepth ?? 0) === 0 ? 'primary' : undefined);

    let browserApprovedAction: string | undefined;
    let parkedReuseNotice = false;
    let inToolUserApproved = false;
    const requestLanguage = options.foregroundUserPrompt
      ? detectMessageLanguage(extractUserRequest(options.foregroundUserPrompt))
      : undefined;
    // Create tool context
    const context: ToolContext & { sessionId?: string } = {
      ...(requestLanguage ? { requestLanguage } : {}),
      spawnNamingUserPrompt: namingRequest,
      runId: effectiveRunId, turnId: options.turnId,
      spawnParentRunId: this.spawnParentRunId,
      sourceMessageId: options.sourceMessageId,
      questionAgentId: this.questionAgentId,
      ...(this.questionTask ? { questionTask: this.questionTask } : {}),
      sessionId: effectiveSessionId,
      workspace: this.writeWorkspaceRoot ?? this.runtimeWorkspace,
      workspaceScope: this.runContext?.workspaceScope,
      // N-EVAL-POLICY-WRITE-BOUNDARY-ENABLE：写边界开关随 ToolContext 下传给 spawn 链
      // （subagentToolRuntime 自建 executor 不走 forRun）。只在开着时出现，关着时
      // context 形状与 main 一字不差。
      ...(this.restrictWritesToWorkspace ? { restrictWritesToWorkspace: true } : {}),
      workingDirectory: this.executionCwd,
      // 工具内部审批（canUseTool 弹卡）同样记审批等待：否则用户看审批卡的时间会被外层
      // inactivity 预算算作无进展，超过预算把工具 abort 成「假失败」，审批副作用却可能照常执行。
      // 返回给工具的仍是窄 boolean 契约——富返回值只在这里消费（normalize 后取 .approved），
      // 直接交富对象会让 `if (!approved)` 那类调用点把 `{approved:false}` 恒真成静默 fail-open。
      // N-SANDBOX-ESCALATE-APPROVAL-LEDGER：内层 ask 也要落权限账本（外层 ask 在下方权限闸
      // 已记，#1664 只修了外层）；ask 抛错时不落账、原样上抛，行为与改动前一致。
      permissionAskResults: new WeakMap(),
      requestPermission: async (rawRequest) => {
        // 工具体内直发 requestPermission 的调用方（browserRiskGate 等）不带 sessionId，
        // 补上本次执行的 effectiveSessionId：无人值守停车、用户原话引用、stall 时钟都靠它认会话。
        // 转发时可以补字段，permissionAskResults 仍用调用者原对象作键，供 shadowAdapter 回查。
        const sessionId = rawRequest.sessionId || effectiveSessionId;
        // runId 不补：它在审批链上是「后台 lane 身份」（hasBackgroundRunIdentity 凭它停车
        // backgroundExactFile、收线 drain 跳过、停车行标 backgroundLane），只由 lane 边界
        // 在跨 lane 转发时盖上（subagentToolRuntime 摊 identity、requestHint）。本 lane 自产
        // 的请求带上它，哪个 lane 都受害：main 的前台 upload_file 从当场确认被改判停车、
        // cron 自己的停车行标了 backgroundLane 躲过放弃清理成死卡。
        const request = sessionId === rawRequest.sessionId
          && (rawRequest.turnOrigin || !options.turnOrigin)
          && rawRequest.sourceMessageId === approvalQuoteMessageId
          && rawRequest.parentToolUseId === options.currentToolCallId
          ? rawRequest
          : {
            ...rawRequest,
            sessionId,
            ...(options.turnOrigin && !rawRequest.turnOrigin ? { turnOrigin: options.turnOrigin } : {}),
            // 用户原话锚点只由 host 锚定：工具体内自报的同名值在这里被盖掉或清掉。
            sourceMessageId: approvalQuoteMessageId,
            // 工具体内审批也归到触发它的那张工具调用卡：停车/出席镜像、撤回范围与
            // renderer 步骤旁存证都靠这个 host 锚点，工具体内自报的同名值不能作数。
            parentToolUseId: options.currentToolCallId ?? rawRequest.parentToolUseId,
          };
        if (browserApprovedAction && browserApprovedAction === request.tool && request.details?.action === params.action && request.forceConfirm !== true) return true;
        // 工具体内的开头授权（shadowAdapter 标 grantEligible）先消费已记住的工具级授权：
        // 此前这条路直接弹卡，点了「本次任务内允许」下一次照问（11-17 真机：读日程连弹三张）。
        if (
          request.details?.grantEligible === true && !this.forcePermissionHandler
          && request.forceConfirm !== true && !request.reasonCode
        ) {
          const grantStartedAt = Date.now();
          const hit = (request.tool === executionToolName ? resolveParkedCallApproval({
            toolName: executionToolName, params, sessionId: effectiveSessionId, runId: effectiveRunId,
            sourceMessageId: options.sourceMessageId, turnOrigin: options.turnOrigin, blockedByOtherGate: false,
          }) : null) ?? resolvePreAskGrant({
            toolName: request.tool, sessionId: effectiveSessionId, sourceMessageId: options.sourceMessageId,
            runId: effectiveRunId, turnOrigin: options.turnOrigin,
            standingGrantTarget: null, computerApp: null, blocked: false,
            connectorPresetParams: !pluginOrigin && request.tool === executionToolName ? params : undefined,
          });
          if (hit) {
            const ask = { approved: true, approvalSource: 'session-allowlist' as const, denialSource: undefined };
            context.permissionAskResults?.set(rawRequest, ask);
            if (!request.ledgerRecordedByChild) recordInToolPermissionAsk(request, ask, grantStartedAt, effectiveSessionId, this.ledgerOrigin, 0,
              hit.traceRule === 'connector-allow' || hit.traceRule === 'parked_call_approval' || hit.traceRule === 'env_batch_carryover' ? hit : undefined);
            return true;
          }
        }
        attachEnvBlockedToolBatchOrigin(request, { runId: effectiveRunId, toolCallId: options.currentToolCallId, approvalArgs: params });
        beginApprovalWait(options.currentToolCallId, effectiveSessionId);
        try {
          const askStartedAt = Date.now();
          const ask = await observeInToolApproval({
            sessionId: effectiveSessionId, sourceMessageId: options.sourceMessageId, runId: effectiveRunId, request,
            ask: async () => normalizePermissionAskResult(await requestPermission(request)),
          });
          if (ask.approved && ask.approvalSource === 'user' && request.tool === executionToolName && request.details?.grantEligible === true) inToolUserApproved = true;
          context.permissionAskResults?.set(rawRequest, ask);
          const withdrawnBeforeExecution = !ask.approved && ask.denialSource === 'cancelled'
            && Boolean(options.currentToolCallId && wasEnvBlockedSiblingWithdrawn(effectiveRunId, options.currentToolCallId));
          if (!request.ledgerRecordedByChild && !withdrawnBeforeExecution) recordInToolPermissionAsk(
            request, ask, askStartedAt, effectiveSessionId, this.ledgerOrigin,
            getApprovalWaitMs(options.currentToolCallId, Date.now()),
          );
          return ask.approved;
        } finally {
          endApprovalWait(options.currentToolCallId, effectiveSessionId);
        }
      },
      abortSignal: options.abortSignal,
      deniedToolNames: options.deniedToolNames,
      allowedToolNames: options.allowedToolNames,
      foregroundToolFace: options.foregroundToolFace,
      foregroundAutoMcpServerIds: options.foregroundAutoMcpServerIds,
      requestToolNames: options.requestToolNames,
      channelGuest: options.channelGuest,
      skillDiscoveryService: options.skillDiscoveryService,
      telemetryCollector: this.telemetryCollector,
      planningService: options.planningService,
      modelConfig: options.modelConfig,
      // Plan Mode support (borrowed from Claude Code v2.0)
      setPlanMode: options.setPlanMode,
      isPlanMode: options.isPlanMode,
      emitEvent: options.emitEvent,
      forceFinalResponse: options.forceFinalResponse,
      // Also set emit as alias for emitEvent (tools use context.emit)
      emit: options.emitEvent,
      // Per-agent BrowserPool / ComputerSurface isolation
      agentId: contextAgentId,
      spawnDepth: options.spawnDepth,
      spawnMaxDepth: options.spawnMaxDepth ?? this.spawnMaxDepth,
      forcePermissionHandler: this.forcePermissionHandler,
      spawnTreeId: options.spawnTreeId,
      swarmRunScope: options.swarmRunScope,
      spawnQueueTimeoutMs: options.spawnQueueTimeoutMs,
      spawnParentStartedAt: options.spawnParentStartedAt,
      spawnParentTimeoutMs: options.spawnParentTimeoutMs,
      parentRemainingBudget: options.parentRemainingBudget,
      spawnParentAgentId: options.spawnParentAgentId,
      suppressBackgroundSubagentIdleWake: options.suppressBackgroundSubagentIdleWake,
      // 持久化角色 ID（MemoryWrite/Read scope='role' 路由用）
      agentRole: options.agentRole,
      // Current message attachments for multi-agent workflows
      currentAttachments: options.currentAttachments,
      // 当前工具调用 ID（用于 subagent 追踪）
      currentToolCallId: options.currentToolCallId,
      // 模型回调（工具内二次调用模型）
      modelCallback: options.modelCallback,
      // Hook 系统（subagent/permission 事件触发）
      hookManager: options.hookManager,
      executeTool: executeNestedTool?.invoke, program: options.program,
      // A program's child never sees its parent's plan.
      programCall: options.nestedToolCall ? undefined : options.programCall,
      toolScope: options.toolScope,
      executionIntent: options.executionIntent,
      neoTag: options.neoTag,
      directiveMemoryWriteGrant,
    };

    if (options.neoTag) {
      const baseGuard = checkNeoTagToolGuard(executionToolName, params);
      const neoTagGuard = baseGuard.allowed
        ? checkNeoTagFileTools(options.neoTag, toolDef, params, this.executionCwd)
        : baseGuard;
      if (!neoTagGuard.allowed) {
        logger.warn('Blocked by Neo Tag safety guard', {
          toolName: executionToolName,
          reason: neoTagGuard.reason,
          workCardId: options.neoTag.workCardId,
          runId: options.neoTag.runId,
        });
        recordDecision(executionToolName, params, 'policy-deny', neoTagGuard.reason, permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
        return {
          success: false,
          error: neoTagGuard.reason,
        };
      }
    }

    // P0: Policy Enforcer — code-agent-policy.toml 硬规则（system/user/project 三层合并）。
    // deny 不可被任何后续层推翻（skill 预授权 / 安全命令白名单 / classifier / 用户审批）。
    // 无 policy 文件时 getPolicyEnforcer 返回 null，零开销。
    const policyEnforcer = resolveEffectivePolicyEnforcer(
      getPolicyEnforcer(resolveCanonicalRunPath(this.runtimeWorkspace)), effectiveSessionId);
    // 扩权检查发生在整条命令跑完之后，期间别的工作区会改绑单例：把本次绑定的实例钉进 ctx。
    context.policyEnforcer = policyEnforcer;
    const shellPathCheck = isBashToolName(policyToolName) && typeof params.command === 'string'
      ? shellWritePathPolicyCheck(params.command, bashWorkingDirectory, policyEnforcer, effectiveSessionId, effectiveRunId)
      : { kind: 'allow' as const };
    if (isBashToolName(policyToolName) && typeof params.command === 'string') {
      const officialSkillShellCheck = await guardShellOfficialSkillWrites(params.command, bashWorkingDirectory);
      if (!officialSkillShellCheck.allowed) {
        logger.warn('Blocked shell write to protected official skill section', {
          toolName: executionToolName,
          path: officialSkillShellCheck.path,
        });
        recordDecision(
          executionToolName,
          params,
          'policy-deny',
          officialSkillShellCheck.error ?? 'official skill section protected',
          permStartTime,
          undefined,
          effectiveSessionId,
          this.ledgerOrigin,
        );
        return {
          success: false,
          error: officialSkillShellCheck.error ?? 'SKILL.md official section is protected.',
          metadata: {
            code: officialSkillShellCheck.code,
            path: officialSkillShellCheck.path,
          },
        };
      }
    }
    if (shellPathCheck.kind === 'deny') {
      const denied = shellPathCheck.check;
      logger.warn('Blocked shell write target by path policy', {
        toolName: executionToolName,
        section: denied.section,
        reason: denied.reason,
      });
      policyEnforcer?.logToolCall(executionToolName, omitMailBodyFromDiagnostics(executionToolName, params), 'blocked', denied.reason);
      options.hookManager?.triggerPermissionDenied(
        executionToolName, denied.reason || 'path policy', 'policy',
        effectiveSessionId || 'unknown',
      ).catch(() => {});
      const trace = denied.traceStep
        ? createTraceBuilder(executionToolName)
          .addStep(
            denied.traceStep.layer,
            denied.traceStep.rule,
            denied.traceStep.result,
            denied.traceStep.reason,
          )
          .build('deny')
        : undefined;
      recordDecision(
        executionToolName, params, 'policy-deny', denied.reason || 'path policy',
        permStartTime, trace, effectiveSessionId, this.ledgerOrigin,
      );
      return {
        success: false,
        error: `Blocked by path policy: ${denied.reason}`,
      };
    }
    const isUncertainWriteTarget = shellPathCheck.kind === 'ask';
    escalations.unresolvedWriteTargetForcesAsk = isUncertainWriteTarget;
    if (isUncertainWriteTarget) {
      logger.info('Uncertain shell write target requires approval because a path deny is configured', {
        toolName: executionToolName,
        uncertain: shellPathCheck.uncertain,
      });
    }
    if (policyEnforcer?.isActive) {
      const policyCheck = this.checkAgainstPolicy(policyEnforcer, executionToolName, policyToolName, params, toolDef);
      if (!policyCheck.allowed) {
        logger.warn('Blocked by policy enforcer', {
          toolName: executionToolName,
          section: policyCheck.section,
          reason: policyCheck.reason,
        });
        policyEnforcer.logToolCall(executionToolName, omitMailBodyFromDiagnostics(executionToolName, params), 'blocked', policyCheck.reason);

        if (this.auditEnabled) {
          getAuditLogger().logSecurityIncident({
            sessionId: effectiveSessionId || 'unknown',
            toolName: executionToolName,
            incident: `Blocked by policy: ${policyCheck.reason}`,
            details: { section: policyCheck.section },
            riskLevel: 'critical',
          });
        }

        // Fire-and-forget: emit PermissionDenied hook
        options.hookManager?.triggerPermissionDenied(
          executionToolName, policyCheck.reason || 'security policy', 'policy',
          effectiveSessionId || 'unknown',
        ).catch(() => {});

        const trace = policyCheck.traceStep
          ? createTraceBuilder(executionToolName)
            .addStep(
              policyCheck.traceStep.layer,
              policyCheck.traceStep.rule,
              policyCheck.traceStep.result,
              policyCheck.traceStep.reason,
            )
            .build('deny')
          : undefined;
        recordDecision(executionToolName, params, 'policy-deny', policyCheck.reason || 'policy', permStartTime, trace, effectiveSessionId, this.ledgerOrigin);

        return {
          success: false,
          error: `Blocked by policy: ${policyCheck.reason}`,
        };
      }
      policyEnforcer.logToolCall(executionToolName, omitMailBodyFromDiagnostics(executionToolName, params), 'allowed');
    }

    // Policy tools.always_confirm: 强制走用户审批，无视预授权/安全白名单/classifier 放行
    escalations.policyForcesConfirmation = escalations.subagentForcesConfirmation || (policyEnforcer?.requiresConfirmation(executionToolName) ?? false);

    // GAP-001: Skill allowed-tools 限权边界 — 边界外的工具调用强制用户审批。
    // 对所有 skill 来源生效（user/project skill 不能扩权，但它声明的边界必须被尊重）；完全访问档下内置 skill 的越界调用由分类层落回正常分类（ADR-092）。
    // 只约束 requiresPermission 的工具（只读工具不受限）。
    const boundaryViolation = options.skillToolBoundary
      && toolDef.requiresPermission
      && !skillBoundaryAllowsTool(options.skillToolBoundary, executionToolName, params)
      ? options.skillToolBoundary
      : undefined;

    // B1 第 4 档「只读探索」判定：语义与档位改写规则集中在 toolPermissionClassification.ts
    const sessionPermissionMode = resolveSessionPermissionMode(
      this.permissionModeOverride,
      effectiveSessionId,
      this.permissionModeOverrideIsInheritedCeiling,
    );
    const fullAccessReason = fullAccessConfirmationReason(executionToolName, params, {
      permissionMode: sessionPermissionMode,
      permissionLevel: toolDef.permissionLevel,
      sessionId: effectiveSessionId,
      workingDirectory: bashWorkingDirectory,
      workspaceRoot: this.writeWorkspaceRoot,
      toolDefinition: toolDef,
    }, bashWorkingDirectory === this.executionCwd ? writeTargets.targets : undefined);
    escalations.actionForcesConfirmation = Boolean(fullAccessReason) || (
      sessionPermissionMode !== 'bypassPermissions'
      && writeTargets.targets.some((target) => isProtectedWritePath(target, {
        projectRoot: this.writeWorkspaceRoot ?? this.executionCwd,
      }))
    );
    escalations.readOnlyForcesConfirmation = readOnlyForcesConfirmationFor(sessionPermissionMode, toolDef);
    // ADR-067 D3：本轮最新输入含 peer-agent 消息时，写/执行类一律升人工确认。
    // origin 链取最不可信者；只读工具不升档；无 turnOrigin（旧调用方/无注入轮）不升档。
    const turnPeerOrigin = pickLeastTrustedOrigin(options.turnOrigin);
    escalations.peerOriginForcesConfirmation = turnPeerOrigin?.senderKind === 'peer-agent'
      && toolDef.permissionLevel !== 'read';
    // ADR-067 D4：跨 agent 否认登记 + 洗白匹配。同一动作指纹在本会话刚被拒（ask-denied）
    // 且本轮输入含 peer-agent → 权限洗白，直接 BLOCK（不 exec；无人值守/bypass 同向，
    // 先于一切自动放行捷径）；无 peer 来源（用户本人重试）→ 真人拒绝且仍在同一条用户
    // 消息内 → sticky 拒绝（不出卡，见下）；否则 launderRetryForcesAsk 降档 ask 一次
    // （审批记忆机制照走）。
    const actionFingerprint = effectiveSessionId && toolDef.permissionLevel !== 'read'
      ? computeActionFingerprint(executionToolName, params, bashWorkingDirectory)
      : null;
    const priorDenial = actionFingerprint && effectiveSessionId
      ? getDenialRegistry().find(effectiveSessionId, actionFingerprint)
      : undefined;
    if (priorDenial && escalations.peerOriginForcesConfirmation) {
      const failure = peermsgLaunderDenialError(
        executionToolName,
        turnPeerOrigin?.senderAgentId,
        priorDenial.summary,
      );
      logger.warn('Permission laundering blocked: peer relays a just-denied action fingerprint', {
        tool: executionToolName,
        senderAgentId: turnPeerOrigin?.senderAgentId,
        fingerprint: actionFingerprint,
      });
      recordDecision(
        executionToolName,
        params,
        'policy-deny',
        'peermsg-launder',
        permStartTime,
        undefined,
        effectiveSessionId,
        this.ledgerOrigin,
      );
      return {
        success: false,
        error: failure.modelText,
        metadata: {
          code: failure.code,
          failureCode: AgentFailureCode.PermissionDenied,
          hostReason: failure,
        },
      };
    }
    // ADR-067 D4 sticky：真人刚拒绝过的同指纹动作、仍在同一条用户消息内 → 不再二次出卡，
    // 直接拒绝并告知模型等下一条用户消息（审批疲劳会把用户逼向 always-allow，竞品 v0.75.5 同款）。
    // 非真人拒绝 / 缺消息 id / 换了消息 → 落回下面的 launderRetryForcesAsk ask 一次。
    if (priorDenial && isStickyUserDenial(priorDenial, { peerOriginForcesConfirmation: escalations.peerOriginForcesConfirmation, sourceMessageId: options.sourceMessageId })) {
      const failure = userDeniedStickyError(executionToolName, priorDenial.summary);
      logger.warn('User denial sticky: refusing same fingerprint until the user sends another message', {
        tool: executionToolName, fingerprint: actionFingerprint,
      });
      recordDecision(
        executionToolName, params, 'policy-deny', 'user-denied-sticky',
        permStartTime, undefined, effectiveSessionId, this.ledgerOrigin,
      );
      return {
        success: false, error: failure.modelText,
        metadata: { code: failure.code, failureCode: AgentFailureCode.PermissionDenied, hostReason: failure },
      };
    }
    escalations.launderRetryForcesAsk = Boolean(priorDenial);
    // 无人值守不豁免（ADR-067 D3）：peer 转述的写/执行 fail-closed 拒绝，不进审批/
    // 停车挂起——放在所有自动放行捷径（preApproved/safeCommand/classifier/档位）之前。
    // validateCommand 硬毙与 policy enforcer deny 已在前面出过；exec-policy forbidden 与
    // 本闸同为拒绝，谁在前只影响归因文案，不影响拒绝结果。
    if (
      escalations.peerOriginForcesConfirmation
      && getPermissionModeManager().isUnattendedSession(effectiveSessionId)
    ) {
      const failure = peerOriginUnattendedDenialError(executionToolName, turnPeerOrigin?.senderAgentId);
      logger.warn('Peer-origin write/execute denied in unattended session', {
        tool: executionToolName,
        senderAgentId: turnPeerOrigin?.senderAgentId,
      });
      recordDecision(
        executionToolName,
        params,
        'policy-deny',
        'peer-origin-unattended',
        permStartTime,
        undefined,
        effectiveSessionId,
        this.ledgerOrigin,
      );
      return {
        success: false,
        error: failure.modelText,
        metadata: {
          code: failure.code,
          failureCode: AgentFailureCode.PermissionDenied,
          hostReason: failure,
        },
      };
    }
    const shellDesktopAutomation = isBashToolName(policyToolName)
      ? classifyShellDesktopAutomation(params.command)
      : null;
    escalations.consequenceForcesClassification = browserComputerConsequenceForcesClassification(executionToolName, params);
    let canonicalBashWorkingDirectory: string;
    escalations.readOnlyLookupAsk = readOnlyLookupMustAsk(executionToolName);
    try {
      canonicalBashWorkingDirectory = resolveCanonicalRunPath(bashWorkingDirectory);
      escalations.bashArgumentForcesClassification = isBashToolName(policyToolName)
        && typeof params.command === 'string'
        && bashCommandRequiresPermission(params.command, {
          workingDirectory: canonicalBashWorkingDirectory,
          workspaceRoot: this.writeWorkspaceRoot,
        });
      escalations.readArgumentForcesClassification = readArgumentsRequirePermission(executionToolName, params, {
        workingDirectory: resolveCanonicalRunPath(this.executionCwd),
        workspaceRoot: this.writeWorkspaceRoot,
      });
    } catch (pathAnalysisError) {
      const failure = permissionDenialError(executionToolName, 'fail-closed');
      logger.warn('Permission path analysis failed, denying tool call', {
        tool: executionToolName,
        error: pathAnalysisError instanceof Error ? pathAnalysisError.message : String(pathAnalysisError),
      });
      recordDecision(
        executionToolName,
        params,
        'policy-deny',
        'permission_path_analysis_failed',
        permStartTime,
        undefined,
        effectiveSessionId,
        this.ledgerOrigin,
      );
      return {
        success: false,
        error: failure.modelText,
        metadata: {
          code: 'PERMISSION_PATH_ANALYSIS_FAILED',
          failureCode: AgentFailureCode.PermissionDenied,
          hostReason: failure,
        },
      };
    }
    // http_request 携带已连接连接器令牌的写调用必须进分类器强确认（skill 预授权不得跳过）。
    escalations.connectorTokenWriteForcesClassification = findConnectorTokenWrite(policyToolName, params) !== undefined;
    escalations.readArgumentForcesClassification ||= escalations.readOnlyLookupAsk;
    escalations.argumentForcesClassification = escalations.bashArgumentForcesClassification
      || escalations.readArgumentForcesClassification
      || escalations.connectorTokenWriteForcesClassification;
    // cua-driver 需要「按应用授权」的工具（app-content read requiresPermission=false 要
    // force 进审批链；app action 要挡 skill 预授权绕过按应用卡），与
    // readArgumentForcesClassification 同位且同样从 isPreApproved 排除。
    escalations.cuaAppGrantForcesClassification = cuaToolNeedsAppGrant(executionToolName);

    // N-PERMRULES-LOCAL-OWNER r1：用户级 deny 规则（settings permissions.deny）先于全部
    // 自动放行捷径（skill 预授权 / exec-policy allow / 已知安全命令 / lenient）与 ask
    // 分类链硬拒。已知安全命令不得越过用户显式 deny；非已知安全命令同样在此硬拒，
    // 不降级成可批的 ask。r4 返修：只认 matchedRule 本身是 user-deny（同 guardFabricGate
    // 的 evaluateUserDeny）——plan/dontAsk 等严格档下 PolicyEngine 会把命中的 user-allow
    // 改写成 action=deny（模式覆盖，result.action 不可信），那是模式的事、由后续主链按
    // 真实 level 判，不能当成「你的拒绝规则」硬拒。user allow 不产生新的放行捷径
    // （内置/platform deny 命中时 matchedRule 非 user-deny- 前缀，deny>ask>allow 优先级
    // 天然兜底），ask 维持原分类链。
    if (isBashToolName(policyToolName) && typeof params.command === 'string' && params.command) {
      for (const ruleToolSpelling of BASH_RULE_TOOL_SPELLINGS) {
        const matchedUserRule = getPolicyEngine().evaluate({
          tool: ruleToolSpelling,
          level: 'execute',
          description: `tool: ${ruleToolSpelling}`,
          command: params.command,
          sessionId: effectiveSessionId,
        }, resolveEffectivePolicyRules(effectiveSessionId)).matchedRule;
        if (matchedUserRule?.id.startsWith('user-deny-') && matchedUserRule.action === 'deny') {
          const reason = `user-config: ${matchedUserRule.name}`;
          logger.warn('Command denied by user permission rule', {
            tool: executionToolName,
            command: params.command.substring(0, 80),
            reason,
          });
          recordDecision(executionToolName, params, 'policy-deny', 'user-permission-rule', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
          return {
            success: false,
            error: `Blocked by user permission rule. Do not retry or work around it; the user can adjust the rule in Settings → Permissions & security. ${USER_PERMISSION_REPLY_PRIVACY_GUIDANCE}`,
          };
        }
      }
    }

    // N-PERM-NL-RULES-K2：deny>handback>ask>preapprove 未命中=ask>命中。ask/handback 强制进审批链；preapprove 命中并入 isPreApproved（同一份排除清单）。
    const nlRule = resolveUserRuleOutcomeForTool(effectiveSessionId, policyToolName, params, effectiveRunId);
    const nlExecPolicy = nlRule.kind === 'preapproved' ? nlPreapprovalExecPolicy(policyToolName, params.command, effectiveSessionId, effectiveRunId) : null;
    if (nlExecPolicy === 'forbidden') return denyByExecPolicy(executionToolName, params, permStartTime, effectiveSessionId, this.ledgerOrigin);
    if (isBashToolName(policyToolName) && typeof params.command === 'string' && params.command) {
      try {
        if (matchEffectiveExecPolicy(params.command, effectiveSessionId, effectiveRunId) === 'forbidden') return denyByExecPolicy(executionToolName, params, permStartTime, effectiveSessionId, this.ledgerOrigin);
      } catch { /* exec policy not initialized, skip */ }
    }
    escalations.nlForcesAsk = nlRule.kind === 'ask' || nlRule.kind === 'handback' || nlExecPolicy === 'prompt';
    // Read the current flags at each phase (scheduled write and classifier update them below).
    const shortcutInputs = () => ({
      ...escalations, parkedWriteReissue: isParkedWriteConfirmationRequired(effectiveRunId, executionToolName),
      boundaryViolation: Boolean(boundaryViolation), commandAnalysisFailedReason: Boolean(commandAnalysisFailedReason),
      shellDesktopAutomation: Boolean(shellDesktopAutomation),
      forcePermissionHandler: this.forcePermissionHandler,
      nlExecPolicyPrompt: nlExecPolicy === 'prompt',
      protectedConnectorRead: Boolean(guardFabricGate.protectedConnectorRead),
    });
    const nlPreapproved = nlRule.kind === 'preapproved'
      && !resolvePermissionShortcut('nlPreapproved', shortcutInputs()).blocked
      && !(await builtInRulesDeny(policyToolName, params, { sessionId: effectiveSessionId, toolDefinition: toolDef, workingDirectory: canonicalBashWorkingDirectory, workspaceRoot: this.writeWorkspaceRoot, permissionLevel: toolDef.permissionLevel, workingDirectoryFromToolCall: true }));
    if (nlRule.kind === 'denied') {
      recordDecision(executionToolName, params, 'policy-deny', 'user-permission-rule', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
      return { success: false, error: `Blocked by your permission rule. Denied by your own settings; do not retry or achieve the same effect another way. The user can adjust the rule in Settings → Permissions & security. ${USER_PERMISSION_REPLY_PRIVACY_GUIDANCE}` };
    }

    // Check permission if required
    const scheduledWrite = await classifyFileWrite(policyToolName, params, {
      sessionId: effectiveSessionId, toolDefinition: toolDef, workingDirectory: this.executionCwd,
      workspaceRoot: this.writeWorkspaceRoot, permissionLevel: toolDef.permissionLevel,
      directiveMemoryWrite: classifierDirectiveAuthorization,
    }, permStartTime);
    escalations.scheduleWriteGrantRequired = Boolean(scheduledWrite?.scheduleWriteTargets);
    // Skill 系统：预授权工具跳过普通权限检查（但不能跳过边界违规或 consequence hard deny）
    const inputs = shortcutInputs();
    const isPreApproved = !resolvePermissionShortcut('preApproved', inputs).blocked
      && ((options.preApprovedTools !== undefined && options.preApprovedTools.size > 0
        && toolMatchesPatternSet(executionToolName, params, options.preApprovedTools)
        && !(isBashToolName(policyToolName) && await builtInRulesDeny(policyToolName, params, { sessionId: effectiveSessionId, toolDefinition: toolDef, workingDirectory: canonicalBashWorkingDirectory, workspaceRoot: this.writeWorkspaceRoot, permissionLevel: toolDef.permissionLevel, workingDirectoryFromToolCall: true }))) || nlPreapproved);
    if (isPreApproved) {
      logger.debug('Tool pre-approved by Skill system, skipping permission check', { toolName: executionToolName });
      recordDecision(executionToolName, params, 'auto-approve', 'pre-approved', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
    }

    // 只读探测闸门（2b）：全部为假才跑 tryReadOnlyProbe；被挡时 readonly_probe_plan_miss 带上变量名。
    const topologyAsk = resolvePermissionShortcut('topologyAsk', inputs).blocked;
    const readOnlyProbeGates = resolvePermissionShortcut('readOnlyProbe', inputs).gates;
    const readOnlyProbeDetail = boundaryViolation ? { skillName: boundaryViolation.skillName } : undefined;
    const readOnlyProbeInput = { command: String(params.command ?? ''), workingDirectory: bashWorkingDirectory, workspaceRoot: this.writeWorkspaceRoot, sessionId: effectiveSessionId, runId: effectiveRunId, currentAttachments: options.currentAttachments };
    // 拓扑 ask（async_agent 后台 Bash）使下面的 P0 块整体跳过：只读探测在此单独放行，其余捷径仍被拓扑 ask 挡住。
    if (isBashToolName(policyToolName) && params.command && !isPreApproved && topologyAsk) {
      // 无人值守（cron）会话的只读授权只来自定时任务的文件夹授权，不认用户提示词里的路径：留给下游原有处理。
      const probe = await tryReadOnlyProbeBehindGates(resolvePermissionShortcut('topologyProbe', {
        ...inputs, unattendedSession: getPermissionModeManager().isUnattendedSession(effectiveSessionId),
      }).gates, readOnlyProbeInput, readOnlyProbeDetail);
      if (probe) {
        logger.info('readonly_probe_plan_hit', { programs: probe.programs, topology: executionTopology });
        recordDecision(executionToolName, params, 'auto-approve', 'readonly-probe-plan', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
        return { success: true, output: probe.output, metadata: { readonlyProbePlan: true } };
      }
    }

    // P0: 安全命令白名单 + exec policy — 已知安全命令跳过审批。
    // exec-policy forbidden 留在放行守卫外：学来的 allow 不得放行受保护路径；用户显式
    // forbidden 无条件硬拒（forcePermissionHandler 只让路自动放行，禁止清单不得降成可批卡）。
    let isSafeCommand = false;
    if (isBashToolName(policyToolName) && params.command && !isPreApproved && !resolvePermissionShortcut('command', inputs).blocked) {
      const cmd = params.command as string;

      // 1. 检查 exec policy 持久化规则（forbidden 先于受保护路径熔断）
      // 命令拆词失败时只允许下方的进程内只读探测（它真执行成功才放行），其余放行路径一律不走。
      if (!commandAnalysisFailedReason) try {
        const policyDecision = matchEffectiveExecPolicy(cmd, effectiveSessionId);
        if (policyDecision === 'allow' && !resolvePermissionShortcut('execPolicy', inputs).blocked) {
          isSafeCommand = true;
          logger.debug('Command allowed by exec policy', { command: cmd.substring(0, 80) });
          recordDecision(executionToolName, params, 'policy-allow', 'exec-policy', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
        }
      } catch {
        // exec policy not initialized, skip
      }

      // 2. 检查安全命令白名单
      if (!isSafeCommand && !resolvePermissionShortcut('knownSafe', inputs).blocked && isKnownSafeCommand(cmd)) {
        isSafeCommand = true;
        logger.debug('Command is known safe, skipping approval', { command: cmd.substring(0, 80) });
        recordDecision(executionToolName, params, 'auto-approve', 'safe-command', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
      }

      // 2a. 用户刚批准删除的那几个文件，删完后的存在性检查（test/[/ls/stat 字面路径）不再出第二张卡。
      if (!isSafeCommand && !resolvePermissionShortcut('rmVerify', inputs).blocked
        && isApprovedRmVerifyProbe(cmd, bashWorkingDirectory, effectiveSessionId)) {
        isSafeCommand = true;
        recordDecision(executionToolName, params, 'auto-approve', 'approved-rm-verify-probe', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
      }

      // 2b. 可证明只读的探测（N-UX-APPROVAL-CARD-REDESIGN-FU1）：编译成结构化计划在进程内执行，不出卡。
      // bashArgumentForcesClassification 不参与：共享解析器读不懂 `command -v` 时它恒为 true，而它防的凭据读/git 写/rm/dd 在计划文法里不存在、路径另行校验。
      if (!isSafeCommand) {
        const probe = await tryReadOnlyProbeBehindGates(readOnlyProbeGates, readOnlyProbeInput, readOnlyProbeDetail);
        if (probe) {
          logger.info('readonly_probe_plan_hit', { programs: probe.programs });
          recordDecision(executionToolName, params, 'auto-approve', 'readonly-probe-plan', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
          return { success: true, output: probe.output, metadata: { readonlyProbePlan: true } };
        }
      } else {
        noteReadOnlyProbeSkipped(readOnlyProbeGates, readOnlyProbeInput, { ...readOnlyProbeDetail, shortCircuit: 'safe-command' });
      }

      // 3. lenient 模式（已决策 2026-06-10，朋友测试包默认）：硬毙清单照拦
      //    （validateCommand critical 在前置闸已挡），其余未识别命令放行不进审批。
      //    confirmationGate 的 HIGH_RISK_PATTERNS 仍独立生效，最高危命令保留确认。
      if (
        !isSafeCommand && !resolvePermissionShortcut('lenient', inputs).blocked
        && getShellSafetyMode() === 'lenient'
      ) {
        const lenientCheck = commandValidation ?? validateCommand(cmd);
        if (lenientCheck.allowed) {
          isSafeCommand = true;
          logger.debug('Command auto-approved by lenient safety mode', { command: cmd.substring(0, 80) });
          recordDecision(executionToolName, params, 'auto-approve', 'lenient-mode', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
        }
      }
    } else if (isBashToolName(policyToolName) && params.command && !topologyAsk) {
      noteReadOnlyProbeSkipped({ ...readOnlyProbeGates, isPreApproved }, readOnlyProbeInput, { ...readOnlyProbeDetail, shortCircuit: 'p0-block-skipped' });
    }
    if (deferredRepeatedAnalysisDenial) return deferredRepeatedAnalysisDenial();
    // N-ROLE-WAKE-OWN-MEMORY-NO-APPROVAL：无人值守醒来写「自己的」角色层记忆的窄
    // 放行（owner 裁定 11-12：发起者就是角色本人，用户可在记忆面板看见并删除）。
    // 判定集中在 roleOwnMemoryAllow.ts，这里只留一个调用点；放行 = 落一条
    // 'role-own-memory-unattended' 账本行 + 跳过下方主分类分支（所有 ask 升档不再
    // 拦它）。更早的硬拒路径（policy / exec-policy / 用户拒绝 sticky / peer-origin
    // 无人值守拒 / 记忆目录 directive 门）不受影响，照常先出。
    // Unlike Skill preapproval this also honors policy and readOnly, but ignores boundaryViolation.
    const roleOwnMemoryUnattendedAllow = !resolvePermissionShortcut('roleOwnMemory', inputs).blocked
      && isUnattendedRoleOwnMemoryWrite({
          toolName: executionToolName,
          params,
          agentRole: options.agentRole,
          sessionId: effectiveSessionId,
        });
    if (roleOwnMemoryUnattendedAllow) {
      logger.info('Auto-approved unattended role own-memory write', {
        tool: executionToolName,
        agentRole: options.agentRole,
        sessionId: effectiveSessionId,
      });
      recordDecision(
        executionToolName, params, 'auto-approve', ROLE_OWN_MEMORY_UNATTENDED_REASON,
        permStartTime, undefined, effectiveSessionId, this.ledgerOrigin,
      );
    }
    // Owner decision B（realrun105）：真人审批放行（ask.approvalSource === 'user'，含停车/定时
    // 审批与改参一次性放行）的成功结果在 metadata 盖 userApproved 印；机器批准（auto-approve
    // /session-allowlist/裸 boolean 等自报来源）不盖章。交付物收尾闸据此豁免「用户已批准写入的
    // 文件」的占位符/Markdown 残留补轮——批准即拍板，不重写、不重弹同一张审批卡。
    let userApproved = false;
    let userEditedKeys: string[] = [];
    const approvalTrigger = resolvePermissionShortcut('approvalTrigger', {
      ...inputs, requiresPermission: Boolean(toolDef.requiresPermission), fullAccessReason: Boolean(fullAccessReason),
    });
    const approvalEntry = resolvePermissionShortcut('approvalEntry', {
      ...inputs, noShortcut: !isPreApproved && !isSafeCommand,
    });
    if (approvalTrigger.blocked && approvalEntry.blocked && !roleOwnMemoryUnattendedAllow) {
      // P1: Auto-approve classifier — 规则+LLM 自动判断安全性
      let needsUserApproval = true;
      let localConnectorCreateAsk = false;
      let savesOutsideFolder = false;
      const exactCommandTarget = commandGrantTarget(executionToolName, params);
      const browserSessionGrant = await resolveBrowserSessionGrant(executionToolName, params, context);
      const standingGrantTarget = isExternalSideEffectTool(executionToolName)
        ? extractStandingGrantTarget(executionToolName, params)
        : resolveInWorkspaceHtmlValidationTarget(executionToolName, params, this.executionCwd, this.writeWorkspaceRoot);
      // cua-driver 原生工具的按应用授权目标（N-COMPUTERUSE-CUADRIVER-APPGRANT）：host 侧
      // 解析（绝不采信模型自报），解析不出目标时 fail-closed——不碰驱动，给模型出路。
      const cuaApp = await resolveCuaAppTarget(executionToolName, params, undefined, {
        cuaTakeover: { sessionId: effectiveSessionId, runId: effectiveRunId, agentId: contextAgentId },
      });
      if (cuaApp.kind === 'unresolved') {
        recordDecision(executionToolName, params, 'policy-deny', 'cua-app-target-unresolved', permStartTime, undefined, effectiveSessionId, this.ledgerOrigin);
        return {
          success: false,
          error: cuaApp.reason,
          metadata: {
            code: 'CUA_APP_TARGET_UNRESOLVED',
            failureCode: AgentFailureCode.PermissionDenied,
          },
        };
      }
      const computerApp = cuaApp.kind === 'app' ? cuaApp.app : extractComputerTargetApp(executionToolName, params);
      // Lazy trace: only created when needed (deny/ask path)
      const traceBuilder = createTraceBuilder(executionToolName);
      if (pluginId) {
        traceBuilder.addStep('plugin_hook', 'plugin_origin', 'allow', `Tool registered by plugin ${pluginId}`);
      }
      /** 分类器抛错（≠ 判 ask）时的错误串；非空表示这次「问用户」其实是故障回退。 */
      let classifierFailedReason: string | undefined;
      // validateCommand 只描述已命中的危险形态：未识别 ask 才标 unknown；命中确定规则
      // 的 ask 提升为 medium，避免审批卡同时出现 ask + safe 的冲突标签。
      let commandRiskUnknown = false;
      let deterministicAskReason: string | undefined;
      let formSubmitPreview: { controlLabel?: string } | undefined;
      let knownAskCommandRisk: 'medium' | undefined;
      if (guardFabricTraceStep) {
        traceBuilder.addStep(
          guardFabricTraceStep.layer,
          guardFabricTraceStep.rule,
          guardFabricTraceStep.result,
          guardFabricTraceStep.reason,
        );
      }
      if (escalations.actionForcesConfirmation) {
        traceBuilder.addStep(
          'policy_enforcer',
          fullAccessReason ?? 'protected_write_path',
          'ask',
          fullAccessReason ? permissionReasonText(fullAccessReason) : 'Protected write path requires confirmation',
        );
      }
      const approvalBrowserTarget = await resolveApprovalBrowserTarget(executionToolName, params, context);
      context.checkedBrowserTarget = approvalBrowserTarget?.checked;
      if (commandAnalysisFailedReason) {
        return denyUnanalyzableCommand({
          toolName: executionToolName, params, reason: commandAnalysisFailedReason,
          permStartTime, traceBuilder, sessionId: effectiveSessionId,
          sourceMessageId: options.sourceMessageId, runId: effectiveRunId,
          ledgerOrigin: this.ledgerOrigin, auditEnabled: this.auditEnabled, hookManager: options.hookManager,
        });
      } else if (!escalations.guardFabricForcesApproval || escalations.guardFabricAskRuleOnly || isBashToolName(policyToolName)) {
        try {
          // 三分支解析 + readOnly/档位改写规则见 toolPermissionClassification.ts
          // Protected write means "cannot auto-approve", not "skip the classifier".
          // An early skip hid dangerous-command deny (chmod 777 / user deny rules)
          // behind an approvable ask — same invariant as permissionClassifier.ts
          // holding outputRedirectionAsk until every deny has had its say.
          const workspaceRoot = this.writeWorkspaceRoot;
          const classification: ClassificationResult = askInsteadOfApprove(await resolveToolPermissionClassification({
            executionToolName,
            sessionId: effectiveSessionId,
            toolDefinition: toolDef,
            policyToolName,
            params,
            policyForcesConfirmation: escalations.policyForcesConfirmation,
            unresolvedWriteTargetForcesAsk: escalations.unresolvedWriteTargetForcesAsk,
            boundaryViolation,
            workingDirectory: canonicalBashWorkingDirectory,
            workspaceRoot,
            permissionLevel: toolDef.permissionLevel,
            permStartTime,
            readOnlyForcesConfirmation: escalations.readOnlyForcesConfirmation,
            sessionPermissionMode,
            fullAccessReason: fullAccessReason ?? null,
            peerOriginForcesConfirmation: escalations.peerOriginForcesConfirmation,
            launderRetryForcesAsk: escalations.launderRetryForcesAsk,
            directiveMemoryWrite: classifierDirectiveAuthorization,
            browserSubmitEngine: approvalBrowserTarget?.engine,
            browserSubmitProbe: approvalBrowserTarget ? approvalBrowserTarget.probe : () => probeApprovalBrowser(context),
            onFormSubmitAsk: (controlLabel) => { formSubmitPreview = { controlLabel }; },
          }), escalations.readOnlyLookupAsk);
          // B1: EXTERNAL 风险类打标进 decisionTrace（result='allow'，不改变审批结果，仅供
          // B2 无人值守停车 / B4 target 授权与审计消费）。此处入 traceBuilder 覆盖 deny/ask 路径；
          // approve 路径另建 builder（见下），故其单独补一条。
          if (classification.external) {
            traceBuilder.addStep('permission_classifier', EXTERNAL_SIDE_EFFECT_TRACE_RULE, 'allow', EXTERNAL_SIDE_EFFECT_TRACE_REASON);
          }
          const fenceRoot = writeFenceObligationRoot(classification);
          if (fenceRoot) {
            context.requiresOsWriteFence = true;
            context.writeFenceWorkspaceRoot = fenceRoot;
          }
          if (
            classification.decision === 'approve'
            && !resolvePermissionShortcut('classifier', { ...inputs, computerApp: Boolean(computerApp) }).blocked
          ) {
            logger.info('Auto-approved by classifier', {
              tool: executionToolName,
              reason: classification.reason,
              confidence: classification.confidence,
              cached: classification.cached,
            });
            needsUserApproval = false;
            context.approvedToolCall = fullAccessTerminalClassifierApproval(sessionPermissionMode, executionToolName, params)
              ?? context.approvedToolCall;
            let trace: import('../../shared/contract/decisionTrace').DecisionTrace | undefined;
            if (classification.external || classification.traceStep) {
              const approveTrace = createTraceBuilder(executionToolName);
              if (classification.external) {
                approveTrace.addStep('permission_classifier', EXTERNAL_SIDE_EFFECT_TRACE_RULE, 'allow', EXTERNAL_SIDE_EFFECT_TRACE_REASON);
              }
              if (classification.traceStep) {
                approveTrace.addStep(
                  classification.traceStep.layer,
                  classification.traceStep.rule,
                  classification.traceStep.result,
                  classification.traceStep.reason,
                );
              }
              trace = approveTrace.build('allow');
            }
            const approvalReason = createHostReason(
              classification.hostReason?.code ?? HostReasonCode.PermissionClassifierAllowed,
              classification.reason || 'classifier',
            );
            recordDecision(executionToolName, params, 'auto-approve', approvalReason, permStartTime, trace, effectiveSessionId, this.ledgerOrigin);
          } else if (classification.decision === 'deny') {
            const hostReason = classification.hostReason ?? createHostReason(
              HostReasonCode.PermissionClassifierDenied,
              classification.reason,
              { toolName: executionToolName },
            );
            // Collect trace step from classifier
            if (classification.traceStep) {
              traceBuilder.addStep(
                classification.traceStep.layer,
                classification.traceStep.rule,
                classification.traceStep.result,
                classification.traceStep.reason,
              );
            }
            logger.warn('Denied by classifier', {
              tool: executionToolName,
              reason: classification.reason,
            });
            // Fire-and-forget: emit PermissionDenied hook
            options.hookManager?.triggerPermissionDenied(
              executionToolName, classification.reason || 'classifier deny', 'classifier',
              effectiveSessionId || 'unknown',
            ).catch(() => {});
            recordDecision(executionToolName, params, 'classifier-deny', classification.reason || 'classifier', permStartTime, traceBuilder.build('deny'), effectiveSessionId, this.ledgerOrigin);
            return {
              success: false,
              error: `Denied: ${classification.reason}`,
              metadata: {
                ...(classification.errorCode ? { code: classification.errorCode } : {}),
                failureCode: AgentFailureCode.PermissionDenied,
                hostReason: {
                  ...hostReason,
                  modelText: `Denied: ${hostReason.modelText}`,
                },
              },
            };
          } else {
            if (classification.decision === 'approve' && this.forcePermissionHandler) {
              traceBuilder.addStep(
                'plan_approval',
                INJECTED_PERMISSION_HANDLER_TRACE_RULE,
                'ask',
                'Run-scoped permission handler must decide this tool call',
              );
            }
            // 'ask' — collect trace step for permission request
            if (classification.decision === 'ask' && isBashToolName(policyToolName)) {
              const safeRisk = commandValidation?.riskLevel === 'safe';
              commandRiskUnknown = safeRisk && classification.riskUnknown === true;
              if (safeRisk && classification.riskUnknown !== true) knownAskCommandRisk = 'medium';
              if (
                classification.traceStep?.rule === 'B1: sensitive_credential_read'
                || classification.traceStep?.rule === 'B1: git_remote_or_credential_write'
                || classification.traceStep?.rule === 'B1: git_execution_config'
                || classification.traceStep?.rule === 'B1: git_forced_branch_delete'
              ) {
                deterministicAskReason = classification.reason;
              }
            }
            // 信任边界 ask（W3 写边界）→ forceConfirm：终审层便利放行必须让路（同 directory_access）。
            if (classification.trustBoundary) {
              escalations.boundaryAskForcesConfirmation = true;
              savesOutsideFolder = classification.traceStep?.rule === 'W3: outside_project';
              // Only an exact saved preset can satisfy the ordinary local-create ask.
              localConnectorCreateAsk = !pluginOrigin && isLocalConnectorCreate(executionToolName)
                && classification.traceStep?.rule === CONNECTOR_EXTERNAL_WRITE_RULE;
            }
            if (classification.traceStep) {
              traceBuilder.addStep(
                classification.traceStep.layer,
                classification.traceStep.rule,
                classification.traceStep.result,
                classification.traceStep.reason,
              );
            }
          }
        } catch (classifierError) {
          // 分类器抛错和分类器判 ask 都会走到「问用户」，但两者性质完全不同：前者是故障。
          // 原先只有 logger.debug（默认不进日志文件）⇒ 现场零线索。必须 warn，且落进
          // decisionTrace（rule=classifier_error，与判 ask 的 rule 天然可区分）。
          classifierFailedReason = classifierError instanceof Error
            ? classifierError.message
            : String(classifierError);
          traceBuilder.addStep(
            'permission_classifier',
            CLASSIFIER_ERROR_TRACE_RULE,
            'ask',
            createHostReason(
              HostReasonCode.PermissionClassifierFailed,
              `分类器抛错，回退人工审批：${classifierFailedReason}`,
              { toolName: executionToolName },
            ),
          );
          logger.warn('Permission classifier error, falling back to user approval', {
            tool: executionToolName,
            error: classifierFailedReason,
          });
          if (commandValidation?.riskLevel === 'safe') commandRiskUnknown = true;
        }
      }

      // ADR-088 一期：密码框输入交回用户。敏感判定必须早于 resolvePreAskGrant 消费——
      // 已记住的应用授权压不掉交回卡；未命中才进入既有按应用审批链（规格 §2 判定顺序）。
      const loginRefusal = await refuseUnprovidedLoginInput(executionToolName, params, effectiveSessionId);
      if (loginRefusal) return loginRefusal;
      const cuaSensitiveStep = classifyCuaSensitiveStep(executionToolName, params);
      // E2 必须先于已记住授权消费：确认门是独立硬门，授权命中不能跳过它。
      // buildPreview / assessRiskLevel / shouldConfirm 都是纯读；失败时沿用原有
      // fail-open 语义，只记录 debug 并按“不强制确认”处理。
      let confirmationPreview: ConfirmationPreview | undefined;
      let confirmationRiskLevel: 'low' | 'medium' | 'high' = 'low';
      try {
        const gate = getConfirmationGate();
        const previewArgs = needsUserApproval
          ? await browserReferencePreviewArgs(executionToolName, params, context, formSubmitPreview, approvalBrowserTarget?.engine)
          : params;
        confirmationPreview = gate.buildPreview(executionToolName, previewArgs, {
          workspaceRoot: this.runtimeWorkspace,
          sessionId: effectiveSessionId,
          delegationTargetTitle: executionToolName === 'delegate_session'
            ? resolveDelegationApprovalTarget(params, effectiveSessionId) : undefined,
        });
        confirmationRiskLevel = gate.assessRiskLevel(executionToolName, params);
        escalations.shouldForceConfirm = gate.shouldConfirm(
          {
            toolName: executionToolName,
            params,
            preview: confirmationPreview,
            riskLevel: confirmationRiskLevel,
          },
          effectiveSessionId || 'global',
        );
      } catch (error) {
        confirmationPreview = undefined;
        confirmationRiskLevel = 'low';
        escalations.shouldForceConfirm = false;
        logger.debug('ConfirmationGate preview error:', error);
      }
      const askInputs = {
        ...shortcutInputs(), classifierFailedReason: classifierFailedReason !== undefined,
        cuaSensitiveStep: Boolean(cuaSensitiveStep), deterministicAskReason: Boolean(deterministicAskReason),
      };
      const blockedExceptBoundary = resolvePermissionShortcut('parked', askInputs).blocked;
      const preAskBlocked = resolvePermissionShortcut('preAsk', askInputs).blocked;
      // 按文件夹的长期授权：只越过「写到文件夹外」和通用高危预估这两道，其余强制确认照旧逐次问。
      const sandboxOnlyCommand = isBashToolName(policyToolName) && typeof params.command === 'string'
        && !escalations.subagentForcesConfirmation && !resolveSandboxNetworkPolicy({ command: params.command });
      // Topology takes precedence over a simultaneous user ask in GuardFabric. Recheck both Bash spellings.
      const helperSandbox = options.subagentPolicy !== undefined && topologyAsk && guardFabricTraceStep?.rule === 'topology: bash/async_agent'
        && sandboxOnlyCommand && sessionPermissionMode === 'default'
        && !getPermissionModeManager().isUnattendedSession(effectiveSessionId)
        && !BASH_RULE_TOOL_SPELLINGS.some(tool => matchUserAskRule({
          tool, level: 'execute', description: `tool: ${tool}`, command: params.command as string,
          filePath: (params.filePath || params.file_path) as string, sessionId: effectiveSessionId,
        }, effectiveSessionId, executionToolName));
      // Only the sandboxed_command candidate may cross this gate. Keep all other grants and the card blocked.
      const folderGrant = resolvePermissionShortcut('parked', {
        ...askInputs, shouldForceConfirm: false, guardFabricForcesApproval: askInputs.guardFabricForcesApproval && !helperSandbox,
      }).blocked ? undefined
        : isBashToolName(policyToolName)
          // 用户自己写的「先问我」（执行规则或文件规则）优先于任何免问。
          ? !escalations.boundaryAskForcesConfirmation && !shellDesktopAutomation
            && !hasRestrictiveFileRule(effectiveSessionId, effectiveRunId)
            && !(typeof params.command === 'string' && matchEffectiveExecPolicy(params.command, effectiveSessionId, effectiveRunId) === 'prompt')
            ? commandFolder(params.command, {
            workingDirectory: bashWorkingDirectory, workspaceRoot: this.writeWorkspaceRoot, permissionMode: sessionPermissionMode,
          }) : undefined
          : savesOutsideFolder ? saveFolder(params.file_path, this.executionCwd) : undefined;
      // 停靠前已确认、从未执行的同一调用（一次性凭证）：确认与执行仍一对一，不算给信任边界开例外。
      const parkedApproval = needsUserApproval ? resolveParkedCallApproval({
        toolName: executionToolName, params, sessionId: effectiveSessionId, runId: effectiveRunId,
        sourceMessageId: options.sourceMessageId, turnOrigin: options.turnOrigin, blockedByOtherGate: blockedExceptBoundary,
      }) : null;
      if (parkedApproval) parkedReuseNotice = true;
      const preAsk = parkedApproval ?? (needsUserApproval ? resolvePreAskGrant({
        toolName: executionToolName, command: typeof params.command === 'string' ? params.command : undefined,
        sessionId: effectiveSessionId, sourceMessageId: options.sourceMessageId, runId: effectiveRunId, turnOrigin: options.turnOrigin,
        standingGrantTarget, commandGrantTarget: commandGrantKey(executionToolName, exactCommandTarget, effectiveSessionId, params),
        browserSessionTarget: browserSessionGrant?.target,
        computerApp, folderGrant,
        sandboxOnlyCommand,
        blocked: localConnectorCreateAsk ? blockedExceptBoundary : preAskBlocked,
        connectorPresetParams: pluginOrigin ? undefined : params, connectorPresetOnly: localConnectorCreateAsk,
      }) : null);
      if (preAsk) {
        if (browserSessionGrant?.target && (preAsk.ledgerReason === 'tool_grant:session' || preAsk.ledgerReason === 'tool_grant:always')) browserApprovedAction = `browser_action.${params.action}`;
        if (preAsk.ledgerReason === 'folder_grant' || preAsk.ledgerReason === 'sandboxed_command') {
          context.approvedToolCall = { toolName: executionToolName, args: { ...params } };
          context.requiresOsSandbox = isBashToolName(policyToolName);
        }
        if (executionToolName === 'terminal_write' && preAsk.ledgerReason === 'tool_grant:24h') context.approvedToolCall = { toolName: executionToolName, args: { ...params } };
        needsUserApproval = false;
        if (preAsk.traceRule === 'connector-allow') context.approvedToolCall = { toolName: executionToolName, args: params };
        const grantTrace = createTraceBuilder(executionToolName);
        grantTrace.addStep('permission_classifier', preAsk.traceRule, 'allow', preAsk.traceDetail);
        recordDecision(executionToolName, params, 'auto-approve', preAsk.ledgerReason, permStartTime, grantTrace.build('allow'), effectiveSessionId, this.ledgerOrigin);
      }

      if (needsUserApproval) {
      if (computerApp) {
        // Use the same run's authorized look before asking for an input action.
        // MCPClient checks again at actual delivery after any approval wait.
        const refused = await preflightBeforeCuaApproval(options.currentToolCallId ?? executionToolName, parseCuaToolName(executionToolName), params, {
          sessionId: effectiveSessionId,
          abortSignal: options.abortSignal,
          cuaTakeover: { sessionId: effectiveSessionId, runId: effectiveRunId, agentId: contextAgentId },
        });
        if (refused) return refused;
      }
      const permissionRequest = this.buildPermissionRequest(
        toolDef,
        params,
        commandValidation,
        commandRiskUnknown ? 'unknown' : knownAskCommandRisk,
        effectiveSessionId,
      );
      if (fullAccessReason) {
        permissionRequest.reasonCode = fullAccessReason;
        permissionRequest.reason = permissionReasonText(fullAccessReason);
      }
      // E2: 先用宿主可信预览无条件覆盖（或删除模型参数夹带的伪造/布尔 details.preview，如 ppt_generate.preview=true），
      // 随后再跑 decorateApprovalRequest，让日历快照补题在无标题变有标题时覆写该宿主预览。
      if (executionToolName === 'terminal_write') {
        if (typeof params.input !== 'string') delete permissionRequest.details.preview;
      } else if (executionToolName === 'Process' && exactCommandTarget) {
        permissionRequest.details.preview = { type: 'command', summary: exactCommandTarget };
      } else if (confirmationPreview) {
        permissionRequest.details.preview = confirmationPreview;
        if (executionToolName === 'delegate_session') permissionRequest.reason = confirmationPreview.summary;
      } else {
        delete permissionRequest.details.preview;
      }
      // 上传 / 临时路径的位置词只由 host 按真实根判定；details 含整份模型参数，先清掉同名键防伪造。
      const decorated = await decorateApprovalRequest(permissionRequest, {
        params,
        executionToolName,
        policyToolName,
        requestedToolName,
        commandValidation,
        scheduleWriteGrantRequired: escalations.scheduleWriteGrantRequired,
        scheduledWrite,
        pluginOrigin,
        pluginId,
        outboundMask,
        deterministicAskReason,
        bashWorkingDirectory,
        effectiveSessionId, effectiveRunId,
        approvalQuoteMessageId,
        options,
        cuaSensitiveStep,
        exactCommandTarget,
        folderGrant: helperSandbox ? undefined : folderGrant,
        standingGrantTarget,
        preAskBlocked,
        computerApp,
        browserSessionGrant,
        context,
        executionCwd: () => this.executionCwd,
        runContext: this.runContext,
      });
      if (decorated.kind === 'early') return decorated.result;

      // B1 readOnly（审出 HIGH）：最终审批层的自动放行捷径（agentOrchestrator 的
      // devModeAutoApprove / autoApprove[level]、renderer PermissionCard 的
      // always/session 权限记忆）全部对 forceConfirm 让路——只读探索档下
      // 写入/执行必须逐次真人确认，且不写入/不消费权限记忆。
      // 信任边界 ask（W3 写边界）同样让路：2026-08-13 真机事故里 devModeAutoApprove
      // 把 $HOME 写边界 ask 自动批掉、文件真落盘。
      if (resolvePermissionShortcut('forceConfirm', askInputs).blocked) {
        permissionRequest.forceConfirm = true;
        // 返修 r2：记录 forceConfirm 的成因形态。W3 写边界 ask 是唯一成因（且无 peer
        // 触发）时标 boundary-only——定时任务写授权只放行这一种 forceConfirm，其余成因
        // （只读档/guardFabric/保护路径/不确定目标/peer 触发/确认门）照旧人工。
        if (escalations.boundaryAskForcesConfirmation && !resolvePermissionShortcut('boundaryOnly', askInputs).blocked) {
          permissionRequest.forceConfirmBoundaryOnly = true;
        }
      }
      // 查询前免确认关闭：autoApprove.read 等便利放行不得吞掉这张卡。
      if (escalations.readOnlyLookupAsk) {
        permissionRequest.forceConfirm = true;
        permissionRequest.forceConfirmBoundaryOnly = false;
      }
      // N-PERM-NL-RULES-K2 handback：卡面/收件箱换「我做完了 / 让 Neo 做这一次」，裁决也走 user_did_it。
      if (nlRule.kind === 'handback') permissionRequest.handback = true;
      if (escalations.unresolvedWriteTargetForcesAsk) {
        permissionRequest.reasonCode = PermissionRequestReason.UncertainWriteTargetWithPathDeny;
      }

      // ADR-067 D3：peer 消息触发的写/执行逐次真人确认（devModeAutoApprove /
      // autoApprove[level] / 权限记忆 / CLI auto 档全部对 forceConfirm 让路，与 B1 同机制），
      // 审批负载标明「此动作由 agent X 的消息触发」。
      if (escalations.peerOriginForcesConfirmation) {
        permissionRequest.forceConfirm = true;
        permissionRequest.details.triggeredByAgentMessage = {
          senderAgentId: turnPeerOrigin?.senderAgentId,
        };
      }
      if (options.turnOrigin) {
        permissionRequest.turnOrigin = options.turnOrigin;
      }

      permissionRequest.decisionTrace = traceBuilder.build('ask');

      // 执行侧溯源随请求上抛（N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）：orchestratorPermissions
      // 记进「Approval request raised」日志后剥掉——不进 permission_request 事件/停车 payload。
      // skillBoundary 仅在执行边界提供 source 时记录它。
      if (isBashToolName(policyToolName) && options.currentToolCallId) {
        rememberSteerWorkingDirectory(options.currentToolCallId, bashWorkingDirectory);
      }
      permissionRequest.origin = {
        ledgerOrigin: this.ledgerOrigin,
        ...(boundaryViolation ? {
          skillBoundary: {
            skillName: boundaryViolation.skillName,
            allowedTools: [...boundaryViolation.allowedTools],
            ...(boundaryViolation.strict ? { strict: true } : {}),
            ...(boundaryViolation.source !== undefined ? { source: boundaryViolation.source } : {}),
          },
        } : {}),
      };
      attachEnvBlockedToolBatchOrigin(permissionRequest, { runId: effectiveRunId, toolCallId: options.currentToolCallId, approvalArgs: params });

      if (escalations.shouldForceConfirm) {
        permissionRequest.forceConfirm = true;
        // 确认门也是 forceConfirm 成因之一：boundary-only 标记必须摘掉（返修 r2）。
        permissionRequest.forceConfirmBoundaryOnly = false;
        // 能按文件夹记住的命令已核过不删、不外发、不高危，不给红卡。
        permissionRequest.dangerLevel = folderGrant ? 'normal' : confirmationRiskLevel === 'high'
          ? 'danger'
          : (confirmationRiskLevel === 'medium' ? 'warning' : 'normal');
      }

      delete permissionRequest.details.approvedBeforeRestart;
      if (consumeRestartApprovalNote({ toolName: executionToolName, params, sessionId: effectiveSessionId, runId: effectiveRunId })) {
        permissionRequest.details.approvedBeforeRestart = true;
      }

      // ADR-088 一期：敏感步骤交回卡（放在确认门之后，details 整体替换——被键入的文本、
      // 预确认门写入的 preview、targetApp 一并清空，请求只带 kind/elementLabel/appName+action）。
      if (cuaSensitiveStep) {
        decorateSensitiveStepRequest(permissionRequest, cuaSensitiveStep, computerApp, executionToolName);
      }

      // PermissionRequest hook: allow hooks to intercept/block before user prompt
      if (options.hookManager) {
        try {
          const permType = (permissionRequest.type === 'dangerous_command' ? 'dangerous'
            : permissionRequest.type === 'command' ? 'execute'
            : permissionRequest.type === 'file_read' ? 'read'
            : permissionRequest.type === 'file_write' || permissionRequest.type === 'file_edit' ? 'write'
            : permissionRequest.type === 'network' ? 'network'
            : 'execute') as 'read' | 'write' | 'execute' | 'network' | 'dangerous';
          const resource = String(
            permissionRequest.details.path
            || permissionRequest.details.command
            || permissionRequest.details.url
            || executionToolName,
          );
          const hookResult = await options.hookManager.triggerPermissionRequest(
            permType,
            resource,
            executionToolName,
            effectiveSessionId || 'unknown',
            permissionRequest.reason,
          );
          if (!hookResult.shouldProceed) {
            // Fire-and-forget: emit PermissionDenied hook
            options.hookManager?.triggerPermissionDenied(
              executionToolName, hookResult.message || 'blocked', 'hook',
              effectiveSessionId || 'unknown',
            ).catch(() => {});
            traceBuilder.addStep('plugin_hook', 'permission_request_hook', 'deny', hookResult.message || 'blocked');
            recordDecision(executionToolName, params, 'hook-blocked', hookResult.message || 'hook', permStartTime, traceBuilder.build('deny'), effectiveSessionId, this.ledgerOrigin);
            return {
              success: false,
              error: `Permission denied by hook: ${hookResult.message || 'blocked'}`,
            };
          }
        } catch (hookError) {
          logger.debug('PermissionRequest hook error, continuing to user approval', hookError);
        }
      }

      const ask = await getDenialRegistry().observeApproval({
        sessionId: effectiveSessionId, sourceMessageId: options.sourceMessageId, runId: effectiveRunId,
        toolName: executionToolName, app: computerApp, enabled: !cuaSensitiveStep && nlRule.kind !== 'handback', request: permissionRequest,
        ask: () => requestPermissionWithTelemetry({
          request: permissionRequest,
          toolCallId: options.currentToolCallId,
          requestPermission,
        }),
      });
      // 历史只留长文本的首尾：无人值守等满超时的写文件步骤，全文另存到用户答复为止，事后批准才跑得了原文。
      if (ask.denialSource === 'timeout') {
        keepTimedOutStepArgs({ sessionId: effectiveSessionId, toolCallId: options.currentToolCallId, tool: requestedToolName, args: params });
      }
      // N-PERM-NL-RULES-K2 handback「我做完了」：工具不执行，以成功形回给模型（用户亲自做，勿重试，继续别的活）——正常出路，不是失败。
      if (ask.userDidIt) return { success: true, output: ask.message ?? handbackDoneModelText(executionToolName), untrustedOutputText: executionToolName };
      // N-WRITEBACK-EDIT：用户在审批卡上改过的参数在这里、且只在这里替换。下游的
      // approvedToolCall（工具体内 canUseTool 的短路匹配）、账本、派发全部拿到改后的那份，
      // 8 个写回工具文件一行不动。表外工具/字段/必填为空 → fail-closed 当拒绝处理。
      if (ask.approved && ask.updatedArgs) {
        const edited = applyEditedArgs(executionToolName, params, ask.updatedArgs);
        if (edited.ok) {
          params = edited.params;
          userEditedKeys = edited.changedKeys;
          traceBuilder.addStep('plan_approval', 'user_edited_args', 'allow', `用户在审批卡上改了：${edited.changedKeys.join(', ') || '（无实际改动）'}`);
        } else {
          ask.approved = false;
          ask.denialSource = 'fail-closed';
          ask.message = `Edited arguments rejected: ${edited.reason}`;
        }
      }
      const approved = ask.approved;
      // 改参 fail-closed 后 ask.approved 已被改写为 false，取值在这之后才能忠实反映终局。
      if (approved && ask.approvalSource === 'user') userApproved = true;
      if (approved && ask.approvalSource === 'user' && browserSessionGrant?.target) browserApprovedAction = `browser_action.${params.action}`;

      // ADR-088 一期：交回步**永不执行**（规格 §4 三层保证之 1——没有任何代码路径从这张
      // 请求的应答通向原始工具调用）。应答只决定回话模板：allow=用户已亲手完成（done），
      // deny/超时/取消=跳过（skipped）；两个出口都 success:true，不是权限失败。
      if (cuaSensitiveStep) {
        const outcome = approved ? 'done_by_user' : 'skipped';
        traceBuilder.addStep(
          'plan_approval',
          'sensitive_step_handback',
          approved ? 'allow' : 'deny',
          approved
            ? '敏感步骤交回：用户已亲手完成并点「完成后继续」，Neo 未执行这一步'
            : `敏感步骤交回：用户跳过（来源：${ask.denialSource ?? 'user'}），Neo 未执行这一步`,
        );
        recordDecision(
          executionToolName,
          stripSensitiveStepParams(params), // 台账先剥掉 text（规格 §3），反正这步不会执行
          approved ? 'ask-approved' : 'ask-denied',
          `sensitive_step_handback:${outcome}`,
          permStartTime,
          traceBuilder.build(approved ? 'allow' : 'deny'),
          effectiveSessionId,
          this.ledgerOrigin,
          getApprovalWaitMs(options.currentToolCallId, Date.now()),
        );
        const resolution = sensitiveStepHandbackResolution(cuaSensitiveStep, outcome, {
          expiredUnanswered: ask.denialSource === 'timeout',
        });
        logger.info('Sensitive step handed back to the user; not executed', {
          tool: executionToolName,
          outcome,
          kind: cuaSensitiveStep.kind,
        });
        return { success: true, output: resolution.result, metadata: resolution.metadata, untrustedOutputText: cuaSensitiveStep.elementLabel ?? '' };
      }
      if (approved) {
        const approvalSource = ask.approvalSource ?? 'unspecified';
        if (executionToolName !== 'terminal_write' || userApproved) {
          context.approvedToolCall = { toolName: executionToolName, args: params, sandboxWriteFile: approvedSingleFileRmGrantForToolApproval({ approvalSource: ask.approvalSource, toolName: policyToolName, params, permissionRequest, sessionId: effectiveSessionId, runId: effectiveRunId, context, abortSignal: options.abortSignal, workingDirectory: bashWorkingDirectory, policyEnforcer }) };
        }
        traceBuilder.addStep('plan_approval', 'ask_approved', 'allow', `审批放行（来源：${approvalSource}）`);
        // ADR-067 D4：按**实际批准生效的参数**重算指纹后复位——审批卡上改过参数时
        // params 已是编辑后的那份（上面的 applyEditedArgs 只在这里替换）：批准 B 只清
        // B 的登记（若有），被拒的 A 的登记自然保留，不许用修改前指纹误清。
        const approvedFingerprint = effectiveSessionId && toolDef.permissionLevel !== 'read'
          ? computeActionFingerprint(executionToolName, params, bashWorkingDirectory)
          : null;
        if (approvedFingerprint && effectiveSessionId) {
          getDenialRegistry().clear(effectiveSessionId, approvedFingerprint);
        }
        recordDecision(executionToolName, params, 'ask-approved', approvalSource, permStartTime, traceBuilder.build('allow'), effectiveSessionId, this.ledgerOrigin, getApprovalWaitMs(options.currentToolCallId, Date.now()));
      }

      // P0: prefix_rule 学习 — 只有真人在审批界面点了允许才生成持久化规则。
      // N-EVAL-EXECPOLICY-LEAK：原判据把「没自报来源」也当真人批准（兼容裸 boolean），
      // 于是每一个 blanket 放行处理器（评测存量 auto-approve `async () => true`、恢复宿主、
      // MCP server、--dangerously-skip-permissions、自动档设置）批的命令都被学成
      // source=user 写进用户级 exec-policy.json——2026-09-05 真机清出 41 条，pattern 里全是
      // 沙箱临时路径（open/mv/cp/xxd/tesseract + /var/folders/.../code-agent-eval-*）。
      // 机器批准必须显式自报（见 PermissionApprovalSource），缺省一律不学；
      // 评测账本来源无论自报什么都不学——评测跑动不许改用户的常驻放行策略。
      // 按文件夹允许的命令从第一次起就进严沙盒；同时弹出、被一起放行的几张也一样。
      if (approved && folderGrant && isBashToolName(policyToolName)) context.requiresOsSandbox = true;
      const wasRunScopedApproval = isBashToolName(policyToolName) && typeof params.command === 'string'
        ? consumeRunScopedApproval(effectiveSessionId, params.command, options.currentToolCallId)
        : false;
      if (
        approved
        && ask.approvalSource === 'user'
        && !wasRunScopedApproval
        && this.ledgerOrigin !== 'eval'
        && isBashToolName(policyToolName)
        && !folderGrant // 已按文件夹记住，不再另学一条不限文件夹的前缀
        && params.command
      ) {
        try {
          // 'user-ui'（N-PERM-POLICYVERSION）：真人审批卡放行，学到的 allow 立即生效。
          // ADR-093：allow_run（「本次任务内允许」）不写入持久化 exec-policy 规则，避免跨句/跨会话放行。
          getExecPolicyStore().learnFromApproval(params.command as string, 'user-ui');
        } catch {
          // exec policy not initialized, skip
        }
      }

      if (!approved) {
        // N-PERMTRACE：拒绝的**真实来源**由处理器自报（裸 boolean 仍解释为 'user'），
        // 不按调用方名字枚举。ledger 的 reason 同时带上「为什么会走到问用户这一步」——
        // 分类器抛错回退是故障，不能和用户主动拒绝混成同一条记录。
        const denialSource = ask.denialSource ?? 'user';
        const denialReason = classifierFailedReason
          ? `${CLASSIFIER_ERROR_TRACE_RULE}/${denialSource}`
          : denialSource;
        // 只读探索档（审出 MED）：无审批 UI 的运行环境（CLI run/batch 非交互模式）对
        // forceConfirm 请求自动拒绝（fail-closed）。泛用的 "Permission denied by user"
        // 在该路径是误导——给模型可转述的真实原因与出路。
        // 通话态曾有一条专用文案分支，2026-07-29 通话不再钳档后它已死（见 readOnlyDenialError）。
        const defaultDenialReason = escalations.readOnlyForcesConfirmation && denialSource !== 'goal-sticky-host'
          ? readOnlyDenialError(executionToolName)
          : permissionDenialError(executionToolName, denialSource, computerApp);
        const hostReason = ask.message
          ? { ...defaultDenialReason, modelText: ask.message }
          : defaultDenialReason;
        const denialError = hostReasonModelText(hostReason);

        const withdrawnBeforeExecution = denialSource === 'cancelled'
          && Boolean(options.currentToolCallId && wasEnvBlockedSiblingWithdrawn(effectiveRunId, options.currentToolCallId));
        // Log permission denial
        if (this.auditEnabled && !withdrawnBeforeExecution) {
          const auditLogger = getAuditLogger();
          auditLogger.log({
            eventType: 'permission_check',
            sessionId: effectiveSessionId || 'unknown',
            toolName: executionToolName,
            input: sanitizeToolParams(omitMailBodyFromDiagnostics(executionToolName, params)),
            duration: 0,
            success: false,
            error: denialError,
          });
        }
        // Fire-and-forget: emit PermissionDenied hook
        // deniedBy：真人拒才是 'user'，其余一律 'runtime'（环境/运行时自动拒），细节在 reason 里。
        if (!withdrawnBeforeExecution) {
          options.hookManager?.triggerPermissionDenied(
            executionToolName, denialError, denialSource === 'user' ? 'user' : 'runtime',
            effectiveSessionId || 'unknown',
          ).catch(() => {});
        }
        traceBuilder.addStep('plan_approval', 'ask_denied', 'deny', hostReason);
        // ADR-067 D4：ask-denied 写入跨 agent 否认登记（sessionId + 动作指纹），
        // 后续同指纹动作按洗白闸处置（peer 转述 BLOCK / 真人拒且同消息 sticky / 其余 ask 一次）。
        // goal-sticky-host 是本轮真人拒之后的宿主守卫拦截，不重写登记以免把早先的 byUser:true 降级。
        if (actionFingerprint && effectiveSessionId && denialSource !== 'goal-sticky-host' && !withdrawnBeforeExecution) {
          getDenialRegistry().record({
            sessionId: effectiveSessionId,
            fingerprint: actionFingerprint,
            toolName: executionToolName,
            summary: String(params.command || params.file_path || params.path || executionToolName).substring(0, 80),
            reason: denialReason,
            timestamp: Date.now(),
            policyHash: computePolicyHash(effectiveSessionId),
            userMessageId: options.sourceMessageId,
            byUser: denialSource === 'user',
          });
        }
        if (!withdrawnBeforeExecution) {
          recordDecision(executionToolName, params, 'ask-denied', denialReason, permStartTime, traceBuilder.build('deny'), effectiveSessionId, this.ledgerOrigin, getApprovalWaitMs(options.currentToolCallId, Date.now()));
        }

        return {
          success: false,
          error: denialError,
          metadata: {
            executionStarted: false,
            failureCode: AgentFailureCode.PermissionDenied,
            denialSource,
            hostReason,
          },
        };
      }
      } // end needsUserApproval
    }

    const refusal = !pluginOrigin && await checkPrivateReadConsent(context, sessionPermissionMode, executionToolName, params, this.ledgerOrigin);
    if (refusal) return refusal;
    const toolCache = getToolCache();
    const toolCacheScope = {
      sessionId: effectiveSessionId,
      workingDirectory: this.runtimeWorkspace,
    };
    const canUseToolCache = !options.nestedToolCall && !pageRead && toolCache.isCacheable(executionToolName);

    if (canUseToolCache) {
      const cached = toolCache.get(executionToolName, params, toolCacheScope);
      if (cached) {
        logger.debug('Cache HIT', { toolName: executionToolName });
        recordCachedToolReplay({
          cached,
          params,
          rawParams,
          toolName: executionToolName,
          sessionId: effectiveSessionId,
          toolCallId: options.currentToolCallId,
          auditEnabled: this.auditEnabled,
        });
        return {
          success: true,
          result: cached,
          fromCache: true,
        };
      }
      logger.debug('Cache MISS', { toolName: executionToolName });
    }

    const writeIsolationScope = getWriteIsolationScope(
      executionToolName,
      params,
      this.runtimeWorkspace,
      toolDef.permissionLevel,
      this.executionCwd,
      options.nestedToolCall || toolDef.touchesWorkDirectory !== false ? undefined : definitionOrigin(toolDef),
    );
    // ADR-073 §3：静态声明域盖不住运行时锁域 → 记 resource_scope_mismatch；锁照拿
    //（串行即等待本身），绝不因静态"安全"跳过或放宽锁。检查自身故障不影响执行。
    try {
      const scopeMismatch = findResourceScopeMismatch(
        executionToolName,
        params,
        { workspace: this.runtimeWorkspace, cwd: this.executionCwd, toolCallId: options.currentToolCallId },
        writeIsolationScope,
      );
      if (scopeMismatch) options.turnTrace?.record('resource_scope_mismatch', scopeMismatch);
    } catch { /* mismatch 检查绝不拦工具执行 */ }
    let releaseWriteIsolation: (() => void) | undefined;
    let writeIsolationMetadata: WriteIsolationMetadata | undefined;
    const startTime = Date.now();

    // ADR-022 第二期 · 崩溃重放：工具放行后即将真正执行，落 begin 生命周期事件；
    // 执行返回/抛错时落 complete。崩溃发生在两者之间 → 留下未闭合 begin = 现场。全程 fail-safe。
    const executionLedger = createToolExecutionLedger({
      toolName: executionToolName,
      sessionId: effectiveSessionId,
      params,
      startedAt: startTime,
      origin: this.ledgerOrigin,
      emission: toolDef.emission,
      workingDirectory: this.executionCwd,
      workspace: this.runtimeWorkspace,
      turnTrace: options.turnTrace,
      toolCallId: options.currentToolCallId,
      replaySafety: classifyToolReplaySafety(toolDef),
    });
    const { executionId } = executionLedger;
    let executionStarted = false;
    try {
      if (owner && readTarget && !writeIsolationScope) {
        releaseWriteIsolation = await getWriteIsolationManager().acquire({
          kind: 'file', root: this.runtimeWorkspace, targetPath: readTarget,
          lockKey: `file:${readTarget}`, toolName: executionToolName, readOnly: true,
        }, options.abortSignal);
      }
      if (writeIsolationScope) {
        const waitStart = Date.now();
        releaseWriteIsolation = await getWriteIsolationManager().acquire(writeIsolationScope, options.abortSignal);
        // A parked background question has no workspace operation in flight. Keep both
        // execution phases exclusive, including checkpoints and all post-answer work.
        if (executionToolName === 'AskUserQuestion' && this.questionTask) {
          context.waitForBackgroundAnswer = async (answer) => {
            releaseWriteIsolation?.();
            releaseWriteIsolation = undefined;
            try {
              return await answer;
            } finally {
              releaseWriteIsolation = await getWriteIsolationManager().acquire(writeIsolationScope, options.abortSignal);
            }
          };
        }
        writeIsolationMetadata = {
          kind: writeIsolationScope.kind,
          targetPath: writeIsolationScope.targetPath,
          lockKey: writeIsolationScope.lockKey,
          waitMs: Date.now() - waitStart,
        };
      }

      // 文件检查点：写隔离锁拿到后再保存原文件，避免并行 worker 竞争同一目标。
      // 判写目标（resolveCheckpointWriteTargets + main 白名单下限，返修 r5），不枚举工具名。
      const fileCheckpoints = await createFileCheckpointIfNeeded(toolDef, params, () => {
        if (!effectiveSessionId) return null;
        // messageId 从 context 中获取，如果没有则使用工具调用 ID
        const messageId = options.currentToolCallId || `msg_${Date.now()}`;
        return {
          sessionId: effectiveSessionId,
          messageId,
          workspaceScope: this.runContext?.workspaceScope,
        };
      }, this.executionCwd);
      if (executionToolName !== 'terminal_write' && (isPreApproved || !isNativeReadOnlyConnectorTool(executionToolName))) {
        context.approvedToolCall = {
          toolName: executionToolName,
          args: params,
          ...(context.approvedToolCall?.sandboxWriteFile ? { sandboxWriteFile: context.approvedToolCall.sandboxWriteFile } : {}),
        };
      }
      const cuaTool = !userApproved && parseCuaToolName(executionToolName);
      if (cuaTool) {
        const stopped = await waitForCuaGrace(cuaTool, params, options.currentToolCallId ?? executionId, options);
        if (stopped) return stopped;
      }
      logger.debug('Dispatching to protocol resolver', { toolName: executionToolName, requestedToolName });
      executionLedger.begin();
      const durableCheckpoint = await prepareNativeToolCheckpoint({
        runId: effectiveRunId,
        sessionId: effectiveSessionId,
        sourceMessageId: options.sourceMessageId,
        toolName: executionToolName,
        toolDefinition: toolDef,
        toolCallId: options.currentToolCallId,
        executionId,
        startedAt: startTime,
        goalRecoverySnapshot: this.runContext?.goalRecoverySnapshotProvider?.(),
      });
      if (options.abortSignal?.aborted || options.nestedStopped?.() || isToolDeniedByRunPolicy(runPolicy, executionToolName)
          || options.sessionLifecycle?.denied(executionToolName)
          || (readTarget && (typeof params.file_path !== 'string'
            || resolveCanonicalRunPath(resolveInputPath(params.file_path, this.executionCwd)) !== readTarget))
          || (options.subagentPolicy && !options.subagentPolicy.allowedTools.has(executionToolName))
          || ((options.nestedToolCall || options.hookChangedInput) && (isEmergencyStopActive()
            || resolveSessionPermissionMode(this.permissionModeOverride, effectiveSessionId, this.permissionModeOverrideIsInheritedCeiling) !== sessionPermissionMode
            || resolveUserRuleOutcomeForTool(effectiveSessionId, policyToolName, params, effectiveRunId).kind === 'denied'))) {
        executionLedger.complete('error', 'TOOL_AUTHORIZATION_REVOKED');
        await durableCheckpoint.complete(false);
        return { success: false, error: 'TOOL_AUTHORIZATION_REVOKED' };
      }
      executionStarted = true;
      options.turnTrace?.record('tool_execution_start', {
        toolCallId: options.currentToolCallId ?? executionId, toolName: executionToolName,
      });
      let rawResult: ToolExecutionResult;
      let settled = true;
      try {
        const delegatedResult = this.dispatchTool
          ? await this.dispatchTool(executionToolName, params, context, options)
          : null;
        rawResult = delegatedResult ?? await resolver.execute(executionToolName, params, context);
      } finally {
        if (executeNestedTool) settled = await executeNestedTool.finish();
      }
      if (!settled || (owner && options.abortSignal?.aborted)) {
        // A program's kernel commits one terminal state of its own and never returns a
        // value while a child is unfinished. Keep that state; only an unproven success
        // is replaced. Every other tool keeps the generic stop.
        rawResult = declaredProgram && !rawResult.success ? rawResult : { success: false, error: 'NESTED_CALL_STOPPED' };
      }
      // Written last, over anything the program's own result claims about itself.
      const programEvidence = executeNestedTool?.evidence();
      if (programEvidence) rawResult = { ...rawResult, metadata: { ...rawResult.metadata, programEvidence } };
      if (declaredProgram) {
        const programMeta = rawResult.metadata?.program as {
          terminal?: string;
          cancelled?: boolean;
          remainingOutputBytes?: number;
        } | undefined;
        const trust = executeNestedTool?.trust?.();
        const budgetBytes = options.remainingOutputBytes ?? programMeta?.remainingOutputBytes;
        const cancelled = Boolean(
          options.abortSignal?.aborted
          || programMeta?.cancelled === true,
        );
        const rawValue = rawResult.success
          ? (rawResult.result !== undefined
              ? rawResult.result
              : typeof rawResult.output === 'string'
                ? (() => {
                    try {
                      return JSON.parse(rawResult.output) as unknown;
                    } catch (parseErr) {
                      logger.debug('Program output is plain text rather than JSON', {
                        error: parseErr instanceof Error ? parseErr.message : String(parseErr),
                      });
                      return rawResult.output;
                    }
                  })()
                : undefined)
          : undefined;
        const programOutcome = buildProgramOutcome({
          ok: rawResult.success,
          rawValue,
          errorCode: typeof rawResult.metadata?.code === 'string' ? rawResult.metadata.code : rawResult.error,
          terminal: programMeta?.terminal,
          settled,
          cancelled,
          evidence: programEvidence,
          trust,
          scope: {
            sessionId: effectiveSessionId,
            principalId: resolveArchivePrincipal({ agentId: context.agentId, channelGuest: context.channelGuest }),
            workspace: this.runContext?.workspaceScope?.primaryRoot ?? this.writeWorkspaceRoot ?? this.runtimeWorkspace,
            permissionScope: resolveArchivePermissionScope({ toolScope: context.toolScope, channelGuest: context.channelGuest }),
          },
          budgetBytes,
          toolCallId: options.currentToolCallId,
          sourceMessageId: options.sourceMessageId,
          hostPaths: [this.runtimeWorkspace, this.executionCwd, this.workingDirectory],
        });
        rawResult = {
          ...rawResult,
          ...(rawResult.success && programOutcome.value !== undefined
            ? { output: JSON.stringify(programOutcome.value), result: programOutcome.value }
            : rawResult.success && programOutcome.delivery === 'unavailable'
              ? { output: JSON.stringify(programOutcome), result: programOutcome }
              : {}),
          metadata: {
            ...rawResult.metadata,
            programOutcome,
            ...(programOutcome.untrusted ? { memoryTainted: true } : {}),
            ...(programOutcome.redacted ? { redacted: true } : {}),
          },
        };
      }
      // 执行后摘要不分成败都补：Bash 先 `> f` 写了文件再非零退出时，摘要缺失会让
      // 回退拿 missing_post_write_digest（旧版快照）这个不对的原因披露本可恢复的文件。
      // 例外：后台启动的 Bash（run_in_background / 超时收养，bash.ts 的 meta.background）
      // 此刻返回，命令还在跑——现在补的只是执行前状态，之后发生的真实写入会拿它比对
      // 失败、被误标成人工编辑；不补，摘要留空，回退按 missing_post_write_digest
      // 如实披露该文件状态未知（ai-review Nit）。
      const detachedBackgroundStart = rawResult?.metadata?.background === true;
      if (!detachedBackgroundStart) {
        for (const fileCheckpoint of fileCheckpoints) {
          await getFileCheckpointService().finalizeCheckpointDigest(
            fileCheckpoint.checkpointId,
            fileCheckpoint.filePath,
          );
        }
      }
      const resultWithSurfaceProjection = ensureFailedToolResultError(
        executionToolName,
        await finalizeSurfaceAwareToolResult({
          toolName: executionToolName,
          arguments: params,
          result: rawResult,
          workingDirectory: this.runtimeWorkspace,
          conversationId: effectiveSessionId, runId: effectiveRunId, turnId: options.turnId, agentId: options.agentId,
          toolCallId: options.currentToolCallId || executionId, startedAt: startTime,
        }),
      );
      const result = writeIsolationMetadata
        ? {
          ...resultWithSurfaceProjection,
          metadata: {
            ...(resultWithSurfaceProjection.metadata ?? {}),
            writeIsolation: writeIsolationMetadata,
          },
        }
        : resultWithSurfaceProjection;
      const duration = Date.now() - startTime;

      logger.debug('Tool result', { toolName: executionToolName, success: result.success, error: result.error });
      logger.info('Tool execution completed', {
        toolName: executionToolName,
        success: result.success,
        durationMs: duration,
      });

      await completeArtifactLocatorGuardedWrite({
        success: result.success,
        toolName: executionToolName,
        arguments: params,
        workingDirectory: this.executionCwd,
        sessionId: effectiveSessionId,
        agentId: options.agentId,
        toolCallId: options.currentToolCallId,
      });

      if (result.success && writeIsolationScope) {
        if (writeIsolationScope.kind === 'file') {
          toolCache.invalidateForPath(writeIsolationScope.targetPath, toolCacheScope);
        } else {
          toolCache.invalidateForWorkspace(toolCacheScope);
        }
      }

      // Cache successful results for cacheable tools
      if (result.success && canUseToolCache && result.result !== undefined) {
        toolCache.set(
          executionToolName,
          params,
          result.result as import('../../shared/contract').ToolResult,
          toolCacheScope,
        );
        logger.debug('Cached result', { toolName: executionToolName });
      }

      // Audit logging
      if (this.auditEnabled) {
        const auditLogger = getAuditLogger();
        auditLogger.logToolUsage({
          sessionId: effectiveSessionId || 'unknown',
          toolName: executionToolName,
          input: sanitizeToolParams(omitMailBodyFromDiagnostics(executionToolName, params)),
          output: result.result ? truncateToolOutput(String(result.result)) : undefined,
          duration,
          success: result.success,
          error: result.error,
          securityFlags: commandValidation?.securityFlags,
          riskLevel: commandValidation?.riskLevel,
          metadata: {
            ...sandboxAuditMetadata(result.metadata),
            ...(pluginId ? { pluginId } : {}),
          },
        });
      }

      if (parkedReuseNotice && result.success && executionToolName === 'mail_draft') await publishParkedReuseNotice({ sessionId: effectiveSessionId, runId: effectiveRunId, toolCallId: options.currentToolCallId });
      executionLedger.complete(result.success ? 'success' : 'error', result.error);
      await durableCheckpoint.complete(result.success);
      if (result.success) {
        await recordGrantedMemoryWritePointer({
          toolName: executionToolName,
          params,
          workingDirectory: this.executionCwd,
          authorization: directiveMemoryAuthorization,
        });
      }
      return { ...appendUserEditedArgsNote(result, params, userEditedKeys), metadata: { ...result.metadata, executionStarted, ...(userApproved ? { userApproved: true } : {}) } };
    } catch (error) {
      if (error instanceof EnvBlockedError) {
        error.approvedCallArgs = (userApproved || inToolUserApproved) && canRecordParkedCallApproval(executionToolName, error.class) ? params : undefined;
        throw error;
      }
      const duration = Date.now() - startTime;
      logger.error('Tool threw error', error, { toolName: executionToolName });
      executionLedger.complete('error', error instanceof Error ? error.message : 'Unknown error');

      // Audit logging for errors
      if (this.auditEnabled) {
        const auditLogger = getAuditLogger();
        auditLogger.logToolUsage({
          sessionId: effectiveSessionId || 'unknown',
          toolName: executionToolName,
          input: sanitizeToolParams(omitMailBodyFromDiagnostics(executionToolName, params)),
          duration,
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          securityFlags: commandValidation?.securityFlags,
          riskLevel: commandValidation?.riskLevel,
          metadata: pluginId ? { pluginId } : undefined,
        });
      }

      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        metadata: { executionStarted },
      };
    } finally {
      releaseWriteIsolation?.();
    }
    } finally {
      clearInterval(recheck);
      if (mutationActorId) {
        for (const target of acquiredMutationTargets.reverse()) {
          mutationLockManager.release(mutationActorId, target);
        }
      }
    }
  }

  private get permissionRequestBuilderContext(): PermissionRequestBuilderContext {
    return {
      runContext: this.runContext,
      executionCwd: this.executionCwd,
      runtimeWorkspace: this.runtimeWorkspace,
    };
  }

  private buildPermissionRequest(
    tool: ToolDefinition,
    params: Record<string, unknown>,
    commandValidation?: ValidationResult,
    commandRiskOverride?: ValidationResult['riskLevel'] | 'unknown',
    sessionId?: string,
  ): PermissionRequestData {
    return buildPermissionRequest(
      this.permissionRequestBuilderContext,
      tool,
      params,
      commandValidation,
      commandRiskOverride,
      sessionId,
    );
  }

  /**
   * 写文件类操作的结构化原因码：仅当目标在工作区之外时归类为 FileWriteOutsideWorkspace，
   * 工作区内写入返回 undefined（boundary 文案已足够，避免误标“工作区外”）。
   */
  private fileWriteReasonCode(rawPath: unknown): PermissionRequestReason | undefined {
    return fileWriteReasonCode(this.permissionRequestBuilderContext, rawPath);
  }

  private getFileBoundaryId(rawPath: unknown, isWrite: boolean): PermissionBoundaryId {
    return getFileBoundaryId(this.permissionRequestBuilderContext, rawPath, isWrite);
  }

  private get executionCwd(): string {
    return this.runContext?.cwd ?? this.workingDirectory;
  }

  private get runtimeWorkspace(): string {
    return this.runContext?.workspace ?? this.workingDirectory;
  }

  private get writeWorkspaceRoot(): string | undefined {
    if (this.runContext) {
      return this.runContext.workspaceScope?.primaryRoot;
    }
    // 无 runContext 的基座 executor：workingDirectory 仍可当写边界（前台 IPC run
    // 继承会话项目目录，竞品一致），但必须过与 delegate_task 前置预检 / createRunContext
    // 同一份宽度校验——否则 $HOME / 数据目录 / 祖先路径（/Users、/）也会被当项目边界
    // 无审批自动放行（安全单 2026-08-09：语音后台 run 把 $HOME 写入判 W1）。判据只此一份，
    // 不在消费端另造（workspaceAuthority.ts 的注释即禁第二份）。
    return resolveBackgroundWorkspaceAuthority({ workspace: this.workingDirectory })?.primaryRoot;
  }

  private bindRunScopedParams(
    toolName: string,
    params: Record<string, unknown>,
  ): { params: Record<string, unknown> } | { error: string } {
    if (!this.runContext || !isBashToolName(toolName)) {
      return { params };
    }

    const requestedDirectory = params.working_directory;
    if (typeof requestedDirectory !== 'string' || !requestedDirectory.trim()) {
      return { params };
    }

    const candidate = nodePath.isAbsolute(requestedDirectory)
      ? nodePath.resolve(requestedDirectory)
      : nodePath.resolve(this.executionCwd, requestedDirectory);
    if (
      this.runContext.workspaceScope
      && !resolveWorkspacePath(this.runContext.workspaceScope, candidate, 'read')
    ) {
      return {
        error: `Run ${this.runContext.runId} cannot execute outside workspace Project Sources: ${candidate}`,
      };
    }

    return {
      params: {
        ...params,
        working_directory: candidate,
      },
    };
  }

  /**
   * 检查工具是否预授权（Skill 系统支持）
   *
   * 支持以下匹配模式：
   * 1. 精确匹配：工具名完全相等（如 "bash", "read_file"）
   * 2. 通配符匹配：Bash(prefix:*) 格式，匹配以指定前缀开头的命令
   *    例如：Bash(git:*) 匹配所有以 "git" 开头的 bash 命令
   *
   * @param toolName - 工具名称
   * @param params - 工具参数
   * @param preApprovedTools - 预授权工具集合
   * @returns 是否预授权
   */
  /**
   * GAP-002: 按工具类型路由到 PolicyEnforcer 对应的检查方法。
   * 返回第一个命中的 deny；全部通过返回 { allowed: true }。
   */
  private checkAgainstPolicy(
    enforcer: PolicyEnforcer,
    executionToolName: string,
    policyToolName: string,
    params: Record<string, unknown>,
    toolDef: ToolDefinition,
  ): PolicyCheckResult {
    // 1. 工具禁用清单（所有工具）
    const toolCheck = enforcer.checkTool(executionToolName);
    if (!toolCheck.allowed) return toolCheck;

    // 2. Shell 命令规则（denied_commands 正则 / allowed_command_prefixes / allow_shell）
    if (isBashToolName(policyToolName) && typeof params.command === 'string') {
      const commandCheck = enforcer.checkCommand(params.command);
      if (!commandCheck.allowed) return commandCheck;
    }

    // 3. 文件路径规则（denied_paths / denied_file_patterns / writable_paths）
    const filePath = typeof params.file_path === 'string'
      ? params.file_path
      : typeof params.path === 'string'
        ? params.path
        : undefined;
    if (filePath && (toolDef.permissionLevel === 'read' || toolDef.permissionLevel === 'write')) {
      const unresolvedPolicyPath = nodePath.isAbsolute(filePath) || filePath === '~' || filePath.startsWith('~/')
        ? filePath
        : nodePath.resolve(this.executionCwd, filePath);
      const policyPath = filePath === '~' || filePath.startsWith('~/')
        ? filePath
        : resolveCanonicalRunPath(unresolvedPolicyPath);
      const fileCheck = enforcer.checkFilePath(policyPath, toolDef.permissionLevel);
      if (!fileCheck.allowed) return fileCheck;
    }

    // 4. 网络域名白名单
    if (toolDef.permissionLevel === 'network' && typeof params.url === 'string') {
      const networkCheck = enforcer.checkNetwork(params.url);
      if (!networkCheck.allowed) return networkCheck;
    }

    return { allowed: true };
  }

}
