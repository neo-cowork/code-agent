// One engine for trials and manual runs of learned Excel steps. Both only ever
// touch a copy Neo made: the original is hashed before and after, the copy is
// identified again before every step, and nothing is ever sent twice.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, readFile, readdir, rm, stat } from 'fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import {
  APPLE_EVENTS_PERMISSION_HELD_CHECK_MS,
  APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS,
  ENV_ASSIST_BRIDGE_TIMEOUT_MS,
} from '../../../shared/constants/envAssist';
import { DESKTOP_REPLAY, DEMO_OBSERVATION } from '../../../shared/constants/timeouts';
import {
  DESKTOP_CELL_TEXT_MAX, isFormulaText, type DesktopAccess, type DesktopReadback, type DesktopReadbackProblem,
  type DesktopReplayStep,
} from '../../../shared/contract/desktopDemo';
import { demoReadiness, type DemoDraft, type DemoTrial, type TrialStep } from '../../../shared/contract/demoDraft';
import type { DemoRunState, DemoSkill } from '../../../shared/contract/demoRun';
import { getUserConfigDir } from '../../config/configPaths';
import { releaseCuaLock, tryAcquireCuaLock } from '../../mcp/cuaSessionLock';
import {
  resolveShellBridgeClientFromEnv, type ShellBridgeClient,
} from '../../permissions/envAssist/shellBridge/client';
import { createLogger } from '../infra/logger';
import { installedDesktopDemos, snapshot, type DemoJournal } from './demoJournal';
import { demoInputs } from './demoTrial';

const logger = createLogger('DesktopReplay');
const excel = 'com.microsoft.Excel';

type Code = NonNullable<DemoTrial['error']>;
type Verdict = TrialStep['verdict'];
// DEMO_REFUSED, DEMO_FAILED and DEMO_EXPIRED are the shell's own answers, codes for no condition of the workbook.
type Reason = Code | Verdict | 'DEMO_REFUSED' | 'DEMO_FAILED' | 'DEMO_EXPIRED';
type Operation = 'open' | 'check' | 'apply' | 'close';
type Answer = { ok: true; dirty?: boolean } | { error: Reason };

// Why a step stopped, shown on the row of that step. Before the first step the reason stands alone.
const verdicts: Partial<Record<Reason, Verdict>> = {
  DEMO_WINDOW: 'window', DEMO_NAME_TAKEN: 'nameTaken', DEMO_UNIDENTIFIED: 'unidentified',
  DEMO_TOUCHED: 'touched', DEMO_PERMISSION: 'permission', DEMO_LOST: 'lost', DEMO_EXPIRED: 'lost',
  DEMO_UNAVAILABLE: 'lost', DEMO_BUSY: 'lost', DEMO_FILE: 'unidentified',
  DEMO_FAILED: 'failed', DEMO_REFUSED: 'failed',
};

const refused = z.enum(['DEMO_PERMISSION', 'DEMO_BUSY', 'DEMO_FILE', 'DEMO_NAME_TAKEN', 'DEMO_WINDOW',
  'DEMO_UNIDENTIFIED', 'DEMO_TOUCHED', 'DEMO_REFUSED', 'DEMO_FAILED', 'DEMO_LOST', 'DEMO_EXPIRED']);
const answer = z.object({ ok: z.literal(true), dirty: z.boolean().optional() });

// Control characters never belong in a sheet name, a file name or cell text.
const hasControl = (text: string) => [...text].some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));
const forbidden = '/\\:*?[]';

const sheet = z.string().min(1).max(31).refine(name => !hasControl(name) && ![...forbidden].some(c => name.includes(c)));
const address = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/).refine(value => {
  const column = [...value.replace(/[0-9]/g, '')].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0);
  return column <= 16384 && Number(value.replace(/[A-Z]/g, '')) <= 1_048_576;
});
const literal = z.string().min(1).max(DESKTOP_CELL_TEXT_MAX).refine(text => !isFormulaText(text) && !hasControl(text));
const planned = z.array(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cell'), sheet, address, value: literal }),
  z.object({ kind: z.literal('sheet'), sheet }),
  z.object({ kind: z.literal('copy') }),
]));

let bridge: ShellBridgeClient | null | undefined;
function client() {
  if (bridge === undefined) bridge = resolveShellBridgeClientFromEnv();
  if (!bridge) throw new Error('DEMO_UNAVAILABLE');
  return bridge;
}

