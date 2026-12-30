import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ConsoleMessage, Page, Request, Response } from '@playwright/test';

type RuntimeErrorMatcher = string | RegExp;

export interface ExpectedRuntimeErrorScope {
  /** Mandatory explanation for why a negative test expects these runtime errors. */
  reason: string;
  consoleErrors?: readonly RuntimeErrorMatcher[];
  pageErrors?: readonly RuntimeErrorMatcher[];
  failedApiResponses?: readonly RuntimeErrorMatcher[];
  /** Optional page token restricting this exemption strictly to events from one tab/page. */
  page?: unknown;
}

interface RuntimeConsoleErrorRecord {
  text: string;
  location?: {
    url?: string;
    lineNumber?: number;
    columnNumber?: number;
  };
  timestamp: string;
  suppressed?: boolean;
  suppressionReason?: string;
}

interface RuntimePageErrorRecord {
  name: string;
  message: string;
  stack?: string;
  url: string;
  timestamp: string;
  suppressed?: boolean;
  suppressionReason?: string;
}

interface RuntimeFailedApiResponseRecord {
  url: string;
  pathname: string;
  method: string;
  status: number;
  statusText: string;
  timestamp: string;
  suppressed?: boolean;
  suppressionReason?: string;
}

interface RuntimeErrorTotals {
  consoleErrors: number;
  pageErrors: number;
  failedApiResponses: number;
  unexpectedTotal: number;
  suppressedTotal: number;
}

export interface RuntimeErrorSensorReport {
  schemaVersion: 1;
  runId?: string;
  testId?: string;
  retry?: number;
  projectName?: string;
  spec?: string;
  testTitle?: string;
  pageUrl: string;
  recordedAt: string;
  totals: RuntimeErrorTotals;
  consoleErrors: RuntimeConsoleErrorRecord[];
  pageErrors: RuntimePageErrorRecord[];
  failedApiResponses: RuntimeFailedApiResponseRecord[];
  unexpected: {
    consoleErrors: RuntimeConsoleErrorRecord[];
    pageErrors: RuntimePageErrorRecord[];
    failedApiResponses: RuntimeFailedApiResponseRecord[];
  };
  tests?: RuntimeErrorSensorReport[];
}

interface RuntimeErrorMeta {
  pageUrl?: string;
  spec?: string;
  testTitle?: string;
  testId?: string;
  retry?: number;
  projectName?: string;
  runId?: string;
}

interface RuntimeErrorCollector {
  recordConsoleError(entry: {
    text: string;
    location?: RuntimeConsoleErrorRecord['location'];
    timestamp?: string;
    page?: unknown;
  }): void;
  recordPageError(entry: {
    name?: string;
    message: string;
    stack?: string;
    url: string;
    timestamp?: string;
    page?: unknown;
  }): void;
  recordApiResponse(entry: {
    url: string;
    method: string;
    status: number;
    statusText: string;
    timestamp?: string;
    page?: unknown;
  }): void;
  recordApiRequestFailure(entry: {
    url: string;
    method: string;
    errorText: string;
    timestamp?: string;
    page?: unknown;
  }): void;
  pushExpectedScope(scope: ExpectedRuntimeErrorScope): () => void;
  collect(meta?: RuntimeErrorMeta): RuntimeErrorSensorReport;
  assertClean(meta?: RuntimeErrorMeta): RuntimeErrorSensorReport;
}

export interface RuntimeErrorSensor {
  collect(): RuntimeErrorSensorReport;
  assertClean(): RuntimeErrorSensorReport;
  allowExpected(scope: ExpectedRuntimeErrorScope): () => void;
  attachPage(extraPage: Page): void;
  detach(): void;
}

interface ActiveScope {
  id: number;
  reason: string;
  page?: unknown;
  consoleErrors: readonly RuntimeErrorMatcher[];
  pageErrors: readonly RuntimeErrorMatcher[];
  failedApiResponses: readonly RuntimeErrorMatcher[];
  /**
   * 1:1 paired network console-error quota scoped strictly to this ActiveScope's lifetime.
   * Keyed by canonical pre-redaction request URL so requests differing only by query/hash
   * tokens never collide; discarded automatically when this scope exits.
   */
  suppressedApiFailuresByUrl: Map<string, number>;
}

const CHROMIUM_NETWORK_FAILURE_CONSOLE_RE = /Failed to load resource: (?:the server responded with a status of 5\d\d\b|net::ERR_)/;
const IGNORED_ABORT_ERROR_TEXTS = new Set([
  'net::err_aborted',
  'cancelled',
  'canceled',
  'ns_binding_aborted',
]);
const NON_API_FETCH_CONSOLE_ERROR_RE =
  /dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to load module script/i;
// Covers both raw browser fetch abort rejections (e.g. res.json() aborted mid-body) and
// httpTransport.ts + serverConnection.ts localized reconnect errors when domain fetch()
// is aborted before response headers (zh/en sendRetryHint).
const FETCH_ABORT_CONSOLE_ERROR_RE =
  /(?:(?:TypeError|errorMessage):\s*(?:Failed to fetch\b(?!\s+dynamically\s+imported\s+module)|Load failed\b|NetworkError when attempting to fetch resource\b)|\bAbortError\b|The user aborted a request|The operation was aborted|net::ERR_ABORTED|正在重新连接后台服务，请稍后再试|Reconnecting to the background service\s*[—-]\s*please try again in a moment)/i;
const ABORT_PAIRING_WINDOW_MS = 1_000;
const PAIRED_ABORT_SUPPRESSION_REASON = 'paired /api/** navigation or request abort';

function isCandidateAbortedApiConsoleError(text: string): boolean {
  if (NON_API_FETCH_CONSOLE_ERROR_RE.test(text)) return false;
  return FETCH_ABORT_CONSOLE_ERROR_RE.test(text);
}

