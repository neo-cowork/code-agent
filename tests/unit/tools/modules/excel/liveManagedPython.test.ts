// @vitest-environment jsdom
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { executeExcelAutomate } from '../../../../../src/host/tools/modules/excel/excelAutomate';
import { executePdfAutomate } from '../../../../../src/host/tools/modules/network/pdfAutomate';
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

const locale = vi.hoisted(() => vi.fn(() => 'zh'));
vi.mock('../../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: locale }));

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

function context() {
  const ctx = {
    sessionId: 'session', agentId: 'agent', workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  } as unknown as ToolContext;
  return ctx;
}

function automate() {
  const ctx = context();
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
      expect(result.userMessage).toBeUndefined();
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
      cause: /returned invalid JSON: Excel is busy/,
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
      expect(result.error).toMatch(/Excel status check failed: xlwings_bridge\.py did not finish within 120s and was stopped/);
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
    expect(result.error).toMatch(/^Excel status check failed: Could not run xlwings_bridge\.py: spawn .*ENOENT/);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

const failures = [
  {
    args: { action: 'automate', operation: 'get_active' },
    code: undefined,
    zh: '这一步用时过长，已停止。请先看看文件有没有变化，再重试。',
    en: 'This step took too long and was stopped. Check whether the file changed before trying again.',
  },
  {
    args: { action: 'automate', operation: 'get_active' },
    code: 'EXCEL_NO_OPEN_WORKBOOK',
    zh: 'Excel 里没有打开的工作簿。请先打开要处理的文件，再让 Neo 继续。',
    en: 'No workbook is open in Excel. Open the file you want to work on, then ask Neo to continue.',
  },
  {
    args: { action: 'extract_tables', input_path: 'missing.pdf' },
    code: 'PDF_INPUT_NOT_FOUND',
    zh: '找不到这份 PDF。请确认文件名和位置，再告诉 Neo。',
    en: 'Neo could not find this PDF. Check its name and location, then tell Neo.',
  },
  {
    args: { action: 'split', input_path: 'short.pdf', ranges: [{ start: 0, end: 9, output: 'part.pdf' }] },
    code: 'PDF_PAGE_RANGE_INVALID',
    zh: '要拆分的页码超出了这份 PDF 的页数。请核对页码后再试。',
    en: 'The pages to split are outside this PDF. Check the page numbers and try again.',
  },
];

describe.each(['zh', 'en'] as const)('ToolDetails %s', (language) => {
  it.each(failures)('shows recovery guidance for $en', async (scenario) => {
    const { ToolDetails } = await import('../../../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails');
    const { args, code } = scenario;
    const excel = args.action === 'automate';
    const ctx = context();
    const previous = useAppStore.getState().language;
    locale.mockReturnValue(language);
    managedPath.mockReturnValue(interpreter);
    try {
      if (!code) {
        vi.useFakeTimers();
        spawnStandIn(() => {});
      } else {
        if (excel) respond({ success: true, xlwings_available: true, excel_available: true });
        respond({ success: false, code, error: 'diagnostic detail' });
      }
      const pending = (excel ? executeExcelAutomate : executePdfAutomate)(args, ctx, async () => ({ allow: true }));
      if (!code) await vi.advanceTimersByTimeAsync(120_000);
      const result = await pending;
      if (result.ok) throw new Error('Expected failure');
      expect(result.code).toBe(code);
      if (!code) expect(result.error).toMatch(/^Excel status check failed: xlwings_bridge\.py did not finish/);
      expect(ctx.logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        error: result.error.replace(/^Excel status check failed: /, ''),
      }));
      expect(result.userMessage).toBe(scenario[language]);
      useAppStore.setState({ language });
      const toolCall = {
        id: 'step', name: excel ? 'ExcelAutomate' : 'PdfAutomate', arguments: args,
        result: { toolCallId: 'step', success: false, error: result.error, userMessage: result.userMessage, metadata: { code } },
      };
      const view = render(createElement(ToolDetails, { compact: true, toolCall }));
      try {
        const text = view.container.textContent;
        expect(text).toContain(scenario[language]);
        expect(text).not.toMatch(/\.py|diagnostic detail|exit code/i);
        if (language === 'en') expect(text).not.toMatch(/\p{Script=Han}/u);
        expect(view.queryByTestId('tool-raw-error-toggle')).toBeNull();
      } finally {
        view.unmount();
      }
    } finally {
      vi.useRealTimers();
      useAppStore.setState({ language: previous });
    }
  });
});
