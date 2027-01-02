// Shared set-up for the tests in which a background task ended and its hidden report turn failed.
// Real path: SessionCommandCenter -> createForegroundWake -> persistTaskManagerEvent. Only the model turn is scripted.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  broadcastToRenderer: broadcast,
}));

import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { AgentRunOptions } from '../../../src/host/research/types';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../src/host/services/commandCenter/foregroundWake';
import type { PptSampleJob } from '../../../src/host/services/commandCenter/pptSample';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import type { RequestedOutputs } from '../../../src/host/task/requestedOutputSlots';
import { TaskManager } from '../../../src/host/task/TaskManager';
import type { AgentEvent, Message, MessageMetadata } from '../../../src/shared/contract';

export type Report = 'replied' | 'model_error' | 'no_output' | 'partial' | 'cut_off';
type FinalizerModules = Parameters<RunFinalizer['setModules']>;
type WakeTaskManager = ReturnType<ForegroundWakeDependencies['getTaskManager']>;

export const rows = getBackgroundTaskManager();
export const SUMMARY_FILE = 'region-summary.xlsx';
export let sessionId: string;
export let workspace: string;
let manager: TaskManager;
let center: SessionCommandCenter;
export let messages: Message[];
let reports: Report[];
export let stored: string[];
let settledWakes: number;
/** Ends the report turn in the real RunFinalizer, so whatever the host itself adds to the chat is there too. */
let hostFinalizesReport: boolean;
export const letHostFinalizeReports = () => { hostFinalizesReport = true; };

export function add(role: Message['role'], content: string, extra: Partial<Message> = {}): void {
  messages.push({ id: randomUUID(), role, content, timestamp: Date.now(), ...extra });
}

export function persist(event: AgentEvent, primaryRunId?: string): Promise<void> {
  return persistTaskManagerEvent({
    turnStateBySession: new Map(), backgroundPermissionOwners: new Map(),
    backgroundRunTerminalErrors: new Map(), messageDeltaAccumulator: new MessageDeltaAccumulator(), primaryRunId,
  }, sessionId, event);
}

function recordReport(report: Report): void {
  const index = messages.length;
  if (report === 'replied' || report === 'cut_off') add('assistant', 'The regional totals are saved.');
  if (report === 'partial') add('assistant', 'Part of this is missing.', { metadata: { taskOutcome: { status: 'partial', reason: 'missing part' } } });
  if (report === 'model_error') {
    add('assistant', '', { metadata: { agentError: { category: 'bad_request', rawMessage: 'HTTP 400', timestamp: Date.now() } } });
  }
  const reply = messages[index];
  if (reply?.content) {
    // The foreground orchestrator emits the saved reply on the main run, without a task id.
    vi.mocked(manager.observeAgentEvents).mock.calls.forEach(([observe]) => {
      observe(sessionId, { type: 'message', data: reply });
    });
  }
}

/** The report turn as the orchestrator leaves it: input row, whatever the model produced, then agent_complete. */
async function reportTurn(prompt: string, _files: unknown, options?: AgentRunOptions, metadata?: MessageMetadata): Promise<void> {
  const report = reports.shift() ?? 'replied';
  add('user', prompt, { isMeta: true, metadata });
  recordReport(report);
  if (report === 'model_error' || report === 'no_output' || report === 'cut_off') {
    options?.terminalErrorSink?.({ message: 'HTTP 400' });
    if (hostFinalizesReport) await finalizeFailedReport(options?.requestedOutputs);
  }
  await persist({ type: 'agent_complete', data: null } as AgentEvent);
}

async function finalizeFailedReport(requestedOutputs?: RequestedOutputs): Promise<void> {
  const finalizer = new RunFinalizer({
    sessionId, workingDirectory: workspace, messages, requestedOutputs, onEvent: () => undefined, maxIterations: 10,
    modelConfig: { provider: 'xiaomi', model: 'test-model' }, turn: { currentTurnId: null },
    stats: { traceId: 'report', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: () => undefined },
    control: { isCancelled: false, isInterrupted: false }, circuitBreaker: { isTripped: () => false, reset: () => undefined },
    nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
  } as unknown as ConstructorParameters<typeof RunFinalizer>[0]);
  finalizer.setModules(
    { generateId: randomUUID, addAndPersistMessage: async (message: Message) => { messages.push(message); } } as unknown as FinalizerModules[0],
    { runPostRun: () => undefined, runSessionEndLearning: async () => undefined } as unknown as FinalizerModules[1],
  );
  const langfuse = { endTrace: () => undefined, flush: async () => undefined } as unknown as Parameters<RunFinalizer['finalizeRun']>[2];
  await finalizer.finalizeRun(1, 'Report the finished task.', langfuse, 1, { status: 'failed', error: new Error('HTTP 400') });
}

export function broadcastStatuses(): string[] {
  return broadcast.mock.calls
    .filter(([channel, data]) => channel === 'session:updated' && data.sessionId === sessionId)
    .map(([, data]) => data.updates.status as string);
}

