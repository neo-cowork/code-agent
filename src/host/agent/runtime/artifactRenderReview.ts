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
import type { SkillToolBoundary } from '../../../shared/contract/agentSkill';
import { createLogger } from '../../services/infra/logger';
import { runSourceFactReview } from './sourceFactReview';
import {
  isLibreOfficeAvailable,
  convertOfficeToPdf,
  rasterizePdfToImages,
} from '../../tools/media/officeRaster';
import { inspectPptxQuality } from '../../tools/media/ppt/ooxmlInspector';
import { frameSheetPages } from '../../tools/media/sheetPageFrame';
import { withRoomForSpilledText } from '../../tools/media/sheetSpillPage';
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
  loadXlsxCellView,
  workbookWithinSheetLimits,
} from '../../tools/modules/network/xlsxCellView';
import {
  collectDeliverableClaims,
  normalizeDeliverablePath,
  runDeliverableDiskCheckGate,
  runTouchedPathValues,
  type DeliverableClaim,
  type DeliverableDiskCheckResult,
  type DeliverableMissing,
} from './deliverableDiskCheck';
import { collectProducedPathsThisRun } from './deliverableProducedFiles';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { currentMessages } from './documentEvidenceBoundary';
import {
  authorizeVlmImagePath,
  canonicalizeExistingDir,
  inspectWorkspaceFileBoundary,
  mergeRepairRoundStamp,
  needsRevision,
  resolveAggregateSkipStatus,
  stampOf,
  uniquePaths,
  type ArtifactRenderIssue,
  type ArtifactRenderReviewStatus,
} from './artifactRenderReviewBoundary';
import type {
  ArtifactRenderReviewFileResult,
  ArtifactRenderReviewStamp,
  DeclaredDeliverables,
} from './artifactState';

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
  'skipped_boundary',
  'skipped_no_libreoffice',
  'skipped_no_vlm',
  'skipped_render_failed',
]);

const EXPLICIT_WRITE_TOOLS = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'append', 'append_file', 'multiedit',
  'notebookedit', 'notebook_edit',
]);

const OPAQUE_PRODUCING_TOOLS = new Set([
  'bash', 'process', 'task', 'task_output', 'delegate_task', 'spawn_agent',
  'ppt_generate', 'docx_generate', 'excel_generate', 'pdf_generate', 'chart_generate',
  'excelautomate', 'pdfautomate', 'docedit',
  'image_generate', 'qrcode_generate', 'mermaid_export', 'text_to_speech', 'image_process',
  'video_generate', 'proposecanvasops', 'proposeslidesops', 'proposevideoops',
]);

type ArtifactRenderIssueKind = ArtifactRenderIssue['kind'];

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
  if (kind === 'xlsx') {
    return `你是表格版面审查员。请看这张「${kind}」第 ${pageNumber} 张工作表的渲染图。按这个顺序检查，只报告让人读不到或读错内容的问题：
1. overflow：单元格里的字缺了一截、数字显示成 ####、长句被右边的单元格挡住后半句
2. overlap：图表、图片或形状盖住了单元格里的文字或数字。一句话写到图表边上就断了，后半句看不到，也算被盖住
3. cramped：行高太小，字的上下被切掉
4. low_contrast：文字与底色对比过低、难以阅读
5. template_residue：占位框/示例水印/中文缺字方块(□)残留

下面这些是表格的正常样子，passed 应为 true，不要写进 issues：
- 右对齐的数字或日期紧挨着下一列左对齐的文字，而每个字都完整
- 没有网格线、网格线很淡，或两列之间没有竖线
- 表格或图表旁边有空白

报告 overflow 或 overlap 前，先确认字在哪里断掉或被盖住。每个字、每句话都完整，就不要报告。

只返回 JSON，不要其他文字：
{"passed": true, "issues": []}
或
{"passed": false, "issues": [{"kind": "overlap", "description": "写出哪句话或哪个数字在哪里断掉，不要照抄本说明", "severity": "high"}]}
kind 只能是 overflow | overlap | cramped | low_contrast | template_residue
severity: high（内容读不到）| medium（明显难看）| low（微调）`;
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

function resolveTurnStartMs(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !isBackgroundWakeMessage(message)) {
      return message.timestamp;
    }
  }
  return [...messages].reverse().find((message) => message.role === 'user')?.timestamp ?? 0;
}

