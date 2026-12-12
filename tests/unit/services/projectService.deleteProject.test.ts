import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  linkProjectIdToMeta: vi.fn().mockResolvedValue(undefined),
}));
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../src/host/services/core/database/indexes';
import { ProjectRepository } from '../../../src/host/services/core/repositories/ProjectRepository';
import { ProjectService } from '../../../src/host/services/project/projectService';
import { ProjectUpdateError } from '../../../src/host/services/project/projectUpdateError';
import { getProjectKey } from '../../../src/host/services/roleAssets/roleAssetPaths';
import { UNSORTED_PROJECT_ID, type Project } from '../../../src/shared/contract/project';

const NOW = 1_700_000_000_000;

const noopLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Parameters<typeof applySchema>[1];

function seedProject(repo: ProjectRepository, id: string, workspacePath: string, now = NOW): Project {
  const project: Project = {
    id,
    name: 'Weekly Report',
    workspacePath,
    workspaceKey: getProjectKey(workspacePath),
    status: 'active',
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    spacePromotedAt: null,
  };
  repo.upsertProject(project);
  repo.upsertSource({
    id: `psrc_${id}_primary`,
    projectId: id,
    path: workspacePath,
    canonicalPath: workspacePath,
    role: 'primary',
    access: 'read_write',
    trustState: 'trusted',
    identityDev: '1',
    identityIno: '2',
    createdAt: now,
    updatedAt: now,
  });
  return project;
}

