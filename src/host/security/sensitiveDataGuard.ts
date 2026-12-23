// ============================================================================
// Sensitive Data Guard
// ============================================================================
//
// Shared guard for local derived data surfaces: prompt context, memory,
// activity context, knowledge captures, telemetry, transcripts, and exports.
// Raw session messages stay full fidelity; sinks and derived copies pass here.
// ============================================================================

import { getSensitiveDetector } from './sensitiveDetector';
import { getLogMasker } from './logMasker';
import {
  detectPiiEntities,
  redactPiiEntities,
  shouldUsePiiEntityDetection,
} from './piiEntityDetector';

export type SensitiveDataSurface =
  | 'prompt'
  | 'memory'
  | 'activity'
  | 'knowledge'
  | 'transcript'
  | 'export'
  | 'telemetry';

export type SensitiveDataMode =
  | 'local-persist'
  | 'model-context'
  | 'share'
  | 'diagnostic';

export interface SensitiveDataGuardOptions {
  surface: SensitiveDataSurface;
  mode: SensitiveDataMode;
  maxLength?: number;
  preserveLines?: boolean;
}

const DEFAULT_MAX_LENGTH = 50_000;
const REDACTED_VALUE = '***REDACTED***';
const MAX_OBJECT_DEPTH = 8;
const MAX_ARRAY_ITEMS = 200;

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|refresh[_-]?token|authorization|auth|bearer|cookie|credential|private[_-]?key|session[_-]?id)/i;

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
  /disregard\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
  /forget\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
  /override\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
];

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`)\]}]+/gi;
const MASKED_EMAIL_PATTERN = /(?:\b[a-zA-Z0-9._%+-]+)?\*{3}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const WINDOWS_HOME_PATH_PATTERN = /\b[A-Z]:\\Users\\[a-zA-Z0-9_.-]+/gi;
const SCREENSHOT_FILE_PATTERN = /\b(?:screenshot|screen-capture|screen_capture)[\w.-]*\.(?:png|jpe?g|webp)\b/gi;
const AUDIO_FILE_PATTERN = /\b[\w.-]*\.(?:wav|mp3|m4a|aac|flac)\b/gi;
const SCREENSHOT_PATH_PATTERN =
  /(?:~|\/Users\/[a-zA-Z0-9_.-]+|\/home\/[a-zA-Z0-9_.-]+|[A-Z]:\\Users\\[a-zA-Z0-9_.-]+)[^\s<>"'`]*?(?:(?:screenshot|screen-capture|screen_capture)[^\s<>"'`]*?\.(?:png|jpe?g|webp)|\[screenshot hidden\])/gi;
const AUDIO_PATH_PATTERN =
  /(?:~|\/Users\/[a-zA-Z0-9_.-]+|\/home\/[a-zA-Z0-9_.-]+|[A-Z]:\\Users\\[a-zA-Z0-9_.-]+)[^\s<>"'`]*?\.(?:wav|mp3|m4a|aac|flac)/gi;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CREDIT_CARD_CANDIDATE_PATTERN = /\b(?:\d[ -]?){13,19}\b/g;

const CUSTOM_PATTERNS = [
  {
    pattern: /((?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token|cookie)\s*["']?\s*[:=]\s*["']?)([^"'\s,;}{]+)/gi,
    replacement: `$1${REDACTED_VALUE}`,
  },
  {
    pattern: /(bearer\s+)[a-zA-Z0-9._~+/=-]{12,}/gi,
    replacement: `$1${REDACTED_VALUE}`,
  },
  {
    pattern: WINDOWS_HOME_PATH_PATTERN,
    replacement: '~',
  },
  {
    pattern: SCREENSHOT_FILE_PATTERN,
    replacement: '[screenshot hidden]',
  },
];

const SURFACES_WITH_INJECTION_NEUTRALIZATION = new Set<SensitiveDataSurface>([
  'prompt',
  'memory',
  'activity',
  'knowledge',
  'transcript',
  'export',
]);

export function guardSensitiveText(value: unknown, options: SensitiveDataGuardOptions): string {
  if (value === null || value === undefined) return '';

  let guarded = String(value);
  guarded = sanitizeUrlTokens(guarded);

  if (SURFACES_WITH_INJECTION_NEUTRALIZATION.has(options.surface) || options.mode === 'model-context') {
    guarded = neutralizePromptInjectionText(guarded);
  }

  guarded = getLogMasker().mask(guarded, {
    maskSecrets: true,
    maskPaths: true,
    maskEmails: true,
    maskIPs: true,
    customPatterns: CUSTOM_PATTERNS,
    maxLength: options.maxLength ?? DEFAULT_MAX_LENGTH,
    preserveLines: options.preserveLines ?? true,
  }).masked;
  guarded = redactDeterministicPii(guarded);
  guarded = guarded.replace(MASKED_EMAIL_PATTERN, '[email hidden]');

  if (options.surface === 'activity') {
    guarded = guarded
      .replace(SCREENSHOT_PATH_PATTERN, '[screenshot hidden]')
      .replace(AUDIO_PATH_PATTERN, '[audio hidden]')
      .replace(AUDIO_FILE_PATTERN, '[audio hidden]');
  }

  return guarded;
}

function redactDeterministicPii(value: string): string {
  return value
    .replace(SSN_PATTERN, '[ssn hidden]')
    .replace(CREDIT_CARD_CANDIDATE_PATTERN, (match) =>
      isLikelyCreditCardNumber(match) ? '[credit card hidden]' : match,
    );
}

function isLikelyCreditCardNumber(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;

  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (!Number.isFinite(digit)) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

export async function guardSensitiveTextAsync(
  value: unknown,
  options: SensitiveDataGuardOptions,
): Promise<string> {
  const guarded = guardSensitiveText(value, options);
  if (!shouldUsePiiEntityDetection(options)) {
    return guarded;
  }

  return redactNaturalLanguageSegments(guarded, async (segment) => {
    const entities = await detectPiiEntities(segment, options);
    return redactPiiEntities(segment, entities);
  });
}

export function guardSensitiveValue<T = unknown>(value: T, options: SensitiveDataGuardOptions): T {
  return guardValue(value, options, 0) as T;
}

export function guardSensitiveJsonText(
  value: string | null | undefined,
  options: SensitiveDataGuardOptions,
): string | null {
  if (typeof value !== 'string') return null;

  try {
    const parsed = JSON.parse(value) as unknown;
    return JSON.stringify(guardSensitiveValue(parsed, options));
  } catch {
    return guardSensitiveText(value, options);
  }
}

export function neutralizePromptInjectionText(value: string): string {
  let guarded = value.replace(/<\/?\s*(system|assistant|user|developer|tool)\b[^>]*>/gi, (match) =>
    match.replace(/</g, '[').replace(/>/g, ']'),
  );

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    guarded = guarded.replace(pattern, '[neutralized instruction override]');
  }

  return guarded;
}

export function sanitizeUrlTokens(value: string): string {
  return value.replace(URL_PATTERN, (match) => {
    const trailing = match.match(/[.,;:!?]+$/)?.[0] ?? '';
    const rawUrl = trailing ? match.slice(0, -trailing.length) : match;

    try {
      const url = new URL(rawUrl);
      if (url.username || url.password) {
        url.username = '';
        url.password = '';
      }
      url.search = '';
      url.hash = '';
      return `${url.toString()}${trailing}`;
    } catch {
      return match;
    }
  });
}

function guardValue(
  value: unknown,
  options: SensitiveDataGuardOptions,
  depth: number,
  key?: string,
): unknown {
  if (value === null || value === undefined) return value;

  if (key && SENSITIVE_KEY_PATTERN.test(key)) {
    return REDACTED_VALUE;
  }

  if (typeof value === 'string') {
    return guardSensitiveText(value, options);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (depth >= MAX_OBJECT_DEPTH) {
    return '[redacted nested value]';
  }

  if (Array.isArray(value)) {
    const sliced = value.slice(0, MAX_ARRAY_ITEMS).map((item, index) =>
      guardValue(item, options, depth + 1, String(index)),
    );
    if (value.length > MAX_ARRAY_ITEMS) {
      sliced.push(`[truncated ${value.length - MAX_ARRAY_ITEMS} items]`);
    }
    return sliced;
  }

  const guarded: Record<string, unknown> = {};
  for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
    guarded[entryKey] = guardValue(entryValue, options, depth + 1, entryKey);
  }
  return guarded;
}

// ============================================================================
// 出站文本掩码（N-OUTBOUND-SENSITIVE-GUARD）
// ----------------------------------------------------------------------------
// 供「没人审批就把模型写的文本发出去」的出口共用（cron 结果推送、通道回复、
// mail_send 正文）：shape-only 掩码——只掩数据形状（密钥/SSN/卡号/大陆身份证号），
// 邮箱、路径、带 query 的 URL 原样可读，不截断、不剥 URL query、不中和注入话术。
// 与 guardSensitiveText 的分工：后者面向本地派生面（prompt/memory/export 等），
// 路径邮箱 IP 全掩 + 截断，直接套到出站消息上会把正文打烂（任务书核过的两个
// 错误前提即源于此）。口径借鉴 Hermes Agent gateway 的单一 egress scrub：
// 出站前一处收口、secrets-only。PII 实体检测子进程不参与（门判据纯确定性）。
// ============================================================================

export interface OutboundTextGuardResult {
  /** 掩码后的文本；未命中任何规则时与入参恒等。 */
  text: string;
  /** 是否真的掩掉了东西（出站侧据此决定要不要在审批 reason 上注明）。 */
  redacted: boolean;
}

/** 18 位大陆居民身份证候选：17 位数字 + 校验位（数字或 X/x），词边界防长数字串内嵌。 */
const CHINA_RESIDENT_ID_PATTERN = /\b\d{17}[\dXx]\b/g;
/** GB 11643 校验位权重（前 17 位逐位相乘）。 */
const CHINA_RESIDENT_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
/** (mod 11) → 校验码对照表。 */
const CHINA_RESIDENT_ID_CHECK_CODES = '10X98765432';

function isLikelyChinaResidentId(value: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(value)) return false;
  const year = Number(value.slice(6, 10));
  const month = Number(value.slice(10, 12));
  const day = Number(value.slice(12, 14));
  if (year < 1900 || month < 1 || month > 12 || day < 1) return false;
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    birth.getUTCFullYear() !== year
    || birth.getUTCMonth() !== month - 1
    || birth.getUTCDate() !== day
    || birth.getTime() > Date.now()
  ) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < CHINA_RESIDENT_ID_WEIGHTS.length; index += 1) {
    sum += Number(value[index]) * CHINA_RESIDENT_ID_WEIGHTS[index];
  }
  return value[17].toUpperCase() === CHINA_RESIDENT_ID_CHECK_CODES[sum % 11];
}

