import { homedir } from 'node:os';
import type { EnvAssistNotice, EnvBlockerClass } from '../../../shared/contract/envAssist';
import { getProviderDisplayName } from '../../../shared/constants';
import { CONNECTOR_SCRIPT_BLOCKED_CODE } from '../../../shared/constants/envAssist';
import { NEAR_QUOTA_RESET_MAX_MS } from '../../../shared/constants/envResume';
import { classifyModelErrorMessage, getModelErrorStatus } from '../../../shared/modelErrorDiagnostics';
import { AUTOMATION_BUNDLE_IDS } from '../../../shared/constants/envAssist';
import { hasInsufficientBalanceSignal } from '../../../shared/utils/providerError';
import { detectUsageLimit } from '../../../shared/utils/usageLimitDetection';
import { getModelUnavailableMarker } from '../../model/errorClassifier';
import { isQuotaSuspendWaitMs, isQuotaWaitSuspendError } from '../../model/providers/quotaWaitSuspend';
import { classifyCuaFailure } from '../../mcp/cuaFailureStats';
import { isDataAccessPending } from '../../connectors/native/passiveAutomation';
// The task requires reusing the exact proof bash.ts uses for sandbox write denials; no modules/ wrapper exports it.
// eslint-disable-next-line no-restricted-imports
import { sandboxDeniedWritePath } from '../../tools/shell/sandboxFailureDiagnostics';
// eslint-disable-next-line no-restricted-imports
import { approvedRmPrivacyDenials } from '../../tools/shell/approvedRmPrivacyDenial';
import { recordApprovedRmPrivacyDenial } from '../../session/approvedRmSettlementTargets';
import { parseCuaToolName } from '../cuaAppTarget';
import type { CuaHelperPermissionState } from './cua/helperPermissionState';
import { resolveLoginExpiredTarget } from './loginRecovery';
import { detectScreenshotFailureCause } from './screenshotFailureCause';

const AUTOMATION_TARGETS: Readonly<Record<string, string>> = {
  // Reminders reads route authorization failures through the connector's Check action.
  mail: 'mail', mail_draft: 'mail', reminders_create: 'reminders',
};
/** Calendar reads and writes go through EventKit: one permission (perm_calendars), not Apple events. */
const CALENDAR_TOOLS = new Set(['calendar', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event']);

const FILE_READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'ListDirectory']);
const READ_ONLY_COMMANDS = 'ls|cat|head|tail|stat|du|wc|file|find|grep|tree|less|more|cd';
const OS_DENIAL = /\bEPERM\b|Operation not permitted/i;

/** macOS asks per app before Desktop/Documents/Downloads open; a refused answer shows up as a bare EPERM. */
function isFilesAndFoldersDenial(toolName: string, result: Record<string, unknown>, metadata: Record<string, unknown>): boolean {
  if (process.platform !== 'darwin') return false;
  const text = cuaFailureText(result);
  if (!OS_DENIAL.test(text)) return false;
  const home = homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const folder = `(?:~|${home})/(?:Desktop|Documents|Downloads)(?=$|[/\\s'":,)])`;
  const protectedPath = new RegExp(`(?:^|[\\s'"(=:])${folder}`);
  if (!protectedPath.test(text)) return false;
  if (FILE_READ_TOOLS.has(toolName)) return (result.code ?? metadata.code) === 'FS_ERROR';
  if (toolName !== 'Bash') return false;
  // A proven sandbox write denial belongs to the widen-sandbox card, not to macOS privacy settings.
  if (sandboxDeniedWritePath(text) !== undefined) return false;
  // Neo's own seatbelt also refuses every write outside the workspace with the same generic text, so absence of a write
  // proof is not enough: the failing command itself must be a read-only one (`ls: <path>: Operation not permitted`).
  const readOnlyLine = new RegExp(`^\\s*(?:-?bash: (?:line \\d+: )?)?(?:${READ_ONLY_COMMANDS}): ${folder}[^\\n]*(?:Operation not permitted|EPERM)`, 'im');
  return readOnlyLine.test(text);
}

