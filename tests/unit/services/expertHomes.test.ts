import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { ConversationBranchRepository } from '../../../src/host/services/core/repositories/ConversationBranchRepository';
import { SessionForkRepository } from '../../../src/host/services/core/repositories/SessionForkRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { createCronAgentSession } from '../../../src/host/cron/cronAgentSession';
import { applySessionProjectOnCreate } from '../../../src/host/services/infra/explicitSessionProject';
import type { Session, CronJobDefinition } from '../../../src/shared/contract';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { getDefaultWorkDirectory } from '../../../src/host/config/configPaths';
import { expertHomeLinks, resolveExpertHome } from '../../../src/host/services/core/repositories/expertHomes';
import { readPersistedExpertIdentity, readPersistedExpertThread, type ExpertHomeRequest, type ExpertHomeResult } from '../../../src/shared/contract/expertThread';
import type { Message } from '../../../src/shared/contract';
import { appendCronAgentExpertThreadReceipt } from '../../../src/host/cron/cronAgentExpertThreadReceipt';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/auth/authService', () => ({ getAuthService: () => ({ getCurrentUser: () => null }) }));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => new SessionRepository(db) }));
vi.mock('../../../src/host/services/core/sessionDefaults', () => ({ resolveSessionDefaultModelConfig: () => ({provider:'openai',model:'fixture'}) }));
vi.mock('../../../src/host/services/project/projectService', () => ({ getProjectService: () => ({
  getProjectDetail: (id: string) => ({project: db.prepare('SELECT * FROM projects WHERE id=?').get(id)}),
  ensureProjectForWorkspace: (path: string) => ({ id: path.slice(-1) }),
}) }));
vi.mock('../../../src/host/services', () => ({getSessionManager: () => ({
  getCurrentSessionId: () => null,
  createSession: async (options: Session) => {
    const session = { ...options, id: 'run-'+options.workingDirectory?.slice(-1), createdAt: 1, updatedAt: 1 };
    await applySessionProjectOnCreate(session, options.projectId ?? undefined, 1);
    new SessionRepository(db).createSession(session);
    return session;
  },
})}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'en' }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    resolveExpertHome: (request: ExpertHomeRequest) => open(request.workspaceSessionId),
    addMessageToSession: (id: string, message: Message) => {
      db.prepare('INSERT INTO messages(id,session_id,role,content,timestamp,metadata) VALUES(?,?,?,?,?,?)')
        .run(message.id,id,message.role,message.content,message.timestamp,JSON.stringify(message.metadata));
    },
  }),
}));

let db: Database.Database;
let dir: string;
const roleId = 'editor';
const marker = { expertThread: { roleId, setAt: 1 } };

function insert(id: string, project?: string, metadata = {}, owner: string | null = null, path?: string) {
  db.prepare(`INSERT INTO sessions(id,title,user_id,project_id,metadata,working_directory,created_at,updated_at,model_provider,model_name)
    VALUES(?,'weekly',?,?,?,?,1,1,'test','test')`).run(id,owner,project ?? null,JSON.stringify(metadata),path ?? null);
}

function open(workspaceSessionId?: string, choiceId?: string, owner: string | null = null) {
  return resolveExpertHome(db,owner,{ roleId, workspaceSessionId, choiceId },async options => {
    await Promise.resolve();
    options.commit(() => insert(options.id,options.projectId,{ ...options.metadata,projectPinned: !!options.projectId },owner,options.workingDirectory));
  });
}

function home(result: ExpertHomeResult) {
  if (result.kind !== 'home') throw new Error('Expected a home');
  return result.sessionId;
}

function scheduledRun(id: string, sourceSessionId: string, workingDirectory?: string) {
  const definition: CronJobDefinition = {
    id, name: 'Report', scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * 1' },
    runsOn: 'local', enabled: true, createdAt: 1, updatedAt: 1,
    action: { type: 'agent', roleId, agentType: 'default', prompt: 'Summarize', context: { sourceSessionId } },
    ...(workingDirectory ? { metadata: { workingDirectory } } : {}),
  };
  return createCronAgentSession(definition, definition.action);
}

function receipt(cronSessionId: string) {
  return appendCronAgentExpertThreadReceipt({
    definition: { id: 'weekly', name: 'weekly' }, roleId, cronSessionId, startedAt: 1,
    workingDirectory: join(dir,cronSessionId), automationType: 'cron', succeeded: true, finalAssistantText: 'Ready',
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(),'expert-homes-'));
  db = new Database(join(dir,'test.db'));
  applyTestSessionSchema(db);
  for (const id of ['a','b']) {
    db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,1,1)').run(id,id);
    insert(id,id,{},null,join(dir,id));
  }
});
afterEach(() => { db.close(); rmSync(dir,{ recursive: true, force: true }); });

function reopen() {
  db.close();
  db = new Database(join(dir,'test.db'));
}

