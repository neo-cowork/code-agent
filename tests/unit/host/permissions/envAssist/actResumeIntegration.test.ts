// Evidence class: hermetic-protocol (production IPC, waiter, continuation and SQLite kernel; stubbed native boundaries).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTOMATION_BUNDLE_IDS } from '../../../../../src/shared/constants/envAssist';
import { ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS } from '../../../../../src/shared/constants/envResume';
import type { Message, ToolDefinition } from '../../../../../src/shared/contract';
import type { EnvAssistActResult, EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import { IPC_DOMAINS } from '../../../../../src/shared/ipc/domains';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { cuaHelperProbe } from '../../../../../src/host/permissions/envAssist/probes/cuaHelperProbe';
import { accessibilityProbe, automationProbe, calendarAccess, screenRecordingProbe } from '../../../../../src/host/permissions/envAssist/probes/passiveProbes';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../../src/host/runtime/envResumeWaiter';
import { databasePorts, harness } from '../../runtime/envResumeHarness';

vi.unmock('better-sqlite3');

const host = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  notices: new Map<string, Message>(),
  info: vi.fn(),
  warn: vi.fn(),
  shellPost: vi.fn(),
  helperCall: vi.fn(),
  helperTool: undefined as ToolDefinition | undefined,
}));

vi.mock('../../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => host.db }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [
      ...(host.db.getMessages as (id: string) => Message[])(sessionId),
      ...host.notices.values(),
    ],
    addMessageToSession: async (_sessionId: string, message: Message) => {
      host.notices.set(message.id, structuredClone(message));
    },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: vi.fn() }));
vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createLogger: () => ({ debug: vi.fn(), info: host.info, warn: host.warn, error: vi.fn() }),
}));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn() }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...await importOriginal<object>(),
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => ({ post: host.shellPost }),
}));
vi.mock('../../../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    parseMCPToolName: (name: string) => {
      const match = /^mcp__cua-driver__(.+)$/.exec(name);
      return match ? { serverName: 'cua-driver', toolName: match[1] } : null;
    },
    getServerState: () => ({ status: 'connected' }),
    getToolDefinitions: () => host.helperTool ? [host.helperTool] : [],
    getToolAnnotationsMap: () => new Map(host.helperTool ? [[host.helperTool.name, { readOnlyHint: true }]] : []),
    callTool: host.helperCall,
  }),
}));

const cases = [
  {
    pane: 'accessibility', route: 'helper', target: 'helperComputer', klass: 'perm_accessibility',
    toolName: 'mcp__cua-driver__get_accessibility_tree', denial: 'Accessibility permission not granted.',
  },
  {
    pane: 'screenCapture', route: 'helper', target: 'helperScreen', klass: 'perm_screen_recording',
    toolName: 'mcp__cua-driver__get_desktop_state', denial: 'Screen Recording permission not granted for Agent Neo Computer Use.',
  },
  { pane: 'automation', route: 'grant', target: 'mail', klass: 'perm_automation' },
  { pane: 'calendars', route: 'calendar', target: 'calendar', klass: 'perm_calendars' },
] as const;

type Scenario = typeof cases[number];
type Fixture = Awaited<ReturnType<typeof harness>>;
let fixture: Fixture | undefined;
let workspace: string | undefined;

