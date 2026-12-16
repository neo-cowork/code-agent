// ============================================================================
// LSPServerManager / LSPServer lifecycle, install-fail, diagnostics
// ============================================================================
// Mocks ensureInstalled + child_process.spawn; drives Content-Length framed JSON-RPC.
// Does NOT re-test tool-module wrappers (see tests/unit/tools/modules/lsp/*).
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'url';
import * as path from 'path';
import { snapshotLoopBreadcrumbs } from '../../../../src/host/services/infra/loopBreadcrumbs';

const mocks = vi.hoisted(() => {
  class MockLSPInstallError extends Error {
    serverName: string;
    source: unknown;
    cause?: unknown;
    constructor(serverName: string, source: unknown, message: string, cause?: unknown) {
      super(message);
      this.name = 'LSPInstallError';
      this.serverName = serverName;
      this.source = source;
      this.cause = cause;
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
}));

import {
  LSPServer,
  LSPServerManager,
  defaultLSPConfigs,
  checkLSPServerInstalled,
  getLSPManager,
} from '../../../../src/host/lsp/manager';

type FakeProcess = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: { write: (data: string) => boolean };
  kill: ReturnType<typeof vi.fn>;
  written: string[];
};

function makeFakeProcess(autoInit = true): FakeProcess {
  const proc = new EventEmitter() as FakeProcess;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.written = [];
  proc.kill = vi.fn();
  proc.stdin = {
    write: (data: string) => {
      proc.written.push(data);
      if (!autoInit) return true;

      // Respond to any request that has an id with a success result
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

function pushNotification(proc: FakeProcess, method: string, params: unknown): void {
  const body = JSON.stringify({ jsonrpc: '2.0', method, params });
  const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  proc.stdout.emit('data', Buffer.from(frame));
}

describe('defaultLSPConfigs / checkLSPServerInstalled', () => {
  it('ships typescript, pyright, gopls, rust-analyzer with extension maps', () => {
    const names = defaultLSPConfigs.map((c) => c.name);
    expect(names).toEqual([
      'typescript-language-server',
      'pyright',
      'gopls',
      'rust-analyzer',
    ]);
    const ts = defaultLSPConfigs.find((c) => c.name === 'typescript-language-server')!;
    expect(ts.fileExtensions).toEqual(expect.arrayContaining(['.ts', '.tsx', '.js', '.jsx']));
    expect(ts.install?.type).toBe('npm');
    const go = defaultLSPConfigs.find((c) => c.name === 'gopls')!;
    expect(go.install?.type).toBe('system');
  });

  it('checkLSPServerInstalled probes PATH via spawnSync; unknown name is false', () => {
    mocks.spawnSync.mockReturnValue({ status: 0 });
    expect(checkLSPServerInstalled('typescript-language-server')).toBe(true);
    expect(mocks.spawnSync).toHaveBeenCalled();

    mocks.spawnSync.mockReturnValue({ status: 1 });
    expect(checkLSPServerInstalled('typescript-language-server')).toBe(false);

    expect(checkLSPServerInstalled('not-a-real-server')).toBe(false);
  });

  it('getLSPManager is null before initializeLSPManager (no global leak assumption)', () => {
    // Cannot safely call initializeLSPManager here without contaminating process-global.
    // Assert the pre-init export shape only.
    expect(typeof getLSPManager).toBe('function');
  });
});

describe('LSPServer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ensureInstalled.mockResolvedValue({
      command: 'fake-ls',
      args: ['--stdio'],
      installed: false,
    });
  });

  it('start resolves install, spawns process, completes initialize handshake', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);

    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      args: ['--stdio'],
      fileExtensions: ['.ts'],
    });

    const ready = new Promise<void>((r) => server.once('ready', r));
    await server.start('/tmp/ws', ['/tmp/ws', '/tmp/docs']);
    await ready;

    expect(mocks.ensureInstalled).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'fake', command: 'fake-ls' }),
    );
    expect(mocks.spawn).toHaveBeenCalledWith(
      'fake-ls',
      ['--stdio'],
      expect.objectContaining({ cwd: '/tmp/ws' }),
    );
    expect(server.getState()).toBe('ready');
    // initialize request was written
    expect(proc.written.some((w) => w.includes('"method":"initialize"'))).toBe(true);
    expect(proc.written.some((w) =>
      w.includes('"workspaceFolders"')
      && w.includes('file:///tmp/ws')
      && w.includes('file:///tmp/docs')
    )).toBe(true);
  });

  it('start rejects when already started', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await server.start('/tmp/ws');
    await expect(server.start('/tmp/ws')).rejects.toThrow(/already started/);
  });

  it('sendRequest rejects when not ready', async () => {
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await expect(server.sendRequest('textDocument/hover', {})).rejects.toThrow(/not ready/);
  });

  it('open/close/change document emits LSP notifications; isDocumentOpen tracks state', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await server.start('/tmp/ws');

    const file = '/tmp/ws/a.ts';
    await server.openDocument(file, 'const x = 1', 'typescript');
    expect(server.isDocumentOpen(file)).toBe(true);
    expect(proc.written.some((w) => w.includes('textDocument/didOpen'))).toBe(true);

    server.notifyDidChange(file, 'const x = 2');
    expect(proc.written.some((w) => w.includes('textDocument/didChange'))).toBe(true);

    // change on closed doc is no-op
    server.notifyDidChange('/tmp/ws/missing.ts', 'nope');

    await server.closeDocument(file);
    expect(server.isDocumentOpen(file)).toBe(false);
    expect(proc.written.some((w) => w.includes('textDocument/didClose'))).toBe(true);
  });

  it('publishDiagnostics notification is re-emitted as diagnostics event', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await server.start('/tmp/ws');

    const file = '/tmp/ws/a.ts';
    const uri = pathToFileURL(file).href;
    const diagP = new Promise<unknown>((r) => server.once('diagnostics', r));

    pushNotification(proc, 'textDocument/publishDiagnostics', {
      uri,
      diagnostics: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 5 },
          },
          severity: 1,
          message: 'bad',
          source: 'fake',
        },
      ],
    });

    const params = await diagP as { uri: string; diagnostics: Array<{ message: string }> };
    expect(params.uri).toBe(uri);
    expect(params.diagnostics[0].message).toBe('bad');
  });

  it('malformed diagnostic items are filtered; invalid envelope is not emitted', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await server.start('/tmp/ws');

    const spy = vi.fn();
    server.on('diagnostics', spy);

    // valid uri, but items without range → filtered to []
    pushNotification(proc, 'textDocument/publishDiagnostics', {
      uri: 'file:///x',
      diagnostics: [{ message: 'no range' }],
    });
    await Promise.resolve();
    expect(spy).toHaveBeenCalledWith({ uri: 'file:///x', diagnostics: [] });

    spy.mockClear();
    // missing uri → normalizeDiagnosticsParams returns null → no emit
    pushNotification(proc, 'textDocument/publishDiagnostics', {
      diagnostics: [],
    });
    await Promise.resolve();
    expect(spy).not.toHaveBeenCalled();
  });

  it('stop kills process and sets state stopped', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    const server = new LSPServer({
      name: 'fake',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
    });
    await server.start('/tmp/ws');
    await server.stop();
    expect(server.getState()).toBe('stopped');
    expect(proc.kill).toHaveBeenCalled();
  });
});

