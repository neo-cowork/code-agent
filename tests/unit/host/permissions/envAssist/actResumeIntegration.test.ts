// Evidence class: hermetic-protocol (production IPC, waiter, continuation and SQLite kernel; stubbed native boundaries).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTOMATION_BUNDLE_IDS } from '../../../../../src/shared/constants/envAssist';
import { ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS } from '../../../../../src/shared/constants/envResume';
import type { Message, ToolDefinition } from '../../../../../src/shared/contract';
import type { EnvAssistActResult, EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import { isEnvAssistNoticeMessage } from '../../../../../src/shared/contract/message';
import { IPC_DOMAINS } from '../../../../../src/shared/ipc/domains';
import { projectResumeHistory } from '../../../../../src/host/context/inferenceHistory';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { cuaHelperProbe } from '../../../../../src/host/permissions/envAssist/probes/cuaHelperProbe';
import { accessibilityProbe, automationProbe, calendarAccess, screenRecordingProbe } from '../../../../../src/host/permissions/envAssist/probes/passiveProbes';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../../src/host/runtime/envResumeWaiter';
import { hasFreshNativeRefusal } from '../../../../../src/host/permissions/envAssist/nativeToolPermission';
import { databasePorts, harness } from '../../runtime/envResumeHarness';

vi.unmock('better-sqlite3');

const host = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  notices: new Map<string, Message>(),
  /** Set by a test that wants a card stored with the session's own rows as well, as the session manager stores it. */
  cardStore: null as null | {
    addMessage(sessionId: string, message: Message): unknown;
    updateMessage(id: string, message: Message, sessionId: string): unknown;
  },
  info: vi.fn(),
  warn: vi.fn(),
  shellPost: vi.fn(),
  helperCall: vi.fn(),
  helperTool: undefined as ToolDefinition | undefined,
}));

