// ============================================================================
// 保存后的工作簿里实际有哪些图表
//
// 真实跑出来的表格：文件里只有一张柱状图，回复却写“附了柱状图和占比饼图”。模型写回复前会用
// ExcelAutomate 重算或列工作表，这里把文件里真有的图表（位置、种类、标题）一起报给它，不用靠记忆。
// 图表放在长说明的右边会盖住后半句（五份真实表格都是这样），写完就能算出来，不等收尾审查退回。
// 读不出来时什么都不说，不拿“没有图表”冒充。
// ============================================================================

import * as fs from 'node:fs';
import type ExcelJS from 'exceljs';
import type JSZip from 'jszip';
import { createLogger } from '../../../services/infra/logger';
import { spilledTexts } from '../../media/sheetSpillPage';
import { loadXlsxCellView } from '../network/xlsxCellView';
import { columnName, decodeXmlText, partXml, relatedParts, worksheetParts, xmlAttribute } from '../network/xlsxParts';

const logger = createLogger('WorkbookCharts');

const NO_CHARTS = '保存后的文件里没有图表，回复不要说有图表。';
const MAX_LISTED_CHARTS = 8;
const MAX_TITLE_CHARS = 40;
const EMU_PER_POINT = 12_700;
/** Excel 默认行高（磅）。 */
const DEFAULT_ROW_HEIGHT = 15;
const ANCHOR = /<(?:\w+:)?(oneCell|twoCell|absolute)Anchor\b[\s\S]*?<\/(?:\w+:)?\1Anchor>/g;
const PLOT = /<(?:\w+:)?(bar|line|pie|area|scatter|radar|bubble|doughnut|surface|stock|ofPie)(?:3D)?Chart>/g;
const PLOT_NAMES: Readonly<Record<string, string>> = {
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
  ofPie: '复合饼图',
  doughnut: '环形图',
  area: '面积图',
  scatter: '散点图',
  radar: '雷达图',
  bubble: '气泡图',
  surface: '曲面图',
  stock: '股价图',
};

function chartKind(xml: string): string {
  const kinds = [...xml.matchAll(PLOT)].map(([, plot]) => (
    plot === 'bar' && /<(?:\w+:)?barDir\b[^>]*\bval="bar"/.test(xml) ? '条形图' : PLOT_NAMES[plot]
  ));
  return [...new Set(kinds)].join('加') || '图表';
}

/** 图表自己的标题写在绘图区前面；坐标轴标题在绘图区里面，不算。 */
function chartTitle(xml: string): string {
  const title = /<(?:\w+:)?title>([\s\S]*?)<\/(?:\w+:)?title>/.exec(xml.split(/<(?:\w+:)?plotArea\b/)[0])?.[1] ?? '';
  const text = [...title.matchAll(/<(?:\w+:)?(?:t|v)(?:\s[^>]*)?>([^<]*)</g)].map(([, part]) => part).join('');
  return decodeXmlText(text).trim().slice(0, MAX_TITLE_CHARS);
}

interface ChartPlace {
  /** 左上角的格子，行列都从 1 数；没有写位置的（绝对定位）为 0。 */
  row: number;
  column: number;
  /** 盖到第几行。 */
  lastRow: number;
}

function anchorPlace(anchor: string, sheet: ExcelJS.Worksheet | undefined): ChartPlace {
  const corner = (name: string): number[] => {
    const match = new RegExp(`<(?:\\w+:)?${name}>[\\s\\S]*?col>(\\d+)<[\\s\\S]*?row>(\\d+)<`).exec(anchor);
    return match ? [Number(match[1]) + 1, Number(match[2]) + 1] : [0, 0];
  };
  const [column, row] = corner('from');
  const [, toRow] = corner('to');
  let lastRow = toRow || row;
  // 只写了高度的：按行高一行行往下数。
  const height = Number(/<(?:\w+:)?ext\b[^>]*\bcy="(\d+)"/.exec(anchor)?.[1] ?? 0) / EMU_PER_POINT;
  const heightOf = (at: number): number => sheet?.findRow(at)?.height ?? DEFAULT_ROW_HEIGHT;
  if (!toRow && row) for (let left = height - heightOf(row); left > 0; left -= heightOf(lastRow)) lastRow += 1;
  return { row, column, lastRow };
}

