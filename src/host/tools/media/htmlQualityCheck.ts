// ============================================================================
// HTML Responsive & Typography Quality Inspector
// ============================================================================
// Deterministic multi-viewport (390px mobile + 1280px desktop) DOM inspection
// plus static HTML checks:
//   - NEO-075: heading orphan character wrap (孤字断行) & number+unit line split
//     (e.g. "1,500 毫升", "300 ml") at narrow mobile widths
//   - Horizontal overflow & visible sibling element overlap
//   - Runtime page errors, blank render, offline external script/stylesheet links
//   - NEO-012 / NEO-011: premature end-game copy on initial game ready screen &
//     frozen live HUD countdown timer during real-time play
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { HTML_QUALITY_CHECK_TIMEOUTS } from '../../../shared/constants/timeouts';
import { openArtifactPage, type ArtifactPageSession } from '../../agent/runtime/browser/artifactPage';
import { resolveBrowserProvider } from '../../services/infra/browserProvider';

type HtmlQualityIssueKind =
  | 'overflow'
  | 'overlap'
  | 'cramped'
  | 'low_contrast'
  | 'template_residue'
  | 'other';

interface HtmlQualityIssue {
  file: string;
  page: number;
  kind: HtmlQualityIssueKind;
  description: string;
  severity: 'high' | 'medium' | 'low';
}

interface HtmlQualityCheckOptions {
  timeoutMs?: number;
  checkGameRuntime?: boolean;
  skipBrowser?: boolean;
  /** Optional directory for saving per-viewport PNG screenshots for Phase 2 VLM review. */
  screenshotDir?: string;
}

export interface HtmlQualityCheckResult {
  issues: HtmlQualityIssue[];
  browserChecked: boolean;
  skippedReason?: string;
  screenshots?: string[];
}

const CHECK_VIEWPORTS = [
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'desktop-1280', width: 1280, height: 720 },
] as const;

function skipQuotedTagEnd(html: string, startIndex: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = startIndex; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i + 1;
    }
  }
  return -1;
}

const HTML_VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const HTML_RAWTEXT_ELEMENTS = new Set([
  'script', 'style', 'textarea', 'title',
]);

// Non-void paired structural & container elements whose open/close balance must hold.
const TRACKED_PAIRED_ELEMENTS = new Set([
  'html', 'head', 'body', 'noscript', 'template',
  'div', 'section', 'main', 'article', 'header', 'footer', 'nav', 'aside',
  'form', 'fieldset', 'legend', 'label', 'button', 'select',
  'table', 'thead', 'tbody', 'tfoot', 'ul', 'ol', 'dl',
  'figure', 'figcaption', 'details', 'summary', 'dialog',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'span', 'a', 'strong', 'em', 'code', 'pre', 'blockquote',
  'canvas', 'svg', 'iframe', 'video', 'audio', 'picture',
]);

/**
 * Structural HTML closure check: scans comments, rawtext elements (<script>/<style>/<textarea>/<title>),
 * and maintains a real LIFO tag stack for paired structural/container elements so:
 * - trailing comments/whitespace after a real `</html>` do not false-positive as truncation;
 * - `</html>` hidden inside comments/scripts, unclosed comments/tags, OR unclosed paired containers
 *   such as `<div>`/`<section>`/`<main>`/`<article>`/`<body>`/`<html>` are reliably caught.
 */
