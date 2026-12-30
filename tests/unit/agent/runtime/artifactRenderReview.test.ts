// ============================================================================
// artifactRenderReview — docx/pdf/xlsx 渲染审查闸
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

const execFileMock = vi.hoisted(() => vi.fn());
const execFileSyncMock = vi.hoisted(() => vi.fn());
const execSyncMock = vi.hoisted(() => vi.fn());
const execMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
const spawnSyncMock = vi.hoisted(() => vi.fn());

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    execFile: (...args: unknown[]) => execFileMock(...args),
    execFileSync: (...args: unknown[]) => execFileSyncMock(...args),
    execSync: (...args: unknown[]) => {
      execSyncMock(...args);
      return (actual.execSync as (...inner: unknown[]) => unknown)(...args);
    },
    exec: (...args: unknown[]) => {
      execMock(...args);
      return (actual.exec as (...inner: unknown[]) => unknown)(...args);
    },
    spawn: (...args: unknown[]) => {
      spawnMock(...args);
      return (actual.spawn as (...inner: unknown[]) => unknown)(...args);
    },
    spawnSync: (...args: unknown[]) => {
      spawnSyncMock(...args);
      return (actual.spawnSync as (...inner: unknown[]) => unknown)(...args);
    },
  };
});

import { applyDeliverableCloseGates, deliveryRepairReminder, type ArtifactRenderReviewDeps } from '../../../../src/host/agent/runtime/artifactRenderReview';
import { ArtifactState, type ArtifactRenderReviewStamp } from '../../../../src/host/agent/runtime/artifactState';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { readbackFileEvidence } from '../../../../src/host/agent/runtime/fileEvidenceReadback';
import { rasterizePdfToImages } from '../../../../src/host/tools/media/officeRaster';
import { ARTIFACT_RENDER_REVIEW, TURN_OUTCOME } from '../../../../src/shared/constants/agent';
import type { Message } from '../../../../src/shared/contract';
import { openpyxlWorkbook } from '../../../helpers/openpyxlWorkbook';
import { writeCleanDocx, writeMarkdownResidueDocx, writeOverflowDocx } from './artifactRenderReview.fixtures';

const workRoot = path.join(os.tmpdir(), `artifact-render-review-${process.pid}-${Date.now()}`);

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'message-1',
    role: 'user',
    content: '做一份报告',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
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

async function runVisualCloseGate(
  files: readonly string[],
  deps: ArtifactRenderReviewDeps = {},
  options: {
    finalText?: string;
    diskRepairsUsed?: number;
    visualRepairsUsed?: number;
    abortSignal?: AbortSignal;
    previousStamp?: ArtifactRenderReviewStamp;
  } = {},
) {
  const artifact = ArtifactState.forTest();
  if (options.previousStamp) artifact.setRenderReview(options.previousStamp);
  const names = files.map((filePath) => `\`${path.basename(filePath)}\``).join(' 和 ');
  const result = await applyDeliverableCloseGates({
    workingDirectory: workRoot,
    messages: [message(), ...files.map((filePath) => producingActivity(filePath))],
    finalText: options.finalText ?? `已生成 ${names}。`,
    diskRepairsUsed: options.diskRepairsUsed ?? 0,
    visualRepairsUsed: options.visualRepairsUsed ?? 0,
    abortSignal: options.abortSignal ?? deps.abortSignal,
    artifact,
    deps,
  });
  return { result, stamp: artifact.renderReview };
}