interface WorkbookChart extends ChartPlace {
  sheet: string;
  name: string;
}

async function sheetCharts(zip: JSZip, sheet: string, part: string, cells: ExcelJS.Worksheet | undefined): Promise<WorkbookChart[]> {
  const charts: WorkbookChart[] = [];
  for (const drawing of (await relatedParts(zip, part)).values()) {
    if (drawing.type !== 'drawing') continue;
    const targets = await relatedParts(zip, drawing.part);
    for (const [anchor] of (await partXml(zip, drawing.part)).matchAll(ANCHOR)) {
      for (const [tag] of anchor.matchAll(/<(?:\w+:)?chart\b[^>]*>/g)) {
        const xml = await partXml(zip, targets.get(xmlAttribute(tag, 'r:id'))?.part ?? '');
        const title = chartTitle(xml);
        charts.push({ sheet, name: `${chartKind(xml)}${title ? `「${title}」` : ''}`, ...anchorPlace(anchor, cells) });
      }
    }
  }
  return charts;
}

const cellName = ({ column, row }: { column: number; row: number }): string => `${columnName(column)}${row}`;

/** 写在图表左边、一直伸到图表下面的长句：后半句看不到。 */
function coveredTexts(charts: readonly WorkbookChart[], sheet: ExcelJS.Worksheet): string[] {
  return spilledTexts(sheet).flatMap(({ row, from, to }) => {
    const chart = charts.find((one) => one.sheet === sheet.name && row >= one.row && row <= one.lastRow && from < one.column && to >= one.column);
    return chart ? [`${sheet.name}!${cellName({ column: from, row })} 的后半句被 ${cellName(chart)} 的图表盖住，把图表移到第 ${sheet.rowCount + 2} 行再重新保存`] : [];
  });
}

/** 说明文件里实际有哪些图表、有没有盖住文字；文件读不出来时返回空串。 */
export async function describeWorkbookCharts(filePath: string): Promise<string> {
  try {
    const { default: Zip } = await import('jszip');
    const zip = await Zip.loadAsync(fs.readFileSync(filePath));
    const sheets = await worksheetParts(zip);
    if (sheets.size === 0) return '';
    // 没有图表部件就不必再读一遍格子。
    if (zip.file(/(?:^|\/)charts\//).length === 0) return NO_CHARTS;
    const { workbook } = await loadXlsxCellView(filePath);
    const charts: WorkbookChart[] = [];
    for (const [sheet, part] of sheets) charts.push(...await sheetCharts(zip, sheet, part, workbook.getWorksheet(sheet)));
    if (charts.length === 0) return NO_CHARTS;
    const listed = charts.slice(0, MAX_LISTED_CHARTS).map((chart) => `${chart.sheet}${chart.row ? `!${cellName(chart)}` : ''} ${chart.name}`);
    const more = charts.length > MAX_LISTED_CHARTS ? ` 等 ${charts.length} 张` : '';
    const covered = workbook.worksheets.flatMap((sheet) => coveredTexts(charts, sheet)).slice(0, MAX_LISTED_CHARTS);
    return `保存后的文件里有 ${charts.length} 张图表: ${listed.join('、')}${more}。回复提到的图表要和这里一致。${covered.length > 0 ? `\n⚠️ 图表盖住了文字: ${covered.join('；')}。` : ''}`;
  } catch (error) {
    logger.warn('charts of the workbook could not be listed', { reason: error instanceof Error ? error.message : String(error) });
    return '';
  }
}