function seedSession(
  db: BetterSqlite3.Database,
  id: string,
  projectId: string,
  opts: { status?: string; isDeleted?: number; workingDir?: string } = {},
): void {
  db.prepare(`
    INSERT INTO sessions (id, title, model_provider, model_name, working_directory, project_id, status, is_deleted, created_at, updated_at)
    VALUES (?, ?, 'p', 'm', ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    `title_${id}`,
    opts.workingDir ?? '/work/weekly-report',
    projectId,
    opts.status ?? 'idle',
    opts.isDeleted ?? 0,
    NOW,
    NOW,
  );
}

describe('ProjectService.deleteProject', () => {
  let db: BetterSqlite3.Database;
  let repo: ProjectRepository;
  let service: ProjectService;

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, noopLogger);
    applySessionsMigrations(db, noopLogger);
    applyIndexes(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_branches (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project_id TEXT
      )
    `);
    repo = new ProjectRepository(db);
    service = new ProjectService(() => repo);
  });

  afterEach(() => {
    db.close();
  });

  it('archives a mixed-session project (unlocked + conversation_branches) without throwing or moving any session', () => {
    const project = seedProject(repo, 'proj_weekly', '/work/weekly-report');
    seedSession(db, 'sess_unlocked', project.id);
    seedSession(db, 'sess_immutable', project.id);
    db.prepare('INSERT INTO conversation_branches (id, session_id, project_id) VALUES (?, ?, ?)')
      .run('br_1', 'sess_immutable', project.id);

    const deleted = service.deleteProject(project.id, NOW + 500);
    expect(deleted).toBe(true);

    const row = db.prepare('SELECT status, is_deleted, archived_at, updated_at FROM projects WHERE id = ?')
      .get(project.id) as { status: string; is_deleted: number; archived_at: number | null; updated_at: number };
    expect(row).toEqual({
      status: 'archived',
      is_deleted: 0,
      archived_at: NOW + 500,
      updated_at: NOW + 500,
    });

    const sessions = db.prepare('SELECT id, project_id FROM sessions ORDER BY id ASC')
      .all() as Array<{ id: string; project_id: string }>;
    expect(sessions).toEqual([
      { id: 'sess_immutable', project_id: project.id },
      { id: 'sess_unlocked', project_id: project.id },
    ]);
    expect(repo.listSessionIds(UNSORTED_PROJECT_ID)).toEqual([]);
    expect(repo.listSources(project.id)).toHaveLength(1);
  });

  it('soft-deletes atomically when no session has immutable conversation history', () => {
    const project = seedProject(repo, 'proj_plain', '/work/plain');
    seedSession(db, 'sess_a', project.id);
    seedSession(db, 'sess_b', project.id);

    const deleted = service.deleteProject(project.id, NOW + 600);
    expect(deleted).toBe(true);

    const row = db.prepare('SELECT is_deleted, status FROM projects WHERE id = ?')
      .get(project.id) as { is_deleted: number; status: string };
    expect(row.is_deleted).toBe(1);
    expect(repo.listSources(project.id)).toEqual([]);
    expect(repo.listSessionIds(UNSORTED_PROJECT_ID).sort()).toEqual(['sess_a', 'sess_b']);
  });

  it('rolls back earlier session reassignments inside the soft-delete transaction if a later step throws', () => {
    const project = seedProject(repo, 'proj_atomic', '/work/atomic');
    seedSession(db, 'sess_first', project.id);
    seedSession(db, 'sess_second', project.id);
    const origDeleteSources = repo.deleteSources.bind(repo);
    vi.spyOn(repo, 'deleteSources').mockImplementationOnce(() => {
      throw new Error('simulated failure mid-transaction');
    });

    expect(() => service.deleteProject(project.id, NOW + 700)).toThrow('simulated failure mid-transaction');
    expect(repo.listSessionIds(project.id).sort()).toEqual(['sess_first', 'sess_second']);
    expect(repo.listSessionIds(UNSORTED_PROJECT_ID)).toEqual([]);
    expect(repo.getProject(project.id)?.status).toBe('active');
    vi.spyOn(repo, 'deleteSources').mockImplementation(origDeleteSources);
  });

  it('throws PROJECT_DELETE_RUNNING_TASK when the project has a running session', () => {
    const project = seedProject(repo, 'proj_busy', '/work/busy');
    seedSession(db, 'sess_running', project.id, { status: 'running' });

    let caught: unknown;
    try {
      service.deleteProject(project.id, NOW + 800);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProjectUpdateError);
    expect((caught as ProjectUpdateError).code).toBe('PROJECT_DELETE_RUNNING_TASK');
    expect(repo.getProject(project.id)?.status).toBe('active');
    expect(repo.listSessionIds(project.id)).toEqual(['sess_running']);
  });

  it('returns false for UNSORTED_PROJECT_ID and missing projects', () => {
    expect(service.deleteProject(UNSORTED_PROJECT_ID, NOW)).toBe(false);
    expect(service.deleteProject('proj_missing', NOW)).toBe(false);
  });

  it('hasImmutableSessionHistory ignores deleted sessions, unsorted branch rows, and missing table', () => {
    const project = seedProject(repo, 'proj_edge', '/work/edge');
    seedSession(db, 'sess_deleted', project.id, { isDeleted: 1 });
    seedSession(db, 'sess_unsorted_branch', project.id);
    db.prepare('INSERT INTO conversation_branches (id, session_id, project_id) VALUES (?, ?, ?)')
      .run('br_del', 'sess_deleted', project.id);
    db.prepare('INSERT INTO conversation_branches (id, session_id, project_id) VALUES (?, ?, ?)')
      .run('br_unsorted', 'sess_unsorted_branch', UNSORTED_PROJECT_ID);

    expect(repo.hasImmutableSessionHistory(project.id)).toBe(false);

    db.exec('DROP TABLE conversation_branches');
    expect(repo.hasImmutableSessionHistory(project.id)).toBe(false);
  });

  it('does not route new sessions or workspace lookups back to a project archived by deleteProject', async () => {
    const workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), 'neo-archive-reopen-')));
    try {
      const archived = seedProject(repo, 'proj_weekly_archived', workspaceDir);
      seedSession(db, 'sess_old_immutable', archived.id, { workingDir: workspaceDir });
      db.prepare('INSERT INTO conversation_branches (id, session_id, project_id) VALUES (?, ?, ?)')
        .run('br_old', 'sess_old_immutable', archived.id);

      expect(service.deleteProject(archived.id, NOW + 500)).toBe(true);
      expect(repo.getProject(archived.id)?.status).toBe('archived');

      // Workspace lookups must ignore the archived project so webSessionStore / new sessions never bind to it.
      expect(service.getProjectForWorkspace(workspaceDir)).toBeUndefined();
      expect(service.findProjectForWorkspace(workspaceDir)).toBeUndefined();

      // A new session selecting the same folder must mint a fresh active project instead of attaching to the archived one.
      const fresh = await service.ensureProjectForWorkspace(workspaceDir, NOW + 1000);
      expect(fresh.id).not.toBe(archived.id);
      expect(fresh.status).toBe('active');
      expect(service.getProjectForWorkspace(workspaceDir)?.id).toBe(fresh.id);
      expect(service.findProjectForWorkspace(workspaceDir)?.id).toBe(fresh.id);

      // The archived project keeps its original session and primary source untouched so it remains restorable.
      expect(repo.getProject(archived.id)?.status).toBe('archived');
      expect(repo.listSessionIds(archived.id)).toEqual(['sess_old_immutable']);
      expect(repo.listSources(archived.id)).toHaveLength(1);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});
