import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, ModelConfig } from '../../../src/shared/contract';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import type { RoutingResolution } from '../../../src/shared/contract/agentRouting';
import type { ConfigService } from '../../../src/host/services/core/configService';
import type { BackgroundTaskRun, SessionState } from '../../../src/host/task/taskManagerTypes';
import type { ActiveJob } from '../../../src/host/cron/cronRuntimeScheduleState';
import { Semaphore } from '../../../src/host/task/Semaphore';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  updateSession: vi.fn(),
  addMessageToSession: vi.fn(),
  updateMessage: vi.fn(),
  getBackgroundTaskSessionContext: vi.fn(),
  analyzeRequirements: vi.fn(),
  broadcastAgentNotice: vi.fn(),
  sessionStateUpdateStatus: vi.fn(),
  releaseToolSearchSession: vi.fn(),
  telemetryStartSession: vi.fn(),
  telemetryEndSession: vi.fn(),
  telemetryUpdateSessionTitle: vi.fn(),
  telemetryGetSessionData: vi.fn(),
  executeCronAgentAction: vi.fn(),
  dbCronRows: [] as unknown[],
  dbLastRunAt: new Map<string, number>(),
  dbRunCalls: [] as Array<{ sql: string; args: unknown[] }>,
  hasInteractiveUi: false,
  allWindows: [] as Array<{ isDestroyed: () => boolean; webContents?: { send: ReturnType<typeof vi.fn> } }>,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => mocks.allWindows },
  hasInteractiveUi: () => mocks.hasInteractiveUi,
}));

vi.mock('../../../src/host/lsp', () => ({
  initializeLSPManager: vi.fn(async () => undefined),
  getLSPManager: vi.fn(() => null),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    getSession: (...args: unknown[]) => mocks.getSession(...args),
    updateSession: (...args: unknown[]) => mocks.updateSession(...args),
    addMessageToSession: (...args: unknown[]) => mocks.addMessageToSession(...args),
    updateMessage: (...args: unknown[]) => mocks.updateMessage(...args),
  }),
  notificationService: {
    notifyNeedsInput: vi.fn(),
    notifyTaskComplete: vi.fn(),
  },
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: (...args: unknown[]) => mocks.getSession(...args),
    updateSession: (...args: unknown[]) => mocks.updateSession(...args),
    addMessageToSession: (...args: unknown[]) => mocks.addMessageToSession(...args),
    updateMessage: (...args: unknown[]) => mocks.updateMessage(...args),
  }),
}));

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: (sessionId: string) => mocks.getBackgroundTaskSessionContext(sessionId),
}));

vi.mock('../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({
    analyze: (...args: unknown[]) => mocks.analyzeRequirements(...args),
  }),
}));

vi.mock('../../../src/host/agent/orchestrator/agentNotice', () => ({
  broadcastAgentNotice: (...args: unknown[]) => mocks.broadcastAgentNotice(...args),
}));

vi.mock('../../../src/host/session/sessionStateManager', () => ({
  getSessionStateManager: () => ({
    updateStatus: (...args: unknown[]) => mocks.sessionStateUpdateStatus(...args),
  }),
}));

vi.mock('../../../src/host/services/toolSearch/toolSearchService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/toolSearch/toolSearchService')>();
  return {
    ...actual,
    getToolSearchService: () => ({
      releaseSession: (...args: unknown[]) => mocks.releaseToolSearchSession(...args),
    }),
  };
});

vi.mock('../../../src/host/telemetry', () => ({
  getTelemetryCollector: () => ({
    startSession: (...args: unknown[]) => mocks.telemetryStartSession(...args),
    endSession: (...args: unknown[]) => mocks.telemetryEndSession(...args),
    updateSessionTitle: (...args: unknown[]) => mocks.telemetryUpdateSessionTitle(...args),
    getSessionData: (...args: unknown[]) => mocks.telemetryGetSessionData(...args),
  }),
}));