vi.mock('../../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => host.db }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => {
      const rows = (host.db.getMessages as (id: string) => Message[])(sessionId);
      return [...rows, ...[...host.notices.values()].filter((card) => !rows.some((row) => row.id === card.id))];
    },
    addMessageToSession: async (sessionId: string, message: Message) => {
      const stored = host.notices.has(message.id);
      host.notices.set(message.id, structuredClone(message));
      if (!host.cardStore) return;
      if (stored) host.cardStore.updateMessage(message.id, message, sessionId);
      else host.cardStore.addMessage(sessionId, message);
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
  host.cardStore = null;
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

/** A stored row id, where the card prefix is all there is: an id has no role to check. */
function isEnvAssistCardId(id: string): boolean {
  return id.startsWith('env-assist:');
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
    // The full contract of the passive bridge, so that a test can also answer a refusal (-1743) through this stub.
    AEDeterminePermissionToAutomateTarget: vi.fn(async (_bundle: string, _ask: false): Promise<0 | -1743 | -1744 | -600> =>
      granted.automation ? 0 : -1744),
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
  // The card is stored with the rows of the run, as the session manager stores it; the continuation reads all of them back.
  host.cardStore = databasePorts.current as unknown as NonNullable<typeof host.cardStore>;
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
  // Storage holds the card next to the rows of the run. What the resumed model sees again holds every other stored
  // row, in order, without the card, and ends with the receipt of the replayed call. (2026-12-26 Dev-slot run, item ②:
  // the card row is an empty assistant turn; with it in front of the reminder that ends a request, the model answered
  // that reminder as if it were a new request.)
  const [, , storedRows, , , sourceId] = resume.mock.calls[0];
  const storedIds = storedRows.map((row) => row.id);
  const cardId = `env-assist:${notice.id}`;
  expect(storedIds.filter(isEnvAssistCardId)).toEqual([cardId]);
  const modelRows = projectResumeHistory(storedRows, String(sourceId), runId).inferenceMessages;
  expect(modelRows.map((row) => row.id)).toEqual(storedIds.filter((id) => id !== cardId));
  expect(modelRows.some(isEnvAssistNoticeMessage)).toBe(false);
  expect(modelRows.at(-1)).toMatchObject({ role: 'tool', toolResults: [{ toolCallId: notice.parkedToolCallId }] });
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

// 2026-12-26 real run on a Dev package whose Automation access was still undecided: the card button raised the macOS
// dialog again, and the user clicked Allow 84 seconds later. The run stayed parked. The click's own request had given
// up on the bridge after 15 seconds and failed while the dialog was still open, and the renderer retired the card.
// `dialog` is that system dialog and `answer` the user's button on it. The shell answers one request at a time and is
// busy while the dialog is up, so every bridge call made then times out on the host side.
async function clickWithSystemDialog(
  choice: 'allow' | 'refuse', clickedAfterMs: number, parkedOn: 'mail_draft' | 'awaiting_permission' = 'mail_draft',
) {
  const scenario = cases[2];
  const { pane, route, target, klass } = scenario;
  expect(route).toBe('grant');
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-assist-act-dialog-')));
  const dialog = { open: false, granted: false, refused: false };
  const bridgeWaitMs = 1_000;
  const waitedOut = async () => {
    if (!dialog.open) return;
    await new Promise((resolve) => setTimeout(resolve, bridgeWaitMs));
    if (dialog.open) throw Object.assign(new Error('env_assist_bridge:bridge_unreachable'), { bridgeFailure: 'timeout' });
  };
  const answer = () => {
    dialog.open = false;
    if (choice === 'allow') { dialog.granted = true; fixture?.green(); } else dialog.refused = true;
  };
  const native = nativeStubs(scenario, () => { dialog.open = true; });
  native.grantBridge.AEDeterminePermissionToAutomateTarget.mockImplementation(async () => { dialog.open = true; await waitedOut(); });
  native.passiveBridge.AEDeterminePermissionToAutomateTarget.mockImplementation(async () => {
    await waitedOut();
    return dialog.granted ? 0 as const : dialog.refused ? -1743 as const : -1744 as const;
  });
  const transition: { started?: Awaited<ReturnType<Fixture['repository']['get']>> } = {};
  const f = fixture = await harness(workspace, ':memory:', false, false, parkedOn === 'mail_draft',
    async () => { transition.started = await fixture!.repository.get(runId); },
    undefined,
    parkedOn === 'awaiting_permission' ? { automation: { tool: 'mail', code: parkedOn, write: false } } : undefined);
  host.db = databasePorts.current;
  f.wireFactory(envResumeProbeFactory);

  const { emitted } = await f.park();
  const notice = emitted.find((event) => event.type === 'env_assist_notice')!.data as EnvAssistNotice;
  expect(notice).toMatchObject({ class: klass, target: { id: target }, parkedToolCallId: 'env-call', action: { kind: 'request_grant', payload: { pane } } });
  const { runId, sessionId } = notice;
  expect(await f.repository.get(runId)).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked' });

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
    calendarGranted: async () => undefined,
  });
  const resume = vi.spyOn(f.tasks, 'resumeExistingDurableRun');

  // The user comes back to the card after `clickedAfterMs`. The click raises the dialog; the bridge gives up on the
  // click's own request and then on the click's own read while the dialog is open.
  await vi.advanceTimersByTimeAsync(clickedAfterMs);
  const stoppedBefore = host.warn.mock.calls.length;
  const clicking = handler!({} as never, {
    action: 'act', payload: { noticeId: notice.id, actionKind: 'request_grant', payload: { pane } },
  }) as Promise<{ success: boolean; data: EnvAssistActResult }>;
  if (choice === 'refuse') {
    // "Don't Allow" while the click's own read is still waiting on the bridge.
    await vi.advanceTimersByTimeAsync(bridgeWaitMs + bridgeWaitMs / 2);
    answer();
  }
  await vi.advanceTimersByTimeAsync(bridgeWaitMs * 3);
  const response = await clicking;
  expect(response.success, `the click must not fail: ${JSON.stringify(response)}`).toBe(true);
  // A waiter from parking that cannot read through the open dialog ends here; the one the click asks for starts now.
  const stoppedAtClick = host.warn.mock.calls.length;

  return { notice, runId, sessionId, pane, target, klass, native, findNotice, open, resume, stoppedBefore, stoppedAtClick, clicked: response.data, answer, f, transition };
}

