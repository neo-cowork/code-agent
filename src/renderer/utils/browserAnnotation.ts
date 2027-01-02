// 浏览器批注（二期 N3）：pin + 评论 → 复用 appshot 附件链路的构造器。
// 纯函数，便于单测与变异验证；UI 只负责采集坐标/截图并调用这里。

import type { AppshotCapture } from '@shared/contract/appshot';
import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewEntry,
} from '@shared/contract/desktop';
import { defaultLanguage, type Language } from '../i18n';
import { BROWSER_ANNOTATION_COPY } from '../i18n/rendererUtilsCopy';

export interface BrowserAnnotationPin {
  id: string;
  /** 相对页面画面的百分比坐标 0–100 */
  xPercent: number;
  yPercent: number;
  comment: string;
  /** 1-based 显示编号 */
  index: number;
}

export interface BuildBrowserAnnotationCaptureInput {
  pins: BrowserAnnotationPin[];
  screenshotDataUrl: string;
  pageUrl: string | null;
  pageTitle: string | null;
  requestId?: string;
  capturedAtMs?: number;
  language?: Language;
}

function extractHostForCapture(pageUrl: string | null): string {
  if (!pageUrl) return 'Browser';
  try {
    return new URL(pageUrl).hostname || 'Browser';
  } catch {
    return 'Browser';
  }
}

export function buildBrowserAnnotationPinListText(
  pins: BrowserAnnotationPin[],
  language: Language = defaultLanguage,
): string {
  const { noComment } = BROWSER_ANNOTATION_COPY[language];
  return pins
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((pin) => `pin${pin.index}: ${pin.comment.trim() || noComment}`)
    .join('\n');
}

export function buildBrowserAnnotationMessageText(input: {
  pins: BrowserAnnotationPin[];
  pageUrl: string | null;
  pageTitle: string | null;
  language?: Language;
}): string {
  const language = input.language ?? defaultLanguage;
  const headerParts = [
    BROWSER_ANNOTATION_COPY[language].header,
    input.pageTitle?.trim() || null,
    input.pageUrl?.trim() || null,
  ].filter(Boolean);
  const list = buildBrowserAnnotationPinListText(input.pins, language);
  return `${headerParts.join(' · ')}\n\n${list}`.trim();
}

/** Format structured CSS/text preview diffs into a readable diff block for the agent. */
export function buildBrowserStyleDiffText(
  diffs: BrowserStylePreviewEntry[],
  language: Language = defaultLanguage,
): string {
  if (diffs.length === 0) return '';
  const copy = BROWSER_ANNOTATION_COPY[language];
  const lines = diffs.map((entry) => `- ${entry.property}: "${entry.before}" -> "${entry.after}"`);
  return `${copy.styleDiffHeading}:\n${lines.join('\n')}`;
}

/** Build structured chat message text for a picked DOM element + optional live style preview diffs. */
export function buildBrowserElementAnnotationMessageText(input: {
  element: BrowserInspectedElement;
  styleDiffs?: BrowserStylePreviewEntry[];
  comment?: string;
  pageUrl: string | null;
  pageTitle: string | null;
  language?: Language;
}): string {
  const language = input.language ?? defaultLanguage;
  const copy = BROWSER_ANNOTATION_COPY[language];
  const headerParts = [
    copy.elementHeader,
    input.pageTitle?.trim() || null,
    input.pageUrl?.trim() || null,
  ].filter(Boolean);

  const metaLines: string[] = [
    `- ${copy.selectorLabel}: \`${input.element.selector}\` (<${input.element.tagName}>)`,
  ];
  if (input.element.reactComponentName) {
    const stack = input.element.reactComponentStack?.length
      ? ` (${input.element.reactComponentStack.join(' < ')})`
      : '';
    metaLines.push(`- ${copy.componentLabel}: \`<${input.element.reactComponentName} />\`${stack}`);
  }
  if (input.element.accessibleName) {
    metaLines.push(`- label: "${input.element.accessibleName}"`);
  }
  const { rect, computedStyles } = input.element;
  metaLines.push(
    `- ${copy.rectLabel}: x=${rect.x}, y=${rect.y}, ${rect.width}x${rect.height}`,
    `- style: font=${computedStyles.fontSize} ${computedStyles.fontWeight}, color=${computedStyles.color}, bg=${computedStyles.backgroundColor}, padding=${computedStyles.padding}, margin=${computedStyles.margin}`,
  );

  const sections = [headerParts.join(' · '), metaLines.join('\n')];
  const diffText = buildBrowserStyleDiffText(input.styleDiffs ?? [], language);
  if (diffText) sections.push(diffText);
  const note = input.comment?.trim();
  if (note) sections.push(`${copy.noteLabel}: ${note}`);
  return sections.join('\n\n').trim();
}

