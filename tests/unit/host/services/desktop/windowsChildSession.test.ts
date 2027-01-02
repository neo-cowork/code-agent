import { describe, expect, it, vi } from 'vitest';
import {
  WindowsChildSessionAdapter,
  type WindowsChildSessionCommandRunner,
} from '../../../../../src/host/services/desktop/windowsChildSessionAdapter';
import { WindowsCuaRuntime } from '../../../../../src/host/services/desktop/windowsCuaRuntime';

function probeJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    edition: 'Professional',
    termServiceRunning: true,
    childSessionsEnabled: true,
    consoleSessionId: 1,
    activeChildSessionId: null,
    supportsUiaIsolation: true,
    supportsWindowCapture: true,
    ...overrides,
  });
}

describe('WindowsChildSessionAdapter & WindowsCuaRuntime', () => {
  it('fails closed on non-Windows platforms with WIN_CUA_PLATFORM_UNSUPPORTED', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>();
    const adapter = new WindowsChildSessionAdapter({ platform: 'linux', runner });
    const runtime = new WindowsCuaRuntime({
      adapter,
      defaultDriverPath: '/fake/cua-driver.exe',
      fileExists: () => true,
    });

    const probe = await adapter.probeCapability();
    expect(probe).toMatchObject({
      available: false,
      platform: 'linux',
      errorCode: 'WIN_CUA_PLATFORM_UNSUPPORTED',
    });
    expect(runner).not.toHaveBeenCalled();

    // Even with explicit foreground consent, non-Windows platform stays unsupported
    const started = await runtime.startSession({
      allowForegroundFallback: true,
      userConsentedForeground: true,
      consentAuditId: 'consent-1',
    });
    expect(started).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_PLATFORM_UNSUPPORTED',
    });
  });

  it('fails closed on Windows Home edition and never silently hijacks user foreground', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson({ edition: 'Core', termServiceRunning: false, childSessionsEnabled: false }),
      stderr: '',
    });
    const runtime = new WindowsCuaRuntime({
      adapter: new WindowsChildSessionAdapter({ platform: 'win32', runner }),
      defaultDriverPath: 'C:\\Neo\\scripts\\cua-driver-win\\cua-driver.exe',
      fileExists: () => true,
    });

    const preflight = await runtime.preflight();
    expect(preflight).toMatchObject({
      ready: false,
      recommendedMode: 'unavailable',
      errorCode: 'WIN_CUA_EDITION_UNSUPPORTED',
    });

    // Default start fails closed with edition error
    const deniedDefault = await runtime.startSession();
    expect(deniedDefault).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_EDITION_UNSUPPORTED',
    });

    // allowForegroundFallback without userConsentedForeground + consentAuditId STILL fails closed
    const deniedMissingConsent = await runtime.startSession({
      allowForegroundFallback: true,
    });
    expect(deniedMissingConsent).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_FOREGROUND_CONSENT_REQUIRED',
      underlyingErrorCode: 'WIN_CUA_EDITION_UNSUPPORTED',
    });

    const deniedBlankAudit = await runtime.startSession({
      allowForegroundFallback: true,
      userConsentedForeground: true,
      consentAuditId: '   ',
    });
    expect(deniedBlankAudit).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_FOREGROUND_CONSENT_REQUIRED',
    });

    // Only explicit user consent + non-empty consentAuditId enables foreground_consented mode
    const consented = await runtime.startSession({
      allowForegroundFallback: true,
      userConsentedForeground: true,
      consentAuditId: 'approval-win-fg-42',
    });
    expect(consented).toMatchObject({
      ok: true,
      mode: 'foreground_consented',
      session: null,
      warningCode: 'WIN_CUA_EDITION_UNSUPPORTED',
      launchConfig: {
        command: 'C:\\Neo\\scripts\\cua-driver-win\\cua-driver.exe',
        args: ['mcp'],
        mode: 'foreground_consented',
        env: expect.objectContaining({
          CUA_DRIVER_ISOLATION_MODE: 'foreground_consented',
          CUA_DRIVER_FOREGROUND_CONSENT_ID: 'approval-win-fg-42',
          CUA_DRIVER_UIA_BACKGROUND: '1',
          CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
          CUA_DRIVER_RS_UPDATE_CHECK: '0',
        }),
      },
    });
  });

  it('reports actionable error codes for disabled RDP policy, elevation required, old WGC build, and missing UIA helper', async () => {
    // 1. TermService stopped / policy disabled
    const disabledRunner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson({ childSessionsEnabled: false }),
      stderr: '',
    });
    const disabledProbe = await new WindowsChildSessionAdapter({
      platform: 'win32',
      runner: disabledRunner,
    }).probeCapability();
    expect(disabledProbe).toMatchObject({
      available: false,
      errorCode: 'WIN_CUA_RDP_POLICY_DISABLED',
    });

    // 2. Access denied / elevation required
    const deniedRunner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 5,
      stdout: '',
      stderr: 'Access is denied while querying WTS policy',
    });
    const deniedProbe = await new WindowsChildSessionAdapter({
      platform: 'win32',
      runner: deniedRunner,
    }).probeCapability();
    expect(deniedProbe).toMatchObject({
      available: false,
      errorCode: 'WIN_CUA_ELEVATION_REQUIRED',
    });

    // 3. WGC unsupported (pre-1903 Windows build)
    const oldBuildRunner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson({ supportsWindowCapture: false }),
      stderr: '',
    });
    const oldBuildProbe = await new WindowsChildSessionAdapter({
      platform: 'win32',
      runner: oldBuildRunner,
    }).probeCapability();
    expect(oldBuildProbe).toMatchObject({
      available: false,
      errorCode: 'WIN_CUA_CAPTURE_UNAVAILABLE',
    });

    // 4. Missing sibling cua-driver-uia.exe helper
    const okRunner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson(),
      stderr: '',
    });
    const runtime = new WindowsCuaRuntime({
      adapter: new WindowsChildSessionAdapter({ platform: 'win32', runner: okRunner }),
      defaultDriverPath: '/staged/cua-driver-win/cua-driver.exe',
      fileExists: (p) => p.endsWith('cua-driver.exe'),
    });
    const missingHelper = await runtime.startSession();
    expect(missingHelper).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_DRIVER_MISSING',
    });
  });

  it('provisions an isolated non-console ChildSession, emits targeted MCP launch config, and tears down cleanly', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: probeJson(), stderr: '' }) // preflight probe
      .mockResolvedValueOnce({ exitCode: 0, stdout: probeJson(), stderr: '' }) // ensureChildSession probe
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({
          sessionId: 3,
          consoleSessionId: 1,
          reused: false,
          label: 'neo-task-1',
          width: 1280,
          height: 800,
        }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ loggedOff: true }),
        stderr: '',
      });

    const adapter = new WindowsChildSessionAdapter({
      platform: 'win32',
      runner,
      now: () => 1_700_000_000_000,
    });
    const runtime = new WindowsCuaRuntime({
      adapter,
      defaultDriverPath: '/staged/cua-driver-win/cua-driver.exe',
      fileExists: () => true,
    });

    const started = await runtime.startSession({
      width: 1280,
      height: 800,
      sessionLabel: 'neo-task-1',
    });
    expect(started).toMatchObject({
      ok: true,
      mode: 'child_session',
      session: {
        sessionId: 3,
        consoleSessionId: 1,
        isolationMode: 'rdp_child_session',
        sessionLabel: 'neo-task-1',
        displayBounds: { width: 1280, height: 800 },
        createdAtMs: 1_700_000_000_000,
        reused: false,
        status: 'ready',
      },
      launchConfig: {
        command: '/staged/cua-driver-win/cua-driver.exe',
        args: ['mcp'],
        mode: 'child_session',
        childSessionId: 3,
        env: expect.objectContaining({
          CUA_DRIVER_WINDOWS_SESSION_ID: '3',
          CUA_DRIVER_ISOLATION_MODE: 'child_session',
          CUA_DRIVER_UIA_BACKGROUND: '1',
        }),
      },
    });
    expect(runtime.getActiveLaunch()?.childSessionId).toBe(3);

    const stopped = await runtime.stopSession();
    expect(stopped).toEqual({ ok: true, sessionId: 3 });
    expect(adapter.getActiveHandle()).toBeNull();
    expect(runtime.getActiveLaunch()).toBeNull();
  });

  it('rejects a ChildSession response whose sessionId collides with the user console session', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: probeJson({ consoleSessionId: 1 }), stderr: '' })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ sessionId: 1, consoleSessionId: 1, reused: false }),
        stderr: '',
      });

    const adapter = new WindowsChildSessionAdapter({ platform: 'win32', runner });
    const ensured = await adapter.ensureChildSession();
    expect(ensured).toMatchObject({
      ok: false,
      errorCode: 'WIN_CUA_CHILD_SESSION_START_FAILED',
    });
    expect(adapter.getActiveHandle()).toBeNull();
  });

  it('reuses an already active non-console ChildSession without relaunching mstsc', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson({ consoleSessionId: 1, activeChildSessionId: 4 }),
      stderr: '',
    });

    const adapter = new WindowsChildSessionAdapter({ platform: 'win32', runner });
    const ensured = await adapter.ensureChildSession({ sessionLabel: 'reused-run' });
    expect(ensured).toMatchObject({
      ok: true,
      handle: {
        sessionId: 4,
        consoleSessionId: 1,
        reused: true,
        status: 'ready',
      },
    });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('builds MCP launch config from CODE_AGENT_WIN_CHILD_SESSION_ID env and never emits foreground_consented without verified consent', () => {
    const isolated = WindowsCuaRuntime.buildMcpLaunchConfig('cua-driver.exe', {
      CODE_AGENT_WIN_CHILD_SESSION_ID: '5',
    });
    expect(isolated).toEqual({
      command: 'cua-driver.exe',
      args: ['mcp'],
      mode: 'child_session',
      childSessionId: 5,
      env: {
        CUA_DRIVER_RS_UPDATE_CHECK: '0',
        CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
        CUA_DRIVER_UIA_BACKGROUND: '1',
        CUA_DRIVER_ISOLATION_MODE: 'child_session',
        CUA_DRIVER_WINDOWS_SESSION_ID: '5',
      },
    });

    // Unconsented default launch (no CODE_AGENT_WIN_CHILD_SESSION_ID, no mode) MUST NOT claim foreground_consented
    const unconsentedDefault = WindowsCuaRuntime.buildMcpLaunchConfig('cua-driver.exe', {});
    expect(unconsentedDefault.mode).toBe('child_session_required');
    expect(unconsentedDefault.env.CUA_DRIVER_ISOLATION_MODE).toBe('child_session_required');
    expect(unconsentedDefault.env.CUA_DRIVER_FOREGROUND_CONSENT_ID).toBeUndefined();

    // Even explicit mode='foreground_consented' without a non-empty consentAuditId degrades to child_session_required
    const unconsentedExplicit = WindowsCuaRuntime.buildMcpLaunchConfig(
      'cua-driver.exe',
      {},
      null,
      'foreground_consented',
      '   ',
    );
    expect(unconsentedExplicit.mode).toBe('child_session_required');
    expect(unconsentedExplicit.env.CUA_DRIVER_ISOLATION_MODE).toBe('child_session_required');
  });

  it('refuses to call WTSLogoffSession when teardownChildSession is passed the active consoleSessionId', async () => {
    const runner = vi.fn<WindowsChildSessionCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: probeJson({ consoleSessionId: 1, activeChildSessionId: 4 }),
      stderr: '',
    });

    const adapter = new WindowsChildSessionAdapter({ platform: 'win32', runner });
    const ensured = await adapter.ensureChildSession();
    expect(ensured.ok).toBe(true);
    runner.mockClear();

    const refused = await adapter.teardownChildSession(1);
    expect(refused).toEqual({ ok: false, sessionId: 1 });
    expect(runner).not.toHaveBeenCalled();
    expect(adapter.getActiveHandle()?.sessionId).toBe(4);
  });
});