vi.mock('../../../src/host/cron/cronAgentAction', () => ({
  executeCronAgentAction: (...args: unknown[]) => mocks.executeCronAgentAction(...args),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: true,
    updateSession: vi.fn(),
    getDb: () => ({
      prepare: (sql: string) => ({
        all: () => (sql.includes('FROM cron_jobs') ? mocks.dbCronRows : []),
        get: (jobId: string) => (
          sql.includes('MAX(started_at)')
            ? { last_run_at: mocks.dbLastRunAt.get(jobId) ?? null }
            : undefined
        ),
        run: (...args: unknown[]) => {
          mocks.dbRunCalls.push({ sql, args });
          return { changes: 1 };
        },
      }),
    }),
  }),
}));

// Import all 10 refactored production modules unmocked
import { TaskManager } from '../../../src/host/task/TaskManager';
import {
  enqueueTaskManagerTask,
  removeTaskManagerFromQueue,
  updateTaskManagerQueuePositions,
} from '../../../src/host/task/taskManagerQueue';
import { startTaskManagerBackgroundRun } from '../../../src/host/task/taskManagerBackgroundRun';
import { createTaskManagerOrchestrator } from '../../../src/host/task/taskManagerOrchestrator';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { runNormalMode } from '../../../src/host/agent/orchestrator/normalModeRunner';
import {
  announceRoutingResolution,
  readSessionMemoryPreferences,
  selectAutomaticEffort,
} from '../../../src/host/agent/orchestrator/standardLoopHelpers';
import { CronService } from '../../../src/host/cron/cronService';
import { executeCronAction } from '../../../src/host/cron/cronActionExecutor';
import {
  loadCronJobsFromDatabase,
  reconcileCronJobsFromDatabase,
} from '../../../src/host/cron/cronJobLoader';

function createStubConfigService(): ConfigService {
  return {
    getSettings: () => ({
      workspace: { defaultDirectory: '/tmp' },
      permissions: { mode: 'default' },
      ui: { language: 'en' },
    }),
    isDevModeAutoApproveEnabled: () => false,
  } as unknown as ConfigService;
}

function makeCronRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Date.now();
  return {
    id: 'job-1',
    name: 'Daily Digest',
    description: 'Hermetic cron job',
    schedule_type: 'cron',
    schedule: JSON.stringify({ type: 'cron', expression: '0 9 * * *' }),
    action: JSON.stringify({ type: 'agent', agentType: 'coder', prompt: 'Summarize updates' }),
    runs_on: 'local',
    max_run_budget: null,
    max_runs: null,
    run_count: 0,
    min_interval_seconds: null,
    result_channel: null,
    cloud_job_id: 'cloud-job-1',
    enabled: 0,
    max_retries: 0,
    retry_delay: 1000,
    timeout: 60000,
    tags: '[]',
    metadata: '{}',
    created_at: now - 10_000,
    updated_at: now - 5_000,
    ...overrides,
  };
}

function makeCronDefinition(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
  const now = Date.now();
  return {
    id: 'job-exec-1',
    name: 'Test Action Job',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'agent', agentType: 'coder', prompt: 'Run check' },
    runsOn: 'local',
    enabled: true,
    createdAt: now - 10_000,
    updatedAt: now - 5_000,
    ...overrides,
  };
}