/** Registers a fresh session, workspace and wake for every test of the calling file. */
export function setUpTaskReports(): void {
  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'delivered-report-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    broadcast.mockClear();
    sessionId = randomUUID();
    messages = [];
    reports = [];
    stored = [];
    settledWakes = 0;
    hostFinalizesReport = false;
    const session = () => ({
      id: sessionId, title: 'Quarterly sales', type: 'chat' as const, workingDirectory: workspace, messages, todos: [], messageCount: messages.length,
      modelConfig: { provider: 'xiaomi' as const, model: 'test-model' }, createdAt: 1, updatedAt: 1,
    });
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockImplementation(async () => session());
    vi.spyOn(sessions, 'getSessionTitle').mockReturnValue('Quarterly sales');
    vi.spyOn(sessions, 'getMessages').mockImplementation(async () => messages);
    vi.spyOn(sessions, 'addMessageToSession').mockImplementation(async (_id, message) => { messages.push(message); });
    vi.spyOn(sessions, 'updateSession').mockImplementation(async (_id, updates) => {
      if (updates.status) stored.push(updates.status);
    });
    manager = new TaskManager();
    vi.spyOn(manager, 'startBackgroundTask').mockResolvedValue(undefined);
    vi.spyOn(manager, 'getOrCreateCurrentOrchestrator').mockReturnValue({
      isProcessing: () => false, sendMessage: reportTurn,
    } as unknown as AgentOrchestrator);
    vi.spyOn(manager, 'observeAgentEvents');
    vi.spyOn(manager, 'setSessionContext').mockReturnValue(undefined);
    vi.spyOn(manager, 'setWorkingDirectory').mockReturnValue(undefined);
    const wake = createForegroundWake({
      getTaskManager: () => manager as unknown as WakeTaskManager,
      loadSession: async () => session(),
      hasQueuedUserInput: () => false,
      isVoiceSession: () => false,
      recordWakeFailureNote: async (_id, content, detail) => add('system', content, { metadata: { backgroundWakeFailed: detail } }),
      recordWakeDeferredNote: async () => undefined,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      logger: { info: () => undefined, warn: () => undefined },
    });
    center = new SessionCommandCenter(manager, {
      wakeForegroundBrain: async (task, status) => {
        await wake(task, status);
        settledWakes += 1;
      },
    });
  });

  afterEach(async () => {
    center.dispose();
    rows.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });
}

/**
 * One user turn that hands `count` jobs to the background and ends. The request is a second old, as with a real task:
 * Linux stamps new files a few milliseconds behind Date.now(), so a file saved right away would look older than it.
 */
export function askInBackground(request: string, count = 1, contracts: RequestedOutputs[] = [], pptSample?: PptSampleJob): Promise<string[]> {
  add('user', request, { timestamp: Date.now() - 1_000 });
  return delegate(count, contracts, pptSample);
}

export async function delegate(count = 1, contracts: RequestedOutputs[] = [], pptSample?: PptSampleJob): Promise<string[]> {
  const parentRunId = randomUUID();
  const ids: string[] = [];
  await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
    for (let index = 0; index < count; index++) {
      const spawned = await center.spawn({
        sessionId, parentRunId, title: `Regional sales ${messages.length}.${index}`, shortName: `Sales ${index}`, prompt: `Total the sales by region, part ${messages.length}.${index}.`,
        laneKey: randomUUID(), submissionKey: randomUUID(), options: (contracts[index] || pptSample) && { mode: 'normal', requestedOutputs: contracts[index], pptSample },
        workspaceScope: createWorkspaceScope('sales', [{ sourceId: 'sales', path: workspace, role: 'primary', access: 'read_write' }]),
      });
      if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
      ids.push(spawned.task.id);
    }
    add('assistant', 'Started in the background.');
  });
  return ids;
}

export async function finish(taskId: string, result: 'completed' | 'failed', report: Report, conclusion = 'Regional totals saved.'): Promise<void> {
  reports.push(report);
  const wakes = settledWakes + 1;
  const type = result === 'completed' ? 'task_completed' : 'task_error';
  manager.emit(type, { type, sessionId, data: { taskId, conclusion, error: 'The workbook could not be read.' } });
  // The finalizer loads modules on first use, which takes seconds on a busy machine.
  await vi.waitFor(() => expect(settledWakes).toBe(wakes), { timeout: 15_000 });
}

/** The task's own tool saves a file, the way the task record learns where its deliverables are. */
export async function deliver(taskId: string, file: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'totals');
  const artifact = { artifactId: randomUUID(), kind: 'spreadsheet', role: 'deliverable', sourceTool: 'Bash', name: basename(file), path: file };
  const event = { type: 'tool_call_end', data: { toolCallId: randomUUID(), success: true, output: '', metadata: { artifacts: [artifact] } } };
  vi.mocked(manager.observeAgentEvents).mock.calls.forEach(([observe]) => { observe(sessionId, event as unknown as AgentEvent, taskId); });
}

export const failureNotes = () => messages.flatMap((message) => message.metadata?.backgroundWakeFailed?.taskId ?? []);
export const saveSummary = () => writeFile(join(workspace, SUMMARY_FILE), 'totals');
/** Everything the user can read below their own request, except the hand-off sentence. */
export const visibleReplies = () => messages
  .filter((message) => message.role === 'assistant' && !message.isMeta && message.content && message.content !== 'Started in the background.')
  .map((message) => message.content);

/** A file that was in the project before the user asked. */
export async function saveEarlier(file: string): Promise<void> {
  await mkdir(dirname(join(workspace, file)), { recursive: true });
  await writeFile(join(workspace, file), 'orders');
  await utimes(join(workspace, file), 1_000, 1_000);
}

export function expectDelivered(task: string): void {
  expect(stored).toEqual(['completed']);
  expect(broadcastStatuses()).toEqual(['completed']);
  expect(visibleReplies()).toEqual([]);
  expect(failureNotes()).toEqual([task]);
}

export function expectFailed(task: string): void {
  expect(stored).toEqual(['error']);
  expect(broadcastStatuses()).toEqual(['error']);
  expect(failureNotes()).toEqual([task]);
}
