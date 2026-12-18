import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { minuteCost } from './seed';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Ear = 'qwen' | 'seed';
export type Executor = 'neo' | 'resolve' | 'seed-gui';
type Vendor = 'aliyun' | 'volc';
type Usage = Record<string, number>;

export function ark(input: number, output: number) {
  const rate = input <= 32768 ? 0.6 : input <= 131072 ? 0.9 : 1.8;
  return (input + 6 * output) * rate / 1e6;
}

export function qwen(audioIn: number, visualAndText: number, audioOut: number, textOut: number) {
  return (27 * audioIn + 3.3 * visualAndText + 107 * audioOut + 20 * textOut) / 1e6;
}

// N-VOICE-LIVE-SCREEN-SPIKE-PRICE-2026-12-14 §5.2 High, scope cut.
// spoken: greeting plus answers may fill the call with audio output (12.5 tokens/s), both directions doubled.
// R replies re-bill media (R+1)/2 times, prior text 180 per turn.
// Bound even silence as audio and allow the entire reply budget as text OR audio.
// GUI: 15 calls, 181.5K cumulative input + 16.5K output, conservatively
// charge at the aggregate tier. Judge uses one bounded Seed-lite request.
export function estimate(ear: Ear, seconds: number, video: boolean, executor?: Executor, spoken = false) {
  const replies = executor ? 4 : 3;
  const history = (replies + 1) / 2;
  const input = replies * 2000 + 90 * replies * (replies - 1)
    + (video ? Math.ceil(seconds) * 405 * history : 0);
  const realtime = ear === 'seed' ? seconds / 60 * (video ? 0.4 : 0.2)
    : qwen(7 * Math.max(1, seconds) * history, input, spoken ? 25 * seconds : 28 * 12.5, replies * 512);
  const chat = executor === 'seed-gui' ? ark(181500, 16500)
    : executor === 'resolve' ? ark(32768, 128) : 0;
  return { realtime, chat, replies };
}

function valid(n: number) { return Number.isFinite(n) && n >= 0; }

type Entry = { id: string; cell: string } & (
  | { kind: 'reserve'; cny: number; seconds: number }
  | { kind: 'call'; vendor: Vendor; service: string; usage: Usage; cny: number }
  | { kind: 'release' }
);

function reservation(cell: string, seconds: number) {
  const [mode, second] = cell.split(/[:-]/);
  const matrix = mode === 'qwen' || mode === 'seed';
  const ear = matrix ? mode : second;
  const executor = matrix ? cell.split(':')[1] as Executor : undefined;
  if ((ear !== 'qwen' && ear !== 'seed') || !(seconds > 0 && seconds <= 120)
    || (matrix ? seconds !== 120 || !['neo', 'seed-gui', 'resolve'].includes(executor!)
      : !['check', 'replay', 'call'].includes(mode))) throw Error('invalid reservation');
  const video = mode !== 'replay';
  const bound = estimate(ear, seconds, video, executor, mode === 'replay' || mode === 'call');
  return { cell, ear, video, executor, realtime: bound.realtime, remaining: bound.realtime + bound.chat };
}