afterEach(() => {
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

describe('applyDeliverableCloseGates visual review', () => {
  it('LibreOffice 缺失时跳过审查，status 为 skipped_no_libreoffice', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'report.docx');
    await writeCleanDocx(filePath);

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => false,
      vlm: async () => {
        throw new Error('VLM must not run when LibreOffice is missing');
      },
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_no_libreoffice');
    expect(stamp?.issues).toEqual([]);
    expect(stamp?.filesReviewed).toEqual([]);
  });

  it('VLM 指出文字溢出时 status=failed，带页码和 overflow', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'fake-image');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => JSON.stringify({
        passed: false,
        issues: [{ kind: 'overflow', description: '右侧表格被裁切，最后一列看不见', severity: 'high' }],
      }),
    });

    expect(result.action).toBe('repair');
    if (result.action === 'repair') expect(result.kind).toBe('visual');
    expect(stamp?.status).toBe('failed');
    expect(stamp?.issues).toEqual([expect.objectContaining({
      file: filePath,
      page: 1,
      kind: 'overflow',
      description: '右侧表格被裁切，最后一列看不见',
      severity: 'high',
    })]);
  });

  it('VLM 空响应不假装通过，status 为 skipped_no_vlm', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'clean.docx');
    await writeCleanDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'fake-image');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => '',
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_no_vlm');
  });

  it('VLM 返回非 JSON 时不置通过，status 为 skipped_no_vlm', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'clean.docx');
    await writeCleanDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'fake-image');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => '版面看起来还行，没有明显问题。',
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_no_vlm');
    expect(stamp?.issues).toEqual([]);
  });

  it('全部页面都解析失败时标 skipped_no_vlm，不盖 passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'clean.pdf');
    writeFileSync(filePath, '%PDF-1.4');
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'img');
    writeFileSync(path.join(workRoot, 'page-2.jpg'), 'img');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg'), path.join(workRoot, 'page-2.jpg')],
      vlm: async () => 'not-json {passed: true}',
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_no_vlm');
  });

  it('不存在或非普通文件的路径跳过，不调用 rasterize', async () => {
    mkdirSync(workRoot, { recursive: true });
    const missing = path.join(workRoot, 'no-such.pdf');
    const dirPath = path.join(workRoot, 'a-directory.pdf');
    mkdirSync(dirPath);
    let rasterizeCalls = 0;

    const { result, stamp } = await runVisualCloseGate([missing, dirPath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => {
        rasterizeCalls += 1;
        throw new Error('must not rasterize missing or non-file paths');
      },
      vlm: async () => {
        throw new Error('VLM must not run');
      },
    }, { diskRepairsUsed: TURN_OUTCOME.MAX_DELIVERABLE_REPAIR_ROUNDS });

    expect(result.action).toBe('pass');
    expect(rasterizeCalls).toBe(0);
    expect(stamp?.status).toBe('not_applicable');
    expect(stamp?.filesReviewed).toEqual([]);
  });

  it('干净文档 VLM 无问题 → passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'clean.docx');
    await writeCleanDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'fake-image');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('passed');
    expect(stamp?.issues).toEqual([]);
  });

  it('栅格化抛错记 skipped_render_failed，不进 issue、不触发补轮', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'report.pdf');
    writeFileSync(filePath, '%PDF-1.4');
    let vlmCalls = 0;

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => {
        throw new Error('pdftoppm not found');
      },
      vlm: async () => {
        vlmCalls += 1;
        throw new Error('VLM must not run when rasterize fails');
      },
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_render_failed');
    expect(stamp?.issues).toEqual([]);
    expect(vlmCalls).toBe(0);
  });

  it('LibreOffice 转换失败同样 skipped_render_failed，docx 不假装 overflow', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'report.docx');
    await writeCleanDocx(filePath);

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => {
        throw new Error('LibreOffice conversion failed: timed out');
      },
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_render_failed');
    expect(stamp?.issues).toEqual([]);
  });

  it('VLM 未知 kind 归为 other；low 不触发修复', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'align.pdf');
    writeFileSync(filePath, '%PDF-1.4');
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'img');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => JSON.stringify({
        passed: false,
        issues: [{ kind: 'alignment', description: '两列没有齐平', severity: 'low' }],
      }),
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('passed');
    expect(stamp?.issues).toEqual([expect.objectContaining({
      kind: 'other',
      severity: 'low',
      description: '两列没有齐平',
    })]);
  });

  it('abortSignal 取消后停止后续 VLM 调用', async () => {
    mkdirSync(workRoot, { recursive: true });
    const fileA = path.join(workRoot, 'a.pdf');
    const fileB = path.join(workRoot, 'b.pdf');
    writeFileSync(fileA, '%PDF-1.4');
    writeFileSync(fileB, '%PDF-1.4');
    writeFileSync(path.join(workRoot, 'page-a.jpg'), 'img');
    writeFileSync(path.join(workRoot, 'page-b.jpg'), 'img');
    const controller = new AbortController();
    let vlmCalls = 0;
    const rasterizeFiles: string[] = [];

    await runVisualCloseGate([fileA, fileB], {
      libreOfficeAvailable: () => true,
      abortSignal: controller.signal,
      rasterize: async (filePath) => {
        rasterizeFiles.push(filePath);
        return [filePath === fileA ? path.join(workRoot, 'page-a.jpg') : path.join(workRoot, 'page-b.jpg')];
      },
      vlm: async () => {
        vlmCalls += 1;
        controller.abort();
        return JSON.stringify({ passed: true, issues: [] });
      },
    });

    expect(vlmCalls).toBe(1);
    expect(rasterizeFiles).toEqual([fileA]);
  });

  it('整轮 VLM 总调用受 MAX_VLM_CALLS_PER_TURN 限制', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'many.pdf');
    writeFileSync(filePath, '%PDF-1.4');
    const pages = Array.from({ length: 5 }, (_, index) => {
      const pagePath = path.join(workRoot, `turn-${index}.jpg`);
      writeFileSync(pagePath, 'img');
      return pagePath;
    });
    let calls = 0;
    const remaining = 2;
    await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      vlmCallsUsed: ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_TURN - remaining,
      rasterize: async () => pages,
      vlm: async () => {
        calls += 1;
        return '{"passed":true,"issues":[]}';
      },
    });
    expect(calls).toBe(remaining);
  });

  it('单次交付 VLM 调用不超过 MAX_VLM_CALLS_PER_DELIVERY', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'many.pdf');
    writeFileSync(filePath, '%PDF-1.4');
    const pages = Array.from({ length: ARTIFACT_RENDER_REVIEW.MAX_PAGES + 5 }, (_, index) => {
      const pagePath = path.join(workRoot, `p-${index}.jpg`);
      writeFileSync(pagePath, 'img');
      return pagePath;
    });
    let calls = 0;
    await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => pages,
      vlm: async () => {
        calls += 1;
        return '{"passed":true,"issues":[]}';
      },
    });
    expect(calls).toBe(ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_DELIVERY);
  });
});