function code(error: unknown): Code {
  return error instanceof Error && /^DEMO_[A-Z_]+$/.test(error.message) ? error.message as Code : 'DEMO_UNAVAILABLE';
}

// One request, one answer. The host never asks again: a reply that does not
// arrive in time is lost, and the run stops where it stands.
async function ask(operation: Operation, payload: Record<string, unknown>, budget: number): Promise<Answer> {
  let ticket: string | undefined;
  try {
    const sent = await client().post<{ ticket?: unknown; error?: unknown }>(
      '/v1/demo/' + operation, payload, ENV_ASSIST_BRIDGE_TIMEOUT_MS);
    if (typeof sent?.error === 'string') return { error: refused.safeParse(sent.error).data ?? 'DEMO_UNAVAILABLE' };
    if (typeof sent?.ticket !== 'string') return { error: 'DEMO_LOST' };
    ticket = sent.ticket;
    const until = Date.now() + budget;
    do {
      await new Promise(resolve => setTimeout(resolve, DESKTOP_REPLAY.replyMs));
      const result = await client().post<{ waiting?: unknown; error?: unknown }>('/v1/demo/result', { ticket });
      if (typeof result?.error === 'string') return { error: refused.safeParse(result.error).data ?? 'DEMO_UNAVAILABLE' };
      if (!result?.waiting) return answer.safeParse(result).success ? result as Answer : { error: 'DEMO_UNAVAILABLE' };
    } while (Date.now() < until);
  } catch (error) {
    // A request the shell refused was never queued. Anything else may have been done.
    const rejected = typeof (error as { bridgeError?: unknown } | null)?.bridgeError === 'string';
    logger.warn('desktop_replay:no_answer', { operation, rejected, ticket: !!ticket });
    return { error: ticket || !rejected ? 'DEMO_LOST' : 'DEMO_UNAVAILABLE' };
  }
  return { error: 'DEMO_LOST' };
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Excel replaces a file while it saves. A copy that cannot be read again is not identified.
async function hash(path: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return sha256(await readFile(path));
    } catch (error) {
      if (attempt === 25) throw new Error('DEMO_FILE', { cause: error });
      await new Promise(resolve => setTimeout(resolve, DEMO_OBSERVATION.refreshMs));
    }
  }
}

function stopped(done: number, step: number, reason: Reason): DemoTrial {
  const results: TrialStep[] = Array.from({ length: done }, (_, i) => ({ step: i + 1, verdict: 'ok' }));
  if (!step) return { passed: false, results, intercepted: 0, error: reason as Code };
  // A code names what the shell answered; a verdict names what the engine itself found.
  results.push({ step, verdict: verdicts[reason] ?? reason as Verdict });
  return { passed: false, results, intercepted: 0 };
}

// Targets come from the host's own record of the demonstration. Only the text comes from the user.
function plan(draft: DemoDraft, values: unknown): DesktopReplayStep[] {
  const given: unknown[] = Array.isArray(values) ? values : [];
  const inputs = demoInputs(draft, given as string[][]);
  const parsed = planned.safeParse(draft.steps.map((row, i) => {
    const target = row.desktopTarget;
    const name = target && 'sheet' in target ? target.sheet : '';
    const text = Array.isArray(inputs[i]) ? inputs[i][0] : '';
    if (row.kind === 'copy') return { kind: 'copy' };
    if (row.kind === 'sheet') return { kind: 'sheet', sheet: name };
    return { kind: 'cell', sheet: name, address: target && 'address' in target ? target.address : '', value: text };
  }));
  if (parsed.success) return parsed.data;
  // In a complete draft only the text of this run can be wrong.
  throw new Error(demoReadiness(draft).missing.length ? 'DEMO_NOT_READY' : 'DEMO_VALUES');
}

const editsOf = (steps: DesktopReplayStep[]) => Object.fromEntries(steps.flatMap(step =>
  step.kind === 'cell' ? [[step.sheet + '!' + step.address, step.value]] : []));

async function regular(workbook: unknown): Promise<string> {
  // Only a full path names a file: a relative one would depend on where Neo happens to run.
  if (typeof workbook !== 'string' || !isAbsolute(workbook) || workbook.length > 4096 || hasControl(workbook) ||
      workbook.includes('\\') || !/\.xlsx$/i.test(workbook)) throw new Error('DEMO_FILE');
  if (!(await lstat(workbook).catch(() => undefined))?.isFile()) throw new Error('DEMO_FILE');
  return workbook;
}

const reserved = '\\:*?"<>|';

