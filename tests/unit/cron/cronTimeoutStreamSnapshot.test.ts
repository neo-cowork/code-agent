// 定时超时是终态失败，不是一次可续跑的手动 Stop。这里走真 executeCronAgentAction
// → ConversationRuntime.cancel → run-scoped stream snapshot → SessionLifecycleAppService.loadSession，
// 用真 SQLite 执行台账区分超时残留与真实 Stop。
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import type { Message, Session } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const testState = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const userDataPath = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'cron-timeout-snapshot-'));
  const previousCliMode = process.env.CODE_AGENT_CLI_MODE;
  const previousWebMode = process.env.CODE_AGENT_WEB_MODE;
  const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  delete process.env.CODE_AGENT_CLI_MODE;
  process.env.CODE_AGENT_WEB_MODE = '1';
  process.env.CODE_AGENT_DATA_DIR = userDataPath;
  return {
    userDataPath,
    previousCliMode,
    previousWebMode,
    previousDataDir,
    session: null as (Pick<Session, 'id' | 'workingDirectory'> & { modelConfig?: Session['modelConfig'] }) | null,
  };
});

vi.mock('electron', () => ({
  hasInteractiveUi: () => false,
  setBrowserWindowInteractionProbe: () => {},
  broadcastToRenderer: () => {},
  app: {
    getPath: () => testState.userDataPath,
    getAppPath: () => process.cwd(),
    getName: () => 'code-agent-test',
    getVersion: () => '0.0.0-test',
    isPackaged: false,
    on: () => {},
    once: () => {},
    quit: () => {},
  },
  AppWindow: class MockBrowserWindow {
    static getAllWindows() { return []; }
    static getFocusedWindow() { return null; }
    webContents = { send: () => {} };
    on() { return this; }
    once() { return this; }
  },
  ipcHost: { on: () => {}, once: () => {}, handle: () => {}, removeHandler: () => {} },
  clipboard: {
    readText: () => '',
    readImage: () => ({ isEmpty: () => true, toDataURL: () => '' }),
    writeText: () => {},
  },
  globalShortcut: { register: () => true, unregister: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
  shell: { openExternal: () => Promise.resolve() },
}));

vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => {
    if (!testState.session) throw new Error('createCronAgentSession called before the session row was inserted');
    return testState.session;
  },
}));

import { ModelRouter } from '../../../src/host/model/modelRouter';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { getLangfuseService } from '../../../src/host/services';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { loadCronExecutionsForSessions, saveCronExecution, saveCronJob } from '../../../src/host/cron/cronPersistence';
import { classifyCronFailure, cronFailureSourceText } from '../../../src/shared/utils/cronFailureClassification';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { getDatabase, initDatabase } from '../../../src/host/services/core/databaseService';
import { getAuthService } from '../../../src/host/services/auth/authService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { loadStreamSnapshot, markStreamSnapshotInterruptionReason, saveStreamSnapshot } from '../../../src/host/session/streamSnapshot';
import { deriveStreamInterruptionDecision } from '../../../src/renderer/utils/streamInterruptionDecision';
import { deriveCronRunStatusLine } from '../../../src/renderer/components/features/chat/cronRunSessionStatus';

// A finished sentence: only complete sentences reach the renderer, and recovery snapshots hold what was shown.
const PARTIAL_TEXT = '社区花园志愿者清单：第一步先确认接待人。';
const LATE_FLUSH_TEXT = '，第二步准备签到表';
// Distinct from the other timers on this path; still formats as 0.3s.
const CRON_TIMEOUT_MS = 333;

function holdCronLimit(): () => void {
  const realSetTimeout = globalThis.setTimeout;
  let fire: (() => void) | undefined;
  let captured = 0;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay !== CRON_TIMEOUT_MS) return realSetTimeout(callback, delay, ...args);
    if (++captured !== 1) throw new Error('Captured more than one cron limit timer');
    fire = () => callback(...args);
    // Keep a real handle for production's clearTimeout without scheduling the callback.
    return realSetTimeout(() => {}, CRON_TIMEOUT_MS).unref();
  });
  return () => {
    if (captured !== 1 || !fire) throw new Error(`Expected one cron limit timer, captured ${captured}`);
    fire();
  };
}