/** Build structured chat message text for a drag-selected page area + contained elements. */
export function buildBrowserAreaAnnotationMessageText(input: {
  area: BrowserAreaInspectionResult;
  comment?: string;
  pageUrl: string | null;
  pageTitle: string | null;
  language?: Language;
}): string {
  const language = input.language ?? defaultLanguage;
  const copy = BROWSER_ANNOTATION_COPY[language];
  const headerParts = [
    copy.areaHeader,
    input.pageTitle?.trim() || null,
    input.pageUrl?.trim() || null,
  ].filter(Boolean);

  const { rect, elements } = input.area;
  const sections = [
    headerParts.join(' · '),
    `- ${copy.rectLabel}: x=${rect.x}, y=${rect.y}, ${rect.width}x${rect.height}`,
  ];
  if (elements.length > 0) {
    const elementLines = elements.slice(0, 12).map((el) => {
      const label = el.textSnippet || el.accessibleName || '';
      return label
        ? `- \`${el.selector}\` (<${el.tagName}>): "${label}"`
        : `- \`${el.selector}\` (<${el.tagName}>)`;
    });
    sections.push(`${copy.containedElementsHeading} (${elements.length}):\n${elementLines.join('\n')}`);
  }
  const note = input.comment?.trim();
  if (note) sections.push(`${copy.noteLabel}: ${note}`);
  return sections.join('\n\n').trim();
}

/** Build an AppshotCapture for picked element or selected area annotations. */
export function buildBrowserStructuredAnnotationCapture(input: {
  summaryText: string;
  screenshotDataUrl: string;
  pageUrl: string | null;
  pageTitle: string | null;
  windowFrame?: { x: number; y: number; width: number; height: number };
  requestId?: string;
  capturedAtMs?: number;
}): AppshotCapture {
  const requestId = input.requestId
    || `browser-inspect-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    requestId,
    appName: extractHostForCapture(input.pageUrl),
    windowTitle: input.pageTitle || input.pageUrl || 'Browser annotation',
    screenshotPath: '',
    screenshotDataUrl: input.screenshotDataUrl,
    axText: input.summaryText,
    textSource: input.summaryText.trim() ? 'ax' : 'none',
    textReady: true,
    windowFrame: input.windowFrame ?? { x: 0, y: 0, width: 0, height: 0 },
    capturedAtMs: input.capturedAtMs ?? Date.now(),
  };
}

/** 把带 pin 标记的截图 + 评论文本打成 AppshotCapture，走现有 AppshotChip / 附件卡。 */
export function buildBrowserAnnotationCapture(
  input: BuildBrowserAnnotationCaptureInput,
): AppshotCapture {
  const requestId = input.requestId
    || `browser-annotation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const pinText = buildBrowserAnnotationPinListText(input.pins, input.language ?? defaultLanguage);
  return {
    requestId,
    appName: extractHostForCapture(input.pageUrl),
    windowTitle: input.pageTitle || input.pageUrl || 'Browser annotation',
    screenshotPath: '',
    screenshotDataUrl: input.screenshotDataUrl,
    axText: pinText,
    textSource: pinText.trim() ? 'ax' : 'none',
    textReady: true,
    windowFrame: { x: 0, y: 0, width: 0, height: 0 },
    capturedAtMs: input.capturedAtMs ?? Date.now(),
  };
}