describe('xlsx structure check', () => {
  function xlsxVisualDeps() {
    writeFileSync(path.join(workRoot, 'xlsx-page.jpg'), 'img');
    return {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'xlsx-page.jpg')],
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    };
  }

  it('空表（行列维度为零）记为 high 问题', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'empty.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('空表');
    await workbook.xlsx.writeFile(filePath);
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues.some((issue) => issue.description.includes('维度为零'))).toBe(true);
    expect(stamp?.issues.some((issue) => issue.severity === 'high' && issue.kind === 'overflow')).toBe(true);
    expect(result.action).toBe('repair');
    if (result.action === 'repair') expect(result.kind).toBe('visual');
  });

  it('有数据的 sheet 不报空表', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'ok.xlsx');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('数据');
    sheet.getCell('A1').value = '月份';
    sheet.getCell('A2').value = '一月';
    await workbook.xlsx.writeFile(filePath);
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues).toEqual([]);
    expect(stamp?.status).toBe('passed');
    expect(result.action).toBe('pass');
  });

  it('只含图片的工作表不报空表', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'chart-only.xlsx');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('图');
    const pngPath = path.join(workRoot, 'pixel.png');
    writeFileSync(pngPath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ));
    const imageId = workbook.addImage({ filename: pngPath, extension: 'png' });
    sheet.addImage(imageId, { tl: { col: 0, row: 0 }, ext: { width: 120, height: 80 } });
    await workbook.xlsx.writeFile(filePath);
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues).toEqual([]);
    expect(result.action).toBe('pass');
  });

  it('工作表 drawing/chart 关系存在时不报空表', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'drawing.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('图');
    await workbook.xlsx.writeFile(filePath);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(readFileSync(filePath));
    zip.file(
      'xl/worksheets/_rels/sheet1.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
    );
    zip.file('xl/drawings/drawing1.xml', '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>');
    writeFileSync(filePath, await zip.generateAsync({ type: 'nodebuffer' }));
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues).toEqual([]);
    expect(result.action).toBe('pass');
  });

  it.each([
    ['批注', { cellNote: true, chart: false }],
    ['图表', { cellNote: false, chart: true }],
    ['批注和图表', { cellNote: true, chart: true }],
  ] as const)('模型用 openpyxl 写的表格（带%s）不报「xlsx 无法打开」', async (_title, visual) => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'openpyxl-summary.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({
      sheetName: '区域汇总',
      cells: { A1: '区域', B1: '销售额', A2: '华东', B2: '169000', A3: '合计', B3: '400000' },
      ...visual,
    }));
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues).toEqual([]);
    expect(stamp?.status).toBe('passed');
    expect(result.action).toBe('pass');
  });

  it('openpyxl 写的图表页（没有单元格）不报空表', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'openpyxl-chart-only.xlsx');
    writeFileSync(filePath, await openpyxlWorkbook({ sheetName: '图', cells: {}, chart: true }));
    const { result, stamp } = await runVisualCloseGate([filePath], xlsxVisualDeps());
    expect(stamp?.issues).toEqual([]);
    expect(result.action).toBe('pass');
  });
});

describe('applyDeliverableCloseGates repair budget', () => {
  it('溢出文档在补轮预算内回喂 repair', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'img');

    const { result } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => JSON.stringify({
        passed: false,
        issues: [{ kind: 'overflow', description: '标题被截断', severity: 'high' }],
      }),
    }, { finalText: '已生成 `overflow.docx`。' });

    expect(result.action).toBe('repair');
    if (result.action === 'repair') {
      expect(result.kind).toBe('visual');
      expect(result.prompt).toContain('<artifact-render-review>');
      expect(result.prompt).toContain('第 1 页');
      expect(result.prompt).toContain('标题被截断');
    }
  });

  it('修满 3 轮仍失败 → pass 但正文列出页码问题并询问方向', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'overflow.docx');
    await writeOverflowDocx(filePath);
    writeFileSync(path.join(workRoot, 'page-1.jpg'), 'img');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => [path.join(workRoot, 'page-1.jpg')],
      vlm: async () => JSON.stringify({
        passed: false,
        issues: [{ kind: 'overflow', description: '表格右侧被裁切', severity: 'high' }],
      }),
    }, {
      finalText: '已生成 `overflow.docx`。',
      visualRepairsUsed: ARTIFACT_RENDER_REVIEW.MAX_REPAIR_ROUNDS,
    });

    expect(result.action).toBe('pass');
    if (result.action !== 'pass') throw new Error('expected pass');
    expect(result.content).toContain('视觉审查未通过');
    expect(result.content).toContain('第 1 页');
    expect(result.content).toContain('表格右侧被裁切');
    expect(result.content).toContain('请告诉我方向');
    expect(stamp?.status).toBe('failed');
  });

  it('rasterize 抛错不走 repair，stamp 为 skipped_render_failed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const filePath = path.join(workRoot, 'report.pdf');
    writeFileSync(filePath, '%PDF-1.4');

    const { result, stamp } = await runVisualCloseGate([filePath], {
      libreOfficeAvailable: () => true,
      rasterize: async () => {
        throw new Error('Screenshot rendering failed: expected at least 1 pages');
      },
      vlm: async () => {
        throw new Error('VLM must not run');
      },
    }, { finalText: '已生成 `report.pdf`。' });

    expect(result.action).toBe('pass');
    if (result.action !== 'pass') throw new Error('expected pass');
    expect(stamp?.status).toBe('skipped_render_failed');
    expect(stamp?.issues).toEqual([]);
    expect(result.content).toBe('已生成 `report.pdf`。');
    expect(result.content).not.toContain('视觉审查未通过');
  });

  it('修复轮只重审上一轮有问题的文件', async () => {
    mkdirSync(workRoot, { recursive: true });
    const bad = path.join(workRoot, 'bad.pdf');
    const good = path.join(workRoot, 'good.pdf');
    writeFileSync(bad, '%PDF-1.4');
    writeFileSync(good, '%PDF-1.4');
    writeFileSync(path.join(workRoot, 'bad.jpg'), 'img');
    writeFileSync(path.join(workRoot, 'good.jpg'), 'img');
    const reviewed: string[] = [];

    const { result } = await runVisualCloseGate([bad, good], {
      libreOfficeAvailable: () => true,
      rasterize: async (filePath, screenshotDir) => {
        reviewed.push(filePath);
        const page = path.join(screenshotDir, `${path.basename(filePath)}.jpg`);
        writeFileSync(page, 'img');
        return [page];
      },
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    }, {
      finalText: '已生成 `bad.pdf` 和 `good.pdf`。',
      visualRepairsUsed: 1,
      previousStamp: {
        status: 'failed',
        filesReviewed: [bad, good],
        vlmCallsUsed: 2,
        issues: [{ file: bad, page: 1, kind: 'overflow', description: '标题被截断', severity: 'high' }],
      },
    });

    expect(reviewed).toEqual([bad]);
    expect(result.action).toBe('pass');
  });
});

