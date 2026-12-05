// Evidence class: hermetic-protocol (SQLite durable kernel + production engine/ToolExecutor/ToolResolver/helperEnvBlock/continuation/envResumeProbeFactory; fake MCP client).
// N-ENV-ASSIST-S2-PROBES-REST1-REST1-HOST-BRIDGE-FU1-FU1-FU1-FU1: computer-control helper permission denials
// (accessibility / screen recording) park a parkable run, poll the helper's own passive state via envResumeProbeFactory,
// record a plain "not run" result on continue without replaying in place, and guard against park loops on a 2nd refusal.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import type { Message, ToolDefinition, ToolResult } from '../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../src/shared/contract/envAssist';

const store = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  notices: [] as Message[],
  serverStatus: 'connected' as 'connected' | 'disconnected',
  accessibility: false,
  screenRecording: true,
  denyAction: true,
  denialText: 'Accessibility permission not granted.',
  successText: 'front window: Notes',
  actionHistory: [] as Array<{ toolCallId: string; tool: string }>,
  probeCalls: [] as Array<{ server: string; tool: string; args: Record<string, unknown> }>,
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => store.db }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [
      ...((store.db.getMessages as ((id: string) => Message[]) | undefined)?.(sessionId) ?? []),
      ...store.notices.map((m) => structuredClone(m)),
    ],
    addMessageToSession: async (_sessionId: string, message: Message) => {
      const idx = store.notices.findIndex((existing) => existing.id === message.id);
      if (idx >= 0) store.notices[idx] = structuredClone(message);
      else store.notices.push(structuredClone(message));
    },
  }),
}));
vi.mock('../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: () => undefined }));
vi.mock('../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn(async () => true) }));

const infoLog = vi.hoisted(() => vi.fn());
const warnLog = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/services/infra/logger')>(),
  createLogger: () => ({ debug: vi.fn(), info: infoLog, error: vi.fn(), warn: warnLog }),
}));

const CUA_TOOL_DEFS: Array<ToolDefinition & { metadata?: { annotations?: { readOnlyHint?: boolean } } }> = [
  {
    name: 'mcp__cua-driver__get_accessibility_tree',
    description: 'Inspect desktop accessibility tree',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'string' },
    requiresPermission: false,
    permissionLevel: 'read',
    readOnly: true,
    metadata: { annotations: { readOnlyHint: true } },
  },
  {
    name: 'mcp__cua-driver__get_desktop_state',
    description: 'Capture desktop screen state',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'string' },
    requiresPermission: false,
    permissionLevel: 'read',
    readOnly: true,
    metadata: { annotations: { readOnlyHint: true } },
  },
];

vi.mock('../../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    parseMCPToolName: (name: string) => {
      const match = /^mcp__([^_]+)__(.+)$/.exec(name);
      return match ? { serverName: match[1], toolName: match[2] } : null;
    },
    getServerState: () => ({ status: store.serverStatus }),
    getToolDefinitions: () => CUA_TOOL_DEFS,
    getToolAnnotationsMap: () => new Map([
      ['mcp__cua-driver__get_accessibility_tree', { readOnlyHint: true }],
      ['mcp__cua-driver__get_desktop_state', { readOnlyHint: true }],
    ]),
    callTool: async (
      toolCallId: string,
      server: string,
      tool: string,
      args: Record<string, unknown>,
    ): Promise<ToolResult> => {
      if (tool === 'check_permissions') {
        store.probeCalls.push({ server, tool, args });
        return {
          toolCallId,
          success: true,
          output: 'ok',
          duration: 1,
          metadata: {
            mcpStructuredContent: {
              accessibility: store.accessibility,
              screen_recording: store.screenRecording,
              source: 'helper',
            },
          },
        };
      }
      store.actionHistory.push({ toolCallId, tool });
      if (store.denyAction) {
        return {
          toolCallId,
          success: false,
          output: store.denialText,
          duration: 1,
        };
      }
      return {
        toolCallId,
        success: true,
        output: store.successText,
        duration: 1,
      };
    },
  }),
}));

import { harness, databasePorts } from './envResumeHarness';
import { registerEnvResumeContinuer } from '../../../../src/host/runtime/envResumeWaiter';
import { ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS } from '../../../../src/shared/constants/envResume';
import { envResumeProbeFactory } from '../../../../src/host/ipc/envAssist.ipc';

