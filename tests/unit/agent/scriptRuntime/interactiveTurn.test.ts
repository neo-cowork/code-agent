import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSandboxManager } from '../../../../src/host/sandbox/manager';
import { renderToolsSdk } from '../../../../src/host/agent/scriptRuntime/toolsSdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { interactiveChild } from '../../../../src/host/agent/scriptRuntime/interactiveChild';
import { spawnSandboxProcess, terminateSandbox } from '../../../../src/host/agent/scriptRuntime/processKernel';
import { InteractiveTurn } from '../../../../src/host/agent/scriptRuntime/interactiveTurn';
import { runScriptInSandbox } from '../../../../src/host/agent/scriptRuntime/sandbox';
import { INTERACTIVE_SCRIPT as limits } from '../../../../src/shared/constants/interactiveScript';
import { runCodeDeclaration } from '../../../../src/host/tools/programmaticDeclaration';
import { beginApprovalWait, clearApprovalWait, endApprovalWait } from '../../../../src/host/tools/toolExecutionTelemetry';

type Options = Parameters<InteractiveTurn['run']>[0];
const run = (code: string, extra: Partial<Options> = {}, turn = new InteractiveTurn()) =>
  turn.run({
    code, depth: 0, parentId: 'program-test', deadlineAt: Date.now() + 30_000,
    names: ['Read'], signal: new AbortController().signal, read: async () => 'page', ...extra,
  });

beforeEach(() => { vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test'); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearApprovalWait('program-test');
});

it('keeps all deployment modes closed', async () => {
  for (const mode of [undefined, '1', 'shadow']) {
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', mode);
    expect(await run('return 1')).toMatchObject({ error: 'UNAVAILABLE' });
  }
});

it('requires Node permissions even with an OS adapter', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'allowedNodeEnvironmentFlags')!;
  try {
    Object.defineProperty(process, 'allowedNodeEnvironmentFlags', { value: new Set(), configurable: true });
    expect(await run('return 1')).toMatchObject({ error: 'UNAVAILABLE' });
  } finally {
    Object.defineProperty(process, 'allowedNodeEnvironmentFlags', original);
  }
});

it('rejects Windows and a missing Linux wrapper at admission', async () => {
  const manager = getSandboxManager();
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    expect(await run('return 1')).toMatchObject({ error: 'UNAVAILABLE' });
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    vi.spyOn(manager, 'getStatus').mockReturnValue({
      platform: 'linux', available: false, technology: 'Bubblewrap', error: 'missing',
    });
    expect(await run('return 1')).toMatchObject({ error: 'UNAVAILABLE' });
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
});

it('fails closed when the OS probe fails', async () => {
  vi.spyOn(getSandboxManager(), 'getStatus').mockImplementation(() => { throw Error('probe'); });
  expect(await run('return 1')).toMatchObject({ error: 'UNAVAILABLE' });
});

