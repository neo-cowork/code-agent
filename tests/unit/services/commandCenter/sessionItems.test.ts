import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { registerCaptureHandlers } from '../../../../src/host/ipc/capture.ipc';
import { registerLibraryHandlers } from '../../../../src/host/ipc/library.ipc';
import { registerWorkspaceHandlers } from '../../../../src/host/ipc/workspace.ipc';
import { IPC_DOMAINS, type IPCResponse } from '../../../../src/shared/ipc';
import type { AgentEvent } from '../../../../src/shared/contract';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import { FileCheckpointService } from '../../../../src/host/services/checkpoint/fileCheckpointService';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { withRecoveredRunUserRuleContext } from '../../../../src/host/permissions/runPolicySnapshot';
import { ProjectRepository } from '../../../../src/host/services/core/repositories/ProjectRepository';
import { getProjectService } from '../../../../src/host/services/project/projectService';
import { workspacePathIdentity } from '../../../../src/host/runtime/workspaceScope';
import { TaskManager } from '../../../../src/host/task/TaskManager';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { recoverDelegatedUserRuleContext } from '../../../../src/host/services/commandCenter/sessionCommandTaskMarker';
import { SessionCommandCenter, type SessionCommandTask, type SpawnSessionTaskInput } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { projectSessionCommandTask } from '../../../../src/host/services/commandCenter/sessionCommandTaskProjection';
import { recoverInterruptedSessionCommandTasks } from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { checkItemPreview, recordChatRevision, SessionItemService } from '../../../../src/host/services/commandCenter/sessionItems';
import { recordWebChatRevision } from '../../../../src/host/services/commandCenter/chatTurnRevision';
import { bindRequestedOutputs } from '../../../../src/host/task/requestedOutputSlots';
import { sessionItems } from '../../../../src/renderer/i18n/sessionItems';
import { inlineHtmlAssets } from '../../../../src/renderer/utils/inlineHtmlAssets';
import { resolveWrittenFileArtifactRole } from '../../../../src/shared/contract/artifactRoleRegistry';
import { ITEM_COPY_MAX_BYTES, ITEM_VERSION_DIRECTORY } from '../../../../src/shared/constants/itemVersions';

vi.unmock('better-sqlite3');
const harness = vi.hoisted(() => ({ database: {} as unknown, owner: 'owner',
  turn: async (_emit: (event: AgentEvent) => Promise<void>) => undefined as unknown }));
vi.mock('../../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    setSessionId = vi.fn();
    setMessages = vi.fn();
    setWorkingDirectory = vi.fn();
    constructor(private config: { onEvent: (event: AgentEvent) => Promise<void> }) {}
    sendMessage = () => harness.turn(this.config.onEvent);
    resumeExistingDurableRun = () => harness.turn(this.config.onEvent);
  },
}));
vi.mock('../../../../src/host/services/core/databaseService', async original => ({
  ...await original<object>(), getDatabase: () => harness.database,
}));
vi.mock('../../../../src/host/services/core', async original => ({
  ...await original<object>(), getDatabase: () => harness.database,
}));
vi.mock('../../../../src/host/services/auth/authService', async original => ({
  ...await original<object>(), getAuthService: () => ({ getCurrentUser: () => ({ id: harness.owner }) }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: vi.fn().mockResolvedValue(undefined),
    getMessages: async (id: string) => new SessionRepository(db).getMessages(id) }),
}));

const sessionId = 'brief-session';
let dir: string;
let db: Database.Database;
let center: SessionCommandCenter;
let manager: EventEmitter;
let observe: (sessionId: string, event: AgentEvent, taskId?: string) => void;
let service: SessionItemService;
const pending = vi.fn(() => false);
const stop = vi.fn(async () => true);
const list = () => service.list(sessionId);
const first = () => list()[0];
const decision = () => ({ itemId: first().id, sessionId, expectedVersion: first().version });
const file = () => join(dir, 'brief.md');
function open() {
  db = new Database(join(dir, 'test.db'));
  applyTestSessionSchema(db);
  const repo = new SessionRepository(db);
  harness.database = { isReady: true, getDb: () => db, getSessionTasks: repo.getSessionTasks.bind(repo),
    getOwnedSessionRow: repo.getOwnedSessionRow.bind(repo), getSession: repo.getSession.bind(repo),
    getProjectRepo: () => new ProjectRepository(db) };
  return repo;
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'item-')));
  vi.stubEnv('CODE_AGENT_DATA_DIR', join(dir, 'data'));
  harness.owner = 'owner';
  const repo = open();
  repo.createSession({ id: sessionId, title: 'Brief', userId: 'owner', status: 'idle',
    modelConfig: { provider: 'test', model: 'test' }, createdAt: 1, updatedAt: 1 });
  db.prepare('UPDATE sessions SET working_directory=?').run(dir);
  repo.addMessage(sessionId, { id: 'source', role: 'user', content: 'Make a short brief', timestamp: 2 });
  manager = Object.assign(new EventEmitter(), { startBackgroundTask: vi.fn(() => new Promise(() => undefined)),
    getSessionState: () => ({ status: 'idle' }), hasActivePrimaryRun: () => false,
    observeAgentEvents: (listener: typeof observe) => { observe = listener; return () => undefined; } });
  center = new SessionCommandCenter(manager as unknown as TaskManager, {
    projectTerminalResult: vi.fn().mockResolvedValue(undefined), wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
  });
  service = new SessionItemService(pending, stop);
});

afterEach(() => {
  center.dispose();
  resetBackgroundTaskLedgerForTest();
  db.close();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function spawn(submissionKey: string, laneKey = 'brief', output = true, appendix = false, input: Partial<SpawnSessionTaskInput> = {}) {
  const outputs = [{ file: 'brief.md', format: 'md' }];
  if (appendix) outputs.push({ file: 'appendix.md', format: 'md' });
  const result = await center.spawn({
    sessionId, laneKey, submissionKey, title: 'Brief', shortName: 'Brief', prompt: 'Prepare the brief',
    approvalQuoteMessageId: 'source',
    workspaceScope: createWorkspaceScope('project', [{ sourceId: 'main', role: 'primary', access: 'read_write', path: dir }]),
    options: {
      mode: 'normal',
      requestedOutputs: output ? { outputs, inputs: [] } : undefined,
    },
    ...input,
  });
  if (result.outcome === 'requires_choice') throw new Error('unexpected admission');
  return result.task;
}

async function settle(task: SessionCommandTask, type = 'task_completed', extra = {}) {
  manager.emit(type, { type, sessionId, data: { taskId: task.id, conclusion: 'Report prepared.', ...extra } });
  await new Promise(resolve => setImmediate(resolve));
}

async function deliver(submission: string) {
  const task = await spawn(submission);
  writeFileSync(file(), submission);
  await settle(task);
  return task;
}

it('① one lane retains both versions after reopen and starts fresh after user completion', async () => {
  await settle(await spawn('lookup', 'search', false));
  expect(list()).toHaveLength(0);
  await deliver('one');
  await deliver('two');
  expect(list()).toHaveLength(1);
  db.close();
  open();
  expect(first()).toMatchObject({ status: 'delivered', sourceId: 'source', sourceText: 'Make a short brief' });
  expect(first().versions.map(v => readFileSync(v.files[0].copy ?? '', 'utf8'))).toEqual(['two', 'one']);
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'ok' });
  await deliver('three');
  expect(list().map(i => i.status).sort()).toEqual(['delivered', 'done']);
});

it('keeps one card when the model describes the format instead of naming an extension', async () => {
  // Real-run session B: `format` held a sentence and `file` named the document. Only the workspace differs here.
  const brief = join(dir, 'v2', 'brief.md');
  const binding = () => bindRequestedOutputs({ outputs: [
    { edit: false, file: brief, format: 'markdown one-page manager brief' },
  ] });
  const task = await spawn('described', 'brief', false, false, { options: { mode: 'normal', requestedOutputs: binding() } });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'working', expected: [brief] });
  mkdirSync(join(dir, 'v2'));
  writeFileSync(brief, 'half');
  // The runtime reports a partial result as task_error carrying the outcome.
  await settle(task, 'task_error', { error: 'unavailable', outcome: { status: 'partial' } });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial' });
  expect(first().versions).toHaveLength(0);
  writeFileSync(brief, 'whole');
  await settle(await spawn('revision', 'brief', false, false, { options: { mode: 'normal', requestedOutputs: binding() } }));
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', expected: [brief] });
  expect(first().versions.map(version => [version.source, readFileSync(version.files[0].copy ?? '', 'utf8')]))
    .toEqual([['run', 'whole']]);
});

// The run's own successful Write of a file, as the task sees it before it settles.
function ownWrite(task: SessionCommandTask, fileName: string) {
  const target = join(dir, fileName);
  observe!(sessionId, { type: 'tool_call_start', sessionId, data: { id: fileName, name: 'Write', arguments: { file_path: target } } } as AgentEvent, task.id);
  observe!(sessionId, { type: 'tool_call_end', sessionId, data: { toolCallId: fileName, success: true, metadata: { artifact: {
    kind: 'text', role: resolveWrittenFileArtifactRole(target), sourceTool: 'Write', createdAt: new Date().toISOString(), name: fileName, path: target, mimeType: 'text/markdown',
  } } } } as AgentEvent, task.id);
  return target;
}

it('opens the card when a first run fails its check after writing the document without declaring it', async () => {
  // Real-run session v3: no outputs, brief.md written, then the finished-file check failed the run.
  const task = await spawn('undeclared', 'brief', false);
  writeFileSync(file(), 'draft');
  const brief = ownWrite(task, 'brief.md');
  expect(list()).toHaveLength(0);
  await settle(task, 'task_error', { error: 'The deliverable file did not pass the final check.', verdict: 'deliverable_incomplete', outcome: { status: 'partial' } });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial', expected: [brief] });
  expect(first().versions).toHaveLength(0);
  // The same lane finishes the job: still one item, now delivered with one version.
  const revision = await spawn('revision', 'brief', false);
  writeFileSync(file(), 'whole');
  ownWrite(revision, 'brief.md');
  await settle(revision);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', expected: [brief] });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['whole']);
});

it('opens the card when the failed run reaches the ledger as a plain write receipt', async () => {
  // What production showed for session v3: the written file is carried only as the run's own receipt, kept as material.
  const task = await spawn('receipt-only', 'brief', false);
  writeFileSync(file(), 'draft');
  projectSessionCommandTask({ ...task, status: 'failed', outcome: { status: 'partial' },
    deliverableArtifacts: [{ path: file(), label: 'brief.md', kind: 'document', role: 'material', sourceTool: 'Write' }] }, true);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial', expected: [file()] });
  expect(first().versions).toHaveLength(0);
});

it('keeps no card for a failed first run that wrote no file or only working files', async () => {
  const lookup = await spawn('lookup-failed', 'search', false);
  await settle(lookup, 'task_error', { error: 'unavailable', outcome: { status: 'partial' } });
  expect(list()).toHaveLength(0);
  const script = await spawn('script-only', 'tools', false);
  writeFileSync(join(dir, 'build.mjs'), 'export {};');
  ownWrite(script, 'build.mjs');
  projectSessionCommandTask({ ...script, id: 'receipt', submissionKey: 'receipt', status: 'failed', outcome: { status: 'failed' },
    deliverableArtifacts: [{ path: join(dir, 'build.mjs'), label: 'build.mjs', kind: 'code', role: 'material', sourceTool: 'Write' }] }, true);
  expect(list()).toHaveLength(0);
  await settle(script, 'task_error', { error: 'unavailable', outcome: { status: 'failed' } });
  expect(list()).toHaveLength(0);
});

it('keeps the item waiting when a run declares a format and returns text alone', async () => {
  const slot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'md' }] }) };
  await settle(await spawn('format-only', 'brief', false, false, { options: slot }));
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.md' });
  expect(first().versions).toHaveLength(0);
  // The same lane writes the document: the slot keeps that file.
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'guide.md'), 'guide');
  const revision = await spawn('revision', 'brief', false, false, { options: slot });
  const guide = ownWrite(revision, 'docs/guide.md');
  await settle(revision);
  expect(first()).toMatchObject({ status: 'delivered', expected: [guide] });
  expect(first().versions.map(version => [version.source, readFileSync(version.files[0].copy ?? '', 'utf8')]))
    .toEqual([['run', 'guide']]);
});

