// ============================================================================
// Sensitive Data Guard
// ============================================================================
//
// Shared guard for local derived data surfaces: prompt context, memory,
// activity context, knowledge captures, telemetry, transcripts, and exports.
// Raw session messages stay full fidelity; sinks and derived copies pass here.
// ============================================================================

import { getSensitiveDetector } from './sensitiveDetector';
import { findTaintedSecretSpans } from './secretTaintRegistry';
import { extractSecretValuesFromText } from './secretTaintExtractor';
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

export interface OutboundTextGuardOptions {
  /** Session owning the outbound reply; isolates session-scoped secret taints. */
  sessionId?: string;
}

// Primary defense: in-memory HMAC taint index (secretTaintRegistry) catches
// fragments of known real secrets regardless of split count, order, separators,
// line breaks, or labels.
// Fallback layer: narrow stateless rule pairing ONLY explicit Prefix/Suffix
// labels whose concatenation matches sensitiveDetector. No unlabeled window
// guessing or prose/model-name heuristics.
const FRAGMENT_MASK = '[key fragment hidden]';
const MAX_EXPLICIT_PAIR_CHECKS = 256;
const TOKEN_PATTERN = /[A-Za-z0-9_.-]+/g;
const LABEL_PATTERN = /(?<![A-Za-z0-9])(?:prefix|suffix)(?![A-Za-z0-9])|前缀|后缀/giu;
const NOTE_PATTERN = /[(（]([^()（）\n]{0,40})[)）]/y;
const LENGTH_NOTE_PATTERN = /^\s*\d{1,4}\s*(?:chars?|characters?|digits?|个?字符|位)?\s*$/iu;
const COPULA_PATTERN = /(?:is|为|是)(?![A-Za-z0-9])/iy;
const SEPARATOR_PATTERN = /^[:：=]$/;
const OPENER_PATTERN = /^[\p{Ps}\p{Pi}`'"]$/u;
const DECORATION_PATTERN = /^[\s\p{P}\p{S}]$/u;
const PLAIN_WORD_PATTERN = /^[A-Za-z]+$/;
const REDACTED_REMNANT_PATTERN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]*\*{3}REDACTED\*{3}/g;

interface TextSpan {
  start: number;
  end: number;
}

interface LabeledPiece extends TextSpan {
  role: 'prefix' | 'suffix';
  line: number;
  text: string;
  trailingDot: boolean;
}

function trailingCount(text: string, char: string): number {
  let count = 0;
  while (text[text.length - 1 - count] === char) count += 1;
  return count;
}

function collectSpans(
  value: string,
  pattern: RegExp,
  keep?: (match: string) => boolean,
): TextSpan[] {
  const spans: TextSpan[] = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    if (!keep || keep(match[0])) spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

function trimTokenSpan(source: string, raw: string, tokenStart: number): { start: number; end: number; text: string; trailingDot: boolean } {
  let text = raw.slice(0, raw.length - trailingCount(raw, '.'));
  const after = source.slice(tokenStart + raw.length);
  const leadUnder = /^_+/.exec(text)?.[0].length ?? 0;
  const trailUnder = leadUnder ? trailingCount(text, '_') : 0;
  const outsideUnder = leadUnder ? /^[。，、；：！？,;:!?…\p{Pe}]+(_+)/u.exec(after)?.[1].length ?? 0 : 0;
  const emphasis = Math.min(leadUnder, outsideUnder || trailUnder);
  const start = tokenStart + emphasis;
  text = text.slice(emphasis, text.length - (outsideUnder ? 0 : emphasis));
  text = text.slice(0, text.length - trailingCount(text, '.'));
  const end = start + text.length;
  return { start, end, text, trailingDot: source[end] === '.' };
}

function separatorFollows(text: string, from: number, requireSameLineValue = false): boolean {
  let pos = from;
  while (pos < text.length && /[*_`\t ]/.test(text[pos])) pos += 1;
  const char = text[pos] ?? '';
  if (SEPARATOR_PATTERN.test(char)) {
    if (!requireSameLineValue) return true;
    let after = pos + 1;
    while (after < text.length && (text[after] === ' ' || text[after] === '\t')) after += 1;
    return after < text.length && text[after] !== '\n' && text[after] !== '\r';
  }
  COPULA_PATTERN.lastIndex = pos;
  return COPULA_PATTERN.test(text);
}