let fixture: Awaited<ReturnType<typeof harness>> | undefined;
let workspace = '';

afterEach(() => {
  fixture?.close();
  fixture = undefined;
  registerEnvResumeContinuer(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  infoLog.mockClear();
  warnLog.mockClear();
  store.notices.length = 0;
  store.actionHistory.length = 0;
  store.probeCalls.length = 0;
  store.serverStatus = 'connected';
  store.accessibility = false;
  store.screenRecording = true;
  store.denyAction = true;
  store.denialText = 'Accessibility permission not granted.';
  if (workspace) rmSync(workspace, { recursive: true, force: true });
  workspace = '';
});

async function setupCua(toolName: 'mcp__cua-driver__get_accessibility_tree' | 'mcp__cua-driver__get_desktop_state') {
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-cua-')));
  fixture = await harness(workspace, ':memory:', false, false, false, undefined, { toolName });
  store.db = databasePorts.current;
  fixture.wireFactory(envResumeProbeFactory);
  return fixture;
}

async function waitSettled(f: NonNullable<typeof fixture>) {
  const stopped = () => warnLog.mock.calls.some(([message, data]) => (
    message === 'Environment auto-continue stopped'
    && (data as { reason?: string } | undefined)?.reason !== 'timeout'
  ));
  await vi.waitFor(() => expect(f.counts().resumes > 0 || stopped()).toBe(true), { timeout: 5000 });
  await f.resumeIdle();
}

const toolResults = (f: NonNullable<typeof fixture>) => f.messages().filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []);

describe('① helper accessibility denial parks and auto-continues via envResumeProbeFactory', () => {
  it('parks with env_blocked/helperComputer, records no tool result while parked, then resumes and finishes once accessibility flips true', async () => {
    store.accessibility = false;
    store.screenRecording = true;
    store.denyAction = true;
    store.denialText = 'Accessibility permission not granted.';

    const f = await setupCua('mcp__cua-driver__get_accessibility_tree');
    const { emitted } = await f.park();

    const envelope = await f.repository.get('env-run');
    process.stdout.write(`A1_ENVELOPE ${JSON.stringify(envelope)}\n`);
    expect(envelope).toMatchObject({
      status: 'waiting',
      interruptCause: 'env_blocked',
      envBlocked: { class: 'perm_accessibility', target: 'helperComputer', toolCallId: 'env-call' },
    });
    expect(toolResults(f)).toHaveLength(0);

    const cards = emitted.filter((e) => e.type === 'env_assist_notice').map((e) => e.data as EnvAssistNotice);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      class: 'perm_accessibility',
      phase: 'needs_user',
      parkedToolCallId: 'env-call',
      target: { id: 'helperComputer' },
    });
    const armedLine = infoLog.mock.calls.find(([msg]) => msg === 'Environment auto-continue armed');
    process.stdout.write(`A1_ARMED_LOG ${JSON.stringify(armedLine)}\n`);
    expect(armedLine).toEqual([
      'Environment auto-continue armed',
      expect.objectContaining({ runId: 'env-run', class: 'perm_accessibility', target: 'helperComputer' }),
    ]);

    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    expect(f.counts().resumes).toBe(0);

    store.accessibility = true;
    store.denyAction = false;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await waitSettled(f);

    const continuingLine = infoLog.mock.calls.find(([msg]) => msg === 'Environment auto-continue continuing');
    process.stdout.write(`A1_CONTINUING_LOG ${JSON.stringify(continuingLine)}\n`);
    expect(continuingLine).toEqual([
      'Environment auto-continue continuing',
      expect.objectContaining({ runId: 'env-run', class: 'perm_accessibility', target: 'helperComputer' }),
    ]);
    expect(warnLog).not.toHaveBeenCalledWith('Environment auto-continue stopped', expect.anything());
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
    expect(store.probeCalls.every((c) => c.args.prompt === false && c.args.probe_direct_capture === false)).toBe(true);
  });
});