it.each([
  ['markdown', 'brief.md'], ['image', 'cover.png'], ['html', 'page.htm'], ['jpg', 'photo.jpeg'], ['ppt', 'deck.pptx'],
  ['.MARKDOWN', 'NOTES.MD'], ['word', 'memo.docx'], ['excel', 'sheet.xlsx'], ['powerpoint', 'slides.ppt'],
])('delivers a slot that only says %s when the run writes %s', async (format, fileName) => {
  const run = await spawn('alias', 'brief', false, false, {
    options: { mode: 'normal', requestedOutputs: bindRequestedOutputs({ outputs: [{ format }] }) } });
  writeFileSync(join(dir, fileName), 'body');
  const target = ownWrite(run, fileName);
  await settle(run);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', reason: null, missing: null, expected: [target] });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['body']);
});

it('revises an existing delivered item on the same lane with a format-only markdown slot', async () => {
  await deliver('first');
  expect(list()).toHaveLength(1);
  expect(first().versions).toHaveLength(1);
  const slot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'markdown' }] }) };
  const revision = await spawn('second', 'brief', false, false, { options: slot });
  writeFileSync(file(), 'second');
  ownWrite(revision, 'brief.md');
  await settle(revision);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['second', 'first']);
});

it('delivers an unrecognised format-only slot when a file is written', async () => {
  // Unrecognised format with a deliverable file -> delivered, 1 version.
  const custom = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'brief' }] }) };
  const customRun = await spawn('custom', 'lane-custom', false, false, { options: custom });
  const customTarget = join(dir, 'summary.md');
  writeFileSync(customTarget, 'custom-body');
  ownWrite(customRun, 'summary.md');
  await settle(customRun);
  const customItem = list().find(entry => entry.expected.includes(customTarget));
  expect(customItem).toMatchObject({ status: 'delivered', expected: [customTarget] });
  expect(customItem?.versions).toHaveLength(1);
  expect(readFileSync(customItem?.versions[0].files[0].copy ?? '', 'utf8')).toBe('custom-body');
});

it('keeps an unmet format-only slot waiting for text, a different format or one file of two', async () => {
  // Recognised markdown format with text-only answer -> needsYou, no version.
  const mdSlot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'markdown' }] }) };
  await settle(await spawn('md-text', 'lane-md-text', false, false, { options: mdSlot }));
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.markdown' });
  expect(first().versions).toHaveLength(0);

  // Recognised pdf format with only notes.md written -> still needsYou, no version.
  const pdfSlot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'pdf' }] }) };
  const pdfRun = await spawn('pdf-wrong', 'lane-pdf', false, false, { options: pdfSlot });
  writeFileSync(join(dir, 'notes.md'), 'wrong format');
  ownWrite(pdfRun, 'notes.md');
  await settle(pdfRun);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.pdf' });
  expect(first().versions).toHaveLength(0);

  // Multiple slots with one missing deliverable -> still needsYou, no version.
  const multi = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'markdown' }, { format: 'pdf' }] }) };
  const multiRun = await spawn('multi', 'lane-multi', false, false, { options: multi });
  writeFileSync(join(dir, 'only.md'), 'partial');
  ownWrite(multiRun, 'only.md');
  await settle(multiRun);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.pdf' });
  expect(first().versions).toHaveLength(0);

  // Named slot + unrecognised unnamed slot with only the named file written -> still needsYou.
  const mixed = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ file: 'brief.md', format: 'md' }, { format: 'summary' }] }) };
  const mixedRun = await spawn('mixed', 'lane-mixed', false, false, { options: mixed });
  writeFileSync(file(), 'only-named');
  ownWrite(mixedRun, 'brief.md');
  await settle(mixedRun);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.summary' });
  expect(first().versions).toHaveLength(0);
});

it.each([['json', 'data.json'], ['py', 'export.py']])('delivers a %s slot although that file type is otherwise working material', async (format, fileName) => {
  const slot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format }] }) };
  const failed = await spawn('half', 'data', false, false, { options: slot });
  writeFileSync(join(dir, fileName), 'half');
  const target = ownWrite(failed, fileName);
  await settle(failed, 'task_error', { error: 'unavailable', outcome: { status: 'partial' } });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial', expected: [target], versions: [] });
  const run = await spawn('whole', 'data', false, false, { options: slot });
  writeFileSync(target, 'whole');
  ownWrite(run, fileName);
  await settle(run);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', expected: [target] });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['whole']);
});

it.each([['note', 'job', 'delivered'], ['markdown', 'job', 'delivered'], ['note', 'job/tmp', 'needsYou']])('judges scratch folders for a %s slot inside the workspace only: %s', async (format, folder, status) => {
  // Real-run session m4: the workspace itself sat below a folder called tmp and the finished document was dropped.
  const root = join(dir, 'work', 'tmp', 'job');
  mkdirSync(join(root, 'tmp'), { recursive: true });
  db.prepare('UPDATE sessions SET working_directory=?').run(root);
  const run = await spawn('note', 'brief', false, false, {
    workspaceScope: createWorkspaceScope('project', [{ sourceId: 'main', role: 'primary', access: 'read_write', path: root }]),
    options: { mode: 'normal', requestedOutputs: bindRequestedOutputs({ outputs: [{ format }] }) } });
  const name = join('work', 'tmp', folder, 'summary.md');
  writeFileSync(join(dir, name), 'body');
  const target = ownWrite(run, name);
  await settle(run);
  expect(first()).toMatchObject({ status, expected: status === 'delivered' ? [target] : [] });
  expect(first().versions).toHaveLength(status === 'delivered' ? 1 : 0);
});

it('does not let a working file stand in for a document slot', async () => {
  for (const [index, format] of ['pdf', 'brief'].entries()) {
    const run = await spawn('script-' + index, 'lane-' + index, false, false, {
      options: { mode: 'normal', requestedOutputs: bindRequestedOutputs({ outputs: [{ format }] }) } });
    writeFileSync(join(dir, 'make.py'), 'print()');
    ownWrite(run, 'make.py');
    await settle(run);
    expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.' + format, versions: [] });
  }
});

it('keeps waiting for the missing format when a chat turn edits the file that was written', async () => {
  const run = await spawn('two formats', 'brief', false, false, {
    options: { mode: 'normal', requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'markdown' }, { format: 'pdf' }] }) } });
  writeFileSync(file(), 'only one');
  ownWrite(run, 'brief.md');
  await settle(run);
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.pdf', expected: [file()] });
  const at = run.createdAt + 100;
  db.prepare('INSERT INTO file_checkpoints(id,session_id,message_id,file_path,file_existed,created_at) VALUES(?,?,?,?,1,?)')
    .run('edit', sessionId, 'edit', file(), at);
  writeFileSync(file(), 'edited');
  recordChatRevision(sessionId, 'chat', at, at, ['edit']);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.pdf', versions: [] });
});

const declare = (...formats: string[]) => ({ options: { mode: 'normal' as const,
  requestedOutputs: bindRequestedOutputs({ outputs: formats.map(format => ({ format })) }) } });

/** One background run on the item's lane: what it declares, what it writes with its own tools and how it ends. */
async function runSlots(submission: string, formats: string[], files: Record<string, string> = {}, type?: string, extra?: object) {
  const run = await spawn(submission, 'brief', false, false, formats.length ? declare(...formats) : {});
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
    ownWrite(run, name);
  }
  await settle(run, type, extra);
  return run;
}

const kept = () => first().versions.map(version => version.files.map(f => `${basename(f.path)}:${readFileSync(f.copy ?? '', 'utf8')}`));

it.each([['slides', 'deck.pptx'], ['markdown', 'brief.md'], ['md', 'brief.md']])('does not count a file from an earlier version when a run declaring %s writes nothing', async (format, fileName) => {
  await deliver('first');
  await runSlots('text only', [format]);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.' + format, expected: ['brief.md'] });
  expect(kept()).toEqual([['brief.md:first']]);
  // A later text answer that declares nothing changes nothing either.
  await runSlots('explain', []);
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.' + format });
  expect(kept()).toEqual([['brief.md:first']]);
  await runSlots('finish', [], { [fileName]: 'second' });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', reason: null, missing: null });
  expect(kept()).toEqual([fileName === 'brief.md' ? ['brief.md:second'] : ['brief.md:first', fileName + ':second'], ['brief.md:first']]);
});

it('delivers a revision that rewrites one file while the other formats are complete on disk', async () => {
  await runSlots('both', ['md', 'csv', 'note'], { 'brief.md': 'first', 'numbers.csv': '1', 'extra.docx': 'extra' });
  expect(kept()).toEqual([['brief.md:first', 'numbers.csv:1', 'extra.docx:extra']]);
  await runSlots('one', ['md', 'csv', 'note'], { 'numbers.csv': '2' });
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()[0]).toEqual(['brief.md:first', 'numbers.csv:2', 'extra.docx:extra']);
  // A shell command rewrites the document and leaves no receipt.
  const shell = await spawn('shell', 'brief', false, false, declare('md', 'csv'));
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(shell.createdAt + 1));
  writeFileSync(file(), 'third');
  await settle(shell);
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()[0]).toEqual(['brief.md:third', 'numbers.csv:2', 'extra.docx:extra']);
  await runSlots('text only', ['md', 'csv']);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing' });
  expect(first().versions).toHaveLength(3);
});

it.each([['pdf', ['md']], ['pdf', []], ['slides', ['md']], ['slides', []]])('keeps the outstanding %s when a later run declares only %j', async (format, later) => {
  await runSlots('both', ['md', format], { 'brief.md': 'first' });
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.' + format, expected: [file()], versions: [] });
  await runSlots('shorter', later, { 'brief.md': 'shorter' });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.' + format, versions: [] });
  await runSlots('stopped', later, {}, 'task_cancelled');
  await runSlots('failed', later, {}, 'task_error', { error: 'unavailable' });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed', versions: [] });
  await runSlots('explain', later);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', versions: [] });
  const report = format === 'pdf' ? 'report.pdf' : 'deck.pptx';
  await runSlots('finish', [], { 'brief.md': 'final', [report]: 'report' });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()).toEqual([['brief.md:final', report + ':report']]);
});

it('compares an outstanding format by its group and lets a new unrecognised name replace the old one', async () => {
  await runSlots('page', ['html']);
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.html' });
  await runSlots('page again', ['htm'], { 'page.htm': 'page' });
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()).toEqual([['page.htm:page']]);
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'ok' });

  const card = () => list().find(item => item.status !== 'done');
  await runSlots('slides', ['slides']);
  await runSlots('deck', ['deck']);
  expect(card()).toMatchObject({ status: 'needsYou', missing: '*.deck' });
  await runSlots('deck again', ['deck'], { 'talk.pptx': 'talk' });
  expect(card()).toMatchObject({ status: 'delivered', missing: null });
  expect(card()?.versions).toHaveLength(1);
});

it.each([['pptx', 'talk.pptx'], ['talk.pptx', 'talk.pptx']])('lets the name a later run gives as %s take over an unrecognised format', async (output, fileName) => {
  await runSlots('outline', ['md', 'slides'], { 'brief.md': 'brief' });
  const run = await spawn('named', 'brief', false, false, { options: { mode: 'normal',
    requestedOutputs: bindRequestedOutputs({ outputs: [output === fileName ? { file: fileName, format: 'pptx' } : { format: output }] }) } });
  await settle(run);
  expect(first()).toMatchObject({ status: 'needsYou', missing: output === fileName ? fileName : '*.pptx', versions: [] });
  await runSlots('finish', [], { [fileName]: 'talk' });
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()).toEqual([['brief.md:brief', 'talk.pptx:talk']]);
});

it('keeps an unrecognised format open when a later run names the document that is already there', async () => {
  mkdirSync(join(dir, 'docs'));
  await runSlots('outline', ['md', 'slides'], { 'docs/brief.md': 'brief' });
  const run = await spawn('named', 'brief');
  writeFileSync(join(dir, 'docs', 'brief.md'), 'shorter');
  ownWrite(run, 'docs/brief.md');
  await settle(run);
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.slides', expected: [join(dir, 'docs', 'brief.md')], versions: [] });
  // The same with a document that the first run already declared by name.
  const both = { options: { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ file: 'plan.md', format: 'md' }, { format: 'slides' }] }) } };
  for (const [submission, options] of [['plan', both], ['plan again', {}]] as const) {
    const plan = await spawn(submission, 'plan', false, false, options);
    writeFileSync(join(dir, 'plan.md'), submission);
    ownWrite(plan, 'plan.md');
    await settle(plan);
    expect(first()).toMatchObject({ status: 'needsYou', missing: '*.slides', expected: [join(dir, 'plan.md')], versions: [] });
  }
});

it('keeps the files of a failed revision apart from the document it was meant to change', async () => {
  await deliver('first');
  await runSlots('failed', ['md', 'pdf'], { 'draft.md': 'draft', 'report.pdf': 'report' }, 'task_error', { error: 'unavailable' });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed', expected: ['brief.md', join(dir, 'report.pdf')] });
  await runSlots('second', ['md'], { 'brief.md': 'second' });
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()).toEqual([['brief.md:second', 'report.pdf:report'], ['brief.md:first']]);
});

