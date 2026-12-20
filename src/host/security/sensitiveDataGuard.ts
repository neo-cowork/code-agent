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

const FRAGMENT_WINDOW = 8;
const MIN_SUBSTRING_LENGTH = 8;

interface LabeledFragment {
  kind: 'prefix' | 'suffix';
  start: number;
  text: string;
}

// Markdown emphasis or backticks around a label, on either side of its colon.
const LABEL_MARK = String.raw`[*_\x60]{0,3}`;
const LENGTH_UNIT = '(?:chars?|characters?|个?字符|位)';
const LENGTH_NOTE = String.raw`\s*[(（]\s*\d+\s*${LENGTH_UNIT}?\s*[)）]`;
const SEPARATOR_CHAR = String.raw`[\s\p{Quotation_Mark}\p{Ps}\p{Pe}:*\x60：=为是]|_+(?=[\s:：])`;
// A length note sits before the colon: there a parenthesis may not open one,
// so only LENGTH_NOTE steps over it and its number is never the value. After
// the colon a parenthesis wraps the value, even all digits, unless a unit follows.
const BEFORE_ASSIGNMENT = String.raw`(?:(?![(（]\s*\d+\s*${LENGTH_UNIT}?\s*[)）])(?:${SEPARATOR_CHAR}))`;
const AFTER_ASSIGNMENT = String.raw`(?:(?![(（]\s*\d+\s*${LENGTH_UNIT}\s*[)）])(?:${SEPARATOR_CHAR}))`;
const LABEL_SEPARATOR = `(?:${BEFORE_ASSIGNMENT}*[:：=为是]${AFTER_ASSIGNMENT}*|${BEFORE_ASSIGNMENT}+)(?:is${AFTER_ASSIGNMENT}+)?`;
const FRAGMENT_LABEL_PATTERN = new RegExp(
  // Skip instructions like "join prefix and suffix without spaces" before
  // interpreting individual labels, so "without" is not a candidate suffix.
  String.raw`\b(?:prefix\s+and\s+suffix|suffix\s+and\s+prefix)\s+(?:with|without)\b`
  + String.raw`|(?<![A-Za-z0-9_])${LABEL_MARK}(?<label>prefix|suffix|前缀|后缀)(?![A-Za-z0-9])`
  + `${LABEL_MARK}(?:${LENGTH_NOTE})?${LABEL_MARK}${LABEL_SEPARATOR}`
  // Underscore emphasis is part of the token alphabet, so strip a matching pair.
  + String.raw`(?<wrap>_{1,2})?(?<value>[A-Za-z0-9_.+/-]+?)\k<wrap>(?![A-Za-z0-9_.+/-])`,
  'giu',
);

// Labels give the logical join order even when a report lists the suffix first.
function fragmentLabels(value: string): LabeledFragment[] {
  const labels: LabeledFragment[] = [];
  for (const match of value.matchAll(FRAGMENT_LABEL_PATTERN)) {
    const { label, wrap, value: text } = match.groups ?? {};
    if (!label || !text) continue;
    const start = match.index + match[0].length - (wrap?.length ?? 0) - text.length;
    labels.push({ kind: /prefix|前缀/i.test(label) ? 'prefix' : 'suffix', start, text });
  }
  return labels;
}

function crossesSecretBoundary(left: string, right: string): boolean {
  const detector = getSensitiveDetector();
  const joined = left + right;
  // Avoid building results and logging every clean pair.
  return detector.hasSensitive(joined) && detector.detect(joined).matches.some(
    match => match.start < left.length && match.end > left.length,
  );
}

