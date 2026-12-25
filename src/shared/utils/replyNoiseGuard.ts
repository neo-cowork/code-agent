// ============================================================================
// Reply Noise Guard — Pure Shared No-Output Lookahead & Near-Duplicate Reply
// ============================================================================
// Adapted from Alma's shared/lib/noOutputReply.ts & shared/lib/duplicateReply.ts.
// Pure, zero side effects, zero host imports, CJK + English aware.
// Note: CJK sentinel words are stored as RegExp literals (exempt from UI CJK
// literal ratchets) because they parse model output rather than display copy.
// ============================================================================

const NO_OUTPUT_CJK_REGEXES: readonly RegExp[] = [
  /无输出/,
  /無輸出/,
  /没有输出/,
  /沒有輸出/,
  /无内容/,
  /出力なし/,
];

const NO_OUTPUT_ASCII_WORDS: readonly string[] = [
  'no output',
  'no_output',
  'nothing to report',
];

const NO_OUTPUT_WORD_LIST: readonly string[] = [
  ...NO_OUTPUT_ASCII_WORDS,
  ...NO_OUTPUT_CJK_REGEXES.map((re) => re.source),
];

const NO_OUTPUT_WORDS_SOURCE = `(?:no[_ ]output|nothing to report|${NO_OUTPUT_CJK_REGEXES.map((re) => re.source).join('|')})`;
const NO_OUTPUT_BARE = new RegExp(
  `^[\\s"'\`*_“”「」『』]*${NO_OUTPUT_WORDS_SOURCE}[\\s"'\`*_“”「」『』。.]*$`,
  'iu',
);
const NO_OUTPUT_TAIL = new RegExp(
  `[(（]\\s*${NO_OUTPUT_WORDS_SOURCE}\\s*[)）][\\s"'\`*_“”「」『』。.]*$`,
  'iu',
);
const NO_OUTPUT_BRACKET_STRAY = new RegExp(
  `^[\\s"'\`*_“”「」『』]*[(（]\\s*${NO_OUTPUT_WORDS_SOURCE}[^()（）\\n]{0,16}[)）][\\s"'\`*_“”「」『』。.]*$`,
  'iu',
);

