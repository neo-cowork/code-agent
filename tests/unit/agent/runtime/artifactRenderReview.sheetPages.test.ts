// ============================================================================
// artifactRenderReview — 表格按整表一页出图（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// 真实跑出来的三次中文表格，成品本身没问题，收尾审查却连报三轮「图表被裁切」：按打印分页出图时，
// 放在表右侧的图表被页边切成两半，看图的一方读到的就是半张图。现在行列都不多的工作簿改成每张表
// 整表一页再交给看图的一方；更大的表、其他文件类型照旧。转换与栅格化换成 mock，只看传给转换的选项
// 和审查结论。
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({
  convertOfficeToPdf: vi.fn(),
  rasterizePdfToImages: vi.fn(),
}));

vi.mock('../../../../src/host/tools/media/officeRaster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/tools/media/officeRaster')>();
  return {
    ...actual,
    convertOfficeToPdf: (...args: unknown[]) => h.convertOfficeToPdf(...args),
    rasterizePdfToImages: (...args: unknown[]) => h.rasterizePdfToImages(...args),
  };
});

import { applyDeliverableCloseGates, type ArtifactRenderReviewDeps } from '../../../../src/host/agent/runtime/artifactRenderReview';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { workbookWithinSheetLimits } from '../../../../src/host/tools/modules/network/xlsxCellView';
import { ARTIFACT_RENDER_REVIEW } from '../../../../src/shared/constants/agent';
import type { Message } from '../../../../src/shared/contract';
import { openpyxlWorkbook } from '../../../helpers/openpyxlWorkbook';
import { writeCleanDocx } from './artifactRenderReview.fixtures';
import { requireSharp } from '../../../../src/host/runtime/sharpRuntime';

const workRoot = path.join(os.tmpdir(), `artifact-render-sheet-pages-${process.pid}-${Date.now()}`);
const LIMITS = {
  rows: ARTIFACT_RENDER_REVIEW.SINGLE_PAGE_SHEET_MAX_ROWS,
  columns: ARTIFACT_RENDER_REVIEW.SINGLE_PAGE_SHEET_MAX_COLUMNS,
};

function message(overrides: Partial<Message> = {}): Message {
  return { id: 'message-1', role: 'user', content: '做一份区域汇总表', timestamp: 1_700_000_000_000, ...overrides };
}

function producingActivity(filePath: string): Message {
  return {
    id: `tool-${path.basename(filePath)}`,
    role: 'assistant',
    content: '',
    timestamp: 1_700_000_000_050,
    toolCalls: [{ id: `write-${path.basename(filePath)}`, name: 'Write', arguments: { file_path: filePath } }],
    toolResults: [{
      toolCallId: `write-${path.basename(filePath)}`,
      success: true,
      output: 'ok',
      metadata: { outputPath: filePath },
    }],
  };
}

async function runVisualCloseGate(files: readonly string[], vlm: ArtifactRenderReviewDeps['vlm']) {
  const artifact = ArtifactState.forTest();
  const names = files.map((filePath) => `\`${path.basename(filePath)}\``).join(' 和 ');
  const result = await applyDeliverableCloseGates({
    workingDirectory: workRoot,
    messages: [message(), ...files.map((filePath) => producingActivity(filePath))],
    finalText: `已生成 ${names}。`,
    diskRepairsUsed: 0,
    visualRepairsUsed: 0,
    artifact,
    deps: { libreOfficeAvailable: () => true, vlm },
  });
  return { result, stamp: artifact.renderReview };
}

/** 第 address 列起连续 count 行的行头文字，行数由 count 定。 */
function numberedRows(count: number): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`A${index + 1}`, `第 ${index + 1} 行`]));
}

const REGION_SUMMARY = {
  A1: '区域', B1: '销售额（元）', C1: '订单数', D1: '占比',
  A2: '华东', B2: '169000', C2: '4', D2: '42.3%',
  A3: '华南', B3: '129500', C3: '4', D3: '32.4%',
  A4: '华北', B4: '101500', C4: '4', D4: '25.4%',
  A5: '总计', B5: '400000', C5: '12', D5: '100.0%',
};

async function writeExcelWorkbook(filePath: string, sheets: readonly { name: string; rows: number; columns: number }[]): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    for (let row = 1; row <= sheet.rows; row += 1) {
      worksheet.addRow(Array.from({ length: sheet.columns }, (_, column) => `r${row}c${column + 1}`));
    }
  }
  await workbook.xlsx.writeFile(filePath);
}

beforeEach(() => {
  h.convertOfficeToPdf.mockReset();
  h.convertOfficeToPdf.mockImplementation(async (inputPath: string) => inputPath.replace(/\.(xlsx|docx)$/i, '.pdf'));
  h.rasterizePdfToImages.mockReset();
  h.rasterizePdfToImages.mockImplementation(async (_pdfPath: string, outputDir: string) => {
    const image = path.join(outputDir, 'page-1.jpg');
    writeFileSync(image, 'fake-image');
    return [image];
  });
});

