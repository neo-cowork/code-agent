import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { executeExcelAutomate } from '../../../../../src/host/tools/modules/excel/excelAutomate';
import { getResourceLockManager } from '../../../../../src/host/services/infra/resourceLockManager';

const exec = vi.hoisted(() => vi.fn());
vi.mock('child_process', async importOriginal => {
  const original = await importOriginal<typeof import('child_process')>();
  const { promisify } = await import('node:util');
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: exec }) };
});

const key = 'numbers/com.apple.Numbers/doc-1';
const call = (operation: string, args = {}, allow = true) => executeExcelAutomate(
  { action: 'automate', app: 'numbers', operation, ...args },
  { sessionId: 's', agentId: 'a', abortSignal: new AbortController().signal } as ToolContext,
  async () => allow ? { allow } : { allow, reason: 'denied' },
);
const current = 'com.apple.Numbers';
const legacy = 'com.apple.iWork.Numbers';
const events = vi.fn();
const running = vi.fn();
const installed = vi.fn();
const command = vi.fn();
const values = [[1, 2], [3, 4]] as unknown[][];
const table = {
  name: () => 'Budget', rowCount: () => 2, columnCount: () => 2,
  rows: values.map((row, r) => ({
    r, cells: row.map((_, c) => ({
      get value() { return () => values[r][c]; },
      set value(v: unknown) { command('write', r, c, v); },
    })),
  })),
  columns: [{ c: 0 }, { c: 1 }],
};
const sheet = { name: () => 'Dec', tables: () => [table] };
const doc = { name: () => 'Family', id: () => 'doc-1', sheets: () => [sheet] };

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin', configurable: true } }));
  installed.mockReset().mockImplementation(id => id === current);
  running.mockReset().mockReturnValue(true);
  events.mockReset().mockReturnValue([doc]);
  command.mockReset().mockImplementation(() => expect(getResourceLockManager().isLocked(key)).toBe(true));
  // Run the actual -e bytes against the osascript stand-in. No native Application exists here.
  exec.mockReset().mockImplementation(async (file: string, args: string[]) => {
    expect(file).toBe('osascript');
    expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    const stdout = runInNewContext(args[3] + '\nrun(argv)', {
      argv: args.slice(4),
      ObjC: { import: () => {}, unwrap: (v: unknown) => v },
      $: { NSWorkspace: { sharedWorkspace: { URLForApplicationWithBundleIdentifier: installed } } },
      Application: (id: string) => ({
        running: () => running(id), documents: events, open: events, activate: events,
        addRowBelow: (row: unknown) => command('row', row),
        addColumnAfter: (col: unknown) => command('column', col),
        remove: (item: unknown) => command('remove', item),
      }),
    });
    return { stdout };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(getResourceLockManager().isLocked(key)).toBe(false);
});

