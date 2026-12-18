// ============================================================================
// Multi-root LSP diagnostics & tool routing regression tests (I2 + lsp sibling)
// ============================================================================
// Exercises real initializeLSPManager + getPostEditDiagnostics + diagnosticsModule
// + lspModule together (only installer + child_process are stubbed):
// 1. When single-root [A] and multi-root [A, B] coexist, editing a file in B
//    writes diagnostics to [A, B]; querying diagnostics from workingDir = A
//    must read [A, B] rather than being shadowed by single-root [A].
// 2. Sibling lspModule operations from workingDir = A targeting a file in B
//    must likewise hit [A, B] rather than single-root [A].
// 3. Files outside every registered workspace folder fall back to ctx.workingDir
//    instead of leaking to another workspace's latestManager.
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../src/host/protocol/tools';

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
  shutdownLSPManager,
  stopLSPWorkspaceIdleReaper,
} from '../../../../src/host/lsp';
import { getPostEditDiagnostics } from '../../../../src/host/tools/lsp/diagnosticsHelper';
import { diagnosticsModule } from '../../../../src/host/tools/modules/lsp/diagnostics';
import { lspModule } from '../../../../src/host/tools/modules/lsp/lsp';

interface JsonRpcIncoming {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

type FakeLspProcess = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: { write: (data: string) => boolean; on: (event: string, cb: (err: Error) => void) => void };
  kill: ReturnType<typeof vi.fn>;
  unref: ReturnType<typeof vi.fn>;
  pid: number;
  cwd: string;
  workspaceFoldersSeen: string[];
  openedUris: string[];
  hoverUris: string[];
};

let nextFakePid = 950_000;

