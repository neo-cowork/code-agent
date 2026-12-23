// ============================================================================
// PPTX OOXML Deterministic Quality Inspector
// ============================================================================
// Deterministic, VLM-independent structural, geometric, contrast, and
// chart-narrative verification for .pptx deliverables:
//   - NEO-069 / NEO-051: invalid <p:bg> inside <p:spTree> or duplicate <p:bg>
//   - NEO-085 / NEO-018: z-order + bbox occlusion of text by decorative shapes
//     or images, text-to-text collisions, slide bounds overflow, text height
//     overflow, empty slides
//   - NEO-051 / NEO-085: WCAG text-vs-effective-background contrast check
//   - NEO-059: embedded chart series peak vs same-slide narrative peak mismatch
// ============================================================================

import * as fs from 'fs';
import JSZip from 'jszip';
import { EMU_PER_INCH } from './constants';

type PptxQualityIssueKind =
  | 'overflow'
  | 'overlap'
  | 'cramped'
  | 'low_contrast'
  | 'template_residue'
  | 'other';

interface PptxQualityIssue {
  file: string;
  page: number;
  kind: PptxQualityIssueKind;
  description: string;
  severity: 'high' | 'medium' | 'low';
}

interface XmlNode {
  tag: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SlideElement {
  zIndex: number;
  tag: string;
  name: string;
  geom: string;
  rect: Rect;
  text: string;
  fontSizePt: number;
  isBold: boolean;
  textHex: string | null;
  fillHex: string | null;
  fillAlpha: number;
  hasVisibleFill: boolean;
  isPicture: boolean;
  isChart: boolean;
}

interface ChartSeriesData {
  name: string;
  categories: string[];
  values: number[];
}

// ---------------------------------------------------------------------------
// Minimal deterministic XML parser preserving child order (z-order)
// ---------------------------------------------------------------------------

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrText)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function localNameOf(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function parseXml(xml: string): XmlNode | null {
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body: string) =>
      body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    );

  const root: XmlNode = { tag: '#root', localName: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  const tokenRe = /<(\/)?([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/)?>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, isClose, tagName, attrPart, isSelfClose, textChunk] = match;
    if (textChunk !== undefined) {
      const top = stack[stack.length - 1];
      top.text += decodeXmlEntities(textChunk);
      continue;
    }
    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const node: XmlNode = {
      tag: tagName,
      localName: localNameOf(tagName),
      attrs: attrPart ? parseAttributes(attrPart) : {},
      children: [],
      text: '',
    };
    stack[stack.length - 1].children.push(node);
    if (!isSelfClose) {
      stack.push(node);
    }
  }

  return root.children[0] ?? null;
}

function findChild(node: XmlNode | null | undefined, localName: string): XmlNode | undefined {
  return node?.children.find((child) => child.localName === localName);
}

function findChildren(node: XmlNode | null | undefined, localName: string): XmlNode[] {
  return node ? node.children.filter((child) => child.localName === localName) : [];
}

function findAll(node: XmlNode | null | undefined, localName: string, out: XmlNode[] = []): XmlNode[] {
  if (!node) return out;
  for (const child of node.children) {
    if (child.localName === localName) out.push(child);
    findAll(child, localName, out);
  }
  return out;
}

function findFirst(node: XmlNode | null | undefined, localName: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.localName === localName) return child;
    const nested = findFirst(child, localName);
    if (nested) return nested;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Color & WCAG contrast helpers
// ---------------------------------------------------------------------------

function normalizeHex(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(cleaned) ? cleaned.toUpperCase() : null;
}

function extractColorFromFillNode(fillNode: XmlNode | undefined): { hex: string | null; alpha: number } {
  if (!fillNode) return { hex: null, alpha: 1 };
  const srgb = findFirst(fillNode, 'srgbClr');
  if (!srgb) return { hex: null, alpha: 1 };
  const hex = normalizeHex(srgb.attrs.val);
  const alphaNode = findChild(srgb, 'alpha');
  const rawAlpha = alphaNode ? Number(alphaNode.attrs.val) : NaN;
  const alpha = Number.isFinite(rawAlpha) ? Math.max(0, Math.min(1, rawAlpha / 100000)) : 1;
  return { hex, alpha };
}

function extractSolidBgHex(bgNode: XmlNode | undefined): string | null {
  if (!bgNode) return null;
  const bgPr = findChild(bgNode, 'bgPr');
  if (!bgPr) return null;
  const solid = findChild(bgPr, 'solidFill');
  if (solid) return extractColorFromFillNode(solid).hex;
  const grad = findChild(bgPr, 'gradFill');
  if (grad) {
    const firstStop = findFirst(grad, 'gs');
    return extractColorFromFillNode(firstStop).hex;
  }
  return null;
}

