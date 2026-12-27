import { withTimeout } from '../../../../src/host/services/infra/timeoutController';
import { spawnAgentModule } from '../../../../src/host/tools/modules/multiagent/spawnAgent';
import { DECLINED_COMMAND_RECEIPT } from '../../../../src/shared/i18n/sessionTaskClosingCopy';
import { resolveSessionTaskResultLocale } from '../../../../src/host/services/commandCenter/sessionTaskResultLocale';
import { writeFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, Session } from '../../../../src/shared/contract';
import { getConfigService, type ConfigService } from '../../../../src/host/services/core/configService';
import { SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS } from '../../../../src/shared/constants/sessionCommandCenter';
import { SESSION_TASK_SLOT_CLEANUP_INTERVAL_MS } from '../../../../src/shared/constants/voice';
import type { ToolContext, CanUseToolFn } from '../../../../src/host/protocol/tools';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../../src/host/services/core/database/schemaConversationBranch';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import { resetTaskManager, getTaskManager } from '../../../../src/host/task/TaskManager';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { backfillMissingTelemetryUserPrompts } from '../../../../src/host/services/infra/sessionManagerTelemetryBackfill';
import { buildTranscriptReplay } from '../../../../src/host/telemetry/replay/transcriptReplayBuilder';
import { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import { DELEGATED_SCAFFOLDING_MARKERS } from '../../../utils/delegatedScaffoldingMarkers';
import { observeSpawnDenial } from '../../../../src/host/agent/orchestrator/spawnDenialTimeout';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../../src/host/permissions/modes';
import { bindToolGrantDatabase } from '../../../../src/host/permissions/toolGrantStore';
import { taskOutputDirectoryForShell } from '../../../../src/host/permissions/taskOutputDirectory';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

import { PendingApprovalRepository } from '../../../../src/host/services/core/repositories/PendingApprovalRepository';
import { bashModule } from '../../../../src/host/tools/modules/shell/bash';
import { writeModule } from '../../../../src/host/tools/modules/file/write';
import { askUserQuestionModule } from '../../../../src/host/tools/modules/planning/askUserQuestion';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { ToolRegistry } from '../../../../src/host/tools/registry';
import { setProtocolToolRegistryPort } from '../../../../src/host/tools/protocolToolRegistration';
import { AppWindow, ipcHost, setBrowserWindowInteractionProbe } from '../../../../src/host/platform';
import * as backgroundWake from '../../../../src/host/agent/backgroundSubagentIdleWake';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';
import {
  hydrateUserQuestionsAtBoot, listPendingUserQuestions,
} from '../../../../src/host/tools/utils/userQuestionPrompt';

const repo = () => store.sessions as SessionRepository;
const store = vi.hoisted(() => ({ db: undefined as unknown, sessions: undefined as unknown }));
const databaseStub = vi.hoisted(() => () => {
  const repoOf = () => store.sessions as SessionRepository;
  const known: Record<string, unknown> = {
    getDb: () => store.db,
    isReady: true,
    isDegradedMode: () => false,
    getPendingApprovalRepo: () => new PendingApprovalRepository(store.db as Database.Database),
    getMessageById: (sessionId: string, messageId: string) => repoOf().getMessageById(sessionId, messageId),
    addMessage: (id: string, message: Message) => repoOf().addMessage(id, message),
    getSession: (id: string) => repoOf().getSession(id),
    getMessages: (id: string) => repoOf().getMessages(id),
    listSessions: () => [],
    listMemories: () => [],
    getTodos: () => [],
    getSessionTasks: () => [],
  };
  // The agent loop touches many unrelated persistence helpers; unknown ones are inert.
  return new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : () => undefined) });
});
vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => 'chat-session',
    getSession: async (id: string) => { const s = repo().getSession(id); return s ? { ...s, messages: repo().getMessages(id) } : null; },
    getMessages: async (id: string) => repo().getMessages(id),
    addMessageToSession: async (id: string, message: Message) => repo().addMessage(id, message),
    updateSession: async (id: string, updates: Partial<Session>) => repo().updateSession(id, updates),
    getSessionMetadata: () => undefined,
    getTodos: async () => [],
    saveTodos: async () => {},
  }),
}));
// Keep the real approval and Bash receipt paths, but never start a download.
vi.mock('../../../../src/host/tools/modules/shell/foregroundCommand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/tools/modules/shell/foregroundCommand')>();
  return {
    ...actual,
    runForegroundCommand: async (options: Parameters<typeof actual.runForegroundCommand>[0]) => {
      if (options.command.includes('curl -f ')) {
        throw Object.assign(new Error('Command failed with exit code 7'), {
          code: 7, stdout: '', stderr: 'curl: (7) Failed to connect to 127.0.0.1', durationMs: 1,
        });
      }
      return actual.runForegroundCommand(options);
    },
  };
});
// A wake runs user-configured scripts and queues suggestions and conversation
// judgment outside ModelRouter.inference. Keep both independent of the worker's HOME.
vi.mock('../../../../src/host/hooks/configParser', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), loadAllHooksConfig: async () => [],
}));
vi.mock('../../../../src/host/model/quickModel', async (importOriginal) => {
  const unavailable = async () => ({ success: false, failureReason: 'not_configured', attempts: 0 });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    isQuickModelAvailable: () => false,
    quickTask: unavailable,
    memoryTask: unavailable,
  };
});
// The foreground wake can start language servers in the temporary workspace.
// These external processes outlive the SQLite fixture on a loaded worker.
vi.mock('../../../../src/host/agent/orchestrator/workspaceServices', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), initializeLSP: async () => {},
}));
vi.mock('../../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));

const PLAN = 'Read the contract PDF in the workspace and summarize it.';
const TERMINAL_TASK_STATUSES = new Set<string>(['completed', 'failed', 'cancelled']);

describe('delegate_task persists only the drafted plan as the background run user row', () => {
  let testConfig: ConfigService;
  let root: string;
  let db: Database.Database;
  let requests: string[];
  const builtOrchestrators: AgentOrchestrator[] = [];
  const messageRowExists = (id: string, connection = db): boolean =>
    connection.prepare('select 1 as present from messages where id = ?').get(id) !== undefined;

  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'delegated-prompt-')));
    db = new Database(':memory:');
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    applySchema(db, logger as never);
    applySessionsMigrations(db, logger as never);
    applyTelemetryTurnsMigrations(db, logger as never);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    store.db = db;
    store.sessions = new SessionRepository(db);
    repo().createSession({
      id: 'chat-session', title: 'Contract', modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      workingDirectory: root, createdAt: 1, updatedAt: 1, status: 'idle',
    } as Session);
    repo().addMessage('chat-session', {
      id: 'user-1', role: 'user', content: 'Read the contract PDF and summarize it, do it in the background.', timestamp: 2,
    } as Message);
    requests = [];
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages) => {
      requests.push(JSON.stringify(messages));
      return { type: 'text', content: 'The summary is ready.', finishReason: 'stop' } as never;
    });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    const config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    testConfig = config;
    resetTaskManager();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getTaskManager().initialize({ configService: config, onAgentEvent: () => {} });
  });

  afterEach(async () => {
    // Vitest can start the next fixture while a timed-out hook is still running.
    const testDb = db;
    const testRoot = root;
    const manager = getTaskManager();
    const center = getSessionCommandCenter();
    const toDrain = builtOrchestrators.splice(0);
    try {
      // Stop producers first: the delegated run sits in TaskManager.backgroundRuns.
      await manager.cancelTask('chat-session');
      // The settle chain (emitEvent -> handleTaskEvent -> settle -> projectTerminalResult,
      // and the hidden wake turn a completed run fires on the session orchestrator) is
      // floating listener work, not tracked by whenAgentEventsSettled — wait on its
      // observable end states instead. Two consecutive quiet polls are required so the
      // getOrCreate -> sendMessage gap (isProcessing() still false) cannot pass as settled.
      let quietPolls = 0;
      await vi.waitFor(async () => {
        await vi.dynamicImportSettled();
        const unmet: string[] = [];
        for (const task of center.list('chat-session')) {
          if (!TERMINAL_TASK_STATUSES.has(task.status)) unmet.push(`${task.id}: not terminal (${task.status})`);
          if (manager.getBackgroundTaskState(task.id) !== undefined) unmet.push(`${task.id}: background state not cleared`);
          if (!messageRowExists(`session-task-result-${task.id}`, testDb)) unmet.push(`${task.id}: missing result row`);
          if ((task.stopped || task.status === 'cancelled') && !messageRowExists(`background-task-stopped-${task.id}`, testDb)) {
            unmet.push(`${task.id}: missing stopped note`);
          }
        }
        if (manager.getOrchestrator('chat-session')?.isProcessing()) unmet.push('foreground still processing');
        quietPolls = unmet.length === 0 ? quietPolls + 1 : 0;
        const reason = unmet.join(', ') || 'waiting for second consecutive quiet poll';
        expect(quietPolls, `Delegated teardown unsettled: ${reason}`).toBeGreaterThanOrEqual(2);
      }, { timeout: 15000, interval: 25 });
      await vi.dynamicImportSettled();
      await manager.whenAgentEventsSettled('chat-session');
      const foreground = manager.getOrchestrator('chat-session');
      if (foreground) toDrain.push(foreground);
      // Follow-up suggestions can still be pending after isProcessing() turns false.
      await withTimeout(Promise.all(toDrain.map(async (orchestrator) => {
        await orchestrator.drainWorkspaceServices();
        await orchestrator.drainPostTerminalWork();
      })), 15_000, 'Delegated teardown unsettled: workspace or post-terminal work still pending');
      await vi.dynamicImportSettled();
      // The remaining tails are microtask-only persistence chains; one macrotask turn
      // lets them land before the managers are torn down and the DB is closed.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      // Shared singletons and spies may already belong to the next test.
      if (db === testDb) {
        resetSessionCommandCenterForTest();
        resetSessionTaskConcurrencyPoolForTest();
        resetTaskManager();
        resetBackgroundTaskLedgerForTest();
        vi.restoreAllMocks(); vi.unstubAllEnvs();
      }
      testDb.close();
      rmSync(testRoot, { recursive: true, force: true });
    }
  }, 45_000); // cancellation + 15 s settling + 15 s draining + cleanup

  it('keeps scaffolding model-facing only, including after telemetry backfill', async () => {
    const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: root, role: 'primary', access: 'read_write' }]);
    const ctx = {
      sessionId: 'chat-session', workspace: root, workspaceScope: scope, sourceMessageId: 'user-1',
      abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
    } as unknown as ToolContext;
    const allow = vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn;
    const result = await executeDelegateTask({
      title: 'Summarize contract', short_name: 'Contract', lane_key: 'contract', submission_key: 'contract-1', prompt: PLAN,
    }, ctx, allow);
    expect(result.ok).toBe(true);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0), { timeout: 5000 });
    await vi.waitFor(() => {
      const row = db.prepare("select count(*) as n from telemetry_turns where session_id = 'chat-session'").get() as { n: number };
      expect(row.n).toBeGreaterThan(0);
    }, { timeout: 5000 });

    backfillMissingTelemetryUserPrompts('chat-session');

    const userRows = db.prepare("select content, is_meta from messages where session_id = 'chat-session' and role = 'user'").all() as Array<{ content: string; is_meta: number }>;
    const prompts = db.prepare("select user_prompt from telemetry_turns where session_id = 'chat-session'").all() as Array<{ user_prompt: string }>;
    // Replay built from the transcript shows the plan sentence as the delegated row, with no scaffolding.
    const replay = buildTranscriptReplay('chat-session', () => ({}) as never);
    const replayUserText = (replay?.turns ?? []).flatMap((turn) => turn.blocks).filter((block) => block.type === 'user').map((block) => block.content);
    expect(replayUserText).toContain(PLAN);
    expect(userRows.some((row) => row.is_meta === 1 && row.content === PLAN)).toBe(true);
    for (const marker of DELEGATED_SCAFFOLDING_MARKERS) {
      for (const row of userRows) expect(row.content).not.toContain(marker);
      for (const row of prompts) expect(row.user_prompt ?? '').not.toContain(marker);
      expect(requests.join('\n')).toContain(marker);
    }
  });
  it.each([
    ['default', false, 'timeout'],
    ['readOnly', false, 'timeout'],
    ['default', true, 'timeout'],
    ['default', 'sibling listing', 'timeout'],
    ['default', 'prior write', 'timeout'],
    ['default', 'prior listing', 'timeout'],
    ['default', false, 'provider parameter error'],
  ] as const)(
    'spawn_agent denial in %s (other work: %s, parent failure: %s)', async (mode, otherWork, failureKind) => {
      vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
      const registry = new ToolRegistry();
      registry.register(bashModule.schema, async () => bashModule);
      registry.register(writeModule.schema, async () => writeModule);
      registry.register(spawnAgentModule.schema, async () => spawnAgentModule);
      setProtocolToolRegistryPort(registry);
      setBrowserWindowInteractionProbe(() => true);
      bindToolGrantDatabase(db, true);
      getPermissionModeManager().setSessionMode('chat-session', mode, true);
      const events: AgentEvent[] = [];
      const orchestrator = new AgentOrchestrator({
        configService: testConfig, hasApprovalUi: () => true, getHomeDir: () => root,
        onEvent: event => events.push(event),
      });
      builtOrchestrators.push(orchestrator);
      orchestrator.setSessionId('chat-session');
      orchestrator.setWorkingDirectory(root, { syncWorkspaceServices: false });
      const tool = (id: string, name: string, args: Record<string, unknown>) => ({
        type: 'tool_use' as const, toolCalls: [{ id, name, arguments: args }],
        finishReason: 'tool_calls' as const, usage: { inputTokens: 10, outputTokens: 1 },
      });
      const parentError = failureKind === 'provider parameter error'
        ? Object.assign(new Error('厂商拒绝了请求参数，请提供 traceId 联系管理员核查'), { name: 'AI_APICallError', statusCode: 400 })
        : new Error('Provider API first-byte timeout (30000ms)');
      const inference = vi.mocked(ModelRouter.prototype.inference);
      const report = path.join(root, 'report.txt');
      if (otherWork === 'prior write') inference
        .mockResolvedValueOnce(tool('writer', 'spawn_agent', { role: 'coder', task: 'Write report.txt', waitForCompletion: true }))
        .mockResolvedValueOnce(tool('report', 'Write', { file_path: report, content: 'Report' }))
        .mockResolvedValueOnce({ type: 'text', content: 'Report saved.', finishReason: 'stop' });
      inference.mockResolvedValueOnce(tool('helper', 'spawn_agent', { role: 'coder', task: 'Download the example page with curl', waitForCompletion: true }));
      if (otherWork === 'prior listing') inference.mockResolvedValueOnce(tool('inspect', 'Bash', { command: 'ls -la', description: 'List files' }));
      inference.mockResolvedValueOnce(tool('download', 'Bash', { command: 'curl --output example-org.html https://example.org', description: 'Save page' }));
      if (otherWork === true) inference.mockResolvedValueOnce(tool('listing', 'Bash', { command: 'ls -la', description: 'List files' }));
      inference.mockResolvedValueOnce({ type: 'text', content: 'Declined.', finishReason: 'stop' });
      if (otherWork === 'sibling listing') inference
        .mockResolvedValueOnce(tool('reader', 'spawn_agent', { role: 'coder', task: 'List files', waitForCompletion: true }))
        .mockResolvedValueOnce(tool('listing', 'Bash', { command: 'ls -la', description: 'List files' }))
        .mockResolvedValueOnce({ type: 'text', content: 'Listed.', finishReason: 'stop' });
      inference.mockRejectedValue(parentError);
      const waitForReport = async () => {
        await vi.waitFor(() => {
          const [pending] = orchestrator.getPendingPermissionRequests();
          if (pending?.tool === 'Write') orchestrator.handlePermissionResponse(pending.id, 'allow');
          expect(existsSync(report)).toBe(true);
        }, { timeout: 5000 });
      };
      try {
        const run = orchestrator.sendMessage('Ask a helper to download the example page.', undefined, { mode: 'normal', disableAutoAgent: true });
        const outcome = run.catch((error: unknown) => error);
        if (otherWork === 'prior write') await waitForReport();
        await vi.waitFor(() => expect(orchestrator.getPendingPermissionRequests()).toHaveLength(1), { timeout: 5000 });
        if (mode === 'readOnly') {
          const [spawn] = orchestrator.getPendingPermissionRequests();
          expect(spawn.tool).toBe('spawn_agent');
          orchestrator.handlePermissionResponse(spawn.id, 'allow');
          await vi.waitFor(() => expect(orchestrator.getPendingPermissionRequests()[0]?.tool).toBe('Bash'));
        }
        const [request] = orchestrator.getPendingPermissionRequests();
        expect(request).toMatchObject({ tool: 'Bash', parentToolUseId: 'helper' });
        expect(existsSync(path.join(root, 'example-org.html'))).toBe(false);
        orchestrator.handlePermissionResponse(request.id, 'deny');
        const result = await outcome;
        if (otherWork === true || otherWork === 'sibling listing') {
          expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_end', data: expect.objectContaining({
            toolCallId: 'listing', success: true, parentToolUseId: otherWork === true ? 'helper' : 'reader',
          }) }));
        }
        if (otherWork === 'prior write') {
          expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_end', data: expect.objectContaining({
            toolCallId: 'report', parentToolUseId: 'writer', success: true,
          }) }));
        }
        if (otherWork === 'prior listing') {
          expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_end', data: expect.objectContaining({
            toolCallId: 'inspect', parentToolUseId: 'helper', success: true,
          }) }));
        } else if (otherWork) {
          expect(result).toMatchObject({ message: expect.stringContaining('first-byte timeout') });
          expect(events.some(event => event.type === 'error')).toBe(true);
          expect(repo().getMessages('chat-session').map(m => m.content)).not.toContain(DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()]);
          return;
        }
        expect(result).toBeUndefined();
        expect(existsSync(path.join(root, 'example-org.html'))).toBe(false);
        expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_end', data: expect.objectContaining({
          toolCallId: 'download', metadata: expect.objectContaining({ denialSource: 'user', executionStarted: false }),
        }) }));
        expect(events.filter(e => e.type === 'error')).toEqual([]);
        const receipt = DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()];
        expect(events.filter(e => e.type === 'message').at(-1)?.data).toMatchObject({ role: 'assistant', content: receipt });
        expect(new SessionRepository(db).getMessages('chat-session').at(-1)).toMatchObject({ role: 'assistant', content: receipt });
      } finally {
        resetPermissionModeManager();
        bindToolGrantDatabase(null, true);
        setBrowserWindowInteractionProbe(null);
      }
    }, 20000);

  it.each(['deny', 'timeout', 'allow', 'prior execution'] as const)('delegated fetch receipt: %s', async (scenario) => {
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
    const workspace = path.join(root, 'workspace');
    mkdirSync(workspace);
    repo().updateSession('chat-session', { workingDirectory: workspace });
    const registry = new ToolRegistry();
    registry.register(bashModule.schema, async () => bashModule);
    setProtocolToolRegistryPort(registry);
    setBrowserWindowInteractionProbe(() => true);
    bindToolGrantDatabase(db, true);
    getPermissionModeManager().setSessionMode('chat-session', 'default', true);
    const manager = getTaskManager();
    const launch = vi.spyOn(manager, 'startBackgroundTask');
    const events: AgentEvent[] = [];
    const unsubscribe = manager.observeAgentEvents((_, event, taskId) => {
      if (taskId) events.push(event);
    });
    const inference = vi.mocked(ModelRouter.prototype.inference);
    inference.mockImplementationOnce(async () => ({
      type: 'tool_use',
      toolCalls: [
        ...(scenario === 'prior execution' ? [{ id: 'check-folder', name: 'Bash', arguments: { command: 'ls -la', description: 'Check the task folder' } }] : []),
        { id: 'fetch-page', name: 'Bash', arguments: { command: 'curl -f http://127.0.0.1:1 -o page.html', description: 'Fetch page' } },
      ],
      finishReason: 'tool_calls',
      usage: { inputTokens: 10, outputTokens: 1 },
    }));
    try {
      const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
      const ctx = {
        sessionId: 'chat-session', workspace, workspaceScope: scope, sourceMessageId: 'user-1',
        abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as ToolContext;
      const result = await executeDelegateTask({
        title: 'Download page', short_name: 'Downloader', lane_key: 'download', submission_key: 'download-1',
        prompt: 'Use curl to download the page into page.html.',
      }, ctx, vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true }));
      expect(result.ok).toBe(true);
      await vi.waitFor(() => expect(manager.listPendingPermissionRequests()).toHaveLength(1), { timeout: 5000 });
      const [request] = manager.listPendingPermissionRequests();
      const timeout = scenario === 'timeout' || scenario === 'prior execution';
      const beforeDecision = inference.mock.calls.length;
      if (timeout) inference.mockRejectedValueOnce(new Error('Provider API first-byte timeout (30000ms)'));
      expect(manager.handlePermissionResponse('chat-session', request.id, scenario === 'allow' ? 'allow' : 'deny')).toBe('delivered');
      expect(launch).toHaveBeenCalledTimes(1);
      await launch.mock.results[0].value;
      const [task] = getSessionCommandCenter().list('chat-session');
      await vi.waitFor(() => expect(messageRowExists(`session-task-result-${task.id}`)).toBe(true));
      const ends = events.filter(event => event.type === 'tool_call_end');
      if (scenario === 'prior execution') {
        expect(ends[0].data).toMatchObject({ toolCallId: 'check-folder', success: true, metadata: { executionStarted: true } });
      }
      const end = ends.at(-1);
      expect(end?.data).toMatchObject({ toolCallId: 'fetch-page', success: false, metadata: scenario === 'allow'
        ? { executionStarted: true } : { executionStarted: false, denialSource: 'user' } });
      expect(inference.mock.calls.length).toBeGreaterThan(1);
      if (timeout) expect(JSON.stringify(inference.mock.calls[beforeDecision][0])).toContain('Permission denied by user');
      expect(request.parentToolUseId).toBe('fetch-page');
      expect(request.backgroundTask?.id).toBe(task.id);
      expect(task.status).toBe(scenario === 'allow' ? 'failed' : 'cancelled');
      expect(events.filter(event => event.type === 'error')).toEqual([]);
      if (scenario !== 'allow') {
        await vi.waitFor(() => expect(messageRowExists(`background-task-stopped-${task.id}`)).toBe(true));
        const notes = repo().getMessages('chat-session').filter(row => row.id === `background-task-stopped-${task.id}`);
        const saved = repo().getMessages('chat-session').find(row => row.id === `session-task-result-${task.id}`);
        expect(saved?.content).toMatch(/已取消|cancelled/i);
        expect(saved?.content).not.toMatch(/first-byte timeout/i);
        expect(notes).toHaveLength(1);
        expect(notes[0].content).toMatch(/拒绝|declined/i);
        if (scenario === 'prior execution') expect(notes[0].content).toMatch(/拒绝了这条命令。它未执行，也未创建文件|declined this command.*by this step/i);
        if (scenario === 'timeout') expect(notes[0].content).toMatch(/未执行.*未创建|did not run.*no file was created/i);
      }
    } finally {
      unsubscribe();
      bindToolGrantDatabase(null, true);
      resetPermissionModeManager();
      setBrowserWindowInteractionProbe(null);
    }
  }, 20000);

  it.each([
    'provider parameter error',
    'provider parameter error after later write',
    'provider parameter error after later execution',
    'provider parameter error after prior mutating execution',
    'model deprecated 400 after denial',
  ] as const)('delegated fetch post-denial error handling: %s', async (scenario) => {
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
    const workspace = path.join(root, 'workspace');
    mkdirSync(workspace);
    repo().updateSession('chat-session', { workingDirectory: workspace });
    const registry = new ToolRegistry();
    registry.register(bashModule.schema, async () => bashModule);
    registry.register(writeModule.schema, async () => writeModule);
    setProtocolToolRegistryPort(registry);
    setBrowserWindowInteractionProbe(() => true);
    bindToolGrantDatabase(db, true);
    getPermissionModeManager().setSessionMode('chat-session', 'default', true);
    const manager = getTaskManager();
    const launch = vi.spyOn(manager, 'startBackgroundTask');
    const events: AgentEvent[] = [];
    const unsubscribe = manager.observeAgentEvents((_, event, taskId) => {
      if (taskId) events.push(event);
    });
    const recordedError = Object.assign(
      new Error('厂商拒绝了请求参数，请提供 traceId 联系管理员核查'),
      { name: 'AI_APICallError', statusCode: 400 },
    );
    const deprecatedError = Object.assign(
      new Error('Unsupported model: legacy-test-model'),
      { name: 'AI_APICallError', statusCode: 400 },
    );
    const inference = vi.mocked(ModelRouter.prototype.inference);
    const scriptedTurns: Array<() => Promise<never>> = [];
    if (scenario === 'provider parameter error after prior mutating execution') {
      // A sandbox-only touch no longer asks. Redirect version output to require approval without making a network request.
      scriptedTurns.push(async () => ({
        type: 'tool_use',
        toolCalls: [{ id: 'prior-exec', name: 'Bash', arguments: { command: 'curl --version > prior-file.txt', description: 'Create prior marker' } }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 1 },
      }) as never);
    }
    scriptedTurns.push(async () => ({
      type: 'tool_use',
      toolCalls: [{ id: 'fetch-page', name: 'Bash', arguments: { command: 'curl -f http://127.0.0.1:1 -o example-org.html', description: 'Fetch page' } }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 10, outputTokens: 1 },
    }) as never);
    if (scenario === 'provider parameter error after later write') {
      scriptedTurns.push(async () => ({
        type: 'tool_use',
        toolCalls: [{ id: 'later-write', name: 'Write', arguments: { file_path: path.join(workspace, 'note.txt'), content: 'written after denial' } }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 1 },
      }) as never);
    } else if (scenario === 'provider parameter error after later execution') {
      scriptedTurns.push(async () => ({
        type: 'tool_use',
        toolCalls: [{ id: 'later-exec', name: 'Bash', arguments: { command: 'ls -la', description: 'Inspect workspace after denial' } }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 1 },
      }) as never);
    }
    scriptedTurns.push(async () => {
      throw (scenario === 'model deprecated 400 after denial' ? deprecatedError : recordedError);
    });
    inference.mockImplementation(async (messages) => {
      const text = JSON.stringify(messages);
      if (text.includes('Use curl to download https://example.org into example-org.html.')) {
        const next = scriptedTurns.shift();
        if (next) return next();
      }
      return { type: 'text', content: 'The summary is ready.', finishReason: 'stop' } as never;
    });
    try {
      const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
      const ctx = {
        sessionId: 'chat-session', workspace, workspaceScope: scope, sourceMessageId: 'user-1',
        abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as ToolContext;
      const result = await executeDelegateTask({
        title: 'Download page', short_name: 'Downloader', lane_key: 'download', submission_key: 'download-param-err',
        prompt: 'Use curl to download https://example.org into example-org.html.',
      }, ctx, vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true }));
      expect(result.ok).toBe(true);
      if (scenario === 'provider parameter error after prior mutating execution') {
        await vi.waitFor(() => expect(manager.listPendingPermissionRequests()[0]?.parentToolUseId).toBe('prior-exec'), { timeout: 5000 });
        const [priorRequest] = manager.listPendingPermissionRequests();
        expect(manager.handlePermissionResponse('chat-session', priorRequest.id, 'allow')).toBe('delivered');
      }
      await vi.waitFor(() => expect(manager.listPendingPermissionRequests()[0]?.parentToolUseId).toBe('fetch-page'), { timeout: 5000 });
      const [firstRequest] = manager.listPendingPermissionRequests();
      expect(firstRequest.parentToolUseId).toBe('fetch-page');
      expect(manager.handlePermissionResponse('chat-session', firstRequest.id, 'deny')).toBe('delivered');
      if (scenario === 'provider parameter error after later write') {
        await vi.waitFor(() => {
          const pending = manager.listPendingPermissionRequests();
          const laterDone = events.some(e => e.type === 'tool_call_end' && e.data.toolCallId === 'later-write');
          expect(pending.length > 0 || laterDone).toBe(true);
        }, { timeout: 5000 });
        for (const pending of manager.listPendingPermissionRequests()) {
          manager.handlePermissionResponse('chat-session', pending.id, 'allow');
        }
      }
      expect(launch).toHaveBeenCalledTimes(1);
      await launch.mock.results[0].value;
      const [task] = getSessionCommandCenter().list('chat-session');
      await vi.waitFor(() => expect(messageRowExists(`session-task-result-${task.id}`)).toBe(true));
      expect(existsSync(path.join(workspace, 'example-org.html'))).toBe(false);
      if (scenario === 'provider parameter error') {
        expect(task.status).toBe('cancelled');
        expect(events.filter(event => event.type === 'error')).toEqual([]);
        await vi.waitFor(() => expect(messageRowExists(`background-task-stopped-${task.id}`)).toBe(true));
        const notes = repo().getMessages('chat-session').filter(row => row.id === `background-task-stopped-${task.id}`);
        const saved = repo().getMessages('chat-session').find(row => row.id === `session-task-result-${task.id}`);
        expect(saved?.content).toMatch(/已取消|cancelled/i);
        expect(saved?.content).not.toMatch(/厂商拒绝了请求参数|traceId/);
        expect(notes).toHaveLength(1);
        expect(notes[0].content).toContain(DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()]);
        expect(notes[0].content).not.toMatch(/厂商拒绝了请求参数|traceId/);
      } else {
        expect(task.status).toBe('failed');
        expect(events.filter(event => event.type === 'error').length).toBeGreaterThan(0);
        if (scenario === 'provider parameter error after later write') {
          expect(existsSync(path.join(workspace, 'note.txt'))).toBe(true);
        }
        if (scenario === 'provider parameter error after later execution') {
          expect(events).toContainEqual(expect.objectContaining({
            type: 'tool_call_end',
            data: expect.objectContaining({ toolCallId: 'later-exec', success: true, metadata: expect.objectContaining({ executionStarted: true }) }),
          }));
        }
        if (scenario === 'provider parameter error after prior mutating execution') {
          expect(existsSync(path.join(workspace, 'prior-file.txt'))).toBe(true);
        }
        const notes = repo().getMessages('chat-session').filter(row => row.id === `background-task-stopped-${task.id}`);
        expect(notes.map(row => row.content).join('\n')).not.toContain(DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()]);
      }
    } finally {
      unsubscribe();
      bindToolGrantDatabase(null, true);
      resetPermissionModeManager();
      setBrowserWindowInteractionProbe(null);
    }
  }, 20000);

  it.each([1, 2])('labels the outstanding background delivery check after %i saved files', async count => {
    const { withBackgroundCompletionWake } = await import('../../../../src/host/task/backgroundCompletionWakeScope');
    const { reconcileFinalOutputs } = await import('../../../../src/host/agent/runtime/requestedOutputs');
    const files = ['decisions.md', 'actions.md'];
    for (const file of files.slice(0, count)) writeFileSync(path.join(root, file), 'notes');
    const ctx = {
      sessionId: 'chat-session', workingDirectory: root,
      messages: [{ role: 'user', content: 'Save decisions.md and actions.md', timestamp: 1 }],
      requestedOutputs: { inputs: ['meeting-notes.md'], outputs: files.map(file => ({ file, format: 'markdown' })) },
    };
    const reply = { role: 'assistant', content: 'The task stopped. Saved ' + files.slice(0, count).join(', ') } as Message;
    await withBackgroundCompletionWake(ctx.sessionId, () => reconcileFinalOutputs(ctx as never, reply), true, 'notes');
    for (const file of files) expect(reply.content).toContain(file + ' · final delivery not verified by the background task');
    expect(reply.content).not.toContain(' · not verified');
  });

  it('qualifies the Chinese footer on a reply but keeps standalone warnings short when the report also fails', async () => {
    const { withBackgroundCompletionWake } = await import('../../../../src/host/task/backgroundCompletionWakeScope');
    const { failedOutputSummary, reconcileFinalOutputs } = await import('../../../../src/host/agent/runtime/requestedOutputs');
    writeFileSync(path.join(root, 'decisions.md'), 'notes');
    const ctx = {
      sessionId: 'chat-session', workingDirectory: root,
      messages: [{ role: 'user', content: '保存 decisions.md 和 actions.md', timestamp: 1 }],
      requestedOutputs: { inputs: [], outputs: ['decisions.md', 'actions.md'].map(file => ({ file, format: 'markdown' })) },
    } as unknown as Parameters<typeof failedOutputSummary>[0];
    const reply = { role: 'assistant', content: '后台任务中途停止，已保存 decisions.md。' } as Message;
    await withBackgroundCompletionWake(ctx.sessionId, () => reconcileFinalOutputs(ctx, reply), true, 'notes');
    expect(reply.content).toContain('decisions.md · 后台任务未核实最终交付结果');
    expect(reply.content).toContain('actions.md · 后台任务未核实最终交付结果');
    const warning = await withBackgroundCompletionWake(ctx.sessionId, () => failedOutputSummary(ctx), true, 'notes');
    expect(warning).toBe('- decisions.md · 未核实\n- actions.md · 未核实');
  });

  it.each([
    { ending: 'first-byte timeout', locale: 'zh', deferred: false },
    { ending: 'first-byte timeout', locale: 'en', deferred: false },
    { ending: 'idle expiry', locale: 'zh', deferred: false },
    { ending: 'idle expiry', locale: 'en', deferred: false },
    { ending: 'idle expiry', locale: 'zh', deferred: true },
    { ending: 'idle expiry', locale: 'en', deferred: true },
  ] as const)('keeps a delivered Return on the real delegated run after $ending ($locale, deferred=$deferred)', async ({ ending, locale, deferred }) => {
    const idle = ending === 'idle expiry';
    const settings = getConfigService().getSettings();
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language: locale } });
    const add = repo().addMessage.bind(repo());
    let resultAttempts = 0;
    vi.spyOn(repo(), 'addMessage').mockImplementation((sessionId, message, options) => {
      if (message.id.startsWith('session-task-result-') && ++resultAttempts === 1 && deferred) {
        throw new Error(`Session ${sessionId} not found`);
      }
      add(sessionId, message, options);
    });
    const workspace = path.join(root, 'workspace');
    mkdirSync(workspace);
    repo().updateSession('chat-session', { workingDirectory: workspace });
    const prompt = 'Press Return in the test window.';
    const registry = new ToolRegistry();
    registry.register({
      name: 'mcp__cua-driver__press_key', description: 'Press a key in the test window',
      inputSchema: { type: 'object', properties: { key: { type: 'string' }, pid: { type: 'number' } } },
      outputSchema: { type: 'string' }, category: 'mcp', permissionLevel: 'execute',
      readOnly: false, allowInPlanMode: false,
    }, async () => { throw new Error('No native driver in this fixture'); });
    setProtocolToolRegistryPort(registry);
    const driver = vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({
      success: true, output: 'Pressed return on pid 4242 (delivery_mode:foreground).',
      metadata: { mcpStructuredContent: { effect: 'unverifiable', path: 'key_events_fg', verified: false }, executionStarted: true },
    });
    let issued = false;
    let stopWaiting: ((error: Error) => void) | undefined;
    const sent = locale === 'zh' ? '这些操作已经发出' : 'these actions were already sent';
    vi.mocked(ModelRouter.prototype.inference).mockImplementation(async (messages) => {
      const text = JSON.stringify(messages);
      requests.push(text);
      if (text.includes(prompt) && !text.includes(sent)) {
        if (issued && idle) {
          return new Promise<never>((_, reject) => { stopWaiting = reject; });
        }
        if (issued) throw new Error('Xiaomi API first-byte timeout (60000ms)');
        issued = true;
        return { type: 'tool_use', toolCalls: [{ id: 'submit', name: 'mcp__cua-driver__press_key', arguments: { key: 'Return', pid: 4242 } }],
          finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 1 } } as never;
      }
      const content = (text.includes('按下 Return 键') && text.includes('这些操作已经发出、结果还没有确认'))
        || (text.includes('pressed Return') && text.includes('these actions were already sent and their results are unconfirmed'))
        ? 'Return was sent. The submission is unconfirmed. Check the window first.'
        : 'Check the window first.';
      return { type: 'text', content, finishReason: 'stop' } as never;
    });
    const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
    const cancel = vi.spyOn(getTaskManager(), 'cancelBackgroundTask');
    if (idle) vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const result = await executeDelegateTask({
        title: 'Test submission', short_name: 'Submit', lane_key: 'desktop', submission_key: 'submit-return', prompt,
      }, {
        sessionId: 'chat-session', workspace, workspaceScope: scope, sourceMessageId: 'user-1',
        abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as ToolContext, vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true }));
      expect(result.ok).toBe(true);
      if (idle) {
        await vi.waitFor(() => expect(stopWaiting).toBeDefined(), { timeout: 8000 });
        vi.setSystemTime(Date.now() + SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS);
        await vi.advanceTimersByTimeAsync(SESSION_TASK_SLOT_CLEANUP_INTERVAL_MS);
        expect(cancel).toHaveBeenCalledWith(getSessionCommandCenter().list('chat-session')[0].id, 'idle-reaped');
      }
    } finally {
      if (idle) vi.useRealTimers();
      stopWaiting?.(new Error('Background run cancelled'));
    }
    const [task] = getSessionCommandCenter().list('chat-session');
    await vi.waitFor(() => expect(messageRowExists(`background-task-stopped-${task.id}`)).toBe(true), { timeout: 8000 });
    expect(driver.mock.calls.map(([name]) => name)).toEqual(['mcp__cua-driver__press_key']);
    const saved = repo().getMessages('chat-session').find(row => row.id === `session-task-result-${task.id}`);
    expect(saved?.content).toContain('Return');
    expect(saved?.content).not.toContain('first-byte timeout');
    await vi.waitFor(() => expect(requests.some(text => text.includes('Return') && text.includes(sent))).toBe(true));
    const ledger = getBackgroundTaskLedger().getTask(task.id);
    if (!idle) {
      const receipt = saved?.metadata?.backgroundTaskResult?.summary;
      expect(receipt).toContain(locale === 'zh' ? '按下 Return 键' : 'pressed Return');
      expect(receipt).toContain(locale === 'zh' ? '请先看一下目标窗口或页面' : 'check the target window or page first');
      expect(ledger?.failure?.message).toBe(receipt);
      expect(ledger?.metadata?.resultMarkdown).toBe(receipt);
      expect(ledger?.summary).toContain('Return');
      expect(ledger?.sentActions).toBe(true);
    }
    if (idle) {
      const wake = repo().getMessages('chat-session').find(row => row.isMeta && row.role === 'user' && row.content.includes(sent));
      const fields = {
        result: saved?.content, summary: saved?.metadata?.backgroundTaskResult?.summary,
        failure: ledger?.failure?.message, notice: getSessionCommandCenter().list('chat-session')[0].stopped?.content,
        wake: wake?.content.split('\n')[0],
      };
      process.stdout.write(`Idle Return ${locale} deferred=${deferred}: ${JSON.stringify(fields)}\n`);
      expect(resultAttempts).toBe(deferred ? 2 : 1);
      expect(ledger?.sentActions).toBe(true);
      for (const field of Object.values(fields)) {
        expect(field).not.toMatch(/可以重试|you can retry it/i);
        expect(field).toMatch(locale === 'zh' ? /\d+ 分钟没有响应/ : /stopped responding for \d+ minutes/);
        expect(field).toContain(locale === 'zh' ? '按下 Return 键' : 'pressed Return');
        expect(field).toContain(locale === 'zh' ? '结果还没有确认' : 'result is unconfirmed');
        expect(field).toContain(locale === 'zh' ? '请先看一下目标窗口或页面' : 'check the target window or page first');
      }
      expect(wake?.content).not.toMatch(/可以重试|you can retry it/i);
    }
    await vi.waitFor(() => {
      const reply = repo().getMessages('chat-session').findLast(row => row.role === 'assistant' && !row.isMeta);
      expect(reply?.content).toContain('Return was sent');
      expect(reply?.content).toContain('submission is unconfirmed');
      expect(reply?.content).not.toMatch(/not submitted|not sent|did not submit|retry|continue|press again/i);
      process.stdout.write(`Delivered reply: ${reply?.content}\n`);
    });
  }, 20000);

  it.each([
    { name: 'click, typing and Return all delivered', locale: 'zh', steps: ['click', 'type', 'key'], failedAt: undefined, sent: '点击、输入文本、按下 Return 键' },
    { name: 'Return delivered, the next click failed', locale: 'en', steps: ['key', 'click', 'type'], failedAt: 1, sent: 'pressed Return' },
    { name: 'Return failed', locale: 'zh', steps: ['key', 'click'], failedAt: 0, sent: undefined, receiptWithoutInput: 'Xiaomi API first-byte timeout (60000ms)' },
    { name: 'only moved and scrolled', locale: 'en', steps: ['move', 'scroll'], failedAt: undefined, sent: undefined, receiptWithoutInput: 'The background task stopped partway while waiting for a response.' },
  ])('reports what one desktop batch of the real delegated run delivered before a first-byte timeout: $name', async ({ locale, steps, failedAt, sent, receiptWithoutInput }) => {
    const settings = getConfigService().getSettings();
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language: locale as 'zh' | 'en' } });
    const workspace = path.join(root, 'workspace');
    mkdirSync(workspace);
    repo().updateSession('chat-session', { workingDirectory: workspace });
    const prompt = 'Fill in and send the test form.';
    const registry = new ToolRegistry();
    registry.register({
      name: 'Computer', description: 'Control the test desktop',
      inputSchema: { type: 'object', properties: { action: { type: 'string' }, actions: { type: 'array', items: { type: 'object' } } } },
      outputSchema: { type: 'string' }, category: 'vision', permissionLevel: 'execute',
      readOnly: false, allowInPlanMode: false,
    }, async () => { throw new Error('No native desktop in this fixture'); });
    setProtocolToolRegistryPort(registry);
    const results = steps.slice(0, failedAt === undefined ? undefined : failedAt + 1)
      .map((action, index) => ({ index, action, success: index !== failedAt, ...(index === failedAt ? { error: 'x and y coordinates required' } : {}) }));
    const desktop = vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({
      success: failedAt === undefined,
      ...(failedAt === undefined ? { output: `computer_batch completed: ${steps.length} action(s)` } : { error: `batch failed at index ${failedAt}` }),
      metadata: { results, executionStarted: true },
    });
    const wakeHead = '后台任务 Form 已失败，结果摘要：';
    let issued = false;
    vi.mocked(ModelRouter.prototype.inference).mockImplementation(async (messages) => {
      const text = JSON.stringify(messages);
      requests.push(text);
      if (text.includes(wakeHead)) {
        // The reply can only name what the wake prompt handed over.
        const listed = /已成功执行以下操作：([^。]+)。/.exec(text)?.[1];
        const unconfirmed = /结果还没有确认|results are unconfirmed/.test(text);
        return { type: 'text', finishReason: 'stop', content: listed
          ? `The task stopped. Already done: ${listed}.${unconfirmed ? ' The submission is unconfirmed. Check the window first.' : ''}`
          : 'The task stopped. No finished step was recorded.' } as never;
      }
      if (!text.includes(prompt)) return { type: 'text', content: 'Started.', finishReason: 'stop' } as never;
      if (issued) throw new Error('Xiaomi API first-byte timeout (60000ms)');
      issued = true;
      return { type: 'tool_use', finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 1 }, toolCalls: [{ id: 'form', name: 'Computer', arguments: {
        action: 'computer_batch',
        actions: steps.map((action) => ({ action, ...(action === 'key' ? { key: 'return' } : action === 'type' ? { text: 'PRIVATE-TEXT' } : { x: 10, y: 20 }) })),
      } }] } as never;
    });
    const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
    const accepted = await executeDelegateTask({
      title: 'Test form', short_name: 'Form', lane_key: 'desktop', submission_key: 'form-batch', prompt,
    }, {
      sessionId: 'chat-session', workspace, workspaceScope: scope, sourceMessageId: 'user-1',
      abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
    } as unknown as ToolContext, vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true }));
    expect(accepted.ok).toBe(true);
    const [task] = getSessionCommandCenter().list('chat-session');
    const lastReply = () => repo().getMessages('chat-session').findLast(row => row.role === 'assistant' && !row.isMeta)?.content;
    await vi.waitFor(() => expect(lastReply()).toMatch(/^The task stopped/), { timeout: 8000 });
    expect(desktop.mock.calls.map(([name]) => name)).toEqual(['Computer']);
    const receipt = repo().getMessages('chat-session').find(row => row.id === `session-task-result-${task.id}`)?.metadata?.backgroundTaskResult?.summary;
    const wake = repo().getMessages('chat-session').find(row => row.isMeta && row.role === 'user' && row.content.includes(wakeHead))?.content;
    const ledger = getBackgroundTaskLedger().getTask(task.id);
    process.stdout.write(`Batch receipt: ${JSON.stringify({ receipt, wake, reply: lastReply() })}\n`);
    expect(ledger?.failure?.message).toBe(receipt);
    expect(ledger?.sentActions).toBe(sent ? true : undefined);
    if (sent) {
      expect(receipt).toContain(sent);
      expect(receipt).toMatch(locale === 'zh' ? /结果还没有确认。请先看一下目标窗口或页面/ : /The result is unconfirmed\. Please check the target window or page first/);
      expect(wake).toContain(`已成功执行以下操作：${sent}。`);
      expect(lastReply()).toBe(`The task stopped. Already done: ${sent}. The submission is unconfirmed. Check the window first.`);
      expect(receipt).not.toContain('first-byte timeout');
    } else {
      expect(receipt).toBe(receiptWithoutInput);
      for (const text of [receipt, wake, lastReply()]) expect(text).not.toMatch(/Return|unconfirmed|结果还没有确认/);
    }
    for (const text of [receipt, wake, lastReply()]) {
      expect(text).not.toMatch(/computer_batch|批量桌面操作|desktop action batch|PRIVATE-TEXT/);
    }
  }, 20000);

  it('persists a question from the real delegate tool and restores it after its process is gone', async () => {
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
    const workspace = path.join(root, 'workspace');
    mkdirSync(workspace);
    repo().updateSession('chat-session', { workingDirectory: workspace });
    const registry = new ToolRegistry();
    registry.register(askUserQuestionModule.schema, async () => askUserQuestionModule);
    setProtocolToolRegistryPort(registry);
    const window = Object.assign(new AppWindow(), { isDestroyed: () => false });
    vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([window]);
    const ipc = vi.spyOn(ipcHost, 'handle');
    vi.spyOn(backgroundWake, 'scheduleBackgroundSubagentIdleWake').mockImplementation(() => {});
    const approvals = new PendingApprovalRepository(db);
    const questions = [{
      header: 'Tone',
      question: 'Formal or casual?',
      options: [{ label: 'Formal', description: 'Professional' }, { label: 'Casual', description: 'Conversational' }],
    }];
    vi.mocked(ModelRouter.prototype.inference).mockImplementationOnce(async () => ({
      type: 'tool_use',
      toolCalls: [{ id: 'ask-tone', name: askUserQuestionModule.schema.name, arguments: { questions } }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 10, outputTokens: 1 },
    }));
    setBrowserWindowInteractionProbe(() => true);
    try {
      const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
      const ctx = {
        sessionId: 'chat-session', workspace, workspaceScope: scope, sourceMessageId: 'user-1',
        abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as ToolContext;
      const allow = vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true });
      const result = await executeDelegateTask({
        title: 'Write the opening paragraph', short_name: 'Update Writer', lane_key: 'writing',
        submission_key: 'writing-1', prompt: 'Ask about the tone before writing the client update.',
      }, ctx, allow);
      expect(result).toMatchObject({ ok: true });
      const [task] = getSessionCommandCenter().list('chat-session');
      await vi.waitFor(() => expect(approvals.listByKindAndStatus('user_question', 'pending')).toEqual([
        expect.objectContaining({ agentId: task.id, agentName: 'Update Writer', coordinatorId: 'chat-session' }),
      ]), { timeout: 12000 });
      const [row] = approvals.listByKindAndStatus('user_question', 'pending');
      expect(listPendingUserQuestions()).toContainEqual(expect.objectContaining({
        id: row.id, requesterTaskId: task.id, requesterName: 'Update Writer',
      }));

      const backup = path.join(root, 'interrupted.sqlite');
      await db.backup(backup);
      await getTaskManager().cancelBackgroundTask(task.id);
      await vi.waitFor(() => expect(listPendingUserQuestions()).toEqual([]));
      expect(approvals.getById(row.id)?.status).toBe('rejected');

      const reopened = new Database(backup);
      try {
        const restoredApprovals = new PendingApprovalRepository(reopened);
        hydrateUserQuestionsAtBoot(restoredApprovals);
        expect(listPendingUserQuestions()).toEqual([expect.objectContaining({
          id: row.id, requesterTaskId: task.id, requesterName: 'Update Writer', helperStopped: true,
        })]);
        const handler = ipc.mock.calls.find(([channel]) => channel === IPC_CHANNELS.USER_QUESTION_RESPONSE)?.[1];
        expect(handler).toBeDefined();
        await handler?.(null, { requestId: row.id, declined: true });
        expect(restoredApprovals.getById(row.id)).toMatchObject({ status: 'rejected', feedback: 'dismissed' });
        expect(listPendingUserQuestions()).toEqual([]);
      } finally {
        reopened.close();
      }
    } finally {
      setBrowserWindowInteractionProbe(null);
      await getTaskManager().cancelTask('chat-session');
    }
  });

  it('stores a steer sent to an idle delegated run as the instruction, not the inherited plan', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    const config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    const orchestrator = new AgentOrchestrator({ configService: config, hasApprovalUi: () => false, getHomeDir: () => root, onEvent: () => {} });
    builtOrchestrators.push(orchestrator);
    orchestrator.setSessionId('chat-session');
    orchestrator.setWorkingDirectory(root, { syncWorkspaceServices: false });
    await orchestrator.interruptAndContinue('Only look at page 1.', undefined, { mode: 'normal', displayContent: PLAN, historyVisibility: 'meta', disableAutoAgent: true });
    await orchestrator.drainWorkspaceServices();
    const rows = db.prepare("select content from messages where session_id = 'chat-session' and role = 'user'").all() as Array<{ content: string }>;
    expect(rows.map((row) => row.content)).toContain('Only look at page 1.');
    expect(rows.map((row) => row.content)).not.toContain(PLAN);
  });
  it.each([
    ['plain run keeps the output-folder consent path (control)', false, true],
    ['an approved task book shown as displayContent never becomes output-folder consent', true, false],
  ])('%s', async (_name, directiveInDisplay, expectGrant) => {
    const out = path.join(root, 'task-out');
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
    const directive = `输出目录：${out}`;
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    const config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    getPermissionModeManager().setSessionMode('chat-session', 'bypassPermissions', true);
    let granted: string | undefined;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async () => {
      granted = taskOutputDirectoryForShell('chat-session', 'bypassPermissions', 'cp a.txt b.txt');
      return { type: 'text', content: 'Done.', finishReason: 'stop' } as never;
    });
    const orchestrator = new AgentOrchestrator({ configService: config, hasApprovalUi: () => false, getHomeDir: () => root, onEvent: () => {} });
    builtOrchestrators.push(orchestrator);
    orchestrator.setSessionId('chat-session');
    orchestrator.setWorkingDirectory(root, { syncWorkspaceServices: false });
    try {
      await orchestrator.sendMessage(directiveInDisplay ? 'Summarize the notes.' : `Summarize the notes.\n${directive}`, undefined, { mode: 'normal', disableAutoAgent: true, ...(directiveInDisplay ? { displayContent: `Summarize the notes.\n${directive}` } : {}) });
      await orchestrator.drainWorkspaceServices();
    } finally {
      resetPermissionModeManager();
    }
    if (expectGrant) expect(granted).toBeDefined(); else expect(granted).toBeUndefined();
  });
});

