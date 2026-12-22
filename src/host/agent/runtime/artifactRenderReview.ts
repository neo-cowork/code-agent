// ============================================================================
// Artifact Render Review — docx/pdf/xlsx 交付前渲染审查
//
// 接入点选 deliverableDiskCheck 的有界补轮（messageProcessor 落库前）：
// turnOutcomeStamp 是收尾侧账、不能回喂模型，修 3 轮必须走补轮闸。
// LibreOffice / VLM / 栅格化工具链不可用时跳过审查并盖「未做视觉验证」，
// 不把 skipped 当成通过，也不把基础设施失败当成版面问题去补轮。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { ARTIFACT_RENDER_REVIEW } from '../../../shared/constants/agent';
import type { Message } from '../../../shared/contract';
import type { ContextInjectionSource } from '../../../shared/contract/contextView';
import { createLogger } from '../../services/infra/logger';
import {
  isLibreOfficeAvailable,
  convertOfficeToPdf,
  rasterizePdfToImages,
} from '../../tools/media/officeRaster';
import { inspectPptxQuality } from '../../tools/media/ppt/ooxmlInspector';
import { inspectHtmlQuality, type HtmlQualityCheckResult } from '../../tools/media/htmlQualityCheck';
import {
  inspectVideoQuality,
  extractVideoReviewFrames,
  type VideoQualityCheckResult,
} from '../../tools/media/videoQualityCheck';
import {
  inspectImageQuality,
  type ImageQualityCheckOptions,
  type ImageQualityCheckResult,
} from '../../tools/media/imageQualityCheck';
import {
  collectDeliverableClaims,
  runDeliverableDiskCheckGate,
  type DeliverableClaim,
  type DeliverableDiskCheckResult,
  type DeliverableMissing,
} from './deliverableDiskCheck';
import type { ArtifactRenderReviewStamp, DeclaredDeliverables } from './artifactState';

const logger = createLogger('ArtifactRenderReview');

const OFFICE_RENDERABLE = new Set<string>([
  ...ARTIFACT_RENDER_REVIEW.RENDERABLE_EXTENSIONS,
  'pptx',
]);
const HTML_EXTENSIONS = new Set<string>(['html', 'htm']);
const RASTER_IMAGE_EXTENSIONS = new Set<string>(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const VIDEO_EXTENSIONS = new Set<string>(['mp4', 'mov', 'webm']);
const REVIEWABLE_EXTENSIONS = new Set<string>([
  ...OFFICE_RENDERABLE,
  ...HTML_EXTENSIONS,
  ...RASTER_IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
]);

const SKIPPED_STATUSES: ReadonlySet<ArtifactRenderReviewStatus> = new Set([
  'skipped_no_libreoffice',
  'skipped_no_vlm',
  'skipped_render_failed',
]);

type ArtifactRenderIssueKind =
  | 'overflow'
  | 'overlap'
  | 'cramped'
  | 'low_contrast'
  | 'template_residue'
  | 'other';

type ArtifactRenderIssue = {
  file: string;
  page: number;
  kind: ArtifactRenderIssueKind;
  description: string;
  severity: 'high' | 'medium' | 'low';
};

type ArtifactRenderReviewStatus = ArtifactRenderReviewStamp['status'];

type ArtifactRenderVlm = (prompt: string, imagePath: string) => Promise<string>;

const ISSUE_KINDS: ArtifactRenderIssueKind[] = [
  'overflow', 'overlap', 'cramped', 'low_contrast', 'template_residue', 'other',
];

function extensionOf(filePath: string): string {
  return path.extname(filePath).slice(1).toLowerCase();
}

function isRenderableClaim(claim: DeliverableClaim): boolean {
  return REVIEWABLE_EXTENSIONS.has(extensionOf(claim.resolved));
}

export function formatVisualReviewProblems(stamp: ArtifactRenderReviewStamp): string[] {
  if (SKIPPED_STATUSES.has(stamp.status)) {
    return ['VISUAL_REVIEW_SKIPPED: 未做视觉验证'];
  }
  return stamp.issues.map((issue) =>
    `VISUAL_REVIEW_ISSUE: ${issue.file} p.${issue.page} ${issue.kind}: ${issue.description}`);
}

function needsRevision(issues: readonly ArtifactRenderIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'high' || issue.severity === 'medium');
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String(error.name) : '';
  const code = 'code' in error ? error.code : undefined;
  return name === 'AbortError' || code === 'ABORT_ERR';
}