describe('close-gate shell injection', () => {
  const pwnedPaths: string[] = [];

  function failExecFile(file: string, args?: unknown, options?: unknown, callback?: unknown) {
    const cb = typeof args === 'function' ? args
      : typeof options === 'function' ? options
      : typeof callback === 'function' ? callback
      : undefined;
    const err = Object.assign(new Error(`mocked execFile: ${file}`), { code: 'ENOENT' });
    if (typeof cb === 'function') {
      process.nextTick(() => (cb as (error: Error) => void)(err));
      return;
    }
    throw err;
  }

  beforeEach(() => {
    execFileMock.mockReset();
    execFileSyncMock.mockReset();
    execSyncMock.mockReset();
    execMock.mockReset();
    spawnMock.mockReset();
    spawnSyncMock.mockReset();
    execFileMock.mockImplementation(failExecFile);
    execFileSyncMock.mockImplementation(() => {
      throw new Error('mocked execFileSync');
    });
  });

  afterEach(() => {
    for (const pwned of pwnedPaths.splice(0)) {
      if (existsSync(pwned)) rmSync(pwned, { force: true });
    }
  });

  function claimPayload() {
    mkdirSync(workRoot, { recursive: true });
    const id = randomUUID().slice(0, 8);
    const pwnedPath = `/tmp/pwned-${id}`;
    pwnedPaths.push(pwnedPath);
    const evilName = `r$(touch ${pwnedPath}).pdf`;
    const evilPath = `${workRoot}/${evilName}`;
    return { pwnedPath, evilName, evilPath };
  }

  it('missing $(touch) claim after disk budget is exhausted never spawns a process', async () => {
    const { pwnedPath, evilName, evilPath } = claimPayload();

    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(evilPath)],
      finalText: `已生成 \`${evilName}\`。`,
      diskRepairsUsed: TURN_OUTCOME.MAX_DELIVERABLE_REPAIR_ROUNDS,
      visualRepairsUsed: 0,
      deps: {
        vlm: async () => {
          throw new Error('VLM must not run for a missing file');
        },
      },
    });

    expect(result.action).toBe('pass');
    expect(existsSync(pwnedPath)).toBe(false);
    expect(execFileMock).not.toHaveBeenCalled();
    expect(execFileSyncMock).not.toHaveBeenCalled();
    expect(execSyncMock).not.toHaveBeenCalled();
    expect(execMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it('rasterizePdfToImages passes $(touch) path as an execFile argument, not a shell string', async () => {
    const { pwnedPath, evilPath } = claimPayload();
    const outDir = path.join(workRoot, 'out');
    mkdirSync(outDir, { recursive: true });

    await expect(rasterizePdfToImages(evilPath, outDir, 'deck')).rejects.toThrow(/Screenshot rendering failed/);

    expect(existsSync(pwnedPath)).toBe(false);
    expect(execSyncMock).not.toHaveBeenCalled();
    expect(execMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    const conversionCalls = execFileMock.mock.calls.filter((call) => {
      const args = call[1];
      return Array.isArray(args) && args.some((arg) => String(arg).includes('$(touch'));
    });
    expect(conversionCalls.length).toBeGreaterThan(0);
    expect(conversionCalls.some((call) => Array.isArray(call[1]) && call[1].includes(evilPath))).toBe(true);
  });

  it('rasterizePdfToImages forwards abortSignal to execFile', async () => {
    mkdirSync(workRoot, { recursive: true });
    const pdfPath = path.join(workRoot, 'deck.pdf');
    writeFileSync(pdfPath, '%PDF-1.4');
    const outDir = path.join(workRoot, 'out-abort');
    mkdirSync(outDir, { recursive: true });
    const controller = new AbortController();

    await expect(rasterizePdfToImages(pdfPath, outDir, 'deck', { signal: controller.signal }))
      .rejects.toThrow(/Screenshot rendering failed/);

    const signaled = execFileMock.mock.calls.some((call) => {
      const options = call.find((arg) => arg && typeof arg === 'object' && 'signal' in (arg as object));
      return Boolean(options && (options as { signal?: AbortSignal }).signal === controller.signal);
    });
    expect(signaled).toBe(true);
  });

  it('disk repair result restores missing file list', async () => {
    mkdirSync(workRoot, { recursive: true });
    const missingPath = path.join(workRoot, 'gone.pdf');
    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(missingPath)],
      finalText: '已生成 `gone.pdf`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
    });
    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.kind).toBe('disk');
    expect(result.missing).toEqual([missingPath]);
  });

  it('none_produced repair log names the requested format', async () => {
    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message({ content: '请生成一个 pdf 文件' }), producingActivity('build_reporting.py')],
      finalText: '已处理本轮请求。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
    });
    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.missing).toEqual(['pdf']);
  });
});

