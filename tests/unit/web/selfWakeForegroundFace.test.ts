import express from 'express';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session } from '../../../src/shared/contract';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import { inMemorySessionsProjection, sessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { isSessionCommandCenterTurn } from '../../../src/shared/constants/sessionCommandCenter';

// N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS ④：桌面（withSessionCommandCenterBrain）与
// web 主链（POST /api/run 装进 AgentLoop config 的白名单）对同一句普通聊天给出同一份名单，
// 都带三个自唤醒工具；是否套用只由 isSessionCommandCenterTurn 决定（/goal、斜杠轮不套）。

const SELF_WAKE_TOOLS = ['sleep_until', 'wake_on', 'wake_on_event'] as const;

const mocks = vi.hoisted(() => ({
  configs: [] as Array<Record<string, unknown>>,
  db: {
    getDb: vi.fn(() => ({})), getSession: vi.fn(), getMessages: vi.fn(() => []),
    getRecentMessages: vi.fn(() => []), getTodos: vi.fn(() => []),
    listRecordedWorkingDirectories: vi.fn(() => []), getSessionForkLineage: vi.fn(() => null),
    addMessage: vi.fn(), updateMessage: vi.fn(), updateSession: vi.fn(), createSessionWithId: vi.fn(),
  },
}));
vi.mock('../../../src/host/services/infra/logger', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/services/infra/logger')>(),
  createLogger: () => ({
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), setLevel: vi.fn(), dispose: vi.fn(),
  }),
}));
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask: vi.fn(), isQuickModelAvailable: () => false }));
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => ({ getConfig: () => ({
    modelConfig: { provider: 'xiaomi', model: 'test-model', apiKey: 'mock-key' }, systemPrompt: '',
  }) })),
}));
vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: (config: Record<string, unknown>) => {
    mocks.configs.push(config);
    return { run: vi.fn(async () => undefined), cancel: vi.fn(), steer: vi.fn() };
  },
  createRunToolExecutor: () => ({ execute: vi.fn() }), getToolExecutor: () => undefined,
}));
vi.mock('../../../src/host/services/core/configService', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/services/core/configService')>(),
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(), isDevModeAutoApproveEnabled: () => false,
    getSettings: () => ({ ui: { language: 'zh' }, models: { providers: {} },
      permissions: { autoApprove: { read: true, write: false, execute: false, network: false } } }),
  }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => mocks.db }));
vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({ getWorkspaceScope: () => undefined }),
}));
vi.mock('../../../src/host/telemetry', () => ({ getTelemetryCollector: () => ({ endSession: vi.fn() }) }));

let server: Server | undefined;
let baseUrl = '';
let home = '';
let session: Session;
let messages: Message[];
const registry = new RunRegistry();

async function startApi() {
  const sm = {
    getSession: async () => ({ ...session, messages }),
    getMessages: vi.fn(async () => messages),
    updateSession: vi.fn(async (_id: string, updates: Partial<Session>) => { Object.assign(session, updates); }),
    addMessageToSession: async (_id: string, message: Message) => { messages.push(message); },
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createAgentRouter({
    runRegistry: registry, pendingLocalToolCalls: new Map(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    tryGetSessionManager: async () => sm, tryGetCLISessionManager: async () => sm,
    getSupabaseForSession: async () => null,
    getDurableRunRollout: () => ({ policy: resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'legacy' }), ready: true }),
  }));
  server = await new Promise<Server>(resolve => { const next = app.listen(0, '127.0.0.1', () => resolve(next)); });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

/** 走真 web 主链发一轮，返回装进 AgentLoop 的 config。 */
async function webRunConfig(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/run`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: session.id, ...body }),
  });
  const stream = await response.text();
  expect(response.status, stream).toBe(200);
  expect(mocks.configs).toHaveLength(1);
  return mocks.configs[0]!;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.configs.length = 0;
  home = await mkdtemp(path.join(tmpdir(), 'self-wake-face-'));
  vi.stubEnv('CODE_AGENT_HOME', home);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, '.code-agent'));
  setDbAvailable(true);
  messages = [];
  session = { id: 'self-wake-face-session', title: 'New Session', createdAt: 1, updatedAt: 1 } as Session;
  mocks.db.getSession.mockImplementation(() => session);
  await startApi();
});
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server!.close(err => err ? reject(err) : resolve()));
  server = undefined;
  registry.clear();
  inMemorySessionsProjection.clear();
  sessionMessagesProjection.clear();
  setDbAvailable(false);
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe('POST /api/run 普通聊天轮与桌面装配同一份前台名单（含自唤醒）', () => {
  it.each([
    '我要出门开会了，明天早上9点叫我，继续把这份周销售汇总做完。',
    'Wake me in two hours so we can continue this weekly report.',
  ])('%s', async (prompt) => {
    expect(isSessionCommandCenterTurn({ prompt, hasGoal: false })).toBe(true);
    const config = await webRunConfig({ prompt });
    const web = config.allowedToolNames as string[];
    const desktop = withSessionCommandCenterBrain(undefined, prompt).allowedToolNames;

    expect(config.foregroundToolFace).toBe(true);
    for (const name of SELF_WAKE_TOOLS) {
      expect(web, name).toContain(name);
      expect(desktop, name).toContain(name);
    }
    expect(web).toEqual(desktop);
  });

  it('/goal 轮不套前台名单，判据仍只有 isSessionCommandCenterTurn', async () => {
    const prompt = '明天早上9点叫我继续做周销售汇总';
    expect(isSessionCommandCenterTurn({ prompt, hasGoal: true })).toBe(false);
    const config = await webRunConfig({ prompt, goal: { review: '汇总做完', allowSwarm: false } });
    expect(config.foregroundToolFace).not.toBe(true);
    expect(config.allowedToolNames).toBeUndefined();
  });

  it('斜杠轮不套前台名单', async () => {
    const prompt = '/foo 明天早上9点叫我继续做周销售汇总';
    expect(isSessionCommandCenterTurn({ prompt, hasGoal: false })).toBe(false);
    const config = await webRunConfig({ prompt });
    expect(config.foregroundToolFace).not.toBe(true);
    expect(config.allowedToolNames).toBeUndefined();
  });
});
