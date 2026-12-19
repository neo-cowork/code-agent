// @vitest-environment jsdom
// ============================================================================
// 回归门（Rework r2）：后台助手把结局标记写进结局 reason（或异常文案里带着标记）时，
// 终态投影的每一个面都不带 __NEO_TASK_OUTCOME__，结局 status 与其余干净文字照常保留。
// reason 在读出结局的地方抠（extractTaskOutcome）；异常文案在 TaskManager 取出错文案的地方抠，
// 所以 task_error 事件本身、会话状态里的出错文案就是干净的，订阅方（指挥台、语音卡片）不必各自再抠。
// 链路全走生产代码：SessionCommandCenter.spawn → TaskManager.startBackgroundTask →
// resolveBackgroundRunTerminal → task_error 事件 → SessionCommandCenter.settle → 账本（真 SQLite 行）、
// [任务结果] 与停止说明两条落库行、前台唤醒参数 → renderer：父会话（projectTurns + TraceNodeRenderer
// 里的委托卡片与红色失败块）和成员页展开详情（MemberConversationView）。只有模型回复是脚本化的。
// ============================================================================

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { TaskManagerEvent } from '../../../src/host/task/taskManagerTypes';
import type { RunRegistry } from '../../../src/host/runtime/runRegistry';

const host = vi.hoisted(() => ({
  workspace: '',
  /** Files the scripted run writes: after TaskManager took its pre-run listing, as in a real run. */
  duringRun: undefined as (() => void) | undefined,
  final: undefined as Message | undefined,
  replies: [] as Array<string | Error>,
  toolMessages: [] as Message[],
  addMessage: vi.fn(),
  wake: vi.fn(),
  language: 'zh' as 'zh' | 'en',
}));

const ui = vi.hoisted(() => ({
  translations: null as unknown,
  language: 'zh' as 'zh' | 'en',
  invoke: vi.fn(),
  invokeDomain: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// 脚本化的助手：排到的那一条是字符串就当它最后一条回复；是 Error 就让运行直接抛出去。
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    private readonly reply = host.replies.shift();
    private readonly messages: Message[] = typeof this.reply === 'string'
      ? [...host.toolMessages, { id: 'assistant-final', role: 'assistant', content: this.reply, timestamp: host.workspace ? Date.now() : 3 }]
      : [];
    sendMessage = vi.fn(async () => {
      host.duringRun?.();
      host.final = this.messages.at(-1);
      if (this.reply instanceof Error) throw this.reply;
    });
    resumeExistingDurableRun = vi.fn(async () => {
      if (this.reply instanceof Error) throw this.reply;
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
    getSettings: () => ({ ui: { language: host.language } }),
  }),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => {
      if (name === 'Write' || name === 'Edit') return { permissionLevel: 'write' };
      if (name === 'Read' || name === 'read_xlsx') return { permissionLevel: 'read' };
      return undefined;
    },
  }),
}));

