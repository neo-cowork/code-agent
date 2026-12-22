// ============================================================================
// Image Deterministic Quality & Local-Edit Consistency Inspector
// ============================================================================
// Deterministic, VLM-independent checks for raster image deliverables
// (.png, .jpg, .jpeg, .webp, .gif):
//   - Magic-byte format verification (catches SVG/HTML renamed to .png, IMG-05)
//   - Header dimension & integrity parsing
//   - Transparent background / alpha channel & actual transparent pixel check
//   - All-blank / solid-color pixel check (via ffmpeg in-memory decode, 0 temp files)
//   - Local-edit consistency & flat-fill texture collapse check (NEO-010 / NEO-073)
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';
import { CONVERT_TIMEOUTS } from './ppt/constants';

type ImageQualityIssueKind =
  | 'overflow'
  | 'overlap'
  | 'cramped'
  | 'low_contrast'
  | 'template_residue'
  | 'other';

interface ImageQualityIssue {
  file: string;
  page: number;
  kind: ImageQualityIssueKind;
  description: string;
  severity: 'high' | 'medium' | 'low';
}

interface ImageHeaderInfo {
  actualFormat: 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'unknown';
  width: number;
  height: number;
  hasAlphaChannel: boolean;
}

export interface ImageQualityCheckOptions {
  requireTransparency?: boolean;
  sourceReferencePath?: string;
  signal?: AbortSignal;
}

export interface ImageQualityCheckResult {
  issues: ImageQualityIssue[];
  info?: ImageHeaderInfo;
  skippedReason?: string;
}

interface ImageRegionConsistencyResult {
  dimensionsMatch: boolean;
  overallMad: number;
  collapsedFlatTiles: number;
  unchangedTilesRatio: number;
  issues: ImageQualityIssue[];
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DECODE_W = 128;
const DECODE_H = 96;

function whichBinary(name: string): string | null {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8' }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function execFileBuffer(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, signal },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

function parsePngHeader(buf: Buffer): ImageHeaderInfo | null {
  if (buf.length < 29 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const chunkType = buf.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  // Walk top chunks to see if tRNS exists (indexed/RGB transparency)
  let hasTrns = false;
  let offset = 8;
  while (offset + 12 <= buf.length && offset < 65536) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'tRNS') {
      hasTrns = true;
      break;
    }
    if (type === 'IDAT' || type === 'IEND') break;
    offset += 12 + len;
  }
  return {
    actualFormat: 'png',
    width,
    height,
    hasAlphaChannel: colorType === 4 || colorType === 6 || hasTrns,
  };
}

function parseJpegHeader(buf: Buffer): ImageHeaderInfo | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { actualFormat: 'jpeg', width, height, hasAlphaChannel: false };
    }
    offset += segLen;
  }
  return { actualFormat: 'jpeg', width: 0, height: 0, hasAlphaChannel: false };
}

function parseGifHeader(buf: Buffer): ImageHeaderInfo | null {
  if (buf.length < 10) return null;
  const sig = buf.subarray(0, 6).toString('ascii');
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  return {
    actualFormat: 'gif',
    width: buf.readUInt16LE(6),
    height: buf.readUInt16LE(8),
    hasAlphaChannel: sig === 'GIF89a',
  };
}

function parseWebpHeader(buf: Buffer): ImageHeaderInfo | null {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null;
  }
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    const flags = buf[20];
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { actualFormat: 'webp', width, height, hasAlphaChannel: Boolean(flags & 0x10) };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    const hasAlpha = Boolean((bits >> 28) & 1);
    return { actualFormat: 'webp', width, height, hasAlphaChannel: hasAlpha };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { actualFormat: 'webp', width, height, hasAlphaChannel: false };
  }
  return { actualFormat: 'webp', width: 0, height: 0, hasAlphaChannel: false };
}