function isUsableAbortSignal(signal: unknown): signal is AbortSignal {
  return Boolean(
    signal
    && typeof signal === 'object'
    && 'aborted' in signal
    && typeof (signal as AbortSignal).addEventListener === 'function',
  );
}

function abortError(): Error {
  const error = new Error('visual review aborted');
  error.name = 'AbortError';
  return error;
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

function pageReviewPrompt(pageNumber: number, kind: string): string {
  if (RASTER_IMAGE_EXTENSIONS.has(kind)) {
    return `你是视觉设计审查员。请看这张「${kind}」成品图，按顺序检查，只报告看得到的明显问题：
1. overflow：主体、人物或文字被裁切出画、边缘残缺
2. overlap：文字与图形/主体重叠遮挡、局部修改后出现人物断肢或背景碎片/大面积平涂
3. cramped：版面挤压、留白失衡
4. low_contrast：文字与背景对比过低、难以阅读
5. template_residue：虚构无效二维码/占位框/水印残留

只返回 JSON，不要其他文字：
{"passed": true, "issues": []}
或
{"passed": false, "issues": [{"kind": "low_contrast", "description": "用你看见的具体内容写，不要照抄本说明", "severity": "high"}]}
kind 只能是 overflow | overlap | cramped | low_contrast | template_residue
severity: high（影响阅读或主体破损）| medium（明显难看）| low（微调）`;
  }
  if (VIDEO_EXTENSIONS.has(kind)) {
    return `你是视频画面审查员。请看这条「${kind}」视频的第 ${pageNumber} 张抽检关键帧，只报告清晰可见的严重画面缺陷（不要因动态模糊或小字识别不全误判失败）：
1. overflow：字幕或标题明显出画被裁切
2. overlap：字幕遮挡主体、画面元素严重错位
3. low_contrast：画面黑屏/白屏/文字与背景无法分辨
4. template_residue：中文缺字方块(□/tofu)或占位文本残留

只返回 JSON，不要其他文字：
{"passed": true, "issues": []}
或
{"passed": false, "issues": [{"kind": "overlap", "description": "用你看见的具体内容写", "severity": "high"}]}
kind 只能是 overflow | overlap | cramped | low_contrast | template_residue
severity: high（严重影响观看）| medium（明显缺陷）| low（微调）`;
  }
  return `你是文档版面审查员。请看这张「${kind}」第 ${pageNumber} 页的渲染图。按这个顺序检查，只报告看得到的问题：
1. overflow：文字溢出或被截断、表格出页被裁切
2. overlap：元素重叠、碰撞、互相遮挡（包括装饰图形遮住正文）
3. cramped：间距挤压、分布不均、挤成一团
4. low_contrast：文字与背景对比过低、难以阅读
5. template_residue：模板装饰/占位框/示例水印/中文缺字方块(□)残留

只返回 JSON，不要其他文字：
{"passed": true, "issues": []}
或
{"passed": false, "issues": [{"kind": "overflow", "description": "用你看见的具体内容写，不要照抄本说明", "severity": "high"}]}
kind 只能是 overflow | overlap | cramped | low_contrast | template_residue
severity: high（影响阅读）| medium（明显难看）| low（微调）
没有问题就把 passed 设为 true、issues 为空数组。description 必须描述这张图里实际看见的内容。`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseIssueKind(value: unknown): ArtifactRenderIssueKind {
  return typeof value === 'string' && ISSUE_KINDS.includes(value as ArtifactRenderIssueKind)
    ? value as ArtifactRenderIssueKind
    : 'other';
}

function parseSeverity(value: unknown): ArtifactRenderIssue['severity'] {
  return value === 'high' || value === 'low' || value === 'medium' ? value : 'medium';
}

function parsePageReview(text: string): { parsed: boolean; issues: Array<Omit<ArtifactRenderIssue, 'file' | 'page'>> } {
  const tryParse = (raw: string): unknown => {
    try { return JSON.parse(raw) as unknown; } catch { return undefined; }
  };
  let parsed: unknown = tryParse(text);
  if (parsed === undefined) {
    const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (fenced) parsed = tryParse(fenced[1]);
  }
  if (parsed === undefined) {
    const brace = text.match(/\{[\s\S]*\}/);
    if (brace) parsed = tryParse(brace[0]);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.issues)) {
    return { parsed: false, issues: [] };
  }
  return {
    parsed: true,
    issues: parsed.issues.filter(isRecord).map((issue) => ({
      kind: parseIssueKind(issue.kind),
      description: String(issue.description || ''),
      severity: parseSeverity(issue.severity),
    })),
  };
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

async function defaultVlm(prompt: string, imagePath: string): Promise<string> {
  const { analyzeImageWithVision } = await import('../../services/desktop/visionAnalysisService');
  const analysis = await analyzeImageWithVision({
    imagePath,
    prompt,
    source: 'artifact-render-review',
  });
  return analysis ?? '';
}

function sheetHasExcelJsVisuals(worksheet: ExcelJS.Worksheet): boolean | 'unknown' {
  try {
    if (worksheet.getImages().length > 0) return true;
    const backgroundId = worksheet.getBackgroundImageId();
    if (typeof backgroundId === 'string' && backgroundId.length > 0) return true;
    const media = worksheet.model?.media;
    if (Array.isArray(media) && media.length > 0) return true;
    return false;
  } catch {
    return 'unknown';
  }
}

async function sheetHasDrawingOrChart(filePath: string, worksheet: ExcelJS.Worksheet): Promise<boolean | 'unknown'> {
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    const rels = zip.file(`xl/worksheets/_rels/sheet${worksheet.id}.xml.rels`);
    if (!rels) return false;
    const xml = await rels.async('string');
    return /(?:drawings|charts)\//i.test(xml);
  } catch {
    return 'unknown';
  }
}

async function checkXlsxStructure(filePath: string): Promise<ArtifactRenderIssue[]> {
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    if (workbook.worksheets.length === 0) {
      return [{ file: filePath, page: 1, kind: 'overflow', description: '工作簿没有工作表', severity: 'high' }];
    }
    const issues: ArtifactRenderIssue[] = [];
    for (const worksheet of workbook.worksheets) {
      const rows = worksheet.actualRowCount || worksheet.rowCount || 0;
      const cols = worksheet.actualColumnCount || worksheet.columnCount || 0;
      if (rows !== 0 && cols !== 0) continue;
      const excelVisuals = sheetHasExcelJsVisuals(worksheet);
      if (excelVisuals !== false) continue;
      const drawings = await sheetHasDrawingOrChart(filePath, worksheet);
      if (drawings !== false) continue;
      issues.push({
        file: filePath,
        page: 1,
        kind: 'overflow',
        description: `工作表「${worksheet.name}」行列维度为零（空表）`,
        severity: 'high',
      });
    }
    return issues;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return [{ file: filePath, page: 1, kind: 'overflow', description: `xlsx 无法打开: ${message}`, severity: 'high' }];
  }
}