function relativeLuminance(hex: string): number {
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ---------------------------------------------------------------------------
// Geometry helpers (all dimensions in inches)
// ---------------------------------------------------------------------------

function rectArea(r: Rect): number {
  return Math.max(0, r.w) * Math.max(0, r.h);
}

function intersectRect(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function containmentRatio(inner: Rect, outer: Rect): number {
  const area = rectArea(inner);
  if (area <= 0) return 0;
  const inter = intersectRect(inner, outer);
  return inter ? rectArea(inter) / area : 0;
}

function readXfrmRect(xfrm: XmlNode | undefined): Rect | null {
  if (!xfrm) return null;
  const off = findChild(xfrm, 'off');
  const ext = findChild(xfrm, 'ext');
  if (!off || !ext) return null;
  const x = Number(off.attrs.x);
  const y = Number(off.attrs.y);
  const cx = Number(ext.attrs.cx);
  const cy = Number(ext.attrs.cy);
  if (![x, y, cx, cy].every(Number.isFinite)) return null;
  return {
    x: x / EMU_PER_INCH,
    y: y / EMU_PER_INCH,
    w: cx / EMU_PER_INCH,
    h: cy / EMU_PER_INCH,
  };
}

function estimateTextLineMetrics(text: string, fontSizePt: number, boxWidthIn: number): {
  lines: number;
  estimatedHeightIn: number;
  occupiedWidthIn: number;
} {
  const safeWidth = Math.max(0.2, boxWidthIn - 0.12);
  const ptIn = fontSizePt / 72;
  const paragraphs = text.split(/\r?\n/);
  let totalLines = 0;
  let maxLineWidth = 0;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      totalLines += 1;
      continue;
    }
    let paraWidth = 0;
    for (const ch of trimmed) {
      const code = ch.codePointAt(0) ?? 0;
      const isWide = (code >= 0x2e80 && code <= 0x9fff)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0xff00 && code <= 0xffef);
      paraWidth += isWide ? ptIn * 1.02 : ptIn * 0.56;
    }
    const wrapped = Math.max(1, Math.ceil(paraWidth / safeWidth));
    totalLines += wrapped;
    maxLineWidth = Math.max(maxLineWidth, Math.min(safeWidth, paraWidth));
  }

  const lineHeightIn = ptIn * 1.25;
  return {
    lines: totalLines,
    estimatedHeightIn: totalLines * lineHeightIn,
    occupiedWidthIn: maxLineWidth,
  };
}

// ---------------------------------------------------------------------------
// Shape extraction from <p:spTree> with recursive <p:grpSp> flattening
// ---------------------------------------------------------------------------

interface GroupTransform {
  offX: number;
  offY: number;
  scaleX: number;
  scaleY: number;
  chOffX: number;
  chOffY: number;
}

function applyGroupTransform(rect: Rect, tf: GroupTransform | null): Rect {
  if (!tf) return rect;
  return {
    x: tf.offX + (rect.x - tf.chOffX) * tf.scaleX,
    y: tf.offY + (rect.y - tf.chOffY) * tf.scaleY,
    w: rect.w * tf.scaleX,
    h: rect.h * tf.scaleY,
  };
}

interface InheritedSlideContext {
  placeholderGeoms: Map<string, Rect>;
  inheritedBgNode: XmlNode | null;
}

function placeholderKeys(shapeNode: XmlNode): string[] {
  const ph = findFirst(shapeNode, 'ph');
  if (!ph) return [];
  const type = ph.attrs.type?.trim().toLowerCase() || '';
  const idx = ph.attrs.idx?.trim() || '';
  const keys: string[] = [];
  if (type && idx) keys.push(`type:${type}:idx:${idx}`);
  if (idx) keys.push(`idx:${idx}`);
  if (type) keys.push(`type:${type}`);
  return keys;
}

function collectPlaceholderGeoms(xml: string, target: Map<string, Rect>): void {
  const root = parseXml(xml);
  const spTree = findChild(findChild(root, 'cSld'), 'spTree');
  if (!spTree) return;
  for (const child of spTree.children) {
    const name = child.localName;
    if (name !== 'sp' && name !== 'pic' && name !== 'graphicFrame') continue;
    const keys = placeholderKeys(child);
    if (keys.length === 0) continue;
    const xfrm = name === 'graphicFrame'
      ? findChild(child, 'xfrm')
      : findChild(findChild(child, 'spPr'), 'xfrm');
    const rect = readXfrmRect(xfrm);
    if (!rect || (rect.w <= 0 && rect.h <= 0)) continue;
    for (const key of keys) target.set(key, rect);
  }
}

