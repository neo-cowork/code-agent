import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { repeatedTargets } from '../checkpoint/repeatedWriteTargets';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import type Database from 'better-sqlite3';
import type { ItemDecision, ItemReceipt, ItemVersion, ItemWait, SessionItem } from '../../../shared/contract/sessionItem';
import { getAuthService } from '../auth/authService';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';
import { getEventBus } from '../eventing/bus';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';
import { getProjectService } from '../project/projectService';
import { resolveSessionWorkspaceScope } from '../sessionFork/workspace/resolveSessionWorkspaceScope';
import { captureFiles, currentArtifact, itemRoot, noteUnavailable, pageAssetPaths } from './itemCopies';
import type { NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { resolveWrittenFileArtifactRole } from '../../../shared/contract/artifactRoleRegistry';
import type { SessionCommandTask } from './sessionCommandCenter';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import { formatMatchesFileExtension, isKnownContractFormat } from '../../agent/runtime/requestedOutputs';

const processId = randomUUID();
const logger = createLogger('SessionItems');
type Scope = { db: Database.Database; sessionId: string; workspace: string; userId: string | null };
type DeliveredFile = Pick<NormalizedToolArtifactMeta, 'path' | 'role'>;
type Row = Omit<SessionItem, 'versions' | 'wait' | 'expected'> & { wait: string | null; expected: string };
type Link = { run_id: string; item_id: string; title: string; terminal: number; status: string; started_at: number };
type Run = Pick<SessionCommandTask, 'id' | 'sessionId' | 'createdAt' | 'updatedAt' | 'title' | 'status'> &
  Partial<Omit<SessionCommandTask, 'options' | 'deliverableArtifacts'>> &
  { interrupted?: boolean; options?: { requestedOutputs?: RequestedOutputs }; deliverableArtifacts?: DeliveredFile[] };
type Pending = (id: string) => boolean;

function scope(sessionId: string): Scope | undefined {
  const database = getDatabase();
  const db = database.getDb();
  if (!db) return;
  const userId = getAuthService().getCurrentUser()?.id ?? null;
  const session = database.getOwnedSessionRow(sessionId, userId);
  if (!session?.workingDirectory || session.isDeleted || session.userId !== userId) return;
  return { db, sessionId, userId, workspace: canonicalizeWorkspacePath(session.workingDirectory) };
}

// Desktop turns and reconciled receipts arrive without the run's frozen scope. Resolve the
// session's scope as the run did, so a file in an additional Project Source is not reported missing.
function sessionAuthority(s: Scope): Run['workspaceScope'] {
  try {
    const database = getDatabase();
    const session = database.getSession(s.sessionId, { userId: s.userId });
    const authority = resolveSessionWorkspaceScope(session, s.userId, database, getProjectService());
    return authority?.primaryRoot === s.workspace ? authority : undefined;
  } catch (error) {
    // An unverifiable source grants nothing. The primary folder alone still applies.
    logger.warn('Item workspace scope unavailable', { sessionId: s.sessionId, error });
    return undefined;
  }
}

function rows(s: Scope, filter = '1', ...params: string[]) {
  return s.db.prepare(`SELECT id, session_id AS sessionId, title, source_id AS sourceId, source_text AS sourceText,
    expected,status,reason,missing,wait,version FROM session_items
    WHERE session_id=? AND user_id IS ? AND workspace=? AND ${filter} ORDER BY updated_at DESC`)
    .all(s.sessionId, s.userId, s.workspace, ...params) as Row[];
}

function links(s: Scope, id: string) {
  return s.db.prepare('SELECT * FROM item_runs WHERE item_id=? ORDER BY started_at DESC,rowid DESC').all(id) as Link[];
}

function history(s: Scope, id: string): ItemVersion[] {
  const versions = s.db.prepare(`SELECT v.id,v.started_at AS startedAt,v.source,v.files,v.text FROM item_versions v
    LEFT JOIN item_runs r ON r.run_id=v.origin WHERE v.item_id=?
    ORDER BY v.started_at DESC, r.rowid DESC, v.rowid DESC`).all(id) as (Omit<ItemVersion,'files'> & {files:string})[];
  return versions.map(v => ({ ...v, files: JSON.parse(v.files) as ItemVersion['files'] }));
}

// A terminal projection can miss the login window or fail to save a copy.
// Reconcile only links belonging to the current owner before declaring a crash.
function recoverLinks(s: Scope, at = Date.now()) {
  const open = s.db.prepare(`SELECT r.* FROM item_runs r JOIN session_items i ON i.id=r.item_id
    WHERE i.session_id=? AND i.workspace=? AND i.user_id IS ? AND i.status <> 'done'
      AND r.terminal=0 ORDER BY r.started_at,r.rowid`).all(s.sessionId, s.workspace, s.userId) as (Link & { process_id: string })[];
  for (const run of open) {
    const task = getBackgroundTaskLedger().getTask(run.run_id);
    const base = { id: run.run_id, sessionId: s.sessionId, title: run.title, createdAt: run.started_at };
    let receipt: Run;
    if (task?.sessionId === s.sessionId && task.kind === 'session_command_task'
      && (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled')) {
      const outcome = task.metadata?.itemOutcome;
      receipt = { ...base, updatedAt: task.updatedAt, status: task.status, summary: task.summary,
        options: { requestedOutputs: task.metadata?.requestedOutputs as RequestedOutputs | undefined },
        deliverableArtifacts: task.metadata?.itemFiles as DeliveredFile[] | undefined,
        interrupted: task.failure?.reason === 'session_command_task_interrupted_by_restart',
        outcome: outcome === 'partial' || outcome === 'failed' ? { status: outcome } : task.failure?.outcome };
    } else if (run.process_id !== processId) {
      receipt = { ...base, updatedAt: at, interrupted: true, status: 'failed' };
    } else continue;
    const apply = s.db.transaction((event: Run) => intake(s, event, true));
    try {
      apply.immediate(receipt.status === 'failed' ? receipt : { ...receipt, workspaceScope: sessionAuthority(s) });
    } catch (error) {
      logger.warn('Item recovery could not retain delivery', { taskId: run.run_id, error });
      apply.immediate({ ...base, updatedAt: at, status: 'failed' });
    }
  }
}

function listSessionItems(sessionId: string, pending: Pending): SessionItem[] {
  const s = scope(sessionId);
  if (!s) return [];
  recoverLinks(s);
  return rows(s).map(row => {
    const item: SessionItem = { ...row, expected: JSON.parse(row.expected) as string[], wait: row.wait ? JSON.parse(row.wait) as ItemWait : undefined,
      versions: history(s, row.id) };
    if (item.status !== 'done' && links(s, row.id).some(run => pending(run.run_id))) {
      item.status = 'needsYou';
      item.reason = 'approval';
    }
    return item;
  });
}

// Check exact membership as well as ownership. A path prefix alone never authorizes a read.
export function checkItemPreview(file: string, write = false): void {
  const canonical = (name: string) => {
    try { return realpathSync(name); } catch (error) {
      noteUnavailable('preview', error);
      return path.resolve(name);
    }
  };
  const root = canonical(itemRoot());
  const resolved = canonical(file);
  if (!resolved.startsWith(root + path.sep) && !path.resolve(file).startsWith(itemRoot() + path.sep)) return;
  const [id] = path.relative(root, resolved).split(path.sep);
  const row = getDatabase().getDb()?.prepare('SELECT session_id FROM session_items WHERE id=?').get(id) as {session_id:string} | undefined;
  const s = row && scope(row.session_id);
  if (write || !s || !rows(s, 'id=?', id).length || !history(s, id).some(v => v.files.some(f =>
    [f, ...f.assets ?? []].some(saved => saved.copy === file) && path.relative(root, resolved) === path.relative(itemRoot(), file)))) throw new Error('not_found');
}

function save(s: Scope, row: Row, kind: string, actor: 'user' | 'host', origin: string | null, at = Date.now()) {
  const result = s.db.prepare(`UPDATE session_items SET status=?,reason=?,missing=?,wait=?,expected=?,version=version+1,updated_at=?
    WHERE id=? AND session_id=? AND user_id IS ? AND workspace=? AND version=? AND status <> 'done'`)
    .run(row.status, row.reason ?? null, row.missing ?? null, row.wait, row.expected, at, row.id, s.sessionId, s.userId, s.workspace, row.version);
  if (!result.changes) throw new Error('item_changed');
  s.db.prepare('INSERT INTO item_events(item_id,version,actor,kind,origin,created_at) VALUES(?,?,?,?,?,?)')
    .run(row.id, row.version + 1, actor, kind, origin, at);
}

function notify(sessionId: string, id: string) {
  getEventBus().publish('agent', 'background_task_ledger_changed', { taskId: id, sessionId }, { sessionId });
}

function deliver(s: Scope, row: Row, origin: string, startedAt: number, files: string[], source: ItemVersion['source'], text?: string, previous?: ItemVersion, authority?: Run['workspaceScope']) {
  const result = captureFiles(s.workspace, row.id, files, previous, authority);
  if (!result) return false;
  if (!result.files) {
    row.status = 'needsYou';
    row.reason = 'missing';
    row.missing = result.missing;
    return true;
  }
  s.db.prepare('INSERT INTO item_versions(id,item_id,origin,source,started_at,files,text) VALUES(?,?,?,?,?,?,?)')
    .run(result.id, row.id, origin, source, startedAt, JSON.stringify(result.files), files.length ? null : text ?? '');
  row.status = 'delivered';
  return true;
}

type OutputSlot = RequestedOutputs['outputs'][number];

function resolveNamedSlot(workspace: string, file: string, candidates: readonly string[]): string | undefined {
  if (path.basename(file) !== file) {
    const target = path.resolve(workspace, file);
    return candidates.find(name => path.resolve(workspace, name) === target);
  }
  const target = file.normalize('NFC');
  return candidates.find(name => path.basename(name).normalize('NFC') === target);
}

function reserveNamedSlots(workspace: string, outputs: readonly OutputSlot[], candidates: readonly string[]): Set<string> {
  const claimed = new Set<string>();
  for (const slot of outputs) {
    if (!slot.file) continue;
    const matched = resolveNamedSlot(workspace, slot.file, candidates);
    if (matched) claimed.add(path.resolve(workspace, matched));
  }
  return claimed;
}

function orderUnnamedSlots(outputs: readonly OutputSlot[]): OutputSlot[] {
  const known: OutputSlot[] = [];
  const unknown: OutputSlot[] = [];
  for (const slot of outputs) {
    if (slot.file) continue;
    if (isKnownContractFormat(slot.format)) known.push(slot);
    else unknown.push(slot);
  }
  return [...known, ...unknown];
}

function claimUnnamedSlot(
  workspace: string,
  slot: OutputSlot,
  candidates: readonly string[],
  claimed: Set<string>,
  working: readonly string[] = [],
): string | undefined {
  const free = (name: string) => !claimed.has(path.resolve(workspace, name));
  const hit = [...candidates, ...working].find(name => free(name) && formatMatchesFileExtension(slot.format, name))
    ?? (isKnownContractFormat(slot.format) ? undefined : candidates.find(free));
  if (hit) claimed.add(path.resolve(workspace, hit));
  return hit;
}

function intake(s: Scope, task: Run, terminal: boolean) {
  const { db, sessionId, workspace, userId } = s;
  if (task.workspaceScope && path.resolve(task.workspaceScope.primaryRoot) !== workspace) return;
  const link = db.prepare('SELECT * FROM item_runs WHERE run_id=?').get(task.id) as Link | undefined;
  if (link?.terminal || link?.status === task.status || (!link && !task.laneKey)) return;
  if (link && (task.status === 'queued' || (link.status === 'cancelling' && !terminal))) return;
  // Cancelled while still queued: this run never touched the item.
  const neverStarted = terminal && task.status === 'cancelled' && link?.status === 'queued';
  let row = link ? rows(s, 'id=?', link.item_id)[0] : rows(s, "lane=? AND status <> 'done'", task.laneKey ?? '')[0];
  if (link && (!row || row.status === 'done')) return;
  const outputs = task.options?.requestedOutputs?.outputs ?? [];
  const onDisk = (accept: (role: DeliveredFile['role'], file: string) => boolean) => task.deliverableArtifacts?.flatMap(a =>
    a.path && accept(a.role, a.path) ? currentArtifact(workspace, a.path, task.workspaceScope) ?? [] : []) ?? [];
  const actual = terminal ? onDisk(role => role === 'deliverable') : [];
  // A revision may mention just the file being edited. Keep the other required
  // outputs on the item even across partial results, retries and text turns.
  const existing = row ? JSON.parse(row.expected) as string[] : [];
  // A first run that failed after writing a document still opens the item on that document. Nothing
  // passed the final check, so its receipts arrive as plain writes and no version is kept.
  const opening = terminal && task.status === 'failed'
    && (!row || (outputs.some(slot => !slot.file) && !history(s, row.id).length));
  const produced = opening
    ? onDisk((role, file) => role === 'deliverable' || resolveWrittenFileArtifactRole(file) === 'deliverable') : [];
  // Data and script files count as working files. A slot that declares such a format asks for one all the same.
  const working = opening || task.status === 'completed'
    ? onDisk((_role, file) => resolveWrittenFileArtifactRole(file) === 'material') : [];
  const declarations = new Set(existing);
  // With nothing declared, the documents the first run wrote are the job.
  if (!outputs.length) for (const name of produced) declarations.add(name);
  // A queued revision has not touched the item yet. Its files join when it starts, so the run before
  // it settles on what that run alone declared.
  for (const slot of outputs) {
    if (slot.file && !(row && (task.status === 'queued' || neverStarted))) declarations.add(slot.file);
  }
  const expected = [...declarations].map(name => {
    if (path.basename(name) !== name) return name;
    const matches = (file: string) => path.basename(file).normalize('NFC') === name.normalize('NFC');
    // A repeated bare slot still denotes its previously resolved subdirectory path.
    const prior = existing.filter(file => path.isAbsolute(file) && matches(file));
    return prior.length === 1 ? prior[0] : actual.find(matches) ?? name;
  });
  // An unnamed slot is filled by the first matching document written, and keeps that file from then on.
  if (!(row && (task.status === 'queued' || neverStarted))) {
    const claimed = reserveNamedSlots(workspace, outputs, expected);
    for (const slot of orderUnnamedSlots(outputs)) {
      const matched = claimUnnamedSlot(workspace, slot, [...expected, ...produced, ...actual], claimed, working);
      if (matched && !expected.includes(matched)) expected.push(matched);
    }
  }
  const submission = task.submissionKey || task.id;
  if (!link) {
    const last = db.prepare(`SELECT r.* FROM item_runs r JOIN session_items i ON i.id=r.item_id
      WHERE i.session_id=? AND i.user_id IS ? AND i.workspace=? AND r.submission=?
      ORDER BY r.rowid DESC LIMIT 1`).get(sessionId, userId, workspace, submission) as Link | undefined;
    // The slot ledger reuses a submission for an admitted retry, never a terminal replay.
    if (last && (terminal || !['failed', 'cancelled'].includes(last.status)
      || (task.retryOf && task.retryOf.taskId !== last.run_id))) return;
  }
  if (!row) {
    if (!outputs.length && !actual.length && !produced.length) return;
    const source = db.prepare(`SELECT id,content FROM messages WHERE session_id=? AND role='user' AND is_meta=0
      AND (id=? OR timestamp<=?) ORDER BY (id=?) DESC,timestamp DESC,rowid DESC LIMIT 1`)
      .get(sessionId, task.approvalQuoteMessageId ?? '', task.createdAt, task.approvalQuoteMessageId ?? '') as {id:string;content:string} | undefined;
    const id = randomUUID();
    db.prepare(`INSERT INTO session_items(id,session_id,user_id,workspace,lane,title,source_id,source_text,expected,status,version,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'planned',0,?)`)
      .run(id, sessionId, userId, workspace, task.laneKey, task.title, source?.id ?? task.approvalQuoteMessageId ?? '',
        source?.content ?? '', JSON.stringify(expected), task.updatedAt);
    row = rows(s, 'id=?', id)[0];
  }
  const start = link?.status === 'queued' && task.status === 'running' ? task.updatedAt : link?.started_at ?? task.createdAt;
  db.prepare(`INSERT INTO item_runs(run_id,item_id,submission,title,started_at,status,terminal,process_id) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id) DO UPDATE SET status=excluded.status,terminal=excluded.terminal,started_at=excluded.started_at`)
    .run(task.id, row.id, submission, task.title, neverStarted ? 0 : start, task.status, Number(terminal), processId);
  // Work that never started does not count as the newest run of the item.
  const latest = neverStarted || (links(s, row.id)[0].run_id === task.id && (history(s, row.id)[0]?.startedAt ?? 0) <= start);
  const next = { ...row, reason: undefined, missing: undefined, wait: null } as Row;
  next.expected = JSON.stringify([...new Set(expected)]);
  if (!terminal) next.status = task.status === 'queued' ? 'planned' : 'working';
  else if (task.status === 'cancelled') {
    const versions = history(s, row.id);
    const retained = versions.find(version => version.files.length);
    // Work cancelled before it started hands the item to the runs around it.
    const around = neverStarted ? links(s, row.id).filter(run => run.run_id !== task.id) : [];
    next.status = around.some(run => !run.terminal && run.status !== 'queued') ? 'working'
      : versions.length ? 'delivered' : around.some(run => !run.terminal) ? 'planned' : 'cancelled';
    const missing = expected.find(name => !retained?.files.some(file => file.path === path.resolve(workspace, name))
      || !currentArtifact(workspace, name, task.workspaceScope));
    if (next.status === 'delivered' && missing) {
      next.status = 'needsYou';
      next.reason = 'missing';
      next.missing = path.basename(missing);
    }
  } else if (task.status !== 'completed' || task.browserTakeoverWaiting || (task.outcome && task.outcome.status !== 'done')) {
    // A run parked at a browser sign-in has delivered nothing new; the user finishes it in the browser.
    next.status = 'needsYou';
    next.reason = task.interrupted ? 'interrupted' : task.browserTakeoverWaiting || task.outcome?.status === 'partial' ? 'partial' : 'failed';
  } else {
    const required = expected.map(name => path.resolve(workspace, name));
    const prior = history(s, row.id).find(version => version.files.length);
    // Rewriting only what a delivered page loads still gives a new result. The run's own receipts
    // decide that, because another turn can write the same script while this run is open.
    const current = (name: string) => currentArtifact(workspace, name, task.workspaceScope);
    const available = required.filter(name => Boolean(current(name)));
    const used = reserveNamedSlots(workspace, outputs, available);
    // A run that answers in text alone or misses an unnamed slot has not delivered what the slot asks for.
    const unmet = orderUnnamedSlots(outputs).find(slot => !claimUnnamedSlot(workspace, slot, available, used));
    if (unmet) {
      next.status = 'needsYou';
      next.reason = 'missing';
      next.missing = `*.${unmet.format.replace(/^\./, '')}`;
    } else {
      const written = new Set(task.deliverableArtifacts?.flatMap(a => a.path ? current(a.path) ?? [] : []));
      const pages = !written.size ? [] : prior?.files.map(file => file.path).filter(page =>
        pageAssetPaths(workspace, [page], task.workspaceScope).some(name => written.has(current(name) ?? ''))) ?? [];
      const textOnly = !outputs.length && !actual.length && !pages.length && required.every(name =>
        prior?.files.some(file => file.path === name) && current(name));
      const files = textOnly ? [] : [...new Set([...required, ...pages, ...actual])];
      deliver(s, next, task.id, start, files, 'run', task.resultDisplayText ?? task.detail ?? task.summary ?? task.resultText,
        undefined, task.workspaceScope);
    }
  }
  // The newest run owns the status. Where an earlier run put the files still counts.
  save(s, latest ? next : { ...row, expected: next.expected }, task.interrupted ? 'interrupted' : task.status, 'host', task.id, task.updatedAt);
}

export function projectItemRun(task: Run, terminal: boolean) {
  try {
    const s = scope(task.sessionId);
    if (!s) return;
    if (!task.interrupted && !terminal) recoverLinks(s, task.updatedAt);
    s.db.transaction(() => intake(s, task, terminal)).immediate();
  } catch (error) {
    logger.warn('Item run projection failed', { taskId: task.id, error });
  }
}

export function recordChatRevision(sessionId: string, runId: string, startedAt: number, at = Date.now(), callIds?: string[], authority?: Run['workspaceScope']) {
  try {
    const s = scope(sessionId);
    if (!s) return;
    if (authority && authority.primaryRoot !== s.workspace) return;
    const written = new Set(s.db.prepare(`SELECT file_path FROM file_checkpoints
      WHERE session_id=? AND created_at BETWEEN ? AND ?
      AND (? IS NULL OR message_id IN (SELECT value FROM json_each(?)))`)
      .pluck().all(sessionId, startedAt, at, callIds ? 1 : null, JSON.stringify(callIds ?? [])));
    for (const name of repeatedTargets(s.db, sessionId, startedAt, at, callIds)) written.add(name);
    if (!written.size) return;
    const reach = authority ?? sessionAuthority(s);
    recoverLinks(s, at);
    for (const row of rows(s, "status NOT IN ('done','cancelled','planned','working')")) {
      const versions = history(s, row.id);
      const previous = versions.find(version => version.files.length);
      if (versions[0]?.startedAt >= startedAt || (!previous && row.reason !== 'missing')) continue;
      // A slot still waiting for a document in its own format is not filled by editing another file.
      if (row.missing?.startsWith('*.')) continue;
      const files = new Set(previous?.files.map(f => f.path));
      for (const required of JSON.parse(row.expected) as string[]) files.add(path.resolve(s.workspace, required));
      if (![...files, ...pageAssetPaths(s.workspace, [...files], reach)].some(name => written.has(name))) continue;
      if (links(s, row.id).some(run => run.started_at >= startedAt || !run.terminal)) continue;
      if (s.db.prepare('SELECT 1 FROM item_events WHERE item_id=? AND origin=?').get(row.id, runId)) continue;
      const next: Row = { ...row, reason: undefined, missing: undefined, wait: null };
      s.db.transaction(() => {
        if (!deliver(s, next, runId, startedAt, [...files], 'chat', undefined, previous, reach)) {
          // Same content needs no new version. It only settles the item when a missing file is back.
          if (row.reason !== 'missing') return;
          next.status = 'delivered';
        }
        save(s, next, 'chat', 'host', runId, at);
      }).immediate();
      notify(sessionId, row.id);
    }
  } catch (error) {
    logger.warn('Item chat projection failed', { sessionId, error });
  }
}

export class SessionItemService {
  constructor(private pending: Pending, private stop: (sessionId: string, runId: string) => Promise<boolean>) {}

  list(sessionId: string) {
    return listSessionItems(sessionId, this.pending);
  }

  recordWait(input: ItemDecision, wait: ItemWait, at = Date.now()): ItemReceipt {
    if (!wait.reason.trim() || !(wait.wake?.trim() || (wait.nextCheck && Number.isFinite(wait.nextCheck)))) {
      throw new Error('invalid_wait');
    }
    const s = scope(input.sessionId);
    const row = s && rows(s, 'id=?', input.itemId)[0];
    if (!s || !row || row.status === 'done') return { code: 'not_found' };
    if (row.version !== input.expectedVersion) return { code: 'item_changed' };
    row.wait = JSON.stringify(wait);
    row.status = 'waiting';
    row.reason = undefined;
    row.missing = undefined;
    s.db.transaction(() => save(s, row, 'waiting', 'host', null, at)).immediate();
    notify(s.sessionId, row.id);
    return { code: 'ok' };
  }

  async decide(input: ItemDecision, decision: 'done' | 'cancelled', at = Date.now()): Promise<ItemReceipt> {
    const { sessionId, itemId, expectedVersion } = input;
    const s = scope(sessionId);
    const initial = s && rows(s, 'id=?', itemId)[0];
    if (!s || !initial) return { code: 'not_found' };
    if (initial.version !== expectedVersion || initial.status === 'done') return { code: 'item_changed' };
    const open = links(s, itemId).filter(run => !run.terminal || this.pending(run.run_id));
    const work = open.map(run => run.title);
    if (initial.wait) work.push((JSON.parse(initial.wait) as ItemWait).reason);
    if (work.length && !input.confirm) return { code: 'item_has_open_work', work };
    for (const run of open) {
      if (!await this.stop(sessionId, run.run_id)) return { code: 'item_changed' };
    }
    // Cancellation may have synchronously projected its own terminal events.
    // Do not confirm a new revision or a wait that wasn't shown to the user.
    const current = scope(sessionId);
    if (current?.workspace !== s.workspace || current.userId !== s.userId) return { code: 'not_found' };
    return s.db.transaction((): ItemReceipt => {
      const row = rows(s, 'id=?', itemId)[0];
      if (!row) return { code: 'not_found' };
      const events = s.db.prepare('SELECT kind,origin FROM item_events WHERE item_id=? AND version>?')
        .all(itemId, expectedVersion) as { kind:string; origin:string }[];
      if (events.some(e => e.kind !== 'cancelled' || !open.some(r => r.run_id === e.origin))
        || links(s, itemId).some(r => this.pending(r.run_id))) return { code: 'item_changed' };
      for (const run of open) {
        s.db.prepare("UPDATE item_runs SET terminal=1,status='cancelled' WHERE run_id=? AND item_id=? AND terminal=0")
          .run(run.run_id, itemId);
      }
      save(s, { ...row, status: decision, reason: undefined, missing: undefined, wait: null }, decision, 'user', null, at);
      notify(sessionId, itemId);
      return { code: 'ok' };
    }).immediate();
  }
}
