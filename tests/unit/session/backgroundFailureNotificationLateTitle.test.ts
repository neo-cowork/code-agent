import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BaseOpenAIProvider } from '../../../src/host/model/providers/baseOpenAIProvider';
import { electronFetch } from '../../../src/host/model/providers/shared';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { SessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getBackgroundTaskManager, resetBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { waitForPendingSessionTitle } from '../../../src/host/session/pendingSessionTitle';
import { withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { settleBackgroundRunOnRejection } from '../../../src/host/task/backgroundTaskTerminal';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { ModelConfig } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

vi.hoisted(() => {
  delete process.env.CODE_AGENT_CLI_MODE;
  process.env.CODE_AGENT_WEB_MODE = '1';
});

const state = vi.hoisted(() => ({
  language: 'en' as 'en' | 'zh',
  database: null as DatabaseService | null,
  sessions: null as SessionManager | null,
  quickTask: vi.fn<(prompt: string) => Promise<{ success: boolean; content: string }>>(),
  broadcast: vi.fn<(channel: string, payload: unknown) => void>(),
  log: vi.fn<(level: string, source: string, message: unknown, fields: unknown) => void>(),
}));

vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/services/core/databaseService')>(),
  getDatabase: () => {
    if (!state.database) throw new Error('Fixture database is not initialized');
    return state.database;
  },
}));
vi.mock('../../../src/host/services', async () => ({
  getSessionManager: () => state.sessions,
  notificationService: (await import('../../../src/host/services/infra/notificationService')).notificationService,
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: state.language } }) }),
}));
vi.mock('../../../src/host/services/infra/sessionTitleCloudPush', () => ({
  pushSessionTitleToCloud: vi.fn(),
}));
vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));
vi.mock('../../../src/host/services/infra/supabaseService', () => ({
  isSupabaseInitialized: () => false,
  getSupabase: () => null,
}));
vi.mock('../../../src/host/model/quickModel', () => ({
  isQuickModelAvailable: () => true,
  quickTask: state.quickTask,
}));
vi.mock('../../../src/host/model/providers/shared', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/model/providers/shared')>(),
  electronFetch: vi.fn(),
}));
vi.mock('../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({ recordSuccess: vi.fn(), recordFailure: vi.fn() }),
}));
vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  Notification: { isSupported: () => true },
  broadcastToRenderer: state.broadcast,
  getUserDataPath: () => {
    if (!dataDir) throw new Error('Fixture data directory is not initialized');
    return dataDir;
  },
}));
vi.mock('../../../src/host/platform/windowBridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform/windowBridge')>(),
  hasInteractiveUi: () => true,
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const createLogger = (source: string) => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: (message: unknown, fields: unknown) => state.log('info', source, message, fields),
    warn: (message: unknown, fields: unknown) => state.log('warn', source, message, fields),
  });
  return { createLogger, logger: createLogger('host') };
});

class FixtureProvider extends BaseOpenAIProvider {
  readonly name = 'FixtureOpenAI';

  protected getBaseUrl(): string {
    return 'https://model.example.test/v1';
  }

  protected getApiKey(): string {
    return 'fixture-key';
  }
}

const PROMPT = 'Go through the payment terms and the breach-of-contract clauses in this contract one by one, and write up suggested revisions.';
const HANDOFF_MS = 4_000;
const TITLE_DELAY_AFTER_FAILURE_MS = 10_000;
const MAX_DISPATCH_DELAY_MS = 20_000;

let dataDir: string | undefined;