it('① keeps same-titled homes separate through reordered activity, restart and user changes', async () => {
  const a = home(await open('a'));
  const b = home(await open('b'));
  expect(a).not.toBe(b);
  db.prepare('UPDATE sessions SET updated_at=100 WHERE id=?').run(a);
  reopen();
  expect(home(await open('b'))).toBe(b);
  expect(home(await open('a'))).toBe(a);
  insert('other','a',{},'other');
  expect(home(await open('other',undefined,'other'))).not.toBe(a);
  await expect(open('a',undefined,'other')).rejects.toThrow('SESSION_NOT_FOUND');
  expect(expertHomeLinks(db,null,a,()=>false).homes.map(row => row.sessionId)).toEqual([b]);
});

it('pools planned task folders except for pinned projects and promoted spaces', async () => {
  const task = join(getDefaultWorkDirectory(),'Task_1212_');
  insert('one','a',{},null,task+'one');
  insert('two','b',{},null,task+'two');
  const quick = home(await open('one'));
  expect(home(await open('two'))).toBe(quick);
  expect(home(await open())).toBe(quick);
  insert('pinned','a',{ projectPinned: true },null,task+'pin');
  expect(home(await open('pinned'))).toBe(home(await open('a')));
  db.exec("UPDATE projects SET space_promoted_at=2 WHERE id='a'");
  expect(home(await open('one'))).toBe(home(await open('a')));
  expect(home(await open('one'))).not.toBe(quick);
});

it.each(['pin', 'space'])('keeps the %s but not another chat’s planned task directory', async kind => {
  const task = join(getDefaultWorkDirectory(), 'Task_1212_private');
  if (kind === 'space') db.exec("UPDATE projects SET space_promoted_at=2 WHERE id='a'");
  insert('source', 'a', { projectPinned: kind === 'pin' }, null, task);
  const id = home(await open('source'));
  expect(db.prepare('SELECT project_id, working_directory FROM sessions WHERE id=?').get(id))
    .toEqual({ project_id: 'a', working_directory: null });
  expect(home(await open('a'))).toBe(id);
  const other = home(await open('b'));
  expect(db.prepare('SELECT working_directory FROM sessions WHERE id=?').pluck().get(other)).toBe(join(dir, 'b'));
});

it.each([true,false])('serializes simultaneous first opens, receipt=%s',async scheduled => {
  const [a,b] = await Promise.all([open('a').then(home), scheduled
    ? receipt('a').then(row => row.expertThreadSessionId) : open('a').then(home)]);
  expect(a).toBe(b);
  expect(db.prepare('SELECT id FROM sessions WHERE id NOT IN (?,?,?)').all('a','b',a)).toEqual([]);
  expect(db.prepare('SELECT session_id FROM expert_homes').all()).toEqual([{ session_id: a }]);
});

it('adopts a single legacy chat and leaves ambiguous chats alone until a valid choice',async () => {
  insert('one','a',marker);
  expect(home(await open('a'))).toBe('one');
  insert('two','b',marker);
  insert('three','b',marker);
  db.exec("UPDATE sessions SET updated_at=3 WHERE id='three'");
  const changes = db.prepare('SELECT total_changes()').pluck().get();
  expect(await open('b')).toMatchObject({ kind: 'choose', candidates: [{sessionId:'three'},{sessionId:'two'}] });
  expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(changes);
  await expect(open('b','one')).rejects.toThrow('INVALID_EXPERT_HOME');
  expect((await receipt('b')).expertThreadSessionId).toBe('three');
  expect((await open('b')).kind).toBe('choose');
  expect(home(await open('b','two'))).toBe('two');
  reopen();
  expect(home(await open('b'))).toBe('two');
  expect(db.prepare("SELECT project_id FROM sessions WHERE id='one'").get()).toEqual({project_id:'a'});
});

it.each(["status='archived'",'is_deleted=1'])('retires %s homes and side chats', async update => {
  const id = home(await open('a'));
  const side = { expertSide: { roleId, homeId: id, setAt: 1 } };
  insert('child','a',side);
  insert('foreign','a',side,'other');
  const list = () => expertHomeLinks(db,null,id,()=>true).sides.map(row => row.sessionId);
  expect(list()).toEqual(['child']);
  db.exec("UPDATE sessions SET "+update+" WHERE id='child'");
  expect(list()).toEqual([]);
  db.prepare('UPDATE sessions SET '+update+' WHERE id=?').run(id);
  const replacement = home(await open('a'));
  expect(replacement).not.toBe(id);
  db.prepare("UPDATE sessions SET status='idle',is_deleted=0 WHERE id=?").run(id);
  expect(home(await open('a'))).toBe(replacement);
});

it('appends late receipts in reverse order to their own homes',async () => {
  const a = home(await open('a'));
  const b = home(await open('b'));
  await receipt('b');
  await receipt('a');
  expect(db.prepare("SELECT session_id,json_extract(metadata,'$.automation.resultSessionId') result FROM messages ORDER BY rowid").all())
    .toEqual([{session_id:b,result:'b'},{session_id:a,result:'a'}]);
});

