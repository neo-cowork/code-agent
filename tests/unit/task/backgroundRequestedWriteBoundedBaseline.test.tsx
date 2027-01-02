// @vitest-environment jsdom
// ============================================================================
// Bounded run-start evidence for delegated empty-final file receipts.
// The whole-workspace listing is intentionally lossy (2,000 entries, skipped out/):
// these regressions go through SessionCommandCenter.spawn → TaskManager.startBackgroundTask
// → backgroundRunFinish → the SQLite terminal row → the rendered parent card, with only
// the model boundary scripted. The named file is written strictly after that startup probe.
// ============================================================================

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { captureWorkspaceSnapshot } from '../../../src/host/agent/workspaceSnapshot';
import { requestedFormatMentions } from '../../../src/host/agent/runtime/deliverableDiskCheck';
import { asksToRewrite } from '../../../src/host/agent/runtime/gluedFileNames';
import { analyzeRequestedOutputs } from '../../../src/host/agent/runtime/requestedOutputs';
import { checkBackgroundWrites } from '../../../src/host/task/requestedOutputSlots';
import { checkUndeclaredWrites } from '../../../src/host/task/undeclaredBackgroundWrites';
import type { TaskManagerEvent } from '../../../src/host/task/taskManagerTypes';

const host = vi.hoisted(() => ({
  workspace: '',
  duringRun: undefined as (() => void) | undefined,
  final: undefined as Message | undefined,
  replies: [] as string[],
  toolMessages: [] as Message[],
  addMessage: vi.fn(),
  wake: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const ui = vi.hoisted(() => ({
  translations: null as unknown,
  invoke: vi.fn(),
  invokeDomain: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: host.logger,
  createLogger: () => host.logger,
}));

// Only the model boundary is scripted. File writes happen in duringRun, after TaskManager
// has captured the workspace listing and the bounded run-start probes.
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    private readonly messages: Message[] = [
      ...host.toolMessages,
      { id: 'assistant-final', role: 'assistant', content: host.replies.shift() ?? '', timestamp: Date.now() },
    ];
    sendMessage = vi.fn(async (prompt: string, _attachments: unknown, _options: unknown, metadata: Message['metadata']) => {
      this.messages[0].content = prompt;
      this.messages[0].metadata = metadata;
      host.duringRun?.();
      host.final = this.messages.at(-1);
    });
    setSessionId = vi.fn();
    setMessages = vi.fn();
    setWorkingDirectory = vi.fn();
    setWorkspaceScopeAuthority = vi.fn();
    getMessages = () => this.messages;
  },
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => [] },
  hasInteractiveUi: () => false,
}));

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: () => host.workspace ? { workingDirectory: host.workspace, messages: [] } : undefined,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: host.addMessage, getMessages: () => host.toolMessages.slice(0, 1) }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => {
      if (name === 'Write' || name === 'Edit') return { permissionLevel: 'write' };
      if (name === 'Read') return { permissionLevel: 'read' };
      return undefined;
    },
  }),
}));

vi.mock('../../../src/host/mcp/logCollector', () => ({
  logCollector: new Proxy({}, { get: () => () => undefined }),
}));
vi.mock('../../../src/host/services/infra/browserService', () => ({
  browserService: new Proxy({}, { get: () => () => undefined }),
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: ui.translations, language: 'zh' }),
}));
vi.mock('../../../src/renderer/stores/swarmStore', () => ({
  useSwarmStore: (selector: (state: unknown) => unknown) => selector({ agents: [], activeSessionId: 'session-1', messages: [] }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => ui.invoke(...args),
    invokeDomain: (...args: unknown[]) => ui.invokeDomain(...args),
  },
}));

import { markSessionCommandTaskRunning, recoverInterruptedSessionCommandTasks } from '../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { buildDelegatedTaskPrompt } from '../../../src/host/services/commandCenter/delegationGuidance';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import * as commandCenter from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { projectTerminalResult } from '../../../src/host/services/commandCenter/terminalResultProjection';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { zh } from '../../../src/renderer/i18n/zh';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const SESSION_ID = 'session-1';
const TOOL_CALL_ID = 'delegate-call-1';
const SHORT_NAME = '会议行动项';

interface Projection {
  event: TaskManagerEvent;
  row: { status: string; taskJson: string };
  stored: Task;
  parentChat: string;
  headline: string;
}

function persistedRows(): Message[] {
  return host.addMessage.mock.calls.map((call) => call[1] as Message);
}

