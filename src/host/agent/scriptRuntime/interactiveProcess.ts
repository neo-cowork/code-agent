import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTERACTIVE_SCRIPT as limits } from '../../../shared/constants/interactiveScript';
import { getApprovalWaitMs } from '../../tools/toolExecutionTelemetry';
import { isolatedProgramTest } from '../../tools/programmaticDeclaration';
import { interactiveChild } from './interactiveChild';
import { InteractiveFrames, ResultPipe } from './interactiveFrames';
import { sampleProcessGroup, spawnSandboxProcess, terminateSandbox } from './processKernel';

interface Options {
  code: string;
  names: string[];
  signal: AbortSignal;
  parentId: string;
  deadlineAt: number;
  activeMs: number;
  output: number;
  allowOversizeOutput?: boolean;
  charge: (bytes: number) => boolean;
  invoke: (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
}

type Outcome = { ok: true; result: unknown } | { ok: false; error: string };

function failure(error: string): Outcome {
  return { ok: false, error };
}

const protocolErrors = new Set(['INVALID_FRAME', 'FRAME_LIMIT', 'BACKLOG_LIMIT', 'TURN_LIMIT',
  'UNFINISHED', 'SCRIPT_FAILED', 'CALL_LIMIT', 'TIME_LIMIT']);

async function drain(tasks: Set<Promise<void>>) {
  if (!tasks.size) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled(tasks), new Promise<void>(resolve => {
    timer = setTimeout(resolve, limits.drainMs);
  })]);
  clearTimeout(timer);
}

