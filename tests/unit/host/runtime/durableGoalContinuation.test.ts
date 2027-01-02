import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import { buildGoalContract, GoalModeController } from '../../../../src/host/agent/goalModeController';
import { continueParkedDurableRun } from '../../../../src/host/app/durableRunContinuation';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import type { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { clearQuotaWaitTimer } from '../../../../src/host/runtime/quotaWaitTimer';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../src/host/runtime/envResumeWaiter';
import { TaskManager } from '../../../../src/host/task/TaskManager';
import { getDatabase } from '../../../../src/host/services/core/databaseService';
import { getConfigService } from '../../../../src/host/services/core/configService';
import * as loops from '../../../../src/host/agent/agentLoop';
import * as conversationJudge from '../../../../src/host/lightMemory/conversationJudge';
import * as recentConversations from '../../../../src/host/lightMemory/recentConversations';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import { QuotaWaitSuspendError } from '../../../../src/host/model/providers/quotaWaitSuspend';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../../src/host/app/applicationRunRegistry';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import { TurnTraceRecorder } from '../../../../src/host/agent/runtime/turnTrace';
import { OFFLINE_RESUME_POLL_INTERVAL_MS } from '../../../../src/shared/constants/envResume';

vi.unmock('better-sqlite3');
// Empty temp workspaces need no language servers; prevent background LSP installs
// and spawns from racing dataDir teardown (e.g. ENOTEMPTY under coverage).
vi.mock(import('../../../../src/host/agent/orchestrator/workspaceServices'), async (original) => ({
  ...await original(),
  initializeLSP: async () => {},
}));
vi.hoisted(() => {
  vi.stubEnv('CODE_AGENT_WEB_MODE', '1');
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
});

const dataDir = mkdtempSync(path.join(tmpdir(), 'goal-data-'));
beforeAll(async () => {
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  await getDatabase().initialize();
});
afterAll(() => {
  getDatabase().close();
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

let sessionId = 'goal-session';
const runId = 'goal-run';
const source: Message = { role: 'user', content: 'Inspect the report', id: 'goal-source', timestamp: 1 };
const contract = buildGoalContract({
  goal: source.content, reviewCondition: 'Cite the signed audit number.', maxTurns: 6, tokenBudget: 100, wallClockBudgetMs: 60000,
});
const controller = new GoalModeController(contract);
controller.recordTurn(3);
const snapshot = controller.snapshot(90, 60, 30, 1200);
const offline = () => ({
  class: 'offline' as const, target: 'network' as const, provider: 'moonshot', endpoint: 'https://example.invalid', deadlineAt: Date.now() + 60000,
});
let db: Database.Database;
let registry: RunRegistry;
let workspace: string;

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'goal-resume-')));
  db = new Database(':memory:');
  const stores = new DurableRunRepository(db);
  stores.migrate();
  registry = getApplicationRunRegistry();
  registry.configureDurableKernel(new DurableRunKernel({
    stores, ownerId: 'native-host', processInstanceId: 'goal-test', leaseDurationMs: 120000,
  }));
});

