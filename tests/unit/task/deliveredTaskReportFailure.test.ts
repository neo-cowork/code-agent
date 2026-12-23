// A background task delivered its file, then the hidden report turn failed. The task's result decides the
// stored and broadcast session status; the report's failure stays a note in the chat.
// Real path: SessionCommandCenter -> createForegroundWake -> persistTaskManagerEvent. Only the model turn is scripted.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  broadcastToRenderer: broadcast,
}));

import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import type { AgentRunOptions } from '../../../src/host/research/types';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../src/host/services/commandCenter/foregroundWake';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { withBackgroundCompletionWake } from '../../../src/host/task/backgroundCompletionWakeScope';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { MAX_CONSECUTIVE_WAKES } from '../../../src/shared/constants';
import type { AgentEvent, Message, MessageMetadata } from '../../../src/shared/contract';

type Report = 'replied' | 'model_error' | 'no_output' | 'partial';
type WakeTaskManager = ReturnType<ForegroundWakeDependencies['getTaskManager']>;

const rows = getBackgroundTaskManager();
const SUMMARY_FILE = 'region-summary.xlsx';
let sessionId: string;
let workspace: string;
let manager: TaskManager;
let center: SessionCommandCenter;
let messages: Message[];
let reports: Report[];
let stored: string[];
let settledWakes: number;

function add(role: Message['role'], content: string, extra: Partial<Message> = {}): void {
  messages.push({ id: randomUUID(), role, content, timestamp: Date.now(), ...extra });
}

function persist(event: AgentEvent, primaryRunId?: string): Promise<void> {
  return persistTaskManagerEvent({
    turnStateBySession: new Map(), backgroundPermissionOwners: new Map(),
    backgroundRunTerminalErrors: new Map(), messageDeltaAccumulator: new MessageDeltaAccumulator(), primaryRunId,
  }, sessionId, event);
}

function recordReport(report: Report): void {
  if (report === 'replied') add('assistant', 'The regional totals are saved.');
  if (report === 'partial') add('assistant', 'Part of this is missing.', { metadata: { taskOutcome: { status: 'partial', reason: 'missing part' } } });
  if (report === 'model_error') {
    add('assistant', '', { metadata: { agentError: { category: 'bad_request', rawMessage: 'HTTP 400', timestamp: Date.now() } } });
  }
}

/** The report turn as the orchestrator leaves it: input row, whatever the model produced, then agent_complete. */
async function reportTurn(_prompt: string, _files: unknown, options?: AgentRunOptions, metadata?: MessageMetadata): Promise<void> {
  const report = reports.shift() ?? 'replied';
  add('user', 'Report the finished task.', { isMeta: true, metadata });
  recordReport(report);
  if (report === 'model_error' || report === 'no_output') options?.terminalErrorSink?.({ message: 'HTTP 400' });
  await persist({ type: 'agent_complete', data: null } as AgentEvent);
}

function broadcastStatuses(): string[] {
  return broadcast.mock.calls
    .filter(([channel, data]) => channel === 'session:updated' && data.sessionId === sessionId)
    .map(([, data]) => data.updates.status as string);
}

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
  const session = () => ({
    id: sessionId, title: 'Quarterly sales', type: 'chat' as const, workingDirectory: workspace, messages, todos: [], messageCount: messages.length,
    modelConfig: { provider: 'xiaomi' as const, model: 'test-model' }, createdAt: 1, updatedAt: 1,
  });
  const sessions = getSessionManager();
  vi.spyOn(sessions, 'getSession').mockImplementation(async () => session());
  vi.spyOn(sessions, 'getSessionTitle').mockReturnValue('Quarterly sales');
  vi.spyOn(sessions, 'getMessages').mockImplementation(async () => messages);
  vi.spyOn(sessions, 'updateSession').mockImplementation(async (_id, updates) => {
    if (updates.status) stored.push(updates.status);
  });
  manager = new TaskManager();
  vi.spyOn(manager, 'startBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(manager, 'getOrCreateCurrentOrchestrator').mockReturnValue({
    isProcessing: () => false, sendMessage: reportTurn,
  } as unknown as AgentOrchestrator);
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
    projectTerminalResult: async (task, status) => add('system', '', { metadata: {
      backgroundTaskResult: { source: 'agent-result', taskId: task.id, shortName: task.shortName, status, summary: task.summary ?? '' },
    } as MessageMetadata }),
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

/** One user turn that hands `count` jobs to the background and ends. */
function askInBackground(request: string, count = 1): Promise<string[]> {
  add('user', request);
  return delegate(count);
}

async function delegate(count = 1): Promise<string[]> {
  const parentRunId = randomUUID();
  const ids: string[] = [];
  await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
    for (let index = 0; index < count; index++) {
      const spawned = await center.spawn({
        sessionId, parentRunId, title: `Regional sales ${index}`, shortName: `Sales ${index}`, prompt: 'Total the sales by region.',
        laneKey: randomUUID(), submissionKey: randomUUID(),
        workspaceScope: createWorkspaceScope('sales', [{ sourceId: 'sales', path: workspace, role: 'primary', access: 'read_write' }]),
      });
      if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
      ids.push(spawned.task.id);
    }
    add('assistant', 'Started in the background.');
  });
  return ids;
}

