import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({ getDefinition: resolverState.getDefinition, execute: resolverState.execute }),
}));
vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({ isCacheable: () => false, get: () => null, set: vi.fn() }),
}));
vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../src/host/security/writeIsolation', () => ({
  getWriteIsolationManager: () => ({ acquire: vi.fn(async () => () => {}) }),
  getWriteIsolationScope: () => null,
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger: log, createLogger: () => log };
});

const { ToolExecutor } = await import('../../../src/host/tools/toolExecutor');
const { imageAnalyzeSchema } = await import('../../../src/host/tools/modules/network/imageAnalyze.schema');
const { getChatUploadRoots } = await import('../../../src/host/tools/file/pathUtils');
import type { PermissionRequestData } from '../../../src/host/tools/types';

// Batch image_analyze (paths[] + filter): the host classifies every entry against the real
// upload / temp roots, so the approval card can show place words instead of absolute roots.
describe('ToolExecutor image_analyze batch approval: per-entry path display', () => {
  const UUID = '12345678-1234-4234-8234-123456789abc';
  const uploadFile = path.join(getChatUploadRoots()[0], UUID, 'x.png');
  const tmpGlob = path.join(os.tmpdir(), 'scans', '*.png');
  const workspaceFile = '/project/photos/c.png';
  // Masking rewrites the sk- folder name; the host classification must keep the original entry.
  const secretFolder = '/tmp/sk-vacation/receipt.png';

  beforeEach(() => {
    resolverState.getDefinition.mockReset();
    resolverState.getDefinition.mockImplementation((name: string) => (name === 'image_analyze'
      ? { ...imageAnalyzeSchema, requiresPermission: true }
      : undefined));
    resolverState.execute.mockReset();
    resolverState.execute.mockResolvedValue({ success: true, output: 'ok' });
  });

  async function ask(params: Record<string, unknown>): Promise<PermissionRequestData> {
    const requestPermission = vi.fn(async (_request: unknown) => false);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: '/project', forcePermissionHandler: true });
    executor.setAuditEnabled(false);
    await executor.execute('image_analyze', params, { sessionId: 's1' });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(resolverState.execute).not.toHaveBeenCalled();
    return requestPermission.mock.calls[0][0] as PermissionRequestData;
  }

  it('classifies each entry (temp glob, upload, workspace) on the same index and drops a forged list', async () => {
    const forged = [{ path: workspaceFile, kind: 'temp', rest: 'forged.png' }];
    const request = await ask({
      paths: ['/tmp/a/*.jpg', secretFolder, tmpGlob, uploadFile, workspaceFile],
      filter: 'has a cat',
      pathDisplays: forged,
    });
    expect(request.type).toBe('network');
    expect(request.details.pathDisplays).not.toBe(forged);
    expect(request.details.pathDisplays).toEqual([
      ...(process.platform === 'win32' ? [undefined, undefined] : [
        { path: '/tmp/a/*.jpg', kind: 'temp', rest: 'a/*.jpg' },
        { path: secretFolder, kind: 'temp', rest: 'sk-vacation/receipt.png' },
      ]),
      { path: tmpGlob, kind: 'temp', rest: 'scans/*.png' },
      { path: uploadFile, kind: 'upload', rest: 'x.png' },
      undefined,
    ]);
    // The renderer matches its place word on this exact string, so it must be the unmasked entry.
    const displays = request.details.pathDisplays as Array<{ path: string } | undefined>;
    if (process.platform !== 'win32') expect(displays[1]?.path).toBe(secretFolder);
    expect(JSON.stringify(request.details)).not.toContain('forged.png');
    expect(request.details.pathDisplay).toBeUndefined();
  });

  it('removes a forged list when no entry is under an upload or temp root', async () => {
    const request = await ask({
      paths: [workspaceFile],
      filter: 'has a cat',
      pathDisplays: [{ path: workspaceFile, kind: 'upload', rest: 'c.png' }],
    });
    expect(request.details).not.toHaveProperty('pathDisplays');
    expect(request.details.paths).toEqual([workspaceFile]);
  });
});
