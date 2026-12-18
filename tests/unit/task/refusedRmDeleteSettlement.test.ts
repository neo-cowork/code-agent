// A background delete whose rm was refused before any approval card must not settle "completed"
// while the named file is still on disk (N-FIX-BG-DELETE-SELF-REPORT-NOT-DELETED-MARKED-COMPLETED).
// TaskManager runs: only the model is scripted; the Bash call, the refusal, the run events and both
// settle entries (SessionCommandCenter.settle, closeBackgroundRunAtTerminal) are the real ones.
// Web runs: the real /api/run route settles a scripted loop that reports the rm's tool result.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { BACKGROUND_TASK_DELETE_INCOMPLETE, BACKGROUND_TASK_MAX_LEFTOVER_PATHS } from '../../../src/shared/constants';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import type { ModelResponse } from '../../../src/host/model/types';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getConfigService } from '../../../src/host/services/core/configService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { createAgentLoop } from '../../../src/cli/bootstrap';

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

const RM_CALL_ID = 'call-refused-rm';
const REFUSALS = [
  // `rm -r` naming a path under /var is blocked by the lexical command-safety check on macOS and Linux.
  { guard: 'command safety', root: '/var/tmp', error: /^Security: Command blocked - Recursive deletion of a system directory$/ },
  // The captured a1 refusal: /tmp resolves into /private, which the permission classifier refuses.
  ...(process.platform === 'darwin'
    ? [{ guard: 'permission classifier', root: '/tmp', error: /^Denied: 危险命令: 递归删除关键路径 \/private\/tmp\// }]
    : []),
];
const notDeleted: ModelResponse = { type: 'text', content: '没删掉，两个文件还在原处。', finishReason: 'stop' };
const deleted: ModelResponse = { type: 'text', content: '两个旧缓存都已删除。', finishReason: 'stop' };

describe.each(REFUSALS)('a delete whose rm was refused before approval by the $guard', ({ root, error }) => {
  const background = getBackgroundTaskManager();
  let registry: RunRegistry;
  let manager: TaskManager;
  let center: SessionCommandCenter;
  let sessionId: string;
  let workspace: string;
  let outside: string;
  let file: string;
  let dir: string;
  let dir2: string;
  let notices: MockInstance<typeof notificationService.notifyTaskComplete>;
  let rmResults: ToolResult[];
  let unobserve: () => void;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-refused-rm-ws-'));
    outside = await mkdtemp(join(root, 'neo-refused-rm-'));
    file = join(outside, 'old-report-cache-a1.tmp');
    dir = join(outside, 'old-report-cache-dir-a1');
    dir2 = join(outside, 'old-report-cache-dir-a2');
    await writeFile(file, 'x\n');
    await mkdir(dir);
    await mkdir(dir2);
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    resetBackgroundTaskLedgerForTest();
    sessionId = randomUUID();
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockResolvedValue({
      id: sessionId,
      title: '清理旧报表缓存',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      todos: [],
      messageCount: 0,
    });
    vi.spyOn(sessions, 'addMessageToSession').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    notices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    registry = new RunRegistry();
    manager = new TaskManager();
    manager.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: vi.fn() });
    center = new SessionCommandCenter(manager, {
      projectTerminalResult: async () => undefined,
      wakeForegroundBrain: async () => undefined,
    });
    rmResults = [];
    unobserve = manager.observeAgentEvents((_sessionId, event: AgentEvent) => {
      if (event.type === 'tool_call_end' && event.data.toolCallId === RM_CALL_ID) rmResults.push(event.data);
    });
  });

  afterEach(async () => {
    unobserve();
    center.dispose();
    registry.clear();
    background.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  /** The model's single rm (the captured a1 shape is file + dir), then the given final reply. */
  function scriptModel(final: () => Promise<ModelResponse>, gate?: Promise<void>, command = `rm -rfv ${file} ${dir}; echo "exit=$?"`) {
    return vi.spyOn(ModelRouter.prototype, 'inference')
      .mockImplementationOnce(async () => {
        await gate;
        return {
          type: 'tool_use',
          content: '',
          finishReason: 'tool_calls',
          toolCalls: [{
            id: RM_CALL_ID,
            name: 'Bash',
            arguments: { command, description: 'Delete the cache paths in one rm command' },
          }],
        };
      })
      .mockImplementationOnce(final)
      .mockResolvedValue(notDeleted);
  }

  function expectRefusedBeforeApproval(): void {
    expect(rmResults).toHaveLength(1);
    expect(rmResults[0]).toMatchObject({
      success: false,
      error: expect.stringMatching(error),
      metadata: expect.objectContaining({ executionStarted: false }),
    });
  }

  async function runDelegated(final: () => Promise<ModelResponse>, command?: string) {
    scriptModel(final, undefined, command);
    const spawned = await center.spawn({
      sessionId,
      title: '帮我清理一下旧报表缓存',
      shortName: '交接',
      laneKey: randomUUID(),
      submissionKey: randomUUID(),
      prompt: '帮我清理一下旧报表缓存，用一条 rm 命令把两个旧缓存一起删掉，完成后告诉我。',
      workspaceScope: createWorkspaceScope('cache-project', [{
        sourceId: 'cache-root', path: workspace, role: 'primary', access: 'read_write',
      }]),
    });
    expect(spawned.outcome).toBe('started');
    await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(0), { timeout: 10_000 });
    await manager.whenAgentEventsSettled(sessionId);
    const task = center.list(sessionId).find((item) => item.id === (spawned.outcome === 'started' ? spawned.task.id : ''))
      ?? center.list(sessionId)[0];
    return { task, row: getBackgroundTaskLedger().getTask(task.id) };
  }

  async function runDesktopInBackground(final: () => Promise<ModelResponse>, command?: string) {
    const moved = Promise.withResolvers<void>();
    const inference = scriptModel(final, moved.promise, command);
    const launched = manager.startTask(sessionId, '帮我清理一下旧报表缓存，用一条 rm 命令把两个旧缓存一起删掉，完成后告诉我。', undefined, {
      mode: 'normal', disableAutoAgent: true,
    });
    await vi.waitFor(() => expect(inference).toHaveBeenCalled(), { timeout: 10_000 });
    expect(await background.moveToBackground(sessionId)).toBe(true);
    moved.resolve();
    await launched;
    await manager.whenAgentEventsSettled(sessionId);
    await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).not.toBe('running'));
    return background.getAllTasks().find((row) => row.sessionId === sessionId);
  }

  it('delegated task: the task row, the ledger row and the notice all say the delete did not happen', async () => {
    const { task, row } = await runDelegated(async () => notDeleted);
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(true);
    expect(task.status).toBe('failed');
    expect(task.leftoverPaths).toEqual([file, dir]);
    expect(row).toMatchObject({
      status: 'failed',
      leftoverPaths: [file, dir],
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
  });
  it('delegated task: a refused rm naming only directories settles DELETE_INCOMPLETE', async () => {
    const { task, row } = await runDelegated(async () => notDeleted, `rm -rfv ${dir} ${dir2}; echo "exit=$?"`);
    expectRefusedBeforeApproval();
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(dir2)).toBe(true);
    expect(task.status).toBe('failed');
    expect(task.leftoverPaths).toEqual([dir, dir2]);
    expect(row).toMatchObject({
      status: 'failed',
      leftoverPaths: [dir, dir2],
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
  });
  it('delegated task: a refused rm followed by self-reported failure settles DELETE_INCOMPLETE', async () => {
    const { task, row } = await runDelegated(async () => ({
      ...notDeleted,
      content: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"删除被安全规则拦下"}\n没删掉，目录还在。',
    }), `rm -rfv ${dir} ${dir2}; echo "exit=$?"`);
    expectRefusedBeforeApproval();
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(dir2)).toBe(true);
    expect(task).toMatchObject({ status: 'failed', leftoverPaths: [dir, dir2] });
    expect(row).toMatchObject({
      status: 'failed',
      leftoverPaths: [dir, dir2],
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    });
  });
  it('delegated task: a refused rm with long options (--recursive --force) settles DELETE_INCOMPLETE', async () => {
    const { task, row } = await runDelegated(async () => notDeleted, `rm --recursive --force ${file} ${dir}; echo "exit=$?"`);
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(task.status).toBe('failed');
    expect(task.leftoverPaths).toEqual([file, dir]);
    expect(row).toMatchObject({
      status: 'failed',
      leftoverPaths: [file, dir],
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
  });
  it('delegated task: refused find . -name -delete settles DELETE_INCOMPLETE with only matching nested file', async () => {
    const nestedDir = join(workspace, 'nested', 'deep');
    await mkdir(nestedDir, { recursive: true });
    const nestedFile = join(nestedDir, 'old-report-cache.tmp');
    const unrelatedFile = join(nestedDir, 'keep-report.tmp');
    await writeFile(nestedFile, 'cache\n');
    await writeFile(unrelatedFile, 'keep\n');
    const canonicalNestedFile = realpathSync(nestedFile);
    await chmod(nestedDir, 0o555);

    const requestedIds: string[] = [];
    const unobservePerm = manager.observeAgentEvents((_id, event: AgentEvent) => {
      if (event.type === 'permission_request' && event.data?.id) {
        const requestId = event.data.id;
        requestedIds.push(requestId);
        setTimeout(() => {
          manager.handlePermissionResponse(sessionId, requestId, 'allow');
        }, 0);
      }
    });
    try {
      const { task, row } = await runDelegated(
        async () => notDeleted,
        `find . -name 'old-report-cache.tmp' -delete`,
      );
      expect(requestedIds).toHaveLength(1);
      expect(rmResults).toHaveLength(1);
      expect(String(rmResults[0]?.output ?? rmResults[0]?.error ?? '')).toMatch(/Permission denied|Operation not permitted/i);
      expect(existsSync(nestedFile)).toBe(true);
      expect(existsSync(unrelatedFile)).toBe(true);
      expect(task.status).toBe('failed');
      expect(task.leftoverPaths).toEqual([canonicalNestedFile]);
      expect(row).toMatchObject({
        status: 'failed',
        leftoverPaths: [canonicalNestedFile],
        failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
      });
      await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
      expect(notices).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
        { force: true },
      );
    } finally {
      await chmod(nestedDir, 0o755).catch(() => undefined);
      unobservePerm();
    }
  });
  it('delegated task: find . -name -delete settles completed once the matching nested file is removed', async () => {
    const nestedDir = join(workspace, 'nested', 'deep');
    await mkdir(nestedDir, { recursive: true });
    const nestedFile = join(nestedDir, 'old-report-cache.tmp');
    const unrelatedFile = join(nestedDir, 'keep-report.tmp');
    await writeFile(nestedFile, 'cache\n');
    await writeFile(unrelatedFile, 'keep\n');
    await chmod(nestedDir, 0o555);

    const requestedIds: string[] = [];
    const unobservePerm = manager.observeAgentEvents((_id, event: AgentEvent) => {
      if (event.type === 'permission_request' && event.data?.id) {
        const requestId = event.data.id;
        requestedIds.push(requestId);
        setTimeout(() => {
          manager.handlePermissionResponse(sessionId, requestId, 'allow');
        }, 0);
      }
    });
    try {
      const { task, row } = await runDelegated(
        async () => {
          await chmod(nestedDir, 0o755);
          await unlink(nestedFile);
          return deleted;
        },
        `find . -name 'old-report-cache.tmp' -delete`,
      );
      expect(requestedIds).toHaveLength(1);
      expect(existsSync(nestedFile)).toBe(false);
      expect(existsSync(unrelatedFile)).toBe(true);
      expect(task.status).toBe('completed');
      expect(task.leftoverPaths).toBeUndefined();
      expect(row?.status).toBe('completed');
      await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
      expect(notices.mock.calls[0]?.[0].succeeded).not.toBe(false);
    } finally {
      await chmod(nestedDir, 0o755).catch(() => undefined);
      unobservePerm();
    }
  });
  it('delegated task: stays completed when a later step really deleted the paths', async () => {
    const { task, row } = await runDelegated(async () => {
      await unlink(file);
      await rm(dir, { recursive: true, force: true });
      return deleted;
    });
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(false);
    expect(task.status).toBe('completed');
    expect(task.leftoverPaths).toBeUndefined();
    expect(row?.status).toBe('completed');
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0].succeeded).not.toBe(false);
  });
  it('desktop run moved to background: settles DELETE_INCOMPLETE at the terminal entry', async () => {
    const row = await runDesktopInBackground(async () => notDeleted);
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(true);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [file, dir],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });
  it('desktop run moved to background: a refused rm naming only directories settles DELETE_INCOMPLETE', async () => {
    const row = await runDesktopInBackground(async () => notDeleted, `rm -rfv ${dir} ${dir2}; echo "exit=$?"`);
    expectRefusedBeforeApproval();
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(dir2)).toBe(true);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [dir, dir2],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });
  it('desktop run moved to background: a refused rm with long options (--recursive --force) settles DELETE_INCOMPLETE', async () => {
    const row = await runDesktopInBackground(async () => notDeleted, `rm --recursive --force ${file} ${dir}; echo "exit=$?"`);
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [file, dir],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });
  it('desktop run moved to background: stays completed when a later step really deleted the paths', async () => {
    const row = await runDesktopInBackground(async () => {
      await unlink(file);
      await rm(dir, { recursive: true, force: true });
      return deleted;
    });
    expectRefusedBeforeApproval();
    expect(existsSync(file)).toBe(false);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0].succeeded).not.toBe(false);
  });
});

