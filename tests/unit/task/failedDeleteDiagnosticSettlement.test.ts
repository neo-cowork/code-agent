// A background delete whose delete program reported that it could not remove a path must not settle
// "completed" while that path is still on disk, and a delete that never failed must stay "completed"
// (N-FIX-BG-DELETE-SELF-REPORT-NOT-DELETED-MARKED-COMPLETED). No approved-rm record exists in any case.
// TaskManager runs: only the model is scripted; the Bash call really runs a delete that fails for any
// user, root included (rmdir/unlink on a non-empty directory), and both settle entries
// (SessionCommandCenter.settle, closeBackgroundRunAtTerminal) are the real ones.
// Web runs: the real /api/run route settles a scripted loop whose Bash result carries the GNU or BSD
// diagnostic of a real permission failure; the files on disk are real.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import { deleteIncompleteRetryTargets } from '../../../src/renderer/utils/agentFailureCopy';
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
import { closeBackgroundRunAtTerminal } from '../../../src/host/task/backgroundTaskTerminal';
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
// A run starts language servers and npm-installs missing ones into the data folder in the background;
// that install outlives the test and races the run-root cleanup. No case here needs a language server.
vi.mock('../../../src/host/lsp/installer', async (original) => ({
  ...(await original<typeof import('../../../src/host/lsp/installer')>()),
  ensureInstalled: async () => {
    throw new Error('Language servers are not installed in this test');
  },
}));
// The run finalizer awaits follow-up suggestions from the quick model; with a key in the environment that
// is a real network call that can stall the settle for 20 s. Answer as an unconfigured quick model does.
vi.mock('../../../src/host/model/quickModel', async (original) => ({
  ...(await original<typeof import('../../../src/host/model/quickModel')>()),
  quickTask: async () => ({ success: false, error: 'Quick model not configured', failureReason: 'not_configured' }),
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

const CALL_ID = 'call-failed-delete';
const PROMPT = '帮我清理一下旧报表缓存，删掉后告诉我结果。';
const notDeleted: ModelResponse = { type: 'text', content: '没删掉，缓存还在原处。', finishReason: 'stop' };
const deleted: ModelResponse = { type: 'text', content: '旧缓存已删除。', finishReason: 'stop' };

function mockSession(sessionId: string, workspace: string): void {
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
}

describe('a TaskManager run whose delete program reported a failure', () => {
  const background = getBackgroundTaskManager();
  let registry: RunRegistry;
  let manager: TaskManager;
  let center: SessionCommandCenter;
  let sessionId: string;
  let workspace: string;
  let cacheDir: string;
  let leftover: string;
  let notices: MockInstance<typeof notificationService.notifyTaskComplete>;
  let results: ToolResult[];
  let unobserve: () => void;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-failed-delete-ws-'));
    // A non-empty directory: rmdir and unlink cannot remove it for any user, root included.
    cacheDir = join(workspace, 'old-report-cache-dir');
    await mkdir(cacheDir);
    await writeFile(join(cacheDir, 'report-2026-11.csv'), 'old\n');
    // The run's folder is recorded in canonical form (macOS: /var → /private/var).
    leftover = realpathSync(cacheDir);
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    resetBackgroundTaskLedgerForTest();
    sessionId = randomUUID();
    mockSession(sessionId, workspace);
    notices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    registry = new RunRegistry();
    manager = new TaskManager();
    manager.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: vi.fn() });
    center = new SessionCommandCenter(manager, {
      projectTerminalResult: async () => undefined,
      wakeForegroundBrain: async () => undefined,
    });
    results = [];
    unobserve = manager.observeAgentEvents((eventSessionId, event: AgentEvent) => {
      if (event.type === 'tool_call_end' && event.data.toolCallId === CALL_ID) results.push(event.data);
      // An approval card for the delete is the user's "allow": what is checked is the program's own outcome.
      if (event.type === 'permission_request' && event.data?.id) {
        const requestId = event.data.id;
        setTimeout(() => manager.handlePermissionResponse(eventSessionId, requestId, 'allow'), 0);
      }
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
  });

  /**
   * Answers by what the request holds, not by call order: helper requests without tools (the Bash
   * tool's own one-line description, generated while the command runs) get a neutral line and never
   * consume the scripted delete or the final reply.
   */
  function scriptModel(command: string, final: () => Promise<ModelResponse>, gate?: Promise<void>) {
    return vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages, tools) => {
      if (!tools?.length) return { type: 'text', content: 'Delete the cache folder', finishReason: 'stop' };
      if (JSON.stringify(messages).includes(CALL_ID)) return final();
      await gate;
      return {
        type: 'tool_use',
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [{ id: CALL_ID, name: 'Bash', arguments: { command, description: 'Delete the old cache folder' } }],
      };
    });
  }

  function expectProgramReportedFailure(diagnostic: RegExp, success: boolean): void {
    expect(results).toHaveLength(1);
    expect(results[0]?.success).toBe(success);
    expect(`${results[0]?.output ?? ''}\n${results[0]?.error ?? ''}`).toMatch(diagnostic);
  }

  async function runDelegated(command: string, final: () => Promise<ModelResponse>, parentRunId?: string) {
    scriptModel(command, final);
    const spawned = await center.spawn({
      sessionId,
      title: '帮我清理一下旧报表缓存',
      shortName: '清理缓存',
      laneKey: randomUUID(),
      submissionKey: randomUUID(),
      prompt: PROMPT,
      workspaceScope: createWorkspaceScope('cache-project', [{
        sourceId: 'cache-root', path: workspace, role: 'primary', access: 'read_write',
      }]),
      ...(parentRunId ? { parentRunId, parentTurnId: `turn-${parentRunId}` } : {}),
    });
    expect(spawned.outcome).toBe('started');
    await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(0), { timeout: 10_000 });
    await manager.whenAgentEventsSettled(sessionId);
    const [task] = center.list(sessionId);
    return { task, row: getBackgroundTaskLedger().getTask(task.id) };
  }

  async function runDesktopInBackground(command: string, final: () => Promise<ModelResponse>) {
    const moved = Promise.withResolvers<void>();
    const inference = scriptModel(command, final, moved.promise);
    // The desktop session's folder, as the workspace picker sets it (the run's shell starts there).
    manager.getOrCreateCurrentOrchestrator(sessionId)?.setWorkingDirectory(workspace);
    const launched = manager.startTask(sessionId, PROMPT, undefined, { mode: 'normal', disableAutoAgent: true });
    await vi.waitFor(() => expect(inference).toHaveBeenCalled(), { timeout: 10_000 });
    expect(await background.moveToBackground(sessionId)).toBe(true);
    moved.resolve();
    await launched;
    await manager.whenAgentEventsSettled(sessionId);
    await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).not.toBe('running'), { timeout: 10_000 });
    return background.getAllTasks().find((row) => row.sessionId === sessionId);
  }

  // macOS: `unlink: old-report-cache-dir: is a directory`; GNU: `unlink: cannot unlink 'old-report-cache-dir': Is a directory`.
  const unlinkFailure = /unlink: (?:cannot unlink '?)?old-report-cache-dir'?: [Ii]s a directory/;
  // macOS: `rmdir: old-report-cache-dir: Directory not empty`; GNU: `rmdir: failed to remove 'old-report-cache-dir': Directory not empty`.
  const rmdirFailure = /rmdir: (?:failed to remove '?)?old-report-cache-dir'?: Directory not empty/;

  it('delegated task: a conditional unlink that ran and failed settles DELETE_INCOMPLETE with that path', async () => {
    const { task, row } = await runDelegated('test -d old-report-cache-dir && unlink old-report-cache-dir', async () => notDeleted);
    expectProgramReportedFailure(unlinkFailure, false);
    expect(existsSync(cacheDir)).toBe(true);
    expect(task).toMatchObject({ status: 'failed', leftoverPaths: [leftover] });
    expect(row).toMatchObject({ status: 'failed', leftoverPaths: [leftover], failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
  });

  it('delegated task: the same failure behind a trailing status echo (exit code masked) settles DELETE_INCOMPLETE', async () => {
    const { task, row } = await runDelegated('test -d old-report-cache-dir && unlink old-report-cache-dir; echo "exit=$?"', async () => notDeleted);
    expectProgramReportedFailure(unlinkFailure, true);
    expect(existsSync(cacheDir)).toBe(true);
    expect(task).toMatchObject({ status: 'failed', leftoverPaths: [leftover] });
    expect(row).toMatchObject({ status: 'failed', leftoverPaths: [leftover], failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } });
  });

  it('delegated task: stays completed when a later step really removed the path', async () => {
    const { task, row } = await runDelegated('test -d old-report-cache-dir && unlink old-report-cache-dir; echo "exit=$?"', async () => {
      await rm(cacheDir, { recursive: true, force: true });
      return deleted;
    });
    expectProgramReportedFailure(unlinkFailure, true);
    expect(existsSync(cacheDir)).toBe(false);
    expect(task.status).toBe('completed');
    expect(task.leftoverPaths).toBeUndefined();
    expect(row?.status).toBe('completed');
  });

  it('delegated task: a conditional delete whose branch did not run stays completed', async () => {
    const { task, row } = await runDelegated('test -d old-report-cache-dir || rmdir old-report-cache-dir; echo "exit=$?"', async () => deleted);
    expect(results).toHaveLength(1);
    expect(`${results[0]?.output ?? ''}${results[0]?.error ?? ''}`).not.toMatch(/rmdir:/);
    expect(existsSync(cacheDir)).toBe(true);
    expect(task.status).toBe('completed');
    expect(task.leftoverPaths).toBeUndefined();
    expect(row?.status).toBe('completed');
  });

  it.each([false, true])('delegated task: a real Node rmdir behind a conditional chdir fails its background parent without naming a folder, removed later=%s', async (removed) => {
    // CLEAN_SUB is unset: Node really tried ./old-report-cache-dir; sub/old-report-cache-dir is unrelated.
    const namesake = join(workspace, 'sub', 'old-report-cache-dir');
    await mkdir(namesake, { recursive: true });
    await writeFile(join(namesake, 'keep.csv'), 'keep\n');
    const parentRunId = registry.start({ sessionId, workspace }).context.runId;
    expect(await background.moveToBackground(sessionId)).toBe(true);
    const { task } = await runDelegated(
      `node -e "if (process.env.CLEAN_SUB) process.chdir('sub'); require('fs').rmdirSync('old-report-cache-dir')"; echo "exit=$?"`,
      async () => {
        if (!removed) return notDeleted;
        await rm(cacheDir, { recursive: true });
        return deleted;
      },
      parentRunId,
    );
    await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map(), parentRunId);
    registry.unregister(parentRunId);
    expectProgramReportedFailure(/ENOTEMPTY: directory not empty, rmdir 'old-report-cache-dir'/, true);
    expect(existsSync(join(namesake, 'keep.csv'))).toBe(true);
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    if (removed) {
      expect(task).toMatchObject({ status: 'completed' });
      expect(row?.status).toBe('completed');
      return;
    }
    expect(existsSync(cacheDir)).toBe(true);
    expect(task).toMatchObject({ status: 'failed', leftoverPaths: [] });
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [] });
  });

  it.each([false, true])('delegated task: a real Node rmdir in a folder set by a variable settles child and parent by that folder, removed later=%s', async (removed) => {
    // Node really tried sub/old-report-cache-dir; the workspace folder of that name is unrelated.
    const target = join(workspace, 'sub', 'old-report-cache-dir');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'report.csv'), 'old\n');
    const parentRunId = registry.start({ sessionId, workspace }).context.runId;
    expect(await background.moveToBackground(sessionId)).toBe(true);
    const { task } = await runDelegated(
      `node -e "const dir = 'sub'; process.chdir(dir); require('fs').rmdirSync('old-report-cache-dir')"; echo "exit=$?"`,
      async () => {
        await rm(removed ? target : cacheDir, { recursive: true });
        return removed ? deleted : notDeleted;
      },
      parentRunId,
    );
    await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map(), parentRunId);
    registry.unregister(parentRunId);
    expectProgramReportedFailure(/ENOTEMPTY: directory not empty, rmdir 'old-report-cache-dir'/, true);
    expect([existsSync(cacheDir), existsSync(target)]).toEqual([removed, !removed]);
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    if (removed) {
      expect(task).toMatchObject({ status: 'completed' });
      expect(row?.status).toBe('completed');
      return;
    }
    expect(task).toMatchObject({ status: 'failed', leftoverPaths: [] });
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [] });
  });

  it('desktop run moved to background: an rmdir that failed settles DELETE_INCOMPLETE at the terminal entry', async () => {
    const row = await runDesktopInBackground('rmdir old-report-cache-dir; echo "exit=$?"', async () => notDeleted);
    expectProgramReportedFailure(rmdirFailure, true);
    expect(existsSync(cacheDir)).toBe(true);
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [leftover] });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  it('desktop run moved to background: stays completed when a later step really removed the path', async () => {
    const row = await runDesktopInBackground('rmdir old-report-cache-dir; echo "exit=$?"', async () => {
      await rm(cacheDir, { recursive: true, force: true });
      return deleted;
    });
    expectProgramReportedFailure(rmdirFailure, true);
    expect(existsSync(cacheDir)).toBe(false);
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  });
});

