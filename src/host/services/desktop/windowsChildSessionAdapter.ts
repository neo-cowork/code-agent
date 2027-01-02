// ============================================================================
// Windows ChildSession Isolation Adapter (Win32 RDP ChildSession + WDA/UIA)
// ============================================================================
// Provides an isolated, non-hijacking desktop execution boundary on Windows
// via RDP Child Sessions (WTSEnableChildSessions / WTSIsChildSessionsEnabled /
// WTSGetChildSessionId + mstsc ChildSession attachment).
//
// Security & UX contract:
//   - NEVER silently falls back to hijacking the user's active Console session.
//   - Fails closed with stable, actionable WIN_CUA_* error codes whenever
//     ChildSession isolation is unsupported or disabled (e.g. Windows Home
//     edition, disabled TermService, or missing EnableChildSessions policy).
//   - Supports an injected WindowsChildSessionCommandRunner for deterministic
//     CI/Linux verification without requiring live Win32 APIs.
// ============================================================================

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLogger } from '../infra/logger';

const execFileAsync = promisify(execFile);
const logger = createLogger('WindowsChildSessionAdapter');

export type WindowsCuaErrorCode =
  | 'WIN_CUA_PLATFORM_UNSUPPORTED'
  | 'WIN_CUA_EDITION_UNSUPPORTED'
  | 'WIN_CUA_RDP_POLICY_DISABLED'
  | 'WIN_CUA_ELEVATION_REQUIRED'
  | 'WIN_CUA_CHILD_SESSION_START_FAILED'
  | 'WIN_CUA_CAPTURE_UNAVAILABLE'
  | 'WIN_CUA_DRIVER_MISSING'
  | 'WIN_CUA_FOREGROUND_CONSENT_REQUIRED'
  | 'WIN_CUA_SESSION_NOT_READY';

interface WindowsCommandExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type WindowsChildSessionCommandRunner = (
  command: string,
  args: string[],
  options?: { timeoutMs?: number; env?: Record<string, string> },
) => Promise<WindowsCommandExecutionResult>;

export interface WindowsChildSessionProbeResult {
  available: boolean;
  platform: NodeJS.Platform;
  edition?: string;
  termServiceRunning: boolean;
  childSessionsEnabled: boolean;
  consoleSessionId?: number;
  activeChildSessionId?: number;
  supportsUiaIsolation: boolean;
  supportsWindowCapture: boolean;
  errorCode?: WindowsCuaErrorCode;
  message?: string;
  remediation?: string;
}

export interface WindowsChildSessionHandle {
  sessionId: number;
  consoleSessionId: number;
  isolationMode: 'rdp_child_session';
  sessionLabel: string;
  displayBounds: { width: number; height: number };
  createdAtMs: number;
  reused: boolean;
  status: 'ready';
}

type WindowsChildSessionEnsureResult =
  | { ok: true; handle: WindowsChildSessionHandle }
  | {
      ok: false;
      errorCode: WindowsCuaErrorCode;
      message: string;
      remediation: string;
      probe?: WindowsChildSessionProbeResult;
    };