// The interface knows conversation files by name. A full path is a file the
// user picked in a dialog; nothing else names a file outside the folder.
async function resolve(session: string, workbook: unknown): Promise<string> {
  const bare = typeof workbook === 'string' && workbook === basename(workbook) &&
    !workbook.startsWith('.') && workbook.length <= 255;
  if (!bare) return regular(workbook);
  const folder = await conversation(session);
  // A name on its own is a file of the conversation folder, never of wherever Neo runs.
  if (!folder) throw new Error('DEMO_FILE');
  return regular(join(folder, workbook));
}

function outputName(name: unknown): string | undefined {
  return typeof name === 'string' && name.length <= 180 && name !== '' && name === basename(name) &&
    !name.startsWith('.') && !hasControl(name) && ![...reserved].some(c => name.includes(c)) &&
    /\.xlsx$/i.test(name) ? name : undefined;
}

async function conversation(session: string): Promise<string> {
  const { getSessionManager } = await import('../infra/sessionManager');
  return (await getSessionManager().getSession(session, 1))?.workingDirectory ?? '';
}

// Explain first, then request. Only an undecided target may raise the system dialog.
// A refusal is never asked twice, and Excel has to be running before it can be asked.
async function access(request: boolean): Promise<DesktopAccess> {
  const result: DesktopAccess = { accessibility: false, automation: 'unavailable' };
  try {
    result.accessibility = (await client().post<{ trusted?: unknown }>('/v1/passive/accessibility')).trusted === true;
    const probe = async (): Promise<DesktopAccess['automation']> => {
      const { code } = await client().post<{ code: number }>('/v1/passive/automation',
        { targetBundleId: excel }, APPLE_EVENTS_PERMISSION_HELD_CHECK_MS);
      return code === 0 ? 'granted' : code === -1743 ? 'denied' : code === -600 ? 'not_running' : 'undecided';
    };
    result.automation = await probe();
    if (request && result.automation === 'undecided') {
      await client().post('/v1/grant/automation', { targetBundleId: excel }, APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
      result.automation = await probe();
    }
  } catch {
    logger.warn('desktop_replay:access_unavailable');
    result.automation = 'unavailable';
  }
  return result;
}

type Literal = { kind: 'value'; v: unknown } | { kind: 'formula'; text: string };
type Table = { header: string[]; rows: unknown[][]; cells: Map<string, Literal> };
type Utils = typeof import('xlsx').utils;

// Cells as they are stored. A row that only carries formatting is not a row.
function table(worksheet: Record<string, unknown>, utils: Utils): Table {
  const range = utils.decode_range(String(worksheet['!ref'] ?? 'A1'));
  const cells = new Map<string, Literal>();
  const grid: unknown[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: unknown[] = [];
    let filled = false;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cellAddress = utils.encode_cell({ r, c });
      const cell = worksheet[cellAddress] as { v?: unknown; f?: unknown } | undefined;
      row.push(cell?.v);
      // A formula is compared by its text, also when the file carries no result for it.
      if (cell?.f !== undefined) {
        filled = true;
        const formula = typeof cell.f === 'string' ? cell.f : JSON.stringify(cell.f);
        cells.set(cellAddress, { kind: 'formula', text: formula.replace(/^=/, '').replace(/\s+/g, '') });
      } else if (cell?.v !== undefined && cell.v !== '') {
        filled = true;
        cells.set(cellAddress, { kind: 'value', v: cell.v });
      }
    }
    if (filled) grid.push(row);
  }
  const header = (grid[0] ?? []).map(value => value === undefined ? '' : String(value));
  while (header[header.length - 1] === '') header.pop();
  return { header, rows: grid.slice(1), cells };
}

// The text a user typed next to what Excel kept of it: "85" is the number 85.
function same(actual: Literal | undefined, expected: { kind: 'value'; v: unknown }): boolean {
  if (!actual || actual.kind === 'formula') return false;
  if (typeof actual.v === 'number') return actual.v === Number(expected.v);
  if (typeof actual.v === 'boolean') return String(actual.v) === String(expected.v).trim().toLowerCase();
  return String(actual.v) === String(expected.v).trim();
}

// The amount column is named by its header. Without such a name it is the last numeric column.
function amounts({ header, rows }: Table): { column: string; total: number } | undefined {
  const numeric: number[] = [];
  header.forEach((_, c) => {
    const values = rows.map(row => row[c]).filter(v => v !== undefined && v !== '');
    if (values.length > 0 && values.every(v => typeof v === 'number')) numeric.push(c);
  });
  if (!numeric.length) return undefined;
  const column = numeric.find(c => /金额|销售额|amount|revenue|total/i.test(header[c])) ?? numeric[numeric.length - 1];
  return { column: header[column], total: rows.reduce((sum, row) => sum + (Number(row[column]) || 0), 0) };
}

