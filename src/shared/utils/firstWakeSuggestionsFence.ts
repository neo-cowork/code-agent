/**
 * Linear-time (O(n), zero regex backtracking) parser and stripper for
 * `first_wake_suggestions` fenced blocks shared between host (`roleFirstWake`)
 * and renderer (`filterSystemTags`).
 */

export const FIRST_WAKE_SUGGESTIONS_FENCE_TAG = 'first_wake_suggestions';

interface FirstWakeSuggestionsExtraction {
  /** Raw JSON string recognized as a suggestion block, or null if none found. */
  rawJson: string | null;
  /** Input text with recognized suggestion block(s) removed. */
  strippedText: string;
}

interface OpeningFence {
  fenceLen: number;
  info: string;
  infoToken: string;
}

function isHorizontalSpace(char: string): boolean {
  return char === ' ' || char === '\t';
}

function parseOpeningFence(line: string): OpeningFence | null {
  let i = 0;
  while (i < line.length && isHorizontalSpace(line[i])) i += 1;
  let ticks = 0;
  while (i < line.length && line[i] === '`') {
    ticks += 1;
    i += 1;
  }
  if (ticks < 3) return null;
  const rest = line.slice(i);
  // CommonMark: backtick code fence info strings cannot contain backticks.
  if (rest.includes('`')) return null;
  const info = rest.trim().toLowerCase();
  let tokenEnd = 0;
  while (tokenEnd < info.length && !isHorizontalSpace(info[tokenEnd])) tokenEnd += 1;
  const infoToken = info.slice(0, tokenEnd);
  return { fenceLen: ticks, info, infoToken };
}

function isClosingFence(line: string, fenceLen: number): boolean {
  let i = 0;
  while (i < line.length && isHorizontalSpace(line[i])) i += 1;
  let ticks = 0;
  while (i < line.length && line[i] === '`') {
    ticks += 1;
    i += 1;
  }
  if (ticks < fenceLen) return false;
  while (i < line.length && isHorizontalSpace(line[i])) i += 1;
  return i === line.length;
}

/**
 * Detect a mid-line opening explicit fence such as `五。```first_wake_suggestions`.
 * Returns the prefix before the fence and the parsed OpeningFence, or null.
 */
function parseMidLineExplicitFence(line: string): { prefix: string; fence: OpeningFence } | null {
  const lower = line.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const tagIdx = lower.indexOf(FIRST_WAKE_SUGGESTIONS_FENCE_TAG, searchFrom);
    if (tagIdx === -1) return null;
    const afterTag = tagIdx + FIRST_WAKE_SUGGESTIONS_FENCE_TAG.length;
    if (afterTag < lower.length && !isHorizontalSpace(lower[afterTag])) {
      searchFrom = afterTag;
      continue;
    }
    let back = tagIdx - 1;
    while (back >= 0 && isHorizontalSpace(line[back])) back -= 1;
    let ticks = 0;
    while (back >= 0 && line[back] === '`') {
      ticks += 1;
      back -= 1;
    }
    const fenceStart = back + 1;
    if (ticks >= 3 && fenceStart > 0) {
      const candidate = line.slice(fenceStart);
      const fence = parseOpeningFence(candidate);
      if (fence?.infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG) {
        return { prefix: line.slice(0, fenceStart), fence };
      }
    }
    searchFrom = afterTag;
  }
  return null;
}

/**
 * Strict structural check for generic `json` / untagged / bare suggestion arrays:
 * must be a non-empty array where every element is a plain object containing
 * non-empty string `title` and non-empty string `prompt`.
 */
function isStrictSuggestionArray(parsed: unknown): boolean {
  return Array.isArray(parsed)
    && parsed.length > 0
    && parsed.every((item) => (
      Boolean(item)
      && typeof item === 'object'
      && !Array.isArray(item)
      && typeof (item as { title?: unknown }).title === 'string'
      && (item as { title: string }).title.trim().length > 0
      && typeof (item as { prompt?: unknown }).prompt === 'string'
      && (item as { prompt: string }).prompt.trim().length > 0
    ));
}

function tryParseStrictSuggestionArray(candidate: string): string | null {
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isStrictSuggestionArray(parsed) ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Find the end offset (exclusive) of a balanced JSON array starting at the first
 * non-whitespace character of `body`. Returns null if `body` does not start with
 * `[` or if the array is incomplete.
 */
function findBalancedJsonArrayEnd(body: string): { jsonText: string; endIndex: number } | null {
  let start = 0;
  while (start < body.length && (body[start] === ' ' || body[start] === '\t' || body[start] === '\n' || body[start] === '\r')) {
    start += 1;
  }
  if (start >= body.length || body[start] !== '[') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { jsonText: body.slice(start, i + 1), endIndex: i + 1 };
      }
    }
  }
  return null;
}

