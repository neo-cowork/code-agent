// A background task delivered its file, then the hidden report turn failed. The task's result decides the
// stored and broadcast session status; the report's failure stays a note in the chat.
// Real path: SessionCommandCenter -> createForegroundWake -> persistTaskManagerEvent. Only the model turn is scripted.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { withBackgroundCompletionWake } from '../../../src/host/task/backgroundCompletionWakeScope';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import type { RequestedOutputs } from '../../../src/host/task/requestedOutputSlots';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { MAX_CONSECUTIVE_WAKES } from '../../../src/shared/constants';
import type { AgentEvent, Message, MessageMetadata } from '../../../src/shared/contract';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../src/shared/i18n/sessionTaskClosingCopy';

type Report = 'replied' | 'model_error' | 'no_output' | 'partial';
type FinalizerModules = Parameters<RunFinalizer['setModules']>;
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
/** Ends the report turn in the real RunFinalizer, so whatever the host itself adds to the chat is there too. */
let hostFinalizesReport: boolean;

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
async function reportTurn(prompt: string, _files: unknown, options?: AgentRunOptions, metadata?: MessageMetadata): Promise<void> {
  const report = reports.shift() ?? 'replied';
  add('user', prompt, { isMeta: true, metadata });
  recordReport(report);
  if (report === 'model_error' || report === 'no_output') {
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
  hostFinalizesReport = false;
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

/**
 * One user turn that hands `count` jobs to the background and ends. The request is a second old, as with a real task:
 * Linux stamps new files a few milliseconds behind Date.now(), so a file saved right away would look older than it.
 */
function askInBackground(request: string, count = 1, contracts: RequestedOutputs[] = []): Promise<string[]> {
  add('user', request, { timestamp: Date.now() - 1_000 });
  return delegate(count, contracts);
}

async function delegate(count = 1, contracts: RequestedOutputs[] = []): Promise<string[]> {
  const parentRunId = randomUUID();
  const ids: string[] = [];
  await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
    for (let index = 0; index < count; index++) {
      const spawned = await center.spawn({
        sessionId, parentRunId, title: `Regional sales ${index}`, shortName: `Sales ${index}`, prompt: 'Total the sales by region.',
        laneKey: randomUUID(), submissionKey: randomUUID(), options: contracts[index] && { mode: 'normal', requestedOutputs: contracts[index] },
        workspaceScope: createWorkspaceScope('sales', [{ sourceId: 'sales', path: workspace, role: 'primary', access: 'read_write' }]),
      });
      if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
      ids.push(spawned.task.id);
    }
    add('assistant', 'Started in the background.');
  });
  return ids;
}

async function finish(taskId: string, result: 'completed' | 'failed', report: Report, conclusion = 'Regional totals saved.'): Promise<void> {
  reports.push(report);
  const wakes = settledWakes + 1;
  const type = result === 'completed' ? 'task_completed' : 'task_error';
  manager.emit(type, { type, sessionId, data: { taskId, conclusion, error: 'The workbook could not be read.' } });
  // The finalizer loads modules on first use, which takes seconds on a busy machine.
  await vi.waitFor(() => expect(settledWakes).toBe(wakes), { timeout: 15_000 });
}

/** The task's own tool saves a file, the way the task record learns where its deliverables are. */
async function deliver(taskId: string, file: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'totals');
  const artifact = { artifactId: randomUUID(), kind: 'spreadsheet', role: 'deliverable', sourceTool: 'Bash', name: basename(file), path: file };
  const event = { type: 'tool_call_end', data: { toolCallId: randomUUID(), success: true, output: '', metadata: { artifacts: [artifact] } } };
  vi.mocked(manager.observeAgentEvents).mock.calls.forEach(([observe]) => { observe(sessionId, event as unknown as AgentEvent, taskId); });
}

const failureNotes = () => messages.flatMap((message) => message.metadata?.backgroundWakeFailed?.taskId ?? []);
const saveSummary = () => writeFile(join(workspace, SUMMARY_FILE), 'totals');
/** Everything the user can read below their own request, except the hand-off sentence. */
const visibleReplies = () => messages
  .filter((message) => message.role === 'assistant' && !message.isMeta && message.content && message.content !== 'Started in the background.')
  .map((message) => message.content);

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

