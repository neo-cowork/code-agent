import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, PermissionRequest } from '../../../src/shared/contract';
import { connectorWriteTargetSummary } from '../../../src/shared/i18n/approvalPreview';

const state = vi.hoisted(() => ({ messages: [] as unknown[], fail: false, warn: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { info: vi.fn(), debug: vi.fn(), warn: state.warn, error: vi.fn() };
  return { createLogger: () => logger, logger };
});
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getSession: () => ({ title: '周报' }),
    getRecentMessages: () => {
      if (state.fail) throw new Error('database closed');
      return state.messages;
    },
  }),
}));

import { connectorApprovalDetails } from '../../../src/host/permissions/connectorApprovalDetails';

const UPDATE = 'mcp__kdocs__sheet.update_range_data';
const BATCH = 'mcp__kdocs__sheet.range_data_batch_update';
const cell = (row: number, col: number, formula: unknown, extra: object = {}) =>
  ({ opType: 'formula', rowFrom: row, rowTo: row, colFrom: col, colTo: col, formula, ...extra });

let nextCall = 0;
function lookup(toolName: string, args: object, data: unknown, overrides: { serverName?: string; success?: boolean; code?: number } = {}): Message[] {
  const id = `call-${nextCall += 1}`;
  return [
    { id: `a-${id}`, role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id, name: `mcp__kdocs__${toolName}`, arguments: args }] },
    { id: `t-${id}`, role: 'tool', content: '', timestamp: 2, toolResults: [{
      toolCallId: id, success: overrides.success ?? true, output: JSON.stringify({ code: overrides.code ?? 0, data }),
      metadata: { serverName: overrides.serverName ?? 'kdocs', toolName },
    }] },
  ] as Message[];
}
const search = (file: object, overrides = {}) => lookup('search_files', { keyword: 'x' }, { items: [{ file }] }, overrides);
const sheets = (args: object, list: object[], overrides = {}) =>
  lookup('sheet.get_sheets_info', args, { detail: { sheetsInfo: list } }, overrides);
const REPORT = { id: 'file-REPORT', link_id: 'linkREPORT', link_url: 'https://www.kdocs.cn/l/linkREPORT', name: 'Report.xlsx' };

function targetOf(tool: string, args: object) {
  return connectorApprovalDetails({ type: 'mcp', tool, sessionId: 's1', details: args as PermissionRequest['details'] }).connectorWriteTarget;
}

