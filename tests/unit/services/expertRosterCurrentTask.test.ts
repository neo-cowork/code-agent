import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { sessionRoutes, type SessionCommandContext } from '../../../src/host/ipc/domainRoutes/sessionRoutes';
import { installDomainRoutes } from '../../../src/host/ipc/domainRoutes/registry';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { DurableRunReadService } from '../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import type { DatabaseService } from '../../../src/host/services/core/databaseService';
import { IPC_DOMAINS } from '../../../src/shared/ipc/domains';
import { ROLE_ASSETS } from '../../../src/shared/constants';
import type { ExpertRosterActivity } from '../../../src/shared/contract/expertThread';
import type { RunEnvelope } from '../../../src/shared/contract/durableRun';

vi.unmock('better-sqlite3');

let db: Database.Database;
let dir: string;
const running = new Set<string>();
const taskStatus = new Map<string, string>();
/** Stored runs per chat, oldest first, as the durable reader returns them. */
const runs = new Map<string, RunEnvelope[]>();

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: (): Pick<DatabaseService, 'isReady' | 'getDb' | 'getPendingApprovalRepo'> => ({
    isReady: true,
    getDb: () => db,
    getPendingApprovalRepo: () => new PendingApprovalRepository(db),
  }),
}));

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => ({ id: 'owner-1' }) }),
}));

function insertHome(id: string, roleId: string, options: { projectId?: string; updatedAt?: number } = {}) {
  db.prepare(`INSERT INTO sessions(id, title, user_id, project_id, status, is_deleted, metadata, created_at, updated_at, model_provider, model_name)
    VALUES (?, ?, 'owner-1', ?, 'idle', 0, ?, 100, ?, 'test', 'test')`).run(
    id, roleId, options.projectId ?? 'proj-a',
    JSON.stringify({ expertThread: { roleId, setAt: 10 }, projectPinned: true }),
    options.updatedAt ?? 500,
  );
}