// Read the saved copy and compare it with the input plus the requested edits.
async function readback(input: Buffer, saved: Buffer, edits: Record<string, string>): Promise<DesktopReadback> {
  const result: DesktopReadback = { passed: false, sheet: '', headers: [], rows: 0, problems: [] };
  // A missing row is one finding, however many cells it carried.
  const note = (problem: DesktopReadbackProblem) => {
    if (!result.problems.includes(problem)) result.problems.push(problem);
  };
  try {
    const { read, utils } = await import('xlsx');
    const before = read(input, { type: 'buffer' });
    const after = read(saved, { type: 'buffer' });
    if (!before.SheetNames.length || JSON.stringify(before.SheetNames) !== JSON.stringify(after.SheetNames)) note('sheets');
    let reported = false;
    for (const name of before.SheetNames) {
      const was = table(before.Sheets[name] as Record<string, unknown>, utils);
      const now = table(after.Sheets[name] ?? {}, utils);
      const amount = amounts(now);
      // The summary describes the first sheet that has an amount column.
      if (amount && !reported) {
        reported = true;
        Object.assign(result, { sheet: name, headers: now.header, rows: now.rows.length }, amount);
      }
      if (JSON.stringify(was.header) !== JSON.stringify(now.header)) note('headers');
      if (was.rows.length !== now.rows.length) note('rows');
      // What the saved file has to show: every cell of the input, with the requested text in place.
      const expected = new Map(was.cells);
      for (const [cell, text] of Object.entries(edits)) {
        if (cell.startsWith(name + '!')) expected.set(cell.slice(name.length + 1), { kind: 'value', v: text });
      }
      for (const [cell, wanted] of expected) {
        const actual = now.cells.get(cell);
        // A formula is compared by its text, a value by what Excel keeps of the text.
        const differs = wanted.kind === 'formula' ? actual?.kind !== 'formula' || actual.text !== wanted.text :
          !same(actual, wanted);
        if (differs) note(wanted.kind === 'formula' ? 'formula' : 'cell');
      }
      for (const cell of now.cells.keys()) {
        if (!expected.has(cell)) note('cell');
      }
    }
  } catch {
    note('file');
  }
  result.passed = result.problems.length === 0;
  return result;
}

type Job = { session: string; stop: boolean; step: number; journal?: DemoJournal };
// The journal of a running skill, for state(). A trial keeps no journal.
let running: DemoJournal | undefined;
type Delivery = { path: string; name: string };
type Attempt = {
  runId: string; lock: string; copy: string; folder: string; expected: string;
  sent: boolean; closed: boolean; trial: DemoTrial; file?: string;
};
let active: Job | undefined;
let starting = false;
const latest = new Map<string, DemoRunState>();

