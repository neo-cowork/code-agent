import { NUMBERS_UNAVAILABLE_REASON } from '@shared/constants/numbersErrors';
import { numbersDocumentCopy } from './numbersDocumentCopy';
import { toolPreflightCopy } from './toolPreflightPresentation';
import { describeHelperFailureReasons, readHelperOutcomes } from './helperOutcomeCopy';
import { SCHEDULE_DRAFT_FAILURE } from '@shared/constants/cronErrors';
import { CONNECTOR_RECONNECT_ZH } from '@shared/i18n/connectorReconnect';
import { FOREIGN_SLOT_DENIAL_ZH } from '@shared/i18n/foreignSlotDenial';
import type { ToolCall } from '@shared/contract';
import { AgentFailureCode, HostReasonCode, inferAgentFailureCode } from '@shared/contract';
import type { ToolCapabilitySource } from '../types/runWorkbench';
import type { Translations } from '../i18n';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { isUserDeniedStep, readHostReasonFromMetadata, resolveHostReasonCopy } from './hostReasonPresentation';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { isParkedApprovalClosureSentence, lookupParkedApprovalClosureKey } from '@shared/parkedApprovalClosure';

/**
 * 判定一条工具结果是否「自动加载重试」的良性内部状态（success:false 但不是真失败）。
 * 源头：messageProcessorUnavailableTools.ts —— 工具未加载→自动加载→让模型重试。
 * UI 各消费方据此不当失败处理，避免假失败污染状态/计数/决策 chip。
 */
export function isAutoLoadedRetry(metadata?: Record<string, unknown> | null): boolean {
  if (!metadata) return false;
  return metadata.autoLoaded === true || metadata.autoLoadedTools != null;
}

export function getToolCapabilitySource(toolName: string): ToolCapabilitySource {
  const lower = toolName.toLowerCase();
  if (lower.startsWith('mcp__') || lower.includes('mcp')) return 'mcp';
  if (lower.includes('skill')) return 'skill';
  if (lower.includes('connector') || lower.includes('mail') || lower.includes('calendar')) return 'connector';
  if (lower.includes('computer') || lower.includes('browser')) return 'computer';
  if (lower.includes('memory')) return 'memory';
  return 'builtin';
}

