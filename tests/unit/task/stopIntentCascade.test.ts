import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { settleParentRunTerminal } from '../../../src/host/runtime/parentRunTerminalSettlement';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { cancelRunsOnStopIntentShutdown } from '../../../src/host/runtime/stopIntentShutdownCancel';
import { setDaemonQuitIntent } from '../../../src/host/services/daemon/quitIntent';
import { getConfigService } from '../../../src/host/services/core/configService';
import { getSessionTaskConcurrencyPool } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getTaskManager } from '../../../src/host/task/TaskManager';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';

vi.unmock('better-sqlite3');
const dir = await vi.hoisted(async () => {
  const root = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'quit-cascade-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  vi.stubEnv('CODE_AGENT_HOME', root);
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  return root;
});
const registry = new RunRegistry();
const starts: string[] = [];
let preparing: Promise<void> | undefined;
let blockedTool: Promise<void> | undefined;
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    sessionId = '';
    finish?: () => void;
    setSessionId(id: string) { this.sessionId = id; }
    setWorkingDirectory() {}
    setWorkspaceScopeAuthority() {}
    setMessages() {}
    setPlanningService() {}
    getMessages() { return []; }
    getPendingPermissionRequests() { return []; }
    async sendMessage(_: string, _files: unknown, { runId }: { runId: string }) {
      starts.push(runId);
      if (preparing) await preparing;
      const handle = registry.startAuxiliary({ runId, sessionId: this.sessionId, cwd: dir });
      const done = new Promise<void>(resolve => { this.finish = resolve; });
      await handle.attach(this);
      await done;
      registry.unregister(runId, handle);
    }
    async cancel() {
      // The real orchestrator waits for its active run, including tools still unwinding.
      if (blockedTool) await blockedTool;
      this.finish?.();
    }
  },
}));

const db = getDatabase();
const manager = getTaskManager();
let center: SessionCommandCenter;
let sessionId: string;
const events: string[] = [];
const record = (event: { type: string }) => events.push(event.type);

beforeAll(async () => {
  await db.initialize();
  manager.initialize({ configService: getConfigService(), runRegistry: registry, onAgentEvent: () => undefined });
  manager.on('event', record);
});

beforeEach(async () => {
  starts.length = events.length = 0;
  blockedTool = preparing = undefined;
  center = new SessionCommandCenter(manager, { slotLedgerOptions: { perSessionLimit: 1 } });
  const session = await getSessionManager().createSession({ modelConfig: { provider: 'test', model: 'test' } as never, workingDirectory: dir });
  sessionId = session.id;
});

afterEach(() => {
  center.dispose();
  registry.clear();
});