function hasStructuralHtmlClosure(html: string): boolean {
  let i = 0;
  const len = html.length;
  let closedHtmlAt = -1;
  const tagStack: string[] = [];

  while (i < len) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }

    if (html[i] !== '<') {
      if (closedHtmlAt >= 0 && /\S/.test(html[i])) {
        return false;
      }
      i += 1;
      continue;
    }

    // After </html>, only whitespace and HTML comments are valid trailing tokens.
    if (closedHtmlAt >= 0) {
      return false;
    }

    // Declarations (<!DOCTYPE ...>, <![CDATA[...]]>) or processing instructions (<?...?>)
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i + 2);
      if (end < 0) return false;
      i = end + 1;
      continue;
    }

    const closingMatch = html.slice(i).match(/^<\/([a-zA-Z][\w:-]*)\s*>/);
    if (closingMatch) {
      const tagName = closingMatch[1].toLowerCase();
      i += closingMatch[0].length;
      if (TRACKED_PAIRED_ELEMENTS.has(tagName)) {
        if (tagStack.length === 0 || tagStack[tagStack.length - 1] !== tagName) {
          return false;
        }
        tagStack.pop();
      }
      if (tagName === 'html') {
        if (tagStack.length !== 0) return false;
        closedHtmlAt = i;
      }
      continue;
    }

    const openMatch = html.slice(i).match(/^<([a-zA-Z][\w:-]*)(?=[\s/>]|$)/);
    if (openMatch) {
      const tagName = openMatch[1].toLowerCase();
      const tagEnd = skipQuotedTagEnd(html, i + openMatch[0].length);
      if (tagEnd < 0) return false;
      const selfClosing = html[tagEnd - 2] === '/';
      i = tagEnd;

      if (!selfClosing && !HTML_VOID_ELEMENTS.has(tagName)) {
        if (HTML_RAWTEXT_ELEMENTS.has(tagName)) {
          const closeRe = new RegExp(`<\\/${tagName}\\s*>`, 'i');
          const rest = html.slice(i);
          const rawClose = closeRe.exec(rest);
          if (!rawClose) return false;
          i += rawClose.index + rawClose[0].length;
        } else if (TRACKED_PAIRED_ELEMENTS.has(tagName)) {
          tagStack.push(tagName);
        }
      }
      continue;
    }

    // Bare '<' in text (e.g. "a < b")
    i += 1;
  }

  return closedHtmlAt >= 0 && tagStack.length === 0;
}

function remainingHostBudgetMs(deadlineMs: number, capMs: number, stepLabel: string): number {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) {
    throw new Error(`HTML quality check host deadline exceeded before ${stepLabel}`);
  }
  return Math.min(remaining, capMs);
}

async function runWithHostDeadline<T>(
  operation: Promise<T>,
  deadlineMs: number,
  capMs: number,
  stepLabel: string,
): Promise<T> {
  const budgetMs = remainingHostBudgetMs(deadlineMs, capMs, stepLabel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`HTML quality check timed out during ${stepLabel} (${budgetMs}ms)`));
        }, budgetMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function runStaticHtmlChecks(filePath: string, html: string): HtmlQualityIssue[] {
  const issues: HtmlQualityIssue[] = [];
  const trimmed = html.trim();
  if (!trimmed) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'HTML file content is empty.',
    });
    return issues;
  }

  if (!hasStructuralHtmlClosure(html)) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'overflow',
      severity: 'high',
      description: 'HTML file is truncated or unclosed (missing valid </html> or unclosed tag/comment).',
    });
  }

  // Strip comments before checking external links
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const externalScripts = [...withoutComments.matchAll(/<script\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi)]
    .map((m) => m[1]);
  const externalStyles = [...withoutComments.matchAll(/<link\b[^>]*\brel\s*=\s*["']stylesheet["'][^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi)]
    .map((m) => m[1]);

  if (externalScripts.length > 0 || externalStyles.length > 0) {
    const sample = [...externalScripts, ...externalStyles].slice(0, 2).join(', ');
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'medium',
      description: `HTML references external remote script/stylesheet (${sample}), which breaks offline opening; inline or bundle locally instead.`,
    });
  }

  return issues;
}

function looksLikeGameHtml(html: string): boolean {
  return /window\.__(?:GAME|INTERACTIVE)_TEST__/i.test(html)
    || (/<canvas\b/i.test(html) && /\b(?:score|得分|分数|timer|倒计时|时间)\b/i.test(html));
}

