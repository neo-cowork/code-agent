import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { sessionRoutes, type SessionCommandContext } from '../../../src/host/ipc/domainRoutes/sessionRoutes';
import { installDomainRoutes } from '../../../src/host/ipc/domainRoutes/registry';
import { IPC_DOMAINS } from '../../../src/shared/ipc/domains';
import type { DurableRunView } from '../../../src/host/app/durableRunReadService';
import type { ExpertRosterActivity } from '../../../src/shared/contract/expertThread';

vi.unmock('better-sqlite3');

let db: Database.Database;
let dir: string;
let currentOwner: string | null = 'owner-1';

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => db,
    getPendingApprovalRepo: () => new PendingApprovalRepository(db),
  }),
}));

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({
    getCurrentUser: () => (currentOwner ? { id: currentOwner } : null),
  }),
}));

vi.mock('../../../src/host/task/backgroundTaskLedger', () => ({
  getBackgroundTaskLedger: () => ({
    listTasks: () => [],
  }),
}));

function insertSession(opts: {
  id: string;
  title: string;
  owner?: string | null;
  projectId?: string | null;
  workingDirectory?: string | null;
  status?: string;
  isDeleted?: number;
  updatedAt?: number;
  metadata?: Record<string, unknown>;
  origin?: Record<string, unknown> | null;
}) {
  db.prepare(`INSERT INTO sessions(
    id, title, user_id, project_id, working_directory, status, is_deleted,
    metadata, origin, created_at, updated_at, model_provider, model_name
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'test', 'test')`).run(
    opts.id,
    opts.title,
    opts.owner === undefined ? 'owner-1' : opts.owner,
    opts.projectId ?? null,
    opts.workingDirectory ?? null,
    opts.status ?? 'idle',
    opts.isDeleted ?? 0,
    JSON.stringify(opts.metadata ?? {}),
    opts.origin ? JSON.stringify(opts.origin) : null,
    opts.updatedAt ?? 100,
    opts.updatedAt ?? 100,
  );
}