async function rasterizeDeliverable(
  filePath: string,
  screenshotDir: string,
  signal?: AbortSignal,
): Promise<string[]> {
  signal?.throwIfAborted?.();
  const ext = extensionOf(filePath);
  const baseName = path.basename(filePath, path.extname(filePath));
  const pdfPath = ext === 'pdf'
    ? filePath
    : await convertOfficeToPdf(filePath, path.join(screenshotDir, '_pdf'), signal);
  return rasterizePdfToImages(pdfPath, screenshotDir, baseName, {
    maxPages: ARTIFACT_RENDER_REVIEW.MAX_PAGES,
    signal,
  });
}

export type ArtifactRenderReviewDeps = {
  vlm?: ArtifactRenderVlm;
  libreOfficeAvailable?: () => boolean;
  rasterize?: (filePath: string, screenshotDir: string, signal?: AbortSignal) => Promise<string[]>;
  checkXlsx?: (filePath: string) => Promise<ArtifactRenderIssue[]>;
  checkPptx?: (filePath: string) => Promise<ArtifactRenderIssue[]>;
  checkHtml?: (filePath: string) => Promise<HtmlQualityCheckResult>;
  checkImage?: (filePath: string, options?: ImageQualityCheckOptions) => Promise<ImageQualityCheckResult>;
  checkVideo?: (filePath: string, options?: { signal?: AbortSignal }) => Promise<VideoQualityCheckResult>;
  extractVideoFrames?: (filePath: string, outDir: string, durationSec: number, signal?: AbortSignal) => Promise<string[]>;
  abortSignal?: AbortSignal;
  vlmCallsUsed?: number;
};