function readLabeledValue(
  text: string,
  from: number,
  tokenAt: Map<number, { start: number; end: number; text: string; trailingDot: boolean }>,
): { start: number; end: number; text: string; trailingDot: boolean } | undefined {
  let pos = from;
  let separated = false;
  let crossedLine = false;
  let opened = false;
  while (pos < text.length) {
    COPULA_PATTERN.lastIndex = pos;
    if (COPULA_PATTERN.test(text)) {
      separated = true;
      pos = COPULA_PATTERN.lastIndex;
      continue;
    }
    const token = tokenAt.get(pos);
    if (token) {
      if (/^_*(?:prefix|suffix)_*$/i.test(token.text)) return undefined;
      const closingQuote = opened && /^[\p{Pe}\p{Pf}`'"]/u.test(text[token.end] ?? '');
      if (crossedLine && !closingQuote && separatorFollows(text, token.end, true)) return undefined;
      if (crossedLine && !closingQuote && !opened && PLAIN_WORD_PATTERN.test(token.text) && /^[ \t]+\S/.test(text.slice(token.end))) return undefined;
      if (!separated && !opened && PLAIN_WORD_PATTERN.test(token.text)) return undefined;
      return token;
    }
    const char = text[pos];
    if (char === '\n') {
      if (!separated || crossedLine) return undefined;
      crossedLine = true;
    } else if (!separated && (char === '(' || char === '（')) {
      NOTE_PATTERN.lastIndex = pos;
      const note = NOTE_PATTERN.exec(text);
      if (note && (LENGTH_NOTE_PATTERN.test(note[1]) || separatorFollows(text, NOTE_PATTERN.lastIndex))) {
        pos = NOTE_PATTERN.lastIndex;
        continue;
      }
      opened = true;
    } else if (SEPARATOR_PATTERN.test(char)) {
      separated = true;
    } else if (OPENER_PATTERN.test(char)) {
      opened = true;
    } else if (!DECORATION_PATTERN.test(char)) {
      return undefined;
    }
    pos += 1;
  }
  return undefined;
}

function findExplicitPrefixSuffixSpans(
  value: string,
  detector: ReturnType<typeof getSensitiveDetector>,
  excluded: Uint8Array,
): TextSpan[] {
  const tokenAt = new Map<number, { start: number; end: number; text: string; trailingDot: boolean }>();
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(value)) !== null) {
    if (!/[A-Za-z0-9]/.test(match[0])) continue;
    const trimmed = trimTokenSpan(value, match[0], match.index);
    if (!trimmed.text || excluded.subarray(trimmed.start, trimmed.end).includes(1)) continue;
    tokenAt.set(match.index, trimmed);
  }

  const labeled: LabeledPiece[] = [];
  const seen = new Set<number>();
  LABEL_PATTERN.lastIndex = 0;
  while ((match = LABEL_PATTERN.exec(value)) !== null) {
    const token = readLabeledValue(value, match.index + match[0].length, tokenAt);
    if (!token || seen.has(token.start)) continue;
    seen.add(token.start);
    const role = /prefix|前缀/i.test(match[0]) ? 'prefix' : 'suffix';
    const line = value.slice(0, token.start).split('\n').length - 1;
    labeled.push({ role, line, ...token });
  }

  const prefixes = labeled.filter((p) => p.role === 'prefix');
  const suffixes = labeled.filter((p) => p.role === 'suffix');
  if (!prefixes.length || !suffixes.length) return [];

  const joinsIntoKey = (left: string, right: string): boolean => {
    const joined = left + right;
    return detector.hasSensitive(joined)
      && detector.detect(joined).matches.some((hit) => hit.start === 0 && hit.end > left.length);
  };

  const masked: TextSpan[] = [];
  const usedSuffixes = new Set<LabeledPiece>();
  let extraChecks = 0;
  for (const prefix of prefixes) {
    const ordered = [...suffixes].sort((a, b) => (
      Number(a.line !== prefix.line) - Number(b.line !== prefix.line)
      || Math.abs(a.start - prefix.start) - Math.abs(b.start - prefix.start)
    ));
    const leftForms = prefix.trailingDot ? [prefix.text, `${prefix.text}.`] : [prefix.text];
    let first = true;
    for (const suffix of ordered) {
      if (usedSuffixes.has(suffix)) continue;
      if (!first && extraChecks >= MAX_EXPLICIT_PAIR_CHECKS) break;
      if (!first) extraChecks += 1;
      first = false;
      const rightForms = suffix.trailingDot ? [suffix.text, `${suffix.text}.`] : [suffix.text];
      if (!leftForms.some((a) => rightForms.some((b) => joinsIntoKey(a, b)))) continue;
      masked.push({ start: prefix.start, end: prefix.end }, { start: suffix.start, end: suffix.end });
      usedSuffixes.add(suffix);
      break;
    }
  }
  return masked;
}

function maskOutboundSecrets(value: string, options?: OutboundTextGuardOptions): string {
  const detector = getSensitiveDetector();
  const { matches } = detector.detect(value);

  // Cards, IDs, SSNs, and already-redacted tool remnants keep their own labels.
  const excluded = new Uint8Array(value.length);
  for (const { start, end } of [
    ...collectSpans(value, CREDIT_CARD_CANDIDATE_PATTERN, isLikelyCreditCardNumber),
    ...collectSpans(value, CHINA_RESIDENT_ID_PATTERN, isLikelyChinaResidentId),
    ...collectSpans(value, SSN_PATTERN),
    ...collectSpans(value, REDACTED_REMNANT_PATTERN),
  ]) excluded.fill(1, start, end);

  const explicitSpans = findExplicitPrefixSuffixSpans(value, detector, excluded);
  // Ignore detector matches that only swallowed trailing Markdown/punctuation
  // onto an explicit fragment span (e.g. "sk-proj-T**", "sk-proj-Te.") so they
  // are not re-indexed as ephemeral full secrets.
  const realMatches = matches.filter(({ start, end }) => (
    !explicitSpans.some((frag) => frag.start === start && frag.end <= end && /^[._*]*$/.test(value.slice(frag.end, end)))
  ));
  const ephemeralSecrets = realMatches.length > 0
    ? extractSecretValuesFromText(value).filter((candidate) => (
      !explicitSpans.some((frag) => {
        const fragText = value.slice(frag.start, frag.end);
        return candidate.startsWith(fragText) && /^[._*]*$/.test(candidate.slice(fragText.length));
      })
    ))
    : undefined;
  const taintSpans = findTaintedSecretSpans(value, { sessionId: options?.sessionId, ephemeralSecrets });
  const fragmentSpans = [...taintSpans, ...explicitSpans]
    .filter(({ start, end }) => !excluded.subarray(start, end).includes(1));

  // Explicit Prefix/Suffix fragments always show [key fragment hidden];
  // whole-key matches keep their detector mask (e.g. sk-p...9X7Q) unless the
  // detector only swallowed trailing punctuation beyond a fragment span.
  const filteredMatches = matches.filter(({ start, end }) => (
    !explicitSpans.some((frag) => frag.start === start && frag.end <= end && /^[._*]*$/.test(value.slice(frag.end, end)))
    && !taintSpans.some((frag) => frag.start === start && (frag.partial ? frag.end <= end : frag.end < end) && /^[._*]*$/.test(value.slice(frag.end, end)))
  ));
  const filteredFragments = fragmentSpans.filter(({ start, end }) => (
    !filteredMatches.some((hit) => hit.start <= start && hit.end >= end)
  ));

  const spans = [
    ...filteredFragments.map(({ start, end }) => ({ start, end, masked: FRAGMENT_MASK })),
    ...filteredMatches,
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

export function guardOutboundText(
  value: string,
  options?: OutboundTextGuardOptions,
): OutboundTextGuardResult {
  let text = maskOutboundSecrets(value, options);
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