async function finish(taskId: string, result: 'completed' | 'failed', report: Report): Promise<void> {
  reports.push(report);
  const wakes = settledWakes + 1;
  const type = result === 'completed' ? 'task_completed' : 'task_error';
  manager.emit(type, { type, sessionId, data: { taskId, conclusion: 'Regional totals saved.', error: 'The workbook could not be read.' } });
  await vi.waitFor(() => expect(settledWakes).toBe(wakes));
}

const failureNotes = () => messages.flatMap((message) => message.metadata?.backgroundWakeFailed?.taskId ?? []);
const saveSummary = () => writeFile(join(workspace, SUMMARY_FILE), 'totals');

describe('the task result decides the session status when its report turn fails', () => {
  it.each(['model_error', 'no_output'] as const)('completed task + %s report settles as completed and keeps the note', async (report) => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await saveSummary();
    await finish(task, 'completed', report);
    expect(stored).toEqual(['completed']);
    expect(broadcastStatuses()).toEqual(['completed']);
    expect(failureNotes()).toEqual([task]);
  });

  it.each(['replied', 'model_error', 'no_output'] as const)('failed task + %s report stays failed', async (report) => {
    const [task] = await askInBackground('Total the sales by region.');
    await finish(task, 'failed', report);
    expect(stored).toEqual(['error']);
    expect(broadcastStatuses()).toEqual(['error']);
  });

  it.each(['model_error', 'no_output'] as const)('failed parallel sibling keeps the batch failed after a %s report of the completed one', async (report) => {
    const [failed, completed] = await askInBackground('Total the sales by region and by month.', 2);
    await finish(failed, 'failed', 'replied');
    expect(stored).toEqual(['running']);
    await finish(completed, 'completed', report);
    expect(stored).toEqual(['running', 'error']);
    expect(broadcastStatuses()).toEqual(['running', 'error']);
  });

  it.each(['model_error', 'no_output'] as const)('missing requested files stay failed after a %s report', async (report) => {
    const [task] = await askInBackground(`Total the sales by region, then save ${SUMMARY_FILE} and month-summary.xlsx.`);
    await saveSummary();
    await finish(task, 'completed', report);
    expect(stored).toEqual(['error']);
    expect(broadcastStatuses()).toEqual(['error']);
  });

  it.each(['model_error', 'no_output'] as const)('files still missing at the last allowed report stay failed after a %s report', async (report) => {
    let [task] = await askInBackground(`Total the sales by region, then save ${SUMMARY_FILE} and month-summary.xlsx.`);
    await saveSummary();
    // Each report delegates the rest again until the limit; no new user message arrives in between.
    for (let wake = 1; wake < MAX_CONSECUTIVE_WAKES; wake++) {
      await finish(task, 'completed', 'replied');
      [task] = await delegate();
    }
    await finish(task, 'completed', report);
    expect(stored.at(-1)).toBe('error');
    expect(broadcastStatuses().at(-1)).toBe('error');
  });

  it.each(['replied', 'model_error', 'no_output'] as const)('failed first, then the retry completes with a %s report: the latest attempt decides', async (report) => {
    const [first] = await askInBackground('Total the sales by region.');
    await finish(first, 'failed', 'replied');
    expect(stored.at(-1)).toBe('error');
    const [second] = await askInBackground('The file is in the folder now, please do it again.');
    await finish(second, 'completed', report);
    expect(stored).toEqual(['error', 'completed']);
    expect(broadcastStatuses()).toEqual(['error', 'completed']);
  });

  it('any other verdict of the report still counts', async () => {
    const [task] = await askInBackground('Total the sales by region.');
    await finish(task, 'completed', 'partial');
    expect(stored).toEqual(['error']);
    expect(broadcastStatuses()).toEqual(['error']);
  });

  it('a helper wake without a task id and a primary run inside the wake scope keep their own result', async () => {
    add('user', 'Total the sales by region.');
    const settle = (runId?: string) => persist({ type: 'agent_complete', data: null } as AgentEvent, runId);
    await withBackgroundCompletionWake(sessionId, () => settle());
    await withBackgroundCompletionWake(sessionId, () => settle('primary-run'), false, 'task-1');
    expect(stored).toEqual(['error', 'error']);
    expect(broadcastStatuses()).toEqual(['error', 'error']);
  });

  it('the background row agrees with the session row', async () => {
    add('user', 'Total the sales by region.');
    expect(await rows.moveToBackground(sessionId)).toBe(true);
    await withBackgroundCompletionWake(sessionId, () => persist({ type: 'agent_complete', data: null } as AgentEvent), false, 'task-1');
    expect(stored).toEqual(['completed']);
    expect(broadcastStatuses()).toEqual(['completed']);
    expect(rows.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
  });
});