it('keeps an outstanding format through a stopped or interrupted revision', async () => {
  await deliver('first');
  await runSlots('stopped', ['note'], {}, 'task_cancelled');
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  const crash = await spawn('crash', 'brief', false, false, declare('slides'));
  expect(await recoverInterruptedSessionCommandTasks()).toBe(1);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'interrupted' });
  const next: SessionCommandTask = { ...crash, id: 'next', submissionKey: 'next', createdAt: Date.now(), ...declare('md') };
  projectSessionCommandTask(next, false);
  writeFileSync(file(), 'shorter');
  projectSessionCommandTask({ ...next, status: 'completed', deliverableArtifacts: [
    { path: file(), label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' }] }, true);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: '*.slides' });
  expect(kept()).toEqual([['brief.md:first']]);
});

it('fills the missing format from the chat turn that wrote it and records a chat version', async () => {
  await runSlots('three', ['markdown', 'csv', 'slides'], { 'brief.md': 'brief' });
  const original = first();
  expect(original).toMatchObject({ status: 'needsYou', missing: '*.csv', versions: [] });
  await chatWrite(join(dir, 'numbers.csv'), '1', 'numbers');
  expect(first()).toMatchObject({ id: original.id, status: 'needsYou', reason: 'missing', missing: '*.slides', versions: [] });
  // Editing what is already there, or a working script, does not stand in for the slides.
  await chatWrite(join(dir, 'numbers.csv'), '2', 'edit');
  await chatWrite(join(dir, 'build.py'), 'print()', 'script');
  expect(first()).toMatchObject({ status: 'needsYou', missing: '*.slides', versions: [] });
  await chatWrite(join(dir, 'deck.pptx'), 'deck', 'deck');
  expect(first()).toMatchObject({ id: original.id, status: 'delivered', reason: null, missing: null, versions: [{ source: 'chat' }] });
  expect(kept()).toEqual([['brief.md:brief', 'numbers.csv:2', 'deck.pptx:deck']]);
});

it('remembers a missing format that a chat turn wrote after a run that failed', async () => {
  await runSlots('failed', ['markdown', 'csv'], { 'brief.md': 'half' }, 'task_error', { error: 'unavailable' });
  await chatWrite(join(dir, 'numbers.csv'), '1', 'numbers');
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed', versions: [] });
  await runSlots('finish', ['markdown'], { 'brief.md': 'whole' });
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(kept()).toEqual([['brief.md:whole', 'numbers.csv:1']]);
});

it('lets a new job reuse a file name from a job the user already finished', async () => {
  await deliver('first');
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'ok' });
  await runSlots('next', ['markdown']);
  const next = () => list().find(item => item.status !== 'done');
  expect(next()).toMatchObject({ status: 'needsYou', missing: '*.markdown' });
  await chatWrite(file(), 'second', 'edit');
  expect(next()).toMatchObject({ status: 'delivered', missing: null, versions: [{ source: 'chat' }] });
  expect(list().find(item => item.status === 'done')?.versions).toHaveLength(1);
});

it('does not fill a missing format with a file that belongs to another item', async () => {
  const other = await spawn('budget', 'budget', false, false, declare('csv'));
  writeFileSync(join(dir, 'budget.csv'), '1');
  ownWrite(other, 'budget.csv');
  await settle(other);
  const budget = first().id;
  await runSlots('two', ['markdown', 'csv'], { 'brief.md': 'brief' });
  const brief = () => list().find(item => item.id !== budget);
  await chatWrite(join(dir, 'budget.csv'), '2', 'budget-edit');
  expect(brief()).toMatchObject({ status: 'needsYou', missing: '*.csv', versions: [] });
  expect(list().find(item => item.id === budget)?.versions).toHaveLength(2);
  await chatWrite(join(dir, 'numbers.csv'), '3', 'numbers');
  expect(brief()).toMatchObject({ status: 'delivered', missing: null, versions: [{ source: 'chat' }] });
  expect(list().find(item => item.id === budget)?.versions).toHaveLength(2);
});

it('fills a format-only slot on a failed first run and delivers on the follow-up run', async () => {
  const mdSlot = { mode: 'normal' as const, requestedOutputs: bindRequestedOutputs({ outputs: [{ format: 'markdown' }] }) };
  const failed = await spawn('fail-format', 'lane-fail-write', false, false, { options: mdSlot });
  const draft = join(dir, 'draft.md');
  writeFileSync(draft, 'half');
  ownWrite(failed, 'draft.md');
  await settle(failed, 'task_error', { error: 'unavailable', outcome: { status: 'partial' } });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial', expected: [draft] });
  expect(first().versions).toHaveLength(0);
  // Follow-up run on the same lane finishes the file expected from the failed first run.
  const followUp = await spawn('finish-format', 'lane-fail-write', false);
  writeFileSync(draft, 'finished');
  ownWrite(followUp, 'draft.md');
  await settle(followUp);
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', expected: [draft] });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['finished']);

  // Also when the failed first run wrote nothing, a later run with the format slot resolves the same card.
  const failedEmpty = await spawn('fail-empty', 'lane-fail-empty', false, false, { options: mdSlot });
  await settle(failedEmpty, 'task_error', { error: 'unavailable' });
  const emptyCard = first();
  expect(emptyCard).toMatchObject({ status: 'needsYou', reason: 'failed', expected: [] });
  const retry = await spawn('retry-empty', 'lane-fail-empty', false, false, { options: mdSlot });
  const donePath = join(dir, 'done.md');
  writeFileSync(donePath, 'recovered');
  ownWrite(retry, 'done.md');
  await settle(retry);
  expect(list().filter(entry => entry.id === emptyCard.id)).toHaveLength(1);
  expect(list().find(entry => entry.id === emptyCard.id)).toMatchObject({ status: 'delivered', expected: [donePath] });
  expect(readFileSync(list().find(entry => entry.id === emptyCard.id)?.versions[0].files[0].copy ?? '', 'utf8')).toBe('recovered');
});

it('keeps the subdirectory path the earlier run resolved while a revision waits', async () => {
  const running = await spawn('one');
  mkdirSync(join(dir, 'out'));
  writeFileSync(join(dir, 'out', 'brief.md'), 'one');
  const nested = ownWrite(running, 'out/brief.md');
  const queued = await spawn('later', 'brief', true, false, { title: 'Budget' });
  expect(queued.status).toBe('queued');
  await settle(running);
  expect(first().versions.map(version => version.files[0].path)).toEqual([nested]);
  expect(first().expected).toEqual([nested]);
  // The revision touches working files only. The document stays where the earlier run put it.
  ownWrite(queued, 'build.mjs');
  await settle(queued);
  expect(first()).toMatchObject({ status: 'delivered', expected: [nested] });
  // One version per run, both holding the document from that folder.
  expect(first().versions.map(version => version.files.map(file => file.path))).toEqual([[nested], [nested]]);
});

it('a revision that leaves the document as it was keeps the item delivered', async () => {
  await deliver('first');
  expect(first().status).toBe('delivered');
  writeFileSync(file(), 'first');
  await settle(await spawn('second', 'brief', true, false, { title: 'Budget' }));
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  // Each run keeps its own version, also when it left the document as it was.
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['first', 'first']);
});

it('a queued revision adds its files when it starts, not while the earlier run is still working', async () => {
  const running = await spawn('one');
  const queued = await spawn('later', 'brief', true, true, { title: 'Budget' });
  expect(queued.status).toBe('queued');
  expect(first()).toMatchObject({ status: 'planned', expected: ['brief.md'] });
  writeFileSync(file(), 'one');
  // The earlier run settles on what it alone declared, even though a revision is already queued.
  await settle(running);
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['one']);
  await vi.waitFor(() => expect(first()).toMatchObject({ status: 'working', expected: ['brief.md', 'appendix.md'] }));
  writeFileSync(join(dir, 'appendix.md'), 'table');
  await settle(queued);
  expect(first()).toMatchObject({ status: 'delivered', expected: ['brief.md', 'appendix.md'] });
  expect(first().versions.map(version => version.files.length)).toEqual([2, 1]);
});

it('a revision cancelled before it starts keeps the delivery of the earlier run', async () => {
  const running = await spawn('one');
  const queued: SessionCommandTask = { ...running, id: 'queued', submissionKey: 'queued', status: 'queued', createdAt: running.createdAt + 1,
    options: { mode: 'normal', requestedOutputs: { outputs: [{ file: 'brief.md', format: 'md' }, { file: 'appendix.md', format: 'md' }], inputs: [] } } };
  projectSessionCommandTask(queued, false);
  writeFileSync(file(), 'one');
  // The earlier run settles on what it alone declared, although the queued revision names one more file.
  await settle(running);
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['one']);
  projectSessionCommandTask({ ...queued, status: 'cancelled' }, true);
  expect(first()).toMatchObject({ status: 'delivered', expected: ['brief.md'] });
  expect(first().versions).toHaveLength(1);
});

it('a revision cancelled before it starts hands the item back to the run still working', async () => {
  const running = await spawn('one');
  const queued = await spawn('later', 'brief', true, true, { title: 'Budget' });
  expect((await center.cancel(sessionId, queued.id)).outcome).toBe('resolved');
  expect(first()).toMatchObject({ status: 'working', expected: ['brief.md'] });
  writeFileSync(file(), 'one');
  await settle(running);
  expect(first()).toMatchObject({ status: 'delivered', expected: ['brief.md'] });
  expect(first().versions).toHaveLength(1);
  await settle(await spawn('again'), 'task_cancelled');
  expect(first().status).toBe('delivered');
});

it.each(['partial', 'missing', 'waiting'])('a revision cancelled before it starts gives back the %s state it was queued over', async state => {
  await deliver('one');
  const { id } = first();
  if (state === 'partial') await settle(await spawn('partial'), 'task_error', { error: 'unavailable', outcome: { status: 'partial' } });
  if (state === 'missing') await settle(await spawn('extra', 'brief', true, true));
  if (state === 'waiting') service.recordWait(decision(), { reason: 'translation', wake: 'ready' });
  const before = first();
  expect(before.status).toBe(state === 'waiting' ? 'waiting' : 'needsYou');
  const task = center.list(sessionId)[0];
  const queued = (name: string): SessionCommandTask => ({ ...task, id: name, submissionKey: name, status: 'queued', createdAt: Date.now() + 10 });
  for (const name of ['later', 'latest']) projectSessionCommandTask(queued(name), false);
  expect(first()).toMatchObject({ id, status: 'planned', versions: before.versions });
  expect(first().reason ?? first().missing ?? first().wait ?? null).toBeNull();
  projectSessionCommandTask({ ...queued('latest'), status: 'cancelled' }, true);
  expect(first().status).toBe('planned');
  projectSessionCommandTask({ ...queued('later'), status: 'cancelled' }, true);
  expect(first()).toEqual({ ...before, version: before.version + 4 });
});

it('shows a wait that was recorded while a revision is queued', async () => {
  const running = await spawn('one');
  projectSessionCommandTask({ ...running, id: 'queued', submissionKey: 'queued', status: 'queued', createdAt: running.createdAt + 1 }, false);
  expect(first().status).toBe('planned');
  service.recordWait(decision(), { reason: 'translation', wake: 'ready' });
  expect(first()).toMatchObject({ status: 'waiting', wait: { reason: 'translation', wake: 'ready' } });
});

it('ends a new item once every queued run on it was cancelled', async () => {
  const task = await spawn('one', 'other');
  const queued = (name: string): SessionCommandTask => ({ ...task, id: name, submissionKey: name, laneKey: 'brief', status: 'queued', createdAt: Date.now() });
  const card = () => list().find(item => item.status !== 'working');
  for (const name of ['first', 'second']) projectSessionCommandTask(queued(name), false);
  projectSessionCommandTask({ ...queued('second'), status: 'cancelled' }, true);
  expect(card()?.status).toBe('planned');
  projectSessionCommandTask({ ...queued('first'), status: 'cancelled' }, true);
  expect(card()?.status).toBe('cancelled');
});

it('a revision cancelled before it starts keeps the failure of the run it waited behind', async () => {
  await deliver('one');
  const running = await spawn('two');
  const queued: SessionCommandTask = { ...running, id: 'queued', submissionKey: 'queued', status: 'queued', createdAt: running.createdAt + 1 };
  projectSessionCommandTask(queued, false);
  await settle(running, 'task_error', { error: 'unavailable' });
  expect(first().status).toBe('planned');
  projectSessionCommandTask({ ...queued, status: 'cancelled' }, true);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed' });
  expect(first().versions).toHaveLength(1);
});