const read = "tools.Read({file_path:'fixture'})";
describe.runIf(process.platform === 'darwin' || (process.platform === 'linux' && InteractiveTurn.supported()))('isolated process', () => {
  it('separates workflow console from the return-only contract', async () => {
    const legacy = await runScriptInSandbox({
      script: 'return typeof console', signal: new AbortController().signal,
      onRpc: async req => ({ id: req.id, ok: false }),
    });
    expect(legacy).toEqual({ ok: true, result: 'object' });
    const printed = await runScriptInSandbox({
      script: 'console.log("fixture"); return 1', signal: new AbortController().signal,
      onRpc: async req => ({ id: req.id, ok: false }),
    });
    expect(printed).toMatchObject({ ok: false, error: 'invalid process sandbox IPC frame' });
    expect(renderToolsSdk([])).toContain('只用 `return`');
    const result = await run(`return [typeof console, typeof process, typeof require, typeof fetch,
      typeof WebSocket, typeof Buffer, typeof module, typeof setTimeout, typeof agent, typeof parallel,
      typeof log, typeof args, typeof Date, typeof Math.random, typeof globalThis, typeof tools.Glob,
      typeof tools.run_code, typeof tools.workflow, typeof tools.Write, await ${read}]`);
    expect(result).toMatchObject({ ok: true, result: [...Array(19).fill('undefined'), 'page'] });
  });
  it('rejects imports, dynamic code, depth, background and unlisted calls', async () => {
    expect(await run('return import("node:fs")')).toMatchObject({ error: 'INVALID_PROGRAM' });
    expect(await run('return 1', { depth: 1 })).toMatchObject({ error: 'STOPPED' });
    for (const code of ['return eval("1")', 'return (()=>{}).constructor("return 1")()',
      'return tools.workflow({})', 'console.log(1)', 'return setTimeout(()=>{},1)']) {
      expect(await run(code, { names: ['Read', 'workflow'] })).toMatchObject({ error: 'SCRIPT_FAILED' });
    }
    expect(await run("return tools.Read({file_path:'x',background:true})")).toMatchObject({ error: 'TOOL_FAILED' });
  });
  it('rejects unawaited calls and cancels the adapter before returning', async () => {
    let cancelled = false;
    const outcome = await run(`${read}; return 1`, {
      read: (_, __, signal) => new Promise(resolve => signal.addEventListener('abort', () => {
        cancelled = true;
        resolve('late');
      })),
    });
    expect(outcome).toMatchObject({ error: 'UNFINISHED' });
    expect(cancelled).toBe(true);
  });
  it('propagates a parent stop, discards late data and reaps the group', async () => {
    const parent = new AbortController();
    const adapter = vi.fn(async (_name: string, _args: Record<string, unknown>, signal: AbortSignal) => {
      parent.abort();
      await delay(10);
      return signal.aborted ? 'late' : 'unexpected';
    });
    const outcome = await run(`await ${read}; return await ${read}`, { signal: parent.signal, read: adapter });
    expect(outcome).toMatchObject({ ok: false, error: 'STOPPED' });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls[0][2].aborted).toBe(true);
    if (!('stats' in outcome)) throw Error('no process');
    expect(() => process.kill(-outcome.stats.pid, 0)).toThrow(/ESRCH/);
  });

  it('pins ceilings and enforces UTF-8 source and context bounds', async () => {
    expect(limits).toMatchObject({
      activeMs: 60_000, cpuMs: 5_000, oldGenerationMiB: 256, sourceBytes: 65536,
      frameBytes: 4194304, backlogBytes: 8388608, calls: 64, concurrency: 4,
      turnCalls: 128, turnBytes: 33554432, turnFailures: 3, outputBytes: 32768,
    });
    const code = 'return 1;//'.padEnd(limits.sourceBytes - 3) + '界';
    expect(await run(code)).toMatchObject({ ok: true });
    expect(await run(code + 'a')).toMatchObject({ error: 'INVALID_PROGRAM' });
    expect(await run("return '界'", { remainingOutputBytes: 4 })).toMatchObject({ error: 'OUTPUT_LIMIT' });
    expect(await run("return 'a'.repeat(32767)")).toMatchObject({ error: 'OUTPUT_LIMIT' });
  });

  it('counts calls across serial programs, rejects 65 and stops repeated failures', async () => {
    const turn = new InteractiveTurn();
    const loop = (n: number) => `for(let i=0;i<${n};i++) await ${read}; return true`;
    for (let i = 0; i < 2; i++) {
      expect(await run(loop(64), {}, turn)).toMatchObject({ ok: true, stats: { calls: 64 } });
    }
    expect(await run(loop(1), {}, turn)).toMatchObject({ error: 'TURN_LIMIT' });
    expect(await run(loop(65))).toMatchObject({ error: 'CALL_LIMIT' });
    const errors = new InteractiveTurn();
    for (let i = 0; i < 3; i++) {
      expect(await run('throw Error()', {}, errors)).toMatchObject({ error: 'SCRIPT_FAILED' });
    }
    expect(await run('return 1', {}, errors)).toMatchObject({ error: 'TURN_LIMIT' });
  });

  it('admits four concurrent reads, stops at five and bounds unconsumed results', async () => {
    const batch = (n: number) => `return await Promise.all(Array.from({length:${n}},()=>${read}))`;
    const slow = { read: async () => delay(60, 'ok') };
    expect(await run(batch(4), slow)).toMatchObject({ ok: true, stats: { peakActive: 4 } });
    expect(await run(batch(5), slow)).toMatchObject({ error: 'CONCURRENCY_LIMIT', stats: { peakActive: 4 } });
    const big = 'a'.repeat(3 * 1024 * 1024);
    expect(await run(batch(4), { read: async () => big })).toMatchObject({ error: 'BACKLOG_LIMIT' });
    expect(await run(`return await ${read}`, { read: async () => big + big })).toMatchObject({ error: 'FRAME_LIMIT' });
    expect(await run("return '界'.repeat(1500000)")).toMatchObject({ error: 'FRAME_LIMIT' });
  });

  it('streams 9 MiB of real file pages losslessly and debits the whole turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'program-pages-'));
    const file = join(dir, 'fixture');
    const size = 3 * 1024 * 1024;
    const bytes = Buffer.concat(['甲','乙','丙'].map(c => Buffer.from(c.repeat(size / 3))));
    try {
      writeFileSync(file, bytes);
      const turn = new InteractiveTurn();
      const options: Partial<Options> = {
        read: async (_, args) => {
          const handle = await open(file, 'r');
          try {
            const buffer = Buffer.alloc(size);
            const page = await handle.read(buffer, 0, size, (Number(args.offset) - 1) * size);
            return buffer.subarray(0, page.bytesRead).toString();
          } finally { await handle.close(); }
        },
      };
      const code = `let total=0;
        for (let offset=1; offset<=3; offset++) {
          const page = await tools.Read({file_path:'fixture',offset});
          if (page !== '甲乙丙'[offset-1].repeat(1048576)) throw Error();
          total += page.length;
        }
        return total;`;
      for (let i = 0; i < 3; i++) {
        const result = await run(code, options, turn);
        expect(result).toMatchObject({ ok: true, result: size, stats: { calls: 3 } });
        if (!('stats' in result)) throw Error('no sample');
        expect(result.stats.peakRss).toBeGreaterThan(0);
        expect(result.stats.peakBacklog).toBeLessThanOrEqual(limits.backlogBytes);
        expect(() => process.kill(-result.stats.pid, 0)).toThrow(/ESRCH/);
        process.stdout.write(JSON.stringify(result.stats) + '\n');
      }
      expect(await run(code, options, turn)).toMatchObject({ error: 'TURN_LIMIT' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 15000);

  it('uses the parent approval union but never extends the absolute deadline', async () => {
    const approval = async () => {
      beginApprovalWait('program-test');
      beginApprovalWait('program-test');
      await delay(2200);
      endApprovalWait('program-test');
      endApprovalWait('program-test');
      return 1;
    };
    expect(await run(`return await ${read}`, { timeoutMs: 2000, read: approval })).toMatchObject({ ok: true });
    expect(await run(`return await ${read}`, { deadlineAt: Date.now() + 400, read: approval })).toMatchObject({ error: 'TIME_LIMIT' });
    expect(await run('await new Promise(()=>{})', { timeoutMs: 200 })).toMatchObject({ error: 'TIME_LIMIT' });
  }, 15000);

  it('bounds a busy microtask even when the host stops supervising', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'program-orphan-'));
    try {
      const child = spawnSandboxProcess(cwd, true, limits.oldGenerationMiB, interactiveChild);
      const closed = new Promise(resolve => child.once('close', resolve));
      const guard = setTimeout(() => { void terminateSandbox(child); }, 8000);
      let output = '';
      try {
        child.stdout.setEncoding('utf8').on('data', chunk => { output += String(chunk); });
        child.stdin.write(JSON.stringify({ names: [], code: 'await 0; while(true){}', activeMs: 300 }) + '\n');
        expect(await closed).toBe(1);
        expect(output).toContain('TIME_LIMIT');
        if (!child.pid) throw Error('no process');
        expect(() => process.kill(-child.pid!, 0)).toThrow(/ESRCH/);
      } finally {
        clearTimeout(guard);
        await terminateSandbox(child);
      }
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }, 12000);

  it('reaps a busy process at the CPU limit', async () => {
    // On a shared worker, 5 seconds of CPU can take much longer than
    // 5 wall seconds. Keep the harness alive through the active deadline.
    const outcome = await run('while(true){}', { deadlineAt: Date.now() + limits.activeMs });
    expect(outcome).toMatchObject({ error: 'CPU_LIMIT' });
    if (!('stats' in outcome)) throw Error('no sample');
    expect(outcome.stats.cpuMs).toBeGreaterThanOrEqual(5000);
    expect(() => process.kill(outcome.stats.pid, 0)).toThrow(/ESRCH/);
    expect(() => process.kill(-outcome.stats.pid, 0)).toThrow(/ESRCH/);
    process.stdout.write(JSON.stringify(outcome.stats) + '\n');
  }, limits.activeMs + 10000);

  it('admits exactly the arguments the declared signatures name', async () => {
    const samples: Record<string, unknown> = {
      file_path: 'fixture', pattern: '*', path: 'sub', offset: 1, limit: 1, encoding: 'gbk', cursor: 'c',
      scan: { literal: 'x' }, sort: 'name', respect_gitignore: false,
    };
    // The argument names a signature lists inside `input: { ... }`, nested braces kept together.
    const names = (signature: string) => {
      const body = signature.slice(signature.indexOf('input: {') + 8, signature.indexOf('}): Promise'));
      const parts: string[] = [];
      let depth = 0;
      let part = '';
      for (const ch of body) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
        if (ch === ',' && depth === 0) { parts.push(part); part = ''; } else part += ch;
      }
      parts.push(part);
      return parts.map(item => item.split('?')[0].split(':')[0].trim()).filter(Boolean);
    };
    // Every declared argument reaches the host's adapter as given.
    for (const { schema, signature } of runCodeDeclaration.children) {
      const args = Object.fromEntries(names(signature).map(name => [name, samples[name]]));
      expect(Object.keys(args).length, schema.name).toBeGreaterThan(2);
      const seen: unknown[] = [];
      expect(await run(`return tools.${schema.name}(${JSON.stringify(args)})`, {
        names: [schema.name], read: async (_name, input) => { seen.push(input); return 'page'; },
      })).toMatchObject({ ok: true, result: 'page' });
      expect(seen).toEqual([args]);
    }
    // A wrong shape, or a name no signature lists, stops before the adapter is asked.
    for (const call of [
      'tools.Read({})', "tools.Read({file_path:'x', encoding:'latin1'})", "tools.Read({file_path:'x', cursor: 7})",
      "tools.Read({file_path:'x', scan:{literal:''}})",
      "tools.Read({file_path:'x', scan:{literal:'a', extra:1}})", "tools.Read({file_path:'x', background:true})",
      "tools.Glob({pattern:'*', sort:'owner'})", "tools.Glob({pattern:'*', respect_gitignore:'no'})",
      "tools.Glob({pattern:'*', path: 7})",
    ]) {
      let asked = 0;
      expect(await run(`return await ${call}`, { names: ['Read', 'Glob'], read: async () => { asked++; return 'page'; } }), call)
        .toMatchObject({ error: 'TOOL_FAILED' });
      expect(asked, call).toBe(0);
    }
  }, 60000);
});
