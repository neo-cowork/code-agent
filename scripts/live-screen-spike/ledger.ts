import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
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
// R replies re-bill media (R+1)/2 times, prior text 180 per turn.
// Bound even silence as audio and allow the entire reply budget as text OR audio.
// GUI: 15 calls, 181.5K cumulative input + 16.5K output, conservatively
// charge at the aggregate tier. Judge uses one bounded Seed-lite request.
export function estimate(ear: Ear, seconds: number, video: boolean, executor?: Executor) {
  const replies = executor ? 4 : 3;
  const history = (replies + 1) / 2;
  const input = replies * 2000 + 90 * replies * (replies - 1)
    + (video ? Math.ceil(seconds) * 405 * history : 0);
  const realtime = ear === 'seed' ? seconds / 60 * (video ? 0.4 : 0.2)
    : qwen(7 * Math.max(1, seconds) * history, input, 28 * 12.5, replies * 512);
  const chat = executor === 'seed-gui' ? ark(181500, 16500)
    : executor === 'resolve' ? ark(32768, 128) : 0;
  return { realtime, chat, replies };
}

function valid(n: number) { return Number.isFinite(n) && n >= 0; }

type Entry = { id: string; cell: string } & (
  | { kind: 'reserve'; cny: number }
  | { kind: 'call'; vendor: Vendor; service: string; usage: Usage; cny: number }
  | { kind: 'release' }
);

export class Ledger {
  private file: string;
  private lock: string;
  private pending = new Map<string, number>();
  private failed = false;
  private id = '';
  private cell = '';
  readonly totals = { aliyun: 0, volc: 0, combined: 0 };

  constructor(readonly dir: string, private cap = 0, init = false) {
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
      if (!existsSync(this.file) && init) writeFileSync(this.file, '{"version":1}\n', { flag: 'wx', mode: 0o600 });
      const stat = lstatSync(this.file);
      if (!stat.isFile() || !(stat.mode & 0o444)) throw Error('unreadable ledger');
      const lines = readFileSync(this.file, 'utf8').split('\n');
      if (lines.shift() !== '{"version":1}' || lines.pop() !== '') throw Error('invalid ledger');
      for (const line of lines) this.apply(JSON.parse(line));
    } catch {
      this.close();
      throw Error('missing or corrupt ledger');
    }
  }

  private apply(row: Entry) {
    const held = this.pending.get(row.id);
    if (!row.id || !row.cell) throw Error('invalid entry');
    if (row.kind === 'reserve' && held === undefined && valid(row.cny) && row.cny > 0) {
      this.pending.set(row.id, row.cny);
    } else if (row.kind === 'release' && held !== undefined) {
      this.pending.delete(row.id);
    } else if (row.kind === 'call' && held !== undefined && valid(row.cny)
      && ['aliyun', 'volc'].includes(row.vendor) && row.service && Object.values(row.usage).every(valid)) {
      this.totals[row.vendor] += row.cny;
      this.totals.combined += row.cny;
      this.pending.set(row.id, Math.max(0, held - row.cny));
    } else throw Error('invalid entry');
  }

  private write(row: Entry) {
    if (this.failed) throw Error('ledger write failed');
    this.failed = true;
    this.apply(row);
    appendFileSync(this.file, JSON.stringify({ ...row, at: Date.now(), totals: this.totals }) + '\n', { flush: true });
    this.failed = false;
  }

  reserve(cell: string, cny: number) {
    // An interrupted run keeps its unused reservation across restarts.
    const spent = [...this.pending.values()].reduce((a, b) => a + b, this.totals.combined);
    if (spent + cny > this.cap) throw Error('cap exceeded');
    this.cell = cell;
    this.id = randomUUID();
    this.write({ kind: 'reserve', cell, id: this.id, cny });
    return this.id;
  }

  charge(service: string, usage: Usage, cny: number) {
    this.write({ kind: 'call', id: this.id, cell: this.cell, service,
      vendor: service === 'qwen' ? 'aliyun' : 'volc', usage, cny });
  }

  release() { this.write({ kind: 'release', id: this.id, cell: this.cell }); }
  close() { unlinkSync(this.lock); }
}