it('a run parked for a browser takeover leaves the item to the user instead of delivering it', async () => {
  await deliver('one');
  const revision = await spawn('two');
  projectSessionCommandTask({ ...revision, status: 'completed', browserTakeoverWaiting: true, detail: 'Finish the sign-in in the browser.' }, true);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial' });
  expect(first().versions).toHaveLength(1);
  await settle(revision, 'task_cancelled');
  writeFileSync(file(), 'two');
  await settle(await spawn('three'));
  expect(first()).toMatchObject({ status: 'delivered' });
  expect(first().versions.map(version => readFileSync(version.files[0].copy ?? '', 'utf8'))).toEqual(['two', 'one']);
});

it('② failures, partial, stop, missing file and real restart keep the last delivery', async () => {
  await deliver('one');
  await settle(await spawn('fail'), 'task_error', { error: 'unavailable' });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed' });
  await settle(await spawn('partial'), 'task_completed', { outcome: { status: 'partial' } });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial' });
  await settle(await spawn('stop'), 'task_cancelled');
  expect(first().status).toBe('delivered');
  rmSync(file());
  await settle(await spawn('missing'));
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: 'brief.md' });
  await spawn('crash');
  expect(await recoverInterruptedSessionCommandTasks()).toBe(1);
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'interrupted' });
  expect(first().versions).toHaveLength(1);
  expect(readFileSync(first().versions[0].files[0].copy ?? '', 'utf8')).toBe('one');
});

it('③ rejects stale decisions, duplicate receipts and submissions and orders by start', async () => {
  const a = await spawn('a');
  const old = decision();
  const b = { ...a, id: 'later', submissionKey: 'b', createdAt: a.createdAt + 1 };
  projectSessionCommandTask(b, false);
  writeFileSync(file(), 'later');
  projectSessionCommandTask({ ...b, status: 'completed' }, true);
  projectSessionCommandTask({ ...b, status: 'completed' }, true);
  projectSessionCommandTask({ ...b, id: 'repeat', status: 'completed' }, true);
  writeFileSync(file(), 'earlier');
  await settle(a);
  const before = list();
  expect(await service.decide(old, 'done')).toEqual({ code: 'item_changed' });
  expect(list()).toEqual(before);
  expect(first().versions.map(v => readFileSync(v.files[0].copy ?? '', 'utf8'))).toEqual(['later', 'earlier']);
});

it('④ validates waits and gives a pending decision priority until answered', async () => {
  const task = await spawn('first');
  expect(first().status).toBe('working');
  for (const wait of [{ reason: '' , wake: 'ready' }, { reason: 'translation' }]) {
    expect(() => service.recordWait(decision(), wait)).toThrow('invalid_wait');
  }
  service.recordWait(decision(), { reason: 'translation', wake: 'ready' });
  expect(first().status).toBe('waiting');
  pending.mockReturnValueOnce(true);
  expect(first().status).toBe('needsYou');
  expect(first().status).toBe('waiting');
  await settle(task, 'task_cancelled');
  expect(first().status).toBe('cancelled');
  projectSessionCommandTask({ ...task, id: 'queue', submissionKey: 'queue', status: 'queued' }, false);
  expect(first().status).toBe('planned');
  for (const language of Object.values(sessionItems)) {
    const words = [language.planned, language.working, language.waiting, language.needsYou, language.delivered, language.done, language.cancelled];
    expect(new Set(words).size).toBe(7);
    expect(words.every(word => word && !word.includes('_'))).toBe(true);
  }
});

it('⑤ scopes reads, copy preview and user decisions to owner and workspace', async () => {
  await deliver('one');
  const input = decision();
  const copy = first().versions[0].files[0].copy ?? '';
  checkItemPreview(copy);
  expect(() => checkItemPreview(copy, true)).toThrow('not_found');
  expect(first().status).toBe('delivered');
  for (const owner of ['other', 'owner']) {
    harness.owner = owner;
    if (owner === 'owner') db.prepare('UPDATE sessions SET working_directory=?').run(join(dir, 'other'));
    expect(list()).toEqual([]);
    expect(() => checkItemPreview(copy)).toThrow('not_found');
    expect(await service.decide(input, 'done')).toEqual({ code: 'not_found' });
  }
});

it('⑤ requires confirmation and records a user actor even when the run reports done', async () => {
  await settle(await spawn('text', 'brief'), 'task_completed', { outcome: { status: 'done' } });
  expect(first().status).toBe('needsYou');
  await spawn('new');
  const input = decision();
  expect(await service.decide(input, 'done')).toEqual({ code: 'item_has_open_work', work: ['Brief'] });
  expect(stop).not.toHaveBeenCalled();
  expect(await service.decide({ ...input, confirm: true }, 'done')).toEqual({ code: 'ok' });
  expect(stop).toHaveBeenCalledOnce();
  expect(db.prepare("SELECT actor FROM item_events WHERE kind='done'").get()).toEqual({ actor: 'user' });
});

it('⑦ checkpoints identify a chat write and copies preserve binary content', async () => {
  const run = await deliver('one');
  const at = run.createdAt + 1000;
  db.prepare('INSERT INTO file_checkpoints(id,session_id,message_id,file_path,file_existed,created_at) VALUES(?,?,?,?,1,?)')
    .run('edit', sessionId, 'user', file(), at);
  recordChatRevision(sessionId, 'turn1', at, at);
  expect(first().versions).toHaveLength(1);
  writeFileSync(file(), Buffer.from([0, 255]));
  recordChatRevision(sessionId, 'other-turn', at, at, ['unrelated']);
  expect(first().versions).toHaveLength(1);
  recordChatRevision(sessionId, 'turn2', at, at, ['user']);
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run']);
  expect(readFileSync(first().versions[0].files[0].copy ?? '')).toEqual(Buffer.from([0, 255]));
});

it('keeps oversized references and rejects workspace escapes', async () => {
  const task = await spawn('large');
  writeFileSync(file(), Buffer.alloc(ITEM_COPY_MAX_BYTES + 1));
  await settle(task);
  expect(first().versions[0].files[0].copy).toBeUndefined();
  rmSync(file());
  symlinkSync(process.execPath, file());
  await settle(await spawn('escape'));
  expect(first().status).toBe('needsYou');
});

it('adopts a deliverable on settlement, stores linked text and reuses a dropped lane', async () => {
  const run = await spawn('implicit', 'brief', false);
  expect(list()).toEqual([]);
  writeFileSync(file(), 'contents');
  await settle(run, 'task_completed', { artifacts: [
    { path: file(), label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' },
  ] });
  expect(first()).toMatchObject({ status: 'delivered' });
  const id = first().id;
  await service.decide(decision(), 'cancelled');
  expect(first().status).toBe('cancelled');
  await settle(await spawn('explain', 'brief', false));
  expect(first().id).toBe(id);
  expect(first().versions[0].text).toContain('Report prepared.');
  expect(first().versions).toHaveLength(2);
});

function snapshotCard() {
  const { status, reason, missing, versions } = first();
  return JSON.stringify({
    card: { status, reason, missing, versions: versions.length },
    links: db.prepare('SELECT run_id,submission,status FROM item_runs ORDER BY rowid').all(),
    events: db.prepare('SELECT version,kind FROM item_events ORDER BY version').all(),
  });
}

it.each(['task_error', 'task_cancelled'])('tracks a retry after %s even with the same submission', async type => {
  const run = await spawn('retry');
  await settle(run, type, { error: 'unavailable' });
  const retry = await spawn('retry');
  expect(retry.id).not.toBe(run.id);
  expect(first().status).toBe('working');
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'item_has_open_work', work: ['Brief'] });
  const active = snapshotCard();
  writeFileSync(file(), 'ready');
  await settle(retry);
  projectSessionCommandTask({ ...retry, status: 'completed' }, true);
  expect(list()).toHaveLength(1);
  expect(first().versions).toHaveLength(1);
  expect(first().status).toBe('delivered');
  process.stdout.write(active + '\n' + snapshotCard() + '\n');
});

it('keeps outstanding files required through chat edits', async () => {
  await deliver('first');
  const run = await spawn('extra', 'brief', true, true);
  await settle(run);
  expect(first().missing).toBe('appendix.md');
  function edit(name: string, turn: string, at: number) {
    writeFileSync(name, turn);
    db.prepare('INSERT INTO file_checkpoints(id,session_id,message_id,file_path,file_existed,created_at) VALUES(?,?,?,?,1,?)')
      .run(turn, sessionId, turn, name, at);
    recordChatRevision(sessionId, turn, at, at, [turn]);
  }
  edit(file(), 'shortened', run.createdAt + 100);
  expect(first()).toMatchObject({ status: 'needsYou', missing: 'appendix.md' });
  expect(readFileSync(first().versions[0].files[0].copy ?? '', 'utf8')).toBe('first');
  const missing = snapshotCard();
  edit(join(dir, 'appendix.md'), 'appendix', run.createdAt + 200);
  expect(first().status).toBe('delivered');
  expect(first().versions).toHaveLength(2);
  expect(first().versions[0].files).toHaveLength(2);
  process.stdout.write(missing + '\n' + snapshotCard() + '\n');
});

it('matches a declared basename to a delivered workspace subdirectory file', async () => {
  const run = await spawn('nested');
  mkdirSync(join(dir, 'out'));
  const nested = join(dir, 'out', 'brief.md');
  writeFileSync(nested, 'delivered');
  await settle(run, 'task_completed', { artifacts: [
    { path: nested, label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' },
  ] });
  expect(first().status).toBe('delivered');
  expect(first().versions[0].files[0].path).toBe(nested);
  await settle(await spawn('retry'), 'task_cancelled');
  expect(first().status).toBe('delivered');
  expect(first().expected).toEqual([nested]);
  await chatWrite(nested, 'shorter', 'shorten');
  expect(first().versions).toHaveLength(2);
  expect(first().versions[0].files[0].path).toBe(nested);
});

it.each(['running', 'queued'] as const)('recovers stale %s links when ownership becomes available', async status => {
  const task = await spawn('lost');
  if (status === 'queued') {
    projectSessionCommandTask({ ...task, id: 'queued', submissionKey: 'queued', status }, false);
  }
  db.prepare("UPDATE item_runs SET process_id='old'").run();
  harness.owner = 'other';
  expect(list()).toEqual([]);
  harness.owner = 'owner';
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'interrupted' });
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'ok' });
  expect(stop).not.toHaveBeenCalled();
});

it.each(['brief', 'no slots', 'chat after partial', 'stopped retry'])('keeps the outstanding appendix for %s', async revision => {
  await deliver('first');
  const original = first();
  const extra = await spawn('extra', 'brief', true, true);
  const chat = revision === 'chat after partial';
  await settle(extra, 'task_completed', chat ? { outcome: { status: 'partial' } } : {});
  writeFileSync(file(), 'short');
  if (chat) {
    const at = extra.createdAt + 100;
    db.prepare('INSERT INTO file_checkpoints(id,session_id,message_id,file_path,file_existed,created_at) VALUES(?,?,?,?,1,?)')
      .run('short', sessionId, 'edit', file(), at);
    recordChatRevision(sessionId, 'short', at, at, ['edit']);
  } else {
    await settle(await spawn('short', 'brief', revision === 'brief'), revision === 'stopped retry' ? 'task_cancelled' : 'task_completed');
  }
  expect(first()).toMatchObject({ id: original.id, status: 'needsYou', missing: 'appendix.md' });
  expect(first().versions).toEqual(original.versions);
  const complete = await spawn('complete');
  writeFileSync(join(dir, 'appendix.md'), 'notes');
  await settle(complete);
  expect(first()).toMatchObject({ id: original.id, status: 'delivered' });
  expect(first().versions).toHaveLength(2);
  expect(first().versions[0].files.map(f => readFileSync(f.copy ?? '', 'utf8')).sort()).toEqual(['notes', 'short']);
});

it('matches the session directory through its canonical path', async () => {
  const alias = join(dir, 'alias');
  symlinkSync(dir, alias);
  db.prepare('UPDATE sessions SET working_directory=?').run(alias);
  await deliver('one');
  expect(first()?.status).toBe('delivered');
});

