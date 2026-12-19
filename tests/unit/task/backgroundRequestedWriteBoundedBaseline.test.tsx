// @vitest-environment jsdom
// ============================================================================
// Bounded run-start evidence for delegated empty-final file receipts.
// The whole-workspace listing is intentionally lossy (2,000 entries, skipped out/):
// these regressions go through SessionCommandCenter.spawn → TaskManager.startBackgroundTask
// → backgroundRunFinish → the SQLite terminal row → the rendered parent card, with only
// the model boundary scripted. The named file is written strictly after that startup probe.
// ============================================================================

import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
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
    sendMessage = vi.fn(async () => {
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
  getSessionManager: () => ({ addMessageToSession: host.addMessage }),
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

import { buildDelegatedTaskPrompt } from '../../../src/host/services/commandCenter/delegationGuidance';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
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

async function project(expectedStatus: 'completed' | 'failed'): Promise<Projection> {
  host.replies = [''];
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
  const spawned = await center.spawn({
    sessionId: SESSION_ID,
    title: '整理会议行动项',
    shortName: SHORT_NAME,
    laneKey: 'meeting-actions',
    submissionKey: `meeting-actions-${Date.now()}`,
    prompt: host.toolMessages[0].content,
    workspaceScope: createWorkspaceScope('project-1', [{
      sourceId: 'primary', path: host.workspace, role: 'primary', access: 'read_write',
    }]),
    toolCallId: TOOL_CALL_ID,
  });
  if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
  const taskId = spawned.task.id;
  const settled = { timeout: 5000, interval: 25 };
  await vi.waitFor(() => expect(center.list(SESSION_ID)[0]?.status).toBe(expectedStatus), settled);
  await vi.waitFor(() => expect(persistedRows().some((message) => message.metadata?.backgroundTaskResult || message.metadata?.backgroundTaskStopped)).toBe(true), settled);
  await vi.waitFor(() => expect(terminal).toHaveLength(1), settled);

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
