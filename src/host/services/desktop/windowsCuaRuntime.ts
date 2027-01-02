// ============================================================================
// Windows CUA Runtime (ChildSession Isolation + WDA/UIA Launch Contract)
// ============================================================================
// Coordinates Windows `cua-driver.exe` (0.92.2+ with sibling `cua-driver-uia.exe`)
// with `WindowsChildSessionAdapter` so background GUI automation runs inside an
// isolated RDP Child Session rather than hijacking the user's active desktop.
//
// Core safety invariant:
//   - Default mode is strictly isolated (`child_session`).
//   - If ChildSession isolation is unavailable, runtime FAILS CLOSED with a
//     structured WIN_CUA_* error code and actionable remediation.
//   - Foreground execution (`foreground_consented`) is ONLY allowed when the
//     caller passes BOTH `allowForegroundFallback: true`,
//     `userConsentedForeground: true`, and a non-empty `consentAuditId`.
// ============================================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  WindowsChildSessionAdapter,
  type WindowsChildSessionAdapterOptions,
  type WindowsChildSessionHandle,
  type WindowsChildSessionProbeResult,
  type WindowsCuaErrorCode,
} from './windowsChildSessionAdapter';

type WindowsCuaExecutionMode = 'child_session' | 'foreground_consented';
type WindowsCuaLaunchMode = WindowsCuaExecutionMode | 'child_session_required';

interface WindowsCuaLaunchConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  mode: WindowsCuaLaunchMode;
  childSessionId?: number;
}

interface WindowsCuaPreflightResult {
  ready: boolean;
  recommendedMode: WindowsCuaExecutionMode | 'unavailable';
  driverPath: string;
  driverPresent: boolean;
  uiaHelperPresent: boolean;
  childSession: WindowsChildSessionProbeResult;
  errorCode?: WindowsCuaErrorCode;
  message?: string;
  remediation?: string;
}

interface WindowsCuaStartRequest {
  /** Path to cua-driver.exe (absolute path or PATH binary name). */
  driverPath?: string;
  /** Optional display dimensions for the isolated child session. */
  width?: number;
  height?: number;
  /** Optional label for diagnostics/session tagging. */
  sessionLabel?: string;
  /**
   * Explicit opt-in to fall back to user foreground when ChildSession is unavailable.
   * Defaults to false (fail-closed).
   */
  allowForegroundFallback?: boolean;
  /** Must be true alongside allowForegroundFallback to prove explicit user consent. */
  userConsentedForeground?: boolean;
  /** Non-empty approval/audit identifier recorded when foreground consent was granted. */
  consentAuditId?: string;
}

type WindowsCuaStartResult =
  | {
      ok: true;
      mode: WindowsCuaExecutionMode;
      launchConfig: WindowsCuaLaunchConfig;
      session: WindowsChildSessionHandle | null;
      warningCode?: WindowsCuaErrorCode;
      warningMessage?: string;
    }
  | {
      ok: false;
      errorCode: WindowsCuaErrorCode;
      underlyingErrorCode?: WindowsCuaErrorCode;
      message: string;
      remediation: string;
      preflight?: WindowsCuaPreflightResult;
    };

interface WindowsCuaRuntimeOptions {
  adapter?: WindowsChildSessionAdapter;
  adapterOptions?: WindowsChildSessionAdapterOptions;
  defaultDriverPath?: string;
  /** Override filesystem existence check for deterministic CI/Linux tests. */
  fileExists?: (filePath: string) => boolean;
}

const WINDOWS_UIA_HELPER_NAME = 'cua-driver-uia.exe';

function defaultFileExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isBareCommandName(command: string): boolean {
  return !command.includes('/') && !command.includes('\\');
}

export class WindowsCuaRuntime {
  private readonly adapter: WindowsChildSessionAdapter;
  private readonly defaultDriverPath: string;
  private readonly fileExists: (filePath: string) => boolean;
  private activeLaunch: WindowsCuaLaunchConfig | null = null;

  constructor(options: WindowsCuaRuntimeOptions = {}) {
    this.adapter = options.adapter ?? new WindowsChildSessionAdapter(options.adapterOptions);
    this.defaultDriverPath = options.defaultDriverPath ?? 'cua-driver.exe';
    this.fileExists = options.fileExists ?? defaultFileExists;
  }