function renderParentChat(task: Task, rows: Message[]): { text: string; headline: string } {
  const delegateCall: ToolCall = {
    id: TOOL_CALL_ID,
    name: 'delegate_task',
    arguments: { description: '整理会议行动项' },
    result: {
      toolCallId: TOOL_CALL_ID, success: true, output: 'accepted',
      metadata: { sessionTask: { tasks: [{ taskId: task.id }] } },
    },
  };
  const transcript: Message[] = [
    { id: 'user-1', role: 'user', content: '整理会议行动项', timestamp: 1 },
    { id: 'assistant-1', role: 'assistant', content: '我派一个后台助手去整理。', timestamp: 2, toolCalls: [delegateCall] },
    ...rows.map((message, index) => ({ ...message, timestamp: 3 + index })),
  ];
  const turns = projectTurns(transcript, SESSION_ID, false);
  const view = render(<>{turns.turns.flatMap((turn) => turn.nodes.map((node) => (
    <TraceNodeRenderer key={node.id} node={node} />
  )))}</>);
  const text = {
    text: view.container.textContent ?? '',
    headline: view.queryByTestId('delegation-headline')?.textContent ?? '',
  };
  view.unmount();
  return text;
}

async function project(expectedStatus: 'completed' | 'failed', args?: Record<string, unknown>, reply = ''): Promise<Projection> {
  host.replies = [reply];
  host.wake.mockReset();
  const manager = new TaskManager({ maxConcurrentTasks: 1 });
  manager.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
  const terminal: TaskManagerEvent[] = [];
  manager.on('event', (event: TaskManagerEvent) => {
    if (event.type === 'task_error' || event.type === 'task_completed' || event.type === 'task_cancelled') terminal.push(event);
  });
  const center = new SessionCommandCenter(manager, {
    projectTerminalResult,
    persistMemberInput: vi.fn(),
    wakeForegroundBrain: host.wake,
  });
  const workspaceScope = createWorkspaceScope('project-1', [{
    sourceId: 'primary', path: host.workspace, role: 'primary', access: 'read_write',
  }]);
  let taskId: string;
  if (args) {
    const access = vi.spyOn(commandCenter, 'getSessionCommandCenter').mockReturnValue(center);
    try {
      const result = await executeDelegateTask({
        title: '整理会议行动项', short_name: SHORT_NAME, lane_key: 'meeting-actions',
        submission_key: TOOL_CALL_ID, prompt: host.toolMessages[0].content, ...args,
      }, {
        sessionId: SESSION_ID, currentToolCallId: TOOL_CALL_ID, sourceMessageId: 'request',
        workspaceScope, workingDir: host.workspace, logger: host.logger, emit: vi.fn(), abortSignal: new AbortController().signal,
      }, async () => ({ allow: true }));
      expect(result.ok).toBe(true);
      taskId = center.list(SESSION_ID)[0].id;
    } finally {
      access.mockRestore();
    }
  } else {
    const spawned = await center.spawn({
      sessionId: SESSION_ID, title: '整理会议行动项', shortName: SHORT_NAME,
      laneKey: 'meeting-actions', submissionKey: `meeting-actions-${Date.now()}`,
      prompt: host.toolMessages[0].content, workspaceScope, toolCallId: TOOL_CALL_ID,
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    taskId = spawned.task.id;
  }
  const settled = { timeout: 5000, interval: 25 };
  if (!args) await vi.waitFor(() => expect(center.list(SESSION_ID)[0]?.status).toBe(expectedStatus), settled);
  await vi.waitFor(() => expect(persistedRows().some((message) => message.metadata?.backgroundTaskResult || message.metadata?.backgroundTaskStopped)).toBe(true), settled);
  await vi.waitFor(() => expect(terminal).toHaveLength(1), settled);

  if (center.list(SESSION_ID)[0].status === 'failed') {
    await vi.waitFor(() => expect(persistedRows().some(message => message.metadata?.backgroundTaskStopped)).toBe(true), settled);
  }
  const event = terminal[0];
  const rows = persistedRows();
  center.dispose();
  const row = db.prepare('SELECT status, task_json FROM background_task_terminal_tasks WHERE id = ?').get(taskId) as
    { status: string; task_json: string } | undefined;
  if (!row) throw new Error('expected the terminal task row to be stored');
  const stored = JSON.parse(row.task_json) as Task;
  useBackgroundTaskStore.setState({ tasks: [stored] });
  const chat = renderParentChat(stored, rows);
  return { event, row: { status: row.status, taskJson: row.task_json }, stored, parentChat: chat.text, headline: chat.headline };
}

function csvPrompt(target: string): string {
  const original = `Use delegate_task to turn 会议纪要.md into the CSV file ${target} in the background. Include the three action items with owners and due dates. Use Read and Write. Let the task card present the finished file and leave the final background reply empty.`;
  const plan = [
    `在工作区下，把源文件 会议纪要.md 的行动项整理成一个新的 CSV 文件 ${target}（写在同一工作区目录）。`,
    'CSV 要求：',
    '1. 表头三列，顺序为 owner, due_date, action（英文表头，UTF-8 编码，不要带 BOM）',
    `4. 写完后重新 Read 一次 ${target}，确认文件非空、行数正确、三条行动项和负责人、截止日期都在`,
    `交付方式：把完成的文件本身作为产物展示出来（任务卡片上呈现 ${target} 这个文件），最终的文字回复留空，不要写任何总结或说明。`,
  ].join('\n');
  return buildDelegatedTaskPrompt(plan, original);
}

function multiCsvPrompt(first: string, second: string): string {
  const original = `Use delegate_task to turn 会议纪要.md into the CSV files ${first} and ${second} in the background. Include the three action items with owners and due dates. Use Read and Write. Let the task card present the finished files and leave the final background reply empty.`;
  const plan = [
    `在工作区下，把源文件 会议纪要.md 的行动项整理成两个新的 CSV 文件 ${first} 和 ${second}（写在同一工作区目录）。`,
    'CSV 要求：表头三列，顺序为 owner, due_date, action。',
    `交付方式：把完成的文件本身作为产物展示出来（任务卡片上呈现 ${first} 和 ${second}），最终的文字回复留空。`,
  ].join('\n');
  return buildDelegatedTaskPrompt(plan, original);
}

function exchangeMessages(target: string, options: { verified?: boolean; writeSucceeds?: boolean } = {}): Message[] {
  const timestamp = Date.now() - 100;
  const verified = options.verified ?? true;
  const writeSucceeds = options.writeSucceeds ?? true;
  return [
    { id: 'request', role: 'user', content: csvPrompt(target), timestamp, isMeta: true },
    { id: 'read-call', role: 'assistant', content: '', timestamp: timestamp + 1,
      toolCalls: [{ id: 'read', name: 'Read', arguments: { file_path: join(host.workspace, '会议纪要.md') } }] },
    { id: 'read-result', role: 'tool', content: '', timestamp: timestamp + 2,
      toolResults: [{ toolCallId: 'read', success: true, output: '- 张三 周五前发会议纪要\n- 李四 下周一更新预算\n- 王五 周三确认场地' }] },
    { id: 'write-call', role: 'assistant', content: '', timestamp: timestamp + 3,
      toolCalls: [{ id: 'write', name: 'Write', arguments: { file_path: target } }] },
    { id: 'write-result', role: 'tool', content: '', timestamp: timestamp + 4,
      toolResults: [{
        toolCallId: 'write', success: writeSucceeds, output: writeSucceeds ? 'written' : 'write failed',
        metadata: {
          ...(verified ? { outputPath: target } : {}),
          artifact: {
            artifactId: 'write-artifact', kind: 'text', role: 'deliverable', sourceTool: 'Write',
            name: basename(target), path: target, mimeType: 'text/csv',
          },
        },
      }] },
  ];
}

function stageWorkspace(prefix = 'bounded-baseline-'): void {
  host.workspace = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(host.workspace, '会议纪要.md'), '# 会议纪要\n- 张三 周五前发会议纪要\n- 李四 下周一更新预算\n- 王五 周三确认场地\n');
}

function expectCompletedReceipt(projection: Projection, target: string): void {
  expect(host.final).toMatchObject({ role: 'assistant', content: '' });
  expect(projection.event).toMatchObject({
    type: 'task_completed',
    data: { requestedWrite: { outcome: 'written_this_run', files: [{ path: target }] } },
  });
  expect(projection.row.status).toBe('completed');
  expect(projection.stored.outputRefs).toMatchObject([{ path: target, label: basename(target) }]);
  expect(projection.headline).toContain('已完成');
  expect(projection.parentChat).toContain(basename(target));
  expect(projection.parentChat).not.toMatch(/没有完成|重试|没有留下最终结果/);
  expect(host.logger.info).toHaveBeenCalledWith(
    expect.stringContaining('requested file this run'),
    expect.objectContaining({ event: 'deliverable_none_produced_check', outcome: 'written_this_run' }),
  );
  expect(host.logger.info).toHaveBeenCalledWith(
    expect.stringContaining('bounded run-start file evidence credited'),
    expect.objectContaining({
      event: 'deliverable_run_start_evidence_used',
      taskId: projection.stored.id,
      probeBudget: 40,
      affirmativeAbsentFiles: expect.any(Number),
    }),
  );
}

function expectFailedReceipt(projection: Projection): void {
  expect(host.final).toMatchObject({ role: 'assistant', content: '' });
  expect(projection.event.data).not.toHaveProperty('requestedWrite');
  expect(projection.row.status).toBe('failed');
  expect(projection.stored.outputRefs ?? []).toEqual([]);
  expect(projection.headline).toContain('没有完成');
  expect(projection.parentChat).toContain('重试');
}

let db: Database.Database;

beforeEach(() => {
  host.replies = [];
  host.addMessage.mockReset();
  host.logger.info.mockClear();
  host.logger.warn.mockClear();
  host.logger.error.mockClear();
  host.logger.debug.mockClear();
  host.toolMessages = [];
  ui.translations = zh;
  ui.invoke.mockReset();
  ui.invoke.mockResolvedValue(null);
  ui.invokeDomain.mockReset();
  ui.invokeDomain.mockResolvedValue(null);
  db = new Database(':memory:');
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
  getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(db));
  useBackgroundTaskStore.setState({ tasks: [] });
  useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
  useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
  useAgentRegistryStore.setState({ entries: [], isLoaded: true });
  useSessionStore.setState({ currentSessionId: SESSION_ID });
  useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
});