function sendFrame(proc: FakeLspProcess, payload: unknown): void {
  const json = JSON.stringify(payload);
  const frame = `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  proc.stdout.emit('data', Buffer.from(frame));
}

function makeFakeLspProcess(
  cwd: string,
  diagnosticForFile: (uri: string) => Array<Record<string, unknown>>,
): FakeLspProcess {
  const proc = new EventEmitter() as FakeLspProcess;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn(() => {
    queueMicrotask(() => proc.emit('exit', 0, null));
    return true;
  });
  proc.unref = vi.fn();
  proc.pid = nextFakePid++;
  proc.cwd = cwd;
  proc.workspaceFoldersSeen = [];
  proc.openedUris = [];
  proc.hoverUris = [];

  let buffer = '';
  proc.stdin = {
    on: () => undefined,
    write: (chunk: string) => {
      buffer += chunk;
      while (true) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const header = buffer.slice(0, headerEnd);
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) break;
        const bodyLen = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + bodyLen) break;
        const bodyText = buffer.slice(bodyStart, bodyStart + bodyLen);
        buffer = buffer.slice(bodyStart + bodyLen);
        const msg = JSON.parse(bodyText) as JsonRpcIncoming;

        if (msg.method === 'initialize' && typeof msg.id === 'number') {
          const folders = (msg.params?.workspaceFolders as Array<{ name?: string; uri?: string }> | undefined) ?? [];
          proc.workspaceFoldersSeen = folders.map((f) => String(f.uri ?? ''));
          const id = msg.id;
          queueMicrotask(() => {
            sendFrame(proc, {
              jsonrpc: '2.0',
              id,
              result: { capabilities: { hoverProvider: true } },
            });
          });
        } else if (msg.method === 'shutdown' && typeof msg.id === 'number') {
          const id = msg.id;
          queueMicrotask(() => {
            sendFrame(proc, { jsonrpc: '2.0', id, result: null });
          });
        } else if (msg.method === 'textDocument/didOpen' || msg.method === 'textDocument/didChange') {
          const td = msg.params?.textDocument as { uri?: string } | undefined;
          const uri = td?.uri;
          if (uri) {
            proc.openedUris.push(uri);
            const diags = diagnosticForFile(uri);
            queueMicrotask(() => {
              sendFrame(proc, {
                jsonrpc: '2.0',
                method: 'textDocument/publishDiagnostics',
                params: { uri, diagnostics: diags },
              });
            });
          }
        } else if (msg.method === 'textDocument/hover' && typeof msg.id === 'number') {
          const td = msg.params?.textDocument as { uri?: string } | undefined;
          const uri = String(td?.uri ?? '');
          proc.hoverUris.push(uri);
          const id = msg.id;
          const folderCount = proc.workspaceFoldersSeen.length;
          queueMicrotask(() => {
            sendFrame(proc, {
              jsonrpc: '2.0',
              id,
              result: {
                contents: {
                  kind: 'markdown',
                  value: `handled-by-folders-${folderCount}:cwd=${proc.cwd}`,
                },
              },
            });
          });
        }
      }
      return true;
    },
  };
  return proc;
}

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(workingDir: string, sessionId = 'session-in-a'): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId,
    workingDir,
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

describe('Multi-root workspace diagnostics and LSP tool routing (I2)', () => {
  let tempBase: string;
  let rootA: string;
  let rootB: string;
  let rootC: string;
  let outsideDir: string;
  let fileInB: string;
  let outsideFile: string;
  let spawnedProcesses: FakeLspProcess[];
  const priorDataDir = process.env.CODE_AGENT_DATA_DIR;

  beforeEach(() => {
    vi.clearAllMocks();
    spawnedProcesses = [];
    tempBase = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-multiroot-routing-')));
    const dataDir = path.join(tempBase, 'data');
    rootA = path.join(tempBase, 'ws-a');
    rootB = path.join(tempBase, 'ws-b');
    rootC = path.join(tempBase, 'ws-c');
    outsideDir = path.join(tempBase, 'outside');
    for (const dir of [dataDir, rootA, rootB, rootC, outsideDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    process.env.CODE_AGENT_DATA_DIR = dataDir;

    fileInB = path.join(rootB, 'meeting-capacity.ts');
    fs.writeFileSync(fileInB, "export const seats: number = 'twelve';\n", 'utf8');

    outsideFile = path.join(outsideDir, 'scratch.ts');
    fs.writeFileSync(outsideFile, 'export const scratch = 1;\n', 'utf8');

    mocks.ensureInstalled.mockImplementation(async (req: { command: string; args?: string[] }) => ({
      command: 'fake-ls',
      args: req.args ?? [],
      fromInstaller: false,
    }));

    mocks.spawn.mockImplementation((command: string, _args?: string[], options?: { cwd?: string }) => {
      if (command !== 'fake-ls') {
        const watchdog = new EventEmitter() as FakeLspProcess;
        watchdog.pid = nextFakePid++;
        watchdog.unref = vi.fn();
        return watchdog;
      }
      const proc = makeFakeLspProcess(options?.cwd ?? '', (uri) => {
        if (uri.endsWith('meeting-capacity.ts')) {
          return [
            {
              range: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } },
              severity: 1,
              message: "Type 'string' is not assignable to type 'number'.",
              source: 'tsserver',
            },
          ];
        }
        return [];
      });
      spawnedProcesses.push(proc);
      return proc;
    });
  });

  afterEach(async () => {
    stopLSPWorkspaceIdleReaper();
    await shutdownLSPManager('test-teardown');
    if (priorDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = priorDataDir;
    fs.rmSync(tempBase, { recursive: true, force: true });
  });

  it('routes post-edit diagnostics write and diagnostics queries from root A to multi-root [A, B] for files in B', async () => {
    await initializeLSPManager(rootA, [rootA], { ownerId: 'session:single-a' });
    await initializeLSPManager(rootA, [rootA, rootB], { ownerId: 'session:multi-ab' });

    // Edit in B writes diagnostics via getPostEditDiagnostics -> multi-root [A, B].
    const postEdit = await getPostEditDiagnostics(fileInB, 300);
    expect(postEdit).not.toBeNull();
    expect(postEdit?.errorCount).toBe(1);

    const handler = await diagnosticsModule.createHandler();
    const ctxInA = makeCtx(rootA);

    // Querying from workingDir = A with a relative path into B must read [A, B],
    // not single-root [A]'s empty diagnostics cache.
    const relFromA = path.relative(rootA, fileInB);
    const relResult = await handler.execute({ file_path: relFromA }, ctxInA, allowAll);
    expect(relResult.ok).toBe(true);
    if (relResult.ok) {
      expect(relResult.output).not.toContain('No diagnostics found');
      expect(relResult.output).toContain("Type 'string' is not assignable to type 'number'.");
      expect(relResult.meta).toMatchObject({ errorCount: 1, warningCount: 0 });
    }

    // Querying with an absolute path into B from workingDir = A must likewise hit [A, B].
    const absResult = await handler.execute({ file_path: fileInB }, ctxInA, allowAll);
    expect(absResult.ok).toBe(true);
    if (absResult.ok) {
      expect(absResult.output).toContain("Type 'string' is not assignable to type 'number'.");
    }
  });

  it('routes lsp tool operations from root A on a file in B to multi-root [A, B], while external files fall back to root A', async () => {
    await initializeLSPManager(rootA, [rootA], { ownerId: 'session:single-a' });
    await initializeLSPManager(rootA, [rootA, rootB], { ownerId: 'session:multi-ab' });
    // Activate unrelated [C] last so ambient latestManager points at [C].
    await initializeLSPManager(rootC, [rootC], { ownerId: 'session:other-c' });

    const handler = await lspModule.createHandler();
    const ctxInA = makeCtx(rootA);

    const inBResult = await handler.execute(
      {
        operation: 'hover',
        file_path: path.relative(rootA, fileInB),
        line: 1,
        character: 14,
      },
      ctxInA,
      allowAll,
    );
    expect(inBResult.ok).toBe(true);
    if (inBResult.ok) {
      expect(inBResult.output).toContain('handled-by-folders-2');
    }

    // Single-root [A] servers (workspaceFoldersSeen.length === 1, cwd === rootA) must not receive fileInB.
    const singleRootAServers = spawnedProcesses.filter(
      (p) => p.cwd === rootA && p.workspaceFoldersSeen.length === 1,
    );
    for (const proc of singleRootAServers) {
      expect(proc.hoverUris.some((u) => u.endsWith('meeting-capacity.ts'))).toBe(false);
    }

    // File outside every workspace folder falls back to ctx.workingDir ([A]), never [C].
    const outsideResult = await handler.execute(
      {
        operation: 'hover',
        file_path: outsideFile,
        line: 1,
        character: 14,
      },
      ctxInA,
      allowAll,
    );
    expect(outsideResult.ok).toBe(true);
    if (outsideResult.ok) {
      expect(outsideResult.output).toContain(`handled-by-folders-1:cwd=${rootA}`);
    }
  });
});