type CurrentTurnOwnership = {
  canonicalWorkRoot: string | null;
  explicitCanonicalPaths: Set<string>;
  hasOpaqueProducer: boolean;
  turnStartedAt: number;
};

function collectCurrentTurnOwnership(input: {
  workingDirectory: string | undefined;
  messages: readonly Message[];
  nudgeManager?: { getModifiedFilesSince(timestamp: number): string[] };
}): CurrentTurnOwnership {
  const canonicalWorkRoot = canonicalizeExistingDir(input.workingDirectory);
  const explicitCanonicalPaths = new Set<string>();
  const turnStartedAt = resolveTurnStartMs(input.messages);
  if (!canonicalWorkRoot || !input.workingDirectory) {
    return { canonicalWorkRoot: null, explicitCanonicalPaths, hasOpaqueProducer: false, turnStartedAt };
  }
  const workingDirectory = input.workingDirectory;
  const active = currentMessages(input.messages);

  const succeededIds = new Set<string>();
  for (const message of active) {
    for (const result of message.toolResults ?? []) {
      if (result.success) succeededIds.add(result.toolCallId);
    }
  }

  let hasOpaqueProducer = false;
  const rawCandidates: string[] = [];
  for (const message of active) {
    for (const call of message.toolCalls ?? []) {
      if (!succeededIds.has(call.id)) continue;
      const lower = call.name.toLowerCase();
      if (OPAQUE_PRODUCING_TOOLS.has(lower)) {
        hasOpaqueProducer = true;
      }
      if (EXPLICIT_WRITE_TOOLS.has(lower) || OPAQUE_PRODUCING_TOOLS.has(lower)) {
        const args = call.arguments as Record<string, unknown> | undefined;
        for (const key of ['file_path', 'filePath', 'path', 'output_path', 'outputPath'] as const) {
          const val = args?.[key];
          if (typeof val === 'string' && val.trim()) rawCandidates.push(val);
        }
      }
    }
  }

  const commandProduced = collectProducedPathsThisRun({
    messages: input.messages,
    workingDirectory,
  });
  for (const raw of runTouchedPathValues(input.messages, input.nudgeManager, commandProduced)) {
    rawCandidates.push(raw);
  }

  for (const raw of rawCandidates) {
    const resolved = normalizeDeliverablePath(raw, workingDirectory);
    const check = inspectWorkspaceFileBoundary(resolved, canonicalWorkRoot);
    if (check.status === 'ok') {
      explicitCanonicalPaths.add(check.canonicalPath);
    }
  }

  return {
    canonicalWorkRoot,
    explicitCanonicalPaths,
    hasOpaqueProducer,
    turnStartedAt,
  };
}

