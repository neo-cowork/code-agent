// The production entry on real xlsx files. The shell is replaced by one that
// answers like the bridge and changes the copied file the way Excel would.
// Nothing here starts Excel or asks the user for permission.
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import XLSX from 'xlsx';
import type { CellObject, WorkBook } from 'xlsx';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { desktopDemoRoutes as routes } from '../../../src/host/ipc/workspaceDesktopDemo.ipc';
import { demoRoutes } from '../../../src/host/ipc/workspaceDemo.ipc';
import { confirmSkillDraft, getSkillDraftsDir } from '../../../src/host/services/skills/skillDraftQueue';
import { releaseCuaLock, tryAcquireCuaLock } from '../../../src/host/mcp/cuaSessionLock';
import type { DesktopReplayStep, DesktopSnapshot, DesktopState, DesktopStep } from '../../../src/shared/contract/desktopDemo';
import { demoReadiness, type DemoDraft, type DemoTrial } from '../../../src/shared/contract/demoDraft';
import type { DemoRunState, DemoSkill } from '../../../src/shared/contract/demoRun';
import { DESKTOP_REPLAY } from '../../../src/shared/constants/timeouts';

// SheetJS's ESM entry reads and writes files only through an fs it is given.
XLSX.set_fs(fs);

const config = vi.hoisted(() => ({ folder: '' }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async (id: string) => ({
    id, userId: null, title: 'Sales', workingDirectory: config.folder, type: 'chat',
    createdAt: 1, updatedAt: 1, messages: [], todos: [], messageCount: 0, memoryMode: 'auto',
  }) }),
}));

// Exercise the real authenticated client. Only the transport is substituted.
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async original => {
  const lib = await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>();
  return { ...lib, resolveShellBridgeClientFromEnv: () => lib.resolveShellBridgeClientFromEnv({
    CODE_AGENT_ENV_ASSIST_BRIDGE_URL: 'http://127.0.0.1:4567',
    CODE_AGENT_ENV_ASSIST_BRIDGE_TOKEN: 'fixture',
  }, 'darwin') };
});

type Body = Record<string, unknown>;
type Reply = { ok: true; dirty?: boolean } | { error: string };
/** What the shell answers instead of Excel, or `hang` for a reply that never comes. */
type Hook = (operation: string, body: Body) => Reply | 'hang' | undefined | Promise<Reply | 'hang' | undefined>;
type Saved = { run: string; step: DesktopReplayStep; file: string };

const session = { conversationId: 'quarter' };
const windowId = randomUUID();
const windows = [{ title: 'Book', fileName: '季度销售.xlsx', windowId }, { disabled: 'numbers' }];
const headers = ['订单号', '订单日期', '区域', '产品', '数量', '销售额（元）'];
const quarter = [
  ['Q4-001', 46298, '华东', '桌面支架', 80, 32000],
  ['Q4-002', 46303, '华南', '扩展坞', 30, 27000],
  ['Q4-003', 46310, '华北', '桌面支架', 60, 24000],
  ['Q4-004', 46319, '华东', '会议麦克风', 20, 36000],
  ['Q4-005', 46328, '华南', '桌面支架', 65, 26000],
  ['Q4-006', 46335, '华北', '扩展坞', 20, 18000],
  ['Q4-007', 46339, '华东', '扩展坞', 50, 45000],
  ['Q4-008', 46345, '华南', '会议麦克风', 20, 36000],
  ['Q4-009', 46357, '华北', '桌面支架', 70, 28000],
  ['Q4-010', 46359, '华东', '桌面支架', 140, 56000],
  ['Q4-011', 46361, '华南', '扩展坞', 45, 40500],
  ['Q4-012', 46365, '华北', '扩展坞', 35, 31500],
];
// What the user showed once: a new quantity in E2, the 汇总 sheet, a saved copy.
const recorded: DesktopStep[] = [
  { kind: 'cell', sheet: '销售明细', address: 'E2', value: '85' },
  { kind: 'sheet', sheet: '汇总' },
  { kind: 'copy', fileName: '季度销售-副本.xlsx' },
];

let root: string;
let folder: string;       // the conversation folder
let trusted = true;
let automation = 0;
let grants = 0;
let recording: DesktopSnapshot | undefined;
let hook: Hook | undefined;
let after: Hook | undefined;   // runs once Excel has answered
let expire = 0;                // the next poll finds this much of the budget gone
let skill = '';
const replies = new Map<string, unknown>();
const queued = new Map<string, { route: string; body: Body }>();
const log: { op: string; body: Body }[] = [];
const held = new Map<string, string>();   // per run: the copy Excel has open
const dirty = new Set<string>();
const names = new Set<string>();          // workbooks the user already had open
const saves: Saved[] = [];                // the file as Excel saved it, step by step

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const requests = (operation: string) => log.filter(row => row.op === operation);
const applied = () => log.filter(row => row.op === 'apply').map(row => (row.body.step as DesktopReplayStep).kind);

function xlsx(rows: unknown[][], name = '销售明细') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...rows]), name);
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Summary']]), '汇总');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// A workbook whose last column is calculated, so the saved file has formulas to compare.
function formulas() {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[...headers, '毛利'], ...quarter]);
  // The library only writes a formula together with its result, as Excel always does.
  quarter.forEach((_, i) => {
    sheet['G' + (i + 2)] = { t: 'n', f: 'F' + (i + 2) + '*0.3', v: Math.round(Number(quarter[i][5]) * 30) / 100 };
  });
  sheet['!ref'] = 'A1:G13';
  XLSX.utils.book_append_sheet(book, sheet, '销售明细');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Summary']]), '汇总');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// Excel keeps "85" as the number 85. Every step ends by saving, as shown.