describe('② & ⑤ helperScreen parks, never replays in place even when read-only, records "not run", and executes once on model reissue', () => {
  it('parks with perm_screen_recording/helperScreen, records plain not-run for env-call, and executes env-call-2 once', async () => {
    store.accessibility = true;
    store.screenRecording = false;
    store.denyAction = true;
    store.denialText = 'Screen Recording permission not granted for Agent Neo Computer Use.';

    const f = await setupCua('mcp__cua-driver__get_desktop_state');
    const { emitted } = await f.park();

    const envelope = await f.repository.get('env-run');
    process.stdout.write(`A2_ENVELOPE ${JSON.stringify(envelope)}\n`);
    expect(envelope).toMatchObject({
      status: 'waiting',
      interruptCause: 'env_blocked',
      envBlocked: { class: 'perm_screen_recording', target: 'helperScreen', toolCallId: 'env-call' },
    });
    expect(toolResults(f)).toHaveLength(0);
    expect(emitted.filter((e) => e.type === 'env_assist_notice')).toHaveLength(1);

    store.screenRecording = true;
    store.denyAction = false;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await waitSettled(f);

    const results = toolResults(f);
    process.stdout.write(`A5_TOOL_RESULTS ${JSON.stringify(results)}\n`);
    process.stdout.write(`A5_ACTION_HISTORY ${JSON.stringify(store.actionHistory)}\n`);
    const parkedResult = results.find((r) => r.toolCallId === 'env-call');
    expect(parkedResult).toBeDefined();
    expect(parkedResult?.success).toBe(false);
    expect(parkedResult?.error).toContain('not run: Screen Recording permission for the computer-control helper was missing');
    expect(parkedResult?.error).toContain('Once the permission is effective, call this tool again once with the same arguments');
    expect(results.filter((r) => r.toolCallId === 'env-call-2' && r.success)).toHaveLength(1);
    // 1 denied initial call on env-call + 1 re-issued call on env-call-2; env-call was NEVER replayed in place.
    expect(store.actionHistory).toEqual([
      { toolCallId: 'env-call', tool: 'get_desktop_state' },
      { toolCallId: 'env-call-2', tool: 'get_desktop_state' },
    ]);
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });
});

describe('③ probe stays denied (helper restart needed) or unavailable: stops waiter cleanly and manual Continue still works', () => {
  it('stops at timeout with reason=timeout when probe stays denied, keeps run parked, and manual Continue finishes it', async () => {
    store.accessibility = true;
    store.screenRecording = false;
    store.denyAction = true;
    store.denialText = 'Screen Recording permission not granted.';

    const f = await setupCua('mcp__cua-driver__get_desktop_state');
    await f.park();

    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + ENV_RESUME_POLL_INTERVAL_MS);
    const stopCall = warnLog.mock.calls.find(([msg]) => msg === 'Environment auto-continue stopped');
    process.stdout.write(`A3_TIMEOUT_LOG ${JSON.stringify(stopCall)}\n`);
    expect(stopCall).toEqual([
      'Environment auto-continue stopped',
      expect.objectContaining({ runId: 'env-run', reason: 'timeout' }),
    ]);
    expect(f.counts().resumes).toBe(0);
    expect((await f.repository.get('env-run'))?.status).toBe('waiting');
    expect((await f.repository.get('env-run'))?.interruptCause).toBe('env_blocked');

    // User restarts helper / manually triggers Continue.
    store.screenRecording = true;
    store.denyAction = false;
    await f.continueRun();
    await waitSettled(f);
    expect(f.counts().resumes).toBe(1);
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });

  it('stops with reason=probe_unavailable when helper disconnects, keeping run parked for manual Continue', async () => {
    store.accessibility = true;
    store.screenRecording = false;
    store.denyAction = true;
    store.denialText = 'Screen Recording permission not granted.';

    const f = await setupCua('mcp__cua-driver__get_desktop_state');
    await f.park();

    store.serverStatus = 'disconnected';
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    const stopCall = warnLog.mock.calls.find(([msg]) => msg === 'Environment auto-continue stopped');
    process.stdout.write(`A3_UNAVAILABLE_LOG ${JSON.stringify(stopCall)}\n`);
    expect(stopCall).toEqual([
      'Environment auto-continue stopped',
      expect.objectContaining({ runId: 'env-run', reason: 'probe_unavailable' }),
    ]);
    expect(f.counts().resumes).toBe(0);
    expect((await f.repository.get('env-run'))?.status).toBe('waiting');
  });
});