/** A failed MCP result keeps the driver's text in `output`; `error` is only the generic backfill from ensureFailedToolResultError. */
export function cuaFailureText(result: { error?: unknown; output?: unknown }): string {
  return [result.error, result.output].filter((part): part is string => typeof part === 'string').join('\n');
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Which pane a denied cua call needs: the helper's own state wins, the error text is the fallback. */
function cuaPane(
  errorText: string,
  state: CuaHelperPermissionState | undefined,
  allowGrantedFallback?: (pane: 'screenCapture' | 'accessibility') => boolean,
): 'screenCapture' | 'accessibility' | null {
  const hint = /screen[ _-]?(?:recording|capture)/i.test(errorText) ? 'screenCapture'
    : /accessibility/i.test(errorText) ? 'accessibility' : null;
  if (state?.status !== 'known') return hint;
  const denied = [state.screenRecording === false && 'screenCapture', state.accessibility === false && 'accessibility']
    .filter((pane): pane is 'screenCapture' | 'accessibility' => pane !== false);
  if (hint && (denied.includes(hint) || allowGrantedFallback?.(hint))) return hint;
  return denied[0] ?? null;
}

/** Only S1's three permission classes are actionable; other failures remain with their owners. */
export function classifyEnvBlocker(input: {
  toolName: string; result: unknown; sessionId: string; runId: string;
  /** Helper-identity state for mcp__cua-driver__* denials; absent when the probe was unavailable. */
  cuaPermissions?: CuaHelperPermissionState;
  /** When a previously parked helper blocker is refused again even though the probe reads true (e.g. helper needs restart), keep the hint card. */
  allowGrantedCuaFallback?: (pane: 'screenCapture' | 'accessibility') => boolean;
}): EnvAssistNotice | null {
  const result = record(input.result);
  const metadata = record(result.metadata ?? result.meta);
  const surface = record(metadata.computerSurface);
  // Neo's own protected-target and per-action consent fences are not OS permissions.
  if (surface.approvalScope === 'blocked' || ['protected app', 'approval required'].includes(String(surface.blockedReason))) return null;
  // An exit-status echo may succeed after rm fails. Match the denial before checking the shell's exit status.
  const deleteDenials = input.toolName === 'Bash' ? approvedRmPrivacyDenials(input.sessionId, cuaFailureText(result)) : [];
  if (result.success !== false && result.ok !== false && !deleteDenials.length) return null;
  let blocker: EnvBlockerClass;
  let target: string;
  let pane: 'automation' | 'calendars' | 'accessibility' | 'screenCapture' | 'filesAndFolders';
  if (CALENDAR_TOOLS.has(input.toolName) && (result.code ?? metadata.code) === 'not_authorized') {
    blocker = 'perm_calendars';
    target = 'calendar';
    pane = 'calendars';
  } else if (AUTOMATION_TARGETS[input.toolName] && ['not_authorized', 'awaiting_permission'].includes(String(result.code ?? metadata.code))) {
    // The card's button asks for Automation. When that is already allowed and macOS asks about the reminders
    // themselves, the button cannot help, so the tool row and the reply point to the dialog without a card.
    if (String(result.code ?? metadata.code) === 'awaiting_permission' && AUTOMATION_TARGETS[input.toolName] === 'reminders'
      && isDataAccessPending(AUTOMATION_BUNDLE_IDS.reminders)) return null;
    blocker = 'perm_automation';
    target = AUTOMATION_TARGETS[input.toolName];
    pane = 'automation';
  } else if (['screenshot', 'computer_use'].includes(input.toolName)) {
    const cause = detectScreenshotFailureCause({
      platform: process.platform, env: process.env,
      message: typeof result.error === 'string' ? result.error : undefined,
      stderr: typeof metadata.stderr === 'string' ? metadata.stderr : undefined,
    });
    // A non-graphical session cannot be repaired by granting capture permission.
    if (cause.kind === 'ssh_session_no_gui' || cause.kind === 'no_display_server') return null;
    if (cause.kind === 'screen_recording_permission' || metadata.failureCause === 'screen_recording_permission') {
      blocker = 'perm_screen_recording'; target = 'screen'; pane = 'screenCapture';
    } else if (process.platform === 'darwin' && input.toolName === 'computer_use' && ['permission_denied', 'ax_unavailable'].includes(String(metadata.failureKind))) {
      blocker = 'perm_accessibility'; target = 'computer'; pane = 'accessibility';
    } else return null;
  } else if (metadata.code === CONNECTOR_SCRIPT_BLOCKED_CODE && typeof metadata.connectorTarget === 'string') {
    // A script stopped because its app is refused: same card as that app's connector tools.
    const calendar = metadata.connectorTarget === 'calendar';
    blocker = calendar ? 'perm_calendars' : 'perm_automation';
    target = metadata.connectorTarget;
    pane = calendar ? 'calendars' : 'automation';
  } else if (parseCuaToolName(input.toolName) !== null && classifyCuaFailure(cuaFailureText(result)) === 'permission') {
    const cuaTarget = cuaPane(cuaFailureText(result), input.cuaPermissions, input.allowGrantedCuaFallback);
    if (!cuaTarget) return null;
    const screen = cuaTarget === 'screenCapture';
    blocker = screen ? 'perm_screen_recording' : 'perm_accessibility';
    target = screen ? 'helperScreen' : 'helperComputer';
    pane = cuaTarget;
    return {
      id: `${input.runId}|${blocker}|${target}`,
      sessionId: input.sessionId, runId: input.runId, class: blocker,
      target: { id: target, labelKey: `env.target.${target}` },
      phase: 'needs_user', sentenceKey: `env.sentence.${target}`,
      action: { kind: 'request_grant', labelKey: `env.allow.${target}`, payload: { pane } },
      resume: { mode: 'manual' }, updatedAt: Date.now(),
    };
  } else if (deleteDenials.length || isFilesAndFoldersDenial(input.toolName, result, metadata)) {
    for (const denial of deleteDenials) recordApprovedRmPrivacyDenial(input.sessionId, input.runId, denial);
    blocker = 'perm_files';
    target = 'files';
    pane = 'filesAndFolders';
  } else {
    const login = resolveLoginExpiredTarget(input.toolName, result.code ?? metadata.code, metadata);
    if (!login) return null;
    // Non-parkable runs (sub-agents, non-durable hosts) reach classify without a parked block: nothing resumes
    // them, so the card may not promise auto-continue — it says sign in, then try again (like the model guidance).
    return {
      id: `${input.runId}|login_expired|${login.target}`,
      sessionId: input.sessionId, runId: input.runId, class: 'login_expired',
      target: { id: login.target, labelKey: `env.target.${login.target}` },
      phase: 'needs_user', sentenceKey: 'env.sentence.loginExpiredRetry',
      action: { kind: 'reauthorize', labelKey: 'env.allow.loginExpired', payload: { serverName: login.target } },
      resume: { mode: 'manual' }, updatedAt: Date.now(),
    };
  }
  return {
    id: `${input.runId}|${blocker}|${target}`,
    sessionId: input.sessionId, runId: input.runId, class: blocker,
    target: { id: target, labelKey: `env.target.${target}` },
    phase: 'needs_user', sentenceKey: deleteDenials.length ? 'env.sentence.filesDelete' : `env.sentence.${target}`,
    action: { kind: 'open_settings_pane', labelKey: `env.allow.${target}`, payload: { pane } },
    resume: { mode: 'manual' }, updatedAt: Date.now(),
  };
}

// ============================================================================
// Model-level quota & capability classification (ADR-090 S6)
// ============================================================================

const MODEL_CAPABILITY_PATTERN =
  /model_not_allowed|subscription plan does not include access|(?:does not|doesn't|not)\s+support\s+(?:images?|vision|tools?|function\s+calling)|unsupported\s+(?:model|capability|parameter)/i;

function extractModelErrorTextAndStatus(error: unknown): { message: string; statusCode?: number } {
  if (typeof error === 'string') return { message: error };
  const parts: string[] = [];
  let statusCode: number | undefined;
  const seen = new Set<unknown>();
  let cursor: unknown = error;
  for (let depth = 0; depth < 6 && cursor != null && typeof cursor === 'object' && !seen.has(cursor); depth += 1) {
    seen.add(cursor);
    const entry = cursor as Record<string, unknown>;
    statusCode ??= getModelErrorStatus(entry);
    if (typeof entry.message === 'string' && entry.message.trim()) parts.push(entry.message.trim());
    if (typeof entry.responseBody === 'string' && entry.responseBody.trim()) parts.push(entry.responseBody.trim());
    cursor = entry.cause;
  }
  return { message: parts.join('\n'), statusCode };
}

/** If a 429 usage_limit carries a near resetAt timestamp, return its dueAt epoch ms so quota_wait can park on it. */
export function resolveModelNearQuotaResetDueAt(error: unknown, now = Date.now()): number | undefined {
  const usageLimit = detectUsageLimit(error);
  if (!usageLimit?.resetAt) return undefined;
  const dueAt = Date.parse(usageLimit.resetAt);
  if (!Number.isFinite(dueAt)) return undefined;
  const waitMs = dueAt - now;
  return isQuotaSuspendWaitMs(waitMs) && waitMs <= NEAR_QUOTA_RESET_MAX_MS ? dueAt : undefined;
}

/**
 * Classify a model-call error into quota_exhausted or model_capability (or null for transient/auth/near-reset errors).
 * Reuses classifyModelErrorMessage and detectUsageLimit; never leaks raw error text into user-visible notices.
 */
export function classifyModelEnvBlockerClass(
  error: unknown,
  now = Date.now(),
): 'quota_exhausted' | 'model_capability' | null {
  if (isQuotaWaitSuspendError(error)) return null;
  const { message, statusCode } = extractModelErrorTextAndStatus(error);
  const diagnostic = classifyModelErrorMessage(message, statusCode);
  const usageLimit = detectUsageLimit(error);
  if (usageLimit) {
    if (resolveModelNearQuotaResetDueAt(error, now) !== undefined) return null;
    return 'quota_exhausted';
  }
  // Some providers report a quota denial with an authorization status.
  const quotaInBody = diagnostic?.code === 'auth_failed'
    && classifyModelErrorMessage(message)?.code === 'quota_exhausted';
  if (diagnostic?.code === 'quota_exhausted' || quotaInBody || hasInsufficientBalanceSignal(error)) {
    return 'quota_exhausted';
  }
  if (
    diagnostic?.code === 'unsupported_temperature'
    || diagnostic?.code === 'fallback_not_configured'
    || getModelUnavailableMarker(error) !== undefined
    || MODEL_CAPABILITY_PATTERN.test(message)
  ) {
    return 'model_capability';
  }
  return null;
}

/**
 * Build the single user-facing EnvAssistNotice for a model quota/capability failure.
 * Uses provider display names only — never provider error bodies, HTTP status codes, /model or /login.
 */
export function classifyModelEnvBlocker(input: {
  error: unknown;
  provider: string;
  providerDisplayName?: string;
  sessionId: string;
  runId: string;
  candidate: { provider: string; model: string; displayName: string } | null;
  now?: number;
}): EnvAssistNotice | null {
  const now = input.now ?? Date.now();
  const blocker = classifyModelEnvBlockerClass(input.error, now);
  if (!blocker) return null;

  const fromDisplayName = getProviderDisplayName(input.provider)
    || input.providerDisplayName
    || input.provider;
  const id = `${input.runId}|${blocker}|${input.provider}`;

  if (input.candidate) {
    const toDisplayName = getProviderDisplayName(input.candidate.provider)
      || input.candidate.displayName
      || input.candidate.provider;
    return {
      id,
      sessionId: input.sessionId,
      runId: input.runId,
      class: blocker,
      target: { id: input.provider, labelKey: `env.target.${input.provider}` },
      phase: 'needs_user',
      sentenceKey: blocker === 'quota_exhausted' ? 'env.sentence.quotaSwitch' : 'env.sentence.capabilitySwitch',
      sentenceParams: { from: fromDisplayName, to: toDisplayName },
      action: {
        kind: 'confirm_model_switch',
        labelKey: 'env.action.confirmModelSwitch',
        payload: { provider: input.candidate.provider, model: input.candidate.model },
      },
      resume: { mode: 'manual' },
      updatedAt: now,
    };
  }

  return {
    id,
    sessionId: input.sessionId,
    runId: input.runId,
    class: blocker,
    target: { id: input.provider, labelKey: `env.target.${input.provider}` },
    phase: 'needs_user',
    sentenceKey: blocker === 'quota_exhausted' ? 'env.sentence.quotaNoModel' : 'env.sentence.capabilityNoModel',
    sentenceParams: { from: fromDisplayName },
    action: {
      kind: 'open_app_settings',
      labelKey: 'env.action.addModel',
      payload: { route: 'settings/models' },
    },
    resume: { mode: 'manual' },
    updatedAt: now,
  };
}
