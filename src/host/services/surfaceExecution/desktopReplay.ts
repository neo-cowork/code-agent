// One engine for trials and manual runs of learned Excel steps. Both only ever
// touch a copy Neo made: the original is hashed before and after, the copy is
// identified again before every step, and nothing is ever sent twice.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises';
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
import { CUA_LOCK_TTL_MS, releaseCuaLock, tryAcquireCuaLock } from '../../mcp/cuaSessionLock';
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
  'DEMO_COPY_OPEN', 'DEMO_UNIDENTIFIED', 'DEMO_TOUCHED', 'DEMO_REFUSED', 'DEMO_FAILED', 'DEMO_LOST', 'DEMO_EXPIRED']);
const answer = z.object({ ok: z.literal(true), dirty: z.boolean().optional() });

// Control characters never belong in a sheet name, a file name or cell text.
const hasControl = (text: string) => [...text].some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));
const forbidden = '/\\:*?[]';

const sheet = z.string().min(1).max(31).refine(name => !hasControl(name) && ![...forbidden].some(c => name.includes(c)));
const address = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/).refine(value => {
  const column = [...value.replace(/[0-9]/g, '')].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0);
  return column <= 16384 && Number(value.replace(/[A-Z]/g, '')) <= 1_048_576;
});
const literal = z.string().min(1).max(DESKTOP_CELL_TEXT_MAX).refine(text => !!text.trim() && !isFormulaText(text.trimStart()) && !hasControl(text));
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

function warn(stage: string, error: unknown) {
  const value = (error as NodeJS.ErrnoException | undefined)?.code;
  logger.warn('desktop_replay:failure', { stage, code: value && /^E[A-Z_]+$/.test(value) ? value : 'unknown' });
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
async function readCopy(path: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readFile(path);
    } catch (error) {
      if (attempt === 25) {
        warn('hash', error);
        throw new Error('DEMO_FILE', { cause: error });
      }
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
    if (row.kind !== 'cell') throw new Error('DEMO_NOT_READY');
    return { kind: 'cell', sheet: name, address: target && 'address' in target ? target.address : '', value: text };
  }));
  if (parsed.success) return parsed.data;
  // In a complete draft only the text of this run can be wrong.
  throw new Error(demoReadiness(draft).missing.length ? 'DEMO_NOT_READY' : 'DEMO_VALUES');
}

// A renamed macro workbook or an arbitrary file must never reach Excel.
async function readInput(path: string) {
  try {
    const bytes = await readFile(path);
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(bytes);
    const types = await zip.file('[Content_Types].xml')?.async('string');
    if (!types?.includes('spreadsheetml.sheet.main+xml') || /<Override\b[^>]*(?:macroEnabled|vbaProject|macrosheet)/i.test(types) ||
        Object.keys(zip.files).some(name => /vbaProject|macrosheets|workbook\.bin$/i.test(name))) throw new Error('DEMO_FILE');
    return bytes;
  } catch (error) {
    warn('input', error);
    throw new Error('DEMO_FILE', { cause: error });
  }
}

async function regular(workbook: unknown): Promise<string> {
  // Only a full path names a file: a relative one would depend on where Neo happens to run.
  if (typeof workbook !== 'string' || !isAbsolute(workbook) || workbook.length > 4096 || hasControl(workbook) ||
      workbook.includes('\\') || !/\.xlsx$/i.test(workbook)) throw new Error('DEMO_FILE');
  if (!(await lstat(workbook).catch(error => { warn('file', error); return undefined; }))?.isFile()) throw new Error('DEMO_FILE');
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
  let stage = 'accessibility';
  try {
    result.accessibility = (await client().post<{ trusted?: unknown }>('/v1/passive/accessibility')).trusted === true;
    const probe = async (): Promise<DesktopAccess['automation']> => {
      stage = 'automation';
      const { code } = await client().post<{ code: number }>('/v1/passive/automation',
        { targetBundleId: excel }, APPLE_EVENTS_PERMISSION_HELD_CHECK_MS);
      return code === 0 ? 'granted' : code === -1743 ? 'denied' : code === -600 ? 'not_running' : 'undecided';
    };
    result.automation = await probe();
    if (request && result.automation === 'undecided') {
      stage = 'grant';
      await client().post('/v1/grant/automation', { targetBundleId: excel }, APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS);
      result.automation = await probe();
    }
  } catch (error) {
    const failure = (error as { bridgeFailure?: unknown } | null)?.bridgeFailure;
    logger.warn('desktop_replay:access_unavailable', { stage,
      reason: failure === 'timeout' || failure === 'unreachable' ? failure : 'refused' });
    result.automation = 'unavailable';
  }
  return result;
}