let runRegistry: RunRegistry;
const orchestratorsToDrain = new Set<AgentOrchestrator>();

function trackOrchestratorForDrain(sessionId: string): void {
  const orchestrator = getTaskManager().getOrchestrator(sessionId);
  if (orchestrator) orchestratorsToDrain.add(orchestrator);
}

const gate = {
  mode: 'partial' as 'partial' | 'empty' | 'manual' | 'late-only',
  calls: 0,
  started: undefined as (() => void) | undefined,
};

function ownerId(): string | null {
  return getAuthService().getCurrentUser()?.id ?? null;
}

function createLifecycleService(): SessionLifecycleAppService {
  let currentSessionId: string | null = null;
  return new SessionLifecycleAppService({
    getTaskManager,
    getConfigService: () => null,
    getCurrentSessionId: () => currentSessionId,
    setCurrentSessionId: (id) => { currentSessionId = id; },
    getWorkingDirectory: () => undefined,
  });
}

function insertSession(sessionId: string, workingDirectory: string, cron?: { jobId: string; executionId: string }): void {
  getDatabase().createSessionWithId(sessionId, {
    title: cron ? '定时周报' : '普通聊天',
    userId: ownerId(),
    modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
    workingDirectory,
    type: cron ? 'schedule' : 'chat',
    origin: cron ? { kind: 'cron', id: cron.jobId, name: '定时周报' } : { kind: 'manual' },
    sourceRunId: cron?.executionId,
    readOnly: Boolean(cron),
    createdAt: 1,
    updatedAt: 1,
  });
  testState.session = { id: sessionId, workingDirectory };
}

function definitionFor(jobId: string): { definition: CronJobDefinition; action: AgentAction } {
  const action: AgentAction = {
    type: 'agent',
    agentType: 'default',
    prompt: '写一份很短的周报',
  };
  const definition: CronJobDefinition = {
    id: jobId,
    runsOn: 'local',
    name: '定时周报',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 12, unit: 'hours' },
    action,
    enabled: true,
    timeout: CRON_TIMEOUT_MS,
    createdAt: 1,
    updatedAt: 1,
  };
  return { definition, action };
}

function hostFor(definition: CronJobDefinition, seen: { executionId?: string; sessionId?: string }) {
  return {
    loadJob: (id: string) => id === definition.id ? definition : undefined,
    updateJob: vi.fn(async () => undefined),
    deliverCronResult: vi.fn(async () => undefined),
    recordSessionId: vi.fn(async (executionId: string, sessionId: string) => {
      seen.executionId = executionId;
      seen.sessionId = sessionId;
    }),
  };
}

async function waitForInferenceStart(run: Promise<unknown>): Promise<void> {
  const started = new Promise<void>((resolve) => { gate.started = resolve; });
  await Promise.race([
    started,
    run.then(() => { throw new Error('run finished before inference started'); }, (error: unknown) => {
      throw new Error(`run failed before inference started: ${error instanceof Error ? error.message : String(error)}`);
    }),
  ]);
}

async function persistTerminalTimeout(input: {
  executionId: string;
  jobId: string;
  sessionId: string;
  startedAt: number;
  error: unknown;
}): Promise<CronJobExecution> {
  const completedAt = Date.now();
  const execution: CronJobExecution = {
    id: input.executionId,
    jobId: input.jobId,
    runsOn: 'local',
    sessionId: input.sessionId,
    status: 'failed',
    scheduledAt: input.startedAt,
    startedAt: input.startedAt,
    completedAt,
    duration: completedAt - input.startedAt,
    error: cronFailureSourceText(input.error),
    retryAttempt: 0,
  };
  await saveCronExecution(execution);
  return execution;
}

function lastUserMessage(messages: Message[]): Message | null {
  return [...messages].reverse().find((message) => message.role === 'user') ?? null;
}

