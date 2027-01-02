import express from 'express';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CLIConfig } from '../../../src/cli/types';
import type { AgentLoop } from '../../../src/host/agent/agentLoop';
import type { Message, Session } from '../../../src/shared/contract';
import type { SelectedElementInfo } from '../../../src/shared/livePreview/protocol';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import { inMemorySessionsProjection, sessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';

const mocks = vi.hoisted(() => ({
  run: vi.fn(async (_modelPrompt: string, _visiblePrompt: string) => undefined),
  loops: [] as { messages: { role: string; content: string }[] }[],
  db: {
    getDb: vi.fn(() => ({})), getSession: vi.fn(), getMessages: vi.fn(() => []),
    getRecentMessages: vi.fn(() => []), getTodos: vi.fn(() => []),
    listRecordedWorkingDirectories: vi.fn(() => []), getSessionForkLineage: vi.fn(() => null),
    addMessage: vi.fn(), updateMessage: vi.fn(), updateSession: vi.fn(), createSessionWithId: vi.fn(),
  },
}));
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask: vi.fn(), isQuickModelAvailable: () => false }));
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => ({ getConfig: () => ({
    workingDirectory: home, outputFormat: 'text', enablePlanning: false, debug: false,
    modelConfig: { provider: 'xiaomi', model: 'test-model', apiKey: 'mock-key' }, systemPrompt: '',
  } satisfies CLIConfig) })),
}));
vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: (_config: unknown, _onEvent: unknown, messages: { role: string; content: string }[]) => {
    mocks.loops.push({ messages: messages.map(({ role, content }) => ({ role, content })) });
    return { run: mocks.run, cancel: vi.fn(), steer: vi.fn(), pause: vi.fn(), resume: vi.fn() } satisfies Partial<Record<keyof AgentLoop, unknown>>;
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

let server: Server;
let baseUrl: string;
let home: string;
let messages: Message[];
const registry = new RunRegistry();

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.loops.length = 0;
  home = await mkdtemp(path.join(tmpdir(), 'route-selection-'));
  vi.stubEnv('CODE_AGENT_HOME', home);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, '.code-agent'));
  setDbAvailable(true);
  messages = [];
  const session = { id: 'selection-session', title: 'Booking page', workingDirectory: home, createdAt: 1, updatedAt: 1 } as Session;
  mocks.db.getSession.mockImplementation(() => session);
  const sm = {
    getSession: async () => ({ ...session, messages }),
    getMessages: async () => messages,
    updateSession: vi.fn(),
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
});
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  registry.clear();
  inMemorySessionsProjection.clear();
  sessionMessagesProjection.clear();
  setDbAvailable(false);
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const element = (file: string, line: number, text: string): SelectedElementInfo => ({
  location: { file, line, column: 7 }, tag: 'button', text, rect: { x: 0, y: 0, width: 90, height: 32 },
});
const post = (endpoint: string, body: object) => fetch(`${baseUrl}/api/${endpoint}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'selection-session', ...body }),
});
async function run(prompt: string, livePreviewSelection?: SelectedElementInfo) {
  const response = await post('run', { prompt, context: { workingDirectory: home, livePreviewSelection } });
  const stream = await response.text();
  expect(response.status, stream).toBe(200);
  expect(stream).not.toContain('event: error');
  const [modelPrompt, visiblePrompt] = mocks.run.mock.calls.at(-1)!;
  return { modelPrompt, visiblePrompt, history: mocks.loops.at(-1)!.messages };
}
const BLOCK = '<live_preview_selection>';

describe('Live Preview selection in a web turn', () => {
  it('reaches the model with the turn and stays out of what is stored', async () => {
    const { modelPrompt, visiblePrompt } = await run('把按钮改成蓝色', element('/demo/booking/src/Hero.tsx', 42, 'Book'));
    expect(modelPrompt.split(BLOCK)).toHaveLength(2);
    for (const part of ['/demo/booking/src/Hero.tsx', '行号：42', '<button>', '可见文本：Book']) expect(modelPrompt).toContain(part);
    expect(modelPrompt).toMatch(/<user_request>\n把按钮改成蓝色\n<\/user_request>$/);
    expect(visiblePrompt).toBe('把按钮改成蓝色');
    expect(messages.filter(message => message.role === 'user').map(message => message.content)).toEqual(['把按钮改成蓝色']);
    expect(JSON.stringify(messages)).not.toContain('Hero.tsx');
  });

  it('follows the selection from turn to turn, including none and another project', async () => {
    await run('first', element('/demo/booking/src/Hero.tsx', 42, 'Book'));
    const none = await run('second');
    expect(none.modelPrompt).toBe('second');
    expect(JSON.stringify(none.history)).not.toContain('Hero.tsx');
    const other = await run('third', element('/demo/menu/src/Card.tsx', 9, 'Order'));
    expect(other.modelPrompt).toContain('/demo/menu/src/Card.tsx');
    expect(other.modelPrompt).not.toContain('Hero.tsx');
    expect(JSON.stringify(other.history)).not.toContain('Hero.tsx');
  });

  it('reaches a run that is already busy, with the plain words kept for display', async () => {
    const steer = vi.fn();
    const handle = registry.start({ runId: 'busy-run', sessionId: 'selection-session', workspace: home });
    await handle.attach({ cancel: vi.fn(), steer });
    const response = await post('interrupt', {
      content: '把按钮改成蓝色', clientMessageId: 'message-1',
      context: { livePreviewSelection: element('/demo/booking/src/Hero.tsx', 42, 'Book') },
    });
    expect(response.status).toBe(200);
    const [modelContent, id, , metadata, displayContent] = steer.mock.calls[0];
    expect(modelContent).toContain('行号：42');
    expect(modelContent).toMatch(/<user_request>\n把按钮改成蓝色\n<\/user_request>$/);
    expect([id, displayContent]).toEqual(['message-1', '把按钮改成蓝色']);
    expect(JSON.stringify(metadata ?? {})).not.toContain('Hero.tsx');

    await post('interrupt', { content: '继续', clientMessageId: 'message-2', context: {} });
    expect(steer.mock.calls[1].slice(0, 2)).toEqual(['继续', 'message-2']);
    expect(steer.mock.calls[1][4]).toBeUndefined();
  });
});