describe('the failed report leaves one note and no second warning about a delivered file', () => {
  beforeEach(() => { hostFinalizesReport = true; });

  it.each([
    ['model_error', `Total the sales by region and save ${SUMMARY_FILE}.`],
    ['no_output', `Total the sales by region and save ${SUMMARY_FILE}.`],
    ['model_error', `按区域汇总销售额，另存为 ${SUMMARY_FILE}。`],
    ['no_output', `按区域汇总销售额，另存为 ${SUMMARY_FILE}。`],
  ] as const)('completed task, file on disk, %s report: %s', async (report, request) => {
    const [task] = await askInBackground(request);
    await saveSummary();
    await finish(task, 'completed', report);
    expect(visibleReplies()).toEqual([]);
    expect(failureNotes()).toEqual([task]);
    expect(stored).toEqual(['completed']);
    expect(broadcastStatuses()).toEqual(['completed']);
  });

  it('names only the file that is really missing', async () => {
    const [task] = await askInBackground(`Total the sales by region, then save ${SUMMARY_FILE} and month-summary.xlsx.`);
    await saveSummary();
    await finish(task, 'completed', 'no_output');
    expect(visibleReplies()).toEqual(['- month-summary.xlsx · not verified']);
    expect(failureNotes()).toEqual([task]);
  });

  it.each([
    ['empty', async () => writeFile(join(workspace, SUMMARY_FILE), '')],
    ['older than the request', async () => { await saveSummary(); await utimes(join(workspace, SUMMARY_FILE), 1, 1); }],
  ] as const)('a file that is %s keeps its warning', async (_name, leaveFile) => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await leaveFile();
    await finish(task, 'completed', 'no_output');
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
  });

  describe('a file saved in a folder the user named', () => {
    let outside: string;
    beforeEach(async () => { outside = await mkdtemp(join(tmpdir(), 'delivered-outside-')); });
    afterEach(() => rm(outside, { recursive: true, force: true }));

    it.each([
      ['mid-sentence', '', ' when done.'],
      ['at the end of the sentence', '', '.'],
      ['with a dot in its name', 'reports.v2', '.'],
      ['whose name ends with a dot', 'reports.', ' when done.'],
    ] as const)('outside the project, %s: no warning', async (_name, folder, ending) => {
      const target = join(outside, folder);
      await mkdir(target, { recursive: true });
      const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in ${target}${ending}`);
      await writeFile(join(target, SUMMARY_FILE), 'totals');
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual([]);
      expect(failureNotes()).toEqual([task]);
      expect(stored).toEqual(['completed']);
      expect(broadcastStatuses()).toEqual(['completed']);
    });

    it('that never received the file keeps the warning', async () => {
      const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in ${outside}.`);
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
    });

    it('inside the project: the task record says where it is, so no warning', async () => {
      const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in the reports folder.`);
      await deliver(task, join(workspace, 'reports', SUMMARY_FILE));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual([]);
      expect(stored).toEqual(['completed']);
    });

    it.each([
      ['a folder outside the project', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${outside}.`],
      ['an outside folder that does not exist yet', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${join(outside, 'export')}.`],
      ['a folder that cannot exist', (): string => `Total the sales by region and save ${SUMMARY_FILE} in /etc/hosts/export.`],
      ['an outside folder with the same name', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${join(outside, 'drafts')}.`],
      ['another folder of the project', (): string => `Total the sales by region and save ${SUMMARY_FILE} in the reports folder.`],
      ['another folder of the project, in Chinese', (): string => `按区域汇总销售额，在报表文件夹里另存为 ${SUMMARY_FILE}。`],
      ['another folder, written as a path', (): string => `Total the sales by region and save ${SUMMARY_FILE} in reports/`],
    ] as const)('the user named %s, but the file is in drafts: stays failed and says so', async (_name, request) => {
      const [task] = await askInBackground(request());
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
      expect(broadcastStatuses()).toEqual(['error']);
      expect(visibleReplies()).toEqual([expect.stringMatching(/^- region-summary\.xlsx · (?:not verified|未核实)$/)]);
    });

    it('the task lists the bare name, the user named an outside folder, but the file is in drafts: stays failed', async () => {
      const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} to ${outside}.`, 1, [
        { outputs: [{ format: 'xlsx', file: SUMMARY_FILE }], inputs: [] },
      ]);
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
      expect(failureNotes()).toEqual([task]);
    });

    it.each([
      ['no folder', (): string => `Total the sales by region and save ${SUMMARY_FILE}.`],
      ['that folder in Chinese', (): string => `按区域汇总销售额，在drafts文件夹里另存为 ${SUMMARY_FILE}。`],
      ['that folder, and an outside one to read from', (): string => `The orders are in ${outside}. Save ${SUMMARY_FILE} in the drafts folder.`],
      ['that folder by its full path', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${join(workspace, 'drafts')}.`],
    ] as const)('the user named %s and the file is in drafts: completed, no warning', async (_name, request) => {
      const [task] = await askInBackground(request());
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['completed']);
      expect(broadcastStatuses()).toEqual(['completed']);
      expect(visibleReplies()).toEqual([]);
    });

    it('a file asked for in two folders and saved in one still misses the other', async () => {
      const [task] = await askInBackground('Total the sales, then save north/totals.xlsx and south/totals.xlsx.');
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual(['- south/totals.xlsx · not verified']);
    });
  });

  describe('a task whose own output list covers only part of the request', () => {
    const request = `Read sales.xlsx, then save ${SUMMARY_FILE} and month-summary.xlsx.`;
    const contract = (...files: string[]): RequestedOutputs => ({ outputs: files.map((file) => ({ format: 'xlsx', file })), inputs: ['sales.xlsx'] });

    it.each(['model_error', 'no_output'] as const)('the rest of the request is missing: failed after a %s report', async (report) => {
      const [task] = await askInBackground(request, 1, [contract(SUMMARY_FILE)]);
      await deliver(task, join(workspace, SUMMARY_FILE));
      await finish(task, 'completed', report);
      expect(stored).toEqual(['error']);
      expect(broadcastStatuses()).toEqual(['error']);
    });

    it('the rest is still being made by another task: no failure in between', async () => {
      const [first, second] = await askInBackground(request, 2, [contract(SUMMARY_FILE), contract('month-summary.xlsx')]);
      // A newer turn has started since, so the two tasks no longer settle as one batch.
      await withBackgroundPrimaryRun(sessionId, randomUUID(), async () => undefined);
      await deliver(first, join(workspace, SUMMARY_FILE));
      await finish(first, 'completed', 'no_output');
      await deliver(second, join(workspace, 'month-summary.xlsx'));
      await finish(second, 'completed', 'no_output');
      expect(stored).toEqual(['completed', 'completed']);
      expect(broadcastStatuses()).toEqual(['completed', 'completed']);
    });

    it('inputs and files listed under a folder are not taken for missing ones', async () => {
      const [task] = await askInBackground(`Read sales.xlsx, then save ${SUMMARY_FILE}.`, 1, [contract(`reports/${SUMMARY_FILE}`)]);
      await deliver(task, join(workspace, 'reports', SUMMARY_FILE));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual([]);
      expect(stored).toEqual(['completed']);
    });
  });

  describe('files that share a name but not a folder', () => {
    const both = 'Total the sales, then save north/totals.xlsx and south/totals.xlsx.';
    const rootAndNorth = 'Total the sales, then save totals.xlsx and north/totals.xlsx.';
    const slots = (outputs: string[], inputs: string[] = []): RequestedOutputs => ({ outputs: outputs.map((file) => ({ format: 'xlsx', file })), inputs });
    const save = async (file: string, old = false) => {
      await mkdir(dirname(join(workspace, file)), { recursive: true });
      await writeFile(join(workspace, file), 'totals');
      if (old) await utimes(join(workspace, file), 1, 1);
    };

    it.each([
      ['the task lists the bare name', both, slots(['totals.xlsx']), ['south/totals.xlsx']],
      ['the task lists the delivered file', both, slots(['north/totals.xlsx']), []],
      ['the bare name is an input of the task', `Read totals.xlsx. ${both}`, slots(['north/totals.xlsx'], ['totals.xlsx']), []],
      ['the bare name is an input the request does not name', both, slots(['north/totals.xlsx'], ['totals.xlsx']), []],
      ['the other belongs in the project folder', rootAndNorth, slots(['totals.xlsx']), ['totals.xlsx']],
      ['the other belongs in the project folder and the task has no list', rootAndNorth, undefined, ['totals.xlsx']],
    ] as const)('one of two is delivered, %s: stays failed', async (_name, request, contract, warned) => {
      const [task] = await askInBackground(request, 1, contract ? [contract] : []);
      if (contract?.inputs.length) await save('totals.xlsx', true);
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
      expect(broadcastStatuses()).toEqual(['error']);
      expect(visibleReplies()).toEqual(warned.map((file) => `- ${file} · not verified`));
      expect(failureNotes()).toEqual([task]);
    });

    it('an old file of that name in the project folder is not taken for the new one', async () => {
      const [task] = await askInBackground(rootAndNorth, 1, [slots(['totals.xlsx'])]);
      await save('totals.xlsx', true);
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
      expect(visibleReplies()).toEqual(['- totals.xlsx · not verified']);
    });

    it('an input in the project folder is not taken for a missing file in another folder', async () => {
      const [task] = await askInBackground(`Total the sales, then save ${SUMMARY_FILE} and north/totals.xlsx.`, 1, [slots([SUMMARY_FILE], ['totals.xlsx'])]);
      await save('totals.xlsx', true);
      await deliver(task, join(workspace, SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
    });

    it('one of two is delivered and the report says nothing: the missing one is named', async () => {
      const [task] = await askInBackground(both, 1, [slots(['totals.xlsx'])]);
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual(['- south/totals.xlsx · not verified']);
      expect(failureNotes()).toEqual([task]);
    });

    it.each(['model_error', 'no_output'] as const)('both are delivered under one bare name: completed after a %s report', async (report) => {
      const [task] = await askInBackground(both, 1, [slots(['totals.xlsx'])]);
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await deliver(task, join(workspace, 'south', 'totals.xlsx'));
      await finish(task, 'completed', report);
      expect(stored).toEqual(['completed']);
      expect(broadcastStatuses()).toEqual(['completed']);
      expect(visibleReplies()).toEqual([]);
    });
  });

  describe('the task lists a file in other words than the request', () => {
    it.each([
      ['with its folder, and the file has no record of its own', 'save totals.xlsx.', 'reports/totals.xlsx'],
      ['with other capitals', 'save Totals.xlsx.', 'reports/totals.xlsx'],
    ] as const)('%s: completed', async (_name, wish, file) => {
      const [task] = await askInBackground(`Total the sales by region, then ${wish}`, 1, [{ outputs: [{ format: 'xlsx', file }], inputs: [] }]);
      await mkdir(join(workspace, 'reports'));
      await writeFile(join(workspace, file), 'totals');
      await finish(task, 'completed', 'no_output');
      expect(stored).toEqual(['completed']);
    });

    it.each([
      ['by its bare name', 'data/sales.xlsx', (): string => 'sales.xlsx'],
      ['by its full path', 'data/sales.xlsx', (): string => join(workspace, 'data/sales.xlsx')],
      ['in the folder it was found in', 'sales.xlsx', (): string => 'data/sales.xlsx'],
    ] as const)('an input listed %s is not a missing file', async (_name, wish, listed) => {
      await mkdir(join(workspace, 'data'));
      await writeFile(join(workspace, 'data/sales.xlsx'), 'sales');
      await utimes(join(workspace, 'data/sales.xlsx'), 1, 1);
      const [task] = await askInBackground(`${wish} needs a summary by region: save ${SUMMARY_FILE}.`, 1, [
        { outputs: [{ format: 'xlsx', file: SUMMARY_FILE }], inputs: [listed()] },
      ]);
      await deliver(task, join(workspace, SUMMARY_FILE));
      await finish(task, 'completed', 'no_output');
      expect(stored).toEqual(['completed']);
    });
  });

  it('a task that took no real action keeps the warning', async () => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await saveSummary();
    await finish(task, 'completed', 'no_output', `${SESSION_TASK_UNVERIFIED_REPORT_LEAD.en} Regional totals saved.`);
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
  });

  it('a failed task keeps the warning for the file it left behind', async () => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await saveSummary();
    await finish(task, 'failed', 'no_output');
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
    expect(stored).toEqual(['error']);
  });

  it('a failed parallel sibling keeps the warning', async () => {
    const [failed, completed] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`, 2);
    await saveSummary();
    await finish(failed, 'failed', 'replied');
    await finish(completed, 'completed', 'no_output');
    expect(visibleReplies()).toEqual(['The regional totals are saved.', `- ${SUMMARY_FILE} · not verified`]);
    expect(stored.at(-1)).toBe('error');
  });
});