it('ignores vanished draft artifacts and keeps an authorized additional source result', async () => {
  const extra = realpathSync(mkdtempSync(join(tmpdir(), 'item-source-')));
  try {
    const run = await spawn('source');
    const workspaceScope = createWorkspaceScope('project', [
      { sourceId: 'main', role: 'primary', access: 'read_write', path: dir },
      { sourceId: 'extra', role: 'additional', access: 'read_write', path: extra },
    ]);
    const result = join(extra, 'brief.md');
    writeFileSync(result, 'final');
    projectSessionCommandTask({ ...run, workspaceScope, status: 'completed',
      deliverableArtifacts: [join(dir, 'draft.md'), result].map(name => ({
        path: name, label: 'report', kind: 'document', role: 'deliverable', sourceTool: 'Write',
      })),
    }, true);
    expect(first().status).toBe('delivered');
    expect(first().versions[0].files).toHaveLength(1);
    expect(readFileSync(first().versions[0].files[0].copy ?? '', 'utf8')).toBe('final');
  } finally {
    rmSync(extra, { recursive: true, force: true });
  }
});

it('preserves text-only revisions without masking a subsequently missing file', async () => {
  await deliver('one');
  await settle(await spawn('explain', 'brief', false));
  expect(first().versions[0].text).toContain('Report prepared.');
  rmSync(file());
  await settle(await spawn('no-files', 'brief', false));
  expect(first()).toMatchObject({ status: 'needsYou', missing: 'brief.md' });
  expect(first().versions).toHaveLength(2);
});

it('recovers a completed linked run after the owner returns', async () => {
  const task = await spawn('offline');
  writeFileSync(file(), 'finished');
  harness.owner = 'other';
  await settle(task);
  expect(list()).toEqual([]);
  harness.owner = 'owner';
  expect(first().status).toBe('delivered');
  expect(first().versions).toHaveLength(1);
  expect(await service.decide(decision(), 'done')).toEqual({ code: 'ok' });
  expect(stop).not.toHaveBeenCalled();
});

it('recovers the actual delivered path and files a revision never declared', async () => {
  const nested = join(dir, 'out', 'brief.md');
  const artifacts = [{ path: nested, label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' }];
  mkdirSync(join(dir, 'out'));
  for (const [submission, declared] of [['first', true], ['second', false]] as const) {
    const run = await spawn(submission, 'brief', declared);
    writeFileSync(nested, submission);
    harness.owner = 'other';
    await settle(run, 'task_completed', { artifacts });
    harness.owner = 'owner';
    expect.soft(first()).toMatchObject({ status: 'delivered', missing: null, expected: [nested] });
    expect.soft(first().versions[0]?.files.map(f => [f.path, readFileSync(f.copy ?? '', 'utf8')])).toEqual([[nested, submission]]);
  }
  expect.soft(first().versions).toHaveLength(2);
});

it('recovers partial outcomes without promoting them to delivery', async () => {
  const task = await spawn('partial');
  writeFileSync(file(), 'draft');
  harness.owner = 'other';
  await settle(task, 'task_completed', { outcome: { status: 'partial' } });
  harness.owner = 'owner';
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'partial', versions: [] });
});

it('retries a failed copy on the next owned read', async () => {
  const task = await spawn('copy');
  writeFileSync(file(), 'finished');
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', ITEM_VERSION_DIRECTORY), 'blocked');
  await settle(task);
  rmSync(join(dir, 'data', ITEM_VERSION_DIRECTORY));
  expect(first().status).toBe('delivered');
  expect(first().versions).toHaveLength(1);
});

it('uses the latest file version after an implicit delivery and a text answer', async () => {
  const task = await spawn('implicit', 'brief', false);
  writeFileSync(file(), 'before');
  await settle(task, 'task_completed', { artifacts: [
    { path: file(), label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' },
  ] });
  const answer = await spawn('answer', 'brief', false);
  await settle(answer);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(answer.createdAt));
  const at = Date.now();
  await new FileCheckpointService().createCheckpoint(sessionId, 'edit', file());
  writeFileSync(file(), 'after');
  recordChatRevision(sessionId, 'chat', at, Date.now() + 2, ['edit']);
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run', 'run']);
});

it('tracks repeated binary writes without changing checkpoint deduplication', async () => {
  const task = await spawn('binary');
  writeFileSync(file(), Buffer.from([255]));
  await settle(task);
  const checkpoints = new FileCheckpointService();
  for (const n of [1, 2]) {
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(first().versions[0].startedAt));
    const start = Date.now();
    const call = 'binary-' + n;
    expect(await checkpoints.assessSnapshotEligibility(file())).toMatchObject({ snapshotable: false });
    expect(await checkpoints.recordUncertainWriteTarget(sessionId, call, file())).toBeTruthy();
    writeFileSync(file(), Buffer.from([255, n]));
    recordChatRevision(sessionId, call, start, Date.now(), [call]);
  }
  expect(db.prepare('SELECT count(*) FROM file_checkpoints WHERE uncertain_target=1').pluck().get()).toBe(1);
  expect(first().versions).toHaveLength(3);
});

async function chatWrite(target: string, content: string, call: string) {
  const last = db.prepare('SELECT max(started_at) FROM item_runs').pluck().get() as number;
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(last));
  const at = Date.now();
  expect(await new FileCheckpointService().createCheckpoint(sessionId, call, target)).toBeTruthy();
  writeFileSync(target, content);
  recordChatRevision(sessionId, call, at, Date.now(), [call]);
}

it('does not keep what a web turn wrote before it parked at a browser sign-in', async () => {
  await deliver('one');
  const last = db.prepare('SELECT max(started_at) FROM item_runs').pluck().get() as number;
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(last));
  const at = Date.now();
  expect(await new FileCheckpointService().createCheckpoint(sessionId, 'parked', file())).toBeTruthy();
  writeFileSync(file(), 'draft');
  recordWebChatRevision(sessionId, 'parked', at, true, ['parked']);
  expect(first().versions).toHaveLength(1);
  expect(readFileSync(first().versions[0].files[0].copy ?? '', 'utf8')).toBe('one');
  // A turn that ended on its own keeps what it wrote.
  recordWebChatRevision(sessionId, 'finished', at, false, ['parked']);
  expect(first().versions.map(v => [v.source, readFileSync(v.files[0].copy ?? '', 'utf8')])).toEqual([['chat', 'draft'], ['run', 'one']]);
});

it('does not count a cancelled draft as part of the retained delivery', async () => {
  await deliver('brief');
  const original = first();
  await settle(await spawn('extra', 'brief', true, true));
  const retry = await spawn('retry');
  writeFileSync(join(dir, 'appendix.md'), 'draft');
  await settle(retry, 'task_cancelled');
  expect(first()).toMatchObject({ id: original.id, status: 'needsYou', missing: 'appendix.md' });
  expect(first().versions).toEqual(original.versions);
  expect(first().versions[0].files.map(f => f.path)).toEqual([file()]);
  await chatWrite(join(dir, 'appendix.md'), 'final', 'finish');
  expect(first()).toMatchObject({ id: original.id, status: 'delivered' });
  expect(first().versions[0].files).toHaveLength(2);
});

it('accepts the first complete set from chat only for matching checkpoint writes', async () => {
  const run = await spawn('both', 'brief', true, true);
  writeFileSync(file(), 'brief');
  await settle(run);
  const original = first();
  expect(original).toMatchObject({ status: 'needsYou', missing: 'appendix.md', versions: [] });
  await chatWrite(file(), 'shorter', 'revise');
  expect(first()).toMatchObject({ status: 'needsYou', versions: [] });
  const appendix = join(dir, 'appendix.md');
  writeFileSync(appendix, 'draft');
  await chatWrite(join(dir, 'other.md'), 'unrelated', 'other');
  expect(first()).toMatchObject({ status: 'needsYou', versions: [] });
  await chatWrite(appendix, 'final', 'finish');
  expect(first()).toMatchObject({ id: original.id, status: 'delivered', versions: [{ source: 'chat' }] });
  expect(first().versions[0].files.map(f => readFileSync(f.copy ?? '', 'utf8')).sort()).toEqual(['final', 'shorter']);
});

it('keeps the delegated role when a settled run adds artifacts or a queued run is cancelled', async () => {
  const [run, queued] = await withRecoveredRunUserRuleContext(sessionId, 'parent', { roleId: 'editor' }, async () => [
    await spawn('role', 'brief', false, false, { parentRunId: 'parent' }),
    await spawn('later', 'brief', false, false, { parentRunId: 'parent', title: 'Budget', prompt: 'Check the budget' }),
  ]);
  const role = (id: string) => getBackgroundTaskLedger().getTask(id)?.metadata?.permissionRoleId;
  expect(queued.status).toBe('queued');
  expect([role(run.id), role(queued.id)]).toEqual(['editor', 'editor']);
  await center.cancel(sessionId, queued.id);
  expect.soft(role(queued.id)).toBe('editor');
  expect.soft(center.list(sessionId).find(task => task.id === queued.id)?.status).toBe('cancelled');
  writeFileSync(file(), 'contents');
  await settle(run, 'task_completed', { artifacts: [
    { path: file(), label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' },
  ] });
  expect(first().versions[0].files.map(f => f.path)).toEqual([file()]);
  expect.soft(role(run.id)).toBe('editor');
  expect.soft(recoverDelegatedUserRuleContext(sessionId, run.id)).toEqual({ roleId: 'editor' });
});

const toolEnd = (toolCallId: string, success = true): AgentEvent => ({ type: 'tool_call_end', data: { toolCallId, success, output: '' } });

function reply(status: 'done' | 'partial' = 'done') {
  new SessionRepository(db).addMessage(sessionId, { id: `reply-${Date.now()}-${status}`, role: 'assistant', content: 'Here is the brief.',
    timestamp: Date.now(), metadata: { taskOutcome: { status } } });
}

async function desktopTurn(turn: typeof harness.turn, status: 'done' | 'partial' = 'done') {
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(db.prepare('SELECT max(started_at) FROM item_runs').pluck().get() as number));
  harness.turn = async emit => { await turn(emit); reply(status); };
  const desktop = new TaskManager({ maxConcurrentTasks: 1 });
  desktop.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
  await desktop.startTask(sessionId, 'Shorten the brief');
}

async function write(call: string, content: string) {
  expect(await new FileCheckpointService().createCheckpoint(sessionId, call, file())).toBeTruthy();
  writeFileSync(file(), content);
}

it('never files a failed background draft as the work of an unrelated desktop turn', async () => {
  await deliver('one');
  const run = await spawn('background');
  await desktopTurn(async emit => {
    await write('background-call', 'unfinished draft');
    await settle(run, 'task_error', { error: 'unavailable' });
    await emit(toolEnd('unrelated-call'));
  });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed' });
  expect(first().versions).toHaveLength(1);
});

it.each([
  ['failed', 'done', { type: 'error', data: { message: 'No reply', code: 'RUN_FAILED' } }],
  ['stopped', 'done', { type: 'agent_cancelled', data: null }],
  ['reported a partial result', 'partial', undefined],
] as [string, 'done' | 'partial', AgentEvent | undefined][])('does not deliver the edit of a desktop turn that %s but returned normally', async (_name, status, end) => {
  await deliver('one');
  await desktopTurn(async emit => {
    await write('edit', 'half done');
    await emit(toolEnd('edit'));
    if (end) await emit(end);
  }, status);
  expect(first().versions).toHaveLength(1);
  await desktopTurn(async emit => {
    await write('retry', 'shorter');
    await emit(toolEnd('retry'));
  });
  expect(first().versions.map(v => [v.source, readFileSync(v.files[0].copy ?? '', 'utf8')])).toEqual([['chat', 'shorter'], ['run', 'one']]);
});

it('records a delivered file that a resumed desktop turn wrote before the restart', async () => {
  const run = await deliver('one');
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
  const source = { id: 'edit', role: 'user' as const, content: 'Shorten the brief', timestamp: Date.now() };
  expect(await new FileCheckpointService().createCheckpoint(sessionId, 'before-restart', file())).toBeTruthy();
  writeFileSync(file(), 'shorter');
  harness.turn = async () => reply();
  const desktop = new TaskManager({ maxConcurrentTasks: 1 });
  desktop.initialize({ configService: {} as never, onAgentEvent: vi.fn(),
    runRegistry: { hasDurableOwner: () => true, get: () => undefined, getBySessionId: () => undefined, getDurableCheckpointState: () => undefined } as never });
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(source.timestamp + 5));
  const written = { id: 'written', role: 'tool' as const, content: '', timestamp: Date.now(), toolResults: [{ toolCallId: 'before-restart', success: true }] };
  await desktop.resumeExistingDurableRun(sessionId, 'resumed', [source, written], undefined, undefined, source.id);
  expect(first().versions.map(v => [v.source, readFileSync(v.files[0].copy ?? '', 'utf8')])).toEqual([['chat', 'shorter'], ['run', 'one']]);
});