afterAll(() => {
  manager.off('event', record);
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const spawn = async (key: string, target = sessionId) => {
  const result = await center.spawn({
    sessionId: target, title: key, shortName: key, laneKey: key, submissionKey: key, prompt: key, queueWhenFull: true,
    workspaceScope: createWorkspaceScope('test', [{ sourceId: 'test', role: 'primary', access: 'read_write', path: dir }]),
  });
  if (result.outcome === 'requires_choice') throw new Error('admission');
  return result.task;
};

it('stop intent persists cancelled delegated work before returning and never starts queued work or a wake turn', async () => {
  const first = await spawn('summary');
  await vi.waitFor(() => expect(starts).toEqual([first.id]));
  const second = await spawn('review');
  expect(second.status).toBe('queued');
  const pool = getSessionTaskConcurrencyPool();
  const held: string[] = [];
  while (pool.hasCapacity()) {
    const id = 'reserved-' + held.length;
    pool.acquire(id);
    held.push(id);
  }
  const other = await getSessionManager().createSession({ modelConfig: { provider: 'test', model: 'test' } as never, workingDirectory: dir });
  const queuedOnly = await spawn('minutes', other.id);
  expect(queuedOnly.status).toBe('queued');
  for (const id of held) pool.release(id);
  const fg = registry.start({ sessionId: 'foreground', cwd: dir });
  const reasons: unknown[] = [];
  await fg.attach({ cancel(reason) { reasons.push(reason); registry.unregister(fg.context.runId, fg); } });
  // Releasing capacity admitted the other session during attach, before TaskManager registration.
  expect(center.list(other.id).find(task => task.id === queuedOnly.id)?.status).toBe('running');
  expect(manager.getBackgroundTaskState(queuedOnly.id)).toBeUndefined();
  setDaemonQuitIntent('stop');
  await cancelRunsOnStopIntentShutdown(registry, { manager, center, pollIntervalMs: 5 });
  expect(events).toContain('task_cancelled');
  expect(events).not.toContain('task_completed');
  expect(reasons).toEqual(['user']);
  for (const { id, sessionId } of [first, second, queuedOnly]) {
    expect(db.getMessageById(sessionId, `session-task-result-${id}`)?.metadata?.backgroundTaskResult?.status).toBe('cancelled');
    expect(db.getMessageById(sessionId, `background-task-stopped-${id}`)?.metadata?.backgroundTaskStopped?.kind).toBe('cancelled');
  }
  expect(starts).toEqual([first.id]);
  expect(events.filter(type => type === 'task_started')).toHaveLength(1);
});

it('settles the parent without waiting for a blocked child and respects registry ownership', async () => {
  const child = await spawn('parent cancellation');
  await vi.waitFor(() => expect(starts).toContain(child.id));
  let release!: () => void;
  blockedTool = new Promise<void>(resolve => { release = resolve; });
  let parentSettled = false;
  const envelope = {
    sessionId, runId: 'parent', status: 'cancelled',
    childRuns: [{ childRunId: child.id, relation: 'agent', status: 'running' }],
  } as Parameters<typeof settleParentRunTerminal>[0];
  // A standalone registry must never route a same-id handle to the application singleton.
  const standalone = new RunRegistry();
  const raw = standalone.startAuxiliary({ sessionId, runId: child.id, cwd: dir });
  const rawReasons: unknown[] = [];
  await raw.attach({ cancel(reason) { rawReasons.push(reason); } });
  await settleParentRunTerminal(envelope, standalone);
  expect(rawReasons).toEqual(['user']);
  expect(manager.getBackgroundTaskState(child.id)?.status).toBe('running');
  standalone.clear();

  const parent = settleParentRunTerminal(envelope, registry).then(() => { parentSettled = true; });
  try {
    await vi.waitFor(() => expect(parentSettled).toBe(true));
    expect(manager.getBackgroundTaskState(child.id)?.status).toBe('cancelling');
  } finally {
    release();
    await parent;
  }
  await vi.waitFor(() => expect(center.pendingStopTasks.size).toBe(0));
  await vi.waitFor(() => expect(center.list(sessionId).find(task => task.id === child.id)?.status).toBe('cancelled'));
  expect(events).not.toContain('task_completed');
});

it.each(['failed', 'cancelled'] as const)('settles a task the user delegated when its parent run %s', async status => {
  const child = await spawn('samples');
  await vi.waitFor(() => expect(registry.get(child.id)?.isAttached).toBe(true));
  const envelope = {
    sessionId, runId: 'parent', status, childRuns: [{ childRunId: child.id, relation: 'agent', status: 'running' }],
  } as Parameters<typeof settleParentRunTerminal>[0];
  await settleParentRunTerminal(envelope, registry);
  if (status === 'cancelled') {
    await vi.waitFor(() => expect(center.list(sessionId).find(task => task.id === child.id)?.status).toBe('cancelled'));
    expect(events).toContain('task_cancelled');
    return;
  }
  // The foreground's own failure says nothing about work the user sent to the background.
  expect(manager.getBackgroundTaskState(child.id)?.status).toBe('running');
  expect(registry.get(child.id)?.isAttached).toBe(true);
  expect(events).not.toContain('task_cancelled');
});

it('retries an early stop after the delegated loop registers', async () => {
  let ready!: () => void;
  preparing = new Promise<void>(resolve => { ready = resolve; });
  const child = await spawn('stop during preparation');
  await vi.waitFor(() => expect(starts).toContain(child.id));
  expect(registry.get(child.id)).toBeUndefined();
  await manager.cancelBackgroundTask(child.id);
  expect(manager.getBackgroundTaskState(child.id)?.status).toBe('cancelling');
  ready();
  await vi.waitFor(() => expect(registry.get(child.id)?.isAttached).toBe(true));

  setDaemonQuitIntent('stop');
  const summary = await cancelRunsOnStopIntentShutdown(registry, { manager, center, pollIntervalMs: 5 });
  expect(summary.remaining).toBe(0);
  expect(events).toContain('task_cancelled');
  expect(events).not.toContain('task_completed');
  expect(db.getMessageById(sessionId, `background-task-stopped-${child.id}`)?.metadata?.backgroundTaskStopped?.kind).toBe('cancelled');
});

it('persists a blocked delegation before grace expires and ignores late completion', async () => {
  const child = await spawn('blocked');
  await vi.waitFor(() => expect(registry.get(child.id)?.isAttached).toBe(true));
  let release!: () => void;
  blockedTool = new Promise<void>(resolve => { release = resolve; });
  const result = () => db.getMessageById(sessionId, `session-task-result-${child.id}`)?.metadata?.backgroundTaskResult?.status;
  setDaemonQuitIntent('stop');
  try {
    const summary = await cancelRunsOnStopIntentShutdown(registry, { manager, center, graceMs: 200, pollIntervalMs: 5 });
    expect(summary.remaining).toBe(1);
    expect(result()).toBe('cancelled');
    expect(db.getMessageById(sessionId, `background-task-stopped-${child.id}`)?.metadata?.backgroundTaskStopped?.kind).toBe('cancelled');
  } finally {
    release();
    await vi.waitFor(() => expect(manager.getBackgroundTaskState(child.id)).toBeUndefined());
  }
  expect(result()).toBe('cancelled');
  expect(events).not.toContain('task_completed');
  expect(starts).toEqual([child.id]);
});

it('withdraws a queued-only session before capacity becomes available', async () => {
  const pool = getSessionTaskConcurrencyPool();
  const held: string[] = [];
  try {
    while (pool.hasCapacity()) {
      const id = 'held-' + held.length;
      pool.acquire(id);
      held.push(id);
    }
    const child = await spawn('queued only');
    expect(child.status).toBe('queued');
    setDaemonQuitIntent('stop');
    const stopping = cancelRunsOnStopIntentShutdown(registry, { manager, center, pollIntervalMs: 5 });
    for (const id of held.splice(0)) pool.release(id);
    await stopping;
    expect(starts).toEqual([]);
    expect(db.getMessageById(sessionId, `session-task-result-${child.id}`)?.metadata?.backgroundTaskResult?.status).toBe('cancelled');
    expect(db.getMessageById(sessionId, `background-task-stopped-${child.id}`)?.metadata?.backgroundTaskStopped?.kind).toBe('cancelled');
  } finally {
    for (const id of held) pool.release(id);
  }
});