afterEach(() => {
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

describe('workbookWithinSheetLimits', () => {
  it('行列都不超过上限的工作簿算作小表；openpyxl 写法、带图表的也读得开', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'region-summary.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({ sheetName: '区域汇总', cells: REGION_SUMMARY, chart: true }));
    expect(await workbookWithinSheetLimits(filePath, LIMITS)).toBe(true);
  });

  it('正好等于上限算小表，多一行或多一列就不算', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'boundary.xlsx');
    for (const [rows, columns, expected] of [
      [LIMITS.rows, LIMITS.columns, true],
      [LIMITS.rows + 1, LIMITS.columns, false],
      [LIMITS.rows, LIMITS.columns + 1, false],
    ] as const) {
      await writeExcelWorkbook(filePath, [{ name: '数据', rows, columns }]);
      expect(await workbookWithinSheetLimits(filePath, LIMITS), `${rows} rows x ${columns} columns`).toBe(expected);
    }
  });

  it('只要有一张表超出就不算；读不开的文件按超出算', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'mixed.xlsx');
    await writeExcelWorkbook(filePath, [{ name: '汇总', rows: 5, columns: 4 }, { name: '明细', rows: 5, columns: LIMITS.columns + 1 }]);
    expect(await workbookWithinSheetLimits(filePath, LIMITS)).toBe(false);
    await writeExcelWorkbook(filePath, [{ name: '汇总', rows: 5, columns: 4 }, { name: '明细', rows: 3, columns: 4 }]);
    expect(await workbookWithinSheetLimits(filePath, LIMITS)).toBe(true);
    writeFileSync(filePath, 'not a zip archive');
    expect(await workbookWithinSheetLimits(filePath, LIMITS)).toBe(false);
  });
});

