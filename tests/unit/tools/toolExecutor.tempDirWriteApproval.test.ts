import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';

describe.each(['foreground', 'background'])('%s Write approval', (route) => {
  let root: string;
  let cwd: string;
  const requestPermission = vi.fn();

  beforeEach(() => {
    getProtocolRegistry();
    root = mkdtempSync(join(tmpdir(), 'write-approval-'));
    cwd = join(root, 'workspace');
    mkdirSync(cwd);
    requestPermission.mockReset().mockResolvedValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    rmSync(root, { recursive: true, force: true });
  });

  function write(file_path: string, mode: 'default' | 'bypassPermissions' = 'default') {
    // A subagent inherits the stricter of its ceiling and the live session mode.
    getPermissionModeManager().setMode(mode, true);
    const sessionId = randomUUID();
    const runId = randomUUID();
    const executor = route === 'foreground'
      ? new ToolExecutor({ workingDirectory: cwd, requestPermission, permissionModeOverride: mode })
      : createSubagentToolRuntime({
        sessionId, effectiveMode: mode,
        context: {
          sessionId, cwd, workspace: cwd, runId,
          resolver: getToolResolver(),
          permission: { request: requestPermission },
          events: { emit: vi.fn(), detached: true },
          modelConfig: { provider: 'mock', model: 'mock-model' },
          abortSignal: new AbortController().signal,
        },
        identity: { agentId: 'helper', runId },
        allowedToolNames: new Set(['Write']),
        checkToolExecution: () => true,
      }).executor;
    executor.setAuditEnabled(false);
    return executor.execute('Write', { file_path, content: 'check' }, { sessionId });
  }

  it.each(['/tmp', tmpdir(), '~', '..'])('asks before writing under %s and honors denial', async (base) => {
    const name = randomUUID() + '.js';
    const target = resolve(cwd, base === '~' ? homedir() : base, name);
    const execute = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, result: 'unexpected' });
    let existedAtRequest: boolean | undefined;
    requestPermission.mockImplementationOnce(async () => {
      existedAtRequest = existsSync(target);
      return false;
    });
    const result = await write(join(base, name));
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(existedAtRequest).toBe(false);
    expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'Write', forceConfirm: true,
      decisionTrace: expect.objectContaining({
        steps: expect.arrayContaining([expect.objectContaining({ rule: 'W3: outside_project', result: 'ask' })]),
      }),
    }));
    expect(requestPermission.mock.calls[0][0].decisionTrace.steps).not.toContainEqual(
      expect.objectContaining({ rule: 'temp_dir_write' }),
    );
    expect(result.success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(existsSync(target)).toBe(false);
  });

  it('writes inside the workspace without asking', async () => {
    const result = await write('x.js');
    expect(result.success).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(readFileSync(join(cwd, 'x.js'), 'utf8')).toBe('check');
  });

  it('retains the Full Access outside-home confirmation for /tmp', async () => {
    const execute = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, result: 'unexpected' });
    const result = await write(join('/tmp', randomUUID() + '.js'), 'bypassPermissions');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({
      reasonCode: PermissionRequestReason.FileWriteOutsideHome,
    }));
    expect(result.success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });
});