it.each(['after denial', 'already running', 'after error'] as const)(
  'retains the original failure when a sibling writes (%s)', async timing => {
    const events: AgentEvent[] = [];
    const { onEvent, finish } = observeSpawnDenial(event => events.push(event));
    const start = (id: string, name: string, parentToolUseId?: string) =>
      onEvent({ type: 'tool_call_start', data: { id, name, arguments: {}, parentToolUseId } });
    const failure = { type: 'error', data: { message: 'first-byte timeout' } } as const;
    start('writer', 'spawn_agent');
    start('helper', 'spawn_agent');
    if (timing === 'already running') start('call', 'Write', 'writer');
    start('call', 'Bash', 'helper');
    onEvent({ type: 'tool_call_end', data: {
      toolCallId: 'call', parentToolUseId: 'helper', success: false,
      metadata: { denialSource: 'user', executionStarted: false },
    } });
    if (timing === 'after error') onEvent(failure);
    if (timing !== 'already running') start('call', 'Write', 'writer');
    onEvent({ type: 'tool_call_end', data: { toolCallId: 'call', parentToolUseId: 'writer', success: true } });
    if (timing !== 'after error') onEvent(failure);
    const save = vi.fn();
    expect(await finish(save)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(events).toContainEqual(failure);
    expect(events.some(event => event.type === 'agent_complete')).toBe(false);
  },
);
