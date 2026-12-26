// ============================================================================
// Mirror unread-source lines between a cron reply and its <cron_summary>
// ----------------------------------------------------------------------------
// The model is asked to start one line per unread source in both places.
// It sometimes writes that line in only one place, or buries the tag
// mid-sentence. Saved jobs keep their old prompt, so this runs on the final
// assistant text: copy a line-start notice into whichever place lacks one.
// Model text is never removed or rewritten, and a source with no notice is
// never invented.
// ============================================================================

import { CRON_SUMMARY_TAG_PATTERN } from '../../shared/cronRunDigest';

const LINE_START_PREFIX = /^(?:未读取[:：]|Not read:)/;
const MACHINE_LINE = /^\s*(?:artifact|outcome)\s*:/i;
const TRAILING_PUNCTUATION = /[。．.，,；;：:]+$/u;

interface RegionScan {
  lineStarts: Map<string, string>;
  fragments: Map<string, string>;
  order: string[];
}

interface UnreadSourceLineMirror {
  text: string;
  /** Source names that gained a line-start line, in insertion order. */
  added: { body: string[]; summary: string[] };
}

function emptyScan(): RegionScan {
  return { lineStarts: new Map(), fragments: new Map(), order: [] };
}

function isNameStop(char: string): boolean {
  return char === '\n' || char === '\r' || char === ' ' || char === '\t' || char === '　'
    || char === '（' || char === '(' || char === '—' || char === '–';
}

function sourceName(afterPrefix: string): string | null {
  let index = 0;
  while (index < afterPrefix.length && (afterPrefix[index] === ' ' || afterPrefix[index] === '\t')) index += 1;
  const start = index;
  while (index < afterPrefix.length && !isNameStop(afterPrefix[index])) index += 1;
  const name = afterPrefix.slice(start, index).trim().replace(TRAILING_PUNCTUATION, '').trim();
  return name || null;
}

/** A bold or bullet line is still a line-start. The copy inserted elsewhere has the markers removed. */
function lineStartText(line: string): string | null {
  const trimmed = line.trim().replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '');
  if (LINE_START_PREFIX.test(trimmed)) return trimmed;
  const wrapped = trimmed.match(/^(\*\*|__)((?:未读取[:：]|Not read:).+?)\1(.*)$/);
  if (!wrapped) return null;
  const text = `${wrapped[2] ?? ''}${wrapped[3] ?? ''}`.trim();
  return LINE_START_PREFIX.test(text) ? text : null;
}

function lineStartNotice(line: string): { source: string; text: string } | null {
  const text = lineStartText(line);
  if (!text) return null;
  const matched = LINE_START_PREFIX.exec(text);
  if (!matched) return null;
  const source = sourceName(text.slice(matched[0].length));
  if (!source) return null;
  return { source, text };
}

function isLineStartAt(text: string, index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const char = text[cursor];
    if (char === '\n' || char === '\r') return true;
    if (char !== ' ' && char !== '\t') return false;
  }
  return true;
}