type Cell = import('xlsx').CellObject;
type Utils = typeof import('xlsx').utils;
type Table = { header: string[]; rows: Map<number, Map<number, unknown>>; cells: Map<string, Cell> };

// Work from populated addresses, never an untrusted rectangular !ref range.
function table(sheet: import('xlsx').WorkSheet, utils: Utils): Table {
  const rows: Table['rows'] = new Map();
  const cells = new Map<string, Cell>();
  let first = Infinity;
  for (const key of Object.keys(sheet)) {
    const cell = sheet[key] as Cell;
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(key) || (cell.v === undefined && cell.f === undefined)) continue;
    const { r, c } = utils.decode_cell(key);
    const row = rows.get(r) ?? new Map<number, unknown>();
    row.set(c, cell.t === 'e' ? null : cell.v);
    rows.set(r, row);
    cells.set(key, cell);
    first = Math.min(first, r);
  }
  const header: string[] = [];
  for (const [column, value] of rows.get(first) ?? []) header[column] = String(value ?? '');
  rows.delete(first);
  return { header, rows, cells };
}

// Resolve the column against the expected data first. Never substitute a
// different column when the saved workbook lost a number.
function amounts({ header, rows }: Table) {
  const totals = new Map<number, number>();
  for (const row of rows.values()) {
    for (const [col, value] of row) {
      if (!header[col]?.trim() || value === undefined || value === '') continue;
      totals.set(col, (totals.get(col) ?? 0) + (typeof value === 'number' ? value : NaN));
    }
  }
  const numeric = [...totals.keys()].filter(col => Number.isFinite(totals.get(col))).sort((a, b) => a - b);
  const named = numeric.find(col => /金额|销售额|amount|revenue|total/i.test(header[col]));
  const index = named ?? numeric.at(-1);
  if (index === undefined) return;
  return { index, named: named !== undefined, column: header[index], total: totals.get(index) };
}

