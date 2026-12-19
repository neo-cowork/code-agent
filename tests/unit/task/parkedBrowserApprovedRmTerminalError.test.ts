// 已批准的 rm 遇到终态 error 时不能被仍活着的浏览器接管覆盖成「等待你操作」：
// 1. web 直连轮 try 路径（终态 error 事件、未抛出）：takeApprovedRmLeftovers(check=false) 会删记录并返回空 leftovers，必须在 take 前拦截；
// 2. 桌面主跑抛错路径：AgentOrchestrator.finally 会同步 takeApprovedRmLeftovers(check=false) 清记录，终态 error 记账必须在首个 await 前拍下快照。

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import { getConfigService } from '../../../src/host/services/core/configService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getKeptBrowserRegistry } from '../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import {
  hasApprovedRmSettlementTargets,
  recordApprovedRmSettlementTargets,
} from '../../../src/host/session/approvedRmSettlementTargets';
import { executingBackgroundPrimaryRunId } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { createAgentLoop, createRunToolExecutor } from '../../../src/cli/bootstrap';

vi.mock('../../../src/host/services/core/databaseService', async (original) => ({
  ...(await original<typeof import('../../../src/host/services/core/databaseService')>()),
  getDatabase: () => ({
    isReady: false,
    getSession: () => null,
    appendUsageRecord: vi.fn(),
    getPendingApprovalRepo: () => undefined,
  }),
}));
vi.mock('../../../src/host/hooks/configParser', async (original) => ({
  ...(await original<typeof import('../../../src/host/hooks/configParser')>()),
  loadAllHooksConfig: async () => [],
}));
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: async () => ({
    getConfig: () => ({ modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, systemPrompt: '' }),
  }),
}));
vi.mock('../../../src/cli/bootstrap', async (original) => ({
  ...(await original<typeof import('../../../src/cli/bootstrap')>()),
  createAgentLoop: vi.fn(),
  createRunToolExecutor: vi.fn(() => undefined),
}));
// LSP 是独立子系统：真 workspace lifecycle 会往每个测试的工作区（这里也是 stub 的数据目录）
// npm install pyright，装到一半的进程活过测试本身，和 afterEach 删工作区、globalSetup 删 run 根抢目录。
vi.mock('../../../src/host/lsp', async (original) => ({
  ...(await original<typeof import('../../../src/host/lsp')>()),
  initializeLSPManager: async () => undefined,
}));

function parkedTurnMessages(): [Message, Message] {
  const now = Date.now();
  return [
    {
      id: `a-${randomUUID()}`,
      role: 'assistant',
      content: '',
      timestamp: now,
      toolCalls: [{ id: 'fill-park', name: 'Browser', arguments: {} }],
    },
    {
      id: `t-${randomUUID()}`,
      role: 'tool',
      content: '',
      timestamp: now + 1,
      toolResults: [{
        toolCallId: 'fill-park',
        success: false,
        metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' },
      }],
    },
  ];
}