describe('a web run moved to background whose delete program reported a failure', () => {
  const background = getBackgroundTaskManager();
  let registry: RunRegistry;
  let sessionId: string;
  let workspace: string;
  let cache: string;
  let nested: string;
  let unrelated: string;
  let notices: MockInstance<typeof notificationService.notifyTaskComplete>;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-failed-delete-web-'));
    cache = join(workspace, 'cache.json');
    nested = join(workspace, 'nested', 'deep', 'old-report-cache.tmp');
    unrelated = join(workspace, 'nested', 'deep', 'keep-report.tmp');
    await mkdir(join(workspace, 'nested', 'deep'), { recursive: true });
    await writeFile(cache, '{"rows":1}\n');
    await writeFile(nested, 'cache\n');
    await writeFile(unrelated, 'keep\n');
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    sessionId = randomUUID();
    mockSession(sessionId, workspace);
    notices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    registry = new RunRegistry();
  });

  afterEach(async () => {
    registry.clear();
    background.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  /** The loop records the Bash call, reports its result, then ends after the session went to background. */
  async function runWeb(command: string, result: Omit<ToolResult, 'toolCallId'>, beforeEnd?: () => Promise<void>, selfReport?: string,
    retry?: Omit<ToolResult, 'toolCallId'>) {
    const backgrounded = Promise.withResolvers<void>();
    const call: ToolCall = { id: CALL_ID, name: 'Bash', arguments: { command } };
    vi.mocked(createAgentLoop).mockImplementation((_config, onEvent, messages) => ({
      run: async () => {
        const assistant: Message = { id: randomUUID(), role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [call] };
        messages?.push(assistant);
        onEvent({ type: 'message', data: assistant });
        onEvent({ type: 'tool_call_end', data: { toolCallId: CALL_ID, ...result } });
        if (retry) {
          const again: Message = { ...assistant, id: randomUUID(), toolCalls: [{ ...call, id: `${CALL_ID}-retry` }] };
          messages?.push(again);
          onEvent({ type: 'message', data: again });
          onEvent({ type: 'tool_call_end', data: { toolCallId: `${CALL_ID}-retry`, ...retry } });
        }
        await backgrounded.promise;
        await beforeEnd?.();
        if (selfReport) {
          const reply: Message = { id: randomUUID(), role: 'assistant', content: selfReport, timestamp: Date.now() };
          messages?.push(reply);
          onEvent({ type: 'message', data: reply });
        }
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
      body: JSON.stringify({ sessionId, prompt: PROMPT, project: workspace }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));
    try {
      await vi.waitFor(() => expect(createAgentLoop).toHaveBeenCalled(), { timeout: 10_000 });
      expect(await background.moveToBackground(sessionId)).toBe(true);
      backgrounded.resolve();
      expect(await response).toMatchObject({ status: 200, body: expect.stringContaining('event: agent_complete') });
      await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).not.toBe('running'), { timeout: 10_000 });
      return background.getAllTasks().find((row) => row.sessionId === sessionId);
    } finally {
      backgrounded.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await response.catch(() => undefined);
    }
  }

  const failedCommand = (stderr: string) => ({ success: false, error: `Command failed with exit code 1\n[stderr]: ${stderr}` });
  const maskedCommand = (stdout: string, stderr: string) => ({ success: true, output: `[cwd: ${workspace}]\n${stdout}\n[stderr]: ${stderr}` });
  const completedCommand = (stdout: string) => ({ success: true, output: `[cwd: ${workspace}]\n${stdout}` });

  async function expectIncomplete(row: Awaited<ReturnType<typeof runWeb>>, leftover: string): Promise<void> {
    expect(existsSync(leftover)).toBe(true);
    // The run's folder is recorded in canonical form (macOS: /var → /private/var).
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE, leftoverPaths: [realpathSync(leftover)] });
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  }

  function expectCompleted(row: Awaited<ReturnType<typeof runWeb>>): void {
    expect(row?.status).toBe('completed');
    expect(row?.leftoverPaths).toBeUndefined();
  }

  it('BSD unlink refused with a nonzero exit settles DELETE_INCOMPLETE with the existing cache file', async () => {
    const row = await runWeb('test -f cache.json && unlink cache.json',
      failedCommand('unlink: cache.json: Permission denied'));
    await expectIncomplete(row, cache);
  });

  it('GNU unlink refused behind a trailing status echo settles DELETE_INCOMPLETE with the existing cache file', async () => {
    const row = await runWeb('test -f cache.json && unlink cache.json; echo "exit=$?"',
      maskedCommand('exit=1', "unlink: cannot unlink 'cache.json': Permission denied"));
    await expectIncomplete(row, cache);
  });

  it('GNU find -delete (UTF-8 quotes) settles DELETE_INCOMPLETE with only the file find failed on', async () => {
    const row = await runWeb("find . -name 'old-report-cache.tmp' -delete",
      failedCommand('find: cannot delete ‘./nested/deep/old-report-cache.tmp’: Permission denied'));
    await expectIncomplete(row, nested);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('BSD find -delete with the exit code masked settles DELETE_INCOMPLETE with only the file find failed on', async () => {
    const row = await runWeb(`find . -name 'old-report-cache.tmp' -delete; echo "exit=$?"`,
      maskedCommand('exit=0', 'find: -delete: unlink(./nested/deep/old-report-cache.tmp): Permission denied'));
    await expectIncomplete(row, nested);
  });

  it('rm with long options after a literal cd resolves the reported path inside that directory', async () => {
    const row = await runWeb('cd nested/deep && rm --recursive --force old-report-cache.tmp; echo "exit=$?"',
      maskedCommand('exit=1', 'rm: old-report-cache.tmp: Operation not permitted'));
    await expectIncomplete(row, nested);
  });

  it('stays completed when a later step really removed the file the program reported', async () => {
    const row = await runWeb('test -f cache.json && unlink cache.json; echo "exit=$?"',
      maskedCommand('exit=1', "unlink: cannot unlink 'cache.json': Permission denied"),
      async () => rm(cache, { force: true }));
    expect(existsSync(cache)).toBe(false);
    expectCompleted(row);
  });

  it('stays completed when the conditional delete was skipped (non-empty cache kept)', async () => {
    const row = await runWeb('test -s cache.json || rm -f cache.json; echo "exit=$?"', completedCommand('exit=0'));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when an inline script only printed a delete call as text', async () => {
    const row = await runWeb(`python3 -c "print('os.unlink(\\"cache.json\\")')"`, completedCommand('os.unlink("cache.json")'));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when a subshell cd deleted its own target and an unrelated same-named file exists', async () => {
    await mkdir(join(workspace, 'sub'));
    await writeFile(join(workspace, 'sub', 'b'), 'unrelated\n');
    const row = await runWeb("bash -c 'cd sub && unlink a'; unlink b", completedCommand(''));
    expect(existsSync(join(workspace, 'sub', 'b'))).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when find -P kept a symlink it was not asked to follow', async () => {
    const link = join(workspace, 'cache-link');
    await symlink(cache, link);
    const row = await runWeb('find -P cache-link -type f -delete', completedCommand(''));
    expect(existsSync(link)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when the program only reported a missing path and a same-named file sits elsewhere', async () => {
    await writeFile(join(workspace, 'old-report-cache.tmp'), 'unrelated\n');
    const row = await runWeb('cd nested && rm old-report-cache.tmp; echo "exit=$?"',
      maskedCommand('exit=1', 'rm: old-report-cache.tmp: No such file or directory'));
    expectCompleted(row);
  });

  it('stays completed when a command that runs no delete program prints an old delete failure', async () => {
    // `rm` appears in the command only as part of a file name; no rm runs.
    const row = await runWeb('cat rm.log', completedCommand('rm: cache.json: Permission denied'));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('a cd before the failing delete names the file in that folder even when the same name sits in the workspace', async () => {
    const reportsCache = join(workspace, 'reports', 'cache.json');
    await mkdir(join(workspace, 'reports'));
    await writeFile(reportsCache, '{"rows":2}\n');
    const row = await runWeb('cd reports && unlink cache.json',
      failedCommand('unlink: cache.json: Operation not permitted'));
    await expectIncomplete(row, reportsCache);
    expect(existsSync(cache)).toBe(true);
  });

  it('stays completed when only the file in the cd folder was later removed and the workspace one is untouched', async () => {
    const reportsCache = join(workspace, 'reports', 'cache.json');
    await mkdir(join(workspace, 'reports'));
    await writeFile(reportsCache, '{"rows":2}\n');
    const row = await runWeb('cd reports && unlink cache.json',
      failedCommand('unlink: cache.json: Operation not permitted'),
      async () => rm(reportsCache, { force: true }));
    expect(existsSync(reportsCache)).toBe(false);
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('an inline Python delete refused behind a trailing status echo settles DELETE_INCOMPLETE with the file it names', async () => {
    const row = await runWeb(`python3 -c "import os; os.unlink('cache.json')"; echo "exit=$?"`, maskedCommand('exit=1', [
      'Traceback (most recent call last):',
      '  File "<string>", line 1, in <module>',
      "PermissionError: [Errno 1] Operation not permitted: 'cache.json'",
    ].join('\n')));
    await expectIncomplete(row, cache);
  });

  it('an inline Node delete refused behind a trailing status echo settles DELETE_INCOMPLETE with the file it names', async () => {
    const row = await runWeb(`node -e "require('fs').unlinkSync('cache.json')"; echo "exit=$?"`, maskedCommand('exit=1', [
      'node:fs:1218',
      '  binding.unlink(getValidatedPath(path));',
      '          ^',
      '',
      "Error: EPERM: operation not permitted, unlink 'cache.json'",
      '    at Object.unlinkSync (node:fs:1218:11)',
      "  syscall: 'unlink',",
      "  path: 'cache.json'",
    ].join('\n')));
    await expectIncomplete(row, cache);
  });

  it.each([
    ['open', 'python3', (name: string) => `python3 -c "import os; os.unlink('${name}')"; echo "exit=$?"`,
      (name: string) => `PermissionError: [Errno 1] Operation not permitted: '${name}'`],
    ['copy', 'node', (name: string) => `node -e "require('fs').rmSync('${name}')"; echo "exit=$?"`,
      (name: string) => `Error: EPERM: operation not permitted, unlink '${name}'`],
  ])('a masked inline delete of a file named like "%s" (%s) is recorded like any other', async (word, _runtime, command, line) => {
    const name = `old-report-cache-${word}.tmp`;
    const target = join(workspace, name);
    await writeFile(target, 'cache\n');
    const row = await runWeb(command(name), maskedCommand('exit=1', line(name)));
    await expectIncomplete(row, target);
  });

  it('stays completed when a later step removed the file a masked inline Python delete could not', async () => {
    const row = await runWeb(`python3 -c "import os; os.unlink('cache.json')"; echo "exit=$?"`,
      maskedCommand('exit=1', "PermissionError: [Errno 1] Operation not permitted: 'cache.json'"),
      async () => rm(cache, { force: true }));
    expect(existsSync(cache)).toBe(false);
    expectCompleted(row);
  });

  it.each([
    ['a Python comment', `python3 -c 'print(1) # os.unlink("cache.json")'`, '1'],
    ['a Node template string', 'node -e \'console.log(`fs.unlinkSync("cache.json")`)\'', 'fs.unlinkSync("cache.json")'],
    ['Node comments', `node -e '/* fs.unlinkSync("cache.json") */ // fs.rmSync("cache.json")'`, ''],
    ['a Python delete that then rebuilt the file', `python3 -c "import os; os.unlink('cache.json'); open('cache.json', 'w').write('{}')"`, ''],
  ])('stays completed when an inline script only had %s', async (_shape, command, stdout) => {
    const row = await runWeb(command, completedCommand(stdout));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when an inline Python delete worked and only an unrelated write was refused', async () => {
    const row = await runWeb(`python3 -c "import os; os.unlink('obsolete.tmp'); open('cache.json', 'w').write('{}')"`,
      failedCommand("PermissionError: [Errno 13] Permission denied: 'cache.json'"));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when a printed log names another file than the one the delete was given', async () => {
    const keep = join(workspace, 'keep.tmp');
    await writeFile(keep, 'keep\n');
    const row = await runWeb('cat cleanup.log; unlink obsolete.tmp', completedCommand('unlink: keep.tmp: Permission denied'));
    expect(existsSync(keep)).toBe(true);
    expectCompleted(row);
  });

  it.each([
    ['behind a condition', 'test -f flag && cd sub; rmdir cache; rm -rf cache'],
    ['in a pipeline', 'cd sub | true; rmdir cache; rm -rf cache'],
  ])('stays completed when a cd %s may not have moved the delete and the other folder has that name', async (_shape, command) => {
    // The cd did not take effect: rmdir failed on ./cache, rm -rf then removed it; sub/cache is unrelated.
    await mkdir(join(workspace, 'sub', 'cache'), { recursive: true });
    await writeFile(join(workspace, 'sub', 'cache', 'keep.csv'), 'keep\n');
    const row = await runWeb(command, completedCommand('\n[stderr]: rmdir: cache: Directory not empty'));
    expect(existsSync(join(workspace, 'sub', 'cache'))).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when the failed folder was removed later in the same command and the workspace has one of that name', async () => {
    // `cd sub && rmdir cache; rm -rf cache`: rmdir reported sub/cache, then rm -rf removed it (still inside sub).
    await mkdir(join(workspace, 'cache'));
    await mkdir(join(workspace, 'sub'));
    const row = await runWeb('cd sub && rmdir cache; rm -rf cache', completedCommand('\n[stderr]: rmdir: cache: Directory not empty'));
    expect(existsSync(join(workspace, 'cache'))).toBe(true);
    expectCompleted(row);
  });

  // A quoted name is the file itself: its brackets are no pattern, and a "cd" inside it changes no folder.
  // The refusal is stubbed because CI runs as root, where a chmod would not refuse the unlink.
  const blocked = { success: false, error: 'Denied: 危险命令', metadata: { executionStarted: false } };
  const bracket = 'report[1].csv';
  const sibling = 'report1.csv';
  it.each([
    ['2>/dev/null', false], ['2>/dev/null', true], ['3>&2', false], ['3>&2', true],
  ] as const)('self-report not deleted: redirected rm report.csv %s, later removal=%s', async (redirect, removed) => {
    const target = join(workspace, 'report.csv');
    await writeFile(target, 'old');
    await writeFile(join(workspace, '2'), 'keep');
    await writeFile(join(workspace, '3'), 'keep');
    const row = await runWeb(`rm report.csv ${redirect}`, blocked, removed ? () => rm(target) : undefined, '没删掉，文件还在原处。');
    expect(existsSync(join(workspace, '2'))).toBe(true);
    if (removed) {
      expect(existsSync(target)).toBe(false);
      expectCompleted(row);
    } else {
      await expectIncomplete(row, target);
      expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBe('report.csv');
    }
  });

  it.each([false, true])('self-report not deleted: redirected quoted spreadsheet, later removal=%s', async (removed) => {
    const name = '~$预算[1].xlsx';
    const target = join(workspace, name);
    await writeFile(target, 'old');
    const row = await runWeb("rm '~$预算[1].xlsx' 2>/dev/null", blocked, removed ? () => rm(target) : undefined, '没删掉，文件还在原处。');
    expect(existsSync(target)).toBe(!removed);
    if (removed) {
      expectCompleted(row);
    } else {
      await expectIncomplete(row, target);
      expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBe(name);
    }
  });

  it('redirected rm excludes expansions even when their spellings exist on disk', async () => {
    for (const name of [bracket, '$cache', '~', '{a,b}', 'err.log']) await writeFile(join(workspace, name), 'keep');
    const row = await runWeb(`rm 'report[1].csv' "$cache" ~ {a,b} 2>err.log`, blocked);
    await expectIncomplete(row, join(workspace, bracket));
    expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBe(bracket);
  });

  const redirected = [
    "rm 'report[1].csv' 2>/dev/null",
    "rm 'report[1].csv' 2>&1",
    "rm 'report[1].csv' >/dev/null 2>&1",
    "rm 'report[1].csv' &>/dev/null",
    "rm 'report[1].csv' 2>err.log",
    "rm 2>err.log 'report[1].csv'",
    "rm 2>report[1].csv 'report[1].csv' report[2].csv",
    "rm 'report[1].csv' <err.log",
  ];
  it.each(redirected)('self-report not deleted: redirected %s retries only the literal file', async (command) => {
    const target = join(workspace, bracket);
    const keep = [sibling, 'report[2].csv', 'err.log', '1', '2'].map(name => join(workspace, name));
    await writeFile(target, 'old');
    for (const file of keep) await writeFile(file, 'keep');
    const row = await runWeb(command, blocked, undefined, '没删掉，文件还在原处。');
    for (const file of keep) expect(existsSync(file)).toBe(true);
    await expectIncomplete(row, target);
    expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBe(bracket);
  });

  it.each(redirected)('later removal after redirected %s leaves the sibling alone', async (command) => {
    const target = join(workspace, bracket);
    await writeFile(target, 'old');
    await writeFile(join(workspace, sibling), 'keep');
    await writeFile(join(workspace, 'err.log'), 'keep');
    const row = await runWeb(command, blocked, () => rm(target), '没删掉，文件还在原处。');
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(workspace, sibling))).toBe(true);
    expect(existsSync(join(workspace, 'err.log'))).toBe(true);
    expectCompleted(row);
  });

  const attempts: [string, Omit<ToolResult, 'toolCallId'>, string?][] = [
    ["rm 'report[1].csv'", { success: false, error: blocked.error }],
    ['rm "report[1].csv"', blocked],
    ["rm 'report[1].csv' && ls", blocked],
    ["rm 'report[1].csv' && rm 'report1.csv'", blocked],
    ['rm report\\[1\\].csv', blocked],
    ['unlink "report[1]"*.csv', failedCommand('unlink: report[1].csv: Permission denied')],
    ["unlink 'report[1]'?.csv", failedCommand('unlink: report[1]a.csv: Permission denied'), 'report[1]a.csv'],
  ];
  it.each(attempts)('self-report not deleted: %s names only its surviving operand', async (command, result, name = bracket) => {
    const target = join(workspace, name);
    await writeFile(target, 'old');
    await writeFile(join(workspace, sibling), 'keep');
    const row = await runWeb(command, result, undefined, '没删掉，文件还在原处。');
    await expectIncomplete(row, target);
    expect(existsSync(join(workspace, sibling))).toBe(true);
  });

  it.each(attempts)('later removal after %s leaves the sibling alone', async (command, result, name = bracket) => {
    const target = join(workspace, name);
    await writeFile(target, 'old');
    await writeFile(join(workspace, sibling), 'keep');
    const row = await runWeb(command, result, () => rm(target));
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(workspace, sibling))).toBe(true);
    expectCompleted(row);
  });

  it('a skipped conditional bracket delete after a false condition stays untracked', async () => {
    await writeFile(join(workspace, bracket), 'keep');
    expectCompleted(await runWeb("false && rm 'report[1].csv'", failedCommand('')));
  });

  it('a mixed glob rejects a diagnostic for the unbracketed sibling', async () => {
    await writeFile(join(workspace, sibling), 'keep');
    expectCompleted(await runWeb('cat log; unlink "report[1]"*.csv', completedCommand('unlink: report1.csv: Permission denied')));
  });

  const conditional = "import os\nif os.path.exists('marker'): os.chdir('sub')\nos.unlink('cache.json')";
  const pythonFailure = failedCommand("PermissionError: [Errno 13] Permission denied: 'cache.json'");
  it.each([
    [false, false], [true, false], [false, true], [true, true],
  ])('self-report not deleted: conditional chdir marker=%s heredoc=%s never guesses a namesake', async (taken, heredoc) => {
    await mkdir(join(workspace, 'sub'));
    await writeFile(join(workspace, 'sub', 'cache.json'), 'other');
    if (taken) await writeFile(join(workspace, 'marker'), '');
    const command = heredoc ? `python3 - <<'PY'\n${conditional}\nPY` : `python3 -c "${conditional}"`;
    const row = await runWeb(command, pythonFailure, undefined, '没删掉，文件还在原处。');
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
    expect(row?.leftoverPaths ?? []).toEqual([]);
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  it.each([false, true])('later removal after conditional chdir marker=%s leaves the other file alone', async (taken) => {
    const other = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(other, 'other');
    if (taken) await writeFile(join(workspace, 'marker'), '');
    const target = taken ? other : cache;
    const row = await runWeb(`python3 -c "${conditional}"`, pythonFailure, () => rm(target));
    expect(existsSync(target)).toBe(false);
    expect(existsSync(taken ? cache : other)).toBe(true);
    expectCompleted(row);
  });

  // Node: the folder change is certain only when it is the script's first action (module loads and prints aside).
  const nodeFailure = maskedCommand('exit=1', "Error: EPERM: operation not permitted, unlink 'cache.json'");
  const nodeScript = (script: string) => `node -e "${script}"; echo "exit=$?"`;
  const nodeDelete = "require('fs').unlinkSync('cache.json')";
  const uncertainNodeScripts = [
    ['an if', `if (process.env.CLEAN_SUB) process.chdir('sub'); ${nodeDelete}`],
    ['an if on its own line', `if (process.env.CLEAN_SUB)\n  process.chdir('sub')\n${nodeDelete}`],
    ['an if block', `if (process.env.CLEAN_SUB) { console.log('sub'); process.chdir('sub'); } ${nodeDelete}`],
    ['a short circuit', `process.env.CLEAN_SUB && process.chdir('sub'); ${nodeDelete}`],
    ['a ternary', `process.env.CLEAN_SUB ? process.chdir('sub') : 0; ${nodeDelete}`],
    ['a try block', `try { process.chdir('sub') } catch {} ${nodeDelete}`],
    ['a function that may not be called', `const enter = () => process.chdir('sub'); ${nodeDelete}`],
    ['a function that discards its value', `const enter = () => void process.chdir('sub'); ${nodeDelete}`],
    ['both branches of an if', `if (process.env.CLEAN_SUB) process.chdir('sub'); else process.chdir('nested'); ${nodeDelete}`],
  ];
  it.each(uncertainNodeScripts)('self-report not deleted: a Node chdir behind %s never offers a namesake for retry', async (_shape, script) => {
    // The condition was false: the refused file is <workspace>/cache.json and sub/cache.json is unrelated.
    const namesake = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(namesake, 'other');
    const row = await runWeb(nodeScript(script), nodeFailure, undefined, '没删掉，文件还在原处。');
    expect(existsSync(cache) && existsSync(namesake)).toBe(true);
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
    expect(row?.leftoverPaths ?? []).toEqual([]);
    expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBeUndefined();
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  it.each(uncertainNodeScripts)('stays completed when the file refused after a Node chdir behind %s is removed later', async (_shape, script) => {
    const namesake = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(namesake, 'other');
    const row = await runWeb(nodeScript(script), nodeFailure, () => rm(cache));
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(namesake)).toBe(true);
    expectCompleted(row);
  });

  it.each([
    ['module loads on the same line', "const fs = require('fs'), path = require('path'); process.chdir('sub'); fs.unlinkSync('cache.json')"],
    ['module loads without semicolons', "const { unlinkSync } = require('fs')\nprocess.chdir('sub')\nunlinkSync('cache.json')"],
    ['a print', `console.log('cleaning'); process.chdir('sub'); ${nodeDelete}`],
    ['a later condition', `process.chdir('sub'); if (!process.env.KEEP) ${nodeDelete}`],
  ])('a Node chdir that always runs after %s still names the refused file for retry', async (_shape, script) => {
    const target = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(target, 'old');
    const row = await runWeb(nodeScript(script), nodeFailure, undefined, '没删掉，文件还在原处。');
    expect(existsSync(cache)).toBe(true);
    await expectIncomplete(row, target);
    expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBe('sub/cache.json');
  });

  // A failure the script itself reported is never dropped, even when nobody can say which folder it ran in.
  const computedFolders = [
    ['a Node constant', nodeScript(`const dir = 'archive'; process.chdir(dir); ${nodeDelete}`), nodeFailure],
    ['a Node argument', `node -e "process.chdir(process.argv[1]); ${nodeDelete}" archive; echo "exit=$?"`, nodeFailure],
    ['a joined Node path', nodeScript(`process.chdir(require('path').join('nested', '..', 'archive')); ${nodeDelete}`), nodeFailure],
    ['a Node script on stdin', `node - <<'JS'\nconst dir = 'archive'\nprocess.chdir(dir)\n${nodeDelete}\nJS\necho "exit=$?"`, nodeFailure],
    ['a Node change after the delete', nodeScript(`${nodeDelete.replace('cache.json', 'archive/cache.json')}; process.chdir('nested')`),
      maskedCommand('exit=1', "Error: EPERM: operation not permitted, unlink 'archive/cache.json'")],
    ['a Python variable', `python3 -c "import os; d = 'archive'; os.chdir(d); os.unlink('cache.json')"`, pythonFailure],
    ['several Python changes', `python3 -c "import os; os.chdir('nested'); os.chdir('../archive'); os.unlink('cache.json')"`, pythonFailure],
    ['a Python script on stdin with a trailing echo', `python3 - <<'PY'; echo "exit=$?"\nimport os\nd = 'archive'\nos.chdir(d)\nos.unlink('cache.json')\nPY`,
      maskedCommand('exit=1', "PermissionError: [Errno 1] Operation not permitted: 'cache.json'")],
  ] as const;
  it.each(computedFolders)('self-report not deleted: a delete in a folder set by %s fails without naming a file', async (_shape, command, result) => {
    const target = join(workspace, 'archive', 'cache.json');
    await mkdir(join(workspace, 'archive'));
    await writeFile(target, 'old');
    const row = await runWeb(command, result, undefined, '没删掉，文件还在原处。');
    expect(existsSync(target) && existsSync(cache)).toBe(true);
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
    expect(row?.leftoverPaths ?? []).toEqual([]);
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  it.each(computedFolders)('stays completed when the file in the folder set by %s is removed later and its namesake stays', async (_shape, command, result) => {
    const target = join(workspace, 'archive', 'cache.json');
    await mkdir(join(workspace, 'archive'));
    await writeFile(target, 'old');
    const row = await runWeb(command, result, () => rm(target));
    expect(existsSync(target)).toBe(false);
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  async function expectUnnamedIncomplete(row: Awaited<ReturnType<typeof runWeb>>): Promise<void> {
    expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
    expect(row?.leftoverPaths ?? []).toEqual([]);
    expect(deleteIncompleteRetryTargets(row?.leftoverPaths, workspace)).toBeUndefined();
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(notices.mock.calls[0]?.[0]).toMatchObject({ succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE });
  }

  it.each([
    ...computedFolders,
    ['a declared Node path', nodeScript(`const path = require('path'); const dir = path.resolve('archive'); process.chdir(dir); ${nodeDelete}`), nodeFailure],
    ['a shell variable', 'DIR=archive; cd "$DIR" && unlink cache.json', failedCommand('unlink: cache.json: Permission denied')],
  ] as const)('self-report not deleted: only the workspace namesake of a delete in a folder set by %s disappears', async (_shape, command, result) => {
    const target = join(workspace, 'archive', 'cache.json');
    await mkdir(join(workspace, 'archive'));
    await writeFile(target, 'old');
    const row = await runWeb(command, result, () => rm(cache), '没删掉，文件还在原处。');
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(target)).toBe(true);
    await expectUnnamedIncomplete(row);
  });

  it.each([
    ['a declared Node path', nodeScript(`const path = require('path'); const dir = path.resolve('archive'); process.chdir(dir); ${nodeDelete}`), nodeFailure],
    ['a shell variable', 'DIR=archive; cd "$DIR" && unlink cache.json', failedCommand('unlink: cache.json: Permission denied')],
  ] as const)('stays completed when the refused file in a folder set by %s is removed later', async (_shape, command, result) => {
    const target = join(workspace, 'archive', 'cache.json');
    await mkdir(join(workspace, 'archive'));
    await writeFile(target, 'old');
    const row = await runWeb(command, result, () => rm(target));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  // The condition held: the refused file is sub/cache.json, and its read-only folder is the proof left on disk.
  it.each([
    ['Python', `python3 -c "${conditional}"`, pythonFailure],
    ['Node', nodeScript(uncertainNodeScripts[0][1]), nodeFailure],
  ].flatMap(([runtime, command, result]) => [false, true].map((recovered) => [runtime, recovered, command, result] as const)))(
    'a conditional %s chdir settles by the file whose folder refuses deletes, that file removed later=%s', async (_runtime, recovered, command, result) => {
      const folder = join(workspace, 'sub');
      const target = join(folder, 'cache.json');
      await mkdir(folder);
      await writeFile(target, 'old');
      await writeFile(join(workspace, 'marker'), '');
      await chmod(folder, 0o555);
      try {
        const row = await runWeb(command as string, result as typeof nodeFailure, async () => {
          if (!recovered) return rm(cache);
          await chmod(folder, 0o755);
          await rm(target);
        });
        expect([existsSync(cache), existsSync(target)]).toEqual(recovered ? [true, false] : [false, true]);
        if (recovered) expectCompleted(row);
        else await expectUnnamedIncomplete(row);
      } finally {
        await chmod(folder, 0o755);
      }
    });

  // Only `&&` proves that the opening cd worked; after `;`, a new line or `||` the delete runs either way.
  const looseCds = [
    ['a semicolon', 'cd reports; unlink cache.json'],
    ['a new line', 'cd reports\nunlink cache.json'],
    ['a list of its own', 'cd reports && true; unlink cache.json'],
    ['a fallback', 'cd reports || true; unlink cache.json'],
    ['an alternative', 'cd reports && false || unlink cache.json'],
  ];
  const unlinkRefused = 'unlink: cache.json: Operation not permitted';
  const refusedCd = failedCommand(`bash: line 1: cd: reports: Operation not permitted\n${unlinkRefused}`);
  const cdOutcomes = looseCds.flatMap(([shape, command]) => [true, false].flatMap((moved) =>
    (['none', 'refused file', 'namesake'] as const).map((removed) => [shape, moved, removed, command] as const)));
  it.each(cdOutcomes)('a delete after a cd and %s never names a file, cd worked=%s, removed later=%s', async (_shape, moved, removed, command) => {
    const inReports = join(workspace, 'reports', 'cache.json');
    await mkdir(join(workspace, 'reports'));
    await writeFile(inReports, 'old');
    const [refused, namesake] = moved ? [inReports, cache] : [cache, inReports];
    const gone = { none: undefined, 'refused file': refused, namesake }[removed];
    const row = await runWeb(command, moved ? failedCommand(unlinkRefused) : refusedCd, gone ? () => rm(gone) : undefined);
    if (removed === 'refused file') expectCompleted(row);
    else await expectUnnamedIncomplete(row);
  });

  it.each([
    ['repeats the delete outside the chain', 'cd reports && unlink cache.json; unlink cache.json', refusedCd],
    ['hides why the cd failed', 'cd reports 2>/dev/null; unlink cache.json', failedCommand(unlinkRefused)],
    ['moves behind a condition', 'test -d reports && cd reports; unlink cache.json', failedCommand(unlinkRefused)],
  ])('a command that %s fails without naming either file', async (_shape, command, result) => {
    await mkdir(join(workspace, 'reports'));
    await writeFile(join(workspace, 'reports', 'cache.json'), 'keep');
    await expectUnnamedIncomplete(await runWeb(command, result));
  });

  it.each([
    ['a loop', 'cd reports && for f in cache.json; do unlink "$f"; done; echo "exit=$?"'],
    ['a group', 'cd reports && { ls; unlink cache.json; }'],
    ['a longer chain', 'cd reports && ls && unlink cache.json; echo "exit=$?"'],
    ['a nested shell', "cd reports && bash -c 'ls; unlink cache.json'; echo done"],
  ])('a delete that only runs once the cd worked still names its file inside %s', async (_shape, command) => {
    const target = join(workspace, 'reports', 'cache.json');
    await mkdir(join(workspace, 'reports'));
    await writeFile(target, 'old');
    await expectIncomplete(await runWeb(command, maskedCommand('exit=1', unlinkRefused)), target);
  });

  it.each([
    ['a loose cd', 'cd sub; rm cache; rm -rf cache', 'rm: cache: is a directory', 'cache'],
    ['a conditional script', `python3 -c "${conditional.replace('unlink', 'rmdir').replace('cache.json', 'cache')}" || rm -rf cache`,
      "OSError: [Errno 39] Directory not empty: 'cache'", 'sub/cache'],
  ])('stays completed when the same command finished the delete after %s and the other folder has that name', async (_shape, command, line, kept) => {
    await mkdir(join(workspace, kept), { recursive: true });
    await writeFile(join(workspace, kept, 'keep.csv'), 'keep');
    expectCompleted(await runWeb(command, maskedCommand('', line)));
    expect(existsSync(join(workspace, kept, 'keep.csv'))).toBe(true);
  });

  it.each([
    ['never succeeds', undefined, false],
    ['fails again', nodeFailure, false],
    ['ends with another error', maskedCommand('exit=1', "Error: ENOENT: no such file or directory, chdir 'x'"), false],
    ['succeeds', completedCommand('exit=0'), true],
  ] as const)('a delete in a folder nobody named counts as done only when the same command %s', async (_shape, retry, done) => {
    await rm(cache);
    const row = await runWeb(nodeScript(`process.chdir(process.env.REPORT_DIR); ${nodeDelete}`), nodeFailure, undefined, undefined, retry);
    if (done) expectCompleted(row);
    else expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
  });

  it.each([false, true])('a Node loop names the file its own unlink reported, later removal=%s', async (removed) => {
    const row = await runWeb(nodeScript("['cache.json'].forEach((f) => require('fs').unlinkSync(f))"), nodeFailure, removed ? () => rm(cache) : undefined);
    if (removed) expectCompleted(row);
    else await expectIncomplete(row, cache);
  });

  // `link/..` is the parent of the folder the link points to, not the workspace: <workspace>/cache.json is unrelated.
  const detours = [
    ['unlink', 'unlink link/../cache.json', failedCommand('unlink: link/../cache.json: Permission denied')],
    ['unlink after a cd', 'cd link && unlink ../cache.json', failedCommand('unlink: ../cache.json: Permission denied')],
    ['a glob', 'rm link/../*.json', failedCommand('rm: link/../cache.json: Permission denied')],
    ['find', "find link/.. -name 'cache.json' -delete", failedCommand('find: -delete: unlink(link/../cache.json): Permission denied')],
    ['a script', nodeScript("process.chdir('link/..'); require('fs').unlinkSync('cache.json')"), nodeFailure],
    ['a refused rm', 'rm link/../cache.json', blocked],
  ] as const;
  it.each(detours.flatMap(([shape, command, result]) => [false, true].map((removed) => [shape, removed, command, result] as const)))(
    'a delete spelled through a link by %s never names the workspace namesake, later removal=%s', async (_shape, removed, command, result) => {
      const outside = realpathSync(await mkdtemp(join(tmpdir(), 'neo-failed-delete-outside-')));
      try {
        const target = join(outside, 'cache.json');
        await mkdir(join(outside, 'sub'));
        await writeFile(target, 'old');
        await symlink(join(outside, 'sub'), join(workspace, 'link'));
        const row = await runWeb(command, result, removed ? () => rm(target) : undefined);
        expect(existsSync(cache)).toBe(true);
        if (removed) {
          expectCompleted(row);
        } else {
          expect(row).toMatchObject({ status: 'failed', completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE });
          expect(row?.leftoverPaths ?? []).toEqual([]);
        }
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

  it.each([false, true])('self-report not deleted: rm -- keeps a leading dash, later removal=%s', async (removed) => {
    const target = join(workspace, '-report[1].csv');
    const keep = join(workspace, '-report1.csv');
    await writeFile(target, 'old');
    await writeFile(keep, 'keep');
    const row = await runWeb("rm -- '-report[1].csv'", blocked, removed ? () => rm(target) : undefined, '没删掉，文件还在原处。');
    expect(existsSync(keep)).toBe(true);
    if (removed) {
      expect(existsSync(target)).toBe(false);
      expectCompleted(row);
    } else {
      await expectIncomplete(row, target);
    }
  });

  it.each([
    ['for d in */; do rmdir "$d"; done', 'rmdir: nested/: Directory not empty'],
    ['for f in *; do rm "$f"; done', 'rm: nested: Is a directory'],
    ['rm -f *', 'rm: nested: Is a directory'],
    ['find . -type d -exec rmdir {} \\;', 'rmdir: ./nested: Directory not empty'],
    ['find . -type d -delete', 'find: -delete: rmdir(./nested): Directory not empty'],
  ])('bulk cleanup does not offer a retained folder for retry: %s', async (command, diagnostic) => {
    const row = await runWeb(command, failedCommand(diagnostic));
    expect(existsSync(nested)).toBe(true);
    expectCompleted(row);
  });

  it('a literal directory next to a glob remains an explicit target', async () => {
    const row = await runWeb('rmdir nested *.tmp', failedCommand('rmdir: nested: Directory not empty'));
    await expectIncomplete(row, join(workspace, 'nested'));
  });

  it('conditional chdir followed by a successful fallback in the same call leaves no candidates', async () => {
    const row = await runWeb(`python3 -c "${conditional.replace('unlink', 'rmdir').replace('cache.json', 'cache')}" || rm -rf cache`,
      maskedCommand('', "OSError: [Errno 39] Directory not empty: 'cache'"));
    expectCompleted(row);
  });

  const quotedNames = ['report[1].csv', 'report[1.csv', 'report-cd.csv'];

  it.each(quotedNames)('a refused unlink of the quoted file %s settles DELETE_INCOMPLETE with only that file', async (name) => {
    const target = join(workspace, name);
    await writeFile(target, 'old\n');
    await writeFile(join(workspace, 'report1.csv'), 'keep\n');
    const row = await runWeb(`unlink '${name}'`, failedCommand(`unlink: ${name}: Permission denied`), undefined, '没删掉，文件还在原处。');
    await expectIncomplete(row, target);
  });

  it.each(quotedNames)('stays completed when the quoted file %s whose unlink was refused is gone before the task ends', async (name) => {
    const target = join(workspace, name);
    await writeFile(target, 'old\n');
    const row = await runWeb(`unlink '${name}'`, failedCommand(`unlink: ${name}: Permission denied`),
      async () => rm(target, { force: true }));
    expect(existsSync(target)).toBe(false);
    expectCompleted(row);
  });

  it('stays completed when a printed log names report1.csv and the quoted unlink was given report[1].csv', async () => {
    const sibling = join(workspace, 'report1.csv');
    await writeFile(sibling, 'keep\n');
    const row = await runWeb("cat unlink.log; unlink 'report[1].csv'", completedCommand('unlink: report1.csv: Permission denied'));
    expect(existsSync(sibling)).toBe(true);
    expectCompleted(row);
  });

  it('an unquoted rm *.tmp still records the .tmp files it reported and no file the pattern does not match', async () => {
    const first = join(workspace, 'old-a.tmp');
    const second = join(workspace, 'old-b.tmp');
    const keep = join(workspace, 'keep.csv');
    await Promise.all([writeFile(first, 'a\n'), writeFile(second, 'b\n'), writeFile(keep, 'keep\n')]);
    const row = await runWeb('rm *.tmp', failedCommand(
      ['rm: old-a.tmp: Permission denied', 'rm: old-b.tmp: Permission denied', 'rm: keep.csv: Permission denied'].join('\n'),
    ));
    expect(row).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: [realpathSync(first), realpathSync(second)],
    });
  });

  // The same word unquoted earlier (a listing the shell expands) does not make the quoted operand a pattern.
  const listThenUnlink = "ls report[1].csv && unlink 'report[1].csv'";
  const listedThenRefused = {
    success: false,
    output: 'report1.csv',
    error: 'Command failed with exit code 1\n[stderr]: unlink: report[1].csv: Permission denied',
  };

  it('a quoted unlink of report[1].csv after an unquoted listing of that word settles DELETE_INCOMPLETE with only that file', async () => {
    const target = join(workspace, 'report[1].csv');
    await writeFile(target, 'old\n');
    await writeFile(join(workspace, 'report1.csv'), 'keep\n');
    const row = await runWeb(listThenUnlink, listedThenRefused, undefined, '没删掉，文件还在原处。');
    await expectIncomplete(row, target);
  });

  it('stays completed when report[1].csv, listed unquoted and then refused, is gone before the task ends', async () => {
    const target = join(workspace, 'report[1].csv');
    await writeFile(target, 'old\n');
    await writeFile(join(workspace, 'report1.csv'), 'keep\n');
    const row = await runWeb(listThenUnlink, listedThenRefused, async () => rm(target, { force: true }));
    expect(existsSync(target)).toBe(false);
    expectCompleted(row);
  });

  it('an unquoted rm *.tmp after the same word in quotes still records the .tmp file it reported', async () => {
    const first = join(workspace, 'old-a.tmp');
    await writeFile(first, 'a\n');
    const row = await runWeb("echo '*.tmp' && rm *.tmp", failedCommand('rm: old-a.tmp: Permission denied'));
    await expectIncomplete(row, first);
  });

  const chdirScripts = [
    ['Python', `python3 -c "import os; os.chdir('sub'); os.unlink('cache.json')"; echo "exit=$?"`,
      "PermissionError: [Errno 1] Operation not permitted: 'cache.json'"],
    ['Node', `node -e "process.chdir('sub'); require('fs').unlinkSync('cache.json')"; echo "exit=$?"`,
      "Error: EPERM: operation not permitted, unlink 'cache.json'"],
  ];

  it.each(chdirScripts)('an inline %s delete refused in the folder its script changed to settles DELETE_INCOMPLETE with that file only', async (_runtime, command, line) => {
    // Both files stay: the refused one is sub/cache.json; the workspace cache.json is its unrelated namesake.
    const target = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(target, '{}\n');
    const row = await runWeb(command, maskedCommand('exit=1', line), undefined, '没删掉，文件还在原处。');
    expect(existsSync(cache)).toBe(true);
    await expectIncomplete(row, target);
  });

  it.each(chdirScripts)('stays completed when an inline %s delete ran in the folder its script changed to and the workspace has that name', async (_runtime, command, line) => {
    // The script's own target sub/cache.json is removed later; the workspace cache.json is unrelated.
    const target = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(target, '{}\n');
    const row = await runWeb(command, maskedCommand('exit=1', line), async () => rm(target, { force: true }));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it.each([
    ['a comment', `python3 -c "open('cache.json', 'w').write('{}')  # os.unlink('cache.json')"`],
    ['a printed string', `python3 -c "print('os.unlink(\\"cache.json\\")'); open('cache.json', 'w').write('{}')"`],
  ])('stays completed when an inline Python script only rewrote a file named by a delete call in %s and the write was refused', async (_shape, command) => {
    const row = await runWeb(command, failedCommand("PermissionError: [Errno 13] Permission denied: 'cache.json'"));
    expect(existsSync(cache)).toBe(true);
    expectCompleted(row);
  });

  it('stays completed when a cd ran in a background list and the delete in the shell folder was finished later', async () => {
    // `cd sub && true &` runs in a background subshell: rmdir and rm -rf ran in the workspace; sub/cache is unrelated.
    await mkdir(join(workspace, 'sub', 'cache'), { recursive: true });
    await writeFile(join(workspace, 'sub', 'cache', 'keep.csv'), 'keep\n');
    const row = await runWeb('cd sub && true & wait; rmdir cache; rm -rf cache', completedCommand('\n[stderr]: rmdir: cache: Directory not empty'));
    expect(existsSync(join(workspace, 'sub', 'cache'))).toBe(true);
    expectCompleted(row);
  });
});
