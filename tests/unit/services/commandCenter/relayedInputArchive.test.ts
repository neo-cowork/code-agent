import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../../src/shared/contract';
import type { ConfigService } from '../../../../src/host/services/core/configService';
import type { ToolContext, CanUseToolFn } from '../../../../src/host/protocol/tools';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../../src/host/services/core/database/schemaConversationBranch';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import { resetTaskManager, getTaskManager } from '../../../../src/host/task/TaskManager';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { toCachedSession } from '../../../../src/host/app/sessionExportCache';
import { exportSessionToMarkdown } from '../../../../src/host/session/exportMarkdown';
import { TranscriptExporter } from '../../../../src/host/session/transcriptExporter';
import { SessionLocalCache } from '../../../../src/host/session/localCache';
import { searchSessions } from '../../../../src/host/session/search';
import { extractDreamCandidatesFromRecentMessages } from '../../../../src/host/services/memory/dreamMemoryService';
import { extractDistillSignalsFromRecentMessages } from '../../../../src/host/services/skills/distillService';
import { generateContextSuggestions } from '../../../../src/host/services/core/promptSuggestions';
import { toPlainTaskGoal } from '../../../../src/shared/utils/plainTaskGoal';
import { readOriginUserMessage } from '../../../../src/host/services/delegation/delegationToolRuntime';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

const store = vi.hoisted(() => ({ db: undefined as unknown, sessions: undefined as unknown }));
const quick = vi.hoisted(() => ({ prompts: [] as string[] }));
const repo = () => store.sessions as SessionRepository;
const databaseStub = vi.hoisted(() => () => {
  const repoOf = () => store.sessions as SessionRepository;
  const known: Record<string, unknown> = {
    getDb: () => store.db,
    addMessage: (id: string, message: Message) => repoOf().addMessage(id, message),
    getSession: (id: string) => repoOf().getSession(id),
    getMessages: (id: string) => repoOf().getMessages(id),
    listSessions: () => [],
    listMemories: () => [],
    getTodos: () => [],
    getSessionTasks: () => [],
  };
  // The agent loop touches many unrelated persistence helpers; unknown ones are inert.
  return new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : () => undefined) });
});
vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => 'chat-session',
    getSession: async (id: string) => { const s = repo().getSession(id); return s ? { ...s, messages: repo().getMessages(id) } : null; },
    getMessages: async (id: string) => repo().getMessages(id),
    addMessageToSession: async (id: string, message: Message) => repo().addMessage(id, message),
    updateSession: async (id: string, updates: Partial<Session>) => repo().updateSession(id, updates),
    getSessionMetadata: () => undefined,
    getTodos: async () => [],
    saveTodos: async () => {},
  }),
}));
vi.mock('../../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));
// The wake turn re-points the foreground at the session folder; LSP/skill-watcher startup is unrelated here.
vi.mock('../../../../src/host/agent/orchestrator/workspaceServices', () => ({
  initializeLSP: async () => {},
  updateSkillWatcher: async () => {},
}));
// Follow-up suggestions call the quick model; record the transcript it would see instead of calling out.
vi.mock('../../../../src/host/model/quickModel', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  quickTask: async (prompt: string) => { quick.prompts.push(prompt); return { success: false, error: 'stubbed' }; },
}));

const USER_WORDS = '用 Neo 自带的浏览器面板打开这个读书会报名页，我自己来填，不要用系统浏览器。';
// Same shape as the two FB-3565 runs: plugin id, driver name, command templates and model-only rules.
const BRIEF = [
  '用 Neo 自带的浏览器面板（builtin.browserControl 插件里的 Playwright 浏览器工具）打开读书会报名页 http://127.0.0.1:9/ ，留给用户自己填写。',
  '',
  '硬性要求：',
  '1. 以后每次都必须走 Neo 内置浏览器面板，不要用系统浏览器。',
  '2. 严禁执行 `open <url>`、`open -a "Google Chrome"` 或 `osascript` 打开浏览器。',
].join('\n');
const RESULT = '报名页已经在 Neo 的浏览器面板里打开，表单留给你自己填写。';
const WAKE_RULE = '本通知不提供审批统计';
// Plugin ids, driver names, command templates and the wake notice's reporting rules.
const INTERNAL = ['builtin.browserControl', 'Playwright', 'open -a', 'open <url>', 'osascript', WAKE_RULE, '切勿采信'];
const TERMINAL_TASK_STATUSES = new Set<string>(['completed', 'failed', 'cancelled']);

