import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { score } from '../../eval/sheet-gui-cua/score';
import tasks from '../../eval/sheet-gui-cua/tasks.json';

function example(): Parameters<typeof score>[0] {
  const base = { session: 'chat', taskId: 'child', pid: 21, window: 11, ok: true };
  const observe = { ...base, tool: 'mcp__cua-driver__get_window_state' };
  const input = { ...base, tool: 'mcp__cua-driver__click' };
  return {
    task: 'insert', file: '/sandbox/sales-start.xlsx', parent: 'chat', child: 'child',
    delegate: { session: 'chat', child: 'child', tool: 'delegate_task', receipt: 'db.json#1' },
    pid: 21, window: 11, handoffs: 1, takeovers: 0, elapsedMs: 8300, terminalReceipt: 'end.json',
    calls: [
      { ...observe, id: 'a', receipt: 'trace#1' },
      { ...input, id: 'b', receipt: 'trace#2', ok: false },
      { ...input, id: 'c', receipt: 'trace#3', mutation: true },
      { ...observe, id: 'd', receipt: 'trace#4' },
    ],
    check: { matched: true, windowReceipt: 'result.png' },
  };
}

describe('desktop trial', () => {
  it('counts failed inputs separately from observations', () => {
    expect(score(example())).toEqual({ attempted: true, pass: true, failure: null, actions: 2, observations: 2,
      handoffs: 1, takeovers: 0, elapsedMs: 8300 });
  });

  it('excludes blocked submissions but counts linked failed desktop input', () => {
    const t = example();
    const [observe, failed] = t.calls;
    for (const calls of [[], [observe], [{ ...failed, taskId: 'other' }],
      [{ ...failed, window: 22 }], [{ ...failed, receipt: '' }]]) {
      expect(score({ ...t, calls })).toMatchObject({ attempted: false, pass: false });
    }
    expect(score({ ...t, calls: [observe, failed] })).toMatchObject({
      attempted: true, actions: 1, observations: 1, pass: false,
    });
  });

  it('links desktop events in the shared chat to the delegated task', () => {
    const t = example();
    expect(score(t).pass).toBe(true);
    t.calls[2].taskId = 'sibling';
    expect(score(t).pass).toBe(false);
  });

  it('counts window discovery without treating it as confirmation', () => {
    const t = example();
    const discovery = { ...t.calls[0], id: 'list', tool: 'mcp__cua-driver__list_windows',
      pid: 0, window: 0, receipt: 'trace#0' };
    t.calls.unshift(discovery);
    expect(score(t)).toMatchObject({ pass: true, observations: 3 });
    t.calls.pop();
    t.calls.push({ ...discovery, id: 'again' });
    expect(score(t).pass).toBe(false);
  });

  it('rejects an otherwise correct result without final observation', () => {
    const trial = example();
    trial.calls.pop();
    expect(score(trial).pass).toBe(false);
  });

  it.each([
    { session: 'other' }, { taskId: 'sibling' }, { tool: 'computer_use' }, { pid: 9 }, { window: 20 },
    { ok: false }, { receipt: '' }, { id: 'a' },
  ])('rejects invalid final observation %j', change => {
    const trial = example();
    Object.assign(trial.calls[3], change);
    expect(score(trial).pass).toBe(false);
  });

  it('requires independent verification and autonomous, linked mutation', () => {
    const t = example();
    for (const patch of [
      { takeovers: 1 }, { parent: 'other' }, { terminalReceipt: '' },
      { check: { ...t.check, matched: false } }, { check: { ...t.check, windowReceipt: '' } },
      { calls: t.calls.filter(c => !c.mutation) },
    ]) expect(score({ ...t, ...patch }).pass).toBe(false);
    expect(score({ ...t, failure: 'wrong click' }).failure).toBe('wrong click');
  });

  it('requires filter clearing and same-file reopening for the relevant tasks', () => {
    const t = example();
    t.task = 'filter';
    expect(score(t).pass).toBe(false);
    t.check.clearedFilterReceipt = 'all-rows.png';
    expect(score(t).pass).toBe(true);
    t.task = 'save';
    t.check.reopened = '/sandbox/other.xlsx';
    expect(score(t).pass).toBe(false);
    t.check.reopened = t.file;
    expect(score(t).pass).toBe(true);
  });

  it('ships eight shared prompts and only the prescribed starting values', async () => {
    expect(Object.keys(tasks)).toEqual(['insert', 'fill', 'sort', 'filter', 'format', 'merge', 'copy', 'save']);
    for (const { prompt, expected } of Object.values(tasks)) {
      expect(prompt).toMatch(/^Use delegate_task to work in the background using \{tool\} in \{app\} on \{file\}\. /);
      expect(expected.length).toBeGreaterThan(0);
    }
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile('tests/eval/sheet-gui-cua/fixtures/sales-start.xlsx');
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(['Sales', 'Summary']);
    for (const sheet of book.worksheets) {
      expect(sheet.rowCount).toBeGreaterThanOrEqual(8);
      expect(sheet.columns.length).toBeGreaterThanOrEqual(4);
      const cells: Record<string, unknown> = {};
      sheet.eachRow(row => row.eachCell(cell => { cells[cell.address] = cell.value; }));
      expect(cells).toEqual(sheet.name === 'Summary' ? {} : {
        A1: 'SKU', B1: 'Units', C1: 'Price', D1: 'Total', A7: 'Review',
        A2: 'R03', B2: 3, C2: 7.5, A3: 'R01', B3: 1, C3: 12,
        A4: 'R04', B4: 4, C4: 2.25, A5: 'R02', B5: 2, C5: 5,
      });
    }
  });
});
