// ============================================================================
// 保存后的工作簿里，有数据的列是不是都有列标题
//
// 真实跑出来的表格：表头写了“区域、销售额、数量、订单数”，占比列的数算好了，标题格却是空的，
// 回复里照样写着“占比”。打开文件的人不知道那一列是什么。重算结果里直接点出这一格。
// 读不出来时什么都不说。
// ============================================================================

import type ExcelJS from 'exceljs';
import { createLogger } from '../../../services/infra/logger';
import { loadXlsxCellView } from '../network/xlsxCellView';
import { columnName } from '../network/xlsxParts';

const logger = createLogger('WorkbookHeaders');

const MAX_LISTED_HEADERS = 8;

const isBlank = (cell: ExcelJS.Cell): boolean => cell.value === null || cell.value === undefined || cell.value === '';
const isLabel = (cell: ExcelJS.Cell): boolean => typeof cell.value === 'string' && cell.value.trim() !== '';
const isFigure = (cell: ExcelJS.Cell): boolean => typeof cell.value === 'number' || cell.value instanceof Date || cell.formula !== undefined;

/** 表头行：至少两个文字格，下一行同样的列里有数字、日期或公式。每张表只看第一处。 */
function headerRow(sheet: ExcelJS.Worksheet): number {
  for (let row = 1; row < sheet.rowCount; row += 1) {
    const labels: number[] = [];
    sheet.getRow(row).eachCell((cell, column) => { if (isLabel(cell) && !cell.isMerged) labels.push(column); });
    if (labels.length >= 2 && labels.some((column) => isFigure(sheet.getCell(row + 1, column)))) return row;
  }
  return 0;
}

function emptyHeaders(sheet: ExcelJS.Worksheet): string[] {
  const row = headerRow(sheet);
  if (row === 0) return [];
  const missing: string[] = [];
  // 只看紧挨着有标题的列：隔着空列的是另一块内容，不归这一行表头管。
  for (let column = 2; column <= sheet.columnCount; column += 1) {
    const cell = sheet.getCell(row, column);
    if (isBlank(cell) && !cell.isMerged && isFigure(sheet.getCell(row + 1, column)) && !isBlank(sheet.getCell(row, column - 1))) {
      missing.push(`${sheet.name}!${columnName(column)}${row}`);
    }
  }
  return missing;
}

/** 点出下面有数、标题却空着的表头格；没有或读不出来时返回空串。 */
export async function describeEmptyHeaders(filePath: string): Promise<string> {
  try {
    const { workbook } = await loadXlsxCellView(filePath);
    const missing = workbook.worksheets.flatMap(emptyHeaders);
    if (missing.length === 0) return '';
    const more = missing.length > MAX_LISTED_HEADERS ? ` 等 ${missing.length} 处` : '';
    return `⚠️ 列标题空着，下面却有数: ${missing.slice(0, MAX_LISTED_HEADERS).join('、')}${more}。补上标题再重新保存。`;
  } catch (error) {
    logger.warn('column headers of the workbook could not be checked', { reason: error instanceof Error ? error.message : String(error) });
    return '';
  }
}