function extractApiCorrelationDomain(apiPathname: string): string | null {
  const domainMatch = /^\/api\/domain\/([^/?#]+)/i.exec(apiPathname);
  if (domainMatch?.[1]) {
    return domainMatch[1].toLowerCase().replace(/[-_]/g, '').replace(/s$/, '');
  }
  const restMatch = /^\/api\/([^/?#]+)/i.exec(apiPathname);
  if (restMatch?.[1]) {
    return restMatch[1].toLowerCase().replace(/[-_]/g, '').replace(/s$/, '');
  }
  return null;
}

function abortedApiCorrelatesWithConsole(
  apiPathname: string,
  apiCanonicalUrl: string,
  consoleText: string,
  consoleRawLocUrl: string,
): boolean {
  // Browser-emitted network console log carries the request URL directly in location.url.
  if (consoleRawLocUrl && extractApiPathname(consoleRawLocUrl) !== null) {
    return canonicalizePairingUrl(consoleRawLocUrl) === apiCanonicalUrl;
  }
  const lowerText = consoleText.toLowerCase();
  if (lowerText.includes(apiPathname.toLowerCase())) return true;

  const domainKey = extractApiCorrelationDomain(apiPathname);
  if (!domainKey) return false;
  const compactText = lowerText.replace(/[-_]/g, '');

  // If the logger line carries a bracketed module tag (e.g. "ERROR [SessionListPagination] ..."),
  // require either [HttpTransport] + matching domain text or a tag/message matching the aborted API domain.
  const loggerTagMatch = /\b(?:ERROR|WARN)\s+\[([A-Za-z0-9_-]+)\]/.exec(consoleText);
  if (loggerTagMatch?.[1]) {
    const compactTag = loggerTagMatch[1].toLowerCase().replace(/[-_]/g, '');
    if (compactTag === 'httptransport') {
      return compactText.includes(domainKey);
    }
    return compactTag.includes(domainKey) || compactText.includes(domainKey);
  }

  if (compactText.includes(domainKey)) return true;
  if (domainKey === 'session' && /\bmessages?\b/i.test(consoleText)) return true;
  return false;
}
const SENSITIVE_PARAM_KEY_PATTERN =
  'token|access_token|refresh_token|id_token|auth_token|api_key|apikey|key|secret|credential|credentials|signature|sig|auth|password';
const SENSITIVE_PARAM_KEY_RE = new RegExp(`^(?:${SENSITIVE_PARAM_KEY_PATTERN})$`, 'i');
const TRAILING_CLOSER_TO_OPENER: Record<string, string> = {
  ')': '(',
  ']': '[',
  '}': '{',
};
const TRAILING_SENTENCE_PUNCT = new Set(['.', ',', ';', ':', '!', '?']);
const DUMMY_REDACT_ORIGIN = 'http://redact.local';
const URL_OR_RELATIVE_INLINE_RE =
  /(?:https?|wss?):\/\/[^\s"'<>]+|(?<=^|[\s([,{;"'])(?:\/[^\s"'<>]*[?#][^\s"'<>]+|[?#][^\s"'<>]+=[^\s"'<>]*)/gi;
const PATH_MATRIX_PARAM_RE = new RegExp(
  `(;(?:${SENSITIVE_PARAM_KEY_PATTERN})=)[^;/?#&]*`,
  'gi',
);
const SENSITIVE_PARAM_INLINE_RE = new RegExp(
  `((?:^|[?&#\\s,;(\\[{])(?:${SENSITIVE_PARAM_KEY_PATTERN})=)([^&#\\s"'<>]+)`,
  'gi',
);
const TRAILING_SENSITIVE_ASSIGNMENT_RE = new RegExp(
  `(?:^|[?&#\\s,;(\\[{])(?:${SENSITIVE_PARAM_KEY_PATTERN})=$`,
  'i',
);
const BEARER_TOKEN_RE = /(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const PAGE_SENSOR_REGISTRY = new WeakMap<Page, RuntimeErrorSensor>();

function redactPathMatrixParams(pathStr: string): string {
  return pathStr.replace(PATH_MATRIX_PARAM_RE, '$1[REDACTED]');
}

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === ch) count += 1;
  }
  return count;
}

function splitTrailingWrapper(
  token: string,
  beforeText: string,
  minCoreLength = 1,
): { core: string; suffix: string } {
  const unclosedBefore: Record<string, number> = {
    ')': Math.max(0, countChar(beforeText, '(') - countChar(beforeText, ')')),
    ']': Math.max(0, countChar(beforeText, '[') - countChar(beforeText, ']')),
    '}': Math.max(0, countChar(beforeText, '{') - countChar(beforeText, '}')),
  };
  const strippedClosers: Record<string, number> = { ')': 0, ']': 0, '}': 0 };

  let end = token.length;
  while (end > minCoreLength) {
    const ch = token[end - 1];
    if (TRAILING_SENTENCE_PUNCT.has(ch) && token[end - 2] !== '=') {
      end -= 1;
      continue;
    }
    const opener = TRAILING_CLOSER_TO_OPENER[ch];
    if (opener && strippedClosers[ch] < unclosedBefore[ch]) {
      const slice = token.slice(0, end);
      if (countChar(slice, ch) > countChar(slice, opener)) {
        end -= 1;
        strippedClosers[ch] += 1;
        continue;
      }
    }
    break;
  }
  return { core: token.slice(0, end), suffix: token.slice(end) };
}

function redactInlineParamsAndBearer(input: string): string {
  return input
    .replace(BEARER_TOKEN_RE, '$1[REDACTED]')
    .replace(
      SENSITIVE_PARAM_INLINE_RE,
      (match: string, prefix: string, value: string, offset: number, fullStr: string) => {
        // When followed by '&' or '#', another query/hash param follows — never strip trailing chars
        // from the value itself (e.g. ?token=))&view=1 or #access_token=))&refresh_token=xyz).
        const nextChar = fullStr[offset + match.length];
        if (nextChar === '&' || nextChar === '#') {
          return `${prefix}[REDACTED]`;
        }
        const beforeValue = fullStr.slice(0, offset + prefix.length);
        const { suffix } = splitTrailingWrapper(value, beforeValue, 1);
        return `${prefix}[REDACTED]${suffix}`;
      },
    );
}

const MAX_REDACTION_DEPTH = 5;

function isUrlLikeForStructuredRedaction(value: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return true;
  if (value.startsWith('/') && (value.includes('?') || value.includes('#'))) return true;
  if ((value.startsWith('?') || value.startsWith('#')) && value.includes('=')) return true;
  return false;
}

function redactNestedParamValue(value: string, depth: number): string {
  if (!value) return value;
  if (depth >= MAX_REDACTION_DEPTH) {
    return redactInlineParamsAndBearer(value);
  }
  if (isUrlLikeForStructuredRedaction(value)) {
    return redactSensitiveUrlImpl(value, depth);
  }
  return redactSensitiveRuntimeTextImpl(value, depth);
}

function redactUrlSearchParams(params: URLSearchParams, depth: number): boolean {
  let mutated = false;
  for (const key of new Set(params.keys())) {
    if (SENSITIVE_PARAM_KEY_RE.test(key)) {
      params.set(key, '[REDACTED]');
      mutated = true;
    } else if (depth < MAX_REDACTION_DEPTH) {
      const values = params.getAll(key);
      const nextValues = values.map((val) => redactNestedParamValue(val, depth + 1));
      if (nextValues.some((nextVal, idx) => nextVal !== values[idx])) {
        params.delete(key);
        for (const nextVal of nextValues) {
          params.append(key, nextVal);
        }
        mutated = true;
      }
    }
  }
  return mutated;
}

function redactUrlHash(hash: string, depth: number): { hash: string; mutated: boolean } {
  if (!hash || hash === '#') return { hash, mutated: false };
  const fragment = hash.slice(1);
  const qIdx = fragment.indexOf('?');
  const eqIdx = fragment.indexOf('=');
  const semiIdx = fragment.indexOf(';');
  const hasMatrixBeforeEq = semiIdx !== -1 && (eqIdx === -1 || semiIdx < eqIdx);
  // Union of path-style ("#/route;id=42?..."), slashless ("#route?..."), and slashless matrix ("#route;token=...?...")
  const hasRoutePrefixBeforeQuery =
    qIdx !== -1 &&
    (fragment.startsWith('/') || eqIdx === -1 || qIdx < eqIdx || (hasMatrixBeforeEq && semiIdx < qIdx));
  if (hasRoutePrefixBeforeQuery && depth < MAX_REDACTION_DEPTH) {
    const routePrefix = fragment.slice(0, qIdx);
    const leftResult = redactUrlHash(`#${routePrefix}`, depth + 1);
    const redactedPrefix = leftResult.hash.slice(1);
    const queryAndTail = fragment.slice(qIdx);
    const redactedQuery = redactSensitiveUrlImpl(queryAndTail, depth + 1);
    if (leftResult.mutated || redactedQuery !== queryAndTail) {
      return { hash: `#${redactedPrefix}${redactedQuery}`, mutated: true };
    }
    return { hash, mutated: false };
  }
  // Covers nested hash routes like "#/foo#password=...", "#/route&access_token=...#profile", "#route;token=...#sub"
  const innerHashIdx = fragment.indexOf('#');
  const hasRoutePrefixBeforeHash =
    innerHashIdx !== -1 &&
    (fragment.startsWith('/') ||
      eqIdx === -1 ||
      innerHashIdx < eqIdx ||
      (hasMatrixBeforeEq && semiIdx < innerHashIdx));
  if (hasRoutePrefixBeforeHash && depth < MAX_REDACTION_DEPTH) {
    const routePrefix = fragment.slice(0, innerHashIdx);
    const leftResult = redactUrlHash(`#${routePrefix}`, depth + 1);
    const redactedPrefix = leftResult.hash.slice(1);
    const innerHash = fragment.slice(innerHashIdx);
    const innerResult = redactUrlHash(innerHash, depth + 1);
    if (leftResult.mutated || innerResult.mutated) {
      return { hash: `#${redactedPrefix}${innerResult.hash}`, mutated: true };
    }
    return { hash, mutated: false };
  }
  // Path-style or matrix SPA hash route without '?' or inner '#'
  if (fragment.startsWith('/') || hasMatrixBeforeEq) {
    const ampIdx = fragment.indexOf('&');
    if (ampIdx !== -1) {
      // Covers "#/route;id=42&next=%2Ffoo%3Fpassword%3DCANARY" and "#/route&access_token=CANARY"
      const routePrefix = fragment.slice(0, ampIdx);
      const redactedPrefix = redactPathMatrixParams(routePrefix);
      const params = new URLSearchParams(fragment.slice(ampIdx + 1));
      const paramsMutated = redactUrlSearchParams(params, depth);
      if (redactedPrefix !== routePrefix || paramsMutated) {
        const serializedParams = params.toString().replace(/%5BREDACTED%5D/gi, '[REDACTED]');
        return { hash: `#${redactedPrefix}&${serializedParams}`, mutated: true };
      }
      return { hash, mutated: false };
    }
    const redactedRoute = redactPathMatrixParams(fragment);
    if (redactedRoute !== fragment) {
      return { hash: `#${redactedRoute}`, mutated: true };
    }
    return { hash, mutated: false };
  }
  // Key-value OAuth fragments like "#access_token=...&refresh_token=...&next=..."
  if (!fragment.includes('=')) {
    return { hash, mutated: false };
  }
  const params = new URLSearchParams(fragment);
  if (!redactUrlSearchParams(params, depth)) {
    return { hash, mutated: false };
  }
  return {
    hash: `#${params.toString().replace(/%5BREDACTED%5D/gi, '[REDACTED]')}`,
    mutated: true,
  };
}

function redactSensitiveUrlImpl(rawUrl: string, depth: number): string {
  if (!rawUrl) return rawUrl;
  try {
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl);
    const parsed = new URL(rawUrl, DUMMY_REDACT_ORIGIN);
    let mutated = false;
    if (parsed.username) {
      parsed.username = '[REDACTED]';
      mutated = true;
    }
    if (parsed.password) {
      parsed.password = '[REDACTED]';
      mutated = true;
    }
    const redactedPathname = redactPathMatrixParams(parsed.pathname);
    if (redactedPathname !== parsed.pathname) {
      parsed.pathname = redactedPathname;
      mutated = true;
    }
    if (redactUrlSearchParams(parsed.searchParams, depth)) {
      mutated = true;
    }
    const hashResult = redactUrlHash(parsed.hash, depth);
    if (hashResult.mutated) {
      parsed.hash = hashResult.hash;
      mutated = true;
    }
    if (mutated) {
      let formatted: string;
      if (hasScheme) {
        formatted = parsed.toString();
      } else if (rawUrl.startsWith('?')) {
        formatted = `${parsed.search}${parsed.hash}`;
      } else if (rawUrl.startsWith('#')) {
        formatted = parsed.hash;
      } else {
        formatted = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
      // Preserve literal [REDACTED] rather than percent-encoded %5BREDACTED%5D for readability.
      return formatted
        .replace(/%5BREDACTED%5D/gi, '[REDACTED]')
        .replace(BEARER_TOKEN_RE, '$1[REDACTED]');
    }
    return rawUrl.replace(BEARER_TOKEN_RE, '$1[REDACTED]');
  } catch {
    // Fall through to inline regex redaction for malformed URLs.
  }
  return redactInlineParamsAndBearer(rawUrl);
}

function redactSensitiveRuntimeTextImpl(input: string, depth: number): string {
  if (depth >= MAX_REDACTION_DEPTH) {
    return redactInlineParamsAndBearer(input);
  }
  // Single non-overlapping pass: structured URL / relative-URL / query / hash tokens go through
  // redactSensitiveUrlImpl, while surrounding non-URL prose goes through redactInlineParamsAndBearer
  // so Stage 2 never re-parses or truncates Stage 1's redacted URLs (e.g. ;token=[REDACTED]?x=1).
  // Use a fresh RegExp instance per call because redactSensitiveUrlImpl can recurse back here.
  const urlRe = new RegExp(URL_OR_RELATIVE_INLINE_RE.source, 'gi');
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null = urlRe.exec(input);
  while (match !== null) {
    const start = match.index;
    const rawToken = match[0];
    const beforeUrl = input.slice(0, start);
    if (start > lastIndex) {
      result += redactInlineParamsAndBearer(input.slice(lastIndex, start));
    }
    const { core, suffix } = splitTrailingWrapper(rawToken, beforeUrl, 1);
    // If this URL/path token is directly the value of a preceding sensitive key assignment
    // (e.g. "password=https://example/#next=..."), replace the entire core token in-place so
    // embedded '#'/'&' inside the URL cannot split the value.
    if (TRAILING_SENSITIVE_ASSIGNMENT_RE.test(beforeUrl)) {
      result += `[REDACTED]${suffix}`;
    } else {
      result += `${redactSensitiveUrlImpl(core, depth + 1)}${suffix}`;
    }
    lastIndex = start + rawToken.length;
    match = urlRe.exec(input);
  }
  if (lastIndex < input.length) {
    result += redactInlineParamsAndBearer(input.slice(lastIndex));
  }
  return result;
}

export function redactSensitiveUrl(rawUrl: string): string {
  return redactSensitiveUrlImpl(rawUrl, 0);
}

export function redactSensitiveRuntimeText(input: string): string {
  return redactSensitiveRuntimeTextImpl(input, 0);
}

function canonicalizePairingUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl, 'http://127.0.0.1').href;
  } catch {
    return rawUrl;
  }
}