function extractElementsFromTree(
  container: XmlNode,
  out: SlideElement[],
  counter: { z: number },
  groupTf: GroupTransform | null = null,
  placeholderGeoms?: ReadonlyMap<string, Rect>,
  unpositioned?: { hasContent: boolean },
): void {
  for (const child of container.children) {
    const name = child.localName;
    if (name === 'nvGrpSpPr' || name === 'grpSpPr' || name === 'bg') continue;

    if (name === 'grpSp') {
      const grpSpPr = findChild(child, 'grpSpPr');
      const xfrm = findChild(grpSpPr, 'xfrm');
      const outer = readXfrmRect(xfrm);
      const chOff = findChild(xfrm, 'chOff');
      const chExt = findChild(xfrm, 'chExt');
      let nextTf = groupTf;
      if (outer && chOff && chExt) {
        const mappedOuter = applyGroupTransform(outer, groupTf);
        const chOffX = Number(chOff.attrs.x) / EMU_PER_INCH;
        const chOffY = Number(chOff.attrs.y) / EMU_PER_INCH;
        const chW = Number(chExt.attrs.cx) / EMU_PER_INCH;
        const chH = Number(chExt.attrs.cy) / EMU_PER_INCH;
        if ([chOffX, chOffY, chW, chH].every(Number.isFinite) && chW > 0 && chH > 0) {
          nextTf = {
            offX: mappedOuter.x,
            offY: mappedOuter.y,
            scaleX: mappedOuter.w / chW,
            scaleY: mappedOuter.h / chH,
            chOffX,
            chOffY,
          };
        }
      }
      extractElementsFromTree(child, out, counter, nextTf, placeholderGeoms, unpositioned);
      continue;
    }

    if (name !== 'sp' && name !== 'pic' && name !== 'graphicFrame' && name !== 'cxnSp') {
      continue;
    }

    const xfrm = name === 'graphicFrame'
      ? findChild(child, 'xfrm')
      : findChild(findChild(child, 'spPr'), 'xfrm');
    let rawRect = readXfrmRect(xfrm);
    if (!rawRect && placeholderGeoms && placeholderGeoms.size > 0) {
      for (const key of placeholderKeys(child)) {
        const inherited = placeholderGeoms.get(key);
        if (inherited) {
          rawRect = inherited;
          break;
        }
      }
    }
    if (!rawRect) {
      if (unpositioned) {
        const hasText = findAll(findChild(child, 'txBody'), 't').some((t) => t.text.trim().length > 0);
        const hasMedia = name === 'pic' || Boolean(findFirst(child, 'chart')) || Boolean(findFirst(child, 'blipFill'));
        if (hasText || hasMedia) unpositioned.hasContent = true;
      }
      continue;
    }
    const rect = applyGroupTransform(rawRect, groupTf);
    if (rect.w <= 0 && rect.h <= 0) continue;

    const cNvPr = findFirst(child, 'cNvPr');
    const shapeName = cNvPr?.attrs.name || `${name}-${counter.z}`;
    const spPr = findChild(child, 'spPr');
    const prstGeom = findChild(spPr, 'prstGeom');
    const custGeom = findChild(spPr, 'custGeom');
    const geom = prstGeom?.attrs.prst || (custGeom ? 'custom' : '');

    const noFill = Boolean(findChild(spPr, 'noFill'));
    const solidFill = findChild(spPr, 'solidFill');
    const gradFill = findChild(spPr, 'gradFill');
    const blipFill = findChild(spPr, 'blipFill') ?? findChild(child, 'blipFill');
    const hasChart = Boolean(findFirst(child, 'chart'));

    let fillHex: string | null = null;
    let fillAlpha = 1;
    if (solidFill) {
      const c = extractColorFromFillNode(solidFill);
      fillHex = c.hex;
      fillAlpha = c.alpha;
    } else if (gradFill) {
      const c = extractColorFromFillNode(findFirst(gradFill, 'gs'));
      fillHex = c.hex;
      fillAlpha = c.alpha;
    }

    const hasVisibleFill = !noFill && (Boolean(solidFill) || Boolean(gradFill) || Boolean(blipFill));

    // Extract text paragraphs, font size, bold, and primary text color
    const txBody = findChild(child, 'txBody');
    const paragraphs = findChildren(txBody, 'p');
    const paraTexts: string[] = [];
    const fontSizes: number[] = [];
    let boldChars = 0;
    let totalChars = 0;
    let primaryTextHex: string | null = null;

    for (const para of paragraphs) {
      const runs = findChildren(para, 'r');
      let line = '';
      for (const run of runs) {
        const tNode = findChild(run, 't');
        const runText = tNode?.text ?? '';
        if (!runText) continue;
        line += runText;
        const rPr = findChild(run, 'rPr');
        const sz = rPr?.attrs.sz ? Number(rPr.attrs.sz) / 100 : NaN;
        if (Number.isFinite(sz) && sz > 0) fontSizes.push(sz);
        if (rPr?.attrs.b === '1' || rPr?.attrs.b === 'true') boldChars += runText.length;
        totalChars += runText.length;
        if (!primaryTextHex) {
          const runFill = findChild(rPr, 'solidFill');
          const c = extractColorFromFillNode(runFill);
          if (c.hex) primaryTextHex = c.hex;
        }
      }
      if (line.trim()) paraTexts.push(line.trim());
    }

    const text = paraTexts.join('\n').trim();
    const fontSizePt = fontSizes.length > 0
      ? fontSizes.reduce((acc, v) => acc + v, 0) / fontSizes.length
      : 16;

    out.push({
      zIndex: counter.z++,
      tag: name,
      name: shapeName,
      geom,
      rect,
      text,
      fontSizePt,
      isBold: totalChars > 0 && boldChars / totalChars >= 0.5,
      textHex: primaryTextHex,
      fillHex,
      fillAlpha,
      hasVisibleFill,
      isPicture: name === 'pic',
      isChart: hasChart,
    });
  }
}