export async function executeProgram(options: Options) {
  const stats = { pid: 0, peakRss: 0, cpuMs: 0, peakBacklog: 0, calls: 0, peakActive: 0 };
  if (!isolatedProgramTest()) return { ...failure('UNAVAILABLE'), stats };
  let cwd: string | undefined;
  try {
    if (options.signal.aborted || Date.now() >= options.deadlineAt) return { ...failure('STOPPED'), stats };
    cwd = mkdtempSync(join(tmpdir(), 'neo-program-'));
    const child = spawnSandboxProcess(cwd, true, limits.oldGenerationMiB, interactiveChild);
    stats.pid = child.pid ?? 0;
    const controller = new AbortController();
    const tasks = new Set<Promise<void>>();
    const frames = new InteractiveFrames();
    const started = Date.now();
    const baseline = getApprovalWaitMs(options.parentId, started);
    let ready = false;
    let stopped = false;
    let finishing = false;
    let sampling: Promise<void> | undefined;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    let settle!: (outcome: Outcome) => void;
    const terminal = new Promise<Outcome>(resolve => { settle = resolve; });
    function stop(outcome: Outcome) {
      if (stopped) return;
      stopped = true;
      controller.abort();
      settle(outcome);
    }
    const fail = (code: string) => stop(failure(code));
    const abort = () => fail('STOPPED');
    const pipe = new ResultPipe(child.stdin, () => fail('PIPE_FAILED'));
    function checkTime() {
      if (stopped) return false;
      const now = Date.now();
      const waiting = Math.max(0, getApprovalWaitMs(options.parentId, now) - baseline);
      if (now >= options.deadlineAt || now - started - waiting >= options.activeMs) fail('TIME_LIMIT');
      if (!ready && now - started >= limits.probeMs) fail('UNAVAILABLE');
      return !stopped;
    }
    async function sample() {
      try {
        const sample = await sampleProcessGroup(stats.pid);
        if (stopped) return;
        stats.peakRss = Math.max(stats.peakRss, sample.rssBytes);
        stats.cpuMs = sample.cpuMs;
        if (sample.cpuMs >= limits.cpuMs) fail('CPU_LIMIT');
        if (sample.rssBytes >= limits.rssBytes) fail('MEMORY_LIMIT');
      } catch {
        fail('MONITOR_FAILED');
      }
    }
    function monitor() {
      if (checkTime() && !finishing && !sampling && stats.pid) {
        sampling = sample().finally(() => { sampling = undefined; });
      }
    }
    async function complete(result: unknown) {
      finishing = true;
      await sampling;
      if (!checkTime()) return;
      await sample();
      if (checkTime()) stop({ ok: true, result });
    }
    function send(id: number, value: unknown) {
      // Bound expansion before materializing a large repeated page. This
      // lower bound omits punctuation and escaping. Check exact bytes too.
      let minimum = 0;
      const line = JSON.stringify(value, function (key, part: unknown) {
        if (part === undefined || typeof part === 'function' || typeof part === 'symbol'
            || (typeof part === 'number' && (!Number.isFinite(part) || Object.is(part, -0)))) {
          throw Error('INVALID_RESULT');
        }
        minimum += typeof part === 'string' ? Buffer.byteLength(part) + 2 : 1;
        if (!Array.isArray(this)) minimum += Buffer.byteLength(key);
        if (minimum > limits.frameBytes) throw Error('FRAME_LIMIT');
        return part;
      });
      const size = Buffer.byteLength(line);
      if (size > limits.frameBytes) throw Error('FRAME_LIMIT');
      if (!options.charge(size + 1)) throw Error('TURN_LIMIT');
      pipe.send(id, line);
      stats.peakBacklog = pipe.peak;
    }
    function receive(frame: Record<string, unknown>) {
      if (!checkTime()) return;
      if (finishing) return fail('INVALID_FRAME');
      const { type, id, name } = frame;
      if (!ready) {
        if (type !== 'ready') return fail('UNAVAILABLE');
        ready = true;
        send(0, { code: options.code, names: options.names, activeMs: options.activeMs });
        return;
      }
      if (type === 'failed') {
        return fail(typeof frame.error === 'string' && protocolErrors.has(frame.error) ? frame.error : 'INVALID_FRAME');
      }
      if (type === 'ack' && typeof id === 'number') return pipe.acknowledge(id);
      if (type === 'done' && Object.hasOwn(frame, 'result')) {
        if (tasks.size || pipe.outstanding) return fail('UNFINISHED');
        const resultBytes = Buffer.byteLength(JSON.stringify(frame.result));
        if (!options.allowOversizeOutput && resultBytes > options.output) return fail('OUTPUT_LIMIT');
        if (resultBytes > limits.frameBytes) return fail('FRAME_LIMIT');
        return void complete(frame.result);
      }
      if (type !== 'call' || typeof id !== 'number' || id !== stats.calls + 1 || typeof name !== 'string'
          || !options.names.includes(name)) return fail('INVALID_FRAME');
      if (++stats.calls > limits.calls) return fail('CALL_LIMIT');
      if (tasks.size >= limits.concurrency) return fail('CONCURRENCY_LIMIT');
      const task = options.invoke(name, frame.args, controller.signal).then(result => {
        if (!checkTime()) return;
        if (result === undefined) return fail('TOOL_FAILED');
        try {
          send(id, { id, result });
        } catch (error) {
          fail(error instanceof Error && protocolErrors.has(error.message) ? error.message : 'INVALID_RESULT');
        }
      }, () => fail('TOOL_FAILED')).finally(() => tasks.delete(task));
      tasks.add(task);
      stats.peakActive = Math.max(stats.peakActive, tasks.size);
    }
    child.once('error', () => fail('UNAVAILABLE'));
    child.once('close', () => fail(ready ? 'PROCESS_EXIT' : 'UNAVAILABLE'));
    child.stderr.resume();
    child.stdin.on('error', () => fail('PIPE_FAILED'));
    child.stdout.on('error', () => fail('PIPE_FAILED'));
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped) return;
      if (!options.charge(chunk.length)) return fail('TURN_LIMIT');
      try {
        frames.push(chunk, receive);
      } catch (error) {
        fail(error instanceof Error && protocolErrors.has(error.message) ? error.message : 'INVALID_FRAME');
      }
    });
    child.stdout.on('end', () => {
      try { frames.end(); } catch { fail('INVALID_FRAME'); }
    });
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    const timer = setInterval(monitor, limits.pollMs);
    const outcome = await terminal;
    clearInterval(timer);
    options.signal.removeEventListener('abort', abort);
    pipe.close();
    await Promise.all([terminateSandbox(child), closed, drain(tasks)]);
    return { ...outcome, stats };
  } catch {
    return { ...failure('UNAVAILABLE'), stats };
  } finally {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
  }
}