type ReviewContextHints = {
  requireTransparency?: boolean;
  sourceReferenceImages?: readonly string[];
};

function extractUserIntentHints(
  messages: readonly Message[],
  workingDirectory: string,
): ReviewContextHints {
  const userTexts = messages
    .filter((m) => m.role === 'user' && typeof m.content === 'string')
    .map((m) => String(m.content));
  const latestUserText = userTexts[userTexts.length - 1] ?? '';
  const allUserText = userTexts.join('\n');

  const requireTransparency = /透明背景|去背|抠图|transparent\s+background|alpha\s+channel/i.test(latestUserText);
  const sourceReferenceImages: string[] = [];
  const isLocalEditIntent = /修改|改稿|局部|保留|原图|原有|在.*基础上|replace|edit|modify|preserve/i.test(allUserText);
  if (isLocalEditIntent) {
    const imgRefRe = /(?:^|[\s"'`（(])((?:[A-Za-z0-9_.\-/~]+)\.(?:png|jpe?g|webp))(?=$|[\s"'`）),，。;；])/gi;
    for (const match of allUserText.matchAll(imgRefRe)) {
      const raw = match[1];
      if (!raw || raw.includes('://')) continue;
      const candidate = path.isAbsolute(raw) ? raw : path.resolve(workingDirectory, raw);
      if (isRegularFile(candidate) && !sourceReferenceImages.includes(candidate)) {
        sourceReferenceImages.push(candidate);
      }
    }
  }
  return { requireTransparency, sourceReferenceImages };
}

function stampOf(
  status: ArtifactRenderReviewStatus,
  issues: ArtifactRenderIssue[],
  filesReviewed: string[],
  vlmCallsUsed: number,
): ArtifactRenderReviewStamp {
  return { status, issues, filesReviewed, vlmCallsUsed };
}

async function reviewRenderableDeliverables(
  files: readonly string[],
  deps: ArtifactRenderReviewDeps = {},
  hints: ReviewContextHints = {},
): Promise<ArtifactRenderReviewStamp> {
  const existingFiles = files.filter(isRegularFile);
  const priorCalls = deps.vlmCallsUsed ?? 0;
  if (existingFiles.length === 0) {
    return stampOf('not_applicable', [], [], priorCalls);
  }

  const abortSignal = isUsableAbortSignal(deps.abortSignal) ? deps.abortSignal : undefined;
  const libreOfficeAvailable = deps.libreOfficeAvailable ?? isLibreOfficeAvailable;
  const vlm = deps.vlm ?? defaultVlm;
  const rasterize = deps.rasterize ?? rasterizeDeliverable;
  const checkXlsx = deps.checkXlsx ?? checkXlsxStructure;
  const checkPptx = deps.checkPptx ?? inspectPptxQuality;
  const checkHtml = deps.checkHtml ?? ((p: string) => inspectHtmlQuality(p));
  const checkImage = deps.checkImage ?? inspectImageQuality;
  const checkVideo = deps.checkVideo ?? inspectVideoQuality;
  const extractVideoFrames = deps.extractVideoFrames ?? extractVideoReviewFrames;

  const issues: ArtifactRenderIssue[] = [];
  const filesReviewed: string[] = [];
  const videoDurations = new Map<string, number>();
  let vlmCalls = 0;
  let vlmResponded = false;
  let deterministicPassed = false;
  let renderFailed = false;
  let skippedNoOffice = false;
  let aborted = false;
  const turnBudget = ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_TURN;
  const deliveryBudget = ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_DELIVERY;

  const remainingTurn = (): number => Math.max(0, turnBudget - priorCalls - vlmCalls);
  const remainingDelivery = (): number => Math.max(0, deliveryBudget - vlmCalls);

  // Phase 1: Deterministic structural / geometric / DOM / pixel checks FIRST.
  // These catch real defects (NEO-069, NEO-085, NEO-059, NEO-075, NEO-011/012,
  // NEO-013, NEO-073) even when LibreOffice or VLM is unavailable.
  for (const filePath of existingFiles) {
    if (abortSignal?.aborted) {
      aborted = true;
      break;
    }
    const ext = extensionOf(filePath);
    if (ext === 'xlsx') {
      issues.push(...await checkXlsx(filePath));
    } else if (ext === 'pptx') {
      issues.push(...await checkPptx(filePath));
    } else if (HTML_EXTENSIONS.has(ext)) {
      const htmlRes = await checkHtml(filePath);
      issues.push(...htmlRes.issues);
      if (htmlRes.browserChecked) {
        filesReviewed.push(filePath);
        if (!needsRevision(htmlRes.issues)) deterministicPassed = true;
      } else if (!needsRevision(htmlRes.issues)) {
        renderFailed = true;
      }
    } else if (RASTER_IMAGE_EXTENSIONS.has(ext)) {
      const sourceRef = hints.sourceReferenceImages?.find((ref) => ref !== filePath);
      const imgRes = await checkImage(filePath, {
        requireTransparency: hints.requireTransparency,
        sourceReferencePath: sourceRef,
        signal: abortSignal,
      });
      issues.push(...imgRes.issues);
    } else if (VIDEO_EXTENSIONS.has(ext)) {
      const vidRes = await checkVideo(filePath, { signal: abortSignal });
      issues.push(...vidRes.issues);
      if (vidRes.metadata) {
        videoDurations.set(filePath, vidRes.metadata.durationSec);
      }
      if (vidRes.framesSampled > 0 && !needsRevision(vidRes.issues)) {
        filesReviewed.push(filePath);
        deterministicPassed = true;
      } else if (vidRes.skippedReason && !needsRevision(vidRes.issues)) {
        renderFailed = true;
      }
    }
  }

  // If deterministic checks already found blocking issues, return failed immediately
  // so bounded auto-repair runs even without LibreOffice/VLM (zero wasted VLM calls).
  if (needsRevision(issues)) {
    for (const f of existingFiles) {
      if (!filesReviewed.includes(f)) filesReviewed.push(f);
    }
    return stampOf('failed', issues, filesReviewed, priorCalls);
  }

  // Phase 2: Optional rasterize + VLM visual review for office/pdf/image/video files.
  const officeFiles = existingFiles.filter((f) => OFFICE_RENDERABLE.has(extensionOf(f)));
  const needsLibreOffice = officeFiles.some((f) => extensionOf(f) !== 'pdf');
  const hasLibreOffice = !needsLibreOffice || libreOfficeAvailable();
  if (needsLibreOffice && !hasLibreOffice) {
    logger.warn('LibreOffice not available, skipping office visual review');
    skippedNoOffice = true;
  }

  const runVlmOnImage = async (filePath: string, imagePath: string, pageNumber: number, kind: string): Promise<boolean> => {
    if (abortSignal?.aborted) {
      aborted = true;
      return false;
    }
    if (remainingTurn() <= 0 || remainingDelivery() <= 0) return false;
    vlmCalls += 1;
    const response = abortSignal
      ? await Promise.race([
        vlm(pageReviewPrompt(pageNumber, kind), imagePath),
        waitForAbort(abortSignal),
      ])
      : await vlm(pageReviewPrompt(pageNumber, kind), imagePath);
    if (!response.trim()) return true;
    const parsed = parsePageReview(response);
    if (!parsed.parsed) return true;
    vlmResponded = true;
    for (const issue of parsed.issues) {
      issues.push({ ...issue, file: filePath, page: pageNumber });
    }
    return true;
  };

  fileLoop: for (const filePath of existingFiles) {
    if (abortSignal?.aborted) {
      aborted = true;
      break;
    }
    const ext = extensionOf(filePath);
    if (HTML_EXTENSIONS.has(ext)) continue;

    if (OFFICE_RENDERABLE.has(ext)) {
      if (ext !== 'pdf' && !hasLibreOffice) continue;
      const screenshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-render-review-'));
      try {
        const pages = await rasterize(filePath, screenshotDir, abortSignal);
        if (!filesReviewed.includes(filePath)) filesReviewed.push(filePath);
        for (let index = 0; index < pages.length; index += 1) {
          const keepGoing = await runVlmOnImage(filePath, pages[index], index + 1, ext);
          if (!keepGoing) break fileLoop;
        }
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) {
          aborted = true;
          break;
        }
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`visual review rasterize failed: ${message}`);
        renderFailed = true;
      } finally {
        fs.rmSync(screenshotDir, { recursive: true, force: true });
      }
    } else if (RASTER_IMAGE_EXTENSIONS.has(ext)) {
      try {
        if (!filesReviewed.includes(filePath)) filesReviewed.push(filePath);
        await runVlmOnImage(filePath, filePath, 1, ext);
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) {
          aborted = true;
          break;
        }
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`image visual review failed: ${message}`);
      }
    } else if (VIDEO_EXTENSIONS.has(ext)) {
      const duration = videoDurations.get(filePath) ?? 0;
      if (duration <= 0 || remainingTurn() <= 0 || remainingDelivery() <= 0) continue;
      const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-render-review-'));
      try {
        const frames = await extractVideoFrames(filePath, frameDir, duration, abortSignal);
        for (let index = 0; index < frames.length; index += 1) {
          const keepGoing = await runVlmOnImage(filePath, frames[index], index + 1, ext);
          if (!keepGoing) break fileLoop;
        }
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) {
          aborted = true;
          break;
        }
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`video keyframe visual review failed: ${message}`);
      } finally {
        fs.rmSync(frameDir, { recursive: true, force: true });
      }
    }
    if (remainingTurn() <= 0 || remainingDelivery() <= 0) break;
  }

  const used = priorCalls + vlmCalls;
  if (needsRevision(issues)) {
    return stampOf('failed', issues, filesReviewed, used);
  }
  if (skippedNoOffice && !vlmResponded && !deterministicPassed) {
    return stampOf('skipped_no_libreoffice', [], filesReviewed, used);
  }
  if (aborted && !vlmResponded && !deterministicPassed) {
    return stampOf(renderFailed ? 'skipped_render_failed' : 'skipped_no_vlm', [], filesReviewed, used);
  }
  if (renderFailed && !vlmResponded && !deterministicPassed) {
    return stampOf('skipped_render_failed', [], filesReviewed, used);
  }
  if (filesReviewed.length > 0 && vlmCalls > 0 && !vlmResponded && !deterministicPassed) {
    logger.warn('VLM returned empty responses, skipping visual verification');
    return stampOf('skipped_no_vlm', issues, filesReviewed, used);
  }
  return stampOf('passed', issues, filesReviewed, used);
}