function validateScope(scope: ExpectedRuntimeErrorScope): void {
  if (typeof scope.reason !== 'string' || scope.reason.trim().length === 0) {
    throw new Error('[runtime-error] allowExpectedRuntimeErrors requires a non-empty reason');
  }
  const consoleMatchers = scope.consoleErrors ?? [];
  const pageMatchers = scope.pageErrors ?? [];
  const apiMatchers = scope.failedApiResponses ?? [];
  const allMatchers = [...consoleMatchers, ...pageMatchers, ...apiMatchers];
  if (allMatchers.length === 0) {
    throw new Error('[runtime-error] allowExpectedRuntimeErrors requires at least one matcher');
  }
  for (const matcher of allMatchers) {
    if (typeof matcher === 'string') {
      if (matcher.trim().length === 0) {
        throw new Error('[runtime-error] empty string matcher is forbidden in allowExpectedRuntimeErrors');
      }
      continue;
    }
    matcher.lastIndex = 0;
    if (matcher.test('')) {
      throw new Error(
        `[runtime-error] RegExp matcher ${String(matcher)} matches empty string and is forbidden in allowExpectedRuntimeErrors`,
      );
    }
  }
}

export function matchesRuntimeErrorPattern(target: string, matcher: RuntimeErrorMatcher): boolean {
  if (typeof matcher === 'string') {
    return matcher.length > 0 && target.includes(matcher);
  }
  matcher.lastIndex = 0;
  return matcher.test(target);
}

