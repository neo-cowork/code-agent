// ============================================================================
// mcpAutoSync + agentEngine.ipc + undoImport 联合单测
// （N-EXTHISTORY-IMPORT-SYNC-CONTENT-REST2）
// ============================================================================

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  McpSyncConfirmResult,
  McpSyncState,
} from '../../../src/shared/contract/externalImport';
import type { ImportHistoryEntry } from '../../../src/shared/contract/importHistory';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

const PLANTED_SECRET = 'sk-PLANTED-SYNC-SECRET-987654';
const RAW_ARG_MARKER = '--secret-tag=RAW-ARG-MARKER-4242';

const logSink = vi.hoisted(() => [] as string[]);
const runtimeAddServer = vi.hoisted(() => vi.fn());
const runtimeConnect = vi.hoisted(() => vi.fn(async () => {}));
const runtimeRemoveServer = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const sink = {
    info: (...args: unknown[]) => { logSink.push(JSON.stringify(args)); },
    warn: (...args: unknown[]) => { logSink.push(JSON.stringify(args)); },
    error: (...args: unknown[]) => { logSink.push(JSON.stringify(args)); },
    debug: (...args: unknown[]) => { logSink.push(JSON.stringify(args)); },
  };
  return {
    createLogger: () => sink,
    logger: sink,
  };
});

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    getServerStates: () => [],
    addServer: runtimeAddServer,
    connect: runtimeConnect,
    removeServer: runtimeRemoveServer,
  }),
}));

import { applyExternalMcpImport } from '../../../src/host/externalImport/mcpServersImport';
import { startMcpAutoSync } from '../../../src/host/externalImport/mcpAutoSync';
import { hashMcpDedupKey } from '../../../src/host/externalImport/mcpSyncPreference';
import { registerAgentEngineHandlers } from '../../../src/host/ipc/agentEngine.ipc';
import { getMcpScopedConfigPaths, getUserConfigDir } from '../../../src/host/config';

type HandlerFn = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

let tmpRoot: string;
let homeDir: string;
let dataDir: string;
let callAgentEngine: (action: string, payload?: unknown) => Promise<IPCResponse>;

async function writeCursorMcp(servers: Record<string, unknown>): Promise<void> {
  const filePath = path.join(homeDir, '.cursor', 'mcp.json');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify({ mcpServers: servers }, null, 2), 'utf-8');
}

async function readUserMcpServers(): Promise<Array<Record<string, unknown>>> {
  try {
    const raw = await fs.readFile(getMcpScopedConfigPaths().user, 'utf-8');
    const parsed = JSON.parse(raw) as { servers?: Array<Record<string, unknown>> };
    return Array.isArray(parsed.servers) ? parsed.servers : [];
  } catch {
    return [];
  }
}