function verifyCharge(row: Extract<Entry, { kind: 'call' }>, held: ReturnType<typeof reservation>, offline: boolean) {
  const { usage: u, service, vendor, cny } = row;
  if (vendor !== (service === 'qwen' ? 'aliyun' : 'volc') || !valid(cny)
    || !Object.values(u).every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('invalid charge');
  if (service === 'qwen' && held.ear === service) {
    const expected = u.estimated === 1 ? held.realtime : qwen(u.audioIn, u.visualAndText, u.audioOut, u.textOut);
    if (Object.keys(u).length === (u.estimated === 1 ? 1 : 4) && expected > 0 && cny === (offline ? 0 : expected)) return;
  } else if (service === 'seed' && held.ear === service) {
    if (Object.keys(u).length === 2 && u.video === Number(held.video)
      && cny === (offline ? 0 : minuteCost(u.ms, held.video).cny)) return;
  } else if ((service === 'ark' && held.executor === 'seed-gui') || (service === 'judge' && held.executor === 'resolve')) {
    if (Object.keys(u).length === 3 && [0, 1].includes(u.estimated) && u.prompt_tokens > 0
      && cny === (offline ? 0 : ark(u.prompt_tokens, u.completion_tokens))) return;
  }
  throw Error('inconsistent usage');
}

export class Ledger {
  private file: string;
  private lock: string;
  private pending = new Map<string, ReturnType<typeof reservation>>();
  private failed = false;
  private id = '';
  private cell = '';
  readonly totals = { aliyun: 0, volc: 0, combined: 0 };

  constructor(readonly dir: string, private cap = 0, init = false, private offline = false) {
    if (!valid(cap)) throw Error('invalid cap');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const repo = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
    if ((realpathSync(dir) + '/').startsWith(repo + '/')) throw Error('output inside repository');
    this.file = resolve(dir, 'ledger.jsonl');
    this.lock = join(dir, '.lock');
    const owner = join(dir, randomUUID());
    writeFileSync(owner, String(process.pid), { flag: 'wx', mode: 0o600 });
    try {
      if (existsSync(this.lock)) {
        const pid = Number(readFileSync(this.lock, 'utf8'));
        if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('invalid lock');
        try { process.kill(pid, 0); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
          unlinkSync(this.lock);
        }
      }
      linkSync(owner, this.lock);
    } finally { unlinkSync(owner); }
    try {
      const header = offline ? '{"version":1,"offline":true}' : '{"version":1}';
      if (!existsSync(this.file) && init) writeFileSync(this.file, header + '\n', { flag: 'wx', mode: 0o600 });
      const stat = lstatSync(this.file);
      if (!stat.isFile() || !(stat.mode & 0o444)) throw Error('unreadable ledger');
      const lines = readFileSync(this.file, 'utf8').split('\n');
      if (lines.shift() !== header || lines.pop() !== '') throw Error('invalid ledger');
      for (const line of lines) {
        const row = JSON.parse(line);
        this.apply(row);
        if (!Number.isSafeInteger(row.at) || row.at <= 0 || row.totals?.combined !== this.totals.combined
          || row.totals.aliyun !== this.totals.aliyun || row.totals.volc !== this.totals.volc) {
          throw Error('inconsistent running totals');
        }
      }
    } catch {
      this.close();
      throw Error('missing or corrupt ledger');
    }
  }

  private apply(row: Entry) {
    const held = this.pending.get(row.id);
    if (!row.id || !row.cell || (held && held.cell !== row.cell)) throw Error('invalid entry');
    if (row.kind === 'reserve' && held === undefined && valid(row.cny) && (this.offline ? row.cny === 0 : row.cny > 0)) {
      const budget = reservation(row.cell, row.seconds);
      if (this.offline) budget.remaining = 0;
      if (budget.remaining !== row.cny) throw Error('incorrect reservation');
      this.pending.set(row.id, budget);
    } else if (row.kind === 'release' && held !== undefined) {
      this.pending.delete(row.id);
    } else if (row.kind === 'call' && held) {
      verifyCharge(row, held, this.offline);
      this.totals[row.vendor] += row.cny;
      this.totals.combined += row.cny;
      held.remaining = Math.max(0, held.remaining - row.cny);
    } else throw Error('invalid entry');
  }

  private write(row: Entry) {
    if (this.failed) throw Error('ledger write failed');
    this.failed = true;
    this.apply(row);
    appendFileSync(this.file, JSON.stringify({ ...row, at: Date.now(), totals: this.totals }) + '\n', { flush: true });
    this.failed = false;
  }

  reserve(cell: string, seconds: number) {
    const bound = reservation(cell, seconds).remaining;
    const cny = this.offline ? 0 : bound;
    // An interrupted run keeps its unused reservation across restarts.
    const spent = [...this.pending.values()].reduce((a, b) => a + b.remaining, this.totals.combined);
    if (spent + cny > this.cap) throw Error('cap exceeded');
    this.cell = cell;
    this.id = randomUUID();
    this.write({ kind: 'reserve', cell, id: this.id, cny, seconds });
    return this.id;
  }

  charge(service: string, usage: Usage, cny: number) {
    this.write({ kind: 'call', id: this.id, cell: this.cell, service,
      vendor: service === 'qwen' ? 'aliyun' : 'volc', usage, cny: this.offline ? 0 : cny });
  }

  release() { this.write({ kind: 'release', id: this.id, cell: this.cell }); }
  close() { unlinkSync(this.lock); }
}
