// Evidence class: hermetic-protocol (SQLite durable kernel + production engine/ToolExecutor/ToolResolver/helperEnvBlock/continuation/envResumeProbeFactory; fake MCP client).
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

import { continueParkedDurableRun } from '../../../../src/host/app/durableRunContinuation';
import { buildGoalContract, GoalModeController } from '../../../../src/host/agent/goalModeController';
import { createRunContext } from '../../../../src/host/runtime/runContext';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { isSessionCommandCenterTurn } from '../../../../src/shared/constants/sessionCommandCenter';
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

const task = 'Open Notes and tell me the title of the front window';
const runId = 'env-run';

function supplyGoal(prompt: string) {
  const contract = buildGoalContract({ goal: prompt, reviewCondition: 'The front window title is reported.' });
  const controller = new GoalModeController(contract);
  controller.recordTurn(3);
  const context = createRunContext({
    runId, sessionId: 'env-session', workspace, cwd: workspace,
    goalRecoverySnapshotProvider: () => controller.snapshot(90, 60, 30, 1200),
  });
  // Scope only the initial dispatch. Calling the original avoids re-entering the prototype spy.
  const execute = ToolExecutor.prototype.execute;
  vi.spyOn(ToolExecutor.prototype, 'execute').mockImplementationOnce(function (this: ToolExecutor, ...args) {
    return execute.call(this.forRun(context), ...args);
  });
  return contract;
}

describe('helper accessibility auto-continue from stored entry messages', () => {
  it.each([
    { entry: '① slash', prompt: `/test ${task}`, hasGoal: false, nativePorts: false },
    { entry: '② goal (default route)', prompt: task, hasGoal: true, nativePorts: false },
    { entry: '② goal (native ports)', prompt: task, hasGoal: true, nativePorts: true },
  ])('$entry finishes the same run without another user turn or manual Continue', async ({ entry, prompt, hasGoal, nativePorts }) => {
    const f = await setupCua('mcp__cua-driver__get_accessibility_tree');
    if (nativePorts) {
      registerEnvResumeContinuer(({ sessionId, runId: expectedRunId, onResumeStarted, autoRecovery }) =>
        continueParkedDurableRun({
          sessionId, expectedRunId, onResumeStarted, autoRecovery,
          runRegistry: f.registry, taskManager: f.tasks, getMessages: async () => f.messages(),
          envRecoveryPorts: f.ports,
        }), envResumeProbeFactory);
    }
    const add = f.sessions.addMessage.bind(f.sessions);
    vi.spyOn(f.sessions, 'addMessage').mockImplementation((id, message, options) =>
      add(id, message.id === 'env-source' ? { ...message, content: prompt, metadata: { desktopVerification: 'unverified' } } : message, options));
    const contract = hasGoal ? supplyGoal(prompt) : undefined;
    const resume = vi.spyOn(f.tasks, 'resumeExistingDurableRun');
    const manual = vi.spyOn(f, 'continueRun');
    const users = () => f.messages().filter((message) => message.role === 'user');
    const { emitted } = await f.park();
    const before = users();
    expect(before).toMatchObject([{ id: 'env-source', content: prompt }]);
    expect(isSessionCommandCenterTurn({ prompt: before[0].content, hasGoal })).toBe(false);

    const cards = emitted.filter((event) => event.type === 'env_assist_notice').map((event) => event.data as EnvAssistNotice);
    expect(cards).toMatchObject([{
      class: 'perm_accessibility', target: { id: 'helperComputer' }, phase: 'needs_user', parkedToolCallId: 'env-call',
    }]);
    const envelope = await f.repository.get(runId);
    process.stdout.write(`${entry} ENVELOPE ${JSON.stringify(envelope)}\n`);
    expect(envelope).toMatchObject({
      runId, status: 'waiting', interruptCause: 'env_blocked',
      envBlocked: { class: 'perm_accessibility', target: 'helperComputer', toolCallId: 'env-call' },
    });
    const checkpoint = await f.repository.getLatest(runId);
    if (contract) {
      expect(checkpoint?.state).toMatchObject({ isGoalRun: true, goalState: { status: 'pending' } });
      expect(checkpoint?.state).toHaveProperty('goalState.contract', contract);
    }

    function checkLog(stage: 'armed' | 'continuing') {
      const message = `Environment auto-continue ${stage}`;
      const call = infoLog.mock.calls.find(([line]) => line === message);
      process.stdout.write(`${entry} LOG ${JSON.stringify(call)}\n`);
      expect(call).toEqual([message, expect.objectContaining({ runId, class: 'perm_accessibility', target: 'helperComputer' })]);
    }
    checkLog('armed');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    const denied = store.probeCalls.length;
    expect(denied).toBeGreaterThan(0);
    expect(resume).not.toHaveBeenCalled();
    expect((await f.repository.get(runId))?.status).toBe('waiting');

    const grantedAt = Date.now();
    store.accessibility = true;
    store.denyAction = false;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await f.resumeIdle();
    expect(await f.repository.get(runId)).toMatchObject({ runId, status: 'completed' });
    const elapsedMs = Date.now() - grantedAt;
    expect(elapsedMs).toBeLessThanOrEqual(ENV_RESUME_TIMEOUT_MS);
    expect(store.probeCalls.length).toBeGreaterThan(denied);
    for (const probe of store.probeCalls) {
      expect(probe).toMatchObject({ server: 'cua-driver', tool: 'check_permissions', args: { prompt: false, probe_direct_capture: false } });
    }
    checkLog('continuing');
    expect(f.resumedOutcome().results).toMatchObject([{ toolCallId: 'env-call-2', success: true }]);
    const newUsers = users().length - before.length;
    const manualContinues = manual.mock.calls.length;
    process.stdout.write(`${entry} COMPLETED ${JSON.stringify({ runId, elapsedMs, newUsers, manualContinues })}\n`);
    expect(newUsers).toBe(0);
    expect(manualContinues).toBe(0);
    const [session, resumedId, , options, metadata, sourceId] = resume.mock.calls[0];
    expect([session, resumedId, sourceId, metadata]).toEqual(['env-session', runId, 'env-source', { desktopVerification: 'unverified' }]);
    if (contract) {
      expect(options?.goalRecoverySnapshot?.contract).toEqual(contract);
      expect(checkpoint?.state).toHaveProperty('goalState', options?.goalRecoverySnapshot);
      expect(options?.goalRecoverySnapshot).toMatchObject({
        status: 'pending', turnsCompleted: 3, tokensUsed: 90, inputTokensUsed: 60, outputTokensUsed: 30, wallClockElapsedMs: 1200,
      });
    } else {
      expect(Object.hasOwn(options ?? {}, 'goalRecoverySnapshot')).toBe(false);
    }
  });
});
