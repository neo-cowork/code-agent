// Chat, background task and sub-agent share one session: a refused Reminders access in one of them stops a script for
// Reminders in the others, and the user is left with one permission card.
// Only the model, macOS (AppleScript runner and passive readings) and message storage are scripted. The tools, the
// approval island, TaskManager, SessionCommandCenter, SubagentExecutor and the card publisher are the real ones.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { SubagentExecutor } from '../../../../src/host/agent/subagentExecutor';
import { remindersConnector } from '../../../../src/host/connectors/native/reminders';
import { resetPassiveAutomationBridge } from '../../../../src/host/connectors/native/passiveAutomation';
import { getConnectorRegistry } from '../../../../src/host/connectors/registry';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import type { ModelResponse } from '../../../../src/host/model/types';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { getConfigService } from '../../../../src/host/services/core/configService';
import { PendingApprovalRepository } from '../../../../src/host/services/core/repositories/PendingApprovalRepository';
import { getSessionManager } from '../../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../../src/host/services/infra/notificationService';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { TaskManager } from '../../../../src/host/task/TaskManager';
import { getToolResolver } from '../../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import type { AgentEvent, Message, ToolResult } from '../../../../src/shared/contract';
import { appleEventsDeniedError } from './envAssistConnectorPath';

vi.unmock('better-sqlite3');
const mac = vi.hoisted(() => ({ runAppleScript: vi.fn(), post: vi.fn() }));
const approvals = vi.hoisted(() => ({}) as { db: InstanceType<typeof Database> });
vi.mock('../../../../src/host/connectors/native/osascript', async (original) => ({
  ...(await original<typeof import('../../../../src/host/connectors/native/osascript')>()),
  runAppleScript: mac.runAppleScript,
}));
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', async (original) => ({
  ...(await original<typeof import('../../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({ post: mac.post }),
  canRequestEnvGrant: async () => true,
}));
vi.mock('../../../../src/host/permissions/envAssist/settingsPane', async (original) => ({
  ...(await original<typeof import('../../../../src/host/permissions/envAssist/settingsPane')>()),
  canOpenEnvSettings: () => true,
}));
vi.mock('../../../../src/host/services/core/databaseService', async (original) => ({
  ...(await original<typeof import('../../../../src/host/services/core/databaseService')>()),
  getDatabase: () => ({
    isReady: false,
    getSession: () => null,
    appendUsageRecord: vi.fn(),
    getPendingApprovalRepo: () => new PendingApprovalRepository(approvals.db),
  }),
}));
vi.mock('../../../../src/host/hooks/configParser', async (original) => ({
  ...(await original<typeof import('../../../../src/host/hooks/configParser')>()),
  loadAllHooksConfig: async () => [],
}));
vi.mock('../../../../src/host/lsp', async (original) => ({
  ...(await original<typeof import('../../../../src/host/lsp')>()),
  initializeLSPManager: async () => undefined,
}));

const script = `osascript -e 'tell application "Reminders" to make new reminder with properties {name:"Weekly report"}'`;
const model = { provider: 'xiaomi', model: 'mimo-v2.6-flash' } as const;
const text = (content: string): ModelResponse => ({ type: 'text', content, finishReason: 'stop' });
const call = (id: string, name: string, args: Record<string, unknown>): ModelResponse => ({
  type: 'tool_use', content: '', finishReason: 'tool_calls', toolCalls: [{ id, name, arguments: args }],
});

