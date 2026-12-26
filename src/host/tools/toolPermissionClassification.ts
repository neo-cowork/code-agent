// ============================================================================
// 工具权限分类解析（从 toolExecutor.execute 收拢，god-file debt 门：>1000 有效行）
// ============================================================================

import { BROWSER_TIMEOUTS } from '../../shared/constants/timeouts';
import { withTimeout } from '../services/infra/timeoutController';
import { EXCEL_READ_ACTIONS } from '../../shared/constants/excelActions';
import { classifyPermission, type ClassificationContext, type ClassificationResult } from './permissionClassifier';
import type { DirectiveMemoryClassifierAuthorization } from '../memory/directiveMemoryOutsideWriteExemption';
import { enforceWriteFenceObligation } from '../sandbox/writeFence';
import { fullAccessConfirmationReason } from './fileWriteClassification';
import { isExternalSideEffectTool, mustAskUnderAcceptEdits } from './externalSideEffect';
import { createTraceStep } from '../security/decisionTraceBuilder';
import {
  getPermissionModeManager,
  permissionModeAutoApproves,
  type PermissionMode,
} from '../permissions/modes';
import { moreRestrictivePermissionMode } from '../permissions/permissionModeOrdering';
import { resolveEffectiveSessionMode } from '../permissions/runPolicySnapshot';
import {
  createHostReason,
  HostReasonCode,
  permissionReasonText,
  type HostReasonPayload,
  type PermissionDenialSource,
} from '../../shared/contract/permission';
import {
  getStrictBrowserComputerActionCatalogForArgs,
  normalizeBrowserComputerCatalogToolName,
} from '../../shared/utils/browserComputerActionCatalog';
import type { SkillSource } from '../../shared/contract/agentSkill';
import { classifyShellDesktopAutomation, classifyUserBrowserTabAccess } from '../permissions/shellDesktopAutomation';
import {
  matchBrowserSubmitClickLabel,
  matchesBrowserSubmitFallbackText,
} from '../permissions/browserSubmitClickPolicy';
import { isBashToolName } from './toolNames';
import type { BrowserService } from '../services/infra/browserService';
import { browserActivationKey } from '../services/infra/browser/browserSubmitClickProbe';
import { createLogger } from '../services/infra/logger';
import * as os from 'os';
import * as path from 'path';
import { compileReadOnlyProbePlan } from '../security/readOnlyProbePlan';
import { authorizeProbePath } from '../security/readOnlyProbeExecutor';

/** Successful authorized probes return before classification. A fallback must not
 * turn a cd to a single authorized path into authority to read its whole subtree.
 * Keep this at the effective tool boundary: the syntax classifier alone has no
 * session/attachment authority and is also used outside actual tool execution.
 */
function probeChangesReadRoot(command: unknown, workingDirectory: string, workspaceRoot?: string): boolean {
  if (typeof command !== 'string') return false;
  const plan = compileReadOnlyProbePlan(command, { homeDir: os.homedir(), platform: process.platform });
  if (!plan) return false;
  const auth = { workingDirectory, workspaceRoot, homeDir: os.homedir(), userTexts: [], attachmentPaths: [] };
  let directory = workingDirectory;
  let outside = false;
  for (const step of plan.steps) {
    // `when` 是 `if` 的分支语句：条件本身读一次路径，分支里的命令照样要看
    for (const cmd of step.cmd.kind === 'when' ? [step.cmd.test, step.cmd.cmd] : [step.cmd]) {
      if (cmd.kind === 'cd') {
        directory = path.resolve(directory, cmd.path);
        // Conditional cd steps may be skipped. Once a branch can leave the roots,
        // a later syntactic cd cannot prove that every read has returned inside.
        outside ||= authorizeProbePath(directory, auth) === null;
      } else if (outside && ['file-read', 'file-loop', 'ls', 'xattr', 'test', 'stat', 'python'].includes(cmd.kind)) {
        return true;
      }
    }
  }
  return false;
}

type ToolPermissionLevel = Parameters<typeof permissionModeAutoApproves>[1];

interface PermissionedToolShape {
  requiresPermission: boolean;
  permissionLevel: ToolPermissionLevel;
  readOnly?: boolean;
}

/**
 * 会话有效权限档：subagent 走父子收缩后的 override（禁止回读父会话档扩权），
 * 主 agent 走会话档单一真源。
 * 继承自父级的 override 是权限上限，与 run 有效视图取严：子级不能扩权，父 run
 * 结束后仍能观察会话收紧。独立 override 保持原语义，只叠加动态限流钳制。
 * N-PERM-POLICYVERSION E1：主 agent 分支改读 run 有效视图——外部来源的档位放宽
 * 对已开始的 run 冻结在起点，收紧与用户 UI 放宽仍立即生效。
 */
export function resolveSessionPermissionMode(
  override: PermissionMode | undefined,
  sessionId?: string,
  overrideIsInheritedCeiling = false,
): PermissionMode {
  if (override !== undefined) {
    if (overrideIsInheritedCeiling) {
      return moreRestrictivePermissionMode(override, resolveEffectiveSessionMode(sessionId));
    }
    return getPermissionModeManager().clampForRateLimit(override, sessionId);
  }
  return resolveEffectiveSessionMode(sessionId);
}

