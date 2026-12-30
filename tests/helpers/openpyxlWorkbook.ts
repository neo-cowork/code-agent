// ============================================================================
// openpyxl 写法的工作簿夹具（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1）
//
// 模型用 openpyxl 写出的表格有三处和 Excel 自己存的不同，部件名与结构按真实产物写：
//   · 批注放 xl/comments/comment1.xml，形状放 xl/drawings/commentsDrawing1.vml；
//   · 绘图根节点用默认命名空间（<wsDr xmlns="…spreadsheetDrawing">），不带 xdr: 前缀；
//   · 关系目标写绝对部件名（Target="/xl/drawings/drawing1.xml"）。
// ExcelJS 4.4.0 读不了前两处，见 src/host/tools/modules/network/xlsxCellView.ts 头注。
// 单元格写成内联字符串，不依赖共享字符串表。
// ============================================================================

import JSZip from 'jszip';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
/** 关系文档自己的命名空间。 */
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
/** 关系类型（Type 属性）的命名空间。 */
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SPREADSHEET_DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const DRAWING_MAIN = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';

export interface OpenpyxlWorkbookInput {
  /** 唯一一张工作表的名字。 */
  sheetName: string;
  /** 内联字符串单元格：地址 → 文字。 */
  cells: Readonly<Record<string, string>>;
  /** 带一张图表：工作表引用 xl/drawings/drawing1.xml。 */
  chart?: boolean;
  /** 带一条单元格批注（B2）。 */
  cellNote?: boolean;
}

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function relationship(type: string, target: string, id: string, external = false): string {
  return `<Relationship Type="${RELATIONSHIPS}/${type}" Target="${target}" Id="${id}"${external ? ' TargetMode="External"' : ''}/>`;
}

function override(part: string, contentType: string): string {
  return `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${contentType}"/>`;
}

export async function openpyxlWorkbook(input: OpenpyxlWorkbookInput): Promise<Buffer> {
  const rows = new Map<string, string[]>();
  for (const [address, value] of Object.entries(input.cells)) {
    const row = address.replace(/[A-Z]+/, '');
    rows.set(row, [...(rows.get(row) ?? []), `<c r="${address}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`]);
  }
  const sheetData = [...rows].map(([row, cells]) => `<row r="${row}">${cells.join('')}</row>`).join('');
  const sheetRelationships = [
    input.chart ? relationship('drawing', '/xl/drawings/drawing1.xml', 'rId1') : '',
    input.cellNote ? relationship('comments', '/xl/comments/comment1.xml', 'rId3') : '',
    input.cellNote ? relationship('vmlDrawing', '/xl/drawings/commentsDrawing1.vml', 'rId2') : '',
    // 与图表、批注无关的关系：证明只去掉读不了的那几类。
    relationship('hyperlink', 'https://example.com/report', 'rId9', true),
  ].join('');
  const chartTypes = override('xl/drawings/drawing1.xml', 'drawing+xml') + override('xl/charts/chart1.xml', 'drawingml.chart+xml');
  const noteTypes = '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>'
    + override('xl/comments/comment1.xml', 'spreadsheetml.comments+xml');

  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + override('xl/workbook.xml', 'spreadsheetml.sheet.main+xml')
    + override('xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet+xml')
    + (input.chart ? chartTypes : '') + (input.cellNote ? noteTypes : '') + '</Types>');
  zip.file('_rels/.rels', `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${relationship('officeDocument', 'xl/workbook.xml', 'rId1')}</Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="${escapeXml(input.sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${relationship('worksheet', '/xl/worksheets/sheet1.xml', 'rId1')}</Relationships>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${MAIN}"><sheetData>${sheetData}</sheetData>`
    + `<hyperlinks><hyperlink ref="B1" r:id="rId9" xmlns:r="${RELATIONSHIPS}"/></hyperlinks>`
    + '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/>'
    + (input.chart ? `<drawing xmlns:r="${RELATIONSHIPS}" r:id="rId1"/>` : '')
    + (input.cellNote ? `<legacyDrawing xmlns:r="${RELATIONSHIPS}" r:id="rId2"/>` : '')
    + '</worksheet>');
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${sheetRelationships}</Relationships>`);
  if (input.chart) {
    zip.file('xl/drawings/drawing1.xml', `<wsDr xmlns="${SPREADSHEET_DRAWING}"><oneCellAnchor><from><col>6</col><colOff>0</colOff><row>2</row><rowOff>0</rowOff></from>`
      + '<ext cx="5040000" cy="2880000"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr>'
      + `<xdr:xfrm xmlns:xdr="${SPREADSHEET_DRAWING}"/>`
      + `<a:graphic xmlns:a="${DRAWING_MAIN}"><a:graphicData uri="${CHART}">`
      + `<c:chart xmlns:c="${CHART}" xmlns:r="${RELATIONSHIPS}" r:id="rId1"/></a:graphicData></a:graphic></graphicFrame>`
      + '<clientData/></oneCellAnchor></wsDr>');
    zip.file('xl/drawings/_rels/drawing1.xml.rels', `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${relationship('chart', '/xl/charts/chart1.xml', 'rId1')}</Relationships>`);
    zip.file('xl/charts/chart1.xml', `<c:chartSpace xmlns:c="${CHART}"><c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/>`
      + '<c:ser><c:idx val="0"/><c:order val="0"/></c:ser></c:barChart><c:axId val="1"/><c:axId val="2"/></c:plotArea></c:chart></c:chartSpace>');
  }
  if (input.cellNote) {
    zip.file('xl/comments/comment1.xml', `<comments xmlns="${MAIN}"><authors><author>Agent Neo</author></authors><commentList>`
      + '<comment ref="B2" authorId="0"><text><t>销售额=SUMIF 按区域求和</t></text></comment></commentList></comments>');
    zip.file('xl/drawings/commentsDrawing1.vml', '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">'
      + '<o:shapelayout/><v:shapetype id="_x0000_t202"/><v:shape type="#_x0000_t202"/></xml>');
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}