function excel(operation: string, body: Body): Reply {
  const run = body.runId as string;
  if (operation === 'open') {
    const file = body.path as string;
    if (!trusted || automation !== 0) return { error: 'DEMO_PERMISSION' };
    if (held.size) return { error: 'DEMO_BUSY' };
    const out = typeof body.outputName === 'string' ? [body.outputName] : [];
    if ([file, ...out, ...held.values()].some(open => names.has(basename(open)))) return { error: 'DEMO_NAME_TAKEN' };
    if (!existsSync(file)) return { error: 'DEMO_FILE' };
    held.set(run, file);
    return { ok: true };
  }
  const file = held.get(run);
  if (!file) return { error: 'DEMO_EXPIRED' };
  if (operation === 'check') return { ok: true, dirty: dirty.has(run) };
  if (operation === 'close') {
    held.delete(run);
    dirty.delete(run);
    return { ok: true };
  }
  const step = body.step as DesktopReplayStep;
  if (!step || !['cell', 'sheet', 'copy'].includes(step.kind)) return { error: 'DEMO_REFUSED' };
  const book = XLSX.readFile(file, { cellNF: true });
  if (step.kind !== 'copy' && !book.Sheets[step.sheet]) return { error: 'DEMO_FAILED' };
  if (step.kind === 'cell') {
    const dest = book.Sheets[step.sheet][step.address];
    book.Sheets[step.sheet][step.address] = dest?.z === '@' ? { t: 's', v: step.value, z: '@' } : /^-?\d+(\.\d+)?$/.test(step.value) ?
      { t: 'n', v: Number(step.value) } : { t: 's', v: step.value };
  }
  XLSX.writeFile(book, file);
  dirty.delete(run);
  const kept = join(root, 'saved', saves.length + 1 + '.xlsx');
  copyFileSync(file, kept);
  saves.push({ run, step, file: kept });
  return { ok: true };
}

// The bridge: every operation is queued, its reply is collected by ticket.
async function shell(route: string, body: Body): Promise<unknown> {
  if (route === 'available') return { available: true };
  if (route === 'list') return { trusted, windows };
  const current = recording;
  if (route === 'start') {
    recording = { state: 'recording', reason: '', steps: [], gaps: [], recordingId: body.recordingId as string };
    return recording;
  }
  if (!current) throw new Error('DEMO_EXPIRED');
  if (route === 'read') return current;
  if (route === 'stop' || route === 'discard') {
    recording = { ...current, state: 'stopped', reason: route === 'discard' ? 'discarded' : 'done',
      steps: route === 'discard' ? [] : current.steps };
    return recording;
  }
  log.push({ op: route, body });
  return (await hook?.(route, body)) ?? excel(route, body);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'excel-replay-'));
  folder = config.folder = join(root, 'conversation');
  await mkdir(folder);
  await mkdir(join(root, 'saved'));
  vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', join(root, 'saved', 'desktop.lock'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body ?? '{}')) as Body;
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture');
    if (path === '/v1/demo/result') {
      if (expire) {
        vi.setSystemTime(Date.now() + expire);
        expire = 0;
      }
      const ticket = String(body.ticket);
      let reply = replies.get(ticket);
      if (!reply) return Response.json({ error: 'DEMO_EXPIRED' });
      const work = queued.get(ticket);
      // A shell still working is asked again at every poll.
      if (reply === 'hang' && work) reply = (await hook?.(work.route, work.body)) ?? excel(work.route, work.body);
      if (reply === 'hang') return Response.json({ waiting: true });
      if (work) after?.(work.route, work.body);
      replies.delete(ticket);
      queued.delete(ticket);
      return Response.json(reply);
    }
    if (path.startsWith('/v1/demo/')) {
      const ticket = randomUUID();
      const route = path.slice('/v1/demo/'.length);
      replies.set(ticket, await shell(route, body));
      queued.set(ticket, { route, body });
      return Response.json({ ticket });
    }
    if (path === '/v1/passive/accessibility') return Response.json({ trusted });
    if (path === '/v1/passive/automation') return Response.json({ code: automation });
    if (path === '/v1/grant/automation') {
      grants++;
      if (automation === -1744) automation = 0;
      return Response.json({ requested: true, code: automation });
    }
    throw new Error(path);
  });
});
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
// A test that times out never reaches its own cleanup, and a clock left fake stalls every later test.
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  hook = after = undefined;
  expire = 0;
  trusted = true;
  automation = 0;
  grants = 0;
  recording = undefined;
  replies.clear();
  queued.clear();
  log.length = 0;
  saves.length = 0;
  held.clear();
  dirty.clear();
  names.clear();
  for (const name of await readdir(root)) {
    if (name.startsWith('excel-replay-')) await rm(join(root, name), { recursive: true, force: true });
  }
  for (const name of await readdir(folder)) await rm(join(folder, name), { recursive: true, force: true });
});

// File reads take real time, so a fixed number of ticks can run out first on a slow machine.
async function advanceUntil(done: () => boolean) {
  while (!done()) {
    await vi.advanceTimersByTimeAsync(25);
    await new Promise(resolve => setImmediate(resolve));
  }
}

// Record, save as a draft and choose where the cell text comes from.
async function saveDraft(edit?: (draft: DemoDraft) => void, steps = recorded) {
  await routes.desktopList({}, session);
  const view = await routes.desktopStart({}, { ...session, windowId }) as Exclude<DesktopState, { state: 'idle' }>;
  expect(view.state).toBe('recording');
  const key = { ...session, recordingId: view.recordingId };
  recording = { state: 'recording', reason: '', steps, gaps: [], recordingId: key.recordingId };
  await routes.desktopFinish({}, key);
  const made = await routes.desktopSynthesize({}, { ...key, language: 'zh' }) as { draft: DemoDraft };
  edit?.(made.draft);
  const saved = await routes.desktopSave({}, { ...key, language: 'zh', draft: made.draft }) as {
    draftId: string; draft: DemoDraft; readiness: ReturnType<typeof demoReadiness>;
  };
  return { ...saved, name: 'desktop-steps-' + key.recordingId.slice(0, 8) };
}
const fixed = (draft: DemoDraft) => { draft.steps.find(row => row.kind === 'cell')!.value!.source = 'fixed'; };
const untouched = (draft: DemoDraft) => { draft.steps.find(row => row.kind === 'cell')!.value!.source = 'ask'; };

const trial = (draftId: string, workbook: string, values?: string[][]) =>
  routes.desktopReplayTrial({}, { ...session, draftId, workbook, values }) as Promise<DemoTrial>;
const start = (workbook: string, outputName: string, extra: Record<string, unknown> = {}) =>
  routes.desktopReplayRun({}, { ...session, skill, workbook, outputName, ...extra });
const delivered = '季度销售-副本.xlsx';

async function finished(): Promise<DemoRunState> {
  let state = await routes.desktopReplayState({}, session) as DemoRunState | null;
  for (let i = 0; state?.status === 'running' && i < 600; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    state = await routes.desktopReplayState({}, session) as DemoRunState | null;
  }
  if (!state || state.status === 'running') throw new Error('The run did not finish');
  return state;
}

