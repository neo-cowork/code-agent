import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { TaskManagerEvent } from '../../../src/host/task/taskManagerTypes';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';

const MARKER = '__NEO_TASK_OUTCOME__';
const PERSISTED_BY_CONTEXT_ASSEMBLY = Symbol.for('code-agent.contextAssembly.persistedMessage');

const runtime = vi.hoisted(() => ({
  db: null as DatabaseService | null,
  sessionManager: null as import('../../../src/host/services/infra/sessionManager').SessionManager | null,
  scriptedRuns: [] as Array<(ctx: {
    sessionId: string;
    onEvent: (event: AgentEvent) => Promise<void>;
    messages: Message[];
  }) => Promise<void>>,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/services/core', () => ({
  getDatabase: () => {
    if (!runtime.db) throw new Error('test database unavailable');
    return runtime.db;
  },
}));

vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/databaseService')>();
  return {
    ...actual,
    getDatabase: () => {
      if (!runtime.db) throw new Error('test database unavailable');
      return runtime.db;
    },
  };
});

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => null,
  isSupabaseInitialized: () => false,
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => {
    if (!runtime.sessionManager) throw new Error('test sessionManager unavailable');
    return runtime.sessionManager;
  },
  notificationService: {
    notifyNeedsInput: vi.fn(),
    notifyTaskComplete: vi.fn(),
    retractNeedsInput: vi.fn(),
  },
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => [] },
  hasInteractiveUi: () => false,
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: async (sessionId: string) => {
    const session = await runtime.sessionManager?.getSession(sessionId);
    if (!session) return null;
    const messages = await runtime.sessionManager?.getMessages(sessionId);
    return { workingDirectory: session.workingDirectory, messages: messages ?? [] };
  },
}));

vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    private sessionId = '';
    private messages: Message[] = [];
    private readonly onEvent: (event: AgentEvent) => Promise<void>;
    private readonly runner = runtime.scriptedRuns.shift();

    constructor(config: { onEvent: (event: AgentEvent) => Promise<void> }) {
      this.onEvent = config.onEvent;
    }

    setSessionId = (id: string) => { this.sessionId = id; };
    setMessages = (msgs: Message[]) => { this.messages = [...msgs]; };
    setWorkingDirectory = vi.fn();
    setWorkspaceScopeAuthority = vi.fn();
    getMessages = () => this.messages;
    cancel = vi.fn().mockResolvedValue(undefined);
    getPendingPermissionRequests = () => [];

    sendMessage = async () => {
      if (!this.runner) return;
      await this.runner({
        sessionId: this.sessionId,
        onEvent: this.onEvent,
        messages: this.messages,
      });
    };
  },
}));

import { stripTaskOutcomeMarker } from '../../../src/host/task/backgroundRunOutcome';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SessionManager } from '../../../src/host/services/infra/sessionManager';
import { saveStreamSnapshot, loadStreamSnapshot, getStreamSnapshotPath } from '../../../src/host/session/streamSnapshot';

const noopLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function markPersistedByContextAssembly(msg: Message): Message {
  Object.defineProperty(msg, PERSISTED_BY_CONTEXT_ASSEMBLY, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return msg;
}

describe('stripTaskOutcomeMarker helper', () => {
  it('strips marker on line 1 and leaves user-facing body', () => {
    expect(stripTaskOutcomeMarker(`${MARKER}{"status":"done","reason":"ok"}\n周报已写好。`)).toBe('周报已写好。');
  });

  it('strips marker after blank lines or inside a ``` fence and drops the now-empty fence', () => {
    expect(stripTaskOutcomeMarker(`\n\n${MARKER}{"status":"done"}\n\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\`\`\`json\n${MARKER}{"status":"done","reason":"ok"}\n\`\`\`\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\n\`\`\`\n\n${MARKER}{"status":"done"}\n\n\`\`\`\n\n周报已写好。`)).toBe('周报已写好。');
    // Non-empty fence keeps its non-marker code; unrelated empty fence is untouched.
    expect(stripTaskOutcomeMarker(`\`\`\`js\n${MARKER}{"status":"done"}\nconst a = 1;\n\`\`\``)).toBe('```js\nconst a = 1;\n```');
    expect(stripTaskOutcomeMarker(`${MARKER}{"status":"done"}\n\`\`\`\n\`\`\`\n正文`)).toBe('```\n```\n正文');
  });

  it('strips marker with broken JSON', () => {
    expect(stripTaskOutcomeMarker(`${MARKER}{not valid json\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\`\`\`\n${MARKER}{broken\n\`\`\`\n周报已写好。`)).toBe('周报已写好。');
  });

  it('leaves normal text without marker untouched', () => {
    expect(stripTaskOutcomeMarker('  普通正文\n第二行  ')).toBe('  普通正文\n第二行  ');
  });
});

describe('Task outcome marker stripping across SessionManager, TaskManager, and stream snapshots', () => {
  let tmpDir: string;
  let workspaceDir: string;
  let previousDataDir: string | undefined;
  let db: DatabaseService;
  let conn: Database.Database;
  let sessionManager: SessionManager;

  beforeEach(() => {
    runtime.scriptedRuns.length = 0;
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-outcome-strip-'));
    workspaceDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CODE_AGENT_DATA_DIR = tmpDir;

    db = new DatabaseService();
    conn = new Database(path.join(tmpDir, 'code-agent.db'));
    applySchema(conn, noopLogger as never);
    applySessionsMigrations(conn, noopLogger as never);
    const repo = new SessionRepository(conn);
    Object.assign(db as unknown as Record<string, unknown>, { db: conn, sessionRepo: repo });
    vi.spyOn(db, 'logAuditEvent').mockImplementation(() => undefined);
    runtime.db = db;

    sessionManager = new SessionManager();
    runtime.sessionManager = sessionManager;
    db.createSessionWithId('s1', {
      title: 'bg-test',
      workingDirectory: workspaceDir,
      modelConfig: { provider: 'zhipu', model: 'glm-5' },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await sessionManager?.dispose();
    runtime.sessionManager = null;
    runtime.db = null;
    try { db.close(); } catch { /* noop */ }
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function readRawDbMessages(sessionId: string): Array<{ id: string; role: string; content: string; content_parts: string | null; thinking: string | null }> {
    return conn
      .prepare('SELECT id, role, content, content_parts, thinking FROM messages WHERE session_id = ?')
      .all(sessionId) as Array<{ id: string; role: string; content: string; content_parts: string | null; thinking: string | null }>;
  }

  it('SessionManager.addMessageToSession and updateMessage strip on a copy without mutating caller or leaking to cache/DB', async () => {
    await sessionManager.getSession('s1'); // warm sessionCache
    const callerMsg: Message = {
      id: 'm-add',
      role: 'assistant',
      content: `${MARKER}{"status":"done","reason":"完成"}\n正文内容`,
      contentParts: [{ type: 'text', text: `${MARKER}{"status":"done","reason":"完成"}\n正文内容` }],
      thinking: `plan:\n${MARKER}{"status":"done"}\nready`,
      isMeta: true,
      timestamp: 100,
    };

    await sessionManager.addMessageToSession('s1', callerMsg);

    // Caller's in-memory message is untouched so resolveBackgroundRunTerminal can still read the marker.
    expect(callerMsg.content).toContain(MARKER);
    expect(callerMsg.contentParts?.[0]?.type === 'text' ? callerMsg.contentParts[0].text : '').toContain(MARKER);
    expect(callerMsg.thinking).toContain(MARKER);

    // DB and cache hold the stripped copy.
    const rowsAfterAdd = readRawDbMessages('s1');
    expect(rowsAfterAdd).toHaveLength(1);
    expect(rowsAfterAdd[0].content).toBe('正文内容');
    expect(rowsAfterAdd[0].content_parts).not.toContain(MARKER);
    expect(rowsAfterAdd[0].thinking).not.toContain(MARKER);
    const cachedAfterAdd = await sessionManager.getSession('s1');
    expect(cachedAfterAdd?.messages[0].content).toBe('正文内容');

    // updateMessage also strips on a copy without mutating the caller's patch.
    const callerPatch: Partial<Message> = {
      content: `\`\`\`json\n${MARKER}{"status":"failed","reason":"缺文件"}\n\`\`\`\n更新后的说明`,
      reasoning: `check ${MARKER}{"status":"failed"}\n原因说明`,
    };
    await sessionManager.updateMessage('m-add', callerPatch);
    expect(callerPatch.content).toContain(MARKER);
    expect(callerPatch.reasoning).toContain(MARKER);

    const rowsAfterUpdate = readRawDbMessages('s1');
    expect(rowsAfterUpdate[0].content).toBe('更新后的说明');
    expect(rowsAfterUpdate[0].thinking).toBe('原因说明');
    const cachedAfterUpdate = await sessionManager.getSession('s1');
    expect(cachedAfterUpdate?.messages[0].content).toBe('更新后的说明');

    // User messages quoting the marker are preserved untouched.
    await sessionManager.addMessageToSession('s1', {
      id: 'm-user',
      role: 'user',
      content: `why did ${MARKER} show up?`,
      timestamp: 101,
    });
    const userRow = readRawDbMessages('s1').find((r) => r.id === 'm-user');
    expect(userRow?.content).toBe(`why did ${MARKER} show up?`);
  });

  async function runScriptedBackgroundTask(input: {
    taskId: string;
    deltas: Array<{ path?: 'content' | 'reasoning'; text: string }>;
    finalMessage: Message;
    persistViaOrchestrator?: boolean;
    secondMessageInTurn?: Message;
  }) {
    const forwardedToOnAgentEvent: AgentEvent[] = [];
    const forwardedToObserver: AgentEvent[] = [];
    const terminalEvents: TaskManagerEvent[] = [];
    const taskManagerAddPayloads: unknown[] = [];
    const taskManagerUpdatePayloads: unknown[] = [];

    const origAdd = sessionManager.addMessageToSession.bind(sessionManager);
    const origUpdate = sessionManager.updateMessage.bind(sessionManager);
    let insideOrchestratorPersist = false;
    const addSpy = vi.spyOn(sessionManager, 'addMessageToSession').mockImplementation(async (sid, msg) => {
      if (!insideOrchestratorPersist) taskManagerAddPayloads.push(msg);
      return origAdd(sid, msg);
    });
    const updateSpy = vi.spyOn(sessionManager, 'updateMessage').mockImplementation(async (id, patch) => {
      if (!insideOrchestratorPersist) taskManagerUpdatePayloads.push(patch);
      return origUpdate(id, patch);
    });

    try {
      const manager = new TaskManager({ maxConcurrentTasks: 1 });
      manager.initialize({
        configService: {} as never,
        onAgentEvent: (_sid, event) => { forwardedToOnAgentEvent.push(event); },
      });
      manager.observeAgentEvents((_sid, event) => { forwardedToObserver.push(event); });
      manager.on('event', (event: TaskManagerEvent) => {
        if (event.type === 'task_completed' || event.type === 'task_error' || event.type === 'task_cancelled') {
          terminalEvents.push(event);
        }
      });

      runtime.scriptedRuns.push(async ({ sessionId, onEvent, messages }) => {
        const turnId = `turn-${input.taskId}`;
        await onEvent({ type: 'turn_start', data: { turnId, isMeta: true } });
        let seq = 1;
        for (const chunk of input.deltas) {
          await onEvent({
            type: 'message_delta',
            data: {
              role: 'assistant',
              path: chunk.path ?? 'content',
              op: 'append',
              text: chunk.text,
              turnId,
              messageId: input.finalMessage.id,
              deltaSeq: seq++,
              isMeta: true,
            },
          });
        }
        if (input.persistViaOrchestrator) {
          insideOrchestratorPersist = true;
          await sessionManager.addMessageToSession(sessionId, input.finalMessage);
          insideOrchestratorPersist = false;
          markPersistedByContextAssembly(input.finalMessage);
        }
        messages.push(input.finalMessage);
        await onEvent({ type: 'message', data: input.finalMessage });
        if (input.secondMessageInTurn) {
          messages.push(input.secondMessageInTurn);
          await onEvent({ type: 'message', data: input.secondMessageInTurn });
        }
        await onEvent({ type: 'turn_end', data: { turnId } });
        await onEvent({ type: 'agent_complete', data: null });
      });

      await manager.startBackgroundTask(input.taskId, 's1', '整理周报');
    } finally {
      addSpy.mockRestore();
      updateSpy.mockRestore();
    }
    return {
      forwardedToOnAgentEvent,
      forwardedToObserver,
      terminalEvents,
      taskManagerAddPayloads,
      taskManagerUpdatePayloads,
      dbRows: readRawDbMessages('s1'),
    };
  }

  it.each([
    {
      name: 'marker on line 1',
      deltas: [{ text: `${MARKER}{"status":"done","reason":"汇总完成"}\n周报已生成。` }],
      content: `${MARKER}{"status":"done","reason":"汇总完成"}\n周报已生成。`,
      expectedContent: '周报已生成。',
    },
    {
      name: 'blank lines and ``` fence before marker',
      deltas: [{ text: `\n\n\`\`\`json\n${MARKER}{"status":"done","reason":"汇总完成"}\n\`\`\`\n\n周报已生成。` }],
      content: `\n\n\`\`\`json\n${MARKER}{"status":"done","reason":"汇总完成"}\n\`\`\`\n\n周报已生成。`,
      expectedContent: '周报已生成。',
    },
    {
      name: 'broken JSON after marker',
      deltas: [{ text: `${MARKER}{"status":"done", broken\n周报已生成。` }],
      content: `${MARKER}{"status":"done", broken\n周报已生成。`,
      expectedContent: '周报已生成。',
    },
    {
      name: 'marker split across two message_delta chunks',
      deltas: [
        { text: '__NEO_TASK_' },
        { text: 'OUTCOME__{"status":"done","reason":"汇总完成"}\n周报已生成。' },
      ],
      content: `${MARKER}{"status":"done","reason":"汇总完成"}\n周报已生成。`,
      expectedContent: '周报已生成。',
    },
  ])('strips marker from stored row and every forwarded event: $name', async (tc) => {
    const finalMessage: Message = {
      id: `msg-${tc.name.replace(/\W+/g, '-')}`,
      role: 'assistant',
      content: tc.content,
      contentParts: [{ type: 'text', text: tc.content }],
      isMeta: true,
      timestamp: 200,
    };

    const res = await runScriptedBackgroundTask({
      taskId: `task-${tc.name.replace(/\W+/g, '-')}`,
      deltas: tc.deltas,
      finalMessage,
      persistViaOrchestrator: true,
    });

    // Stored DB row is clean and preserves user-facing content.
    expect(res.dbRows).toHaveLength(1);
    expect(res.dbRows[0].content).toBe(tc.expectedContent);
    expect(JSON.stringify(res.dbRows)).not.toContain(MARKER);

    // Every event forwarded to onAgentEvent and observers contains no marker.
    expect(res.forwardedToOnAgentEvent.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.forwardedToOnAgentEvent)).not.toContain(MARKER);
    expect(JSON.stringify(res.forwardedToObserver)).not.toContain(MARKER);

    // User-facing streamed body still came through on message_delta.
    const streamedText = res.forwardedToOnAgentEvent
      .filter((e): e is Extract<AgentEvent, { type: 'message_delta' }> => e.type === 'message_delta' && e.data.path === 'content')
      .map((e) => e.data.text)
      .join('');
    expect(streamedText).toBe(tc.expectedContent);
  });

  it('preserves non-marker markdown (like __bold__ and normal code fences) split across message_delta chunks', async () => {
    const content = '重点是 __已完成__\n```ts\nconst ok = true;\n```';
    const finalMessage: Message = {
      id: 'msg-normal-md',
      role: 'assistant',
      content,
      isMeta: true,
      timestamp: 250,
    };

    const res = await runScriptedBackgroundTask({
      taskId: 'task-normal-md',
      deltas: [
        { text: '重点是 __' },
        { text: '已完成__\n```' },
        { text: 'ts\nconst ok = true;\n```' },
      ],
      finalMessage,
      persistViaOrchestrator: true,
    });

    const streamedText = res.forwardedToOnAgentEvent
      .filter((e): e is Extract<AgentEvent, { type: 'message_delta' }> => e.type === 'message_delta' && e.data.path === 'content')
      .map((e) => e.data.text)
      .join('');
    expect(streamedText).toBe(content);
    expect(res.dbRows[0].content).toBe(content);
  });

  it('keeps reading outcome.status partial and failed while stored rows and forwarded events stay clean', async () => {
    for (const status of ['partial', 'failed'] as const) {
      const msg: Message = {
        id: `msg-${status}`,
        role: 'assistant',
        content: `${MARKER}{"status":"${status}","reason":"文件缺失"}\n未找到目标笔记。`,
        contentParts: [{ type: 'text', text: `${MARKER}{"status":"${status}","reason":"文件缺失"}\n未找到目标笔记。` }],
        isMeta: true,
        timestamp: 300,
      };
      const res = await runScriptedBackgroundTask({
        taskId: `task-${status}`,
        deltas: [
          { text: '__NEO_TASK_' },
          { text: `OUTCOME__{"status":"${status}","reason":"文件缺失"}\n未找到目标笔记。` },
        ],
        finalMessage: msg,
        persistViaOrchestrator: true,
      });

      expect(res.terminalEvents).toHaveLength(1);
      expect(res.terminalEvents[0].type).toBe('task_error');
      expect((res.terminalEvents[0].data as { outcome?: { status: string; reason?: string } }).outcome).toEqual({
        status,
        reason: '文件缺失',
      });
      // Original in-memory message still holds the marker; DB row and events do not.
      expect(msg.content).toContain(MARKER);
      const row = res.dbRows.find((r) => r.id === `msg-${status}`);
      expect(row?.content).toBe('未找到目标笔记。');
      expect(JSON.stringify(row)).not.toContain(MARKER);
      expect(JSON.stringify(res.forwardedToOnAgentEvent)).not.toContain(MARKER);
    }
  });

  it('regression gate: TaskManager.startBackgroundTask never passes marker in addMessageToSession/updateMessage payloads or forwarded events', async () => {
    const firstMsg: Message = {
      id: 'msg-gate-1',
      role: 'assistant',
      content: `${MARKER}{"status":"done","reason":"完成"}\n初稿`,
      contentParts: [{ type: 'text', text: `${MARKER}{"status":"done","reason":"完成"}\n初稿` }],
      thinking: `First line must be ${MARKER}{"status":"done"}\n开始整理`,
      isMeta: true,
      timestamp: 400,
    };
    const secondMsg: Message = {
      id: 'msg-gate-2',
      role: 'assistant',
      content: `\`\`\`json\n${MARKER}{"status":"done","reason":"完成"}\n\`\`\`\n终稿`,
      reasoning: `Remember ${MARKER}{"status":"done"}\n已校对`,
      isMeta: true,
      timestamp: 401,
    };

    const res = await runScriptedBackgroundTask({
      taskId: 'task-gate',
      deltas: [
        { path: 'reasoning', text: 'First line must be __NEO_TASK_' },
        { path: 'reasoning', text: 'OUTCOME__{"status":"done"}\n开始整理' },
        { path: 'content', text: '```json\n__NEO_TASK_' },
        { path: 'content', text: 'OUTCOME__{"status":"done","reason":"完成"}\n```\n终稿' },
      ],
      finalMessage: firstMsg,
      persistViaOrchestrator: false, // exercises persistTaskManagerEvent -> addMessageToSession AND updateMessage
      secondMessageInTurn: secondMsg,
    });

    expect(res.taskManagerAddPayloads.length).toBeGreaterThan(0);
    expect(res.taskManagerUpdatePayloads.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.taskManagerAddPayloads)).not.toContain(MARKER);
    expect(JSON.stringify(res.taskManagerUpdatePayloads)).not.toContain(MARKER);
    expect(JSON.stringify(res.forwardedToOnAgentEvent)).not.toContain(MARKER);
    expect(JSON.stringify(res.forwardedToObserver)).not.toContain(MARKER);
    expect(JSON.stringify(res.dbRows)).not.toContain(MARKER);
    expect(res.dbRows[0].content).toBe('终稿');
    expect(res.dbRows[0].thinking).toBe('已校对');
  });

  it('streamSnapshot strips full and trailing partial markers from content and reasoning', () => {
    const identity = { sessionId: 's1', runId: 'session-work-1', turnId: 't1', workingDir: workspaceDir };
    saveStreamSnapshot(
      {
        content: '```json\n__NEO_TASK_',
        reasoning: `Format: ${MARKER}{"status":"done"}\nchecking notes`,
        toolCalls: [],
        timestamp: Date.now(),
        isFinal: false,
      },
      identity,
    );
    const partial = loadStreamSnapshot({ sessionId: 's1', workingDir: workspaceDir });
    expect(partial?.content).toBe('');
    expect(partial?.reasoning).toBe('checking notes');
    expect(JSON.stringify(partial)).not.toContain('__NEO_TASK_');

    saveStreamSnapshot(
      {
        content: `${MARKER}{"status":"done","reason":"ok"}\n周报完成`,
        reasoning: `Line 1 ${MARKER}{"status":"done"}\nready`,
        toolCalls: [],
        timestamp: Date.now(),
        isFinal: false,
      },
      identity,
    );
    const mid = loadStreamSnapshot({ sessionId: 's1', workingDir: workspaceDir });
    expect(mid?.content).toBe('周报完成');
    expect(mid?.reasoning).toBe('ready');
    expect(JSON.stringify(mid)).not.toContain(MARKER);

    saveStreamSnapshot(
      {
        content: `${MARKER}{"status":"done","reason":"ok"}\n周报完成`,
        reasoning: `Line 1 ${MARKER}{"status":"done"}\nready`,
        toolCalls: [],
        timestamp: Date.now(),
        isFinal: true,
      },
      identity,
    );
    const persistedRaw = fs.readFileSync(getStreamSnapshotPath(identity), 'utf8');
    expect(persistedRaw).not.toContain(MARKER);
  });
});
