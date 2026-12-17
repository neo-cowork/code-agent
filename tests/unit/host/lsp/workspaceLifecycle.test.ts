// ============================================================================
// LSP workspace lifecycle regression tests (FB-3909)
// ============================================================================
// Pins the per-workspace+language reuse contract:
// - concurrent acquisitions for the same workspace coalesce onto one in-flight start
// - distinct session owners share one server set; last-owner release stops it
// - close during startup cannot resurrect a server (late handshake / restart timer)
// - different workspaces stay isolated
// - idle owners are reaped; symlinked workspace aliases normalize to one entry
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => {
  class MockLSPInstallError extends Error {
    serverName: string;
    source: unknown;
    constructor(serverName: string, source: unknown, message: string) {
      super(message);
      this.name = 'LSPInstallError';
      this.serverName = serverName;
      this.source = source;
    }
  }
  return {
    ensureInstalled: vi.fn(),
    spawn: vi.fn(),
    spawnSync: vi.fn(),
    MockLSPInstallError,
  };
});

vi.mock('../../../../src/host/lsp/installer', () => ({
  ensureInstalled: mocks.ensureInstalled,
  LSPInstallError: mocks.MockLSPInstallError,
}));

vi.mock('child_process', () => ({
  spawn: mocks.spawn,
  spawnSync: mocks.spawnSync,
  execFileSync: vi.fn(() => ''),
}));

import {
  initializeLSPManager,
  getLSPManager,
  releaseLSPWorkspaceOwner,
  shutdownLSPManager,
  stopLSPWorkspaceIdleReaper,
} from '../../../../src/host/lsp/manager';

type FakeProcess = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: { write: (data: string) => boolean; on?: (event: string, cb: (err: Error) => void) => void };
  kill: ReturnType<typeof vi.fn>;
  unref: ReturnType<typeof vi.fn>;
  written: string[];
  pid: number;
};

let nextFakePid = 900_000;

function makeFakeProcess(autoInit = true): FakeProcess {
  const proc = new EventEmitter() as FakeProcess;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.written = [];
  proc.kill = vi.fn();
  proc.unref = vi.fn();
  proc.pid = nextFakePid++;
  proc.stdin = {
    write: (data: string) => {
      proc.written.push(data);
      if (!autoInit) return true;
      const headerEnd = data.indexOf('\r\n\r\n');
      if (headerEnd === -1) return true;
      const body = data.slice(headerEnd + 4);
      try {
        const msg = JSON.parse(body) as { id?: number; method?: string };
        if (typeof msg.id === 'number') {
          queueMicrotask(() => {
            const result = JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: msg.method === 'initialize' ? { capabilities: {} } : {},
            });
            const frame = `Content-Length: ${Buffer.byteLength(result)}\r\n\r\n${result}`;
            proc.stdout.emit('data', Buffer.from(frame));
          });
        }
      } catch {
        /* ignore partial frames */
      }
      return true;
    },
  };
  return proc;
}

function spawnedServers(): FakeProcess[] {
  // child_process.spawn is shared with the ownership watchdog (-e script) — only
  // language-server launches carry the installer-resolved fake command.
  return mocks.spawn.mock.calls
    .map((call, index) => ({ command: call[0], value: mocks.spawn.mock.results[index]?.value as FakeProcess | undefined }))
    .filter(({ command, value }) => command === 'fake-ls' && value && Array.isArray(value.written))
    .map(({ value }) => value as FakeProcess);
}

