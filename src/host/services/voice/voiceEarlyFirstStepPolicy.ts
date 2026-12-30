import {
  getStrictBrowserComputerActionCatalogEntry,
  normalizeBrowserComputerCatalogToolName,
} from '../../../shared/utils/browserComputerActionCatalog';
import type { ToolExecutionResult } from '../../tools/types';
import type { ToolDefinition } from '../../../shared/contract';
import { parseCuaToolName } from '../../permissions/cuaAppTarget';
import {
  DEFAULT_DENIED_APPS,
  isDeniedComputerSurfaceApp,
} from '../desktop/computerSurfaceSafety';
import { validateBrowserWorkbenchUrl } from '../infra/browser/browserUrlPolicy';
import { CUA_TOOL_PREFIX } from '../../agent/runtime/doomLoopGuard';

export type EarlyFirstStepAction =
  | { kind: 'open_application'; targetApp: string }
  | { kind: 'navigate'; url: string };

interface EarlyFirstStepValidationOk {
  ok: true;
  normalized: EarlyFirstStepAction;
  actionKey: string;
  label: string;
}

interface EarlyFirstStepValidationFailure {
  ok: false;
  code:
    | 'INVALID_TARGET_APP'
    | 'DENIED_TARGET_APP'
    | 'INVALID_URL'
    | 'DISALLOWED_URL_SCHEME'
    | 'BLOCKED_URL_HOST'
    | 'CATALOG_ACTION_NOT_PERMITTED'
    | 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED'
    | 'TOOL_UNAVAILABLE';
  reason: string;
}

type EarlyFirstStepValidationResult =
  | EarlyFirstStepValidationOk
  | EarlyFirstStepValidationFailure;

interface ProductionEarlyFirstStepToolCall {
  toolName: string;
  params: Record<string, unknown>;
  action: EarlyFirstStepAction;
  actionKey: string;
  label: string;
}

const VAGUE_APP_NAMES = new Set([
  'it',
  'that',
  'this',
  'something',
  'anything',
  'app',
  'an app',
  'the app',
  'application',
  'program',
  'software',
  'browser',
  'a browser',
  'the browser',
  'page',
  'a page',
  'the page',
  'website',
  'site',
  'window',
  'file',
  'document',
  'folder',
]);

const MAX_APP_NAME_LENGTH = 80;
const ALLOWED_NAVIGATE_PROTOCOLS = new Set(['http:', 'https:']);

const MACOS_APP_ALIASES: Record<string, string> = {
  notepad: 'Notes',
  note: 'Notes',
  notes: 'Notes',
  applenotes: 'Notes',
  textedit: 'TextEdit',
  texteditor: 'TextEdit',
  '\u8bb0\u4e8b\u672c': 'Notes',
  '\u5907\u5fd8\u5f55': 'Notes',
  '\u5099\u5fd8\u9304': 'Notes',
  '\u6587\u672c\u7f16\u8f91': 'TextEdit',
  '\u6587\u672c\u7f16\u8f91\u5668': 'TextEdit',
  '\u8ba1\u7b97\u5668': 'Calculator',
  '\u65e5\u5386': 'Calendar',
  '\u63d0\u9192\u4e8b\u9879': 'Reminders',
  '\u90ae\u4ef6': 'Mail',
  '\u8bbf\u8fbe': 'Finder',
  '\u97f3\u4e50': 'Music',
  '\u5fae\u4fe1': 'WeChat',
  '\u98de\u4e66': 'Lark',
  '\u9884\u89c8': 'Preview',
  '\u7ec8\u7aef': 'Terminal',
  '\u7cfb\u7edf\u8bbe\u7f6e': 'System Settings',
  '\u7cfb\u7edf\u504f\u597d\u8bbe\u7f6e': 'System Preferences',
  '\u94a5\u5319\u4e32\u8bbf\u95ee': 'Keychain Access',
};

function cleanTargetApp(raw: string): string {
  const trimmed = raw.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!trimmed) return '';
  const normalizedKey = trimmed.toLowerCase().replace(/[\s._-]+/g, '');
  return MACOS_APP_ALIASES[trimmed] ?? MACOS_APP_ALIASES[normalizedKey] ?? trimmed;
}

export function canonicalEarlyActionKey(action: EarlyFirstStepAction): string {
  if (action.kind === 'open_application') {
    return `open_application:${cleanTargetApp(action.targetApp).toLowerCase()}`;
  }
  try {
    const parsed = new URL(action.url.trim());
    return `navigate:${parsed.toString()}`;
  } catch {
    return `navigate:${action.url.trim().toLowerCase()}`;
  }
}

