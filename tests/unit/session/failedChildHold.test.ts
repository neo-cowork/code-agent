import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import type { AgentEvent } from '../../../src/shared/contract';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { parallelWakeOutcome, withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import { withBackgroundCompletionWake } from '../../../src/host/task/backgroundCompletionWakeScope';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { closeBackgroundRunAtTerminal } from '../../../src/host/task/backgroundTaskTerminal';
import type { Message } from '../../../src/shared/contract';
import { recordApprovedRmSettlementTargets } from '../../../src/host/session/approvedRmSettlementTargets';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';

const rows = getBackgroundTaskManager();
const wake = vi.fn(async () => {});
let sessionId: string;
let workspace: string;
let manager: TaskManager;
let center: SessionCommandCenter;
let messages: Message[];

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'failed-child-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  sessionId = randomUUID();
  messages = [{ id: randomUUID(), role: 'assistant', content: 'Started.', timestamp: Date.now() }];
  const sessions = getSessionManager();
  vi.spyOn(sessions, 'getSession').mockResolvedValue({
    id: sessionId, title: 'Budget', workingDirectory: workspace, messages, todos: [], messageCount: 1,
    modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, createdAt: Date.now(), updatedAt: Date.now(),
  });
  vi.spyOn(sessions, 'getSessionTitle').mockReturnValue('Budget');
  vi.spyOn(sessions, 'getMessages').mockImplementation(async () => messages);
  manager = new TaskManager();
  vi.spyOn(manager, 'startBackgroundTask').mockResolvedValue(undefined);
  wake.mockClear();
  center = new SessionCommandCenter(manager, { projectTerminalResult: async () => {}, wakeForegroundBrain: wake });
});

afterEach(async () => {
  center.dispose();
  rows.moveToForeground(sessionId);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(workspace, { recursive: true, force: true });
});

const notices = () => notificationService.getRecentNotifications().filter(n => n.sessionId === sessionId).map(n => n.type);
const row = () => rows.getAllTasks().find(r => r.sessionId === sessionId);

async function finishParent(count: number) {
  const parentRunId = randomUUID();
  const ids: string[] = [];
  await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
    for (let i = 0; i < count; i++) {
      const result = await center.spawn({
        sessionId, parentRunId, title: i ? 'Office notes' : 'Budget', shortName: i ? 'Meeting' : 'Budget', prompt: i ? 'Summarize meeting notes.' : 'Read budget.',
        laneKey: randomUUID(), submissionKey: randomUUID(),
        workspaceScope: createWorkspaceScope('budget', [{
          sourceId: 'budget', path: workspace, role: 'primary', access: 'read_write',
        }]),
      });
      if (result.outcome !== 'started') throw new Error(result.outcome);
      ids.push(result.task.id);
    }
    const parent = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map(), parentRunId);
    expect(parent.settlementInput.status).toBe('completed');
  });
  return ids;
}

async function move(count = 1) {
  const ids = await finishParent(count);
  // moveToBackground calls holdBackgroundSessionOnMove with the live row.
  expect(await rows.moveToBackground(sessionId)).toBe(true);
  return ids;
}

function finish(taskId: string, conclusion?: string) {
  const type = conclusion === undefined ? 'task_error' : 'task_completed';
  manager.emit(type, { type, sessionId, data: { taskId, conclusion, error: 'Missing budget' } });
}

function appendFailedReport(taskId: string) {
  messages.push(
    { id: randomUUID(), role: 'system', timestamp: Date.now(), content: '', metadata: {
      backgroundTaskResult: { source: 'agent-result', taskId, shortName: 'Budget', status: 'failed', summary: 'Missing budget' },
    } },
    { id: randomUUID(), role: 'user', isMeta: true, timestamp: Date.now(), content: 'Report', metadata: {
      relayedInput: { source: 'background-wake', taskId },
    } },
    { id: randomUUID(), role: 'assistant', timestamp: Date.now(), content: 'Budget unavailable.' },
  );
}

async function persistCompletion() {
  await persistTaskManagerEvent({
    turnStateBySession: new Map(), backgroundPermissionOwners: new Map(),
    backgroundRunTerminalErrors: new Map(), messageDeltaAccumulator: new MessageDeltaAccumulator(),
  }, sessionId, { type: 'task_complete', data: { summary: 'Budget unavailable.', duration: 1 } } as AgentEvent);
}

it('preserves a single foreground failure notice with the stored failed result', async () => {
  const taskId = randomUUID();
  appendFailedReport(taskId);
  await withBackgroundCompletionWake(sessionId, persistCompletion, true, taskId);
  expect(notices()).toEqual(['task_failed']);
});