// 这两条宿主单例在 jsdom 环境下一加载就往 /tmp/logs 写日志、往 stderr 打行；本用例用不到，挡掉。
vi.mock('../../../src/host/mcp/logCollector', () => ({
  logCollector: new Proxy({}, { get: () => () => undefined }),
}));
vi.mock('../../../src/host/services/infra/browserService', () => ({
  browserService: new Proxy({}, { get: () => () => undefined }),
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: ui.translations, language: ui.language }),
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

import { captureWorkspaceSnapshot } from '../../../src/host/agent/workspaceSnapshot';
import { namedCreatedFormat, verifyRequestedWrites } from '../../../src/host/agent/runtime/deliverableProducedFiles';
import { buildDelegatedTaskPrompt } from '../../../src/host/services/commandCenter/delegationGuidance';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { SessionCommandCenter, type SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { projectTerminalResult } from '../../../src/host/services/commandCenter/terminalResultProjection';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { projectBackgroundReceipts } from '../../../src/renderer/utils/backgroundReceiptProjection';
import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const MARKER = '__NEO_TASK_OUTCOME__';
/** 页面上的文字经过 Markdown 渲染后，标记两端的下划线可能被当成加粗符号吃掉，所以按去掉下划线的核心串查。 */
const MARKER_CORE = 'NEO_TASK_OUTCOME';
const SESSION_ID = 'session-1';
const TOOL_CALL_ID = 'delegate-call-1';
const SHORT_NAME = '周报';
const TITLE = '把三份笔记汇总成周报';
const REASON_WITH_MARKER = `源文件是乱码，读不出访谈内容，没法整理 ${MARKER} 要求的周报`;
const CLEAN_REASON = '源文件是乱码，读不出访谈内容，没法整理 要求的周报';
const NOTE = '周四客户访谈记录.txt 打不开，周报没有生成。';
const THROWN_WITH_MARKER = `后台运行中断：模型把 ${MARKER}${JSON.stringify({ status: 'failed' })} 当成了工具名`;
const THROWN_CLEAN = '后台运行中断：模型把 当成了工具名';

/** 后台助手最后一条回复：第一行是结局标记，下一行起是写给用户的说明。 */
function reply(status: string, reason: string, note: string): string {
  return `${MARKER}${JSON.stringify({ status, reason })}\n${note}`;
}

interface Projection {
  event: TaskManagerEvent;
  task: SessionCommandTask;
  /** 账本落库的那一行（background_task_terminal_tasks），按库里读出来的原文断言。 */
  row: { status: string; taskJson: string };
  stored: Task;
  /** [任务结果] 落库行。 */
  result: Message;
  /** 红色失败块那条落库行（backgroundTaskStopped）。 */
  stopNote: Message | undefined;
  wake: unknown[];
  parentChat: string;
  card: string;
  headline: string;
  stopNoteBlock: string | undefined;
  expandedDetail: string;
}

function persistedRows(): Message[] {
  return host.addMessage.mock.calls.map((call) => call[1] as Message);
}

function resultCard(rows: Message[]): Message {
  const card = rows.find((message) => message.metadata?.backgroundTaskResult);
  if (!card) throw new Error('expected the [任务结果] row to be persisted');
  return card;
}

/** 父会话的落库消息 → 时间线 → DOM：委托卡片、红色失败块都由这里渲染出来。 */
function renderParentChat(task: Task, rows: Message[], showHandoff: boolean): { text: string; card: string; headline: string; stopNoteBlock: string | undefined } {
  const delegateCall: ToolCall = {
    id: TOOL_CALL_ID,
    name: 'delegate_task',
    arguments: { description: TITLE },
    result: {
      toolCallId: TOOL_CALL_ID, success: true, output: 'accepted',
      metadata: { sessionTask: { tasks: [{ taskId: task.id }] } },
    },
  };
  const transcript: Message[] = [
    { id: 'user-1', role: 'user', content: TITLE, timestamp: 1 },
    { id: 'assistant-1', role: 'assistant', content: '我派一个后台助手去汇总。', timestamp: 2, toolCalls: [delegateCall] },
    ...(showHandoff ? [{ id: 'assistant-2', role: 'assistant' as const, content: '后台任务还在进行中。', timestamp: 3 }] : []),
    ...rows.map((message, index) => ({ ...message, timestamp: 4 + index })),
  ];
  const turns = projectTurns(transcript, SESSION_ID, false);
  const projection = showHandoff ? projectBackgroundReceipts(turns, [task], [], ui.language === 'en' ? en : zh) : turns;
  const view = render(<>{projection.turns.flatMap((turn) => turn.nodes.map((node) => (
    <TraceNodeRenderer key={node.id} node={node} />
  )))}</>);
  const text = {
    text: view.container.textContent ?? '',
    card: view.queryByTestId('delegation-failure')?.textContent ?? '',
    headline: view.queryByTestId('delegation-headline')?.textContent ?? '',
    stopNoteBlock: view.queryByTestId('background-task-stopped-note')?.textContent,
  };
  view.unmount();
  return text;
}

async function project(modelReply: string | Error, expectedStatus: 'completed' | 'failed', expectWake = true): Promise<Projection> {
  host.replies = [modelReply];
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
    title: host.workspace ? '整理会议行动项' : TITLE,
    shortName: SHORT_NAME,
    laneKey: 'weekly',
    submissionKey: 'weekly-1',
    prompt: host.workspace ? host.toolMessages[0].content : TITLE,
    workspaceScope: createWorkspaceScope('project-1', [{
      sourceId: 'primary', path: host.workspace || '/work', role: 'primary', access: 'read_write',
    }]),
    toolCallId: TOOL_CALL_ID,
  });
  if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
  const taskId = spawned.task.id;
  // 这条链路本身只要几十毫秒；放宽上限只为共享机高负载时不假红。
  const settled = { timeout: 5000, interval: 25 };
  await vi.waitFor(() => expect(center.list(SESSION_ID)[0]?.status).toBe(expectedStatus), settled);
  await vi.waitFor(() => expect(resultCard(persistedRows())).toBeTruthy(), settled);
  if (expectWake) {
    await vi.waitFor(() => expect(host.wake).toHaveBeenCalledTimes(1), settled);
  } else {
    await vi.waitFor(() => expect(persistedRows().some((message) => message.metadata?.backgroundTaskStopped)).toBe(true), settled);
  }
  await vi.waitFor(() => expect(terminal).toHaveLength(1), settled);

  const event = terminal[0];
  const task = center.list(SESSION_ID)[0];
  const rows = persistedRows();
  center.dispose();

  const row = db.prepare('SELECT status, task_json FROM background_task_terminal_tasks WHERE id = ?').get(taskId) as
    { status: string; task_json: string } | undefined;
  if (!row) throw new Error('expected the terminal task row to be stored');
  const stored = JSON.parse(row.task_json) as Task;

  // renderer 读的就是账本这一行：按库里读出来的原文喂进去，不另造对象。
  useBackgroundTaskStore.setState({ tasks: [stored] });
  const chat = renderParentChat(stored, rows, !expectWake);
  useMemberViewStore.setState({ viewingMemberId: taskId });
  const detailView = render(<MemberConversationView sessionId={SESSION_ID} />);
  // 只取「完整产出」的正文，不带小标题。
  const expandedDetail = (await screen.findByTestId('member-final-output', undefined, { timeout: 5000 }))
    .querySelector('h3 ~ div')?.textContent ?? '';
  detailView.unmount();

  return {
    event, task, row: { status: row.status, taskJson: row.task_json }, stored,
    result: resultCard(rows),
    stopNote: rows.find((message) => message.metadata?.backgroundTaskStopped),
    wake: host.wake.mock.calls[0],
    parentChat: chat.text, card: chat.card, headline: chat.headline, stopNoteBlock: chat.stopNoteBlock,
    expandedDetail,
  };
}

/** 每一个面各自断言：哪个面漏了就报哪个面。终态事件本身也算一面。 */
function expectNoMarkerOnAnySurface(projection: Projection): void {
  const surfaces: Record<string, string> = {
    terminalEvent: JSON.stringify(projection.event),
    taskRecord: JSON.stringify(projection.task),
    storedRow: projection.row.taskJson,
    resultRow: JSON.stringify(projection.result),
    stopNoteRow: projection.stopNote ? JSON.stringify(projection.stopNote) : 'no stop note row',
    wakeArguments: JSON.stringify(projection.wake),
    parentChat: projection.parentChat,
    expandedDetail: projection.expandedDetail,
  };
  for (const [surface, text] of Object.entries(surfaces)) {
    expect.soft(text, `${surface} must not carry the outcome marker`).not.toContain(MARKER_CORE);
  }
}

let db: Database.Database;

beforeEach(() => {
  host.replies = [];
  host.addMessage.mockReset();
  host.toolMessages = [];
  host.language = 'zh';
  ui.translations = zh;
  ui.language = 'zh';
  ui.invoke.mockReset();
  ui.invoke.mockResolvedValue(null);
  ui.invokeDomain.mockReset();
  ui.invokeDomain.mockResolvedValue(null);
  db = new Database(':memory:');
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
  getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(db));
  useBackgroundTaskStore.setState({ tasks: [] });
  useMemberViewStore.setState({ viewingMemberId: null });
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
  cleanup();
  getBackgroundTaskLedger().setStore(null);
  db.close();
});