export function validateEarlyFirstStepAction(
  action: EarlyFirstStepAction,
  workbenchPolicy: { allowedHosts: string[]; blockedHosts: string[] } = { allowedHosts: [], blockedHosts: [] },
): EarlyFirstStepValidationResult {
  if (action.kind === 'open_application') {
    const catalog = getStrictBrowserComputerActionCatalogEntry('computer_use', 'open_application');
    if (catalog?.consequence !== 'no_external_side_effect') {
      return {
        ok: false,
        code: 'CATALOG_ACTION_NOT_PERMITTED',
        reason: 'open_application is not permitted by the action catalog.',
      };
    }
    const targetApp = cleanTargetApp(action.targetApp);
    if (
      !targetApp
      || targetApp.length > MAX_APP_NAME_LENGTH
      || /[\r\n\t\0]/.test(targetApp)
      || VAGUE_APP_NAMES.has(targetApp.toLowerCase())
    ) {
      return {
        ok: false,
        code: 'INVALID_TARGET_APP',
        reason: 'Target application name is missing or ambiguous.',
      };
    }
    if (isDeniedComputerSurfaceApp(targetApp, DEFAULT_DENIED_APPS)) {
      return {
        ok: false,
        code: 'DENIED_TARGET_APP',
        reason: `Protected application "${targetApp}" is blocked from early open.`,
      };
    }
    const normalized: EarlyFirstStepAction = { kind: 'open_application', targetApp };
    return {
      ok: true,
      normalized,
      actionKey: canonicalEarlyActionKey(normalized),
      label: targetApp,
    };
  }

  const catalog = getStrictBrowserComputerActionCatalogEntry('browser_action', 'navigate');
  if (catalog?.consequence !== 'no_external_side_effect') {
    return {
      ok: false,
      code: 'CATALOG_ACTION_NOT_PERMITTED',
      reason: 'navigate is not permitted by the action catalog.',
    };
  }
  const rawUrl = action.url.trim();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      code: 'INVALID_URL',
      reason: 'Web destination is not a valid URL.',
    };
  }
  if (!ALLOWED_NAVIGATE_PROTOCOLS.has(parsed.protocol)) {
    return {
      ok: false,
      code: 'DISALLOWED_URL_SCHEME',
      reason: `URL scheme "${parsed.protocol}" is not permitted for early navigation.`,
    };
  }
  if (!parsed.hostname) {
    return {
      ok: false,
      code: 'INVALID_URL',
      reason: 'Web destination is missing a hostname.',
    };
  }
  const policyCheck = validateBrowserWorkbenchUrl(parsed.toString(), workbenchPolicy);
  if (!policyCheck.allowed) {
    return {
      ok: false,
      code: 'BLOCKED_URL_HOST',
      reason: policyCheck.reason,
    };
  }
  const normalizedUrl = parsed.toString();
  const normalized: EarlyFirstStepAction = { kind: 'navigate', url: normalizedUrl };
  return {
    ok: true,
    normalized,
    actionKey: canonicalEarlyActionKey(normalized),
    label: parsed.hostname,
  };
}

function supportsLegacyOpenApplication(def: ToolDefinition | undefined): boolean {
  if (!def) return false;
  const actionProp = def.inputSchema?.properties?.action;
  if (!actionProp || !Array.isArray(actionProp.enum)) return false;
  return actionProp.enum.includes('open_application');
}

export function resolveProductionEarlyFirstStepToolCall(
  action: EarlyFirstStepAction,
  getDefinition: (name: string) => ToolDefinition | undefined,
  workbenchPolicy?: { allowedHosts: string[]; blockedHosts: string[] },
): { ok: true; call: ProductionEarlyFirstStepToolCall } | EarlyFirstStepValidationFailure {
  const validated = validateEarlyFirstStepAction(action, workbenchPolicy);
  if (!validated.ok) return validated;

  if (validated.normalized.kind === 'open_application') {
    const cuaLaunchName = `${CUA_TOOL_PREFIX}launch_app`;
    if (getDefinition(cuaLaunchName)) {
      return {
        ok: true,
        call: {
          toolName: cuaLaunchName,
          params: { name: validated.normalized.targetApp },
          action: validated.normalized,
          actionKey: validated.actionKey,
          label: validated.label,
        },
      };
    }
    if (supportsLegacyOpenApplication(getDefinition('computer_use'))) {
      return {
        ok: true,
        call: {
          toolName: 'computer_use',
          params: { action: 'open_application', targetApp: validated.normalized.targetApp },
          action: validated.normalized,
          actionKey: validated.actionKey,
          label: validated.label,
        },
      };
    }
    return {
      ok: false,
      code: 'TOOL_UNAVAILABLE',
      reason: 'No registered application open tool is available in the production executor.',
    };
  }

  if (getDefinition('browser_action')) {
    return {
      ok: true,
      call: {
        toolName: 'browser_action',
        params: { action: 'navigate', url: validated.normalized.url, engine: 'managed' },
        action: validated.normalized,
        actionKey: validated.actionKey,
        label: validated.label,
      },
    };
  }
  if (getDefinition('Browser')) {
    return {
      ok: true,
      call: {
        toolName: 'Browser',
        params: { action: 'navigate', url: validated.normalized.url, engine: 'managed' },
        action: validated.normalized,
        actionKey: validated.actionKey,
        label: validated.label,
      },
    };
  }
  return {
    ok: false,
    code: 'TOOL_UNAVAILABLE',
    reason: 'No registered browser navigation tool is available in the production executor.',
  };
}

