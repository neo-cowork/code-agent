// File ownership through the real ToolExecutor.execute: a dispatch tool that only names
// an output file does not claim it, claims are run-scoped, and live writers stay protected.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';

const mocks = vi.hoisted(() => ({
  confirmation: vi.fn(),
  execute: vi.fn(),
  getSchemas: vi.fn(),
  has: vi.fn(),
  resolve: vi.fn(),
  warns: [] as Array<{ message: string; meta: unknown }>,
}));

vi.mock('../../../src/host/memory/directiveMemoryConfirmation', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/memory/directiveMemoryConfirmation')>(),
  requestDirectiveMemoryConfirmation: mocks.confirmation,
}));
vi.mock('../../../src/host/tools/protocolRegistry', () => ({
  getProtocolRegistry: () => ({ getSchemas: mocks.getSchemas, has: mocks.has, resolve: mocks.resolve }),
  isProtocolToolName: vi.fn(() => false),
  resetProtocolRegistry: vi.fn(),
}));
vi.mock('../../../src/host/tools/protocolToolRegistration', () => ({
  getProtocolToolSchemas: mocks.getSchemas,
  hasProtocolTool: mocks.has,
  resolveProtocolTool: mocks.resolve,
  registerProtocolTool: vi.fn(),
  unregisterProtocolTool: vi.fn(),
  setProtocolToolRegistryPort: vi.fn(),
}));
vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({ getAllToolMeta: () => ({}) }),
}));
vi.mock('../../../src/host/mcp', () => ({
  getMCPClient: () => ({ getToolDefinitions: () => [], parseMCPToolName: () => null }),
}));
vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({
    isCacheable: () => false, get: () => null, set: vi.fn(), invalidateForPath: vi.fn(), invalidateForWorkspace: vi.fn(),
  }),
}));
vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const log = {
    debug: vi.fn(), info: vi.fn(), error: vi.fn(),
    warn: (message: string, meta?: unknown) => { mocks.warns.push({ message, meta }); },
  };
  return { logger: log, createLogger: () => log };
});

const { ToolExecutor } = await import('../../../src/host/tools/toolExecutor');
const { resetToolResolver } = await import('../../../src/host/tools/dispatch/toolResolver');
const { delegateTaskSchema } = await import('../../../src/host/tools/modules/commandCenter/sessionCommandCenter.schema');
const { getFileOwnershipRegistry, withFileOwnership } = await import('../../../src/host/services/infra/fileOwnershipRegistry');

const schemas = [
  delegateTaskSchema,
  {
    name: 'Write',
    description: 'write file',
    inputSchema: {
      type: 'object',
      properties: { file_path: { type: 'string' }, content: { type: 'string' } },
      required: ['file_path', 'content'],
    },
    category: 'fs',
    permissionLevel: 'write',
    pathAuthority: [{ kind: 'path', pathParameter: 'file_path' }],
  },
  {
    name: 'MemoryWrite',
    description: 'write memory',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string' }, filename: { type: 'string' }, content: { type: 'string' } },
      required: ['action', 'filename'],
    },
    category: 'fs',
    permissionLevel: 'write',
    pathAuthority: [{ kind: 'global-memory', pathParameter: 'filename' }],
  },
];