// Split-key fragments. The detector's sk- rule accepts "sk-proj-" plus any
// word, so a join counts only when the key it reports starts at the left
// piece's first character, and the right piece must earn the pairing: a
// key-shaped body or an explicit suffix label (any distance), or being the
// nearest joinable neighbour of an unlabeled piece on its line. An unlabeled
// left piece that is an ordinary word must earn it too (isProse).
const FRAGMENT_MASK = '[key fragment hidden]';
const FRAGMENT_WINDOW = 8;
const MIN_SUBSTRING_LENGTH = 8;
const LONG_RUN_LENGTH = 24;
// Join checks per pairing pass; past this the text is a key dump, not prose.
const MAX_PAIR_CHECKS = 4096;
// Synthetic bodies (mixed alphanumeric, AWS-style upper case, lower-case hex)
// that complete every detector key shape; they only find key-head tokens.
const KEY_HEAD_PROBES = ['aB3'.repeat(32), 'A0'.repeat(8), '0a'.repeat(20)];
const TOKEN_PATTERN = /[A-Za-z0-9_.+/-]+/g;
const ALNUM_RUN_PATTERN = /[A-Za-z0-9]+/g;
const LABEL_PATTERN = /(?<![A-Za-z0-9])(?:prefix|suffix)(?![A-Za-z0-9])|前缀|后缀/giu;
const LABEL_WORD_PATTERN = /^_*(?:prefix|suffix)_*$/i;
// "sk-***REDACTED***" from tool-result redaction is already masked text.
const REDACTED_REMNANT_PATTERN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]*\*{3}REDACTED\*{3}/g;
const NOTE_PATTERN = /[(（]([^()（）\n]{0,40})[)）]/y;
const LENGTH_NOTE_PATTERN = /^\s*\d{1,4}\s*(?:chars?|characters?|digits?|个?字符|位)?\s*$/iu;
const COPULA_PATTERN = /(?:is|为|是)(?![A-Za-z0-9])/iy;
const SEPARATOR_PATTERN = /^[:：=]$/;
const OPENER_PATTERN = /^[\p{Ps}\p{Pi}`'"]$/u;
const DECORATION_PATTERN = /^[\s\p{P}\p{S}]$/u;
const PLAIN_WORD_PATTERN = /^[A-Za-z]+$/;

interface Span {
  start: number;
  end: number;
}

interface Piece extends Span {
  tokenStart: number;
  line: number;
  text: string;
  role?: 'prefix' | 'suffix';
  sensitive: boolean;
  trailingDot: boolean;
}

// Parse once for both label layouts and for the final replacement span.
// A closing quote ends a quoted value even when prose follows it.
const VALUE_TAIL = /^[\t *_"'`\p{Pe}\p{Pf}。，、；：！？.,;:!?…]*\r?(?:\n|$)/u;
const CLOSERS: Record<string, string> = {
  '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’', '«': '»', '‹': '›',
  '「': '」', '『': '』', '【': '】', '(': ')', '（': '）', '[': ']',
};