afterEach(() => {
  if (host.workspace) rmSync(host.workspace, { recursive: true, force: true });
  host.workspace = '';
  host.duringRun = undefined;
  host.final = undefined;
  cleanup();
  getBackgroundTaskLedger().setStore(null);
  db.close();
});

describe('bounded run-start evidence for a delegated empty-final CSV receipt', () => {
  it('completes a root output written after start even when 2,001 unrelated files truncate the workspace listing', async () => {
    stageWorkspace();
    const rootedTarget = join(host.workspace, 'meeting-actions.csv');
    for (let index = 0; index < 2001; index += 1) writeFileSync(join(host.workspace, `archive-${index}.txt`), 'Archived note');
    host.toolMessages = exchangeMessages(rootedTarget);
    host.duringRun = () => writeFileSync(rootedTarget, 'owner,due_date,action\n张三,周五,发会议纪要\n李四,下周一,更新预算\n王五,周三,确认场地\n');

    const projection = await project('completed');

    expectCompletedReceipt(projection, rootedTarget);
  });

  it('completes an out/ output written after start even though the recursive listing skips the pre-existing out directory', async () => {
    stageWorkspace();
    const target = join(host.workspace, 'out', 'meeting-actions.csv');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(join(host.workspace, 'out', 'previous.txt'), 'Earlier export\n');
    host.toolMessages = exchangeMessages(target);
    host.duringRun = () => writeFileSync(target, 'owner,due_date,action\n张三,周五,发会议纪要\n李四,下周一,更新预算\n王五,周三,确认场地\n');

    const projection = await project('completed');

    expectCompletedReceipt(projection, target);
  });

  it('completes a root output in an NFD-named workspace instead of overriding a complete snapshot with unknown', async () => {
    stageWorkspace('bounded-baseline-cafe\u0301-');
    const target = join(host.workspace, 'meeting-actions.csv');
    host.toolMessages = exchangeMessages(target);
    host.duringRun = () => writeFileSync(target, 'owner,due_date,action\n张三,周五,发会议纪要\n李四,下周一,更新预算\n王五,周三,确认场地\n');

    const projection = await project('completed');

    expectCompletedReceipt(projection, target);
  });

  it('keeps the receipt failed when a named output path was only a directory at run start', async () => {
    stageWorkspace();
    const writtenTarget = join(host.workspace, 'a.csv');
    const directoryTarget = join(host.workspace, 'b.csv');
    mkdirSync(directoryTarget);
    host.toolMessages = exchangeMessages(writtenTarget);
    host.toolMessages[0] = { ...host.toolMessages[0], content: multiCsvPrompt(writtenTarget, directoryTarget) };
    host.duringRun = () => writeFileSync(writtenTarget, 'owner,due_date,action\n张三,周五,发会议纪要\n李四,下周一,更新预算\n王五,周三,确认场地\n');

    const projection = await project('failed');

    expectFailedReceipt(projection);
  });

  it('keeps an untouched pre-existing target failed with Retry', async () => {
    stageWorkspace();
    const target = join(host.workspace, 'meeting-actions.csv');
    writeFileSync(target, 'owner,due_date,action\nold,never,untouched\n');
    utimesSync(target, new Date(1), new Date(1));
    host.toolMessages = exchangeMessages(target);
    host.duringRun = () => undefined;

    const projection = await project('failed');

    expectFailedReceipt(projection);
  });

  it('keeps an unverified write control failed with Retry even when the named file appears during the run', async () => {
    stageWorkspace();
    const target = join(host.workspace, 'meeting-actions.csv');
    host.toolMessages = exchangeMessages(target, { verified: false });
    host.duringRun = () => writeFileSync(target, 'owner,due_date,action\nunverified,never,control\n');

    const projection = await project('failed');

    expectFailedReceipt(projection);
  });
});

