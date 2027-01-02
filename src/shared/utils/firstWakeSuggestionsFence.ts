/**
 * Linear-time (O(n), zero regex backtracking) parser and stripper for
 * `first_wake_suggestions` fenced blocks shared between host (`roleFirstWake`)
 * and renderer (`filterSystemTags`).
 */

export const FIRST_WAKE_SUGGESTIONS_FENCE_TAG = 'first_wake_suggestions';

interface FirstWakeSuggestionsExtraction {
  /** Raw JSON string recognized as a suggestion block, or null if none found. */
  rawJson: string | null;
  /** Input text with recognized suggestion block(s) removed; exact original string if nothing stripped. */
  strippedText: string;
}

interface OpeningFence {
  fenceLen: number;
  info: string;
  infoToken: string;
  /** Optional inline JSON payload on the same line as the opening fence tag. */
  inlineBody: string;
  /** True when the fence also closes with >= fenceLen backticks on the same line. */
  singleLineClosed: boolean;
}

interface ScannedFence {
  kind: 'explicit' | 'generic_json';
  startLine: number;
  /** Exclusive end line index in `lines`. */
  endLine: number;
  prefix: string;
  trailingProse: string | null;
  rawJson: string | null;
}

function isHorizontalSpace(char: string): boolean {
  return char === ' ' || char === '\t';
}

function isSuggestionOrJsonToken(token: string): boolean {
  return token === FIRST_WAKE_SUGGESTIONS_FENCE_TAG
    || token === 'json'
    || token === 'jsonc'
    || token === '';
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
  let restStart = 0;
  while (restStart < rest.length && isHorizontalSpace(rest[restStart])) restStart += 1;
  const trimmedStart = rest.slice(restStart);

  // Extract leading tag token (stops at space, `[`, `{`, or `` ` ``).
  let tokenEnd = 0;
  while (
    tokenEnd < trimmedStart.length
    && !isHorizontalSpace(trimmedStart[tokenEnd])
    && trimmedStart[tokenEnd] !== '['
    && trimmedStart[tokenEnd] !== '{'
    && trimmedStart[tokenEnd] !== '`'
  ) {
    tokenEnd += 1;
  }
  const infoToken = trimmedStart.slice(0, tokenEnd).toLowerCase();
  const afterToken = trimmedStart.slice(tokenEnd);

  // Single-line closed fence for explicit/json tags, e.g. ```first_wake_suggestions [...]```
  let end = afterToken.length;
  while (end > 0 && isHorizontalSpace(afterToken[end - 1])) end -= 1;
  let closeTicks = 0;
  while (end - closeTicks > 0 && afterToken[end - closeTicks - 1] === '`') closeTicks += 1;
  if (closeTicks >= ticks && isSuggestionOrJsonToken(infoToken)) {
    const inlineBody = afterToken.slice(0, end - closeTicks).trim();
    if (!inlineBody && infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG) {
      return {
        fenceLen: ticks,
        info: infoToken,
        infoToken,
        inlineBody: '',
        singleLineClosed: true,
      };
    }
    if (inlineBody && (infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG || inlineBody.startsWith('['))) {
      return {
        fenceLen: ticks,
        info: infoToken,
        infoToken,
        inlineBody,
        singleLineClosed: true,
      };
    }
  }

  const trimmedAfterToken = afterToken.trim();
  const hasInlineJsonPayload = isSuggestionOrJsonToken(infoToken)
    && trimmedAfterToken.length > 0
    && (trimmedAfterToken.startsWith('[')
      || (infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG && trimmedAfterToken.startsWith('{')));

  // CommonMark §4.5: backtick code fence info strings cannot contain backticks
  // unless `afterToken` is a recognized inline JSON suggestion payload.
  if (!hasInlineJsonPayload && afterToken.includes('`')) {
    return null;
  }

  return {
    fenceLen: ticks,
    info: hasInlineJsonPayload ? infoToken : trimmedStart.trim().toLowerCase(),
    infoToken,
    inlineBody: hasInlineJsonPayload ? trimmedAfterToken : '',
    singleLineClosed: false,
  };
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
    if (
      afterTag < lower.length
      && !isHorizontalSpace(lower[afterTag])
      && lower[afterTag] !== '['
      && lower[afterTag] !== '{'
      && lower[afterTag] !== '`'
    ) {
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
    strippedText: text.slice(0, start).trim(),
  };
}

function combineBody(inlineBody: string, bodyLines: string[]): string {
  if (!inlineBody) return bodyLines.join('\n');
  if (bodyLines.length === 0) return inlineBody;
  return `${inlineBody}\n${bodyLines.join('\n')}`;
}

