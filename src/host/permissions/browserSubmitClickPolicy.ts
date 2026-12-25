import {
  BROWSER_SUBMIT_CLICK_WORDS,
  BROWSER_SUBMIT_FALLBACK_EXTRA_WORDS,
  BROWSER_SUBMIT_NON_ACTION_LABELS,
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

const anyOf = (words: readonly string[]): string => `(?:${words.map(escapeRegExp).join('|')})`;

const LABELS = BROWSER_SUBMIT_NON_ACTION_LABELS;
/** Icons and punctuation around a label. An amount or a "#12" is not decoration: it is what gets paid. */
const DECORATION = '[^\\p{L}\\p{N}\\p{Sc}#]';
/** Chinese labels also carry a bare count badge ("提交记录 12"); in English "Pay slip 12" names a payment. */
const CJK_LABEL_END = '[^\\p{L}\\p{Sc}#]*$';
const LATIN_LABEL_END = `(?:${DECORATION}|\\(\\d+\\+?\\))*$`;

const LATIN_READ_VERB_REGEX = new RegExp(`^${DECORATION}*${anyOf(LABELS.latinReadVerbs)}\\s+`, 'u');
const LATIN_NOUN_WORDS = new Set<string>(LABELS.latinNounWords);
const LATIN_NOUN_LABEL_REGEX = new RegExp(
  `^${DECORATION}*(?:${anyOf([...LABELS.latinReadVerbs, ...LABELS.latinNounLabelLeads])}\\s+)*${anyOf(LABELS.latinNounLabels)}${LATIN_LABEL_END}`,
  'u',
);
const CJK_WHOLE_LABEL_REGEX = new RegExp(
  `^${anyOf(LABELS.cjkProgressLabels)}(?:\\.{3}|…)?$|^${DECORATION}*${anyOf(LABELS.cjkWholeLabelLeads)}*${anyOf(LABELS.cjkWholeLabels)}${CJK_LABEL_END}`,
  'u',
);
/** Tested from the action word on; a colon ends the noun and starts its value ("付款方式：微信"). */
const CJK_NOUN_LABEL_REGEX = new RegExp(
  `^${anyOf(LABELS.cjkNounLabels)}${anyOf(LABELS.cjkNounLabelTails)}?(?:[:：]|${CJK_LABEL_END})`,
  'u',
);

function normalizeLabel(value: string | undefined): string {
  return (value ?? '').replace(/\s+/gu, ' ').trim();
}

/** Whether the action word can be the object of the reading verb in front of it. */
function readsAsLatinObject(label: string, match: RegExpExecArray): boolean {
  return LATIN_NOUN_WORDS.has(match[0])
    || /^ \p{L}/u.test(label.slice(match.index + match[0].length));
}

function isCjkNounOrState(label: string, match: RegExpExecArray): boolean {
  const before = label.slice(0, match.index);
  return CJK_NOUN_LABEL_REGEX.test(label.slice(match.index))
    || (LABELS.cjkPrefixes.some((prefix) => before.endsWith(prefix))
      && !LABELS.cjkPrefixExceptions.some((ending) => before.endsWith(ending)));
}

function matchesLiveSubmitActionText(text: string): boolean {
  // Only A-Z is folded: the "iu" flags would also read "ſhow" as "show" and let page text pose as an exclusion.
  const label = text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
  if (LATIN_NOUN_LABEL_REGEX.test(label) || CJK_WHOLE_LABEL_REGEX.test(label)) return false;
  const objectStart = LATIN_READ_VERB_REGEX.exec(label)?.[0].length;
  for (const match of label.matchAll(LATIN_ACTION_REGEX)) {
    if (match.index !== objectStart || !readsAsLatinObject(label, match)) return true;
  }
  for (const match of label.matchAll(CJK_ACTION_REGEX)) {
    if (!isCjkNounOrState(label, match)) return true;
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