// A draft that was tried on a workbook and enabled afterwards.
async function enabled() {
  const made = await saveDraft(fixed);
  const { draftId } = made;
  const input = join(root, 'first.xlsx');
  await writeFile(input, xlsx(quarter));
  expect((await trial(draftId, input)).passed).toBe(true);
  expect(await confirmSkillDraft(draftId)).toMatchObject({ success: true });
  const { name } = made;
  skill = name;
  const skills = await routes.desktopReplaySkills({}, session) as DemoSkill[];
  expect(skills.filter(row => row.id === skill).map(row => !!row.draft)).toEqual([true]);
  log.length = 0;
  return { draftId, input };
}

const copies = async () => (await readdir(root)).filter(name => name.startsWith('excel-replay-'));
const lockFile = () => join(root, 'saved', 'desktop.lock');

// After any stop: Excel holds no copy, the lock file is gone, Neo's folder is
// gone unless the copy stayed open, and the original is as it was.
async function expectQuiet(original: string, before: string, folders = 0) {
  expect(held.size).toBe(0);
  await expect(readFile(lockFile())).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await tryAcquireCuaLock('probe')).kind).toBe('acquired');
  await releaseCuaLock('probe');
  expect(await copies()).toHaveLength(folders);
  expect(sha(await readFile(original))).toBe(before);
}

const summary = (sheet: string, rows: number, total: number) =>
  ({ passed: true, sheet, headers, rows, column: '销售额（元）', total, problems: [] });
const ok = (step: number) => ({ step, verdict: 'ok' });

// Read the saved file without the engine: the cell, the columns, the rows, the total.
const total = (cells: Record<string, CellObject>, rows: number) =>
  Array.from({ length: rows }, (_, i) => cells['F' + (i + 2)].v as number).reduce((sum, value) => sum + value, 0);