function buildVisualRepairPrompt(issues: readonly ArtifactRenderIssue[]): string {
  const lines = issues.map((issue, index) =>
    `${index + 1}. \`${issue.file}\` 第 ${issue.page} 页 [${issue.kind}/${issue.severity}]：${issue.description}`);
  return [
    '<artifact-render-review>',
    '交付物视觉审查未通过。请按页修复下面的版面问题，然后重新收尾：',
    ...lines,
    '优先处理溢出/截断，再处理重叠、挤压、低对比、模板残留。',
    '修完后不要在问题仍在的情况下再次声称已交付。',
    '</artifact-render-review>',
  ].join('\n');
}

function appendVisualFailureNote(content: string, issues: readonly ArtifactRenderIssue[]): string {
  const lines = issues.map((issue) =>
    `- ${path.basename(issue.file)} 第 ${issue.page} 页：${issue.description}（${issue.kind}）`);
  return [
    content,
    '',
    '---',
    '⚠️ 视觉审查未通过（已修 3 轮仍在）。本轮不标记为已验证。要继续的话请告诉我方向（例如：缩小字号 / 拆表 / 加宽页边）。',
    ...lines,
  ].join('\n');
}

type ArtifactRenderReviewGateResult =
  | { action: 'pass'; content: string; stamp: ArtifactRenderReviewStamp }
  | { action: 'repair'; prompt: string; stamp: ArtifactRenderReviewStamp };