/**
 * Scan backwards from the end of `text` to find a bare trailing JSON array `[...]`
 * that satisfies `isStrictSuggestionArray`. Linear O(n), zero backtracking.
 */
function extractBareTrailingSuggestions(text: string): FirstWakeSuggestionsExtraction | null {
  let end = text.length - 1;
  while (end >= 0 && (text[end] === ' ' || text[end] === '\t' || text[end] === '\n' || text[end] === '\r')) {
    end -= 1;
  }
  if (end < 1 || text[end] !== ']') return null;

  let depth = 0;
  let inString = false;
  let start = -1;
  for (let i = end; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === '"') {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && text[b] === '\\'; b -= 1) backslashes += 1;
      if (backslashes % 2 === 0) inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === ']') {
      depth += 1;
    } else if (ch === '[') {
      depth -= 1;
      if (depth === 0) {
        start = i;
        break;
      }
    }
  }
  if (start < 0) return null;

  const candidate = text.slice(start, end + 1);
  const valid = tryParseStrictSuggestionArray(candidate);
  if (!valid) return null;
  return {
    rawJson: valid,
    strippedText: text.slice(0, start).trimEnd(),
  };
}

function scanFirstWakeFences(
  text: string,
  options: { includeGenericJson: boolean },
): FirstWakeSuggestionsExtraction {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let rawJson: string | null = null;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    let prefix = '';
    let fence = parseOpeningFence(line);
    if (!fence) {
      const midLine = parseMidLineExplicitFence(line);
      if (midLine) {
        prefix = midLine.prefix;
        fence = midLine.fence;
      }
    }
    if (!fence) {
      kept.push(line);
      index += 1;
      continue;
    }

    let end = index + 1;
    while (end < lines.length && !isClosingFence(lines[end], fence.fenceLen)) {
      end += 1;
    }
    const isClosed = end < lines.length;
    const isExplicit = fence.infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG;
    const isGenericJson = fence.infoToken === 'json' || fence.infoToken === 'jsonc' || fence.info === '';

    if (isExplicit) {
      if (prefix) kept.push(prefix);
      const body = lines.slice(index + 1, end).join('\n');
      if (isClosed) {
        if (rawJson === null && body.trim()) rawJson = body.trim();
        index = end + 1;
        continue;
      }
      // Unclosed explicit `first_wake_suggestions` fence:
      // 1) If a complete JSON array finishes before EOF, extract it and preserve
      //    any natural-language prose that follows.
      const balanced = findBalancedJsonArrayEnd(body);
      if (balanced) {
        if (rawJson === null) rawJson = balanced.jsonText;
        const trailing = body.slice(balanced.endIndex).replace(/^[ \t]*\r?\n?/, '');
        if (trailing.trim().length > 0) {
          kept.push(trailing);
        }
        index = lines.length;
        continue;
      }
      // 2) Otherwise (streaming partial JSON or truncated tail), hide the unclosed tail.
      index = lines.length;
      continue;
    }

    if (options.includeGenericJson && isClosed && isGenericJson) {
      const body = lines.slice(index + 1, end).join('\n');
      const valid = tryParseStrictSuggestionArray(body);
      if (valid) {
        if (rawJson === null) rawJson = valid;
        index = end + 1;
        continue;
      }
    }

    // Non-suggestion fence: preserve verbatim (including its closing line if present).
    const sliceEnd = isClosed ? end + 1 : lines.length;
    for (let k = index; k < sliceEnd; k += 1) {
      kept.push(lines[k]);
    }
    index = sliceEnd;
  }

  let strippedText = kept.join('\n').trim();

  if (options.includeGenericJson && rawJson === null) {
    const bare = extractBareTrailingSuggestions(strippedText);
    if (bare) {
      rawJson = bare.rawJson;
      strippedText = bare.strippedText.trim();
    }
  }

  return { rawJson, strippedText };
}

/**
 * Host-side single source of truth: extracts and strips `first_wake_suggestions`
 * fences (plus strictly validated `json` / untagged / bare suggestion arrays)
 * with guaranteed 1:1 consistency between extraction and stripping.
 */
export function extractFirstWakeSuggestionsBlock(text: string): FirstWakeSuggestionsExtraction {
  return scanFirstWakeFences(text, { includeGenericJson: true });
}

/**
 * Renderer-side streaming/display filter: hides explicit `first_wake_suggestions`
 * fences (closed or still-streaming unclosed) while leaving normal `json` and
 * other code blocks completely untouched.
 */
export function stripExplicitFirstWakeSuggestionsFences(text: string): string {
  if (!text.toLowerCase().includes(FIRST_WAKE_SUGGESTIONS_FENCE_TAG)) {
    return text;
  }
  return scanFirstWakeFences(text, { includeGenericJson: false }).strippedText;
}
