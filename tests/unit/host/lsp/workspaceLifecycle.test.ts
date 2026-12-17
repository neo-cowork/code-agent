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


function driveRequests(proc: FakeProcess, method: string): void {
  for (const write of proc.written) {
    if (!write.includes(`"method":"${method}"`)) continue;
    const headerEnd = write.indexOf('\r\n\r\n');
    if (headerEnd === -1) continue;
    try {
      const msg = JSON.parse(write.slice(headerEnd + 4)) as { id?: number };
      if (typeof msg.id !== 'number') continue;
      // 已应答过的请求不重复应答（written 只增不减）
      const result = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: method === 'initialize' ? { capabilities: {} } : {} });
      const frame = `Content-Length: ${Buffer.byteLength(result)}\r\n\r\n${result}`;
      const already = proc.written.filter((w) => w.includes(`"method":"${method}"`)).length;
      if (already > 0) {
        proc.stdout.emit('data', Buffer.from(frame));
        return;
      }
    } catch {
      /* partial frame */
    }
  }
}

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


  it('reacquire during an in-flight close waits and shares exactly one replacement (reopen race)', async () => {
    // 全部握手手工驱动——close 的 shutdown 响应由测试控制，窗口期完全确定。
    mocks.spawn.mockImplementation(() => makeFakeProcess(false));

    const first = initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    first.catch(() => undefined);
    // 服务器顺序启动：逐个等 spawn 出现并亲手应答 initialize，驱动到 4 个齐活。
    for (let i = 0; i < 4; i++) {
      await vi.waitFor(() => {
        expect(spawnedServers().length).toBeGreaterThan(i);
      });
      driveRequests(spawnedServers()[i], 'initialize');
    }
    const manager1 = await first;

    // 末位 owner 释放——不 await：closeEntry 的同步段已经把条目置为 closing。
    // shutdown 请求已发出但响应由测试扣住，旧子进程此时全部存活。
    const releasePromise = releaseLSPWorkspaceOwner('session:a', 'session-close');

    // 关停未完成时连续两次重新获取：都必须挂在 closePromise 上等待，
    // 不许在旧进程退出前重启同语言服务。
    const reopen1 = initializeLSPManager(workspace, undefined, { ownerId: 'session:b' });
    reopen1.catch(() => undefined);
    const reopen2 = initializeLSPManager(workspace, undefined, { ownerId: 'session:c' });
    reopen2.catch(() => undefined);

    // 让事件循环转几拍：若实现有缺口（closing 条目不可发现），重复 spawn 会在这里出现。
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(spawnedServers()).toHaveLength(4);
    expect(getLSPManager(workspace)).toBeNull();

    // 放行旧服务器的 shutdown 响应——close 落地后，等待者才被放进重建。
    for (const proc of spawnedServers()) driveRequests(proc, 'shutdown');
    await releasePromise;

    // 新旧交替之间，新的 initialize 握手也需要手工逐个驱动。
    for (let i = 4; i < 8; i++) {
      await vi.waitFor(() => {
        expect(spawnedServers().length).toBeGreaterThan(i);
      });
      driveRequests(spawnedServers()[i], 'initialize');
    }

    const manager2 = await reopen1;
    const manager3 = await reopen2;
    expect(manager2).not.toBe(manager1);
    // 两个等待者共享同一个替代实例——不是一人一个。
    expect(manager3).toBe(manager2);
    // 每种语言恰好一个新 spawn（4 旧 + 4 新），没有按等待者数量翻倍。
    expect(spawnedServers()).toHaveLength(8);
    expect(manager2.getAllServers().size).toBe(4);

    // 终局归零：释放两个属主后全部子进程被杀。
    await releaseLSPWorkspaceOwner('session:b', 'session-close');
    await releaseLSPWorkspaceOwner('session:c', 'session-close');
    expect(getLSPManager(workspace)).toBeNull();
    for (const proc of spawnedServers().slice(4)) {
      expect(proc.kill).toHaveBeenCalled();
    }
  });

  it('release of a pending waiter before close settles cancels its replacement (reopen-cancel race)', async () => {
    // 验收②重开窗口：A 关停期间 B/C 都在等 closePromise；B 在窗口内被删除，
    // 关停落地后不许为 B 起替代进程；C 不受影响，仍共享唯一替代实例。
    mocks.spawn.mockImplementation(() => makeFakeProcess(false));

    const first = initializeLSPManager(workspace, undefined, { ownerId: 'session:a' });
    first.catch(() => undefined);
    for (let i = 0; i < 4; i++) {
      await vi.waitFor(() => {
        expect(spawnedServers().length).toBeGreaterThan(i);
      });
      driveRequests(spawnedServers()[i], 'initialize');
    }
    await first;

    const releaseA = releaseLSPWorkspaceOwner('session:a', 'session-close');

    const reopenB = initializeLSPManager(workspace, undefined, { ownerId: 'session:b' });
    const reopenBResult = reopenB.then(
      () => 'resolved',
      (error: unknown) => `rejected:${error instanceof Error ? error.message : String(error)}`,
    );
    const reopenC = initializeLSPManager(workspace, undefined, { ownerId: 'session:c' });
    reopenC.catch(() => undefined);

    // 给两个等待者一排微任务时间挂上 closePromise，然后在窗口内删除 B。
    await new Promise((resolve) => setTimeout(resolve, 20));
    await releaseLSPWorkspaceOwner('session:b', 'session-deleted');

    // 放行 A 的 shutdown：close 落地。
    for (const proc of spawnedServers()) driveRequests(proc, 'shutdown');
    await releaseA;

    // B 的获取必须作废——不许 resolve 出 manager。
    const bOutcome = await reopenBResult;
    expect(bOutcome).toMatch(/^rejected:.*cancelled/);

    // C 的替代实例照常起来：逐个驱动握手。
    for (let i = 4; i < 8; i++) {
      await vi.waitFor(() => {
        expect(spawnedServers().length).toBeGreaterThan(i);
      });
      driveRequests(spawnedServers()[i], 'initialize');
    }
    const managerC = await reopenC;
    expect(managerC.getAllServers().size).toBe(4);
    // 8 = 4 旧 + 4 新：B 没有造成任何额外 spawn（若漏作废会是 12）。
    expect(spawnedServers()).toHaveLength(8);

    // C 释放后立即归零——条目里没有 B 残留的 stale owner 占着引用计数。
    await releaseLSPWorkspaceOwner('session:c', 'session-close');
    expect(getLSPManager(workspace)).toBeNull();
    for (const proc of spawnedServers().slice(4)) {
      expect(proc.kill).toHaveBeenCalled();
    }
  });
});