  /**
   * Builds a clean stdio MCP launch configuration for Windows `cua-driver.exe`,
   * applying ChildSession targeting when a child session ID is provided via
   * active session handle or `CODE_AGENT_WIN_CHILD_SESSION_ID`.
   * Never emits `foreground_consented` unless a non-empty `consentAuditId` is supplied.
   */
  static buildMcpLaunchConfig(
    driverPath: string,
    env: NodeJS.ProcessEnv = process.env,
    sessionHandle?: WindowsChildSessionHandle | null,
    mode?: WindowsCuaLaunchMode,
    consentAuditId?: string,
  ): WindowsCuaLaunchConfig {
    const rawEnvSessionId = env.CODE_AGENT_WIN_CHILD_SESSION_ID?.trim();
    const parsedEnvSessionId = rawEnvSessionId && /^\d+$/.test(rawEnvSessionId)
      ? Number.parseInt(rawEnvSessionId, 10)
      : undefined;
    const childSessionId = sessionHandle?.sessionId
      ?? (parsedEnvSessionId && parsedEnvSessionId > 0 ? parsedEnvSessionId : undefined);
    const trimmedConsentId = consentAuditId?.trim();
    let resolvedMode: WindowsCuaLaunchMode;
    if (mode === 'foreground_consented') {
      resolvedMode = trimmedConsentId ? 'foreground_consented' : 'child_session_required';
    } else if (mode === 'child_session') {
      resolvedMode = childSessionId !== undefined ? 'child_session' : 'child_session_required';
    } else if (mode === 'child_session_required') {
      resolvedMode = 'child_session_required';
    } else {
      resolvedMode = childSessionId !== undefined ? 'child_session' : 'child_session_required';
    }

    const launchEnv: Record<string, string> = {
      CUA_DRIVER_RS_UPDATE_CHECK: '0',
      CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
      CUA_DRIVER_UIA_BACKGROUND: '1',
      CUA_DRIVER_ISOLATION_MODE: resolvedMode,
      ...(childSessionId !== undefined
        ? { CUA_DRIVER_WINDOWS_SESSION_ID: String(childSessionId) }
        : {}),
      ...(resolvedMode === 'foreground_consented' && trimmedConsentId
        ? { CUA_DRIVER_FOREGROUND_CONSENT_ID: trimmedConsentId }
        : {}),
    };

    return {
      command: driverPath,
      args: ['mcp'],
      env: launchEnv,
      mode: resolvedMode,
      ...(childSessionId !== undefined ? { childSessionId } : {}),
    };
  }

  getActiveLaunch(): WindowsCuaLaunchConfig | null {
    return this.activeLaunch
      ? {
          ...this.activeLaunch,
          args: [...this.activeLaunch.args],
          env: { ...this.activeLaunch.env },
        }
      : null;
  }

  private checkDriverFiles(driverPath: string): { driverPresent: boolean; uiaHelperPresent: boolean } {
    if (isBareCommandName(driverPath)) {
      // PATH resolution is verified at spawn time; assume PATH-based install.
      return { driverPresent: true, uiaHelperPresent: true };
    }
    const driverPresent = this.fileExists(driverPath);
    const siblingUia = path.join(path.dirname(driverPath), WINDOWS_UIA_HELPER_NAME);
    const uiaHelperPresent = driverPresent && this.fileExists(siblingUia);
    return { driverPresent, uiaHelperPresent };
  }