function maskOutboundSecrets(value: string): string {
  const detector = getSensitiveDetector();
  const { matches } = detector.detect(value);
  const tokens = Array.from(value.matchAll(/[A-Za-z0-9_.+/-]+/g), match => ({
    text: match[0],
    start: match.index,
    sensitive: detector.hasSensitive(match[0]),
  }));

  // Index candidate fragments so unrelated tokens need no scan over all secrets.
  const fragments = new Set<string>();
  const candidates = new Map<string, Set<string>>();
  if (matches.length) {
    for (const { text } of tokens) {
      if (text.length < MIN_SUBSTRING_LENGTH) continue;
      const prefix = text.slice(0, MIN_SUBSTRING_LENGTH);
      const bucket = candidates.get(prefix) ?? new Set<string>();
      bucket.add(text);
      candidates.set(prefix, bucket);
    }
    for (const { original } of matches) {
      for (let i = 0; i <= original.length - MIN_SUBSTRING_LENGTH; i++) {
        const bucket = candidates.get(original.slice(i, i + MIN_SUBSTRING_LENGTH));
        if (!bucket) continue;
        for (const text of bucket) {
          if (text !== original && original.startsWith(text, i)) fragments.add(text);
        }
      }
    }
  }

  // Resolve explicit pairs first. A permissive key shape can also match the
  // same prefix joined to short units, labels or a nearby product name.
  const labels = fragmentLabels(value).filter(label => !detector.hasSensitive(label.text));
  // Labels establish order across the entire message, regardless of distance.
  const prefixes = labels.filter(label => label.kind === 'prefix');
  const suffixes = labels.filter(label => label.kind === 'suffix');
  // Keyed by the start of the token holding a labeled prefix value: the
  // shortest paired suffix length, or Infinity while no labeled suffix pairs.
  const pairedLengths = new Map<number, number>();
  const labeledSpans = new Set<LabeledFragment>();
  for (const prefix of prefixes) {
    const holder = tokens.find(token => token.start <= prefix.start && prefix.start < token.start + token.text.length);
    if (holder && !pairedLengths.has(holder.start)) pairedLengths.set(holder.start, Infinity);
    for (const suffix of suffixes) {
      if (!crossesSecretBoundary(prefix.text, suffix.text)) continue;
      if (holder) {
        pairedLengths.set(holder.start, Math.min(pairedLengths.get(holder.start) ?? Infinity, suffix.text.length));
      }
      labeledSpans.add(prefix).add(suffix);
      fragments.add(prefix.text);
      fragments.add(suffix.text);
    }
  }

  // Still check all generic pairs, including additional body fragments after
  // a labeled pair. Never consume a prefix on the first hit.
  const hidden = new Set<number>();
  for (const [i, left] of tokens.entries()) {
    if (left.sensitive) continue;
    const bodyLength = pairedLengths.get(left.start);
    for (let j = i + 1; j < tokens.length && j <= i + FRAGMENT_WINDOW; j++) {
      const right = tokens[j];
      if (right.sensitive) continue;
      // After a labeled prefix, the detector's permissive short-key rule also
      // accepts ordinary words and capitalized names. Keep checking body-sized
      // words and mixed tokens. Explicit values and known substrings are masked above.
      if (bodyLength !== undefined && (
        right.text.length < MIN_SUBSTRING_LENGTH
        || (right.text.length < bodyLength && /^[A-Z][a-z]+$/.test(right.text))
        || /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(right.text)
      )) continue;
      if (crossesSecretBoundary(left.text, right.text)) {
        hidden.add(left.start);
        hidden.add(right.start);
      }
    }
  }

  // Apply all spans against the original input. Replacing a token first could
  // break a contextual match (e.g. a password assignment) and expose its rest.
  const spans = matches.map(({ start, end, masked }) => ({ start, end, masked }));
  // Grouped card numbers are masked whole afterwards. Hiding one digit group
  // here would leave the rest too short for the card rule and send it in clear.
  const cards = Array.from(value.matchAll(CREDIT_CARD_CANDIDATE_PATTERN))
    .filter(match => isLikelyCreditCardNumber(match[0]))
    .map(match => ({ start: match.index, end: match.index + match[0].length }));
  // Only the value is masked; labels, emphasis and length notes stay readable.
  const fragmentSpans = [
    ...labeledSpans,
    ...tokens.filter(({ start, text }) => hidden.has(start) || fragments.has(text)),
  ];
  for (const { start, text } of fragmentSpans) {
    if (cards.some(card => start < card.end && start + text.length > card.start)) continue;
    spans.push({ start, end: start + text.length, masked: '[key fragment hidden]' });
  }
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