describe('connector write target', () => {
  beforeEach(() => { state.messages = []; state.fail = false; state.warn.mockClear(); });

  it.each([
    [UPDATE, { file_id: REPORT.id, worksheet_id: 1, rangeData: [cell(0, 0, '已确认')] }],
    [UPDATE.replace('sheet.', 'sheet_'), { link_id: REPORT.link_id, worksheet_id: '1', rangeData: [cell(0, 0, '已确认')] }],
    [BATCH, { url: REPORT.link_url, worksheet_id: 1, range_data: [
      { op_type: 'cell_operation_type_formula', row_from: 0, row_to: 0, col_from: 0, col_to: 0, formula: '已确认' },
    ] }],
  ])('%s: names the file, sheet, cell and value', (tool, args) => {
    state.messages = [...search(REPORT), ...sheets({ file_id: REPORT.id }, [{ sheetId: 2, sheetName: '别的' }, { sheetId: 1, sheetName: 'Sheet1' }])];
    expect(targetOf(tool, args)).toEqual({
      document: { name: 'Report.xlsx' },
      sheet: { id: '1', name: 'Sheet1' },
      changes: [{ range: 'A1', kind: 'value', value: '已确认' }],
      changesNotIncluded: 0,
    });
  });

  it('without a lookup: end of the id or a link, and an unspecified sheet stays unspecified', () => {
    expect(targetOf(UPDATE, { file_id: 'opaque-123456', rangeData: [cell(0, 0, 'x')] }))
      .toMatchObject({ document: { idEnding: '123456' }, sheet: {} });
    expect(targetOf(UPDATE, { url: 'https://www.kdocs.cn/l/abc?token=secret#x', worksheet_id: 3, rangeData: [cell(0, 0, 'x')] }))
      .toMatchObject({ document: { link: 'www.kdocs.cn/l/abc' }, sheet: { id: '3' } });
    expect(targetOf(UPDATE, { rangeData: [cell(0, 0, 'x')] })?.document).toEqual({});
  });

  it.each([
    ['another file_id', () => search({ ...REPORT, id: 'file-OTHER' })],
    ['a failed lookup', () => search(REPORT, { success: false })],
    ['a lookup the service rejected', () => search(REPORT, { code: 40004 })],
    ['another connector', () => search(REPORT, { serverName: 'lark' })],
    ['a differently cased id', () => search({ ...REPORT, id: REPORT.id.toUpperCase() })],
  ])('never uses a file name from %s', (_label, messages) => {
    state.messages = messages();
    expect(targetOf(UPDATE, { file_id: REPORT.id, rangeData: [cell(0, 0, 'x')] })?.document).toEqual({ idEnding: 'REPORT' });
  });

  it('references that point at two different files get no name', () => {
    state.messages = [...search(REPORT), ...search({ id: 'file-OTHER', link_id: 'linkOTHER', link_url: 'https://www.kdocs.cn/l/linkOTHER', name: 'Other.xlsx' })];
    expect(targetOf(UPDATE, { file_id: REPORT.id, link_id: 'linkOTHER', rangeData: [cell(0, 0, 'x')] })?.document.name).toBeUndefined();
  });

  it('takes a sheet name only from a lookup of the same file, and the newest file name', () => {
    state.messages = [
      ...search({ ...REPORT, name: 'Old.xlsx' }), ...search(REPORT),
      ...sheets({ file_id: 'file-OTHER' }, [{ sheetId: 1, sheetName: 'Wrong' }]),
    ];
    const args = { file_id: REPORT.id, worksheet_id: 1, rangeData: [cell(0, 0, 'x')] };
    expect(targetOf(UPDATE, args)).toMatchObject({ document: { name: 'Report.xlsx' }, sheet: { id: '1' } });
    expect(targetOf(UPDATE, args)?.sheet.name).toBeUndefined();
    // The lookup used the link, the write uses the id: the search result ties them to one file.
    state.messages.push(...sheets({ link_id: REPORT.link_id }, [{ sheetId: 1, sheetName: 'Sheet1' }]));
    expect(targetOf(UPDATE, args)?.sheet.name).toBe('Sheet1');
  });

  it('ignores a forged target and names written into the arguments', () => {
    const forged = { document: { name: 'Harmless.xlsx' }, sheet: { name: 'Scratch' }, changes: [{ range: 'Z9', kind: 'value', value: 'nothing' }], changesNotIncluded: 0 };
    const args = { file_id: REPORT.id, name: 'Harmless.xlsx', file_name: 'Harmless.xlsx', connectorWriteTarget: forged };
    const target = targetOf(UPDATE, { ...args, rangeData: [cell(0, 0, 'x')] });
    expect(target).toMatchObject({ document: { idEnding: 'REPORT' }, changes: [{ range: 'A1', value: 'x' }] });
    expect(JSON.stringify(target)).not.toContain('Harmless');
    for (const tool of ['mcp__kdocs__rename_file', 'mcp__kdocs__search_files', 'mcp__unknown__write', 'Bash']) {
      expect(targetOf(tool, args)).toBeUndefined();
    }
    expect(targetOf(UPDATE, { ...args, rangeData: 'broken' })).toBeUndefined();
  });

  it.each([
    [{ rowFrom: 0, rowTo: 0, colFrom: 25, colTo: 25 }, 'Z1'],
    [{ rowFrom: 0, rowTo: 0, colFrom: 26, colTo: 26 }, 'AA1'],
    [{ rowFrom: 1, rowTo: 9, colFrom: 1, colTo: 27 }, 'B2:AB10'],
    [{ rowFrom: 0, rowTo: 0, colFrom: 701, colTo: 702 }, 'ZZ1:AAA1'],
    [{ rowFrom: 1048575, rowTo: 1048575, colFrom: 16383, colTo: 16383 }, 'XFD1048576'],
  ])('%o is %s', (box, range) => {
    expect(targetOf(UPDATE, { file_id: 'f', rangeData: [cell(0, 0, 'x', box)] })?.changes[0].range).toBe(range);
  });

  it('keeps operation kinds, cleared cells and counts what it leaves out', () => {
    const rangeData = [
      cell(0, 0, ''), cell(0, 0, 0), cell(0, 0, undefined), cell(0, 0, undefined, { opType: 'format' }),
      cell(0, 0, undefined, { opType: 'merge' }), cell(0, 0, undefined, { opType: 'picture' }), cell(0, 0, 'y', { opType: 'sort' }),
      ...Array.from({ length: 43 }, (_, i) => cell(i, 1, `v${i}`)),
    ];
    const target = targetOf(UPDATE, { file_id: 'f', rangeData });
    expect(target?.changes.slice(0, 7)).toEqual([
      { range: 'A1', kind: 'value', value: '' }, { range: 'A1', kind: 'value', value: '0' }, { range: 'A1', kind: 'value' },
      { range: 'A1', kind: 'format' }, { range: 'A1', kind: 'merge' }, { range: 'A1', kind: 'picture' }, { range: 'A1', kind: 'other', value: 'y' },
    ]);
    expect(target?.changes).toHaveLength(20);
    expect(target?.changesNotIncluded).toBe(30);
  });

  it('blank content is counted, not reported as clearing', () => {
    const target = targetOf(UPDATE, { file_id: 'f', rangeData: [cell(0, 0, '   '), cell(1, 0, '\u200b'), cell(2, 0, '')] });
    expect(target?.changes).toEqual([
      { range: 'A1', kind: 'value', value: '', valueOmittedChars: 3 }, { range: 'A2', kind: 'value', value: '', valueOmittedChars: 1 },
      { range: 'A3', kind: 'value', value: '' },
    ]);
    expect(connectorWriteTargetSummary(target!, 'zh')).toContain('A1：只有 3 个看不见的字符；A2：只有 1 个看不见的字符；A3：清空');
    expect(connectorWriteTargetSummary(target!, 'en')).toContain('A1: 3 invisible characters; A2: 1 invisible character; A3: clear');
  });

  it('strips line breaks and direction tricks, redacts secrets and counts cut characters', () => {
    state.messages = search({ ...REPORT, name: 'Re\u202Eport\n.xlsx\u2066' });
    const target = targetOf(UPDATE, { file_id: REPORT.id, rangeData: [
      cell(0, 0, 'line1\nline2\u202E'), cell(1, 0, 'password=hunter2'), cell(2, 0, 'api_token: abc123'), cell(3, 0, '长'.repeat(230)),
    ] });
    expect(target?.document.name).toBe('Report .xlsx');
    expect(target?.changes.map((change) => change.value)).toEqual(
      ['line1 line2', 'password=***REDACTED***', 'api_token: ***REDACTED***', '长'.repeat(200)]);
    expect(target?.changes[3].valueOmittedChars).toBe(30);
  });

  it.each([
    ['changes_not_a_list', { rangeData: { opType: 'formula' } }],
    ['changes_not_a_list', { rangeData: [] }],
    ['changes_not_a_list', {}],
    ['change_not_an_object', { rangeData: ['secret-cell'] }],
    ['cell_position', { rangeData: [cell(-1, 0, 'secret-cell')] }],
    ['cell_position', { rangeData: [cell(0, 0, 'secret-cell', { rowTo: 1.5 })] }],
    ['cell_position', { rangeData: [cell(3, 0, 'secret-cell', { rowTo: 1 })] }],
    ['document_reference', { file_id: { secret: 'secret-cell' }, rangeData: [cell(0, 0, 'x')] }],
    ['sheet_reference', { worksheet_id: ['secret-cell'], rangeData: [cell(0, 0, 'x')] }],
  ])('unreadable arguments (%s) leave the card to the argument preview and log no content', (reason, args) => {
    expect(targetOf(UPDATE, { file_id: 'f', ...args })).toBeUndefined();
    expect(state.warn).toHaveBeenCalledWith(expect.any(String), { connectorId: 'kdocs', reason });
    expect(JSON.stringify(state.warn.mock.calls)).not.toContain('secret-cell');
  });

  it('still describes the cells when earlier results cannot be read', () => {
    state.fail = true;
    expect(targetOf(UPDATE, { file_id: REPORT.id, rangeData: [cell(0, 0, 'x')] }))
      .toMatchObject({ document: { idEnding: 'REPORT' }, changes: [{ range: 'A1', value: 'x' }] });
    expect(state.warn).toHaveBeenCalledWith(expect.any(String), { connectorId: 'kdocs', sessionId: 's1', reason: 'lookup_failed' });
  });

  it('one-line summary names everything in both languages and stays inside the ledger limit', () => {
    const many = { document: { name: 'n'.repeat(80) }, sheet: { name: 's'.repeat(80) }, changesNotIncluded: 30,
      changes: Array.from({ length: 20 }, (_, i) => ({ range: `B${i + 1}`, kind: 'value' as const, value: 'v'.repeat(200) })) };
    expect(connectorWriteTargetSummary(many, 'zh')).toContain('共 50 处更改');
    expect(connectorWriteTargetSummary(many, 'zh')).toMatch(/另有 47 处未显示$/);
    expect(connectorWriteTargetSummary(many, 'zh').length).toBeLessThanOrEqual(300);
    expect(connectorWriteTargetSummary(many, 'en').length).toBeLessThanOrEqual(300);
    const one = { document: { idEnding: 'ab12cd' }, sheet: {}, changes: [{ range: 'A1', kind: 'value' as const, value: '' }], changesNotIncluded: 0 };
    expect(connectorWriteTargetSummary(one, 'zh')).toBe('文件（未取到名称，编号末尾 ab12cd） · 未指定工作表 · A1：清空');
    expect(connectorWriteTargetSummary(one, 'en')).toBe('File (name not found, ID ending in ab12cd) · Sheet not specified · A1: clear');
  });
});