// ============================================================================
// 落盘核对补轮日志逐条带 kind/path（N-FIX-DELIVERABLE-DISK-CHECK-...-LOG-KIND）：
// 旧实现把所有补轮都写成固定文案「deliverables not on disk」并丢掉 item.kind，
// realrun105 实录里文件在盘、命中的是占位残留，日志却误导调试者去查「假缺失」。
// 四个 kind 各一条用例，全部走生产入口 applyDeliverableCloseGates。
// ============================================================================
describe('applyDeliverableCloseGates disk repair log payload', () => {
  function diskGate(files: readonly string[], finalText: string) {
    return applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), ...files.map((filePath) => producingActivity(filePath))],
      finalText,
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
    });
  }

  // realrun105 item-1 场景：Write 已落盘的骨架 md（标题 + 独行 TODO: + 待填写），
  // final 声称已生成——补轮原因应报 placeholder，日志不得再出现「not on disk」。
  it('placeholder repair names kind, path and first hit location without claiming not on disk', async () => {
    mkdirSync(workRoot, { recursive: true });
    const artifact = path.join(workRoot, '本周周报.md');
    writeFileSync(artifact, ['# 本周周报', 'TODO:', '待填写'].join('\n'));

    const result = await diskGate([artifact], '已生成 `本周周报.md`，请查收。');

    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.kind).toBe('disk');
    expect(result.items).toEqual([{
      kind: 'placeholder',
      path: artifact,
      location: '第 2 行',
      fragment: 'TODO:',
    }]);
    expect(result.logMessage).toBe('[DeliverableDiskCheck] deliverables need repair, bounded repair round fed back');
    expect(result.logMessage).not.toContain('not on disk');
    expect(result.missing).toEqual([artifact]);
  });

  it('not_on_disk repair keeps the missing-file wording and the bare kind/path shape', async () => {
    mkdirSync(workRoot, { recursive: true });
    const artifact = path.join(workRoot, 'gone.md');

    const result = await diskGate([artifact], '已生成 `gone.md`，请查收。');

    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.items).toEqual([{ kind: 'not_on_disk', path: artifact }]);
    expect(result.logMessage).toBe('[DeliverableDiskCheck] deliverables not on disk, bounded repair round fed back');
    expect(result.missing).toEqual([artifact]);
  });

  it('empty (zero-byte) repair names the kind instead of claiming not on disk', async () => {
    mkdirSync(workRoot, { recursive: true });
    const artifact = path.join(workRoot, 'blank.md');
    writeFileSync(artifact, '');

    const result = await diskGate([artifact], '已生成 `blank.md`，请查收。');

    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.items).toEqual([{ kind: 'empty', path: artifact }]);
    expect(result.logMessage).toContain('need repair');
    expect(result.logMessage).not.toContain('not on disk');
    expect(result.missing).toEqual([artifact]);
  });

  it('markdown_residue repair names the kind instead of claiming not on disk', async () => {
    mkdirSync(workRoot, { recursive: true });
    const artifact = path.join(workRoot, 'marked.docx');
    await writeMarkdownResidueDocx(artifact);

    const result = await diskGate([artifact], '已生成 `marked.docx`，请查收。');

    expect(result.action).toBe('repair');
    if (result.action !== 'repair') throw new Error('expected repair');
    expect(result.items).toEqual([{ kind: 'markdown_residue', path: artifact }]);
    expect(result.logMessage).toContain('need repair');
    expect(result.logMessage).not.toContain('not on disk');
    expect(result.missing).toEqual([artifact]);
  });
});