describe('N-MAXLINES-MINEFIELD-3 hermetic delegation & extracted modules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbCronRows = [];
    mocks.dbLastRunAt.clear();
    mocks.dbRunCalls = [];
    mocks.hasInteractiveUi = false;
    mocks.allWindows = [];
    mocks.getSession.mockResolvedValue(null);
    mocks.updateSession.mockResolvedValue(undefined);
    mocks.addMessageToSession.mockResolvedValue(undefined);
    mocks.getBackgroundTaskSessionContext.mockResolvedValue({ messages: [], workingDirectory: undefined });
    mocks.analyzeRequirements.mockResolvedValue({
      needsAutoAgent: false,
      executionStrategy: 'sequential',
      confidence: 0.1,
      agents: [],
      reasoning: 'simple single-turn task',
    });
    mocks.telemetryGetSessionData.mockReturnValue(undefined);
    mocks.executeCronAgentAction.mockResolvedValue({ ok: true });
  });

  afterEach(async () => {
    await vi.dynamicImportSettled();
  });

  describe('TaskManager + taskManagerQueue + taskManagerOrchestrator + taskManagerBackgroundRun', () => {
    it('delegates queue ordering, removal, and cancellation via TaskManager and taskManagerQueue', async () => {
      const manager = new TaskManager({ maxConcurrentTasks: 1, queueTimeout: 5_000 });
      manager.initialize({ configService: createStubConfigService(), onAgentEvent: vi.fn() });

      const internal = manager as unknown as {
        semaphore: Semaphore;
        enqueueTask: (sessionId: string, message: string) => Promise<void>;
        removeFromQueue: (sessionId: string) => void;
        executeTask: (sessionId: string, message: string) => Promise<void>;
      };
      const executed: Array<{ sessionId: string; message: string }> = [];
      internal.executeTask = vi.fn(async (sessionId: string, message: string) => {
        executed.push({ sessionId, message });
      });

      await internal.semaphore.acquire();
      const firstRun = internal.enqueueTask('sess-q1', 'first');
      const secondRun = internal.enqueueTask('sess-q2', 'second');

      expect(manager.getSessionState('sess-q1')?.status).toBe('queued');
      expect(manager.getSessionState('sess-q1')?.queuePosition).toBe(1);
      expect(manager.getSessionState('sess-q2')?.queuePosition).toBe(2);

      // Removing the front session shifts the remaining queued session to position 1
      internal.removeFromQueue('sess-q1');
      expect(manager.getSessionState('sess-q2')?.queuePosition).toBe(1);

      internal.semaphore.release();
      await Promise.all([firstRun, secondRun]);

      expect(executed).toEqual([{ sessionId: 'sess-q2', message: 'second' }]);
    });

    it('updates queue positions directly in taskManagerQueue helpers', async () => {
      const waitingQueue: string[] = [];
      const queueTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
      const sessionStates = new Map<string, SessionState>();
      const semaphore = new Semaphore(1);
      const executeTask = vi.fn(async () => undefined);
      const emitEvent = vi.fn();

      const deps = {
        waitingQueue,
        queueTimeouts,
        sessionStates,
        getSemaphore: () => semaphore,
        getQueueTimeout: () => 5_000,
        updateSessionState: (sessionId: string, state: Partial<SessionState>) => {
          const prev = sessionStates.get(sessionId) ?? { sessionId, status: 'idle' as const };
          sessionStates.set(sessionId, { ...prev, ...state });
        },
        emitEvent,
        executeTask,
      };

      await semaphore.acquire();
      const p1 = enqueueTaskManagerTask(deps, 'direct-1', 'm1');
      const p2 = enqueueTaskManagerTask(deps, 'direct-2', 'm2');

      updateTaskManagerQueuePositions(deps);
      expect(sessionStates.get('direct-1')?.queuePosition).toBe(1);
      expect(sessionStates.get('direct-2')?.queuePosition).toBe(2);

      removeTaskManagerFromQueue(deps, 'direct-1');
      expect(waitingQueue).toEqual(['direct-2']);
      expect(sessionStates.get('direct-2')?.queuePosition).toBe(1);

      semaphore.release();
      await Promise.all([p1, p2]);
      expect(executeTask).toHaveBeenCalledTimes(1);
      expect(executeTask).toHaveBeenCalledWith('direct-2', 'm2', undefined, undefined, undefined, undefined);
    });

    it('constructs a real AgentOrchestrator via TaskManager.createOrchestrator and taskManagerOrchestrator', () => {
      const manager = new TaskManager({ maxConcurrentTasks: 1 });
      manager.initialize({ configService: createStubConfigService(), onAgentEvent: vi.fn() });

      const internal = manager as unknown as {
        createOrchestrator: (
          sessionId: string,
          eventKey: string,
          title?: string,
          questionTaskName?: string,
          confirmBeforeRun?: boolean,
        ) => AgentOrchestrator;
      };

      const orchestrator = internal.createOrchestrator('sess-orch', 'task-bg-orch', 'Bg Title', 'Bg Question', true);
      expect(orchestrator).toBeInstanceOf(AgentOrchestrator);
      expect((orchestrator as unknown as { sessionId: string | null }).sessionId).toBe('sess-orch');

      expect(() =>
        createTaskManagerOrchestrator(
          {
            configService: null,
            planningService: undefined,
            runRegistry: undefined,
            trackEventHandling: async (_s, p) => p,
            handleAgentEvent: async () => undefined,
          },
          'sess-uninit',
          'sess-uninit',
        ),
      ).toThrow('TaskManager not initialized. Call initialize() first.');
    });

    it('runs and cleans up a background task via TaskManager.startBackgroundTask and taskManagerBackgroundRun', async () => {
      const manager = new TaskManager({ maxConcurrentTasks: 1 });
      manager.initialize({ configService: createStubConfigService(), onAgentEvent: vi.fn() });

      const lifecycleEvents: Array<{ type: string; data: unknown }> = [];
      manager.on('event', (evt: { type: string; data?: unknown }) => {
        lifecycleEvents.push({ type: evt.type, data: evt.data });
      });

      const sendMessage = vi.fn(async () => undefined);
      const fakeOrchestrator = {
        setWorkspaceScopeAuthority: vi.fn(),
        setMessages: vi.fn(),
        setWorkingDirectory: vi.fn(),
        sendMessage,
        getMessages: (): Message[] => [
          { id: 'bg-msg-1', role: 'assistant', content: 'Background work finished', timestamp: Date.now() },
        ],
      };

      const internal = manager as unknown as {
        createOrchestrator: (...args: unknown[]) => unknown;
        backgroundRuns: Map<string, BackgroundTaskRun>;
      };
      internal.createOrchestrator = vi.fn(() => fakeOrchestrator);

      await manager.startBackgroundTask('bg-task-1', 'sess-bg-1', 'Collect summary');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(lifecycleEvents.map((e) => e.type)).toContain('task_started');
      expect(lifecycleEvents.map((e) => e.type)).toContain('task_completed');
      expect(internal.backgroundRuns.has('bg-task-1')).toBe(false);

      // Direct guard check on extracted startTaskManagerBackgroundRun: uninitialized & launch-cancelled
      await expect(
        startTaskManagerBackgroundRun(
          {
            initialized: false,
            backgroundRuns: new Map(),
            outcomeEventFilter: { clear: vi.fn() } as never,
            backgroundPermissionOwners: new Map(),
            createOrchestrator: vi.fn() as never,
            emitEvent: vi.fn(),
            trackEventHandling: async (_s, p) => p,
            handleAgentEvent: async () => undefined,
          },
          'bg-uninit',
          'sess-bg-1',
          'noop',
        ),
      ).rejects.toThrow('TaskManager not initialized');
    });
  });

  describe('AgentOrchestrator + normalModeRunner + standardLoopHelpers', () => {
    const modelConfig: ModelConfig = {
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      apiKey: 'test-key',
    };

    it('delegates AgentOrchestrator.runNormalMode through normalModeRunner and preserves instance hooks', async () => {
      const delivered: AgentEvent[] = [];
      const orchestrator = new AgentOrchestrator({
        configService: createStubConfigService(),
        hasApprovalUi: () => false,
        onEvent: (event) => delivered.push(event),
      });

      const internal = orchestrator as unknown as {
        runNormalMode: (
          content: string,
          deliver: (event: AgentEvent) => void,
          cfg: ModelConfig,
          sessionId?: string,
          options?: { disableAutoAgent?: boolean },
        ) => Promise<void>;
        applyTurnSystemContext: (content: string) => string;
        runStandardAgentLoop: (
          content: string,
          onEvent: (event: AgentEvent) => void,
          cfg: ModelConfig,
          sessionId?: string,
          executionContent?: string,
        ) => Promise<void>;
      };

      const applySpy = vi.fn((content: string) => `[ctx] ${content}`);
      const loopSpy = vi.fn<
        (
          content: string,
          onEvent: (event: AgentEvent) => void,
          cfg: ModelConfig,
          sessionId?: string,
          executionContent?: string,
        ) => Promise<void>
      >(async () => undefined);
      internal.applyTurnSystemContext = applySpy;
      internal.runStandardAgentLoop = loopSpy;

      await internal.runNormalMode('Draft outline', (e) => delivered.push(e), modelConfig, 'sess-normal-1', {
        disableAutoAgent: true,
      });

      expect(applySpy).toHaveBeenCalledWith('Draft outline', { disableAutoAgent: true }, 'sess-normal-1');
      expect(loopSpy).toHaveBeenCalledTimes(1);
      expect(loopSpy.mock.calls[0]?.[4]).toBe('[ctx] Draft outline');
      expect(mocks.sessionStateUpdateStatus).toHaveBeenNthCalledWith(1, 'sess-normal-1', 'running');
      expect(mocks.sessionStateUpdateStatus).toHaveBeenLastCalledWith('sess-normal-1', 'idle');
      expect(mocks.releaseToolSearchSession).toHaveBeenCalledWith('sess-normal-1');
      expect(mocks.telemetryStartSession).toHaveBeenCalledWith(
        'sess-normal-1',
        expect.objectContaining({ modelProvider: modelConfig.provider, modelName: modelConfig.model }),
      );
      expect(mocks.telemetryEndSession).toHaveBeenCalledWith('sess-normal-1');
    });

    it('emits structured model error details and still cleans up when runNormalMode throws', async () => {
      const events: AgentEvent[] = [];
      const failingLoop = vi.fn(async () => {
        throw new Error('simulated model failure');
      });

      await expect(
        runNormalMode(
          {
            getWorkingDirectory: () => '/tmp',
            getSessionId: () => 'sess-err-1',
            taskListManager: {} as never,
            permissions: { requestPermission: vi.fn() } as never,
            applyTurnSystemContext: (c) => c,
            shouldForceDelegateAutoAgent: () => false,
            generateId: () => 'msg-gen-1',
            addMessage: vi.fn(),
            applyHistoryVisibility: (m) => m,
            syncAutoAgentDAGStatus: vi.fn(),
            getMessagesForRun: () => [],
            runStandardAgentLoop: failingLoop,
          },
          'Trigger failure',
          (event) => events.push(event),
          modelConfig,
          'sess-err-1',
        ),
      ).rejects.toThrow('simulated model failure');

      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.data).toMatchObject({
        message: 'simulated model failure',
        details: { provider: modelConfig.provider, model: modelConfig.model },
      });
      expect(mocks.sessionStateUpdateStatus).toHaveBeenLastCalledWith('sess-err-1', 'idle');
      expect(mocks.telemetryEndSession).toHaveBeenCalledWith('sess-err-1');
    });

    it('executes selectAutomaticEffort, announceRoutingResolution, and readSessionMemoryPreferences', async () => {
      // Explicit user effortLevel overrides automatic selection
      expect(selectAutomaticEffort('hello', 'medium')).toBeUndefined();
      // Undefined effortLevel delegates to taskComplexityAnalyzer
      const autoEffort = selectAutomaticEffort('hi', undefined);
      expect(['low', 'medium', 'high']).toContain(autoEffort);

      // Routing resolution announcement with a matched agent and with null
      const events: AgentEvent[] = [];
      const matchedResolution: RoutingResolution = {
        agent: {
          id: 'researcher',
          name: 'Research Specialist',
          description: 'Researches topics',
          capabilities: ['web'],
          keywords: ['research'],
          modelOverride: 'claude-sonnet-4-20250514',
          systemPrompt: 'Be thorough',
        },
        score: 0.92,
        reason: 'keyword match',
      } as unknown as RoutingResolution;

      announceRoutingResolution({
        routingResolution: matchedResolution,
        requestedAgentId: 'researcher',
        neoTagFixedModel: false,
        effectiveModelConfig: modelConfig,
        onEvent: (event) => events.push(event),
      });
      announceRoutingResolution({
        routingResolution: null,
        requestedAgentId: undefined,
        neoTagFixedModel: false,
        effectiveModelConfig: modelConfig,
        onEvent: (event) => events.push(event),
      });

      expect(events.filter((e) => e.type === 'routing_resolved')).toHaveLength(2);
      expect(mocks.broadcastAgentNotice).toHaveBeenCalledWith({
        reasonCode: 'agent_routed',
        params: { agentName: 'Research Specialist' },
      });

      // Session memory preference reading: no session, valid session (cloned list), and error fallback
      expect(await readSessionMemoryPreferences(undefined)).toEqual({
        sessionMemoryMode: 'auto',
        projectMemoryPolicy: 'default',
        suppressedMemoryEntryIds: undefined,
      });

      const originalSuppressed = ['mem-1', 'mem-2'];
      mocks.getSession.mockResolvedValueOnce({
        id: 'sess-mem-1',
        memoryMode: 'off',
        suppressedMemoryEntryIds: originalSuppressed,
      });
      const loadedPrefs = await readSessionMemoryPreferences('sess-mem-1');
      expect(loadedPrefs.sessionMemoryMode).toBe('off');
      expect(loadedPrefs.suppressedMemoryEntryIds).toEqual(['mem-1', 'mem-2']);
      expect(loadedPrefs.suppressedMemoryEntryIds).not.toBe(originalSuppressed);

      mocks.getSession.mockRejectedValueOnce(new Error('db offline'));
      expect(await readSessionMemoryPreferences('sess-mem-err')).toEqual({
        sessionMemoryMode: 'auto',
        projectMemoryPolicy: 'default',
        suppressedMemoryEntryIds: undefined,
      });
    });
  });

  describe('CronService + cronActionExecutor + cronJobLoader', () => {
    it('delegates CronService.executeAction to cronActionExecutor across action variants', async () => {
      const cron = new CronService();
      const definition = makeCronDefinition();
      const internal = cron as unknown as {
        executeAction: (
          def: CronJobDefinition,
          action: CronJobDefinition['action'],
          timeout?: number,
          executionId?: string,
        ) => Promise<unknown>;
      };

      await expect(
        internal.executeAction(definition, { type: 'tool', toolName: 'ls', parameters: {} }),
      ).rejects.toThrow('unsupported_action');

      await expect(
        internal.executeAction(definition, { type: 'ipc', channel: 'test', payload: {} }),
      ).rejects.toThrow('unsupported_action');

      await expect(
        internal.executeAction(definition, { type: 'demonstration', routineId: 'routine-1' } as never),
      ).rejects.toThrow('DEMO_REQUIRED');

      const agentResult = await internal.executeAction(
        definition,
        { type: 'agent', agentType: 'coder', prompt: 'Check status' },
        15_000,
        'exec-agent-1',
      );
      expect(agentResult).toEqual({ ok: true });
      expect(mocks.executeCronAgentAction).toHaveBeenCalledTimes(1);

      // Direct demonstration branch in cronActionExecutor forwards recordExecutionSessionId
      const recordedSessions: Array<{ jobId: string; executionId: string; sessionId: string }> = [];
      const demoResult = await executeCronAction(
        {
          loadJob: () => definition,
          updateJob: async () => definition,
          deliverCronResult: async () => undefined,
          recordExecutionSessionId: async (jobId, executionId, sessionId) => {
            recordedSessions.push({ jobId, executionId, sessionId });
          },
          executeDemo: async (_def, _action, _execId, record) => {
            await record('demo-sess-42');
            return { demo: 'ran' };
          },
        },
        definition,
        { type: 'demonstration', routineId: 'routine-1' } as never,
        undefined,
        'exec-demo-1',
      );
      expect(demoResult).toEqual({ demo: 'ran' });
      expect(recordedSessions).toEqual([
        { jobId: definition.id, executionId: 'exec-demo-1', sessionId: 'demo-sess-42' },
      ]);
    });

    it('delegates CronService.loadJobsFromDatabase and reconcileJobsFromDatabase to cronJobLoader', async () => {
      const cron = new CronService();
      const row1 = makeCronRow({ id: 'job-load-1', name: 'Job One', cloud_job_id: 'cloud-1', enabled: 0 });
      mocks.dbCronRows = [row1, { id: null, schedule: 'not-json' }];

      const internal = cron as unknown as {
        isInitialized: boolean;
        jobsLoaded: boolean;
        jobs: Map<string, ActiveJob>;
        executions: Map<string, CronJobExecution[]>;
        loadJobsFromDatabase: () => Promise<void>;
        reconcileJobsFromDatabase: () => Promise<void>;
      };

      await internal.loadJobsFromDatabase();
      expect(internal.jobsLoaded).toBe(true);
      expect(cron.getJob('job-load-1')?.name).toBe('Job One');
      expect(internal.jobs.get('job-load-1')?.cloudJobId).toBe('cloud-1');

      // Reconcile: update job-load-1 with newer updated_at, add job-load-2, and verify changes
      internal.isInitialized = true;
      internal.executions.set('job-removed', []);
      internal.jobs.set('job-removed', {
        definition: makeCronDefinition({ id: 'job-removed', enabled: false }),
      });

      const updatedRow1 = makeCronRow({
        id: 'job-load-1',
        name: 'Job One Updated',
        cloud_job_id: 'cloud-1',
        enabled: 0,
        updated_at: Date.now() + 5_000,
      });
      const row2 = makeCronRow({ id: 'job-load-2', name: 'Job Two', cloud_job_id: 'cloud-2', enabled: 0 });
      mocks.dbCronRows = [updatedRow1, row2];

      await internal.reconcileJobsFromDatabase();
      expect(cron.getJob('job-load-1')?.name).toBe('Job One Updated');
      expect(cron.getJob('job-load-2')?.name).toBe('Job Two');
      expect(cron.getJob('job-removed')).toBeNull();
      expect(internal.executions.has('job-removed')).toBe(false);

      // Direct cronJobLoader guards: expired one-time job disables + persists + records missed
      const expiredAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      mocks.dbCronRows = [
        makeCronRow({
          id: 'job-expired-once',
          name: 'Expired Once',
          schedule_type: 'at',
          schedule: JSON.stringify({ type: 'at', datetime: expiredAt }),
          enabled: 1,
        }),
      ];
      const jobsMap = new Map<string, ActiveJob>();
      const persistJob = vi.fn(async () => undefined);
      const recordMissedJob = vi.fn(async () => undefined);
      const setJobsLoaded = vi.fn();

      await loadCronJobsFromDatabase({
        jobs: jobsMap,
        setJobsLoaded,
        persistJob,
        registerJob: vi.fn(),
        runScheduledJob: vi.fn(async () => undefined),
        recordMissedJob,
      });

      expect(jobsMap.get('job-expired-once')?.definition.enabled).toBe(false);
      expect(persistJob).toHaveBeenCalledTimes(1);
      expect(recordMissedJob).toHaveBeenCalledTimes(1);
      expect(setJobsLoaded).toHaveBeenLastCalledWith(true);

      // Reconcile no-ops when uninitialized
      const notifyJobsChanged = vi.fn();
      await reconcileCronJobsFromDatabase({
        isInitialized: () => false,
        isReconcileInFlight: () => false,
        setReconcileInFlight: vi.fn(),
        setJobsLoaded: vi.fn(),
        jobs: jobsMap,
        executions: new Map(),
        registerJob: vi.fn(),
        forgetGroupListenCheck: vi.fn(),
        notifyJobsChanged,
      });
      expect(notifyJobsChanged).not.toHaveBeenCalled();
    });
  });
});