export async function inspectHtmlQuality(
  filePath: string,
  options: HtmlQualityCheckOptions = {},
): Promise<HtmlQualityCheckResult> {
  let html: string;
  try {
    html = fs.readFileSync(filePath, 'utf-8');
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: `Unable to read HTML file: ${message}`,
      }],
      browserChecked: false,
    };
  }

  const issues = runStaticHtmlChecks(filePath, html);
  if (options.skipBrowser || issues.some((i) => i.severity === 'high')) {
    return { issues, browserChecked: false };
  }

  const timeoutMs = options.timeoutMs ?? HTML_QUALITY_CHECK_TIMEOUTS.TOTAL_MS;
  const deadlineMs = Date.now() + timeoutMs;
  let session: ArtifactPageSession | null = null;
  let timedOutOpening = false;
  const openController = new AbortController();
  try {
    const openPromise = openArtifactPage({
      options: {},
      signal: openController.signal,
      resolveProvider: resolveBrowserProvider,
    });
    openPromise.then((res) => {
      if (timedOutOpening && res.ok) {
        void res.session.close().catch(() => undefined);
      }
    }).catch(() => undefined);

    let opened: Awaited<ReturnType<typeof openArtifactPage>>;
    try {
      opened = await runWithHostDeadline(
        openPromise,
        deadlineMs,
        timeoutMs,
        'openArtifactPage',
      );
    } catch (err) {
      timedOutOpening = true;
      openController.abort();
      throw err;
    }
    if (!opened.ok) {
      return {
        issues,
        browserChecked: false,
        skippedReason: opened.skippedReason,
      };
    }
    session = opened.session;
    const { page } = session;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => {
      if (pageErrors.length < 3) pageErrors.push(err.message.slice(0, 180));
    });

    const url = pathToFileURL(filePath).href;
    const screenshots: string[] = [];

    for (const vp of CHECK_VIEWPORTS) {
      await runWithHostDeadline(
        page.setViewportSize({ width: vp.width, height: vp.height }),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.NAVIGATION_MAX_MS,
        `setViewportSize:${vp.name}`,
      );
      const navTimeout = remainingHostBudgetMs(
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.NAVIGATION_MAX_MS,
        `goto:${vp.name}`,
      );
      await runWithHostDeadline(
        page.goto(url, { waitUntil: 'domcontentloaded', timeout: navTimeout }),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.NAVIGATION_MAX_MS,
        `goto:${vp.name}`,
      );
      await runWithHostDeadline(
        page.waitForTimeout(260),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.EVALUATE_MAX_MS,
        `settle:${vp.name}`,
      );

      if (options.screenshotDir) {
        try {
          const shotPath = path.join(options.screenshotDir, `${vp.name}.png`);
          await runWithHostDeadline(
            page.screenshot({ path: shotPath }),
            deadlineMs,
            HTML_QUALITY_CHECK_TIMEOUTS.EVALUATE_MAX_MS,
            `screenshot:${vp.name}`,
          );
          screenshots.push(shotPath);
        } catch {
          // Best-effort visual capture; deterministic DOM checks still complete.
        }
      }

      // IMPORTANT: Pass a plain JS string to page.evaluate so tsx/esbuild
      // keepNames never wraps nested arrows in `__name(...)`.
      const viewportProbeScript = `(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const scrollW = document.documentElement.scrollWidth;
        const bodyTextLen = (document.body && document.body.innerText ? document.body.innerText : '').trim().length;

        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') === 0) {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 1 && rect.height > 1;
        };

        // 1. Heading orphan character wrap check (NEO-075)
        const orphanHeadings = [];
        const headings = [...document.querySelectorAll('h1, h2, h3')];
        for (const h of headings) {
          if (!isVisible(h)) continue;
          const rawText = (h.textContent || '').replace(/\\s+/g, ' ').trim();
          if (rawText.length < 4) continue;
          const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
          const lineBuckets = [];
          let tNode;
          while ((tNode = walker.nextNode())) {
            const val = tNode.nodeValue || '';
            for (let idx = 0; idx < val.length; idx += 1) {
              const ch = val[idx];
              if (!ch.trim()) continue;
              const range = document.createRange();
              range.setStart(tNode, idx);
              range.setEnd(tNode, idx + 1);
              const rect = range.getBoundingClientRect();
              if (rect.width <= 0 && rect.height <= 0) continue;
              const top = Math.round(rect.top);
              const bucket = lineBuckets.find((b) => Math.abs(b.top - top) <= 4);
              if (bucket) bucket.chars += ch;
              else lineBuckets.push({ top, chars: ch });
            }
          }
          lineBuckets.sort((a, b) => a.top - b.top);
          if (lineBuckets.length >= 2) {
            const last = lineBuckets[lineBuckets.length - 1].chars.trim();
            const lastCore = last.replace(/[。！？，、.,!?;:：；""''「」『』（）()【】\\[\\]—·…]/g, '');
            if (lastCore.length <= 1 && /[\\u3400-\\u9fff]/.test(rawText)) {
              orphanHeadings.push({
                tag: h.tagName.toLowerCase(),
                text: rawText.slice(0, 40),
                lastLine: last,
                lineCount: lineBuckets.length,
              });
            }
          }
        }

        // 2. Number + measurement unit split across lines (NEO-075)
        const unitSplits = [];
        const seenSplits = new Set();
        const unitRe = /(\\d[\\d,.]*(?:\\s*[-–~]\\s*\\d[\\d,.]*)?)\\s*(ml|mL|L|g|kg|km|cm|mm|px|%|℃|°C|毫升|公升|升|千克|公斤|克|公里|千米|厘米|毫米|米|分钟|小时|秒|天|人|个|颗|瓶|份|件|元|次|页|张)/g;
        const textWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let textNode;
        while ((textNode = textWalker.nextNode())) {
          const parent = textNode.parentElement;
          if (!parent || !isVisible(parent)) continue;
          const tag = parent.tagName.toUpperCase();
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
          const val = textNode.nodeValue || '';
          if (!/\\d/.test(val)) continue;
          unitRe.lastIndex = 0;
          let m;
          while ((m = unitRe.exec(val)) !== null) {
            const fullPhrase = m[0];
            const numPart = m[1];
            const unitPart = m[2];
            const numStart = m.index;
            const numEnd = numStart + numPart.length;
            const unitStart = m.index + fullPhrase.length - unitPart.length;
            const unitEnd = m.index + fullPhrase.length;

            const numRange = document.createRange();
            numRange.setStart(textNode, numStart);
            numRange.setEnd(textNode, numEnd);
            const numRects = [...numRange.getClientRects()].filter((r) => r.width > 0 && r.height > 0);

            const unitRange = document.createRange();
            unitRange.setStart(textNode, unitStart);
            unitRange.setEnd(textNode, unitEnd);
            const unitRects = [...unitRange.getClientRects()].filter((r) => r.width > 0 && r.height > 0);

            if (numRects.length === 0 || unitRects.length === 0) continue;
            const numTop = numRects[numRects.length - 1].top;
            const unitFirstTop = unitRects[0].top;
            const unitLastTop = unitRects[unitRects.length - 1].top;
            const brokenBetween = Math.abs(unitFirstTop - numTop) > 4;
            const brokenInsideUnit = Math.abs(unitLastTop - unitFirstTop) > 4;

            if ((brokenBetween || brokenInsideUnit) && !seenSplits.has(fullPhrase)) {
              seenSplits.add(fullPhrase);
              unitSplits.push({
                phrase: fullPhrase,
                context: val.trim().slice(0, 40),
              });
            }
          }
        }

        // 3. Sibling interactive / heading element overlap.
        // Static/flow blocks exclude positioned overlays, while interactive buttons
        // are also checked across positioned HUD/control layers (excluding pairs
        // separated by an active modal/overlay container).
        const overlaps = [];
        const seenOverlapPairs = new Set();
        const OVERLAY_SEL = '.overlay, [role="dialog"], dialog, .modal';
        const isClickableControl = (el) => {
          if (el.matches('button, [role="button"]')) {
            return window.getComputedStyle(el).pointerEvents !== 'none';
          }
          return false;
        };
        const recordOverlap = (elA, elB) => {
          if (elA.contains(elB) || elB.contains(elA)) return;
          const overlayA = elA.closest(OVERLAY_SEL);
          const overlayB = elB.closest(OVERLAY_SEL);
          if (overlayA !== overlayB) return;
          const rA = elA.getBoundingClientRect();
          const rB = elB.getBoundingClientRect();
          const ix = Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left);
          const iy = Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top);
          if (ix > 8 && iy > 8) {
            const minArea = Math.min(rA.width * rA.height, rB.width * rB.height);
            if (minArea > 0 && (ix * iy) / minArea > 0.25) {
              const labelA = (elA.textContent || elA.getAttribute('aria-label') || elA.id || elA.tagName).trim().slice(0, 20);
              const labelB = (elB.textContent || elB.getAttribute('aria-label') || elB.id || elB.tagName).trim().slice(0, 20);
              const pairKey = [labelA, labelB].sort().join('::');
              if (!seenOverlapPairs.has(pairKey)) {
                seenOverlapPairs.add(pairKey);
                overlaps.push({ a: labelA, b: labelB });
              }
            }
          }
        };

        const blocks = [...document.querySelectorAll('h1, h2, h3, button, a, input, select, .card, section > p')]
          .filter((el) => {
            if (!isVisible(el)) return false;
            const pos = window.getComputedStyle(el).position;
            return pos !== 'absolute' && pos !== 'fixed';
          })
          .slice(0, 40);
        for (let i = 0; i < blocks.length && overlaps.length < 3; i += 1) {
          for (let j = i + 1; j < blocks.length && overlaps.length < 3; j += 1) {
            recordOverlap(blocks[i], blocks[j]);
          }
        }
        const interactiveButtons = [...document.querySelectorAll('button, [role="button"]')]
          .filter((el) => isVisible(el) && isClickableControl(el))
          .slice(0, 30);
        for (let i = 0; i < interactiveButtons.length && overlaps.length < 3; i += 1) {
          for (let j = i + 1; j < interactiveButtons.length && overlaps.length < 3; j += 1) {
            recordOverlap(interactiveButtons[i], interactiveButtons[j]);
          }
        }

        const hasCanvasOrSvg = document.querySelectorAll('canvas, svg').length > 0;
        return {
          vw,
          vh,
          scrollW,
          horizontalOverflow: scrollW > vw + 4,
          bodyTextLen,
          hasCanvasOrSvg,
          orphanHeadings,
          unitSplits,
          overlaps,
        };
      })()`;

      const report = await runWithHostDeadline(
        page.evaluate(viewportProbeScript),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.EVALUATE_MAX_MS,
        `evaluate:${vp.name}`,
      ) as {
        vw: number;
        vh: number;
        scrollW: number;
        horizontalOverflow: boolean;
        bodyTextLen: number;
        hasCanvasOrSvg: boolean;
        orphanHeadings: Array<{ tag: string; text: string; lastLine: string; lineCount: number }>;
        unitSplits: Array<{ phrase: string; context: string }>;
        overlaps: Array<{ a: string; b: string }>;
      };

      if (report.bodyTextLen === 0 && !report.hasCanvasOrSvg) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'other',
          severity: 'high',
          description: `${vp.name} viewport rendered blank (no visible text, Canvas, or SVG).`,
        });
      }
      if (report.horizontalOverflow) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'overflow',
          severity: 'high',
          description: `${vp.name} (${vp.width}px wide) has horizontal overflow (scrollWidth=${report.scrollW}px > ${vp.width}px); fix fixed-width or responsive layout.`,
        });
      }
      for (const h of report.orphanHeadings.slice(0, 2)) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'cramped',
          severity: 'high',
          description: `${vp.name} narrow viewport heading <${h.tag}> "${h.text}" wraps an orphan character on its last line ("${h.lastLine}"); adjust heading sizing/layout or add text-wrap: balance.`,
        });
      }
      for (const u of report.unitSplits.slice(0, 3)) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'cramped',
          severity: 'high',
          description: `${vp.name} narrow viewport splits number and unit "${u.phrase}" across lines; add white-space: nowrap or a non-breaking space (\\u00A0).`,
        });
      }
      for (const ov of report.overlaps) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'overlap',
          severity: 'high',
          description: `${vp.name} viewport elements "${ov.a}" and "${ov.b}" overlap.`,
        });
      }
    }

    // 4. Game-specific initial ready-screen & live HUD timer check (NEO-011 / NEO-012)
    if (options.checkGameRuntime !== false && looksLikeGameHtml(html)) {
      await runWithHostDeadline(
        page.setViewportSize({ width: 1280, height: 720 }),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.NAVIGATION_MAX_MS,
        'setViewportSize:game',
      );
      const gameNavTimeout = remainingHostBudgetMs(
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.NAVIGATION_MAX_MS,
        'goto:game',
      );
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: gameNavTimeout });
      await runWithHostDeadline(
        page.waitForTimeout(200),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.EVALUATE_MAX_MS,
        'settle:game',
      );

      const gameProbeScript = `(async () => {
        const isVis = (el) => {
          const s = window.getComputedStyle(el);
          if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity || '1') === 0) return false;
          if (el.hasAttribute('hidden')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const isNotHiddenByStyle = (el) => {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            if (cur.hasAttribute('hidden')) return false;
            const s = window.getComputedStyle(cur);
            if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity || '1') === 0) return false;
            cur = cur.parentElement;
          }
          return true;
        };
        const START_BTN_RE = /(?:开始|start|play|开跑|挑战)/i;
        const RESTART_BTN_RE = /(?:重新开始|再试一次|再跑一次|再玩一次|再来一局|\\brestart\\b|\\bretry\\b|\\breset\\b|\\bplay\\s*again\\b)/i;
        const isStartBtnCandidate = (b) => {
          const txt = (b.textContent || '').trim();
          return START_BTN_RE.test(txt) && !RESTART_BTN_RE.test(txt);
        };
        const allButtons = [...document.querySelectorAll('button, [role="button"]')];
        const visibleButtons = allButtons.filter(isVis);
        const startBtn = visibleButtons.find(isStartBtnCandidate);
        const hiddenOrZeroStartBtns = allButtons.filter((b) => !isVis(b) && isStartBtnCandidate(b));
        const visibleBodyText = (document.body && document.body.innerText ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();

        const endCopyMatch = visibleBodyText.match(/(?:追逐结束|游戏结束|本局结束|挑战结束|时间到|game\\s*over|time'?s?\\s*up|再试一次)/i);
        const prematureEndCopy = Boolean(startBtn && endCopyMatch) ? (endCopyMatch ? endCopyMatch[0] : null) : null;

        const readTimerText = () => {
          const el = document.querySelector('#time, #timer, [id*="time"], [id*="timer"], [class*="timer"], [data-timer]');
          if (el && isVis(el)) {
            const m = (el.textContent || '').match(/\\d+(?:\\.\\d+)?/);
            if (m) return m[0];
          }
          const bodyMatch = (document.body && document.body.innerText ? document.body.innerText : '').match(/(?:剩余|时间|计时|time)\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?)/i);
          return bodyMatch ? bodyMatch[1] : null;
        };

        const findButtonOverlaps = () => {
          const found = [];
          const activeButtons = [...document.querySelectorAll('button, [role="button"]')]
            .filter((b) => isVis(b) && window.getComputedStyle(b).pointerEvents !== 'none')
            .slice(0, 30);
          for (let i = 0; i < activeButtons.length && found.length < 3; i += 1) {
            for (let j = i + 1; j < activeButtons.length && found.length < 3; j += 1) {
              const elA = activeButtons[i];
              const elB = activeButtons[j];
              if (elA.contains(elB) || elB.contains(elA)) continue;
              const oA = elA.closest('.overlay, [role="dialog"], dialog, .modal');
              const oB = elB.closest('.overlay, [role="dialog"], dialog, .modal');
              if (oA !== oB) continue;
              const rA = elA.getBoundingClientRect();
              const rB = elB.getBoundingClientRect();
              const ix = Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left);
              const iy = Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top);
              if (ix > 8 && iy > 8) {
                const minArea = Math.min(rA.width * rA.height, rB.width * rB.height);
                if (minArea > 0 && (ix * iy) / minArea > 0.25) {
                  found.push({
                    a: (elA.textContent || elA.getAttribute('aria-label') || elA.id || elA.tagName).trim().slice(0, 20),
                    b: (elB.textContent || elB.getAttribute('aria-label') || elB.id || elB.tagName).trim().slice(0, 20),
                  });
                }
              }
            }
          }
          return found;
        };

        let hudTimerFrozen = false;
        let timerBefore = null;
        let timerAfter = null;
        let unclickableStartButton = null;
        let activeButtonOverlaps = [];
        const contract = window.__GAME_TEST__ || window.__INTERACTIVE_TEST__;

        if (!startBtn && hiddenOrZeroStartBtns.length > 0) {
          const firstHidden = hiddenOrZeroStartBtns[0];
          const label = (firstHidden.textContent || firstHidden.id || 'start').trim().slice(0, 24);
          const collapsedVisible = hiddenOrZeroStartBtns.find((b) => isNotHiddenByStyle(b));
          if (collapsedVisible) {
            const cr = collapsedVisible.getBoundingClientRect();
            unclickableStartButton = \`"\${(collapsedVisible.textContent || collapsedVisible.id || 'start').trim().slice(0, 24)}" has zero/collapsed size (\${Math.round(cr.width)}x\${Math.round(cr.height)})\`;
          } else {
            const t0 = readTimerText();
            const snap0 = contract && typeof contract.snapshot === 'function' ? contract.snapshot() : null;
            await new Promise((resolve) => window.setTimeout(resolve, 450));
            const t1 = readTimerText();
            const snap1 = contract && typeof contract.snapshot === 'function' ? contract.snapshot() : null;
            const status1 = snap1 ? (snap1.status || snap1.state || snap1.mode) : null;
            const snapElapsedMoved = snap0 && snap1
              && Number.isFinite(Number(snap0.elapsed)) && Number.isFinite(Number(snap1.elapsed))
              && Math.abs(Number(snap1.elapsed) - Number(snap0.elapsed)) >= 0.1;
            const snapTimeMoved = snap0 && snap1
              && Number.isFinite(Number(snap0.time)) && Number.isFinite(Number(snap1.time))
              && Math.abs(Number(snap1.time) - Number(snap0.time)) >= 0.1;
            const autoPlaying = (status1 === 'playing' && (snapElapsedMoved || snapTimeMoved || (t0 !== null && t1 !== null && t0 !== t1)))
              || (status1 === null && t0 !== null && t1 !== null && t0 !== t1);
            if (!autoPlaying) {
              unclickableStartButton = \`"\${label}" is hidden or unclickable on the initial ready screen\`;
            }
          }
        }

        if (startBtn) {
          timerBefore = readTimerText();
          const beforeSnap = contract && typeof contract.snapshot === 'function' ? contract.snapshot() : null;
          const beforeSnapTime = beforeSnap ? Number(beforeSnap.time) : NaN;
          startBtn.click();
          await new Promise((resolve) => window.setTimeout(resolve, 1250));
          timerAfter = readTimerText();
          const afterSnap = contract && typeof contract.snapshot === 'function' ? contract.snapshot() : null;
          const afterSnapTime = afterSnap ? Number(afterSnap.time) : NaN;
          const stillPlaying = !afterSnap || afterSnap.status === 'playing' || afterSnap.state === 'playing' || afterSnap.mode === 'playing';

          if (
            stillPlaying
            && timerBefore !== null
            && timerAfter !== null
            && Number(timerBefore) >= 3
            && timerBefore === timerAfter
          ) {
            const internalMoved = Number.isFinite(beforeSnapTime) && Number.isFinite(afterSnapTime)
              && Math.abs(beforeSnapTime - afterSnapTime) >= 0.6;
            if (internalMoved) {
              hudTimerFrozen = true;
            }
          }
          activeButtonOverlaps = findButtonOverlaps();
        }

        return { prematureEndCopy, hudTimerFrozen, timerBefore, timerAfter, unclickableStartButton, activeButtonOverlaps };
      })()`;

      const gameCheck = await runWithHostDeadline(
        page.evaluate(gameProbeScript),
        deadlineMs,
        HTML_QUALITY_CHECK_TIMEOUTS.EVALUATE_MAX_MS,
        'evaluate:game',
      ) as {
        prematureEndCopy: string | null;
        hudTimerFrozen: boolean;
        timerBefore: string | null;
        timerAfter: string | null;
        unclickableStartButton?: string | null;
        activeButtonOverlaps?: Array<{ a: string; b: string }>;
      };

      if (gameCheck.unclickableStartButton) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'other',
          severity: 'high',
          description: `Start button ${gameCheck.unclickableStartButton}; ensure the start overlay and button are visible and clickable before gameplay starts.`,
        });
      }
      if (gameCheck.prematureEndCopy) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'template_residue',
          severity: 'high',
          description: `Initial pre-start screen displays game-over/result copy "${gameCheck.prematureEndCopy}"; show only instructions and start controls before play begins.`,
        });
      }
      if (gameCheck.hudTimerFrozen) {
        issues.push({
          file: filePath,
          page: 1,
          kind: 'other',
          severity: 'high',
          description: `Game HUD timer did not update after starting (still "${gameCheck.timerBefore}" after 1.25s); ensure the update/rAF loop refreshes timer and score HUD.`,
        });
      }
      for (const ov of gameCheck.activeButtonOverlaps ?? []) {
        const duplicate = issues.some((it) => it.kind === 'overlap' && it.description.includes(`"${ov.a}"`) && it.description.includes(`"${ov.b}"`));
        if (!duplicate) {
          issues.push({
            file: filePath,
            page: 1,
            kind: 'overlap',
            severity: 'high',
            description: `Active gameplay interactive buttons "${ov.a}" and "${ov.b}" overlap; separate HUD and touch controls.`,
          });
        }
      }
    }

    if (pageErrors.length > 0) {
      issues.push({
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: `Page threw uncaught runtime errors: ${pageErrors.join(' | ')}`,
      });
    }

    return {
      issues,
      browserChecked: true,
      ...(screenshots.length > 0 ? { screenshots } : {}),
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      issues,
      browserChecked: false,
      skippedReason: message,
    };
  } finally {
    if (session) {
      const closePromise = session.close().catch(() => undefined);
      const remaining = deadlineMs - Date.now();
      const closeBudgetMs = remaining > 0
        ? Math.min(remaining, 1000)
        : Math.min(20, Math.max(5, Math.floor(timeoutMs / 4)));
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closePromise,
          new Promise<void>((resolve) => {
            closeTimer = setTimeout(resolve, closeBudgetMs);
          }),
        ]);
      } finally {
        if (closeTimer !== undefined) clearTimeout(closeTimer);
      }
    }
  }
}