export function extractApiPathname(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
      return parsed.pathname;
    }
    return null;
  } catch {
    return null;
  }
}

function scopeMatchesPage(scope: ActiveScope, eventPage: unknown): boolean {
  if (scope.page === undefined || eventPage === undefined) return true;
  return scope.page === eventPage;
}

function findMatchingScope(
  scopes: readonly ActiveScope[],
  channel: 'consoleErrors' | 'pageErrors' | 'failedApiResponses',
  candidates: readonly string[],
  eventPage?: unknown,
): ActiveScope | null {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i];
    if (!scopeMatchesPage(scope, eventPage)) continue;
    const matchers = scope[channel];
    for (const matcher of matchers) {
      if (candidates.some((value) => matchesRuntimeErrorPattern(value, matcher))) {
        return scope;
      }
    }
  }
  return null;
}

function computeTotals(
  consoleErrors: readonly RuntimeConsoleErrorRecord[],
  pageErrors: readonly RuntimePageErrorRecord[],
  failedApiResponses: readonly RuntimeFailedApiResponseRecord[],
): {
  totals: RuntimeErrorTotals;
  unexpected: RuntimeErrorSensorReport['unexpected'];
} {
  const unexpectedConsole = consoleErrors.filter((entry) => !entry.suppressed);
  const unexpectedPage = pageErrors.filter((entry) => !entry.suppressed);
  const unexpectedApi = failedApiResponses.filter((entry) => !entry.suppressed);
  const unexpectedTotal = unexpectedConsole.length + unexpectedPage.length + unexpectedApi.length;
  const totalAll = consoleErrors.length + pageErrors.length + failedApiResponses.length;
  return {
    totals: {
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      failedApiResponses: failedApiResponses.length,
      unexpectedTotal,
      suppressedTotal: totalAll - unexpectedTotal,
    },
    unexpected: {
      consoleErrors: unexpectedConsole,
      pageErrors: unexpectedPage,
      failedApiResponses: unexpectedApi,
    },
  };
}