it('works on a copy under another name, reads the saved file back, and only then runs on another workbook', async () => {
  const { draftId, draft } = await saveDraft(fixed);
  expect(demoReadiness(draft)).toEqual({ missing: [], trialReady: true });
  const input = join(folder, 'sales.xlsx');
  await writeFile(input, xlsx(quarter));
  const before = sha(await readFile(input));

  // The trial: the steps the user showed, on Neo's copy of the workbook.
  expect(await trial(draftId, input)).toEqual({
    passed: true, results: [ok(1), ok(2), ok(3)], intercepted: 0, readback: summary('销售明细', 12, 400000),
  });
  expect(log.map(row => row.op)).toEqual(['open', 'check', 'apply', 'check', 'apply', 'check', 'apply', 'close']);
  expect(applied()).toEqual(['cell', 'sheet', 'copy']);
  const copy = String(requests('open')[0].body.path);
  expect(copy.startsWith(join(root, 'excel-replay-'))).toBe(true);
  expect(basename(copy)).toMatch(/^neo-[0-9a-f-]{36}\.xlsx$/);
  expect(new Set(log.map(row => row.body.runId)).size).toBe(1);
  const saved = XLSX.readFile(saves.at(-1)!.file);
  const sheet = saved.Sheets['销售明细'];
  expect(saved.SheetNames).toEqual(['销售明细', '汇总']);
  const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
  expect(table).toHaveLength(13);
  expect(table[0]).toEqual(headers);
  expect(table[1]).toEqual(['Q4-001', 46298, '华东', '桌面支架', 85, 32000]);
  expect(total(sheet, 12)).toBe(400000);
  process.stdout.write('READBACK ' + JSON.stringify({ run: 'trial', input: basename(input), inputSha256: before,
    copy: basename(copy), copySha256: sha(readFileSync(saves.at(-1)!.file)), sheets: saved.SheetNames,
    headers: table[0], rows: table.length - 1, E2: sheet.E2.v, total: total(sheet, 12) }) + '\n');
  await expectQuiet(input, before);
  expect(await readdir(folder)).toEqual(['sales.xlsx']);          // a trial delivers nothing
  const receipt = JSON.parse(await readFile(join(getSkillDraftsDir(), draftId, 'trial.json'), 'utf8'));
  expect(receipt).toMatchObject({ passed: true, revision: 1, results: [ok(1), ok(2), ok(3)],
    readback: { passed: true, total: 400000 } });

  // Enabled. The run takes another workbook: other rows, other amounts.
  expect(await confirmSkillDraft(draftId)).toMatchObject({ success: true });
  const skills = await routes.desktopReplaySkills({}, session) as DemoSkill[];
  expect(skills.map(row => row.id)).toEqual([expect.stringMatching(/^desktop-steps-/)]);
  skill = skills[0].id;
  const march = [
    ['M-01', 46390, '华东', '扩展坞', 12, 9800],
    ['M-02', 46395, '华南', '桌面支架', 40, 15400],
    ['M-03', 46401, '华北', '会议麦克风', 8, 22500],
    ['M-04', 46408, '华东', '扩展坞', 25, 31200],
    ['M-05', 46412, '华南', '桌面支架', 60, 18700.5],
  ];
  const second = join(folder, 'march.xlsx');
  await writeFile(second, xlsx(march));
  const original = sha(await readFile(second));
  const seen: { step: string; progress: unknown; lock: unknown }[] = [];
  hook = async (operation, body) => {
    if (operation === 'apply') seen.push({ step: (body.step as DesktopReplayStep).kind,
      progress: await routes.desktopReplayProgress({}, session),
      lock: JSON.parse(await readFile(lockFile(), 'utf8')).sessionId });
    return undefined;
  };
  log.length = 0;
  expect(await start(second, delivered)).toMatchObject({ skill, status: 'running', step: 1 });
  const expected = march.reduce((sum, row) => sum + Number(row[5]), 0);
  const state = await finished();
  expect(state).toMatchObject({ skill, status: 'completed', file: delivered, step: 3,
    result: { passed: true, results: [ok(1), ok(2), ok(3)], readback: summary('销售明细', 5, expected) } });
  expect(seen).toEqual([
    { step: 'cell', progress: 1, lock: expect.stringMatching(/^excel-replay:[0-9a-f-]{36}$/) },
    { step: 'sheet', progress: 2, lock: seen[0].lock },
    { step: 'copy', progress: 3, lock: seen[0].lock },
  ]);
  expect(applied()).toEqual(['cell', 'sheet', 'copy']);
  const result = XLSX.readFile(join(folder, delivered));
  expect(XLSX.utils.sheet_to_json(result.Sheets['销售明细'], { header: 1 })).toHaveLength(6);
  expect(result.Sheets['销售明细'].E2).toMatchObject({ t: 'n', v: 85 });
  expect(total(result.Sheets['销售明细'], 5)).toBe(expected);
  expect((await readdir(folder)).sort()).toEqual([delivered, 'march.xlsx', 'sales.xlsx'].sort());
  await expectQuiet(second, original);
  process.stdout.write('READBACK ' + JSON.stringify({ run: 'manual', input: basename(second), inputSha256: original,
    delivered, deliveredSha256: sha(await readFile(join(folder, delivered))), headers, rows: 5, E2: 85, total: expected }) + '\n');
  const journal = JSON.parse(await readFile(join(root, 'skills', skill, 'runs.json'), 'utf8'));
  expect(journal).toMatchObject([{ skill, status: 'completed', step: 3, file: delivered, claims: [],
    result: { passed: true, readback: { passed: true, total: expected } } }]);
  expect(await routes.desktopReplayState({}, session)).toMatchObject({ status: 'completed', file: delivered });
}, 30_000);
it('takes the text of each value marked ask from the run, and refuses a formula or nothing at all', async () => {
  const { draftId, name } = await saveDraft(untouched);
  const input = join(folder, 'sales.xlsx');
  await writeFile(input, xlsx(quarter));
  const refused = { passed: false, results: [], intercepted: 0, error: 'DEMO_VALUES' };
  expect(await trial(draftId, input)).toEqual(refused);
  expect(await trial(draftId, input, [['=SUM(F2:F13)']])).toEqual(refused);
  expect(log).toEqual([]);
  expect(await trial(draftId, input, [['95']])).toMatchObject({ passed: true, readback: { total: 400000 } });
  expect(XLSX.readFile(saves.at(-1)!.file).Sheets['销售明细'].E2).toMatchObject({ t: 'n', v: 95 });
  expect(await confirmSkillDraft(draftId)).toMatchObject({ success: true });
  skill = name;
  log.length = 0;
  expect(await start(input, delivered)).toEqual({ error: 'DEMO_VALUES' });
  expect(await start(input, delivered, { values: [['=1+1']] })).toEqual({ error: 'DEMO_VALUES' });
  expect(log).toEqual([]);
  expect(await start(input, delivered, { values: [['96']] })).toMatchObject({ status: 'running' });
  expect(await finished()).toMatchObject({ status: 'completed', file: delivered });
  expect(XLSX.readFile(join(folder, delivered)).Sheets['销售明细'].E2).toMatchObject({ t: 'n', v: 96 });
}, 30_000);
it('lists the xlsx files of the conversation folder by name, and takes a listed name as the workbook', async () => {
  await writeFile(join(folder, 'march.xlsx'), xlsx(quarter));
  await writeFile(join(folder, '.hidden.xlsx'), xlsx(quarter));
  await writeFile(join(folder, 'notes.txt'), 'x');
  expect(await routes.desktopReplayWorkbooks({}, session)).toEqual(['march.xlsx']);
  expect(await routes.desktopReplayWorkbooks({}, { conversationId: 'another' })).toEqual(['march.xlsx']);
  // The interface sends the name of a listed file, never a path.
  const { draftId } = await saveDraft(fixed);
  const before = sha(await readFile(join(folder, 'march.xlsx')));
  expect(await trial(draftId, 'march.xlsx')).toMatchObject({ passed: true });
  const refused = { passed: false, results: [], intercepted: 0, error: 'DEMO_FILE' };
  for (const name of ['missing.xlsx', '.hidden.xlsx', 'notes.txt']) expect(await trial(draftId, name)).toEqual(refused);
  await expectQuiet(join(folder, 'march.xlsx'), before);
});
it('accepts a regular .xlsx file and nothing else', async () => {
  const { draftId } = await saveDraft(fixed);
  const good = join(folder, 'sales.xlsx');
  await writeFile(good, xlsx(quarter));
  await symlink(good, join(folder, 'link.xlsx'));
  const macro = XLSX.readFile(good);
  await writeFile(join(folder, 'renamed.xlsx'), XLSX.write(macro, { type: 'buffer', bookType: 'xlsm' }));
  await writeFile(join(folder, 'old.xls'), xlsx(quarter));
  const refused = { passed: false, results: [], intercepted: 0, error: 'DEMO_FILE' };
  for (const bad of [join(folder, 'link.xlsx'), join(folder, 'renamed.xlsx'), join(folder, 'old.xls'), join(folder, 'missing.xlsx'),
    folder, '', undefined, 42]) {
    expect(await trial(draftId, bad as string)).toEqual(refused);
  }
  expect(log).toEqual([]);
});
it('takes a name as a file of the conversation folder only, and a path only when it is a full one', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  const refused = { passed: false, results: [], intercepted: 0, error: 'DEMO_FILE' };
  // A workbook of the same name is where Neo happens to run.
  const outside = join(root, 'sales.xlsx');
  await writeFile(outside, xlsx(quarter));
  const kept = sha(await readFile(outside));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    expect(await trial(draftId, './sales.xlsx')).toEqual(refused);
    // A conversation without a folder has no file of that name.
    config.folder = '';
    expect(await trial(draftId, 'sales.xlsx')).toEqual(refused);
  } finally { process.chdir(cwd); config.folder = folder; }
  expect(log).toEqual([]);
  expect(sha(await readFile(outside))).toBe(kept);
  // The name still means the file of the conversation folder.
  expect(await trial(draftId, 'sales.xlsx')).toMatchObject({ passed: true });
  await rm(outside, { force: true });
  await expectQuiet(file, before);
});