export function inspectImageHeader(buf: Buffer): ImageHeaderInfo {
  const png = parsePngHeader(buf);
  if (png) return png;
  const jpeg = parseJpegHeader(buf);
  if (jpeg) return jpeg;
  const gif = parseGifHeader(buf);
  if (gif) return gif;
  const webp = parseWebpHeader(buf);
  if (webp) return webp;
  const headText = buf.subarray(0, 512).toString('utf8').trimStart();
  if (/^(?:<\?xml[\s\S]{0,120})?<svg\b/i.test(headText)) {
    return { actualFormat: 'svg', width: 0, height: 0, hasAlphaChannel: true };
  }
  return { actualFormat: 'unknown', width: 0, height: 0, hasAlphaChannel: false };
}

type DecodeImageResult =
  | { status: 'ok'; rgba: Buffer }
  | { status: 'unavailable' }
  | { status: 'aborted' }
  | { status: 'failed'; reason: string };

function hasCompletePngStructure(buf: Buffer): boolean {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return false;
  let offset = 8;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    if (len > buf.length - offset - 12) return false;
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IHDR') sawIhdr = true;
    else if (type === 'IDAT') sawIdat = true;
    else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset += 12 + len;
  }
  return sawIhdr && sawIdat && sawIend;
}

async function decodeImageRgba(
  filePath: string,
  width: number,
  height: number,
  signal?: AbortSignal,
): Promise<DecodeImageResult> {
  if (signal?.aborted) return { status: 'aborted' };
  const ffmpeg = whichBinary('ffmpeg');
  if (!ffmpeg) return { status: 'unavailable' };
  try {
    const out = await execFileBuffer(
      ffmpeg,
      [
        '-v', 'error',
        '-i', filePath,
        '-frames:v', '1',
        '-vf', `scale=${width}:${height}`,
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        'pipe:1',
      ],
      CONVERT_TIMEOUTS.QLMANAGE,
      signal,
    );
    const expected = width * height * 4;
    if (out.length < expected) {
      return {
        status: 'failed',
        reason: `decoded RGBA frame truncated (${out.length}/${expected} bytes)`,
      };
    }
    return { status: 'ok', rgba: out.subarray(0, expected) };
  } catch (err: unknown) {
    if (signal?.aborted) return { status: 'aborted' };
    const reason = err instanceof Error ? err.message : String(err);
    return { status: 'failed', reason };
  }
}

function tileStats(rgba: Buffer, w: number, h: number, tx: number, ty: number, grid: number): {
  meanGrad: number;
  flatRatio: number;
} {
  const x0 = Math.floor((tx * w) / grid);
  const x1 = Math.floor(((tx + 1) * w) / grid);
  const y0 = Math.floor((ty * h) / grid);
  const y1 = Math.floor(((ty + 1) * h) / grid);
  let gradSum = 0;
  let flatPixels = 0;
  let count = 0;
  for (let y = y0; y < y1 - 1; y += 1) {
    for (let x = x0; x < x1 - 1; x += 1) {
      const idx = (y * w + x) * 4;
      const right = (y * w + (x + 1)) * 4;
      const down = ((y + 1) * w + x) * 4;
      const l0 = (rgba[idx] * 77 + rgba[idx + 1] * 150 + rgba[idx + 2] * 29) >> 8;
      const lr = (rgba[right] * 77 + rgba[right + 1] * 150 + rgba[right + 2] * 29) >> 8;
      const ld = (rgba[down] * 77 + rgba[down + 1] * 150 + rgba[down + 2] * 29) >> 8;
      const g = Math.abs(l0 - lr) + Math.abs(l0 - ld);
      gradSum += g;
      if (g <= 2) flatPixels += 1;
      count += 1;
    }
  }
  return {
    meanGrad: count > 0 ? gradSum / count : 0,
    flatRatio: count > 0 ? flatPixels / count : 0,
  };
}

/**
 * Compare an edited raster image against its source image for local-edit integrity:
 * detects unintended dimension mismatch and flat-fill texture collapse (NEO-073).
 */