export function createRuntimeErrorCollector(): RuntimeErrorCollector {
  const consoleErrors: RuntimeConsoleErrorRecord[] = [];
  const pageErrors: RuntimePageErrorRecord[] = [];
  const failedApiResponses: RuntimeFailedApiResponseRecord[] = [];
  const activeScopes: ActiveScope[] = [];
  const pendingAbortedApiTokens: Array<{
    page?: unknown;
    timestampMs: number;
    pathname: string;
    canonicalUrl: string;
  }> = [];
  const recentUnsuppressedAbortConsoles: Array<{
    record: RuntimeConsoleErrorRecord;
    rawLocUrl: string;
    page?: unknown;
    timestampMs: number;
  }> = [];
  let nextScopeId = 1;

  const parseEventTimestampMs = (isoTimestamp: string): number => {
    const parsed = Date.parse(isoTimestamp);
    return Number.isFinite(parsed) ? parsed : Date.now();
  };

  const pagesMatchForAbortPairing = (a: unknown, b: unknown): boolean => {
    if (a === undefined || b === undefined) return true;
    return a === b;
  };

  const pruneAbortPairingQueues = (nowMs: number) => {
    for (let i = pendingAbortedApiTokens.length - 1; i >= 0; i -= 1) {
      if (Math.abs(nowMs - pendingAbortedApiTokens[i].timestampMs) > ABORT_PAIRING_WINDOW_MS) {
        pendingAbortedApiTokens.splice(i, 1);
      }
    }
    for (let i = recentUnsuppressedAbortConsoles.length - 1; i >= 0; i -= 1) {
      const candidate = recentUnsuppressedAbortConsoles[i];
      if (candidate.record.suppressed || Math.abs(nowMs - candidate.timestampMs) > ABORT_PAIRING_WINDOW_MS) {
        recentUnsuppressedAbortConsoles.splice(i, 1);
      }
    }
  };

  const trackScopedSuppressedApiFailure = (scope: ActiveScope, rawUrl: string) => {
    const pairingKey = canonicalizePairingUrl(rawUrl);
    if (!pairingKey) return;
    const prev = scope.suppressedApiFailuresByUrl.get(pairingKey) ?? 0;
    scope.suppressedApiFailuresByUrl.set(pairingKey, prev + 1);
  };

  const decrementScopeQuota = (scope: ActiveScope, pairingKey: string): boolean => {
    const remaining = scope.suppressedApiFailuresByUrl.get(pairingKey) ?? 0;
    if (remaining <= 0) return false;
    if (remaining === 1) {
      scope.suppressedApiFailuresByUrl.delete(pairingKey);
    } else {
      scope.suppressedApiFailuresByUrl.set(pairingKey, remaining - 1);
    }
    return true;
  };

  const consumeScopedSuppressedApiFailure = (
    rawUrl: string,
    preferredScope?: ActiveScope | null,
    eventPage?: unknown,
  ): string | null => {
    const pairingKey = canonicalizePairingUrl(rawUrl);
    if (!pairingKey) return null;
    if (preferredScope && scopeMatchesPage(preferredScope, eventPage) && decrementScopeQuota(preferredScope, pairingKey)) {
      return preferredScope.reason;
    }
    for (let i = activeScopes.length - 1; i >= 0; i -= 1) {
      const scope = activeScopes[i];
      if (scope === preferredScope) continue;
      if (!scopeMatchesPage(scope, eventPage)) continue;
      if (decrementScopeQuota(scope, pairingKey)) {
        return scope.reason;
      }
    }
    return null;
  };

  const cloneConsoleRecord = (item: RuntimeConsoleErrorRecord): RuntimeConsoleErrorRecord => ({
    ...item,
    ...(item.location ? { location: { ...item.location } } : {}),
  });
  const clonePageRecord = (item: RuntimePageErrorRecord): RuntimePageErrorRecord => ({ ...item });
  const cloneApiRecord = (item: RuntimeFailedApiResponseRecord): RuntimeFailedApiResponseRecord => ({ ...item });

  const collect = (meta: RuntimeErrorMeta = {}): RuntimeErrorSensorReport => {
    const clonedConsole = consoleErrors.map(cloneConsoleRecord);
    const clonedPage = pageErrors.map(clonePageRecord);
    const clonedApi = failedApiResponses.map(cloneApiRecord);
    const { totals, unexpected } = computeTotals(clonedConsole, clonedPage, clonedApi);
    return {
      schemaVersion: 1,
      ...(meta.runId ? { runId: meta.runId } : {}),
      ...(meta.testId ? { testId: meta.testId } : {}),
      ...(typeof meta.retry === 'number' ? { retry: meta.retry } : {}),
      ...(meta.projectName ? { projectName: meta.projectName } : {}),
      ...(meta.spec ? { spec: meta.spec } : {}),
      ...(meta.testTitle ? { testTitle: meta.testTitle } : {}),
      pageUrl: redactSensitiveUrl(meta.pageUrl ?? ''),
      recordedAt: new Date().toISOString(),
      totals,
      consoleErrors: clonedConsole,
      pageErrors: clonedPage,
      failedApiResponses: clonedApi,
      unexpected,
    };
  };

  return {
    recordConsoleError(entry) {
      const rawLocUrl = entry.location?.url ?? '';
      const redactedText = redactSensitiveRuntimeText(entry.text);
      const redactedLocUrl = rawLocUrl ? redactSensitiveUrl(rawLocUrl) : '';
      const location = entry.location
        ? {
            ...entry.location,
            ...(rawLocUrl ? { url: redactedLocUrl } : {}),
          }
        : undefined;
      const candidates = redactedLocUrl ? [redactedText, redactedLocUrl] : [redactedText];
      const matchedConsoleScope = findMatchingScope(activeScopes, 'consoleErrors', candidates, entry.page);

      // Consume the paired 1:1 network console-error quota whenever a matching Chromium network
      // failure console error arrives — even if an explicit consoleErrors matcher also matched —
      // so unused quota can never leak to a subsequent unrelated error.
      const timestamp = entry.timestamp ?? new Date().toISOString();
      const eventMs = parseEventTimestampMs(timestamp);
      pruneAbortPairingQueues(eventMs);

      const pairedReason =
        rawLocUrl && CHROMIUM_NETWORK_FAILURE_CONSOLE_RE.test(redactedText)
          ? consumeScopedSuppressedApiFailure(rawLocUrl, matchedConsoleScope, entry.page)
          : null;

      let abortPairedReason: string | null = null;
      const isFetchAbortConsole = isCandidateAbortedApiConsoleError(redactedText);
      if (!matchedConsoleScope && !pairedReason && isFetchAbortConsole) {
        const tokenIdx = pendingAbortedApiTokens.findIndex(
          (token) =>
            pagesMatchForAbortPairing(token.page, entry.page)
            && Math.abs(eventMs - token.timestampMs) <= ABORT_PAIRING_WINDOW_MS
            && abortedApiCorrelatesWithConsole(token.pathname, token.canonicalUrl, redactedText, rawLocUrl),
        );
        if (tokenIdx !== -1) {
          pendingAbortedApiTokens.splice(tokenIdx, 1);
          abortPairedReason = PAIRED_ABORT_SUPPRESSION_REASON;
        }
      }

      const suppressionReason = matchedConsoleScope?.reason ?? pairedReason ?? abortPairedReason;
      const record: RuntimeConsoleErrorRecord = {
        text: redactedText,
        ...(location ? { location } : {}),
        timestamp,
        ...(suppressionReason ? { suppressed: true, suppressionReason } : {}),
      };
      consoleErrors.push(record);

      if (!suppressionReason && isFetchAbortConsole) {
        recentUnsuppressedAbortConsoles.push({
          record,
          rawLocUrl,
          page: entry.page,
          timestampMs: eventMs,
        });
      }
    },

    recordPageError(entry) {
      const name = redactSensitiveRuntimeText(entry.name || 'Error');
      const message = redactSensitiveRuntimeText(entry.message);
      const stack = entry.stack ? redactSensitiveRuntimeText(entry.stack) : undefined;
      const url = redactSensitiveUrl(entry.url);
      const candidates = [message, `${name}: ${message}`, stack ?? ''];
      const matchedScope = findMatchingScope(activeScopes, 'pageErrors', candidates, entry.page);
      const suppressionReason = matchedScope?.reason ?? null;
      pageErrors.push({
        name,
        message,
        ...(stack ? { stack } : {}),
        url,
        timestamp: entry.timestamp ?? new Date().toISOString(),
        ...(suppressionReason ? { suppressed: true, suppressionReason } : {}),
      });
    },

    recordApiResponse(entry) {
      if (entry.status < 500) return;
      const rawPathname = extractApiPathname(entry.url);
      if (!rawPathname) return;

      const pathname = redactPathMatrixParams(rawPathname);
      const redactedUrl = redactSensitiveUrl(entry.url);
      const redactedStatusText = redactSensitiveRuntimeText(entry.statusText);
      const summary = `${entry.method} ${pathname} ${entry.status} ${redactedStatusText}`;
      const matchedScope = findMatchingScope(
        activeScopes,
        'failedApiResponses',
        [redactedUrl, pathname, summary],
        entry.page,
      );
      if (matchedScope) {
        trackScopedSuppressedApiFailure(matchedScope, entry.url);
      }
      const suppressionReason = matchedScope?.reason ?? null;
      failedApiResponses.push({
        url: redactedUrl,
        pathname,
        method: entry.method,
        status: entry.status,
        statusText: redactedStatusText,
        timestamp: entry.timestamp ?? new Date().toISOString(),
        ...(suppressionReason ? { suppressed: true, suppressionReason } : {}),
      });
    },

    recordApiRequestFailure(entry) {
      const rawPathname = extractApiPathname(entry.url);
      if (!rawPathname) return;
      // Navigation reloads, AbortController.abort(), and page teardown emit browser-specific cancel codes.
      // Pair each aborted /api/** request 1:1 (same page, <=1s window) with its corresponding JS fetch()
      // rejection console error (e.g. unloading page logging TypeError: Failed to fetch on page.reload()).
      const normalizedError = entry.errorText.trim().toLowerCase();
      if (IGNORED_ABORT_ERROR_TEXTS.has(normalizedError)) {
        const timestamp = entry.timestamp ?? new Date().toISOString();
        const eventMs = parseEventTimestampMs(timestamp);
        const canonicalUrl = canonicalizePairingUrl(entry.url);
        pruneAbortPairingQueues(eventMs);
        const waitingIdx = recentUnsuppressedAbortConsoles.findIndex(
          (item) =>
            !item.record.suppressed
            && pagesMatchForAbortPairing(item.page, entry.page)
            && Math.abs(eventMs - item.timestampMs) <= ABORT_PAIRING_WINDOW_MS
            && abortedApiCorrelatesWithConsole(rawPathname, canonicalUrl, item.record.text, item.rawLocUrl),
        );
        if (waitingIdx !== -1) {
          const [matched] = recentUnsuppressedAbortConsoles.splice(waitingIdx, 1);
          matched.record.suppressed = true;
          matched.record.suppressionReason = PAIRED_ABORT_SUPPRESSION_REASON;
        } else {
          pendingAbortedApiTokens.push({
            page: entry.page,
            timestampMs: eventMs,
            pathname: rawPathname,
            canonicalUrl,
          });
        }
        return;
      }

      const pathname = redactPathMatrixParams(rawPathname);
      const redactedUrl = redactSensitiveUrl(entry.url);
      const redactedErrorText = redactSensitiveRuntimeText(entry.errorText);
      const summary = `${entry.method} ${pathname} 0 ${redactedErrorText}`;
      const matchedScope = findMatchingScope(
        activeScopes,
        'failedApiResponses',
        [redactedUrl, pathname, summary, redactedErrorText],
        entry.page,
      );
      if (matchedScope) {
        trackScopedSuppressedApiFailure(matchedScope, entry.url);
      }
      const suppressionReason = matchedScope?.reason ?? null;
      failedApiResponses.push({
        url: redactedUrl,
        pathname,
        method: entry.method,
        status: 0,
        statusText: redactedErrorText,
        timestamp: entry.timestamp ?? new Date().toISOString(),
        ...(suppressionReason ? { suppressed: true, suppressionReason } : {}),
      });
    },

    pushExpectedScope(scope) {
      validateScope(scope);
      const id = nextScopeId;
      nextScopeId += 1;
      const activeScope: ActiveScope = {
        id,
        reason: redactSensitiveRuntimeText(scope.reason.trim()),
        ...(scope.page !== undefined ? { page: scope.page } : {}),
        consoleErrors: [...(scope.consoleErrors ?? [])],
        pageErrors: [...(scope.pageErrors ?? [])],
        failedApiResponses: [...(scope.failedApiResponses ?? [])],
        suppressedApiFailuresByUrl: new Map<string, number>(),
      };
      activeScopes.push(activeScope);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        activeScope.suppressedApiFailuresByUrl.clear();
        const idx = activeScopes.findIndex((item) => item.id === id);
        if (idx !== -1) activeScopes.splice(idx, 1);
      };
    },

    collect,

    assertClean(meta) {
      const report = collect(meta);
      if (report.totals.unexpectedTotal > 0) {
        throw new Error(`[runtime-error] ${formatRuntimeErrorSummary(report)}`);
      }
      return report;
    },
  };
}