/** The worker's blocked send, with the hostReason the gate writes (guardFabricGate.evaluateUserDeny); extra steps follow it. */
function blockedSend(hostReasonMetadata: Record<string, unknown>, ...after: Message[]): Message[] {
  return [
    {
      id: 'send-call', role: 'assistant', content: '', timestamp: 1,
      toolCalls: [{ id: 'send-call-id', name: 'mail_send', arguments: {} }],
    },
    {
      id: 'send-result', role: 'tool', content: '', timestamp: 2,
      toolResults: [{
        toolCallId: 'send-call-id', success: false,
        metadata: { hostReason: { code: HostReasonCode.PermissionDeniedUserRule, metadata: { toolName: 'mail_send', ...hostReasonMetadata } } },
      }],
    },
    ...after,
  ];
}

it('reports a saved mail Block in the original chat without a model wake or worker advice', async () => {
  // The gate's marker for the Connectors page's own Block row in a chat session (this task's session is a chat).
  host.toolMessages = blockedSend({ connectorPresetBlock: 'chat', locale: 'zh' });
  const projection = await project(reply('done', '错误建议：设为允许', 'mail_send: message id'), 'failed', false);
  const copy = '你在「能力中心 > 连接器 > 邮件」里把「发送邮件」设为了「阻止」，所以这一步没有执行；要继续的话，请把它改成「每次询问」，再让我重试。';
  expect(projection.event.data).toMatchObject({ verdict: 'mail_send_blocked', error: copy });
  expect(projection.result.metadata?.backgroundTaskResult?.summary).toBe(copy);
  expect(projection.stopNoteBlock).toContain(copy);
  expect(projection.card).toContain(copy);
  expect(projection.parentChat.lastIndexOf(copy)).toBeGreaterThan(projection.parentChat.indexOf('后台任务还在进行中。'));
  expect(projection.expandedDetail).toContain(copy);
  expect(projection.wake).toBeUndefined();
  // A chat has no "next run": the receipt must not tell the user to wait for one.
  expect(projection.parentChat).not.toMatch(/mail_send|message id|设为允许|下次运行/);
  expect(projection.expandedDetail).not.toMatch(/mail_send|message id|设为允许|下次运行/);
});

it('another user rule that blocks the send still fails the task after a later write succeeds, and points to the permission settings', async () => {
  // A one-sentence "never" rule: the gate writes no connector marker.
  host.toolMessages = blockedSend({}, {
    id: 'write-call', role: 'assistant', content: '', timestamp: 3,
    toolCalls: [{ id: 'write-call-id', name: 'Write', arguments: { file_path: 'summary.md' } }],
  }, {
    id: 'write-result', role: 'tool', content: '', timestamp: 4,
    toolResults: [{ toolCallId: 'write-call-id', success: true, output: 'Saved summary.md' }],
  });
  const projection = await project(reply('done', '已完成', '摘要已写好并发出。'), 'failed', false);
  const copy = '邮件没有发出：你设置的一条权限规则禁止发送邮件。要发送的话，请先到「设置 → 权限与安全」里修改或删除这条规则。';
  expect(projection.event.data).toMatchObject({ verdict: 'mail_send_blocked', error: copy });
  expect(projection.row.status).toBe('failed');
  expect(projection.result.metadata?.backgroundTaskResult?.summary).toBe(copy);
  expect(projection.stopNoteBlock).toContain(copy);
  expect(projection.card).toContain(copy);
  expect(projection.expandedDetail).toContain(copy);
  expect(projection.wake).toBeUndefined();
  expect(projection.parentChat).not.toMatch(/能力中心|设为了「阻止」|摘要已写好并发出/);
});