describe('expertRosterActivity (real SQLite via session domain route)', () => {
  beforeEach(() => {
    currentOwner = 'owner-1';
    dir = mkdtempSync(join(tmpdir(), 'expert-roster-'));
    db = new Database(join(dir, 'test.db'));
    applyTestSessionSchema(db);
    db.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-a', 'Workspace Alpha');
    db.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-b', 'Workspace Beta');
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns only live owner homes, sides, and waiting/running wakes under each expert without mutating expert_homes', async () => {
    // Two workspaces with the same expert ('analyst')
    insertSession({
      id: 'home-a',
      title: 'Analyst Alpha',
      projectId: 'proj-a',
      workingDirectory: join(dir, 'alpha'),
      updatedAt: 500,
      metadata: { expertThread: { roleId: 'analyst', setAt: 10 }, projectPinned: true },
    });
    insertSession({
      id: 'home-b',
      title: 'Analyst Beta',
      projectId: 'proj-b',
      workingDirectory: join(dir, 'beta'),
      updatedAt: 400,
      metadata: { expertThread: { roleId: 'analyst', setAt: 20 }, projectPinned: true },
    });
    // One side chat under analyst
    insertSession({
      id: 'side-1',
      title: 'Side Q&A',
      projectId: 'proj-a',
      updatedAt: 450,
      metadata: { expertSide: { homeId: 'home-a', roleId: 'analyst', setAt: 30 } },
    });
    // One origin-linked wake chat stopped for approval (under 'writer')
    insertSession({
      id: 'wake-waiting',
      title: 'Scheduled brief',
      status: 'running',
      updatedAt: 600,
      origin: { kind: 'cron', name: 'role-proactivity', metadata: { roleId: 'writer', trigger: 'cadence' } },
    });
    // One idle origin-linked wake chat (must NOT appear)
    insertSession({
      id: 'wake-idle',
      title: 'Old finished wake',
      status: 'completed',
      updatedAt: 350,
      origin: { kind: 'cron', name: 'role-proactivity', metadata: { roleId: 'writer', trigger: 'cadence' } },
    });
    // One archived home (must NOT appear)
    insertSession({
      id: 'home-archived',
      title: 'Archived Home',
      status: 'archived',
      updatedAt: 700,
      metadata: { expertThread: { roleId: 'analyst', setAt: 40 } },
    });
    // One deleted home (must NOT appear)
    insertSession({
      id: 'home-deleted',
      title: 'Deleted Home',
      isDeleted: 1,
      updatedAt: 710,
      metadata: { expertThread: { roleId: 'analyst', setAt: 50 } },
    });
    // One chat of another owner (must NOT appear)
    insertSession({
      id: 'other-owner-home',
      title: 'Other Owner Home',
      owner: 'owner-2',
      updatedAt: 800,
      metadata: { expertThread: { roleId: 'analyst', setAt: 60 } },
    });

    // Seed one existing expert_homes row to verify read leaves the table unchanged
    db.prepare('INSERT INTO expert_homes(owner_key, workspace_key, role_id, session_id) VALUES (?, ?, ?, ?)')
      .run(JSON.stringify('owner-1'), 'project:proj-a', 'analyst', 'home-a');
    const homesBefore = db.prepare('SELECT * FROM expert_homes ORDER BY owner_key, workspace_key, role_id').all();

    const runningSessionIds = new Set<string>(['home-b']);
    const lifecycle = new SessionLifecycleAppService({
      getTaskManager: () => ({
        getSessionState: (id: string) => ({ status: runningSessionIds.has(id) ? 'running' : 'idle' }),
        hasActivePrimaryRun: (id: string) => runningSessionIds.has(id),
      }) as unknown as import('../../../src/host/task').TaskManager,
      getConfigService: () => null,
      getCurrentSessionId: () => null,
      setCurrentSessionId: vi.fn(),
      getWorkingDirectory: () => undefined,
      durableRunReadService: {
        hasActiveSessionRoot: async (id: string) => id === 'wake-waiting',
        readSessionReplay: async (id: string): Promise<DurableRunView> => {
          if (id === 'wake-waiting') {
            return {
              source: 'durable',
              consumer: 'session_replay',
              runId: 'run-wake-1',
              sessionId: id,
              status: 'waiting',
              engine: { kind: 'native' },
              terminal: false,
              hasActionablePendingInput: true,
            };
          }
          return {
            source: 'legacy',
            consumer: 'session_replay',
            runId: null,
            sessionId: id,
            status: 'idle',
            engine: null,
            terminal: false,
          };
        },
      },
    });

    // Invoke through the real session domain IPC route
    const handlers = new Map<string, (_event: unknown, req: unknown) => Promise<unknown>>();
    const target: Parameters<typeof installDomainRoutes>[0] = {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (_event: unknown, req: unknown) => Promise<unknown>);
      },
    };
    installDomainRoutes(target, sessionRoutes, {
      sessions: async () => lifecycle,
    } as unknown as SessionCommandContext);

    const invoke = handlers.get(IPC_DOMAINS.SESSION);
    expect(invoke).toBeDefined();
    const response = await invoke!(undefined, { action: 'expertRosterActivity' }) as {
      success: boolean;
      data: ExpertRosterActivity;
    };

    expect(response.success).toBe(true);
    expect(Object.keys(response.data).sort()).toEqual(['analyst', 'writer']);

    expect(response.data.analyst).toEqual([
      {
        sessionId: 'home-a',
        title: 'Analyst Alpha',
        workspace: 'Workspace Alpha',
        workspaceKey: 'project:proj-a',
        bound: true,
        updatedAt: 500,
        kind: 'home',
        busy: false,
        waiting: false,
      },
      {
        sessionId: 'side-1',
        title: 'Side Q&A',
        workspace: 'Workspace Alpha',
        updatedAt: 450,
        kind: 'side',
        busy: false,
        waiting: false,
      },
      {
        sessionId: 'home-b',
        title: 'Analyst Beta',
        workspace: 'Workspace Beta',
        workspaceKey: 'project:proj-b',
        updatedAt: 400,
        kind: 'home',
        busy: true,
        waiting: false,
      },
    ]);

    expect(response.data.writer).toEqual([
      {
        sessionId: 'wake-waiting',
        title: 'Scheduled brief',
        workspace: null,
        updatedAt: 600,
        kind: 'wake',
        busy: true,
        waiting: true,
      },
    ]);

    // expert_homes must be completely unchanged by the read
    const homesAfter = db.prepare('SELECT * FROM expert_homes ORDER BY owner_key, workspace_key, role_id').all();
    expect(homesAfter).toEqual(homesBefore);
  });

  it('G1: honors live expert_homes bindings per workspace, excludes unbound idle chats, keeps unbound waiting chat as non-home, preserves unbound/same-name workspaces, and never writes expert_homes', async () => {
    // Second workspace with the SAME display name ('Workspace Alpha') and NO binding
    db.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-a-dup', 'Workspace Alpha');
    // Third workspace whose expert_homes row points to an archived session (stale binding)
    db.prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run('proj-stale', 'Workspace Stale');

    // Bound workspace proj-a: 1 bound chat, 2 older unbound idle chats, 1 unbound waiting chat
    insertSession({
      id: 'home-bound',
      title: 'Bound Main Chat',
      projectId: 'proj-a',
      workingDirectory: join(dir, 'alpha'),
      updatedAt: 500,
      metadata: { expertThread: { roleId: 'analyst', setAt: 50 }, projectPinned: true },
    });
    insertSession({
      id: 'unbound-idle-1',
      title: 'Older Unbound Idle 1',
      projectId: 'proj-a',
      workingDirectory: join(dir, 'alpha'),
      updatedAt: 300,
      metadata: { expertThread: { roleId: 'analyst', setAt: 20 }, projectPinned: true },
    });
    insertSession({
      id: 'unbound-idle-2',
      title: 'Older Unbound Idle 2',
      projectId: 'proj-a',
      workingDirectory: join(dir, 'alpha'),
      updatedAt: 200,
      metadata: { expertThread: { roleId: 'analyst', setAt: 10 }, projectPinned: true },
    });
    insertSession({
      id: 'unbound-waiting',
      title: 'Unbound Waiting Chat',
      projectId: 'proj-a',
      workingDirectory: join(dir, 'alpha'),
      updatedAt: 400,
      metadata: { expertThread: { roleId: 'analyst', setAt: 30 }, projectPinned: true },
    });

    // Unbound workspace with the SAME display name ('Workspace Alpha')
    insertSession({
      id: 'unbound-ws-1',
      title: 'Same Name Workspace Chat 1',
      projectId: 'proj-a-dup',
      workingDirectory: join(dir, 'alpha-dup'),
      updatedAt: 350,
      metadata: { expertThread: { roleId: 'analyst', setAt: 25 }, projectPinned: true },
    });
    insertSession({
      id: 'unbound-ws-2',
      title: 'Same Name Workspace Chat 2',
      projectId: 'proj-a-dup',
      workingDirectory: join(dir, 'alpha-dup'),
      updatedAt: 250,
      metadata: { expertThread: { roleId: 'analyst', setAt: 15 }, projectPinned: true },
    });

    // Workspace with stale binding (bound session is archived)
    insertSession({
      id: 'archived-bound',
      title: 'Archived Bound',
      projectId: 'proj-stale',
      status: 'archived',
      updatedAt: 450,
      metadata: { expertThread: { roleId: 'analyst', setAt: 35 }, projectPinned: true },
    });
    insertSession({
      id: 'stale-ws-live',
      title: 'Live Chat After Archived Binding',
      projectId: 'proj-stale',
      updatedAt: 150,
      metadata: { expertThread: { roleId: 'analyst', setAt: 12 }, projectPinned: true },
    });

    db.prepare('INSERT INTO expert_homes(owner_key, workspace_key, role_id, session_id) VALUES (?, ?, ?, ?)')
      .run(JSON.stringify('owner-1'), 'project:proj-a', 'analyst', 'home-bound');
    db.prepare('INSERT INTO expert_homes(owner_key, workspace_key, role_id, session_id) VALUES (?, ?, ?, ?)')
      .run(JSON.stringify('owner-1'), 'project:proj-stale', 'analyst', 'archived-bound');

    // Real SQLite pending_approvals row marks unbound-waiting as waiting
    const repo = new PendingApprovalRepository(db);
    repo.insert({
      id: 'pa-unbound-waiting',
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: null,
      payload: { argsRef: { sessionId: 'unbound-waiting' }, toolName: 'write_file' },
      submittedAt: 410,
    });

    const homesBefore = db.prepare('SELECT * FROM expert_homes ORDER BY owner_key, workspace_key, role_id').all();

    const lifecycle = new SessionLifecycleAppService({
      getTaskManager: () => ({
        getSessionState: () => ({ status: 'idle' }),
        hasActivePrimaryRun: () => false,
      }) as unknown as import('../../../src/host/task').TaskManager,
      getConfigService: () => null,
      getCurrentSessionId: () => null,
      setCurrentSessionId: vi.fn(),
      getWorkingDirectory: () => undefined,
    });

    const handlers = new Map<string, (_event: unknown, req: unknown) => Promise<unknown>>();
    installDomainRoutes(
      { handle: (channel, handler) => { handlers.set(channel, handler as (_event: unknown, req: unknown) => Promise<unknown>); } },
      sessionRoutes,
      { sessions: async () => lifecycle } as unknown as SessionCommandContext,
    );

    const response = await handlers.get(IPC_DOMAINS.SESSION)!(undefined, { action: 'expertRosterActivity' }) as {
      success: boolean;
      data: ExpertRosterActivity;
    };

    expect(response.success).toBe(true);
    const chats = response.data.analyst ?? [];
    expect(chats.map((c) => c.sessionId)).toEqual([
      'home-bound',
      'unbound-waiting',
      'unbound-ws-1',
      'unbound-ws-2',
      'stale-ws-live',
    ]);
    // Bound chat is the only main chat in proj-a
    expect(chats.find((c) => c.sessionId === 'home-bound')).toMatchObject({
      kind: 'home',
      workspace: 'Workspace Alpha',
      waiting: false,
    });
    // Older unbound waiting chat stays reachable, but NOT as a main chat
    expect(chats.find((c) => c.sessionId === 'unbound-waiting')).toMatchObject({
      waiting: true,
    });
    expect(chats.find((c) => c.sessionId === 'unbound-waiting')?.kind).not.toBe('home');
    // Unbound workspace with same display name and stale-binding workspace still list their homes
    expect(chats.find((c) => c.sessionId === 'unbound-ws-1')?.kind).toBe('home');
    expect(chats.find((c) => c.sessionId === 'unbound-ws-2')?.kind).toBe('home');
    expect(chats.find((c) => c.sessionId === 'stale-ws-live')?.kind).toBe('home');

    // Read must never write to expert_homes
    const homesAfter = db.prepare('SELECT * FROM expert_homes ORDER BY owner_key, workspace_key, role_id').all();
    expect(homesAfter).toEqual(homesBefore);
  });

  it('G2: runs production listActionablePendingInputSessionIds through expertRosterActivity against real SQLite pending_approvals rows', async () => {
    insertSession({
      id: 'home-pending-payload',
      title: 'Waiting Via Payload',
      projectId: 'proj-a',
      updatedAt: 500,
      metadata: { expertThread: { roleId: 'analyst', setAt: 10 }, projectPinned: true },
    });
    insertSession({
      id: 'wake-pending-payload',
      title: 'Wake Waiting Via Payload',
      status: 'running',
      updatedAt: 480,
      origin: { kind: 'cron', name: 'role-proactivity', metadata: { roleId: 'writer', trigger: 'cadence' } },
    });
    insertSession({
      id: 'home-resolved-approved',
      title: 'Already Approved',
      projectId: 'proj-b',
      updatedAt: 450,
      metadata: { expertThread: { roleId: 'reviewer', setAt: 20 }, projectPinned: true },
    });
    insertSession({
      id: 'home-resolved-rejected',
      title: 'Already Rejected',
      projectId: 'proj-b',
      updatedAt: 420,
      metadata: { expertThread: { roleId: 'planner', setAt: 30 }, projectPinned: true },
    });

    const repo = new PendingApprovalRepository(db);
    // Pending tool_approval carrying sessionId in payload.argsRef (coordinatorId intentionally null)
    repo.insert({
      id: 'pa-pending-argsref',
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: null,
      payload: { argsRef: { sessionId: 'home-pending-payload' }, toolName: 'write_file' },
      submittedAt: 500,
    });
    // Pending user_question carrying sessionId directly in payload (coordinatorId intentionally null)
    repo.insert({
      id: 'pa-pending-direct',
      kind: 'user_question',
      agentId: null,
      agentName: null,
      coordinatorId: null,
      payload: { sessionId: 'wake-pending-payload', prompt: 'Proceed?' },
      submittedAt: 480,
    });
    // Resolved (approved) row must NOT count
    repo.insert({
      id: 'pa-resolved-approved',
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: null,
      payload: { sessionId: 'home-resolved-approved' },
      submittedAt: 440,
    });
    repo.resolve({
      id: 'pa-resolved-approved',
      status: 'approved',
      feedback: 'Approved by user',
      resolvedAt: 450,
    });
    // Resolved (rejected) row must NOT count
    repo.insert({
      id: 'pa-resolved-rejected',
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: null,
      payload: { sessionId: 'home-resolved-rejected' },
      submittedAt: 410,
    });
    repo.resolve({
      id: 'pa-resolved-rejected',
      status: 'rejected',
      feedback: 'Denied by user',
      resolvedAt: 420,
    });

    const lifecycle = new SessionLifecycleAppService({
      getTaskManager: () => ({
        getSessionState: () => ({ status: 'idle' }),
        hasActivePrimaryRun: () => false,
      }) as unknown as import('../../../src/host/task').TaskManager,
      getConfigService: () => null,
      getCurrentSessionId: () => null,
      setCurrentSessionId: vi.fn(),
      getWorkingDirectory: () => undefined,
    });

    const handlers = new Map<string, (_event: unknown, req: unknown) => Promise<unknown>>();
    installDomainRoutes(
      { handle: (channel, handler) => { handlers.set(channel, handler as (_event: unknown, req: unknown) => Promise<unknown>); } },
      sessionRoutes,
      { sessions: async () => lifecycle } as unknown as SessionCommandContext,
    );

    const invoke = handlers.get(IPC_DOMAINS.SESSION)!;
    const first = await invoke(undefined, { action: 'expertRosterActivity' }) as {
      success: boolean;
      data: ExpertRosterActivity;
    };

    expect(first.success).toBe(true);
    expect(first.data.analyst?.[0]).toMatchObject({ sessionId: 'home-pending-payload', waiting: true });
    expect(first.data.writer?.[0]).toMatchObject({ sessionId: 'wake-pending-payload', kind: 'wake', waiting: true });
    expect(first.data.reviewer?.[0]).toMatchObject({ sessionId: 'home-resolved-approved', waiting: false });
    expect(first.data.planner?.[0]).toMatchObject({ sessionId: 'home-resolved-rejected', waiting: false });

    // Resolving/revoking the pending approval removes waiting on the next read without affecting still-pending rows
    repo.resolve({
      id: 'pa-pending-argsref',
      status: 'rejected',
      feedback: 'Revoked',
      resolvedAt: 600,
    });
    const afterResolve = await invoke(undefined, { action: 'expertRosterActivity' }) as {
      success: boolean;
      data: ExpertRosterActivity;
    };
    expect(afterResolve.data.analyst?.[0]).toMatchObject({ sessionId: 'home-pending-payload', waiting: false });
    expect(afterResolve.data.writer?.[0]).toMatchObject({ sessionId: 'wake-pending-payload', waiting: true });
  });
});
