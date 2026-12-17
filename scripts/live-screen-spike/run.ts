import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { Ledger, estimate, type Ear } from './ledger';
import { plan } from './plan';
import { APPROVAL, capture, Recorder, type Step } from './record';
import { listen, type Frame } from './ear';
import { approval, execute, type Context } from './execute';
import { converse, score, type Turn } from './replay';

type Result = { id: string; complete: true; success: boolean; elapsedMs: number; cost: number; steps: Step[]; turns?: Turn[] };

function summary(results: Result[], ledger: Ledger) {
  const steps = results.flatMap(r => r.steps);
  const segments = [
    steps.map(s => s.commandReadyAt - s.frameCapturedAt),
    steps.map(s => s.execEndAt - s.execStartAt),
    steps.flatMap(s => s.screenSettledAt ? [s.screenSettledAt - s.execEndAt] : []),
  ];
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const total = sum(segments.flat());
  const stats = segments.map(values => {
    if (!values.length) return '-';
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median = (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2;
    return median + 'ms/' + (100 * sum(values) / (total || 1)).toFixed(1) + '%';
  });
  console.log('runs | completion ms | success | CNY | think median/share | act median/share | wait-for-screen median/share');
  console.log([results.length, sum(results.map(r => r.elapsedMs)),
    (100 * results.filter(r => r.success).length / (results.length || 1)).toFixed(1) + '%',
    sum(results.map(r => r.cost)).toFixed(6), ...stats].join(' | '));
  for (const row of score(results.flatMap(r => (r.turns ?? []).map(t => ({ ...t, ear: r.id.split('-')[1] as Ear }))))) {
    console.log('turns', JSON.stringify(row));
  }
  console.log('ledger', JSON.stringify(ledger.totals));
}

const str = { type: 'string' } as const;
const endpointFlags = ['qwen-url', 'seed-url', 'neo-url', 'ark-url', 'judge-url'] as const;

function loopback(raw: string | undefined) {
  if (!raw) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return false;
  const host = url.hostname;
  return host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));
}

