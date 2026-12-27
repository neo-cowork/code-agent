import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExpertHomeRequest, ExpertHomeResult, ExpertHomeLinks } from '../../../../shared/contract/expertThread';
import { SESSION_PROJECT_PINNED_METADATA_KEY, UNSORTED_PROJECT_ID } from '../../../../shared/contract/project';
import { getProjectKey } from '../../roleAssets/roleAssetPaths';
import { isPlannedSessionWorkDirectory } from '../../../config/sessionWorkDirectory';
import { SESSION_FTS_SOURCE_WHERE } from '../database/sessionMessagesFts';

interface Row {
  id: string;
  title: string;
  updated_at: number;
  working_directory: string | null;
  project_id: string | null;
  name: string | null;
  space_promoted_at: number | null;
  pinned: number | null;
  archived: number;
  role: string | null;
}

const accessible = `SELECT s.id,s.title,s.updated_at,s.working_directory,s.project_id,
  p.name,p.space_promoted_at,p.status='archived' archived,
  json_type(s.metadata,'$.${SESSION_PROJECT_PINNED_METADATA_KEY}')='true' pinned,
  json_extract(s.metadata,'$.expertThread.roleId') role
  FROM sessions s LEFT JOIN projects p ON p.id=s.project_id
  WHERE s.user_id IS ? AND s.is_deleted=0`;
const live = accessible + " AND s.status!='archived'";

// Match getSidebarGroupKeyForSession. Quick chats must not inherit another task's directory.
function workspace(db: Database.Database, row?: Row): { key: string; name: string | null; dir?: string; project?: string } {
  const dir = row?.working_directory?.trim();
  const project = row?.project_id && row.project_id !== UNSORTED_PROJECT_ID ? row.project_id : undefined;
  if (project && (row?.pinned || row?.space_promoted_at != null || !dir || !isPlannedSessionWorkDirectory(dir))) {
    return { key: 'project:' + project, name: row?.name || (dir && basename(dir)) || null, project, dir };
  }
  if (dir && !isPlannedSessionWorkDirectory(dir)) {
    // Legacy rows may have a directory but no project. Mirror the project
    // service lookup without minting anything when a chooser is cancelled.
    const mapped = db.prepare(`SELECT id, name FROM projects WHERE workspace_key=?
      AND is_deleted=0 AND status!='archived' ORDER BY updated_at DESC LIMIT 1`)
      .get(getProjectKey(dir)) as { id: string; name: string } | undefined;
    if (mapped) return { key: 'project:' + mapped.id, name: mapped.name, dir };
    return { key: 'path:' + dir, name: basename(dir), dir };
  }
  return { key: 'quick', name: null };
}

function link(db: Database.Database, row: Row) {
  return { sessionId: row.id, title: row.title, updatedAt: row.updated_at, workspace: workspace(db, row).name };
}

function owned(db: Database.Database, owner: string | null, id: string) {
  return db.prepare(live + ' AND s.id=?').get(owner, id) as Row | undefined;
}