describe('ToolExecutor run-scoped file ownership', () => {
  const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
  let tmpDir: string;
  let dataDir: string;
  let sessionId: string;
  let sequence = 0;

  beforeEach(async () => {
    sequence += 1;
    sessionId = `ownership-run-scope-${sequence}`;
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ownership-run-scope-')));
    dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ownership-run-scope-data-')));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    resetToolResolver();
    mocks.warns.length = 0;
    mocks.getSchemas.mockReturnValue(schemas);
    mocks.has.mockReturnValue(true);
    mocks.resolve.mockResolvedValue({ execute: mocks.execute });
    mocks.execute.mockReset().mockResolvedValue({ ok: true, output: 'done' });
    mocks.confirmation.mockReset().mockResolvedValue({
      requestId: 'memory-confirmed', confirmed: true, respondedAt: Date.now(), timedOut: false,
    });
  });

  afterEach(async () => {
    getFileOwnershipRegistry().releaseRun(sessionId, 'run-foreground');
    getFileOwnershipRegistry().releaseRun(sessionId, 'run-background');
    getFileOwnershipRegistry().releaseRun(sessionId, 'run-editor');
    if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  function newExecutor() {
    const executor = new ToolExecutor({ workingDirectory: tmpDir, requestPermission: vi.fn(async () => true) });
    executor.setAuditEnabled(false);
    return executor;
  }

  function write(executor: InstanceType<typeof ToolExecutor>, agentId: string, runId: string, file: string) {
    return executor.execute('Write', { file_path: path.join(tmpDir, file), content: `from ${agentId}` }, {
      preApprovedTools: new Set(['Write']), sessionId, agentId, runId,
    });
  }

  it('an expert dispatching delegate_task with outputs[].file does not block the background writer', async () => {
    const executor = newExecutor();
    const dispatched = await executor.execute('delegate_task', {
      title: 'One-page brief',
      short_name: 'brief',
      lane_key: 'brief',
      submission_key: 'brief-1',
      prompt: 'Turn the weekly report into a one-page brief saved as brief.md',
      outputs: [{ format: 'md', file: 'brief.md' }],
    }, { preApprovedTools: new Set(['delegate_task']), sessionId, agentId: 'Brief', runId: 'run-foreground' });
    expect(dispatched, JSON.stringify(dispatched)).toMatchObject({ success: true });

    // The dispatching run is still live (no releaseRun yet): the background task writes as `default`.
    const written = await write(executor, 'default', 'run-background', 'brief.md');

    expect(written, JSON.stringify(written)).toMatchObject({ success: true });
    expect(mocks.warns.filter((entry) => entry.message === 'File ownership claim refused')).toEqual([]);
  });

  it('two live actors writing one file: the second is refused and the refusal names both sides', async () => {
    const executor = newExecutor();
    expect(await write(executor, 'default', 'run-foreground', 'shared.md')).toMatchObject({ success: true });

    const refused = await write(executor, 'Editor', 'run-editor', 'shared.md');

    expect(refused).toMatchObject({
      success: false,
      metadata: { code: 'WRITE_OWNERSHIP_CONFLICT', ownerAgentId: 'default', requesterAgentId: 'Editor' },
    });
    expect(mocks.warns).toContainEqual({
      message: 'File ownership claim refused',
      meta: expect.objectContaining({
        kind: 'claimed',
        ownerActorId: `${sessionId}:default`,
        ownerAgentId: 'default',
        ownerRunIds: ['run-foreground'],
        registeredBy: ['Write'],
        requesterActorId: `${sessionId}:Editor`,
        requesterAgentId: 'Editor',
        requesterRunId: 'run-editor',
      }),
    });
  });

  it('two live runs sharing one actor id: when one ends, a different actor is still refused', async () => {
    const executor = newExecutor();
    expect(await write(executor, 'default', 'run-background', 'shared.md')).toMatchObject({ success: true });
    expect((await write(executor, 'default', 'run-foreground', 'shared.md')).metadata?.code)
      .toBe('WRITE_OWNERSHIP_CONFLICT');
    expect(await write(executor, 'default', 'run-foreground', 'other.md')).toMatchObject({ success: true });

    getFileOwnershipRegistry().releaseRun(sessionId, 'run-foreground');
    expect((await write(executor, 'Editor', 'run-editor', 'shared.md')).metadata?.code).toBe('WRITE_OWNERSHIP_CONFLICT');

    getFileOwnershipRegistry().releaseRun(sessionId, 'run-background');
    expect(await write(executor, 'Editor', 'run-editor', 'shared.md')).toMatchObject({ success: true });
  });

  it('a detached child still running after its parent run ends keeps its claim', async () => {
    const executor = newExecutor();
    await withFileOwnership({ sessionId, agentId: 'child-1', workingDirectory: tmpDir }, async () => {
      expect(await write(executor, 'child-1', 'run-foreground', 'child.md')).toMatchObject({ success: true });
      getFileOwnershipRegistry().releaseRun(sessionId, 'run-foreground');
      expect((await write(executor, 'default', 'run-background', 'child.md')).metadata?.code)
        .toBe('WRITE_OWNERSHIP_CONFLICT');
    });

    expect(await write(executor, 'default', 'run-background', 'child.md')).toMatchObject({ success: true });
  });

  it('two actors writing one global-memory file through MemoryWrite are still refused', async () => {
    const executor = newExecutor();
    const memoryWrite = (agentId: string, runId: string) => executor.execute('MemoryWrite', {
      action: 'write', filename: 'shared-note.md', content: `from ${agentId}`,
    }, { preApprovedTools: new Set(['MemoryWrite']), sessionId, agentId, runId });

    expect(await memoryWrite('default', 'run-foreground')).toMatchObject({ success: true });
    const refused = await memoryWrite('Editor', 'run-editor');

    expect(refused).toMatchObject({ success: false, metadata: { code: 'WRITE_OWNERSHIP_CONFLICT' } });
  });
});