function isAuthorizedCurrentTurnOutput(
  canonicalPath: string,
  ownership: CurrentTurnOwnership,
): boolean {
  if (ownership.explicitCanonicalPaths.has(canonicalPath)) return true;
  if (!ownership.hasOpaqueProducer) return false;
  try {
    const stat = fs.statSync(canonicalPath);
    return stat.isFile() && stat.mtimeMs >= ownership.turnStartedAt;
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
    // openpyxl 写的批注、图表内置读取器读不了：这里只看单元格，空表豁免另读原文件里的关系。
    const { workbook, withoutVisualParts, firstError } = await loadXlsxCellView(filePath);
    if (withoutVisualParts) {
      logger.warn('xlsx read without its drawings, charts, pictures and cell notes; the sheet check covers cells only', {
        reason: firstError,
      });
    }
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
  const canonicalInput = fs.realpathSync(filePath);
  const ext = extensionOf(canonicalInput);
  const baseName = path.basename(canonicalInput, path.extname(canonicalInput));
  // 表格按打印分页出图时，放在表右侧的图表会被页边切成两半，逐页看图读到的是「图表被裁切」；
  // 行列都不多的工作簿改成每张表整表一页，看图的一方看到的就是表格应用里那张表。
  const singlePageSheets = ext === 'xlsx'
    && await workbookWithinSheetLimits(canonicalInput, {
      rows: ARTIFACT_RENDER_REVIEW.SINGLE_PAGE_SHEET_MAX_ROWS,
      columns: ARTIFACT_RENDER_REVIEW.SINGLE_PAGE_SHEET_MAX_COLUMNS,
    });
  // 整表一页按已用列裁边：伸到右边空白列上的长句会被页边切掉，先在临时副本里撑开页宽。
  const printable = singlePageSheets
    ? await withRoomForSpilledText(canonicalInput, path.join(screenshotDir, '_sheet'))
    : canonicalInput;
  const pdfPath = ext === 'pdf'
    ? canonicalInput
    : await convertOfficeToPdf(printable, path.join(screenshotDir, '_pdf'), signal, { singlePageSheets });
  const pages = await rasterizePdfToImages(pdfPath, screenshotDir, baseName, {
    maxPages: ARTIFACT_RENDER_REVIEW.MAX_PAGES,
    signal,
  });
  // 整表一页按内容裁边：补上白边、把太小的页重出清楚，看图的一方不会再把贴着图边的数字读成被截断。
  if (!singlePageSheets || pages.length === 0) return pages;
  return [...await frameSheetPages({
    pages, pdfPath, outputDir: screenshotDir, baseName, signal,
    minLongSide: ARTIFACT_RENDER_REVIEW.SHEET_PAGE_MIN_LONG_SIDE_PX,
    maxRenderScale: ARTIFACT_RENDER_REVIEW.SHEET_PAGE_MAX_RENDER_SCALE,
    paddingRatio: ARTIFACT_RENDER_REVIEW.SHEET_PAGE_PADDING_RATIO,
  })];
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
  const canonicalWorkRoot = canonicalizeExistingDir(workingDirectory);
  const isLocalEditIntent = /修改|改稿|局部|保留|原图|原有|在.*基础上|replace|edit|modify|preserve/i.test(allUserText);
  if (isLocalEditIntent && canonicalWorkRoot) {
    const imgRefRe = /(?:^|[\s"'`（(])((?:[A-Za-z0-9_.\-/~]+)\.(?:png|jpe?g|webp))(?=$|[\s"'`）),，。;；])/gi;
    for (const match of allUserText.matchAll(imgRefRe)) {
      const raw = match[1];
      if (!raw || raw.includes('://')) continue;
      const candidate = path.isAbsolute(raw) ? raw : path.resolve(workingDirectory, raw);
      const boundary = inspectWorkspaceFileBoundary(candidate, canonicalWorkRoot);
      if (boundary.status === 'ok' && !sourceReferenceImages.includes(boundary.canonicalPath)) {
        sourceReferenceImages.push(boundary.canonicalPath);
      }
    }
  }
  return { requireTransparency, sourceReferenceImages };
}

function normalizeIssueFile(rawIssues: readonly ArtifactRenderIssue[], displayFile: string): ArtifactRenderIssue[] {
  return rawIssues.map((issue) => ({ ...issue, file: displayFile }));
}

async function reviewRenderableDeliverables(
  files: readonly string[],
  ownership: CurrentTurnOwnership,
  deps: ArtifactRenderReviewDeps = {},
  hints: ReviewContextHints = {},
): Promise<ArtifactRenderReviewStamp> {
  const priorCalls = deps.vlmCallsUsed ?? 0;
  const authorizedFiles: Array<{ filePath: string; canonicalPath: string }> = [];
  const fileResultsMap = new Map<string, ArtifactRenderReviewFileResult>();
  const setFileResult = (
    file: string,
    status: ArtifactRenderReviewFileResult['status'],
    reason?: ArtifactRenderReviewFileResult['reason'],
  ) => {
    fileResultsMap.set(file, reason ? { file, status, reason } : { file, status });
  };

  // Unified security gate BEFORE any deterministic check or external VLM call (B1).
  for (const filePath of files) {
    const boundary = inspectWorkspaceFileBoundary(filePath, ownership.canonicalWorkRoot);
    if (boundary.status === 'missing' || boundary.status === 'not_file') continue;
    if (boundary.status === 'outside_boundary') {
      logger.warn('Artifact render review blocked file outside workspace boundary', { filePath, reason: boundary.reason });
      setFileResult(filePath, 'skipped', 'skipped_boundary');
      continue;
    }
    if (!isAuthorizedCurrentTurnOutput(boundary.canonicalPath, ownership)) {
      logger.warn('Artifact render review blocked file not produced in current turn', { filePath });
      setFileResult(filePath, 'skipped', 'skipped_boundary');
      continue;
    }
    authorizedFiles.push({ filePath, canonicalPath: boundary.canonicalPath });
  }

  const orderedFileResults = (): ArtifactRenderReviewFileResult[] => files
    .map((filePath) => fileResultsMap.get(filePath))
    .filter((entry): entry is ArtifactRenderReviewFileResult => entry !== undefined);

  if (authorizedFiles.length === 0) {
    const blockedResults = orderedFileResults();
    return blockedResults.length > 0
      ? stampOf('skipped_boundary', [], [], priorCalls, blockedResults)
      : stampOf('not_applicable', [], [], priorCalls);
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
  const recordReviewed = (filePath: string) => {
    if (!filesReviewed.includes(filePath)) filesReviewed.push(filePath);
  };
  let vlmCalls = 0;
  let aborted = false;
  const turnBudget = ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_TURN;
  const deliveryBudget = ARTIFACT_RENDER_REVIEW.MAX_VLM_CALLS_PER_DELIVERY;
  const remainingTurn = (): number => Math.max(0, turnBudget - priorCalls - vlmCalls);
  const remainingDelivery = (): number => Math.max(0, deliveryBudget - vlmCalls);

  // Phase 1: Deterministic structural / geometric / DOM / pixel checks FIRST.
  for (const { filePath, canonicalPath } of authorizedFiles) {
    if (abortSignal?.aborted) {
      aborted = true;
      setFileResult(filePath, 'skipped', 'aborted');
      continue;
    }
    const ext = extensionOf(filePath);
    if (ext === 'xlsx' || ext === 'pptx') {
      const docIssues = normalizeIssueFile(
        await (ext === 'xlsx' ? checkXlsx(canonicalPath) : checkPptx(canonicalPath)),
        filePath,
      );
      issues.push(...docIssues);
      if (needsRevision(docIssues)) { recordReviewed(filePath); setFileResult(filePath, 'failed'); }
    } else if (HTML_EXTENSIONS.has(ext)) {
      const htmlRes = await checkHtml(canonicalPath);
      const htmlIssues = normalizeIssueFile(htmlRes.issues, filePath);
      issues.push(...htmlIssues);
      if (needsRevision(htmlIssues)) { recordReviewed(filePath); setFileResult(filePath, 'failed'); }
      else if (htmlRes.browserChecked) { recordReviewed(filePath); setFileResult(filePath, 'passed'); }
      else setFileResult(filePath, 'skipped', 'skipped_render_failed');
    } else if (RASTER_IMAGE_EXTENSIONS.has(ext)) {
      const sourceRef = hints.sourceReferenceImages?.find((ref) => ref !== canonicalPath);
      const imgRes = await checkImage(canonicalPath, {
        requireTransparency: hints.requireTransparency,
        sourceReferencePath: sourceRef,
        signal: abortSignal,
      });
      const imgIssues = normalizeIssueFile(imgRes.issues, filePath);
      issues.push(...imgIssues);
      if (needsRevision(imgIssues)) { recordReviewed(filePath); setFileResult(filePath, 'failed'); }
    } else if (VIDEO_EXTENSIONS.has(ext)) {
      const vidRes = await checkVideo(canonicalPath, { signal: abortSignal });
      const vidIssues = normalizeIssueFile(vidRes.issues, filePath);
      issues.push(...vidIssues);
      if (vidRes.metadata) videoDurations.set(filePath, vidRes.metadata.durationSec);
      if (needsRevision(vidIssues)) { recordReviewed(filePath); setFileResult(filePath, 'failed'); }
      else if (vidRes.framesSampled > 0) { recordReviewed(filePath); setFileResult(filePath, 'passed'); }
      else setFileResult(filePath, 'skipped', 'skipped_render_failed');
    }
  }

  if (needsRevision(issues)) {
    for (const { filePath } of authorizedFiles) {
      recordReviewed(filePath);
      if (!fileResultsMap.has(filePath)) setFileResult(filePath, 'skipped', 'skipped_no_vlm');
    }
    return stampOf('failed', issues, filesReviewed, priorCalls, orderedFileResults());
  }

  // Phase 2: Optional rasterize + VLM visual review for office/pdf/image/video files.
  const officeFiles = authorizedFiles.filter(({ filePath }) => OFFICE_RENDERABLE.has(extensionOf(filePath)));
  const needsLibreOffice = officeFiles.some(({ filePath }) => extensionOf(filePath) !== 'pdf');
  const hasLibreOffice = !needsLibreOffice || libreOfficeAvailable();
  if (needsLibreOffice && !hasLibreOffice) {
    logger.warn('LibreOffice not available, skipping office visual review');
  }

  type VlmCallOutcome = 'responded' | 'empty_or_unparsed' | 'budget_exhausted' | 'aborted' | 'blocked_boundary';

  const runVlmOnImage = async (
    filePath: string,
    imagePath: string,
    pageNumber: number,
    kind: string,
    allowedTempDirCanonical: string | null,
  ): Promise<VlmCallOutcome> => {
    if (abortSignal?.aborted) { aborted = true; return 'aborted'; }
    const authorizedImagePath = authorizeVlmImagePath(imagePath, ownership.canonicalWorkRoot, allowedTempDirCanonical);
    if (!authorizedImagePath) {
      logger.warn('VLM call blocked: image path failed workspace/temp boundary check', { filePath, imagePath });
      return 'blocked_boundary';
    }
    if (remainingTurn() <= 0 || remainingDelivery() <= 0) return 'budget_exhausted';
    vlmCalls += 1;
    const response = abortSignal
      ? await Promise.race([vlm(pageReviewPrompt(pageNumber, kind), authorizedImagePath), waitForAbort(abortSignal)])
      : await vlm(pageReviewPrompt(pageNumber, kind), authorizedImagePath);
    if (!response.trim()) return 'empty_or_unparsed';
    const parsed = parsePageReview(response);
    if (!parsed.parsed) return 'empty_or_unparsed';
    for (const issue of parsed.issues) issues.push({ ...issue, file: filePath, page: pageNumber });
    return 'responded';
  };

  let stopPhase2 = false;
  for (const { filePath, canonicalPath } of authorizedFiles) {
    const ext = extensionOf(filePath);
    if (HTML_EXTENSIONS.has(ext)) continue;

    if (stopPhase2 || abortSignal?.aborted) {
      if (abortSignal?.aborted) aborted = true;
      if (!fileResultsMap.has(filePath)) setFileResult(filePath, 'skipped', aborted ? 'aborted' : 'budget_exhausted');
      continue;
    }

    if (OFFICE_RENDERABLE.has(ext)) {
      if (ext !== 'pdf' && !hasLibreOffice) {
        setFileResult(filePath, 'skipped', 'skipped_no_libreoffice');
        continue;
      }
      const screenshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-render-review-'));
      const canonicalScreenshotDir = canonicalizeExistingDir(screenshotDir);
      let fileVlmResponded = false;
      let fileBlockedBoundary = false;
      let fileRenderFailed = false;
      let fileAborted = false;
      const issueCountBefore = issues.length;
      try {
        const pages = await rasterize(deps.rasterize ? filePath : canonicalPath, screenshotDir, abortSignal);
        if (pages.length === 0) {
          fileRenderFailed = true;
        } else {
          recordReviewed(filePath);
          for (let index = 0; index < pages.length; index += 1) {
            const outcome = await runVlmOnImage(filePath, pages[index], index + 1, ext, canonicalScreenshotDir);
            if (outcome === 'responded') fileVlmResponded = true;
            else if (outcome === 'blocked_boundary') { fileBlockedBoundary = true; break; }
            else if (outcome === 'aborted') { fileAborted = true; stopPhase2 = true; break; }
            else if (outcome === 'budget_exhausted') { stopPhase2 = true; break; }
          }
        }
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) { aborted = true; fileAborted = true; stopPhase2 = true; }
        else {
          logger.warn(`visual review rasterize failed: ${error instanceof Error ? error.message : String(error)}`);
          fileRenderFailed = true;
        }
      } finally {
        fs.rmSync(screenshotDir, { recursive: true, force: true });
      }
      if (needsRevision(issues.slice(issueCountBefore))) setFileResult(filePath, 'failed');
      else if (fileBlockedBoundary) setFileResult(filePath, 'skipped', 'skipped_boundary');
      else if (fileRenderFailed) setFileResult(filePath, 'skipped', 'skipped_render_failed');
      else if (fileVlmResponded) setFileResult(filePath, 'passed');
      else setFileResult(filePath, 'skipped', fileAborted ? 'aborted' : 'skipped_no_vlm');
    } else if (RASTER_IMAGE_EXTENSIONS.has(ext)) {
      const issueCountBefore = issues.length;
      let outcome: VlmCallOutcome;
      try {
        recordReviewed(filePath);
        outcome = await runVlmOnImage(filePath, canonicalPath, 1, ext, null);
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) { aborted = true; outcome = 'aborted'; stopPhase2 = true; }
        else {
          logger.warn(`image visual review failed: ${error instanceof Error ? error.message : String(error)}`);
          outcome = 'empty_or_unparsed';
        }
      }
      if (needsRevision(issues.slice(issueCountBefore))) setFileResult(filePath, 'failed');
      else if (outcome === 'responded') setFileResult(filePath, 'passed');
      else if (outcome === 'blocked_boundary') setFileResult(filePath, 'skipped', 'skipped_boundary');
      else if (outcome === 'aborted') { setFileResult(filePath, 'skipped', 'aborted'); stopPhase2 = true; }
      else if (outcome === 'budget_exhausted') { setFileResult(filePath, 'skipped', 'budget_exhausted'); stopPhase2 = true; }
      else setFileResult(filePath, 'skipped', 'skipped_no_vlm');
    } else if (VIDEO_EXTENSIONS.has(ext)) {
      if (fileResultsMap.get(filePath)?.status !== 'passed') continue;
      const duration = videoDurations.get(filePath) ?? 0;
      if (duration <= 0 || remainingTurn() <= 0 || remainingDelivery() <= 0) continue;
      const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-render-review-'));
      const canonicalFrameDir = canonicalizeExistingDir(frameDir);
      const issueCountBefore = issues.length;
      try {
        const frames = await extractVideoFrames(canonicalPath, frameDir, duration, abortSignal);
        for (let index = 0; index < frames.length; index += 1) {
          const outcome = await runVlmOnImage(filePath, frames[index], index + 1, ext, canonicalFrameDir);
          if (outcome === 'aborted' || outcome === 'budget_exhausted') { stopPhase2 = true; break; }
          if (outcome === 'blocked_boundary') { setFileResult(filePath, 'skipped', 'skipped_boundary'); break; }
        }
      } catch (error: unknown) {
        if (isAbortError(error) || abortSignal?.aborted) { aborted = true; stopPhase2 = true; }
        else logger.warn(`video keyframe visual review failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        fs.rmSync(frameDir, { recursive: true, force: true });
      }
      if (needsRevision(issues.slice(issueCountBefore))) setFileResult(filePath, 'failed');
    }

    if (remainingTurn() <= 0 || remainingDelivery() <= 0) stopPhase2 = true;
  }

  const used = priorCalls + vlmCalls;
  const fileResults = orderedFileResults();

  // Aggregate status across ALL required files (I6):
  // any failed -> 'failed'; any skipped -> NEVER 'passed'; all passed -> 'passed'.
  if (needsRevision(issues) || fileResults.some((entry) => entry.status === 'failed')) {
    return stampOf('failed', issues, filesReviewed, used, fileResults);
  }
  const skippedEntries = fileResults.filter((entry) => entry.status === 'skipped');
  if (skippedEntries.length > 0) {
    const aggregateStatus = resolveAggregateSkipStatus(skippedEntries);
    if (aggregateStatus === 'skipped_no_vlm') {
      logger.warn('One or more deliverables skipped VLM verification, refusing passed status', {
        skippedFiles: skippedEntries.map((entry) => entry.file),
      });
    }
    return stampOf(aggregateStatus, issues, filesReviewed, used, fileResults);
  }
  return stampOf('passed', issues, filesReviewed, used, fileResults);
}

function buildVisualRepairPrompt(issues: readonly ArtifactRenderIssue[]): string {
  const lines = issues.map((issue, index) =>
    `${index + 1}. \`${issue.file}\` 第 ${issue.page} 页 [${issue.kind}/${issue.severity}]：${issue.description}`);
  return [
    '<artifact-render-review>',
    '交付物视觉审查未通过。请按页修复下面的版面问题，然后重新收尾：',
    ...lines,
    '优先处理溢出/截断，再处理重叠、挤压、低对比、模板残留。',
    '先用工具改动文件本身并重新保存，再收尾。只重写回复、没有改文件，不算修复。',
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
  const previousStamp = input.repairsUsed > 0 ? input.previousStamp : undefined;
  const previousFailedFiles = previousStamp
    ? uniquePaths([
      ...previousStamp.issues.map((issue) => issue.file),
      ...(previousStamp.fileResults ?? [])
        .filter((entry) => entry.status === 'failed')
        .map((entry) => entry.file),
    ])
    : [];
  const previousTrackedFiles = previousStamp
    ? new Set([
      ...(previousStamp.fileResults ?? []).map((entry) => entry.file),
      ...previousStamp.filesReviewed,
    ])
    : undefined;
  const newlyClaimedFiles = previousTrackedFiles
    ? claimedFiles.filter((filePath) => !previousTrackedFiles.has(filePath))
    : [];
  const files = previousFailedFiles.length > 0
    ? uniquePaths([...previousFailedFiles, ...newlyClaimedFiles])
    : claimedFiles;

  const priorCalls = input.previousStamp?.vlmCallsUsed ?? input.deps?.vlmCallsUsed ?? 0;
  const abortSignal = isUsableAbortSignal(input.abortSignal)
    ? input.abortSignal
    : input.deps?.abortSignal;
  const hints = extractUserIntentHints(input.messages, input.workingDirectory);
  const ownership = collectCurrentTurnOwnership({
    workingDirectory: input.workingDirectory,
    messages: input.messages,
    nudgeManager: input.nudgeManager,
  });
  const rawStamp = await reviewRenderableDeliverables(files, ownership, {
    ...input.deps,
    abortSignal,
    vlmCallsUsed: priorCalls,
  }, hints);
  const stamp = previousStamp
    ? mergeRepairRoundStamp(previousStamp, rawStamp, files)
    : rawStamp;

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
  | { action: 'pass'; content: string; replaced?: true; exhaustedContentFindings?: DeliverableMissing[]; otherMissing?: DeliverableMissing[] }
  | {
    action: 'repair';
    kind: 'disk' | 'visual' | 'source';
    prompt: string;
    tag: ContextInjectionSource;
    logMessage: string;
    /** 被点名的文件（绝对路径）。 */
    files: string[];
    missing?: string[];
    items?: readonly DeliverableRepairLogItem[];
  };

function savedVersion(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : 'absent';
}

/**
 * 退回时放在历史末尾的提醒，每次请求重新取；通过时撤下。
 * 被点名的文件都重新保存过以后，检查结果说的就是旧文件：再原样重复，模型会以为没有修好，反复改同一处。
 */
export function deliveryRepairReminder(gate: DeliverableCloseGateResult): (() => string) | undefined {
  if (gate.action !== 'repair') return undefined;
  const { prompt } = gate;
  const checked = gate.files.map((file) => ({ file, version: savedVersion(file) }));
  return () => {
    if (gate.kind === 'source' && checked.length === 0) {
      return `${prompt}\n这是你上一次收尾时的检查结果，那次回复已经撤下，用户没有看到。这几处都在回复里，文件不用改；现在重新写完整的回复（做了什么、关键结果、文件在哪），不要只写修了什么。`;
    }
    if (checked.length > 0 && checked.every(({ file, version }) => savedVersion(file) !== version)) {
      const names = checked.map(({ file }) => `\`${path.basename(file)}\``).join('、');
      return `上一次收尾时的检查结果说的是当时的文件。${names} 在那之后已经重新保存过，那份结果没有跟着更新，不能用来判断现在的文件。提到的几条都改过了，就现在重新写完整的交付说明（做了什么、关键结果、文件在哪）收尾，系统会重新检查；还有没改的，先改完再收尾。那次回复已经撤下，用户没有看到，不要只写修了什么。`;
    }
    return `${prompt}\n这是你上一次收尾时的检查结果，那次回复已经撤下，用户没有看到。文件还没改就先动手改。改好并保存以后重新写完整的交付说明（做了什么、关键结果、文件在哪），不要只写修了什么；系统会重新检查。`;
  };
}

/** 落盘核对之后接渲染审查。messageProcessor 只调这一处，避免两套补轮分叉。 */
export async function applyDeliverableCloseGates(input: {
  workingDirectory: string;
  messages: readonly Message[];
  declaredDeliverables?: DeclaredDeliverables;
  requestedOutputs?: import('../../task/requestedOutputSlots').RequestedOutputs;
  finalText: string;
  diskRepairsUsed: number;
  visualRepairsUsed: number;
  sourceRepairsUsed?: number;
  /** 当前内置技能的边界：只有它写的成品才拿原材料核对 */
  skillToolBoundary?: SkillToolBoundary;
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
    requestedOutputs: input.requestedOutputs,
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
      files: uniquePaths(disk.missing.map((item) => item.claim.resolved)),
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
      files: uniquePaths(visual.stamp.issues.filter((issue) => needsRevision([issue])).map((issue) => issue.file)),
    };
  }
  const sourceReview = disk.exhaustedContentFindings?.length ? undefined : await runSourceFactReview({
    messages: input.messages, workingDirectory: input.workingDirectory, boundary: input.skillToolBoundary,
    deliverables: collectDeliverableClaims(input).map((claim) => claim.resolved),
    finalText: visual.content, repairsUsed: input.sourceRepairsUsed ?? 0, abortSignal: input.abortSignal,
  });
  if (sourceReview) {
    return {
      action: 'repair', kind: 'source', prompt: sourceReview.prompt, tag: 'source-fact-check', files: sourceReview.files,
      logMessage: '[SourceFactReview] output contradicts its sources, bounded repair round fed back',
    };
  }
  const exhausted = disk.exhaustedContentFindings;
  const otherMissing = exhausted?.length
    ? disk.missing.filter((item) => !exhausted.includes(item))
    : undefined;
  return {
    action: 'pass',
    content: visual.content,
    ...(disk.replaced ? { replaced: true as const } : {}),
    ...(exhausted?.length ? { exhaustedContentFindings: exhausted } : {}),
    ...(otherMissing?.length ? { otherMissing } : {}),
  };
}