describe('a refused Reminders access across the runs of one session', () => {
  let workspace: string;
  let sessionId: string;
  let messages: Message[];
  let events: AgentEvent[];
  let manager: TaskManager;
  let center: SessionCommandCenter;
  let runs: RunRegistry;
  let inference: MockInstance<ModelRouter['inference']>;
  let unobserve: () => void;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-connector-script-runs-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    // SQLite loads its library for this platform, so it has to be open before the next line.
    approvals.db = new Database(':memory:');
    approvals.db.exec(`CREATE TABLE pending_approvals (
      id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
    )`);
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    resetBackgroundTaskLedgerForTest();
    resetPassiveAutomationBridge();
    // Never asked in macOS: only what happened in this session can block the script.
    mac.post.mockReset().mockResolvedValue({ code: -1744 });
    mac.runAppleScript.mockReset().mockRejectedValue(appleEventsDeniedError('Reminders'));
    getConnectorRegistry().register(remindersConnector);

    sessionId = randomUUID();
    messages = [];
    events = [];
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockResolvedValue({
      id: sessionId, title: 'Weekly report', workingDirectory: workspace, modelConfig: { ...model },
      createdAt: Date.now(), updatedAt: Date.now(), messages: [], todos: [], messageCount: 0,
    });
    vi.spyOn(sessions, 'getMessages').mockImplementation(async () => [...messages]);
    vi.spyOn(sessions, 'addMessageToSession').mockImplementation(async (_session, message) => {
      const index = messages.findIndex((stored) => stored.id === message.id);
      if (index < 0) messages.push(structuredClone(message)); else messages[index] = structuredClone(message);
    });
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    inference = vi.spyOn(ModelRouter.prototype, 'inference');

    runs = new RunRegistry();
    manager = new TaskManager();
    manager.initialize({ runRegistry: runs, configService: getConfigService(), onAgentEvent: vi.fn() });
    center = new SessionCommandCenter(manager, { projectTerminalResult: async () => undefined, wakeForegroundBrain: async () => undefined });
    unobserve = manager.observeAgentEvents((_session, event) => {
      events.push(event);
      // The user allows the reminder itself; any other request is only counted.
      if (event.type === 'permission_request' && !event.data.resolved) {
        const answer = event.data.tool === 'reminders_create' ? 'allow' : 'deny';
        void vi.waitFor(() => expect(manager.handlePermissionResponse(sessionId, event.data.id, answer)).toBe('delivered'));
      }
    });
  });

  afterEach(async () => {
    unobserve();
    center.dispose();
    runs.clear();
    getConnectorRegistry().unregister('reminders');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPassiveAutomationBridge();
    approvals.db.close();
    await rm(workspace, { recursive: true, force: true });
  });

  const cards = () => messages.flatMap((message) => (message.metadata?.envAssist ? [message.metadata.envAssist] : []));
  const requestedTools = () => events.flatMap((event) => (event.type === 'permission_request' && !event.data.resolved ? [event.data.tool] : []));
  const resultOf = (id: string): ToolResult | undefined => events.flatMap((event) => (
    event.type === 'tool_call_end' && event.data.toolCallId === id ? [event.data] : [])).at(-1);
  const modelSaw = () => JSON.stringify(inference.mock.calls.at(-1)?.[0]);

  async function refuseInChat() {
    inference.mockReset()
      .mockResolvedValueOnce(call('chat-reminder', 'reminders_create', { title: 'Weekly report' }))
      .mockResolvedValue(text('The reminder was not created. Use the button on the card, then ask again.'));
    await manager.startTask(sessionId, 'Remind me tomorrow at 9 to send the weekly report.', undefined, { mode: 'normal', disableAutoAgent: true });
    await manager.whenAgentEventsSettled(sessionId);
  }

  async function scriptInBackgroundTask() {
    inference.mockReset()
      .mockResolvedValueOnce(call('task-script', 'Bash', { command: script, description: 'Add the reminder' }))
      .mockResolvedValue(text('The reminder was not created because Reminders is off for Neo.'));
    const spawned = await center.spawn({
      sessionId, title: 'Add the reminder', shortName: 'Reminder', laneKey: randomUUID(), submissionKey: randomUUID(),
      prompt: 'Add the reminder with an osascript command.',
      workspaceScope: createWorkspaceScope('reminder-project', [{ sourceId: 'root', path: workspace, role: 'primary', access: 'read_write' }]),
    });
    expect(spawned.outcome).toBe('started');
    await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(0), { timeout: 10_000 });
    await manager.whenAgentEventsSettled(sessionId);
  }

  async function scriptInSubagent() {
    inference.mockReset()
      .mockResolvedValueOnce(call('member-script', 'Bash', { command: script, description: 'Add the reminder' }))
      .mockResolvedValue(text('The reminder was not created because Reminders is off for Neo.'));
    const request = vi.fn(async () => false);
    const executed = vi.spyOn(ToolExecutor.prototype, 'execute');
    await new SubagentExecutor().execute({
      prompt: 'Add the reminder with an osascript command.',
      config: { name: 'helper', systemPrompt: 'You are a terse worker.', availableTools: ['Bash'], maxIterations: 4, maxExecutionTimeMs: 30_000 },
      context: {
        sessionId, runId: 'chat-run', executionAgentId: 'helper-1', cwd: workspace, workspace, modelConfig: { ...model, apiKey: 'scripted' },
        resolver: getToolResolver(), permission: { request }, events: { emit: (type, data) => { events.push({ type, data } as AgentEvent); } },
        abortSignal: new AbortController().signal,
      },
    });
    expect(executed).toHaveBeenCalledOnce();
    await expect(executed.mock.results[0].value).resolves.toMatchObject({
      success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED', connectorTarget: 'reminders' },
    });
    expect(request).not.toHaveBeenCalled();
  }

  function expectOneCard() {
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ class: 'perm_automation', target: { id: 'reminders' }, phase: 'needs_user', sessionId });
    expect(cards()[0].parkedToolCallId, 'the run is not parked').toBeUndefined();
    expect(JSON.stringify(messages.filter((message) => message.metadata?.envAssist))).not.toMatch(/osascript|tell application/);
  }

  it('a refusal in the chat stops the script in a background task and in a sub-agent, with one card', async () => {
    await refuseInChat();
    expect(requestedTools()).toEqual(['reminders_create']);
    expectOneCard();

    await scriptInBackgroundTask();
    expect(resultOf('task-script')).toMatchObject({ success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED', connectorTarget: 'reminders' } });
    expect(modelSaw()).toMatch(/permission card has already been shown.*Do not try another route/i);
    expect(requestedTools(), 'no card with the script').toEqual(['reminders_create']);
    expectOneCard();

    await scriptInSubagent();
    expect(modelSaw()).toMatch(/permission card has already been shown.*Do not try another route/i);
    expectOneCard();
  });

  it.each([
    ['background task', scriptInBackgroundTask],
    ['sub-agent', scriptInSubagent],
  ])('a script in a %s with no earlier card creates one', async (_run, runScript) => {
    mac.post.mockResolvedValue({ code: -1743 });
    await runScript();
    expect(requestedTools()).toEqual([]);
    expect(modelSaw()).toMatch(/permission card has already been shown.*Do not try another route/i);
    expectOneCard();
    expect(events.filter((event) => event.type === 'env_assist_notice')).toHaveLength(1);
  });

  it('without a refusal the background script still asks the user', async () => {
    await scriptInBackgroundTask();
    expect(requestedTools()).toEqual(['Bash']);
    expect(resultOf('task-script')?.metadata?.code).not.toBe('CONNECTOR_SCRIPT_BLOCKED');
    expect(cards()).toEqual([]);
  });
});