const input = async (name = 'sales.xlsx') => {
  const file = join(folder, name);
  await writeFile(file, xlsx(quarter));
  return { file, before: sha(await readFile(file)) };
};
it('stops at the step where another window is in front and applies nothing after it', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = operation => operation === 'check' && requests('check').length === 2 ? { error: 'DEMO_WINDOW' } : undefined;
  expect(await trial(draftId, file)).toEqual({
    passed: false, results: [ok(1), { step: 2, verdict: 'window' }], intercepted: 0,
  });
  expect(log.map(row => row.op)).toEqual(['open', 'check', 'apply', 'check', 'close']);
  await expectQuiet(file, before);
});
it('does not open the copy while Excel already has a workbook of that name', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = (operation, body) => {
    if (operation === 'open') names.add(basename(String(body.path)));
    return undefined;
  };
  expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_NAME_TAKEN' });
  expect(log.map(row => row.op)).toEqual(['open']);
  await expectQuiet(file, before);
  const conflict = hook;
  hook = undefined;
  await enabled();
  hook = conflict;
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  expect(await finished()).toMatchObject({ status: 'failed', result: { error: 'DEMO_NAME_TAKEN' } });
  expect(log.map(row => row.op)).toEqual(['open']);
  expect(existsSync(join(folder, delivered))).toBe(false);
  await expectQuiet(file, before);
});
it('never starts a run under a name the conversation folder already has', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  await writeFile(join(folder, delivered), 'the user\'s own file');
  expect(await start(file, delivered)).toEqual({ error: 'DEMO_OUTPUT_EXISTS' });
  expect(log).toEqual([]);
  expect(await readFile(join(folder, delivered), 'utf8')).toBe('the user\'s own file');
  await expectQuiet(file, before);
});
it('stops at delivery when that name was taken while it ran, and leaves the other file alone', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  hook = (operation, body) => {
    // A file of that name appears in the folder while the last step runs.
    if (operation === 'apply' && (body.step as DesktopReplayStep).kind === 'copy') {
      writeFileSync(join(folder, delivered), 'the user\'s own file');
    }
    return undefined;
  };
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const state = await finished();
  expect(state).toMatchObject({ status: 'failed', step: 3,
    result: { passed: false, results: [ok(1), ok(2), { step: 3, verdict: 'nameTaken' }] } });
  expect(state).not.toHaveProperty('file');
  expect(await readFile(join(folder, delivered), 'utf8')).toBe('the user\'s own file');
  await expectQuiet(file, before);
});
it('stops at the step where Excel shows a file Neo cannot place', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = operation => operation === 'check' && requests('check').length === 1 ? { error: 'DEMO_UNIDENTIFIED' } : undefined;
  expect(await trial(draftId, file)).toEqual({
    passed: false, results: [{ step: 1, verdict: 'unidentified' }], intercepted: 0,
  });
  expect(log.map(row => row.op)).toEqual(['open', 'check', 'close']);
  await expectQuiet(file, before);
});
it('stops before acting when the copy can no longer be read', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    hook = (operation, body) => {
      if (operation === 'check') rmSync(held.get(String(body.runId))!);
      return undefined;
    };
    const running = trial(draftId, file);
    let settled = false;
    running.then(() => undefined, () => undefined).finally(() => { settled = true; });
    await advanceUntil(() => settled);
    expect(await running).toEqual({
      passed: false, results: [{ step: 1, verdict: 'unidentified' }], intercepted: 0,
    });
  } finally { vi.useRealTimers(); }
  expect(applied()).toEqual([]);
  await expectQuiet(file, before);
});
it.each([
  ['has unsaved changes', (run: string) => { dirty.add(run); }],
  ['was changed and saved by the user', (run: string) => {
    const file = held.get(run)!;
    const book = XLSX.readFile(file);
    book.Sheets['销售明细'].A13.v = 'Q4-099';
    XLSX.writeFile(book, file);
  }],
])('stops at the step before which the copy %s', async (_, touch) => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = (operation, body) => {
    if (operation === 'check' && requests('check').length === 2) touch(String(body.runId));
    return undefined;
  };
  expect(await trial(draftId, file)).toEqual({
    passed: false, results: [ok(1), { step: 2, verdict: 'touched' }], intercepted: 0,
  });
  expect(log.map(row => row.op)).toEqual(['open', 'check', 'apply', 'check', 'close']);
  await expectQuiet(file, before);
});
it.each(['trial', 'manual'])('refuses a user save before the cell reply in %s', async mode => {
  if (mode === 'manual') await enabled();
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  after = (op, body) => {
    if (op !== 'apply' || (body.step as DesktopReplayStep).kind !== 'cell') return undefined;
    const path = held.get(String(body.runId))!;
    const book = XLSX.readFile(path);
    book.Sheets['销售明细'].A13.v = 'Q4-099';
    XLSX.writeFile(book, path);
    expect(dirty.has(String(body.runId))).toBe(false);
    return undefined;
  };
  if (mode === 'manual') expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const result = mode === 'trial' ? await trial(draftId, file) : (await finished()).result;
  process.stdout.write('EARLY_SAVE ' + JSON.stringify({ mode, before, after: sha(await readFile(file)),
    ops: log.map(row => row.op), applied: applied(), result }) + '\n');
  expect(result).toMatchObject({ passed: false, results: [ok(1), { step: 2, verdict: 'touched' }] });
  expect(applied()).toEqual(['cell']);
  if (mode === 'trial') expect(await confirmSkillDraft(draftId)).toMatchObject({ success: false });
  expect(existsSync(join(folder, delivered))).toBe(false);
  await expectQuiet(file, before);
});
it('sends nothing to Excel when Neo cannot make a copy of its own', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  await enabled();
  await chmod(root, 0o500);
  try {
    expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_ISOLATION' });
    expect(await start(file, delivered)).toMatchObject({ status: 'running' });
    expect(await finished()).toMatchObject({ status: 'failed', result: { error: 'DEMO_ISOLATION' } });
    expect(existsSync(join(folder, delivered))).toBe(false);
  } finally { await chmod(root, 0o700); }
  await expectQuiet(file, before);
  // Nor while someone else holds the desktop.
  expect((await tryAcquireCuaLock('someone-else')).kind).toBe('acquired');
  expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_BUSY' });
  await releaseCuaLock('someone-else');
  expect(log).toEqual([]);
  await expectQuiet(file, before);
});
it.each([['denied', -1743], ['not yet decided', -1744]])(
  'checks Automation access before opening and stops when it is %s', async (_, code) => {
    const { draftId } = await saveDraft(fixed);
    const { file, before } = await input();
    automation = code;
    expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_PERMISSION' });
    expect(grants).toBe(0);                      // a trial never raises the system dialog
    expect(log).toEqual([]);
    await expectQuiet(file, before);
  });