export async function resolveExpertHome(
  db: Database.Database, owner: string | null, request: ExpertHomeRequest,
  create: (options: { id: string; title: string; projectId?: string; workingDirectory?: string;
    memoryMode?: 'off';
    metadata: { expertThread: { roleId: string; setAt: number } }; commit: (write: () => void) => void }) => Promise<unknown>,
  now = Date.now(),
): Promise<ExpertHomeResult> {
  const { roleId, choiceId, workspaceSessionId } = request;
  function target() {
    const source = workspaceSessionId
      ? db.prepare(accessible + ' AND s.id=?').get(owner, workspaceSessionId) as Row | undefined
      : undefined;
    if (workspaceSessionId && !source) throw new Error('SESSION_NOT_FOUND');
    return { ...workspace(db, source), archived: !!source?.archived };
  }
  const initial = target();
  const id = 'session_' + randomUUID();
  const decide = db.transaction((write?: () => void): ExpertHomeResult | undefined => {
    const scope = target();
    // applySessionProjectOnCreate may have just registered the directory.
    const registered = initial.key.startsWith('path:') && initial.dir === scope.dir && scope.key.startsWith('project:');
    if (scope.key !== initial.key && !registered) throw new Error('WORKSPACE_CHANGED');
    const key = [JSON.stringify(owner), scope.key, roleId];
    const binding = db.prepare(`SELECT session_id FROM expert_homes
      WHERE owner_key=? AND workspace_key=? AND role_id=?`).get(...key) as { session_id: string | null } | undefined;
    if (binding?.session_id) {
      const row = owned(db, owner, binding.session_id);
      if (row?.role === roleId && workspace(db, row).key === scope.key) return { kind: 'home', sessionId: row.id };
    }
    const candidates = binding ? [] : (db.prepare(live + ` AND json_extract(s.metadata,'$.expertThread.roleId')=?
      AND NOT EXISTS (SELECT 1 FROM expert_homes h WHERE h.session_id=s.id)
      ORDER BY s.updated_at DESC,s.id`).all(owner, roleId) as Row[]).filter(row => workspace(db, row).key === scope.key);
    if (choiceId && !candidates.some(row => row.id === choiceId)) throw new Error('INVALID_EXPERT_HOME');
    if (!choiceId && candidates.length > 1) return { kind: 'choose', candidates: candidates.map(row => link(db, row)) };
    const selected = choiceId || candidates[0]?.id;
    if (!selected) {
      if (scope.archived && scope.project) return { kind: 'archivedProject' };
      if (!write) return;
      write();
      const created = owned(db, owner, id);
      if (created?.role !== roleId || workspace(db, created).key !== scope.key) throw new Error('INVALID_EXPERT_HOME');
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
      id, title: request.title || roleId, projectId: initial.project,
      // The project pin belongs to the home. A planned directory belongs only to its original task.
      workingDirectory: initial.dir && !isPlannedSessionWorkDirectory(initial.dir) ? initial.dir : undefined,
      ...(request.memoryMode === 'off' ? { memoryMode: 'off' as const } : {}),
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
    homes: bound.filter(row => workspace(db, row).key !== workspace(db, current).key).map(row => link(db, row)),
    sides: sides.map(row => ({ ...link(db, row), busy: busy(row.id) })),
  };
}

/** Newest visible user message per chat, one statement for all chats. Hidden text follows the message-search rule. */
export function latestVisibleUserMessages(db: Database.Database, sessionIds: readonly string[]): Map<string, string> {
  if (sessionIds.length === 0) return new Map();
  const rows = db.prepare(`SELECT ids.value AS id, (
      SELECT content FROM messages
      WHERE session_id = ids.value AND visibility = 'active' AND role = 'user' AND TRIM(content) != ''
        AND ${SESSION_FTS_SOURCE_WHERE}
      ORDER BY timestamp DESC, messages.rowid DESC LIMIT 1
    ) AS text FROM json_each(?) ids`).all(JSON.stringify(sessionIds)) as Array<{ id: string; text: string | null }>;
  return new Map(rows.flatMap(({ id, text }) => (text === null ? [] : [[id, text] as const])));
}

interface RosterCandidateRow extends Row {
  status: string;
  origin: string | null;
  side_home_id: string | null;
  side_role: string | null;
  wake_role: string | null;
}

export interface ExpertRosterCandidate {
  sessionId: string;
  roleId: string;
  kind: import('../../../../shared/contract/expertThread').ExpertRosterChatKind;
  title: string;
  workspace: string | null;
  workspaceKey?: string;
  bound?: boolean;
  updatedAt: number;
  status: string;
  origin?: import('../../../../shared/contract/session').SessionOrigin;
}

function parseOrigin(raw: string | null): import('../../../../shared/contract/session').SessionOrigin | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? parsed as import('../../../../shared/contract/session').SessionOrigin
      : undefined;
  } catch {
    return undefined;
  }
}