it('keeps files from an additional project source through desktop chat edits and recovery', async () => {
  const folders = realpathSync(mkdtempSync(join(tmpdir(), 'item-sources-')));
  try {
    const [main, notes] = ['main', 'notes'].map(name => join(folders, name));
    const projects = new ProjectRepository(db);
    projects.upsertProject({ id: 'project', name: 'Report', workspacePath: main, workspaceKey: 'report', status: 'active',
      createdAt: 1, updatedAt: 1, archivedAt: null });
    for (const [name, role] of [[main, 'primary'], [notes, 'additional']] as const) {
      mkdirSync(name);
      const identity = workspacePathIdentity(name);
      projects.upsertSource({ id: role, projectId: 'project', path: name, canonicalPath: name, role, access: 'read_write',
        trustState: 'trusted', identityDev: identity.dev, identityIno: identity.ino, identityBirthtimeNs: identity.birthtimeNs,
        createdAt: 1, updatedAt: 1 });
    }
    db.prepare("UPDATE sessions SET working_directory=?, project_id='project'").run(main);
    const workspaceScope = getProjectService().getWorkspaceScope('project');
    if (!workspaceScope) throw new Error('missing project scope');
    const [brief, appendix] = [join(main, 'brief.md'), join(notes, 'appendix.md')];
    const run = await spawn('sources', 'brief', true, true, { workspaceScope });
    writeFileSync(brief, 'brief');
    writeFileSync(appendix, 'appendix');
    await settle(run, 'task_completed', { artifacts: [brief, appendix].map(name => (
      { path: name, label: name, kind: 'document', role: 'deliverable', sourceTool: 'Write' })) });
    expect(first()).toMatchObject({ status: 'delivered', expected: [brief, appendix] });

    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
    harness.turn = async emit => {
      expect(await new FileCheckpointService().createCheckpoint(sessionId, 'edit', brief)).toBeTruthy();
      writeFileSync(brief, 'shorter');
      await emit(toolEnd('edit'));
      reply();
    };
    const desktop = new TaskManager({ maxConcurrentTasks: 1 });
    desktop.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
    await desktop.startTask(sessionId, 'Shorten the brief');
    expect.soft(first()).toMatchObject({ status: 'delivered', missing: null });
    expect.soft(first().versions[0]).toMatchObject({ source: 'chat' });
    expect.soft(first().versions[0].files.map(f => readFileSync(f.copy ?? '', 'utf8'))).toEqual(['shorter', 'appendix']);

    const offline = await spawn('offline', 'brief', true, true, { workspaceScope });
    writeFileSync(brief, 'revised');
    harness.owner = 'other';
    await settle(offline);
    harness.owner = 'owner';
    expect.soft(first()).toMatchObject({ status: 'delivered', missing: null });
    expect.soft(first().versions[0].files.map(f => readFileSync(f.copy ?? '', 'utf8'))).toEqual(['revised', 'appendix']);

    // A failed first run whose settlement was missed still opens on the document it wrote in the other source.
    const draft = join(notes, 'draft.md');
    const failed = await spawn('failed', 'notes', false, false, { workspaceScope, ...declare('md') });
    writeFileSync(draft, 'draft');
    receipt(failed, 'Write', true, draft);
    harness.owner = 'other';
    await settle(failed, 'task_error', { error: 'unavailable' });
    harness.owner = 'owner';
    expect.soft(list().find(item => item.title === 'Brief' && !item.versions.length)).toMatchObject({ status: 'needsYou', reason: 'failed', expected: [draft] });
  } finally {
    rmSync(folders, { recursive: true, force: true });
  }
});

it('keeps folder relations in a saved version so an old page still loads its own styles', async () => {
  const [page, style] = [join(dir, 'site', 'index.html'), join(dir, 'site', 'assets', 'style.css')];
  mkdirSync(dirname(style), { recursive: true });
  const artifacts = [page, style].map(name => ({ path: name, label: name, kind: 'document', role: 'deliverable', sourceTool: 'Write' }));
  const html = '<html><head><link rel="stylesheet" href="assets/style.css"></head><body>Report</body></html>';
  for (const color of ['red', 'blue']) {
    const run = await spawn(color, 'site', false);
    writeFileSync(page, html);
    writeFileSync(style, `body{color:${color}}`);
    await settle(run, 'task_completed', { artifacts });
  }
  const copy = first().versions[1].files.find(f => f.path === page)?.copy ?? '';
  const rendered = await inlineHtmlAssets(readFileSync(copy, 'utf8'), dirname(copy), async asset => {
    checkItemPreview(asset);
    return readFileSync(asset, 'utf8');
  });
  expect(rendered).toContain('color:red');
});

it('clears a missing file restored in chat without adding a version or hiding a failed run', async () => {
  await deliver('one');
  rmSync(file());
  await settle(await spawn('missing'));
  expect(first()).toMatchObject({ status: 'needsYou', missing: 'brief.md' });
  await chatWrite(file(), 'one', 'restore');
  expect.soft(first()).toMatchObject({ status: 'delivered', reason: null, missing: null });
  expect.soft(first().versions).toHaveLength(1);
  await settle(await spawn('fail'), 'task_error', { error: 'unavailable' });
  await chatWrite(file(), 'one', 'same');
  expect.soft(first()).toMatchObject({ status: 'needsYou', reason: 'failed' });
});

it('attributes a repeated binary write to its turn after a restart', async () => {
  const task = await spawn('binary');
  writeFileSync(file(), Buffer.from([255]));
  await settle(task);
  await new FileCheckpointService().recordUncertainWriteTarget(sessionId, 'earlier', file());
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(first().versions[0].startedAt + 5));
  const start = Date.now();
  await new FileCheckpointService().recordUncertainWriteTarget(sessionId, 'edit', file());
  writeFileSync(file(), Buffer.from([255, 1]));
  db.close();
  open();
  recordChatRevision(sessionId, 'resumed', start, Date.now());
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run']);
  expect(readFileSync(first().versions[0].files[0].copy ?? '')).toEqual(Buffer.from([255, 1]));
});

it('keeps the chat turn on record when a background run writes the same binary file after it', async () => {
  const task = await spawn('binary');
  writeFileSync(file(), Buffer.from([255]));
  await settle(task);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(first().versions[0].startedAt + 5));
  const checkpoints = new FileCheckpointService();
  await checkpoints.recordUncertainWriteTarget(sessionId, 'earlier', file());
  const start = Date.now();
  await checkpoints.recordUncertainWriteTarget(sessionId, 'chat-call', file());
  writeFileSync(file(), Buffer.from([255, 1]));
  await checkpoints.recordUncertainWriteTarget(sessionId, 'background-call', file());
  recordChatRevision(sessionId, 'chat', start, Date.now(), ['chat-call']);
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run']);
});

const pageHtml = '<html><body><p id="out"></p><script src="app.js"></script></body></html>';
const pageScript = (text: string) => `document.getElementById('out').textContent = '${text}';`;
const page = () => join(dir, 'index.html');
const script = () => join(dir, 'app.js');
/** The real Write roles: a page is a deliverable, a script is material. */
const written = (name: string) => (
  { path: name, label: name, kind: 'document', role: resolveWrittenFileArtifactRole(name), sourceTool: 'Write' });
const pageArtifacts = () => [page(), script()].map(written);

/** Open a saved page the way the preview does, reading each file through the read check. */
async function openVersion(index: number) {
  const copy = first().versions[index].files.find(f => f.path === page())?.copy ?? '';
  checkItemPreview(copy);
  return inlineHtmlAssets(readFileSync(copy, 'utf8'), dirname(copy), async asset => {
    checkItemPreview(asset);
    return readFileSync(asset, 'utf8');
  });
}

const shown = async (...versions: number[]) => Promise.all(versions.map(async index =>
  (await openVersion(index)).match(/textContent = '(.*)'/)?.[1]));

/** The receipt a run's own tool call leaves; a foreground turn has no task. */
function receipt(task: SessionCommandTask | undefined, name = 'Write', success = true, target = script()) {
  const id = `${name}-${success}-${task?.id ?? 'chat'}`;
  observe(sessionId, { type: 'tool_call_start', data: { id, name, arguments: { file_path: target } } }, task?.id);
  observe(sessionId, { type: 'tool_call_end', data: { toolCallId: id, success, output: '',
    metadata: { artifact: { ...written(target), sourceTool: name } } } }, task?.id);
}

async function runPage(text: string, options: { declared: boolean; html: string; artifacts: boolean; missed?: boolean } = { declared: true, html: pageHtml, artifacts: true }) {
  const run = await spawn(text, 'site', false, false, options.declared
    ? { options: { mode: 'normal', requestedOutputs: { outputs: [{ file: 'index.html', format: 'html' }], inputs: [] } } } : {});
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt));
  await new FileCheckpointService().createCheckpoint(sessionId, text, script());
  writeFileSync(page(), options.html);
  writeFileSync(script(), pageScript(text));
  receipt(run);
  if (options.missed) harness.owner = 'signed-out';
  await settle(run, 'task_completed', options.artifacts ? { artifacts: pageArtifacts() } : {});
  harness.owner = 'owner';
}

it('opens each saved page with the undeclared script it had after background and chat revisions', async () => {
  expect(pageArtifacts().map(a => a.role)).toEqual(['deliverable', 'material']);
  await runPage('First draft');
  await runPage('Second draft');
  expect.soft(await shown(1, 0)).toEqual(['First draft', 'Second draft']);
  await chatWrite(script(), pageScript('Chat draft'), 'reword');
  await chatWrite(script(), pageScript('Chat draft'), 'unchanged');
  writeFileSync(script(), pageScript('Not delivered'));
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run', 'run']);
  expect(await shown(2, 1, 0)).toEqual(['First draft', 'Second draft', 'Chat draft']);
});

it('keeps a page script apart from required files and inside the item read check', async () => {
  await runPage('First draft');
  const [saved] = first().versions[0].files;
  expect(first().expected).toEqual([page()]);
  expect(first().versions[0].files.map(f => f.path)).toEqual([page()]);
  expect(saved.assets?.map(a => a.path)).toEqual([script()]);
  const copy = saved.assets?.[0].copy ?? '';
  checkItemPreview(copy);
  expect(() => checkItemPreview(copy, true)).toThrow('not_found');
  expect(() => checkItemPreview(join(dirname(copy), 'other.js'))).toThrow('not_found');
  harness.owner = 'other';
  expect(() => checkItemPreview(copy)).toThrow('not_found');
  harness.owner = 'owner';
  db.prepare('UPDATE sessions SET working_directory=?').run(join(dir, 'other'));
  expect(() => checkItemPreview(copy)).toThrow('not_found');
  db.prepare('UPDATE sessions SET working_directory=?').run(dir);
  rmSync(script());
  await settle(await spawn('again', 'site', false));
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
});

it('adds the script to a new version when a chat turn writes it after the page was delivered', async () => {
  const run = await spawn('page', 'site', false);
  writeFileSync(page(), pageHtml);
  await settle(run, 'task_completed', { artifacts: pageArtifacts().slice(0, 1) });
  expect(first().versions[0].files[0].assets).toBeUndefined();
  await chatWrite(join(dir, 'unrelated.js'), pageScript('Unrelated'), 'unrelated');
  expect(first().versions).toHaveLength(1);
  await chatWrite(script(), pageScript('Late draft'), 'late');
  expect(first().versions.map(v => v.source)).toEqual(['chat', 'run']);
  expect(await shown(0)).toEqual(['Late draft']);
});

it('records a background revision that only rewrote the page script, also when its settlement was missed', async () => {
  await runPage('First draft', { declared: false, html: pageHtml, artifacts: true });
  await runPage('Second draft', { declared: false, html: pageHtml, artifacts: false });
  expect(await shown(1, 0)).toEqual(['First draft', 'Second draft']);
  await runPage('Third draft', { declared: false, html: pageHtml, artifacts: false, missed: true });
  expect(first().versions.map(v => v.files.length)).toEqual([1, 1, 1]);
  expect(await shown(2, 1, 0)).toEqual(['First draft', 'Second draft', 'Third draft']);
});

it('records a background revision of a page stylesheet that the request filter does not treat as a result', async () => {
  const style = join(dir, 'index.css');
  const prompt = 'Restyle index.html';
  for (const color of ['red', 'blue']) {
    const run = await spawn(color, 'site', false, false, { prompt });
    if (color === 'red') writeFileSync(page(), '<link rel="stylesheet" href="index.css"><p>Report</p>');
    writeFileSync(style, `p { color: ${color} }`);
    receipt(run, 'Write', true, style);
    await settle(run, 'task_completed', color === 'red' ? { artifacts: [written(page())] } : {});
  }
  expect(first().versions.map(v => v.files.map(f => f.path))).toEqual([[page()], [page()]]);
  expect(await openVersion(1)).toContain('color: red');
  expect(await openVersion(0)).toContain('color: blue');
});