const camera = 'camera.jpg';
const notes = 'notes.csv';
const meeting = 'meeting-actions.csv';
const actions = 'actions.csv';
const pdf = 'report.pdf';
const convert = 'Convert notes.csv into meeting-actions.csv and keep the source unchanged.';
const both = 'Create a CSV action list and a PDF action list. Save the CSV as actions.csv.';
const csv = (file: string) => ({ format: 'csv', file });
const pair = [csv(actions), { format: 'pdf' }];
const cases = [
  { leg: 'separate', request: 'Use camera.jpg to make a separate product showcase image',
    inputs: [camera], outputs: [{ format: 'jpg' }], writes: [camera], expected: [] },
  { leg: 'edit', request: 'Resize camera.jpg in place and save over camera.jpg.',
    inputs: [camera], outputs: [{ format: 'jpg', file: camera, edit: true }], writes: [camera], expected: [camera] },
  { leg: 'dual', request: 'Create notes.csv and meeting-actions.csv as separate deliverables',
    inputs: [], outputs: [csv(notes), csv(meeting)], writes: [meeting], expected: [] },
  { leg: 'convert', request: convert, inputs: [notes], outputs: [csv(meeting)], writes: [meeting], expected: [meeting] },
  { leg: 'stale', request: convert, inputs: [notes], outputs: [csv(meeting)], writes: [notes], expected: [] },
  { leg: 'missing', request: both, inputs: [], outputs: pair, writes: [actions], expected: [] },
  { leg: 'complete', request: both, inputs: [], outputs: pair, writes: [actions, pdf], expected: [actions, pdf] },
];
const bothZh = '做一份 CSV 和一份 PDF，CSV 存为 actions.csv';
const png = 'camera-product-showcase.png';
const variants = [
  { ...cases[5], leg: 'partial-plan', request: 'Make two CSV files', plan: 'Save actions.csv.' },
  { ...cases[5], leg: 'partial-image', request: 'Generate two PNG images.', writes: [png] },
  { ...cases[5], leg: 'single-image', request: 'Generate a PNG image.', writes: [png] },
  { ...cases[5], leg: 'cat-dog', request: 'Generate a PNG image of a cat and a PNG image of a dog.', writes: [png] },
  { ...cases[5], leg: 'two-images-zh', request: '生成图片文件两张：一张首页图，一张封面图', writes: [png] },
  { ...cases[5], leg: 'pages', request: 'Generate PNG images for the home page and the settings page.', writes: [png] },
  { ...cases[5], leg: 'one-named-zh', request: '生成两份 CSV，其中一份叫 actions.csv' },
  { ...cases[5], leg: 'one-named', request: 'Create two CSV files, one of them named actions.csv' },
  { ...cases[5], leg: 'named-alone', request: 'Create actions.csv' },
  { ...cases[3], leg: 'plan-only', request: 'Convert notes.csv to CSV', plan: 'Convert notes.csv to meeting-actions.csv', expected: [] },
  { ...cases[3], leg: 'missing-second', request: 'Export notes.csv to meeting-actions.csv and owners.csv', expected: [] },
  { ...cases[5], leg: 'count-only', request: 'Make two CSV files' },
  { ...cases[5], leg: 'count-only-zh', request: '生成两份 CSV' },
  { ...cases[0], leg: 'separate-zh', request: '用 camera.jpg 另做一张商品展示图' },
  { ...cases[0], leg: 'produce-zh', request: '用 camera.jpg 出一张商品展示图' },
  { ...cases[0], leg: 'turn', request: 'Turn camera.jpg into a product showcase image' },
  { ...cases[0], leg: 'use', request: 'Use camera.jpg for a new showcase image' },
  { ...cases[1], leg: 'overwrite-zh', request: '把 camera.jpg 缩小后直接覆盖原图 camera.jpg' },
  { ...cases[1], leg: 'edit-zh', request: '把 camera.jpg 调亮一点，直接改原图' },
  { ...cases[1], leg: 'overwrite', request: 'Make camera.jpg brighter and overwrite the original' },
  { ...cases[2], leg: 'dual-zh', request: '生成两份 CSV：notes.csv 和 meeting-actions.csv' },
  { ...cases[2], leg: 'save-zh', request: '把行动项分别存成 notes.csv 和 meeting-actions.csv' },
  { ...cases[2], leg: 'dual-absent' },
  { ...cases[3], leg: 'convert-zh', request: '把 notes.csv 转成 meeting-actions.csv，保留原文件' },
  { ...cases[3], leg: 'from', request: 'Create meeting-actions.csv from notes.csv' },
  { ...cases[5], leg: 'missing-zh', request: bothZh },
  { ...cases[6], leg: 'complete-zh', request: bothZh, expected: [] },
];
const originalCsv = 'owner,action\nAlex,Send draft\n';
const changedCsv = 'action,owner\nSend draft,Alex\n';
const oldCsv = 'action,owner\nOld task,Avery\n';
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