describe('B1 security boundary: never inspect or send outside-workspace images to VLM', () => {
  const outsideRoot = path.join(os.tmpdir(), `artifact-review-outside-${process.pid}-${Date.now()}`);
  const VALID_1X1_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  afterEach(() => {
    if (existsSync(outsideRoot)) rmSync(outsideRoot, { recursive: true, force: true });
  });

  it('blocks absolute outside-workspace image claimed in finalText (0 VLM calls, skipped_boundary)', async () => {
    mkdirSync(workRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const inWorkspaceHtml = path.join(workRoot, 'game.html');
    const outsidePng = path.join(outsideRoot, 'ppt-slide-1.png');
    writeFileSync(inWorkspaceHtml, '<!doctype html><html><body><h1>ok</h1></body></html>');
    writeFileSync(outsidePng, VALID_1X1_PNG);

    const vlmMock = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const checkImageMock = vi.fn(async () => ({ issues: [] }));
    const artifact = ArtifactState.forTest();

    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(inWorkspaceHtml)],
      finalText: `已生成 \`${outsidePng}\`。`,
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        vlm: vlmMock,
        checkImage: checkImageMock,
      },
    });

    expect(result.action).toBe('pass');
    expect(vlmMock).not.toHaveBeenCalled();
    expect(checkImageMock).not.toHaveBeenCalled();
    expect(artifact.renderReview?.status).toBe('skipped_boundary');
    expect(artifact.renderReview?.skippedFiles).toEqual([outsidePng]);
    expect(artifact.renderReview?.fileResults).toEqual([
      { file: outsidePng, status: 'skipped', reason: 'skipped_boundary' },
    ]);
  });

  it('blocks .. path traversal outside workspace (0 VLM calls)', async () => {
    mkdirSync(workRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const inWorkspaceHtml = path.join(workRoot, 'index.html');
    const outsidePng = path.join(outsideRoot, 'secret.png');
    writeFileSync(inWorkspaceHtml, '<!doctype html><html><body>ok</body></html>');
    writeFileSync(outsidePng, VALID_1X1_PNG);
    const relEscape = path.relative(workRoot, outsidePng);

    const vlmMock = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const artifact = ArtifactState.forTest();

    await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(inWorkspaceHtml)],
      finalText: `已生成 \`${relEscape}\`。`,
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        vlm: vlmMock,
        checkImage: async () => ({ issues: [] }),
      },
    });

    expect(vlmMock).not.toHaveBeenCalled();
    expect(artifact.renderReview?.status).toBe('skipped_boundary');
  });

  it('blocks symlink inside workspace pointing to outside-workspace image (0 VLM calls)', async () => {
    mkdirSync(workRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const outsidePng = path.join(outsideRoot, 'private-shot.png');
    const symlinkPng = path.join(workRoot, 'escape-link.png');
    writeFileSync(outsidePng, VALID_1X1_PNG);
    symlinkSync(outsidePng, symlinkPng);

    const vlmMock = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const checkImageMock = vi.fn(async () => ({ issues: [] }));
    const artifact = ArtifactState.forTest();

    await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(symlinkPng)],
      finalText: '已生成 `escape-link.png`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        vlm: vlmMock,
        checkImage: checkImageMock,
      },
    });

    expect(vlmMock).not.toHaveBeenCalled();
    expect(checkImageMock).not.toHaveBeenCalled();
    expect(artifact.renderReview?.status).toBe('skipped_boundary');
    expect(artifact.renderReview?.skippedFiles).toEqual([symlinkPng]);
  });

  it('blocks pre-existing in-workspace image not produced in current turn (0 VLM calls)', async () => {
    mkdirSync(workRoot, { recursive: true });
    const inWorkspaceHtml = path.join(workRoot, 'page.html');
    const untouchedPng = path.join(workRoot, 'existing-photo.png');
    writeFileSync(inWorkspaceHtml, '<!doctype html><html><body>hi</body></html>');
    writeFileSync(untouchedPng, VALID_1X1_PNG);

    const vlmMock = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const artifact = ArtifactState.forTest();

    await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [message(), producingActivity(inWorkspaceHtml)],
      finalText: '已生成 `existing-photo.png`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        vlm: vlmMock,
        checkImage: async () => ({ issues: [] }),
      },
    });

    expect(vlmMock).not.toHaveBeenCalled();
    expect(artifact.renderReview?.status).toBe('skipped_boundary');
    expect(artifact.renderReview?.skippedFiles).toEqual([untouchedPng]);
  });

  it('never passes outside-workspace sourceReferenceImages from user text into checkImage', async () => {
    mkdirSync(workRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const outsideRef = path.join(outsideRoot, 'ref.png');
    const editedPng = path.join(workRoot, 'edited.png');
    writeFileSync(outsideRef, VALID_1X1_PNG);
    writeFileSync(editedPng, VALID_1X1_PNG);

    let receivedSourceRef: string | undefined = 'sentinel';
    const artifact = ArtifactState.forTest();

    await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [
        message({ content: `请在原图 ${outsideRef} 基础上局部修改并输出 edited.png` }),
        producingActivity(editedPng),
      ],
      finalText: '已生成 `edited.png`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        checkImage: async (_p, opts) => {
          receivedSourceRef = opts?.sourceReferencePath;
          return { issues: [] };
        },
        vlm: async () => JSON.stringify({ passed: true, issues: [] }),
      },
    });

    expect(receivedSourceRef).toBeUndefined();
    expect(artifact.renderReview?.status).toBe('passed');
  });

  it('B1-R2: blocks outside-workspace file read BEFORE first byte in deliverableDiskCheck & readbackFileEvidence (0 bytes read, no SHA-256, state != read)', async () => {
    mkdirSync(workRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const inWorkspaceHtml = path.join(workRoot, 'game.html');
    const outsidePng = path.join(outsideRoot, 'ppt-slide-1.png');
    const outsideSecretPng = path.join(outsideRoot, 'ppt-slide-locked.png');
    const symlinkPng = path.join(workRoot, 'escaped-shot.png');
    writeFileSync(inWorkspaceHtml, '<!doctype html><html><body><h1>MIX-04</h1></body></html>');
    writeFileSync(outsidePng, VALID_1X1_PNG);
    writeFileSync(outsideSecretPng, VALID_1X1_PNG);
    symlinkSync(outsidePng, symlinkPng);
    const outsideSha256 = createHash('sha256').update(VALID_1X1_PNG).digest('hex');

    // Direct readbackFileEvidence checks boundary before any readFileSync (absolute, .., symlink)
    const relEscape = path.relative(workRoot, outsidePng);
    for (const target of [outsidePng, relEscape, symlinkPng]) {
      const rb = readbackFileEvidence(target, workRoot, 'test');
      expect(rb.boundaryBlocked).toBe(true);
      expect(rb.evidence.freshness.state).toBe('not_run');
      expect(rb.evidence.freshness.state).not.toBe('read');
      expect(rb.evidence.freshness.digest).toBeUndefined();
      expect(rb.documentText).toBeUndefined();
    }

    // OS-level proof that 0 bytes are read: chmod 0o000 would throw EACCES if readFileSync ran
    chmodSync(outsideSecretPng, 0o000);
    try {
      const diskGate = await runDeliverableDiskCheckGate({
        workingDirectory: workRoot,
        messages: [message(), producingActivity(inWorkspaceHtml)],
        finalText: `已生成 \`${outsidePng}\` 与 \`${outsideSecretPng}\` 与 \`escaped-shot.png\`。`,
        repairsUsed: 0,
      });
      expect(diskGate.action).toBe('pass');
      const outsideRefs = diskGate.check.evidenceRefs.filter((ref) => !ref.ref.endsWith('game.html'));
      expect(outsideRefs.length).toBeGreaterThanOrEqual(2);
      for (const ref of outsideRefs) {
        expect(ref.freshness.state).toBe('not_run');
        expect(ref.freshness.state).not.toBe('read');
        expect(ref.freshness.digest).toBeUndefined();
        expect(ref.freshness.digest).not.toBe(outsideSha256);
      }

      // Full close gate (disk + visual) reproduces Codex B1-R2 probe end-to-end
      const vlmMock = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
      const checkImageMock = vi.fn(async () => ({ issues: [] }));
      const artifact = ArtifactState.forTest();
      const closeGate = await applyDeliverableCloseGates({
        workingDirectory: workRoot,
        messages: [message(), producingActivity(inWorkspaceHtml)],
        finalText: `已生成 \`${outsidePng}\`。`,
        diskRepairsUsed: 0,
        visualRepairsUsed: 0,
        artifact,
        deps: { vlm: vlmMock, checkImage: checkImageMock },
      });

      expect(closeGate.action).toBe('pass');
      expect(vlmMock).not.toHaveBeenCalled();
      expect(checkImageMock).not.toHaveBeenCalled();
      expect(artifact.renderReview?.status).toBe('skipped_boundary');
      const outsideDiskRefs = (artifact.lastDeliverableCheck?.result.evidenceRefs ?? [])
        .filter((ref) => !ref.ref.endsWith('game.html'));
      expect(outsideDiskRefs).toHaveLength(1);
      expect(outsideDiskRefs[0].freshness.state).toBe('not_run');
      expect(outsideDiskRefs[0].freshness.state).not.toBe('read');
      expect(outsideDiskRefs[0].freshness.digest).toBeUndefined();
      expect(outsideDiskRefs[0].freshness.digest).not.toBe(outsideSha256);
    } finally {
      chmodSync(outsideSecretPng, 0o644);
    }
  });
});

