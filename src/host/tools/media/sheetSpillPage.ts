// ============================================================================
// 整表一页出图前，给伸出已用列的文字留出页宽
//
// 表格应用里，单元格的长句会一直伸到右边的空白列上，整句都看得到。LibreOffice 的 SinglePageSheets
// 按已用列裁边，伸出去的那一截被页边切掉，看图的一方读到的是「最后一个字只露出左半边」，
// 而文件本身没有问题（真实跑出来的表格：说明写在表格下方，比表格和图表都宽）。
//
// 这里在临时副本里撑开页宽：最后一行下面、放得下整句的那一列放一个空格。原文件不动。
// 右边紧挨着有内容的格子时，表格应用里同样会切掉后半句，那是真问题，不撑。
// ============================================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import type ExcelJS from 'exceljs';
import type JSZip from 'jszip';
import { createLogger } from '../../services/infra/logger';
import { loadXlsxCellView } from '../modules/network/xlsxCellView';

const logger = createLogger('SheetSpillPage');

/** 列宽单位是默认字体（11 号）一个数字的宽度；全角字约占两个多一点。宁可多算一点，多出来的只是空白。 */
const FULL_WIDTH_UNITS = 2.2;
const HALF_WIDTH_UNITS = 1.1;
const DEFAULT_FONT_SIZE = 11;
const DEFAULT_COLUMN_WIDTH = 8.43;
const FULL_WIDTH = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
/** 至多撑出这么多列，防止一段很长的文字把页图拉成一条。 */
const MAX_EXTRA_COLUMNS = 24;

function spillingText(cell: ExcelJS.Cell): string {
  const { value } = cell;
  const isText = typeof value === 'string'
    || typeof cell.result === 'string'
    || (typeof value === 'object' && value !== null && ('richText' in value || 'hyperlink' in value));
  return isText && !cell.isMerged && !cell.alignment?.wrapText ? cell.text : '';
}

function textWidth(text: string, fontSize: number): number {
  const units = Math.max(...text.split(/\r?\n/).map((line) => (
    [...line].reduce((sum, char) => sum + (FULL_WIDTH.test(char) ? FULL_WIDTH_UNITS : HALF_WIDTH_UNITS), 0)
  )));
  return units * (fontSize / DEFAULT_FONT_SIZE);
}

/** 这张表要放下所有伸出去的文字需要到第几列；没有文字伸出已用列时返回 0。 */
function columnNeeded(sheet: ExcelJS.Worksheet): number {
  const lastColumn = sheet.columnCount;
  const widthOf = (column: number): number => sheet.getColumn(column).width ?? sheet.properties.defaultColWidth ?? DEFAULT_COLUMN_WIDTH;
  let needed = 0;
  sheet.eachRow((row) => row.eachCell((cell) => {
    const text = spillingText(cell);
    const align = cell.alignment?.horizontal;
    if (!text || align === 'right') return;
    const start = Number(cell.col);
    const own = widthOf(start);
    const width = textWidth(text, cell.font?.size ?? DEFAULT_FONT_SIZE);
    // 居中的文字向两边各伸一半。
    let left = (align === 'center' ? (width + own) / 2 : width) - own;
    let column = start;
    while (left > 0 && column < lastColumn + MAX_EXTRA_COLUMNS) {
      column += 1;
      // 没有缓存值的公式读出来是空文字，但格子里有内容，照样会挡住。
      if (column <= lastColumn && (row.getCell(column).value ?? null) !== null) return;
      left -= widthOf(column);
    }
    if (column > lastColumn) needed = Math.max(needed, column);
  }));
  return needed;
}

function columnName(column: number): string {
  let name = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}

const XML_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function attribute(tag: string, name: string): string {
  const raw = new RegExp(`(?:^|\\s)${name}=(["'])(.*?)\\1`).exec(tag)?.[2] ?? '';
  return raw.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex: string, dec: string, named: string) => (
    named ? XML_ENTITIES[named.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))
  ));
}

/** 工作表名字 → 压缩包里的部件路径，按 workbook.xml 和它的关系文件对应。 */
async function worksheetParts(zip: JSZip): Promise<Map<string, string>> {
  const read = async (name: string): Promise<string> => (await zip.file(name)?.async('string')) ?? '';
  const targets = new Map([...(await read('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b[^>]*>/g)]
    .map(([tag]) => [attribute(tag, 'Id'), path.posix.resolve('/xl', attribute(tag, 'Target')).slice(1)]));
  return new Map([...(await read('xl/workbook.xml')).matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g)]
    .map(([tag]) => [attribute(tag, 'name'), targets.get(attribute(tag, 'r:id')) ?? '']));
}

/**
 * 返回出图该用的工作簿：有文字伸出已用列时是 outputDir 里撑宽过的同名副本，否则就是原文件。
 * 副本做不出来时用原文件，并记下原因。
 */
export async function withRoomForSpilledText(filePath: string, outputDir: string): Promise<string> {
  try {
    const { workbook } = await loadXlsxCellView(filePath);
    const markers = new Map<string, string>();
    for (const sheet of workbook.worksheets) {
      const column = columnNeeded(sheet);
      if (column > 0) markers.set(sheet.name, `${columnName(column)}${sheet.rowCount + 1}`);
    }
    if (markers.size === 0) return filePath;

    const { default: Zip } = await import('jszip');
    const zip = await Zip.loadAsync(fs.readFileSync(filePath));
    for (const [name, part] of await worksheetParts(zip)) {
      const address = markers.get(name);
      const xml = address ? await zip.file(part)?.async('string') : undefined;
      if (!address || !xml) continue;
      const row = address.replace(/\D/g, '');
      zip.file(part, xml.replace('</sheetData>', `<row r="${row}"><c r="${address}" t="inlineStr"><is><t xml:space="preserve"> </t></is></c></row></sheetData>`));
    }
    fs.mkdirSync(outputDir, { recursive: true });
    const copy = path.join(outputDir, path.basename(filePath));
    fs.writeFileSync(copy, await zip.generateAsync({ type: 'nodebuffer' }));
    return copy;
  } catch (error) {
    logger.warn('sheet pages rendered at the used width; text past the last column may look cut', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return filePath;
  }
}
