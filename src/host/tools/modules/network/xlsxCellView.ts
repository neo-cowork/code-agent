// ============================================================================
// xlsx 单元格视图：内置读取器打不开的工作簿，去掉它读不了的部件再读一次
//
// 模型用 openpyxl 写出的表格常带批注或图表。ExcelJS 4.4.0 只认 xl/comments1.xml、
// xl/drawings/vmlDrawing1.vml 这两个部件名，也只按带 xdr: 前缀的节点名读绘图；openpyxl 写的是
// xl/comments/comment1.xml 和不带前缀的 <wsDr>，读取时抛
// `Cannot read properties of undefined (reading 'comments' | 'anchors')`，
// 而 Excel、LibreOffice、openpyxl 自己打开都正常。
//
// 只看单元格的调用方（交付前结构检查、占位符扫描）用不到这些部件：第一次读取失败时，
// 在内存里去掉绘图、图表、图片、批注和指向它们的关系后重读一次，磁盘上的文件不动。
// 要把工作簿写回文件的调用方不要用：那会丢掉这些部件。
// ============================================================================

import * as fs from 'node:fs';
import type ExcelJS from 'exceljs';

const VISUAL_PART = /^xl\/(drawings|charts|comments|media)\//;
const WORKSHEET = /^xl\/worksheets\/sheet\d+\.xml$/;
const WORKSHEET_RELS = /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/;
const CONTENT_TYPES = '[Content_Types].xml';
/** 工作表里指向绘图、批注的空元素：<drawing r:id="rId1"/>、<legacyDrawing r:id="rId2"/>。 */
const VISUAL_REFERENCE = /<(?:[A-Za-z_][\w.-]*:)?(?:legacyDrawingHF|legacyDrawing|drawing)\b[^>]*?\/>/g;
const RELATIONSHIP = /<Relationship\b[^>]*?\/>/g;
const OVERRIDE = /<Override\b[^>]*?\/>/g;
const VISUAL_RELATIONSHIP_TYPE = /\/(?:drawing|vmlDrawing|chart|image|comments)$/;

function attribute(tag: string, name: string): string {
  return new RegExp(`\\b${name}=(["'])(.*?)\\1`).exec(tag)?.[2] ?? '';
}

/** 去掉绘图、图表、图片、批注及其关系后的压缩包；只改内存里的副本。 */
async function withoutVisualParts(filePath: string): Promise<Buffer> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
  for (const name of Object.keys(zip.files)) {
    const entry = zip.file(name);
    if (!entry) continue;
    if (VISUAL_PART.test(name)) {
      zip.remove(name);
    } else if (WORKSHEET.test(name)) {
      zip.file(name, (await entry.async('string')).replace(VISUAL_REFERENCE, ''));
    } else if (WORKSHEET_RELS.test(name)) {
      const xml = await entry.async('string');
      const kept = xml.replace(RELATIONSHIP, (tag) => (VISUAL_RELATIONSHIP_TYPE.test(attribute(tag, 'Type')) ? '' : tag));
      if (!/<Relationship\b/.test(kept)) zip.remove(name);
      else if (kept !== xml) zip.file(name, kept);
    } else if (name === CONTENT_TYPES) {
      const xml = await entry.async('string');
      zip.file(name, xml.replace(OVERRIDE, (tag) => (VISUAL_PART.test(attribute(tag, 'PartName').replace(/^\//, '')) ? '' : tag)));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }) as Promise<Buffer>;
}

/**
 * 按单元格读一个工作簿。内置读取器读得开就原样返回；读不开时去掉它读不了的部件重读一次，
 * `withoutVisualParts` 为 true。去掉后仍读不了（文件不存在、压缩包损坏）按第一次的原因抛。
 */
export async function loadXlsxCellView(
  filePath: string,
): Promise<{ workbook: ExcelJS.Workbook; withoutVisualParts: boolean; firstError: string }> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.readFile(filePath);
    return { workbook, withoutVisualParts: false, firstError: '' };
  } catch (error) {
    const retry = new ExcelJS.Workbook();
    try {
      // ExcelJS 的 load 只收它自带的那份 Buffer 声明，和项目里的 Buffer 不是同一个类型（readXlsx 同样处理）。
      await retry.xlsx.load((await withoutVisualParts(filePath)) as never);
    } catch {
      throw error;
    }
    return {
      workbook: retry,
      withoutVisualParts: true,
      firstError: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 工作簿每张表的行列数都不超过 limits。收尾渲染据此决定表格是否按整表一页出图：超出上限的大表
 * 整表一页会出一张过大的图，仍按打印分页。读不开的文件按「超出」算。
 */
export async function workbookWithinSheetLimits(
  filePath: string,
  limits: { rows: number; columns: number },
): Promise<boolean> {
  let workbook: ExcelJS.Workbook;
  try {
    ({ workbook } = await loadXlsxCellView(filePath));
  } catch {
    return false;
  }
  return workbook.worksheets.every((sheet) => {
    const rows = sheet.actualRowCount || sheet.rowCount || 0;
    const columns = sheet.actualColumnCount || sheet.columnCount || 0;
    return rows <= limits.rows && columns <= limits.columns;
  });
}