describe('I6 combined-delivery aggregation: never false-pass when any required file is skipped', () => {
  const VALID_1X1_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  it('HTML passed + PNG with empty VLM response must NOT return passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const pngPath = path.join(workRoot, 'poster.png');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(pngPath, VALID_1X1_PNG);

    const { result, stamp } = await runVisualCloseGate([htmlPath, pngPath], {
      checkHtml: async () => ({ issues: [], browserChecked: true }),
      checkImage: async () => ({ issues: [] }),
      vlm: async () => '',
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_no_vlm');
    expect(stamp?.status).not.toBe('passed');
    expect(stamp?.skippedFiles).toEqual([pngPath]);
    expect(stamp?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: pngPath, status: 'skipped', reason: 'skipped_no_vlm' },
    ]);
  });

  it('HTML passed + MP4 with ffprobe unavailable must NOT return passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const mp4Path = path.join(workRoot, 'clip.mp4');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(mp4Path, Buffer.from('fake-mp4-bytes'));

    const { result, stamp } = await runVisualCloseGate([htmlPath, mp4Path], {
      checkHtml: async () => ({ issues: [], browserChecked: true }),
      checkVideo: async () => ({ issues: [], framesSampled: 0, skippedReason: 'ffprobe_unavailable' }),
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('skipped_render_failed');
    expect(stamp?.status).not.toBe('passed');
    expect(stamp?.skippedFiles).toEqual([mp4Path]);
    expect(stamp?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: mp4Path, status: 'skipped', reason: 'skipped_render_failed' },
    ]);
  });

  it('returns passed only when every required file passes', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const pngPath = path.join(workRoot, 'poster.png');
    const mp4Path = path.join(workRoot, 'clip.mp4');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(pngPath, VALID_1X1_PNG);
    writeFileSync(mp4Path, Buffer.from('fake-mp4-bytes'));

    const { result, stamp } = await runVisualCloseGate([htmlPath, pngPath, mp4Path], {
      checkHtml: async () => ({ issues: [], browserChecked: true }),
      checkImage: async () => ({ issues: [] }),
      checkVideo: async () => ({
        issues: [],
        framesSampled: 4,
        metadata: { width: 640, height: 360, codec: 'h264', fps: 30, durationSec: 3, hasAudio: false },
      }),
      extractVideoFrames: async () => [],
      vlm: async () => JSON.stringify({ passed: true, issues: [] }),
    });

    expect(result.action).toBe('pass');
    expect(stamp?.status).toBe('passed');
    expect(stamp?.skippedFiles).toEqual([]);
    expect(stamp?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: pngPath, status: 'passed' },
      { file: mp4Path, status: 'passed' },
    ]);
  });

  it('failed required file dominates skipped required file', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const pngPath = path.join(workRoot, 'poster.png');
    const mp4Path = path.join(workRoot, 'clip.mp4');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(pngPath, VALID_1X1_PNG);
    writeFileSync(mp4Path, Buffer.from('fake-mp4-bytes'));

    const { result, stamp } = await runVisualCloseGate([htmlPath, pngPath, mp4Path], {
      checkHtml: async () => ({ issues: [], browserChecked: true }),
      checkImage: async () => ({ issues: [] }),
      checkVideo: async () => ({ issues: [], framesSampled: 0, skippedReason: 'ffprobe_unavailable' }),
      vlm: async () => JSON.stringify({
        passed: false,
        issues: [{ kind: 'overflow', description: '标题被裁切', severity: 'high' }],
      }),
    });

    expect(result.action).toBe('repair');
    expect(stamp?.status).toBe('failed');
    expect(stamp?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: pngPath, status: 'failed' },
      { file: mp4Path, status: 'skipped', reason: 'skipped_render_failed' },
    ]);
  });

  it('R2-I2: repair round after HTML fix preserves prior skipped_no_vlm image and NEVER flips overall status to passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const pngPath = path.join(workRoot, 'poster.png');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(pngPath, VALID_1X1_PNG);

    const artifact = ArtifactState.forTest();
    const runMessages = [message(), producingActivity(htmlPath), producingActivity(pngPath)];
    const finalText = '已生成 `game.html` 和 `poster.png`。';

    // Round 0: HTML fails deterministic check; PNG skipped (no VLM)
    const round0 = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: runMessages,
      finalText,
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        checkHtml: async () => ({
          issues: [{ file: htmlPath, page: 1, kind: 'overflow', description: '移动端横向溢出', severity: 'high' }],
          browserChecked: true,
        }),
        checkImage: async () => ({ issues: [] }),
        vlm: async () => '',
      },
    });

    expect(round0.action).toBe('repair');
    expect(artifact.renderReview?.status).toBe('failed');
    expect(artifact.renderReview?.fileResults).toEqual([
      { file: htmlPath, status: 'failed' },
      { file: pngPath, status: 'skipped', reason: 'skipped_no_vlm' },
    ]);

    // Round 1: HTML is fixed and passes; PNG was skipped in Round 0 -> overall MUST stay skipped_no_vlm
    const round1 = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: runMessages,
      finalText,
      diskRepairsUsed: 0,
      visualRepairsUsed: 1,
      artifact,
      deps: {
        checkHtml: async () => ({ issues: [], browserChecked: true }),
        checkImage: async () => ({ issues: [] }),
        vlm: async () => '',
      },
    });

    expect(round1.action).toBe('pass');
    expect(artifact.renderReview?.status).toBe('skipped_no_vlm');
    expect(artifact.renderReview?.status).not.toBe('passed');
    expect(artifact.renderReview?.skippedFiles).toEqual([pngPath]);
    expect(artifact.renderReview?.filesReviewed).toEqual(expect.arrayContaining([htmlPath, pngPath]));
    expect(artifact.renderReview?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: pngPath, status: 'skipped', reason: 'skipped_no_vlm' },
    ]);
  });

  it('R2-I2: repair round after HTML fix preserves prior skipped_render_failed video and NEVER flips overall status to passed', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'game.html');
    const mp4Path = path.join(workRoot, 'clip.mp4');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Game</h1></body></html>');
    writeFileSync(mp4Path, Buffer.from('fake-mp4-bytes'));

    const artifact = ArtifactState.forTest();
    const runMessages = [message(), producingActivity(htmlPath), producingActivity(mp4Path)];
    const finalText = '已生成 `game.html` 和 `clip.mp4`。';

    // Round 0: HTML fails; video ffprobe unavailable -> skipped_render_failed
    const round0 = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: runMessages,
      finalText,
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        checkHtml: async () => ({
          issues: [{ file: htmlPath, page: 1, kind: 'overflow', description: '标题孤字断行', severity: 'medium' }],
          browserChecked: true,
        }),
        checkVideo: async () => ({ issues: [], framesSampled: 0, skippedReason: 'ffprobe_unavailable' }),
        vlm: async () => JSON.stringify({ passed: true, issues: [] }),
      },
    });

    expect(round0.action).toBe('repair');
    expect(artifact.renderReview?.status).toBe('failed');
    expect(artifact.renderReview?.fileResults).toEqual([
      { file: htmlPath, status: 'failed' },
      { file: mp4Path, status: 'skipped', reason: 'skipped_render_failed' },
    ]);

    // Round 1: HTML fixed -> overall MUST stay skipped_render_failed and preserve clip.mp4
    const round1 = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: runMessages,
      finalText,
      diskRepairsUsed: 0,
      visualRepairsUsed: 1,
      artifact,
      deps: {
        checkHtml: async () => ({ issues: [], browserChecked: true }),
        checkVideo: async () => ({ issues: [], framesSampled: 0, skippedReason: 'ffprobe_unavailable' }),
        vlm: async () => JSON.stringify({ passed: true, issues: [] }),
      },
    });

    expect(round1.action).toBe('pass');
    expect(artifact.renderReview?.status).toBe('skipped_render_failed');
    expect(artifact.renderReview?.status).not.toBe('passed');
    expect(artifact.renderReview?.skippedFiles).toEqual([mp4Path]);
    expect(artifact.renderReview?.filesReviewed).toEqual(expect.arrayContaining([htmlPath, mp4Path]));
    expect(artifact.renderReview?.fileResults).toEqual([
      { file: htmlPath, status: 'passed' },
      { file: mp4Path, status: 'skipped', reason: 'skipped_render_failed' },
    ]);
  });
});