describe('undeclared receipt decisions on disk', () => {
  it.each([
    { request: 'Turn camera.jpg into a product showcase image', name: camera, reason: 'unrequested_rewrite' },
    { request: '把 camera.jpg 缩小后直接覆盖原图 camera.jpg', name: camera, reason: 'explicit_edit' },
    { request: both, name: actions, reason: 'missing_format' },
  ])('$reason', ({ request, name, reason }) => {
    host.workspace = mkdtempSync(join(tmpdir(), 'undeclared-'));
    const path = join(host.workspace, name);
    const photo = name === camera;
    if (photo) writeFileSync(path, readFileSync('tests/fixtures/background-output/camera.jpg'));
    const runBaseline = captureWorkspaceSnapshot(host.workspace);
    const timestamp = Date.now() - 100;
    const messages: Message[] = [
      { id: 'u', role: 'user', content: request, timestamp },
      { id: 'a', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'w', name: 'Write', arguments: { file_path: path } }] },
      { id: 'r', role: 'tool', content: '', timestamp,
        toolResults: [{ toolCallId: 'w', success: true, metadata: { outputPath: path } }] },
    ];
    writeFileSync(path, photo ? readFileSync('tests/fixtures/background-output/edited.jpg') : originalCsv);
    const input = { messages, workingDirectory: host.workspace, delegatedRequest: request, runBaseline, finalText: '' };
    if (photo) {
      expect(asksToRewrite(request, name, [name], analyzeRequestedOutputs(request))).toBe(reason === 'explicit_edit');
    } else {
      expect(requestedFormatMentions(request).map(item => item.format)).toContain('pdf');
    }
    const decision = checkUndeclaredWrites(input, [{ id: name, path, start: photo ? 'present' : 'absent' }], timestamp);
    expect(decision.reason).toBe(reason);
    const receipt = checkBackgroundWrites(input, undefined, timestamp);
    expect(receipt).toEqual(decision.receipt);
    if (reason === 'explicit_edit') expect(receipt?.files.map(file => file.path)).toEqual([path]);
    else expect(receipt).toBeUndefined();
  });
});