export function formatRuntimeErrorSummary(report: RuntimeErrorSensorReport): string {
  const payload = {
    pageUrl: redactSensitiveUrl(report.pageUrl),
    totals: report.totals,
    unexpected: {
      pageErrors: report.unexpected.pageErrors.map((err) => ({
        name: redactSensitiveRuntimeText(err.name),
        message: redactSensitiveRuntimeText(err.message),
        url: redactSensitiveUrl(err.url),
      })),
      consoleErrors: report.unexpected.consoleErrors.map((err) => ({
        text: redactSensitiveRuntimeText(err.text),
        location: err.location
          ? { ...err.location, ...(err.location.url ? { url: redactSensitiveUrl(err.location.url) } : {}) }
          : undefined,
      })),
      failedApiResponses: report.unexpected.failedApiResponses.map((res) => ({
        method: res.method,
        pathname: redactPathMatrixParams(res.pathname),
        url: redactSensitiveUrl(res.url),
        status: res.status,
        statusText: redactSensitiveRuntimeText(res.statusText),
      })),
    },
  };
  return JSON.stringify(payload);
}

function sanitizeFileSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 64) || 'runtime-sensor';
}

function reportIdentityKey(report: RuntimeErrorSensorReport): string {
  return report.testId
    || `${report.projectName ?? ''}|${report.spec ?? ''}|${report.testTitle ?? ''}`;
}