// ---------------------------------------------------------------------------
// Chart data extraction & slide-text peak consistency check (NEO-059)
// ---------------------------------------------------------------------------

function parseChartSeries(chartXml: string): ChartSeriesData[] {
  const root = parseXml(chartXml);
  if (!root) return [];
  const seriesNodes = findAll(root, 'ser');
  const result: ChartSeriesData[] = [];

  for (const ser of seriesNodes) {
    const tx = findChild(ser, 'tx');
    const nameNodes = findAll(tx, 'v');
    const seriesName = nameNodes.map((n) => n.text.trim()).filter(Boolean).join(' ');

    const cat = findChild(ser, 'cat');
    const categories = findAll(cat, 'pt')
      .sort((a, b) => Number(a.attrs.idx ?? 0) - Number(b.attrs.idx ?? 0))
      .map((pt) => (findChild(pt, 'v')?.text ?? '').trim());

    const val = findChild(ser, 'val');
    const values = findAll(val, 'pt')
      .sort((a, b) => Number(a.attrs.idx ?? 0) - Number(b.attrs.idx ?? 0))
      .map((pt) => Number((findChild(pt, 'v')?.text ?? '').trim()));

    if (categories.length >= 2 && categories.length === values.length && values.every(Number.isFinite)) {
      result.push({ name: seriesName, categories, values });
    }
  }
  return result;
}

function normalizeCompact(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase();
}

function extractSeriesKeywords(seriesName: string): string[] {
  const compact = normalizeCompact(seriesName);
  if (!compact) return [];
  const keywords = new Set<string>([compact]);
  // Strip common generic prefixes/suffixes so "总预约人数" also matches "预约"
  const stripped = compact
    .replace(/^(?:总|累计|月度|年度|各月|全部)/, '')
    .replace(/(?:人数|数量|总额|金额|总数|量|率|数)$/, '');
  if (stripped.length >= 2) keywords.add(stripped);
  return [...keywords];
}