it('keeps a non-empty delegated conclusion without a file receipt', async () => {
  host.workspace = mkdtempSync(join(tmpdir(), 'conclusion-'));
  const prompt = 'Summarize the meeting.';
  host.toolMessages = [{ id: 'request', role: 'user', content: prompt, timestamp: Date.now() }];
  const result = await project('completed', { prompt }, 'The team agreed to send the draft on Friday.');
  expect(result.event.type).toBe('task_completed');
  expect(result.event.data).not.toHaveProperty('requestedWrite');
  expect(result.row.status).toBe('completed');
  expect(result.stored.outputRefs).toEqual([]);
  expect(result.headline).toContain('已完成');
  expect(result.parentChat).not.toContain('重试');
  expect(host.logger.info).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ event: 'deliverable_binding_absent' }));
});

describe('undeclared pre-startedAt timestamp anchor', () => {
  const editRequest = 'Edit and save the image camera-front.jpg in place.';
  const frontCamera = 'camera-front.jpg';

  it('completes an explicit edit whose user-message timestamp and rewritten mtime both precede startedAt', async () => {
    host.workspace = mkdtempSync(join(tmpdir(), 'pre-started-edit-'));
    const path = join(host.workspace, frontCamera);
    writeFileSync(path, readFileSync('tests/fixtures/background-output/camera.jpg'));
    utimesSync(path, 1, 1);
    const beforeHash = digest(readFileSync(path));
    expect(beforeHash).toBe('188ce69a86f99be96b029929f40d8895e6b1b062b3d7ed851f9508188f119060');

    // Match macOS birthtime-anchored fixtures: staged mtime=1000, user timestamp=1001, rewritten mtime=1011.
    const timestamp = 1001;
    const rewrittenMtime = 1011;
    host.toolMessages = [
      { id: 'request', role: 'user', content: editRequest, timestamp },
      { id: 'c-edit', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'edit', name: 'image_generate', arguments: { output_path: frontCamera } }] },
      { id: 'r-edit', role: 'tool', content: '', timestamp, toolResults: [{
        toolCallId: 'edit', success: true, metadata: {
          outputPath: path, artifact: { kind: 'image', sourceTool: 'image_generate', name: frontCamera, path, mimeType: 'image/jpeg' },
        },
      }] },
    ];
    host.duringRun = () => {
      writeFileSync(path, readFileSync('tests/fixtures/background-output/edited.jpg'));
      utimesSync(path, new Date(rewrittenMtime), new Date(rewrittenMtime));
    };

    const launchBefore = Date.now();
    const result = await project('completed', { prompt: editRequest });
    const afterHash = digest(readFileSync(path));
    const finalMtime = statSync(path).mtimeMs;
    const decision = host.logger.info.mock.calls.find(call => call[1]?.event === 'deliverable_undeclared_check')?.[1];
    if (process.env.NEO_OUTPUT_EVIDENCE) process.stdout.write(JSON.stringify({
      leg: 'pre-started-edit', request: editRequest, bound: false, timestamp, finalMtime, launchBefore, decision,
      before: { [frontCamera]: beforeHash }, after: { [frontCamera]: afterHash }, event: result.event.type,
      requestedWrite: (result.event.data as { requestedWrite?: { files: { path: string }[] } }).requestedWrite?.files.map(file => basename(file.path)) ?? null,
      status: result.stored.status, refs: result.stored.outputRefs.map(ref => ref.label), headline: result.headline, card: result.parentChat,
    }) + '\n');

    expect(timestamp).toBeLessThan(launchBefore);
    expect(finalMtime).toBeGreaterThanOrEqual(timestamp);
    expect(finalMtime).toBeLessThan(launchBefore);
    expect(afterHash).toBe('3bb9a064a79d834361b7e688d3368bad04d06f49835500e098488af5135b6b94');
    expect(result.event.type).toBe('task_completed');
    expect(result.row.status).toBe('completed');
    expect(result.stored.status).toBe('completed');
    expect(decision).toMatchObject({ event: 'deliverable_undeclared_check', outcome: 'written_this_run', reason: 'explicit_edit' });
    expect(result.event.data).toMatchObject({ requestedWrite: { outcome: 'written_this_run', files: [{ path }] } });
    expect(result.stored.outputRefs.map(ref => ref.path)).toEqual([path]);
    expect(result.headline).toContain('已完成');
    expect(result.parentChat).toContain(frontCamera);
    expect(result.parentChat).not.toContain('重试');
  });

  it('rejects an untouched pre-existing file stamped 1 ms before the user-message timestamp', async () => {
    host.workspace = mkdtempSync(join(tmpdir(), 'pre-started-untouched-'));
    const path = join(host.workspace, frontCamera);
    writeFileSync(path, readFileSync('tests/fixtures/background-output/camera.jpg'));
    utimesSync(path, 1, 1);
    const beforeHash = digest(readFileSync(path));

    const timestamp = 1001;
    host.toolMessages = [
      { id: 'request', role: 'user', content: editRequest, timestamp },
      { id: 'c-edit', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'edit', name: 'image_generate', arguments: { output_path: frontCamera } }] },
      { id: 'r-edit', role: 'tool', content: '', timestamp, toolResults: [{
        toolCallId: 'edit', success: true, metadata: {
          outputPath: path, artifact: { kind: 'image', sourceTool: 'image_generate', name: frontCamera, path, mimeType: 'image/jpeg' },
        },
      }] },
    ];
    host.duringRun = () => undefined;

    const result = await project('failed', { prompt: editRequest });
    const afterHash = digest(readFileSync(path));
    const finalMtime = statSync(path).mtimeMs;
    const decision = host.logger.info.mock.calls.find(call => call[1]?.event === 'deliverable_undeclared_check')?.[1];
    if (process.env.NEO_OUTPUT_EVIDENCE) process.stdout.write(JSON.stringify({
      leg: 'pre-started-untouched', request: editRequest, bound: false, timestamp, finalMtime, decision,
      before: { [frontCamera]: beforeHash }, after: { [frontCamera]: afterHash }, event: result.event.type,
      requestedWrite: (result.event.data as { requestedWrite?: { files: { path: string }[] } }).requestedWrite?.files.map(file => basename(file.path)) ?? null,
      status: result.stored.status, refs: result.stored.outputRefs.map(ref => ref.label), headline: result.headline, card: result.parentChat,
    }) + '\n');

    expect(afterHash).toBe(beforeHash);
    expect(finalMtime).toBe(1000);
    expect(result.event.type).toBe('task_completed');
    expect(decision).toMatchObject({ event: 'deliverable_undeclared_check', outcome: 'unverified', reason: 'no_verified_write' });
    expect(result.row.status).toBe('failed');
    expect(result.stored.status).toBe('failed');
    expect(result.event.data).not.toHaveProperty('requestedWrite');
    expect(result.stored.outputRefs).toEqual([]);
    expect(result.headline).toContain('没有完成');
    expect(result.parentChat).toContain('重试');
    expect(result.parentChat).not.toContain(frontCamera);
  });
});