export async function compareImageRegionConsistency(
  sourcePath: string,
  editedPath: string,
  signal?: AbortSignal,
): Promise<ImageRegionConsistencyResult | null> {
  if (!fs.existsSync(sourcePath) || !fs.existsSync(editedPath)) return null;
  const srcInfo = inspectImageHeader(fs.readFileSync(sourcePath));
  const dstInfo = inspectImageHeader(fs.readFileSync(editedPath));
  const dimensionsMatch = srcInfo.width > 0
    && srcInfo.height > 0
    && srcInfo.width === dstInfo.width
    && srcInfo.height === dstInfo.height;

  const issues: ImageQualityIssue[] = [];
  if (!dimensionsMatch && srcInfo.width > 0 && dstInfo.width > 0) {
    issues.push({
      file: editedPath,
      page: 1,
      kind: 'other',
      severity: 'medium',
      description: `局部修改后图片尺寸发生变化（原图 ${srcInfo.width}×${srcInfo.height}，改后 ${dstInfo.width}×${dstInfo.height}）`,
    });
  }

  const srcDecode = await decodeImageRgba(sourcePath, DECODE_W, DECODE_H, signal);
  const dstDecode = await decodeImageRgba(editedPath, DECODE_W, DECODE_H, signal);
  if (srcDecode.status !== 'ok' || dstDecode.status !== 'ok') {
    return {
      dimensionsMatch,
      overallMad: 0,
      collapsedFlatTiles: 0,
      unchangedTilesRatio: 0,
      issues,
    };
  }
  const srcRgba = srcDecode.rgba;
  const dstRgba = dstDecode.rgba;

  let totalDiff = 0;
  let channels = 0;
  for (let i = 0; i < srcRgba.length; i += 4) {
    totalDiff += Math.abs(srcRgba[i] - dstRgba[i])
      + Math.abs(srcRgba[i + 1] - dstRgba[i + 1])
      + Math.abs(srcRgba[i + 2] - dstRgba[i + 2]);
    channels += 3;
  }
  const overallMad = channels > 0 ? totalDiff / channels : 0;

  const grid = 4;
  let collapsedFlatTiles = 0;
  let unchangedTiles = 0;
  for (let ty = 0; ty < grid; ty += 1) {
    for (let tx = 0; tx < grid; tx += 1) {
      const x0 = Math.floor((tx * DECODE_W) / grid);
      const x1 = Math.floor(((tx + 1) * DECODE_W) / grid);
      const y0 = Math.floor((ty * DECODE_H) / grid);
      const y1 = Math.floor(((ty + 1) * DECODE_H) / grid);
      let tileDiff = 0;
      let tileCount = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const idx = (y * DECODE_W + x) * 4;
          tileDiff += Math.abs(srcRgba[idx] - dstRgba[idx])
            + Math.abs(srcRgba[idx + 1] - dstRgba[idx + 1])
            + Math.abs(srcRgba[idx + 2] - dstRgba[idx + 2]);
          tileCount += 3;
        }
      }
      const mad = tileCount > 0 ? tileDiff / tileCount : 0;
      if (mad < 3) unchangedTiles += 1;
      const srcStat = tileStats(srcRgba, DECODE_W, DECODE_H, tx, ty, grid);
      const dstStat = tileStats(dstRgba, DECODE_W, DECODE_H, tx, ty, grid);
      // Detect large texture collapse into flat painted block (NEO-073)
      if (
        mad > 28
        && srcStat.meanGrad >= 1.2
        && dstStat.meanGrad < srcStat.meanGrad * 0.35
        && dstStat.flatRatio >= 0.94
      ) {
        collapsedFlatTiles += 1;
      }
    }
  }

  if (collapsedFlatTiles >= 2) {
    issues.push({
      file: editedPath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `局部修改导致 ${collapsedFlatTiles} 个图像区域出现大面积平涂/细节丢失（局部纹理梯度骤降），请保留未修改区域原有质感与人物边缘细节`,
    });
  }

  return {
    dimensionsMatch,
    overallMad,
    collapsedFlatTiles,
    unchangedTilesRatio: unchangedTiles / (grid * grid),
    issues,
  };
}