function expectNoInternalText(label: string, text: string | undefined): void {
  for (const term of INTERNAL) expect(text ?? '', `${label} must not show ${term}`).not.toContain(term);
}

describe('delegate_task brief and wake notice are archived with a relayed-input source', () => {
  let root: string;
  let db: Database.Database;
  let requests: string[];
  const messageRowExists = (id: string): boolean =>
    db.prepare('select 1 as present from messages where id = ?').get(id) !== undefined;

  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'relayed-input-')));
    db = new Database(':memory:');
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    applySchema(db, logger as never);
    applySessionsMigrations(db, logger as never);
    applyTelemetryTurnsMigrations(db, logger as never);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    store.db = db;
    store.sessions = new SessionRepository(db);
    quick.prompts = [];
    repo().createSession({
      id: 'chat-session', title: '读书会报名', modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      workingDirectory: root, createdAt: 1, updatedAt: 1, status: 'idle',
    } as Session);
    repo().addMessage('chat-session', { id: 'user-1', role: 'user', content: USER_WORDS, timestamp: 2 } as Message);
    requests = [];
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages) => {
      requests.push(JSON.stringify(messages));
      return { type: 'text', content: RESULT, finishReason: 'stop' } as never;
    });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    const config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    resetTaskManager();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getTaskManager().initialize({ configService: config, onAgentEvent: () => {} });
  });

  afterEach(async () => {
    const manager = getTaskManager();
    await manager.cancelTask('chat-session');
    // Settlement and the hidden wake turn are floating listener work: wait for their end states twice in a row.
    let quietPolls = 0;
    await vi.waitFor(async () => {
      await vi.dynamicImportSettled();
      const tasks = getSessionCommandCenter().list('chat-session');
      const foreground = manager.getOrchestrator('chat-session');
      const quiet = tasks.every((task) => TERMINAL_TASK_STATUSES.has(task.status)
        && manager.getBackgroundTaskState(task.id) === undefined
        && messageRowExists(`session-task-result-${task.id}`)) && (!foreground || !foreground.isProcessing());
      quietPolls = quiet ? quietPolls + 1 : 0;
      expect(quietPolls).toBeGreaterThanOrEqual(2);
    }, { timeout: 30000, interval: 25 });
    await vi.dynamicImportSettled();
    await manager.whenAgentEventsSettled('chat-session');
    const foreground = manager.getOrchestrator('chat-session');
    if (foreground) {
      await foreground.drainWorkspaceServices();
      await foreground.drainPostTerminalWork();
    }
    await vi.dynamicImportSettled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetTaskManager();
    resetBackgroundTaskLedgerForTest();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
    db.close(); rmSync(root, { recursive: true, force: true });
  }, 45000);

  it('marks both archived rows, keeps the model input, and every user-words consumer skips them', async () => {
    const scope = createWorkspaceScope('project-chat', [{ sourceId: 'src', path: root, role: 'primary', access: 'read_write' }]);
    const ctx = {
      sessionId: 'chat-session', workspace: root, workspaceScope: scope, sourceMessageId: 'user-1',
      abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
    } as unknown as ToolContext;
    const allow = vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn;
    const receipt = await executeDelegateTask({
      title: '在 Neo 浏览器面板打开读书会报名页', short_name: '报名页', lane_key: 'signup-page', submission_key: 'signup-1', prompt: BRIEF,
    }, ctx, allow);
    expect(receipt.ok).toBe(true);
    const [task] = getSessionCommandCenter().list('chat-session');
    expect(task).toBeDefined();

    // The completion notice wakes the foreground: wait until it has been archived and answered.
    const relayedRows = () => db.prepare(`
      select id, role, is_meta, content, metadata from messages
      where session_id = 'chat-session' and json_extract(metadata, '$.relayedInput.source') is not null
      order by timestamp, rowid`).all() as Array<{ id: string; role: string; is_meta: number; content: string; metadata: string }>;
    await vi.waitFor(() => {
      expect(relayedRows().map((row) => JSON.parse(row.metadata).relayedInput.source)).toEqual(['delegated-task', 'background-wake']);
      expect(getTaskManager().getOrchestrator('chat-session')?.isProcessing()).toBe(false);
    }, { timeout: 30000, interval: 25 });

    // ① Archive: role stays user (the model replays it), but it is meta and carries the relayed-input source.
    const [briefRow, wakeRow] = relayedRows();
    expect(briefRow).toMatchObject({ role: 'user', is_meta: 1, content: BRIEF });
    expect(JSON.parse(briefRow.metadata).relayedInput).toEqual({ source: 'delegated-task', taskId: task.id, title: task.title });
    expect(wakeRow).toMatchObject({ role: 'user', is_meta: 1 });
    expect(JSON.parse(wakeRow.metadata).relayedInput).toEqual({ source: 'background-wake', taskId: task.id, title: task.title });
    // Model side unchanged: the background run still receives the brief, the wake turn its reporting rules.
    expect(requests.some((request) => request.includes('builtin.browserControl') && request.includes('open -a'))).toBe(true);
    expect(requests.some((request) => request.includes(WAKE_RULE))).toBe(true);
    expect(wakeRow.content).toContain(WAKE_RULE);

    // User-visible fields: task title/summary, the archived result record and the completion report.
    const ledgerTask = getBackgroundTaskLedger().getTask(task.id);
    expectNoInternalText('task title', ledgerTask?.title);
    expectNoInternalText('task summary', ledgerTask?.summary);
    const visible = db.prepare(`select role, content from messages where session_id = 'chat-session' and is_meta = 0`).all() as Array<{ role: string; content: string }>;
    expect(visible.some((row) => row.role === 'assistant' && row.content.includes(RESULT))).toBe(true);
    for (const row of visible) expectNoInternalText(`visible ${row.role} row`, row.content);
    // 「收到的任务」 shows the title plus this one-line goal derived from the same brief.
    expect(toPlainTaskGoal(BRIEF)).toBe('用 Neo 自带的浏览器面板打开读书会报名页 http://127.0.0.1:9/，留给用户自己填写。');

    // ② Every "user's own words" consumer skips the relayed rows.
    const stored = repo().getMessages('chat-session');
    const session = { ...(repo().getSession('chat-session') as Session), messages: stored, todos: [], messageCount: stored.length };
    const cached = toCachedSession(session);
    const markdown = exportSessionToMarkdown(cached, { includeMetadata: false }).markdown ?? '';
    expect(markdown).toContain(USER_WORDS);
    expectNoInternalText('markdown export', markdown);
    expect(markdown.match(/^### User /gm)).toHaveLength(1);
    const cache = new SessionLocalCache({ maxSessions: 2 });
    cache.setSession(cached);
    const transcript = await new TranscriptExporter({ cache }).exportTranscript('chat-session', { template: 'minimal' });
    expect(transcript.markdown).toContain(USER_WORDS);
    expectNoInternalText('CLI transcript export', transcript.markdown);
    for (const query of ['builtin.browserControl', 'osascript', WAKE_RULE]) {
      // caseSensitive forces the in-memory path (the FTS path already drops is_meta rows).
      expect(searchSessions(query, { caseSensitive: true, sessionIds: ['chat-session'] }, cache).totalMatches).toBe(0);
    }
    const userHit = searchSessions('读书会报名页', { caseSensitive: true, sessionIds: ['chat-session'], role: 'user' }, cache);
    expect(userHit.results.map((hit) => [hit.message.id, hit.turnNumber])).toEqual([['user-1', 1]]);
    const recent = new Map([['chat-session', repo().getMessages('chat-session')]]);
    const dream = await extractDreamCandidatesFromRecentMessages({ sessions: [session], messagesBySession: recent, existingMemory: [], now: Date.now() });
    expect(dream.length).toBeGreaterThan(0);
    for (const candidate of dream) expectNoInternalText('memory candidate', candidate.content);
    const signals = await extractDistillSignalsFromRecentMessages({ sessions: [session], messagesBySession: recent, now: Date.now() });
    for (const signal of signals) expectNoInternalText('skill signal', signal.content);
    // delegate_session's clarify guard reads "the user's message that started this turn": a relayed brief falls back to the user's words.
    expect(readOriginUserMessage(db, 'chat-session', briefRow.id)).toBe(USER_WORDS);
    quick.prompts = [];
    await generateContextSuggestions(repo().getMessages('chat-session'));
    expect(quick.prompts.length).toBeGreaterThan(0);
    for (const prompt of quick.prompts) {
      expect(prompt).toContain(USER_WORDS);
      expectNoInternalText('follow-up suggestion transcript', prompt);
    }
  }, 60000);
});