describe('terminal projection of a background reply whose outcome reason repeats the marker', () => {
  it('zh failed: status stays failed and the card, the red block and the expanded detail keep only the clean reason', async () => {
    const projection = await project(reply('failed', REASON_WITH_MARKER, NOTE), 'failed');
    const sentence = zh.backgroundPanel.helperNotDoneWithReason.failed.replace('{reason}', CLEAN_REASON);

    expect(projection.event.type).toBe('task_error');
    expect(projection.event.data).toMatchObject({ outcome: { status: 'failed' } });
    expect(projection.task.status).toBe('failed');
    expect(projection.row.status).toBe('failed');
    expect(projection.stored.failure?.outcome?.status).toBe('failed');
    expect(projection.result.metadata?.backgroundTaskResult?.status).toBe('failed');
    expect(projection.wake).toEqual([expect.objectContaining({ id: projection.task.id, status: 'failed' }), 'failed']);

    expect.soft(projection.event.data, 'terminal event keeps the parsed status and the clean reason')
      .toMatchObject({ outcome: { status: 'failed', reason: CLEAN_REASON } });
    expect.soft(projection.event.data, 'terminal event folds only the clean reason into its sentence').toMatchObject({ error: sentence });
    expect.soft(projection.stored.failure, 'stored row keeps the clean reason').toMatchObject({ message: sentence, outcome: { status: 'failed', reason: CLEAN_REASON } });
    expect.soft(projection.result.content, '[任务结果] row keeps the sentence and the note').toContain(sentence);
    expect.soft(projection.result.content, '[任务结果] row keeps the note').toContain(NOTE);
    expect.soft(projection.result.metadata?.backgroundTaskResult?.outcome, '[任务结果] metadata keeps the parsed outcome')
      .toEqual({ status: 'failed', reason: CLEAN_REASON });
    expect.soft(projection.stopNote?.content, 'red block row keeps the sentence').toBe(`「${TITLE}」：${sentence}`);
    expect.soft(projection.card, 'parent chat card shows the clean reason').toBe(sentence);
    expect.soft(projection.stopNoteBlock, 'parent chat red block shows the clean reason').toContain(sentence);
    expect.soft(projection.headline).toBe(`${TITLE} · 没有完成`);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the sentence').toContain(sentence);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the clean reason').toContain(CLEAN_REASON);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the note').toContain(NOTE);
    expectNoMarkerOnAnySurface(projection);
  });

  it('en failed: status stays failed and the English card, red block and expanded detail keep only the clean reason', async () => {
    host.language = 'en';
    ui.translations = en;
    ui.language = 'en';
    const cleanReason = 'The interview notes are garbled, so the report could not be written';
    const note = 'Thursday-interview-notes.txt could not be opened; the report was not generated.';
    const projection = await project(
      reply('failed', `The interview notes are garbled, ${MARKER}${JSON.stringify({ status: 'failed' })} so the report could not be written`, note),
      'failed',
    );
    const sentence = en.backgroundPanel.helperNotDoneWithReason.failed.replace('{reason}', cleanReason);

    expect(projection.event.type).toBe('task_error');
    expect(projection.event.data).toMatchObject({ outcome: { status: 'failed' } });
    expect(projection.task.status).toBe('failed');
    expect(projection.row.status).toBe('failed');
    expect(projection.result.metadata?.backgroundTaskResult?.status).toBe('failed');

    expect.soft(projection.event.data, 'terminal event keeps the parsed status and the clean reason')
      .toMatchObject({ outcome: { status: 'failed', reason: cleanReason } });
    expect.soft(projection.event.data, 'terminal event folds only the clean reason into its sentence').toMatchObject({ error: sentence });
    expect.soft(projection.stored.failure?.outcome, 'stored row keeps the clean reason').toEqual({ status: 'failed', reason: cleanReason });
    expect.soft(projection.card, 'parent chat card shows the clean reason').toBe(sentence);
    expect.soft(projection.stopNoteBlock, 'parent chat red block shows the clean reason').toContain(sentence);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the sentence').toContain(sentence);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the clean reason').toContain(cleanReason);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the note').toContain(note);
    expectNoMarkerOnAnySurface(projection);
  });

  it('zh partial: status stays failed with outcome partial and both reasons stay readable', async () => {
    const projection = await project(reply('partial', `三份笔记里的两份已汇总，第三份读不出来，见 ${MARKER}${JSON.stringify({ status: 'partial' })} 的说明`, '周报先写了两份的部分。'), 'failed');
    const cleanReason = '三份笔记里的两份已汇总，第三份读不出来，见 的说明';
    const sentence = zh.backgroundPanel.helperNotDoneWithReason.partial.replace('{reason}', cleanReason);

    expect(projection.event.type).toBe('task_error');
    expect(projection.event.data).toMatchObject({ outcome: { status: 'partial' } });
    expect(projection.task.status).toBe('failed');
    expect(projection.row.status).toBe('failed');
    expect(projection.stored.failure?.outcome?.status).toBe('partial');
    expect(projection.result.metadata?.backgroundTaskResult?.status).toBe('failed');

    expect.soft(projection.event.data, 'terminal event keeps the parsed status and the clean reason')
      .toMatchObject({ outcome: { status: 'partial', reason: cleanReason } });
    expect.soft(projection.event.data, 'terminal event folds only the clean reason into its sentence').toMatchObject({ error: sentence });
    expect.soft(projection.stored.failure?.outcome, 'stored row keeps the clean reason').toEqual({ status: 'partial', reason: cleanReason });
    expect.soft(projection.card, 'parent chat card shows the clean reason').toBe(sentence);
    expect.soft(projection.stopNoteBlock, 'parent chat red block shows the clean reason').toContain(sentence);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the reason and the note')
      .toContain('周报先写了两份的部分。');
    expectNoMarkerOnAnySurface(projection);
  });

  it('zh failed with a reason that is nothing but another marker line: the generic sentence is used and nothing else changes', async () => {
    const projection = await project(reply('failed', `${MARKER}${JSON.stringify({ status: 'failed', reason: '没做成' })}`, '文件不存在，没有生成周报。'), 'failed');
    const sentence = zh.backgroundPanel.helperNotDone.failed;

    expect(projection.event.type).toBe('task_error');
    expect(projection.event.data).toMatchObject({ outcome: { status: 'failed' } });
    expect(projection.task.status).toBe('failed');
    expect(projection.row.status).toBe('failed');
    expect(projection.stored.failure?.outcome?.status).toBe('failed');

    expect.soft(projection.event.data, 'an emptied reason is dropped, the status is kept').toMatchObject({ outcome: { status: 'failed' } });
    expect.soft(projection.event.data, 'terminal event falls back to the generic sentence').toMatchObject({ error: sentence });
    expect.soft(projection.stored.failure?.outcome, 'stored row has the status without a reason').toEqual({ status: 'failed' });
    expect.soft(projection.card, 'parent chat card shows the generic sentence').toBe(sentence);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the note').toContain('文件不存在，没有生成周报。');
    expectNoMarkerOnAnySurface(projection);
  });

  it('zh done with the marker inside the reason: status stays completed and the persisted result keeps the clean reason', async () => {
    host.toolMessages = [{ id: 'w', role: 'tool', content: '', timestamp: 2, toolResults: [{ toolCallId: 'w', success: true, output: 'ok' }] }];
    const projection = await project(reply('done', `周报已生成，格式符合${MARKER}要求`, '周报已写到 周报.md。'), 'completed');
    const cleanReason = '周报已生成，格式符合要求';

    expect(projection.event.type).toBe('task_completed');
    expect(projection.task.status).toBe('completed');
    expect(projection.row.status).toBe('completed');
    expect(projection.result.metadata?.backgroundTaskResult?.status).toBe('completed');
    expect(projection.wake).toEqual([expect.objectContaining({ id: projection.task.id, status: 'completed' }), 'completed']);

    expect(projection.event.data).toMatchObject({ outcome: { status: 'done' } });
    expect.soft(projection.event.data, 'terminal event keeps the parsed status and the clean reason')
      .toMatchObject({ outcome: { status: 'done', reason: cleanReason } });
    expect.soft(projection.result.metadata?.backgroundTaskResult?.outcome, '[任务结果] metadata keeps the parsed outcome')
      .toEqual({ status: 'done', reason: cleanReason });
    expect.soft(projection.result.content, '[任务结果] row keeps the note').toBe(`[任务结果] ${SHORT_NAME}｜已完成｜周报已写到 周报.md。`);
    expect.soft(projection.stopNote, 'a completed task writes no red block row').toBeUndefined();
    expect.soft(projection.headline).toBe(`${TITLE} · 已完成`);
    expect.soft(projection.expandedDetail, 'expanded detail keeps the note').toContain('周报已写到 周报.md。');
    expectNoMarkerOnAnySurface(projection);
  });

  it('a failed run whose thrown error text carries the marker: the event is clean at the source and so is every row, card and detail', async () => {
    // 这条路径没有结局标记行可读，标记在异常原文里：TaskManager 取出错文案的那一处抠掉。
    const projection = await project(new Error(THROWN_WITH_MARKER), 'failed');

    expect(projection.event.type).toBe('task_error');
    expect(projection.task.status).toBe('failed');
    expect(projection.row.status).toBe('failed');
    expect(projection.result.metadata?.backgroundTaskResult?.status).toBe('failed');

    expect.soft(projection.event.data, 'task_error event already carries the clean error').toMatchObject({ error: THROWN_CLEAN });
    expect.soft(projection.task.detail, 'task record keeps the clean error').toBe(THROWN_CLEAN);
    expect.soft(projection.stored.failure?.message, 'stored row keeps the clean error').toBe(THROWN_CLEAN);
    expect.soft(projection.result.content, '[任务结果] row keeps the clean error').toContain(THROWN_CLEAN);
    expect.soft(projection.card, 'parent chat card shows the clean error').toBe(THROWN_CLEAN);
    expect.soft(projection.stopNoteBlock, 'parent chat red block is written').toBeDefined();
    expect.soft(projection.expandedDetail, 'expanded detail keeps the clean error').toContain(THROWN_CLEAN);
    expectNoMarkerOnAnySurface(projection);
  });
});