afterEach(() => {
  resetBackgroundTaskManager();
  notificationService.clearRecentNotifications();
  state.database?.close();
  state.database = null;
  state.sessions = null;
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each([
  { language: 'en', placeholder: 'New conversation', title: 'Contract payment and breach clause revisions', prefix: 'Task failed' },
  { language: 'zh', placeholder: '新对话', title: '合同付款与违约责任修改建议', prefix: '任务失败' },
] as const)('$language dispatches one failure with the finalized SQLite title', async ({ language, placeholder, title, prefix }) => {
  state.language = language;
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '');
  dataDir = mkdtempSync(join(tmpdir(), 'background-failure-title-'));
  const database = new DatabaseService(dataDir);
  state.database = database;
  await database.initialize();

  const contractPath = join(dataDir, 'contract.txt');
  writeFileSync(contractPath, 'Payment: 50% at signing and 50% on delivery.\nBreach: 10% of the contract price.\n');

  vi.useFakeTimers();
  vi.setSystemTime(0);
  const sessions = new SessionManager();
  state.sessions = sessions;
  const config: ModelConfig = { provider: 'openai', model: 'gpt-4o', maxTokens: 1000 };
  const session = await sessions.createSession({ title: placeholder, modelConfig: config });
  const { id: sessionId } = session;
  const runId = `${sessionId}-first-run`;
  const background = getBackgroundTaskManager();
  const panelRow = () => background.getAllTasks().find((row) => row.sessionId === sessionId);
  const sql = 'SELECT id, title FROM sessions WHERE id = ?';
  const sqliteHandle = database.getDb();
  if (!sqliteHandle) throw new Error('Fixture SQLite handle is unavailable');
  const statement = sqliteHandle.prepare(sql);
  const readTitleRow = () => statement.get(sessionId);

  const dispatches: Array<{ atMs: number; channel: string; payload: unknown; sqlite: unknown }> = [];
  state.broadcast.mockImplementation((channel, payload) => {
    if (channel !== IPC_CHANNELS.NOTIFICATION_SHOW) return;
    const dispatch = { atMs: Date.now(), channel, payload, sqlite: readTitleRow() };
    dispatches.push(dispatch);
    console.info(JSON.stringify({ event: 'dispatch', ...dispatch }));
  });
  state.log.mockImplementation((level, source, message, fields) => {
    if (message === 'Background task failed' || message === 'Waited for pending session title before notification') {
      console.info(JSON.stringify({ atMs: Date.now(), level, source, message, fields }));
    }
  });

  const titleReply = Promise.withResolvers<{ success: boolean; content: string }>();
  const titleRequested = Promise.withResolvers<string>();
  state.quickTask.mockImplementation((prompt) => {
    titleRequested.resolve(prompt);
    return titleReply.promise;
  });

  const firstRequest = Promise.withResolvers<void>();
  const release401 = Promise.withResolvers<void>();
  const responses: Array<{ atMs: number; status: number; background: boolean }> = [];
  vi.mocked(electronFetch).mockImplementation(async () => {
    firstRequest.resolve();
    await release401.promise;
    const response = new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 });
    const result = { atMs: Date.now(), status: response.status, background: background.isInBackground(sessionId) };
    responses.push(result);
    console.info(JSON.stringify({ event: 'conversation HTTP response', sessionId, runId, request: responses.length, ...result }));
    return {
      ok: response.ok,
      status: response.status,
      text: () => response.text(),
      json: () => response.json(),
    };
  });

  await sessions.addMessageToSession(sessionId, { id: `${sessionId}-user`, role: 'user', content: PROMPT, timestamp: Date.now() });
  const run = withBackgroundPrimaryRun(sessionId, runId, async () => {
    try {
      await new FixtureProvider().inference(
        [{ role: 'user', content: `${PROMPT}\n\ncontract.txt\n${readFileSync(contractPath, 'utf8')}` }],
        [], config, undefined, undefined,
        { forceNonStreaming: true, disableProviderTransientRetry: true },
      );
    } catch (error) {
      expect(error).toMatchObject({ status: 401 });
      await settleBackgroundRunOnRejection(sessionId, String(error), runId);
    }
  });

  try {
    const [titlePrompt] = await Promise.all([titleRequested.promise, firstRequest.promise]);
    expect(titlePrompt).toContain(PROMPT);
    await vi.advanceTimersByTimeAsync(HANDOFF_MS);
    expect(await background.moveToBackground(sessionId)).toBe(true);
    expect(panelRow()).toMatchObject({ status: 'running', backgroundedAt: HANDOFF_MS });
    expect(responses).toEqual([]);
    expect(readTitleRow()).toEqual({ id: sessionId, title: placeholder });

    release401.resolve();
    await run;
    const failedAt = Date.now();
    expect(responses).toEqual([{ atMs: failedAt, status: 401, background: true }]);
    expect(electronFetch).toHaveBeenCalledTimes(1);
    const failedPanel = panelRow();
    console.info(JSON.stringify({ event: 'panel immediately after settlement', atMs: failedAt, row: failedPanel }));
    expect(failedPanel).toMatchObject({ status: 'failed' });
    expect(dispatches, 'notification dispatched while the title was still pending').toEqual([]);
    expect(state.log).toHaveBeenCalledWith('warn', 'BackgroundTaskManager', 'Background task failed',
      expect.objectContaining({ sessionId, error: expect.stringContaining('401') }));

    await vi.advanceTimersByTimeAsync(TITLE_DELAY_AFTER_FAILURE_MS - 1);
    const beforeTitle = readTitleRow();
    console.info(JSON.stringify({ event: 'before title reply', atMs: Date.now(), sqlite: beforeTitle, dispatchCount: dispatches.length }));
    expect(beforeTitle).toEqual({ id: sessionId, title: placeholder });
    expect(dispatches).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    titleReply.resolve({ success: true, content: title });
    await waitForPendingSessionTitle(sessionId, MAX_DISPATCH_DELAY_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatches).toEqual([{
      atMs: failedAt + TITLE_DELAY_AFTER_FAILURE_MS,
      channel: IPC_CHANNELS.NOTIFICATION_SHOW,
      payload: expect.objectContaining({ sessionId, title: `${prefix} - ${title}`, failure: true }),
      sqlite: { id: sessionId, title },
    }]);
    expect(dispatches[0].atMs - failedAt).toBeLessThanOrEqual(MAX_DISPATCH_DELAY_MS);
    expect(state.log).toHaveBeenCalledWith('info', 'BackgroundTaskManager', 'Waited for pending session title before notification',
      { sessionId, waitedMs: TITLE_DELAY_AFTER_FAILURE_MS });

    const sidebar = sessions.getSessionTitle(sessionId);
    const panel = panelRow();
    const sqlite = readTitleRow();
    console.info(JSON.stringify({ event: 'final title reads', sessionId, sidebar, panel, sql, bindings: [sessionId], sqlite }));
    expect(sidebar).toBe(title);
    expect(panel).toMatchObject({ sessionId, status: 'failed', title });
    expect(sqlite).toEqual({ id: sessionId, title });
    await vi.advanceTimersByTimeAsync(MAX_DISPATCH_DELAY_MS - TITLE_DELAY_AFTER_FAILURE_MS);
    expect(dispatches).toHaveLength(1);
  } finally {
    release401.resolve();
    titleReply.resolve({ success: false, content: '' });
    await run;
    await waitForPendingSessionTitle(sessionId, MAX_DISPATCH_DELAY_MS);
  }
}, 15_000);
