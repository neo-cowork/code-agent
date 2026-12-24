import {
  BROWSER_SUBMIT_CLICK_WORDS,
  BROWSER_SUBMIT_FALLBACK_EXTRA_WORDS,
  BROWSER_SUBMIT_NON_ACTION_MODIFIERS,
} from '../../shared/constants/browserSubmitClickWords';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const latinWordPattern = (word: string): string => {
  const escaped = escapeRegExp(word).replace(/\\ /gu, '\\s+');
  return `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`;
};

const LATIN_ACTION_REGEX = new RegExp(
  BROWSER_SUBMIT_CLICK_WORDS.latin.map(latinWordPattern).join('|'),
  'giu',
);

const CJK_ACTION_REGEX = new RegExp(
  BROWSER_SUBMIT_CLICK_WORDS.cjk.map(escapeRegExp).join('|'),
  'gu',
);

const FALLBACK_TEXT_REGEX = new RegExp(
  [
    ...BROWSER_SUBMIT_CLICK_WORDS.latin,
    ...BROWSER_SUBMIT_FALLBACK_EXTRA_WORDS.latin,
  ].map(latinWordPattern).concat(
    [
      ...BROWSER_SUBMIT_CLICK_WORDS.cjk,
      ...BROWSER_SUBMIT_FALLBACK_EXTRA_WORDS.cjk,
    ].map(escapeRegExp),
  ).join('|'),
  'iu',
);

const LATIN_PREFIX_SET = new Set<string>(BROWSER_SUBMIT_NON_ACTION_MODIFIERS.latinPrefixes);
const CJK_WHOLE_LABEL_REGEX = new RegExp(
  `^(?:${BROWSER_SUBMIT_NON_ACTION_MODIFIERS.cjkWholeLabels.map(escapeRegExp).join('|')})(?:\\.{3}|…)?$`,
  'u',
);

function normalizeLabel(value: string | undefined): string {
  return (value ?? '').replace(/\s+/gu, ' ').trim();
}

function hasExcludedLatinContext(text: string, start: number, end: number, matchedLower: string): boolean {
  const before = text.slice(0, start);
  const prevMatch = /([A-Za-z0-9]+)\s*$/u.exec(before);
  if (prevMatch) {
    const prevWord = prevMatch[1].toLowerCase();
    if (LATIN_PREFIX_SET.has(prevWord)) return true;
    const wordSpecific = BROWSER_SUBMIT_NON_ACTION_MODIFIERS.latinWordPrefixes[matchedLower];
    if (wordSpecific?.includes(prevWord)) return true;
  }

  const after = text.slice(end);
  const nextMatch = /^\s*([A-Za-z0-9]+)/u.exec(after);
  if (nextMatch) {
    const nextWord = nextMatch[1].toLowerCase();
    const wordSpecificSuffixes = BROWSER_SUBMIT_NON_ACTION_MODIFIERS.latinWordSuffixes[matchedLower];
    if (wordSpecificSuffixes?.includes(nextWord)) return true;
  }

  return false;
}

function hasExcludedCjkContext(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start);
  if (BROWSER_SUBMIT_NON_ACTION_MODIFIERS.cjkPrefixes.some((prefix) => before.endsWith(prefix))) {
    return true;
  }

  for (const phrase of BROWSER_SUBMIT_NON_ACTION_MODIFIERS.cjkPhrases) {
    let idx = text.indexOf(phrase);
    while (idx !== -1) {
      if (start >= idx && end <= idx + phrase.length) return true;
      idx = text.indexOf(phrase, idx + 1);
    }
  }

  return false;
}

function matchesLiveSubmitActionText(raw: string): boolean {
  const text = normalizeLabel(raw);
  if (!text) return false;
  if (CJK_WHOLE_LABEL_REGEX.test(text)) return false;

  LATIN_ACTION_REGEX.lastIndex = 0;
  let latinMatch: RegExpExecArray | null;
  while ((latinMatch = LATIN_ACTION_REGEX.exec(text)) !== null) {
    const matched = latinMatch[0];
    const start = latinMatch.index;
    const end = start + matched.length;
    if (!hasExcludedLatinContext(text, start, end, matched.toLowerCase())) {
      return true;
    }
  }

  CJK_ACTION_REGEX.lastIndex = 0;
  let cjkMatch: RegExpExecArray | null;
  while ((cjkMatch = CJK_ACTION_REGEX.exec(text)) !== null) {
    const start = cjkMatch.index;
    const end = start + cjkMatch[0].length;
    if (!hasExcludedCjkContext(text, start, end)) {
      return true;
    }
  }

  return false;
}

/**
 * Checks visible text and aria-label on a live page control; either may match.
 * When they differ, returns the one that matched so the approval card names it.
 */
export function matchBrowserSubmitClickLabel(
  visibleText?: string,
  ariaLabel?: string,
): string | null {
  const visible = normalizeLabel(visibleText);
  if (visible && matchesLiveSubmitActionText(visible)) return visible;
  const aria = normalizeLabel(ariaLabel);
  if (aria && matchesLiveSubmitActionText(aria)) return aria;
  return null;
}

/**
 * Fallback argument heuristic used only when the live-page probe fails or times out.
 */
export function matchesBrowserSubmitFallbackText(value: string): boolean {
  return FALLBACK_TEXT_REGEX.test(value);
}