// 异常文案是直接给用户看的（语音卡片、会话出错状态都取这一份）：前台运行和续做运行在 TaskManager 里
// 各有一处取出错文案的地方，和后台运行那一处同样先抠掉结局标记。
describe('a thrown error text that carries the marker, on the foreground and the resumed run', () => {
  function managerThatThrows() {
    host.replies = [new Error(THROWN_WITH_MARKER)];
    const manager = new TaskManager({ maxConcurrentTasks: 1 });
    const runRegistry = {
      hasDurableOwner: () => true,
      hasSession: () => false,
      get: () => undefined,
      getDurableCheckpointState: () => undefined,
    } as unknown as RunRegistry;
    manager.initialize({ configService: {} as never, onAgentEvent: vi.fn(), runRegistry });
    const errors: TaskManagerEvent[] = [];
    manager.on('event', (event: TaskManagerEvent) => {
      if (event.type === 'task_error') errors.push(event);
    });
    return { manager, errors };
  }

  it.each([
    ['foreground', (manager: TaskManager) => manager.startTask(SESSION_ID, TITLE)],
    ['resumed durable', (manager: TaskManager) => manager.resumeExistingDurableRun(
      SESSION_ID, 'run-1', [{ id: 'user-1', role: 'user', content: TITLE, timestamp: 1 }], undefined, undefined, 'user-1',
    )],
  ])('%s run: the session error and the task_error event keep the clean text', async (_entry, run) => {
    const { manager, errors } = managerThatThrows();
    await run(manager);

    const state = manager.getSessionState(SESSION_ID);
    expect(errors).toHaveLength(1);
    // 前台运行停在「出错」，续做运行收尾时回到「空闲」并留住出错文案：两条路取的都是同一份干净文案。
    expect.soft(state, 'session state keeps the clean error').toMatchObject({ error: THROWN_CLEAN });
    expect.soft(errors[0]?.data, 'task_error event carries the clean error to every subscriber').toMatchObject({ error: THROWN_CLEAN });
    expect.soft(`${JSON.stringify(state)}${JSON.stringify(errors[0])}`, 'session state and task_error event must not carry the outcome marker')
      .not.toContain(MARKER_CORE);
  });
});