function stripNestedTests(report: RuntimeErrorSensorReport): RuntimeErrorSensorReport {
  const { tests: _ignored, ...rest } = report;
  return rest;
}

function aggregateReports(
  entries: RuntimeErrorSensorReport[],
  latest: RuntimeErrorSensorReport,
): RuntimeErrorSensorReport {
  const allConsole = entries.flatMap((item) => item.consoleErrors);
  const allPage = entries.flatMap((item) => item.pageErrors);
  const allApi = entries.flatMap((item) => item.failedApiResponses);
  const { totals, unexpected } = computeTotals(allConsole, allPage, allApi);
  return {
    schemaVersion: 1,
    ...(latest.runId ? { runId: latest.runId } : {}),
    ...(entries.length === 1 && latest.testId ? { testId: latest.testId } : {}),
    ...(entries.length === 1 && typeof latest.retry === 'number' ? { retry: latest.retry } : {}),
    ...(entries.length === 1 && latest.projectName ? { projectName: latest.projectName } : {}),
    ...(latest.spec ? { spec: latest.spec } : {}),
    ...(entries.length === 1 && latest.testTitle ? { testTitle: latest.testTitle } : {}),
    pageUrl: latest.pageUrl,
    recordedAt: latest.recordedAt,
    totals,
    consoleErrors: allConsole,
    pageErrors: allPage,
    failedApiResponses: allApi,
    unexpected,
    tests: entries,
  };
}

