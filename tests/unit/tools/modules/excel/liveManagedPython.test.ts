// @vitest-environment jsdom
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { executeExcelAutomate } from '../../../../../src/host/tools/modules/excel/excelAutomate';
import { en } from '../../../../../src/renderer/i18n/en';
import { zh } from '../../../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../../../src/renderer/stores/appStore';
import { humanizeToolError, humanizeToolFailureReason, resolveCollapsedFailureSummary } from '../../../../../src/renderer/utils/toolExecutionPresentation';

const { spawn, ensure, managedPath, state } = vi.hoisted(() => ({
  spawn: vi.fn(), ensure: vi.fn(), managedPath: vi.fn(), state: vi.fn(),
}));
vi.mock('child_process', async (original) => ({ ...await original<typeof import('child_process')>(), spawn }));
vi.mock('../../../../../src/host/runtime/pythonEnv/state', () => ({
  getManagedPythonPath: managedPath, getPythonEnvState: state,
}));
vi.mock('../../../../../src/host/runtime/pythonEnv/ensure', () => ({ ensurePythonEnv: ensure }));

const interpreter = '/managed/venv/bin/python';

interface StandInChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
}

// Stand-ins stop at the child process. Everything between the ExcelAutomate entry
// and the spawned interpreter, the shared bridge included, is production code.
function spawnStandIn(emit: (child: StandInChild) => void): StandInChild {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
  });
  spawn.mockImplementationOnce(() => {
    // Emit only after the bridge attached its listeners to the returned child.
    queueMicrotask(() => emit(child));
    return child;
  });
  return child;
}

function respond(payload: object) {
  spawnStandIn((child) => {
    child.stdout.emit('data', JSON.stringify(payload));
    child.emit('close', 0);
  });
}

async function checkDisplay(code: string | undefined, error: string) {
  const { ToolDetails } = await import('../../../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails');
  const toolCall = {
    id: 'write-total', name: 'ExcelAutomate', arguments: { action: 'automate', operation: 'write' },
    result: { toolCallId: 'write-total', success: false, error, metadata: { code } },
  };
  const previous = useAppStore.getState().language;
  try {
    for (const language of ['zh', 'en'] as const) {
      useAppStore.setState({ language });
      const t = language === 'zh' ? zh : en;
      const copy = humanizeToolError(error, toolCall.name, t, { code });
      if (!copy?.detail) throw new Error('Expected localized guidance');
      const view = render(createElement(ToolDetails, { compact: true, toolCall }));
      const html = view.container.textContent;
      view.unmount();
      expect(html).toContain(copy.summary);
      expect(html).toContain(copy.detail);
      expect(html).not.toMatch(/pip|python/i);
      expect(resolveCollapsedFailureSummary(toolCall, t)).toBe(copy.summary);
      expect(humanizeToolFailureReason(toolCall, t)).toBe(copy.detail);
    }
  } finally {
    useAppStore.setState({ language: previous });
  }
}

function automate() {
  const ctx = {
    sessionId: 'session', agentId: 'agent', workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  } as unknown as ToolContext;
  return executeExcelAutomate(
    { action: 'automate', operation: 'write', file_path: 'sales.xlsx', range: 'B20', data: [[42]] },
    ctx, async () => ({ allow: true }),
  );
}