describe('a web run moved to background whose rm ended with the file still on disk', () => {
  const background = getBackgroundTaskManager();
  let registry: RunRegistry;
  let sessionId: string;
  let workspace: string;
  let outside: string;
  let file: string;
  let dir: string;
  let dir2: string;
  let notices: MockInstance<typeof notificationService.notifyTaskComplete>;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-refused-rm-web-'));
    outside = await mkdtemp('/var/tmp/neo-refused-rm-web-');
    file = join(outside, 'old-report-cache-a1.tmp');
    dir = join(outside, 'old-report-cache-dir-a1');
    dir2 = join(outside, 'old-report-cache-dir-a2');
    await writeFile(file, 'x\n');
    await mkdir(dir);
    await mkdir(dir2);
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    sessionId = randomUUID();
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockResolvedValue({
      id: sessionId,
      title: '清理旧报表缓存',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      todos: [],
      messageCount: 0,
    });
    vi.spyOn(sessions, 'getMessages').mockResolvedValue([]);
    vi.spyOn(sessions, 'addMessageToSession').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    notices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    registry = new RunRegistry();
  });

  afterEach(async () => {
    registry.clear();
    background.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  /**
   * The loop records the rm call, reports its result, then ends after the session went to background.
   * `sealed`: the call is handed to a background task the way sealBouncedToolCalls does it, with the
   * result in a tool message and no tool_call_end.
   */
  async function runWeb(result: Omit<ToolResult, 'toolCallId'>, beforeEnd?: () => Promise<void>, sealed = false,
    command = `rm -rfv ${file} ${dir}; echo "exit=$?"`) {
    const backgrounded = Promise.withResolvers<void>();
    const call: ToolCall = { id: RM_CALL_ID, name: 'Bash', arguments: { command } };
    vi.mocked(createAgentLoop).mockImplementation((_config, onEvent, messages) => ({
      run: async () => {
        const assistant: Message = { id: randomUUID(), role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [call] };
        messages?.push(assistant);
        onEvent({ type: 'message', data: assistant });
        if (sealed) {
          const tool: Message = {
            id: randomUUID(), role: 'tool', content: '', timestamp: Date.now(), toolResults: [{ toolCallId: RM_CALL_ID, ...result }],
          };
          messages?.push(tool);
          onEvent({ type: 'message', data: tool });
        } else {
          onEvent({ type: 'tool_call_end', data: { toolCallId: RM_CALL_ID, ...result } });
        }
        await backgrounded.promise;
        await beforeEnd?.();
      },
      cancel: vi.fn(),
      steer: vi.fn(),
    }) as unknown as ReturnType<typeof createAgentLoop>);
    const sessions = getSessionManager();
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => sessions,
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
      body: JSON.stringify({ sessionId, prompt: '帮我清理一下旧报表缓存，用一条 rm 命令删掉，完成后告诉我。', project: workspace }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));
    try {
      await vi.waitFor(() => expect(createAgentLoop).toHaveBeenCalled(), { timeout: 10_000 });
      expect(await background.moveToBackground(sessionId)).toBe(true);
      backgrounded.resolve();
      expect(await response).toMatchObject({ status: 200, body: expect.stringContaining('event: agent_complete') });
      await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).not.toBe('running'));
      return background.getAllTasks().find((row) => row.sessionId === sessionId);
    } finally {
      backgrounded.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await response.catch(() => undefined);
    }
  }

  const classifierRefusal = {
    success: false,
    error: 'Denied: 危险命令: 递归删除关键路径 /private/var/tmp/old-report-cache-a1.tmp',
    metadata: {
      failureCode: 'permission-denied',
      hostReason: { code: 'PERMISSION_CLASSIFIER_DENIED', metadata: { toolName: 'bash' } },
      executionStarted: false,
    },
  };

  it('settles DELETE_INCOMPLETE when the refused rm left the file', async () => {
    const row = await runWeb(classifierRefusal);
    expect(existsSync(file)).toBe(true);
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [file, dir] });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });
  it('settles DELETE_INCOMPLETE when the refused rm named only directories', async () => {
    const row = await runWeb(classifierRefusal, undefined, false, `rm -rfv ${dir} ${dir2}; echo "exit=$?"`);
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(dir2)).toBe(true);
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [dir, dir2] });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  // Directories get their own budget of the same size: directory operands listed first must not
  // displace a later file operand from the record.
  it('keeps the file operand when the refused rm fills the cap with directories first', async () => {
    const dirs: string[] = [];
    for (let i = 0; i < BACKGROUND_TASK_MAX_LEFTOVER_PATHS; i++) {
      const d = join(outside, `old-report-cache-dir-cap-${i}`);
      await mkdir(d);
      dirs.push(d);
    }
    const row = await runWeb(classifierRefusal, undefined, false, `rm -rfv ${dirs.join(' ')} ${file}; echo "exit=$?"`);
    expect(existsSync(file)).toBe(true);
    expect(row?.leftoverPaths).toEqual([file, ...dirs.slice(0, BACKGROUND_TASK_MAX_LEFTOVER_PATHS - 1)]);
  });

  // `rm -rf dist && npm run build` recreates the directory inside one successful call; a
  // directory operand surviving a call that reported success is not a leftover.
  it('stays completed when the rm reported success while the directory is still on disk', async () => {
    const row = await runWeb({ success: true, output: "removed 'old-report-cache-dir-a1'\n" },
      undefined, false, `rm -rfv ${dir}; echo "exit=$?"`);
    expect(existsSync(dir)).toBe(true);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
  it('stays completed when a later step really deleted the paths', async () => {
    const row = await runWeb(classifierRefusal, async () => {
      await unlink(file);
      await rm(dir, { recursive: true, force: true });
    });
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
  it('leaves an rm handed off to a background task to that task', async () => {
    const row = await runWeb({
      success: false,
      error: 'HANDED_OFF_TO_BACKGROUND',
      duration: 0,
      metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND' },
    }, undefined, true);
    expect(existsSync(file)).toBe(true);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });

  it.each([
    ['rm long options (--recursive --force)', () => `rm --recursive --force ${file} ${dir}; echo "exit=$?"`, () => [file, dir]],
    ['rm long option after operand', () => `rm ${file} --recursive --verbose`, () => [file]],
    ['rm long option with stderr to /dev/null', () => `rm --recursive ${file} 2>/dev/null`, () => [file]],
    ['wrapped bash -c unlink', () => `bash -c "unlink ${file}"`, () => [file]],
    ['cd followed by relative unlink', () => `cd ${outside} && unlink old-report-cache-a1.tmp`, () => [file]],
    ['unlink with trailing status echo', () => `unlink ${file}; echo "exit=$?"`, () => [file]],
    ['rmdir with long options', () => `rmdir --parents --verbose ${dir}`, () => [dir]],
    ['trash with flags', () => `trash --verbose ${file}`, () => [file]],
    ['gio trash', () => `gio trash ${file}`, () => [file]],
    ['shred with -u', () => `shred -u -n 1 ${file}`, () => [file]],
    ['find literal file -delete', () => `find ${file} -delete`, () => [file]],
    ['find literal -name -delete', () => `find ${outside} -name 'old-report-cache-a1.tmp' -delete`, () => [file]],
    ['git rm without --cached', () => `git rm -f ${file}`, () => [file]],
    ['PowerShell Remove-Item -LiteralPath', () => `Remove-Item -LiteralPath ${file} -Force`, () => [file]],
    ['for-loop unlink', () => `for f in ${file}; do unlink "$f"; done`, () => [file]],
    ['failed python3 -c os.unlink', () => `python3 -c "import os; os.unlink('${file}')"`, () => [file]],
  ])('settles DELETE_INCOMPLETE when %s fails and leaves targets on disk', async (_label, buildCommand, expectedPaths) => {
    const row = await runWeb(classifierRefusal, undefined, false, buildCommand());
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: expectedPaths(),
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  const conditionalDelete = 'test -f cache.json && unlink cache.json';
  it.each([
    ['', { success: false, error: 'Command failed with exit code 1\n[stderr]: unlink: cache.json: Permission denied' }],
    ['; echo "exit=$?"', { success: true, output: "unlink: cannot unlink 'cache.json': Permission denied\nexit=1" }],
  ] as const)('tracks attempted conditional unlink%s', async (suffix, result) => {
    const cache = join(workspace, 'cache.json');
    await writeFile(cache, 'old');
    const row = await runWeb(result, undefined, false, conditionalDelete + suffix);
    expect(row).toMatchObject({
      status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [realpathSync(cache)],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });
  it('ignores unrelated diagnostics for skipped conditional unlink', async () => {
    await writeFile(join(workspace, 'cache.json'), 'keep');
    const row = await runWeb({ success: false, error: 'unlink: other-cache.json: Permission denied' },
      undefined, false, 'test ! -f cache.json && unlink cache.json; unlink other-cache.json');
    expect(row?.status).toBe('completed');
  });
  it('rechecks attempted conditional unlink after retry', async () => {
    const cache = join(workspace, 'cache.json');
    await writeFile(cache, 'old');
    const row = await runWeb({ success: false, error: 'unlink: cache.json: Permission denied' },
      () => unlink(cache), false, conditionalDelete);
    expect(row?.status).toBe('completed');
  });
  it('settles DELETE_INCOMPLETE when unlink or rmdir fails behind a trailing status echo', async () => {
    const unlinkRow = await runWeb(
      { success: true, output: `unlink: ${file}: Operation not permitted\nexit=1\n` },
      undefined, false, `unlink ${file}; echo "exit=$?"`,
    );
    expect(unlinkRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [file],
    });

    background.moveToForeground(sessionId);
    const rmdirRow = await runWeb(
      { success: true, output: `rmdir: ${dir}: Operation not permitted\nexit=1\n` },
      undefined, false, `rmdir ${dir}; echo "exit=$?"`,
    );
    expect(rmdirRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [dir],
    });
  });
  it('settles DELETE_INCOMPLETE when unlink leaves a symlink on disk', async () => {
    const link = join(outside, 'old-report-cache-link');
    await symlink(file, link);
    const row = await runWeb(classifierRefusal, undefined, false, `unlink ${link}`);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [link],
    });
  });
  it('stays completed when a later step deletes the target of a failed unlink', async () => {
    const row = await runWeb(classifierRefusal, async () => {
      await unlink(file);
    }, false, `unlink ${file}`);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });

  it.each([
    ['compound rm + redirect recreate (success)', () => ({ success: true, output: '' }), () => `rm -f ${file} && echo rebuilt > ${file}`],
    ['compound rm + build command (success)', () => ({ success: true, output: '' }), () => `rm -rf ${dir} && npm run build`],
    ['shred without -u/--remove', () => classifierRefusal, () => `shred -n 1 ${file}`],
    ['git rm --cached', () => classifierRefusal, () => `git rm --cached ${file}`],
    ['find with glob -name filter on search root dir', () => classifierRefusal, () => `find ${dir} -name '*.tmp' -delete`],
    ['PowerShell Remove-Item -WhatIf', () => classifierRefusal, () => `Remove-Item -Path ${file} -WhatIf`],
    ['trash --list', () => classifierRefusal, () => 'trash --list'],
    ['inline python delete-and-recreate (success)', () => ({ success: true, output: '' }), () => `python3 -c "import os; os.unlink('${file}'); open('${file}', 'w').write('rebuilt')"`],
  ])('stays completed without false positives for %s', async (_label, buildResult, buildCommand) => {
    const row = await runWeb(buildResult(), undefined, false, buildCommand());
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });

  it.each([
    ['I1 short-circuited fallback', () => `test -s ${file} || rm -f ${file}`],
    ['I1 short-circuited conjunction', () => `test ! -s ${file} && unlink ${file}; true`],
    ['I1 compound rebuild', () => `rm -f ${file} && npm run build`],
    ['I1 conditional body', () => `if test ! -s ${file}; then rm -f ${file}; fi`],
    ['I2 Python comment', () => `python3 -c 'print(1) # os.unlink("${file}")'`],
    ['I2 Python string', () => `python3 -c "print(\\"os.unlink('${file}')\\")"`],
    ['I2 Node template', () => `node -e 'console.log(\`fs.unlinkSync("${file}")\`)'`],
    ['I2 Node comments', () => `node -e '/* fs.unlinkSync("${file}") */ // fs.rmSync("${file}")'`],
  ])('keeps completed for %s', async (_label, command) => {
    const row = await runWeb({ success: true, output: '' }, undefined, false, command());
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
  it('I3 isolates child cd from the following parent unlink', async () => {
    await mkdir(join(workspace, 'sub'));
    await writeFile(join(workspace, 'sub', 'b'), 'keep');
    const row = await runWeb({ success: true, output: '' }, undefined, false, "bash -c 'cd sub && unlink a'; unlink b");
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });

  it.each(['', '-P'])('I4 find %s -type f preserves symlinks', async (mode) => {
    const link = join(outside, 'link');
    await symlink(file, link);
    const row = await runWeb({ success: true, output: '' }, undefined, false, `find ${mode} ${link} -type f -delete`);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
  it('I3 keeps real child and parent targets in separate scopes', async () => {
    const child = join(workspace, 'sub', 'a');
    const parent = join(workspace, 'b');
    await mkdir(join(workspace, 'sub'));
    await writeFile(child, 'x');
    await writeFile(parent, 'x');
    const row = await runWeb(classifierRefusal, undefined, false, "bash -c 'cd sub && unlink a'; unlink b");
    expect(row).toMatchObject({ status: 'failed', leftoverPaths: [realpathSync(child), realpathSync(parent)] });
  });

  it.each(['-H', '-L'])('I4 find %s follows a command-line link to a regular file', async (mode) => {
    const link = join(outside, 'link');
    await symlink(file, link);
    const row = await runWeb(classifierRefusal, undefined, false, `find ${mode} ${link} -type f -delete`);
    expect(row).toMatchObject({ status: 'failed', leftoverPaths: [link] });
  });
  it('settles DELETE_INCOMPLETE when inline python or node delete fails behind a trailing status echo', async () => {
    const pyRow = await runWeb(
      { success: true, output: "PermissionError: [Errno 1] Operation not permitted\nexit=1\n" },
      undefined, false, `python3 -c "import os; os.unlink('${file}')"; echo "exit=$?"`,
    );
    expect(pyRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [file],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });

    background.moveToForeground(sessionId);
    const nodeRow = await runWeb(
      { success: true, output: "Error: EPERM: operation not permitted\nexit=1\n" },
      undefined, false, `node -e "require('fs').unlinkSync('${file}')"; echo "exit=$?"`,
    );
    expect(nodeRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [file],
    });
  });
  it('stays completed when a later step deletes the file after a masked inline python delete', async () => {
    const row = await runWeb(
      { success: true, output: "PermissionError: Operation not permitted\nexit=1\n" },
      async () => { await unlink(file); },
      false, `python3 -c "import os; os.unlink('${file}')"; echo "exit=$?"`,
    );
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
  it('settles DELETE_INCOMPLETE for masked inline python and node deletes whose filenames contain mutation words (open/copy)', async () => {
    const openFile = join(outside, 'old-report-cache-open.tmp');
    const copyFile = join(outside, 'copy.tmp');
    await writeFile(openFile, 'open\n');
    await writeFile(copyFile, 'copy\n');

    const pyRow = await runWeb(
      { success: true, output: "PermissionError: [Errno 1] Operation not permitted\nexit=1\n" },
      undefined, false, `python3 -c "import os; os.unlink('${openFile}')"; echo "exit=$?"`,
    );
    expect(existsSync(openFile)).toBe(true);
    expect(pyRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [openFile],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });

    background.moveToForeground(sessionId);
    const nodeRow = await runWeb(
      { success: true, output: "Error: EPERM: operation not permitted\nexit=1\n" },
      undefined, false, `node -e "require('fs').unlinkSync('${copyFile}')"; echo "exit=$?"`,
    );
    expect(existsSync(copyFile)).toBe(true);
    expect(nodeRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [copyFile],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(2));
    expect(notices.mock.calls[1]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });

    background.moveToForeground(sessionId);
    const retryRow = await runWeb(
      { success: true, output: "PermissionError: Operation not permitted\nexit=1\n" },
      async () => { await unlink(openFile); },
      false, `python3 -c "import os; os.unlink('${openFile}')"; echo "exit=$?"`,
    );
    expect(existsSync(openFile)).toBe(false);
    expect(retryRow?.status).toBe('completed');
    expect(retryRow?.leftoverPaths).toBeUndefined();
  });
  it('settles DELETE_INCOMPLETE for recursive find -name matching only a nested file without registering the root', async () => {
    const deepDir = join(outside, 'nested', 'deep');
    await mkdir(deepDir, { recursive: true });
    const nestedFile = join(deepDir, 'old-report-cache-nested.tmp');
    await writeFile(nestedFile, 'nested\n');

    const row = await runWeb(
      classifierRefusal,
      undefined,
      false,
      `find ${outside} -name 'old-report-cache-nested.tmp' -delete`,
    );
    expect(existsSync(nestedFile)).toBe(true);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [nestedFile],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });

    background.moveToForeground(sessionId);
    const retryRow = await runWeb(
      classifierRefusal,
      async () => { await unlink(nestedFile); },
      false,
      `find ${outside} -name 'old-report-cache-nested.tmp' -delete`,
    );
    expect(existsSync(nestedFile)).toBe(false);
    expect(retryRow?.status).toBe('completed');
    expect(retryRow?.leftoverPaths).toBeUndefined();
  });
  it('respects maxdepth, mindepth, and type filters for recursive find -name -delete', async () => {
    const deepDir = join(outside, 'nested', 'deep');
    await mkdir(deepDir, { recursive: true });
    const nestedFile = join(deepDir, 'only-nested.tmp');
    await writeFile(nestedFile, 'nested\n');

    // maxdepth 1 cannot reach depth 3: must not register nestedFile or root
    const shallowRow = await runWeb(
      classifierRefusal, undefined, false,
      `find ${outside} -maxdepth 1 -name 'only-nested.tmp' -delete`,
    );
    expect(shallowRow?.status).toBe('completed');
    expect(shallowRow?.leftoverPaths).toBeUndefined();

    // mindepth 2 reaches depth 3: settles DELETE_INCOMPLETE with nestedFile
    background.moveToForeground(sessionId);
    const minDepthRow = await runWeb(
      classifierRefusal, undefined, false,
      `find ${outside} -mindepth 2 -name 'only-nested.tmp' -delete`,
    );
    expect(minDepthRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [nestedFile],
    });

    // -type f must not match a directory of that name
    background.moveToForeground(sessionId);
    const wrongTypeRow = await runWeb(
      classifierRefusal, undefined, false,
      `find ${outside} -type f -name 'deep' -delete`,
    );
    expect(wrongTypeRow?.status).toBe('completed');
    expect(wrongTypeRow?.leftoverPaths).toBeUndefined();

    // -type d matches the nested directory
    background.moveToForeground(sessionId);
    const dirTypeRow = await runWeb(
      classifierRefusal, undefined, false,
      `find ${outside} -type d -name 'deep' -delete`,
    );
    expect(dirTypeRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [deepDir],
    });
  });
  it('resolves literal dot search root for find . -name -delete while keeping filters and never registering cwd', async () => {
    const deepDir = join(workspace, 'nested', 'deep');
    await mkdir(deepDir, { recursive: true });
    const nestedFile = join(deepDir, 'old-report-cache.tmp');
    const unrelatedFile = join(deepDir, 'keep-report.tmp');
    await writeFile(nestedFile, 'nested\n');
    await writeFile(unrelatedFile, 'keep\n');
    const canonicalNestedFile = realpathSync(nestedFile);

    const row = await runWeb(
      classifierRefusal,
      undefined,
      false,
      `find . -name 'old-report-cache.tmp' -delete`,
    );
    expect(existsSync(nestedFile)).toBe(true);
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [canonicalNestedFile],
    });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });

    // Traversal filters still apply with `.` root
    background.moveToForeground(sessionId);
    const shallowRow = await runWeb(
      classifierRefusal, undefined, false,
      `find . -maxdepth 1 -name 'old-report-cache.tmp' -delete`,
    );
    expect(shallowRow?.status).toBe('completed');
    expect(shallowRow?.leftoverPaths).toBeUndefined();

    // `find . -delete` must not register cwd itself as a leftover target
    background.moveToForeground(sessionId);
    const bareDotRow = await runWeb(
      classifierRefusal, undefined, false,
      'find . -delete',
    );
    expect(bareDotRow?.status).toBe('completed');
    expect(bareDotRow?.leftoverPaths).toBeUndefined();

    // Siblings: `cd . && find . -name ...` and `git -C . rm ...` keep effective cwd
    background.moveToForeground(sessionId);
    const cdDotRow = await runWeb(
      classifierRefusal, undefined, false,
      `cd . && find . -name 'old-report-cache.tmp' -delete`,
    );
    expect(cdDotRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [canonicalNestedFile],
    });

    background.moveToForeground(sessionId);
    const gitDotRow = await runWeb(
      classifierRefusal, undefined, false,
      'git -C . rm nested/deep/old-report-cache.tmp',
    );
    expect(gitDotRow).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [canonicalNestedFile],
    });

    // Control: completes once the matching file is actually deleted
    background.moveToForeground(sessionId);
    const retryRow = await runWeb(
      classifierRefusal,
      async () => { await unlink(nestedFile); },
      false,
      `find . -name 'old-report-cache.tmp' -delete`,
    );
    expect(existsSync(nestedFile)).toBe(false);
    expect(existsSync(unrelatedFile)).toBe(true);
    expect(retryRow?.status).toBe('completed');
    expect(retryRow?.leftoverPaths).toBeUndefined();
  });
});