beforeEach(async () => {
  logSink.length = 0;
  runtimeAddServer.mockReset();
  runtimeConnect.mockReset();
  runtimeConnect.mockResolvedValue(undefined);
  runtimeRemoveServer.mockReset();
  runtimeRemoveServer.mockResolvedValue(undefined);

  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'external-mcp-sync-'));
  homeDir = path.join(tmpRoot, 'home');
  dataDir = path.join(tmpRoot, 'data');
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  vi.stubEnv('CODE_AGENT_HOME', homeDir);
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);

  const handlers = new Map<string, HandlerFn>();
  registerAgentEngineHandlers({ handle: (ch: string, fn: HandlerFn) => handlers.set(ch, fn) } as never);
  const handler = handlers.get(IPC_DOMAINS.AGENT_ENGINE)!;
  callAgentEngine = (action, payload) => handler(null, { action, payload } as IPCRequest);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('mcpAutoSync + agentEngine IPC + undo', () => {
  it('② defaults to off, is unavailable before first MCP import, and pausing keeps added servers', async () => {
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
    });

    const initial = await callAgentEngine('getMcpSync');
    expect(initial).toEqual({
      success: true,
      data: { mode: 'off', available: false, pending: [] },
    });

    // Fail-closed before first import
    const blocked = await callAgentEngine('setMcpSync', { mode: 'on' });
    expect(blocked).toEqual({
      success: true,
      data: { mode: 'off', available: false, pending: [] },
    });

    // First manual MCP import unlocks sync and seeds the handled ledger
    const applied = await applyExternalMcpImport();
    expect(applied.imported).toBe(1);

    const unlocked = await callAgentEngine('getMcpSync');
    expect(unlocked).toEqual({
      success: true,
      data: { mode: 'off', available: true, pending: [] },
    });

    // Add a new server in Cursor, enable sync, confirm it, then turn off (paused)
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
      fresh: { command: 'node', args: ['fresh.mjs'] },
    });

    const onRes = await callAgentEngine('setMcpSync', { mode: 'on' });
    expect(onRes.success).toBe(true);
    const onState = onRes.data as McpSyncState;
    expect(onState.mode).toBe('on');
    expect(onState.pending.map((item) => item.name)).toEqual(['fresh']);

    const confirmRes = await callAgentEngine('confirmMcpSyncItem', { itemId: onState.pending[0].itemId });
    expect(confirmRes.success).toBe(true);
    expect((confirmRes.data as McpSyncConfirmResult).added).toBe(true);

    const pausedRes = await callAgentEngine('setMcpSync', { mode: 'paused' });
    expect(pausedRes.success).toBe(true);
    expect((pausedRes.data as McpSyncState).mode).toBe('paused');
    expect((pausedRes.data as McpSyncState).pending).toEqual([]);

    // Already-added servers stay in user mcp.json
    const servers = await readUserMcpServers();
    expect(servers.map((s) => s.name)).toEqual(['preexisting', 'fresh']);
  });

  it('unlocks automatically when a source server already exists in Neo with identical config', async () => {
    await writeCursorMcp({
      legacy: { command: 'node', args: ['legacy.mjs'] },
    });
    await fs.mkdir(path.dirname(getMcpScopedConfigPaths().user), { recursive: true });
    await fs.writeFile(
      getMcpScopedConfigPaths().user,
      JSON.stringify({
        servers: [{ name: 'legacy', type: 'stdio', command: 'node', args: ['legacy.mjs'], enabled: true, scope: 'user' }],
      }, null, 2),
      'utf-8',
    );

    const state = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(state.available).toBe(true);
    expect(state.mode).toBe('off');
  });

  it('③ detects on startup without writing; one confirm writes & enables (or disables if secret needed)', async () => {
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
    });
    await applyExternalMcpImport();
    await callAgentEngine('setMcpSync', { mode: 'on' });
    runtimeAddServer.mockClear();
    runtimeConnect.mockClear();

    // Add two new servers in Cursor (one clean, one needing a secret key)
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
      nonce: { command: 'node', args: ['nonce.mjs', RAW_ARG_MARKER] },
      'secret-probe': {
        command: 'node',
        args: ['probe.mjs'],
        env: { PROBE_API_TOKEN: PLANTED_SECRET },
      },
    });

    // Startup detection only — never writes to mcp.json or MCPClient
    await startMcpAutoSync();
    expect(runtimeAddServer).not.toHaveBeenCalled();
    expect((await readUserMcpServers()).map((s) => s.name)).toEqual(['preexisting']);

    const detected = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(detected.lastRun?.pending).toBe(2);
    expect(detected.pending.map((item) => item.name)).toEqual(['nonce', 'secret-probe']);
    const nonceItem = detected.pending.find((i) => i.name === 'nonce')!;
    const secretItem = detected.pending.find((i) => i.name === 'secret-probe')!;
    expect(secretItem.neededEnvKeys).toEqual(['PROBE_API_TOKEN']);
    expect(JSON.stringify(detected)).not.toContain(PLANTED_SECRET);

    // One confirmation writes AND enables nonce server immediately
    const nonceConfirm = (await callAgentEngine('confirmMcpSyncItem', { itemId: nonceItem.itemId })).data as McpSyncConfirmResult;
    expect(nonceConfirm.added).toBe(true);
    expect(nonceConfirm.enabled).toBe(true);
    expect(runtimeAddServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'nonce', enabled: true }));
    expect(runtimeConnect).toHaveBeenCalledWith(expect.objectContaining({ name: 'nonce', enabled: true }));

    // Confirming server with needed key writes it disabled without secret value
    const secretConfirm = (await callAgentEngine('confirmMcpSyncItem', { itemId: secretItem.itemId })).data as McpSyncConfirmResult;
    expect(secretConfirm.added).toBe(true);
    expect(secretConfirm.enabled).toBe(false);
    expect(secretConfirm.neededEnvKeys).toEqual(['PROBE_API_TOKEN']);

    const servers = await readUserMcpServers();
    expect(servers.find((s) => s.name === 'nonce')?.enabled).toBe(true);
    expect(servers.find((s) => s.name === 'secret-probe')?.enabled).toBe(false);
    expect(JSON.stringify(servers)).not.toContain(PLANTED_SECRET);

    // ⑤ Secrets and raw command args never appear in state file, history file, or logs
    const stateFile = await fs.readFile(path.join(getUserConfigDir(), 'external-mcp-sync.json'), 'utf-8');
    const historyFile = await fs.readFile(path.join(getUserConfigDir(), 'external-import-history.json'), 'utf-8');
    const logs = logSink.join('\n');
    for (const content of [stateFile, historyFile, logs]) {
      expect(content).not.toContain(PLANTED_SECRET);
      expect(content).not.toContain(RAW_ARG_MARKER);
    }
  });

  it('③ keeps Neo server on same-name conflict (identical or edited) and reports keptNeo once', async () => {
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
    });
    await applyExternalMcpImport();
    await callAgentEngine('setMcpSync', { mode: 'on' });

    // Neo already has `shared` with Neo's own config
    const userMcpPath = getMcpScopedConfigPaths().user;
    const current = JSON.parse(await fs.readFile(userMcpPath, 'utf-8')) as { servers: Array<Record<string, unknown>> };
    current.servers.push({
      name: 'shared',
      type: 'stdio',
      command: 'node',
      args: ['neo-owned.mjs'],
      enabled: true,
      scope: 'user',
    });
    await fs.writeFile(userMcpPath, JSON.stringify(current, null, 2), 'utf-8');

    // Cursor has `preexisting` (identical) + `shared` (different config = conflict)
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
      shared: { command: 'node', args: ['cursor-different.mjs'] },
    });

    await startMcpAutoSync();
    const afterFirst = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(afterFirst.pending).toEqual([]);
    expect(afterFirst.lastRun?.keptNeo).toBe(1);

    // Neo's config was never overwritten
    const servers = await readUserMcpServers();
    expect(servers.find((s) => s.name === 'shared')?.args).toEqual(['neo-owned.mjs']);

    // One-time notice: second startup reports keptNeo = 0
    await startMcpAutoSync();
    const afterSecond = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(afterSecond.lastRun?.keptNeo).toBe(0);

    // Direct confirm with the conflicting item's hash refuses to write
    const conflictHash = hashMcpDedupKey(JSON.stringify(['node', 'cursor-different.mjs']));
    const confirmAttempt = (await callAgentEngine('confirmMcpSyncItem', { itemId: conflictHash })).data as McpSyncConfirmResult;
    expect(confirmAttempt.added).toBe(false);
    expect(confirmAttempt.reason).toBe('name-conflict');
    expect((await readUserMcpServers()).find((s) => s.name === 'shared')?.args).toEqual(['neo-owned.mjs']);
  });

  it('④ records history, supports undo (with edit guard), and never re-lists undone or dismissed servers', async () => {
    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
    });
    await applyExternalMcpImport();
    await callAgentEngine('setMcpSync', { mode: 'on' });

    await writeCursorMcp({
      preexisting: { command: 'node', args: ['pre.mjs'] },
      'to-undo': { command: 'node', args: ['undo.mjs'], env: { LANG: 'en_US', TZ: 'UTC' } },
      'to-edit': { command: 'node', args: ['edit.mjs'] },
      'to-dismiss': { command: 'node', args: ['dismiss.mjs'] },
    });

    await startMcpAutoSync();
    const state = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(state.pending.map((i) => i.name)).toEqual(['to-undo', 'to-edit', 'to-dismiss']);

    const undoItem = state.pending.find((i) => i.name === 'to-undo')!;
    const editItem = state.pending.find((i) => i.name === 'to-edit')!;
    const dismissItem = state.pending.find((i) => i.name === 'to-dismiss')!;

    await callAgentEngine('confirmMcpSyncItem', { itemId: undoItem.itemId });
    await callAgentEngine('confirmMcpSyncItem', { itemId: editItem.itemId });
    await callAgentEngine('dismissMcpSyncItem', { itemId: dismissItem.itemId });

    // History contains MCP confirm entries with server name only as label
    const history = (await callAgentEngine('listImportHistory')).data as ImportHistoryEntry[];
    const undoEntry = history.find((e) => e.category === 'mcp' && e.items[0]?.label === 'to-undo')!;
    const editEntry = history.find((e) => e.category === 'mcp' && e.items[0]?.label === 'to-edit')!;
    expect(undoEntry).toMatchObject({
      category: 'mcp',
      trigger: 'confirm',
      source: 'cursor',
      count: 1,
      items: [{
        label: 'to-undo',
        outcome: 'imported',
        mcpDedupKeyHash: undoItem.itemId,
        mcpConfigHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }],
    });
    expect(history.some((e) => e.items[0]?.label === 'to-dismiss')).toBe(false);

    // Reordering JSON fields leaves the imported config eligible for undo.
    const userMcpPath = getMcpScopedConfigPaths().user;
    const servers = (await readUserMcpServers()).map((server) => server.name === 'to-undo'
      ? { env: { TZ: 'UTC', LANG: 'en_US' }, ...Object.fromEntries(
        Object.entries(server).filter(([key]) => key !== 'env').reverse(),
      ) }
      : server);
    await fs.writeFile(userMcpPath, JSON.stringify({ servers }), 'utf8');
    const undoneRes = await callAgentEngine('undoImportHistory', { entryId: undoEntry.id });
    expect(undoneRes.success).toBe(true);
    expect((undoneRes.data as ImportHistoryEntry).undone).toMatchObject({ removed: 1, kept: [] });
    expect(runtimeRemoveServer).toHaveBeenCalledWith('to-undo');
    expect((await readUserMcpServers()).some((s) => s.name === 'to-undo')).toBe(false);

    // Edit `to-edit` in Neo mcp.json before undoing -> kept with reason 'edited'
    const raw = JSON.parse(await fs.readFile(userMcpPath, 'utf-8')) as { servers: Array<Record<string, unknown>> };
    const target = raw.servers.find((s) => s.name === 'to-edit')!;
    target.args = ['edited-by-user.mjs'];
    await fs.writeFile(userMcpPath, JSON.stringify(raw, null, 2), 'utf-8');

    const editUndoRes = await callAgentEngine('undoImportHistory', { entryId: editEntry.id });
    expect((editUndoRes.data as ImportHistoryEntry).undone).toMatchObject({
      removed: 0,
      kept: [{ label: 'to-edit', reason: 'edited' }],
    });
    expect((await readUserMcpServers()).some((s) => s.name === 'to-edit')).toBe(true);

    // After restart, neither undone nor dismissed servers come back
    await startMcpAutoSync();
    const afterRestart = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    expect(afterRestart.pending).toEqual([]);
    expect(afterRestart.lastRun?.pending).toBe(0);
  });

  it.each([
    {
      format: 'servers',
      edit: 'env',
      source: { command: 'node', env: { PROBE_API_TOKEN: PLANTED_SECRET } },
      changes: { env: { PROBE_API_TOKEN: 'user-supplied-fixture' } },
    },
    {
      format: 'mcpServers',
      edit: 'headers',
      source: { url: 'https://example.test/mcp' },
      changes: { headers: { Authorization: 'user-supplied-fixture' } },
    },
    {
      format: 'servers',
      edit: 'enabled',
      source: { command: 'node' },
      changes: { enabled: false },
    },
  ])('keeps $format entries when only $edit changed after import', async ({ format, source, changes }) => {
    await writeCursorMcp({ preexisting: { command: 'node', args: ['pre.mjs'] } });
    await applyExternalMcpImport();
    await callAgentEngine('setMcpSync', { mode: 'on' });

    const name = 'edited-settings';
    await writeCursorMcp({ [name]: source });
    const state = (await callAgentEngine('getMcpSync')).data as McpSyncState;
    const confirmed = await callAgentEngine('confirmMcpSyncItem', { itemId: state.pending[0].itemId });
    expect(confirmed.data).toMatchObject({ added: true });
    const history = (await callAgentEngine('listImportHistory')).data as ImportHistoryEntry[];
    const entry = history.find((item) => item.items[0]?.label === name)!;

    const userMcpPath = getMcpScopedConfigPaths().user;
    const servers = await readUserMcpServers();
    const index = servers.findIndex((server) => server.name === name);
    const { name: _name, ...original } = servers[index];
    const edited = { ...original, ...changes };
    if (format === 'mcpServers') servers.splice(index, 1);
    else servers[index] = { name, ...edited };
    const config = format === 'mcpServers' ? { servers, mcpServers: { [name]: edited } } : { servers };
    const contents = JSON.stringify(config, null, 2);
    await fs.writeFile(userMcpPath, contents);

    const undone = await callAgentEngine('undoImportHistory', { entryId: entry.id });
    expect(undone.data).toMatchObject({
      undone: { removed: 0, kept: [{ label: name, reason: 'edited' }] },
    });
    expect(await fs.readFile(userMcpPath, 'utf8')).toBe(contents);
    expect(runtimeRemoveServer).not.toHaveBeenCalled();
  });

  it('keeps a server when its history only recorded the dedup hash', async () => {
    const name = 'old-import';
    await writeCursorMcp({ [name]: { command: 'node' } });
    await applyExternalMcpImport();
    const entry: ImportHistoryEntry = {
      id: 'old-history-entry',
      at: 1,
      category: 'mcp',
      source: 'cursor',
      trigger: 'confirm',
      count: 1,
      items: [{
        label: name,
        outcome: 'imported',
        mcpDedupKeyHash: hashMcpDedupKey(JSON.stringify(['node'])),
      }],
    };
    await fs.writeFile(path.join(getUserConfigDir(), 'external-import-history.json'), JSON.stringify({
      version: 1,
      entries: [entry],
    }));

    const undone = await callAgentEngine('undoImportHistory', { entryId: entry.id });
    expect(undone.data).toMatchObject({
      undone: { removed: 0, kept: [{ label: name, reason: 'edited' }] },
    });
    expect((await readUserMcpServers()).some((server) => server.name === name)).toBe(true);
    expect(runtimeRemoveServer).not.toHaveBeenCalled();
  });
});