function createCanvas2dContext(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

/**
 * 在已有页面截图 dataURL 上叠加编号 pin 圆点，返回新的 PNG dataURL。
 * 无 document/canvas 环境（单测）时原样返回源图。
 */
export async function stampPinsOnScreenshot(
  screenshotDataUrl: string,
  pins: BrowserAnnotationPin[],
): Promise<string> {
  const surface = createCanvas2dContext();
  if (!surface) return screenshotDataUrl;
  const { canvas, ctx } = surface;
  const image = new Image();
  image.src = screenshotDataUrl;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Failed to load screenshot for annotation stamp.'));
  });
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  if (canvas.width <= 0 || canvas.height <= 0) return screenshotDataUrl;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  for (const pin of pins) {
    const x = (pin.xPercent / 100) * canvas.width;
    const y = (pin.yPercent / 100) * canvas.height;
    const radius = Math.max(10, Math.round(Math.min(canvas.width, canvas.height) * 0.018));
    ctx.beginPath();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.92)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = Math.max(2, Math.round(radius * 0.2));
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgb(255, 255, 255)';
    ctx.font = `bold ${Math.max(11, Math.round(radius * 1.1))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(pin.index), x, y + 0.5);
  }

  return canvas.toDataURL('image/png');
}

/**
 * Draw a highlighted element bounding box onto the page screenshot.
 * Gracefully falls back to the source screenshot in non-canvas environments.
 */
export async function stampSelectionRectOnScreenshot(
  screenshotDataUrl: string,
  rect: BrowserInspectedElementRect,
  viewport: { width: number; height: number },
): Promise<string> {
  if (viewport.width <= 0 || viewport.height <= 0) {
    return screenshotDataUrl;
  }
  const surface = createCanvas2dContext();
  if (!surface) return screenshotDataUrl;
  const { canvas, ctx } = surface;
  const image = new Image();
  image.src = screenshotDataUrl;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Failed to load screenshot for highlight stamp.'));
  });
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  if (canvas.width <= 0 || canvas.height <= 0) return screenshotDataUrl;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  const scaleX = canvas.width / viewport.width;
  const scaleY = canvas.height / viewport.height;
  const x = rect.x * scaleX;
  const y = rect.y * scaleY;
  const w = rect.width * scaleX;
  const h = rect.height * scaleY;
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
  ctx.lineWidth = Math.max(2, Math.round(scaleX * 2));
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);
  return canvas.toDataURL('image/png');
}

/**
 * Crop a page screenshot to the drag-selected viewport rectangle.
 * Gracefully falls back to the source screenshot in non-canvas environments.
 */
export async function cropScreenshotToArea(
  screenshotDataUrl: string,
  rect: BrowserInspectedElementRect,
  viewport: { width: number; height: number },
): Promise<string> {
  if (
    viewport.width <= 0
    || viewport.height <= 0
    || rect.width <= 0
    || rect.height <= 0
  ) {
    return screenshotDataUrl;
  }
  const surface = createCanvas2dContext();
  if (!surface) return screenshotDataUrl;
  const { canvas, ctx } = surface;
  const image = new Image();
  image.src = screenshotDataUrl;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Failed to load screenshot for area crop.'));
  });
  const naturalW = image.naturalWidth || image.width;
  const naturalH = image.naturalHeight || image.height;
  if (naturalW <= 0 || naturalH <= 0) return screenshotDataUrl;

  const scaleX = naturalW / viewport.width;
  const scaleY = naturalH / viewport.height;
  const sx = Math.max(0, Math.min(naturalW - 1, Math.round(rect.x * scaleX)));
  const sy = Math.max(0, Math.min(naturalH - 1, Math.round(rect.y * scaleY)));
  const sw = Math.max(1, Math.min(naturalW - sx, Math.round(rect.width * scaleX)));
  const sh = Math.max(1, Math.min(naturalH - sy, Math.round(rect.height * scaleY)));

  canvas.width = sw;
  canvas.height = sh;
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL('image/png');
}
