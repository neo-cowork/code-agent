import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { TelemetryModelCall, TelemetryTurn } from '../../../src/shared/contract/telemetry';
import type { TaskManagerEvent } from '../../../src/host/task/taskManagerTypes';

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
    private readonly runner = runtime.scriptedRuns.shift();

    constructor(private readonly config: { onEvent: (event: AgentEvent) => Promise<void> }) {}

    setSessionId = (id: string) => { this.sessionId = id; };
    setMessages = (msgs: Message[]) => { this.messages = [...msgs]; };
    setWorkingDirectory = vi.fn();
    setWorkspaceScopeAuthority = vi.fn();
    getMessages = () => this.messages;
    cancel = vi.fn().mockResolvedValue(undefined);
    getPendingPermissionRequests = () => [];

    sendMessage = async () => {
      if (!this.runner) return;
      await this.runner({ sessionId: this.sessionId, onEvent: this.config.onEvent, messages: this.messages });
    };
  },
}));

import { resolveBackgroundRunTerminal, stripTaskOutcomeMarker } from '../../../src/host/task/backgroundRunOutcome';
import { removeTaskOutcomeMarkerTokens, stripTaskOutcomeMarkerFromError, withoutTaskOutcomeMarker } from '../../../src/host/task/taskOutcomeMarkerStrip';
import { BackgroundRunEventFilter } from '../../../src/host/task/backgroundRunEventFilter';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SessionManager } from '../../../src/host/services/infra/sessionManager';
import { getStreamSnapshotPath, loadStreamSnapshot, saveStreamSnapshot } from '../../../src/host/session/streamSnapshot';
import { redactTelemetryModelCall } from '../../../src/host/telemetry/telemetryCollectorQueries';
import { TelemetryStorage } from '../../../src/host/telemetry/telemetryStorage';
import { applyTestTelemetrySchema } from '../../utils/telemetrySchema';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';

const noopLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function markPersistedByContextAssembly(message: Message): Message {
  Object.defineProperty(message, PERSISTED_BY_CONTEXT_ASSEMBLY, { value: true, enumerable: false, configurable: true });
  return message;
}

describe('stripTaskOutcomeMarker (public helper)', () => {
  it('strips a marker on line 1 and keeps the text written for the user', () => {
    expect(stripTaskOutcomeMarker(`${MARKER}{"status":"done","reason":"ok"}\n周报已写好。`)).toBe('周报已写好。');
  });

  it('strips a marker after blank lines or inside a ``` fence, dropping the fence that became empty', () => {
    expect(stripTaskOutcomeMarker(`\n\n${MARKER}{"status":"done"}\n\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\`\`\`json\n${MARKER}{"status":"done","reason":"ok"}\n\`\`\`\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\n\`\`\`\n\n${MARKER}{"status":"done"}\n\n\`\`\`\n\n周报已写好。`)).toBe('周报已写好。');
    // A fence that still has code of its own stays; an empty fence the model wrote on purpose stays too.
    expect(stripTaskOutcomeMarker(`\`\`\`js\n${MARKER}{"status":"done"}\nconst a = 1;\n\`\`\``)).toBe('```js\nconst a = 1;\n```');
    expect(stripTaskOutcomeMarker(`${MARKER}{"status":"done"}\n\`\`\`\n\`\`\`\n正文`)).toBe('```\n```\n正文');
  });

  it('strips a marker followed by broken JSON', () => {
    expect(stripTaskOutcomeMarker(`${MARKER}{not valid json\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\`\`\`\n${MARKER}{broken\n\`\`\`\n周报已写好。`)).toBe('周报已写好。');
  });

  it('strips a marker written right on the fence opening line across closed, bare, tilde, and unclosed fences', () => {
    const done = `${MARKER}{"status":"done","reason":"ok"}`;
    // Closed fence with real body: drop the marker info string, keep the fence and body.
    expect(stripTaskOutcomeMarker(`\`\`\`${done}\n周报已写好。\n\`\`\``)).toBe('```\n周报已写好。\n```');
    expect(stripTaskOutcomeMarker(`\`\`\`json ${done}\n{"ok":true}\n\`\`\``)).toBe('```\n{"ok":true}\n```');
    expect(stripTaskOutcomeMarker(`~~~${done}\n周报已写好。\n~~~`)).toBe('~~~\n周报已写好。\n~~~');
    // Closed fence with no real body: drop the whole fence.
    expect(stripTaskOutcomeMarker(`\`\`\`${done}\n\`\`\`\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`~~~${done}\n~~~`)).toBe('');
    // Unclosed fence with marker on opening line: drop the contaminated opening line.
    expect(stripTaskOutcomeMarker(`\`\`\`${done}\n周报已写好。`)).toBe('周报已写好。');
    expect(stripTaskOutcomeMarker(`\`\`\`${done}`)).toBe('');
    // Conclusion path never leaks a fence-opening marker either.
    const terminal = resolveBackgroundRunTerminal({
      messages: [],
      finalText: `\`\`\`${done}\n周报已写好。\n\`\`\``,
      artifactCount: 1,
      workingDirectory: '/tmp',
      locale: 'zh',
    });
    expect(terminal.type).toBe('task_completed');
    expect(JSON.stringify(terminal)).not.toContain(MARKER);
    expect(terminal.type === 'task_completed' ? terminal.data.conclusion : '').toBe('```\n周报已写好。\n```');
  });

  it('returns text without the marker exactly as given', () => {
    expect(stripTaskOutcomeMarker('  普通正文\n第二行  ')).toBe('  普通正文\n第二行  ');
  });
});