describe('ExcelAutomate automate', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    managedPath.mockReturnValue(null);
    ensure.mockReturnValue(new Promise(() => {}));
  });

  it.each(['missing', 'installing'])('returns immediately when %s', async (phase) => {
    state.mockReturnValue({ phase, percent: 40 });
    const result = await automate();
    expect(result).toMatchObject({ ok: false, code: 'PYTHON_RUNTIME_INSTALLING' });
    expect(ensure).toHaveBeenCalledTimes(phase === 'missing' ? 1 : 0);
    expect(spawn).not.toHaveBeenCalled();
    if (!result.ok) {
      await checkDisplay(result.code, result.error);
      expect(result.error).toContain(phase === 'missing' ? 'one to three minutes' : '40%');
      for (const t of [zh, en]) {
        const copy = humanizeToolError(result.error, 'ExcelAutomate', t, { code: result.code });
        expect(copy).toEqual(t.toolErrors.codes.PYTHON_RUNTIME_INSTALLING);
      }
    }
  });

  it.each([
    ['failed', 'PYTHON_RUNTIME_OFFLINE'],
    ['failed', 'PYTHON_RUNTIME_INSTALL_FAILED'],
    ['unsupported', 'PYTHON_RUNTIME_UNSUPPORTED'],
  ])('passes through %s %s', async (phase, code) => {
    state.mockReturnValue({ phase, error: { code, message: 'Unavailable' } });
    expect(await automate()).toMatchObject({ ok: false, code, error: expect.stringContaining('Unavailable') });
    expect(ensure).toHaveBeenCalledTimes(phase === 'failed' ? 1 : 0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('offers both alternatives without setup jargon when Excel is unavailable', async () => {
    managedPath.mockReturnValue(interpreter);
    respond({ success: true, xlwings_available: true, excel_available: false });
    const result = await automate();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected unavailable Excel');
    await checkDisplay(result.code, result.error);
    expect(result.code).toBe('EXCEL_APP_UNAVAILABLE');
    expect(result.error).toMatch(/ExcelAutomate.*edit.*on screen.*computer use/);
    expect(JSON.stringify(result)).not.toMatch(/pip|python/i);
    for (const t of [zh, en]) {
      const copy = humanizeToolError(result.error, 'ExcelAutomate', t, { code: result.code });
      expect(copy?.summary).toContain('Microsoft Excel');
      expect(copy?.detail).toMatch(t === zh ? /直接编辑.*文件.*屏幕操作/ : /Edit.*file directly.*on screen/);
      expect(JSON.stringify(copy)).not.toMatch(/pip|python/i);
    }
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('uses managed Python for both the Excel probe and write', async () => {
    managedPath.mockReturnValue(interpreter);
    respond({ success: true, xlwings_available: true, excel_available: true });
    respond({ success: true, workbook: 'sales.xlsx', sheet: 'Sales', message: 'B20 updated' });
    expect(await automate()).toMatchObject({ ok: true, output: expect.stringContaining('B20 updated') });
    expect(spawn.mock.calls.map(([executable]) => executable)).toEqual([interpreter, interpreter]);
    expect(spawn.mock.calls[0][1]).toEqual([expect.stringContaining('xlwings_bridge.py'), '--check']);
    expect(spawn.mock.calls[1][1]).toContain('write');
    expect(ensure).not.toHaveBeenCalled();
  });

  // Each row is one way the Excel probe itself can fail. The bridge then answers
  // success:false with the cause, and nothing is known about Excel either way.
  const probeFailures = [
    {
      shape: 'a non-zero exit',
      emit: (child: StandInChild) => {
        child.stderr.emit('data', 'Traceback (most recent call last): ImportError: No module named xlwings');
        child.emit('close', 1);
      },
      cause: /ImportError: No module named xlwings/,
    },
    {
      shape: 'a process error',
      emit: (child: StandInChild) => child.emit('error', new Error('spawn /managed/venv/bin/python EACCES')),
      cause: /EACCES/,
    },
    {
      shape: 'unparsable output',
      emit: (child: StandInChild) => {
        child.stdout.emit('data', 'Excel is busy');
        child.emit('close', 0);
      },
      cause: /JSON 解析失败: Excel is busy/,
    },
  ];

  it.each(probeFailures)('surfaces the real cause when the Excel probe ends with $shape', async ({ emit, cause }) => {
    managedPath.mockReturnValue(interpreter);
    spawnStandIn(emit);
    const result = await automate();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected the probe to fail');
    expect(result.code).not.toBe('EXCEL_APP_UNAVAILABLE');
    expect(result.error).toMatch(cause);
    expect(spawn).toHaveBeenCalledTimes(1);
    for (const t of [zh, en]) {
      expect(JSON.stringify(humanizeToolError(result.error, 'ExcelAutomate', t, { code: result.code })))
        .not.toContain('Microsoft Excel');
    }
  });

  it('surfaces the real cause when the Excel probe hangs', async () => {
    vi.useFakeTimers();
    try {
      managedPath.mockReturnValue(interpreter);
      const child = spawnStandIn(() => {});
      const pending = automate();
      await vi.advanceTimersByTimeAsync(120_000);
      const result = await pending;
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected the probe to fail');
      expect(result.code).not.toBe('EXCEL_APP_UNAVAILABLE');
      expect(result.error).toMatch(/Excel status check failed: .*超时 \(120s\): xlwings_bridge\.py/);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces the real cause when the interpreter cannot start', async () => {
    // No stand-in for the child process here: only the runtime state is faked.
    const { spawn: realSpawn } = await vi.importActual<typeof import('child_process')>('child_process');
    managedPath.mockReturnValue('/nowhere/neo-python/bin/python');
    spawn.mockImplementationOnce(realSpawn);
    const result = await automate();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected the probe to fail');
    expect(result.code).not.toBe('EXCEL_APP_UNAVAILABLE');
    expect(result.error).toMatch(/^Excel status check failed: Python 执行失败: spawn .*ENOENT/);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
