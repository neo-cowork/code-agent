// ============================================================================
// LSP process ownership — watchdog spawn error fault-injection regression (I1)
// ============================================================================
// Pins that EAGAIN / EMFILE / synchronous spawn failures when launching the
// detached ownership watchdog never emit an unhandled 'error' event that crashes
// the host, preserve the registered language-server record, and clear stale
// watchdog state so subsequent registrations retry launching the watchdog.
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn as realSpawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const spawnState = vi.hoisted(() => ({
  watchdogSpawn: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: ((command: string, args?: readonly string[], options?: unknown) => {
      if (command === process.execPath && Array.isArray(args) && args[0] === '-e') {
        return spawnState.watchdogSpawn(command, args, options);
      }
      return actual.spawn(command, args as string[], options as never);
    }) as typeof actual.spawn,
  };
});

import { registerOwnedLanguageServer } from '../../../../src/host/lsp/processOwnership';

interface FakeWatchdogChild extends EventEmitter {
  pid: number | undefined;
  unref: ReturnType<typeof vi.fn>;
}

function makeFakeWatchdog(pid: number | undefined): FakeWatchdogChild {
  const emitter = new EventEmitter() as FakeWatchdogChild;
  emitter.pid = pid;
  emitter.unref = vi.fn();
  return emitter;
}

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`spawn ${code}`), {
    code,
    syscall: 'spawn',
  });
}

function readRecords(dataDir: string): Array<Record<string, unknown>> {
  const file = path.join(dataDir, 'lsp', 'owned-processes.json');
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
}

function readActions(dataDir: string): Array<Record<string, unknown>> {
  const file = path.join(dataDir, 'lsp', 'owned-process-actions.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('LSP ownership watchdog spawn failure handling (I1)', () => {
  let dataDir: string;
  const priorDataDir = process.env.CODE_AGENT_DATA_DIR;
  const cleanupPids: number[] = [];

  function spawnLivePid(): number {
    const sleeper = realSpawn(process.execPath, ['--eval', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore',
    });
    sleeper.unref();
    if (typeof sleeper.pid !== 'number') throw new Error('failed to spawn sleeper');
    cleanupPids.push(sleeper.pid);
    return sleeper.pid;
  }

  beforeEach(() => {
    spawnState.watchdogSpawn.mockReset();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-watchdog-err-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });

  afterEach(async () => {
    for (const pid of cleanupPids.splice(0)) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (priorDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = priorDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('handles async EAGAIN and EMFILE watchdog errors without crashing and retries on next registration', async () => {
    const failedEagain = makeFakeWatchdog(undefined);
    const failedEmfile = makeFakeWatchdog(999_999_991);
    const healthyWatchdog = makeFakeWatchdog(spawnLivePid());

    spawnState.watchdogSpawn
      .mockReturnValueOnce(failedEagain)
      .mockReturnValueOnce(failedEmfile)
      .mockReturnValueOnce(healthyWatchdog);

    const first = registerOwnedLanguageServer({
      pid: process.pid,
      executable: '/fake/typescript-language-server',
      args: ['--stdio'],
      serverName: 'typescript-language-server',
      language: 'typescript',
      workspaceRoot: '/test-ws',
      dataDir,
    });
    expect(first.pid).toBe(process.pid);

    await new Promise<void>((resolve, reject) => {
      setImmediate(() => {
        try {
          failedEagain.emit('error', errnoError('EAGAIN'));
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });

    const second = registerOwnedLanguageServer({
      pid: process.pid,
      executable: '/fake/pyright-langserver',
      args: ['--stdio'],
      serverName: 'pyright',
      language: 'python',
      workspaceRoot: '/test-ws',
      dataDir,
    });
    expect(second.language).toBe('python');

    await new Promise<void>((resolve, reject) => {
      setImmediate(() => {
        try {
          failedEmfile.emit('error', errnoError('EMFILE'));
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });

    // Third registration must retry spawning the watchdog because prior spawns failed,
    // then fourth registration must reuse the live watchdog without spawning again.
    registerOwnedLanguageServer({
      pid: process.pid,
      executable: '/fake/gopls',
      args: [],
      serverName: 'gopls',
      language: 'go',
      workspaceRoot: '/test-ws',
      dataDir,
    });
    registerOwnedLanguageServer({
      pid: process.pid,
      executable: '/fake/rust-analyzer',
      args: [],
      serverName: 'rust-analyzer',
      language: 'rust',
      workspaceRoot: '/test-ws',
      dataDir,
    });

    expect(spawnState.watchdogSpawn).toHaveBeenCalledTimes(3);
    expect(readRecords(dataDir)).toHaveLength(4);

    const errorRows = readActions(dataDir).filter((row) => row.action === 'watchdog-error');
    expect(errorRows.map((row) => row.reason)).toEqual(['EAGAIN', 'EMFILE']);
  });

  it('handles synchronous watchdog spawn throw without losing ownership registration', () => {
    spawnState.watchdogSpawn.mockImplementationOnce(() => {
      throw errnoError('ENOMEM');
    });

    const record = registerOwnedLanguageServer({
      pid: process.pid,
      executable: '/fake/typescript-language-server',
      args: ['--stdio'],
      serverName: 'typescript-language-server',
      language: 'typescript',
      workspaceRoot: '/test-ws-sync',
      dataDir,
    });

    expect(record.workspaceRoot).toBe('/test-ws-sync');
    expect(readRecords(dataDir)).toHaveLength(1);
    const errorRows = readActions(dataDir).filter((row) => row.action === 'watchdog-error');
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0]?.reason).toBe('ENOMEM');
  });
});
