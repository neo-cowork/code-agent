import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { Ear, Executor } from './ledger';
import type { Clip } from './replay';

type Task = { id: string; targetApp: string; text: string; pcm?: string };
type Row = {
  sessionId: string; set?: string; text: string; pcm: string;
  sha256: string; byteLength: number; playedMs: number; durationMs: number;
};
export type Cell = {
  id: string; ear: Ear; executor?: Executor; targetApp: string; seconds: number;
  video: boolean; probe?: boolean; playedMs: number; audio: (dir: string) => Buffer; clips?: Clip[];
};

function speech(task: Pick<Task, 'text' | 'pcm'>, path: string, dir: string) {
  if (task.pcm) return readFileSync(resolve(dirname(path), task.pcm));
  const file = resolve(dir, 'prompt.wav');
  execFileSync('/usr/bin/say', ['-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', '--', task.text]);
  const wav = readFileSync(file);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Error('invalid prompt');
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > wav.length) break;
    if (wav.toString('ascii', offset, offset + 4) === 'data') return wav.subarray(offset + 8, end);
    offset = end + size % 2;
  }
  throw Error('missing audio data');
}

export function plan(o: {
  tasks?: string; cell?: string; ear?: string; executor?: string; 'self-check'?: string;
  'audio-replay'?: string; calls?: string; recordings?: string; 'max-call-s'?: string;
}) {
  const ears: Ear[] = ['qwen', 'seed'];
  const cells: Cell[] = [];
  const probe = o['self-check'];
  if ([probe, o.calls, o['audio-replay'], o.cell].filter(v => v !== undefined).length > 1) throw Error('conflicting modes');
  if (probe !== undefined) {
    if (probe !== 'seed' && probe !== 'qwen') throw Error('bad probe');
    cells.push({ id: 'check-' + probe, ear: probe, targetApp: '', seconds: 10, video: true,
      probe: true, playedMs: 0, 
      // Any spoken turn will do. Instructions ask for the colour of the frame.
      audio: () => readFileSync(new URL('../../tests/eval/voice/fixtures/audio/early-app.pcm', import.meta.url)) });
  } else if (o['audio-replay'] !== undefined || o.calls !== undefined) {
    const control = o.calls !== undefined;
    const file = control ? o.recordings : o['audio-replay'];
    const seconds = Number(o['max-call-s'] ?? 90);
    if (!file || (control && (o.calls !== '8' || !(seconds > 0 && seconds <= 90)))) throw Error('invalid recording options');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    const useRows = manifest?.rows !== undefined;
    if (useRows && manifest.interrupts !== undefined) throw Error('invalid manifest');
    const format = useRows ? manifest.format : (manifest?.format ?? manifest);
    const rows: Row[] = useRows ? manifest.rows : manifest?.interrupts;
    if (!format || format.sampleRate !== 16000 || format.channels !== 1 || format.encoding !== 's16le'
      || !Array.isArray(rows) || !rows.length || (control && rows.length < 4)) throw Error('invalid manifest');
    if (useRows) {
      const sets = manifest.sets as Record<string, { count?: unknown }> | null | undefined;
      if (!sets || typeof sets !== 'object' || Array.isArray(sets) || !Object.keys(sets).length) {
        throw Error('invalid manifest');
      }
      const counts = new Map<string, number>();
      for (const [name, meta] of Object.entries(sets)) {
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)
          || !Number.isSafeInteger(meta.count) || (meta.count as number) < 0) {
          throw Error('invalid manifest');
        }
        counts.set(name, 0);
      }
      for (const row of rows) {
        if (!row || typeof row.set !== 'string' || !Object.hasOwn(sets, row.set)) throw Error('invalid manifest');
        counts.set(row.set, (counts.get(row.set) ?? 0) + 1);
      }
      for (const [name, meta] of Object.entries(sets)) {
        if (counts.get(name) !== meta.count) throw Error('invalid manifest');
      }
    }
    const audioBase = useRows ? dirname(file) : resolve(dirname(file), 'audio');
    const load = (row: Row) => {
      if (typeof row?.pcm !== 'string' || !row.pcm) throw Error('invalid PCM');
      const pcm = readFileSync(resolve(audioBase, row.pcm));
      if (!row.sessionId || typeof row.text !== 'string' || !pcm.length || pcm.length % 2 || row.byteLength !== pcm.length
        || !Number.isFinite(row.playedMs) || row.playedMs < 0 || !Number.isFinite(row.durationMs)
        || Math.abs(row.durationMs - pcm.length / 32) > 1 || createHash('sha256').update(pcm).digest('hex') !== row.sha256) {
        throw Error('invalid PCM');
      }
      return { id: row.sessionId, set: row.set ?? 'interrupt', pcm, afterMs: row.playedMs } satisfies Clip;
    };
    for (const [index, row] of (control ? rows.slice(0, 4) : rows).entries()) {
      const clip = load(row);
      const clips = [clip];
      if (control && useRows) {
        // One call covers a nod, a bystander, an interruption of the greeting and one of the answer.
        const pick = (set: string, at: number) => rows.filter(r => r.set === set)[at];
        const extra = [pick('backchannel', index), pick('bystander', index), pick('interrupt', index), pick('interrupt', index + 4)];
        clips.splice(0, 1, ...extra.filter(Boolean).map(r => ({ ...load(r), afterMs: 4000 })));
      }
      // Connection, greeting onset and the observation tail need 20 seconds around the recording.
      const limit = control ? seconds : Math.min(120, Math.ceil((row.playedMs + row.durationMs) / 1000) + 20);
      if (clips.reduce((sum, c) => sum + c.afterMs + c.pcm.length / 32, 0) >= limit * 1000) throw Error('clip exceeds limit');
      for (const ear of ears) cells.push({
        id: [control ? 'call' : 'replay', ear, index, row.sha256.slice(0, 12), row.playedMs].join('-'),
        ear, video: control, targetApp: '', seconds: limit, playedMs: row.playedMs, audio: () => clip.pcm, clips,
      });
    }
  } else {
    const file = o.tasks ?? fileURLToPath(new URL('./tasks.json', import.meta.url));
    const tasks: Task[] = JSON.parse(readFileSync(file, 'utf8'));
    if (tasks.length !== 5 || new Set(tasks.map(t => t.id)).size !== 5) throw Error('expected five tasks');
    for (const ear of ears) {
      for (const executor of ['neo', 'seed-gui', 'resolve'] as const) {
        if (executor === 'resolve' && ear !== 'qwen') continue;
        for (const task of tasks) {
          if (!/^[\w-]+$/.test(task.id) || !task.targetApp.trim() || !task.text.trim()) throw Error('invalid task');
          for (const rep of [1, 2]) cells.push({
            id: [ear, executor, task.id, rep].join(':'), ear, executor, targetApp: task.targetApp,
            video: true, seconds: 120, playedMs: 0, audio: dir => speech(task, file, dir),
          });
        }
      }
    }
  }
  const selected = cells.filter(c => (o.cell === undefined || c.id === o.cell)
    && (o.ear === undefined || c.ear === o.ear) && (o.executor === undefined || c.executor === o.executor));
  if (!selected.length) throw Error('no matching cells');
  return selected;
}