function lineContaining(region: string, index: number): string {
  const start = region.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const end = region.indexOf('\n', index);
  const line = region.slice(start, end === -1 ? region.length : end);
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** Prefix through the matching closing bracket, only when a source name sits in between. */
function bracketedFragment(region: string, index: number, prefix: string): { source: string; text: string } | null {
  if (isLineStartAt(region, index)) return null;
  const after = region.slice(index + prefix.length);
  let cursor = 0;
  while (cursor < after.length && (after[cursor] === ' ' || after[cursor] === '\t')) cursor += 1;
  const nameStart = cursor;
  while (
    cursor < after.length
    && after[cursor] !== '\n'
    && after[cursor] !== '\r'
    && after[cursor] !== '（'
    && after[cursor] !== '('
  ) {
    cursor += 1;
  }
  if (cursor >= after.length || (after[cursor] !== '（' && after[cursor] !== '(')) return null;
  const source = after.slice(nameStart, cursor).trim().replace(TRAILING_PUNCTUATION, '').trim();
  if (!source) return null;
  const open = after[cursor];
  const close = open === '（' ? '）' : ')';
  let depth = 0;
  for (let end = cursor; end < after.length; end += 1) {
    if (after[end] === open) depth += 1;
    else if (after[end] === close) {
      depth -= 1;
      if (depth === 0) {
        return { source, text: region.slice(index, index + prefix.length + end + 1) };
      }
    }
  }
  return null;
}

function remember(scan: RegionScan, source: string): void {
  if (!scan.lineStarts.has(source) && !scan.fragments.has(source)) scan.order.push(source);
}

function scanRegion(region: string): RegionScan {
  const scan = emptyScan();
  for (const line of region.split(/\r?\n/)) {
    const notice = lineStartNotice(line);
    if (!notice) continue;
    remember(scan, notice.source);
    if (!scan.lineStarts.has(notice.source)) scan.lineStarts.set(notice.source, notice.text);
  }
  for (const match of region.matchAll(/未读取[:：]|Not read:/g)) {
    if (match.index === undefined) continue;
    // A bullet, heading, or bold line is already that source. Scanning it again
    // names a different key (the stars or the dash stay in the bracket name).
    if (lineStartNotice(lineContaining(region, match.index))) continue;
    const found = bracketedFragment(region, match.index, match[0]);
    if (!found || scan.lineStarts.has(found.source)) continue;
    remember(scan, found.source);
    if (!scan.fragments.has(found.source)) scan.fragments.set(found.source, found.text);
  }
  return scan;
}

function mergeScans(parts: readonly string[]): RegionScan {
  const merged = emptyScan();
  for (const part of parts) {
    const scan = scanRegion(part);
    for (const source of scan.order) {
      remember(merged, source);
      const line = scan.lineStarts.get(source);
      if (line && !merged.lineStarts.has(source)) merged.lineStarts.set(source, line);
      const fragment = scan.fragments.get(source);
      if (fragment && !merged.fragments.has(source) && !merged.lineStarts.has(source)) {
        merged.fragments.set(source, fragment);
      }
    }
  }
  return merged;
}

function newlineOf(chunk: string): string {
  return chunk.includes('\r\n') ? '\r\n' : '\n';
}

function appendLines(chunk: string, lines: readonly string[]): string {
  if (lines.length === 0) return chunk;
  const newline = newlineOf(chunk);
  const block = lines.join(newline);
  if (chunk.length === 0) return `${block}${newline}`;
  const separator = /\r?\n$/.test(chunk) ? '' : newline;
  return `${chunk}${separator}${block}${newline}`;
}

function insertSummaryLines(inner: string, lines: readonly string[]): string {
  const newline = newlineOf(inner);
  const parts = inner.split(/\r?\n/);
  const machineAt = parts.findIndex((line) => MACHINE_LINE.test(line));
  if (machineAt === -1) {
    if (parts.length > 0 && parts[parts.length - 1] === '') parts.splice(parts.length - 1, 0, ...lines);
    else parts.push(...lines);
  } else {
    parts.splice(machineAt, 0, ...lines);
  }
  return parts.join(newline);
}

function lineToAdd(
  source: string,
  target: 'body' | 'summary',
  body: RegionScan,
  summary: RegionScan | null,
): string | null {
  const own = target === 'body' ? body : summary;
  const other = target === 'body' ? summary : body;
  if (!own || own.lineStarts.has(source)) return null;
  return other?.lineStarts.get(source)
    ?? other?.fragments.get(source)
    ?? own.fragments.get(source)
    ?? null;
}

function unionOrder(body: RegionScan, summary: RegionScan | null): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const source of [...body.order, ...(summary?.order ?? [])]) {
    if (seen.has(source)) continue;
    seen.add(source);
    order.push(source);
  }
  return order;
}

function closingTag(full: string): string | null {
  return full.match(/(?:<\/cron_summary\s*>|\[\/cron_summary\s*\])$/i)?.[0] ?? null;
}

/**
 * Add a line-start unread notice to the reply body and the summary block
 * wherever one is missing. Returns the same string when nothing is missing.
 */
export function mirrorUnreadSourceLines(text: string): UnreadSourceLineMirror {
  const unchanged = { text, added: { body: [] as string[], summary: [] as string[] } };
  const matched = text.match(CRON_SUMMARY_TAG_PATTERN);
  const summaryAt = matched?.index;
  if (matched == null || summaryAt === undefined) {
    const body = scanRegion(text);
    const lines: string[] = [];
    const added: string[] = [];
    for (const source of body.order) {
      if (body.lineStarts.has(source)) continue;
      const fragment = body.fragments.get(source);
      if (!fragment) continue;
      lines.push(fragment);
      added.push(source);
    }
    if (lines.length === 0) return unchanged;
    return { text: appendLines(text, lines), added: { body: added, summary: [] } };
  }

  const full = matched[0];
  const inner = matched[1] ?? '';
  const close = closingTag(full);
  if (!close) return unchanged;
  const open = full.slice(0, full.length - inner.length - close.length);
  if (`${open}${inner}${close}` !== full) return unchanged;
  const before = text.slice(0, summaryAt);
  const after = text.slice(summaryAt + full.length);
  const body = mergeScans([before, after]);
  const summary = scanRegion(inner);
  const bodyLines: string[] = [];
  const summaryLines: string[] = [];
  const bodyAdded: string[] = [];
  const summaryAdded: string[] = [];
  for (const source of unionOrder(body, summary)) {
    const forBody = lineToAdd(source, 'body', body, summary);
    if (forBody) {
      bodyLines.push(forBody);
      bodyAdded.push(source);
    }
    const forSummary = lineToAdd(source, 'summary', body, summary);
    if (forSummary) {
      summaryLines.push(forSummary);
      summaryAdded.push(source);
    }
  }
  if (bodyLines.length === 0 && summaryLines.length === 0) return unchanged;
  const nextBefore = appendLines(before, bodyLines);
  const nextInner = summaryLines.length > 0 ? insertSummaryLines(inner, summaryLines) : inner;
  return {
    text: `${nextBefore}${open}${nextInner}${close}${after}`,
    added: { body: bodyAdded, summary: summaryAdded },
  };
}
