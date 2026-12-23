import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { ProjectRepository } from '../../../src/host/services/core/repositories/ProjectRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { WorktreeRepository } from '../../../src/host/services/core/repositories/WorktreeRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import type { WorkspaceWorktreeRecord } from '../../../src/shared/contract/worktree';

const silentLogger = createLogger('WorktreeRepositoryTest');

describe('WorktreeRepository & Session executionMode persistence', () => {
  let db: Database.Database;
  let worktreeRepo: WorktreeRepository;
  let sessionRepo: SessionRepository;
  let projectRepo: ProjectRepository;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applySchema(db, silentLogger);
    applySessionsMigrations(db, silentLogger);
    worktreeRepo = new WorktreeRepository(db);
    sessionRepo = new SessionRepository(db);
    projectRepo = new ProjectRepository(db);

    projectRepo.upsertProject({
      id: 'proj_1',
      name: 'Demo Space',
      workspacePath: '/tmp/demo',
      workspaceKey: 'demo',
      status: 'active',
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      spacePromotedAt: 1000,
      cloudProjectId: null,
      sourceRevision: 0,
    });
  });

  afterEach(() => {
    db.close();
  });

  it('persists and hydrates session executionMode', () => {
    sessionRepo.createSession({
      id: 'sess_local',
      title: 'Local Session',
      modelConfig: { provider: 'openai', model: 'gpt-4o' },
      createdAt: 1000,
      updatedAt: 1000,
    });
    sessionRepo.createSession({
      id: 'sess_wt',
      title: 'Worktree Session',
      modelConfig: { provider: 'openai', model: 'gpt-4o' },
      executionMode: 'worktree',
      projectId: 'proj_1',
      createdAt: 1000,
      updatedAt: 1000,
    });

    expect(sessionRepo.getSession('sess_local')?.executionMode).toBe('local');
    expect(sessionRepo.getSession('sess_wt')?.executionMode).toBe('worktree');

    sessionRepo.updateSession('sess_local', { executionMode: 'worktree', updatedAt: 2000 });
    expect(sessionRepo.getSession('sess_local')?.executionMode).toBe('worktree');
  });

  it('performs full CRUD, parent depth queries, filtering, and respects explicit updatedAt timestamps', () => {
    sessionRepo.createSession({
      id: 'sess_1',
      title: 'Task 1',
      modelConfig: { provider: 'openai', model: 'gpt-4o' },
      projectId: 'proj_1',
      executionMode: 'worktree',
      createdAt: 1000,
      updatedAt: 1000,
    });

    const rootRecord: WorkspaceWorktreeRecord = {
      id: 'wt_root',
      sessionId: null,
      projectId: 'proj_1',
      repoRoot: '/tmp/repo-a',
      worktreePath: '/tmp/wt/root',
      branchName: 'neo/root-111111',
      baseBranch: 'main',
      parentWorktreeId: null,
      ownerMemberId: null,
      kind: 'session',
      status: 'active',
      note: 'Initial draft',
      createdAt: 1000,
      updatedAt: 1000,
    };

    const childRecord: WorkspaceWorktreeRecord = {
      id: 'wt_child',
      sessionId: 'sess_1',
      projectId: 'proj_1',
      repoRoot: '/tmp/repo-a',
      worktreePath: '/tmp/wt/child',
      branchName: 'neo/child-222222',
      baseBranch: 'neo/root-111111',
      parentWorktreeId: 'wt_root',
      ownerMemberId: 'member_1',
      kind: 'member',
      status: 'in_review',
      note: null,
      createdAt: 1500,
      updatedAt: 1500,
    };

    worktreeRepo.create(rootRecord);
    worktreeRepo.create(childRecord);

    expect(worktreeRepo.getById('wt_root')).toEqual(rootRecord);
    expect(worktreeRepo.getByPath('/tmp/wt/child')).toEqual(childRecord);
    expect(worktreeRepo.getNestingDepth('wt_root')).toBe(1);
    expect(worktreeRepo.getNestingDepth('wt_child')).toBe(2);
    expect(worktreeRepo.getNestingDepth('wt_missing')).toBe(0);
    expect(worktreeRepo.listChildren('wt_root').map((item) => item.id)).toEqual(['wt_child']);

    // Bind session with explicit updatedAt
    const bound = worktreeRepo.bindSession('wt_root', 'sess_1', 3333);
    expect(bound?.sessionId).toBe('sess_1');
    expect(bound?.updatedAt).toBe(3333);

    // Update status and note with explicit updatedAt
    const updated = worktreeRepo.updateStatus(
      'wt_child',
      { status: 'merged', note: 'Ready and merged' },
      4444,
    );
    expect(updated?.status).toBe('merged');
    expect(updated?.note).toBe('Ready and merged');
    expect(updated?.updatedAt).toBe(4444);

    // Active-only filter excludes merged/discarded
    const activeOnly = worktreeRepo.list({ projectId: 'proj_1' });
    expect(activeOnly.map((item) => item.id)).toEqual(['wt_root']);

    const withInactive = worktreeRepo.list({ projectId: 'proj_1', includeInactive: true });
    expect(withInactive.map((item) => item.id)).toEqual(['wt_root', 'wt_child']);

    const bySession = worktreeRepo.list({ sessionId: 'sess_1', includeInactive: true });
    expect(bySession).toHaveLength(2);

    expect(worktreeRepo.delete('wt_child')).toBe(true);
    expect(worktreeRepo.getById('wt_child')).toBeNull();
    expect(worktreeRepo.delete('wt_child')).toBe(false);
  });
});