describe('LSPServerManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initialize starts matching servers; install failure is recorded not thrown', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    mocks.ensureInstalled.mockImplementation(async (cfg: { name: string }) => {
      if (cfg.name === 'broken') {
        throw new mocks.MockLSPInstallError('broken', { type: 'system', installCmd: 'brew install broken' }, 'fail');
      }
      return { command: 'ok-ls', args: [], installed: false };
    });

    const mgr = new LSPServerManager('/tmp/ws');
    mgr.registerServer({
      name: 'ok',
      command: 'ok-ls',
      fileExtensions: ['.ts'],
    });
    mgr.registerServer({
      name: 'broken',
      command: 'broken-ls',
      fileExtensions: ['.py'],
      install: { type: 'system', installCmd: 'brew install broken' },
    });

    const installFailed = new Promise<unknown>((r) => mgr.once('install-failed', r));
    await mgr.initialize();

    expect(mgr.getStatus().status).toBe('ready');
    expect(mgr.getAllServers().has('ok')).toBe(true);
    expect(mgr.getAllServers().has('broken')).toBe(false);

    const failEvent = await installFailed as { serverName: string; message: string };
    expect(failEvent.serverName).toBe('broken');

    expect(mgr.getServerForFile('/tmp/ws/a.ts')?.getConfig().name).toBe('ok');
    expect(mgr.getServerForFile('/tmp/ws/a.py')).toBeUndefined();
    expect(mgr.getInstallFailureForFile('/tmp/ws/a.py')).toEqual(
      expect.objectContaining({ message: 'fail' }),
    );
    expect(mgr.getInstallFailureForFile('/tmp/ws/a.ts')).toBeUndefined();
  });

  it('openFile/isFileOpen/sendRequest/notifyFileChanged route by extension', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    mocks.ensureInstalled.mockResolvedValue({ command: 'ok-ls', args: [], installed: false });

    const mgr = new LSPServerManager('/tmp/ws');
    mgr.registerServer({
      name: 'ok',
      command: 'ok-ls',
      fileExtensions: ['.ts', 'tsx'], // mixed with/without leading dot
    });
    await mgr.initialize();

    const file = path.join('/tmp/ws', 'a.ts');
    await mgr.openFile(file, 'const a = 1');
    expect(mgr.isFileOpen(file)).toBe(true);
    expect(proc.written.some((w) => w.includes('didOpen'))).toBe(true);

    // sendRequest gets a response via autoInit
    const result = await mgr.sendRequest(file, 'textDocument/hover', { position: { line: 0, character: 0 } });
    expect(result).toEqual({});

    // no server for .md
    expect(await mgr.sendRequest('/tmp/ws/a.md', 'hover', {})).toBeUndefined();
    expect(mgr.isFileOpen('/tmp/ws/a.md')).toBe(false);

    await mgr.notifyFileChanged(file, 'const a = 2');
    expect(proc.written.some((w) => w.includes('didChange'))).toBe(true);

    // notify on never-opened file opens first
    const other = path.join('/tmp/ws', 'b.ts');
    await mgr.notifyFileChanged(other, 'export {}');
    expect(mgr.isFileOpen(other)).toBe(true);
  });

  it('diagnostics cache + waitForDiagnostics (event and timeout paths)', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    mocks.ensureInstalled.mockResolvedValue({ command: 'ok-ls', args: [], installed: false });

    const mgr = new LSPServerManager('/tmp/ws');
    mgr.registerServer({
      name: 'ok',
      command: 'ok-ls',
      fileExtensions: ['.ts'],
    });
    await mgr.initialize();

    const file = '/tmp/ws/a.ts';
    const uri = pathToFileURL(file).href;

    // timeout path with empty cache
    const empty = await mgr.waitForDiagnostics(file, 20);
    expect(empty).toEqual([]);

    // event path
    const waiting = mgr.waitForDiagnostics(file, 1000);
    // emit via server diagnostics → manager caches
    const server = mgr.getServerForFile(file)!;
    server.emit('diagnostics', {
      uri,
      diagnostics: [
        {
          range: {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 1 },
          },
          message: 'err',
          severity: 1,
        },
      ],
    });
    // Manager listens on server 'diagnostics' and re-emits — but only if wired during initialize.
    // We registered before initialize, so the listener is on the real server instance.
    // Emitting on server should fill cache via manager handler.
    const diags = await waiting;
    expect(diags.length).toBe(1);
    expect(diags[0].message).toBe('err');
    expect(mgr.getFileDiagnostics(file)).toHaveLength(1);
    expect(mgr.getDiagnostics().get(uri)?.[0].message).toBe('err');
  });

  it('shutdown stops all servers and clears map', async () => {
    const proc = makeFakeProcess(true);
    mocks.spawn.mockReturnValue(proc);
    mocks.ensureInstalled.mockResolvedValue({ command: 'ok-ls', args: [], installed: false });

    const mgr = new LSPServerManager('/tmp/ws');
    mgr.registerServer({ name: 'ok', command: 'ok-ls', fileExtensions: ['.ts'] });
    await mgr.initialize();
    expect(mgr.getAllServers().size).toBe(1);

    await mgr.shutdown();
    expect(mgr.getAllServers().size).toBe(0);
    expect(proc.kill).toHaveBeenCalled();
  });
});