// Rework r2：助手会在结局 reason 里再提一次标记。reason 是一句话就是全部内容的字段，不能按行丢。
describe('removeTaskOutcomeMarkerTokens (a sentence that repeats the marker)', () => {
  const FAILED = `${MARKER}${JSON.stringify({ status: 'failed' })}`;

  it.each([
    ['源文件是乱码，没法整理 __NEO_TASK_OUTCOME__ 要求的周报', '源文件是乱码，没法整理 要求的周报'],
    [`第三份读不出来，见 ${FAILED} 的说明`, '第三份读不出来，见 的说明'],
    ['周报已生成，格式符合__NEO_TASK_OUTCOME__要求', '周报已生成，格式符合要求'],
    [`后台运行中断：${FAILED} 之后的正文丢了`, '后台运行中断：之后的正文丢了'],
    [`（见 ${FAILED}）`, '（见）'],
    [`cannot read the file ${FAILED} needs`, 'cannot read the file needs'],
    ['file, __NEO_TASK_OUTCOME__ see', 'file, see'],
    [`见 ${MARKER}{"status":"failed","detail":{"a":1}} 说明`, '见 说明'],
  ])('keeps every other word of %s', (text, expected) => {
    expect(removeTaskOutcomeMarkerTokens(text)).toBe(expected);
  });

  it('drops a line the marker occupied alone and keeps the other lines', () => {
    expect(removeTaskOutcomeMarkerTokens(`第一行\n  ${FAILED}  \n第三行`)).toBe('第一行\n第三行');
    expect(removeTaskOutcomeMarkerTokens(FAILED)).toBe('');
    expect(removeTaskOutcomeMarkerTokens(`${MARKER}${JSON.stringify({ status: 'failed', reason: '没做成' })}`)).toBe('');
  });

  it('never leaves the marker, even when the JSON after it nests deeper than one level', () => {
    expect(removeTaskOutcomeMarkerTokens(`a ${MARKER}{"x":{"y":{"z":1}}} b`)).toBe('a {"x":{"y":{"z":1}}} b');
  });

  it('returns text without the marker exactly as given', () => {
    expect(removeTaskOutcomeMarkerTokens('  原样\n 返回  ')).toBe('  原样\n 返回  ');
    expect(removeTaskOutcomeMarkerTokens('')).toBe('');
  });
});

// 异常文案会引到助手原话（把助手回复当 JSON 解析时的报错就带原文片段），而出错文案是直接给用户看的。
describe('stripTaskOutcomeMarkerFromError (text of a thrown error)', () => {
  const FAILED = `${MARKER}${JSON.stringify({ status: 'failed' })}`;

  it('keeps every other word of the message', () => {
    expect(stripTaskOutcomeMarkerFromError(`后台运行中断：模型把 ${FAILED} 当成了工具名`)).toBe('后台运行中断：模型把 当成了工具名');
    expect(stripTaskOutcomeMarkerFromError(`Unexpected token '__NEO_TASK_OUTCOME__' in reply`)).toBe("Unexpected token '' in reply");
    expect(stripTaskOutcomeMarkerFromError(`第一行\n${FAILED}\n第三行`)).toBe('第一行\n第三行');
  });

  it('falls back when the message was nothing but the marker', () => {
    expect(stripTaskOutcomeMarkerFromError(FAILED)).toBe('Unknown error');
    expect(stripTaskOutcomeMarkerFromError(`  ${FAILED}  `, '执行失败')).toBe('执行失败');
  });

  it('returns a message without the marker exactly as given, the empty message included', () => {
    expect(stripTaskOutcomeMarkerFromError('  服务认证异常 \n第二行')).toBe('  服务认证异常 \n第二行');
    expect(stripTaskOutcomeMarkerFromError('')).toBe('');
  });
});