describe('Numbers through ExcelAutomate automate', () => {
  it('stopped Numbers sends no events and never opens or launches', async () => {
    running.mockReturnValue(false);
    expect(await call('list_documents')).toMatchObject({
      code: 'NUMBERS_NO_OPEN_DOCUMENT', meta: { documents: '[]' },
      error: expect.stringContaining('No Numbers documents are open.'),
    });
    expect(running).toHaveBeenCalledWith(current);
    expect(events).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
    for (const [, args] of exec.mock.calls) expect(args[3]).not.toMatch(/\b(open|activate|launch|keystroke|click)\s*\(/);
  });

  it('rejects without spawning outside macOS or without approval', async () => {
    expect(await call('list_documents', {}, false)).toMatchObject({ code: 'PERMISSION_DENIED' });
    Object.defineProperty(process, 'platform', { value: 'linux' });
    expect(await call('read')).toMatchObject({ code: 'NUMBERS_UNAVAILABLE', error: expect.stringContaining('macOS') });
    expect(exec).not.toHaveBeenCalled();
  });

  it('distinguishes absent installations from a legacy bundle and lists the hierarchy', async () => {
    installed.mockReturnValue(false);
    expect(await call('list_documents')).toMatchObject({ code: 'NUMBERS_UNAVAILABLE', error: expect.stringContaining('not installed') });
    installed.mockImplementation(id => id === legacy);
    const result = await call('list_documents');
    expect(running).toHaveBeenCalledWith(legacy);
    expect(result.ok && JSON.parse(result.output)).toEqual({ documents: [{ name: 'Family', sheets: [{ name: 'Dec', tables: ['Budget'] }] }] });
  });

  it('maps -1743 without exposing the command or cell data', async () => {
    exec.mockRejectedValueOnce(Object.assign(new Error('private'), { stderr: 'error -1743' }));
    expect(await call('list_documents')).toEqual({ ok: false, code: 'NUMBERS_AUTOMATION_DENIED',
      error: 'Allow Neo to control Numbers in System Settings > Privacy & Security > Automation.' });
  });

  it('requires unique names and returns open names on a miss', async () => {
    events.mockReturnValue([doc, { ...doc, name: () => 'Work' }]);
    for (const document of [undefined, 'Gone']) {
      expect(await call('read', { document, range: 'A1' })).toMatchObject({
        code: 'NUMBERS_NO_OPEN_DOCUMENT', meta: { documents: '["Family","Work"]' },
        error: expect.stringMatching(/Open documents: Family, Work$/),
      });
    }
    events.mockReturnValue([{ ...doc, sheets: () => [sheet, { name: () => 'Jan', tables: () => [table, table] }] }]);
    for (const name of [undefined, 'Jan']) {
      expect(await call('read', { sheet: name, range: 'A1' })).toMatchObject({ code: 'INVALID_ARGS' });
    }
    const read = await call('read', { document: 'Family', sheet: 'Dec', table: 'Budget', range: 'A1:B2' });
    expect(read.ok && JSON.parse(read.output)).toEqual({ data: values });
  });

  it('preserves local dates across month boundaries and includes the cell date offset', async () => {
    const original = values[0];
    values[0] = [
      Object.assign(new Date('2026-12-01T00:00:00+08:00'), { getTimezoneOffset: () => -480 }),
      Object.assign(new Date('2026-11-30T23:15:00-03:30'), { getTimezoneOffset: () => 210 }),
    ];
    try {
      const read = await call('read', { range: 'A1:B1' });
      expect(read.ok && JSON.parse(read.output)).toEqual({
        data: [['2026-12-01T00:00:00.000+08:00', '2026-11-30T23:15:00.000-03:30']],
      });
    } finally {
      values[0] = original;
    }
  });

  it('keeps script bytes identical and payload only in JSON argv', async () => {
    const baseline = await call('list_documents');
    expect(baseline.ok).toBe(true);
    const script = exec.mock.calls[0][1][3];
    for (const text of ['"); do shell script "x', '\\', 'a\nb', 'end tell']) {
      const result = await call('write', { range: 'B2', data: JSON.stringify([[text]]) });
      const args = exec.mock.calls.at(-1)![1];
      expect(args[3] === script, 'script bytes changed').toBe(true);
      expect(args).toHaveLength(5);
      expect(JSON.parse(args[4]).data).toEqual([[text]]);
      expect(result.ok).toBe(true);
      expect(command).toHaveBeenLastCalledWith('write', 1, 1, text);
    }
  });

  it('writes a rectangle and sets formulas via value under the document lock', async () => {
    expect((await call('write', { range: 'A1:B2', data: values })).ok).toBe(true);
    expect(command).toHaveBeenCalledTimes(4);
    expect((await call('set_formula', { range: 'B2', formula: '=SUM(A1:A2)' })).ok).toBe(true);
    expect(command).toHaveBeenLastCalledWith('write', 1, 1, '=SUM(A1:A2)');
  });

  it.each([
    ['insert_rows', 'row', table.rows[1]], ['delete_rows', 'remove', table.rows[1]],
    ['insert_columns', 'column', table.columns[1]], ['delete_columns', 'remove', table.columns[1]],
  ] as const)('executes %s against the named table under lock', async (operation, verb, anchor) => {
    expect((await call(operation, { document: 'Family', table: 'Budget', index: 2 })).ok).toBe(true);
    expect(command).toHaveBeenCalledWith(verb, anchor);
  });

  it('kills a running edit when the user stops and says the document may have changed', async () => {
    const stop = new AbortController();
    const run = exec.getMockImplementation()!;
    exec.mockImplementation((file: string, args: string[], options: { signal?: AbortSignal }) => {
      if (JSON.parse(args[4]).operation === 'resolve') return run(file, args);
      // Node rejects with AbortError after killing the child. Without a signal the script would finish.
      return new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
        stop.abort();
        setImmediate(() => resolve({ stdout: JSON.stringify({ operation: 'delete_rows' }) }));
      });
    });
    const result = await executeExcelAutomate(
      { action: 'automate', app: 'numbers', operation: 'delete_rows', index: 2 },
      { sessionId: 's', agentId: 'a', abortSignal: stop.signal } as ToolContext, async () => ({ allow: true }),
    );
    expect(result).toEqual({ ok: false, code: 'ABORTED', error: expect.stringContaining('may already be in the document') });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('starts no script when the user stops during the permission preflight', async () => {
    const stop = new AbortController();
    const result = await executeExcelAutomate(
      { action: 'automate', app: 'numbers', operation: 'read', range: 'A1' },
      { sessionId: 's', agentId: 'a', abortSignal: stop.signal } as ToolContext, async () => ({ allow: true }),
      () => stop.abort(),
    );
    expect(result).toEqual({ ok: false, code: 'ABORTED', error: 'aborted' });
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid_reply', async () => ({ stdout: 'private cell' })],
    ['-1700', async () => { throw Object.assign(new Error('private cell'), { stderr: 'private cell (-1700)\n' }); }],
    ['killed', async () => { throw Object.assign(new Error('private cell'), { stderr: '', killed: true }); }],
  ])('logs failure kind %s without cell data', async (kind, fail) => {
    exec.mockImplementation(fail);
    const warn = vi.fn();
    const result = await executeExcelAutomate(
      { action: 'automate', app: 'numbers', operation: 'read', range: 'A1' },
      { sessionId: 's', agentId: 'a', abortSignal: new AbortController().signal, logger: { warn } } as unknown as ToolContext,
      async () => ({ allow: true }),
    );
    expect(result).toMatchObject({ code: 'EXECUTION_FAILED' });
    expect(warn.mock.calls).toEqual([['Numbers automation failed', { operation: 'read', editing: false, kind }]]);
  });

  it('rejects invalid dimensions and changed document identity before mutation', async () => {
    expect(await call('write', { range: 'A1:B1', data: [[1]] })).toMatchObject({ code: 'INVALID_ARGS' });
    expect(await call('delete_rows', { index: 2, count: 2 })).toMatchObject({ code: 'INVALID_ARGS' });
    events.mockReturnValueOnce([doc]).mockReturnValueOnce([{ ...doc, id: () => 'new' }]);
    expect(await call('insert_rows', { index: 1 })).toMatchObject({ code: 'NUMBERS_NO_OPEN_DOCUMENT' });
    expect(command).not.toHaveBeenCalled();
  });
});
