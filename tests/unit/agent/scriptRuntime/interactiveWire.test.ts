import type { SpawnOptions } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractiveTurn } from '../../../../src/host/agent/scriptRuntime/interactiveTurn';

// Faults at the process boundary only. Retain the real OS wrapper, Node
// permission flags, pipes and termination path. Never inject into workflow.
const wire = vi.hoisted(() => ({ source: '', launches: 0, protected: false }));
vi.mock('node:child_process', async importOriginal => {
  const native = await importOriginal<typeof import('node:child_process')>();
  return {
    ...native,
    spawn(command: string, args: string[], options: SpawnOptions) {
      if (!wire.source || !args?.includes('--eval')) return native.spawn(command, args, options);
      wire.launches++;
      wire.protected = (process.platform === 'darwin'
        ? command === '/usr/bin/sandbox-exec' && args.some(a => a.includes('(deny network*)') && a.includes('(deny file-write*)'))
        : command === 'bwrap' && args.includes('--unshare-all'))
        && args.includes('--permission') && args.includes('--max-old-space-size=256')
        && !args.some(arg => arg.startsWith('--allow-'));
      return native.spawn(command, [...args.slice(0, -1), wire.source], options);
    },
  };
});

afterEach(() => { vi.unstubAllEnvs(); wire.source = ''; });

describe.runIf(process.platform === 'darwin' || (process.platform === 'linux' && InteractiveTurn.supported()))('hostile peer', () => {
  it.each([
    ['probe exit', 'process.exit(1)', 'UNAVAILABLE'],
    ['no newline', "process.stdout.write('x'.repeat(4194305));process.stdin.resume()", 'FRAME_LIMIT'],
    ['bad bytes', 'process.stdout.write(Buffer.from([255,10]));process.stdin.resume()', 'INVALID_FRAME'],
    ['bad JSON', "process.stdout.write('{]\\n');process.stdin.resume()", 'INVALID_FRAME'],
    ['partial EOF', "process.stdout.write('{')", 'INVALID_FRAME'],
    ['unknown primitive', `process.stdout.write('{"type":"ready"}\\n{"type":"agent"}\\n');process.stdin.resume()`, 'INVALID_FRAME'],
  ])('fails closed on %s', async (_, source, error) => {
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test');
    wire.source = source;
    wire.launches = 0;
    wire.protected = false;
    const read = vi.fn(async () => 'page');
    const value = await new InteractiveTurn().run({
      code: 'return 1', depth: 0, parentId: 'fault', deadlineAt: Date.now() + 5000,
      names: ['Read'], signal: new AbortController().signal, read,
    });
    expect(wire.launches).toBe(1);
    expect(wire.protected).toBe(true);
    expect(value).toMatchObject({ ok: false, error });
    expect(read).not.toHaveBeenCalled();
    if (!('stats' in value)) throw Error('no process');
    expect(value.stats.pid).toBeGreaterThan(0);
    expect(() => process.kill(-value.stats.pid, 0)).toThrow(/ESRCH/);
  });
});
