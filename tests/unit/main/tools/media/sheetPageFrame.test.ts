// ============================================================================
// sheetPageFrame — 整表一页的表格页图补白边、小页重出（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修）
//
// 真实跑出来的成品：第 1 张表整表一页后是 741×407 的图，数字紧挨着图的最右边。看图的一方把它读成
// 「32.00……末尾的 0 像被截断」，报了 3 轮 overflow，而文件里的数字是完整的 32,000。
// 这里钉住三件事：太小的页按更高分辨率重出（有上限）、够大的页不重出、每页四周补白边；失败不丢页。
// ============================================================================
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_RENDER_REVIEW } from '../../../../../src/shared/constants/agent';
import { PDF_RENDER } from '../../../../../src/host/tools/media/ppt/constants';
import { requireSharp } from '../../../../../src/host/runtime/sharpRuntime';
import { frameSheetPages } from '../../../../../src/host/tools/media/sheetPageFrame';

type Size = { width: number; height: number };
const ROOT = path.join(os.tmpdir(), `sheet-page-frame-${process.pid}-${Date.now()}`);
const PAGES = ['page-1.jpg', 'page-2.jpg', 'page-3.jpg'].map((name) => path.join(ROOT, name));

function input(minLongSide = ARTIFACT_RENDER_REVIEW.SHEET_PAGE_MIN_LONG_SIDE_PX) {
  return {
    pages: PAGES,
    pdfPath: path.join(ROOT, 'region-summary.pdf'),
    outputDir: ROOT,
    baseName: 'page',
    minLongSide,
    maxRenderScale: ARTIFACT_RENDER_REVIEW.SHEET_PAGE_MAX_RENDER_SCALE,
    paddingRatio: ARTIFACT_RENDER_REVIEW.SHEET_PAGE_PADDING_RATIO,
  };
}

/** 假的尺寸读取与重出：每个文件有一个当前尺寸，重出时按给定分辨率换算。 */
function fakeRendering(initial: Size[], rerenderFailsFor: number[] = []) {
  const current = new Map(PAGES.map((file, index) => [file, initial[index]]));
  const rerenderPage = vi.fn(async (page: number, dpi: number) => {
    if (rerenderFailsFor.includes(page)) throw new Error('pdftoppm exited with code 99');
    const size = current.get(PAGES[page - 1])!;
    const next = { width: Math.round(size.width * dpi / PDF_RENDER.DPI), height: Math.round(size.height * dpi / PDF_RENDER.DPI) };
    current.set(PAGES[page - 1], next);
  });
  return { current, rerenderPage, sizeOf: (file: string) => current.get(file) ?? null };
}

afterEach(() => {
  if (ROOT) rmSync(ROOT, { recursive: true, force: true });
});

describe('frameSheetPages', () => {
  it('长边不够的页按更高分辨率重出（dpi 向上取整），重出后按新尺寸补边', async () => {
    // 第 1 页是真实跑出来的尺寸：741×407。
    const fake = fakeRendering([{ width: 741, height: 407 }, { width: 1813, height: 653 }]);
    const pad = vi.fn(async () => undefined);
    const pages = await frameSheetPages(input(), { ...fake, pad });
    expect(pages).toEqual(PAGES);
    expect(fake.rerenderPage.mock.calls).toEqual([[1, 284]]); // 150 × 1400 / 741 = 283.4
    // 第 1 页重出后 1403×771（长边 1403 × 3% ≈ 42）；第 2 页本来就够大（1813 × 3% ≈ 54）。
    expect(pad.mock.calls).toEqual([[PAGES[0], 42], [PAGES[1], 54]]);
  });

  it('重出的分辨率有上限：小页至多按上限倍数重出；够大的页不重出', async () => {
    const fake = fakeRendering([{ width: 300, height: 200 }, { width: 1400, height: 900 }]);
    const pad = vi.fn(async () => undefined);
    await frameSheetPages(input(), { ...fake, pad });
    expect(fake.rerenderPage.mock.calls).toEqual([[1, 450]]); // 150 × 3（1400 / 300 = 4.7 超出上限 3）
  });

  it('留白是长边的 3%，下限 16 像素、上限 96 像素', async () => {
    const fake = fakeRendering([{ width: 1400, height: 400 }, { width: 5000, height: 1400 }, { width: 1400, height: 1400 }]);
    const pad = vi.fn(async () => undefined);
    await frameSheetPages(input(), { ...fake, pad });
    expect(fake.rerenderPage).not.toHaveBeenCalled();
    expect(pad.mock.calls).toEqual([[PAGES[0], 42], [PAGES[1], 96], [PAGES[2], 42]]);
  });

  it('某一页重出失败：这一页保持原样并照常补边，其余页不受影响', async () => {
    const fake = fakeRendering([{ width: 741, height: 407 }, { width: 600, height: 400 }], [1]);
    const pad = vi.fn(async () => undefined);
    const pages = await frameSheetPages(input(), { ...fake, pad });
    expect(pages).toEqual(PAGES);
    expect(fake.rerenderPage.mock.calls.map((call) => call[0])).toEqual([1, 2]);
    expect(pad).toHaveBeenCalledTimes(2);
    expect(pad.mock.calls[0]).toEqual([PAGES[0], 22]); // 741 × 3%
  });

  it('读不出尺寸的页原样保留，其余页照常处理；补边失败时返回全部原路径', async () => {
    const fake = fakeRendering([{ width: 741, height: 407 }, { width: 1813, height: 653 }]);
    const sizeOf = (file: string): Size | null => (file === PAGES[0] ? null : fake.sizeOf(file));
    const pad = vi.fn(async () => undefined);
    expect(await frameSheetPages(input(), { sizeOf, rerenderPage: fake.rerenderPage, pad })).toEqual(PAGES);
    expect(fake.rerenderPage).not.toHaveBeenCalled();
    expect(pad.mock.calls).toEqual([[PAGES[1], 54]]);

    const failing = vi.fn(async () => { throw new Error('Sharp image runtime is unavailable.'); });
    expect(await frameSheetPages(input(), { ...fake, pad: failing })).toEqual(PAGES);
  });

  it('重出途中被取消：把取消原样抛出，不再补边', async () => {
    const controller = new AbortController();
    const pad = vi.fn(async () => undefined);
    const rerenderPage = vi.fn(async () => {
      controller.abort();
      throw new Error('The operation was aborted');
    });
    await expect(frameSheetPages({ ...input(), signal: controller.signal }, {
      sizeOf: () => ({ width: 741, height: 407 }), rerenderPage, pad,
    })).rejects.toThrow('The operation was aborted');
    expect(pad).not.toHaveBeenCalled();
  });

  it('默认实现：真实的 JPEG 读尺寸、用 sharp 给页图补上白边（原地覆盖，路径不变）', async () => {
    const sharp = requireSharp();
    mkdirSync(ROOT, { recursive: true });
    const file = PAGES[0];
    writeFileSync(file, await sharp({ create: { width: 1500, height: 900, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .jpeg({ quality: 90 }).toBuffer());
    const pages = await frameSheetPages({ ...input(), pages: [file] });
    expect(pages).toEqual([file]);
    const framed = sharp(file);
    expect(await framed.metadata()).toMatchObject({ width: 1500 + 2 * 45, height: 900 + 2 * 45, format: 'jpeg' });
    const { data, info } = await framed.raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(pixel(2, 2)).toEqual([255, 255, 255]); // 白边
    expect(pixel(info.width - 3, info.height - 3)).toEqual([255, 255, 255]);
    expect(pixel(info.width / 2, info.height / 2)).toEqual([200, 30, 30]); // 原图内容
  });
});