export const EARLY_FRONT_TOOL = `${CUA_TOOL_PREFIX}bring_to_front`;

// Copy the driver's structured receipt, never the human-readable output or
// proposed arguments. Keep a separate snapshot for the post-approval check.
export function earlyLaunchTarget(action: EarlyFirstStepAction, result: ToolExecutionResult) {
  const raw = result.metadata?.mcpStructuredContent;
  if (action.kind !== 'open_application' || !result.success || result.metadata?.executionStarted !== true
    || result.metadata.cancelled || !raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const data = raw as Record<string, unknown>;
  const pid = data.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return;
  const first = Array.isArray(data.windows) ? data.windows[0] as Record<string, unknown> | undefined : undefined;
  if (first?.pid !== undefined && first.pid !== pid) return;
  const windowId = data.window_id ?? first?.window_id;
  if (first?.window_id !== undefined && first.window_id !== windowId) return;
  if (windowId !== undefined && (typeof windowId !== 'number' || !Number.isSafeInteger(windowId))) return;
  return { action, pid, windowId };
}

/**
 * Hard executor-level boundary for bounded early first-step execution.
 * Rejects clicks, typing, submissions, hotkeys, and any tool/action outside
 * the two permissible reversible open classes.
 */
export function assertAllowedBoundedEarlyToolCall(
  toolName: string,
  params: Record<string, unknown>,
  workbenchPolicy?: { allowedHosts: string[]; blockedHosts: string[] },
  launch?: ReturnType<typeof earlyLaunchTarget>,
): EarlyFirstStepValidationResult {
  if (launch || toolName === EARLY_FRONT_TOOL) {
    if (launch && toolName === EARLY_FRONT_TOOL
      && Object.hasOwn(params, 'pid') && params.pid === launch.pid
      && Number.isSafeInteger(launch.pid) && launch.pid > 0
      && params.window_id === launch.windowId
      && (launch.windowId === undefined ? !Object.hasOwn(params, 'window_id')
        : Object.hasOwn(params, 'window_id') && Number.isSafeInteger(launch.windowId))
      && Reflect.ownKeys(params).every(key => key === 'pid' || key === 'window_id')) {
      return validateEarlyFirstStepAction(launch.action, workbenchPolicy);
    }
    return {
      ok: false,
      code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
      reason: 'Foreground action does not match the successful early launch.',
    };
  }
  const cuaBare = parseCuaToolName(toolName);
  if (cuaBare !== null) {
    if (cuaBare !== 'launch_app') {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: `Tool "${toolName}" is outside the bounded early-open boundary.`,
      };
    }
    const targetApp = typeof params.name === 'string' ? params.name : '';
    const extraKeys = Object.keys(params).filter((key) => key !== 'name');
    if (extraKeys.length > 0) {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: 'Unexpected parameters on bounded launch_app call.',
      };
    }
    return validateEarlyFirstStepAction({ kind: 'open_application', targetApp }, workbenchPolicy);
  }

  const catalogTool = normalizeBrowserComputerCatalogToolName(toolName);
  if (catalogTool === 'computer_use') {
    if (params.action !== 'open_application') {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: `computer_use action "${String(params.action ?? '')}" is not permitted in early first-step execution.`,
      };
    }
    const targetApp = typeof params.targetApp === 'string' ? params.targetApp : '';
    const allowedKeys = new Set(['action', 'targetApp']);
    if (Object.keys(params).some((key) => !allowedKeys.has(key))) {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: 'Unexpected parameters on bounded open_application call.',
      };
    }
    return validateEarlyFirstStepAction({ kind: 'open_application', targetApp }, workbenchPolicy);
  }

  if (catalogTool === 'browser_action') {
    if (params.action !== 'navigate') {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: `browser_action action "${String(params.action ?? '')}" is not permitted in early first-step execution.`,
      };
    }
    const url = typeof params.url === 'string' ? params.url : '';
    const allowedKeys = new Set(['action', 'url', 'engine']);
    if (Object.keys(params).some((key) => !allowedKeys.has(key))) {
      return {
        ok: false,
        code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
        reason: 'Unexpected parameters on bounded navigate call.',
      };
    }
    return validateEarlyFirstStepAction({ kind: 'navigate', url }, workbenchPolicy);
  }

  return {
    ok: false,
    code: 'EARLY_FIRST_STEP_ACTION_NOT_PERMITTED',
    reason: `Tool "${toolName}" is not permitted in early first-step execution.`,
  };
}
