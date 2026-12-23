import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { getDefaultWorkDirectory } from '../../../src/host/config/configPaths';
import { expertHomeLinks, resolveExpertHome } from '../../../src/host/services/core/repositories/expertHomes';
import type { ExpertHomeRequest, ExpertHomeResult } from '../../../src/shared/contract/expertThread';
import type { Message } from '../../../src/shared/contract';
import { appendCronAgentExpertThreadReceipt } from '../../../src/host/cron/cronAgentExpertThreadReceipt';

vi.unmock('better-sqlite3');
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