export async function inspectImageQuality(
  filePath: string,
  options: ImageQualityCheckOptions = {},
): Promise<ImageQualityCheckResult> {
  if (!fs.existsSync(filePath)) {
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: '图片文件不存在',
      }],
    };
  }

  const buf = fs.readFileSync(filePath);
  if (buf.length === 0) {
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: '图片文件为空（0 字节）',
      }],
    };
  }

  const ext = path.extname(filePath).slice(1).toLowerCase();
  const expectedFormat = ext === 'jpg' ? 'jpeg' : ext;
  const info = inspectImageHeader(buf);
  const issues: ImageQualityIssue[] = [];

  if (info.actualFormat === 'unknown') {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `文件头不是有效的光栅图像格式（扩展名为 .${ext}）`,
    });
    return { issues, info };
  }

  if (info.actualFormat !== expectedFormat) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `图片格式与扩展名不符：文件名为 .${ext}，实际内容为 ${info.actualFormat.toUpperCase()}（请真正栅格化导出为 .${ext}，不要改后缀或以 SVG 冒充）`,
    });
    return { issues, info };
  }

  if (info.width <= 0 || info.height <= 0) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `图片尺寸无效（${info.width}×${info.height}）`,
    });
    return { issues, info };
  }

  if (info.actualFormat === 'png' && !hasCompletePngStructure(buf)) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'PNG 图片文件结构不完整或已截断（corrupt_or_unreadable_image：缺少有效 IDAT/IEND 数据块）',
    });
    return { issues, info };
  }

  if (options.requireTransparency && !info.hasAlphaChannel) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: '任务要求透明背景，但导出的图片不包含 Alpha 透明通道（请导出 RGBA 带透明背景的 PNG）',
    });
  }

  let skippedReason: string | undefined;
  const decoded = await decodeImageRgba(filePath, DECODE_W, DECODE_H, options.signal);
  if (decoded.status === 'failed') {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `图片解码失败（corrupt_or_unreadable_image）：${decoded.reason.slice(0, 140)}`,
    });
    return { issues, info };
  }
  if (decoded.status === 'unavailable') {
    skippedReason = 'ffmpeg_unavailable';
  }
  if (decoded.status === 'ok') {
    const { rgba } = decoded;
    let minLuma = 255;
    let maxLuma = 0;
    let minAlpha = 255;
    let maxAlpha = 0;
    let fullyTransparentPixels = 0;
    let semiTransparentPixels = 0;
    const totalPixels = DECODE_W * DECODE_H;

    for (let i = 0; i + 3 < rgba.length; i += 4) {
      const a = rgba[i + 3];
      if (a < minAlpha) minAlpha = a;
      if (a > maxAlpha) maxAlpha = a;
      if (a === 0) {
        fullyTransparentPixels += 1;
      } else {
        if (a < 255) semiTransparentPixels += 1;
        const luma = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
        if (luma < minLuma) minLuma = luma;
        if (luma > maxLuma) maxLuma = luma;
      }
    }

    const hasAnyTransparency = fullyTransparentPixels > 0 || semiTransparentPixels > 0;
    if (fullyTransparentPixels === totalPixels) {
      issues.push({
        file: filePath,
        page: 1,
        kind: 'low_contrast',
        severity: 'high',
        description: '图片全部像素完全透明，没有可见主体内容',
      });
    } else if (maxLuma - minLuma < 8 && fullyTransparentPixels === 0 && maxAlpha - minAlpha < 8) {
      issues.push({
        file: filePath,
        page: 1,
        kind: 'low_contrast',
        severity: 'high',
        description: '图片整体为纯色空白（亮度极差 < 8），未绘制有效画面',
      });
    } else if (options.requireTransparency && info.hasAlphaChannel && !hasAnyTransparency) {
      issues.push({
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: '任务要求透明背景，但图片虽带 Alpha 通道却无任何透明像素（背景仍为不透明实底）',
      });
    }
  }

  if (options.sourceReferencePath && options.sourceReferencePath !== filePath) {
    const consistency = await compareImageRegionConsistency(
      options.sourceReferencePath,
      filePath,
      options.signal,
    );
    if (consistency) {
      issues.push(...consistency.issues);
    }
  }

  return skippedReason ? { issues, info, skippedReason } : { issues, info };
}