export function formatToolDuration(duration?: number): string | null {
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return null;
  if (duration < 1000) return `${Math.round(duration)}ms`;
  const seconds = duration / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${rest}s`;
}

/** 工具错误类别（驱动 banner 升级 + 操作按钮决策，P0 失败去噪）。 */
type ToolErrorKind =
  | 'quota'        // 额度/余额/欠费耗尽
  | 'rate_limit'   // 429 限流
  | 'auth'         // 401/403 鉴权
  | 'overloaded'   // 502/503/504 过载或网关
  | 'timeout'      // 超时
  | 'network'      // 网络连接异常
  | 'auto_loaded'; // 工具自动加载重试（benign）

/** 建议的主操作（驱动「重试 / 去设置」按钮）。 */
type ToolErrorAction = 'retry' | 'settings';

export interface HumanizedToolError {
  /** 一行人话摘要，替代满屏原始报错 */
  summary: string;
  /** 补充说明（可选） */
  detail?: string;
  /** 是否提示去「设置 > Service API Keys」换 key */
  settingsHint?: boolean;
  /** 错误类别（供 banner 升级 / 按钮决策） */
  kind?: ToolErrorKind;
  /** 建议的主操作 */
  action?: ToolErrorAction;
  /** 是否应升级成全局 banner（API/额度类致命错误，不挂在单个工具 cell 下，P0 #3） */
  escalate?: boolean;
}

/**
 * host 为了闭合取消/崩溃时的孤儿 tool call 会落一条英文占位结果。
 * 它是给后续模型的上下文补丁，renderer 按主动取消/被动中断展示统一状态词。
 */
export function isToolInterruptionPlaceholder(error: string | undefined): boolean {
  if (!error) return false;
  const normalized = error.toLowerCase();
  return (
    normalized.includes('result was recorded')
    && (
      normalized.includes('tool call was cancelled')
      || normalized.includes('process crashed')
      || normalized.includes('no result')
    )
  );
}

function resolveToolInterruptionPlaceholderOutcomeKey(
  error: string | undefined,
): ToolTerminalOutcomeKey {
  return error?.toLowerCase().includes('process crashed')
    ? 'interrupted-restart'
    : 'interrupted-unknown';
}

/** 分类结果（无文案，纯逻辑）——humanizeToolError 在此基础上补 t 驱动的文案。 */
interface ToolErrorClassification {
  kind: ToolErrorKind;
  action?: ToolErrorAction;
  settingsHint?: boolean;
  escalate?: boolean;
  /** 仅 quota 类命中具体搜索源时填充 */
  sources?: string[];
}

/**
 * 识别工具报错属于哪一类（额度/限流/鉴权/过载/超时/网络/自动加载重试），不产出文案。
 * 识别不了的返回 null。判定与文案分离：isEscalatedToolError 只需要 escalate 位，
 * 不该为了读一个布尔值被迫牵进 Translations。
 *
 * 判别顺序有意为之：**额度/余额排最前**——上游常把额度错误裹成「HTTP 401: insufficient_quota」，
 * 若 auth(401) 在前会误判成鉴权。auth 不收 `permission denied`（避免误伤 Bash 文件权限错误）。
 */
function classifyToolError(error: string): ToolErrorClassification | null {
  const lower = error.toLowerCase();

  // 1. 额度/余额/欠费（最先）：搜索源 quota、exa credits、insufficient balance、402、欠费等
  if (/quota|insufficient_quota|no_more_credits|credits?\b|usage limit|billing|exceeded your|insufficient[_ ]?balance|余额不足|欠费|arrearage|payment required|\b402\b/i.test(error)) {
    const sources = ['perplexity', 'exa', 'tavily', 'brave', 'serper', 'bing', 'openai']
      .filter((s) => lower.includes(s));
    return {
      kind: 'quota',
      action: 'settings',
      settingsHint: true,
      escalate: true,
      sources: sources.length ? sources : undefined,
    };
  }

  // 2. 限流 429
  if (/\b429\b|too many requests|rate.?limit|requests per minute|rate exceeded/i.test(error)) {
    return { kind: 'rate_limit', action: 'retry', escalate: true };
  }

  // 3. 鉴权 401/403（不收 permission denied，避免误伤 shell/文件权限错误）
  if (/\b401\b|\b403\b|unauthorized|forbidden|invalid[_ ]?api[_ ]?key|invalid token|authentication failed|authentication error/i.test(error)) {
    return { kind: 'auth', action: 'settings', settingsHint: true, escalate: true };
  }

  // 4. 过载 / 网关（含 504 gateway timeout，排在超时前）
  if (/\b50[234]\b|overloaded|capacity|service unavailable|bad gateway|gateway timeout|server is busy|temporarily unavailable/i.test(error)) {
    return { kind: 'overloaded', action: 'retry' };
  }

  // 5. 超时
  if (/timeout|timed out|etimedout|inactivity timeout|deadline exceeded/i.test(error)) {
    return { kind: 'timeout', action: 'retry' };
  }

  // 6. 网络连接异常
  if (/econnreset|econnrefused|enotfound|eai_again|socket hang up|socket disconnected|network error|network request failed|fetch failed/i.test(error)) {
    return { kind: 'network', action: 'retry' };
  }

  // 7. 工具自动加载重试（villain 修复后一般不会走到这，留作防御）
  if (lower.includes('auto-loaded')) {
    return { kind: 'auto_loaded' };
  }

  return null;
}

export type ToolTerminalOutcomeKey = keyof Translations['outcomeWords'];

/**
 * 单工具行唯一的终态裁决入口。渲染点只消费 outcomeWords，不再各自拼「调用失败」
 * 等局部状态词；原始错误只参与 timeout/approval 的窄分类，不直接上屏。
 */
export function resolveToolTerminalOutcomeKey(
  toolCall: Pick<ToolCall, 'result'>,
): ToolTerminalOutcomeKey {
  const result = toolCall.result;
  if (isToolInterruptionPlaceholder(result?.error)) {
    return resolveToolInterruptionPlaceholderOutcomeKey(result?.error);
  }

  const cancellationReason = result?.metadata?.cancellationReason;
  if (typeof cancellationReason === 'string') {
    if (cancellationReason === 'client-disconnect' || cancellationReason === 'client_disconnect') return 'interrupted-stream-break';
    if (cancellationReason === 'user-cancel' || cancellationReason === 'user_cancelled') {
      return 'cancelled-by-user';
    }
    if (cancellationReason === 'timeout' || cancellationReason === 'idle-timeout') {
      return 'failed-timeout';
    }
    if (cancellationReason === 'parent-cancel' || cancellationReason === 'parent_cancel') {
      return 'interrupted-by-parent';
    }
    return 'interrupted-unknown';
  }

  const failureCode = inferAgentFailureCode({
    failureCode: result?.metadata?.failureCode,
    toolResultCode: result?.metadata?.code,
    defaultCode: AgentFailureCode.Unknown,
  });
  switch (failureCode) {
    case AgentFailureCode.PermissionDenied:
      return 'failed-approval-denied';
    case AgentFailureCode.Timeout:
      return 'failed-timeout';
    case AgentFailureCode.InvalidArguments:
      return 'failed-tool';
    case AgentFailureCode.BudgetExhausted:
      return 'failed-budget';
    case AgentFailureCode.StepCapReached:
      return 'failed-step-cap';
    case AgentFailureCode.DependencyFailed:
    case AgentFailureCode.DependencyMissing:
    case AgentFailureCode.ParentGone:
    case AgentFailureCode.BlockedByParentRole:
      return 'failed-dependency';
    case AgentFailureCode.ToolUnavailable:
    case AgentFailureCode.WorktreeCreateFailed:
      return 'failed-unavailable';
    case AgentFailureCode.ModelError:
      return 'failed-model';
    case AgentFailureCode.CancelledByUser:
      return result?.metadata?.failureCode === AgentFailureCode.CancelledByUser
        ? 'cancelled-by-user'
        : 'interrupted-unknown';
    case AgentFailureCode.CancelledByParent:
      return 'interrupted-by-parent';
    case AgentFailureCode.WorkflowStageFailed:
    case AgentFailureCode.Unknown:
      break;
  }

  const error = result?.error?.trim() ?? '';
  if (/approval (?:was )?denied|approval failed|审批(?:失败|被拒绝)|未获批准/iu.test(error)) {
    return 'failed-approval-denied';
  }
  if (error && classifyToolError(error)?.kind === 'timeout') return 'failed-timeout';
  return 'failed-tool';
}

function isArtifactValidationFailure(metadata?: Record<string, unknown> | null): boolean {
  const artifactValidation = metadata?.artifactValidation;
  return Boolean(
    artifactValidation
    && typeof artifactValidation === 'object'
    && (artifactValidation as { failed?: unknown }).failed === true,
  );
}

/**
 * host 侧已下发 metadata.code 的门（toolExecutor.ts / toolResolver.ts / 内置工具），与 i18n
 * `toolErrors.codes` 的键一一对应——新造 code 时 host 下发方与两侧 i18n 同步登记。登记的都是
 * 运行内 agent 可自行恢复的门（换路径/换工具/重新发起确认），一律不升级全局 banner。
 */
type RegisteredToolErrorCode = keyof Translations['toolErrors']['codes'];

const REGISTERED_TOOL_ERROR_CODES: ReadonlySet<RegisteredToolErrorCode> = new Set([
  'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
  'TOOL_DISABLED_FOR_RUN',
  'HANDED_OFF_TO_BACKGROUND',
  'HELPER_CANNOT_ASK_USER',
  'TOOL_BATCH_SKIPPED',
  'GOAL_COMPLETION_BATCH_SKIPPED',
  'ENV_BLOCKED_NOT_RUN',
  'WORKBENCH_SCOPE_DENIED',
  'PROJECT_SOURCE_READ_ONLY',
  'RUN_CONTEXT_MISMATCH',
  'RUN_WORKSPACE_BOUNDARY',
  'AMEND_PUSHED',
  'NO_PROJECT',
  'UPDATE_FAILED',
  'PR_ON_DEFAULT_BRANCH',
  'PR_UNCOMMITTED_CHANGES',
  'NUMBERS_UNAVAILABLE',
  'NUMBERS_NO_OPEN_DOCUMENT',
  'NUMBERS_AUTOMATION_DENIED',
  'ENV_DEPENDENCY_MISSING',
  'EXCEL_APP_UNAVAILABLE', 'PYTHON_RUNTIME_INSTALLING',
  'BROWSER_RESUME_STATE_EXPORT_FAILED',
  'BROWSER_RESUME_STATE_IMPORT_FAILED',
  'BROWSER_COMPUTER_HIGH_RISK_BLOCKED',
  'INJECTION_CEILING',
  'MUSIC_SERVICE_UNAVAILABLE',
  'MUSIC_SERVICE_UNAVAILABLE_NO_ALTERNATIVE',
  'WORKTREE_NO_REPO',
  'WORKTREE_NO_COMMITS',
  'WORKTREE_CREATE_FAILED',
  'BINARY_FILE_NOT_TEXT',
  'CONNECTOR_FAILED',
  'NOT_INITIALIZED',
  'ARG_VALIDATION_FAILED',
  'STALE_FILE',
  'READ_DIGEST_MISMATCH',
  'READ_REQUIRED_AFTER_SEARCH',
  'ROLE_MATERIAL_UNAVAILABLE',
  'COMMAND_FAILED',
  SCHEDULE_DRAFT_FAILURE.GENERATION,
  SCHEDULE_DRAFT_FAILURE.NOT_SHOWN,
  SCHEDULE_DRAFT_FAILURE.DISCARDED,
]);

/**
 * metadata.code 分流（code 优先于正则）。畸形 metadata（null / 非对象 / code 非字符串 /
 * 未登记的 code）一律返回 null，由调用方退回正则兜底——「永不空白」靠这条降级链兜住，
 * 任何输入都不会在这里崩掉或吞掉错误。
 */
function resolveRegisteredCode(
  metadata: Record<string, unknown> | null | undefined,
): RegisteredToolErrorCode | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const code = metadata.code;
  if (typeof code !== 'string' || code.length === 0) return null;
  // Set 成员判定不做类型收窄，命中登记表后收窄是安全的
  return (REGISTERED_TOOL_ERROR_CODES as ReadonlySet<string>).has(code)
    ? (code as RegisteredToolErrorCode)
    : null;
}

/**
 * metadata 值 → UI 文案的插值清洗。这是一条新的「host 值 → UI」通道，
 * 而 08-07 的泄漏事故（组头兜底直接截原始 error，漏出邮箱）就发生在这类通道上。
 *
 * ⚠️ 澄清一个容易误传的说法：`summarizeTool` **没有**脱敏管线（它不 import 任何
 * redaction）。它安全靠的是**构造**——只输出固定词表 + 窄提取字段（action、
 * hostname、agentType），从不透传自由文本。仓里的 sanitizeBrowserComputerMetadata
 * 只挂在导出 / action preview 路径，聊天流这条路上没有。
 *
 * 所以这里守的是同一个性质，不是同一个函数：**暴露面必须被我们自己写的 i18n
 * 模板锁死**。只有模板里写出来的 {key} 会被替换，值限 string/number、只取首行、
 * 剥控制字符、80 字截断；取不到或清洗后为空一律保留占位符原样，绝不替成 'undefined'。
 *
 * 🔴 因此：**新增 {param} 前先确认该字段不是浏览器/计算机工具的自由文本产物**
 * （URL、页面文本、错误原文）。那类值必须先过 browserComputerRedaction，
 * 或者干脆不进模板。
 */
function sanitizeCodeParamValue(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  // eslint-disable-next-line no-control-regex -- 有意剥离控制字符
  const text = String(value).split('\n')[0].replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text) return null;
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * code 文案的 {param} 插值（写法对齐 quota 分支的 `{sources}` replace）。
 * metadata 里没有对应字段、或值清洗后不可用 → 占位符原样保留。
 */
function interpolateCodeCopy(
  template: string,
  metadata: Record<string, unknown> | null | undefined,
): string {
  if (!metadata || !template.includes('{')) return template;
  return template.replace(/\{([a-zA-Z]+)\}/g, (placeholder, key: string) => {
    if (!(key in metadata)) return placeholder;
    return sanitizeCodeParamValue(metadata[key]) ?? placeholder;
  });
}

export function isRemindersReadAuthorizationFailure(
  toolName: string | undefined,
  metadata?: Record<string, unknown> | null,
): boolean {
  return toolName === 'reminders' && metadata?.code === 'not_authorized' && metadata.accessProbeDenied === true;
}

function resolvePhotoArchiveFailureCopy(toolName: string | undefined, code: unknown, t: Translations): string | undefined {
  const copy = t.toolStepHumanize.photoArchiveFailure;
  return toolName === 'photo_archive' && typeof code === 'string' && Object.hasOwn(copy, code)
    ? copy[code as keyof typeof copy]
    : undefined;
}

type ConnectorFailureCodeKey = 'not_authorized' | 'not_found' | 'awaiting_permission';
type ConnectorFailureDomain = 'mail' | 'calendar' | 'reminders' | 'default';

function resolveConnectorFailureDomain(
  toolName: string | undefined,
  metadata?: Record<string, unknown> | null,
): ConnectorFailureDomain {
  const connector = typeof metadata?.connector === 'string' ? metadata.connector.toLowerCase() : '';
  const name = (toolName ?? '').toLowerCase();
  if (connector === 'mail' || name === 'mail' || name.startsWith('mail_')) return 'mail';
  if (connector === 'calendar' || name === 'calendar' || name.startsWith('calendar_')) return 'calendar';
  if (connector === 'reminders' || name === 'reminders' || name.startsWith('reminders_')) return 'reminders';
  return 'default';
}

function resolveConnectorFailureCodeCopy(
  toolName: string | undefined,
  metadata: Record<string, unknown> | null | undefined,
  error: string | undefined,
  t: Translations,
): { summary: string; detail: string; folded: string } | null {
  const domain = resolveConnectorFailureDomain(toolName, metadata);
  const rawCode = sanitizeCodeParamValue(metadata?.code);
  let codeKey: ConnectorFailureCodeKey | null = null;
  if (rawCode === 'not_authorized' || rawCode === 'not_found' || rawCode === 'awaiting_permission') {
    codeKey = rawCode;
  } else if (
    domain === 'reminders'
    && !rawCode
    && typeof error === 'string'
    && /no reminder list named/i.test(error)
  ) {
    codeKey = 'not_found';
  }
  if (!codeKey) return null;
  return t.toolStepHumanize.connectorFailureCodes[codeKey][domain];
}

/**
 * 机器解除的审批（新消息改向、Stop、整岛解除、连接器放弃等待）：toolExecutor 拒绝出口写的
 * denialSource 'cancelled' 或 hostReason PERMISSION_DENIED_CANCELLED。没有人点拒绝，不能说「审批被拒绝」。
 */
function isMachineCancelledApproval(metadata: Record<string, unknown> | null | undefined): boolean {
  if (metadata?.denialSource === 'cancelled') return true;
  const hostReason = readHostReasonFromMetadata(metadata);
  return typeof hostReason !== 'string' && hostReason?.code === HostReasonCode.PermissionDeniedCancelled;
}

/**
 * staleIntent 标记整批结果，落库后还要确认是机器取消的审批。
 * 直播的 tool_call_end 不带 staleIntent，从 resolvedPermissionRequests 读取单步的 'superseded' 决定。
 * 只查正在看的会话：宿主只在会话内保证 toolCallId 唯一（toolCallIdUniqueness.ts），别的会话可能重名。
 */
function isSupersededToolCall(
  metadata: Record<string, unknown> | null | undefined,
  toolCallId: string | undefined,
): boolean {
  if (metadata?.staleIntent === true && isMachineCancelledApproval(metadata)) return true;
  if (toolCallId === undefined) return false;
  const sessionId = useSessionStore.getState?.()?.currentSessionId;
  return sessionId != null && (useAppStore.getState?.()?.resolvedPermissionRequests?.[sessionId] ?? []).some(
    (request) => request.parentToolUseId === toolCallId && request.decision === 'superseded',
  );
}

function machineCancelledApprovalReason(
  metadata: Record<string, unknown> | null | undefined,
  toolCallId: string | undefined,
  t: Translations,
): string {
  return isSupersededToolCall(metadata, toolCallId)
    ? t.decisionCard.permission.settledSuperseded
    : t.toolStepHumanize.cancelledWhileAwaitingApproval;
}

/**
 * 把工具的原始报错翻成人话 + 可操作提示。识别不了的返回 null（让调用方退回原始展示）。
 * 目标：报错说人话、可操作，而不是把 HTTP 401/402/429/503 + JSON 糊用户一脸。
 *
 * 分流顺序（硬约定）：
 *   1. metadata.code 命中登记表 → 用 code 的 i18n 文案（不依赖 error 文本，为空也出人话）；
 *   2. 否则退回 classifyToolError 正则分类；
 *   3. 再否则返回 null（调用方展示原始 error，第三方/MCP/模型原始报错走的就是这条）。
 */
export function humanizeToolError(
  error: string | undefined,
  toolName: string | undefined,
  t: Translations,
  metadata?: Record<string, unknown> | null,
  /** 直播结果按调用 id 对上已决存证。刷新后只剩落库的结果。 */
  toolCallId?: string,
): HumanizedToolError | null {
  const photoArchiveCopy = resolvePhotoArchiveFailureCopy(toolName, metadata?.code, t);
  if (photoArchiveCopy) return { summary: photoArchiveCopy };
  if (isRemindersReadAuthorizationFailure(toolName, metadata)) {
    return { summary: t.toolErrors.remindersReadDenied };
  }
  if (isToolInterruptionPlaceholder(error)) {
    const outcome = t.outcomeWords[resolveToolInterruptionPlaceholderOutcomeKey(error)].badge;
    return {
      summary: outcome.label,
      detail: outcome.reason,
    };
  }
  // 原因放 detail：展开卡缺 detail 时会补一句「可以重试一次」，对没执行的这一步是错的出路。
  if (isMachineCancelledApproval(metadata)) {
    return { summary: t.toolStepHumanize.notRunPrefix, detail: machineCancelledApprovalReason(metadata, toolCallId, t) };
  }
  if (metadata?.outcomeUnknown === true) return { summary: t.toolErrors.outcomeUnknown };
  const originalHostReason = readHostReasonFromMetadata(metadata);
  const hostReason = typeof originalHostReason !== 'string'
    && originalHostReason?.code === HostReasonCode.PermissionReadOnlyConfirmationRequired
    && isUserDeniedStep(metadata)
    ? { ...originalHostReason, code: HostReasonCode.PermissionDeniedByUser }
    : originalHostReason;
  // Linux 上每条已执行的命令都带 OS_SANDBOX_DEGRADED（环境说明，不是退出原因）。
  // 结果码已是 COMMAND_FAILED 时，折叠行和琥珀框说命令失败；沙箱不可用（拒绝执行）仍走 hostReason。
  const commandResultOutranksSandboxNote = metadata?.code === 'COMMAND_FAILED'
    && typeof hostReason !== 'string'
    && hostReason?.code === HostReasonCode.OsSandboxDegraded;
  const hostReasonCopy = commandResultOutranksSandboxNote
    ? null
    : resolveHostReasonCopy(hostReason, t);
  if (hostReasonCopy) {
    const structuredFailureCode = inferAgentFailureCode({
      failureCode: metadata?.failureCode,
      toolResultCode: metadata?.code,
      defaultCode: AgentFailureCode.Unknown,
    });
    // 审批超时是系统按安全规则收口，不是用户点的拒绝：failureCode 仍是 PermissionDenied，
    // 要靠 hostReason.code 区分，原因行才不会把超时说成「审批被拒绝」。
    const approvalTimedOut = typeof hostReason !== 'string' && hostReason?.code === HostReasonCode.PermissionDeniedTimeout;
    const outcome = structuredFailureCode === AgentFailureCode.Timeout || approvalTimedOut
      ? t.outcomeWords['failed-timeout'].timeline
      : structuredFailureCode === AgentFailureCode.PermissionDenied && metadata?.code !== 'FOREIGN_SLOT_DATA_DIR'
        ? t.outcomeWords['failed-approval-denied'].timeline
        : null;
    return {
      summary: hostReasonCopy.summary,
      detail: typeof hostReason !== 'string' && (hostReason?.code === HostReasonCode.PermissionDeniedByUser
        || hostReason?.code === HostReasonCode.PermissionSkippedAfterUserDenial)
        ? hostReasonCopy.detail ?? outcome?.reason
        : outcome?.reason ?? hostReasonCopy.detail,
    };
  }
  const failureCode = inferAgentFailureCode({
    failureCode: metadata?.failureCode,
    toolResultCode: metadata?.code,
    defaultCode: AgentFailureCode.Unknown,
  });
  if (failureCode === AgentFailureCode.InvalidArguments) {
    return { summary: t.toolStepHumanize.failureCodes['invalid-arguments'] };
  }
  if (failureCode === AgentFailureCode.PermissionDenied) {
    return {
      summary: t.outcomeWords['failed-approval-denied'].timeline.label,
      detail: t.outcomeWords['failed-approval-denied'].timeline.reason,
    };
  }
  if (failureCode === AgentFailureCode.Timeout) {
    return {
      summary: t.outcomeWords['failed-timeout'].timeline.label,
      detail: t.outcomeWords['failed-timeout'].timeline.reason,
    };
  }
  if (error && /approval (?:was )?denied|approval failed|审批(?:失败|被拒绝)|未获批准/iu.test(error)) {
    return {
      summary: t.outcomeWords['failed-approval-denied'].timeline.label,
      detail: t.outcomeWords['failed-approval-denied'].timeline.reason,
    };
  }
  if (isArtifactValidationFailure(metadata)) {
    return {
      summary: t.outcomeWords['failed-tool'].timeline.label,
      detail: t.toolErrors.artifactValidation.detail,
    };
  }
  // 1. code 优先：host 已登记的错误码直接用 code 文案，不经正则（正则降为兜底）
  // Restart closes the run. The live STALE_FILE copy promises an automatic retry.
  const code = metadata?.restartReadCheck === true ? null : resolveRegisteredCode(metadata);
  if (code) {
    if (code === 'NUMBERS_UNAVAILABLE') {
      const copy = t.toolErrors.codes[code];
      const reason = metadata?.reason;
      const detail = reason === NUMBERS_UNAVAILABLE_REASON.platform ? copy.platform
        : reason === NUMBERS_UNAVAILABLE_REASON.missing ? copy.missing : copy.detail;
      return { summary: copy.summary, detail };
    }
    if (code === 'NUMBERS_NO_OPEN_DOCUMENT') {
      return numbersDocumentCopy(t.toolErrors.codes[code], metadata?.documents, sanitizeCodeParamValue);
    }
    const copy = t.toolErrors.codes[code];
    return {
      summary: interpolateCodeCopy(copy.summary, metadata),
      detail: copy.detail ? interpolateCodeCopy(copy.detail, metadata) : undefined,
    };
  }
  const connectorFailure = resolveConnectorFailureCodeCopy(toolName, metadata, error, t);
  if (connectorFailure) {
    return { summary: connectorFailure.summary, detail: connectorFailure.detail };
  }
  // 结构化 hostReason/failureCode/code 都没命中，才轮到 preflight 这条「历史呈现」兜底
  // ——它读的是自由文本（Bash 里是被执行程序自己的 stdout/stderr），必须排在所有结构化
  // 证据之后，否则一条不相关的程序输出就能顶掉更准确的结构化判断。
  const preflight = toolPreflightCopy({ name: toolName ?? '', result: { toolCallId: '', success: false, error, metadata: metadata ?? undefined } }, t);
  if (preflight) return { summary: preflight.action, detail: preflight.reason };
  // 2. 正则兜底（原有分类，逐条不变）
  if (!error?.trim()) return null;
  const classification = classifyToolError(error);
  if (!classification) return null;
  const { kind, action, settingsHint, escalate, sources } = classification;

  switch (kind) {
    case 'quota':
      if (sources?.length) {
        return {
          summary: t.toolErrors.quota.sourcesSummary.replace('{sources}', sources.join(' / ')),
          detail: t.toolErrors.quota.sourcesDetail,
          settingsHint,
          kind,
          action,
          escalate,
        };
      }
      return { summary: t.toolErrors.quota.summary, detail: t.toolErrors.quota.detail, settingsHint, kind, action, escalate };
    case 'rate_limit':
      return { summary: t.toolErrors.rateLimit.summary, detail: t.toolErrors.rateLimit.detail, kind, action, escalate };
    case 'auth':
      return { summary: t.toolErrors.auth.summary, detail: t.toolErrors.auth.detail, settingsHint, kind, action, escalate };
    case 'overloaded':
      return { summary: t.toolErrors.overloaded.summary, detail: t.toolErrors.overloaded.detail, kind, action };
    case 'timeout':
      return { summary: t.toolErrors.timeout.summary, detail: t.toolErrors.timeout.detail, kind, action };
    case 'network':
      return { summary: t.toolErrors.network.summary, detail: t.toolErrors.network.detail, kind, action };
    case 'auto_loaded':
      return { summary: t.toolErrors.autoLoaded.summary, kind };
  }
}

/**
 * metadata.failureCode（或 spawn_agent 错误文本归并出的 AgentFailureCode）→ 一句人话。
 * 翻到了就停，不再拼 failureReasonMissing / fallbackSummary。
 * timeout / permission-denied 不进这张表，仍走下面已有的分类文案，避免打乱既有状态词。
 */
function mapToolFailureCodeCopy(
  metadata: Record<string, unknown> | null | undefined,
  t: Translations,
  toolName?: string,
  error?: string,
): string | null {
  const raw = typeof metadata?.failureCode === 'string' && metadata.failureCode
    ? metadata.failureCode
    : toolName === 'spawn_agent'
      ? inferAgentFailureCode({
          error,
          defaultCode: AgentFailureCode.Unknown,
        })
      : undefined;
  if (typeof raw !== 'string' || !raw) return null;
  const table = t.toolStepHumanize.failureCodes;
  if (!Object.prototype.hasOwnProperty.call(table, raw)) return null;
  return table[raw as keyof typeof table];
}

/**
 * metadata.code 的裸工程码（ENOENT / INVALID_ARGS / FS_ERROR 这类，host 工具直发、未登记进
 * toolErrors.codes）→ 一句人话 + 下一步（FB-746）。登记表外的标识符形错误码走 generic 兜底句；
 * 数字退出码 / HTTP nnn 返回 null，调用方保持「错误码 X」原样。
 * 原始码仍在展开详情的 error 原文里可见，不丢排错信息。
 */
function mapRawToolCodeCopy(code: string, t: Translations): string | null {
  const table = t.toolStepHumanize.rawFailureCodes as Record<string, string | undefined>;
  const mapped = table[code];
  if (mapped) return mapped;
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(code)) return t.toolStepHumanize.rawFailureCodeFallback;
  return null;
}

// 这些码的 error 原文是写给模型的下一步指令（英文），不是给人看的诊断：展开详情与「复制错误」也只给那句人话。
const MODEL_FACING_ERROR_CODES: ReadonlySet<string> = new Set(['MAIL_RECIPIENT_REQUIRED', 'ENV_BLOCKED_NOT_RUN']);

/** 失败结果的码在上表里、或结果不确定时，返回界面该显示的那句人话；其余返回 undefined。 */
export function resolveModelFacingErrorCopy(result: ToolCall['result'], t: Translations): string | undefined {
  if (result?.success === false && result.metadata?.outcomeUnknown === true) return t.toolErrors.outcomeUnknown;
  const code = result?.success === false ? result.metadata?.code : undefined;
  if (typeof code !== 'string' || !MODEL_FACING_ERROR_CODES.has(code)) return undefined;
  const registered = resolveRegisteredCode(result?.metadata);
  return registered ? t.toolErrors.codes[registered].summary : mapRawToolCodeCopy(code, t) ?? undefined;
}

/**
 * Folded-row failure reason. Structured code/reason wins; absent structured evidence is stated
 * explicitly instead of filling the row with a generic claim that the tool failed.
 */
function isDeclinedSandboxEscalation(metadata: Record<string, unknown> | null | undefined): boolean {
  const escalation = metadata?.sandboxEscalation;
  if (!escalation || typeof escalation !== 'object' || Array.isArray(escalation)) return false;
  return (escalation as { decision?: unknown }).decision === 'declined';
}

/**
 * 停车审批收口句的展示侧翻译：台账/收件箱持久化的是中文原句（老行也不会重写），
 * 拿原句做精确匹配换出当前语言的同义句。差一个字的文本返回 null，调用方回退原文。
 */
export function localizeParkedApprovalClosureText(
  text: unknown,
  t: Translations,
  reasons = t.toolStepHumanize.parkedClosure,
): string | null {
  if (!isParkedApprovalClosureSentence(text)) return null;
  const key = lookupParkedApprovalClosureKey(text);
  return key === null ? null : reasons[key];
}

/** 停车审批被自动收口（没有执行）的 denied 结果：「未执行 · <原因句>」，不读作执行失败。 */
export function resolveParkedApprovalClosureCopy(
  toolCall: Pick<ToolCall, 'result'>,
  t: Translations,
): string | null {
  const error = toolCall.result?.error;
  const localized = localizeParkedApprovalClosureText(error, t);
  return localized === null ? null : `${t.toolStepHumanize.notRunPrefix} · ${localized}`;
}

const connectorMessageKeys = new Map<string, keyof typeof CONNECTOR_RECONNECT_ZH>();
for (const key of Object.keys(CONNECTOR_RECONNECT_ZH) as Array<keyof typeof CONNECTOR_RECONNECT_ZH>) {
  connectorMessageKeys.set(CONNECTOR_RECONNECT_ZH[key], key);
}

export function localizeToolUserMessage(message: string, t: Translations): string {
  if (message === SCHEDULE_DRAFT_FAILURE.GENERATION
      || message === SCHEDULE_DRAFT_FAILURE.NOT_SHOWN
      || message === SCHEDULE_DRAFT_FAILURE.DISCARDED) {
    return t.toolErrors.codes[message].summary;
  }
  if (message === FOREIGN_SLOT_DENIAL_ZH) return t.agentError.hostReasons[HostReasonCode.ForeignDataDir].summary;
  const key = connectorMessageKeys.get(message);
  return key === undefined ? message : t.toolErrors.connectorReconnect[key];
}

export function humanizeToolFailureReason(toolCall: Pick<ToolCall, 'name' | 'result'>, t: Translations): string {
  const photoArchiveCopy = resolvePhotoArchiveFailureCopy(toolCall.name, toolCall.result?.metadata?.code, t);
  if (photoArchiveCopy) return photoArchiveCopy;
  if (toolCall.result?.metadata?.code === 'awaiting_permission') {
    const pending = resolveConnectorFailureCodeCopy(toolCall.name, toolCall.result.metadata, undefined, t);
    if (pending) return pending.folded;
  }
  if (toolCall.result?.userMessage === FOREIGN_SLOT_DENIAL_ZH) {
    const { summary, detail } = t.agentError.hostReasons[HostReasonCode.ForeignDataDir];
    return `${summary} · ${detail}`;
  }
  if (toolCall.result?.userMessage !== undefined) return localizeToolUserMessage(toolCall.result.userMessage, t);
  const closure = resolveParkedApprovalClosureCopy(toolCall, t);
  if (closure) return closure;
  const result = toolCall.result;
  const metadata = result?.metadata;
  // 拒绝放宽沙盒的出路必须盖过 FS_ERROR 的「错误码」行。
  if (isDeclinedSandboxEscalation(metadata)) {
    return t.decisionCard.permission.sandboxEscalationDeclined;
  }
  const helperOutcomes = toolCall.name === 'spawn_agent' ? readHelperOutcomes(metadata) : undefined;
  const helperReason = helperOutcomes ? describeHelperFailureReasons(helperOutcomes, t) : null;
  if (helperReason) return helperReason;
  const error = result?.error || (typeof result?.output === 'string' ? result.output : undefined);
  const mappedFailureCode = mapToolFailureCodeCopy(metadata, t, toolCall.name, error);
  if (mappedFailureCode) return mappedFailureCode;
  if (result && isMachineCancelledApproval(metadata)) return machineCancelledApprovalReason(metadata, result.toolCallId, t);
  // hostReason 登记表要排在 preflight 之前：那 7 个 permission host code 各有专属文案
  // （「你拒绝了写入 report.md」/「审批超时」…），而 preflight 只会给一句笼统的
  // 「这一步需要人工确认，当时未能自动批准」——把用户在弹窗上亲手点的拒绝说成系统没批准，
  // 等于把决定权从人误标成系统，正是 host 侧 toolPermissionClassification.ts:189 要求
  // 「每种 denialSource 给出真实原因」所禁止的。
  //
  // 但**只**提前 hostReason 这一档，不能连 humanizeToolError 里那个「裸 failureCode →
  // 审批被拒绝」的兜底一起提前：那一档命中的多半是 CLI auto 档 fail-closed、从没到过人眼，
  // 说成「审批被拒绝」同样是把机器判定冒充成人的决定（demoAcceptance.presentation 的
  // 「mixed group」用例正是钉这个）。所以那一档仍然排在 preflight 之后。
  const hostReason = readHostReasonFromMetadata(metadata);
  if (typeof hostReason !== 'string' && hostReason?.code === HostReasonCode.SubagentStepDenied) {
    const { summary, detail } = t.agentError.hostReasons[HostReasonCode.SubagentStepDenied];
    return `${summary} · ${detail}`;
  }
  if (resolveHostReasonCopy(hostReason, t)) {
    const hostCopy = humanizeToolError(undefined, toolCall.name, t, metadata);
    if (hostCopy) {
      if (typeof hostReason !== 'string' && hostReason?.code === HostReasonCode.PermissionSkippedAfterUserDenial) {
        return hostCopy.summary;
      }
      return hostCopy.detail ?? hostCopy.summary;
    }
  }

  const preflight = toolPreflightCopy(toolCall, t);
  if (preflight) return preflight.reason;

  if (metadata?.code === 'NUMBERS_UNAVAILABLE') {
    const localized = humanizeToolError(undefined, toolCall.name, t, metadata);
    if (localized) return localized.detail ?? localized.summary;
  }
  const reason = sanitizeCodeParamValue(metadata?.reason);
  if (reason) return redactCredentialText(reason);

  if (!isRemindersReadAuthorizationFailure(toolCall.name, metadata)) {
    const connectorFailure = resolveConnectorFailureCodeCopy(toolCall.name, metadata, error, t);
    if (connectorFailure) return connectorFailure.folded;
  }

  const classifiedCode = humanizeToolError(undefined, toolCall.name, t, metadata);
  if (classifiedCode) return classifiedCode.detail ?? classifiedCode.summary;

  const code = sanitizeCodeParamValue(metadata?.code);
  if (code) {
    if (toolCall.name === 'delegate_session' && /^[a-z][a-z0-9_]*$/.test(code)) {
      const table = t.toolStepHumanize.delegationRejectionCodes as Record<string, string | undefined>;
      return table[code] ?? t.toolStepHumanize.delegationRejectionFallback;
    }
    // 先查裸码人话表（FB-746），翻不动才退回「错误码 X」——数字退出码与 HTTP nnn 不进表，原样保留。
    return mapRawToolCodeCopy(code, t) ?? t.toolStepHumanize.failureCode.replace('{code}', code);
  }

  const exitCodeMetadata = sanitizeCodeParamValue(metadata?.exitCode);
  if (exitCodeMetadata) return t.toolStepHumanize.failureCode.replace('{code}', exitCodeMetadata);

  const classified = humanizeToolError(error, toolCall.name, t, metadata);
  if (classified) return classified.detail ?? classified.summary;

  const exitCode = error?.match(/(?:exit(?:ed)?(?: with)? code|退出码)\s*[:=]?\s*(-?\d+)/iu)?.[1];
  if (exitCode) return t.toolStepHumanize.failureCode.replace('{code}', exitCode);
  const httpCode = error?.match(/\bHTTP\s+(\d{3})\b/iu)?.[1];
  if (httpCode) return t.toolStepHumanize.failureCode.replace('{code}', `HTTP ${httpCode}`);
  return t.toolStepHumanize.failureReasonMissing;
}

/**
 * 折叠行失败摘要：状态行已经有 reason 时不再叠 summary / detail / fallbackSummary。
 * 只在还有一句与 reason/outcome 都不同的信息时才返回。
 */
export function resolveCollapsedFailureSummary(
  toolCall: Pick<ToolCall, 'name' | 'result'>,
  t: Translations,
): string | null {
  if (toolCall.result?.success !== false || toolCall.result.userMessage !== undefined) return null;
  // 机器取消的审批只有一个原因（取代 / 取消），原因行已经说了。
  if (isMachineCancelledApproval(toolCall.result.metadata)) return null;
  const reason = humanizeToolFailureReason(toolCall, t);
  const error = toolCall.result.error
    || (typeof toolCall.result.output === 'string' ? toolCall.result.output : undefined);
  const humanized = humanizeToolError(error, toolCall.name, t, toolCall.result.metadata);
  const outcome = t.outcomeWords[resolveToolTerminalOutcomeKey(toolCall)].timeline;
  const seen = new Set(
    [
      reason,
      outcome.label,
      outcome.reason,
      t.systemError.fallbackSummary,
      t.toolStepHumanize.failureReasonMissing,
    ].filter((value): value is string => Boolean(value)),
  );
  const reasonLower = reason.toLowerCase();
  const extra = [humanized?.detail, humanized?.summary].find(
    (candidate) => typeof candidate === 'string' && candidate.length > 0 && !seen.has(candidate) && !reasonLower.includes(candidate.toLowerCase()),
  );
  return extra ?? null;
}

/**
 * 判断一次工具失败是否需要用户介入（额度耗尽 / 鉴权失效 / 限流），而非 agent
 * 探索过程中的良性试错（工具未安装、非零退出码、超时、网络抖动等）。
 * 未被分类的错误一律按探索性失败处理——宁可保守安静，因为 agent 最终会在
 * 回复里说清楚结果，不需要每次试错都喊给用户看。只读 escalate 位，不涉及
 * 文案，故不需要 Translations。
 */
export function isEscalatedToolError(toolCall: Pick<ToolCall, 'result'>): boolean {
  const result = toolCall.result;
  if (result?.success !== false) return false;
  // 与 humanizeToolError 同一套分流：code 已登记的门一律不升级（运行内可恢复），不进正则——
  // 否则 error 文本碰巧撞上 401/402 正则时会出现「文案是 code 的、样式却顶红展开」的分裂。
  if (resolveRegisteredCode(result.metadata)) return false;
  const errorText = result.error || (typeof result.output === 'string' ? result.output : '');
  if (!errorText?.trim()) return false;
  return classifyToolError(errorText)?.escalate === true;
}

export interface ToolErrorActionState {
  /** 是否展示通用错误 action 行（仅失败工具结果） */
  show: boolean;
  /** 供「复制错误」用的原始错误文本（含 ANSI，渲染层自行 strip） */
  errorText: string;
  /** 是否可「从此重试」——需要拿到所属消息 id（经 mediaContext 传入） */
  canRetry: boolean;
}

/**
 * 失败工具结果的可点 action 决策：复制错误 + 从此重试。
 * 「从此重试」复用既有 createForkFromReply（messageActionStore），与会话页消息级
 * 「从此重试」同一条路径；只在拿得到所属 messageId 时才可点。
 * 注：浏览器/Computer 类失败有自己的只读 recovery actions（BrowserComputerNextStepActions），
 * 由调用方另行 gate，不走这里。
 */
export function buildToolErrorActions(
  toolCall: ToolCall,
  messageId: string | undefined,
  t: Translations,
): ToolErrorActionState {
  const result = toolCall.result;
  const failed = !!result && result.success === false;
  if (!failed) {
    return { show: false, errorText: '', canRetry: false };
  }
  const errorText = resolvePhotoArchiveFailureCopy(toolCall.name, result.metadata?.code, t)
    ?? result.userMessage ?? resolveModelFacingErrorCopy(result, t) ?? (result.error
    || (typeof result.output === 'string' ? result.output : ''));
  const supersededBeforeExecution = result.metadata?.executionStarted === false
    && isSupersededToolCall(result.metadata, result.toolCallId || toolCall.id);
  return {
    show: true,
    errorText,
    canRetry: typeof messageId === 'string' && messageId.length > 0 && !supersededBeforeExecution,
  };
}
