// ============================================================================
// Queued workspace-service invalidation regression (FB-3909 collector rework)
// ============================================================================
// Exercises the production AgentOrchestrator setWorkingDirectory queue together
// with the production LSP manager/lifecycle. The first initialization is held
// open by a manual LSP handshake; a second activation is queued behind it, then
// the session is archived/deleted before the queue drains. The queued start must
// be invalidated before it ever enters acquisition.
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

const dbHarness = vi.hoisted(() => ({
  current: null as {
    getSession: ReturnType<typeof vi.fn>;
    archiveSession: ReturnType<typeof vi.fn>;
    deleteSession: ReturnType<typeof vi.fn>;
    logAuditEvent: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock('../../../../src/host/lsp/installer', () => ({
  ensureInstalled: mocks.ensureInstalled,
  LSPInstallError: mocks.MockLSPInstallError,
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: mocks.spawn,
    spawnSync: mocks.spawnSync,
    execFileSync: vi.fn(() => ''),
  };
});

vi.mock('../../../../src/host/services/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/core')>();
  return {
    ...actual,
    getDatabase: () => {
      if (!dbHarness.current) throw new Error('core database unavailable');
      return dbHarness.current;
    },
  };
});

vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => null,
  isSupabaseInitialized: () => false,
}));

import { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import type { ConfigService } from '../../../../src/host/services/core/configService';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import { SessionManager } from '../../../../src/host/services/infra/sessionManager';
import {
  getLSPManager,
  lspOwnerIdForSession,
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

let nextFakePid = 910_000;

function makeFakeProcess(autoInit: boolean): FakeProcess {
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
        const msg = JSON.parse(body) as { id?: number };
        if (typeof msg.id === 'number') {
          queueMicrotask(() => {
            const result = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
            proc.stdout.emit('data', Buffer.from(`Content-Length: ${Buffer.byteLength(result)}\r\n\r\n${result}`));
          });
        }
      } catch {
        // Partial frames are ignored; the fixture only needs complete requests.
      }
      return true;
    },
  };
  return proc;
}

function spawnedServers(): FakeProcess[] {
  return mocks.spawn.mock.calls
    .map((call, index) => ({ command: call[0], value: mocks.spawn.mock.results[index]?.value as FakeProcess | undefined }))
    .filter(({ command, value }) => command === 'fake-ls' && value && Array.isArray(value.written))
    .map(({ value }) => value as FakeProcess);
}

async function replacementSpawnAppeared(timeoutMs = 1_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnedServers().length > 1) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

describe('orchestrator queued LSP workspace work', () => {
  let dataDir: string;
  let workspace: string;
  let sessionManager: SessionManager;
  const priorEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    vi.clearAllMocks();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-queued-data-'));
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-queued-ws-'));
    for (const key of ['CODE_AGENT_DATA_DIR', 'CODE_AGENT_LSP_IDLE_REAP_TTL_MS', 'CODE_AGENT_LSP_IDLE_REAP_SCAN_MS']) {
      priorEnv[key] = process.env[key];
    }
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    delete process.env.CODE_AGENT_LSP_IDLE_REAP_TTL_MS;
    delete process.env.CODE_AGENT_LSP_IDLE_REAP_SCAN_MS;
    mocks.ensureInstalled.mockResolvedValue({ command: 'fake-ls', args: ['--stdio'], installed: false });
    mocks.spawn.mockImplementation(() => makeFakeProcess(false));
    dbHarness.current = {
      getSession: vi.fn((id: string) => ({ id, userId: null })),
      archiveSession: vi.fn(),
      deleteSession: vi.fn(),
      logAuditEvent: vi.fn(),
    };
    sessionManager = new SessionManager();
  });

  afterEach(async () => {
    await shutdownLSPManager('test-teardown');
    stopLSPWorkspaceIdleReaper();
    await sessionManager.dispose();
    dbHarness.current = null;
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  function createOrchestrator(sessionId: string): AgentOrchestrator {
    const configService = {
      getSettings: () => structuredClone(DEFAULT_SETTINGS),
      getApiKey: () => '',
      getServiceApiKey: () => '',
      isDevModeAutoApproveEnabled: () => false,
    } as unknown as ConfigService;
    const orchestrator = new AgentOrchestrator({
      configService,
      hasApprovalUi: () => false,
      getHomeDir: () => workspace,
      onEvent: () => {},
    });
    orchestrator.setSessionId(sessionId);
    return orchestrator;
  }

  it.each([
    ['archive', 'session-archived'],
    ['delete', 'session-deleted'],
  ] as const)('%s invalidates a same-session activation queued behind a held initialization', async (_action, reason) => {
    const sessionId = `queued-${reason}`;
    const orchestrator = createOrchestrator(sessionId);

    orchestrator.setWorkingDirectory(workspace);
    await vi.waitFor(() => {
      expect(spawnedServers()).toHaveLength(1);
    }, { timeout: 2_000, interval: 10 });

    // The first initialize handshake is still unanswered, so this second production
    // activation is only queued on workspaceServicesChain and has not entered LSP yet.
    orchestrator.setWorkingDirectory(workspace);

    if (reason === 'session-archived') {
      await sessionManager.archiveSession(sessionId);
    } else {
      await sessionManager.deleteSession(sessionId, (write) => write());
    }

    let drained = false;
    const drain = orchestrator.drainWorkspaceServices().then(() => {
      drained = true;
    });

    // Closing the first in-flight start must not let the queued second activation
    // create a replacement. In the broken shape the replacement appears here and
    // drain remains stuck behind its unanswered initialize handshake.
    expect(await replacementSpawnAppeared()).toBe(false);
    expect(drained).toBe(true);
    await drain;
    expect(getLSPManager(workspace)).toBeNull();
    expect(spawnedServers()[0].kill).toHaveBeenCalled();

    // Invalidation is scoped to the outstanding work item, not a permanent tombstone:
    // a genuine later activation of the same session/workspace can still start LSP.
    mocks.spawn.mockImplementation(() => makeFakeProcess(true));
    orchestrator.setWorkingDirectory(workspace);
    await orchestrator.drainWorkspaceServices();
    expect(spawnedServers()).toHaveLength(5);
    expect(getLSPManager(workspace)?.getAllServers().size).toBe(4);

    await releaseLSPWorkspaceOwner(lspOwnerIdForSession(sessionId), 'session-close');
    expect(getLSPManager(workspace)).toBeNull();
  });
});