  async preflight(driverPath = this.defaultDriverPath): Promise<WindowsCuaPreflightResult> {
    const { driverPresent, uiaHelperPresent } = this.checkDriverFiles(driverPath);
    const childSession = await this.adapter.probeCapability();

    if (!driverPresent || !uiaHelperPresent) {
      return {
        ready: false,
        recommendedMode: 'unavailable',
        driverPath,
        driverPresent,
        uiaHelperPresent,
        childSession,
        errorCode: 'WIN_CUA_DRIVER_MISSING',
        message: !driverPresent
          ? `Windows cua-driver binary not found at ${driverPath}.`
          : `Windows UIA helper (${WINDOWS_UIA_HELPER_NAME}) missing next to ${driverPath}.`,
        remediation:
          'Fetch the locked Windows cua-driver release via `bash scripts/fetch-cua-driver.sh` (or install via official install.ps1).',
      };
    }

    if (!childSession.available) {
      return {
        ready: false,
        recommendedMode: 'unavailable',
        driverPath,
        driverPresent,
        uiaHelperPresent,
        childSession,
        errorCode: childSession.errorCode ?? 'WIN_CUA_CHILD_SESSION_START_FAILED',
        message: childSession.message ?? 'Windows ChildSession isolation is unavailable.',
        remediation:
          childSession.remediation
          ?? 'Enable RDP Child Sessions on Windows Pro/Enterprise, or request explicit foreground consent.',
      };
    }

    return {
      ready: true,
      recommendedMode: 'child_session',
      driverPath,
      driverPresent,
      uiaHelperPresent,
      childSession,
    };
  }

  async startSession(request: WindowsCuaStartRequest = {}): Promise<WindowsCuaStartResult> {
    const driverPath = request.driverPath ?? this.defaultDriverPath;
    const preflight = await this.preflight(driverPath);

    if (!preflight.driverPresent || !preflight.uiaHelperPresent) {
      return {
        ok: false,
        errorCode: 'WIN_CUA_DRIVER_MISSING',
        message: preflight.message ?? `Windows cua-driver missing at ${driverPath}.`,
        remediation:
          preflight.remediation
          ?? 'Run `bash scripts/fetch-cua-driver.sh` to stage cua-driver.exe and cua-driver-uia.exe.',
        preflight,
      };
    }

    const ensured = await this.adapter.ensureChildSession({
      width: request.width,
      height: request.height,
      sessionLabel: request.sessionLabel,
    });

    if (ensured.ok) {
      const launchConfig = WindowsCuaRuntime.buildMcpLaunchConfig(
        driverPath,
        process.env,
        ensured.handle,
        'child_session',
      );
      this.activeLaunch = launchConfig;
      return {
        ok: true,
        mode: 'child_session',
        launchConfig,
        session: ensured.handle,
      };
    }

    // Fail-closed: NEVER silently fall back to hijacking the user's active desktop.
    const hasExplicitForegroundConsent =
      request.allowForegroundFallback === true
      && request.userConsentedForeground === true
      && typeof request.consentAuditId === 'string'
      && request.consentAuditId.trim().length > 0;

    if (hasExplicitForegroundConsent && ensured.errorCode !== 'WIN_CUA_PLATFORM_UNSUPPORTED') {
      const launchConfig = WindowsCuaRuntime.buildMcpLaunchConfig(
        driverPath,
        process.env,
        null,
        'foreground_consented',
        request.consentAuditId!.trim(),
      );
      this.activeLaunch = launchConfig;
      return {
        ok: true,
        mode: 'foreground_consented',
        launchConfig,
        session: null,
        warningCode: ensured.errorCode,
        warningMessage: ensured.message,
      };
    }

    const errorCode: WindowsCuaErrorCode =
      ensured.errorCode === 'WIN_CUA_PLATFORM_UNSUPPORTED'
        ? 'WIN_CUA_PLATFORM_UNSUPPORTED'
        : request.allowForegroundFallback === true
          ? 'WIN_CUA_FOREGROUND_CONSENT_REQUIRED'
          : ensured.errorCode;

    return {
      ok: false,
      errorCode,
      ...(errorCode !== ensured.errorCode ? { underlyingErrorCode: ensured.errorCode } : {}),
      message:
        errorCode === 'WIN_CUA_FOREGROUND_CONSENT_REQUIRED'
          ? `Isolated ChildSession unavailable (${ensured.errorCode}); explicit user consent with consentAuditId is required before using foreground mode.`
          : ensured.message,
      remediation: ensured.remediation,
      preflight,
    };
  }

  async stopSession(): Promise<{ ok: boolean; sessionId?: number }> {
    const active = this.adapter.getActiveHandle();
    this.activeLaunch = null;
    if (!active) return { ok: true };
    return this.adapter.teardownChildSession(active.sessionId);
  }
}