let messageSeq = 0;
function say(sessionId: string, content: string, options: { role?: string; meta?: boolean; visibility?: string } = {}) {
  messageSeq += 1;
  db.prepare(`INSERT INTO messages(id, session_id, role, content, timestamp, is_meta, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(`m-${messageSeq}`, sessionId, options.role ?? 'user', content, 1000 + messageSeq, options.meta ? 1 : 0, options.visibility ?? 'active');
}

function storeRun(sessionId: string, status: RunEnvelope['status'], options: Partial<RunEnvelope> = {}) {
  const stored = runs.get(sessionId) ?? [];
  runs.set(sessionId, [...stored, {
    schemaVersion: 1, runId: `run-${sessionId}-${stored.length}`, sessionId, engine: { kind: 'native' }, status,
    attempt: 1, cursor: { nextEventSeq: 1, checkpointSeq: 0 }, createdAt: 1, updatedAt: 2, ...options,
  }]);
}

const durableRuns = new DurableRunReadService(resolveDurableRunRollout({}), {
  getLatestBySession: async (id) => runs.get(id)?.at(-1) ?? null,
  getLatestActiveRootBySession: async (id) => runs.get(id)
    ?.findLast((run) => !run.parentRunId && !['completed', 'failed', 'cancelled'].includes(run.status)) ?? null,
}, () => true);

async function read(payload?: unknown): Promise<ExpertRosterActivity> {
  const lifecycle = new SessionLifecycleAppService({
    getTaskManager: () => ({
      getSessionState: (id: string) => ({ status: taskStatus.get(id) ?? (running.has(id) ? 'running' : 'idle') }),
      hasActivePrimaryRun: (id: string) => running.has(id),
    }) as unknown as import('../../../src/host/task').TaskManager,
    getConfigService: () => null,
    getCurrentSessionId: () => null,
    setCurrentSessionId: vi.fn(),
    getWorkingDirectory: () => undefined,
    durableRunReadService: durableRuns,
  });
  const handlers = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>();
  installDomainRoutes(
    { handle: (channel, handler) => { handlers.set(channel, handler as (event: unknown, request: unknown) => Promise<unknown>); } },
    sessionRoutes,
    { sessions: async () => lifecycle } as unknown as SessionCommandContext,
  );
  const response = await handlers.get(IPC_DOMAINS.SESSION)!(undefined, { action: 'expertRosterActivity', payload }) as {
    success: boolean; data: ExpertRosterActivity;
  };
  expect(response.success).toBe(true);
  return response.data;
}

describe('expertRosterActivity: what each expert is working on', () => {
  beforeEach(() => {
    resetBackgroundTaskLedgerForTest();
    running.clear();
    taskStatus.clear();
    runs.clear();
    dir = mkdtempSync(join(tmpdir(), 'expert-roster-task-'));
    db = new Database(join(dir, 'test.db'));
    applyTestSessionSchema(db);
    db.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-a', 'Workspace Alpha');
  });

  afterEach(() => {
    resetBackgroundTaskLedgerForTest();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('tells two default-named main chats in one workspace apart by the latest visible request', async () => {
    insertHome('home-notes', 'notes');
    insertHome('home-product', 'product');
    insertHome('home-idle', 'idle');
    say('home-notes', 'Summarize last month');
    say('home-notes', 'Read 会议纪要.md and save the action items with owners to actions.md');
    say('home-notes', 'I will read the file first.', { role: 'assistant' });
    say('home-product', 'Read 项目周报.md and write a detailed one-page summary for my manager');
    say('home-idle', 'Finished long ago');
    running.add('home-product');
    new PendingApprovalRepository(db).insert({
      id: 'pa-1', kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: null,
      payload: { sessionId: 'home-notes' }, submittedAt: 500,
    });

    const data = await read();
    expect(data.notes[0]).toMatchObject({
      title: 'notes', waiting: true,
      currentTask: 'Read 会议纪要.md and save the action items with owners to actions.md',
    });
    expect(data.product[0]).toMatchObject({
      title: 'product', busy: true, waiting: false,
      currentTask: 'Read 项目周报.md and write a detailed one-page summary for my manager',
    });
    expect(data.idle[0].currentTask).toBeUndefined();
  });

  it('never describes a chat with internal or hidden text', async () => {
    const secret = 'INTERNAL_DIRECTIVE_5521';
    for (const id of ['meta', 'rewound', 'loop', 'wake', 'first-wake', 'reminder', 'reminder-only']) {
      insertHome(`home-${id}`, id);
      running.add(`home-${id}`);
    }
    say('home-meta', 'Check the quarterly numbers');
    say('home-meta', `${secret} meta`, { meta: true });
    say('home-rewound', 'Draft the invitation');
    say('home-rewound', `${secret} rewound`, { visibility: 'hidden' });
    say('home-loop', 'Collect feedback every day');
    say('home-loop', `【循环模式 · 第2轮】${secret}`);
    say('home-wake', `${ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE} ${secret}`);
    say('home-first-wake', `${ROLE_ASSETS.FIRST_WAKE_PROMPT_HEAD} ${secret}`);
    say('home-reminder', `<system-reminder kind="design">${secret}</system-reminder>\nMake the poster blue`);
    say('home-reminder-only', `<system-reminder kind="design">${secret}</system-reminder>`);

    const data = await read();
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(data.meta[0].currentTask).toBe('Check the quarterly numbers');
    expect(data.rewound[0].currentTask).toBe('Draft the invitation');
    expect(data.loop[0].currentTask).toBe('Collect feedback every day');
    expect(data.reminder[0].currentTask).toBe('Make the poster blue');
    for (const id of ['wake', 'first-wake', 'reminder-only']) expect(data[id][0].currentTask).toBeUndefined();
  });

  it('keeps the description short and free of folders, keys and markdown marks', async () => {
    insertHome('home-long', 'long');
    insertHome('home-path', 'path');
    running.add('home-long').add('home-path');
    say('home-long', `Compare ${'every supplier quote '.repeat(20)}`);
    say('home-path', '## Task\n- Read **/Users/someone/Documents/Plans/budget.xlsx** with key sk-abcdefghijklmnopqrstuvwxyz0123456789');

    const data = await read();
    expect([...data.long[0].currentTask!].length).toBeLessThanOrEqual(81);
    expect(data.long[0].currentTask).toMatch(/^Compare every supplier quote .*…$/);
    const text = data.path[0].currentTask!;
    expect(text).toContain('Task Read budget.xlsx');
    expect(text).not.toMatch(/\/Users|someone|\*\*|##|abcdefghijklmnop/);
  });

  it('returns an idle unbound chat only when the caller names its unsent draft', async () => {
    insertHome('home-bound', 'analyst', { updatedAt: 900 });
    insertHome('old-draft', 'analyst', { updatedAt: 200 });
    insertHome('old-idle', 'analyst', { updatedAt: 100 });
    db.prepare('INSERT INTO expert_homes(owner_key, workspace_key, role_id, session_id) VALUES (?, ?, ?, ?)')
      .run(JSON.stringify('owner-1'), 'project:proj-a', 'analyst', 'home-bound');

    expect((await read()).analyst.map((chat) => chat.sessionId)).toEqual(['home-bound']);
    const withDraft = await read({ draftSessionIds: ['old-draft', 'someone-elses-chat', 7] });
    expect(withDraft.analyst.map((chat) => [chat.sessionId, chat.kind])).toEqual([['home-bound', 'home'], ['old-draft', 'other']]);
  });

  it('serves experts whose id is also a built-in object property', async () => {
    for (const roleId of ['constructor', 'toString', '__proto__', 'plain']) insertHome(`home-${roleId}`, roleId);
    const data = await read();
    expect(Object.keys(data).sort()).toEqual(['__proto__', 'constructor', 'plain', 'toString']);
    expect(new Map(Object.entries(data)).get('__proto__')?.[0].sessionId).toBe('home-__proto__');
  });

  it('does not call an expert working once the user stopped or paused the run', async () => {
    for (const id of ['stopped', 'residue', 'quota', 'paused-run', 'paused-task']) {
      insertHome(`home-${id}`, id);
      say(`home-${id}`, 'Write the weekly summary');
    }
    storeRun('home-stopped', 'waiting', { interruptCause: 'user_stop' });
    // The registry may keep the slot of a stopped run until the user continues it.
    storeRun('home-residue', 'waiting', { interruptCause: 'user_stop' });
    taskStatus.set('home-residue', 'idle');
    running.add('home-residue');
    storeRun('home-quota', 'waiting', { interruptCause: 'quota_wait' });
    storeRun('home-paused-run', 'paused');
    storeRun('home-paused-task', 'running');
    taskStatus.set('home-paused-task', 'paused');
    running.add('home-paused-task');

    const data = await read();
    for (const id of ['stopped', 'residue', 'quota', 'paused-run', 'paused-task']) {
      expect({ id, busy: data[id][0].busy, waiting: data[id][0].waiting, task: data[id][0].currentTask })
        .toEqual({ id, busy: false, waiting: false, task: undefined });
    }
  });

  it('keeps an expert working while any part of the run is live', async () => {
    for (const id of ['live', 'child-done', 'child-parked', 'resent', 'cancelling', 'queued']) insertHome(`home-${id}`, id);
    storeRun('home-live', 'running');
    storeRun('home-child-done', 'running');
    storeRun('home-child-done', 'completed', { parentRunId: 'run-home-child-done-0' });
    storeRun('home-child-parked', 'running');
    storeRun('home-child-parked', 'waiting', { parentRunId: 'run-home-child-parked-0', interruptCause: 'user_stop' });
    storeRun('home-resent', 'waiting', { interruptCause: 'user_stop' });
    running.add('home-resent');
    taskStatus.set('home-cancelling', 'cancelling');
    taskStatus.set('home-queued', 'queued');

    const data = await read();
    for (const id of ['live', 'child-done', 'child-parked', 'resent', 'cancelling', 'queued']) {
      expect({ id, busy: data[id][0].busy }).toEqual({ id, busy: true });
    }
  });
});