function scanFirstWakeFences(
  text: string,
  options: { includeGenericJson: boolean },
): FirstWakeSuggestionsExtraction {
  // Only lines containing at least three backticks can start a fence, even inline.
  // Keep the first candidate line intact so its prefix and indentation still count.
  const firstFence = text.indexOf('```');
  const start = firstFence < 0 ? text.length : text.lastIndexOf('\n', firstFence) + 1;
  const lines = text.slice(start).split(/\r?\n/);
  const explicitBlocks: ScannedFence[] = [];
  const genericBlocks: ScannedFence[] = [];
  let endsInsideUnclosedOtherFence = false;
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
      index += 1;
      continue;
    }

    const isExplicit = fence.infoToken === FIRST_WAKE_SUGGESTIONS_FENCE_TAG;
    const isGenericJson = fence.infoToken === 'json' || fence.infoToken === 'jsonc' || fence.info === '';

    if (fence.singleLineClosed) {
      if (isExplicit) {
        explicitBlocks.push({
          kind: 'explicit',
          startLine: index,
          endLine: index + 1,
          prefix,
          trailingProse: null,
          rawJson: fence.inlineBody.trim() || null,
        });
      } else if (options.includeGenericJson && isGenericJson) {
        const valid = tryParseStrictSuggestionArray(fence.inlineBody);
        if (valid) {
          genericBlocks.push({
            kind: 'generic_json',
            startLine: index,
            endLine: index + 1,
            prefix: '',
            trailingProse: null,
            rawJson: valid,
          });
        }
      }
      index += 1;
      continue;
    }

    let end = index + 1;
    while (end < lines.length && !isClosingFence(lines[end], fence.fenceLen)) {
      end += 1;
    }
    const isClosed = end < lines.length;
    const body = combineBody(fence.inlineBody, lines.slice(index + 1, end));

    if (isExplicit) {
      if (isClosed) {
        explicitBlocks.push({
          kind: 'explicit',
          startLine: index,
          endLine: end + 1,
          prefix,
          trailingProse: null,
          rawJson: body.trim() || null,
        });
        index = end + 1;
        continue;
      }
      const balanced = findBalancedJsonArrayEnd(body);
      if (balanced) {
        const trailing = body.slice(balanced.endIndex).replace(/^[ \t]*\r?\n?/, '');
        explicitBlocks.push({
          kind: 'explicit',
          startLine: index,
          endLine: lines.length,
          prefix,
          trailingProse: trailing.trim().length > 0 ? trailing : null,
          rawJson: balanced.jsonText,
        });
      } else {
        explicitBlocks.push({
          kind: 'explicit',
          startLine: index,
          endLine: lines.length,
          prefix,
          trailingProse: null,
          rawJson: null,
        });
      }
      index = lines.length;
      continue;
    }

    if (options.includeGenericJson && isClosed && isGenericJson) {
      const valid = tryParseStrictSuggestionArray(body);
      if (valid) {
        genericBlocks.push({
          kind: 'generic_json',
          startLine: index,
          endLine: end + 1,
          prefix: '',
          trailingProse: null,
          rawJson: valid,
        });
      }
      index = end + 1;
      continue;
    }

    if (!isClosed && !isGenericJson) {
      endsInsideUnclosedOtherFence = true;
    }
    index = isClosed ? end + 1 : lines.length;
  }

  // Priority: explicit `first_wake_suggestions` > generic `json`/untagged > bare trailing array.
  // Never strip unadopted generic `json` blocks when an explicit block exists.
  let blocksToStrip: ScannedFence[] = [];
  let rawJson: string | null = null;
  if (explicitBlocks.length > 0) {
    blocksToStrip = explicitBlocks;
    rawJson = explicitBlocks.find((block) => block.rawJson !== null)?.rawJson ?? null;
  } else if (options.includeGenericJson && genericBlocks.length > 0) {
    blocksToStrip = [genericBlocks[0]];
    rawJson = genericBlocks[0].rawJson;
  }

  if (blocksToStrip.length > 0) {
    const kept: string[] = [];
    let cursor = 0;
    for (const block of blocksToStrip) {
      for (let i = cursor; i < block.startLine; i += 1) {
        kept.push(lines[i]);
      }
      if (block.prefix) kept.push(block.prefix);
      if (block.trailingProse) kept.push(block.trailingProse);
      cursor = block.endLine;
    }
    for (let i = cursor; i < lines.length; i += 1) {
      kept.push(lines[i]);
    }
    return {
      rawJson,
      strippedText: (text.slice(0, start).replace(/\r\n/g, '\n') + kept.join('\n')).trim(),
    };
  }

  if (options.includeGenericJson && !endsInsideUnclosedOtherFence) {
    const bare = extractBareTrailingSuggestions(text);
    if (bare) {
      return bare;
    }
  }

  // Zero-mutation fidelity: nothing matched, return the exact original string untouched.
  return { rawJson: null, strippedText: text };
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