it('never takes a page script another turn wrote for the work of an overlapping background run', async () => {
  await runPage('First draft', { declared: false, html: pageHtml, artifacts: true });
  const run = await spawn('explain', 'site', false);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt));
  await new FileCheckpointService().createCheckpoint(sessionId, 'other-turn', script());
  writeFileSync(script(), pageScript('Unfinished draft'));
  receipt(undefined);
  receipt(run, 'Read');
  receipt(run, 'Write', false);
  await settle(run);
  expect(first().versions[0]).toMatchObject({ files: [], text: expect.stringContaining('Report prepared.') });
  expect(first().versions).toHaveLength(2);
  expect(await shown(1)).toEqual(['First draft']);
});

it('notes a page script it cannot keep and never copies one from outside the workspace', async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'item-outside-')));
  try {
    writeFileSync(join(outside, 'private.js'), 'private');
    symlinkSync(join(outside, 'private.js'), join(dir, 'linked.js'));
    writeFileSync(join(dir, 'large.js'), Buffer.alloc(ITEM_COPY_MAX_BYTES + 1, ' '));
    const html = ['app.js', 'linked.js', 'large.js', 'absent.js', 'https://example.com/lib.js']
      .map(name => `<script src="${name}"></script>`).join('');
    await runPage('First draft', { declared: true, html, artifacts: true });
    expect(first().status).toBe('delivered');
    const assets = first().versions[0].files[0].assets ?? [];
    expect(assets.map(a => [a.path, Boolean(a.copy)])).toEqual([
      [script(), true], [join(dir, 'linked.js'), false], [join(dir, 'large.js'), false]]);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

// Requests go through the registered handlers, the way the app and the web server send them.
type Handler = (event: null, request: unknown) => Promise<unknown>;
function channels() {
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (name: string, handler: Handler) => handlers.set(name, handler) } as never;
  registerWorkspaceHandlers(ipc, () => null, () => null, () => null);
  registerCaptureHandlers(ipc);
  registerLibraryHandlers(ipc);
  return handlers;
}
const request = async (domain: string, action: string, payload: unknown) =>
  await channels().get(domain)?.(null, { action, payload }) as IPCResponse;
const workspace = (action: string, payload: unknown) => request(IPC_DOMAINS.WORKSPACE, action, payload);
const refused = { success: false, error: { code: 'not_found', message: 'not_found' } };
const versionsRoot = () => join(dir, 'data', ITEM_VERSION_DIRECTORY);
async function savedCopy() {
  await deliver('private');
  return first().versions[0].files[0].copy ?? '';
}

it.each<[string, (copy: string) => unknown]>([
  ['exportBundle', copy => ({ files: [{ path: copy }], outputDir: join(dir, 'out') })],
  ['exportBundle', copy => ({ files: [{ path: file() }], outputDir: ` ${dirname(copy)} ` })],
  ['exportBundle', () => ({ files: [{ path: file() }], outputDir: versionsRoot() })],
  ['listFiles', () => ({ dirPath: versionsRoot() })],
  ['listFiles', copy => ({ dirPath: dirname(copy) })],
  ['findFile', () => ({ dirPath: versionsRoot(), name: 'brief.md' })],
  ['setCurrent', () => ({ dir: ` ${versionsRoot()}` })],
  ['exportCanvasPptx', copy => ({ images: [{ imagePath: copy }], outputName: 'x' })],
  ['createFolder', copy => ({ dirPath: join(dirname(copy), 'new') })],
])('⑤ refuses %s on the saved versions of another user', async (action, payload) => {
  const copy = await savedCopy();
  harness.owner = 'other';
  expect(await workspace(action, payload(copy))).toEqual(refused);
  expect(readdirSync(dirname(copy))).toEqual(['brief.md']);
  expect(readdirSync(versionsRoot())).toHaveLength(1);
});

it('⑤ never bundles or finds a saved version reached through its parent folder', async () => {
  const copy = await savedCopy();
  writeFileSync(join(dir, 'open.md'), 'open');
  harness.owner = 'other';
  const relative = { path: copy.slice(dir.length + 1) };
  const bundle = await workspace('exportBundle', { files: [relative, { path: 'open.md' }], workingDirectory: dir, outputDir: join(dir, 'out') });
  const zip = await JSZip.loadAsync(readFileSync((bundle.data as { filePath: string }).filePath));
  expect(Object.keys(zip.files).filter(name => name.endsWith('.md'))).toEqual(['files/open.md']);
  expect(await workspace('exportBundle', { files: [relative], workingDirectory: dir, outputDir: join(dir, 'out') })).toMatchObject({ success: false });
  expect(await workspace('findFile', { dirPath: dir, name: 'brief.md' })).toEqual({ success: true, data: [{ name: 'brief.md', path: file() }] });
});

it('⑤ recognises a saved version named in another letter case or through a linked folder', async () => {
  const copy = await savedCopy();
  harness.owner = 'other';
  const shouted = copy.replace(ITEM_VERSION_DIRECTORY, ITEM_VERSION_DIRECTORY.toUpperCase());
  // Only a disk that ignores case has a file here.
  if (existsSync(shouted)) expect(await workspace('readFile', { filePath: shouted })).toEqual(refused);
  symlinkSync(dirname(copy), join(dir, 'linked'));
  for (const [action, name] of [['readFile', 'brief.md'], ['createFile', 'new.md']]) {
    expect(await workspace(action, { filePath: join(dir, 'linked', name) })).toEqual(refused);
  }
  expect(readdirSync(dirname(copy))).toEqual(['brief.md']);
});

it('⑤ refuses capture and library import of another user’s saved version', async () => {
  const copy = await savedCopy();
  harness.owner = 'other';
  expect(await request(IPC_DOMAINS.CAPTURE, 'importFiles', { filePaths: [copy] }))
    .toMatchObject({ data: [{ path: copy, success: false, error: 'not_found' }] });
  expect(await request(IPC_DOMAINS.LIBRARY, 'importFiles', { paths: [copy] }))
    .toMatchObject({ data: { items: [], errors: [{ path: copy, message: 'not_found' }] } });
});

it('⑤ lets the owner read and export a saved version but never publish, share or change it', async () => {
  const copy = await savedCopy();
  expect(await workspace('readFile', { filePath: copy })).toEqual({ success: true, data: 'private' });
  const bundle = await workspace('exportBundle', { files: [{ path: copy }], outputDir: join(dir, 'out') });
  const zip = await JSZip.loadAsync(readFileSync((bundle.data as { filePath: string }).filePath));
  expect(await zip.file('files/brief.md')?.async('string')).toBe('private');
  for (const action of ['writeFile', 'createFile', 'publishVersion', 'createShareLink', 'updateShareLinkTtl', 'pushShareLink']) {
    expect(await workspace(action, { filePath: copy, content: 'changed' })).toEqual(refused);
  }
  expect(await workspace('importDesignImage', { dataUrl: '', outputPath: copy })).toEqual(refused);
  expect(readFileSync(copy, 'utf8')).toBe('private');
  // Folders and files of the workspace itself stay open to every action.
  expect(await workspace('listFiles', { dirPath: dir })).toMatchObject({ success: true, data: expect.arrayContaining([expect.objectContaining({ name: 'brief.md' })]) });
  expect(await workspace('writeFile', { filePath: file(), content: 'next' })).toMatchObject({ success: true });
});

/** One recorded write, the way the tool executor does it: a row before, the digest after. Binary files get no digest. */
async function recordWrite(call: string, content: string, target = file(), digest = true) {
  const checkpoints = new FileCheckpointService();
  const id = await checkpoints.createCheckpoint(sessionId, call, target);
  if (!id) throw new Error('no checkpoint');
  writeFileSync(target, content);
  if (digest) await checkpoints.finalizeCheckpointDigest(id, target);
}

/** The same, made by a background run through its own tool call. */
async function runWrite(task: SessionCommandTask, content: string, fileName = 'brief.md') {
  await recordWrite(fileName, content, join(dir, fileName));
  ownWrite(task, fileName);
}

async function openRun(submission: string, ...input: [output?: boolean, appendix?: boolean]) {
  const run = await spawn(submission, 'brief', ...input);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
  return run;
}

/** File versions only, newest first. A text answer is kept as a version without files. */
const fileVersions = () => first().versions.filter(version => version.files.length)
  .map(version => [version.source, ...version.files.map(f => readFileSync(f.copy ?? '', 'utf8'))]);
const failTurn = { type: 'error', data: { message: 'No reply', code: 'RUN_FAILED' } } as AgentEvent;

it.each([
  ['declares nothing', false, true], ['declares nothing, digest unknown', false, false],
  ['declares the file', true, true], ['declares the file, digest unknown', true, false],
])('a text-only run that %s never claims the draft of a chat turn that failed meanwhile', async (_name, declared, digest) => {
  await deliver('one');
  const [original] = first().versions;
  const run = await openRun('two', declared);
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', 'failed foreground draft', file(), digest);
    await emit(toolEnd('chat-edit'));
    await settle(run);
    await emit(failTurn);
  });
  expect(first()).toMatchObject({ status: 'delivered', reason: null, missing: null });
  expect(fileVersions()).toEqual([['run', 'one']]);
  expect(first().versions.find(version => version.id === original.id)).toEqual(original);
  // The answer the run did give is kept, without any file.
  expect(first().versions[0]).toMatchObject({ source: 'run', files: [], text: expect.stringContaining('Report prepared.') });
});

it('a text-only run whose settlement was missed leaves the draft of a chat turn alone as well', async () => {
  await deliver('one');
  const run = await openRun('two', false);
  await recordWrite('chat-edit', 'failed foreground draft');
  harness.owner = 'signed-out';
  await settle(run);
  harness.owner = 'owner';
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'one']]);
});

it.each([true, false])('a run that writes the file itself adds exactly one version, the latest (declared: %s)', async declared => {
  await deliver('one');
  const run = await openRun('two', declared);
  await runWrite(run, 'two');
  await settle(run);
  expect(first().versions).toHaveLength(2);
  expect(fileVersions()).toEqual([['run', 'two'], ['run', 'one']]);
});

it.each([
  [true, 'failed foreground draft'], [false, 'failed foreground draft'],
  // Undoing the run by hand brings back exactly what the version before holds. It is still not the run's result.
  [true, 'one'], [false, 'one'],
])('a run keeps what it wrote when a failing chat turn writes over it before the run settles (declared: %s, chat wrote: %s)', async (declared, draft) => {
  await deliver('one');
  const run = await openRun('two', declared);
  await runWrite(run, 'two');
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', draft);
    await emit(toolEnd('chat-edit'));
    await settle(run);
    await emit(failTurn);
  });
  expect(list()).toHaveLength(1);
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'two'], ['run', 'one']]);
  expect(first().versions).toHaveLength(2);
});

it.each(['one', 'failed foreground draft'])('a run whose settlement was missed keeps what it wrote after a chat turn wrote: %s', async draft => {
  await deliver('one');
  const run = await openRun('two', false);
  await runWrite(run, 'two');
  await recordWrite('chat-edit', draft);
  harness.owner = 'signed-out';
  await settle(run);
  harness.owner = 'owner';
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'two'], ['run', 'one']]);
});

it.each(['one', 'failed foreground draft'])('a run keeps what its own command wrote after a chat turn wrote: %s', async draft => {
  await deliver('one');
  const run = await openRun('two', false);
  observe(sessionId, { type: 'tool_call_start', data: { id: 'shell', name: 'Bash', arguments: { command: 'sort -o brief.md brief.md' } } } as AgentEvent, run.id);
  await recordWrite('shell', 'from a command');
  await recordWrite('chat-edit', draft);
  await settle(run);
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'from a command'], ['run', 'one']]);
});

it.each(['its own tool', 'a command'])('a run that wrote twice keeps the second content when a chat turn brings back the first: %s', async second => {
  await deliver('one');
  const run = await openRun('two', false);
  await runWrite(run, 'two');
  if (second === 'a command') {
    observe(sessionId, { type: 'tool_call_start', data: { id: 'shell', name: 'Bash', arguments: { command: 'sort -o brief.md brief.md' } } } as AgentEvent, run.id);
    await recordWrite('shell', 'three');
  } else await runWrite(run, 'three');
  await recordWrite('chat-edit', 'two');
  await settle(run);
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'three'], ['run', 'one']]);
});

it.each(['two', 'one'])('records a successful chat revision that a run still going wrote over with: %s', async content => {
  await deliver('one');
  const run = await openRun('two', false);
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', 'shorter');
    await emit(toolEnd('chat-edit'));
    await runWrite(run, content);
  });
  expect(first().status).toBe('working');
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'one']]);
  await settle(run);
  expect(first().status).toBe('delivered');
  // The turn started after the run, so it stays the newest version whichever ends first.
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', content], ['run', 'one']]);
});

