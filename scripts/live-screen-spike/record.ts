import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Frame } from './ear';

export type Step = {
  action: string; target: unknown; elements: unknown[];
  frameCapturedAt: number; commandReadyAt: number; execStartAt: number; execEndAt: number;
  nextFrameAt?: number; screenSettledAt?: number;
};

export const APPROVAL = 'screen recording approval pending';

/** One helper process for the whole cell: a new process per frame stacks macOS recording prompts. */
export function capture() {
  let child: ChildProcessByStdio<Writable, Readable, null> | undefined;
  let replies: AsyncIterator<string>;
  return async (signal: AbortSignal, dir: string) => {
    const file = join(dir, 'capture.jpg');
    if (!child) {
      const custom = process.env.LIVE_SPIKE_CAPTURE;
      child = spawn(custom ?? 'swift', custom ? [] : [join(import.meta.dirname, 'capture.swift')],
        { signal, stdio: ['pipe', 'pipe', 'inherit'] });
      child.on('error', () => undefined);
      child.stdin.on('error', () => undefined);
      replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    }
    try {
      child.stdin.write(file + '\n');
      const { value } = await replies.next();
      if (value === 'approval') throw Error(APPROVAL);
      if (value !== 'ok') throw Error('screen capture stopped');
      return readFileSync(file);
    } finally { rmSync(file, { force: true }); }
  };
}

export class Recorder {
  readonly steps: Step[] = [];
  private latest!: Frame;
  private previous?: Buffer;
  private failure?: unknown;
  constructor(private dir: string, private source: ReturnType<typeof capture>, private signal: AbortSignal) {}

  async start() {
    const sample = async () => {
      const start = Date.now();
      const input = await this.source(this.signal, this.dir);
      const at = Date.now();
      const jpeg = await sharp(input).resize(854, 480, { fit: 'fill' }).jpeg().toBuffer();
      const pixels = await sharp(jpeg).resize(214, 120).greyscale().raw().toBuffer();
      this.signal.throwIfAborted();
      writeFileSync(join(this.dir, at + '.jpg'), jpeg, { flag: 'wx' });
      const prev = this.previous;
      const stable = prev && pixels.reduce((sum, x, i) => sum + Math.abs(x - prev[i]), 0) / pixels.length < 2;
      for (const step of this.steps) {
        if (at > step.execEndAt) step.nextFrameAt ??= at;
        if (stable && this.latest.at > step.execEndAt) step.screenSettledAt ??= this.latest.at;
      }
      this.latest = { at, jpeg };
      this.previous = pixels;
      void sleep(Math.max(1, 200 - (Date.now() - start)), undefined, { signal: this.signal })
        .then(sample).catch(error => { this.failure = error; });
    };
    await sample();
    return () => {
      if (this.failure) throw this.failure;
      return this.latest;
    };
  }

  async settle() {
    while (this.steps.some(s => !s.screenSettledAt)) {
      if (this.failure) throw this.failure;
      await sleep(25, undefined, { signal: this.signal });
    }
  }
}