export interface WindowsChildSessionAdapterOptions {
  /** Custom command runner for deterministic testing on Linux/macOS/Windows CI. */
  runner?: WindowsChildSessionCommandRunner;
  /** Platform override for testing Win32 logic on non-Windows hosts. */
  platform?: NodeJS.Platform;
  /** Wall-clock supplier for deterministic timestamps in tests. */
  now?: () => number;
  /** Default PowerShell command timeout in milliseconds. */
  timeoutMs?: number;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_DISPLAY_WIDTH = 1440;
const DEFAULT_DISPLAY_HEIGHT = 900;

/** Editions that do not ship the Remote Desktop / ChildSession server stack. */
const UNSUPPORTED_HOME_EDITION_RE = /\b(home|core|starter)\b/i;

/**
 * PowerShell probe script using Win32 Wtsapi32 P/Invoke + registry/service inspection.
 * Emits a single JSON object to stdout for deterministic parsing.
 */
const PROBE_CHILD_SESSION_PS = [
  '$ErrorActionPreference = "Stop"',
  '$edition = (Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion" -Name EditionID -ErrorAction SilentlyContinue).EditionID',
  '$termSvc = Get-Service -Name TermService -ErrorAction SilentlyContinue',
  '$termRunning = ($null -ne $termSvc -and $termSvc.Status -eq "Running")',
  '$regVal = (Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Terminal Server Client" -Name EnableChildSessions -ErrorAction SilentlyContinue).EnableChildSessions',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class NeoWtsChildSession {',
  '  [DllImport("wtsapi32.dll", SetLastError=true)] public static extern bool WTSIsChildSessionsEnabled(out bool enabled);',
  '  [DllImport("wtsapi32.dll", SetLastError=true)] public static extern bool WTSGetChildSessionId(out uint sessionId);',
  '  [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();',
  '}',
  '"@',
  '$wtsEnabled = $false',
  '[void][NeoWtsChildSession]::WTSIsChildSessionsEnabled([ref]$wtsEnabled)',
  '$childId = [uint32]0',
  '$hasChild = [NeoWtsChildSession]::WTSGetChildSessionId([ref]$childId)',
  '$consoleId = [NeoWtsChildSession]::WTSGetActiveConsoleSessionId()',
  '$wgcAvailable = ([System.Environment]::OSVersion.Version.Build -ge 18362)',
  '@{',
  '  edition = $edition',
  '  termServiceRunning = [bool]$termRunning',
  '  childSessionsEnabled = ([bool]$wtsEnabled -or ($regVal -eq 1))',
  '  consoleSessionId = [int]$consoleId',
  '  activeChildSessionId = if ($hasChild -and $childId -gt 0) { [int]$childId } else { $null }',
  '  supportsUiaIsolation = [bool]$termRunning',
  '  supportsWindowCapture = [bool]$wgcAvailable',
  '} | ConvertTo-Json -Compress',
].join('; ');

function buildStartChildSessionScript(width: number, height: number, sessionLabel: string): string {
  const safeWidth = Math.max(800, Math.min(3840, Math.round(width)));
  const safeHeight = Math.max(600, Math.min(2160, Math.round(height)));
  const safeLabel = sessionLabel.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48) || 'neo-cua-child';
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class NeoWtsChildStart {',
    '  [DllImport("wtsapi32.dll", SetLastError=true)] public static extern bool WTSIsChildSessionsEnabled(out bool enabled);',
    '  [DllImport("wtsapi32.dll", SetLastError=true)] public static extern bool WTSGetChildSessionId(out uint sessionId);',
    '  [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();',
    '}',
    '"@',
    '$enabled = $false',
    '[void][NeoWtsChildStart]::WTSIsChildSessionsEnabled([ref]$enabled)',
    'if (-not $enabled) { Write-Error "CHILD_SESSIONS_DISABLED"; exit 11 }',
    '$consoleId = [int][NeoWtsChildStart]::WTSGetActiveConsoleSessionId()',
    '$childId = [uint32]0',
    '$existing = [NeoWtsChildStart]::WTSGetChildSessionId([ref]$childId)',
    'if ($existing -and $childId -gt 0 -and [int]$childId -ne $consoleId) {',
    `  @{ sessionId = [int]$childId; consoleSessionId = $consoleId; reused = $true; label = "${safeLabel}"; width = ${safeWidth}; height = ${safeHeight} } | ConvertTo-Json -Compress`,
    '  exit 0',
    '}',
    '$rdpPath = Join-Path $env:TEMP ("neo-child-session-" + $PID + ".rdp")',
    `@("full address:s:localhost","enablecredsspsupport:i:1","desktopwidth:i:${safeWidth}","desktopheight:i:${safeHeight}","use multimon:i:0","audiomode:i:2","redirectclipboard:i:0","redirectprinters:i:0","session bpp:i:32") | Set-Content -Path $rdpPath -Encoding ASCII`,
    'Start-Process -FilePath "mstsc.exe" -ArgumentList @("/childsession", $rdpPath) -WindowStyle Minimized',
    '$deadline = (Get-Date).AddSeconds(10)',
    'while ((Get-Date) -lt $deadline) {',
    '  Start-Sleep -Milliseconds 250',
    '  $childId = [uint32]0',
    '  if ([NeoWtsChildStart]::WTSGetChildSessionId([ref]$childId) -and $childId -gt 0 -and [int]$childId -ne $consoleId) {',
    `    @{ sessionId = [int]$childId; consoleSessionId = $consoleId; reused = $false; label = "${safeLabel}"; width = ${safeWidth}; height = ${safeHeight} } | ConvertTo-Json -Compress`,
    '    exit 0',
    '  }',
    '}',
    'Write-Error "CHILD_SESSION_TIMEOUT"; exit 12',
  ].join('; ');
}

function buildTeardownChildSessionScript(sessionId: number): string {
  const safeId = Math.max(1, Math.floor(sessionId));
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class NeoWtsChildStop {',
    '  [DllImport("wtsapi32.dll", SetLastError=true)] public static extern bool WTSLogoffSession(IntPtr hServer, int sessionId, bool bWait);',
    '}',
    '"@',
    `$ok = [NeoWtsChildStop]::WTSLogoffSession([IntPtr]::Zero, ${safeId}, $false)`,
    '@{ loggedOff = [bool]$ok } | ConvertTo-Json -Compress',
  ].join('; ');
}

async function defaultCommandRunner(
  command: string,
  args: string[],
  options?: { timeoutMs?: number; env?: Record<string, string> },
): Promise<WindowsCommandExecutionResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: options?.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      windowsHide: true,
      env: options?.env ? { ...process.env, ...options.env } : process.env,
    });
    return { exitCode: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      code?: string | number;
      stdout?: string;
      stderr?: string;
    };
    const exitCode = typeof err.code === 'number' ? err.code : 1;
    return {
      exitCode,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? err.message ?? ''),
    };
  }
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export class WindowsChildSessionAdapter {
  private readonly runner: WindowsChildSessionCommandRunner;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private activeHandle: WindowsChildSessionHandle | null = null;

  constructor(options: WindowsChildSessionAdapterOptions = {}) {
    this.runner = options.runner ?? defaultCommandRunner;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  }

  getActiveHandle(): WindowsChildSessionHandle | null {
    return this.activeHandle ? { ...this.activeHandle, displayBounds: { ...this.activeHandle.displayBounds } } : null;
  }

  async probeCapability(): Promise<WindowsChildSessionProbeResult> {
    if (this.platform !== 'win32') {
      return {
        available: false,
        platform: this.platform,
        termServiceRunning: false,
        childSessionsEnabled: false,
        supportsUiaIsolation: false,
        supportsWindowCapture: false,
        errorCode: 'WIN_CUA_PLATFORM_UNSUPPORTED',
        message: `Windows ChildSession isolation requires win32 (current platform: ${this.platform}).`,
        remediation: 'Run Windows CUA isolation on Windows 10/11 Pro, Enterprise, or Windows Server.',
      };
    }

    const res = await this.runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PROBE_CHILD_SESSION_PS],
      { timeoutMs: this.timeoutMs },
    );
    const parsed = res.exitCode === 0 ? parseJsonRecord(res.stdout) : null;
    if (!parsed) {
      const stderr = res.stderr.trim();
      const elevationNeeded = /access is denied|unauthorizedaccess|privilege|elevation/i.test(stderr);
      return {
        available: false,
        platform: this.platform,
        termServiceRunning: false,
        childSessionsEnabled: false,
        supportsUiaIsolation: false,
        supportsWindowCapture: false,
        errorCode: elevationNeeded ? 'WIN_CUA_ELEVATION_REQUIRED' : 'WIN_CUA_CHILD_SESSION_START_FAILED',
        message: stderr || `ChildSession capability probe failed with exit code ${res.exitCode}.`,
        remediation: elevationNeeded
          ? 'Run the one-time ChildSession enablement step from an elevated PowerShell prompt.'
          : 'Verify PowerShell 5.1+ and Windows Terminal Services APIs (wtsapi32.dll) are accessible.',
      };
    }

    const edition = typeof parsed.edition === 'string' && parsed.edition.trim() ? parsed.edition.trim() : undefined;
    const termServiceRunning = parsed.termServiceRunning === true;
    const childSessionsEnabled = parsed.childSessionsEnabled === true;
    const consoleSessionId = positiveInt(parsed.consoleSessionId);
    const activeChildSessionId = positiveInt(parsed.activeChildSessionId);
    const supportsUiaIsolation = parsed.supportsUiaIsolation === true;
    const supportsWindowCapture = parsed.supportsWindowCapture === true;

    if (edition && UNSUPPORTED_HOME_EDITION_RE.test(edition)) {
      return {
        available: false,
        platform: this.platform,
        edition,
        termServiceRunning,
        childSessionsEnabled,
        ...(consoleSessionId !== undefined ? { consoleSessionId } : {}),
        ...(activeChildSessionId !== undefined ? { activeChildSessionId } : {}),
        supportsUiaIsolation: false,
        supportsWindowCapture,
        errorCode: 'WIN_CUA_EDITION_UNSUPPORTED',
        message: `Windows edition "${edition}" does not support RDP Child Sessions.`,
        remediation:
          'Upgrade to Windows 10/11 Pro or Enterprise for isolated background ChildSession CUA, or explicitly consent to foreground mode.',
      };
    }

    if (!termServiceRunning || !childSessionsEnabled) {
      return {
        available: false,
        platform: this.platform,
        ...(edition ? { edition } : {}),
        termServiceRunning,
        childSessionsEnabled,
        ...(consoleSessionId !== undefined ? { consoleSessionId } : {}),
        ...(activeChildSessionId !== undefined ? { activeChildSessionId } : {}),
        supportsUiaIsolation,
        supportsWindowCapture,
        errorCode: 'WIN_CUA_RDP_POLICY_DISABLED',
        message: !termServiceRunning
          ? 'Windows Remote Desktop Services (TermService) is not running.'
          : 'RDP Child Sessions policy (EnableChildSessions) is disabled on this machine.',
        remediation:
          'Enable Remote Desktop Services (TermService) and call WTSEnableChildSessions(TRUE) once as Administrator (see docs/architecture/windows-cua-isolation.md).',
      };
    }

    if (!supportsWindowCapture) {
      return {
        available: false,
        platform: this.platform,
        ...(edition ? { edition } : {}),
        termServiceRunning,
        childSessionsEnabled,
        ...(consoleSessionId !== undefined ? { consoleSessionId } : {}),
        ...(activeChildSessionId !== undefined ? { activeChildSessionId } : {}),
        supportsUiaIsolation,
        supportsWindowCapture: false,
        errorCode: 'WIN_CUA_CAPTURE_UNAVAILABLE',
        message: 'Windows Graphics Capture (WGC, Windows 10 1903+ / build 18362+) is unavailable.',
        remediation: 'Update Windows to 10 1903+ or Windows 11 so background WGC/WDA capture works inside Child Sessions.',
      };
    }

    return {
      available: true,
      platform: this.platform,
      ...(edition ? { edition } : {}),
      termServiceRunning,
      childSessionsEnabled,
      ...(consoleSessionId !== undefined ? { consoleSessionId } : {}),
      ...(activeChildSessionId !== undefined ? { activeChildSessionId } : {}),
      supportsUiaIsolation,
      supportsWindowCapture,
    };
  }

  async ensureChildSession(options?: {
    width?: number;
    height?: number;
    sessionLabel?: string;
  }): Promise<WindowsChildSessionEnsureResult> {
    const probe = await this.probeCapability();
    if (!probe.available) {
      return {
        ok: false,
        errorCode: probe.errorCode ?? 'WIN_CUA_CHILD_SESSION_START_FAILED',
        message: probe.message ?? 'Windows ChildSession isolation is unavailable.',
        remediation:
          probe.remediation
          ?? 'Verify Windows Pro/Enterprise, TermService, and EnableChildSessions policy.',
        probe,
      };
    }

    const width = options?.width ?? DEFAULT_DISPLAY_WIDTH;
    const height = options?.height ?? DEFAULT_DISPLAY_HEIGHT;
    const sessionLabel = options?.sessionLabel?.trim() || 'neo-cua-child';

    // Reuse existing verified non-console child session if already active.
    if (
      probe.activeChildSessionId !== undefined
      && probe.consoleSessionId !== undefined
      && probe.activeChildSessionId !== probe.consoleSessionId
    ) {
      const handle: WindowsChildSessionHandle = {
        sessionId: probe.activeChildSessionId,
        consoleSessionId: probe.consoleSessionId,
        isolationMode: 'rdp_child_session',
        sessionLabel,
        displayBounds: { width, height },
        createdAtMs: this.now(),
        reused: true,
        status: 'ready',
      };
      this.activeHandle = handle;
      return { ok: true, handle: this.getActiveHandle()! };
    }

    const startScript = buildStartChildSessionScript(width, height, sessionLabel);
    const res = await this.runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', startScript],
      { timeoutMs: this.timeoutMs },
    );
    const parsed = res.exitCode === 0 ? parseJsonRecord(res.stdout) : null;
    const sessionId = positiveInt(parsed?.sessionId);
    const consoleSessionId = positiveInt(parsed?.consoleSessionId) ?? probe.consoleSessionId;

    // Security invariant: the child session MUST be distinct from the user's active console session.
    if (
      !parsed
      || sessionId === undefined
      || consoleSessionId === undefined
      || sessionId === consoleSessionId
    ) {
      const detail = res.stderr.trim() || 'Child session did not report a distinct non-console session ID.';
      const disabled = /CHILD_SESSIONS_DISABLED/i.test(detail);
      logger.warn('Failed to establish isolated Windows ChildSession', {
        exitCode: res.exitCode,
        sessionId,
        consoleSessionId,
      });
      return {
        ok: false,
        errorCode: disabled ? 'WIN_CUA_RDP_POLICY_DISABLED' : 'WIN_CUA_CHILD_SESSION_START_FAILED',
        message: detail,
        remediation: disabled
          ? 'Enable EnableChildSessions via WTSEnableChildSessions(TRUE) as Administrator and retry.'
          : 'Check mstsc.exe /childsession and Remote Desktop Services event logs, or explicitly consent to foreground mode.',
        probe,
      };
    }

    const handle: WindowsChildSessionHandle = {
      sessionId,
      consoleSessionId,
      isolationMode: 'rdp_child_session',
      sessionLabel,
      displayBounds: {
        width: positiveInt(parsed.width) ?? width,
        height: positiveInt(parsed.height) ?? height,
      },
      createdAtMs: this.now(),
      reused: parsed.reused === true,
      status: 'ready',
    };
    this.activeHandle = handle;
    return { ok: true, handle: this.getActiveHandle()! };
  }

  async teardownChildSession(sessionId?: number): Promise<{ ok: boolean; sessionId?: number }> {
    const targetId = sessionId ?? this.activeHandle?.sessionId;
    if (targetId === undefined) {
      this.activeHandle = null;
      return { ok: true };
    }
    if (
      !Number.isInteger(targetId)
      || targetId <= 0
      || (this.activeHandle !== null && targetId === this.activeHandle.consoleSessionId)
    ) {
      logger.warn('Refused to tear down invalid or console Windows session', {
        targetId,
        consoleSessionId: this.activeHandle?.consoleSessionId,
      });
      return { ok: false, sessionId: targetId };
    }
    if (this.platform !== 'win32') {
      this.activeHandle = null;
      return { ok: false, sessionId: targetId };
    }
    const res = await this.runner(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        buildTeardownChildSessionScript(targetId),
      ],
      { timeoutMs: this.timeoutMs },
    );
    this.activeHandle = null;
    const parsed = res.exitCode === 0 ? parseJsonRecord(res.stdout) : null;
    return { ok: res.exitCode === 0 && parsed?.loggedOff !== false, sessionId: targetId };
  }
}
