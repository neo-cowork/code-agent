// ============================================================================
// describeWorkbookCharts — 保存后的工作簿里实际有哪些图表（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// 真跑 zh/r19-xlsx-1：文件里只有一张柱状图，回复写“附了区域对比柱状图和占比饼图”。
// 真跑 zh/r15-xlsx-1、zh/r19-xlsx-3 等五份：图表放在长说明右边，后半句被盖住。
// 这里核对：位置、种类、标题按文件里的部件报；没有图表时明说没有；读不出来时不说话；盖住的说明点名。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describeWorkbookCharts } from '../../../../../src/host/tools/modules/excel/workbookCharts';
import { openpyxlWorkbook } from '../../../../helpers/openpyxlWorkbook';

const CELLS = { A1: '区域', B1: '销售额', A2: '华东', B2: '169000' };
const DRAWING = 'xl/drawings/drawing1.xml';
const CHART_PART = 'xl/charts/chart1.xml';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'workbook-charts-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

async function describeBytes(bytes: Buffer): Promise<string> {
  const file = path.join(root, 'region-summary.xlsx');
  writeFileSync(file, bytes);
  return describeWorkbookCharts(file);
}

async function withParts(change: (zip: JSZip) => void | Promise<void>): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await openpyxlWorkbook({ sheetName: '区域 & 汇总', cells: CELLS, chart: true }));
  await change(zip);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const title = (text: string): string => `<title><tx><rich><a:p xmlns:a="a"><a:r><a:t>${text}</a:t></a:r></a:p></rich></tx></title>`;

describe('describeWorkbookCharts', () => {
  it('names the sheet, the cell, the kind and the title of the only chart; the axis title is not the chart title', async () => {
    const output = await describeBytes(await withParts((zip) => {
      zip.file(CHART_PART, `<chartSpace><chart>${title('各区域销售额 &lt;元&gt;')}<plotArea><barChart><barDir val="col"/></barChart><catAx>${title('区域')}</catAx></plotArea></chart></chartSpace>`);
    }));
    expect(output).toContain('保存后的文件里有 1 张图表: 区域 & 汇总!G3 柱状图「各区域销售额 <元>」。');
    expect(output).not.toContain('饼图');
  });

  it.each([
    ['a horizontal bar chart', '<c:barChart><c:barDir val="bar"/></c:barChart>', '条形图'],
    ['a pie chart', '<c:pieChart></c:pieChart>', '饼图'],
    ['a bar chart combined with a line', '<c:barChart><c:barDir val="col"/></c:barChart><c:lineChart></c:lineChart>', '柱状图加折线图'],
    ['a chart whose only title belongs to an axis', `<c:barChart><c:barDir val="col"/></c:barChart><c:catAx>${title('区域')}</c:catAx>`, '柱状图'],
    ['a kind this list does not know', '<c:unknownPlot/>', '图表'],
  ])('tells the kinds apart: %s', async (_name, plot, expected) => {
    const output = await describeBytes(await withParts((zip) => {
      zip.file(CHART_PART, `<c:chartSpace><c:chart><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`);
    }));
    expect(output).toContain(`保存后的文件里有 1 张图表: 区域 & 汇总!G3 ${expected}。`);
  });

  it('lists every chart of a sheet', async () => {
    const output = await describeBytes(await withParts(async (zip) => {
      const drawing = await zip.file(DRAWING)!.async('string');
      const [anchor] = /<oneCellAnchor>[\s\S]*<\/oneCellAnchor>/.exec(drawing)!;
      zip.file(DRAWING, drawing.replace(anchor, anchor + anchor.replace('<row>2</row>', '<row>20</row>').replace('r:id="rId1"', 'r:id="rId2"')));
      const rels = await zip.file('xl/drawings/_rels/drawing1.xml.rels')!.async('string');
      zip.file('xl/drawings/_rels/drawing1.xml.rels', rels.replace('</Relationships>', '<Relationship Type="x/chart" Target="../charts/chart2.xml" Id="rId2"/></Relationships>'));
      zip.file('xl/charts/chart2.xml', `<chartSpace><chart>${title('占比')}<plotArea><pieChart></pieChart></plotArea></chart></chartSpace>`);
    }));
    expect(output).toContain('有 2 张图表: 区域 & 汇总!G3 柱状图、区域 & 汇总!G21 饼图「占比」。');
  });

  // 图表从 G3 开始，高 2880000 EMU，约盖 15 行（第 3–18 行）；前六列各宽 8.43，共约 50 个数字宽。
  it.each([
    ['a long note that runs under the chart', { A9: '说明：销售额、占比、订单数均由公式计算，数据源为本工作簿「销售明细」表第 2-13 行；修改明细后数值自动更新。' }, '区域 & 汇总!A9 的后半句被 G3 的图表盖住，把图表移到第 11 行再重新保存'],
    ['a note that ends before the chart', { A9: '说明：金额单位为元，共 12 笔订单。' }, null],
    ['a long note below the chart', { A30: '说明：销售额、占比、订单数均由公式计算，数据源为本工作簿「销售明细」表第 2-13 行；修改明细后数值自动更新。' }, null],
    ['a long note stopped by the next cell', { A9: '说明：销售额、占比、订单数均由公式计算，数据源为本工作簿「销售明细」表第 2-13 行；修改明细后数值自动更新。', B9: '已核对' }, null],
  ])('says which text the chart covers: %s', async (_name, extra, expected) => {
    const output = await describeBytes(await openpyxlWorkbook({ sheetName: '区域 & 汇总', cells: { ...CELLS, ...extra } as Record<string, string>, chart: true }));
    expect(output).toContain('有 1 张图表');
    if (expected) expect(output).toContain(`⚠️ 图表盖住了文字: ${expected}。`);
    else expect(output).not.toContain('盖住');
  });

  it('a chart that states its last row covers down to that row', async () => {
    const note = '说明：销售额、占比、订单数均由公式计算，数据源为本工作簿「销售明细」表第 2-13 行；修改明细后数值自动更新。';
    const place = async (toRow: number): Promise<string> => {
      const zip = await JSZip.loadAsync(await openpyxlWorkbook({ sheetName: '汇总', cells: { ...CELLS, A9: note }, chart: true }));
      const drawing = await zip.file(DRAWING)!.async('string');
      zip.file(DRAWING, drawing.replaceAll('oneCellAnchor', 'twoCellAnchor').replace('</from>', `</from><to><col>12</col><colOff>0</colOff><row>${toRow}</row><rowOff>0</rowOff></to>`));
      return describeBytes(await zip.generateAsync({ type: 'nodebuffer' }));
    };
    expect(await place(6)).not.toContain('盖住');
    expect(await place(20)).toContain('汇总!A9 的后半句被 G3 的图表盖住');
  });

  it('says so when the workbook has no chart', async () => {
    expect(await describeBytes(await openpyxlWorkbook({ sheetName: '汇总', cells: CELLS, cellNote: true }))).toBe('保存后的文件里没有图表，回复不要说有图表。');
  });

  it.each([
    ['a file that is not a workbook', Buffer.from('not a zip archive')],
    ['an archive without sheets', null],
  ])('says nothing about %s', async (_name, bytes) => {
    expect(await describeBytes(bytes ?? await new JSZip().file('a.txt', 'a').generateAsync({ type: 'nodebuffer' }))).toBe('');
  });
});