it.each([
  { sent: true, returned: false },
  { sent: false, returned: false },
  { sent: true, returned: true },
])('settles after a foreground failure report and a later background sibling %j', async ({ sent, returned }) => {
  const [failed, sibling] = await finishParent(2);
  if (returned) {
    expect(await rows.moveToBackground(sessionId)).toBe(true);
    expect(rows.moveToForeground(sessionId)).not.toBeNull();
  }
  finish(failed);
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  await withBackgroundCompletionWake(sessionId, async () => {
    appendFailedReport(failed);
    if (sent) await persistCompletion();
    const report = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map());
    expect(report.settlementInput.status).toBe('error');
    expect(report.inBackground).toBe(false);
  }, true, failed);
  expect(notices()).toEqual([]);
  expect(await rows.moveToBackground(sessionId)).toBe(true);
  expect(row()?.status).toBe('running');
  finish(sibling, 'Read the notes.');
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
  await rows.whenNoticesSettled(sessionId);
  expect(row()?.status).toBe('failed');
  expect(notices()).toEqual(['task_failed']);
});

it.each([1, 2])('holds failed work through the final child (%i) until the wake reply', async count => {
  const completed = vi.spyOn(rows, 'markCompleted');
  const [taskId, sibling] = await move(count);
  finish(taskId);
  if (sibling) finish(sibling, 'Read the notes.');
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(count));
  expect(completed).not.toHaveBeenCalled();
  expect(notices()).toEqual([]);
  expect(row()?.status).toBe('running');
  await withBackgroundCompletionWake(sessionId, async () => {
    appendFailedReport(taskId);
    await persistCompletion();
    expect(notices()).toEqual([]);
    await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map());
  }, true, taskId);
  expect(row()?.status).toBe('failed');
  expect(notices()).toEqual(['task_failed']);
});

it('fails immediately when a delivered stop note replaces the wake', async () => {
  const [taskId] = await move();
  finish(taskId, '');
  await vi.waitFor(() => expect(row()?.status).toBe('failed'));
  expect(wake).not.toHaveBeenCalled();
  expect(row()?.completionMessage).toBe(center.list(sessionId)[0].detail);
  expect(notices()).toEqual(['task_failed']);
});

it('still releases a successful parent', async () => {
  const [taskId] = await move();
  finish(taskId, 'Read budget.');
  await vi.waitFor(() => expect(notices()).toEqual(['task_complete']));
  expect(row()?.status).toBe('completed');
});

function expectFailureBody(taskId: string) {
  const reason = center.list(sessionId).find(task => task.id === taskId)?.stopped?.content;
  expect(reason).toBeTruthy();
  const notice = notificationService.getRecentNotifications().find(n => n.sessionId === sessionId && n.type === 'task_failed');
  expect(notice?.body).toContain(reason!);
  expect(notice?.body).not.toContain('Read the notes.');
}

async function reportChild(taskId: string, failed: boolean, count: number) {
  finish(taskId, failed ? undefined : 'Read the notes.');
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(count));
  if (failed) appendFailedReport(taskId);
  else messages.push(
    { id: randomUUID(), role: 'user', isMeta: true, timestamp: Date.now(), content: 'Report', metadata: {
      relayedInput: { source: 'background-wake', taskId },
    } },
    { id: randomUUID(), role: 'assistant', timestamp: Date.now(), content: 'Read the notes.' },
  );
  await withBackgroundCompletionWake(sessionId, async () => {
    const deps = {
      turnStateBySession: new Map(), backgroundPermissionOwners: new Map(),
      backgroundRunTerminalErrors: new Map(), messageDeltaAccumulator: new MessageDeltaAccumulator(),
    };
    await persistTaskManagerEvent(deps, sessionId, {
      type: 'task_complete', data: { summary: failed ? 'Budget unavailable.' : 'Read the notes.', duration: 1 },
    } as AgentEvent);
    await persistTaskManagerEvent(deps, sessionId, { type: 'agent_complete', data: null });
  }, failed, taskId);
  await rows.whenNoticesSettled(sessionId);
}

it.each([
  { variant: '(a) foreground', moveAfterA: false, failed: true },
  { variant: '(b) move after A', moveAfterA: true, failed: true },
  { variant: '(d) both succeed', moveAfterA: false, failed: false },
])('parallel $variant', async ({ moveAfterA, failed }) => {
  const update = vi.spyOn(getSessionManager(), 'updateSession').mockResolvedValue(undefined);
  const [a, b] = await finishParent(2);
  await reportChild(a, failed, 1);
  expect(notices()).toEqual([]);
  expect(update).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: 'running' }));
  if (moveAfterA) {
    expect(await rows.moveToBackground(sessionId)).toBe(true);
    expect(row()?.status).toBe('running');
  }
  expect(notices()).toEqual([]);
  await reportChild(b, false, 2);
  if (moveAfterA) expect(row()?.status).toBe('failed');
  expect(notices()).toEqual([failed ? 'task_failed' : 'task_complete']);
  if (failed) expectFailureBody(a);
  expect(update).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: failed ? 'error' : 'completed' }));
});

