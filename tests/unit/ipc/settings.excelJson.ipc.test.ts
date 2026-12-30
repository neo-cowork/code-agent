import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import XLSX from 'xlsx';

// extract-excel-json 的行坐标契约测试。
//
// 为什么值得测：预览数组的下标就是 SpreadsheetBlock 算 A1 引用（B7）的依据，而定点
// 反馈会把这个 A1 直接交给 DocEdit 改源文件。提取时若丢掉空行，后面每一行的行号都会
// 左移一位——用户点第 4 行、改掉的是第 3 行，且没有任何报错。这类"静默改错用户文件"
// 必须由真文件走真提取来守住，mock 掉解析就等于没测。

vi.mock('../../../src/host/ipc/adminGuard', () => ({
  isCurrentUserAdmin: () => true,
  getAdminAccessIpcError: () => null,
  assertAdminAccess: vi.fn(),
}));

import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { sheetCellRef } from '../../../src/shared/livePreview/sheetCoords';

type RawHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

interface SheetPreview {
  name: string;
  headers: string[];
  rows: unknown[][];
  rowCount: number;
}

let handlers: Map<string, RawHandler>;
let workDir: string;

beforeEach(async () => {
  handlers = new Map<string, RawHandler>();
  registerSettingsHandlers(
    { handle: (ch: string, fn: RawHandler) => handlers.set(ch, fn) } as never,
    () => ({}) as never,
  );
  workDir = await mkdtemp(join(tmpdir(), 'excel-json-ipc-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function extract(filePath: string): Promise<{ sheets: SheetPreview[]; sheetCount: number }> {
  const handler = handlers.get('extract-excel-json');
  if (!handler) throw new Error('extract-excel-json 未注册');
  return (await handler(null, filePath)) as { sheets: SheetPreview[]; sheetCount: number };
}

async function writeWorkbook(name: string, sheets: Record<string, unknown[][]>, ref?: string): Promise<string> {
  const wb = XLSX.utils.book_new();
  for (const [sheetName, aoa] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    if (ref) ws['!ref'] = ref;
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  const filePath = join(workDir, name);
  await writeFile(filePath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  return filePath;
}

const SALES_COLUMN = 1; // 「销售额」列（0-based）→ A1 里的 B 列

describe('extract-excel-json 行坐标与真实 xlsx 对齐', () => {
  it('中间空行必须保留，否则后续行的 A1 引用会左移', async () => {
    // xlsx 实际布局：第1行表头 / 第2行「一月」/ 第3行空 / 第4行「三月」
    const filePath = await writeWorkbook('blank-row.xlsx', {
      Sheet1: [['月份', '销售额'], ['一月', 100], [], ['三月', 300]],
    });

    const { sheets } = await extract(filePath);
    const rows = sheets[0].rows;

    const marchIndex = rows.findIndex((r) => r?.[0] === '三月');
    expect(marchIndex).toBeGreaterThanOrEqual(0); // 正向断言：确实提取到了数据
    // 「三月」在 xlsx 里是第 4 行 → 销售额单元格必须是 B4
    expect(sheetCellRef(marchIndex, SALES_COLUMN)).toBe('B4');
  });

  it('尾部虚高的 !ref 不会灌进一堆空行，且不破坏对齐', async () => {
    const filePath = await writeWorkbook(
      'inflated-ref.xlsx',
      { Sheet1: [['月份', '销售额'], ['一月', 100], [], ['三月', 300]] },
      'A1:B200',
    );

    const { sheets } = await extract(filePath);
    expect(sheets[0].rows.length).toBe(3); // 一月 / 空 / 三月，不是 199
    const marchIndex = sheets[0].rows.findIndex((r) => r?.[0] === '三月');
    expect(sheetCellRef(marchIndex, SALES_COLUMN)).toBe('B4');
  });

  it('多 sheet 时每张表都带真实表名（DocEdit 靠它定位，缺省会落到第一张表）', async () => {
    const filePath = await writeWorkbook('multi-sheet.xlsx', {
      Sheet1: [['月份', '销售额'], ['一月', 1]],
      Summary: [['月份', '销售额'], ['一月', 999]],
    });

    const { sheets, sheetCount } = await extract(filePath);
    expect(sheetCount).toBe(2);
    expect(sheets.map((s) => s.name)).toEqual(['Sheet1', 'Summary']);
  });
});

describe('extract-excel-json preview headers', () => {
  it('returns a single cell as data', async () => {
    const filePath = await writeWorkbook('one-cell.xlsx', { Sheet1: [[1200]] });

    await expect(extract(filePath)).resolves.toEqual({
      sheets: [{ name: 'Sheet1', headers: ['A'], rows: [[1200]], rowCount: 1, headerless: true }],
      sheetCount: 1,
    });
  });

  it('renders the full width of a single row, including columns after Z', async () => {
    const row = ['Quarterly fee', ...Array.from({ length: 26 }, (_, index) => 1200 + index)];
    const filePath = await writeWorkbook('wide-row.xlsx', { Sheet1: [row] });
    const { sheets: [sheet] } = await extract(filePath);

    expect(sheet).toMatchObject({ rows: [row], rowCount: 1, headerless: true });
    expect(sheet.headers).toHaveLength(row.length);
    expect(sheet.headers.slice(0, 2)).toEqual(['A', 'B']);
    expect(sheet.headers.slice(-2)).toEqual(['Z', 'AA']);
  });

  it('keeps an empty first cell from shifting the number into column A', async () => {
    const filePath = await writeWorkbook('empty-first-cell.xlsx', { Sheet1: [['', 1200]] });
    const { sheets: [sheet] } = await extract(filePath);

    expect(sheet).toEqual({
      name: 'Sheet1', headers: ['A', 'B'], rows: [['', 1200]], rowCount: 1, headerless: true,
    });
  });

  it('stringifies numeric and missing headers in place on a multi-row sheet', async () => {
    const filePath = await writeWorkbook('numeric-header.xlsx', {
      Sheet1: [[undefined, 1200, false], ['Item', 5, true]],
    });
    const { sheets: [sheet] } = await extract(filePath);

    expect(sheet).toEqual({
      name: 'Sheet1', headers: ['', '1200', 'false'], rows: [['Item', 5, true]], rowCount: 1,
    });
  });

  // 真跑 zh/r21-xlsx-2、en/r22-xlsx-1：第一行是横跨整张表的大标题，预览只画出“区域”一列，金额整列不显示。
  it('shows every column when the first row is a title that fills one cell', async () => {
    const filePath = await writeWorkbook('title-row.xlsx', {
      Sheet1: [['各区域销售汇总'], ['区域', '销售额', '占比'], ['华东', 169000, 0.4225]],
    });
    const { sheets: [sheet] } = await extract(filePath);
    expect(sheet.headers).toEqual(['各区域销售汇总', '', '']);
    expect(sheet.rows).toEqual([['区域', '销售额', '占比'], ['华东', 169000, 0.4225]]);
  });

  it('preserves an empty sheet and uses the real columns on an offset headerless sheet', async () => {
    const empty = await writeWorkbook('empty.xlsx', { Sheet1: [] });
    await expect(extract(empty)).resolves.toEqual({
      sheets: [{ name: 'Sheet1', headers: [], rows: [], rowCount: 0 }],
      sheetCount: 1,
    });

    const offset = await writeWorkbook('offset.xlsx', { Sheet1: [[], [], [undefined, 'Fee', 1200]] });
    const { sheets: [sheet] } = await extract(offset);
    expect(sheet).toEqual({
      name: 'Sheet1', headers: ['B', 'C'], rows: [['Fee', 1200]], rowCount: 1,
      rangeStart: { row: 2, column: 1 }, headerless: true,
    });
  });

  it('maps a headerless data row to the first row of the used range', () => {
    expect(sheetCellRef(0, 0, undefined, true)).toBe('A1');
    expect(sheetCellRef(0, 1, undefined, true)).toBe('B1');
    expect(sheetCellRef(0, 1, { row: 2, column: 1 }, true)).toBe('C3');
  });
});

// 真跑 zh、en 的 r21-xlsx：表格由 openpyxl 写出，公式没有存结果。从成品卡打开“区域汇总”，订单数、金额、
// 合计全是空白，回复里写的 169,000 和 400,000 在这一页上看不到。
describe('公式没有存下结果的工作簿', () => {
  const FORMULAS: Record<string, string> = { B2: "SUMIF('销售明细'!B:B,A2,'销售明细'!C:C)", B3: 'SUM(B2:B2)', C2: 'B2/B3', C3: 'B3/0' };
  const RESULTS: Record<string, XLSX.CellObject> = {
    B2: { t: 'n', v: 169000, z: '#,##0' }, B3: { t: 'n', v: 400000, z: '#,##0' }, C2: { t: 'n', v: 0.4225, z: '0.0%' }, C3: { t: 'e', v: 0x07, w: '#DIV/0!' },
  };

  /** 和 openpyxl 写出的一样：格子里有公式，没有结果。`results` 给出时就是重算后的样子。 */
  function summaryWorkbook(results?: Record<string, XLSX.CellObject>): Buffer {
    const summary = XLSX.utils.aoa_to_sheet([['区域', '销售额（元）', '占比'], ['华东', 0, 0], ['合计', 0, 0]]);
    for (const [address, formula] of Object.entries(FORMULAS)) {
      summary[address] = results ? { ...results[address], f: formula } : { t: 'n', f: formula, z: address.startsWith('C') ? '0.0%' : '#,##0' };
    }
    const detail = XLSX.utils.aoa_to_sheet([['订单日期', '区域', '销售额（元）'], [46298, '华东', 169000], [46303, '华南', 231000]]);
    for (const address of ['A2', 'A3']) detail[address].z = 'yyyy-mm-dd';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, summary, '区域汇总');
    XLSX.utils.book_append_sheet(book, detail, '销售明细');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  let previousPath: string | undefined;
  let callsFile: string;

  /** 代替 LibreOffice 的脚本：记一次调用，按需写出重算后的工作簿或报错退出。 */
  async function useOffice(behaviour: 'recalculates' | 'fails'): Promise<void> {
    const recalculated = join(workDir, 'recalculated.bin');
    await writeFile(recalculated, summaryWorkbook(RESULTS));
    const script = join(workDir, 'fake-soffice.cjs');
    await writeFile(script, `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');
if (${JSON.stringify(behaviour)} === 'fails') process.exit(81);
const input = args[args.length - 1];
fs.copyFileSync(${JSON.stringify(recalculated)}, path.join(args[args.indexOf('--outdir') + 1], path.basename(input)));
`);
    await chmod(script, 0o755);
    process.env.LIBREOFFICE_PATH = script;
  }

  const officeCalls = async (): Promise<string[][]> => (
    (await readFile(callsFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[])
  );

  beforeEach(() => {
    previousPath = process.env.LIBREOFFICE_PATH;
    callsFile = join(workDir, 'office-calls.txt');
  });
  afterEach(() => {
    if (previousPath === undefined) delete process.env.LIBREOFFICE_PATH;
    else process.env.LIBREOFFICE_PATH = previousPath;
  });

  it('预览里直接看到重算后的金额、合计和占比（仍是数字），出错的公式显示错误字样，文件本身不动', async () => {
    await useOffice('recalculates');
    const file = join(workDir, 'region-summary.xlsx');
    const bytes = summaryWorkbook();
    await writeFile(file, bytes);
    const before = await readdir(workDir);

    const { sheets } = await extract(file);
    expect(sheets.map((sheet) => sheet.name)).toEqual(['区域汇总', '销售明细']);
    expect(sheets[0].rows).toEqual([['华东', 169000, 0.4225], ['合计', 400000, '#DIV/0!']]);
    expect(sheets[1].rows).toEqual([[46298, '华东', 169000], [46303, '华南', 231000]]);

    expect((await readFile(file)).equals(bytes)).toBe(true);
    expect(await readdir(workDir)).toEqual([...before, 'office-calls.txt'].sort());
    const [args] = await officeCalls();
    expect(args.join(' ')).not.toContain(file);
    expect(args[0]).toMatch(/^-env:UserInstallation=file:/);
  });

  it('同一份内容再次打开不重算，内容变了才重算', async () => {
    await useOffice('recalculates');
    const file = join(workDir, 'again.xlsx');
    const book = XLSX.read(summaryWorkbook(), { type: 'buffer', sheetStubs: true, cellNF: true });
    const save = async (note: string): Promise<void> => {
      XLSX.utils.sheet_add_aoa(book.Sheets['销售明细'], [[note]], { origin: 'E1' });
      await writeFile(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    };
    await save('第一版');
    await extract(file);
    await extract(file);
    expect(await officeCalls()).toHaveLength(1);
    await save('第二版');
    await extract(file);
    expect(await officeCalls()).toHaveLength(2);
  });

  it('算不出来时显示公式本身，不留空白', async () => {
    await useOffice('fails');
    const file = join(workDir, 'no-office.xlsx');
    const book = XLSX.read(summaryWorkbook(), { type: 'buffer', sheetStubs: true, cellNF: true });
    XLSX.utils.sheet_add_aoa(book.Sheets['销售明细'], [['算不出来的一份']], { origin: 'E1' });
    await writeFile(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    const { sheets: [summary] } = await extract(file);
    expect(summary.rows).toEqual([['华东', `=${FORMULAS.B2}`, `=${FORMULAS.C2}`], ['合计', `=${FORMULAS.B3}`, `=${FORMULAS.C3}`]]);
  });

  it('已经存了结果的工作簿原样读，不启动 LibreOffice', async () => {
    await useOffice('fails');
    const file = join(workDir, 'cached.xlsx');
    await writeFile(file, summaryWorkbook({ ...RESULTS, C3: { t: 'n', v: 1, z: '0.0%' } }));
    const { sheets: [summary] } = await extract(file);
    expect(summary.rows).toEqual([['华东', 169000, 0.4225], ['合计', 400000, 1]]);
    expect(await officeCalls()).toEqual([]);
  });

  it('上传后转成文字给模型看的那条路也带上结果', async () => {
    await useOffice('recalculates');
    const file = join(workDir, 'upload.xlsx');
    await writeFile(file, summaryWorkbook());
    const { text } = (await handlers.get('extract-excel-text')!(null, file)) as { text: string };
    expect(text).toContain('2,华东,"169,000",42.3%');
    expect(text).toContain('3,合计,"400,000",#DIV/0!');
  });
});
