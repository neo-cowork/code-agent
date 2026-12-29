import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { madeBy, recordedWrites } from '../checkpoint/writeRecords';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ItemDecision, ItemReceipt, ItemVersion, ItemWait, SessionItem } from '../../../shared/contract/sessionItem';
import { getAuthService } from '../auth/authService';
import { getDatabase } from '../core/databaseService';
import { createLogger } from '../infra/logger';
import { getEventBus } from '../eventing/bus';
import { canonicalizeWorkspacePath, isPathWithinRoot } from '../../runtime/workspaceScope';
import { getProjectService } from '../project/projectService';
import { resolveSessionWorkspaceScope } from '../sessionFork/workspace/resolveSessionWorkspaceScope';
import { captureFiles, changedSince, currentArtifact, itemRoot, noteUnavailable, pageAssetPaths } from './itemCopies';
import { fileOrigins, type FileOrigin, type OwnWrites } from './fileOrigins';
import { joinExpected, openFormat, settleSlots, splitExpected } from './itemOutputSlots';
import type { NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { resolveWrittenFileArtifactRole } from '../../../shared/contract/artifactRoleRegistry';
import type { SessionCommandTask } from './sessionCommandCenter';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import { formatMatchesFileExtension } from '../../agent/runtime/requestedOutputs';

const processId = randomUUID();
const logger = createLogger('SessionItems');
type Scope = { db: Database.Database; sessionId: string; workspace: string; userId: string | null };
type DeliveredFile = Pick<NormalizedToolArtifactMeta, 'path' | 'role'>;
type Row = Omit<SessionItem, 'versions' | 'wait' | 'expected'> & { wait: string | null; expected: string };
type Link = { run_id: string; item_id: string; title: string; terminal: number; status: string; started_at: number };
type Run = Pick<SessionCommandTask, 'id' | 'sessionId' | 'createdAt' | 'updatedAt' | 'title' | 'status'> &
  Partial<Omit<SessionCommandTask, 'options' | 'deliverableArtifacts'>> &
  { interrupted?: boolean; own?: OwnWrites; options?: { requestedOutputs?: RequestedOutputs }; deliverableArtifacts?: DeliveredFile[] };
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

function lastEvent(s: Scope, row: Row) {
  return s.db.prepare('SELECT kind FROM item_events WHERE item_id=? AND version=?').pluck().get(row.id, row.version) as string | undefined;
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
        own: task.metadata?.itemWrites as OwnWrites | undefined,
        interrupted: task.failure?.reason === 'session_command_task_interrupted_by_restart',
        outcome: outcome === 'partial' || outcome === 'failed' ? { status: outcome } : task.failure?.outcome };
    } else if (run.process_id !== processId) {
      receipt = { ...base, updatedAt: at, interrupted: true, status: 'failed' };
    } else continue;
    const apply = s.db.transaction((event: Run) => intake(s, event, true));
    try {
      apply.immediate({ ...receipt, workspaceScope: sessionAuthority(s) });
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
    const runs = links(s, row.id);
    const item: SessionItem = { ...row, expected: splitExpected(row.expected).names, wait: row.wait ? JSON.parse(row.wait) as ItemWait : undefined,
      versions: history(s, row.id) };
    // A queued revision only covers the state it waits behind. Cancelling it shows that state again.
    if (item.status !== 'done' && runs[0]?.status === 'queued' && !runs[0].terminal && lastEvent(s, row) !== 'waiting') {
      Object.assign(item, { status: 'planned', reason: undefined, missing: undefined, wait: undefined });
    }
    if (item.status !== 'done' && runs.some(run => pending(run.run_id))) {
      item.status = 'needsYou';
      item.reason = 'approval';
    }
    return item;
  });
}

