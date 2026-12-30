// ============================================================================
// 给人看的工作簿：没有存下结果的公式先算出来再显示
//
// 用脚本写出的表格只存公式、不存结果（openpyxl 就是这样）。Excel、WPS 打开时会自己算，内置预览只读
// 文件里存着的结果，于是汇总表的订单数、金额、占比整片空白，跟回复里的数字对不上。
//
// 这里让 LibreOffice 重算一份临时副本，把结果填进内存里的单元格，磁盘上的文件不动、公式还是公式。
// 算不出来（没装 LibreOffice、超时、文件它打不开）时格子里显示公式本身，不留空白。
// ============================================================================

import { createHash } from 'node:crypto';
import type { CellObject, WorkBook, WorkSheet } from 'xlsx';
import { createLogger } from '../services/infra/logger';
import { recalculateWorkbookCopy } from '../tools/media/officeRaster';

const logger = createLogger('WorkbookDisplay');

type Xlsx = typeof import('xlsx');

const RECALCULABLE = /\.(?:xlsx|xlsm)$/i;
/** 同一份内容反复打开预览时不重算；只留最近几份。 */
const MAX_CACHED_WORKBOOKS = 4;
const recalculated = new Map<string, Promise<WorkBook | null>>();

function cellEntries(sheet: WorkSheet): Array<[string, CellObject]> {
  return Object.entries(sheet).filter(([address]) => !address.startsWith('!')) as Array<[string, CellObject]>;
}

const lacksResult = (cell: CellObject): boolean => typeof cell.f === 'string' && (cell.t === 'z' || cell.v === undefined);

async function recalculate(xlsx: Xlsx, buffer: Buffer): Promise<WorkBook | null> {
  try {
    return xlsx.read(await recalculateWorkbookCopy(buffer), { type: 'buffer' });
  } catch (error) {
    logger.warn('formula results could not be computed for display, showing the formulas instead', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function recalculateOnce(xlsx: Xlsx, buffer: Buffer): Promise<WorkBook | null> {
  const key = createHash('sha256').update(buffer).digest('hex');
  let result = recalculated.get(key);
  if (!result) {
    result = recalculate(xlsx, buffer);
    recalculated.set(key, result);
    for (const old of [...recalculated.keys()].slice(0, -MAX_CACHED_WORKBOOKS)) recalculated.delete(old);
    // 算不出来的不留：装好 LibreOffice 以后再打开就该有结果。
    if (await result === null) recalculated.delete(key);
  }
  return result;
}

/** 读一个工作簿给人看（内置预览、上传后转成文字）；公式格子都带着结果，拿不到结果的带着公式本身。 */
export async function readWorkbookForDisplay(xlsx: Xlsx, filePath: string, buffer: Buffer): Promise<WorkBook> {
  // 没有结果的公式格子只有 sheetStubs 才读得到；其余空格子随后去掉，行列范围跟不带它读出来的一样。
  const workbook = xlsx.read(buffer, { type: 'buffer', sheetStubs: true });
  const missing: Array<{ sheet: string; address: string; formula: string }> = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    for (const [address, cell] of cellEntries(sheet)) {
      if (lacksResult(cell)) missing.push({ sheet: name, address, formula: `=${cell.f}` });
      else if (cell.t === 'z') delete sheet[address];
    }
  }
  if (missing.length === 0) return workbook;
  const computed = RECALCULABLE.test(filePath) ? await recalculateOnce(xlsx, buffer) : null;
  for (const { sheet, address, formula } of missing) {
    const result = computed?.Sheets[sheet]?.[address] as CellObject | undefined;
    // 出错的公式（#DIV/0!）照原样显示错误字样。
    workbook.Sheets[sheet][address] = result?.v === undefined
      ? { t: 's', v: formula, w: formula }
      : result.t === 'e' ? { t: 's', v: result.w ?? formula, w: result.w ?? formula } : { ...result, f: formula.slice(1) };
  }
  return workbook;
}