export function listExpertRosterCandidates(
  db: Database.Database,
  owner: string | null,
): ExpertRosterCandidate[] {
  const rows = db.prepare(`SELECT s.id,s.title,s.updated_at,s.working_directory,s.project_id,
    s.status,s.origin,
    p.name,p.space_promoted_at,p.status='archived' archived,
    json_type(s.metadata,'$.${SESSION_PROJECT_PINNED_METADATA_KEY}')='true' pinned,
    CASE WHEN s.metadata IS NOT NULL AND json_valid(s.metadata) THEN json_extract(s.metadata,'$.expertThread.roleId') END role,
    CASE WHEN s.metadata IS NOT NULL AND json_valid(s.metadata) THEN json_extract(s.metadata,'$.expertSide.homeId') END side_home_id,
    CASE WHEN s.metadata IS NOT NULL AND json_valid(s.metadata) THEN json_extract(s.metadata,'$.expertSide.roleId') END side_role,
    CASE WHEN s.origin IS NOT NULL AND json_valid(s.origin) THEN json_extract(s.origin,'$.metadata.roleId') END wake_role
    FROM sessions s LEFT JOIN projects p ON p.id=s.project_id
    WHERE s.user_id IS ? AND s.is_deleted=0 AND s.status!='archived'
      AND (
        (s.metadata IS NOT NULL AND json_valid(s.metadata)
          AND json_type(s.metadata,'$.expertThread.roleId')='text'
          AND length(json_extract(s.metadata,'$.expertThread.roleId'))>0)
        OR (s.metadata IS NOT NULL AND json_valid(s.metadata)
          AND json_type(s.metadata,'$.expertSide.homeId')='text'
          AND length(json_extract(s.metadata,'$.expertSide.homeId'))>0
          AND json_type(s.metadata,'$.expertSide.roleId')='text'
          AND length(json_extract(s.metadata,'$.expertSide.roleId'))>0)
        OR (s.origin IS NOT NULL AND json_valid(s.origin)
          AND json_type(s.origin,'$.metadata.roleId')='text'
          AND length(json_extract(s.origin,'$.metadata.roleId'))>0)
      )
    ORDER BY s.updated_at DESC,s.id`).all(owner) as RosterCandidateRow[];

  const workspaces = rows.map((row) => workspace(db, row));
  const liveThreadById = new Map<string, { roleId: string; workspaceKey: string }>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (typeof row.role === 'string' && row.role.length > 0) {
      liveThreadById.set(row.id, { roleId: row.role, workspaceKey: workspaces[i].key });
    }
  }

  // Consult live bindings in expert_homes in one read-only query (never mutating expert_homes).
  const bindingRows = db.prepare(`SELECT workspace_key, role_id, session_id FROM expert_homes
    WHERE owner_key = ? AND session_id IS NOT NULL`).all(JSON.stringify(owner)) as Array<{
    workspace_key: string;
    role_id: string;
    session_id: string;
  }>;
  const liveBindings = new Map<string, string>();
  for (const binding of bindingRows) {
    const liveRow = liveThreadById.get(binding.session_id);
    if (liveRow?.roleId === binding.role_id && liveRow.workspaceKey === binding.workspace_key) {
      liveBindings.set(`${binding.role_id}\0${binding.workspace_key}`, binding.session_id);
    }
  }

  const result: ExpertRosterCandidate[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const ws = workspaces[i];
    let kind: ExpertRosterCandidate['kind'];
    let roleId: string;
    let bound: boolean | undefined;
    let workspaceKey: string | undefined;
    if (typeof row.role === 'string' && row.role.length > 0) {
      roleId = row.role;
      workspaceKey = ws.key;
      const boundSessionId = liveBindings.get(`${row.role}\0${ws.key}`);
      if (boundSessionId === row.id) {
        kind = 'home';
        bound = true;
      } else if (boundSessionId === undefined) {
        kind = 'home';
      } else {
        // Workspace already has a live binding to another main chat; keep only while active.
        kind = 'other';
      }
    } else if (typeof row.side_home_id === 'string' && row.side_home_id.length > 0
      && typeof row.side_role === 'string' && row.side_role.length > 0) {
      kind = 'side';
      roleId = row.side_role;
    } else if (typeof row.wake_role === 'string' && row.wake_role.length > 0) {
      kind = 'wake';
      roleId = row.wake_role;
    } else {
      continue;
    }
    result.push({
      sessionId: row.id,
      title: row.title,
      updatedAt: row.updated_at,
      workspace: ws.name,
      ...(workspaceKey !== undefined ? { workspaceKey } : {}),
      ...(bound ? { bound: true } : {}),
      roleId,
      kind,
      status: row.status,
      origin: parseOrigin(row.origin),
    });
  }
  return result;
}
