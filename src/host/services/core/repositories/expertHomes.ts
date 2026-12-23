import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExpertHomeRequest, ExpertHomeResult, ExpertHomeLinks } from '../../../../shared/contract/expertThread';
import { SESSION_PROJECT_PINNED_METADATA_KEY, UNSORTED_PROJECT_ID } from '../../../../shared/contract/project';
import { isPlannedSessionWorkDirectory } from '../../../config/sessionWorkDirectory';

interface Row {
  id: string;
  title: string;
  updated_at: number;
  working_directory: string | null;
  project_id: string | null;
  name: string | null;
  space_promoted_at: number | null;
  pinned: number | null;
  role: string | null;
}

const live = `SELECT s.id,s.title,s.updated_at,s.working_directory,s.project_id,
  p.name,p.space_promoted_at,json_extract(s.metadata,'$.${SESSION_PROJECT_PINNED_METADATA_KEY}') pinned,
  json_extract(s.metadata,'$.expertThread.roleId') role
  FROM sessions s LEFT JOIN projects p ON p.id=s.project_id
  WHERE s.user_id IS ? AND s.is_deleted=0 AND s.status!='archived'`;

// Match getSidebarGroupKeyForSession. Quick chats must not inherit another task's directory.
function workspace(row?: Row) {
  const dir = row?.working_directory?.trim();
  const project = row?.project_id && row.project_id !== UNSORTED_PROJECT_ID ? row.project_id : undefined;
  if (project && (row?.pinned || row?.space_promoted_at != null || !dir || !isPlannedSessionWorkDirectory(dir))) {
    return { key: 'project:' + project, name: row?.name || (dir && basename(dir)) || null, project, dir };
  }
  if (dir && !isPlannedSessionWorkDirectory(dir)) return { key: 'path:' + dir, name: basename(dir), dir };
  return { key: 'quick', name: null };
}

function link(row: Row) {
  return { sessionId: row.id, title: row.title, updatedAt: row.updated_at, workspace: workspace(row).name };
}

function owned(db: Database.Database, owner: string | null, id: string) {
  return db.prepare(live + ' AND s.id=?').get(owner, id) as Row | undefined;
}

export async function resolveExpertHome(
  db: Database.Database, owner: string | null, request: ExpertHomeRequest,
  create: (options: { id: string; title: string; projectId?: string; workingDirectory?: string;
    metadata: { expertThread: { roleId: string; setAt: number } }; commit: (write: () => void) => void }) => Promise<unknown>,
  now = Date.now(),
): Promise<ExpertHomeResult> {
  const { roleId, choiceId, workspaceSessionId } = request;
  function target() {
    const source = workspaceSessionId ? owned(db, owner, workspaceSessionId) : undefined;
    if (workspaceSessionId && !source) throw new Error('SESSION_NOT_FOUND');
    return workspace(source);
  }
  const scope = target();
  const key = [JSON.stringify(owner), scope.key, roleId];
  const id = 'session_' + randomUUID();
  const decide = db.transaction((write?: () => void): ExpertHomeResult | undefined => {
    if (target().key !== scope.key) throw new Error('WORKSPACE_CHANGED');
    const binding = db.prepare(`SELECT session_id FROM expert_homes
      WHERE owner_key=? AND workspace_key=? AND role_id=?`).get(...key) as { session_id: string | null } | undefined;
    if (binding?.session_id) {
      const row = owned(db, owner, binding.session_id);
      if (row?.role === roleId && workspace(row).key === scope.key) return { kind: 'home', sessionId: row.id };
    }
    const candidates = binding ? [] : (db.prepare(live + ` AND json_extract(s.metadata,'$.expertThread.roleId')=?
      AND NOT EXISTS (SELECT 1 FROM expert_homes h WHERE h.session_id=s.id)
      ORDER BY s.updated_at DESC,s.id`).all(owner, roleId) as Row[]).filter(row => workspace(row).key === scope.key);
    if (choiceId && !candidates.some(row => row.id === choiceId)) throw new Error('INVALID_EXPERT_HOME');
    if (!choiceId && candidates.length > 1) return { kind: 'choose', candidates: candidates.map(link) };
    const selected = choiceId || candidates[0]?.id;
    if (!selected) {
      if (!write) return;
      write();
      const created = owned(db, owner, id);
      if (created?.role !== roleId || workspace(created).key !== scope.key) throw new Error('INVALID_EXPERT_HOME');
    }
    const sessionId = selected || id;
    db.prepare(`INSERT INTO expert_homes(owner_key,workspace_key,role_id,session_id) VALUES (?,?,?,?)
      ON CONFLICT(owner_key,workspace_key,role_id) DO UPDATE SET session_id=excluded.session_id`).run(...key, sessionId);
    return { kind: 'home', sessionId };
  });
  const existing = decide.immediate();
  if (existing) return existing;

  // Prepare the normal session outside SQLite. Recheck under the writer lock before
  // inserting, aborting the losing manager before it can publish a phantom session.
  const lost = new Error('EXPERT_HOME_ALREADY_RESOLVED');
  let result: ExpertHomeResult | undefined;
  try {
    await create({
      id, title: request.title || roleId, projectId: scope.project, workingDirectory: scope.dir,
      metadata: { expertThread: { roleId, setAt: now } },
      commit(write) {
        result = decide.immediate(write);
        if (result?.kind !== 'home' || result.sessionId !== id) throw lost;
      },
    });
  } catch (error) {
    if (error !== lost) throw error;
  }
  if (!result) throw new Error('EXPERT_HOME_NOT_COMMITTED');
  return result;
}

export function expertHomeLinks(db: Database.Database, owner: string | null, id: string,
  busy: (id: string) => boolean): ExpertHomeLinks {
  const current = owned(db, owner, id);
  if (!current?.role) return { homes: [], sides: [] };
  const bound = db.prepare(live + ` AND json_extract(s.metadata,'$.expertThread.roleId')=?
    AND EXISTS (SELECT 1 FROM expert_homes h WHERE h.session_id=s.id AND h.owner_key=?
      AND h.role_id=?)`).all(owner, current.role, JSON.stringify(owner), current.role) as Row[];
  if (!bound.some(row => row.id === id)) return { homes: [], sides: [] };
  const sides = db.prepare(live + ` AND json_extract(s.metadata,'$.expertSide.homeId')=?
    AND json_extract(s.metadata,'$.expertSide.roleId')=? ORDER BY s.updated_at DESC`).all(owner,id,current.role) as Row[];
  return {
    homes: bound.filter(row => workspace(row).key !== workspace(current).key).map(link),
    sides: sides.map(row => ({ ...link(row), busy: busy(row.id) })),
  };
}