describe.each([true, false])('delegate_task empty final bound=%s', bound => {
  it.each(bound ? cases : [...cases, ...variants])('$leg', async scenario => {
    const { leg, request, inputs, outputs, writes, expected } = scenario;
    const plan = 'plan' in scenario && typeof scenario.plan === 'string' ? scenario.plan : request;
    const image = writes.includes(png) ? readFileSync('resources/icon.png') : undefined;
    host.workspace = mkdtempSync(join(tmpdir(), 'intent-'));
    const pathOf = (name: string) => join(host.workspace, name);
    const actionsFixture = writes.includes(actions);
    const photo = writes.includes(camera);
    const names = image ? [png] : photo ? [camera] : actionsFixture ? [actions, pdf] : [notes, meeting];
    const hashes = () => Object.fromEntries(names.map(name => [name,
      existsSync(pathOf(name)) ? digest(readFileSync(pathOf(name))) : null]));
    if (photo) writeFileSync(pathOf(camera), readFileSync('tests/fixtures/background-output/camera.jpg'));
    else if (!image && !actionsFixture && leg !== 'dual-absent') writeFileSync(pathOf(notes), originalCsv);
    if (leg === 'stale') writeFileSync(pathOf(meeting), oldCsv);
    const before = hashes();
    expect(before).toEqual(image ? { [png]: null } : photo ? { [camera]: '188ce69a86f99be96b029929f40d8895e6b1b062b3d7ed851f9508188f119060' }
      : actionsFixture ? { [actions]: null, [pdf]: null }
        : { [notes]: leg === 'dual-absent' ? null : digest(originalCsv), [meeting]: leg === 'stale' ? digest(oldCsv) : null });

    const timestamp = Date.now() - 1;
    host.toolMessages = [{ id: 'request', role: 'user', content: request, timestamp }];
    for (const name of writes) {
      const path = pathOf(name);
      const tool = name === pdf ? 'pdf_generate' : photo || image ? 'image_generate' : 'Write';
      const metadata = name === pdf ? { filePath: path } : photo || image
        ? { outputPath: path, artifact: { kind: 'image', sourceTool: tool, name, path, mimeType: image ? 'image/png' : 'image/jpeg' } }
        : { outputPath: path };
      host.toolMessages.push(
        { id: 'c' + name, role: 'assistant', content: '', timestamp,
          toolCalls: [{ id: name, name: tool, arguments: tool === 'Write' ? { file_path: path } : { output_path: name } }] },
        { id: 'r' + name, role: 'tool', content: '', timestamp, toolResults: [{ toolCallId: name, success: true, metadata }] },
      );
    }
    host.duringRun = () => {
      writeFileSync(pathOf(writes[0]), image ?? (photo ? readFileSync('tests/fixtures/background-output/edited.jpg')
        : actionsFixture ? originalCsv : changedCsv));
      if (writes.includes(pdf)) writeFileSync(pathOf(pdf), readFileSync('tests/fixtures/folder-attachment/scan-contract.pdf'));
      // Linux can stamp a synchronous write with the previous clock tick, and libuv utimesSync
      // float64 seconds conversion can round Date.now() down by ~0.001 ms below startedAt.
      // Stamp only the simulated producer writes, never the pre-staged source or stale target.
      const writtenAt = new Date(Date.now() + 1);
      for (const name of writes) utimesSync(pathOf(name), writtenAt, writtenAt);
    };
    const files = !bound && leg === 'complete' ? [] : expected;
    const status = files.length ? 'completed' : 'failed';
    const result = await project(status, bound ? { outputs, inputs } : { prompt: plan });
    const after = hashes();
    expect(after).toEqual(image ? { [png]: digest(image) } : photo ? { [camera]: '3bb9a064a79d834361b7e688d3368bad04d06f49835500e098488af5135b6b94' }
      : actionsFixture ? { [actions]: digest(originalCsv), [pdf]: writes.includes(pdf)
        ? '62ff74f885576e9b39e6855cdae10ba7963361249dc6f940100ed3a36e84a54b' : null }
        : { ...before, [writes[0]]: digest(changedCsv) });
    expect(host.toolMessages[0].content).toBe(buildDelegatedTaskPrompt(plan, request));
    expect(host.toolMessages[0].metadata?.relayedInput?.source).toBe('delegated-task');
    expect(host.final?.content).toBe('');
    expect(result.event.type).toBe('task_completed');
    const checks = host.logger.info.mock.calls.map(call => call[1]).filter(data => data?.event === 'deliverable_slot_check');
    const decision = host.logger.info.mock.calls.find(call => call[1]?.event === 'deliverable_undeclared_check')?.[1];
    if (process.env.NEO_OUTPUT_EVIDENCE) process.stdout.write(JSON.stringify({ leg, request, plan, bound, decision, before, after, checks, event: result.event.type,
      requestedWrite: (result.event.data as { requestedWrite?: { files: { path: string }[] } }).requestedWrite?.files.map(file => basename(file.path)) ?? null,
      status: result.stored.status, refs: result.stored.outputRefs.map(ref => ref.label), headline: result.headline, card: result.parentChat }) + '\n');
    expect(result.row.status, leg).toBe(status);
    expect(result.stored.status).toBe(status);
    const loaded = new SqliteBackgroundTaskStore(db).loadTerminalTask(result.stored.id);
    expect(loaded?.metadata?.requestedOutputs).toEqual(bound ? { outputs, inputs } : undefined);
    const paths = files.map(pathOf);
    if (files.length) {
      expect(result.event.data).toMatchObject({ requestedWrite: { outcome: 'written_this_run', files: paths.map(path => ({ path })) } });
    } else expect(result.event.data).not.toHaveProperty('requestedWrite');
    expect(result.stored.outputRefs.map(ref => ref.path)).toEqual(paths);
    expect(result.headline).toContain(files.length ? '已完成' : '没有完成');
    expect(result.parentChat.includes('重试')).toBe(!files.length);
    for (const name of names) expect(result.parentChat.includes(name)).toBe(files.includes(name));
    expect(checks).toHaveLength(bound ? outputs.length : 0);
    if (!bound) expect(host.logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ event: 'deliverable_binding_absent' }));
  });
});

it('retains requested outputs on the interrupted task row after marker recovery', async () => {
  host.workspace = mkdtempSync(join(tmpdir(), 'intent-recovery-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', host.workspace);
  try {
    const requestedOutputs = { inputs: [notes], outputs: [csv(meeting)] };
    markSessionCommandTaskRunning({
      id: 'export-task', sessionId: SESSION_ID, title: 'Export', shortName: 'Export',
      createdAt: Date.now(), options: { requestedOutputs },
    });
    resetBackgroundTaskLedgerForTest();
    getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(db));
    expect(await recoverInterruptedSessionCommandTasks()).toBe(1);
    expect(new SqliteBackgroundTaskStore(db).loadTerminalTask('export-task')).toMatchObject({
      status: 'failed', metadata: { requestedOutputs },
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