function uniquePaths(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

async function runArtifactRenderReviewGate(input: {
  workingDirectory: string;
  messages: readonly Message[];
  declaredDeliverables?: DeclaredDeliverables;
  finalText: string;
  repairsUsed: number;
  nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
  previousStamp?: ArtifactRenderReviewStamp;
  abortSignal?: AbortSignal;
  deps?: ArtifactRenderReviewDeps;
}): Promise<ArtifactRenderReviewGateResult> {
  const claims = collectDeliverableClaims({
    messages: input.messages,
    workingDirectory: input.workingDirectory,
    declaredDeliverables: input.declaredDeliverables,
    finalText: input.finalText,
    nudgeManager: input.nudgeManager,
  }).filter((claim) => claim.source !== 'written' && isRenderableClaim(claim));

  const claimedFiles = claims.map((claim) => claim.resolved);
  const previousIssues = input.repairsUsed > 0 ? (input.previousStamp?.issues ?? []) : [];
  const files = previousIssues.length > 0
    ? uniquePaths(previousIssues.map((issue) => issue.file))
    : claimedFiles;

  const priorCalls = input.previousStamp?.vlmCallsUsed ?? input.deps?.vlmCallsUsed ?? 0;
  const abortSignal = isUsableAbortSignal(input.abortSignal)
    ? input.abortSignal
    : input.deps?.abortSignal;
  const hints = extractUserIntentHints(input.messages, input.workingDirectory);
  const stamp = await reviewRenderableDeliverables(files, {
    ...input.deps,
    abortSignal,
    vlmCallsUsed: priorCalls,
  }, hints);

  if (abortSignal?.aborted) {
    return { action: 'pass', content: input.finalText, stamp };
  }
  if (stamp.status === 'not_applicable' || SKIPPED_STATUSES.has(stamp.status) || stamp.status === 'passed') {
    return { action: 'pass', content: input.finalText, stamp };
  }

  const blocking = stamp.issues.filter((issue) => needsRevision([issue]));
  if (blocking.length === 0) {
    return { action: 'pass', content: input.finalText, stamp };
  }
  const deterministicOnly = (stamp.vlmCallsUsed ?? priorCalls) === priorCalls;
  const budgetLeft = deterministicOnly || (stamp.vlmCallsUsed ?? 0) < ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_TURN;
  if (input.repairsUsed < ARTIFACT_RENDER_REVIEW.MAX_REPAIR_ROUNDS && budgetLeft) {
    return { action: 'repair', prompt: buildVisualRepairPrompt(blocking), stamp };
  }
  return { action: 'pass', content: appendVisualFailureNote(input.finalText, blocking), stamp };
}

/** 落盘核对补轮日志明细：每条缺漏的 kind + path，placeholder 附首个命中定位与片段（≤60 字）。 */
type DeliverableRepairLogItem = {
  kind: DeliverableMissing['kind'];
  path: string;
  location?: string;
  fragment?: string;
};

export type DeliverableCloseGateResult =
  | { action: 'pass'; content: string; exhaustedContentFindings?: DeliverableMissing[]; otherMissing?: DeliverableMissing[] }
  | {
    action: 'repair';
    kind: 'disk' | 'visual';
    prompt: string;
    tag: ContextInjectionSource;
    logMessage: string;
    missing?: string[];
    items?: readonly DeliverableRepairLogItem[];
  };

/** 落盘核对之后接渲染审查。messageProcessor 只调这一处，避免两套补轮分叉。 */
export async function applyDeliverableCloseGates(input: {
  workingDirectory: string;
  messages: readonly Message[];
  declaredDeliverables?: DeclaredDeliverables;
  finalText: string;
  diskRepairsUsed: number;
  visualRepairsUsed: number;
  nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
  artifact?: {
    setRenderReview?(stamp: ArtifactRenderReviewStamp): void;
    readonly renderReview?: ArtifactRenderReviewStamp;
    setLastDeliverableCheck?(
      result: DeliverableDiskCheckResult,
      checkedAtMs: number,
      unrecoveredMissing?: readonly DeliverableMissing[],
    ): void;
    clearPendingDeliverableFailure?(): void;
  };
  abortSignal?: AbortSignal;
  deps?: ArtifactRenderReviewDeps;
}): Promise<DeliverableCloseGateResult> {
  const disk = await runDeliverableDiskCheckGate({
    workingDirectory: input.workingDirectory,
    messages: input.messages,
    declaredDeliverables: input.declaredDeliverables,
    finalText: input.finalText,
    repairsUsed: input.diskRepairsUsed,
    nudgeManager: input.nudgeManager,
    artifact: input.artifact,
  });
  if (disk.action === 'repair') {
    // 补轮日志逐条带 kind/path（placeholder 附首个命中定位与片段）：调试的人一条日志就能
    // 分辨占位残留/空文件/Markdown 残留/真缺文件；「not on disk」措辞只在真有缺文件时出现。
    const items = disk.missing.map((item): DeliverableRepairLogItem => {
      const firstHit = item.kind === 'placeholder' ? item.placeholderHits?.[0] : undefined;
      return {
        kind: item.kind,
        path: item.requestedFormat ?? item.claim.resolved,
        ...(firstHit ? { location: firstHit.location, fragment: firstHit.fragment } : {}),
      };
    });
    const hasMissingFile = items.some((item) => item.kind === 'not_on_disk');
    return {
      action: 'repair',
      kind: 'disk',
      prompt: disk.prompt,
      tag: 'deliverable-disk-check',
      logMessage: `[DeliverableDiskCheck] deliverables ${hasMissingFile ? 'not on disk' : 'need repair'}, bounded repair round fed back`,
      missing: disk.missing.map((item) => item.requestedFormat ?? item.claim.resolved),
      items,
    };
  }

  const visual = await runArtifactRenderReviewGate({
    workingDirectory: input.workingDirectory,
    messages: input.messages,
    declaredDeliverables: input.declaredDeliverables,
    finalText: disk.content,
    repairsUsed: input.visualRepairsUsed,
    nudgeManager: input.nudgeManager,
    previousStamp: input.artifact?.renderReview,
    abortSignal: input.abortSignal,
    deps: input.deps,
  });
  input.artifact?.setRenderReview?.(visual.stamp);
  if (visual.action === 'repair') {
    input.artifact?.clearPendingDeliverableFailure?.();
    return {
      action: 'repair',
      kind: 'visual',
      prompt: visual.prompt,
      tag: 'artifact-render-review',
      logMessage: '[ArtifactRenderReview] visual issues, bounded repair round fed back',
    };
  }
  const exhausted = disk.exhaustedContentFindings;
  const otherMissing = exhausted?.length
    ? disk.missing.filter((item) => !exhausted.includes(item))
    : undefined;
  return {
    action: 'pass',
    content: visual.content,
    ...(exhausted?.length ? { exhaustedContentFindings: exhausted } : {}),
    ...(otherMissing?.length ? { otherMissing } : {}),
  };
}