async function readback(input: Buffer, saved: Buffer, steps: DesktopReplayStep[]): Promise<DesktopReadback> {
  const result: DesktopReadback = { passed: false, sheet: '', headers: [], rows: 0, problems: [] };
  const note = (problem: DesktopReadbackProblem) => {
    if (!result.problems.includes(problem)) result.problems.push(problem);
  };
  try {
    const { read, utils } = await import('xlsx');
    const before = read(input, { type: 'buffer', sheetStubs: true, cellNF: true });
    const after = read(saved, { type: 'buffer', sheetStubs: true });
    if (JSON.stringify(before.SheetNames) !== JSON.stringify(after.SheetNames)) note('sheets');
    // Only requested edits may change a type. All other literal values,
    // including whitespace, and all formula text are compared exactly.
    for (const step of steps) {
      if (step.kind === 'copy') continue;
      if (!before.SheetNames.includes(step.sheet)) { note('sheets'); continue; }
      if (step.kind === 'cell') {
        const text = step.value;
        const sheet = before.Sheets[step.sheet];
        const z = (sheet[step.address] as Cell | undefined)?.z;
        // Match the shell's literal prefix. An existing Excel text cell also
        // retains bare numeric input as text, even across repeated edits.
        sheet[step.address] = z !== '@' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)
          ? { t: 'n', v: Number(text), z } : { t: 's', v: text, z };
      }
    }
    let named = false;
    for (const name of before.SheetNames) {
      const original = before.Sheets[name];
      const now = table(after.Sheets[name] ?? {}, utils);
      // Excel may refresh a cached result after changing a referenced cell.
      // Only the same formula may supply the refreshed value for summation.
      for (const [key, savedCell] of now.cells) {
        const source = original[key] as Cell | undefined;
        if (source?.f === undefined || savedCell.f !== source.f) continue;
        if (source.t === 'n' && typeof source.v === 'number' && savedCell.t !== 'n') note('amount');
        original[key] = savedCell;
      }
      const expected = table(original, utils);
      if (JSON.stringify(expected.header) !== JSON.stringify(now.header)) note('headers');
      if (expected.rows.size !== now.rows.size) note('rows');
      for (const [address, cell] of expected.cells) {
        const actual = now.cells.get(address);
        if (cell.f !== undefined) {
          if (actual?.f !== cell.f) note('formula');
        } else if (!actual || actual.f !== undefined || actual.t !== cell.t || actual.v !== cell.v) note('cell');
      }
      for (const address of now.cells.keys()) if (!expected.cells.has(address)) note('cell');
      const wanted = amounts(expected);
      if (!wanted) continue;
      const actual = amounts(now);
      if (wanted.index !== actual?.index || wanted.column !== actual.column || wanted.total !== actual.total) {
        note('amount');
      } else if (!result.sheet || (!named && wanted.named)) {
        named = wanted.named;
        Object.assign(result, { sheet: name, headers: now.header, rows: now.rows.size,
          column: actual.column, total: actual.total });
      }
    }
    // A later step may still fill in an amount. Require a total on final save.
    if (!result.sheet && steps.at(-1)?.kind === 'copy') note('amount');
  } catch (error) {
    warn('readback', error);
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
  let renewal: ReturnType<typeof setInterval> | undefined;
  let renewing: Promise<void> | undefined;
  let lostLock = false;
  let unchanged: boolean;
  try {
    state.lock = 'excel-replay:' + randomUUID();
    if ((await tryAcquireCuaLock(state.lock)).kind !== 'acquired') return halt(0, 0, 'DEMO_BUSY');
    renewal = setInterval(() => {
      if (renewing || lostLock) return;
      renewing = tryAcquireCuaLock(state.lock).then(result => { lostLock = result.kind !== 'acquired'; },
        error => { lostLock = true; warn('renew', error); }).finally(() => { renewing = undefined; });
    }, CUA_LOCK_TTL_MS / 3);
    try {
      state.folder = await mkdtemp(join(getUserConfigDir(), 'excel-replay-'));
      state.copy = join(state.folder, 'neo-' + state.runId + '.xlsx');
      if (basename(state.copy) === basename(workbook)) return halt(0, 0, 'DEMO_ISOLATION');
      await writeFile(state.copy, input, { flag: 'wx', mode: 0o600 });
      state.expected = sha256(await readFile(state.copy));
      if (state.expected !== sha256(input)) return halt(0, 0, 'DEMO_ISOLATION');
    } catch (error) {
      warn('isolate', error);
      return halt(0, 0, 'DEMO_ISOLATION');
    }
    if (job.stop || lostLock) return halt(0, 1, job.stop ? 'stopped' : 'lost');
    const openPayload = deliver ? { runId: state.runId, path: state.copy, outputName: deliver.name }
      : { runId: state.runId, path: state.copy };
    const opened = await ask('open', openPayload, DESKTOP_REPLAY.openMs);
    // A refusal opened nothing. A lost reply may have: only then is there something to close.
    state.sent = !('error' in opened) || opened.error === 'DEMO_LOST' || opened.error === 'DEMO_UNAVAILABLE';
    if ('error' in opened) {
      if (opened.error === 'DEMO_COPY_OPEN') state.closed = false;
      return halt(0, 0, opened.error === 'DEMO_FILE' ? 'DEMO_ISOLATION' : opened.error);
    }
    for (const [index, step] of steps.entries()) {
      const n = index + 1;
      if (job.stop) return halt(n - 1, n, 'stopped');
      progress(n);
      // Identify the copy again before acting on it: the window, the open workbook and its bytes.
      const check = await ask('check', { runId: state.runId }, DESKTOP_REPLAY.checkMs);
      if ('error' in check) return halt(n - 1, n, check.error);
      const bytes = await readCopy(state.copy).catch(() => undefined);
      if (check.dirty) return halt(n - 1, n, 'touched');
      if (bytes === undefined) return halt(n - 1, n, 'unidentified');
      if (sha256(bytes) !== state.expected) return halt(n - 1, n, 'touched');
      if (job.stop || lostLock) return halt(n - 1, n, job.stop ? 'stopped' : 'lost');
      const applied = await ask('apply', { runId: state.runId, step }, DESKTOP_REPLAY.stepMs);
      if ('error' in applied) return halt(n - 1, n, applied.error);
      const savedStep = await readCopy(state.copy);
      state.trial.results.push({ step: n, verdict: 'ok' });
      // A user may save while the apply reply is in transit. Only accept
      // bytes matching the exact prefix of edits as the next baseline.
      if (n < steps.length) {
        const partial = await readback(input, savedStep, steps.slice(0, n));
        if (partial.problems.includes('file')) return halt(n, n + 1, 'unidentified');
        if (!partial.passed) return halt(n, n + 1, 'touched');
      }
      state.expected = sha256(savedStep);
    }
    if (job.stop || lostLock) return halt(steps.length - 1, steps.length, job.stop ? 'stopped' : 'lost');
    state.trial.passed = true;
  } catch (error) {
    const done = state.sent ? state.trial.results.length : 0;
    return halt(done, state.sent ? done + 1 : 0, code(error));
  } finally {
    // Always close the copy, whether it passed, stopped or lost its reply.
    if (state.sent) {
      const closing = await ask('close', { runId: state.runId }, DESKTOP_REPLAY.closeMs);
      state.closed = !('error' in closing);
      if ('error' in closing && !state.closed) logger.warn('desktop_replay:copy_left_open', { code: closing.error });
    }
    clearInterval(renewal);
    await renewing;
    if (state.lock) await releaseCuaLock(state.lock);
    // This runs on every exit, including refusals and lost replies.
    unchanged = await readFile(workbook).then(bytes => sha256(bytes) === sha256(input),
      error => { warn('original', error); return false; });
    if (!unchanged) logger.warn('desktop_replay:original_changed');
  }
  if (!state.trial.passed) return state;
  // A copy Excel still has open can still change: nothing of it is read or delivered.
  if (!state.closed) return halt(steps.length, 0, 'DEMO_COPY_OPEN');
  // Read the saved bytes, then decide. Nothing is delivered before this passes.
  const saved = await readFile(state.copy).catch(error => { warn('saved', error); return undefined; });
  if (saved && sha256(saved) !== state.expected) return halt(steps.length - 1, steps.length, 'touched');
  state.trial.readback = saved ? await readback(input, saved, steps) :
    { passed: false, sheet: '', headers: [], rows: 0, problems: ['file'] };
  // The original has to be as it was: the result is only good for the workbook that went in.
  if (!unchanged) {
    state.trial.readback.problems.push('original');
    state.trial.readback.passed = false;
  }
  const last = state.trial.results[state.trial.results.length - 1];
  if (!state.trial.readback.passed) {
    state.trial.passed = false;
    // The check belongs to the last step, the one that saved the copy.
    state.trial.results[state.trial.results.length - 1] = { step: last.step, verdict: 'mismatch' };
  } else if (job.stop || lostLock) {
    return halt(steps.length - 1, steps.length, job.stop ? 'stopped' : 'lost');
  } else if (deliver && saved) {
    try {
      // Deliver exactly the bytes checked above, even if the path was replaced.
      await writeFile(deliver.path, saved, { flag: 'wx', mode: 0o600 });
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
  { ...run.trial, passed: false, error: 'DEMO_COPY_OPEN' };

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
    const entries = folder ? await readdir(folder, { withFileTypes: true }).catch(error => {
      warn('list', error);
      return [];
    }) : [];
    return entries.filter(entry => entry.isFile() && /\.xlsx$/i.test(entry.name) && !/^[.~]/.test(entry.name))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b));
  },

  async skills(session: string): Promise<DemoSkill[]> {
    const folder = await conversation(session);
    if (!folder) return [];
    const state = latest.get(session);
    return (await installedDesktopDemos(folder).catch(error => { warn('skills', error); return []; })).map(({ skill }) => {
      if (state?.skill === skill.id && state.started >= (skill.last?.started ?? 0)) skill.last = state;
      return skill;
    });
  },

  async trial(session: string, draft: DemoDraft, values: unknown, workbook: unknown): Promise<DemoTrial> {
    const refuse = (error: Code): DemoTrial => ({ passed: false, results: [], intercepted: 0, error });
    if (!draft.desktopSource || !demoReadiness(draft).trialReady) return refuse('DEMO_NOT_READY');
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
      const run = await attempt(job, input, await readInput(input), steps, undefined, step => { job.step = step; });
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
      if (await lstat(join(folder, name)).then(() => true, (failure: NodeJS.ErrnoException) => {
        if (failure.code === 'ENOENT') return false;
        throw failure;
      })) return error('DEMO_OUTPUT_EXISTS');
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
      const run = await attempt(job, workbook, await readInput(workbook), steps, deliver,
        step => { entry.step = job.step = step; });
      entry.result = settled(run);
      if (run.file) entry.file = run.file;
      if (entry.status === 'running') entry.status = entry.result.passed ? 'completed' : 'failed';
      if (run.closed && run.folder) await rm(run.folder, { recursive: true, force: true });
    } catch (failure) {
      logger.warn('desktop_replay:run_failed', { code: code(failure) });
      entry.result ??= { passed: false, results: [], intercepted: 0, error: code(failure) };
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