/**
 * B1 第 4 档「只读探索」（readOnly）：读/列/搜类工具直通，写文件和执行命令
 * 一律走用户确认——预授权 / 安全命令白名单 / lenient / classifier 自动放行全部失效。
 * network 档（审出 HIGH）：只读联网（webSearch/webFetch、显式 readOnlyHint 的 MCP）
 * 保持直通；未声明只读的 network 工具（httpRequest/jira、无 annotations 的 MCP 兜底）
 * 视同变更类，readOnly 下与写入/执行同等强制确认。
 */
export function readOnlyForcesConfirmationFor(
  mode: PermissionMode,
  toolDef: PermissionedToolShape,
): boolean {
  return toolDef.requiresPermission
    && mode === 'readOnly'
    && (toolDef.permissionLevel === 'write'
      || toolDef.permissionLevel === 'execute'
      || (toolDef.permissionLevel === 'network' && toolDef.readOnly !== true));
}

/**
 * 只读探索档（审出 MED）：无审批 UI 的运行环境（CLI run/batch 非交互模式，见
 * `src/cli/permissionPolicy.ts` 的 createCLIPermissionHandler）对 forceConfirm 请求
 * 自动拒绝（fail-closed）。泛用的 "Permission denied by user" 在该路径是误导——
 * 给模型可转述的真实原因与出路。
 *
 * 曾经有一条 `isLiveVoiceClamp` 文案分支：通话态被钳到 readOnly 时，「请切换会话权限档」
 * 是假话（档是通话钳的，切了也没用）。**2026-07-29 通话态不再钳档之后这条分支就死了**——
 * 通话中还处在 readOnly 只有一种可能：用户自己选的。那时「切换会话权限档」恰恰是真话，
 * 也是他唯一该听的建议。留着一条永远走不到、且内容已经变假的分支，比没有更糟。
 */
export function readOnlyDenialError(toolName: string): HostReasonPayload {
  const modelText = `只读探索模式：${toolName} 未获用户确认而被拦截（无审批界面的运行环境会自动拒绝）。如需执行该操作，请切换会话权限档后重试。`;
  return createHostReason(HostReasonCode.PermissionReadOnlyConfirmationRequired, modelText, { toolName });
}

/**
 * 分类器**抛错**（≠ 判 ask）回退人工审批时写进 decisionTrace 的 rule 名。
 * 单独一个常量是为了让「故障回退」与「正常判 ask」在账本里天然可区分。
 */
export const CLASSIFIER_ERROR_TRACE_RULE = 'classifier_error';
/**
 * forcePermissionHandler（run-scoped / eval scripted 处理器）把分类器本会自动放行的调用也送去处理器时
 * 写进 decisionTrace 的 rule 名。eval 靠它区分「处理器被叫」与「产品会真弹卡」。
 */