describe('cron time-limit snapshots cannot masquerade as manual Stop recovery', () => {
  beforeAll(async () => {
    const database = await initDatabase();
    const ownDb = path.join(testState.userDataPath, 'code-agent.db');
    if (!fs.existsSync(ownDb)) {
      throw new Error(`sqlite did not open in the isolated dir ${ownDb} (dbPath via ready=${database.isReady})`);
    }
  }, 120_000);

  afterAll(async () => {
    getDatabase().close();
    await getSessionManager().dispose();
    if (testState.previousCliMode === undefined) delete process.env.CODE_AGENT_CLI_MODE;
    else process.env.CODE_AGENT_CLI_MODE = testState.previousCliMode;
    if (testState.previousWebMode === undefined) delete process.env.CODE_AGENT_WEB_MODE;
    else process.env.CODE_AGENT_WEB_MODE = testState.previousWebMode;
    if (testState.previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = testState.previousDataDir;
    fs.rmSync(testState.userDataPath, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    gate.mode = 'partial';
    gate.calls = 0;
    gate.started = undefined;
    testState.session = null;
    resetTaskManager();
    initTaskManager();
    runRegistry = new RunRegistry();
    getTaskManager().initialize({
      configService: {
        getSettings: () => ({
          permissions: { autoApprove: { read: true, write: true, execute: false, network: false } },
          models: { default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'neohorse-1.5-flash-preview' } } },
          ui: { language: 'zh' },
        }),
        getApiKey: () => 'fixture-key',
        getServiceApiKey: () => '',
        isDevModeAutoApproveEnabled: () => false,
      } as never,
      runRegistry,
      onAgentEvent: () => undefined,
    });
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation((async (_messages, _tools, _config, onStream, signal, options) => {
      gate.calls += 1;
      if (!options?.onSnapshot) {
        return { type: 'text' as const, content: '', finishReason: 'end_turn' as const, usage: { inputTokens: 1, outputTokens: 0 } };
      }
      const streamedText = gate.mode === 'empty' || gate.mode === 'late-only' ? '' : PARTIAL_TEXT;
      if (gate.mode === 'empty' || gate.mode === 'late-only') {
        await onStream?.({ type: 'reasoning', content: 'thinking before the first visible token' });
      } else {
        await onStream?.({ type: 'text', content: streamedText });
      }
      if (gate.mode !== 'late-only') {
        options?.onSnapshot?.({
          content: streamedText,
          reasoning: gate.mode === 'empty' ? 'thinking before the first visible token' : '',
          toolCalls: [],
          estimatedTokens: Math.ceil(streamedText.length / 4),
          timestamp: Date.now(),
          isFinal: false,
        });
      }
      gate.started?.();
      return await new Promise((_resolve, reject) => {
        const abort = () => {
          // Provider abort flushes can race cancellation. They must not recreate a timed-out
          // owner after the runtime retired it; a real user Stop must keep both content and cause.
          options?.onSnapshot?.({
            content: gate.mode === 'empty' ? '' : `${streamedText}${LATE_FLUSH_TEXT}`,
            reasoning: gate.mode === 'empty' ? 'thinking before the first visible token' : '',
            toolCalls: [],
            estimatedTokens: Math.ceil((streamedText.length + LATE_FLUSH_TEXT.length) / 4),
            timestamp: Date.now(),
            isFinal: false,
          });
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
    }) as ModelRouter['inference']);
    vi.spyOn(ConversationRuntime.prototype, 'initializeRun').mockImplementation(async function (this: ConversationRuntime, prompt) {
      const runtime = (this as unknown as { ctx: RuntimeContext }).ctx;
      runtime.turn.beginRun(prompt);
      return { langfuse: getLangfuseService(), isSimpleTask: true, genNum: 8 } as never;
    });
    vi.spyOn(StreamHandler.prototype, 'injectContextualMemory').mockResolvedValue(undefined);
    vi.spyOn(StreamHandler.prototype, 'injectPlanContext').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    for (const orchestrator of orchestratorsToDrain) {
      await orchestrator.drainWorkspaceServices();
    }
    orchestratorsToDrain.clear();
    resetTaskManager();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function runTimedOutCron(mode: 'partial' | 'empty'): Promise<{
    sessionId: string;
    executionId: string;
    jobId: string;
    startedAt: number;
    error: unknown;
    preTimeoutSnapshot: ReturnType<typeof loadStreamSnapshot>;
    workspace: string;
  }> {
    const fireCronLimit = holdCronLimit();
    gate.mode = mode;
    const workspace = fs.mkdtempSync(path.join(testState.userDataPath, `workspace-${mode}-`));
    const suffix = `${mode}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const sessionId = `cron-timeout-session-${suffix}`;
    const executionId = `cron-timeout-exec-${suffix}`;
    const jobId = `cron-timeout-job-${suffix}`;
    insertSession(sessionId, workspace, { jobId, executionId });
    const { definition, action } = definitionFor(jobId);
    await saveCronJob(definition);
    const startedAt = Date.now();
    await saveCronExecution({
      id: executionId,
      jobId,
      runsOn: 'local',
      sessionId,
      status: 'running',
      scheduledAt: startedAt,
      startedAt,
      retryAttempt: 0,
    });
    const seen: { executionId?: string; sessionId?: string } = {};
    const run = executeCronAgentAction(hostFor(definition, seen), definition, action, executionId, undefined, definition.timeout ?? undefined);
    await waitForInferenceStart(run);
    const preTimeoutSnapshot = loadStreamSnapshot({ workingDir: workspace, sessionId });
    expect(preTimeoutSnapshot).toMatchObject({ sessionId, streamStatus: 'incomplete', isFinal: false });
    expect(preTimeoutSnapshot?.runId).toBeTruthy();
    expect(preTimeoutSnapshot?.turnId).toBeTruthy();
    expect(preTimeoutSnapshot?.content).toBe(mode === 'empty' ? '' : PARTIAL_TEXT);
    console.log(`[timeout-pre-snapshot] ${JSON.stringify({ sessionId, runId: preTimeoutSnapshot?.runId, turnId: preTimeoutSnapshot?.turnId, isFinal: preTimeoutSnapshot?.isFinal, streamStatus: preTimeoutSnapshot?.streamStatus, content: preTimeoutSnapshot?.content })}`);
    expect(seen).toEqual({ executionId, sessionId });
    fireCronLimit();

    let error: unknown;
    try {
      await run;
      throw new Error('timed-out cron run unexpectedly completed');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`Cron job run exceeded its ${(CRON_TIMEOUT_MS / 1000).toFixed(1)}s time limit.`);
    trackOrchestratorForDrain(sessionId);
    return { sessionId, executionId, jobId, startedAt, error, preTimeoutSnapshot, workspace };
  }

  it('retires a partial timed-out snapshot, preserves the streamed reply, and suppresses legacy recovery only with matching timeout evidence', async () => {
    const timedOut = await runTimedOutCron('partial');
    expect(loadStreamSnapshot({ workingDir: timedOut.workspace, sessionId: timedOut.sessionId })).toBeNull();

    const persistedMessages = getDatabase().getMessages(timedOut.sessionId);
    const partialAssistant = persistedMessages.find((message) => message.role === 'assistant' && message.content.includes(PARTIAL_TEXT));
    expect(partialAssistant?.content).toBe(PARTIAL_TEXT);
    expect(partialAssistant?.content).not.toContain('[cancelled]');

    expect(timedOut.preTimeoutSnapshot?.runId).toBeTruthy();
    saveStreamSnapshot({
      content: PARTIAL_TEXT,
      reasoning: '',
      toolCalls: [],
      estimatedTokens: Math.ceil(PARTIAL_TEXT.length / 4),
      timestamp: Date.now(),
      isFinal: false,
    }, {
      workingDir: timedOut.workspace,
      sessionId: timedOut.sessionId,
      runId: timedOut.preTimeoutSnapshot!.runId!,
      turnId: timedOut.preTimeoutSnapshot!.turnId,
    });
    markStreamSnapshotInterruptionReason(
      { workingDir: timedOut.workspace, sessionId: timedOut.sessionId, runId: timedOut.preTimeoutSnapshot!.runId! },
      'user',
    );
    const terminal = await persistTerminalTimeout(timedOut);
    expect(deriveCronRunStatusLine({ execution: terminal, pendingApproval: null })).toEqual({ kind: 'failed-timeout', seconds: '0.3' });
    const persisted = loadCronExecutionsForSessions([timedOut.sessionId])[timedOut.sessionId];
    expect(persisted).toMatchObject({ id: timedOut.executionId, sessionId: timedOut.sessionId, status: 'failed', error: terminal.error });
    console.log(`[timeout-terminal-row] ${JSON.stringify({ id: persisted?.id, sessionId: persisted?.sessionId, status: persisted?.status, error: persisted?.error, snapshotRunId: timedOut.preTimeoutSnapshot?.runId, snapshotTurnId: timedOut.preTimeoutSnapshot?.turnId })}`);

    const restored = await createLifecycleService().loadSession(timedOut.sessionId);
    expect(restored.streamSnapshot).toBeUndefined();
    console.log(`[timeout-rehydration] ${JSON.stringify({ sessionId: restored.id, streamSnapshot: restored.streamSnapshot ?? null, assistant: restored.messages.filter((message) => message.role === 'assistant').map((message) => message.content) })}`);
    expect(loadCronExecutionsForSessions([timedOut.sessionId])[timedOut.sessionId]).toMatchObject({ id: timedOut.executionId, status: 'failed', error: terminal.error });
    expect(deriveStreamInterruptionDecision(
      restored.streamSnapshot ?? null,
      lastUserMessage(restored.messages),
      false,
      restored.messages,
      {},
    )).toBeNull();

    // 普通模型/网络超时也会被失败展示层归类成 timeout，但它不是任务配置时限终止。
    // 这种失败留下的快照仍是有效恢复证据；恢复 terminal row，继续验证同会话后来的真实 Stop。
    const networkTimeout = {
      ...terminal,
      error: 'network timeout while contacting the model provider',
    };
    expect(classifyCronFailure(networkTimeout.error).kind).toBe('timeout');
    await saveCronExecution(networkTimeout);
    const restoredAfterNetworkTimeout = await createLifecycleService().loadSession(timedOut.sessionId);
    expect(restoredAfterNetworkTimeout.streamSnapshot?.interruptionReason).toBe('user');
    await saveCronExecution(terminal);

    gate.mode = 'manual';
    const tm = getTaskManager();
    const followUpRun = tm.startTask(timedOut.sessionId, 'Draft a volunteer welcome checklist');
    await waitForInferenceStart(followUpRun);
    const app = new AgentAppServiceImpl(getTaskManager, () => null, () => timedOut.sessionId, vi.fn());
    await app.cancel(timedOut.sessionId, 'user');
    await followUpRun;
    await tm.whenAgentEventsSettled(timedOut.sessionId);
    const restoredAfterManualStop = await createLifecycleService().loadSession(timedOut.sessionId);
    expect(restoredAfterManualStop.streamSnapshot?.interruptionReason).toBe('user');
    const followUpRetry = lastUserMessage(restoredAfterManualStop.messages);
    expect(deriveStreamInterruptionDecision(
      restoredAfterManualStop.streamSnapshot ?? null,
      followUpRetry,
      false,
      restoredAfterManualStop.messages,
      {},
    )).toMatchObject({ snapshot: { interruptionReason: 'user' }, hasPartialText: true });
    console.log(`[cron-session-manual-stop-after-timeout] ${JSON.stringify({ sessionId: timedOut.sessionId, runId: restoredAfterManualStop.streamSnapshot?.runId, turnId: restoredAfterManualStop.streamSnapshot?.turnId, interruptionReason: restoredAfterManualStop.streamSnapshot?.interruptionReason, timeoutExecutionId: timedOut.executionId })}`);
  }, 30_000);

  it('does not let the first provider flush after a time-limit cancellation create recovery evidence', async () => {
    const fireCronLimit = holdCronLimit();
    gate.mode = 'late-only';
    const workspace = fs.mkdtempSync(path.join(testState.userDataPath, 'workspace-late-only-'));
    const suffix = `late-only-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const sessionId = `cron-timeout-session-${suffix}`;
    const executionId = `cron-timeout-exec-${suffix}`;
    const jobId = `cron-timeout-job-${suffix}`;
    insertSession(sessionId, workspace, { jobId, executionId });
    const { definition, action } = definitionFor(jobId);
    await saveCronJob(definition);
    const startedAt = Date.now();
    await saveCronExecution({
      id: executionId,
      jobId,
      runsOn: 'local',
      sessionId,
      status: 'running',
      scheduledAt: startedAt,
      startedAt,
      retryAttempt: 0,
    });
    const seen: { executionId?: string; sessionId?: string } = {};
    const run = executeCronAgentAction(hostFor(definition, seen), definition, action, executionId, undefined, definition.timeout ?? undefined);
    await waitForInferenceStart(run);
    expect(loadStreamSnapshot({ workingDir: workspace, sessionId })).toBeNull();
    fireCronLimit();

    let error: unknown;
    try {
      await run;
      throw new Error('timed-out cron run unexpectedly completed');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`Cron job run exceeded its ${(CRON_TIMEOUT_MS / 1000).toFixed(1)}s time limit.`);
    expect(loadStreamSnapshot({ workingDir: workspace, sessionId })).toBeNull();
    trackOrchestratorForDrain(sessionId);
    await persistTerminalTimeout({ sessionId, executionId, jobId, startedAt, error });

    const restored = await createLifecycleService().loadSession(sessionId);
    expect(restored.streamSnapshot).toBeUndefined();
    expect(deriveStreamInterruptionDecision(
      restored.streamSnapshot ?? null,
      lastUserMessage(restored.messages),
      false,
      restored.messages,
      {},
    )).toBeNull();
  }, 30_000);

  it('retires an empty timed-out snapshot and does not persist a synthetic cancellation row', async () => {
    const timedOut = await runTimedOutCron('empty');
    expect(loadStreamSnapshot({ workingDir: timedOut.workspace, sessionId: timedOut.sessionId })).toBeNull();
    await persistTerminalTimeout(timedOut);

    const persistedMessages = getDatabase().getMessages(timedOut.sessionId);
    expect(persistedMessages.some((message) => message.role === 'assistant' && message.content.includes('[cancelled]'))).toBe(false);

    const restored = await createLifecycleService().loadSession(timedOut.sessionId);
    expect(restored.streamSnapshot).toBeUndefined();
    expect(deriveStreamInterruptionDecision(
      restored.streamSnapshot ?? null,
      lastUserMessage(restored.messages),
      false,
      restored.messages,
      {},
    )).toBeNull();
  }, 30_000);

  it('keeps a genuine manual Stop snapshot recoverable with its partial text and user-stop cause', async () => {
    gate.mode = 'manual';
    const workspace = fs.mkdtempSync(path.join(testState.userDataPath, 'workspace-manual-'));
    const sessionId = `manual-stop-${Date.now()}`;
    insertSession(sessionId, workspace);
    await createLifecycleService().loadSession(sessionId);
    const tm = getTaskManager();
    const run = tm.startTask(sessionId, 'Draft a volunteer welcome checklist');
    await waitForInferenceStart(run);
    expect(loadStreamSnapshot({ workingDir: workspace, sessionId })?.content).toBe(PARTIAL_TEXT);

    const app = new AgentAppServiceImpl(getTaskManager, () => null, () => sessionId, vi.fn());
    await app.cancel(sessionId, 'user');
    await run;
    await tm.whenAgentEventsSettled(sessionId);
    trackOrchestratorForDrain(sessionId);

    const snapshot = loadStreamSnapshot({ workingDir: workspace, sessionId });
    expect(snapshot?.streamStatus).toBe('incomplete');
    expect(snapshot?.interruptionReason).toBe('user');
    expect(snapshot?.content).toContain(PARTIAL_TEXT);
    console.log(`[manual-stop-snapshot] ${JSON.stringify({ sessionId, runId: snapshot?.runId, turnId: snapshot?.turnId, isFinal: snapshot?.isFinal, streamStatus: snapshot?.streamStatus, interruptionReason: snapshot?.interruptionReason, content: snapshot?.content })}`);

    const restored = await createLifecycleService().loadSession(sessionId);
    expect(restored.streamSnapshot?.interruptionReason).toBe('user');
    const retryMessage = lastUserMessage(restored.messages);
    const decision = deriveStreamInterruptionDecision(
      restored.streamSnapshot ?? null,
      retryMessage,
      false,
      restored.messages,
      {},
    );
    expect(decision?.snapshot.interruptionReason).toBe('user');
    expect(decision?.retryMessage.id).toBe(retryMessage?.id);
    expect(decision?.hasPartialText).toBe(true);
    console.log(`[manual-stop-decision] ${JSON.stringify({ retryMessageId: decision?.retryMessage.id, interruptionReason: decision?.snapshot.interruptionReason, hasPartialText: decision?.hasPartialText, recoveryAction: decision ? 'continue' : null })}`);
  }, 30_000);
});
