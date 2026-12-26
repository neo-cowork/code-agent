import Database from 'better-sqlite3';
vi.unmock('better-sqlite3');
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubagentResult } from '../../../src/host/agent/subagentExecutorTypes';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { ConfigService } from '../../../src/host/services/core/configService';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

const h = vi.hoisted(() => ({
  manager: undefined as unknown,
  db: undefined as unknown as Database.Database,
  repository: undefined as unknown as SessionRepository,
  variant: 'step_cap' as 'step_cap' | 'step_cap_partial' | 'error' | 'no_conclusion' | 'completed' | 'markup_only' | 'hang' | 'denied' | 'denied_fetch',
  events: [] as AgentEvent[],
  pageOutput: '',
  conclusion: '',
  deniedReply: '',
  release: undefined as undefined | (() => void),
}));
const storage = {
  addMessageToSession: async (sessionId: string, message: Message) => {
    h.repository.addMessage(sessionId, message);
  },
  updateMessage: async (id: string, patch: Partial<Message>) => {
    h.repository.updateMessage(id, patch);
  },
};
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => storage }));
vi.mock('../../../src/host/services', () => ({ getSessionManager: () => storage, notificationService: {} }));
vi.mock('../../../src/host/task/TaskManager', async (original) => ({
  ...await original<typeof import('../../../src/host/task/TaskManager')>(),
  getTaskManager: () => h.manager,
}));
vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({ getBackgroundTaskSessionContext: async () => null }));
// Only the model/runtime boundary is replaced. TaskManager owns terminal events and persistence.
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    constructor(private readonly options: { onEvent: (event: AgentEvent) => Promise<void> }) {}
    setSessionId() {}
    setWorkspaceScopeAuthority() {}
    async cancel() { h.release?.(); }
    getMessages() {
      if (h.variant === 'no_conclusion') return [];
      if (h.variant === 'denied_fetch') return [
        { id: 'fetch', role: 'assistant', content: '', timestamp: 1, toolCalls: [{
          id: 'c1', name: 'Bash', arguments: { command: 'curl -o example-org.html https://example.org' },
        }] },
        { id: 'result', role: 'tool', content: '', timestamp: 2, toolResults: [{
          toolCallId: 'c1', success: false, metadata: {
            hostReason: { code: HostReasonCode.PermissionDeniedByUser }, denialSource: 'user', executionStarted: false,
          },
        }] },
        { id: 'a-final', role: 'assistant', content: h.deniedReply, timestamp: 3 },
      ];
      if (h.variant === 'denied') return [
        { id: 'a-tools', role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id: 'w1', name: 'Write', arguments: {} }] },
        { id: 't-res', role: 'tool', content: '', timestamp: 2, toolResults: [{
          toolCallId: 'w1', success: false, error: 'denied', metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser } },
        }] },
        { id: 'a-final', role: 'assistant', content: h.deniedReply, timestamp: 3 },
      ];
      if (h.variant === 'markup_only') return [{ role: 'assistant', content: h.conclusion }];
      if (h.variant === 'step_cap_partial') return [{ role: 'assistant', content: '__NEO_TASK_OUTCOME__{"status":"partial","reason":"只核对了首页"}\n其余页面还未核对。' }];
      return [{ role: 'assistant', content: '已查看首页。' }];
    }
    async sendMessage() {
      if (h.variant === 'hang') await new Promise<void>((resolve) => { h.release = resolve; });
      if (h.variant === 'hang' || h.variant === 'denied' || h.variant === 'denied_fetch') return;
      await this.options.onEvent({ type: 'tool_call_start', data: {
        id: 'browser-1', name: 'Browser', arguments: { action: 'navigate', url: 'https://baike.baidu.com/item/%E9%B9%88%E9%B9%95' },
      } } as AgentEvent);
      await this.options.onEvent({ type: 'tool_call_end', data: {
        toolCallId: 'browser-1', success: true, output: h.pageOutput,
      } });
      if (h.variant === 'error') throw new Error('inference provider returned 429');
      if (h.variant === 'step_cap' || h.variant === 'step_cap_partial') await this.options.onEvent({ type: 'error', data: {
        code: RUN_ERROR_CODE_MAX_ITERATIONS, message: 'cap reached',
      } } as AgentEvent);
    }
  },
}));

import { BackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';

function rows(): Message[] {
  return h.repository.getMessages('session-stop');
}
let center: SessionCommandCenter;
let manager: TaskManager;
const wakeForegroundBrain = vi.fn();
beforeEach(() => {
  h.db = new Database(':memory:');
  applyTestSessionSchema(h.db);
  h.repository = new SessionRepository(h.db);
  h.repository.createSession({
    id: 'session-stop', title: '百科摘要',
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    createdAt: 1, updatedAt: 1,
  });
  h.events = [];
  h.deniedReply = '';
  h.pageOutput = 'URL: https://baike.baidu.com/item/%E9%B9%88%E9%B9%95\nTitle: 鹈鹕_百度百科';
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
  getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(h.db));
  manager = new TaskManager();
  h.manager = manager;
  manager.initialize({ configService: {} as ConfigService, onAgentEvent: (_sessionId, event) => { h.events.push(event); } });
  wakeForegroundBrain.mockClear();
  center = new SessionCommandCenter(manager, { wakeForegroundBrain });
});
afterEach(() => { center?.dispose(); h.db?.close(); });

async function stop(variant: typeof h.variant, replay = true) {
  h.variant = variant;
  manager.emitAgentEventForSession('session-stop', { type: 'message', data: {
    id: 'foreground-reply', role: 'assistant', content: '正在整理你的周报，已保留第一部分。', timestamp: 1,
  } });
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const result = await center.spawn({
    sessionId: 'session-stop', title: '百科摘要', shortName: '百科摘要', laneKey: 'baike', submissionKey: 'baike-1',
    prompt: '在后台用浏览器打开百度百科首页，再点开三个词条，给我写个简短摘要',
    workspaceScope: createWorkspaceScope('project-stop', [{ sourceId: 'root', path: '/tmp/stop-project', role: 'primary', access: 'read_write' }]),
    options: { mode: 'normal', maxIterations: 3 },
  });
  if (result.outcome === 'requires_choice') throw new Error('unexpected admission result');
  await vi.waitFor(() => expect(rows().some((m) => m.metadata?.backgroundTaskResult)).toBe(true));
  // Replay the same terminal event: must not create a second visible note.
  // handleTaskEvent writes task.stopped before settle's terminal guard, so a replay
  // mutates the in-memory kind even though the persisted note stays the first one.
  if (replay) {
    manager.emit('task_error', { type: 'task_error', sessionId: 'session-stop', data: { taskId: result.task.id, error: 'duplicate' } });
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return rows();
}

describe('background stop delivery through SessionCommandCenter + TaskManager persistence', () => {
  it.each([
    ['step_cap', 'step-cap-reached'],
    ['step_cap_partial', 'step-cap-reached'],
    ['no_conclusion', 'session_command_task_failed'],
    ['error', 'session_command_task_failed'],
  ] as const)('%s persists the failure reason in the terminal task ledger', async (kind, reason) => {
    const messages = await stop(kind, false);
    expect(new SqliteBackgroundTaskStore(h.db).loadTerminalTasks({ sessionId: 'session-stop' })).toEqual([
      expect.objectContaining({
        kind: 'session_command_task', source: 'session_command_center', status: 'failed',
        failure: expect.objectContaining({ reason }),
      }),
    ]);
    if (reason === 'step-cap-reached') {
      expect(messages.filter((message) => message.metadata?.backgroundTaskStopped)).toEqual([
        expect.objectContaining({ metadata: { backgroundTaskStopped: expect.objectContaining({ kind: 'step_cap' }) } }),
      ]);
      expect(wakeForegroundBrain).not.toHaveBeenCalled();
    }
  });

  it.each(['step_cap', 'error', 'no_conclusion'] as const)('%s persists one info note without overwriting an in-flight foreground reply', async (kind) => {
    const messages = await stop(kind);
    if (kind === 'error') {
      expect(wakeForegroundBrain).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ stopped: expect.objectContaining({ kind }) }), 'failed',
      );
    } else {
      expect(wakeForegroundBrain).not.toHaveBeenCalled();
    }
    expect(messages.find((m) => m.id === 'foreground-reply')?.content).toBe('正在整理你的周报，已保留第一部分。');
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ role: 'system', metadata: { backgroundTaskStopped: { kind } } });
    expect(notes[0].content).toContain('百科摘要');
    expect(notes[0].content).toContain('鹈鹕_百度百科');
    expect(notes[0].content).toContain('继续');
    expect(notes[0].content).not.toMatch(/429|inference|%E9/);
    if (kind === 'step_cap') expect(notes[0].content).toContain('第 3 步（上限 3 步）');
    if (kind === 'error') expect(notes[0].content).toContain('模型服务暂时出错或请求太频繁');
    const nodes = projectTurns(messages, 'session-stop', false).turns.flatMap((t) => t.nodes);
    expect(nodes.filter((n) => n.subtype === 'error')).toHaveLength(0);
    expect(nodes.find((n) => n.id === notes[0].id)).toMatchObject({ type: 'system', content: notes[0].content });
    expect(h.events.filter((e) => e.type === 'message' && e.data.metadata?.backgroundTaskStopped)).toHaveLength(1);
    console.log(`${kind}: ${JSON.stringify(notes[0])}; foreground unchanged; assistant rows=1; error nodes=0`);
  });

  it.each([
    ['https://baike.baidu.com/item/%E9%B9%88%E9%B9%95', 'https://baike.baidu.com/item/鹈鹕'],
    ['https://example.com/%E0%A4%A', 'https://example.com/%E0%A4%A'],
  ])('uses a decodeURI-safe URL when the last page has no title: %s', async (url, expected) => {
    h.pageOutput = `URL: ${url}`;
    const notes = (await stop('step_cap')).filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toContain(`最后停留在页面${expected}`);
  });

  it('uses the latest DOM snapshot page title after navigation', async () => {
    h.pageOutput = 'DOM snapshot snapshot-example\nurl: https://baike.baidu.com/item/人工智能\ntitle: 人工智能_百度百科';
    const notes = (await stop('step_cap')).filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes[0].content).toContain('最后停留在页面「人工智能_百度百科」');
  });

  it.each(['returned_error', 'thrown_error', 'empty_success'] as const)('registry sibling %s uses the same system delivery channel', async (variant) => {
    const registry = new BackgroundSubagentRegistry();
    const id = registry.spawn(async () => {
      if (variant === 'thrown_error') throw new Error('模型错误：inference provider returned 429');
      return { success: variant === 'empty_success', output: '', error: variant === 'empty_success' ? undefined : 'inference provider returned 429', toolsUsed: [], iterations: 2 };
    }, { sessionId: 'session-stop', title: '百科摘要', suppressIdleWake: true });
    await registry.await(id);
    const notes = rows().filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ role: 'system', metadata: { backgroundTaskStopped: {
      taskId: id, kind: variant === 'empty_success' ? 'no_conclusion' : 'error',
    } } });
    expect(notes[0].content).toContain('继续');
    expect(notes[0].content).not.toMatch(/429|inference|provider/);
    expect(rows().filter((m) => m.role === 'assistant')).toHaveLength(0);
  });

  it('registry agent cancelled through cancelSession gets one plain cancelled line and no wake', async () => {
    const registry = new BackgroundSubagentRegistry();
    const onComplete = vi.fn();
    let finish!: () => void;
    const run = new Promise<SubagentResult>((resolve) => {
      finish = () => resolve({ success: false, output: '', error: 'aborted', toolsUsed: [], iterations: 1 });
    });
    const id = registry.spawn(() => run, { sessionId: 'session-stop', title: '百科摘要', abort: () => finish(), onComplete });
    const fired = registry.cancelSession('session-stop');
    expect(fired.map((f) => f.agentId)).toEqual([id]);
    await registry.await(id);
    const notes = rows().filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      id: `background-task-stopped-${id}`, role: 'system', content: '「百科摘要」：这个后台任务已取消。',
      metadata: { backgroundTaskStopped: { taskId: id, kind: 'cancelled' } },
    });
    expect(onComplete).not.toHaveBeenCalled();
    console.log(`registry cancelled: ${JSON.stringify(notes[0])}`);
  });

  it('keeps the wake when the stop note could not be delivered', async () => {
    const write = vi.spyOn(storage, 'addMessageToSession').mockImplementation(async (sessionId, message) => {
      if (message.metadata?.backgroundTaskStopped) throw new Error('stop note write failed');
      h.repository.addMessage(sessionId, message);
    });
    try {
      await stop('step_cap');
      expect(rows().filter((message) => message.metadata?.backgroundTaskStopped)).toHaveLength(0);
      expect(wakeForegroundBrain).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: expect.any(String), status: 'failed' }), 'failed',
      );
    } finally {
      write.mockRestore();
    }
  });

  it('a manual cancel closes the chat with one cancelled line and does not wake the model', async () => {
    h.variant = 'hang';
    const result = await center.spawn({
      sessionId: 'session-stop', title: '百科摘要', shortName: '百科摘要', laneKey: 'baike', submissionKey: 'baike-cancel',
      prompt: '在后台打开百度百科', options: { mode: 'normal', maxIterations: 3 },
      workspaceScope: createWorkspaceScope('project-stop', [{ sourceId: 'root', path: '/tmp/stop-project', role: 'primary', access: 'read_write' }]),
    });
    if (result.outcome === 'requires_choice') throw new Error('unexpected admission result');
    await vi.waitFor(() => expect(h.release).toBeDefined());
    await center.cancel('session-stop', result.task.id);
    await vi.waitFor(() => expect(rows().some((m) => m.metadata?.backgroundTaskStopped)).toBe(true));
    const notes = rows().filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      id: `background-task-stopped-${result.task.id}`, role: 'system',
      content: '「百科摘要」：这个后台任务已取消。',
      metadata: { backgroundTaskStopped: { taskId: result.task.id, kind: 'cancelled' } },
    });
    expect(rows().find((m) => m.metadata?.backgroundTaskResult)?.content).toContain('已取消');
    expect(wakeForegroundBrain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'cancelled' }), 'cancelled');
    console.log(`cancelled: ${JSON.stringify(notes[0])}`);
  });

  it('a user-declined task closes the chat with the declined sentence', async () => {
    const messages = await stop('denied', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：你拒绝了这一步，任务已停止。');
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'cancelled' });
    expect(messages.find((m) => m.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult).toMatchObject({ status: 'cancelled' });
    console.log(`declined: ${JSON.stringify(notes[0])}`);
  });

  it('reports both outcomes for a declined fetch despite the generic F06 wrap-up', async () => {
    h.deniedReply = '__NEO_TASK_OUTCOME__{"status":"failed","reason":"用户拒绝"}\n抓取网页的操作没有被执行（该动作被取消并跳过），本次没有完成任何事项。';
    const messages = await stop('denied_fetch', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：你拒绝了这条命令。它未执行，也未创建文件。');
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'cancelled' });
    expect(messages.find((m) => m.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult)
      .toMatchObject({ status: 'cancelled' });
  });

  it('a user-declined task carries its wrap-up reply in the cancelled stop note', async () => {
    h.deniedReply = '__NEO_TASK_OUTCOME__{"status":"failed","reason":"用户拒绝"}\n抓取 example.org 的 curl 命令被拒绝，未执行，文件也没有生成。';
    const messages = await stop('denied', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：抓取 example.org 的 curl 命令被拒绝，未执行，文件也没有生成。');
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'cancelled' });
    expect(messages.find((m) => m.metadata?.backgroundTaskResult)?.metadata?.backgroundTaskResult).toMatchObject({ status: 'cancelled' });
  });

  it.each([
    ['self-reported done marker', '__NEO_TASK_OUTCOME__{"status":"done"}\n只看了权限，任务算完成。'],
    ['unmarked completion prose', '只看了权限，任务算完成。'],
  ])('falls back to the fixed declined sentence when a declined wrap-up contradicts cancellation (%s)', async (_label, reply) => {
    h.deniedReply = reply;
    const messages = await stop('denied', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：你拒绝了这一步，任务已停止。');
    expect(notes[0].content).not.toContain('只看了权限');
    expect(notes[0].content).not.toContain('任务算完成');
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'cancelled' });
  });

  it('strips __NEO_TASK_OUTCOME__ marker, tool-call markup, and markdown from a declined wrap-up', async () => {
    h.deniedReply = [
      '__NEO_TASK_OUTCOME__{"status":"failed","reason":"用户拒绝"}',
      '<think>internal</think><tool_call><function=Bash></function></tool_call>',
      '- **操作未执行**：`curl` 命令被拒绝，未生成 [example_org.html](https://example.org)。',
      '第二行说明不应进入单行收尾。',
    ].join('\n');
    const messages = await stop('denied', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：操作未执行：curl 命令被拒绝，未生成 example_org.html。');
    expect(notes[0].content).not.toContain('__NEO_TASK_OUTCOME__');
    expect(notes[0].content).not.toContain('第二行');
  });

  it('falls back to the fixed declined sentence when the declined wrap-up only has marker or markup', async () => {
    h.deniedReply = '__NEO_TASK_OUTCOME__{"status":"failed","reason":"用户拒绝"}\n<tool_call><function=Bash></function></tool_call>';
    const messages = await stop('denied', false);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「百科摘要」：你拒绝了这一步，任务已停止。');
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'cancelled' });
  });

  it('does not announce a normal completion as stopped', async () => {
    const messages = await stop('completed');
    expect(messages.filter((m) => m.metadata?.backgroundTaskStopped)).toHaveLength(0);
    expect(wakeForegroundBrain).toHaveBeenCalledTimes(1);
  });

  it('marks a markup-only browser conclusion unfinished through the task_completed event', async () => {
    h.conclusion = '<tool_call><function=Browser><parameter=action>type</parameter><parameter=targetRef>tref_snapshot_example_23</parameter><parameter=text>Tauri</parameter></function></tool_call>';
    const messages = await stop('markup_only', false);
    const task = center.list('session-stop')[0];
    expect(task).toMatchObject({ status: 'failed', stopped: { kind: 'no_conclusion' } });
    expect(task.detail).toContain('没有留下最终结果');
    expect(task.detail).toContain('继续');
    expect(task.detail).toContain('最后停留在页面「鹈鹕_百度百科」');
    expect(task.detail).not.toMatch(/tool_call|function=|targetRef/);
    const card = messages.find((m) => m.metadata?.backgroundTaskResult);
    expect(card?.metadata?.backgroundTaskResult).toMatchObject({ status: 'failed' });
    expect(card?.content).toContain('已失败');
    expect(card?.content).toContain('没有留下最终结果');
    expect(card?.content).toContain('继续');
    expect(card?.content).not.toMatch(/tool_call|function=|targetRef/);
    const notes = messages.filter((m) => m.metadata?.backgroundTaskStopped);
    expect(notes).toHaveLength(1);
    expect(notes[0].metadata?.backgroundTaskStopped).toMatchObject({ kind: 'no_conclusion' });
    expect(notes[0].content).toContain('最后停留在页面「鹈鹕_百度百科」');
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
  });
});