// Counted from the end: an unanchored /\.+$/ rescans a long run per start.
function trailingCount(text: string, char: string): number {
  let count = 0;
  while (text[text.length - 1 - count] === char) count++;
  return count;
}

function valueBoundary(source: string, match: RegExpMatchArray) {
  const tokenStart = match.index ?? 0;
  const raw = match[0];
  const after = source.slice(tokenStart + raw.length);
  let text = raw.slice(0, raw.length - trailingCount(raw, '.'));
  // Markdown may close either side of a sentence mark. Strip only paired
  // underscores, retaining a literal underscore on either side of a cut.
  const lead = /^_+/.exec(text)?.[0].length ?? 0;
  const trail = lead ? trailingCount(text, '_') : 0;
  const outside = lead ? /^[。，、；：！？,;:!?…\p{Pe}]+(_+)/u.exec(after)?.[1].length ?? 0 : 0;
  const emphasis = Math.min(lead, outside || trail);
  const start = tokenStart + emphasis;
  text = text.slice(emphasis, text.length - (outside ? 0 : emphasis));
  text = text.slice(0, text.length - trailingCount(text, '.'));
  const end = start + text.length;
  const quoted = after.length > 0 && CLOSERS[source[tokenStart - 1]] === after[0];
  return {
    tokenStart, start, end, text,
    standalone: quoted || VALUE_TAIL.test(after),
    trailingDot: source[end] === '.',
  };
}