describe('delegated empty final file receipt', () => {
  it.each([
    ['rewritten in a folder the listing skips', true, []],
    ['created in a folder the run made', false, ['out/notes.csv']],
  ] as [string, boolean, string[]][])('notes.csv %s', (_name, existing, expected) => {
    const root = mkdtempSync(join(tmpdir(), 'delegated-unlisted-'));
    const path = join(root, 'out', 'notes.csv');
    if (existing) {
      mkdirSync(dirname(path));
      writeFileSync(path, 'old');
    }
    const since = Date.now() - 100;
    const baseline = captureWorkspaceSnapshot(root);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'owner\nAlex\n');
    const request = existing ? 'Generate a CSV report from out/notes.csv' : 'Generate a CSV report at out/notes.csv';
    const files = verifyRequestedWrites(request, request, 'csv', root, since, [path], baseline);
    expect(files.map((file) => file.path)).toEqual(expected.map((file) => join(root, file)));
    expect(namedCreatedFormat(request, root, [path], baseline)).toBe(existing ? undefined : 'csv');
  });

  function stageSource(name: string) {
    const path = join(host.workspace, name);
    writeFileSync(path, 'source');
    utimesSync(path, 1, 1);
  }

  const cameraRequest = '用 camera-front.jpg、camera-back.jpg、camera-top.jpg 按这个顺序当图1、图2、图3，合成一张相机商品展示图：图1的正面放中间最大，图2的背面放左边、图3的顶面放右边，都小一些，浅灰色摄影棚背景，光线统一，机身细节和文字保持原样。出图只提交一条描述，总共只要 1 张，花费不超过 0.5 元。';
  const cameraPlan = [
    '在工作目录下有三张相机照片：', '- camera-front.jpg（相机正面）', '- camera-back.jpg（相机背面）', '- camera-top.jpg（相机顶面）',
    '目标：合成 1 张相机商品展示图，输出到该工作目录，文件名 camera-product-showcase.png（PNG 或 JPG 均可，必须 >1KB 且格式正确）。',
    '图1 = camera-front.jpg 的正面，放在画面正中间。只生成 1 张。',
  ].join('\n');

  const labelledRequest = '请生成相机商品展示图，文件名：camera-product-showcase.png。';
  const inlineNameRequest = '请生成相机商品展示图 camera-product-showcase.png。';
  const outputFilenameRequest = '请生成相机商品展示图，输出文件名为camera-product-showcase.png。';
  const literalRequest = '请生成相机商品展示图，文件名： 输出结果.png。';
  it.each([
    ['wrapped brackets', '请生成相机商品展示图，文件名：相机展示图【终稿】.png。', '相机展示图【终稿】.png'],
    ['wrapped quotes', '请生成相机商品展示图，文件名：相机 "正面" 图.png。', '相机 "正面" 图.png'],
    ['wrapped suffix', '请生成相机商品展示图，文件名：相机图.png。', '相机图.png', '图.png'],
    ['wrapped suffix plan', '请生成相机商品展示图，文件名：相机图.png。', '相机图.png', '图.png'],
    ['wrapped NFC', '请生成相机商品展示图，文件名：cafe\u0301.png。', 'café.png'],
    ['wrapped stale', labelledRequest],
    ['wrapped convert source', 'convert a.csv to b.csv', 'b.csv', 'a.csv'],
    ['wrapped unnamed', 'Generate a PNG image.'],
    ['plan', cameraRequest],
    ['wrapped literal', literalRequest],
    ['wrapped literal truncated', literalRequest],
    ['wrapped literal adjacent', '请生成相机商品展示图，文件名：输出结果.png。'],
    ['wrapped output filename literal', '请生成相机商品展示图，输出文件名为输出结果.png。'],
    ['wrapped inline literal', '请生成相机商品展示图 输出结果.png。'],
    ['wrapped', cameraRequest],
    ['wrapped inline name', inlineNameRequest],
    ['wrapped output filename', outputFilenameRequest],
    ['wrapped output file colon', '请生成相机商品展示图，输出文件：camera-product-showcase.png。'],
    ['wrapped label', labelledRequest],
    ['wrapped save', '请生成相机商品展示图，保存为camera-product-showcase.png。'],
    ['wrapped save to', '请生成相机商品展示图，保存到camera-product-showcase.png。'],
    ['wrapped ASCII colon', '请生成相机商品展示图，文件名:camera-product-showcase.png。'],
    ['wrapped plan names unwritten file', labelledRequest],
    ['wrapped adjacent label', '请生成相机商品展示图，文件名camera-product-showcase.png。'],
    ['wrapped source label', '请生成相机商品展示图，输入文件名：camera-front.jpg，保存为camera-product-showcase.png。'],
    ['rewritten input', cameraRequest, 'camera-product-showcase.png', 'camera-front.jpg'],
    ['in-place edit', 'Edit and save the image camera-front.jpg in place.', 'camera-front.jpg'],
    ['replaced input', cameraRequest, 'camera-product-showcase.png', 'camera-front.jpg'],
    ['untouched inputs', cameraRequest, 'camera-product-showcase.png'],
    ['all inputs replaced, showcase absent', cameraRequest],
    ['all inputs replaced', cameraRequest],
    ['single input replaced, showcase absent', 'Use camera.jpg to make the showcase image.', 'showcase.png'],
    ['input named only by request, showcase absent', 'Use camera.jpg to make the showcase image.', 'showcase.png'],
    ['input named only by request', 'Use camera.jpg to make the showcase image.', 'showcase.png'],
    ['in-place edit of three inputs', 'Edit and save the images camera-front.jpg, camera-back.jpg and camera-top.jpg in place.', 'camera-front.jpg'],
    ['extra ancestor', 'Save the image to final/camera.png.', 'final/camera.png', 'draft/final/camera.png'],
    ['missing ancestor', 'Save the image to draft/final/camera.png.', 'draft/final/camera.png', 'final/camera.png'],
    ['nested duplicates', 'Save the image to final/camera.png.', 'final/camera.png'],
    ['space directory', 'Save the image to final shots/camera.png.', 'final shots/camera.png'],
    ['absolute nested', 'Save the image to WORKSPACE/draft/final/camera.png.', 'draft/final/camera.png'],
    ['dot directory', 'Save the image to ./final/camera.png.', 'final/camera.png'],
    ['workspace directory', 'Save the image to ROOTNAME/final/camera.png.', 'final/camera.png'],
    ['wrong directory', 'Save the image to final/camera.png.', 'final/camera.png', 'draft/camera.png'],
    ['right directory', 'Save the image to final/camera.png.', 'final/camera.png'],
    ['both directories', 'Save the image to final/camera.png.', 'final/camera.png'],
    ['backslash directory', 'Save the image to final\\camera.png.', 'final/camera.png', 'draft/camera.png'],
    ['relative root', 'Save the image to ./camera.png.', 'camera.png'],
    ['absolute path', 'Save the image to WORKSPACE/final/camera.png.', 'final/camera.png'],
    ['input only', cameraRequest],
    ['unrelated image', cameraRequest],
    ['label absent', labelledRequest],
    ['label unrelated', labelledRequest],
    ['inline name absent', inlineNameRequest],
    ['inline name unrelated', inlineNameRequest],
    ['output filename absent', outputFilenameRequest],
    ['output filename unrelated', outputFilenameRequest],
  ] as [string, string, string?, string?][])('camera %s', async (scenario, request, filename, written) => {
    host.workspace = mkdtempSync(join(tmpdir(), 'delegated-image-'));
    request = request.replace('WORKSPACE', host.workspace).replace('ROOTNAME', basename(host.workspace));
    const cameraInputs = ['front', 'back', 'top'].map((view) => `camera-${view}.jpg`);
    cameraInputs.forEach(stageSource);
    const inputs = scenario.startsWith('single input') || scenario.startsWith('input named only') ? ['camera.jpg']
      : scenario.startsWith('all inputs') || scenario.endsWith('three inputs') ? cameraInputs : [];
    inputs.forEach(stageSource);
    const name = filename ?? (scenario.includes('literal') ? '输出结果.png' : 'camera-product-showcase.png');
    const target = written ?? (scenario === 'input only' ? 'camera-front.jpg'
      : scenario === 'wrapped literal truncated' ? '结果.png'
        : scenario.includes('unrelated') ? 'draft.png' : name);
    const path = join(host.workspace, target);
    mkdirSync(dirname(path), { recursive: true });
    const rewrite = scenario === 'rewritten input' || scenario.startsWith('in-place edit');
    // Linux keeps each staged file's own birthtime, so the run starts after the last one.
    const staged = [path, ...inputs.map((input) => join(host.workspace, input))];
    const timestamp = rewrite ? Math.floor(Math.max(...staged.map((file) => statSync(file).birthtimeMs))) + 1 : Date.now() - 100;
    const absent = scenario.endsWith('absent');
    const stale = scenario === 'wrapped stale';
    const csv = target.endsWith('.csv');
    const tool = csv ? 'Write' : 'image_generate';
    // A same-named file left over from an earlier turn is on disk before the run starts.
    if (stale) stageSource(target);
    const draft = scenario === 'both directories' || scenario === 'nested duplicates'
      ? join(host.workspace, 'draft', scenario === 'nested duplicates' ? name : 'camera.png') : undefined;
    const writesTarget = !csv && !stale && !absent && scenario !== 'input only';
    // The run writes these after TaskManager listed the workspace.
    host.duringRun = () => {
      if (csv) writeFileSync(path, 'owner\nAlex\n');
      if (writesTarget) {
        // copyFileSync can preserve the icon's old birthtime on macOS.
        const temp = scenario === 'replaced input' ? path + '.tmp' : path;
        writeFileSync(temp, readFileSync(join(process.cwd(), 'resources/icon.png')));
        if (temp !== path) renameSync(temp, path);
        if (rewrite) utimesSync(path, new Date(timestamp + 10), new Date(timestamp + 10));
      }
      // Inputs are edited in place or replaced by renaming a new file over them.
      for (const input of inputs) {
        const file = join(host.workspace, input);
        const temp = rewrite ? file : file + '.tmp';
        writeFileSync(temp, readFileSync(join(process.cwd(), 'resources/icon.png')));
        if (temp !== file) renameSync(temp, file);
      }
      if (draft) {
        mkdirSync(dirname(draft), { recursive: true });
        copyFileSync(path, draft);
      }
    };
    const plan = csv || scenario.startsWith('in-place edit') || scenario === 'wrapped unnamed' ? request
      : scenario.startsWith('single input') ? 'Input image: camera.jpg. Save the generated showcase image as showcase.png.'
      // This plan does not repeat the input name.
      : scenario.startsWith('input named only') ? 'Save the generated showcase image as showcase.png.'
      : cameraPlan.replace('camera-product-showcase.png', scenario === 'wrapped plan names unwritten file' ? 'draft.png' : scenario === 'wrapped suffix plan' ? target : name);
    const content = scenario === 'plan' ? cameraPlan : buildDelegatedTaskPrompt(plan, request);
    host.toolMessages = [
      { id: 'request', role: 'user', content, timestamp },
      { id: 'call', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'image', name: tool, arguments: csv ? { file_path: path } : { output_path: target } }] },
      { id: 'result', role: 'tool', content: '', timestamp, toolResults: [{
        toolCallId: 'image', success: true, metadata: {
          outputPath: path, artifact: { kind: csv ? 'text' : 'image', sourceTool: tool, name: target, path, mimeType: csv ? 'text/csv' : 'image/png' },
        },
      }] },
    ];
    for (const [index, input] of inputs.entries()) {
      const file = join(host.workspace, input);
      host.toolMessages.push(
        { id: `input-call-${index}`, role: 'assistant', content: '', timestamp,
          toolCalls: [{ id: `input-${index}`, name: tool, arguments: { output_path: input } }] },
        { id: `input-result-${index}`, role: 'tool', content: '', timestamp,
          toolResults: [{ toolCallId: `input-${index}`, success: true, metadata: { outputPath: file } }] },
      );
    }
    if (draft) {
      host.toolMessages.splice(1, 0,
        { id: 'draft-call', role: 'assistant', content: '', timestamp,
          toolCalls: [{ id: 'draft', name: tool, arguments: { output_path: draft } }] },
        { id: 'draft-result', role: 'tool', content: '', timestamp,
          toolResults: [{ toolCallId: 'draft', success: true, metadata: { outputPath: draft } }] },
      );
    }
    // A plan file that was never written keeps the task failed even when the request's file was.
    const delivered = !absent && !stale && target === name && scenario !== 'wrapped plan names unwritten file';
    const projection = await project('', delivered ? 'completed' : 'failed', delivered);
    expect(host.final).toMatchObject({ role: 'assistant', content: '' });
    // Rewrites in place keep the old birthtime; a file renamed over an input gets a new one.
    if (writesTarget) expect(statSync(path).birthtimeMs < timestamp).toBe(rewrite);
    for (const input of inputs) expect(statSync(join(host.workspace, input)).birthtimeMs < timestamp).toBe(rewrite);
    if (!delivered) {
      expect(projection.row.status).toBe('failed');
      expect(projection.event.data).not.toHaveProperty('requestedWrite');
      expect(projection.parentChat).toContain('重试');
      expect(projection.stopNote?.metadata?.backgroundTaskStopped?.kind).toBe('no_conclusion');
      expect(projection.stored.outputRefs).toEqual([]);
      return;
    }
    const outputs = scenario === 'in-place edit of three inputs' ? inputs.map((input) => join(host.workspace, input)) : [path];
    expect(projection.row.status).toBe('completed');
    expect(projection.event).toMatchObject({ type: 'task_completed', data: {
      requestedWrite: { outcome: 'written_this_run', files: outputs.map((file) => ({ path: file })) },
    } });
    expect(projection.stored.outputRefs).toHaveLength(outputs.length);
    expect(projection.stored.outputRefs).toMatchObject(outputs.map((file) => ({ path: file, label: basename(file) })));
    expect(projection.headline).toContain('已完成');
    expect(projection.parentChat).toContain(basename(name));
    expect(projection.parentChat).not.toMatch(/没有完成|重试|没有留下最终结果/);
    expect(projection.stopNote).toBeUndefined();
    expect(projection.stopNoteBlock).toBeUndefined();
  });

  it('projects both requested CSVs, excluding the source and unrelated output', async () => {
    host.workspace = mkdtempSync(join(tmpdir(), 'delegated-multiple-'));
    const timestamp = Date.now() - 100;
    stageSource('notes.csv');
    const content = `Export notes.csv to actions.csv and owners.csv. Output file: ${join(host.workspace, 'actions.csv')}`;
    host.toolMessages = [{ id: 'request', role: 'user', content, timestamp }];
    const outputs = ['actions.csv', 'draft.csv', 'owners.csv'].map((name) => join(host.workspace, name));
    host.duringRun = () => outputs.forEach((path) => writeFileSync(path, 'owner\nAlex\n'));
    for (const path of outputs) {
      const name = basename(path);
      host.toolMessages.push(
        { id: name, role: 'assistant', content: '', timestamp,
          toolCalls: [{ id: name, name: 'Write', arguments: { file_path: path } }] },
        { id: name + '-result', role: 'tool', content: '', timestamp,
          toolResults: [{ toolCallId: name, success: true, metadata: { outputPath: path } }] },
      );
    }
    const projection = await project('', 'completed');
    expect(projection.stored.outputRefs.map((ref) => ref.label)).toEqual(['actions.csv', 'owners.csv']);
  });

  const sourceRequests: Record<string, string> = {
    'source only': '把 notes.csv 转成 meeting-actions.csv',
    'source with stale destination': '把 notes.csv 转成 meeting-actions.csv',
    'existing export': 'Create a CSV deliverable from the meeting. The existing export is notes.csv and must not be modified.',
    'source mention': '请生成周报，数据见 notes.csv',
    'inline source': '请生成基于 notes.csv 的周报',
    'english from source': 'Generate a CSV report from notes.csv',
  };
  // The child prompt of a real run (workspace path removed): no creation verb sits next to 「CSV」.
  const chinesePlan = [
    '在工作区下，把源文件 会议纪要.md 的行动项整理成一个新的 CSV 文件 meeting-actions.csv（写在同一工作区目录）。',
    'CSV 要求：', '1. 表头三列，顺序为 owner, due_date, action（英文表头，UTF-8 编码，不要带 BOM）',
    '4. 写完后重新 Read 一次 meeting-actions.csv，确认文件非空、行数正确、三条行动项和负责人、截止日期都在',
    '交付方式：把完成的文件本身作为产物展示出来（任务卡片上呈现 meeting-actions.csv 这个文件），最终的文字回复留空，不要写任何总结或说明。',
  ].join('\n');
  it.each(['chinese plan', 'chinese plan absent', 'source only', 'source with stale destination', 'existing export', 'source mention', 'inline source', 'english from source', 'written', 'absent', 'stale', 'empty', 'unrelated', 'generic', 'failed write'])('%s', async (scenario) => {
    host.workspace = mkdtempSync(join(tmpdir(), 'delegated-output-'));
    const name = 'meeting-actions.csv';
    const path = join(host.workspace, scenario === 'unrelated' ? 'draft.csv' : sourceRequests[scenario] ? 'notes.csv' : name);
    const timestamp = Date.now() - 100;
    const request = scenario.startsWith('chinese plan') ? chinesePlan : sourceRequests[scenario] ?? buildDelegatedTaskPrompt(
      'Create a CSV deliverable. Output file to create: meeting-actions.csv',
      'Use delegate_task to turn 会议纪要.md into the CSV file meeting-actions.csv in the background. Include the three action items with owners and due dates. Let the task card present the finished file and leave the final background reply empty.',
    );
    host.toolMessages = [{ id: 'request', role: 'user', content: request, timestamp }];
    if (!scenario.endsWith('absent')) {
      const contents = scenario === 'empty' ? '' : 'owner,due\nAlex,2026-12-14\n';
      // A mentioned input or a leftover same-named file is on disk before the run. The conversion
      // cases then overwrite their source during the run and leave the named destination missing
      // or as an untouched file from an earlier turn.
      const old = scenario === 'stale' || scenario in sourceRequests;
      const converts = scenario === 'source only' || scenario === 'source with stale destination';
      for (const file of scenario === 'source with stale destination' ? [path, join(host.workspace, name)] : old ? [path] : []) {
        writeFileSync(file, contents);
        utimesSync(file, 1, 1);
      }
      if (!old || converts) host.duringRun = () => writeFileSync(path, contents);
      const tool = scenario === 'generic' ? 'Read' : 'Write';
      host.toolMessages.push({
        id: 'call', role: 'assistant', content: '', timestamp,
        toolCalls: [{ id: 'file', name: tool, arguments: { file_path: path } }],
      }, {
        id: 'result', role: 'tool', content: '', timestamp,
        toolResults: [{
          toolCallId: 'file', success: scenario !== 'failed write',
          metadata: { outputPath: path, artifact: { kind: 'text', role: 'deliverable', path, sourceTool: tool } },
        }],
      });
    }
    const written = scenario === 'written' || scenario === 'chinese plan';
    const projection = await project('', written ? 'completed' : 'failed', written);
    expect(host.final).toMatchObject({ role: 'assistant', content: '' });
    expect(projection.row.status).toBe(written ? 'completed' : 'failed');
    if (written) {
      expect(projection.event).toMatchObject({
        type: 'task_completed', data: { requestedWrite: { outcome: 'written_this_run', files: [{ path }] } },
      });
      expect(projection.stored.outputRefs).toMatchObject([{ path, label: name }]);
      expect(projection.headline).toContain('已完成');
      expect(projection.parentChat).toContain(name);
      expect(projection.parentChat).not.toMatch(/没有完成|重试|没有留下最终结果/);
      expect(projection.stopNote).toBeUndefined();
      expect(projection.stopNoteBlock).toBeUndefined();
    } else {
      expect(projection.event.data).not.toHaveProperty('requestedWrite');
      expect(projection.stored.outputRefs).toEqual([]);
      expect(projection.headline).toContain('没有完成');
      expect(projection.parentChat).toContain('重试');
      expect(projection.parentChat).toContain('没有留下最终结果');
      expect(projection.stopNote?.metadata?.backgroundTaskStopped?.kind).toBe('no_conclusion');
    }
  });
});
