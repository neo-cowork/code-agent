// ============================================================================
// WorktreeRepository - CRUD persistence for session_worktrees
// ============================================================================

import type BetterSqlite3 from 'better-sqlite3';
import type {
  WorkspaceWorktreeKind,
  WorkspaceWorktreeRecord,
  WorkspaceWorktreeStatus,
} from '../../../../shared/contract/worktree';

type SQLiteRow = Record<string, unknown>;

const ACTIVE_STATUSES: readonly WorkspaceWorktreeStatus[] = ['active', 'in_review', 'conflict'];

function rowToWorktree(row: SQLiteRow): WorkspaceWorktreeRecord {
  return {
    id: String(row.id),
    sessionId: row.session_id == null ? null : String(row.session_id),
    projectId: row.project_id == null ? null : String(row.project_id),
    repoRoot: String(row.repo_root),
    worktreePath: String(row.worktree_path),
    branchName: String(row.branch_name),
    baseBranch: String(row.base_branch),
    parentWorktreeId: row.parent_worktree_id == null ? null : String(row.parent_worktree_id),
    ownerMemberId: row.owner_member_id == null ? null : String(row.owner_member_id),
    kind: row.kind as WorkspaceWorktreeKind,
    status: row.status as WorkspaceWorktreeStatus,
    note: row.note == null ? null : String(row.note),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface ListWorktreesFilter {
  projectId?: string;
  sessionId?: string;
  includeInactive?: boolean;
}

export interface UpdateWorktreeStatusPatch {
  status?: WorkspaceWorktreeStatus;
  note?: string | null;
}

export class WorktreeRepository {
  constructor(private readonly db: BetterSqlite3.Database) {}

  create(record: WorkspaceWorktreeRecord): WorkspaceWorktreeRecord {
    this.db.prepare(`
      INSERT INTO session_worktrees (
        id, session_id, project_id, repo_root, worktree_path,
        branch_name, base_branch, parent_worktree_id, owner_member_id,
        kind, status, note, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.sessionId ?? null,
      record.projectId ?? null,
      record.repoRoot,
      record.worktreePath,
      record.branchName,
      record.baseBranch,
      record.parentWorktreeId ?? null,
      record.ownerMemberId ?? null,
      record.kind,
      record.status,
      record.note ?? null,
      record.createdAt,
      record.updatedAt,
    );
    return { ...record };
  }

  getById(id: string): WorkspaceWorktreeRecord | null {
    const row = this.db.prepare(`
      SELECT * FROM session_worktrees WHERE id = ? LIMIT 1
    `).get(id) as SQLiteRow | undefined;
    return row ? rowToWorktree(row) : null;
  }

  getByPath(worktreePath: string): WorkspaceWorktreeRecord | null {
    const row = this.db.prepare(`
      SELECT * FROM session_worktrees WHERE worktree_path = ? LIMIT 1
    `).get(worktreePath) as SQLiteRow | undefined;
    return row ? rowToWorktree(row) : null;
  }

  list(filter?: ListWorktreesFilter): WorkspaceWorktreeRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.projectId) {
      clauses.push('project_id = ?');
      params.push(filter.projectId);
    }
    if (filter?.sessionId) {
      clauses.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (!filter?.includeInactive) {
      const placeholders = ACTIVE_STATUSES.map(() => '?').join(', ');
      clauses.push(`status IN (${placeholders})`);
      params.push(...ACTIVE_STATUSES);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`
      SELECT * FROM session_worktrees
      ${where}
      ORDER BY created_at ASC, id ASC
    `).all(...params) as SQLiteRow[];
    return rows.map(rowToWorktree);
  }

  listChildren(parentWorktreeId: string): WorkspaceWorktreeRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM session_worktrees
      WHERE parent_worktree_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(parentWorktreeId) as SQLiteRow[];
    return rows.map(rowToWorktree);
  }

  /**
   * Returns 1-based depth of an existing worktree (root = 1, child of root = 2, ...).
   * Returns 0 if the record does not exist.
   */
  getNestingDepth(worktreeId: string): number {
    let depth = 0;
    let currentId: string | null = worktreeId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const row = this.db.prepare(`
        SELECT parent_worktree_id FROM session_worktrees WHERE id = ? LIMIT 1
      `).get(currentId) as { parent_worktree_id: string | null } | undefined;
      if (!row) return 0;
      depth += 1;
      currentId = row.parent_worktree_id;
    }
    return depth;
  }

  updateStatus(
    id: string,
    patch: UpdateWorktreeStatusPatch,
    updatedAt?: number,
  ): WorkspaceWorktreeRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const nextStatus = patch.status ?? existing.status;
    const nextNote = patch.note !== undefined ? patch.note : existing.note;
    const ts = updatedAt ?? Date.now();

    this.db.prepare(`
      UPDATE session_worktrees
      SET status = ?, note = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, nextNote, ts, id);

    return this.getById(id);
  }

  bindSession(
    id: string,
    sessionId: string | null,
    updatedAt?: number,
  ): WorkspaceWorktreeRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const ts = updatedAt ?? Date.now();
    this.db.prepare(`
      UPDATE session_worktrees
      SET session_id = ?, updated_at = ?
      WHERE id = ?
    `).run(sessionId, ts, id);

    return this.getById(id);
  }

  delete(id: string): boolean {
    const result = this.db.prepare(`DELETE FROM session_worktrees WHERE id = ?`).run(id);
    return result.changes > 0;
  }
}