function checkChartTextConsistency(
  filePath: string,
  pageNumber: number,
  slideText: string,
  seriesList: readonly ChartSeriesData[],
): PptxQualityIssue[] {
  if (seriesList.length === 0 || !slideText.trim()) return [];
  const issues: PptxQualityIssue[] = [];
  const clauses = slideText.split(/[。！？；;\n]+/).map((s) => s.trim()).filter(Boolean);
  const peakWordRe = /(?:峰值|最高|最多|居首|第一|peak|highest|maximum)/i;
  const allSeriesRe = /(?:均为|都是|都为|同为|双双|both|all)/i;

  for (const clause of clauses) {
    if (!peakWordRe.test(clause)) continue;
    const compactClause = normalizeCompact(clause);
    // Skip comparative clauses that explicitly clarify ties or compare multiple categories
    if (/并列|持平|tied/.test(compactClause)) continue;

    const allCategories = [...new Set(seriesList.flatMap((s) => s.categories))];
    const mentionedCats = allCategories.filter((cat) => {
      const normCat = normalizeCompact(cat);
      return normCat.length >= 2 && compactClause.includes(normCat);
    });
    // Only assert contradiction when the clause singles out exactly 1 category as peak
    if (mentionedCats.length !== 1) continue;
    const claimedCat = mentionedCats[0];

    const claimsAll = allSeriesRe.test(compactClause);
    for (const series of seriesList) {
      const keywords = extractSeriesKeywords(series.name);
      const mentionsSeries = keywords.some((kw) => compactClause.includes(kw));
      if (!mentionsSeries && !claimsAll) continue;

      const idx = series.categories.indexOf(claimedCat);
      if (idx < 0) continue;
      const claimedVal = series.values[idx];
      const maxVal = Math.max(...series.values);
      if (claimedVal < maxVal) {
        const actualPeaks = series.categories
          .filter((_, i) => series.values[i] === maxVal)
          .join('/');
        issues.push({
          file: filePath,
          page: pageNumber,
          kind: 'other',
          severity: 'high',
          description: `Slide narrative "${clause.slice(0, 60)}" contradicts chart data: in series "${series.name || 'data'}", ${claimedCat} is ${claimedVal} while the actual peak is ${actualPeaks} (${maxVal}).`,
        });
      }
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Per-slide checks
// ---------------------------------------------------------------------------

function snippetOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 28 ? `${flat.slice(0, 27)}…` : flat;
}

function formatBox(r: Rect): string {
  return `(${r.x.toFixed(2)},${r.y.toFixed(2)} ${r.w.toFixed(2)}×${r.h.toFixed(2)}in)`;
}

function inspectSlide(
  filePath: string,
  pageNumber: number,
  slideXml: string,
  slideW: number,
  slideH: number,
  chartSeries: readonly ChartSeriesData[],
  inherited?: InheritedSlideContext,
): PptxQualityIssue[] {
  const issues: PptxQualityIssue[] = [];
  const root = parseXml(slideXml);
  if (!root) {
    return [{
      file: filePath,
      page: pageNumber,
      kind: 'other',
      severity: 'high',
      description: 'Failed to parse slide XML; structure is corrupted.',
    }];
  }

  const cSld = findChild(root, 'cSld');
  if (!cSld) {
    return [{
      file: filePath,
      page: pageNumber,
      kind: 'other',
      severity: 'high',
      description: 'Slide is missing the <p:cSld> root element.',
    }];
  }

  // 1. Background layer structural integrity (NEO-069 / NEO-051)
  const directBgs = findChildren(cSld, 'bg');
  const spTree = findChild(cSld, 'spTree');
  const spTreeBgs = findAll(spTree, 'bg');
  if (spTreeBgs.length > 0) {
    issues.push({
      file: filePath,
      page: pageNumber,
      kind: 'template_residue',
      severity: 'high',
      description: directBgs.length > 0
        ? `Duplicate invalid background layer: <p:cSld> has ${directBgs.length} <p:bg> node(s) while <p:spTree> still contains ${spTreeBgs.length} misplaced <p:bg> node(s); remove <p:bg> from <p:spTree> and keep only one direct <p:cSld>/<p:bg>.`
        : `Misplaced <p:bg> inside <p:spTree> (${spTreeBgs.length} node(s)), which renders as a white background and hides light text; move <p:bg> to be a direct child of <p:cSld>.`,
    });
  } else if (directBgs.length > 1) {
    issues.push({
      file: filePath,
      page: pageNumber,
      kind: 'template_residue',
      severity: 'high',
      description: `<p:cSld> contains ${directBgs.length} duplicate <p:bg> background nodes; keep only 1 valid background per slide.`,
    });
  }

  if (!spTree) {
    issues.push({
      file: filePath,
      page: pageNumber,
      kind: 'other',
      severity: 'high',
      description: 'Slide is missing <p:spTree> shape tree.',
    });
    return issues;
  }

  const elements: SlideElement[] = [];
  const unpositioned = { hasContent: false };
  extractElementsFromTree(spTree, elements, { z: 0 }, null, inherited?.placeholderGeoms, unpositioned);

  const textElements = elements.filter((el) => el.text.length > 0);
  const visualElements = elements.filter((el) => el.text.length === 0 && (el.hasVisibleFill || el.isPicture));
  const hasAnyContent = unpositioned.hasContent || textElements.length > 0 || elements.some((el) => el.isPicture || el.isChart);

  if (!hasAnyContent) {
    issues.push({
      file: filePath,
      page: pageNumber,
      kind: 'other',
      severity: 'high',
      description: 'Slide is empty (no text, picture, or chart content).',
    });
    return issues;
  }

  // 2. Non-text decorative shape / image occluding text (NEO-085)
  const reportedOcclusionPairs = new Set<string>();
  for (const textEl of textElements) {
    const textArea = rectArea(textEl.rect);
    if (textArea <= 0) continue;
    const textMetrics = estimateTextLineMetrics(textEl.text, textEl.fontSizePt, textEl.rect.w);
    // Estimate occupied region inside the textbox so empty trailing space in an
    // oversized left-aligned textbox does not trigger false positives.
    const occupiedW = Math.min(textEl.rect.w, Math.max(0.4, textMetrics.occupiedWidthIn + 0.18));
    const occupiedH = Math.min(textEl.rect.h, Math.max(0.25, textMetrics.estimatedHeightIn + 0.14));
    const occupiedRect: Rect = {
      x: textEl.rect.x,
      y: textEl.rect.y,
      w: textMetrics.lines > 1 ? textEl.rect.w : occupiedW,
      h: occupiedH,
    };

    for (const deco of visualElements) {
      if (deco.zIndex <= textEl.zIndex) continue;
      // Ignore very faint overlays (e.g. subtle watermarks < 15% opacity) or hairlines (< 0.05 in)
      if (!deco.isPicture && deco.fillAlpha < 0.15) continue;
      if (Math.min(deco.rect.w, deco.rect.h) < 0.05) continue;

      const inter = intersectRect(occupiedRect, deco.rect);
      if (!inter) continue;
      if (inter.w < 0.08 || inter.h < 0.08) continue;

      const interArea = rectArea(inter);
      const decoArea = rectArea(deco.rect);
      const occArea = rectArea(occupiedRect);
      const textCoverRatio = occArea > 0 ? interArea / occArea : 0;
      const decoCoverRatio = decoArea > 0 ? interArea / decoArea : 0;

      if (textCoverRatio >= 0.03 || decoCoverRatio >= 0.15) {
        // Deduplicate stacked identical decorative shapes covering the same text
        const dedupKey = `${textEl.zIndex}:${Math.round(deco.rect.x * 10)},${Math.round(deco.rect.y * 10)}`;
        if (reportedOcclusionPairs.has(dedupKey)) continue;
        reportedOcclusionPairs.add(dedupKey);

        issues.push({
          file: filePath,
          page: pageNumber,
          kind: 'overlap',
          severity: 'high',
          description: `Decorative element "${deco.name}" ${formatBox(deco.rect)} sits above text "${snippetOf(textEl.text)}" ${formatBox(textEl.rect)} (z=${deco.zIndex} > z=${textEl.zIndex}) and occludes it; move the decoration or resize the text box.`,
        });
      }
    }
  }

  // 3. Text-to-text box collision
  for (let i = 0; i < textElements.length; i += 1) {
    for (let j = i + 1; j < textElements.length; j += 1) {
      const a = textElements[i];
      const b = textElements[j];
      const inter = intersectRect(a.rect, b.rect);
      if (!inter || inter.w < 0.1 || inter.h < 0.1) continue;
      const minArea = Math.min(rectArea(a.rect), rectArea(b.rect));
      if (minArea > 0 && rectArea(inter) / minArea >= 0.18) {
        issues.push({
          file: filePath,
          page: pageNumber,
          kind: 'overlap',
          severity: 'high',
          description: `Text boxes "${snippetOf(a.text)}" and "${snippetOf(b.text)}" overlap (~${Math.round((rectArea(inter) / minArea) * 100)}%); adjust coordinates or line height.`,
        });
      }
    }
  }

  // 4. Slide canvas bounds & text vertical overflow
  const BOUND_TOL = 0.08;
  for (const textEl of textElements) {
    const r = textEl.rect;
    if (
      slideW > 0
      && slideH > 0
      && (r.x < -BOUND_TOL || r.y < -BOUND_TOL || r.x + r.w > slideW + BOUND_TOL || r.y + r.h > slideH + BOUND_TOL)
    ) {
      issues.push({
        file: filePath,
        page: pageNumber,
        kind: 'overflow',
        severity: 'high',
        description: `Text box "${snippetOf(textEl.text)}" ${formatBox(r)} extends beyond slide bounds (${slideW.toFixed(2)}x${slideH.toFixed(2)}in).`,
      });
    }

    if (textEl.text.length >= 10 && r.w > 0.3 && r.h > 0.1) {
      const est = estimateTextLineMetrics(textEl.text, textEl.fontSizePt, r.w);
      if (est.estimatedHeightIn > r.h * 1.45 && est.estimatedHeightIn - r.h > 0.25) {
        issues.push({
          file: filePath,
          page: pageNumber,
          kind: 'overflow',
          severity: 'medium',
          description: `Text box "${snippetOf(textEl.text)}" estimated height (~${est.estimatedHeightIn.toFixed(2)}in) exceeds container height (${r.h.toFixed(2)}in), risking overflow or clipping.`,
        });
      }
    }
  }

  // 5. Effective background vs text WCAG contrast check (NEO-051 / NEO-085)
  // Resolve direct <p:cSld>/<p:bg>, falling back to slideLayout/slideMaster <p:bg>.
  // Invalid <p:spTree>/<p:bg> is ignored by viewers, so fallback to FFFFFF still exposes white-on-white.
  // When a valid slide/layout/master <p:bg> uses a non-solid fill (e.g. picture/theme bgRef) whose
  // solid hex cannot be decoded, leave slideBgHex=null instead of falsely assuming white.
  let slideBgHex: string | null = 'FFFFFF';
  if (spTreeBgs.length > 0) {
    slideBgHex = extractSolidBgHex(directBgs[0]) ?? 'FFFFFF';
  } else if (directBgs.length > 0) {
    slideBgHex = extractSolidBgHex(directBgs[0]);
  } else if (inherited?.inheritedBgNode) {
    slideBgHex = extractSolidBgHex(inherited.inheritedBgNode);
  }
  let contrastIssuesOnSlide = 0;
  for (const textEl of textElements) {
    if (!textEl.textHex || contrastIssuesOnSlide >= 3) continue;
    let effectiveBg: string | null = slideBgHex;
    // Walk elements below textEl; last (topmost) enclosing opaque shape wins
    for (const bgCandidate of elements) {
      if (bgCandidate.zIndex >= textEl.zIndex) continue;
      if (!bgCandidate.hasVisibleFill || !bgCandidate.fillHex || bgCandidate.fillAlpha < 0.6) continue;
      if (containmentRatio(textEl.rect, bgCandidate.rect) >= 0.75) {
        effectiveBg = bgCandidate.fillHex;
      }
    }
    if (!effectiveBg) continue;
    const ratio = contrastRatio(textEl.textHex, effectiveBg);
    const isLarge = textEl.fontSizePt >= 18 || (textEl.isBold && textEl.fontSizePt >= 14);
    const minRatio = isLarge ? 3.0 : 4.2;
    if (ratio < minRatio) {
      contrastIssuesOnSlide += 1;
      issues.push({
        file: filePath,
        page: pageNumber,
        kind: 'low_contrast',
        severity: ratio < 2.3 ? 'high' : 'medium',
        description: `Text "${snippetOf(textEl.text)}" (#${textEl.textHex}) on background #${effectiveBg} has low contrast ${ratio.toFixed(2)}:1 (below ${minRatio}:1).`,
      });
    }
  }

  // 6. Chart data vs slide narrative peak consistency (NEO-059)
  if (chartSeries.length > 0) {
    const fullSlideText = textElements.map((el) => el.text).join('\n');
    issues.push(...checkChartTextConsistency(filePath, pageNumber, fullSlideText, chartSeries));
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Public entrypoint
// ---------------------------------------------------------------------------

function resolveRelTarget(baseDir: string, target: string): string {
  const parts = `${baseDir}/${target}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

export async function inspectPptxQuality(filePath: string): Promise<PptxQualityIssue[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(filePath));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return [{
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `PPTX cannot be opened as a valid ZIP/OOXML package: ${message}`,
    }];
  }

  const presEntry = zip.file('ppt/presentation.xml');
  if (!presEntry) {
    return [{
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'PPTX is missing ppt/presentation.xml and is not a valid presentation package.',
    }];
  }

  const presXml = await presEntry.async('string');
  const presRoot = parseXml(presXml);
  const sldSz = findFirst(presRoot, 'sldSz');
  const slideW = sldSz ? Number(sldSz.attrs.cx) / EMU_PER_INCH : 13.333;
  const slideH = sldSz ? Number(sldSz.attrs.cy) / EMU_PER_INCH : 7.5;

  // Resolve slide order via presentation.xml + _rels/presentation.xml.rels when possible
  const slidePaths: string[] = [];
  const presRelsEntry = zip.file('ppt/_rels/presentation.xml.rels');
  if (presRoot && presRelsEntry) {
    const presRelsXml = await presRelsEntry.async('string');
    const relsRoot = parseXml(presRelsXml);
    const idToTarget = new Map<string, string>();
    for (const rel of findAll(relsRoot, 'Relationship')) {
      if (rel.attrs.Id && rel.attrs.Target) {
        idToTarget.set(rel.attrs.Id, resolveRelTarget('ppt', rel.attrs.Target));
      }
    }
    for (const sldId of findAll(presRoot, 'sldId')) {
      const rId = sldId.attrs['r:id'];
      const target = rId ? idToTarget.get(rId) : undefined;
      if (target && zip.file(target)) slidePaths.push(target);
    }
  }

  if (slidePaths.length === 0) {
    const fallbackSlides = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
        return na - nb;
      });
    slidePaths.push(...fallbackSlides);
  }

  if (slidePaths.length === 0) {
    return [{
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'PPTX contains no slides.',
    }];
  }

  const layoutInheritanceCache = new Map<string, InheritedSlideContext>();
  const resolveLayoutInheritance = async (layoutPath: string): Promise<InheritedSlideContext> => {
    const cached = layoutInheritanceCache.get(layoutPath);
    if (cached) return cached;
    const placeholderGeoms = new Map<string, Rect>();
    let inheritedBgNode: XmlNode | null = null;
    const layoutBase = layoutPath.split('/').pop() ?? '';
    const layoutDir = layoutPath.slice(0, Math.max(0, layoutPath.lastIndexOf('/')));
    const layoutRelsEntry = zip.file(`${layoutDir}/_rels/${layoutBase}.rels`);
    if (layoutRelsEntry) {
      const layoutRelsRoot = parseXml(await layoutRelsEntry.async('string'));
      for (const rel of findAll(layoutRelsRoot, 'Relationship')) {
        const relType = rel.attrs.Type ?? '';
        if (rel.attrs.Target && (relType.includes('slideMaster') || /slideMasters\/slideMaster\d+\.xml$/i.test(rel.attrs.Target))) {
          const masterPath = resolveRelTarget(layoutDir, rel.attrs.Target);
          const masterEntry = zip.file(masterPath);
          if (masterEntry) {
            const masterXml = await masterEntry.async('string');
            collectPlaceholderGeoms(masterXml, placeholderGeoms);
            const masterBg = findChild(findChild(parseXml(masterXml), 'cSld'), 'bg');
            if (masterBg) inheritedBgNode = masterBg;
          }
          break;
        }
      }
    }
    const layoutEntry = zip.file(layoutPath);
    if (layoutEntry) {
      const layoutXml = await layoutEntry.async('string');
      collectPlaceholderGeoms(layoutXml, placeholderGeoms);
      const layoutBg = findChild(findChild(parseXml(layoutXml), 'cSld'), 'bg');
      if (layoutBg) inheritedBgNode = layoutBg;
    }
    const ctx: InheritedSlideContext = { placeholderGeoms, inheritedBgNode };
    layoutInheritanceCache.set(layoutPath, ctx);
    return ctx;
  };

  const allIssues: PptxQualityIssue[] = [];
  for (let i = 0; i < slidePaths.length; i += 1) {
    const slidePath = slidePaths[i];
    const slideEntry = zip.file(slidePath);
    if (!slideEntry) continue;
    const slideXml = await slideEntry.async('string');

    // Load charts and slideLayout/slideMaster inheritance referenced by this slide
    const chartSeries: ChartSeriesData[] = [];
    let inherited: InheritedSlideContext | undefined;
    const slideBase = slidePath.split('/').pop() ?? '';
    const relsEntry = zip.file(`ppt/slides/_rels/${slideBase}.rels`);
    if (relsEntry) {
      const relsRoot = parseXml(await relsEntry.async('string'));
      for (const rel of findAll(relsRoot, 'Relationship')) {
        if (!rel.attrs.Target) continue;
        if (/charts\/chart\d+\.xml$/i.test(rel.attrs.Target)) {
          const chartPath = resolveRelTarget('ppt/slides', rel.attrs.Target);
          const chartEntry = zip.file(chartPath);
          if (chartEntry) {
            chartSeries.push(...parseChartSeries(await chartEntry.async('string')));
          }
        } else if ((rel.attrs.Type ?? '').includes('slideLayout') || /slideLayouts\/slideLayout\d+\.xml$/i.test(rel.attrs.Target)) {
          const layoutPath = resolveRelTarget('ppt/slides', rel.attrs.Target);
          inherited = await resolveLayoutInheritance(layoutPath);
        }
      }
    }

    allIssues.push(...inspectSlide(filePath, i + 1, slideXml, slideW, slideH, chartSeries, inherited));
  }

  return allIssues;
}