export function writeRuntimeErrorSensorReport(
  outTarget: string,
  report: RuntimeErrorSensorReport,
): string {
  const resolved = path.resolve(outTarget);
  const singleEntry = stripNestedTests(report);

  if (!resolved.toLowerCase().endsWith('.json')) {
    const identity = reportIdentityKey(singleEntry);
    const shortHash = crypto.createHash('sha256').update(identity, 'utf8').digest('hex').slice(0, 8);
    const slug = sanitizeFileSegment(singleEntry.testTitle || singleEntry.spec || 'runtime-sensor');
    const retry = typeof singleEntry.retry === 'number' ? singleEntry.retry : 0;
    const filePath = path.join(resolved, `${slug}-${shortHash}-r${retry}.json`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(singleEntry, null, 2)}\n`, 'utf8');
    return filePath;
  }

  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  let mergedEntries: RuntimeErrorSensorReport[] = [singleEntry];

  if (fs.existsSync(resolved)) {
    try {
      const existing = JSON.parse(fs.readFileSync(resolved, 'utf8')) as Partial<RuntimeErrorSensorReport>;
      const sameRun = Boolean(singleEntry.runId) && existing.runId === singleEntry.runId;
      if (existing.schemaVersion === 1 && sameRun) {
        const priorEntries = Array.isArray(existing.tests) && existing.tests.length > 0
          ? existing.tests.map(stripNestedTests)
          : [stripNestedTests(existing as RuntimeErrorSensorReport)];
        const nextKey = reportIdentityKey(singleEntry);
        const filtered = priorEntries.filter((item) => reportIdentityKey(item) !== nextKey);
        mergedEntries = [...filtered, singleEntry];
      }
    } catch {
      // Corrupt/unrelated prior file: replace cleanly with the current run's report.
    }
  }

  const output = aggregateReports(mergedEntries, singleEntry);
  fs.writeFileSync(resolved, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  return resolved;
}

export function installRuntimeErrorSensor(
  page: Page,
  meta: Omit<RuntimeErrorMeta, 'pageUrl'> & { registerAsPrimary?: boolean } = {},
): RuntimeErrorSensor {
  const collector = createRuntimeErrorCollector();

  let detached = false;
  const attachedPages = new Map<Page, () => void>();

  const currentMeta = (): RuntimeErrorMeta => ({
    ...(meta.runId ? { runId: meta.runId } : {}),
    ...(meta.testId ? { testId: meta.testId } : {}),
    ...(typeof meta.retry === 'number' ? { retry: meta.retry } : {}),
    ...(meta.projectName ? { projectName: meta.projectName } : {}),
    ...(meta.spec ? { spec: meta.spec } : {}),
    ...(meta.testTitle ? { testTitle: meta.testTitle } : {}),
    pageUrl: page.isClosed() ? '' : page.url(),
  });

  const attachOnePage = (targetPage: Page) => {
    if (detached || attachedPages.has(targetPage)) return;
    const onConsoleForTarget = (message: ConsoleMessage) => {
      if (message.type() !== 'error') return;
      const loc = message.location();
      collector.recordConsoleError({
        text: message.text(),
        location: loc.url
          ? { url: loc.url, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber }
          : undefined,
        page: targetPage,
      });
    };
    const onPageErrorForTarget = (error: Error) => {
      collector.recordPageError({
        name: error.name || 'Error',
        message: error.message || String(error),
        stack: error.stack,
        url: targetPage.isClosed() ? '' : targetPage.url(),
        page: targetPage,
      });
    };
    const onResponseForTarget = (response: Response) => {
      collector.recordApiResponse({
        url: response.url(),
        method: response.request().method(),
        status: response.status(),
        statusText: response.statusText(),
        page: targetPage,
      });
    };
    const onRequestFailedForTarget = (request: Request) => {
      const failure = request.failure();
      if (!failure?.errorText) return;
      collector.recordApiRequestFailure({
        url: request.url(),
        method: request.method(),
        errorText: failure.errorText,
        page: targetPage,
      });
    };
    targetPage.on('console', onConsoleForTarget);
    targetPage.on('pageerror', onPageErrorForTarget);
    targetPage.on('response', onResponseForTarget);
    targetPage.on('requestfailed', onRequestFailedForTarget);
    attachedPages.set(targetPage, () => {
      targetPage.off('console', onConsoleForTarget);
      targetPage.off('pageerror', onPageErrorForTarget);
      targetPage.off('response', onResponseForTarget);
      targetPage.off('requestfailed', onRequestFailedForTarget);
      if (PAGE_SENSOR_REGISTRY.get(targetPage) === sensor) {
        PAGE_SENSOR_REGISTRY.delete(targetPage);
      }
    });
    if (meta.registerAsPrimary === true || (meta.registerAsPrimary !== false && !PAGE_SENSOR_REGISTRY.has(targetPage))) {
      PAGE_SENSOR_REGISTRY.set(targetPage, sensor);
    }
  };

  const sensor: RuntimeErrorSensor = {
    collect: () => collector.collect(currentMeta()),
    assertClean: () => collector.assertClean(currentMeta()),
    allowExpected: (scope) => collector.pushExpectedScope(scope),
    attachPage: (extraPage) => attachOnePage(extraPage),
    detach: () => {
      if (detached) return;
      detached = true;
      for (const cleanupPage of attachedPages.values()) {
        cleanupPage();
      }
      attachedPages.clear();
    },
  };

  attachOnePage(page);
  return sensor;
}

/**
 * Explicitly allow expected runtime errors ONLY within a scoped negative test action (or until the returned
 * dispose callback is invoked). Never relaxes the default zero-error gate for any other test or phase.
 */
export function allowExpectedRuntimeErrors(
  page: Page,
  scope: ExpectedRuntimeErrorScope,
): () => void;
export function allowExpectedRuntimeErrors<T>(
  page: Page,
  scope: ExpectedRuntimeErrorScope,
  fn: () => Promise<T>,
): Promise<T>;
export function allowExpectedRuntimeErrors<T>(
  page: Page,
  scope: ExpectedRuntimeErrorScope,
  fn?: () => Promise<T>,
): (() => void) | Promise<T> {
  const sensor = PAGE_SENSOR_REGISTRY.get(page);
  if (!sensor) {
    throw new Error('[runtime-error] No runtimeErrorSensor installed on this page (import test from ./fixtures/axeTest)');
  }
  const dispose = sensor.allowExpected({ ...scope, page });
  if (!fn) return dispose;
  return (async () => {
    try {
      return await fn();
    } finally {
      // Allow pending Playwright CDP console/pageerror events from fn() to arrive before closing scope.
      if (!page.isClosed()) {
        await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0))).catch(() => {});
      }
      dispose();
    }
  })();
}
