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
import type { PptSampleJob } from '../../../src/host/services/commandCenter/pptSample';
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

type Report = 'replied' | 'model_error' | 'no_output' | 'partial' | 'cut_off';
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
  if (report === 'replied' || report === 'cut_off') add('assistant', 'The regional totals are saved.');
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

/**
 * One user turn that hands `count` jobs to the background and ends. The request is a second old, as with a real task:
 * Linux stamps new files a few milliseconds behind Date.now(), so a file saved right away would look older than it.
 */
function askInBackground(request: string, count = 1, contracts: RequestedOutputs[] = [], pptSample?: PptSampleJob): Promise<string[]> {
  add('user', request, { timestamp: Date.now() - 1_000 });
  return delegate(count, contracts, pptSample);
}

async function delegate(count = 1, contracts: RequestedOutputs[] = [], pptSample?: PptSampleJob): Promise<string[]> {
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

  it.each(['model_error', 'no_output'] as const)('a merged deck the host cannot find stays failed after a %s report, a preview owes no file', async (report) => {
    const directory = join(workspace, 'q3-deck');
    await mkdir(directory);
    await writeFile(join(directory, 'q3-deck.pptx'), 'last week');
    await utimes(join(directory, 'q3-deck.pptx'), 1, 1);
    const [merge] = await askInBackground('Use the minimal style.', 1, [], { stage: 'compose', directory, theme: 'minimal' });
    await finish(merge, 'completed', report);
    expect(stored).toEqual(['error']);
    expect(broadcastStatuses()).toEqual(['error']);
    const [preview] = await askInBackground('Show me three styles.', 1, [], { stage: 'preview', directory });
    await finish(preview, 'completed', report);
    expect(stored).toEqual(['error', 'completed']);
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
    expect(stored).toEqual(['error']);
    expect(broadcastStatuses()).toEqual(['error']);
  });

  it('a report that broke off behind its text counts as before', async () => {
    const [task] = await askInBackground(`Total the sales by region, then save ${SUMMARY_FILE} and month-summary.xlsx.`);
    await saveSummary();
    await finish(task, 'completed', 'cut_off');
    expect(visibleReplies()).toEqual(['The regional totals are saved.', '- month-summary.xlsx · not verified']);
    expect(stored).toEqual(['completed']);
  });

  it.each([
    ['empty', async () => writeFile(join(workspace, SUMMARY_FILE), '')],
    ['older than the request', async () => { await saveSummary(); await utimes(join(workspace, SUMMARY_FILE), 1, 1); }],
  ] as const)('a file that is %s keeps its warning', async (_name, leaveFile) => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await leaveFile();
    await finish(task, 'completed', 'no_output');
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
    expect(stored).toEqual(['error']);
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
      expect(stored).toEqual(['error']);
    });

    it.each([
      ['a folder outside the project', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${outside}.`],
      ['an outside folder that does not exist yet', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${join(outside, 'export')}.`],
      ['a folder that cannot exist', (): string => `Total the sales by region and save ${SUMMARY_FILE} in /etc/hosts/export.`],
      ['an outside folder with the same name', (): string => `Total the sales by region and save ${SUMMARY_FILE} in ${join(outside, 'drafts')}.`],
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
      ['project folder', () => join(workspace, 'drafts')],
      ['project folder, at the end of the sentence', () => `${join(workspace, 'drafts')}.`],
    ] as const)('the user wrote out the full path of the %s: completed, no warning', async (_name, folder) => {
      const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in ${folder()}`);
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual([]);
      expect(failureNotes()).toEqual([task]);
      expect(stored).toEqual(['completed']);
    });

    it('a file asked for in two folders and saved in one still misses the other', async () => {
      const [task] = await askInBackground('Total the sales, then save north/totals.xlsx and south/totals.xlsx.');
      await deliver(task, join(workspace, 'north', 'totals.xlsx'));
      await finish(task, 'completed', 'no_output');
      expect(visibleReplies()).toEqual(['- south/totals.xlsx · not verified']);
      expect(stored).toEqual(['error']);
    });
  });

  describe('the user gives only the file name, and the task saves the file in a folder', () => {
    const IN_FOLDER = `reports/${SUMMARY_FILE}`;
    const list = (...files: string[]): RequestedOutputs[] => files.length ? [{ outputs: files.map((file) => ({ format: 'xlsx', file })), inputs: [] }] : [];
    const NAMED_FOLDER = `Total the sales by region and save ${SUMMARY_FILE} in the reports folder.`;
    const requests = {
      'folder in words': NAMED_FOLDER,
      'folder in words, Chinese': `按区域汇总销售额，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
      'no folder': `Total the sales by region and save ${SUMMARY_FILE}.`,
      'no folder, Chinese': `按区域汇总销售额，另存为 ${SUMMARY_FILE}。`,
    };
    const lists = { 'lists the folder path': list(IN_FOLDER), 'lists the bare name': list(SUMMARY_FILE), 'has no list': list() };
    const failures = ['no_output', 'model_error'] as const;
    const expectDelivered = (task: string) => {
      expect(stored).toEqual(['completed']);
      expect(broadcastStatuses()).toEqual(['completed']);
      expect(visibleReplies()).toEqual([]);
      expect(failureNotes()).toEqual([task]);
    };
    const expectFailed = (...warned: string[]) => {
      expect(stored).toEqual(['error']);
      expect(broadcastStatuses()).toEqual(['error']);
      expect(visibleReplies().join('\n')).toBe(warned.map((file) => `- ${file} · not verified`).join('\n'));
    };

    it.each(Object.entries(requests).flatMap(([wording, request]) => Object.entries(lists).flatMap(([listing, contracts]) =>
      failures.map((report) => ({ wording, listing, report, request, contracts })))),
    )('delivered: $wording, the task $listing, $report report', async ({ request, contracts, report }) => {
      const [task] = await askInBackground(request, 1, contracts);
      await deliver(task, join(workspace, IN_FOLDER));
      await finish(task, 'completed', report);
      expectDelivered(task);
    });

    it.each([
      ['another folder of the project', NAMED_FOLDER],
      ['another folder of the project, in Chinese', `按区域汇总销售额，在报表文件夹里另存为 ${SUMMARY_FILE}。`],
      ['another folder whose name contains this one', `Total the sales by region and save ${SUMMARY_FILE} in the final-drafts folder.`],
      ['no folder', `Total the sales by region and save ${SUMMARY_FILE}.`],
      ['that folder, but only in words', `Total the sales by region and save ${SUMMARY_FILE} in the drafts folder.`],
    ])('the user named %s, and the only file the task recorded is in drafts: delivered', async (_name, request) => {
      const [task] = await askInBackground(request);
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expectDelivered(task);
    });

    it.each([
      ['is not there', async () => undefined],
      ['is only in the project folder', saveSummary],
      ['is empty', async () => { await mkdir(join(workspace, 'reports')); await writeFile(join(workspace, IN_FOLDER), ''); }],
      ['is older than the request', async () => {
        await mkdir(join(workspace, 'reports'));
        await writeFile(join(workspace, IN_FOLDER), 'totals');
        await utimes(join(workspace, IN_FOLDER), 1, 1);
      }],
    ])('the file at the listed path %s: stays failed', async (_name, leaveFile) => {
      const [task] = await askInBackground(NAMED_FOLDER, 1, list(IN_FOLDER));
      await leaveFile();
      await finish(task, 'completed', 'model_error');
      expectFailed(SUMMARY_FILE);
    });

    it.each([
      ['the task lists both', list(IN_FOLDER, `drafts/${SUMMARY_FILE}`), [IN_FOLDER, `drafts/${SUMMARY_FILE}`]],
      ['the task lists the bare name', list(SUMMARY_FILE), [SUMMARY_FILE]],
      ['the task has no list', list(), [SUMMARY_FILE]],
    ])('two files of that name, %s: stays failed', async (_name, contracts, warned) => {
      const [task] = await askInBackground(NAMED_FOLDER, 1, contracts);
      await deliver(task, join(workspace, IN_FOLDER));
      await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
      await finish(task, 'completed', 'model_error');
      expectFailed(...warned);
    });

    it.each(['no_output', 'model_error'] as const)('a task that failed stays failed although it saved the file, %s report', async (report) => {
      const [task] = await askInBackground(NAMED_FOLDER, 1, list(IN_FOLDER));
      await deliver(task, join(workspace, IN_FOLDER));
      await finish(task, 'failed', report);
      expectFailed(IN_FOLDER);
    });

    it.each([
      ['written in the request', 'Read data/totals.xlsx, then save totals.xlsx in the reports folder.', list('totals.xlsx')],
      ['listed by the task', 'Total the sales and save totals.xlsx.', [{ outputs: [{ format: 'xlsx', file: 'totals.xlsx' }], inputs: ['data/totals.xlsx'] }]],
    ])('an input of that name, %s, is not the new file: stays failed', async (_name, request, contracts) => {
      const [task] = await askInBackground(request, 1, contracts);
      await deliver(task, join(workspace, 'data/totals.xlsx'));
      await finish(task, 'completed', 'model_error');
      expectFailed('totals.xlsx');
    });

    it.each([
      ['an input written as a path', '读取data/orders.csv，按区域汇总，在 reports 文件夹里另存为 region-summary.xlsx。', list(IN_FOLDER)],
      ['a file the task edits in place', `Add a total row to ${SUMMARY_FILE}.`, [{ outputs: [{ format: 'xlsx', file: SUMMARY_FILE, edit: true as const }], inputs: [SUMMARY_FILE] }]],
      ['"save it to" with the name first', `Total the sales by region, then save ${SUMMARY_FILE} to the reports folder.`, list(SUMMARY_FILE)],
    ])('%s does not hide the delivered file', async (_name, request, contracts) => {
      await mkdir(join(workspace, 'data'));
      await writeFile(join(workspace, 'data/orders.csv'), 'orders');
      const [task] = await askInBackground(request, 1, contracts);
      await deliver(task, join(workspace, IN_FOLDER));
      await finish(task, 'completed', 'model_error');
      expectDelivered(task);
    });

    describe('two tasks share the request, and the last report fails', () => {
      const request = 'Total the sales, then save a.xlsx and b.xlsx in the reports folder.';
      const shares = [...list('reports/a.xlsx'), ...list('reports/b.xlsx')];
      const finishBoth = async (contracts: RequestedOutputs[], report: Report, savedByFirst: string[], afterFirst = async () => {}) => {
        const [first, second] = await askInBackground(request, 2, contracts);
        for (const file of savedByFirst) await deliver(first, join(workspace, file));
        await finish(first, 'completed', 'replied');
        await afterFirst();
        await deliver(second, join(workspace, 'reports/b.xlsx'));
        await finish(second, 'completed', report);
      };

      it.each([['with lists', shares], ['without lists', []]].flatMap(([name, contracts]) => failures.map((report) => ({ name, contracts, report }))),
      )('both files are there, $name: completed after a $report report', async ({ contracts, report }) => {
        await finishBoth(contracts as RequestedOutputs[], report, ['reports/a.xlsx']);
        expect(stored.at(-1)).toBe('completed');
        expect(broadcastStatuses().at(-1)).toBe('completed');
        expect(visibleReplies()).toEqual(['The regional totals are saved.']);
        expect(failureNotes()).toHaveLength(1);
      });

      it.each([
        ['was never saved', [], undefined],
        ['is gone again', ['reports/a.xlsx'], () => rm(join(workspace, 'reports/a.xlsx'))],
        ['was saved in two places', ['reports/a.xlsx', 'drafts/a.xlsx'], undefined],
      ])('the file of the first task %s: stays failed', async (_name, saved, afterFirst) => {
        await finishBoth(shares, 'model_error', saved, afterFirst);
        expect(stored.at(-1)).toBe('error');
        expect(broadcastStatuses().at(-1)).toBe('error');
      });
    });

    describe('a task of another request saved a file of that name', () => {
      const request = 'Total the sales, then save a.xlsx and b.xlsx in the reports folder.';
      /** Requests are dated one second back, see askInBackground. */
      const nextRequest = () => new Promise((done) => { setTimeout(done, 1_010); });

      it.each([
        ['later', async (work: (id: string) => Promise<void>) => {
          const [own] = await askInBackground(request);
          await nextRequest();
          const [other] = await askInBackground('Total last year and save a.xlsx in the other folder.');
          await work(other);
          return own;
        }],
        ['earlier', async (work: (id: string) => Promise<void>) => {
          const [other] = await askInBackground('Total last year and save a.xlsx in the other folder.');
          await nextRequest();
          const [own] = await askInBackground(request);
          await work(other);
          return own;
        }],
      ])('the %s one does not make up for the missing file: stays failed', async (_name, start) => {
        const own = await start(async (other) => {
          await deliver(other, join(workspace, 'other/a.xlsx'));
          await finish(other, 'completed', 'replied');
        });
        await deliver(own, join(workspace, 'reports/b.xlsx'));
        await finish(own, 'completed', 'model_error');
        expect(visibleReplies()).toEqual(['The regional totals are saved.', '- a.xlsx · not verified']);
        expect(failureNotes()).toEqual([own]);
        expect(stored.at(-1)).toBe('error');
      });

      it.each([
        // Worst case: the file dates from the very millisecond in which the other task ended.
        ['and this task saved nothing', (_own: string, file: string) => {
          const endedAt = messages.findLast(({ metadata }) => metadata?.backgroundTaskResult)?.timestamp ?? 0;
          return utimes(file, endedAt / 1_000, (endedAt + 0.7) / 1_000);
        }, 'error'],
        ['but this task saved it too', (own: string, file: string) => deliver(own, file), 'completed'],
        ['and this task changed it since, without a record', async (_own: string, file: string) => { await nextRequest(); await writeFile(file, 'more totals'); }, 'completed'],
      ])('a later one saved to the same path, %s', async (_name, work, status) => {
        const file = join(workspace, 'reports/total.xlsx');
        const [own] = await askInBackground('Total this year and save reports/total.xlsx.');
        await nextRequest();
        const [other] = await askInBackground('Total last year and save reports/total.xlsx.');
        await deliver(other, file);
        await finish(other, 'completed', 'replied');
        await work(own, file);
        await finish(own, 'completed', 'model_error');
        expect(failureNotes()).toEqual([own]);
        expect(stored.at(-1)).toBe(status);
        expect(broadcastStatuses().at(-1)).toBe(status);
      });

      it('one that still runs does not hide the missing file', async () => {
        const [own] = await askInBackground(request, 1, list('reports/b.xlsx'));
        await nextRequest();
        await askInBackground('Total last year and save a.xlsx in the other folder.');
        await deliver(own, join(workspace, 'reports/b.xlsx'));
        await finish(own, 'completed', 'model_error');
        expect(failureNotes()).toEqual([own]);
        expect(stored).toEqual(['error']);
      });
    });

    it('the project folder is gone: stays failed', async () => {
      const [task] = await askInBackground(NAMED_FOLDER, 1, list(IN_FOLDER));
      await deliver(task, join(workspace, IN_FOLDER));
      await rm(workspace, { recursive: true });
      await finish(task, 'completed', 'model_error');
      expectFailed(IN_FOLDER);
    });

    it('words with a slash are not a folder: completed, no warning', async () => {
      const [task] = await askInBackground(`Compare Q1/Q2 by region and save ${SUMMARY_FILE}.`, 1, list(IN_FOLDER));
      await deliver(task, join(workspace, IN_FOLDER));
      await finish(task, 'completed', 'model_error');
      expectDelivered(task);
    });

    describe('the request has a slash that is not the place for the file', () => {
      beforeEach(async () => {
        await mkdir(join(workspace, 'data'));
        await writeFile(join(workspace, 'data/sales.xlsx'), 'sales');
      });
      const wordings = {
        'words, Chinese': `按区域/产品汇总销售额，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'a date': `汇总 2026/12 的销售额，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'a unit': `按区域汇总销售额（元/吨），在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'a folder to read, Chinese': `汇总 data/ 里的销售表，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'and/or': `Total the sales by region and/or product and save ${SUMMARY_FILE} in the reports folder.`,
        'quarters': `Compare Q1/Q2 by region and save ${SUMMARY_FILE} in the reports folder.`,
        'a folder to read': `Total the sales in data/ and save ${SUMMARY_FILE} in the reports folder.`,
        'a folder to read, right behind the verb': `用data/里的销售表生成 ${SUMMARY_FILE}，放在 reports 文件夹。`,
        'a folder that holds the sales': `The sales are stored in data/. Total them and save ${SUMMARY_FILE} in the reports folder.`,
        'a folder that holds the sales, Chinese': `销售表放在 data/ 里，按区域汇总，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'a file name that comes after the folder to read': `Save the sales in data/ as ${SUMMARY_FILE} in the reports folder.`,
        'a folder to stay out of': `不要放到 data/，在 reports 文件夹里另存为 ${SUMMARY_FILE}。`,
        'a unit behind the file name': `Save ${SUMMARY_FILE} in USD/ton in the reports folder.`,
        'a folder with a template': `Save ${SUMMARY_FILE} like the layout in data/, in the reports folder.`,
        'shorthand': `Save ${SUMMARY_FILE} w/ totals by region in the reports folder.`,
      };
      const rows = Object.entries(wordings).flatMap(([wording, request]) => Object.entries({ 'lists the folder path': list(IN_FOLDER), 'has no list': list() })
        .flatMap(([listing, contracts]) => failures.map((report) => ({ wording, listing, report, request, contracts }))));

      it.each(rows)('$wording, the task $listing, $report report: delivered', async ({ request, contracts, report }) => {
        const [task] = await askInBackground(request, 1, contracts);
        await deliver(task, join(workspace, IN_FOLDER));
        await finish(task, 'completed', report);
        expectDelivered(task);
      });

      it.each([
        ['a folder to read and a folder to save in', `Total the sales in data/ and save ${SUMMARY_FILE} in reports/.`],
        ['a folder to read and a folder to save in, Chinese', `汇总 data/ 里的销售表，在 reports/ 里另存为 ${SUMMARY_FILE}。`],
        ['a folder of two parts', `Compare Q1/Q2 and save ${SUMMARY_FILE} in reports/2026.`],
        ['a folder run into the Chinese text', `汇总data/里的销售表，存到reports/里，另存为 ${SUMMARY_FILE}。`],
        ['a folder in a sentence of its own', `Total the sales in data/ and save ${SUMMARY_FILE}. Put it in reports/.`],
        ['a folder that does not exist yet, in an unclear wording', `Save the totals by region in reports/ as ${SUMMARY_FILE}.`],
      ].flatMap(([name, request]) => Object.entries({ ...lists, 'lists where it saved it': list(`drafts/${SUMMARY_FILE}`) })
        .flatMap(([listing, contracts]) => failures.map((report) => ({ name, request, listing, contracts, report })))),
      )('$name, but the file is in drafts and the task $listing, $report report: stays failed', async ({ request, contracts, report }) => {
        const [task] = await askInBackground(request, 1, contracts);
        await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
        await finish(task, 'completed', report);
        expect(stored).toEqual(['error']);
        expect(broadcastStatuses()).toEqual(['error']);
        expect(visibleReplies().join('\n')).toMatch(/region-summary\.xlsx · (?:not verified|未核实)/);
        expect(failureNotes()).toEqual([task]);
      });

      it.each([
        ['a folder that already holds older reports is still the place', 'last-year.xlsx', 'drafts', 'orders.csv', false],
        ['a folder that holds the input is not the place', 'orders.csv', 'drafts', 'reports/orders.csv', true],
        ['a folder that holds the input, listed by its bare name, is not the place', 'orders.csv', 'drafts', 'orders.csv', true],
      ])('"save the totals in reports/ as": %s', async (_name, inFolder, savedIn, input, delivered) => {
        await mkdir(join(workspace, 'reports'));
        await writeFile(join(workspace, 'reports', inFolder), 'older');
        if (!delivered) await writeFile(join(workspace, input), 'orders');
        const contract = { ...list(`${savedIn}/${SUMMARY_FILE}`)[0], inputs: [input] };
        const [task] = await askInBackground(`Save the totals by region in reports/ as ${SUMMARY_FILE}.`, 1, [contract]);
        await deliver(task, join(workspace, savedIn, SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        if (delivered) expectDelivered(task);
        else expectFailed(`${savedIn}/${SUMMARY_FILE}`);
      });
    });

    describe('the user writes the place out as a path', () => {
      let outside: string;
      beforeEach(async () => { outside = await mkdtemp(join(tmpdir(), 'delivered-path-')); });
      afterEach(() => rm(outside, { recursive: true, force: true }));
      const places = [
        ['a file in a project folder', () => IN_FOLDER, () => join(workspace, IN_FOLDER)],
        ['a project folder', () => `${SUMMARY_FILE} in reports/`, () => join(workspace, IN_FOLDER)],
        ['a file outside the project', () => join(outside, SUMMARY_FILE), () => join(outside, SUMMARY_FILE)],
        ['a file next to the project', () => `../${basename(outside)}/${SUMMARY_FILE}`, () => join(outside, SUMMARY_FILE)],
        ['a folder outside the project', () => `${SUMMARY_FILE} in ${outside}.`, () => join(outside, SUMMARY_FILE)],
      ] as const;

      it.each(places.flatMap(([name, wish, place]) => failures.map((report) => ({ name, wish, place, report }))),
      )('$name, and the file is there: delivered, $report report', async ({ wish, place, report }) => {
        const [task] = await askInBackground(`Total the sales by region and save ${wish()}`);
        await deliver(task, place());
        await finish(task, 'completed', report);
        expectDelivered(task);
      });

      it.each([
        ...places.map(([name, wish]) => [name, wish] as const),
        ['a file in the home folder', () => `~/no-such-folder-here/${SUMMARY_FILE}`] as const,
      ].flatMap(([name, wish]) => Object.entries({ ...lists, 'lists where it saved it': list(`drafts/${SUMMARY_FILE}`) })
        .map(([listing, contracts]) => ({ name, wish, listing, contracts }))),
      )('$name, but the file is in drafts and the task $listing: stays failed', async ({ wish, contracts }) => {
        const [task] = await askInBackground(`Total the sales by region and save ${wish()}`, 1, contracts);
        await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        expect(stored).toEqual(['error']);
        expect(broadcastStatuses()).toEqual(['error']);
        expect(failureNotes()).toEqual([task]);
      });

      it('a project folder, but the file is in the project root: stays failed', async () => {
        const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in reports/`);
        await deliver(task, join(workspace, SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        expectFailed(SUMMARY_FILE);
      });

      it.each([
        ['both files belong in the folder, and one is missing', 'Save a.xlsx and b.xlsx in reports/', ['reports/a.xlsx'], ['b.xlsx']],
        ['each file has its own folder, and both are there', 'Save a.xlsx in north/ and b.xlsx in south/', ['north/a.xlsx', 'south/b.xlsx'], []],
        ['each file has its own folder, and one is in the wrong one', 'Save a.xlsx in north/ and b.xlsx in south/', ['north/a.xlsx', 'north/b.xlsx'], ['b.xlsx']],
        ['another file is wished for without a folder', 'Create report.pdf and save a.xlsx in reports/', ['reports/a.xlsx', 'report.pdf'], []],
        ['a file is wished for behind the folder', 'Save a.xlsx. Put it in reports/. Also create b.xlsx.', ['reports/a.xlsx', 'b.xlsx'], []],
        ['the folder is for all of them', 'Save a.xlsx. Then save b.xlsx. Put them in reports/', ['reports/a.xlsx', 'b.xlsx'], ['b.xlsx']],
        ['the file belongs in two folders, and is in one', 'Save a.xlsx in north/ and south/', ['north/a.xlsx'], ['a.xlsx']],
        ['the file belongs in two folders, and is in both', 'Save a.xlsx in north/ and south/', ['north/a.xlsx', 'south/a.xlsx'], []],
        ['the file belongs in two folders, one behind the other', 'Save a.xlsx in north/ and save a.xlsx in south/', ['south/a.xlsx'], ['a.xlsx']],
        ['the file may go to either folder', 'Save a.xlsx in north/ or south/', ['south/a.xlsx'], []],
        ['the file is moved on', 'Save a.xlsx in drafts/, then move a.xlsx to reports/', ['reports/a.xlsx'], []],
        ['two files, two folders', 'Save a.xlsx and b.xlsx in north/ and south/', ['north/a.xlsx', 'south/b.xlsx'], []],
        ['the folder is only for the first file', 'Save a.xlsx in reports/ and b.xlsx in the project folder.', ['reports/a.xlsx', 'b.xlsx'], []],
      ])('%s', async (_name, request, saved, missing) => {
        const [task] = await askInBackground(request);
        for (const file of saved) await deliver(task, join(workspace, file));
        await finish(task, 'completed', 'model_error');
        if (missing.length > 0) expectFailed(...missing);
        else expectDelivered(task);
      });

      it.each([
        ['in quotes', (folder: string) => `"${folder}"`],
        ['without quotes', (folder: string) => folder],
      ])('a folder with spaces in its name, %s: delivered', async (_name, write) => {
        const folder = join(outside, 'Sales Reports 2026');
        const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in ${write(folder)}`);
        await deliver(task, join(folder, SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        expectDelivered(task);
      });

      it('the folder is the open project folder itself: delivered', async () => {
        const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE} in ${basename(workspace)}/`);
        await deliver(task, join(workspace, SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        expectDelivered(task);
      });

      it.each([
        ['"save them to"', 'Save a.xlsx and b.xlsx to reports/'],
        ['the Chinese 把…存到', '把 a.xlsx 和 b.xlsx 存到 reports/ 里。'],
      ].flatMap(([name, request]) => failures.map((report) => ({ name, request, report }))),
      )('$name reads like an input to the parser, but the last file is still missing: stays failed, $report report', async ({ request, report }) => {
        const [task] = await askInBackground(request);
        await deliver(task, join(workspace, 'reports/a.xlsx'));
        await finish(task, 'completed', report);
        expect(stored).toEqual(['error']);
        expect(broadcastStatuses()).toEqual(['error']);
        expect(failureNotes()).toEqual([task]);
      });

      it.each([
        ['and nothing was saved', async () => undefined],
        ['and the file was saved elsewhere', (task: string) => deliver(task, join(workspace, 'other.xlsx'))],
      ])('an old file outside the project is to be replaced, %s: stays failed', async (_name, work) => {
        await writeFile(join(outside, SUMMARY_FILE), 'last month');
        await utimes(join(outside, SUMMARY_FILE), 1, 1);
        const [task] = await askInBackground(`Total the sales by region and save ${join(outside, SUMMARY_FILE)}`);
        await work(task);
        await finish(task, 'completed', 'model_error');
        expect(stored).toEqual(['error']);
      });

      it('an older file outside the project is not taken for the new one', async () => {
        await writeFile(join(outside, SUMMARY_FILE), 'last month');
        await utimes(join(outside, SUMMARY_FILE), 1, 1);
        const [task] = await askInBackground(`Total the sales by region and save ${join(outside, SUMMARY_FILE)}`);
        await deliver(task, join(workspace, 'drafts', SUMMARY_FILE));
        await finish(task, 'completed', 'model_error');
        expect(stored).toEqual(['error']);
      });

      it('a file outside the project that is only read is not missing', async () => {
        await writeFile(join(outside, 'sales.xlsx'), 'sales');
        await utimes(join(outside, 'sales.xlsx'), 1, 1);
        const [task] = await askInBackground(`${join(outside, 'sales.xlsx')}: total by region, save ${SUMMARY_FILE}.`, 1, list(IN_FOLDER));
        await deliver(task, join(workspace, IN_FOLDER));
        await finish(task, 'completed', 'model_error');
        expectDelivered(task);
      });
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

    it('inputs are not taken for missing files', async () => {
      const [task] = await askInBackground(`Read sales.xlsx, then save ${SUMMARY_FILE}.`, 1, [contract(SUMMARY_FILE)]);
      await deliver(task, join(workspace, SUMMARY_FILE));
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

    it('a file the task lists is missing, and the request only reads one of that name: stays failed', async () => {
      await save('data/totals.xlsx', true);
      const [task] = await askInBackground('读取 data/totals.xlsx，把 totals.xlsx 保存到项目里。', 1, [slots(['totals.xlsx'], ['data/totals.xlsx'])]);
      await finish(task, 'completed', 'model_error');
      expect(stored).toEqual(['error']);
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
      expect(stored).toEqual(['error']);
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

  describe('the task lists its input in other words than the request', () => {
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

  it('a task that took no real action stays failed when the report hits a model error', async () => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await saveSummary();
    await finish(task, 'completed', 'model_error', `${SESSION_TASK_UNVERIFIED_REPORT_LEAD.en} Regional totals saved.`);
    expect(stored).toEqual(['error']);
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
  });

  it('a task that took no real action keeps the warning', async () => {
    const [task] = await askInBackground(`Total the sales by region and save ${SUMMARY_FILE}.`);
    await saveSummary();
    await finish(task, 'completed', 'no_output', `${SESSION_TASK_UNVERIFIED_REPORT_LEAD.en} Regional totals saved.`);
    expect(visibleReplies()).toEqual([`- ${SUMMARY_FILE} · not verified`]);
    expect(stored).toEqual(['error']);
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