/** A run that did real work: these cases cover marker parsing, not the no-action check. */
const didWork: Message[] = [{ id: 'w', role: 'tool', content: '', timestamp: 1, toolResults: [{ toolCallId: 'w', success: true, output: 'ok' }] }];

describe('outcome reason that repeats the marker (read where the outcome is parsed)', () => {
  const GENERIC_FAILED = '这个后台任务没有做完：中间有一步没做成。补上缺少的内容后，可以让我再试一次。';

  function terminal(status: string, reason: string, note: string) {
    return resolveBackgroundRunTerminal({
      messages: didWork,
      finalText: `${MARKER}${JSON.stringify({ status, reason })}\n${note}`,
      artifactCount: 0,
      workingDirectory: undefined,
      locale: 'zh',
    });
  }

  it('failed: the parsed status stays and the reason keeps its own words without the marker', () => {
    const outcome = terminal('failed', `源文件是乱码，没法整理 ${MARKER} 要求的周报`, '周四客户访谈记录.txt 打不开，周报没有生成。');
    expect(outcome).toEqual({
      type: 'task_error',
      data: {
        error: '这个后台任务没有做完：源文件是乱码，没法整理 要求的周报。补上缺少的内容后，可以让我再试一次。',
        rawDetail: '源文件是乱码，没法整理 要求的周报\n\n周四客户访谈记录.txt 打不开，周报没有生成。',
        outcome: { status: 'failed', reason: '源文件是乱码，没法整理 要求的周报' },
      },
    });
  });

  it('a reason that is only another marker line is dropped; the status and the generic sentence stay', () => {
    const outcome = terminal('failed', `${MARKER}${JSON.stringify({ status: 'failed', reason: '没做成' })}`, '文件不存在，没有生成周报。');
    expect(outcome.type).toBe('task_error');
    expect(outcome.type === 'task_error' ? outcome.data.outcome : undefined).toEqual({ status: 'failed' });
    expect(outcome.type === 'task_error' ? outcome.data.error : '').toBe(GENERIC_FAILED);
    expect(outcome.type === 'task_error' ? outcome.data.rawDetail : '').toBe('文件不存在，没有生成周报。');
  });

  it('done: the reason carried by the completed outcome is clean', () => {
    const outcome = terminal('done', `周报已生成，格式符合${MARKER}要求`, '周报已写到 周报.md。');
    expect(outcome).toEqual({
      type: 'task_completed',
      data: { conclusion: '周报已写到 周报.md。', outcome: { status: 'done', reason: '周报已生成，格式符合要求' } },
    });
  });

  it('a reason that is too long only because of the marker still reads as a safe reason', () => {
    const half = '客'.repeat(35);
    const outcome = terminal('failed', `${half} ${MARKER}${JSON.stringify({ status: 'failed' })} ${half}`, '没有生成周报。');
    expect(outcome.type === 'task_error' ? outcome.data.error : '')
      .toBe(`这个后台任务没有做完：${half} ${half}。补上缺少的内容后，可以让我再试一次。`);
  });
});