// Check exact membership as well as ownership. A path prefix alone never authorizes a read.
export function checkItemPreview(file: string, write = false): void {
  // Follow links and take the letter case from the disk, also above a file that does not exist yet.
  const canonical = (name: string) => {
    try { return canonicalizeWorkspacePath(name); } catch (error) {
      noteUnavailable('preview', error);
      return path.resolve(name);
    }
  };
  const root = canonical(itemRoot());
  const resolved = canonical(file);
  const inside = (name: string, folder: string) => name === folder || name.startsWith(folder + path.sep);
  if (!inside(resolved, root) && !inside(path.resolve(file), itemRoot())) return;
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

interface Delivery {
  origin: string;
  startedAt: number;
  source: ItemVersion['source'];
  files: string[];
  text?: string;
  /** Whose content each file holds, and the versions to fall back on, nearest first. */
  from: FileOrigin;
  delivered: readonly ItemVersion[];
  /** Only a chat turn has to differ from the version before it. */
  previous?: ItemVersion;
  authority?: Run['workspaceScope'];
}

/** `foreign`: a file never delivered so far was written by somebody else. `same`: the writer changed nothing. */
function deliver(s: Scope, row: Row, d: Delivery): 'saved' | 'missing' | 'foreign' | 'same' {
  const result = captureFiles(s.workspace, row.id, d.files, { origin: d.from, delivered: d.delivered }, d.previous, d.authority);
  if (!result) return 'same';
  if (!result.files) {
    row.status = 'needsYou';
    row.reason = 'missing';
    row.missing = result.missing;
    return result.foreign ? 'foreign' : 'missing';
  }
  s.db.prepare('INSERT INTO item_versions(id,item_id,origin,source,started_at,files,text) VALUES(?,?,?,?,?,?,?)')
    .run(result.id, row.id, d.origin, d.source, d.startedAt, JSON.stringify(result.files), d.files.length ? null : d.text ?? '');
  row.status = 'delivered';
  return 'saved';
}

/** The role a file name alone gives, judged inside the workspace: a folder above it says nothing about the file. */
function nameRole(workspace: string, file: string) {
  return resolveWrittenFileArtifactRole(isPathWithinRoot(file, workspace) ? path.relative(workspace, file) : file);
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
  const finished = terminal && task.status === 'completed' && !task.browserTakeoverWaiting && (!task.outcome || task.outcome.status === 'done');
  const start = link?.status === 'queued' && task.status === 'running' ? task.updatedAt : link?.started_at ?? task.createdAt;
  const current = (name: string) => currentArtifact(workspace, name, task.workspaceScope);
  const receipts = terminal ? task.deliverableArtifacts?.flatMap(a => {
    const file = a.path && current(a.path);
    return file ? [{ file, role: a.role, named: nameRole(workspace, file) }] : [];
  }) ?? [] : [];
  const actual = receipts.filter(a => a.role === 'deliverable').map(a => a.file);
  // A failed run passed no final check, so its receipts arrive as plain writes. The documents among them
  // still open a new item or answer a format, and no version is kept.
  const produced = task.status === 'failed' ? receipts.filter(a => a.role === 'deliverable' || a.named === 'deliverable').map(a => a.file) : actual;
  // Data and script files count as working files. A slot that declares such a format asks for one all the same.
  const working = task.status !== 'cancelled' ? receipts.filter(a => a.named === 'material').map(a => a.file) : [];
  // A revision may mention just the file being edited. Keep the other required
  // outputs on the item even across partial results, retries and text turns.
  const { names: existing, owed } = row ? splitExpected(row.expected) : { names: [], owed: [] };
  const declarations = new Set(existing);
  // With nothing declared, the documents a failed first run wrote are the job.
  if (!row && task.status === 'failed' && !outputs.length) for (const name of produced) declarations.add(name);
  // A queued revision has not touched the item yet. Its files join when it starts, so the run before
  // it settles on what that run alone declared.
  const joins = !(row && (task.status === 'queued' || neverStarted));
  if (joins) for (const slot of outputs) if (slot.file) declarations.add(slot.file);
  const expected = [...declarations].map(name => {
    if (path.basename(name) !== name) return name;
    const matches = (file: string) => path.basename(file).normalize('NFC') === name.normalize('NFC');
    // A repeated bare slot still denotes its previously resolved subdirectory path.
    const prior = existing.filter(file => path.isAbsolute(file) && matches(file));
    return prior.length === 1 ? prior[0] : actual.find(matches) ?? name;
  });
  const versions = row ? history(s, row.id) : [];
  const prior = versions.find(version => version.files.length);
  const wrote = new Set(receipts.map(a => a.file));
  // Chat turns and other runs share the folder. The write records say whose content a file holds.
  const from = fileOrigins(finished ? recordedWrites(db, sessionId) : [],
    { mine: madeBy(task.own?.calls ?? []), since: start, held: task.own?.files }, current);
  // The run's own receipts decide what it wrote. A shell command can rewrite a document without leaving one,
  // so a file of the item that changed while the run was open counts as well, unless somebody else wrote it.
  const rewritten = finished ? expected.filter(name => wrote.has(current(name) ?? '')
    || changedSince(workspace, name, start, prior?.files.find(file => file.path === path.resolve(workspace, name))?.digest, from, task.workspaceScope)) : [];
  // Rewriting only what a delivered page loads still gives a new result. Only receipts prove that,
  // because another turn can write the same script while this run is open.
  const pages = !finished || !wrote.size ? [] : prior?.files.map(file => file.path).filter(page =>
    pageAssetPaths(workspace, [page], task.workspaceScope).some(name => wrote.has(current(name) ?? ''))) ?? [];
  const asked = [...owed, ...outputs.filter(slot => !slot.file).map(slot => slot.format)];
  const touched = rewritten.length > 0 || actual.length > 0 || pages.length > 0
    || working.some(name => asked.some(format => formatMatchesFileExtension(format, name)));
  const located = (names: readonly string[]) => new Set(names.map(name => path.resolve(workspace, name))).size;
  // An unnamed slot keeps the document that answers it from then on. A run that finished without writing
  // anything has not answered one, whatever an earlier version left on disk.
  const slots = !joins ? { files: [], open: owed } : settleSlots({ workspace, outputs, owed,
    item: finished ? expected.filter(name => Boolean(current(name))) : expected,
    written: [...new Set([...rewritten, ...produced.map(file => expected.find(name => current(name) === file) ?? file)])], working,
    added: located(expected) - located(existing),
    phase: finished ? touched ? 'finished' : 'silent' : terminal && task.status !== 'cancelled' ? 'failed' : 'open' });
  for (const name of slots.files) if (!expected.includes(name)) expected.push(name);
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
        source?.content ?? '', joinExpected(expected, slots.open), task.updatedAt);
    row = rows(s, 'id=?', id)[0];
  }
  db.prepare(`INSERT INTO item_runs(run_id,item_id,submission,title,started_at,status,terminal,process_id) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id) DO UPDATE SET status=excluded.status,terminal=excluded.terminal,started_at=excluded.started_at`)
    .run(task.id, row.id, submission, task.title, neverStarted ? 0 : start, task.status, Number(terminal), processId);
  // Work still queued does not count as the newest run of the item, and neither does work that never started.
  const runs = links(s, row.id);
  const idle = task.status === 'queued' || neverStarted;
  const latest = idle || runs.find(run => run.run_id === task.id || run.terminal || run.status !== 'queued')?.run_id === task.id;
  const next = { ...row, reason: undefined, missing: undefined, wait: null } as Row;
  next.expected = joinExpected(expected, slots.open);
  if (idle) {
    // The item keeps the state of the runs before it. Without any, it waits for the next one or ends here.
    Object.assign(next, row);
    if (neverStarted && row.status === 'planned' && runs.every(run => run.terminal)) next.status = 'cancelled';
  } else if (!terminal) next.status = 'working';
  else if (task.status === 'cancelled') {
    const retained = versions.find(version => version.files.length);
    next.status = versions.length ? 'delivered' : 'cancelled';
    const missing = expected.find(name => !retained?.files.some(file => file.path === path.resolve(workspace, name)) || !current(name));
    if (next.status === 'delivered' && (missing || slots.open.length)) {
      next.status = 'needsYou';
      next.reason = 'missing';
      next.missing = missing ? path.basename(missing) : openFormat(slots.open[0]);
    }
  } else if (!finished) {
    // A run parked at a browser sign-in has delivered nothing new; the user finishes it in the browser.
    next.status = 'needsYou';
    next.reason = task.interrupted ? 'interrupted' : task.browserTakeoverWaiting || task.outcome?.status === 'partial' ? 'partial' : 'failed';
  } else if (slots.open.length) {
    next.status = 'needsYou';
    next.reason = 'missing';
    next.missing = openFormat(slots.open[0]);
  } else {
    const required = expected.map(name => path.resolve(workspace, name));
    const textOnly = !outputs.length && !touched && required.every(name => prior?.files.some(file => file.path === name) && current(name));
    const files = textOnly ? [] : [...new Set([...required, ...pages, ...actual])];
    const delivery: Delivery = { origin: task.id, startedAt: start, source: 'run', files, from,
      text: task.resultDisplayText ?? task.detail ?? task.summary ?? task.resultText,
      delivered: [...versions.filter(version => version.startedAt <= start), ...versions], authority: task.workspaceScope };
    // Everything in the folder that is new came from somebody else. The answer is all this run gave.
    if (deliver(s, next, delivery) === 'same') deliver(s, next, { ...delivery, files: [] });
  }
  // The newest run owns the status. Where an earlier run put the files still counts.
  save(s, latest ? next : { ...row, expected: next.expected }, task.interrupted ? 'interrupted' : task.status, 'host', task.id, task.updatedAt);
}

