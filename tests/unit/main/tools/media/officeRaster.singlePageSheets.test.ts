// ============================================================================
// convertOfficeToPdf 的整表一页选项（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// 收尾审查把表格转成 PDF 再逐页看图。按打印分页时，放在表右侧的图表被页边切成两半，看图的一方
// 读到的是「图表被裁切」。行列都不多的工作簿改成每张表整表一页（calc_pdf_Export 的
// SinglePageSheets）；这台机器的 LibreOffice 不认这个选项时退回普通分页，并留下可区分的原因。
// soffice 由 mock 的 execFile 代替：按 --convert-to 的目标决定成功、失败或不产出文件。
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  execFile: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => h.execFile(...args) };
});
vi.mock('../../../../../src/host/runtime/libreOffice/lookup', () => ({
  getLibreOfficeCandidates: () => [],
  findLibreOfficePath: () => '/opt/libreoffice/bin/soffice',
}));
vi.mock('../../../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() }),
}));

const SINGLE_PAGE_SHEETS_PDF = 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}';
const SOFFICE = '/opt/libreoffice/bin/soffice';

type ExecFileCallback = (error: Error | null, stdout: string) => void;
/** 这台假 LibreOffice 对某个转换目标的行为：产出 PDF（默认）、报错退出、退出但没产出文件。 */
type Behaviour = 'pdf' | 'fail' | 'no-pdf';

let outRoot: string;
let inputPath: string;
let pdfDir: string;

function sofficeBehaves(table: Record<string, Behaviour> = {}): void {
  h.execFile.mockImplementation((file: string, args: string[], _options: unknown, callback: ExecFileCallback) => {
    expect(file).toBe(SOFFICE);
    const target = args[args.indexOf('--convert-to') + 1];
    const outDir = args[args.indexOf('--outdir') + 1];
    const input = args[args.length - 1];
    const behaviour = table[target] ?? 'pdf';
    if (behaviour === 'fail') {
      callback(new Error(`soffice exited with code 81 for ${target}`), '');
      return;
    }
    if (behaviour === 'pdf') {
      fs.writeFileSync(path.join(outDir, `${path.basename(input, path.extname(input))}.pdf`), `%PDF-1.7 ${target}\n`);
    }
    callback(null, '');
  });
}

async function convert(options: { singlePageSheets?: boolean; signal?: AbortSignal } = {}) {
  const { convertOfficeToPdf } = await import('../../../../../src/host/tools/media/officeRaster');
  return await convertOfficeToPdf(inputPath, pdfDir, options.signal, { singlePageSheets: options.singlePageSheets });
}

function convertTargets(): string[] {
  return h.execFile.mock.calls.map((call) => {
    const args = call[1] as string[];
    return args[args.indexOf('--convert-to') + 1];
  });
}

beforeEach(() => {
  vi.resetModules();
  h.execFile.mockReset();
  h.warn.mockReset();
  outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-office-single-page-'));
  inputPath = path.join(outRoot, 'region-summary.xlsx');
  pdfDir = path.join(outRoot, 'pdf');
  fs.writeFileSync(inputPath, 'not a real workbook: soffice is mocked');
});

afterEach(() => {
  fs.rmSync(outRoot, { recursive: true, force: true });
});

describe('convertOfficeToPdf：整表一页选项', () => {
  it('带 singlePageSheets：用 calc_pdf_Export 的 SinglePageSheets 目标转换，返回产出的 PDF', async () => {
    sofficeBehaves();
    const pdfPath = await convert({ singlePageSheets: true });
    expect(convertTargets()).toEqual([SINGLE_PAGE_SHEETS_PDF]);
    expect(pdfPath).toBe(path.join(pdfDir, 'region-summary.pdf'));
    expect(fs.readFileSync(pdfPath, 'utf8')).toContain(SINGLE_PAGE_SHEETS_PDF);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('整表一页转换失败：退回普通 pdf 目标，并记下失败原因', async () => {
    sofficeBehaves({ [SINGLE_PAGE_SHEETS_PDF]: 'fail' });
    const pdfPath = await convert({ singlePageSheets: true });
    expect(convertTargets()).toEqual([SINGLE_PAGE_SHEETS_PDF, 'pdf']);
    expect(fs.readFileSync(pdfPath, 'utf8')).toBe('%PDF-1.7 pdf\n');
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn.mock.calls[0]).toEqual([
      'whole-sheet spreadsheet rendering failed, falling back to paged rendering',
      { file: 'region-summary', reason: 'soffice exited with code 81 for ' + SINGLE_PAGE_SHEETS_PDF },
    ]);
  });

  it('整表一页转换退出但没产出 PDF：同样退回普通分页', async () => {
    sofficeBehaves({ [SINGLE_PAGE_SHEETS_PDF]: 'no-pdf' });
    const pdfPath = await convert({ singlePageSheets: true });
    expect(convertTargets()).toEqual([SINGLE_PAGE_SHEETS_PDF, 'pdf']);
    expect(fs.readFileSync(pdfPath, 'utf8')).toBe('%PDF-1.7 pdf\n');
    expect(h.warn.mock.calls[0]).toEqual([
      'whole-sheet spreadsheet rendering produced no PDF, falling back to paged rendering',
      { file: 'region-summary' },
    ]);
  });

  it('两次都失败：按第二次的原因抛 LibreOffice conversion failed', async () => {
    sofficeBehaves({ [SINGLE_PAGE_SHEETS_PDF]: 'fail', pdf: 'fail' });
    await expect(convert({ singlePageSheets: true })).rejects.toThrow('LibreOffice conversion failed: soffice exited with code 81 for pdf');
    expect(convertTargets()).toEqual([SINGLE_PAGE_SHEETS_PDF, 'pdf']);
  });

  it('取消不是失败：整表一页那一次被取消后不再重试', async () => {
    const controller = new AbortController();
    h.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, callback: ExecFileCallback) => {
      controller.abort();
      callback(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), '');
    });
    await expect(convert({ singlePageSheets: true, signal: controller.signal })).rejects.toThrow('The operation was aborted');
    expect(convertTargets()).toEqual([SINGLE_PAGE_SHEETS_PDF]);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('不带选项：转换参数和以前一样，只转一次', async () => {
    sofficeBehaves();
    const pdfPath = await convert();
    expect(convertTargets()).toEqual(['pdf']);
    expect(h.execFile).toHaveBeenCalledTimes(1);
    expect(pdfPath).toBe(path.join(pdfDir, 'region-summary.pdf'));
    const [file, args, options] = h.execFile.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv; timeout: number }];
    expect(file).toBe(SOFFICE);
    expect(args[0]).toMatch(/^-env:UserInstallation=file:\/\/.*neo-office-/);
    expect(args.slice(1)).toEqual(['--headless', '--convert-to', 'pdf', '--outdir', pdfDir, inputPath]);
    // 每次转换各用一个新的临时配置目录，用完即删；子进程继承本进程环境（至多多一个字体配置项）。
    expect(fs.existsSync(fileURLToPath(args[0].slice('-env:UserInstallation='.length)))).toBe(false);
    expect(options.timeout).toBeGreaterThan(0);
    expect({ ...options.env, FONTCONFIG_FILE: undefined }).toEqual({ ...process.env, FONTCONFIG_FILE: undefined });
    expect(h.warn).not.toHaveBeenCalled();
  });
});