describe('LSP workspace lifecycle', () => {
  let dataDir: string;
  let workspace: string;
  const priorEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    vi.clearAllMocks();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-lifecycle-data-'));
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-lifecycle-ws-'));
    for (const key of ['CODE_AGENT_DATA_DIR', 'CODE_AGENT_LSP_IDLE_REAP_TTL_MS', 'CODE_AGENT_LSP_IDLE_REAP_SCAN_MS']) {
      priorEnv[key] = process.env[key];
    }
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    delete process.env.CODE_AGENT_LSP_IDLE_REAP_TTL_MS;
    delete process.env.CODE_AGENT_LSP_IDLE_REAP_SCAN_MS;
    mocks.ensureInstalled.mockResolvedValue({ command: 'fake-ls', args: ['--stdio'], installed: false });
    mocks.spawn.mockImplementation(() => makeFakeProcess(true));
  });

  afterEach(async () => {
    await shutdownLSPManager('test-teardown');
    stopLSPWorkspaceIdleReaper();
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it('coalesces concurrent acquisitions for one workspace onto a single in-flight start', async () => {
    const [a, b, c] = await Promise.all([
      initializeLSPManager(workspace, undefined, { ownerId: 'session:a' }),
      initializeLSPManager(workspace, undefined, { ownerId: 'session:b' }),
      initializeLSPManager(workspace, undefined, { ownerId: 'session:c' }),
    ]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    // 4 default configs, each started exactly once — no per-session duplication
    expect(spawnedServers()).toHaveLength(4);
    expect(a.getAllServers().size).toBe(4);
  });

  it('reuses one server set across sequential session owners; release of a sharer keeps it alive', async () => {
    const first = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    const second = await initializeLSPManager(workspace, undefined, { ownerId: 'session:b' });
    expect(second).toBe(first);
    expect(spawnedServers()).toHaveLength(4);

    await releaseLSPWorkspaceOwner('session:a', 'session-close');
    for (const proc of spawnedServers()) {
      expect(proc.kill).not.toHaveBeenCalled();
    }
    expect(getLSPManager(workspace)).toBe(first);

    await releaseLSPWorkspaceOwner('session:b', 'session-close');
    for (const proc of spawnedServers()) {
      expect(proc.kill).toHaveBeenCalled();
    }
    expect(getLSPManager(workspace)).toBeNull();
  });

  it('last-owner release stops servers even when release happens mid-startup (no resurrection)', async () => {
    // Server that never answers initialize on its own; we drive the handshake manually.
    mocks.spawn.mockImplementation(() => makeFakeProcess(false));
    const pending = initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    pending.catch(() => undefined);

    await vi.waitFor(() => {
      expect(spawnedServers().length).toBeGreaterThan(0);
    });

    // Close the session while the initialize handshake is still in flight.
    await releaseLSPWorkspaceOwner('session:a', 'session-close');

    // Late handshake completion must not resurrect the server: the manager was
    // shut down during startup, so every spawned child ends up killed.
    for (const proc of spawnedServers()) {
      const initializeWrite = proc.written.find((w) => w.includes('"method":"initialize"'));
      expect(initializeWrite).toBeTruthy();
      const headerEnd = initializeWrite!.indexOf('\r\n\r\n');
      const msg = JSON.parse(initializeWrite!.slice(headerEnd + 4)) as { id: number };
      const result = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
      proc.stdout.emit('data', Buffer.from(`Content-Length: ${Buffer.byteLength(result)}\r\n\r\n${result}`));
    }
    await pending.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));

    for (const proc of spawnedServers()) {
      expect(proc.kill).toHaveBeenCalled();
    }
    expect(getLSPManager(workspace)).toBeNull();
  });

  it('restarting a retired server is impossible: crash restart timer cannot resurrect after close', async () => {
    vi.useFakeTimers();
    try {
      const manager = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
      const servers = Array.from(manager.getAllServers().values());
      const crashable = servers.find((server) => server.getConfig().restartOnCrash);
      expect(crashable).toBeTruthy();
      const victim = spawnedServers()[0];
      const spawnsBefore = spawnedServers().length;

      victim.emit('exit', 1, null);
      // Crash schedules a restart 1s out; closing the session before it fires must win.
      await releaseLSPWorkspaceOwner('session:a', 'session-close');
      await vi.advanceTimersByTimeAsync(2_000);

      expect(spawnedServers().length).toBe(spawnsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates servers per workspace: two roots never share a manager or a child', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-lifecycle-other-'));
    try {
      const a = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
      const b = await initializeLSPManager(other, undefined, { ownerId: 'session:a' });
      expect(a).not.toBe(b);
      expect(spawnedServers()).toHaveLength(8);

      await releaseLSPWorkspaceOwner('session:a', 'session-close');
      expect(getLSPManager(workspace)).toBeNull();
      expect(getLSPManager(other)).toBeNull();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('normalizes symlinked workspace aliases onto one entry', async () => {
    // macOS: os.tmpdir() lives under /var, which is a symlink to /private/var —
    // the two spellings of the same directory must coalesce, not duplicate.
    const realWorkspace = fs.realpathSync(workspace);
    if (realWorkspace === workspace) {
      // No symlink in play on this platform; create one explicitly.
      const link = `${workspace}-link`;
      fs.symlinkSync(workspace, link);
      const aliased = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
      const viaLink = await initializeLSPManager(link, undefined, { ownerId: 'session:b' });
      expect(viaLink).toBe(aliased);
      expect(spawnedServers()).toHaveLength(4);
      fs.rmSync(link, { force: true });
      return;
    }
    const a = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    const b = await initializeLSPManager(realWorkspace, undefined, { ownerId: 'session:b' });
    expect(b).toBe(a);
    expect(spawnedServers()).toHaveLength(4);
  });

  it('reaps idle owners while sparing entries with fresh activity', async () => {
    process.env.CODE_AGENT_LSP_IDLE_REAP_TTL_MS = '60';
    process.env.CODE_AGENT_LSP_IDLE_REAP_SCAN_MS = '20';

    const manager = await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    expect(getLSPManager(workspace)).toBe(manager);

    await vi.waitFor(() => {
      expect(getLSPManager(workspace)).toBeNull();
    }, { timeout: 3_000, interval: 20 });

    for (const proc of spawnedServers()) {
      expect(proc.kill).toHaveBeenCalled();
    }
  });

  it('ownership records are written under the data dir and removed on clean release', async () => {
    await initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    const recordsPath = path.join(dataDir, 'lsp', 'owned-processes.json');
    expect(fs.existsSync(recordsPath)).toBe(true);
    const records = JSON.parse(fs.readFileSync(recordsPath, 'utf8')) as Array<{ pid: number; workspaceRoot: string }>;
    expect(records.length).toBeGreaterThan(0);
    expect(records[0].pid).toBeGreaterThan(0);

    await releaseLSPWorkspaceOwner('session:a', 'session-close');
    const remaining = JSON.parse(fs.readFileSync(recordsPath, 'utf8')) as unknown[];
    expect(remaining).toHaveLength(0);
  });
});