// 退回要求挂在请求末尾：点名的文件还没全部重新保存时照旧，全部保存过以后不再重复旧问题。
describe('deliveryRepairReminder', () => {
  const root = path.join(os.tmpdir(), `delivery-repair-reminder-${process.pid}-${Date.now()}`);
  beforeEach(() => mkdirSync(root, { recursive: true }));
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('repeats the findings until every named file was saved again, a missing file counts once it exists', async () => {
    const saved = path.join(root, 'report.md');
    writeFileSync(saved, '# 报告\n\n负责人：[待填写]\n');
    const gate = await applyDeliverableCloseGates({
      workingDirectory: root,
      messages: [message(), message({
        id: 'wrote-1', role: 'assistant', content: '',
        toolCalls: [{ id: 'write-1', name: 'Write', arguments: { file_path: saved } }],
        toolResults: [{ toolCallId: 'write-1', success: true, output: 'ok', metadata: { outputPath: saved } }],
      })],
      finalText: '已生成 `report.md` 和 `appendix.docx`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
    });
    if (gate.action !== 'repair') throw new Error('expected a repair round');
    expect(gate.files).toEqual(expect.arrayContaining([saved, path.join(root, 'appendix.docx')]));

    const reminder = deliveryRepairReminder(gate)!;
    expect(reminder()).toContain(gate.prompt);

    const later = new Date(Date.now() + 5_000);
    utimesSync(saved, later, later);
    expect(reminder()).toContain(gate.prompt);

    writeFileSync(path.join(root, 'appendix.docx'), 'x');
    expect(reminder()).not.toContain(gate.prompt);
    expect(reminder()).toContain('重新保存过');
    expect(reminder()).toContain('系统会重新检查');
  });
});