/** Both allowed cases: the click leaves the card and a wait behind, and the answer reached later resumes the run once. */
async function allowedAfterReadingTheDialog(c: Awaited<ReturnType<typeof clickWithSystemDialog>>, readingMs: number) {
  const { notice, runId, sessionId, pane, target, klass, native, findNotice, open, resume, clicked, answer, f, transition, stoppedAtClick } = c;
  expect(resume).not.toHaveBeenCalled();
  // The click is neither a failure nor a grant: the answer is not in yet, and the card stays as it was.
  expect(clicked).toEqual({ status: 'checked', outcome: { status: 'unavailable', reason: 'probe_unavailable:automation:native_error' } });
  expect(logCalls('Env-assist act settled')).toEqual([['Env-assist act settled', {
    noticeId: notice.id, actionKind: 'request_grant', pane, noticeClass: klass, status: 'checked', outcome: 'unavailable', route: 'grant',
  }]]);
  expect(await findNotice(notice.id)).toMatchObject({ phase: 'needs_user', parkedToolCallId: 'env-call', action: { kind: 'request_grant', payload: { pane } } });
  expect(native.grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledTimes(1);
  expect(native.grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledWith(AUTOMATION_BUNDLE_IDS.mail, true);
  expect(native.passiveBridge.AEDeterminePermissionToAutomateTarget.mock.calls.every(([, ask]) => ask === false)).toBe(true);
  expect(open).not.toHaveBeenCalled();
  // This click asks for a wait of its own for the answer: the one from parking has ended, or would end too soon.
  const armed = logCalls('Environment auto-continue armed on session return');
  expect(armed).toEqual([['Environment auto-continue armed on session return', { runId, sessionId, entry: 'env_assist_grant_requested' }]]);
  // The user reads the dialog first: nothing moves, and the unreadable probes do not end the wait, until the answer.
  await vi.advanceTimersByTimeAsync(readingMs);
  expect(resume).not.toHaveBeenCalled();
  expect(logCalls('Environment auto-continue continuing')).toEqual([]);
  expect(host.warn.mock.calls.slice(stoppedAtClick)).not.toContainEqual(expect.arrayContaining(['Environment auto-continue stopped']));
  answer();
  await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 3);
  const continuing = logCalls('Environment auto-continue continuing');
  expect(continuing, 'the answer must resume the parked run').toEqual([
    ['Environment auto-continue continuing', { runId, sessionId, class: klass, target }],
  ]);
  await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
  await f.resumeIdle();
  expect(resume.mock.calls[0].slice(0, 2)).toEqual([sessionId, runId]);
  expect(transition.started).toMatchObject({ status: 'running' });
  expect(await f.repository.get(runId)).toMatchObject({ runId, sessionId, status: 'completed' });
  const card = await findNotice(notice.id);
  print('card after the answer', { phase: card?.phase, doneKey: card?.doneKey, parkedToolCallId: card?.parkedToolCallId });
  expect(card).toMatchObject({ phase: 'resolved', parkedToolCallId: 'env-call' });
}

it('automation: a system dialog allowed after the wait that started at parking had ended still resumes the run', async () => {
  const c = await clickWithSystemDialog('allow', ENV_RESUME_TIMEOUT_MS + 1);
  expect(host.warn.mock.calls.slice(0, c.stoppedBefore)).toContainEqual(['Environment auto-continue stopped', { runId: c.runId, sessionId: c.sessionId, reason: 'timeout' }]);
  await allowedAfterReadingTheDialog(c, 60_000);
});

it('automation: a card clicked shortly before that wait ends gets a wait of its own for the system dialog', async () => {
  // 10 seconds after the click the wait from parking would have ended. The user answers 40 seconds after the click.
  const c = await clickWithSystemDialog('allow', ENV_RESUME_TIMEOUT_MS - 10_000);
  await allowedAfterReadingTheDialog(c, 37_000);
});

it('automation: a run parked on an unanswered dialog gets a wait of its own too, replacing the one still running', async () => {
  // This wait from parking survives the open dialog by itself, so it is still running when the click ends 10 seconds
  // before its deadline. The answer 40 seconds after the click must still count.
  const c = await clickWithSystemDialog('allow', ENV_RESUME_TIMEOUT_MS - 10_000, 'awaiting_permission');
  expect((await c.f.repository.get(c.runId))?.envBlocked).toMatchObject({ class: 'perm_automation', target: 'mail', permissionCode: 'awaiting_permission' });
  expect(host.warn.mock.calls.slice(0, c.stoppedBefore)).not.toContainEqual(expect.arrayContaining(['Environment auto-continue stopped']));
  await allowedAfterReadingTheDialog(c, 37_000);
});

it('automation: a refusal that lands after the bridge gave up waiting is still a fresh refusal', async () => {
  const c = await clickWithSystemDialog('refuse', ENV_RESUME_TIMEOUT_MS + 1);
  const { notice, runId, sessionId, pane, target, klass, native, findNotice, open, resume, clicked, f } = c;
  // The refused card keeps its Settings button, and the parked step is no longer claimed by it.
  expect(clicked).toMatchObject({
    status: 'checked', outcome: { status: 'denied' },
    notice: { phase: 'needs_user', sentenceKey: 'env.sentence.mailDenied', action: { kind: 'open_settings_pane', payload: { pane: 'automation' } }, resume: { mode: 'manual' } },
  });
  expect(clicked.notice).not.toHaveProperty('parkedToolCallId');
  expect(await findNotice(notice.id)).toMatchObject({ sentenceKey: 'env.sentence.mailDenied', action: { kind: 'open_settings_pane' } });
  expect(logCalls('Env-assist act settled')).toEqual([['Env-assist act settled', {
    noticeId: notice.id, actionKind: 'request_grant', pane, noticeClass: klass, status: 'checked', outcome: 'denied', route: 'grant',
  }]]);
  expect(hasFreshNativeRefusal(runId, target)).toBe(true);
  expect(native.grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  // Nothing is left waiting for a grant: the run continues once with the step recorded as not done.
  expect(logCalls('Environment auto-continue armed on session return')).toEqual([]);
  expect(logCalls('Environment auto-continue continuing')).toEqual([]);
  await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
  await f.resumeIdle();
  expect(resume.mock.calls[0].slice(0, 2)).toEqual([sessionId, runId]);
  const finished = await f.repository.get(runId);
  print('run after the late refusal', { status: finished?.status, interruptCause: finished?.interruptCause });
  expect(finished).toMatchObject({ runId, sessionId, status: 'completed' });
});
