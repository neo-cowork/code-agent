import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

export async function capture(signal: AbortSignal, dir: string) {
  const file = join(dir, 'capture.jpg');
  try {
    // On a shared desktop, point this at a program that draws only the test windows.
    const custom = process.env.LIVE_SPIKE_CAPTURE;
    await promisify(execFile)(custom ?? '/usr/sbin/screencapture', custom ? [file] : ['-x', '-m', '-t', 'jpg', file], { signal });
    return readFileSync(file);
  } finally { rmSync(file, { force: true }); }
}

export class Recorder {
  readonly steps: Step[] = [];
  private latest!: Frame;
  private previous?: Buffer;
  private failure?: unknown;
  constructor(private dir: string, private source: typeof capture, private signal: AbortSignal) {}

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
