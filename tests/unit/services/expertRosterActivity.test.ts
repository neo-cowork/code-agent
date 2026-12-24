import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { listExpertRosterCandidates } from '../../../src/host/services/core/repositories/expertHomes';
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

vi.mock('../../../src/host/services/infra/sessionExpertHomes', () => ({
  listCurrentOwnerRosterCandidates: () => listExpertRosterCandidates(db, currentOwner),
}));

vi.mock('../../../src/host/app/sessionActionablePendingInput', () => ({
  listActionablePendingInputSessionIds: () => {
    const ids = new Set<string>();
    const rows = db.prepare("SELECT payload_json, coordinator_id FROM pending_approvals WHERE status='pending'").all() as Array<{
      payload_json: string;
      coordinator_id: string | null;
    }>;
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload_json) as { sessionId?: string };
        if (parsed.sessionId) {
          ids.add(parsed.sessionId);
          continue;
        }
      } catch {
        // ignore
      }
      if (row.coordinator_id) ids.add(row.coordinator_id);
    }
    return ids;
  },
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
});