export async function batch(args: string[], deps: { source?: ReturnType<typeof capture>; port?: Context['port']; now?: Context['now'] } = {}) {
  const { values: o } = parseArgs({ args, options: {
    out: str, 'init-ledger': { type: 'boolean' }, offline: { type: 'boolean' }, 'cap-cny': str, approve: str, tasks: str, cell: str,
    'self-check': str, calls: str, recordings: str, 'max-call-s': str, 'audio-replay': str,
    'qwen-url': str, 'seed-url': str, 'ark-url': str, 'judge-url': str, 'neo-url': str, ear: str, executor: str,
  } });
  const policy = o.approve ?? 'deny';
  if (!['allow-listed', 'deny'].includes(policy)) throw Error('invalid policy');
  const cells = plan(o);
  if (o.offline) {
    const needed = new Set<typeof endpointFlags[number]>();
    for (const cell of cells) {
      needed.add(cell.ear === 'qwen' ? 'qwen-url' : 'seed-url');
      if (cell.executor === 'neo' || cell.executor === 'resolve') needed.add('neo-url');
      if (cell.executor === 'seed-gui') needed.add('ark-url');
      if (cell.executor === 'resolve') needed.add('judge-url');
    }
    for (const flag of endpointFlags) {
      if ((needed.has(flag) || o[flag] !== undefined) && !loopback(o[flag])) {
        throw Error('offline endpoint not loopback');
      }
    }
  }
  // Snapshot before loading desktop modules, which can initialize the host config.
  const keys = {
    qwen: process.env.DASHSCOPE_API_KEY, seed: process.env.VOLC_SPEECH_API_KEY,
    ark: process.env.ARK_API_KEY, judge: process.env.JUDGE_API_KEY, neo: process.env.NEO_API_TOKEN,
  };
  function encode(value: object) {
    return JSON.stringify(value, (_, item) => {
      if (typeof item !== 'string') return item;
      for (const secret of Object.values(keys)) if (secret) item = item.replaceAll(secret, '[redacted]');
      return item;
    });
  }
  const out = o.out ?? join(homedir(), 'work/out/live-screen-spike');
  const ledger = new Ledger(out, Number(o['cap-cny'] ?? 0), o['init-ledger'], o.offline);
  const results: Result[] = [];
  try {
    for (const cell of cells) {
      const marker = join(out, cell.id + '.json');
      if (!cell.probe && existsSync(marker)) {
        const saved = JSON.parse(readFileSync(marker, 'utf8'));
        if (saved.complete === true && saved.id === cell.id) { results.push(saved); continue; }
      }
      const bound = estimate(cell.ear, cell.seconds, cell.video, cell.executor, Boolean(cell.clips));
      const before = ledger.totals.combined;
      const dir = join(out, ledger.reserve(cell.id, cell.seconds));
      const log = (event: object) => appendFileSync(join(dir, 'events.jsonl'), encode({ at: Date.now(), ...event }) + '\n');
      let pcm: Buffer;
      try {
        mkdirSync(dir, { mode: 0o700 });
        pcm = cell.audio(dir);
        if (!pcm.length || pcm.length % 2 || pcm.length / 32 >= cell.seconds * 1000) throw Error('invalid prompt PCM');
      } catch {
        ledger.release();
        throw Error('prompt preparation failed');
      }
      const stop = new AbortController();
      const signal = stop.signal;
      // Compiling the Swift capture helper can take a minute, so the cell clock starts with the first frame.
      let started = Date.now();
      let timer = setTimeout(() => stop.abort(), 180_000);
      const recorder = new Recorder(dir, deps.source ?? capture(), signal);
      let success = false;
      let turns: Turn[] | undefined;
      try {
        let frame: (() => Frame) | undefined;
        if (cell.probe) {
          const jpeg = await sharp({ create: { width: 854, height: 480, channels: 3, background: 'blue' } }).jpeg().toBuffer();
          frame = () => ({ at: Date.now(), jpeg });
        } else if (cell.video) frame = await recorder.start();
        signal.throwIfAborted();
        clearTimeout(timer);
        started = Date.now();
        timer = setTimeout(() => stop.abort(), cell.seconds * 1000);
        if (cell.clips) turns = await converse({
          ear: cell.ear, key: keys[cell.ear], endpoint: cell.ear === 'qwen' ? o['qwen-url'] : o['seed-url'],
          signal, clips: cell.clips, frame, ledger, bound: bound.realtime, log,
        });
        else await listen({
          ear: cell.ear, key: keys[cell.ear], endpoint: cell.ear === 'qwen' ? o['qwen-url'] : o['seed-url'], signal, pcm,
          playedMs: cell.playedMs, probe: !!cell.probe, frame, ledger, bound: bound.realtime, log,
          execute: async (goal, captured, ready, executionSignal) => {
            log({ goal, captured, ready });
            if (cell.executor && frame) await execute({
              latestFrame: frame, switchWindow: cell.id.split(':')[2] === 'switch',
              targetApp: cell.targetApp, keys, signal: executionSignal, ledger, steps: recorder.steps, port: deps.port, now: deps.now,
              permit: approval(policy, cell.targetApp, log), neo: o['neo-url'], ark: o['ark-url'], judge: o['judge-url'],
            }, cell.executor, goal, captured, ready);
          },
        });
        await recorder.settle();
        signal.throwIfAborted();
        success = true;
      } catch (error) {
        let message = error instanceof Error ? error.message : '';
        if (!signal.aborted && recorder.steps.length) await recorder.settle().catch(late => {
          if (late instanceof Error && late.message === APPROVAL) message = APPROVAL;
        });
        // Nobody answered the system prompt. Stop the batch and leave this cell unscored so it reruns.
        if (message === APPROVAL) {
          log({ reason: APPROVAL });
          ledger.release();
          throw Error(`${APPROVAL}: answer the macOS prompt on this Mac, then rerun`, { cause: error });
        }
        const reason = signal.aborted ? 'timeout' :
          /^(PERMISSION_DENIED|stale_state|no dispatch|Neo incomplete|missing key|frame unconfirmed|target not open|assistant silent|vendor rejected request|socket closed)$/.test(message)
            ? message : 'execution failed';
        log({ reason });
        console.log(cell.id, reason);
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
      ledger.release();
      const result: Result = { id: cell.id, complete: true, success, elapsedMs: Date.now() - started,
        cost: ledger.totals.combined - before, steps: recorder.steps, turns };
      writeFileSync(join(dir, 'result.json'), encode(result));
      writeFileSync(join(dir, 'pending'), encode(result));
      renameSync(join(dir, 'pending'), marker);
      results.push(result);
    }
    return results;
  } finally {
    ledger.close();
    summary(results, ledger);
  }
}