async function attempt(job: Job, workbook: string, input: Buffer, steps: DesktopReplayStep[],
  deliver: Delivery | undefined, progress: (step: number) => void): Promise<Attempt> {
  const state: Attempt = { runId: randomUUID(), lock: '', copy: '', folder: '', expected: '',
    sent: false, closed: true, trial: { passed: false, results: [], intercepted: 0 } };
  const halt = (done: number, step: number, reason: Reason) => {
    state.trial = stopped(done, step, reason);
    return state;
  };
  try {
    // Isolation is a copy in a folder only Neo writes to, under a name no other workbook has.
    state.lock = 'excel-replay:' + randomUUID();
    if ((await tryAcquireCuaLock(state.lock)).kind !== 'acquired') return halt(0, 0, 'DEMO_BUSY');
    state.folder = await mkdtemp(join(getUserConfigDir(), 'excel-replay-'));
    state.copy = join(state.folder, 'neo-' + state.runId + '.xlsx');
    await copyFile(workbook, state.copy, constants.COPYFILE_EXCL);
    state.expected = sha256(await readFile(state.copy));
    if (state.expected !== sha256(input) || basename(state.copy) === basename(workbook)) return halt(0, 0, 'DEMO_UNSAFE');
    const opened = await ask('open', { runId: state.runId, path: state.copy }, DESKTOP_REPLAY.openMs);
    // A refusal opened nothing. A lost reply may have: only then is there something to close.
    state.sent = !('error' in opened) || opened.error === 'DEMO_LOST' || opened.error === 'DEMO_UNAVAILABLE';
    if ('error' in opened) return halt(0, 0, opened.error);
    for (const [index, step] of steps.entries()) {
      const n = index + 1;
      if (job.stop) return halt(n - 1, n, 'stopped');
      progress(n);
      // Identify the copy again before acting on it: the window, the open workbook and its bytes.
      const check = await ask('check', { runId: state.runId }, DESKTOP_REPLAY.checkMs);
      if ('error' in check) return halt(n - 1, n, check.error);
      const bytes = await hash(state.copy).catch(() => undefined);
      if (check.dirty) return halt(n - 1, n, 'touched');
      if (bytes === undefined) return halt(n - 1, n, 'unidentified');
      if (bytes !== state.expected) return halt(n - 1, n, 'touched');
      const applied = await ask('apply', { runId: state.runId, step }, DESKTOP_REPLAY.stepMs);
      if ('error' in applied) return halt(n - 1, n, applied.error);
      state.expected = await hash(state.copy);
      state.trial.results.push({ step: n, verdict: 'ok' });
    }
    state.trial.passed = true;
  } catch (error) {
    const done = state.sent ? state.trial.results.length : 0;
    return halt(done, state.sent ? done + 1 : 0, code(error));
  } finally {
    // Always close the copy, whether it passed, stopped or lost its reply.
    if (state.sent) {
      const closing = await ask('close', { runId: state.runId }, DESKTOP_REPLAY.closeMs);
      state.closed = !('error' in closing) || closing.error === 'DEMO_EXPIRED';
      if ('error' in closing && !state.closed) logger.warn('desktop_replay:copy_left_open', { code: closing.error });
    }
    if (state.lock) await releaseCuaLock(state.lock);
  }
  if (!state.trial.passed) return state;
  // A copy Excel still has open can still change: nothing of it is read or delivered.
  if (!state.closed) return halt(steps.length, 0, 'DEMO_COPY_OPEN');
  // Read the saved bytes, then decide. Nothing is delivered before this passes.
  const saved = await readFile(state.copy).catch(() => undefined);
  const original = await readFile(workbook).catch(() => undefined);
  state.trial.readback = saved ? await readback(input, saved, editsOf(steps)) :
    { passed: false, sheet: '', headers: [], rows: 0, problems: ['file'] };
  // The original has to be as it was: the result is only good for the workbook that went in.
  if (!original || sha256(original) !== sha256(input)) {
    state.trial.readback.problems.push('original');
    state.trial.readback.passed = false;
  }
  const last = state.trial.results[state.trial.results.length - 1];
  if (!state.trial.readback.passed) {
    state.trial.passed = false;
    // The check belongs to the last step, the one that saved the copy.
    state.trial.results[state.trial.results.length - 1] = { step: last.step, verdict: 'mismatch' };
  } else if (deliver) {
    try {
      await copyFile(state.copy, deliver.path, constants.COPYFILE_EXCL);
      state.file = deliver.name;
    } catch (error) {
      state.trial.passed = false;
      state.trial.results[state.trial.results.length - 1] = { step: last.step,
        verdict: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'nameTaken' : 'failed' };
    }
  }
  return state;
}

// A copy Neo could not close stays open in Excel: the user has to close it, so nothing passes.
const settled = (run: Attempt): DemoTrial => run.closed ? run.trial :
  { ...run.trial, passed: false, error: run.trial.error ?? 'DEMO_COPY_OPEN' };

function permitted(permission: DesktopAccess): Code | undefined {
  if (!permission.accessibility || permission.automation === 'denied' || permission.automation === 'undecided') {
    return 'DEMO_PERMISSION';
  }
  return permission.automation === 'unavailable' ? 'DEMO_UNAVAILABLE' : undefined;
}