afterEach(() => {
  clearQuotaWaitTimer(runId);
  clearEnvResumeWaiter(runId);
  registerEnvResumeContinuer(null);
  resetApplicationRunRegistryForTests();
  db.close();
  rmSync(workspace, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function park(reason: 'quota_wait' | 'user_stop' | 'env_blocked', goalState?: typeof snapshot) {
  const handle = await registry.startDurable({ sessionId, runId, workspace, cwd: workspace }, Date.now());
  await registry.checkpointNativeModelOperation({
    runId, sourceMessageId: source.id, provider: 'provider', model: 'model', logicalOperationId: 'model-turn',
    phase: 'after_model_dispatch', status: 'dispatched', isGoalRun: Boolean(goalState), goalState,
  });
  await registry.parkDurable(runId, reason === 'env_blocked' ? { reason, envBlocked: offline() } : { reason }, handle);
  registry.unregister(runId, handle);
}

function route(messages = [source]) {
  const resume = vi.fn<TaskManager['resumeExistingDurableRun']>().mockResolvedValue(undefined);
  const input = {
    sessionId, runRegistry: registry, getMessages: async () => messages,
    taskManager: { getSessionState: () => ({ status: 'idle' as const }), resumeExistingDurableRun: resume },
  };
  return { resume, input };
}

describe('non-environment parked continuation', () => {
  it('quota wait retains the entire pending native model snapshot', async () => {
    await park('quota_wait', snapshot);
    const { resume, input } = route();
    await continueParkedDurableRun(input);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume.mock.calls[0][3]?.goalRecoverySnapshot).toEqual(snapshot);
  });

  it('plain stop retains its list prefix without a goal option', async () => {
    await park('user_stop');
    const { resume, input } = route([source, { role: 'assistant', id: 'partial', timestamp: 2, content: '1. first [cancelled]' }]);
    await continueParkedDurableRun(input);
    expect(resume.mock.calls[0][3]).toStrictEqual({ mode: 'normal', disableAutoAgent: true, stoppedListPrefix: '1. first' });
  });

  it('continues a source-only checkpoint without a goal option', async () => {
    await park('user_stop');
    vi.spyOn(registry, 'getDurableCheckpointState').mockReturnValue({ sourceMessageId: source.id });
    const { resume, input } = route();
    await continueParkedDurableRun(input);
    expect(resume.mock.calls[0][3]).toStrictEqual({ mode: 'normal', disableAutoAgent: true });
  });

  it.each([
    ['malformed', { tokensUsed: -1 }],
    ['terminal', { status: 'met' }],
    ['missing', undefined],
    ['invalid descriptor', {}],
  ] as const)('refuses %s goal before resetting retry allowance', async (kind, change) => {
    await park('quota_wait', snapshot);
    const saved = registry.getDurableCheckpointState(runId);
    vi.spyOn(registry, 'getDurableCheckpointState').mockReturnValue({
      ...(saved && typeof saved === 'object' ? saved : {}),
      ...(kind === 'invalid descriptor' ? { workspace: null } : {}),
      goalState: change && { ...snapshot, ...change },
    });
    const reset = vi.spyOn(registry, 'resetDurableResumeBudget');
    const { resume, input } = route();
    await expect(continueParkedDurableRun(input)).rejects.toThrow(/goal_run_state/);
    expect(reset).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(registry.getDurableEnvelope(runId)?.status).toBe('waiting');
  });
});

describe('live goal recovery', () => {
  const RealLoop = loops.AgentLoop;
  const capturedLoops: loops.AgentLoop[] = [];
  let tasks: TaskManager;
  const events: AgentEvent[] = [];

  async function drainCapturedLoops(): Promise<void> {
    const loopsToDrain = capturedLoops.splice(0);
    await Promise.all(loopsToDrain.map(async (loop) => {
      let seen: Promise<void> | undefined;
      let current = loop.whenPostTerminalWorkSettled();
      while (current !== seen) {
        seen = current;
        await current;
        current = loop.whenPostTerminalWorkSettled();
      }
    }));
  }

  async function teardownLiveCase(): Promise<void> {
    try {
      await tasks.shutdown();
    } finally {
      await drainCapturedLoops();
    }
  }

  beforeEach(async () => {
    capturedLoops.length = 0;
    sessionId = crypto.randomUUID();
    getDatabase().createSessionWithId(sessionId, {
      title: 'Report', workingDirectory: workspace, modelConfig: { provider: 'xiaomi', model: 'test-model' },
    });
    tasks = new TaskManager();
    events.length = 0;
    tasks.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: (_, event) => events.push(event) });
  });
  afterEach(async () => {
    await teardownLiveCase();
  });

  it.each([
    { reason: 'env_blocked', scenario: 'budget' },
    { reason: 'quota_wait', scenario: 'budget' },
    { reason: 'env_blocked', scenario: 'plain' },
    { reason: 'env_blocked', scenario: 'repark' },
  ] as const)('$reason resumes once with preserved workspace and accounting ($scenario)', async ({ reason, scenario }) => {
    const seed = scenario === 'plain' ? undefined : snapshot;
    let readGoal: loops.AgentLoop['getGoalRecoverySnapshot'];
    const constructed = vi.spyOn(loops, 'AgentLoop').mockImplementation(class extends RealLoop {
      constructor(config: loops.AgentLoopConfig) {
        super(config);
        capturedLoops.push(this);
        readGoal = this.getGoalRecoverySnapshot.bind(this);
      }
    });
    const begin = vi.spyOn(RunStatsState.prototype, 'beginRun');
    const turns = vi.spyOn(TurnTraceRecorder.prototype, 'setTurn');
    const resume = vi.spyOn(tasks, 'resumeExistingDurableRun');
    const starts = vi.fn();
    const readings: Array<{ goal: ReturnType<loops.AgentLoop['getGoalRecoverySnapshot']> }> = [];
    let duplicate: Awaited<ReturnType<typeof continueParkedDurableRun>> | undefined;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async () => {
      const stats = begin.mock.contexts[0];
      if (!(stats instanceof RunStatsState)) throw new Error('Missing initialized run statistics');
      const goal = readGoal();
      const reading = {
        iteration: turns.mock.calls.at(-1)?.[0], total: stats.totalTokensUsed,
        input: stats.totalInputTokens, output: stats.totalOutputTokens, goal,
      };
      readings.push(reading);
      process.stdout.write(reason + ' READ ' + JSON.stringify(reading) + '\n');
      if (readings.length === 1) duplicate = await continueParkedDurableRun(input);
      if (scenario === 'repark' && readings.length === 2) throw new QuotaWaitSuspendError(Date.now() + 90000, 90000);
      return {
        type: 'text', content: 'No evidence found.', finishReason: 'stop',
        usage: { inputTokens: scenario === 'repark' ? 3 : 6, outputTokens: scenario === 'repark' ? 2 : 4 },
      };
    });
    const input = { sessionId, runRegistry: registry, getMessages: async () => [source], taskManager: tasks, onResumeStarted: starts };
    let run: ReturnType<typeof continueParkedDurableRun> | undefined;
    const start = () => run = continueParkedDurableRun(input);
    if (reason === 'env_blocked') {
      vi.useFakeTimers();
      const probe = vi.fn(async (): Promise<'red' | 'green'> => 'green').mockResolvedValueOnce('red');
      registerEnvResumeContinuer(start, () => probe);
      await park(reason, seed);
      await vi.advanceTimersByTimeAsync(OFFLINE_RESUME_POLL_INTERVAL_MS);
      expect(resume).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(OFFLINE_RESUME_POLL_INTERVAL_MS);
      expect(probe).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    } else {
      await park(reason, seed);
      start();
    }
    await run;
    expect(resume).toHaveBeenCalledTimes(1);
    expect(constructed).toHaveBeenCalledTimes(1);
    expect(duplicate).toEqual({ runId, alreadyContinuing: true });
    const config = constructed.mock.calls[0][0];
    expect(config).toMatchObject({ runId, workingDirectory: workspace });
    if (reason === 'env_blocked') {
      expect(resume.mock.calls[0][3]).toMatchObject({ recoveredWorkingDirectory: workspace, onRecoveredRunStart: expect.any(Function) });
      expect(starts).toHaveBeenCalledTimes(1);
    }
    if (!seed) {
      expect(Object.hasOwn(resume.mock.calls[0][3] ?? {}, 'goalRecoverySnapshot')).toBe(false);
      expect(config.goalRecoverySnapshot).toBeUndefined();
      return;
    }
    expect(config.goalRecoverySnapshot).toEqual(seed);
    expect(readings[0].goal?.wallClockElapsedMs).toBeGreaterThanOrEqual(1200);
    expect(readings[0].goal?.contract).toEqual(contract);
    expect(readings[0]).toMatchObject({
      iteration: 4, total: 90, input: 60, output: 30,
      goal: { turnsCompleted: 3, status: 'pending' },
    });
    if (scenario === 'repark') {
      expect(registry.getDurableEnvelope(runId)).toMatchObject({ status: 'waiting', interruptCause: 'quota_wait' });
      const checkpoint = registry.getDurableCheckpointState(runId);
      expect(checkpoint).toHaveProperty('goalState.contract', contract);
      expect(checkpoint).toMatchObject({
        goalState: { status: 'pending', turnsCompleted: 4, tokensUsed: 95, inputTokensUsed: 63, outputTokensUsed: 32 },
      });
      return;
    }
    expect(readings[1]).toMatchObject({ iteration: 5, total: 100, input: 66, output: 34, goal: { status: 'aborted' } });
    expect(events.filter(event => event.type === 'goal_complete').map(event => event.data))
      .toMatchObject([{ status: 'aborted', turns: 5, tokensUsed: 100 }]);
  }, 30000);

  it('waits for an in-flight conversation summary write before finishing teardown', async () => {
    const summaryPath = path.join(dataDir, 'memory', 'recent-conversations.md');
    const realAppendSummary = recentConversations.appendConversationSummary;
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const timeline: string[] = [];
    let resourcesAtWriteFinish: {
      dbOpen: boolean;
      dataDirExists: boolean;
      workspaceExists: boolean;
      dataDirEnv: string | undefined;
    } | undefined;

    vi.spyOn(loops, 'AgentLoop').mockImplementation(class extends RealLoop {
      constructor(config: loops.AgentLoopConfig) {
        super(config);
        capturedLoops.push(this);
      }
    });
    vi.spyOn(conversationJudge, 'judgeConversation').mockResolvedValue({
      worth: true,
      isMeeting: false,
      title: 'Goal recovery summary',
      worthKnowledge: ['Audit budget preserved across continuation'],
      durableFacts: [],
      source: 'llm',
    });
    let heldCalls = 0;
    const appendSpy = vi.spyOn(recentConversations, 'appendConversationSummary').mockImplementation(async (summary, options) => {
      if (summary.title !== 'Goal recovery summary') {
        await realAppendSummary(summary, options);
        return;
      }
      heldCalls += 1;
      timeline.push('write-start');
      markWriteStarted();
      await writeGate;
      await realAppendSummary(summary, options);
      resourcesAtWriteFinish = {
        dbOpen: Boolean(getDatabase().getDb()?.open) && db.open,
        dataDirExists: existsSync(dataDir),
        workspaceExists: existsSync(workspace),
        dataDirEnv: process.env.CODE_AGENT_DATA_DIR,
      };
      timeline.push('write-end');
    });
    vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({
      type: 'text', content: 'No evidence found.', finishReason: 'stop',
      usage: { inputTokens: 6, outputTokens: 4 },
    });

    await park('quota_wait', snapshot);
    let teardown: Promise<void> | undefined;
    try {
      await continueParkedDurableRun({
        sessionId, runRegistry: registry, getMessages: async () => [source], taskManager: tasks,
      });
      await writeStarted;
      expect(capturedLoops).toHaveLength(1);
      expect(heldCalls).toBe(1);

      let teardownSettled = false;
      teardown = teardownLiveCase().then(() => {
        teardownSettled = true;
        timeline.push('teardown-end');
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(teardownSettled).toBe(false);
      expect(existsSync(dataDir)).toBe(true);
      expect(existsSync(workspace)).toBe(true);
      expect(Boolean(getDatabase().getDb()?.open) && db.open).toBe(true);
      expect(process.env.CODE_AGENT_DATA_DIR).toBe(dataDir);

      releaseWrite();
      await teardown;
      expect(teardownSettled).toBe(true);
      expect(timeline).toEqual(['write-start', 'write-end', 'teardown-end']);
      expect(resourcesAtWriteFinish).toEqual({
        dbOpen: true,
        dataDirExists: true,
        workspaceExists: true,
        dataDirEnv: dataDir,
      });
      expect(capturedLoops).toHaveLength(0);
      expect(readFileSync(summaryPath, 'utf-8')).toContain('Goal recovery summary');
    } finally {
      releaseWrite();
      await teardown?.catch(() => undefined);
      await Promise.allSettled(appendSpy.mock.results.map((result) => result.value));
    }
  }, 30000);
});

it.each(['env_blocked', 'quota_wait'] as const)(
  'parked goal handoff via %s forwards the checkpoint and its matching source exactly once',
  async (reason) => {
    const earlier: Message = { ...source, id: 'earlier', content: 'Previous request' };
    const request: Message = { ...source, metadata: { desktopVerification: 'unverified' } };
    const messages = [earlier, request];
    await park(reason, snapshot);
    const checkpoint = registry.getDurableCheckpointState(runId);
    expect(checkpoint).toMatchObject({ sourceMessageId: request.id, goalState: snapshot });

    const { input, resume } = route(messages);
    await continueParkedDurableRun(input);

    expect(resume).toHaveBeenCalledTimes(1);
    const [session, resumedRun, history, options, metadata, sourceId] = resume.mock.calls[0];
    expect([session, resumedRun, history, metadata, sourceId])
      .toEqual([sessionId, runId, messages, request.metadata, request.id]);
    expect(options?.goalRecoverySnapshot).toEqual(snapshot);
  },
);