it('refuses to start a run without Automation access, and does not ask for it', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  automation = -1743;
  expect(await start(file, delivered)).toEqual({ error: 'DEMO_PERMISSION' });
  trusted = false;
  expect(await start(file, delivered)).toEqual({ error: 'DEMO_PERMISSION' });
  expect(grants).toBe(0);
  expect(log).toEqual([]);
  await expectQuiet(file, before);
});
it.each([
  ['cannot bring Excel up', 'DEMO_WINDOW'],
  ['has no access to the interface', 'DEMO_PERMISSION'],
])('stops before the first step when the shell %s', async (_, error) => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = operation => operation === 'open' ? { error } : undefined;
  expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error });
  expect(log.map(row => row.op)).toEqual(['open']);   // nothing was opened, so nothing is closed
  await expectQuiet(file, before);
});
it('reads access without a prompt and asks for it only on request', async () => {
  automation = -1744;
  expect(await routes.desktopReplayAccess({}, { ...session, request: false })).toEqual({ accessibility: true, automation: 'undecided' });
  expect(grants).toBe(0);
  expect(await routes.desktopReplayAccess({}, { ...session, request: true })).toEqual({ accessibility: true, automation: 'granted' });
  expect(grants).toBe(1);
  automation = -1743;
  expect(await routes.desktopReplayAccess({}, { ...session, request: true })).toEqual({ accessibility: true, automation: 'denied' });
  automation = -600;
  expect(await routes.desktopReplayAccess({}, session)).toEqual({ accessibility: true, automation: 'not_running' });
  trusted = false;
  expect(await routes.desktopReplayAccess({}, session)).toEqual({ accessibility: false, automation: 'not_running' });
});
it('treats a reply that does not come back as lost: it stops there, asks once and still closes the copy', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  // Only the clock is replaced: the run sees its whole budget pass in one poll.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    hook = operation => {
      if (operation === 'apply' && requests('apply').length === 2) {
        expire = DESKTOP_REPLAY.stepMs;
        return 'hang';
      }
      return undefined;
    };
    expect(await trial(draftId, file)).toEqual({
      passed: false, results: [ok(1), { step: 2, verdict: 'lost' }], intercepted: 0,
    });
    expect(log.map(row => row.op)).toEqual(['open', 'check', 'apply', 'check', 'apply', 'close']);
    expect(requests('apply')).toHaveLength(2);       // the lost step is never asked again
    await expectQuiet(file, before);
    // Lost while opening: the copy may be open, so it is closed all the same.
    log.length = 0;
    hook = operation => {
      if (operation !== 'open') return undefined;
      // Excel did open the copy but the host never got that reply.
      excel('open', requests('open')[0].body);
      expire = DESKTOP_REPLAY.openMs;
      return 'hang';
    };
    expect(await trial(draftId, file)).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_LOST' });
    expect(log.map(row => row.op)).toEqual(['open', 'close']);
    await expectQuiet(file, before);
  } finally { vi.useRealTimers(); }
});
it('stops at the step Excel could not do, asks nothing after it and still closes the copy', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = (operation, body) => operation === 'apply' && (body.step as { kind?: string }).kind === 'sheet' ?
    { error: 'DEMO_FAILED' } : undefined;
  expect(await trial(draftId, file)).toEqual({
    passed: false, results: [ok(1), { step: 2, verdict: 'failed' }], intercepted: 0,
  });
  expect(log.map(row => row.op)).toEqual(['open', 'check', 'apply', 'check', 'apply', 'close']);
  expect(held.size).toBe(0);
  await expectQuiet(file, before);
});
it('retains the copy after a failed open and uncertain close', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = operation => operation === 'open' ? { error: 'DEMO_COPY_OPEN' } : undefined;
  expect(await trial(draftId, file)).toMatchObject({ passed: false, error: 'DEMO_COPY_OPEN' });
  expect(log.map(row => row.op)).toEqual(['open']);
  await expectQuiet(file, before, 1);
});
it('does not pass a trial whose copy stayed open in Excel', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file, before } = await input();
  hook = operation => operation === 'close' ? { error: 'DEMO_FAILED' } : undefined;
  // The steps ran, but a copy the user has to close by hand is not a passed trial.
  const open = await trial(draftId, file);
  expect(open).toMatchObject({ passed: false, results: [ok(1), ok(2), ok(3)], intercepted: 0, error: 'DEMO_COPY_OPEN' });
  // A file Excel still has open is not final: it is not read back either.
  expect(open).not.toHaveProperty('readback');
  expect(held.size).toBe(1);
  held.clear();
  await expectQuiet(file, before, 1);              // the folder stays: Excel still shows the file
  expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
});
it('delivers nothing of a run whose copy stayed open in Excel', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  hook = operation => operation === 'close' ? { error: 'DEMO_FAILED' } : undefined;
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const state = await finished();
  expect(state).toMatchObject({ skill, status: 'failed', step: 3,
    result: { passed: false, results: [ok(1), ok(2), ok(3)], error: 'DEMO_COPY_OPEN' } });
  // Nothing of it is delivered. That is said first, before anything about reading the file.
  expect(state).not.toHaveProperty('file');
  expect(await readdir(folder)).toEqual(['march.xlsx']);
  const journal = JSON.parse(await readFile(join(root, 'skills', skill, 'runs.json'), 'utf8'));
  expect(journal.at(-1)).toMatchObject({ skill, status: 'failed', result: { passed: false, error: 'DEMO_COPY_OPEN' } });
  expect(journal.at(-1)).not.toHaveProperty('file');
  expect(state?.result).not.toHaveProperty('readback');
  expect(held.size).toBe(1);
  held.clear();
  await expectQuiet(file, before, 1);              // the folder stays: Excel still shows the copy
});
it('stops a run on request and records it as stopped', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  let waiting = true;
  hook = operation => operation === 'apply' && requests('apply').length === 2 && waiting ? 'hang' : undefined;
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  await vi.waitFor(() => expect(requests('apply')).toHaveLength(2));
  expect(await routes.desktopReplayProgress({}, session)).toBe(2);
  expect(await routes.desktopReplayStop({}, session)).toMatchObject({ status: 'running', step: 2 });   // the step in hand
  waiting = false;
  const state = await finished();
  expect(state).toMatchObject({ status: 'stopped',
    result: { passed: false, results: [ok(1), ok(2), { step: 3, verdict: 'stopped' }] } });
  expect(state).not.toHaveProperty('file');
  expect(applied()).toEqual(['cell', 'sheet']);
  expect(await readdir(folder)).toEqual(['march.xlsx']);
  await expectQuiet(file, before);
});