export const desktopReplay = {
  access,

  progress(session: string) {
    return active?.session === session ? active.step : 0;
  },

  async stop(session: string): Promise<DemoRunState | undefined> {
    if (active?.session === session) {
      active.stop = true;
      // Seen before the step that is running now has answered.
      if (running) running.entry.status = 'stopped';
    }
    return this.state(session);
  },

  state(session: string): DemoRunState | undefined {
    const entry = active?.session === session ? running?.entry : undefined;
    return entry ? snapshot(entry, true) : latest.get(session);
  },

  // xlsx files already in the conversation folder. Names only: no path crosses to the renderer.
  async workbooks(session: string): Promise<string[]> {
    const folder = await conversation(session);
    const entries = folder ? await readdir(folder, { withFileTypes: true }).catch(() => []) : [];
    return entries.filter(entry => entry.isFile() && /\.xlsx$/i.test(entry.name) && !/^[.~]/.test(entry.name))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b));
  },

  async skills(session: string): Promise<DemoSkill[]> {
    const folder = await conversation(session);
    if (!folder) return [];
    const state = latest.get(session);
    return (await installedDesktopDemos(folder).catch(() => [])).map(({ skill }) => {
      if (state?.skill === skill.id && state.started >= (skill.last?.started ?? 0)) skill.last = state;
      return skill;
    });
  },

  async trial(session: string, draft: DemoDraft, values: unknown, workbook: unknown): Promise<DemoTrial> {
    const refuse = (error: Code): DemoTrial => ({ passed: false, results: [], intercepted: 0, error });
    if (!draft.desktopSource) return refuse('DEMO_NOT_READY');
    if (active || starting) return refuse('DEMO_BUSY');
    starting = true;
    const job: Job = { session, stop: false, step: 0 };
    try {
      const steps = plan(draft, values);
      const input = await resolve(session, workbook);
      const permission = await access(false);
      const denied = permitted(permission);
      if (denied) return refuse(denied);
      active = job;
      const run = await attempt(job, input, await readFile(input), steps, undefined, step => { job.step = step; });
      if (run.closed && run.folder) await rm(run.folder, { recursive: true, force: true });
      return settled(run);
    } catch (error) {
      return refuse(code(error));
    } finally {
      starting = false;
      if (active === job) active = undefined;
    }
  },

  // Starts and answers at once. The caller follows the run through state().
  async start(session: string, input: { skill?: unknown; values?: unknown; workbook?: unknown; outputName?: unknown }):
    Promise<DemoRunState | { error: Code }> {
    const error = (code: Code) => ({ error: code });
    if (active || starting || typeof input.skill !== 'string') return error('DEMO_BUSY');
    starting = true;
    try {
      const folder = await conversation(session);
      if (!folder) return error('DEMO_UNAVAILABLE');
      // Only the version that was enabled may run: installed steps that changed no longer match.
      const [installed] = await installedDesktopDemos(folder, input.skill);
      if (!installed?.skill.draft) return error('DEMO_CHANGED');
      const { journal } = installed;
      const steps = plan(installed.skill.draft, input.values);
      const workbook = await resolve(session, input.workbook);
      const name = outputName(input.outputName);
      if (!name) return error('DEMO_VALUES');
      // A name that is taken at the start is never tried.
      if (await stat(join(folder, name)).then(() => true, () => false)) return error('DEMO_NAME_TAKEN');
      const permission = await access(false);
      const denied = permitted(permission);
      if (denied) return error(denied);
      const job: Job = { session, stop: false, step: 0 };
      active = job;
      running = journal;
      try {
        await journal.save();
      } catch {
        active = running = undefined;
        return error('DEMO_UNAVAILABLE');
      }
      void this.run(job, journal, workbook, steps, { path: join(folder, name), name });
      return snapshot(journal.entry, true);
    } catch (failure) {
      return error(code(failure));
    } finally {
      starting = false;
    }
  },

  // Runs on its own. The caller follows it through state() until it answers with a final status.
  async run(job: Job, journal: DemoJournal, workbook: string, steps: DesktopReplayStep[], deliver: Delivery): Promise<void> {
    const { entry } = journal;
    try {
      const run = await attempt(job, workbook, await readFile(workbook), steps, deliver,
        step => { entry.step = job.step = step; });
      entry.result = settled(run);
      if (run.file) entry.file = run.file;
      if (entry.status === 'running') entry.status = entry.result.passed ? 'completed' : 'failed';
      if (run.closed && run.folder) await rm(run.folder, { recursive: true, force: true });
    } catch (failure) {
      logger.warn('desktop_replay:run_failed', { code: code(failure) });
      entry.result ??= { passed: false, results: [], intercepted: 0, error: 'DEMO_UNAVAILABLE' };
      if (entry.status === 'running') entry.status = 'failed';
    } finally {
      // The record is written before the result is published: a state that says
      // the run ended always has the end on disk.
      await journal.save().catch(() => logger.warn('desktop_replay:result_not_saved'));
      if (active === job) active = running = undefined;
      latest.set(job.session, snapshot(entry));
    }
  },
};