it.each([true, false])('a run that wrote nothing adds no file version when a chat turn edits the file and undoes it (declared: %s)', async declared => {
  await deliver('one');
  const run = await openRun('two', declared);
  await recordWrite('chat-edit', 'chat draft');
  await recordWrite('chat-undo', 'one');
  await settle(run);
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  expect(fileVersions()).toEqual([['run', 'one']]);
});

it('a run keeps the page script it wrote when a chat turn writes over it before the run settles', async () => {
  await runPage('First draft', { declared: false, html: pageHtml, artifacts: true });
  const run = await spawn('second', 'site', false);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
  await recordWrite('own', pageScript('Second draft'), script());
  receipt(run);
  await recordWrite('chat-edit', pageScript('Unfinished draft'), script());
  await settle(run);
  expect(await shown(0, 1)).toEqual(['Second draft', 'First draft']);
});

it.each([
  ['puts the script back as it was', () => recordWrite('chat-edit', pageScript('First draft'), script())],
  ['leaves a page that no longer loads the script', () => recordWrite('chat-edit', '<html><body>Unfinished</body></html>', page())],
])('a run keeps the page script it wrote when a chat turn %s', async (_name, chat) => {
  await runPage('First draft', { declared: false, html: pageHtml, artifacts: true });
  const run = await spawn('second', 'site', false);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
  await recordWrite('own', pageScript('Second draft'), script());
  receipt(run);
  await chat();
  await settle(run);
  expect(first().versions).toHaveLength(2);
  expect(await shown(0, 1)).toEqual(['Second draft', 'First draft']);
});

it('records a chat revision of a page script while the page itself is the unfinished draft of a run', async () => {
  await runPage('First draft', { declared: false, html: pageHtml, artifacts: true });
  const run = await spawn('second', 'site', false);
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(run.createdAt + 1));
  await recordWrite('own', '<html><body>Unfinished</body></html>', page());
  receipt(run, 'Write', true, page());
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', pageScript('Chat draft'), script());
    await emit(toolEnd('chat-edit'));
  });
  expect(first().versions.map(version => version.source)).toEqual(['chat', 'run']);
  expect(await shown(0, 1)).toEqual(['Chat draft', 'First draft']);
});

it('a run delivers its own file next to the last delivery of a file a chat turn left unfinished', async () => {
  const both = await openRun('one', true, true);
  await runWrite(both, 'one');
  await runWrite(both, 'table', 'appendix.md');
  await settle(both);
  const run = await openRun('two', true, true);
  await runWrite(run, 'two');
  await recordWrite('chat-edit', 'unfinished table', join(dir, 'appendix.md'));
  await settle(run);
  expect(first()).toMatchObject({ status: 'delivered', missing: null });
  expect(fileVersions()).toEqual([['run', 'two', 'table'], ['run', 'one', 'table']]);
});

it('a run still claims what its own command wrote, also after a chat turn touched the file', async () => {
  await deliver('one');
  const run = await openRun('two', false);
  await recordWrite('chat-edit', 'chat draft');
  // Bash leaves a record under the call that ran it, but no receipt. A program numbers its own calls.
  observe(sessionId, { type: 'tool_call_start', data: { id: 'shell', name: 'Bash', arguments: { command: 'sort -o brief.md brief.md' } } } as AgentEvent, run.id);
  await vi.waitFor(async () => {
    await recordWrite('shell:nested:1', 'from a command');
    const last = db.prepare("SELECT max(created_at) FROM file_checkpoints WHERE message_id='chat-edit'").pluck().get() as number;
    expect(Date.now()).toBeGreaterThan(last + 1);
  });
  await settle(run);
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'from a command'], ['run', 'one']]);
});

it.each(['the run answers after the turn', 'the run answers during the turn'])('records a successful chat revision once while a text-only run is open: %s', async order => {
  await deliver('one');
  const run = await openRun('explain', false);
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', 'shorter');
    await emit(toolEnd('chat-edit'));
    if (order.includes('during')) await settle(run);
  });
  if (order.includes('after')) {
    // The run is still going, so the card says so. The chat revision is on it already.
    expect(first().status).toBe('working');
    expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'one']]);
    await settle(run);
  }
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'one']]);
});

it('keeps the unfinished file of a run that is still going out of a chat revision', async () => {
  const both = await openRun('one', true, true);
  await runWrite(both, 'one');
  await runWrite(both, 'table', 'appendix.md');
  await settle(both);
  const run = await openRun('two', true, true);
  await runWrite(run, 'unfinished table', 'appendix.md');
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', 'shorter');
    await emit(toolEnd('chat-edit'));
  });
  expect(first().status).toBe('working');
  expect(fileVersions()).toEqual([['chat', 'shorter', 'table'], ['run', 'one', 'table']]);
  await settle(run, 'task_error', { error: 'unavailable' });
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'failed' });
  expect(fileVersions()).toHaveLength(2);
});

it.each([['finishes', undefined, 'delivered', [['chat', 'by the chat turn']]], ['fails', failTurn, 'needsYou', []]] as const)(
  'a first run that wrote nothing leaves the file to the chat turn that %s', async (_name, end, status, versions) => {
    const run = await openRun('first');
    await desktopTurn(async emit => {
      await recordWrite('chat-edit', 'by the chat turn');
      await emit(toolEnd('chat-edit'));
      await settle(run);
      expect(first()).toMatchObject({ status: 'needsYou', reason: 'missing', missing: 'brief.md', versions: [] });
      if (end) await emit(end);
    });
    expect(first().status).toBe(status);
    expect(fileVersions()).toEqual(versions);
  });

it('records a chat revision made by a program the turn ran', async () => {
  await deliver('one');
  await desktopTurn(async emit => {
    await recordWrite('program:nested:1', 'shorter');
    await emit(toolEnd('program'));
  });
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'one']]);
});

it('says the last attempt did not finish when the app was quit while the run was working', async () => {
  await deliver('one');
  const run = await openRun('two');
  Object.assign(manager, { getBackgroundTaskState: () => undefined });
  center.beginStopIntentShutdown();
  await settle(run, 'task_cancelled');
  expect(first()).toMatchObject({ status: 'needsYou', reason: 'interrupted' });
  expect(fileVersions()).toEqual([['run', 'one']]);
  expect(first().versions).toHaveLength(1);
});

/** Write other files until rewind, which keeps 50 checkpoints per session, has given up every earlier one. */
async function rollHistory() {
  for (let i = 0; i < 50; i++) await recordWrite(`other-${i}`, `note ${i}`, join(dir, `note-${i}.txt`));
  expect(db.prepare('SELECT count(*) AS kept, sum(file_path=?) AS brief FROM file_checkpoints').get(file())).toEqual({ kept: 50, brief: 0 });
}
const retired = () => db.prepare('SELECT count(*) FROM retired_writes').pluck().get();

it.each([
  [true, 'failed foreground draft'], [false, 'failed foreground draft'], [true, 'one'], [false, 'one'],
])('a run keeps what it wrote after rewind gave up the records of both writers (declared: %s, chat wrote: %s)', async (declared, draft) => {
  await deliver('one');
  const run = await openRun('two', declared);
  await runWrite(run, 'two');
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', draft);
    await emit(toolEnd('chat-edit'));
    await rollHistory();
    await settle(run);
    await emit(failTurn);
  });
  expect(list()).toHaveLength(1);
  expect(first()).toMatchObject({ status: 'delivered', reason: null });
  expect(fileVersions()).toEqual([['run', 'two'], ['run', 'one']]);
  expect(first().versions).toHaveLength(2);
});

it.each([[true, true], [false, true], [true, false], [false, false]])(
  'a text-only run never claims a chat draft whose record rewind gave up (declared: %s, digest: %s)', async (declared, digest) => {
    await deliver('one');
    const [original] = first().versions;
    const run = await openRun('two', declared);
    await desktopTurn(async emit => {
      await recordWrite('chat-edit', 'failed foreground draft', file(), digest);
      await emit(toolEnd('chat-edit'));
      await rollHistory();
      await settle(run);
      await emit(failTurn);
    });
    expect(first()).toMatchObject({ status: 'delivered', reason: null });
    expect(fileVersions()).toEqual([['run', 'one']]);
    expect(first().versions.find(version => version.id === original.id)).toEqual(original);
  });

it('a text-only run never claims a chat draft written to a target rewind could not snapshot, once that note is gone', async () => {
  await deliver('one');
  const run = await openRun('two', false);
  const checkpoints = new FileCheckpointService();
  await checkpoints.recordUncertainWriteTarget(sessionId, 'chat-shell', file());
  // The second write to one target is noted under the first.
  await checkpoints.recordUncertainWriteTarget(sessionId, 'chat-shell-2', file());
  writeFileSync(file(), 'failed foreground draft');
  for (let i = 0; i < 50; i++) await checkpoints.recordUncertainWriteTarget(sessionId, `other-${i}`, join(dir, `note-${i}.txt`));
  expect(db.prepare('SELECT count(*) FROM file_checkpoints WHERE file_path=?').pluck().get(file())).toBe(0);
  expect(db.prepare('SELECT call FROM retired_writes ORDER BY call').pluck().all()).toEqual(['chat-shell', 'chat-shell-2']);
  await settle(run);
  expect(first().status).toBe('delivered');
  expect(fileVersions()).toEqual([['run', 'one']]);
});

it('a run still claims what its command wrote when the command returns after rewind gave up its record', async () => {
  await deliver('one');
  const run = await openRun('two', false);
  observe(sessionId, { type: 'tool_call_start', data: { id: 'shell', name: 'Bash', arguments: { command: 'sleep 9; sort -o brief.md brief.md' } } } as AgentEvent, run.id);
  const checkpoints = new FileCheckpointService();
  const pending = await checkpoints.createCheckpoint(sessionId, 'shell', file());
  await recordWrite('chat-edit', 'chat draft');
  await rollHistory();
  writeFileSync(file(), 'from a command');
  await checkpoints.finalizeCheckpointDigest(pending ?? '', file());
  await settle(run);
  expect(fileVersions()).toEqual([['run', 'from a command'], ['run', 'one']]);
});

it.each([['with a run open', true], ['with no run open', false]])('records a chat revision after rewind gave up its record: %s', async (_name, busy) => {
  await deliver('one');
  const run = busy ? await openRun('two', false) : undefined;
  await desktopTurn(async emit => {
    await recordWrite('chat-edit', 'shorter');
    await emit(toolEnd('chat-edit'));
    // The run writes over the edit. What the turn left there is still the turn's result.
    if (run) await runWrite(run, 'two');
    await rollHistory();
  });
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'one']]);
  // Nothing needs the retired records of a finished turn, unless a run is still open.
  expect(retired()).toBe(run ? 2 : 0);
  if (!run) return;
  await settle(run);
  expect(fileVersions()).toEqual([['chat', 'shorter'], ['run', 'two'], ['run', 'one']]);
  await desktopTurn(async emit => { await recordWrite('chat-next', 'next', join(dir, 'note.txt')); await emit(toolEnd('chat-next')); });
  expect(retired()).toBe(0);
});

it('a first run that declared nothing keeps what it wrote after rewind gave up the records of both writers', async () => {
  // The item opens only when this run settles, so nothing marks the session before that.
  const run = await openRun('first', false);
  await runWrite(run, 'one');
  await recordWrite('chat-edit', 'failed foreground draft');
  await rollHistory();
  expect(list()).toHaveLength(0);
  await settle(run, 'task_completed', { artifacts: [
    { path: file(), label: 'brief.md', kind: 'document', role: 'deliverable', sourceTool: 'Write' },
  ] });
  expect(fileVersions()).toEqual([['run', 'one']]);
});

it('keeps no content for a session without an item, and nothing once a turn or the session is over', async () => {
  const contents = () => db.prepare('SELECT count(before) FROM retired_writes').pluck().get();
  await recordWrite('edit-1', 'first');
  await recordWrite('edit-2', 'second');
  await rollHistory();
  expect([retired(), contents()]).toEqual([2, 0]);
  await deliver('one');
  const more = async () => {
    await recordWrite('edit-3', 'third');
    await recordWrite('edit-4', 'fourth');
    await rollHistory();
    expect(contents()).toBeGreaterThan(0);
  };
  await more();
  await desktopTurn(async emit => { await recordWrite('chat-next', 'next', join(dir, 'note.txt')); await emit(toolEnd('chat-next')); });
  expect(retired()).toBe(0);
  await more();
  db.pragma('foreign_keys = ON');
  db.prepare('DELETE FROM sessions WHERE id=?').run(sessionId);
  expect(retired()).toBe(0);
});