describe('event filter on a streamed reply', () => {
  const DONE = `${MARKER}{"status":"done"}`;

  function stream(chunks: string[]): string {
    const filter = new BackgroundRunEventFilter();
    let deltaSeq = 1;
    const emitted: string[] = [];
    const forward = (events: AgentEvent[]) => {
      for (const event of events) {
        expect(JSON.stringify(event)).not.toContain(MARKER);
        if (event.type === 'message_delta') emitted.push(event.data.text);
      }
    };
    for (const chunk of chunks) {
      forward(filter.apply('run-1', {
        type: 'message_delta',
        data: { role: 'assistant', path: 'content', op: 'append', text: chunk, turnId: 'turn-1', messageId: 'msg-1', deltaSeq: deltaSeq++ },
      }));
    }
    forward(filter.apply('run-1', { type: 'turn_end', data: { turnId: 'turn-1' } }));
    return emitted.join('');
  }

  function splitEverywhere(text: string, widths: number[]): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += widths[i % widths.length]) chunks.push(text.slice(i, i + widths[i % widths.length]));
    return chunks;
  }

  it.each([
    ['marker on line 1', `${DONE}\n周报已生成。`, '周报已生成。'],
    ['blank lines then marker', `\n\n${DONE}\n\n周报已经做好了，放在 weekly.md。`, '周报已经做好了，放在 weekly.md。'],
    ['marker inside a ``` fence', `\n\`\`\`json\n${DONE}\n\`\`\`\n\n周报已生成。`, '周报已生成。'],
    ['marker on a ``` fence opening line with body', `\`\`\`${DONE}\n周报已生成。\n\`\`\``, '```\n周报已生成。\n```'],
    ['marker on a ``` fence opening line without body', `\`\`\`${DONE}\n\`\`\`\n\n周报已生成。`, '周报已生成。'],
    ['marker on an unclosed ``` fence opening line', `\`\`\`${DONE}\n周报已生成。`, '周报已生成。'],
    ['broken JSON after the marker', `${MARKER}{"status":"done", broken\n周报已生成。`, '周报已生成。'],
    ['marker on a later line', `先说明一句。\n${DONE}\n周报已生成。`, '先说明一句。\n周报已生成。'],
  ])('%s: streamed text equals the stored text whatever the chunk boundaries', (_name, text, expected) => {
    expect(stream(splitEverywhere(text, [1]))).toBe(expected);
    expect(stream(splitEverywhere(text, [2, 5, 1, 11]))).toBe(expected);
    expect(stream(splitEverywhere(text, [3, 1, 7]))).toBe(expected);
    expect(stream([text])).toBe(expected);
  });

  it('a marker that starts mid-line drops the rest of that line and never leaks', () => {
    // The part of the line that already went out stays; the marker and what follows it on that line do not.
    expect(stream([`正文 ${DONE} 同一行\n下一行`])).toBe('下一行');
    expect(stream(splitEverywhere(`正文 ${DONE} 同一行\n下一行`, [1]))).toBe('正文 \n下一行');
    expect(stream(splitEverywhere(`正文 ${DONE} 同一行\n下一行`, [2, 5, 1, 11]))).not.toContain(MARKER);
  });

  it('marker split across two message_delta chunks never leaves in either chunk', () => {
    const filter = new BackgroundRunEventFilter();
    const delta = (text: string, deltaSeq: number): AgentEvent => ({
      type: 'message_delta',
      data: { role: 'assistant', path: 'content', op: 'append', text, turnId: 'turn-1', messageId: 'msg-1', deltaSeq },
    });
    expect(filter.apply('run-1', delta('__NEO_TASK_', 1))).toEqual([]);
    expect(filter.apply('run-1', delta('OUTCOME__{"status":"done"}\n周报已生成。', 2))).toEqual([delta('周报已生成。', 2)]);
    const tail = filter.apply('run-1', { type: 'turn_end', data: { turnId: 'turn-1' } });
    expect(tail).toEqual([{ type: 'turn_end', data: { turnId: 'turn-1' } }]);
  });

  it('keeps a held tail and re-sends it without a sequence number so the renderer does not drop it', () => {
    const filter = new BackgroundRunEventFilter();
    const delta = (text: string, deltaSeq: number): AgentEvent => ({
      type: 'message_delta',
      data: { role: 'assistant', path: 'content', op: 'append', text, turnId: 'turn-1', messageId: 'msg-1', deltaSeq },
    });
    expect(filter.apply('run-1', delta('周报在 weekly_', 1))).toEqual([delta('周报在 weekly', 1)]);
    expect(filter.apply('run-1', { type: 'turn_end', data: { turnId: 'turn-1' } })).toEqual([
      { type: 'message_delta', data: { role: 'assistant', path: 'content', op: 'append', text: '_', turnId: 'turn-1', messageId: 'msg-1' } },
      { type: 'turn_end', data: { turnId: 'turn-1' } },
    ]);
  });

  it('random chunking: text without the marker comes out byte for byte, text with it never leaks', () => {
    let seed = 20261203;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const pieces = ['正文', ' ', '\n', '\n\n', '  ', '__', 'NEO', '_TASK_', 'OUTCOME__', DONE, '{"status":"done"}', '```', '```js', '~~~', '`', '~~', 'x_', '_', 'a b', '周报\n'];
    for (let round = 0; round < 600; round++) {
      let text = '';
      const pieceCount = 1 + Math.floor(next() * 12);
      for (let i = 0; i < pieceCount; i++) text += pieces[Math.floor(next() * pieces.length)];
      expect(stripTaskOutcomeMarker(text)).not.toContain(MARKER);
      const chunks: string[] = [];
      for (let at = 0; at < text.length;) {
        const end = Math.min(text.length, at + 1 + Math.floor(next() * 6));
        chunks.push(text.slice(at, end));
        at = end;
      }
      const streamed = stream(chunks);
      expect(streamed).not.toContain(MARKER);
      if (!text.includes(MARKER)) expect(streamed).toBe(text);
    }
  });
});