describe('approved-rm terminal error does not settle as a parked browser handoff', () => {
  const background = getBackgroundTaskManager();
  let registry: RunRegistry;
  let sessionId: string;
  let serviceKey: string;
  let workspace: string;
  let targetFile: string;
  let storedMessages: Message[];

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-parked-rm-err-'));
    targetFile = join(workspace, 'keep.txt');
    await writeFile(targetFile, 'keep\n');
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    resetBackgroundTaskLedgerForTest();
    sessionId = randomUUID();
    serviceKey = `park-${randomUUID()}`;
    storedMessages = [];

    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockImplementation(async () => ({
      id: sessionId,
      title: '清理并登录',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [...storedMessages],
      todos: [],
      messageCount: storedMessages.length,
    }));
    vi.spyOn(sessions, 'getMessages').mockImplementation(async () => [...storedMessages]);
    vi.spyOn(sessions, 'addMessageToSession').mockImplementation(async (_sid, msg) => {
      storedMessages.push(msg);
    });
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
    vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => undefined);
    vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => undefined);

    getKeptBrowserRegistry().register({
      conversationId: sessionId,
      serviceKey,
      url: 'http://example.test/login',
      title: 'Login',
      reason: 'takeover',
      browserService: { listTabs: () => [{}] },
    });
    registry = new RunRegistry();
  });

  afterEach(async () => {
    getKeptBrowserRegistry().markClosed(sessionId, serviceKey);
    setDbAvailable(false);
    registry.clear();
    background.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  async function runWebTerminalError(withApprovedRm: boolean, mode: 'resolve' | 'throw' | 'emit-throw' | 'limit' | 'cancel' | 'foreground' = 'resolve', persistent = true) {
    setDbAvailable(persistent);
    const backgrounded = Promise.withResolvers<void>();
    let capturedRunId: string | undefined;
    vi.mocked(createRunToolExecutor).mockImplementation((runContext) => {
      capturedRunId = runContext.runId;
      return undefined as unknown as ReturnType<typeof createRunToolExecutor>;
    });
    vi.mocked(createAgentLoop).mockImplementation((_config, onEvent, messages) => ({
      run: async () => {
        if (withApprovedRm) {
          recordApprovedRmSettlementTargets(sessionId, capturedRunId, [targetFile]);
        }
        const [callMsg, toolMsg] = parkedTurnMessages();
        storedMessages.push(callMsg, toolMsg);
        messages?.push(callMsg, toolMsg);
        onEvent({ type: 'message', data: callMsg });
        onEvent({ type: 'message', data: toolMsg });
        await backgrounded.promise;
        if (!persistent) onEvent({ type: 'stream_chunk', data: { content: 'Login page open' } });
        if (mode === 'cancel') onEvent({ type: 'agent_cancelled', data: null });
        if (mode !== 'throw') onEvent({
          type: 'error',
          data: { message: 'Provider API HTTP 502', code: mode === 'limit' ? RUN_ERROR_CODE_MAX_ITERATIONS : 'RUN_FAILED' },
        });
        if (mode !== 'resolve') throw new Error('Provider API HTTP 502');
      },
      cancel: vi.fn(),
      steer: vi.fn(),
    }) as unknown as ReturnType<typeof createAgentLoop>);

    const sessions = getSessionManager();
    const publishCompanionEvent = vi.fn();
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      publishCompanionEvent,
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => sessions,
      tryGetCLISessionManager: async () => sessions,
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture did not open a TCP port');
    const response = fetch(`http://127.0.0.1:${address.port}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, prompt: '删掉旧文件并登录', project: workspace }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));

    try {
      await vi.waitFor(() => expect(createAgentLoop).toHaveBeenCalled(), { timeout: 10_000 });
      if (mode !== 'foreground') expect(await background.moveToBackground(sessionId)).toBe(true);
      backgrounded.resolve();
      const { body } = await response;
      if (mode === 'resolve') expect(await response).toMatchObject({ status: 200, body: expect.stringContaining('event: agent_complete') });
      await vi.waitFor(() => expect(background.getAllTasks().find((r) => r.sessionId === sessionId)?.status).not.toBe('running'));
      return {
        body, publishCompanionEvent,
        row: background.getAllTasks().find((r) => r.sessionId === sessionId),
        runId: capturedRunId,
      };
    } finally {
      backgrounded.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await response.catch(() => undefined);
    }
  }

  it.each(['throw', 'emit-throw'] as const)('web catch %s keeps a live handoff out of SSE, companion errors and failed turns', async mode => {
    const { row, body, publishCompanionEvent } = await runWebTerminalError(false, mode);
    expect(row?.completionMessage).toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect.soft(body).not.toContain('event: error');
    expect.soft(publishCompanionEvent).not.toHaveBeenCalledWith(sessionId, 'error', expect.anything());
    expect(storedMessages.some(msg => msg.metadata?.agentError)).toBe(false);
  });

  it('web catch commits the handoff turn without failure metadata when DB storage is unavailable', async () => {
    const { row } = await runWebTerminalError(false, 'emit-throw', false);
    expect(row?.completionMessage).toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    const messages = getSessionMessagesProjection(sessionId);
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: '删掉旧文件并登录' }),
      expect.objectContaining({ role: 'assistant', content: 'Login page open' }),
    ]));
    expect(messages?.some(message => message.metadata?.agentError)).toBe(false);
  });

  it('web foreground catch keeps the 502 even when a browser park is live', async () => {
    const { body, publishCompanionEvent } = await runWebTerminalError(false, 'foreground');
    expect(body).toContain('event: error');
    expect(publishCompanionEvent).toHaveBeenCalledWith(sessionId, 'error', expect.anything());
    expect(storedMessages.some(msg => msg.metadata?.agentError)).toBe(true);
  });

  it('web catch without a park emits and persists a real 502', async () => {
    getKeptBrowserRegistry().markClosed(sessionId, serviceKey);
    const { row, body, publishCompanionEvent } = await runWebTerminalError(false, 'emit-throw');
    expect(row?.status).toBe('failed');
    expect(body).toContain('event: error');
    expect(publishCompanionEvent).toHaveBeenCalledWith(sessionId, 'error', expect.anything());
    expect(storedMessages.some(msg => msg.metadata?.agentError)).toBe(true);
  });

  it.each(['limit', 'emit-throw', 'cancel'] as const)('web catch preserves %s failure guards despite a live park', async mode => {
    const { row, body, publishCompanionEvent } = await runWebTerminalError(mode === 'emit-throw', mode);
    expect(row?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(body).toContain('event: error');
    expect(publishCompanionEvent).toHaveBeenCalledWith(sessionId, 'error', expect.anything());
    // Explicit cancellation has always skipped commitFailedTurn.
    expect(storedMessages.some(msg => msg.metadata?.agentError)).toBe(mode !== 'cancel');
  });

  it('web /api/run try-path terminal error settles failed when approved rm targets were tracked', async () => {
    const { row, runId } = await runWebTerminalError(true);
    expect(runId).toBeTruthy();
    expect(hasApprovedRmSettlementTargets(sessionId, runId)).toBe(false);
    expect(row?.status).toBe('failed');
    expect(row?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(row?.completionMessage).toContain('502');
  });

  it('web /api/run try-path terminal error still settles as browser handoff when no rm was tracked', async () => {
    const { row, body, publishCompanionEvent } = await runWebTerminalError(false);
    expect(body).not.toContain('event: error');
    expect(publishCompanionEvent).not.toHaveBeenCalledWith(sessionId, 'error', expect.anything());
    expect(storedMessages.some(msg => msg.metadata?.agentError)).toBe(false);
    expect(row).toMatchObject({
      status: 'completed',
      completionMessage: BACKGROUND_TASK_BROWSER_TAKEOVER,
    });
  });

  it('desktop primary run rejection settles failed when approved rm targets were tracked before AgentOrchestrator finally cleanup', async () => {
    const manager = new TaskManager();
    manager.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: vi.fn() });
    const moved = Promise.withResolvers<void>();
    let capturedRunId: string | undefined;
    const inference = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async () => {
      await moved.promise;
      capturedRunId = executingBackgroundPrimaryRunId(sessionId);
      recordApprovedRmSettlementTargets(sessionId, capturedRunId, [targetFile]);
      const [callMsg, toolMsg] = parkedTurnMessages();
      storedMessages.push(callMsg, toolMsg);
      throw new Error('Provider API first-byte timeout (30000ms)');
    });

    const launched = manager.startTask(sessionId, '删掉旧文件并登录', undefined, {
      mode: 'normal',
      disableAutoAgent: true,
    });
    await vi.waitFor(() => expect(inference).toHaveBeenCalled(), { timeout: 10_000 });
    expect(await background.moveToBackground(sessionId)).toBe(true);
    moved.resolve();
    await launched;
    await manager.whenAgentEventsSettled(sessionId);
    await vi.waitFor(() => expect(background.getAllTasks().find((r) => r.sessionId === sessionId)?.status).not.toBe('running'));

    const row = background.getAllTasks().find((r) => r.sessionId === sessionId);
    expect(capturedRunId).toBeTruthy();
    expect(hasApprovedRmSettlementTargets(sessionId, capturedRunId)).toBe(false);
    expect(row?.status).toBe('failed');
    expect(row?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
    expect(row?.completionMessage).toContain('first-byte timeout');
  });
});