const NO_OUTPUT_LEAD = /^[\s"'`*_“”「」『』]*/u;
const NO_OUTPUT_TRAIL = /^[\s"'`*_“”「」『』。.]*$/u;
const NO_OUTPUT_STRAY_REST = /^[^()（）\n]{0,16}(?:[)）][\s"'`*_“”「」『』。.]*)?$/u;

/**
 * Returns true when the entire reply is a no-output sentinel (bare, bracketed,
 * decorated, or bracketed with a short stray token inside). Narration before a
 * trailing sentinel does NOT match here.
 */
export function isWholeNoOutputSentinel(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return NO_OUTPUT_BARE.test(trimmed) || NO_OUTPUT_BRACKET_STRAY.test(trimmed);
}

/**
 * Returns true when a reply represents silence: either the entire text is a
 * no-output sentinel, or it ends with a bracketed no-output sentinel.
 */
export function isNoOutputSentinel(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return isWholeNoOutputSentinel(trimmed) || NO_OUTPUT_TAIL.test(trimmed);
}

/**
 * Streaming lookahead: returns true while a partial streamed reply could still
 * become a whole no-output sentinel (e.g. "(", "(no out", "NO_", "（无输").
 * Holding such partials prevents sentinel bubbles from flashing and vanishing.
 * Empty/whitespace returns false so thinking indicators remain visible.
 */
export function couldBecomeNoOutputSentinel(partialText: string): boolean {
  if (!partialText.trim()) return false;
  let rest = partialText.replace(NO_OUTPUT_LEAD, '');
  const bracketed = /^[(（]/u.test(rest);
  if (bracketed) {
    rest = rest.slice(1).replace(/^\s+/u, '');
  }
  const lower = rest.toLowerCase();
  if (!lower) return true;
  for (const word of NO_OUTPUT_WORD_LIST) {
    if (word.startsWith(lower)) return true;
    if (!lower.startsWith(word)) continue;
    const tail = lower.slice(word.length);
    if (bracketed ? NO_OUTPUT_STRAY_REST.test(tail) : NO_OUTPUT_TRAIL.test(tail)) {
      return true;
    }
  }
  return false;
}

/** Default time window within which near-identical replies count as duplicates (10 min). */
export const DUPLICATE_REPLY_WINDOW_MS = 10 * 60_000;
const DEFAULT_MIN_CHARS = 12;
const DEFAULT_OVERLAP_THRESHOLD = 0.7;

export interface NearDuplicateReplyOptions {
  /** Maximum gap between candidate and previous timestamps (ms). Default: 10 minutes. */
  windowMs?: number;
  /** Minimum character bigram overlap ratio in [0, 1]. Default: 0.7. */
  overlapThreshold?: number;
  /** Minimum normalized code-point length for both replies. Default: 12. */
  minChars?: number;
  /** Timestamp of the candidate reply (ms). Checked with previousTimestampMs when both provided. */
  candidateTimestampMs?: number;
  /** Timestamp of the previous reply (ms). Checked with candidateTimestampMs when both provided. */
  previousTimestampMs?: number;
  /** Bigram similarity metric. Default: 'containment' (Alma's rule). */
  similarityMetric?: 'containment' | 'dice' | 'jaccard';
  /** Maximum unshared bigrams allowed when candidate extends previous with new content. */
  maxAddedBigrams?: number;
}

function normalizeForDuplicateCheck(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function buildBigrams(normalized: string): Map<string, number> {
  const counts = new Map<string, number>();
  const chars = Array.from(normalized);
  for (let i = 0; i < chars.length - 1; i += 1) {
    const bigram = chars[i] + chars[i + 1];
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
  }
  return counts;
}

/**
 * Returns true when `candidate` is a near-duplicate of `previous` within the
 * configured time window and character bigram overlap threshold (CJK + Latin).
 * Short confirmations (e.g. "ok", "好的") below `minChars` always return false.
 */
export function isNearDuplicateReply(
  candidate: string | null | undefined,
  previous: string | null | undefined,
  opts?: NearDuplicateReplyOptions,
): boolean {
  const windowMs = opts?.windowMs ?? DUPLICATE_REPLY_WINDOW_MS;
  if (
    typeof opts?.candidateTimestampMs === 'number'
    && Number.isFinite(opts.candidateTimestampMs)
    && typeof opts?.previousTimestampMs === 'number'
    && Number.isFinite(opts.previousTimestampMs)
    && Math.abs(opts.candidateTimestampMs - opts.previousTimestampMs) > windowMs
  ) {
    return false;
  }

  const minChars = opts?.minChars ?? DEFAULT_MIN_CHARS;
  const overlapThreshold = opts?.overlapThreshold ?? DEFAULT_OVERLAP_THRESHOLD;
  const prevNorm = normalizeForDuplicateCheck(previous ?? '');
  const candNorm = normalizeForDuplicateCheck(candidate ?? '');

  if (Array.from(prevNorm).length < minChars || Array.from(candNorm).length < minChars) {
    return false;
  }
  if (prevNorm === candNorm) return true;

  const prevBigrams = buildBigrams(prevNorm);
  const candBigrams = buildBigrams(candNorm);
  let prevTotal = 0;
  for (const count of prevBigrams.values()) prevTotal += count;

  let candTotal = 0;
  let shared = 0;
  for (const [bigram, count] of candBigrams) {
    candTotal += count;
    shared += Math.min(count, prevBigrams.get(bigram) ?? 0);
  }
  if (candTotal === 0 || prevTotal === 0) return false;

  const metric = opts?.similarityMetric ?? 'containment';
  const score =
    metric === 'dice'
      ? (2 * shared) / (prevTotal + candTotal)
      : metric === 'jaccard'
        ? shared / (prevTotal + candTotal - shared)
        : shared / candTotal;

  if (score < overlapThreshold) return false;

  // Guard against false positives when candidate quotes previous and adds substantial new prose.
  const addedLimit = opts?.maxAddedBigrams ?? Math.max(20, candTotal * (1 - overlapThreshold));
  return candTotal - shared <= addedLimit;
}