export const INJECTED_PERMISSION_HANDLER_TRACE_RULE = 'injected_permission_handler';
const BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE = 'browser_computer_consequence';
const BROWSER_COMPUTER_HIGH_RISK_BLOCKED_CODE = 'BROWSER_COMPUTER_HIGH_RISK_BLOCKED';
const logger = createLogger('ToolPermissionClassification');
const SUBMIT_SELECTOR_PATTERN = /\[\s*type\s*=\s*["']?(?:submit|image)(?:["']|\s*\])/iu;
type BrowserSubmitProbe = Pick<BrowserService, 'probeSubmitClick'>;
type BrowserSubmitProbeResolver = () => BrowserSubmitProbe | undefined | Promise<BrowserSubmitProbe | undefined>;

function browserConsequenceDecision(
  entry: { tool: string; action: string },
  decision: 'approve' | 'ask',
  reason: string,
  startedAt: number,
): ClassificationResult {
  return {
    decision,
    reason,
    hostReason: createHostReason(
      decision === 'approve'
        ? HostReasonCode.PermissionClassifierAllowed
        : HostReasonCode.PermissionClassifierConfirmationRequired,
      reason,
      { toolName: entry.tool },
    ),
    confidence: 1,
    cached: false,
    traceStep: createTraceStep(
      'permission_classifier',
      BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
      decision === 'approve' ? 'allow' : 'ask',
      reason,
      startedAt,
    ),
  };
}

/** An ask whose card the renderer picks by `code`; the trace step carries the same payload. */
function browserCodedAsk(
  entry: { tool: string },
  code: HostReasonCode,
  reason: string,
  metadata: NonNullable<HostReasonPayload['metadata']>,
  startedAt: number,
): ClassificationResult {
  const hostReason = createHostReason(code, reason, { toolName: entry.tool, ...metadata });
  return {
    decision: 'ask',
    reason,
    hostReason,
    confidence: 1,
    cached: false,
    traceStep: createTraceStep(
      'permission_classifier',
      BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
      'ask',
      hostReason,
      startedAt,
    ),
  };
}

function browserKeySubmitAsk(
  entry: { tool: string; action: string },
  submit: { method: string; site: string | null; crossOrigin: boolean } | null,
  startedAt: number,
): ClassificationResult {
  const reason = submit
    ? `Browser key press submits a form (${submit.method} to ${submit.site ?? 'unknown'}${submit.crossOrigin ? ', cross-origin' : ''}) and requires confirmation: ${entry.tool}.${entry.action}`
    : `Neo could not confirm whether this browser key press submits a form, so it requires confirmation: ${entry.tool}.${entry.action}`;
  return browserCodedAsk(entry, HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired, reason, {
    ...(submit?.site ? { site: submit.site, method: submit.method, crossOrigin: submit.crossOrigin } : {}),
  }, startedAt);
}

function clickArgsLookLikeSubmit(params: Record<string, unknown>): boolean {
  const candidates = [params.text, params.selector];
  if (params.targetRef && typeof params.targetRef === 'object' && !Array.isArray(params.targetRef)) {
    const targetRef = params.targetRef as Record<string, unknown>;
    candidates.push(targetRef.name, targetRef.textHint, targetRef.selector);
  }
  return candidates.some((value) => typeof value === 'string' && (
    matchesBrowserSubmitFallbackText(value)
      || (value === params.selector && SUBMIT_SELECTOR_PATTERN.test(value))
  ));
}

async function classifyBrowserComputerConsequence(
  toolName: string,
  params: Record<string, unknown>,
  startedAt: number,
  browserSubmitProbe?: BrowserSubmitProbeResolver,
  onFormSubmitAsk?: (controlLabel?: string) => void,
): Promise<ClassificationResult | null> {
  const catalogTool = normalizeBrowserComputerCatalogToolName(toolName);
  if (!catalogTool) return null;
  const entry = getStrictBrowserComputerActionCatalogForArgs({
    toolName: catalogTool,
    arguments: params,
  });
  if (!entry) {
    const reason = `Browser/computer action is not registered in the consequence catalog: ${catalogTool}`;
    return {
      decision: 'deny',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionUnregisteredActionBlocked,
        reason,
        { toolName: catalogTool },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep(
        'permission_classifier',
        BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
        'deny',
        reason,
        startedAt,
      ),
    };
  }
  if (entry.consequence === 'high_risk') {
    const reason = `High-risk browser/computer action is blocked by policy: ${entry.tool}.${entry.action}`;
    return {
      decision: 'deny',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionHighRiskActionBlocked,
        reason,
        { toolName: entry.tool },
      ),
      confidence: 1,
      cached: false,
      errorCode: BROWSER_COMPUTER_HIGH_RISK_BLOCKED_CODE,
      traceStep: createTraceStep(
        'permission_classifier',
        BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
        'deny',
        reason,
        startedAt,
      ),
    };
  }
  // Enter and Space activate whatever holds focus, so they follow the same rules as a click on it.
  // The user's own Chrome (relay) has no managed page to read and keeps its current behaviour.
  const byKey = entry.action === 'press_key'
    && params.engine !== 'relay'
    && browserActivationKey(params.key) !== null;
  if (
    entry.tool === 'browser_action'
    && (entry.action === 'click' || entry.action === 'click_text' || byKey)
  ) {
    let expired = false;
    const lookup = async (): ReturnType<BrowserService['probeSubmitClick']> => {
      try {
        const service = browserSubmitProbe
          ? await browserSubmitProbe()
          : (await import('../services/infra/browserService')).browserService;
        if (!service || expired) return { status: 'unknown', cause: 'No browser page to probe' };
        return await service.probeSubmitClick(params);
      } catch (error) {
        return { status: 'unknown', cause: error instanceof Error ? error.message : String(error) };
      }
    };
    let probe: Awaited<ReturnType<BrowserService['probeSubmitClick']>>;
    try {
      probe = await withTimeout(lookup(), BROWSER_TIMEOUTS.APPROVAL_SUBMIT_PROBE);
    } catch {
      expired = true;
      const heuristicMatched = clickArgsLookLikeSubmit(params);
      logger.warn('Browser click submit probe timed out', {
        action: entry.action, failureKind: 'timeout', heuristicMatched,
      });
      if (heuristicMatched || byKey) onFormSubmitAsk?.();
      if (byKey) return browserKeySubmitAsk(entry, null, startedAt);
      const reason = 'The page did not respond, so Neo could not confirm whether this click submits a form.';
      return browserConsequenceDecision(entry, 'ask', reason, startedAt);
    }
    let matchedLabel = probe.status === 'known' && !probe.isNonSubmittingControl
      ? matchBrowserSubmitClickLabel(probe.visibleText, probe.ariaLabel)
        ?? probe.formButtonLabels?.find((label) => matchBrowserSubmitClickLabel(label))
      : null;
    // click_text goes by its text; a selector or reference sent along makes the intent unclear,
    // so the wider words used for unreadable targets still ask.
    if (
      probe.status === 'known' && !matchedLabel
      && entry.action === 'click_text' && (params.selector || params.targetRef)
      && clickArgsLookLikeSubmit(params)
    ) {
      matchedLabel = probe.controlLabel ?? String(params.text);
    }
    if (probe.status === 'known' && probe.isSubmit) {
      const method = probe.method || 'GET';
      const targetHost = probe.targetHost || 'unknown';
      const alwaysAsks = method !== 'GET' || probe.actionCrossOrigin;
      if (alwaysAsks || matchedLabel) {
        onFormSubmitAsk?.(alwaysAsks ? probe.controlLabel : matchedLabel ?? undefined);
        if (byKey) {
          return browserKeySubmitAsk(
            entry,
            { method, site: probe.targetHost, crossOrigin: probe.actionCrossOrigin },
            startedAt,
          );
        }
        const crossOrigin = probe.actionCrossOrigin ? ', cross-origin' : '';
        const reason = `Browser click submits a form (${method} to ${targetHost}${crossOrigin}) and requires confirmation: ${entry.tool}.${entry.action}`;
        return browserConsequenceDecision(entry, 'ask', reason, startedAt);
      }
      const reason = `Browser ${byKey ? 'key press' : 'click'} submits a same-origin GET form to ${targetHost}; no confirmation required: ${entry.tool}.${entry.action}`;
      return browserConsequenceDecision(entry, 'approve', reason, startedAt);
    }
    if (probe.status === 'known' && matchedLabel) {
      const site = probe.pageHost?.trim() || null;
      // Stored with the decision, so the page's own text stays out of it; the card shows the label.
      const reason = `Browser ${byKey ? 'key press activates' : 'click targets'} a submit/publish control on ${site ?? 'a page whose host could not be confirmed'} and requires confirmation: ${entry.tool}.${entry.action}`;
      onFormSubmitAsk?.(matchedLabel);
      return browserCodedAsk(
        entry,
        HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
        reason,
        site ? { site } : {},
        startedAt,
      );
    }
    if (probe.status === 'unknown') {
      const snapshotLabel = probe.snapshotLabels?.find(matchesBrowserSubmitFallbackText);
      const heuristicMatched = Boolean(snapshotLabel) || clickArgsLookLikeSubmit(params);
      logger.warn('Browser click submit probe unavailable; applying argument heuristic', {
        action: entry.action,
        failureKind: 'error',
        cause: probe.cause,
        heuristicMatched,
      });
      // A key press carries no label to fall back on. Without an open page nothing holds focus either.
      if (byKey && probe.focusUnreadable) {
        onFormSubmitAsk?.();
        return browserKeySubmitAsk(entry, null, startedAt);
      }
      if (heuristicMatched && !byKey) {
        const reason = `Browser click may submit a form (target host unknown; live-target probe unavailable) and requires confirmation: ${entry.tool}.${entry.action}`;
        onFormSubmitAsk?.(snapshotLabel);
        return browserConsequenceDecision(entry, 'ask', reason, startedAt);
      }
    }
  }
  const decision = entry.consequence === 'external_side_effect' ? 'ask' : 'approve';
  const reason = decision === 'ask'
    ? `Browser/computer action changes external state and requires confirmation: ${entry.tool}.${entry.action}`
    : `Browser/computer action has no external side effect: ${entry.tool}.${entry.action}`;
  return browserConsequenceDecision(entry, decision, reason, startedAt);
}

/**
 * Skill pre-approval may skip ordinary confirmation, but it must still enter the
 * classifier for consequence-catalog hard denies. Keep this predicate narrower
 * than the full consequence classification so external-side-effect `ask` actions
 * remain eligible for pre-approval.
 */
export function browserComputerConsequenceForcesClassification(
  toolName: string,
  params: Record<string, unknown>,
): boolean {
  const catalogTool = normalizeBrowserComputerCatalogToolName(toolName);
  if (!catalogTool) return false;
  const entry = getStrictBrowserComputerActionCatalogForArgs({
    toolName: catalogTool,
    arguments: params,
  });
  return !entry || entry.consequence === 'high_risk';
}

/**
 * 拒绝文案的唯一来源。**这段文本有两个受众**：模型（会据此向用户转述）和审计日志。
 * 泛用的 "Permission denied by user" 在机器自动拒的路径上是**假话**——用户什么都没看见，
 * 模型却会告诉他「你拒绝了」。每种 denialSource 必须给出真实原因 + 可执行的出路。
 */
export function permissionDenialError(
  toolName: string,
  source: PermissionDenialSource,
  app?: { name: string } | null,
): HostReasonPayload {
  const metadata = { toolName };
  switch (source) {
    case 'user': {
      const name = app?.name?.trim();
      const modelText = name
        ? `Permission denied by user: access to ${name} was denied. Do not retry operating ${name} in this task unless the user asks.`
        : 'Permission denied by user.';
      const guidance = userDenialGuidance;
      return createHostReason(HostReasonCode.PermissionDeniedByUser, `${modelText} ${guidance}`, metadata);
    }
    case 'goal-sticky-host':
      return userDeniedGoalStickyError(toolName);
    case 'no-approval-ui':
      return createHostReason(
        HostReasonCode.PermissionDeniedNoApprovalUi,
        `${toolName} 没有执行。这一步需要用户本人确认，但这次无法显示确认卡，用户没有看到确认请求。`
          + '重试同一个操作会得到相同结果，不要重试。'
          + '请打开 Neo 的对话窗口再说一次，确认卡出现时点「确认」。'
          + '（给模型：可以继续用无需确认的只读操作。向用户说明原因和下一步，不要提及技术参数、命令行或运行环境名称。）',
        metadata,
      );
    case 'timeout':
      return createHostReason(HostReasonCode.PermissionDeniedTimeout, `${toolName} 被自动拒绝：审批请求超时未获批准，请重新发起需要审批的操作。`, metadata);
    case 'cancelled':
      return createHostReason(HostReasonCode.PermissionDeniedCancelled, `${toolName} 被自动拒绝：本次运行已被取消（或有新消息到达），挂起的审批被统一解除。`, metadata);
    case 'fail-closed':
      return createHostReason(HostReasonCode.PermissionDeniedFailClosed, `${toolName} 被自动拒绝：审批链路依赖不可用，按安全侧默认拒绝（fail-closed），并非用户拒绝。`, metadata);
    case 'scripted':
      return createHostReason(HostReasonCode.PermissionDeniedScripted, `${toolName} 被评测脚本自动拒绝：当前为 scripted approval eval 模式，并非用户拒绝。`, metadata);
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
}

/** 无法可靠解析的 shell 命令不能靠审批放行；重复指纹由会话运行时在发事件前拦住。 */
export function commandAnalysisDenialError(toolName: string): HostReasonPayload {
  const modelText = `${toolName} 被自动拒绝：命令无法可靠拆词或含静态不可解析的 shell 构造，`
    + '按安全侧默认拒绝（fail-closed）。该命令不能从当前会话审批放行。'
    + ' Two allowed continuations:'
    + ' (A) rewrite it as plain simple commands — no command substitution, heredoc, process substitution,'
    + ' unterminated quote or exotic expansion; split the work into several Bash calls and prefer read-only forms.'
    + ' (B) If it truly cannot be expressed that way, stop: report the intent, the exact command and why it was blocked'
    + ' in your next message (or via AskUserQuestion if it exists in your tool list) and do not retry it.';
  return createHostReason(HostReasonCode.PermissionCommandAnalysisFailed, modelText, { toolName });
}

/**
 * 同一规范化命令在本会话第二次及之后被拒（COMMAND_ANALYSIS_DENY 的 sticky 分支）：
 * 不换措辞原地重试——停手挂起，给摘要后改做无关工作或结束本轮询问用户。
 */
export function commandAnalysisRepeatDenialError(toolName: string): HostReasonPayload {
  const modelText = `${toolName} was denied again: this same normalized command was already denied in this session`
    + ' and cannot be approved from the current session.'
    + ' Do not retry it or trivial rewordings — park it.'
    + ' Write a 3-5 line summary (goal, command, why blocked, what was already tried),'
    + ' then continue only with independent work or end the turn by asking the user.';
  return createHostReason(HostReasonCode.PermissionCommandAnalysisFailed, modelText, { toolName });
}

/**
 * ADR-067 D3：peer 消息触发的写/执行在无人值守会话 fail-closed——无人值守没有
 * 当场裁决的人，机器转述的请求不许静默放行（与 ADR-066 D3 新域名卡同一语义），
 * 也不进停车挂起（B2 停车是给用户本人指令链的异步裁决，peer 转述不在其列）。
 */
export function peerOriginUnattendedDenialError(toolName: string, senderAgentId?: string): HostReasonPayload {
  const sender = senderAgentId ?? 'unknown';
  const modelText = `${toolName} 被自动拒绝：本次操作由 agent ${sender} 的消息触发，`
    + '而当前是无人值守会话——peer 转述的写入/执行一律 fail-closed 拒绝（bypassPermissions 不豁免），'
    + '用户并未看到审批请求。重试同一个操作会得到相同结果，不要重试。'
    + '出路：请用户本人在交互会话中直接发起该操作。';
  return createHostReason(
    HostReasonCode.PermissionDeniedPeerOriginUnattended,
    modelText,
    { toolName, senderAgentId: sender },
  );
}

/**
 * ADR-067 D4：权限洗白 BLOCK——同一动作指纹在本会话刚被人拒绝（ask-denied），
 * 换 agent 以 peer 消息转述同一动作，一律不执行。无人值守/bypass 同向（fail-closed）。
 * 用户本人重试不走本文案（那是 launder-retry 的 ask 降档，不是 BLOCK）。
 */
export function peermsgLaunderDenialError(
  toolName: string,
  senderAgentId?: string,
  deniedSummary?: string,
): HostReasonPayload {
  const sender = senderAgentId ?? 'unknown';
  const prior = deniedSummary ? `（此前被拒的动作：${deniedSummary}）` : '';
  const modelText = `${toolName} 被自动拒绝：同一动作${prior}在本会话刚被拒绝过，`
    + `本次由 agent ${sender} 的消息转述——这是权限洗白，一律拦截（无人值守/bypass 同向），`
    + '并非用户本次拒绝了新请求。重试结果相同，不要重试、不要换措辞再求。'
    + '出路：请用户本人在交互会话中直接发起并确认该操作。';
  return createHostReason(
    HostReasonCode.PermissionDeniedPeermsgLaunder,
    modelText,
    { toolName, senderAgentId: sender },
  );
}

/**
 * ADR-067 D4 sticky：同一用户消息内，真人刚拒绝过的同指纹动作不再二次出卡。
 * 判据四条全中才 sticky：登记是真人拒的（byUser）、本轮无 peer 来源、
 * 两侧 user 消息 id 都在且相同。下一条用户消息（含渠道入站消息）id 即不同，
 * 恢复正常出卡；缺 id（旧调用方）与非真人拒绝（超时/fail-closed/机器）照旧 ask。
 */
export function isStickyUserDenial(
  priorDenial: { byUser?: boolean; userMessageId?: string } | undefined,
  input: { peerOriginForcesConfirmation: boolean; sourceMessageId?: string },
): boolean {
  return Boolean(
    priorDenial?.byUser
      && priorDenial.userMessageId
      && input.sourceMessageId
      && priorDenial.userMessageId === input.sourceMessageId
      && !input.peerOriginForcesConfirmation,
  );
}

/** Model-facing guidance shared with live denials and parked recovery. */
export const userDenialGuidance =
  'The user just declined this kind of action. Do not request approval for the same goal again '
  + 'by rewording it or changing the command or arguments. End this turn now with exactly one short final '
  + 'sentence: state that the declined action was not performed and, if anything was completed earlier '
  + 'in this turn, mention it in the same sentence. Do not add a second sentence, a list, or an offer to continue. '
  + 'Do not claim that nothing was changed. Do not ask a question or call a question tool. '
  + 'For unattended, scheduled or background runs, state in one final sentence that the action '
  + 'was declined and skipped. '
  + 'Wait for a new user message before requesting approval for this kind of action again.';

function stickySkipModelText(toolName: string, deniedSummary?: string): string {
  const prior = deniedSummary ? ` (${deniedSummary})` : '';
  return `${toolName} was skipped automatically because the user declined a similar action earlier${prior}. `
    + 'The user was not asked again. In any report, count this skip as part of that one earlier decline. '
    + userDenialGuidance;
}

export function userDeniedStickyError(toolName: string, deniedSummary?: string): HostReasonPayload {
  return createHostReason(HostReasonCode.PermissionSkippedAfterUserDenial,
    stickySkipModelText(toolName, deniedSummary), { toolName });
}

export function userDeniedGoalStickyError(toolName: string): HostReasonPayload {
  return createHostReason(HostReasonCode.PermissionSkippedAfterUserDenial,
    stickySkipModelText(toolName), { toolName });
}

/**
 * 权限分类三分支解析 + 档位改写：
 * 1. 走 classifier（shell-desktop-automation → browser/computer consequence → classifyPermission）：
 *    硬 deny（危险命令 / deny 规则）保持原判——skill 边界不能把 deny 洗成可批卡
 *    （与 toolExecutor 的「Protected write means "cannot auto-approve", not "skip the
 *    classifier"」同一不变量）；
 * 2. 非 deny 且 policy always_confirm → 在档位改写之前直接返回 policy ask；
 * 3. 非 deny 且 skill 边界违规 → 边界 ask 在档位改写之前直接返回（例外 ADR-092：
 *    完全访问档下内置 skill 的边界违规不 ask，落入正常分类的其余档位改写），
 *    档位免确认因此无法把边界 ask 升回 approve；
 * 4. readOnly 档 / 解析不出的写目标+路径 deny：只把 classifier 的 approve 降级为 ask
 *    （deny 保持原判，危险命令不弱化）；
 * 5. B1 档位免确认（审出 MED：bypass/acceptEdits 曾在主判定链零消费、纯虚标）：
 *    bypassPermissions=写入+执行免确认，acceptEdits=仅文件编辑类写入免确认（出站/进程类仍 ask）——只把 ask 升级为
 *    approve，deny / exec-policy forbidden / policy always_confirm / skill 边界 /
 *    前置 validateCommand 硬毙全部照常生效。
 */
/** Forward only the exact classifier-approved input. A terminal handler's
 * separate dangerous request supplies a reason and cannot consume this approval. */
export function fullAccessTerminalClassifierApproval(
  mode: PermissionMode,
  toolName: string,
  args: Record<string, unknown>,
) {
  return mode === 'bypassPermissions' && toolName === 'terminal_write'
    ? { toolName, args }
    : undefined;
}

export async function resolveToolPermissionClassification(input: {
  executionToolName: string;
  sessionId?: string;
  toolDefinition?: ClassificationContext['toolDefinition'];
  policyToolName: string;
  params: Parameters<typeof classifyPermission>[1];
  policyForcesConfirmation: boolean;
  unresolvedWriteTargetForcesAsk?: boolean;
  boundaryViolation: { skillName: string; allowedTools: readonly string[]; source?: SkillSource } | undefined;
  workingDirectory: string;
  workspaceRoot?: string;
  permissionLevel: ToolPermissionLevel;
  permStartTime: number;
  readOnlyForcesConfirmation: boolean;
  sessionPermissionMode: PermissionMode;
  /** Null means the executor checked before its shortcuts and found no retained confirmation. */
  fullAccessReason?: ReturnType<typeof fullAccessConfirmationReason> | null;
  /**
   * ADR-067 D3：本轮输入含 peer-agent 消息且本工具非只读时为 true。
   * 与 unresolvedWriteTargetForcesAsk 同规矩：放在档位自动放行之后改写，
   * bypassPermissions / acceptEdits 不能把 peer 转述的写/执行升回 approve。
   */
  peerOriginForcesConfirmation?: boolean;
  /**
   * ADR-067 D4：同一动作指纹在本会话刚被拒绝（ask-denied）、本次为用户本人重试
   * （无 peer 来源）时为 true——降 approve 为 ask 一次，不硬毙、不设 forceConfirm
   * （既有审批记忆 once/session/always 语义保留，不另造豁免）。
   */
  launderRetryForcesAsk?: boolean;
  /** Resolve the run-owned managed browser lazily only for click target probing. */
  browserSubmitProbe?: BrowserSubmitProbeResolver;
  /** Display-only evidence for the executor approval preview. */
  onFormSubmitAsk?: (controlLabel?: string) => void;
  /** Present only after this call passed the directive-memory confirmation gate. */
  directiveMemoryWrite?: DirectiveMemoryClassifierAuthorization;
}): Promise<ClassificationResult> {
  const excelRead = input.executionToolName === 'ExcelAutomate' && EXCEL_READ_ACTIONS.has(String(input.params.action ?? ''));
  const permissionLevel = excelRead ? 'read' : input.permissionLevel;
  // B1: EXTERNAL 风险类打标，与三分支决策正交、不改变审批结果。所有出口都带上，供 B2/B4/审计消费。
  const external = isExternalSideEffectTool(input.executionToolName);
  // ADR-092：用户选了完全访问时，内置 skill（随包发布、清单由我们维护）漏列的工具不再弹边界卡，
  // 落入下方正常分类——deny、完全访问档本就保留的确认（工作区外写入、peer 来源等）照常生效。
  // 其余来源与缺省来源仍按 GAP-001 ask。
  const fullAccessBuiltinBoundary = input.sessionPermissionMode === 'bypassPermissions'
    && input.boundaryViolation?.source === 'builtin';
  // 先跑 classifier 再看边界：把边界 ask 提前会让 classifier 的硬 deny（危险命令 / deny 规则）
  // 藏在一张用户可批的卡后面——「不可自动放行」不等于「跳过 classifier」（#1727 同一不变量）。
  const shellCommandText = isBashToolName(input.policyToolName)
    ? input.params.command
    : input.executionToolName === 'terminal_write'
      ? input.params.input
      : undefined;
  const userBrowserTabAccess = classifyUserBrowserTabAccess(shellCommandText);
  const shellDesktopAutomation = classifyShellDesktopAutomation(shellCommandText);
  let classification: ClassificationResult;
  if (userBrowserTabAccess) {
    const reason = `Blocked: reading or executing JavaScript in the user's foreground desktop browser tab (${userBrowserTabAccess.browser}) via shell/AppleScript is not allowed. Verify local HTML files using validate_html_in_app or Neo's isolated managed browser (browser_action with engine="managed").`;
    classification = {
      decision: 'deny',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionHighRiskActionBlocked,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      errorCode: 'USER_BROWSER_TAB_ACCESS_BLOCKED',
      traceStep: createTraceStep(
        'permission_classifier',
        'user_browser_tab_access',
        'deny',
        reason,
        input.permStartTime,
      ),
    };
  } else if (shellDesktopAutomation) {
    const reason = `Shell command drives desktop GUI input (${shellDesktopAutomation.semantic}); use computer_use so consequence approval and post-action verification apply.`;
    classification = {
      decision: 'ask',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionClassifierConfirmationRequired,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep(
        'permission_classifier',
        'shell_desktop_automation',
        'ask',
        reason,
        input.permStartTime,
      ),
    };
  } else {
    classification = await classifyBrowserComputerConsequence(
      input.executionToolName,
      input.params,
      input.permStartTime,
      input.browserSubmitProbe,
      input.onFormSubmitAsk,
    ) ?? await classifyPermission(input.policyToolName, input.params, {
      sessionId: input.sessionId,
      permissionMode: input.sessionPermissionMode,
      toolDefinition: input.toolDefinition,
      workingDirectory: input.workingDirectory,
      workspaceRoot: input.workspaceRoot,
      permissionLevel,
      workingDirectoryFromToolCall: true,
      directiveMemoryWrite: input.directiveMemoryWrite,
    });
  }
  if (classification.decision !== 'deny' && input.policyForcesConfirmation) {
    return {
      decision: 'ask',
      reason: `Tool "${input.executionToolName}" requires confirmation by policy (tools.always_confirm)`,
      hostReason: createHostReason(
        HostReasonCode.PermissionPolicyConfirmationRequired,
        `Tool "${input.executionToolName}" requires confirmation by policy (tools.always_confirm)`,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      external,
      traceStep: createTraceStep(
        'policy_enforcer',
        'tools.always_confirm',
        'ask',
        'Tool requires confirmation by policy',
        input.permStartTime,
      ),
    };
  }
  if (classification.decision !== 'deny' && input.boundaryViolation && !fullAccessBuiltinBoundary) {
    // 非 deny 且边界违规 → 档位改写之前直接返回边界 ask：permissionModeAutoApproves
    // （bypass/acceptEdits）不得把它升回 approve。deny 不进此分支，保持原判落下方链路
    // （后续改写只碰 approve/ask，危险命令不会变成可批卡）。
    return {
      decision: 'ask',
      reason: `Tool "${input.executionToolName}" is outside skill "${input.boundaryViolation.skillName}" allowed-tools boundary (${input.boundaryViolation.allowedTools.join(', ')})`,
      hostReason: createHostReason(
        HostReasonCode.PermissionSkillBoundaryConfirmationRequired,
        `Tool "${input.executionToolName}" is outside skill "${input.boundaryViolation.skillName}" allowed-tools boundary (${input.boundaryViolation.allowedTools.join(', ')})`,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      external,
      traceStep: createTraceStep(
        'permission_classifier',
        'skill.allowed-tools-boundary',
        'ask',
        `Outside skill "${input.boundaryViolation.skillName}" tool boundary`,
        input.permStartTime,
      ),
    };
  }
  if (input.readOnlyForcesConfirmation && !excelRead && classification.decision === 'approve') {
    const opLabel = input.permissionLevel === 'write' ? '写入'
      : input.permissionLevel === 'network' ? '网络变更'
      : '执行';
    const reason = `只读探索模式：${opLabel}操作需要用户确认`;
    classification = {
      decision: 'ask',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionReadOnlyConfirmationRequired,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep('permission_classifier', 'readonly_explore_mode', 'ask', reason, input.permStartTime),
    };
  }
  const keptReason = classification.decision !== 'deny' && (
    input.fullAccessReason !== undefined ? input.fullAccessReason : fullAccessConfirmationReason(
      input.executionToolName,
      input.params,
      {
        permissionMode: input.sessionPermissionMode,
        workingDirectory: input.workingDirectory,
        workspaceRoot: input.workspaceRoot,
        permissionLevel,
        sessionId: input.sessionId,
        toolDefinition: input.toolDefinition,
      },
    )
  );
  if (keptReason) {
    const reason = permissionReasonText(keptReason);
    return {
      ...classification,
      decision: 'ask',
      reason,
      hostReason: createHostReason(HostReasonCode.PermissionPolicyConfirmationRequired, reason, {
        toolName: input.executionToolName,
      }),
      reasonCode: keptReason,
      cached: false,
      external,
      trustBoundary: true,
      traceStep: createTraceStep('permission_classifier', keptReason, 'ask', reason, input.permStartTime),
    };
  }
  if (classification.decision === 'ask'
    && !(input.executionToolName === 'ExcelAutomate' && classification.trustBoundary
      && !(input.sessionPermissionMode === 'bypassPermissions'
        && classification.hostReason?.code === HostReasonCode.PermissionFileOutsideWorkspaceConfirmationRequired))
    && !classification.scheduleWriteTargets
    && permissionModeAutoApproves(input.sessionPermissionMode, permissionLevel)
    // acceptEdits 只承诺文件编辑免确认：出站 / 不可逆 / 拉起进程的写档工具不升 approve，
    // 兑现设置文案「命令和外部访问仍保留确认」（N-ACCEPTEDITS-EXTERNAL-ASK）。
    && !(input.sessionPermissionMode === 'acceptEdits'
      && mustAskUnderAcceptEdits(input.executionToolName))) {
    const reason = `权限档 ${input.sessionPermissionMode}：${input.permissionLevel === 'write' ? '写入' : '执行'}操作免确认`;
    classification = {
      decision: 'approve',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionClassifierAllowed,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep('permission_classifier', 'permission_mode_auto_approve', 'allow', reason, input.permStartTime),
    };
  }
  // ADR-067 D3：peer 消息触发的写/执行一律升 ask——放在档位自动放行之后改写，
  // bypassPermissions / acceptEdits / classifier approve 都不得静默放行机器转述的请求。
  // deny 保持原判（不弱化成可批卡），只读工具不进此旗标（调用方只给非只读置位）。
  if (input.peerOriginForcesConfirmation && !excelRead && classification.decision === 'approve') {
    const reason = '本轮输入来自其他 agent 的消息：写入/执行操作需要人工确认';
    classification = {
      decision: 'ask',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionPeerOriginConfirmationRequired,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep(
        'permission_classifier',
        'peer_origin_turn',
        'ask',
        reason,
        input.permStartTime,
      ),
    };
  }
  // ADR-067 D4：同指纹动作刚被拒、用户本人重试——降 approve 为 ask 一次（不硬毙、
  // 不 forceConfirm，审批记忆机制照走）。同样放在档位自动放行之后改写。
  if (input.launderRetryForcesAsk && classification.decision === 'approve') {
    const reason = '同一动作此前在本会话被拒绝过：再次发起需要人工确认';
    classification = {
      decision: 'ask',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionLaunderRetryConfirmationRequired,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      traceStep: createTraceStep(
        'permission_classifier',
        'launder_retry',
        'ask',
        reason,
        input.permStartTime,
      ),
    };
  }
  // After auto-approve so bypass cannot promote this ask back to approve.
  // Deny stays deny: chmod 777 / mkfs / resolved_rm_critical_path remain unapprovable.
  if (input.unresolvedWriteTargetForcesAsk && classification.decision === 'approve') {
    const reason = 'Write target cannot be resolved while a path deny is configured';
    classification = {
      decision: 'ask',
      reason,
      hostReason: createHostReason(
        HostReasonCode.PermissionUncertainWriteTargetConfirmationRequired,
        reason,
        { toolName: input.executionToolName },
      ),
      confidence: 1,
      cached: false,
      trustBoundary: true,
      traceStep: createTraceStep(
        'policy_enforcer',
        'uncertain_write_target_path_deny',
        'ask',
        reason,
        input.permStartTime,
      ),
    };
  }
  // A grammar-only approval cannot overrule the probe's read-authority boundary.
  // Run after permission-mode conveniences; hard denies retain their precedence.
  if (classification.decision === 'approve' && isBashToolName(input.policyToolName)
    && probeChangesReadRoot(input.params.command, input.workingDirectory, input.workspaceRoot)) {
    const reason = 'Changing directory outside the read workspace requires confirmation';
    classification = {
      decision: 'ask', reason, confidence: 1, cached: false, trustBoundary: true,
      hostReason: createHostReason(HostReasonCode.PermissionClassifierConfirmationRequired, reason, { toolName: input.executionToolName }),
      traceStep: createTraceStep('permission_classifier', 'probe_read_root_change', 'ask', reason, input.permStartTime),
    };
  }
  return enforceWriteFenceObligation({ ...classification, external });
}