it('reopens the pinned home from a real shared fork after reload', async () => {
  applyConversationBranchSchema(db, { backfillLegacy: false });
  const path = join(getDefaultWorkDirectory(), 'Task_1212_shared');
  const repo = new SessionRepository(db);
  repo.createSession({ id: 'parent', title: 'weekly', projectId: 'a', workingDirectory: path,
    metadata: { ...marker, projectPinned: true }, createdAt: 1, updatedAt: 1,
    modelConfig: { provider: 'openai', model: 'fixture' } } as Session);
  expect(home(await open('parent'))).toBe('parent');
  repo.addMessage('parent', { id: 'u', role: 'user', content: 'Summarize', timestamp: 1 });
  repo.addMessage('parent', { id: 'reply', role: 'assistant', content: 'Ready', timestamp: 2 });
  new SessionForkRepository(db, new ConversationBranchRepository(db)).createFork({
    sourceSessionId: 'parent', anchorAssistantMessageId: 'reply', idempotencyKey: 'fork-child', ownerUserId: null,
    forkId: 'fork-child', childSessionId: 'child', childTitle: 'weekly',
    workspaceMode: 'shared_current', contextDeliveryMode: 'neo_native_prefix', now: 30,
  });
  reopen();
  const child = new SessionRepository(db).getSession('child');
  expect(child?.metadata?.expertThread).toBeUndefined();
  expect(child?.metadata?.expertSide).toMatchObject({ homeId: 'parent', roleId });
  expect(readPersistedExpertThread(child?.metadata)).toBeNull();
  expect(readPersistedExpertIdentity(child?.metadata)?.roleId).toBe(roleId);
  const reopened = home(await open('child'));
  expect(reopened).toBe('parent');
  expect(home(await open())).not.toBe(reopened);
});

it('routes two pinned planned-folder schedules by actual run in reverse order', async () => {
  const runs = [];
  for (const id of ['a','b']) {
    const sourceSessionId = 'source-' + id;
    insert(sourceSessionId,id,{projectPinned:true},null,join(getDefaultWorkDirectory(),'Task_1212_'+id));
    const expected = home(await open(sourceSessionId));
    const run = await scheduledRun(id, sourceSessionId);
    expect(run.origin?.metadata?.roleId).toBe(roleId);
    runs.push({ run, expected, sourceSessionId });
  }
  const received = [];
  for (const { run, expected } of runs.reverse()) {
    const row = await receipt(run.id);
    const result = db.prepare("SELECT json_extract(metadata,'$.automation.resultSessionId') FROM messages WHERE session_id=? ORDER BY rowid DESC")
      .pluck().get(row.expertThreadSessionId);
    received.push([row.expertThreadSessionId === expected, result === run.id]);
  }
  expect(received).toEqual([[true,true],[true,true]]);
});

it('uses archived chats only for scope and never creates in an archived project', async () => {
  db.exec("UPDATE sessions SET status='archived' WHERE id='a'");
  const active = home(await open('a'));
  expect(active).not.toBe('a');
  db.exec("UPDATE projects SET status='archived'");
  expect(home(await open('a'))).toBe(active);
  expect(await open('b')).toEqual({kind:'archivedProject'});
});

it('rechecks a directory that acquired a project while preparing the first session', async () => {
  const { getProjectKey } = await import('../../../src/host/services/roleAssets/roleAssetPaths');
  const directory = join(dir,'a');
  insert('legacy',undefined,{},null,directory);
  const first = await resolveExpertHome(db,null,{roleId,workspaceSessionId:'legacy'}, async options => {
    db.prepare("UPDATE projects SET workspace_key=? WHERE id='a'").run(getProjectKey(directory));
    const prepared = { ...options } as unknown as Session;
    await applySessionProjectOnCreate(prepared, options.projectId, 1);
    options.commit(() => insert(options.id,prepared.projectId ?? undefined,options.metadata,null,directory));
  });
  expect(home(await open('legacy'))).toBe(home(first));
  expect(home(await open('a'))).toBe(home(first));
});

it('keeps an independent task directory outside the source pin', async () => {
  insert('pinned','a',{projectPinned:true},null,join(dir,'a'));
  const run = await scheduledRun('independent', 'pinned', join(dir, 'b'));
  expect(run.projectId).toBe('b');
  expect(run.metadata?.projectPinned).not.toBe(true);
});

it('runs by directory when the pinned project has since been archived', async () => {
  insert('archived-source','a',{projectPinned:true},null,join(dir,'b'));
  db.exec("UPDATE projects SET status='archived' WHERE id='a'");
  const run = await scheduledRun('weekly', 'archived-source');
  expect(run.projectId).toBe('b');
  expect(run.metadata?.projectPinned).not.toBe(true);
  expect(run.workingDirectory).toBe(join(dir,'b'));
});