describe('applyDeliverableCloseGates：表格按整表一页出图', () => {
  it('小表：转换时要求每张表整表一页，交给看图的一方的页图带白边', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'region-summary.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({ sheetName: '区域汇总', cells: REGION_SUMMARY, chart: true }));
    // 整表一页的页图：一张 1500×900 的实色图，代表按内容裁边、没有留白的那一页。
    const sharp = requireSharp();
    h.rasterizePdfToImages.mockImplementation(async (_pdfPath: string, outputDir: string) => {
      const image = path.join(outputDir, 'page-1.jpg');
      writeFileSync(image, await sharp({ create: { width: 1500, height: 900, channels: 3, background: { r: 200, g: 30, b: 30 } } })
        .jpeg({ quality: 90 }).toBuffer());
      return [image];
    });
    const framedSizes: Array<{ width: number | undefined; height: number | undefined; format: string | undefined }> = [];

    const { result, stamp } = await runVisualCloseGate([filePath], async (_prompt, imagePath) => {
      // 页图目录在审查结束后会删掉，尺寸在送给看图的一方的那一刻读。
      const { width, height, format } = await sharp(imagePath).metadata();
      framedSizes.push({ width, height, format });
      return JSON.stringify({ passed: true, issues: [] });
    });

    expect(h.convertOfficeToPdf).toHaveBeenCalledTimes(1);
    const [input, pdfDir, signal, options] = h.convertOfficeToPdf.mock.calls[0];
    // 送进转换的是解析过符号链接的真实路径。
    expect(input).toBe(realpathSync(filePath));
    expect(path.basename(pdfDir)).toBe('_pdf');
    expect(signal).toBeUndefined();
    expect(options).toEqual({ singlePageSheets: true });
    expect(h.rasterizePdfToImages).toHaveBeenCalledTimes(1);
    // 四周各补 45 像素白边（长边 1500 × 3%），页图路径不变。
    expect(framedSizes).toEqual([{ width: 1590, height: 990, format: 'jpeg' }]);
    expect(stamp?.status).toBe('passed');
    expect(result.action).toBe('pass');
  });

  // 真实跑出来的误报（zh r18-xlsx-1）：说明写在表格下方，比已用列宽；整表一页按已用列裁边，
  // 看图的一方读到「最后一个字只露出左半边」。表格应用里这句话伸到空白列上，整句都在。
  it('小表里伸到空白列上的长句：交给转换的是撑宽过的临时副本，原文件不动', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'region-summary.xlsx');
    const original = await openpyxlWorkbook({
      sheetName: '区域汇总', chart: true,
      cells: { ...REGION_SUMMARY, A7: '说明：销售额用 SUMIF 按区域加总「销售明细」第 2–13 行，占比为各区域销售额占合计的比例' },
    });
    writeFileSync(filePath, original);

    const { result } = await runVisualCloseGate([filePath], async () => JSON.stringify({ passed: true, issues: [] }));

    const [input, , , options] = h.convertOfficeToPdf.mock.calls[0];
    expect(input).not.toBe(realpathSync(filePath));
    expect(path.basename(input)).toBe('region-summary.xlsx');
    expect(options).toEqual({ singlePageSheets: true });
    expect(readFileSync(filePath).equals(original)).toBe(true);
    expect(result.action).toBe('pass');
  });

  it('超过上限的大表：仍按打印分页，选项不提', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'orders.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({ sheetName: '订单', cells: numberedRows(LIMITS.rows + 1) }));

    const { result } = await runVisualCloseGate([filePath], async () => JSON.stringify({ passed: true, issues: [] }));

    expect(h.convertOfficeToPdf.mock.calls[0][3]).toEqual({ singlePageSheets: false });
    expect(result.action).toBe('pass');
  });

  it('文档不是表格：选项不提', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'report.docx');
    await writeCleanDocx(filePath);

    const { result } = await runVisualCloseGate([filePath], async () => JSON.stringify({ passed: true, issues: [] }));

    expect(h.convertOfficeToPdf.mock.calls[0][3]).toEqual({ singlePageSheets: false });
    expect(result.action).toBe('pass');
  });

  it('整表一页的图上真有问题时，审查照常不通过并带回喂（页码是第几张表）', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'region-summary.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({ sheetName: '区域汇总', cells: REGION_SUMMARY, chart: true }));
    h.rasterizePdfToImages.mockImplementation(async (_pdfPath: string, outputDir: string) => {
      const images = [1, 2].map((page) => {
        const image = path.join(outputDir, `page-${page}.jpg`);
        writeFileSync(image, 'fake-image');
        return image;
      });
      return images;
    });

    const { result, stamp } = await runVisualCloseGate([filePath], async () => JSON.stringify({
      passed: false,
      issues: [{ kind: 'overlap', description: '图表标题压在柱子上', severity: 'high' }],
    }));

    expect(h.convertOfficeToPdf.mock.calls[0][3]).toEqual({ singlePageSheets: true });
    expect(result.action).toBe('repair');
    // 真实跑出来的两次：三轮回喂都只换来重写的回复，文件一个字节没动。
    expect(result.action === 'repair' && result.prompt).toContain('先用工具改动文件本身并重新保存，再收尾。只重写回复、没有改文件，不算修复。');
    expect(stamp?.status).toBe('failed');
    // 两张表各看了一次：每次看到的问题都带自己那张表的序号。
    expect(stamp?.issues).toEqual([1, 2].map((page) => expect.objectContaining({
      file: filePath, page, kind: 'overlap', description: '图表标题压在柱子上', severity: 'high',
    })));
  });

  // 真实跑出来的误报：日期列右对齐、区域列左对齐，两列的字挨着但都完整，看图的一方报「疑似文字溢出」，
  // 连打三轮后用户看到「视觉审查未通过」。表格改用自己的审查说明，写清哪些是表格的正常样子。
  it('表格用表格自己的审查说明：正常排版写明不报，真盖住、真截断仍要报；文档的说明不变', async () => {
    mkdirSync(workRoot, { recursive: true });
    const sheet = path.join(workRoot, 'region-summary.xlsx');
    writeFileSync(sheet, await openpyxlWorkbook({ sheetName: '区域汇总', cells: REGION_SUMMARY, chart: true }));
    const doc = path.join(workRoot, 'report.docx');
    await writeCleanDocx(doc);
    const prompts: string[] = [];

    await runVisualCloseGate([sheet, doc], async (prompt) => {
      prompts.push(prompt);
      return JSON.stringify({ passed: true, issues: [] });
    });

    expect(prompts).toHaveLength(2);
    const [sheetPrompt, docPrompt] = prompts;
    expect(sheetPrompt).toContain('第 1 张工作表的渲染图');
    const [toReport, normal] = sheetPrompt.split('下面这些是表格的正常样子，passed 应为 true，不要写进 issues：');
    expect(toReport).toContain('数字显示成 ####');
    expect(toReport).toContain('图表、图片或形状盖住了单元格里的文字或数字');
    expect(normal).toContain('右对齐的数字或日期紧挨着下一列左对齐的文字，而每个字都完整');
    expect(normal).toContain('两列之间没有竖线');
    expect(toReport).toContain('一句话写到图表边上就断了，后半句看不到，也算被盖住');
    expect(normal).toContain('每个字、每句话都完整，就不要报告');
    expect(docPrompt).toContain('你是文档版面审查员');
    expect(docPrompt).not.toContain('表格的正常样子');
  });
});