describe('task outcome marker across SessionManager, TaskManager, stream snapshots and telemetry', () => {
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

  function storedRows(): Array<{ id: string; role: string; content: string; content_parts: string | null; thinking: string | null }> {
    return conn
      .prepare('SELECT id, role, content, content_parts, thinking FROM messages WHERE session_id = ?')
      .all('s1') as Array<{ id: string; role: string; content: string; content_parts: string | null; thinking: string | null }>;
  }

  it('SessionManager.addMessageToSession and updateMessage store a stripped copy and leave the caller object untouched', async () => {
    const callerMessage: Message = {
      id: 'm-add',
      role: 'assistant',
      content: `${MARKER}{"status":"done","reason":"完成"}\n正文内容`,
      contentParts: [{ type: 'text', text: `${MARKER}{"status":"done","reason":"完成"}\n正文内容` }],
      thinking: `先想一下。\n${MARKER}{"status":"done"}\n可以了`,
      isMeta: true,
      timestamp: 100,
    };

    await sessionManager.addMessageToSession('s1', callerMessage);

    // The caller's message keeps the marker: resolveBackgroundRunTerminal still reads it from the orchestrator's copy.
    expect(callerMessage.content).toBe(`${MARKER}{"status":"done","reason":"完成"}\n正文内容`);
    expect(callerMessage.contentParts?.[0]).toEqual({ type: 'text', text: callerMessage.content });
    expect(callerMessage.thinking).toContain(MARKER);

    // The database row and the session cache hold the stripped copy.
    expect(storedRows()).toEqual([
      { id: 'm-add', role: 'assistant', content: '正文内容', content_parts: JSON.stringify([{ type: 'text', text: '正文内容' }]), thinking: '先想一下。\n可以了' },
    ]);
    expect((await sessionManager.getSession('s1'))?.messages).toEqual([expect.objectContaining({ id: 'm-add', content: '正文内容' })]);

    const callerPatch: Partial<Message> = {
      content: `\`\`\`json\n${MARKER}{"status":"failed","reason":"缺文件"}\n\`\`\`\n更新后的说明`,
      reasoning: `核对 ${MARKER}{"status":"failed"}\n原因说明`,
    };
    await sessionManager.updateMessage('m-add', callerPatch);
    expect(callerPatch.content).toContain(MARKER);
    expect(callerPatch.reasoning).toContain(MARKER);

    expect(storedRows()[0]).toMatchObject({ content: '更新后的说明', thinking: '原因说明' });
    expect((await sessionManager.getSession('s1'))?.messages[0]).toMatchObject({ content: '更新后的说明' });

    // Messages that are not the assistant's are stored exactly as given.
    await sessionManager.addMessageToSession('s1', { id: 'm-user', role: 'user', content: `为什么出现了 ${MARKER}？`, timestamp: 101 });
    expect(storedRows().find((row) => row.id === 'm-user')?.content).toBe(`为什么出现了 ${MARKER}？`);
  });

  async function runScriptedBackgroundTask(input: {
    taskId: string;
    deltas: Array<{ path?: 'content' | 'reasoning'; text: string }>;
    finalMessage: Message;
    /** True = the orchestrator persists the message itself (the real flow); false = only TaskManager's event path persists it. */
    persistedByOrchestrator: boolean;
    laterMessageInTurn?: Message;
  }) {
    const forwarded: AgentEvent[] = [];
    const observed: AgentEvent[] = [];
    const terminalEvents: TaskManagerEvent[] = [];
    const addPayloads: unknown[] = [];
    const updatePayloads: unknown[] = [];

    const originalAdd = sessionManager.addMessageToSession.bind(sessionManager);
    const originalUpdate = sessionManager.updateMessage.bind(sessionManager);
    let orchestratorPersisting = false;
    const addSpy = vi.spyOn(sessionManager, 'addMessageToSession').mockImplementation(async (id, message) => {
      if (!orchestratorPersisting) addPayloads.push(message);
      return originalAdd(id, message);
    });
    const updateSpy = vi.spyOn(sessionManager, 'updateMessage').mockImplementation(async (id, updates) => {
      if (!orchestratorPersisting) updatePayloads.push(updates);
      return originalUpdate(id, updates);
    });

    try {
      const manager = new TaskManager({ maxConcurrentTasks: 1 });
      manager.initialize({ configService: {} as never, onAgentEvent: (_sessionId, event) => { forwarded.push(event); } });
      manager.observeAgentEvents((_sessionId, event) => { observed.push(event); });
      manager.on('event', (event: TaskManagerEvent) => {
        if (event.type === 'task_completed' || event.type === 'task_error' || event.type === 'task_cancelled') terminalEvents.push(event);
      });

      runtime.scriptedRuns.push(async ({ sessionId, onEvent, messages }) => {
        const turnId = `turn-${input.taskId}`;
        await onEvent({ type: 'turn_start', data: { turnId } });
        let deltaSeq = 1;
        for (const chunk of input.deltas) {
          await onEvent({
            type: 'message_delta',
            data: {
              role: 'assistant', path: chunk.path ?? 'content', op: 'append', text: chunk.text,
              turnId, messageId: input.finalMessage.id, deltaSeq: deltaSeq++,
            },
          });
        }
        if (input.persistedByOrchestrator) {
          orchestratorPersisting = true;
          await sessionManager.addMessageToSession(sessionId, input.finalMessage);
          orchestratorPersisting = false;
          markPersistedByContextAssembly(input.finalMessage);
        }
        messages.push(...didWork, input.finalMessage);
        await onEvent({ type: 'message', data: input.finalMessage });
        if (input.laterMessageInTurn) {
          messages.push(input.laterMessageInTurn);
          await onEvent({ type: 'message', data: input.laterMessageInTurn });
        }
        await onEvent({ type: 'turn_end', data: { turnId } });
        await onEvent({ type: 'agent_complete', data: null });
      });

      await manager.startBackgroundTask(input.taskId, 's1', '整理周报');
    } finally {
      addSpy.mockRestore();
      updateSpy.mockRestore();
    }

    return { forwarded, observed, terminalEvents, addPayloads, updatePayloads, rows: storedRows() };
  }

  const DONE_REPLY = `${MARKER}{"status":"done","reason":"汇总完成"}\n周报已生成。`;

  it.each([
    {
      case: 'marker on line 1',
      deltas: [{ text: DONE_REPLY }],
      content: DONE_REPLY,
      terminal: { type: 'task_completed', data: { conclusion: '周报已生成。', outcome: { status: 'done', reason: '汇总完成' } } },
    },
    {
      case: 'blank lines and a ``` fence before the marker',
      deltas: [{ text: `\n\n\`\`\`json\n${MARKER}{"status":"done","reason":"汇总完成"}\n\`\`\`\n\n周报已生成。` }],
      content: `\n\n\`\`\`json\n${MARKER}{"status":"done","reason":"汇总完成"}\n\`\`\`\n\n周报已生成。`,
      // The outcome is still read from the first line only, so a fenced marker reports none (unchanged rule).
      terminal: { type: 'task_completed', data: { conclusion: '周报已生成。' } },
    },
    {
      case: 'broken JSON after the marker',
      deltas: [{ text: `${MARKER}{"status":"done", broken\n周报已生成。` }],
      content: `${MARKER}{"status":"done", broken\n周报已生成。`,
      terminal: { type: 'task_completed', data: { conclusion: '周报已生成。' } },
    },
    {
      case: 'marker split across two message_delta chunks',
      deltas: [{ text: '__NEO_TASK_' }, { text: 'OUTCOME__{"status":"done","reason":"汇总完成"}\n周报已生成。' }],
      content: DONE_REPLY,
      terminal: { type: 'task_completed', data: { conclusion: '周报已生成。', outcome: { status: 'done', reason: '汇总完成' } } },
    },
  ])('startBackgroundTask, $case: stored row and every forwarded event are free of the marker', async (tc) => {
    const finalMessage: Message = {
      id: 'msg-final', role: 'assistant', content: tc.content,
      contentParts: [{ type: 'text', text: tc.content }], isMeta: true, timestamp: 200,
    };

    const result = await runScriptedBackgroundTask({
      taskId: 'task-strip', deltas: tc.deltas, finalMessage, persistedByOrchestrator: true,
    });

    expect(result.rows).toEqual([
      { id: 'msg-final', role: 'assistant', content: '周报已生成。', content_parts: JSON.stringify([{ type: 'text', text: '周报已生成。' }]), thinking: null },
    ]);
    expect(result.forwarded.map((event) => event.type)).toEqual(['message_delta', 'message', 'message_snapshot']);
    expect(result.observed.map((event) => event.type)).toEqual([
      'turn_start', 'message_delta', 'message', 'turn_end', 'agent_complete',
    ]);
    const streamed = result.forwarded
      .filter((event): event is Extract<AgentEvent, { type: 'message_delta' }> => event.type === 'message_delta')
      .map((event) => event.data.text)
      .join('');
    expect(streamed).toBe('周报已生成。');
    expect(JSON.stringify(result.forwarded)).not.toContain(MARKER);
    expect(JSON.stringify(result.observed)).not.toContain(MARKER);
    // The message the orchestrator keeps in memory is what the outcome was read from.
    expect(finalMessage.content).toContain(MARKER);
    expect(result.terminalEvents).toEqual([expect.objectContaining({ ...tc.terminal, data: expect.objectContaining(tc.terminal.data) })]);
  });

  it('startBackgroundTask still reports outcome.status partial and failed from the marker while the stored row is clean', async () => {
    const rowsByKey = new Map<string, { status: string; row: string }>();
    for (const status of ['partial', 'failed'] as const) {
      const content = `${MARKER}{"status":"${status}","reason":"文件缺失"}\n未找到目标笔记。`;
      const finalMessage: Message = {
        id: `msg-${status}`, role: 'assistant', content,
        contentParts: [{ type: 'text', text: content }], isMeta: true, timestamp: 300,
      };
      const result = await runScriptedBackgroundTask({
        taskId: `task-${status}`,
        deltas: [{ text: '__NEO_TASK_' }, { text: `OUTCOME__{"status":"${status}","reason":"文件缺失"}\n未找到目标笔记。` }],
        finalMessage,
        persistedByOrchestrator: true,
      });

      expect(result.terminalEvents).toEqual([
        expect.objectContaining({ type: 'task_error', data: expect.objectContaining({ outcome: { status, reason: '文件缺失' } }) }),
      ]);
      const row = result.rows.find((candidate) => candidate.id === `msg-${status}`);
      if (!row) throw new Error(`stored row for msg-${status} missing`);
      expect(row.content).toBe('未找到目标笔记。');
      expect(JSON.stringify(result.forwarded)).not.toContain(MARKER);
      rowsByKey.set(status, { status, row: row.content });
    }
    expect([...rowsByKey.values()]).toEqual([
      { status: 'partial', row: '未找到目标笔记。' },
      { status: 'failed', row: '未找到目标笔记。' },
    ]);
  });

  it('regression gate: no addMessageToSession / updateMessage payload or forwarded event ever carries the marker', async () => {
    const firstMessage: Message = {
      id: 'msg-gate-1',
      role: 'assistant',
      content: `${MARKER}{"status":"done","reason":"完成"}\n初稿`,
      contentParts: [{ type: 'text', text: `${MARKER}{"status":"done","reason":"完成"}\n初稿` }],
      thinking: `第一行必须是 ${MARKER}{"status":"done"}\n开始整理`,
      isMeta: true,
      timestamp: 400,
    };
    const laterMessage: Message = {
      id: 'msg-gate-2',
      role: 'assistant',
      content: `\`\`\`json\n${MARKER}{"status":"done","reason":"完成"}\n\`\`\`\n终稿`,
      reasoning: `记住 ${MARKER}{"status":"done"}\n已校对`,
      isMeta: true,
      timestamp: 401,
    };

    const result = await runScriptedBackgroundTask({
      taskId: 'task-gate',
      deltas: [
        { path: 'reasoning', text: '第一行必须是 __NEO_TASK_' },
        { path: 'reasoning', text: 'OUTCOME__{"status":"done"}\n开始整理' },
        { path: 'content', text: '```json\n__NEO_TASK_' },
        { path: 'content', text: 'OUTCOME__{"status":"done","reason":"完成"}\n```\n终稿' },
      ],
      finalMessage: firstMessage,
      persistedByOrchestrator: false,
      laterMessageInTurn: laterMessage,
    });

    expect(result.addPayloads.length).toBeGreaterThan(0);
    expect(result.updatePayloads.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.addPayloads)).not.toContain(MARKER);
    expect(JSON.stringify(result.updatePayloads)).not.toContain(MARKER);
    expect(JSON.stringify(result.forwarded)).not.toContain(MARKER);
    expect(JSON.stringify(result.observed)).not.toContain(MARKER);
    expect(JSON.stringify(result.rows)).not.toContain(MARKER);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ id: 'msg-gate-1', content: '终稿', thinking: '已校对' });
  });

  it('stream snapshots written for the parent session carry no marker, full or half-received', () => {
    const identity = { sessionId: 's1', runId: 'session-work-1', turnId: 'turn-1', workingDir: workspaceDir };
    const snapshot = (content: string, reasoning: string, isFinal: boolean) => ({
      content, reasoning, toolCalls: [], estimatedTokens: 0, timestamp: Date.now(), isFinal,
    });

    saveStreamSnapshot(snapshot('```json\n__NEO_TASK_', `格式：${MARKER}{"status":"done"}\n正在看笔记`, false), identity);
    expect(loadStreamSnapshot({ sessionId: 's1', workingDir: workspaceDir })).toMatchObject({
      content: '', reasoning: '正在看笔记',
    });

    saveStreamSnapshot(snapshot(`\n\n${DONE_REPLY}`, `第一行 ${MARKER}{"status":"done"}\n可以收尾`, false), identity);
    expect(loadStreamSnapshot({ sessionId: 's1', workingDir: workspaceDir })).toMatchObject({
      content: '周报已生成。', reasoning: '可以收尾',
    });

    saveStreamSnapshot(snapshot(DONE_REPLY, `第一行 ${MARKER}{"status":"done"}\n可以收尾`, true), identity);
    expect(fs.readFileSync(getStreamSnapshotPath(identity), 'utf8')).not.toContain(MARKER);
  });

  it('telemetry model calls keep neither a marker line in the completion nor in the prompt summary', () => {
    const call = {
      id: 'mc-1', timestamp: 1, provider: 'zhipu', model: 'glm-5', inputTokens: 1, outputTokens: 1, latencyMs: 1,
      responseType: 'text', toolCallCount: 0, truncated: false,
      prompt: `[user] 把三份笔记汇总成周报\n---\n[assistant] ${DONE_REPLY}`,
      completion: `\n\n${DONE_REPLY}`,
    } satisfies TelemetryModelCall;
    expect(redactTelemetryModelCall(call)).toMatchObject({
      prompt: '[user] 把三份笔记汇总成周报\n---\n周报已生成。',
      completion: '周报已生成。',
    });
  });

  it('telemetry turns shown by the session replay store neither a marker line in the response nor in the thinking text', () => {
    const sqlite = new Database(':memory:');
    applyTestTelemetrySchema(sqlite);
    const storage = new TelemetryStorage(sqlite);
    const base: TelemetryTurn = {
      id: 'turn-1', sessionId: 's-tele', turnNumber: 1, startTime: 1, endTime: 2, durationMs: 1,
      userPrompt: '把三份笔记汇总成周报', userPromptTokens: 1, hasAttachments: false, attachmentCount: 0,
      agentMode: 'normal', effortLevel: 'high', modelCalls: [], toolCalls: [], assistantResponse: '', assistantResponseTokens: 1,
      totalInputTokens: 1, totalOutputTokens: 1, events: [],
      intent: { primary: 'code_generation', confidence: 0.9, method: 'rule', keywords: [] },
      outcome: {
        status: 'success', confidence: 0.9, method: 'rule',
        signals: { toolSuccessRate: 1, toolCallCount: 0, retryCount: 0, errorCount: 0, errorRecovered: 0, compactionTriggered: false, circuitBreakerTripped: false, nudgesInjected: 0 },
      },
      compactionOccurred: false, iterationCount: 1, turnType: 'iteration',
    };
    try {
      storage.insertTurn({ ...base, assistantResponse: `\n\n${DONE_REPLY}`, thinkingContent: `想了想\n${MARKER}{"status":"done"}\n可以收尾` });
      storage.insertTurn({ ...base, id: 'turn-2', turnNumber: 2, assistantResponse: '没带标记的回复', thinkingContent: '没带标记的思考' });
      expect(storage.getTurnsBySession('s-tele').map((turn) => [turn.assistantResponse, turn.thinkingContent])).toEqual([
        ['周报已生成。', '想了想\n可以收尾'],
        ['没带标记的回复', '没带标记的思考'],
      ]);
    } finally {
      sqlite.close();
    }
  });

  it('TaskManager emits flushed delta, single final snapshot, turn_end, and agent_complete synchronously in order', async () => {
    const observedTypes: string[] = [];
    const forwardedTypes: string[] = [];
    const manager = new TaskManager({ maxConcurrentTasks: 1 });
    manager.initialize({ configService: {} as never, onAgentEvent: (_sessionId, event) => { forwardedTypes.push(event.type); } });
    manager.observeAgentEvents((_sessionId, event) => { observedTypes.push(event.type); });

    runtime.scriptedRuns.push(async ({ onEvent }) => {
      const turnId = 'turn-sync-order';
      await onEvent({ type: 'turn_start', data: { turnId } });
      await onEvent({
        type: 'message_delta',
        data: { role: 'assistant', path: 'content', op: 'append', text: '周报在 weekly_', turnId, messageId: 'm-sync', deltaSeq: 1 },
      });
      // Fire turn_end and agent_complete back to back without awaiting between them, matching synchronous emitter callers.
      const p1 = onEvent({ type: 'turn_end', data: { turnId } });
      const p2 = onEvent({ type: 'agent_complete', data: null });
      await Promise.all([p1, p2]);
    });

    await manager.startBackgroundTask('task-sync-order', 's1', '同步发射顺序');

    expect(observedTypes).toEqual(['turn_start', 'message_delta', 'message_delta', 'turn_end', 'agent_complete']);
    expect(forwardedTypes.filter((t) => t === 'message_snapshot')).toHaveLength(1);
    expect(forwardedTypes).toEqual(['message_delta', 'message_delta', 'message_snapshot']);
  });

  it('preserves the parsed outcome in metadata while stripping the visible marker', () => {
    const stored: Partial<Message> = withoutTaskOutcomeMarker({
      role: 'assistant',
      content: `__NEO_TASK_OUTCOME__{"status":"failed","reason":"没有写完"}
这次没有写完。`,
    });

    expect(stored.content).toBe('这次没有写完。');
    expect(stored.metadata?.taskOutcome).toEqual({ status: 'failed', reason: '没有写完' });
  });
});
