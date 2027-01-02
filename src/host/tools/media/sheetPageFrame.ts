// ============================================================================
// 整表一页的表格页图：留白与清晰度
//
// LibreOffice 的 SinglePageSheets 按内容裁边：图里四周没有留白，行列不多的小表出来只有七八百像素宽。
// 看图的一方读到的是「最右一列的数字贴着图边、像被截断」「字太小看不清」，而表格本身没有问题
// （真实跑出来的成品逐个核对过：数字完整，只是紧挨着表格边线）。
// 这里给每页补上白边；长边不够的页按更高分辨率重出一次（PDF 是矢量，重出比放大清晰）。
// 补不上白边时图照原样交给看图的一方，并记下原因。
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { createLogger } from '../../services/infra/logger';
import { loadSharp } from '../../runtime/sharpRuntime';
import { CONVERT_TIMEOUTS, PDF_RENDER } from './ppt/constants';
import { resolvePdftoppm } from './officeRaster';

const logger = createLogger('SheetPageFrame');

export interface SheetPageFrameInput {
  pages: readonly string[];
  pdfPath: string;
  outputDir: string;
  baseName: string;
  /** 图的长边不到这个像素数的页，按更高分辨率重出。 */
  minLongSide: number;
  /** 重出的分辨率至多是首轮的这个倍数。 */
  maxRenderScale: number;
  /** 四周留白占长边的比例。 */
  paddingRatio: number;
  signal?: AbortSignal;
}

export interface SheetPageFrameDeps {
  /** 读一张 JPEG 的尺寸；读不出返回 null。 */
  sizeOf: (file: string) => { width: number; height: number } | null;
  /** 按给定分辨率重出某一页，覆盖原文件；没有可用的渲染器时为 undefined。 */
  rerenderPage?: (page: number, dpi: number) => Promise<void>;
  /** 四周补白边，覆盖原文件。 */
  pad: (file: string, padding: number) => Promise<void>;
}

type Size = { width: number; height: number };

/** 从 JPEG 的 SOF 段读尺寸：`FF C0..CF`（不含 C4、C8、CC）后第 5–8 字节是高、宽。 */
function jpegSize(file: string): Size | null {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xFF) { at += 1; continue; }
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

function defaultDeps(input: SheetPageFrameInput): SheetPageFrameDeps {
  const pdftoppm = resolvePdftoppm();
  return {
    sizeOf: jpegSize,
    rerenderPage: pdftoppm
      ? async (page, dpi) => {
        await new Promise<void>((resolve, reject) => {
          execFile(pdftoppm, [
            '-jpeg', '-jpegopt', `quality=${PDF_RENDER.QUALITY}`, '-r', String(dpi), '-f', String(page), '-l', String(page),
            input.pdfPath, path.join(input.outputDir, input.baseName),
          ], { timeout: CONVERT_TIMEOUTS.PDFTOPPM, encoding: 'utf8', signal: input.signal }, (error) => (error ? reject(error) : resolve()));
        });
      }
      : undefined,
    pad: async (file, padding) => {
      const loaded = loadSharp();
      if (!loaded.ok || !loaded.sharp) throw new Error(loaded.error ?? 'Sharp image runtime is unavailable.');
      const image = await loaded.sharp(file)
        .extend({
          top: padding, bottom: padding, left: padding, right: padding,
          background: { r: 255, g: 255, b: 255, alpha: 1 },
        })
        .jpeg({ quality: PDF_RENDER.QUALITY })
        .toBuffer();
      fs.writeFileSync(file, image);
    },
  };
}

const longSide = (size: Size): number => Math.max(size.width, size.height);

/**
 * 给整表一页的页图补白边，并把太小的页重出清楚。页图路径不变（原地覆盖），返回同一组路径。
 * 重出或补边失败的页保持原样，其余页照常处理。
 */
export async function frameSheetPages(
  input: SheetPageFrameInput,
  overrides: Partial<SheetPageFrameDeps> = {},
): Promise<readonly string[]> {
  const defaults = defaultDeps(input);
  const deps: SheetPageFrameDeps = {
    sizeOf: overrides.sizeOf ?? defaults.sizeOf,
    rerenderPage: overrides.rerenderPage === undefined ? defaults.rerenderPage : overrides.rerenderPage,
    pad: overrides.pad ?? defaults.pad,
  };
  const sizes = input.pages.map((file) => deps.sizeOf(file));
  if (deps.rerenderPage) {
    for (let index = 0; index < input.pages.length; index += 1) {
      input.signal?.throwIfAborted?.();
      const size = sizes[index];
      if (!size || longSide(size) >= input.minLongSide) continue;
      const scale = Math.min(input.maxRenderScale, input.minLongSide / longSide(size));
      const dpi = Math.ceil(PDF_RENDER.DPI * scale);
      try {
        await deps.rerenderPage(index + 1, dpi);
      } catch (error) {
        if (input.signal?.aborted) throw error;
        logger.warn('sheet page kept at the first resolution; rerender failed', {
          page: index + 1, reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      sizes[index] = deps.sizeOf(input.pages[index]) ?? size;
    }
  }
  try {
    for (let index = 0; index < input.pages.length; index += 1) {
      input.signal?.throwIfAborted?.();
      const size = sizes[index];
      if (!size) continue;
      const padding = Math.max(16, Math.min(96, Math.round(longSide(size) * input.paddingRatio)));
      await deps.pad(input.pages[index], padding);
    }
  } catch (error) {
    if (input.signal?.aborted) throw error;
    logger.warn('sheet pages reviewed without margins; framing failed', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  return input.pages;
}