export function projectItemRun(event: Run, terminal: boolean) {
  try {
    // Quitting the app withdraws the work without anybody having dropped it.
    const task: Run = event.interrupted && event.status === 'cancelled' ? { ...event, status: 'failed' } : event;
    const s = scope(task.sessionId);
    if (!s) return;
    if (!task.interrupted && !terminal) recoverLinks(s, task.updatedAt);
    s.db.transaction(() => intake(s, task, terminal)).immediate();
  } catch (error) {
    logger.warn('Item run projection failed', { taskId: event.id, error });
  }
}

export function recordChatRevision(sessionId: string, runId: string, startedAt: number, at = Date.now(), callIds?: string[], authority?: Run['workspaceScope']) {
  try {
    const s = scope(sessionId);
    if (!s) return;
    if (authority && authority.primaryRoot !== s.workspace) return;
    const records = recordedWrites(s.db, sessionId).filter(record => record.at <= at);
    const made = callIds ? madeBy(callIds) : () => true;
    const mine = (record: typeof records[number]) => record.at >= startedAt && made(record);
    const changed = new Set(records.filter(mine).map(record => record.file));
    if (!changed.size) return;
    const reach = authority ?? sessionAuthority(s);
    const current = (name: string) => currentArtifact(s.workspace, name, reach);
    recoverLinks(s, at);
    const items = rows(s, "status NOT IN ('done','cancelled')").map(row => {
      const { names, owed } = splitExpected(row.expected);
      const versions = history(s, row.id);
      return { row, names, owed, versions, runs: links(s, row.id).filter(run => run.status !== 'queued'),
        files: new Set([...versions.find(version => version.files.length)?.files.map(f => f.path) ?? [],
          ...names.map(name => path.resolve(s.workspace, name))]) };
    });
    // A run that is still going has drafts in the folder. They are not this turn's to deliver.
    const open = items.flatMap(item => item.runs).filter(run => !run.terminal);
    const from = fileOrigins(records, { mine, since: Math.min(startedAt, ...open.map(run => run.started_at)), alone: !open.length }, current);
    const written = [...changed].flatMap(name => current(name) ?? []);
    for (const { row, names, owed, versions, files, runs } of items) {
      if (row.status === 'planned') continue;
      const previous = versions.find(version => version.files.length);
      const busy = runs.some(run => !run.terminal);
      // The newest run owns the status. A turn can bring what that run left missing, and nothing else.
      const settled = !busy && (row.reason === 'missing' || runs.every(run => run.started_at < startedAt));
      // A file that is part of another open item stays with that one.
      const own = !owed.length ? [] : written.filter(name => files.has(name) || !items.some(other => other.files.has(name)));
      const slots = settleSlots({ workspace: s.workspace, outputs: [], owed, item: [...files],
        written: own.filter(name => nameRole(s.workspace, name) === 'deliverable'),
        working: own.filter(name => nameRole(s.workspace, name) === 'material'), added: 0, phase: 'silent' });
      const settles = !slots.open.length && Boolean(previous || busy || row.reason === 'missing');
      // Editing another file does not bring the format the item still waits for.
      if (!settles && !slots.files.length) continue;
      const added = slots.files.filter(name => !files.has(name));
      for (const name of added) files.add(name);
      if (!slots.files.length && ![...files, ...pageAssetPaths(s.workspace, [...files], reach)].some(name => changed.has(name))) continue;
      if (s.db.prepare('SELECT 1 FROM item_events WHERE item_id=? AND origin=?').get(row.id, runId)) continue;
      const expected = joinExpected([...names, ...added], slots.open);
      const next: Row = { ...row, expected, reason: undefined, missing: undefined, wait: null };
      s.db.transaction(() => {
        const outcome = settles && deliver(s, next, { origin: runId, startedAt, source: 'chat', files: [...files], from,
          delivered: versions, previous, authority: reach });
        if (outcome === 'foreign') return;
        if (outcome === 'same') {
          // Same content needs no new version. It only settles the item when a missing file is back.
          if (row.reason !== 'missing' || busy) return;
          next.status = 'delivered';
        }
        if (!settles) Object.assign(next, row, { expected }, row.reason === 'missing' && { missing: openFormat(slots.open[0]) });
        else if (!settled) {
          if (outcome !== 'saved') return;
          Object.assign(next, row, { expected });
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