const spoil: [string, (book: WorkBook) => void, string, boolean][] = [
  ['a cell no step asked for was changed', book => { book.Sheets['销售明细'].C3.v = '别处'; }, 'cell', false],
  ['amount became text', book => { book.Sheets['销售明细'].F2 = { t: 's', v: '32000' }; }, 'amount', false],
  ['a column was renamed', book => { book.Sheets['销售明细'].A1.v = '单号'; }, 'headers', false],
  ['a row went missing', book => {
    for (const column of 'ABCDEF') delete book.Sheets['销售明细'][column + '13'];
  }, 'rows', false],
  ['a sheet was added', book => {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['x']]), '新增');
  }, 'sheets', false],
  ['the text of a formula changed', book => { book.Sheets['销售明细'].G2.f = 'F2*0.5'; }, 'formula', true],
];
it.each(spoil)('delivers nothing when the saved copy shows that %s', async (_, change, problem, calculated) => {
  await enabled();
  const file = join(folder, 'march.xlsx');
  await writeFile(file, calculated ? formulas() : xlsx(quarter));
  const before = sha(await readFile(file));
  after = (operation, body) => {
    // Excel saved something else than the steps asked for.
    if (operation !== 'apply' || (body.step as DesktopReplayStep).kind !== 'copy') return undefined;
    const saved = held.get(String(body.runId))!;
    const book = XLSX.readFile(saved);
    change(book);
    XLSX.writeFile(book, saved);
    return undefined;
  };
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const state = await finished();
  expect(state).toMatchObject({ status: 'failed', result: { passed: false,
    results: [ok(1), ok(2), { step: 3, verdict: 'mismatch' }],
    readback: { passed: false, problems: expect.arrayContaining([problem]) } } });
  expect(state).not.toHaveProperty('file');
  expect(await readdir(folder)).toEqual(['march.xlsx']);
  await expectQuiet(file, before);
});
it('does not give a receipt for an edited amount saved as text and checks the numeric edit independently', async () => {
  const { draftId } = await saveDraft(untouched, [
    { kind: 'cell', sheet: '销售明细', address: 'F2', value: '56000' }, ...recorded.slice(1),
  ]);
  const { file, before } = await input();
  after = (op, body) => {
    if (op === 'apply' && (body.step as DesktopReplayStep).kind === 'copy') {
      const path = held.get(String(body.runId))!;
      const book = XLSX.readFile(path);
      book.Sheets['销售明细'].F2 = { t: 's', v: '56000' };
      XLSX.writeFile(book, path);
    }
    return undefined;
  };
  expect(await trial(draftId, file, [['56000']])).toMatchObject({ passed: false,
    readback: { problems: expect.arrayContaining(['amount']) } });
  expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  await expectQuiet(file, before);
  after = undefined;
  const result = await trial(draftId, file, [['56000']]);
  const saved = XLSX.readFile(saves.at(-1)!.file).Sheets['销售明细'];
  expect(saved.F2).toMatchObject({ t: 'n', v: 56000 });
  expect(total(saved, 12)).toBe(424000);
  expect(result.readback).toEqual(summary('销售明细', 12, total(saved, 12)));
  await expectQuiet(file, before);
});
it('refuses a text-only table without a total for trial and run', async () => {
  await enabled();
  const { draftId } = await saveDraft(fixed);
  const { file } = await input();
  const bytes = xlsx(quarter.map(row => row.map(String)));
  await writeFile(file, bytes);
  const failure = { passed: false, readback: { problems: expect.arrayContaining(['amount']) } };
  expect(await trial(draftId, file)).toMatchObject(failure);
  expect(await confirmSkillDraft(draftId)).toMatchObject({ success: false });
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  expect(await finished()).toMatchObject({ status: 'failed', result: failure });
  expect(existsSync(join(folder, delivered))).toBe(false);
  await expectQuiet(file, sha(bytes));
});
it('preserves literal spaces and uses the last numeric column without a named amount', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file } = await input();
  const book = XLSX.readFile(file);
  book.Sheets['销售明细'].A2.v = '  Order  ';
  book.Sheets['销售明细'].F1.v = 'Points';
  XLSX.writeFile(book, file);
  expect(await trial(draftId, file)).toMatchObject({ passed: true, readback: { column: 'Points', total: 400000 } });
});
it('checks unchanged formula text with a refreshed amount after an edit', async () => {
  const { draftId } = await saveDraft(fixed);
  const { file } = await input();
  const book = XLSX.readFile(file);
  book.Sheets['销售明细'].F2 = { t: 'n', f: 'E2*400', v: 32000 };
  XLSX.writeFile(book, file);
  after = (op, body) => {
    if (op !== 'apply' || (body.step as DesktopReplayStep).kind !== 'cell') return undefined;
    const path = held.get(String(body.runId))!;
    const edited = XLSX.readFile(path);
    edited.Sheets['销售明细'].F2.v = edited.Sheets['销售明细'].E2.v * 400;
    XLSX.writeFile(edited, path);
    return undefined;
  };
  expect(await trial(draftId, file)).toMatchObject({ passed: true, readback: summary('销售明细', 12, 402000) });
});
it.each(['0012', '12%', '2026-10-01', '1,200'])('preserves the literal %s on a text cell', async value => {
  const { draftId } = await saveDraft(untouched);
  const { file } = await input();
  const book = XLSX.readFile(file);
  book.Sheets['销售明细'].E2.z = '@';
  XLSX.writeFile(book, file);
  expect(await trial(draftId, file, [[value]])).toMatchObject({ passed: true });
  expect(XLSX.readFile(saves.at(-1)!.file).Sheets['销售明细'].E2).toMatchObject({ t: 's', v: value });
});
it('compares formulas by their text, so a workbook with formulas passes untouched', async () => {
  await enabled();
  const file = join(folder, 'march.xlsx');
  await writeFile(file, formulas());
  const before = sha(await readFile(file));
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  expect(await finished()).toMatchObject({ status: 'completed', file: delivered,
    result: { passed: true, readback: { passed: true, problems: [], total: 400000 } } });
  const sheet = XLSX.readFile(join(folder, delivered)).Sheets['销售明细'];
  expect(sheet.G2).toMatchObject({ f: 'F2*0.3' });
  expect(sheet.E2).toMatchObject({ t: 'n', v: 85 });
  await expectQuiet(file, before);
});
it('reads the total from the workbook it was given: one changed amount moves it', async () => {
  await enabled();
  const sum = (rows: unknown[][]) => rows.reduce((total, row) => total + Number(row[5]), 0);
  // The same skill, the same steps. Only the last amount of the input differs: 31500 becomes 51500.
  const varied = quarter.map((row, i) => i === quarter.length - 1 ? [...row.slice(0, 5), 51500] : row);
  expect([sum(quarter), sum(varied)]).toEqual([400000, 420000]);
  const run = async (rows: unknown[][], name: string) => {
    const file = join(folder, name);
    await writeFile(file, xlsx(rows));
    expect(await start(file, delivered)).toMatchObject({ status: 'running' });
    const { result } = await finished();
    const saved = XLSX.readFile(join(folder, delivered)).Sheets['销售明细'];
    const amounts = XLSX.utils.sheet_to_json<unknown[]>(saved, { header: 1 }).slice(1);
    await rm(join(folder, delivered));
    return { total: result?.readback?.total, rows: amounts.length, last: amounts.at(-1)?.[5],
      summed: amounts.reduce((total, row) => total + Number(row[5]), 0) };
  };
  expect(await run(quarter, 'as-shown.xlsx')).toEqual({ total: 400000, rows: 12, last: 31500, summed: 400000 });
  expect(await run(varied, 'one-amount-changed.xlsx')).toEqual({ total: 420000, rows: 12, last: 51500, summed: 420000 });
});
it('delivers nothing when the original itself changed while the copy was made', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  after = (operation, body) => {
    // The user saved their own workbook in the meantime.
    if (operation !== 'apply' || (body.step as DesktopReplayStep).kind !== 'copy') return undefined;
    const book = XLSX.readFile(file);
    book.Sheets['销售明细'].C3.v = '别处';
    XLSX.writeFile(book, file);
    return undefined;
  };
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const state = await finished();
  expect(state).toMatchObject({ status: 'failed', result: { passed: false,
    results: [ok(1), ok(2), { step: 3, verdict: 'mismatch' }], readback: { passed: false, problems: ['original'] } } });
  expect(state).not.toHaveProperty('file');
  expect(await readdir(folder)).toEqual(['march.xlsx']);
  expect(sha(await readFile(file))).not.toBe(before);
});
it('requires the matching trial record even after installation', async () => {
  const { input } = await enabled();
  const path = join(root, 'skills', skill, 'version.json');
  const version = JSON.parse(await readFile(path, 'utf8'));
  delete version.trial;
  await writeFile(path, JSON.stringify(version));
  expect(await start(input, delivered)).toEqual({ error: 'DEMO_CHANGED' });
  expect(log).toEqual([]);
});
it('refuses to enable or run a draft that has not been tried', async () => {
  const { draftId, draft, readiness, name } = await saveDraft(fixed);
  expect(readiness).toEqual({ missing: [], trialReady: true });
  expect(demoReadiness(draft).trialReady).toBe(true);
  expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  const { file } = await input('march.xlsx');
  expect(await routes.desktopReplayRun({}, { ...session, skill: name, workbook: file, outputName: delivered }))
    .toEqual({ error: 'DEMO_CHANGED' });
  expect(log).toEqual([]);
});
it('refuses to enable after a trial that stopped', async () => {
  const { draftId, name } = await saveDraft(fixed);
  const { file } = await input();
  hook = operation => operation === 'check' && requests('check').length === 2 ? { error: 'DEMO_WINDOW' } : undefined;
  expect((await trial(draftId, file)).passed).toBe(false);
  expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  expect(await readdir(join(root, 'skills'))).not.toContain(name);
});
it('refuses to enable after the draft was edited, until it is tried again', async () => {
  const { draftId, draft } = await saveDraft(fixed);
  const { file } = await input();
  expect((await trial(draftId, file)).passed).toBe(true);
  const edited = await demoRoutes.demoUpdate({ getUserBrowserLinks: () => { throw new Error('web invoked'); } },
    { ...session, draftId, draft: { ...draft, success: 'A new wording of the result' } }) as { draft: DemoDraft };
  expect(edited.draft.revision).toBe(2);
  expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
  expect((await trial(draftId, file)).passed).toBe(true);
  expect(await confirmSkillDraft(draftId)).toMatchObject({ success: true });
});
it('refuses to run an enabled skill whose installed steps changed', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  const steps = join(root, 'skills', skill, 'steps.json');
  const installed = JSON.parse(await readFile(steps, 'utf8')) as DemoDraft;
  installed.steps[0].value!.candidate = '99';
  await writeFile(steps, JSON.stringify(installed));
  expect(await start(file, delivered)).toEqual({ error: 'DEMO_CHANGED' });
  expect(log).toEqual([]);
  const listed = (await routes.desktopReplaySkills({}, session) as DemoSkill[]).find(row => row.id === skill);
  expect(listed?.draft).toBeUndefined();
  await expectQuiet(file, before);
});
it.each([
  ['leaves the text of a cell to be chosen', undefined, recorded, [{ source: expect.any(String) }]],
  ['does not end by saving the copy', fixed, recorded.slice(0, 2), [{ success: true }, { copy: true }]],
  ['saves the copy before other steps', fixed, [recorded[2], ...recorded.slice(0, 2)], [{ copy: true }]],
  ['has a cell whose text starts with =', fixed, [{ ...recorded[0], value: '=85' }, ...recorded.slice(1)], [{ formula: 1 }]],
])('tells which condition is missing when the draft %s', async (_, edit, steps, missing) => {
  const { draftId, readiness } = await saveDraft(edit, steps);
  expect(readiness).toEqual({ missing, trialReady: false });
  expect(await trial(draftId, 'never-read.xlsx')).toEqual({
    passed: false, results: [], intercepted: 0, error: 'DEMO_NOT_READY',
  });
  expect(log).toEqual([]);
});
it('stops a manual run before opening when Excel already has the result file name open', async () => {
  await enabled();
  const { file, before } = await input('march.xlsx');
  names.add(delivered);
  expect(await start(file, delivered)).toMatchObject({ status: 'running' });
  const state = await finished();
  expect(state).toMatchObject({ status: 'failed', result: { passed: false, results: [], intercepted: 0, error: 'DEMO_NAME_TAKEN' } });
  expect(state).not.toHaveProperty('file');
  expect(requests('open')[0]?.body).toMatchObject({ outputName: delivered });
  expect(applied()).toEqual([]);
  expect(await readdir(folder)).toEqual(['march.xlsx']);
  await expectQuiet(file, before);
});