describe('④ loop guard: probe true but re-issued action refused again does not park a second time', () => {
  it.each([true, false])('returns an ordinary failed result + card on the second refusal (accessibility=%s)', async (accessibility) => {
    store.accessibility = true;
    store.screenRecording = false;
    store.denyAction = true;
    store.denialText = 'Screen Recording permission not granted for Agent Neo Computer Use.';

    const f = await setupCua('mcp__cua-driver__get_desktop_state');
    await f.park();

    // Probe reports true (macOS TCC flipped) while the running helper still fails until restarted.
    store.screenRecording = true;
    store.accessibility = accessibility;
    store.denyAction = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await waitSettled(f);

    const parkEvents = f.db.prepare("SELECT event_type, event_json FROM durable_run_events WHERE event_type='run_interrupted'").all();
    const outcome = f.resumedOutcome();
    process.stdout.write(`A4_PARK_EVENTS ${JSON.stringify(parkEvents)}\n`);
    process.stdout.write(`A4_RESUMED_OUTCOME ${JSON.stringify(outcome)}\n`);
    expect(parkEvents).toHaveLength(1);
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]).toMatchObject({
      toolCallId: 'env-call-2',
      success: false,
      error: expect.stringContaining('Model guidance (not user copy): A permission card has already been shown to the user.'),
    });
    const secondCard = outcome.events.find((e) => e.type === 'env_assist_notice')?.data as EnvAssistNotice | undefined;
    expect(secondCard).toMatchObject({
      class: 'perm_screen_recording',
      phase: 'needs_user',
      target: { id: 'helperScreen' },
    });
    expect(secondCard?.parkedToolCallId).toBeUndefined();
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });
});

describe('⑥ non-parkable / auxiliary sub-agent runs keep ordinary failure + card without parking', () => {
  it.each(['no_durable', 'auxiliary'] as const)('does not park on %s run and returns ordinary failure + card', async (mode) => {
    store.accessibility = false;
    store.screenRecording = true;
    store.denyAction = true;
    store.denialText = 'Accessibility permission not granted.';

    workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-cua-sub-')));
    fixture = await harness(workspace, ':memory:', false, false, false, undefined, { toolName: 'mcp__cua-driver__get_accessibility_tree' });
    store.db = databasePorts.current;
    const { ctx, emitted, results } = await fixture.runUnparkable(mode === 'auxiliary' ? { registration: 'auxiliary' } : undefined);

    expect(ctx.control.isCancelled).toBe(false);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      toolCallId: 'env-call',
      success: false,
      error: expect.stringContaining('Model guidance (not user copy): A permission card has already been shown to the user.'),
    });
    const cards = emitted.filter((e) => e.type === 'env_assist_notice').map((e) => e.data as EnvAssistNotice);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      class: 'perm_accessibility',
      phase: 'needs_user',
      target: { id: 'helperComputer' },
    });
    expect(cards[0].parkedToolCallId).toBeUndefined();
    expect(fixture.db.prepare("SELECT * FROM durable_run_events WHERE event_type='run_interrupted'").all()).toHaveLength(0);
  });
});

it('parks one call from concurrent helper denials and does not replay either original call', async () => {
  store.accessibility = true;
  store.screenRecording = false;
  store.denialText = 'Screen Recording permission not granted.';

  const f = await setupCua('mcp__cua-driver__get_desktop_state');
  const { emitted } = await f.park('env-sibling');
  expect(store.actionHistory.map(({ toolCallId }) => toolCallId).sort()).toEqual(['env-call', 'env-sibling']);

  const envelope = await f.repository.get('env-run');
  const parkedId = envelope?.envBlocked?.toolCallId;
  expect(parkedId).toBeDefined();
  expect(envelope?.pendingOperations?.filter((op) => op.status === 'dispatched').map((op) => op.operationId))
    .toEqual([`tool:${parkedId}`]);
  expect(envelope?.pendingOperations?.filter((op) => op.status === 'failed')).toHaveLength(1);
  expect(emitted.filter((event) => event.type === 'env_assist_notice').map((event) => event.data))
    .toEqual([expect.objectContaining({ parkedToolCallId: parkedId })]);

  store.screenRecording = true;
  store.denyAction = false;
  await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
  await waitSettled(f);
  expect(store.actionHistory.map(({ toolCallId }) => toolCallId).sort())
    .toEqual(['env-call', 'env-call-2', 'env-sibling']);
  expect(toolResults(f).find((result) => result.toolCallId === parkedId)?.error).toContain('not run:');
  expect((await f.repository.get('env-run'))?.status).toBe('completed');
});