afterEach(async () => {
  clearEnvResumeWaiter('env-run');
  await fixture?.resumeIdle();
  fixture?.close();
  fixture = undefined;
  registerEnvResumeContinuer(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  host.notices.clear();
  host.helperTool = undefined;
  host.db = {};
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

function print(label: string, value: unknown): void {
  process.stdout.write(`[env-assist ${label}] ${JSON.stringify(value)}\n`);
}

function logCalls(message: string) {
  return host.info.mock.calls.filter(([entry]) => entry === message);
}

function nativeStubs(scenario: Scenario, onGrant: () => void) {
  const { pane } = scenario;
  const granted = { accessibility: pane !== 'accessibility', screenCapture: pane !== 'screenCapture', automation: false, calendars: false };
  // The shell can be authorized while the helper's separate TCC identity is blocked.
  const shell = { accessibility: true, screenCapture: true };
  const cuaHelperState = vi.fn(async () => ({
    status: 'known' as const, accessibility: granted.accessibility, screenRecording: granted.screenCapture,
  }));
  const passiveBridge = {
    AXIsProcessTrusted: vi.fn(async () => shell.accessibility),
    CGPreflightScreenCaptureAccess: vi.fn(async () => shell.screenCapture),
    IOHIDCheckAccess: vi.fn(async () => 1 as const),
    AEDeterminePermissionToAutomateTarget: vi.fn(async (_bundle: string, _ask: false) => granted.automation ? 0 as const : -1744 as const),
    EKAuthorizationStatusForEvents: vi.fn(async () => granted.calendars ? 3 as const : 0 as const),
  } satisfies PassiveBridge;
  const grantBridge = {
    requestAccessibility: vi.fn(async () => { shell.accessibility = true; }),
    CGRequestScreenCaptureAccess: vi.fn(async () => { shell.screenCapture = true; }),
    IOHIDRequestAccess: vi.fn(async () => { throw new Error('unexpected input-monitoring grant'); }),
    AEDeterminePermissionToAutomateTarget: vi.fn(async (_bundle: string, _ask: true) => { granted.automation = true; onGrant(); }),
    requestFullAccessToEvents: vi.fn(async () => { granted.calendars = true; onGrant(); }),
  } satisfies PromptingBridge;
  const cuaHelperGrantBridge = {
    requestHelperGrant: vi.fn(async () => {
      expect(scenario.route).toBe('helper');
      if (pane === 'accessibility' || pane === 'screenCapture') granted[pane] = true;
      onGrant();
      return 'requested' as const;
    }),
  };
  host.shellPost.mockImplementation(async (route: string, body?: { targetBundleId: string }) => {
    if (route === '/v1/passive/automation' && body) {
      return { code: await passiveBridge.AEDeterminePermissionToAutomateTarget(body.targetBundleId, false) };
    }
    if (route === '/v1/passive/calendar') return { status: await passiveBridge.EKAuthorizationStatusForEvents() };
    throw new Error(`unexpected shell bridge route: ${route}`);
  });
  if (scenario.route === 'helper') {
    host.helperTool = {
      name: scenario.toolName, description: 'Inspect desktop state',
      inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'string' },
      requiresPermission: false, permissionLevel: 'read', readOnly: true,
    };
    host.helperCall.mockImplementation(async (toolCallId: string, _server: string, tool: string, args: unknown) => {
      if (tool === 'check_permissions') {
        expect(args).toEqual({ prompt: false, probe_direct_capture: false });
        const state = await cuaHelperState();
        return {
          toolCallId, success: true, output: 'ok', duration: 1,
          metadata: { mcpStructuredContent: { accessibility: state.accessibility, screen_recording: state.screenRecording } },
        };
      }
      return {
        toolCallId, success: granted[scenario.pane], duration: 1,
        output: granted[scenario.pane] ? 'desktop state available' : scenario.denial,
      };
    });
  }
  const counts = () => ({
    requestAccessibility: grantBridge.requestAccessibility.mock.calls.length,
    CGRequestScreenCaptureAccess: grantBridge.CGRequestScreenCaptureAccess.mock.calls.length,
    IOHIDRequestAccess: grantBridge.IOHIDRequestAccess.mock.calls.length,
    AEDeterminePermissionToAutomateTarget: grantBridge.AEDeterminePermissionToAutomateTarget.mock.calls.length,
    requestFullAccessToEvents: grantBridge.requestFullAccessToEvents.mock.calls.length,
    requestHelperGrant: cuaHelperGrantBridge.requestHelperGrant.mock.calls.length,
  });
  return { passiveBridge, grantBridge, cuaHelperGrantBridge, cuaHelperState, counts };
}

it.each(cases)('$pane: diagnosis stays passive, one click grants and resumes the parked run', async (scenario) => {
  const { pane, route, target, klass } = scenario;
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-assist-act-resume-')));
  const native = nativeStubs(scenario, () => fixture!.green());
  const transition: { started?: Awaited<ReturnType<Fixture['repository']['get']>> } = {};
  const f = fixture = await harness(
    workspace, ':memory:', false, route === 'calendar', route === 'grant',
    async () => { transition.started = await fixture!.repository.get(runId); },
    scenario.route === 'helper' ? { toolName: scenario.toolName } : undefined,
  );
  host.db = databasePorts.current;
  f.wireFactory(envResumeProbeFactory);

  const { emitted } = await f.park();
  const cards = emitted.filter((event) => event.type === 'env_assist_notice');
  expect(cards).toHaveLength(1);
  const notice = cards[0].data as EnvAssistNotice;
  expect(notice).toMatchObject({
    class: klass, target: { id: target }, phase: 'needs_user', parkedToolCallId: 'env-call',
    action: { kind: 'request_grant', payload: { pane } },
  });
  const { runId, sessionId } = notice;
  const parked = await f.repository.get(runId);
  expect(parked).toMatchObject({
    runId, sessionId, status: 'waiting', interruptCause: 'env_blocked',
    envBlocked: { class: klass, target, toolCallId: notice.parkedToolCallId },
  });

  // Expire the waiter created by parking so only the grant's session-return arm can resume this run.
  await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
  expect(host.warn).toHaveBeenCalledWith('Environment auto-continue stopped', { runId, sessionId, reason: 'timeout' });
  expect(f.counts().resumes).toBe(0);

  let handler: HandlerFn | undefined;
  vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
    if (channel === IPC_DOMAINS.ENV_ASSIST) handler = fn;
  });
  const findNotice = vi.fn(async (id: string) => host.notices.get(`env-assist:${id}`)?.metadata?.envAssist);
  const open = vi.fn(async () => true);
  registerEnvAssistHandlers({
    available: () => true, open, findNotice,
    passiveBridge: native.passiveBridge, grantBridge: native.grantBridge,
    cuaHelperGrantBridge: native.cuaHelperGrantBridge, cuaHelperState: native.cuaHelperState,
    sleep: async (ms) => { await vi.advanceTimersByTimeAsync(ms); },
    // Isolate the current run from Calendar's separate fan-out to notices in other sessions.
    calendarGranted: async () => undefined,
  });
  async function invoke(action: 'act' | 'recheck', payload: unknown) {
    expect(handler).toBeDefined();
    const response = await handler!({} as never, { action, payload }) as { success: boolean; data: EnvAssistActResult };
    expect(response.success).toBe(true);
    return response.data;
  }

  const before = logCalls('Env-assist act settled').length;
  const { passiveBridge } = native;
  switch (pane) {
    case 'accessibility':
      expect(await accessibilityProbe(passiveBridge)()).toEqual({ status: 'granted' });
      expect(await cuaHelperProbe(native.cuaHelperState, pane)()).toEqual({ status: 'denied' });
      break;
    case 'screenCapture':
      expect(await screenRecordingProbe(passiveBridge)()).toEqual({ status: 'granted' });
      expect(await cuaHelperProbe(native.cuaHelperState, pane)()).toEqual({ status: 'denied' });
      break;
    case 'automation':
      expect(await automationProbe(passiveBridge, AUTOMATION_BUNDLE_IDS.mail)()).toEqual({ status: 'undecided' });
      break;
    case 'calendars':
      expect(await calendarAccess(passiveBridge)).toBe('undecided');
      break;
  }
  expect(await invoke('recheck', { noticeId: notice.id })).toEqual({
    status: 'checked', outcome: { status: route === 'helper' ? 'denied' : 'undecided' },
  });
  const diagnosis = { before, after: logCalls('Env-assist act settled').length, ...native.counts() };
  print(`diagnosis ${pane}`, diagnosis);
  expect(Object.values(diagnosis)).toEqual(Object.values(diagnosis).map(() => 0));

  const resume = vi.spyOn(f.tasks, 'resumeExistingDurableRun');
  const payload = { noticeId: notice.id, actionKind: 'request_grant', payload: { pane } };
  const helperReads = native.cuaHelperState.mock.calls.length;
  const clicked = await invoke('act', payload);
  expect(clicked).toMatchObject({ status: 'checked', outcome: { status: 'granted' }, notice: { phase: 'resolved' } });
  if (route === 'helper') expect(native.cuaHelperState).toHaveBeenCalledTimes(helperReads + 1);
  const counts = native.counts();
  print(`one click ${pane}`, { ...counts, automationArgs: native.grantBridge.AEDeterminePermissionToAutomateTarget.mock.calls, open: open.mock.calls.length });
  expect(counts).toEqual({
    requestAccessibility: 0, CGRequestScreenCaptureAccess: 0, IOHIDRequestAccess: 0,
    AEDeterminePermissionToAutomateTarget: Number(route === 'grant'),
    requestFullAccessToEvents: Number(route === 'calendar'),
    requestHelperGrant: Number(route === 'helper'),
  });
  if (route === 'grant') {
    expect(native.grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledWith(AUTOMATION_BUNDLE_IDS.mail, true);
  }
  expect(native.passiveBridge.AEDeterminePermissionToAutomateTarget.mock.calls.every(([, ask]) => ask === false)).toBe(true);
  expect(open).not.toHaveBeenCalled();

  const settled = logCalls('Env-assist act settled');
  expect(settled).toEqual([['Env-assist act settled', {
    noticeId: notice.id, actionKind: 'request_grant', pane, noticeClass: klass,
    status: 'checked', outcome: 'granted', route,
  }]]);
  print(`settled ${pane}`, { message: settled[0][0], ...settled[0][1] });

  await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
  const continuing = logCalls('Environment auto-continue continuing');
  expect(continuing, `${pane}: grant click must resume parked run ${runId}`).toEqual([
    ['Environment auto-continue continuing', { runId, sessionId, class: klass, target }],
  ]);
  print(`continuing ${pane}`, { message: continuing[0][0], ...continuing[0][1] });

  // Native recovery includes filesystem I/O. Let it reach the fixture's model turn before reading the final row.
  await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
  await f.resumeIdle();
  expect(resume.mock.calls[0].slice(0, 2)).toEqual([sessionId, runId]);
  const continuingIndex = host.info.mock.calls.indexOf(continuing[0]);
  expect(host.info.mock.invocationCallOrder[continuingIndex]).toBeLessThan(resume.mock.invocationCallOrder[0]);
  const finished = await f.repository.get(runId);
  expect(transition.started).toMatchObject({ runId, sessionId, status: 'running' });
  expect(finished).toMatchObject({ runId, sessionId, status: 'completed' });
  print(`kernel ${pane}`, {
    runId, before: parked?.status, startedRunId: resume.mock.calls[0][1], during: transition.started?.status, after: finished?.status,
  });

  if (route === 'helper') {
    // Replay the same unresolved snapshot to exercise the same-run guard independently of the resolved-card check.
    findNotice.mockResolvedValueOnce(notice);
    const duplicate = await invoke('act', payload);
    print(`second click ${pane}`, { result: duplicate, ...native.counts() });
    expect(duplicate).toEqual({ status: 'rejected' });
    expect(native.counts()).toEqual(counts);
    expect(logCalls('Env-assist act settled').slice(1)).toEqual([['Env-assist act settled', {
      noticeId: notice.id, actionKind: 'request_grant', pane, noticeClass: klass,
      status: 'rejected', outcome: null, route: 'helper',
    }]]);
  }
});
