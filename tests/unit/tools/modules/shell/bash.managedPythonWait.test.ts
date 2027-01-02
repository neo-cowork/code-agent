import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';

const mocks = vi.hoisted(() => ({ background: vi.fn(), pty: vi.fn(), foreground: vi.fn() }));
vi.mock('../../../../../src/host/tools/shell/backgroundTasks', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/tools/shell/backgroundTasks')>(),
  startBackgroundTask: mocks.background,
}));
vi.mock('../../../../../src/host/tools/shell/ptyExecutor', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/tools/shell/ptyExecutor')>(),
  createPtySession: mocks.pty,
  getPtySessionOutput: vi.fn(async () => ({ status: 'completed', output: '', exitCode: 0 })),
}));
vi.mock('../../../../../src/host/tools/modules/shell/foregroundCommand', () => ({
  runForegroundCommand: mocks.foreground,
}));
vi.mock('../../../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));
vi.mock('../../../../../src/host/sandbox', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/sandbox')>(),
  wrapCommandForSandbox: (command: string) => ({ command, cleanup: () => {} }),
}));

import { bashModule } from '../../../../../src/host/tools/modules/shell/bash';
import { ENV_RESUME_RUNTIME_STALL_MS } from '../../../../../src/shared/constants/envResume';
import { getToolExecutionTimeoutMs } from '../../../../../src/shared/constants';
import { ensurePythonEnv } from '../../../../../src/host/runtime/pythonEnv/ensure';
import { installFailedError, offlineError, unsupportedError } from '../../../../../src/host/runtime/pythonEnv/errors';
import type { EnsurePythonEnvResult, PythonEnvState } from '../../../../../src/host/runtime/pythonEnv/types';

const runtime = vi.hoisted(() => ({ state: { phase: 'missing', root: 'runtime', pythonPath: null } as PythonEnvState }));
vi.mock('../../../../../src/host/runtime/pythonEnv/ensure', () => ({ ensurePythonEnv: vi.fn() }));
vi.mock('../../../../../src/host/runtime/pythonEnv/state', () => ({
  getManagedPythonPath: () => runtime.state.pythonPath,
  getPythonEnvState: () => runtime.state,
}));

const command = '"$NEO_PYTHON" deck.py';
const pythonPath = '/managed/bin/python';
const root = 'runtime';
const install = vi.mocked(ensurePythonEnv);
let controller: AbortController;
let complete: (result: EnsurePythonEnvResult) => void;

function ready() {
  runtime.state = { phase: 'installed', root, pythonPath };
  complete({ ok: true, root, pythonPath, reused: false });
}

async function execute(args: Record<string, unknown> = {}) {
  const handler = await bashModule.createHandler();
  const ctx: ToolContext = {
    sessionId: 'python-wait',
    workingDir: process.cwd(),
    abortSignal: controller.signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: () => {},
    policyEnforcer: null,
  };
  return handler.execute({ command, timeout: 1000, ...args }, ctx, async () => ({ allow: true }));
}

describe('Bash managed Python', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    controller = new AbortController();
    runtime.state = { phase: 'missing', root, pythonPath: null };
    const pending = new Promise<EnsurePythonEnvResult>((resolve) => { complete = resolve; });
    install.mockReturnValue(pending);
    mocks.background.mockReturnValue({ success: true, taskId: 'runtime-task' });
    mocks.pty.mockReturnValue({ success: true, sessionId: 'runtime-pty' });
    mocks.foreground.mockResolvedValue({ stdout: '', stderr: '' });
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['foreground', {}],
    ['background', { run_in_background: true }],
    ['pty', { pty: true, run_in_background: true }],
  ] as const)('first install runs %s exactly once after readiness', async (path, args) => {
    expect(getToolExecutionTimeoutMs('Bash')).toBeUndefined();
    const result = execute(args);
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(mocks[path]).not.toHaveBeenCalled();
    ready();
    expect((await result).ok).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
    expect(mocks[path]).toHaveBeenCalledTimes(1);
    const env = expect.objectContaining({ NEO_PYTHON: pythonPath });
    if (path === 'background') {
      expect(mocks.background).toHaveBeenCalledWith(command, expect.any(String), 1000, expect.objectContaining({ env }));
    } else {
      expect(mocks[path]).toHaveBeenCalledWith(expect.objectContaining({ command, env, [path === 'pty' ? 'maxRuntime' : 'timeout']: 1000 }));
    }
  });

  it('aborts without running even when the shared install later finishes', async () => {
    const result = execute();
    await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
    controller.abort();
    expect(await result).toMatchObject({ ok: false, code: 'ABORTED' });
    ready();
    expect(mocks.foreground).not.toHaveBeenCalled();
  });

  it('joins an install and stalls only after an unchanged progress window', async () => {
    runtime.state = { phase: 'installing', root, pythonPath: null, percent: 10 };
    vi.useFakeTimers();
    const result = execute();
    await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(ENV_RESUME_RUNTIME_STALL_MS / 2);
    runtime.state.percent = 42;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_RUNTIME_STALL_MS / 2);
    runtime.state.percent = 75;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_RUNTIME_STALL_MS + 1000);
    expect(await result).toMatchObject({ ok: false, code: 'PYTHON_RUNTIME_INSTALLING', error: expect.stringContaining('75%') });
    expect(mocks.foreground).not.toHaveBeenCalled();
    expect(install).toHaveBeenCalledOnce();
  });

  it.each([offlineError(root), installFailedError(root)])('returns $code without executing', async (error) => {
    runtime.state = { phase: 'failed', root, pythonPath: null, error };
    install.mockResolvedValue({ ok: false, root, error });
    expect(await execute()).toMatchObject({ ok: false, code: error.code, error: expect.stringContaining(error.message) });
    expect(install).toHaveBeenCalledOnce();
    expect(mocks.foreground).not.toHaveBeenCalled();
  });

  it('preserves unsupported refusal without installing', async () => {
    const error = unsupportedError(root);
    runtime.state = { phase: 'unsupported', root, pythonPath: null, error };
    expect(await execute()).toMatchObject({ ok: false, code: error.code, error: error.message });
    expect(install).not.toHaveBeenCalled();
    expect(mocks.foreground).not.toHaveBeenCalled();
  });

  it('does not install for unrelated commands', async () => {
    expect((await execute({ command: 'date' })).ok).toBe(true);
    expect(install).not.toHaveBeenCalled();
    expect(mocks.foreground).toHaveBeenCalledOnce();
  });

  it('uses an already installed interpreter immediately', async () => {
    ready();
    expect((await execute()).ok).toBe(true);
    expect(install).not.toHaveBeenCalled();
    expect(mocks.foreground).toHaveBeenCalledWith(expect.objectContaining({ command, env: expect.objectContaining({ NEO_PYTHON: pythonPath }) }));
  });
});