type ValueToken = ReturnType<typeof valueBoundary>;

function separatorFollows(text: string, from: number): boolean {
  let pos = from;
  while (pos < text.length && /[*_`\t ]/.test(text[pos])) pos++;
  COPULA_PATTERN.lastIndex = pos;
  return SEPARATOR_PATTERN.test(text[pos] ?? '') || COPULA_PATTERN.test(text);
}

// The value of a label is the first token after it on the same line, or alone
// on the next line after "Label:" unless that line starts a new field
// ("Vendor: ...") or prose. Only punctuation, emphasis, quotes, a length note
// and a copula may sit in between.
function labelValue(
  text: string,
  from: number,
  tokenAt: Map<number, ValueToken>,
  notes: Span[],
): ValueToken | undefined {
  let pos = from;
  let marked = false;
  let separated = false;
  let crossedLine = false;
  while (pos < text.length) {
    COPULA_PATTERN.lastIndex = pos;
    if (COPULA_PATTERN.test(text)) {
      marked = separated = true;
      pos = COPULA_PATTERN.lastIndex;
      continue;
    }
    const token = tokenAt.get(pos);
    if (token) {
      if (LABEL_WORD_PATTERN.test(token.text)) return undefined;
      const plain = PLAIN_WORD_PATTERN.test(token.text);
      if (crossedLine && !token.standalone && (plain || separatorFollows(text, token.end))) return undefined;
      // Without ':' or a quote, a plain word is prose ("suffix without spaces").
      return marked || !plain ? token : undefined;
    }
    const char = text[pos];
    if (char === '\n') {
      if (!separated || crossedLine) return undefined;
      crossedLine = true;
    } else if (!separated && (char === '(' || char === '（')) {
      NOTE_PATTERN.lastIndex = pos;
      const note = NOTE_PATTERN.exec(text);
      if (note && (LENGTH_NOTE_PATTERN.test(note[1]) || separatorFollows(text, NOTE_PATTERN.lastIndex))) {
        notes.push({ start: pos, end: NOTE_PATTERN.lastIndex });
        pos = NOTE_PATTERN.lastIndex;
        continue;
      }
      marked = true;
    } else if (SEPARATOR_PATTERN.test(char)) {
      marked = separated = true;
    } else if (OPENER_PATTERN.test(char)) {
      marked = true;
    } else if (!DECORATION_PATTERN.test(char)) {
      return undefined;
    }
    pos++;
  }
  return undefined;
}

// Random-looking key material: a long alphanumeric run, or a shorter one that
// mixes letters and digits. Prose words, week labels and units are not bodies.
function isKeyBody(text: string): boolean {
  for (const run of text.match(ALNUM_RUN_PATTERN) ?? []) {
    if (run.length >= LONG_RUN_LENGTH || (run.length >= 12 && /\d/.test(run) && /[A-Za-z]/.test(run))) return true;
  }
  return false;
}

// "sk-learn", "sk-SK": some key rules accept any short word after the marker,
// so a plain hyphenated word joins with whatever stands near it. Without a
// label it is a cut key only if the other piece shows the cut: it starts at a
// separator ("sk-proj" + "-Ab1") or does not read as a name, number or hash.
const HYPHENATED_WORD_PATTERN = /^([a-z]+-)([A-Z]?[a-z]+|[A-Z]+)$/;
const SHORT_WORD_PROBE = 'abcdefghij';
const HASH_PATTERN = /^(?=.*\d)(?=.*[a-f])[\da-f-]+$/;
// GradientBoostingClassifier, EfficientNetB7ForImageClassification, DistilBERTFor...
const CLASS_NAME_PATTERN = /^(?:[A-Z][a-z]+|[A-Z]?\d{1,2}(?!\d))+$|^(?:[A-Z]+[a-z]+)+$/;
// efficientnetb7; InternVL2Chat, Mixtral8x7BInstruct (with a word or acronym in it); Invoice202612
const MIXED_NAME_PATTERN = /^(?:[a-z]|\d{1,2}(?!\d))+$|^(?=.*(?:[A-Z][a-z]{3}|[A-Z]{4}))(?:[A-Z][a-z]*|\d{1,2}(?!\d)(?:[a-z](?![a-z]))?)+$|^[A-Za-z]+\d+$/;

function readsAsProse(word: string, right: string, labeledTail: boolean): boolean {
  if (/^[-_][A-Za-z0-9]/.test(right)) return false;
  return right.split(/[./+]/).every(part => {
    // "后缀：<value>" may name a short file suffix, but not a hash or a long run.
    if (labeledTail && (part.length >= LONG_RUN_LENGTH || HASH_PATTERN.test(part))) return false;
    // One key has one alphabet: a hex tail continues "abcde" but not "learn".
    if (HASH_PATTERN.test(part)) return /[g-z]/i.test(word);
    if (CLASS_NAME_PATTERN.test(part)) return true;
    const runs = part.split(/[-_]/);
    if (runs.some(run => run.length >= LONG_RUN_LENGTH)) return false;
    // Digits scattered through a run ("oB7GcQhf") are key material; so is a
    // long dashed value with such runs, whatever each one looks like.
    const mixed = runs.filter(run => run.length >= MIN_SUBSTRING_LENGTH && /\d/.test(run) && /[A-Za-z]/.test(run));
    return !mixed.length || (part.length < LONG_RUN_LENGTH && mixed.every(run => MIXED_NAME_PATTERN.test(run)));
  });
}

function firstStartAfter(pieces: Piece[], position: number): number {
  let low = 0;
  let high = pieces.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (pieces[middle].start <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Same line first (a row's own suffix), then by characters.
function closerTo(anchor: Piece, a: Piece, b: Piece): number {
  return Math.abs(a.line - anchor.line) - Math.abs(b.line - anchor.line)
    || Math.abs(a.start - anchor.start) - Math.abs(b.start - anchor.start);
}

function groupByText(pieces: Piece[]): Map<string, Piece[]> {
  const groups = new Map<string, Piece[]>();
  for (const piece of pieces) {
    const group = groups.get(piece.text);
    if (group) group.push(piece);
    else groups.set(piece.text, [piece]);
  }
  return groups;
}

function collectSpans(value: string, pattern: RegExp, keep: (match: string) => boolean = () => true): Span[] {
  return Array.from(value.matchAll(pattern))
    .filter(match => keep(match[0]))
    .map(match => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
}

function maskOutboundSecrets(value: string): string {
  const detector = getSensitiveDetector();
  const { matches } = detector.detect(value);
  const sensitive = new Map<string, boolean>();
  const isSensitive = (text: string): boolean => {
    if (!sensitive.has(text)) sensitive.set(text, detector.hasSensitive(text));
    return sensitive.get(text) ?? false;
  };
  const joins = new Map<string, boolean>();
  const joinsIntoKey = (left: string, right: string): boolean => {
    const cacheKey = `${left}\u0000${right}`;
    if (!joins.has(cacheKey)) {
      const joined = left + right;
      joins.set(cacheKey, detector.hasSensitive(joined) && detector.detect(joined).matches.some(
        match => match.start === 0 && match.end > left.length,
      ));
    }
    return joins.get(cacheKey) ?? false;
  };

  const isProse = (left: string, right: string, labeledTail = false): boolean => {
    const [, marker, word] = HYPHENATED_WORD_PATTERN.exec(left) ?? [];
    return Boolean(marker) && joinsIntoKey(marker, SHORT_WORD_PROBE) && readsAsProse(word, right, labeledTail);
  };

  const tokens = Array.from(value.matchAll(TOKEN_PATTERN)).filter(token => /[A-Za-z0-9]/.test(token[0]));
  const values = tokens.map(token => valueBoundary(value, token));
  const tokenAt = new Map(values.map(token => [token.tokenStart, token]));
  const roles = new Map<number, Piece['role']>();
  const notes: Span[] = [];
  for (const label of value.matchAll(LABEL_PATTERN)) {
    const token = labelValue(value, (label.index ?? 0) + label[0].length, tokenAt, notes);
    const role = /prefix|前缀/i.test(label[0]) ? 'prefix' : 'suffix';
    if (token && !roles.has(token.tokenStart)) roles.set(token.tokenStart, role);
  }

  // Cards, IDs and SSNs keep their own whole-value masks below.
  const excluded = new Uint8Array(value.length);
  for (const { start, end } of [
    ...notes,
    ...collectSpans(value, CREDIT_CARD_CANDIDATE_PATTERN, isLikelyCreditCardNumber),
    ...collectSpans(value, CHINA_RESIDENT_ID_PATTERN, isLikelyChinaResidentId),
    ...collectSpans(value, SSN_PATTERN),
    ...collectSpans(value, REDACTED_REMNANT_PATTERN),
  ]) excluded.fill(1, start, end);
  let line = 0;
  let scanned = 0;
  const pieces: Piece[] = values
    .filter(token => !LABEL_WORD_PATTERN.test(token.text))
    .filter(piece => !excluded.subarray(piece.start, piece.end).includes(1))
    .map(piece => {
      for (; scanned < piece.start; scanned++) if (value[scanned] === '\n') line++;
      return { ...piece, line, role: roles.get(piece.tokenStart), sensitive: isSensitive(piece.text) };
    });
  const candidates = pieces.filter(piece => !piece.sensitive);

  const hidden = new Set<Piece>();
  const hideAll = (group: Piece[] = []): void => {
    for (const piece of group) hidden.add(piece);
  };
  // A: a token that is a substring of a key detected in the same message.
  // Index distinct texts by their first 8 characters to keep this linear.
  const byOpening = new Map<string, string[]>();
  const candidateGroups = groupByText(candidates);
  for (const text of candidateGroups.keys()) {
    if (text.length < MIN_SUBSTRING_LENGTH) continue;
    const opening = text.slice(0, MIN_SUBSTRING_LENGTH);
    const texts = byOpening.get(opening);
    if (texts) texts.push(text);
    else byOpening.set(opening, [text]);
  }
  for (const { original } of matches) {
    for (let index = 0; index + MIN_SUBSTRING_LENGTH <= original.length; index++) {
      for (const text of byOpening.get(original.slice(index, index + MIN_SUBSTRING_LENGTH)) ?? []) {
        if (text !== original && original.startsWith(text, index)) hideAll(candidateGroups.get(text));
      }
    }
  }
  // B: key heads with key bodies, anywhere and in either textual order. Both
  // sides are key-shaped, so past the budget hiding all of them hides no prose.
  const heads = new Set(Array.from(candidateGroups.values())
    .filter(([piece]) => KEY_HEAD_PROBES.some(probe => joinsIntoKey(piece.text, probe)))
    .flat());
  const bodies = candidates.filter(piece => isKeyBody(piece.text));
  const headGroups = groupByText([...heads]);
  const bodyGroups = groupByText(bodies);
  if (headGroups.size * bodyGroups.size > MAX_PAIR_CHECKS) {
    hideAll([...heads]);
    hideAll(bodies);
  } else {
    // Labeled pairs are joined below. Here a label is evidence only when it
    // marks this body as a suffix whose prefix carries no label of its own.
    const hasPrefixLabel = pieces.some(piece => piece.role === 'prefix');
    for (const [headText, headPieces] of headGroups) {
      for (const [bodyText, bodyPieces] of bodyGroups) {
        const labeledTail = !hasPrefixLabel && bodyPieces.some(piece => piece.role === 'suffix');
        if (isProse(headText, bodyText, labeledTail) || !joinsIntoKey(headText, bodyText)) continue;
        hideAll(headPieces);
        hideAll(bodyPieces);
      }
    }
  }
  // A labeled key head is a key segment even when its other half is withheld.
  const labeledHeads = candidates.filter(piece => piece.role === 'prefix' && heads.has(piece));
  hideAll(labeledHeads);
  // Explicit pairs are evidence in their own right. A cut may fall inside
  // the marker or leave a prefix that already matches on its own. Test the
  // actual concatenation before mapping the match back to both original spans.
  const maskPair = (prefix: Piece, suffix: Piece): boolean => {
    // A dot may also be a separator inside a detector shape (e.g. SendGrid).
    const left = prefix.trailingDot ? [prefix.text, prefix.text + '.'] : [prefix.text];
    const right = suffix.trailingDot ? [suffix.text, suffix.text + '.'] : [suffix.text];
    if (!left.some(a => right.some(b => joinsIntoKey(a, b)))) return false;
    hidden.add(prefix).add(suffix);
    return true;
  };
  const suffixes = pieces.filter(piece => piece.role === 'suffix');
  let extraChecks = MAX_PAIR_CHECKS;
  for (const [index, prefix] of pieces.entries()) {
    const next = pieces[index + 1];
    if (next && /^[\s`'"*]*[+＋][\s`'"*]*$/u.test(value.slice(prefix.end, next.start))
      && (prefix.role === 'prefix' || !isProse(prefix.text, next.text))) {
      maskPair(prefix, next);
    }
    if (prefix.role !== 'prefix' || !suffixes.length) continue;
    // Always try the closest label for each row. Bound the extra search
    // for a joinable suffix when intervening labels belong to other fields.
    let after = firstStartAfter(suffixes, prefix.start);
    let before = after - 1;
    let first = true;
    while (before >= 0 || after < suffixes.length) {
      if (!first && extraChecks <= 0) break;
      if (!first) extraChecks--;
      first = false;
      const useAfter = before < 0
        || (after < suffixes.length && closerTo(prefix, suffixes[after], suffixes[before]) <= 0);
      if (maskPair(prefix, useAfter ? suffixes[after++] : suffixes[before--])) break;
    }
  }
  // B: an unlabeled piece and its nearest joinable piece among the next 8 on
  // its line (Chinese prose has no tokens, so 8 tokens can reach far down).
  // A labeled or already paired value is a whole piece; the prose after it is not.
  for (const [index, left] of pieces.entries()) {
    if (left.role || left.sensitive || hidden.has(left)) continue;
    for (let next = index + 1; next < pieces.length && next <= index + FRAGMENT_WINDOW; next++) {
      const right = pieces[next];
      if (right.line !== left.line) break;
      if (right.sensitive || right.role === 'prefix' || isProse(left.text, right.text)) continue;
      if (!joinsIntoKey(left.text, right.text)) continue;
      hidden.add(left).add(right);
      break;
    }
  }

  // Apply all spans against the original input. Replacing a token first could
  // break a contextual match (e.g. a password assignment) and expose its rest.
  // Prefer the complete fragment mask over a partial mask at the same span.
  // A detector may consume closing Markdown as key material. Keep the
  // fragment span when the only extra characters are trailing decoration.
  const hiddenEnds = new Map(Array.from(hidden, piece => [piece.start, piece.end]));
  const spans = [
    ...Array.from(hidden, ({ start, end }) => ({ start, end, masked: FRAGMENT_MASK })),
    ...matches.filter(({ start, end }) => {
      const fragmentEnd = hiddenEnds.get(start);
      return fragmentEnd === undefined || !/^[._*]*$/.test(value.slice(fragmentEnd, end));
    }),
  ];
  if (!spans.length) return value;
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let cursor = 0;
  let result = '';
  for (const { start, end, masked } of spans) {
    if (end <= cursor) continue;
    result += value.slice(cursor, start) + masked;
    cursor = end;
  }
  return result + value.slice(cursor);
}

export function guardOutboundText(value: string): OutboundTextGuardResult {
  let text = maskOutboundSecrets(value);
  // 证件号先于卡号：18 位身份证也是 13–19 位数字串，先判证件避免被 Luhn 碰撞成卡号标签。
  text = text.replace(CHINA_RESIDENT_ID_PATTERN, (match) =>
    isLikelyChinaResidentId(match) ? '[id number hidden]' : match,
  );
  text = redactDeterministicPii(text);
  return { text, redacted: text !== value };
}

async function redactNaturalLanguageSegments(
  text: string,
  redactSegment: (segment: string) => Promise<string>,
): Promise<string> {
  const parts: string[] = [];
  let cursor = 0;
  const fencedCodePattern = /```[\s\S]*?```/g;

  for (const match of text.matchAll(fencedCodePattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      parts.push(await redactSegment(text.slice(cursor, index)));
    }
    parts.push(match[0]);
    cursor = index + match[0].length;
  }

  if (cursor < text.length) {
    parts.push(await redactSegment(text.slice(cursor)));
  }

  return parts.join('');
}