it('(c) reports a single failure at the first wake', async () => {
  const update = vi.spyOn(getSessionManager(), 'updateSession').mockResolvedValue(undefined);
  const [a] = await finishParent(1);
  await reportChild(a, true, 1);
  expect(notices()).toEqual(['task_failed']);
  expect(update).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: 'error' }));
});

it.each([false, true])('clears running when a stop note replaces the final wake (background=%s)', async background => {
  const update = vi.spyOn(getSessionManager(), 'updateSession').mockResolvedValue(undefined);
  const [a, b] = await finishParent(2);
  await reportChild(a, true, 1);
  expect(update).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: 'running' }));
  expect(notices()).toEqual([]);
  if (background) expect(await rows.moveToBackground(sessionId)).toBe(true);
  finish(b, '');
  await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: 'error' })));
  expect(wake).toHaveBeenCalledOnce();
  await rows.whenNoticesSettled(sessionId);
  expect(notices()).toEqual(['task_failed']);
  expectFailureBody(a);
});

// A child whose delete failed in one of two folders cannot name its file: it settles with `leftoverPaths: []`.
// Its parent must close exactly like the parent of a child that names the file.
describe.each(['named', 'unnamed'] as const)('a child whose refused delete left its file %s', kind => {
  let cache: string;

  /** The child's own delete was refused; both candidate files stay on disk. */
  async function refuseDelete(taskId: string) {
    cache = join(workspace, 'cache.json');
    const namesake = join(workspace, 'sub', 'cache.json');
    await mkdir(join(workspace, 'sub'));
    await writeFile(cache, 'old');
    await writeFile(namesake, 'other');
    recordApprovedRmSettlementTargets(sessionId, taskId, kind === 'named' ? [cache] : [], 'delete_failure',
      kind === 'named' ? undefined : { uncertain: [{ files: [cache, namesake] }] });
  }

  function expectParentIncomplete() {
    expect(row()).toMatchObject({
      status: 'failed',
      completionMessage: BACKGROUND_TASK_DELETE_INCOMPLETE,
      leftoverPaths: kind === 'named' ? [cache] : [],
    });
  }

  it('fails the held parent with DELETE_INCOMPLETE and one notice', async () => {
    const [taskId] = await move();
    await refuseDelete(taskId);
    finish(taskId, 'The cache is still there.');
    await vi.waitFor(() => expect(row()?.status).not.toBe('running'));
    await rows.whenNoticesSettled(sessionId);
    expect(center.list(sessionId)).toMatchObject([{ status: 'failed', leftoverPaths: kind === 'named' ? [cache] : [] }]);
    expectParentIncomplete();
    expect(wake).not.toHaveBeenCalled();
    expect(notices()).toEqual(['task_failed']);
  });

  it('fails the parent that ends after the child', async () => {
    const parentRunId = randomUUID();
    await withBackgroundPrimaryRun(sessionId, parentRunId, async () => {
      expect(await rows.moveToBackground(sessionId)).toBe(true);
      const result = await center.spawn({
        sessionId, parentRunId, title: 'Budget', shortName: 'Budget', prompt: 'Clean the old cache.',
        laneKey: randomUUID(), submissionKey: randomUUID(),
        workspaceScope: createWorkspaceScope('budget', [{ sourceId: 'budget', path: workspace, role: 'primary', access: 'read_write' }]),
      });
      if (result.outcome !== 'started') throw new Error(result.outcome);
      await refuseDelete(result.task.id);
      finish(result.task.id, 'The cache is still there.');
      await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(0));
      expect(row()?.status).toBe('running');
      await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map(), parentRunId);
    });
    await rows.whenNoticesSettled(sessionId);
    expectParentIncomplete();
  });

  it('keeps DELETE_INCOMPLETE over the ordinary failure of a sibling and does not wait for its wake', async () => {
    const [failed, taskId] = await move(2);
    finish(failed);
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
    await refuseDelete(taskId);
    finish(taskId, 'The cache is still there.');
    await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(0));
    await rows.whenNoticesSettled(sessionId);
    expectParentIncomplete();
  });

  it('releases the parallel group in the foreground so the sibling report sends no second failure', async () => {
    vi.spyOn(getSessionManager(), 'updateSession').mockResolvedValue(undefined);
    const [taskId, sibling] = await finishParent(2);
    await refuseDelete(taskId);
    finish(taskId, 'The cache is still there.');
    await vi.waitFor(() => expect(notices()).toEqual(['task_failed']));
    expect(wake).not.toHaveBeenCalled();
    expect(parallelWakeOutcome(sessionId, taskId)?.deferNotice).toBe(true);
    await reportChild(sibling, false, 1);
    expect(parallelWakeOutcome(sessionId, sibling)).toMatchObject({ failed: true, deferNotice: true, noticeMark: undefined });
    expect(notices()).toEqual(['task_failed']);
  });
});