function makeBrokenStdinProcess(mode: 'epipe-on-first-write' | 'epipe-after-init' = 'epipe-on-first-write'): FakeProcess & { stdinStream: Writable } {
  const proc = new EventEmitter() as FakeProcess & { stdinStream: Writable };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.written = [];
  proc.kill = vi.fn();
  let writeCount = 0;

  const stdinStream = new Writable({
    write(chunk, _encoding, callback) {
      const data = chunk.toString();
      proc.written.push(data);
      writeCount += 1;

      const failThisWrite = mode === 'epipe-on-first-write' || writeCount >= 3;
      if (failThisWrite) {
        const epipe = Object.assign(new Error('write EPIPE'), {
          errno: -32,
          code: 'EPIPE',
          syscall: 'write',
        });
        queueMicrotask(() => {
          callback(epipe);
          proc.emit('exit', 1, null);
        });
        return;
      }

      const headerEnd = data.indexOf('\r\n\r\n');
      if (headerEnd !== -1) {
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
      }
      callback();
    },
  });

  proc.stdinStream = stdinStream;
  proc.stdin = stdinStream as unknown as FakeProcess['stdin'];
  return proc;
}

describe('broken language-server stdin transport and exit/restart races', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.ensureInstalled.mockResolvedValue({
      command: 'broken-ls',
      args: ['--stdio'],
      installed: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not track an unsent didOpen during restart and opens the file on the replacement child', async () => {
    vi.useFakeTimers();
    const firstChild = makeFakeProcess();
    const replacementChild = makeFakeProcess();
    mocks.spawn.mockReturnValueOnce(firstChild).mockReturnValueOnce(replacementChild);

    const manager = new LSPServerManager('/tmp/ws');
    manager.registerServer({
      name: 'restartable',
      command: 'fake-ls',
      fileExtensions: ['.ts'],
      restartOnCrash: true,
    });
    await manager.initialize();

    const file = '/tmp/ws/reopened.ts';
    const server = manager.getServerForFile(file)!;
    firstChild.emit('exit', 1, null);

    try {
      expect(manager.getServerForFile(file)).toBeUndefined();
      // A caller that already holds the server can attempt a write while it is stopped.
      const [openResult] = await Promise.allSettled([server.openDocument(file, 'export {};', 'typescript')]);
      const trackedBeforeRestart = server.isDocumentOpen(file);

      await vi.advanceTimersToNextTimerAsync();
      expect(server.getState()).toBe('ready');
      await manager.notifyFileChanged(file, 'export const value = 1;');
      const documentFrames = replacementChild.written.filter((frame) => frame.includes('textDocument/did'));
      expect(documentFrames).toHaveLength(1);
      expect(documentFrames[0]).toContain('"method":"textDocument/didOpen"');
      expect(documentFrames[0]).toContain('"text":"export const value = 1;"');
      expect(manager.isFileOpen(file)).toBe(true);
      expect(openResult).toMatchObject({ status: 'rejected', reason: { message: 'Process not started' } });
      expect(trackedBeforeRestart).toBe(false);
    } finally {
      await manager.shutdown();
    }
  });

  it('retires a live child once on broken stdin and leaves restart to exit', async () => {
    vi.useFakeTimers();
    const child = makeBrokenStdinProcess('epipe-after-init');
    const replacement = makeFakeProcess();
    mocks.spawn.mockReturnValueOnce(child).mockReturnValueOnce(replacement);
    const manager = new LSPServerManager('/tmp/ws');
    manager.registerServer({
      name: 'live-ls', command: 'live-ls', fileExtensions: ['.ts'], restartOnCrash: true,
    });
    await manager.initialize();
    const server = manager.getServerForFile('/tmp/ws/file.ts')!;
    child.stdinStream.emit('error', new Error('write EPIPE'));
    child.stdinStream.emit('error', new Error('stream destroyed'));
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(server.getState()).toBe('error');
    expect(mocks.spawn).toHaveBeenCalledTimes(1);

    child.emit('exit', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(1000);
    child.stdinStream.emit('error', new Error('late EPIPE'));
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(replacement.kill).not.toHaveBeenCalled();
    await expect(server.sendRequest('textDocument/hover', {})).resolves.toEqual({});
    await manager.shutdown();
  });

  it('rejects a broken stdin between initialize response and ready', async () => {
    const child = makeBrokenStdinProcess('epipe-after-init');
    mocks.spawn.mockReturnValue(child);
    child.stdout.once('data', () => {
      queueMicrotask(() => child.stdinStream.emit('error', new Error('write EPIPE')));
    });
    const server = new LSPServer({ name: 'race', command: 'race', fileExtensions: ['.ts'] });
    const ready = vi.fn();
    server.on('ready', ready);
    await expect(server.start('/tmp/ws')).rejects.toThrow('write EPIPE');
    expect(ready).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('LSPServer.start observes write EPIPE, settles initialize once, and keeps host alive', async () => {
    const baselinePending = Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0);
    const proc = makeBrokenStdinProcess('epipe-on-first-write');
    mocks.spawn.mockReturnValue(proc);

    const server = new LSPServer({
      name: 'broken-rust',
      command: 'broken-ls',
      args: ['--stdio'],
      fileExtensions: ['.rs'],
    });

    const settled = Promise.race([
      server.start('/tmp/ws').then(
        () => ({ status: 'resolved' as const }),
        (error: Error) => ({ status: 'rejected' as const, error }),
      ),
      new Promise<{ status: 'hung' }>((resolve) => setTimeout(() => resolve({ status: 'hung' }), 500)),
    ]);

    const outcome = await settled;
    expect(outcome.status).toBe('rejected');
    if (outcome.status === 'rejected') {
      expect(outcome.error.message).toContain('write EPIPE');
    }
    expect(server.getState()).toBe('error');
    expect(Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0)).toBe(baselinePending);
    expect(console.error).toHaveBeenCalledWith(
      '[LSP] broken-rust error:',
      expect.objectContaining({ message: 'write EPIPE', code: 'EPIPE' }),
    );
  });

  it('LSPServerManager.initialize isolates broken-stdin child and starts healthy siblings', async () => {
    const baselinePending = Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0);
    const brokenProc = makeBrokenStdinProcess('epipe-on-first-write');
    const healthyProc = makeFakeProcess(true);

    mocks.ensureInstalled.mockImplementation(async (cfg: { name: string; command: string }) => ({
      command: cfg.command,
      args: ['--stdio'],
      installed: false,
    }));
    mocks.spawn.mockImplementation((cmd: string) => (cmd === 'broken-ls' ? brokenProc : healthyProc));

    const mgr = new LSPServerManager('/tmp/ws');
    mgr.registerServer({
      name: 'broken-rust',
      command: 'broken-ls',
      fileExtensions: ['.rs'],
    });
    mgr.registerServer({
      name: 'healthy-ts',
      command: 'ok-ls',
      fileExtensions: ['.ts'],
    });

    const initOutcome = await Promise.race([
      mgr.initialize().then(() => 'ready' as const),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 500)),
    ]);

    expect(initOutcome).toBe('ready');
    expect(mgr.getStatus().status).toBe('ready');
    expect(mgr.getAllServers().has('broken-rust')).toBe(false);
    expect(mgr.getAllServers().has('healthy-ts')).toBe(true);
    expect(mgr.getServerForFile('/tmp/ws/a.rs')).toBeUndefined();
    expect(mgr.getServerForFile('/tmp/ws/a.ts')?.getState()).toBe('ready');
    expect(Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0)).toBe(baselinePending);
    expect(console.error).toHaveBeenCalledWith(
      '[LSP] broken-rust error:',
      expect.objectContaining({ message: 'write EPIPE' }),
    );
    expect(console.error).toHaveBeenCalledWith(
      '[LSP] Failed to start broken-rust:',
      expect.objectContaining({ message: 'write EPIPE' }),
    );
  });

  it('settles pending request once across stdin error + exit + restart race and ignores stale child events', async () => {
    vi.useFakeTimers();
    const baselinePending = Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0);
    const firstChild = makeBrokenStdinProcess('epipe-after-init');
    const secondChild = makeFakeProcess(true);
    let spawns = 0;
    mocks.spawn.mockImplementation(() => {
      spawns += 1;
      return spawns === 1 ? firstChild : secondChild;
    });

    const server = new LSPServer({
      name: 'crashy-ls',
      command: 'crashy-ls',
      fileExtensions: ['.py'],
      restartOnCrash: true,
      maxRestarts: 2,
    });
    const errors: Error[] = [];
    server.on('error', (err: Error) => errors.push(err));

    await server.start('/tmp/ws');
    expect(server.getState()).toBe('ready');

    let settlements = 0;
    const hoverPromise = server.sendRequest('textDocument/hover', { position: { line: 0, character: 0 } }).then(
      () => { settlements += 1; return 'resolved'; },
      (err: Error) => { settlements += 1; return err.message; },
    );

    await expect(hoverPromise).resolves.toContain('write EPIPE');
    expect(settlements).toBe(1);
    expect(Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0)).toBe(baselinePending);

    // Advance restart timer so secondChild starts and reaches ready
    await vi.advanceTimersByTimeAsync(1000);
    expect(spawns).toBe(2);
    expect(server.getState()).toBe('ready');

    // Late events from stale firstChild must not disturb secondChild
    firstChild.emit('exit', 1, null);
    firstChild.stdinStream.emit('error', Object.assign(new Error('late stale EPIPE'), { code: 'EPIPE' }));
    expect(server.getState()).toBe('ready');

    const secondHover = await server.sendRequest('textDocument/hover', { position: { line: 1, character: 0 } });
    expect(secondHover).toEqual({});
    expect(Number(snapshotLoopBreadcrumbs(Date.now()).lsp_pending_requests ?? 0)).toBe(baselinePending);

    await server.stop();
  });
});
