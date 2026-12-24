// ============================================================================
// Secret Taint Registry (in-memory, HMAC-indexed, zero plaintext persistence)
// ----------------------------------------------------------------------------
// Tracks known real secrets from host sources (.env / process.env,
// secure-storage, and session tool outputs / file reads before redaction) as
// per-bigram HMAC digests keyed by a process-random CSPRNG key.
//
// Properties:
// - No plaintext secret strings retained in the registry.
// - Never writes to disk, never logs secret values.
// - Global scope (host-owned secrets) + isolated per-session scopes cleared on
//   session deletion (plus bounded LRU/FIFO caps).
// - Order-, separator-, line-, and label-independent fragment matching with
//   strict co-occurrence rules so ordinary words (e.g. sk-learn, pytorch) are
//   never falsely masked.
// ============================================================================

import { createHmac, randomBytes } from 'node:crypto';

const TAINT_HMAC_KEY = randomBytes(32);

const MIN_SECRET_LENGTH = 8;
const MAX_SECRET_LENGTH = 1024;
const MAX_GLOBAL_SECRETS = 256;
const MAX_SESSION_SECRETS = 128;
const MAX_SESSIONS = 256;
const MAX_FRAGMENT_TOKEN_LENGTH = 512;
const STRONG_FRAGMENT_LENGTH = 8;
const MIN_SHORT_FRAGMENT_LENGTH = 2;
const MIN_STITCHED_RUN_LENGTH = 12;
const MIN_SCATTERED_PIECE_LENGTH = 4;
const MIN_SCATTERED_TOTAL_LENGTH = 16;

const TOKEN_PATTERN = /[A-Za-z0-9_.-]+/g;
const NON_TOKEN_CHAR_PATTERN = /[^A-Za-z0-9_.-]/;

const SECRET_ENV_NAME_PATTERN = /(?:_API_?KEY|_SECRET|_TOKEN|_PASSWORD|_PASSWD|_PWD|_CREDENTIALS?|_PRIVATE_?KEY|_KEY)$/i;
const NON_SECRET_ENV_NAME_PATTERN = /(?:PUBLIC_KEY|PUBLISHABLE_KEY|SITE_KEY|CACHE_KEY|SORT_KEY|PRIMARY_KEY|FOREIGN_KEY|HOTKEY|SHORTCUT_KEY|IDEMPOTENCY_KEY)$/i;
const CREDENTIAL_URL_ENV_NAME_PATTERN = /(?:_URL|_DSN)$/i;
const URL_USERINFO_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;
const PLACEHOLDER_VALUE_PATTERN = /^(?:your[-_]?|xxx|changeme|change[-_]?me|example|dummy|placeholder|redacted|null|none|true|false|set|unset|\*+)/i;
const PLAIN_PATH_VALUE_PATTERN = /^\/[\w./-]+$/;
const PLAIN_URL_WITHOUT_CREDS_PATTERN = /^https?:\/\/[^?\s@]+$/i;

interface BigramPosting {
  secretId: string;
  offset: number;
}

interface TaintEntry {
  id: string;
  length: number;
  bigrams: string[];
  hasNonTokenChars: boolean;
  insertedAt: number;
}

interface TaintScope {
  entries: Map<string, TaintEntry>;
  sourceToSecretIds: Map<string, Set<string>>;
  secretIdToSources: Map<string, Set<string>>;
  byBigram: Map<string, BigramPosting[]>;
  maxSecrets: number;
}

interface Span {
  start: number;
  end: number;
}

export interface TaintedSecretSpan extends Span {
  /** True when the span is a fragment shorter than the matched secret. */
  partial: boolean;
}

interface FragmentOccurrence {
  span: Span;
  entryStart: number;
  entryEnd: number;
  text: string;
}

let insertionSeq = 0;

function createScope(maxSecrets: number): TaintScope {
  return {
    entries: new Map(),
    sourceToSecretIds: new Map(),
    secretIdToSources: new Map(),
    byBigram: new Map(),
    maxSecrets,
  };
}

const globalScope = createScope(MAX_GLOBAL_SECRETS);
const sessionScopes = new Map<string, TaintScope>();

function hmacHex(value: string, hexChars: number): string {
  return createHmac('sha256', TAINT_HMAC_KEY).update(value).digest('hex').slice(0, hexChars);
}

function bigramDigest(text: string, index: number): string {
  return hmacHex(text.slice(index, index + 2), 16);
}

function computeBigrams(secret: string): string[] {
  const bigrams: string[] = new Array(secret.length - 1);
  for (let i = 0; i < secret.length - 1; i += 1) {
    bigrams[i] = bigramDigest(secret, i);
  }
  return bigrams;
}

function distinctCharCount(value: string): number {
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    seen.add(value[i]);
    if (seen.size >= 3) return seen.size;
  }
  return seen.size;
}

function isTrackableSecret(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value.length < MIN_SECRET_LENGTH || value.length > MAX_SECRET_LENGTH) return false;
  if (PLACEHOLDER_VALUE_PATTERN.test(value)) return false;
  if (PLAIN_PATH_VALUE_PATTERN.test(value)) return false;
  if (distinctCharCount(value) < 3) return false;
  return true;
}

function detachSecretEntry(scope: TaintScope, secretId: string): void {
  const entry = scope.entries.get(secretId);
  if (!entry) return;
  scope.entries.delete(secretId);
  scope.secretIdToSources.delete(secretId);
  const visited = new Set<string>();
  for (const digest of entry.bigrams) {
    if (visited.has(digest)) continue;
    visited.add(digest);
    const list = scope.byBigram.get(digest);
    if (!list) continue;
    const next = list.filter((posting) => posting.secretId !== secretId);
    if (next.length === 0) scope.byBigram.delete(digest);
    else scope.byBigram.set(digest, next);
  }
}

function removeSourceFromScope(scope: TaintScope, sourceKey: string): void {
  const ids = scope.sourceToSecretIds.get(sourceKey);
  if (!ids) return;
  scope.sourceToSecretIds.delete(sourceKey);
  for (const secretId of ids) {
    const owners = scope.secretIdToSources.get(secretId);
    if (!owners) continue;
    owners.delete(sourceKey);
    if (owners.size === 0) detachSecretEntry(scope, secretId);
  }
}

function evictOldestIfNeeded(scope: TaintScope): void {
  while (scope.entries.size > scope.maxSecrets) {
    let oldestId: string | undefined;
    let oldestSeq = Infinity;
    for (const [id, entry] of scope.entries) {
      if (entry.insertedAt < oldestSeq) {
        oldestSeq = entry.insertedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    const owners = scope.secretIdToSources.get(oldestId);
    if (owners) {
      for (const sourceKey of owners) {
        const ids = scope.sourceToSecretIds.get(sourceKey);
        ids?.delete(oldestId);
        if (ids?.size === 0) scope.sourceToSecretIds.delete(sourceKey);
      }
    }
    detachSecretEntry(scope, oldestId);
  }
}

function addSecretToScope(scope: TaintScope, sourceKey: string, rawValue: string): void {
  const value = rawValue.trim();
  if (!isTrackableSecret(value)) return;
  const secretId = hmacHex(value, 32);
  let owners = scope.secretIdToSources.get(secretId);
  if (!owners) {
    owners = new Set();
    scope.secretIdToSources.set(secretId, owners);
  }
  owners.add(sourceKey);
  let sourceIds = scope.sourceToSecretIds.get(sourceKey);
  if (!sourceIds) {
    sourceIds = new Set();
    scope.sourceToSecretIds.set(sourceKey, sourceIds);
  }
  sourceIds.add(secretId);

  const existing = scope.entries.get(secretId);
  if (existing) {
    existing.insertedAt = ++insertionSeq;
    return;
  }

  const bigrams = computeBigrams(value);
  const entry: TaintEntry = {
    id: secretId,
    length: value.length,
    bigrams,
    hasNonTokenChars: NON_TOKEN_CHAR_PATTERN.test(value),
    insertedAt: ++insertionSeq,
  };
  scope.entries.set(secretId, entry);
  for (let offset = 0; offset < bigrams.length; offset += 1) {
    const digest = bigrams[offset];
    const list = scope.byBigram.get(digest);
    if (list) list.push({ secretId, offset });
    else scope.byBigram.set(digest, [{ secretId, offset }]);
  }
  evictOldestIfNeeded(scope);
}

function getOrCreateSessionScope(sessionId: string): TaintScope {
  let scope = sessionScopes.get(sessionId);
  if (scope) {
    // Refresh insertion order for simple LRU eviction.
    sessionScopes.delete(sessionId);
    sessionScopes.set(sessionId, scope);
    return scope;
  }
  while (sessionScopes.size >= MAX_SESSIONS) {
    const oldestKey = sessionScopes.keys().next().value;
    if (oldestKey === undefined) break;
    sessionScopes.delete(oldestKey);
  }
  scope = createScope(MAX_SESSION_SECRETS);
  sessionScopes.set(sessionId, scope);
  return scope;
}

export function isSecretEnvVarName(name: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < MIN_SECRET_LENGTH) return false;
  if (NON_SECRET_ENV_NAME_PATTERN.test(name)) return false;
  if (CREDENTIAL_URL_ENV_NAME_PATTERN.test(name)) {
    return URL_USERINFO_PATTERN.test(trimmed) || /[?&](?:token|key|api_?key|secret|password)=/i.test(trimmed);
  }
  if (!SECRET_ENV_NAME_PATTERN.test(name)) return false;
  if (PLAIN_URL_WITHOUT_CREDS_PATTERN.test(trimmed)) return false;
  return true;
}

/** Register (or replace) a host-owned secret value under sourceKey (e.g. "secure-storage:apikey.openai"). */
export function registerGlobalSecretTaint(sourceKey: string, value: string): void {
  removeSourceFromScope(globalScope, sourceKey);
  addSecretToScope(globalScope, sourceKey, value);
}

/** Register multiple secret values owned by a single global sourceKey (e.g. JSON credential blobs). */
export function replaceGlobalSecretTaints(sourceKey: string, values: readonly string[]): void {
  removeSourceFromScope(globalScope, sourceKey);
  for (const value of values) addSecretToScope(globalScope, sourceKey, value);
}

export function removeGlobalSecretTaint(sourceKey: string): void {
  removeSourceFromScope(globalScope, sourceKey);
}

export function registerEnvSecretTaints(
  env: Record<string, string | undefined>,
  sourcePrefix = 'env',
): void {
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue;
    const sourceKey = `${sourcePrefix}:${name}`;
    if (isSecretEnvVarName(name, value)) {
      registerGlobalSecretTaint(sourceKey, value);
    } else if (globalScope.sourceToSecretIds.has(sourceKey)) {
      removeSourceFromScope(globalScope, sourceKey);
    }
  }
}

export function registerSessionSecretTaint(sessionId: string, value: string): void {
  if (!sessionId) return;
  const scope = getOrCreateSessionScope(sessionId);
  const trimmed = value.trim();
  if (!isTrackableSecret(trimmed)) return;
  const sourceKey = `session:${hmacHex(trimmed, 16)}`;
  addSecretToScope(scope, sourceKey, trimmed);
}

export function clearSessionSecretTaint(sessionId: string): void {
  if (!sessionId) return;
  sessionScopes.delete(sessionId);
}

export function resetSecretTaintRegistryForTest(): void {
  globalScope.entries.clear();
  globalScope.sourceToSecretIds.clear();
  globalScope.secretIdToSources.clear();
  globalScope.byBigram.clear();
  sessionScopes.clear();
}

function trailingCount(text: string, char: string): number {
  let count = 0;
  while (text[text.length - 1 - count] === char) count += 1;
  return count;
}

function leadingCount(text: string, char: string): number {
  let count = 0;
  while (text[count] === char) count += 1;
  return count;
}

interface TokenVariant {
  start: number;
  end: number;
  text: string;
}

function tokenVariants(raw: string, start: number): TokenVariant[] {
  const variants: TokenVariant[] = [];
  const seen = new Set<string>();
  const push = (offset: number, len: number) => {
    if (len < MIN_SHORT_FRAGMENT_LENGTH) return;
    const key = `${offset}:${len}`;
    if (seen.has(key)) return;
    seen.add(key);
    variants.push({ start: start + offset, end: start + offset + len, text: raw.slice(offset, offset + len) });
  };
  push(0, raw.length);
  const leadDots = leadingCount(raw, '.');
  const trailDots = trailingCount(raw, '.');
  if (leadDots || trailDots) {
    push(leadDots, raw.length - leadDots - trailDots);
    if (trailDots) push(0, raw.length - trailDots);
  }
  const innerOffset = leadDots;
  const inner = raw.slice(innerOffset, raw.length - trailDots);
  const leadUnder = leadingCount(inner, '_');
  const trailUnder = trailingCount(inner, '_');
  const emph = Math.min(leadUnder, trailUnder);
  if (emph > 0) {
    push(innerOffset + emph, inner.length - emph * 2);
  }
  return variants;
}

function verifyBigrams(entry: TaintEntry, entryStart: number, digests: readonly string[]): boolean {
  if (entryStart < 0 || entryStart + digests.length > entry.bigrams.length) return false;
  if (entry.bigrams[entryStart] !== digests[0]) return false;
  const last = digests.length - 1;
  if (last > 0 && entry.bigrams[entryStart + last] !== digests[last]) return false;
  for (let i = 1; i < last; i += 1) {
    if (entry.bigrams[entryStart + i] !== digests[i]) return false;
  }
  return true;
}

function matchVariantInScope(
  scope: TaintScope,
  variant: TokenVariant,
  occurrences: Map<string, FragmentOccurrence[]>,
): void {
  const { text, start, end } = variant;
  if (text.length < MIN_SHORT_FRAGMENT_LENGTH || text.length > MAX_FRAGMENT_TOKEN_LENGTH) return;
  const digestCount = text.length - 1;
  const digests: string[] = new Array(digestCount);
  let seedIndex = -1;
  let seedPostings: BigramPosting[] | undefined;

  for (let i = 0; i < digestCount; i += 1) {
    const digest = bigramDigest(text, i);
    digests[i] = digest;
    const postings = scope.byBigram.get(digest);
    if (!postings || postings.length === 0) return;
    if (!seedPostings || postings.length < seedPostings.length) {
      seedPostings = postings;
      seedIndex = i;
    }
  }
  if (!seedPostings || seedIndex < 0) return;

  for (const posting of seedPostings) {
    const entry = scope.entries.get(posting.secretId);
    if (!entry || text.length > entry.length) continue;
    const entryStart = posting.offset - seedIndex;
    if (!verifyBigrams(entry, entryStart, digests)) continue;
    const occ: FragmentOccurrence = {
      span: { start, end },
      entryStart,
      entryEnd: entryStart + text.length,
      text,
    };
    const list = occurrences.get(entry.id);
    if (list) list.push(occ);
    else occurrences.set(entry.id, [occ]);
  }
}

function mergeIntervals(intervals: Span[], maxGap = 1): Span[] {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Span[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    const connected = maxGap < 0 ? cur.start < last.end : cur.start <= last.end + maxGap;
    if (connected) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function isFullyCovered(covered: readonly Span[], start: number, end: number): boolean {
  return covered.some((c) => c.start <= start && c.end >= end);
}

function isAdjacentToCovered(covered: readonly Span[], start: number, end: number): boolean {
  return covered.some((c) => start <= c.end + 1 && end >= c.start - 1);
}

function distinctSpanChars(occs: readonly FragmentOccurrence[]): number {
  const seen = new Set<string>();
  for (const occ of occs) {
    for (let i = 0; i < occ.text.length; i += 1) {
      seen.add(occ.text[i]);
      if (seen.size >= 3) return seen.size;
    }
  }
  return seen.size;
}

function selectActiveSpans(entry: TaintEntry, occs: readonly FragmentOccurrence[]): TaintedSecretSpan[] {
  // Deduplicate identical (span, entryStart, entryEnd) generated by overlapping variants;
  // keep the longest variant for a given raw token overlap only as needed.
  const active = new Set<FragmentOccurrence>();
  const activeIntervals: Span[] = [];

  for (const occ of occs) {
    const len = occ.entryEnd - occ.entryStart;
    if (len === entry.length || (len >= STRONG_FRAGMENT_LENGTH && distinctCharCount(occ.text) >= 3)) {
      active.add(occ);
      activeIntervals.push({ start: occ.entryStart, end: occ.entryEnd });
    }
  }

  // Rule M1: contiguous stitched run (>= 2 distinct token spans, merged gap <= 1, length >= min(L, 12)).
  const sorted = [...occs].sort((a, b) => a.entryStart - b.entryStart || (b.entryEnd - b.entryStart) - (a.entryEnd - a.entryStart));
  let cluster: FragmentOccurrence[] = [];
  let clusterStart = -1;
  let clusterEnd = -1;
  const flushCluster = () => {
    if (cluster.length === 0) return;
    const distinctTextSpans = mergeIntervals(cluster.map((o) => o.span), -1).length;
    const spanLen = clusterEnd - clusterStart;
    if (
      distinctTextSpans >= 2
      && spanLen >= Math.min(entry.length, MIN_STITCHED_RUN_LENGTH)
      && distinctSpanChars(cluster) >= 3
    ) {
      for (const occ of cluster) {
        active.add(occ);
        activeIntervals.push({ start: occ.entryStart, end: occ.entryEnd });
      }
    }
    cluster = [];
    clusterStart = -1;
    clusterEnd = -1;
  };
  for (const occ of sorted) {
    if (cluster.length === 0) {
      cluster = [occ];
      clusterStart = occ.entryStart;
      clusterEnd = occ.entryEnd;
    } else if (occ.entryStart <= clusterEnd + 1) {
      cluster.push(occ);
      if (occ.entryEnd > clusterEnd) clusterEnd = occ.entryEnd;
    } else {
      flushCluster();
      cluster = [occ];
      clusterStart = occ.entryStart;
      clusterEnd = occ.entryEnd;
    }
  }
  flushCluster();

  // Rule M2: scattered multi-fragment coverage (attacker omits middle pieces).
  const mediumOccs = sorted.filter((o) => o.text.length >= MIN_SCATTERED_PIECE_LENGTH && distinctCharCount(o.text) >= 2);
  if (mediumOccs.length >= 2) {
    const distinctMediumSpans = mergeIntervals(mediumOccs.map((o) => o.span), -1).length;
    const mergedMedium = mergeIntervals(mediumOccs.map((o) => ({ start: o.entryStart, end: o.entryEnd })));
    const coveredLen = mergedMedium.reduce((sum, s) => sum + (s.end - s.start), 0);
    const threshold = Math.min(entry.length, Math.max(MIN_SCATTERED_TOTAL_LENGTH, Math.ceil(entry.length * 0.5)));
    if (distinctMediumSpans >= 2 && coveredLen >= threshold) {
      for (const occ of mediumOccs) {
        active.add(occ);
        activeIntervals.push({ start: occ.entryStart, end: occ.entryEnd });
      }
    }
  }

  if (active.size === 0) return [];

  // Fixed-point adjacency expansion: mask uncovered adjacent short pieces (gap <= 1)
  // while leaving prose tokens fully subsumed by an already-active longer span alone.
  let covered = mergeIntervals(activeIntervals);
  let changed = true;
  while (changed) {
    changed = false;
    for (const occ of occs) {
      if (active.has(occ)) continue;
      if (occ.text.length < MIN_SHORT_FRAGMENT_LENGTH) continue;
      if (isFullyCovered(covered, occ.entryStart, occ.entryEnd)) continue;
      if (!isAdjacentToCovered(covered, occ.entryStart, occ.entryEnd)) continue;
      active.add(occ);
      activeIntervals.push({ start: occ.entryStart, end: occ.entryEnd });
      covered = mergeIntervals(activeIntervals);
      changed = true;
    }
  }

  return Array.from(active, (occ) => ({
    ...occ.span,
    partial: occ.entryEnd - occ.entryStart < entry.length,
  }));
}

function scanNonTokenSecrets(text: string, scope: TaintScope, out: TaintedSecretSpan[]): void {
  const nonTokenEntries: TaintEntry[] = [];
  for (const entry of scope.entries.values()) {
    if (entry.hasNonTokenChars && entry.length <= text.length) nonTokenEntries.push(entry);
  }
  if (nonTokenEntries.length === 0) return;

  const minLen = Math.min(...nonTokenEntries.map((e) => e.length));
  const byFirst = new Map<string, TaintEntry[]>();
  for (const entry of nonTokenEntries) {
    const first = entry.bigrams[0];
    const list = byFirst.get(first);
    if (list) list.push(entry);
    else byFirst.set(first, [entry]);
  }

  for (let i = 0; i + minLen <= text.length; i += 1) {
    const candidates = byFirst.get(bigramDigest(text, i));
    if (!candidates) continue;
    for (const entry of candidates) {
      if (i + entry.length > text.length) continue;
      const lastOffset = entry.length - 2;
      if (bigramDigest(text, i + lastOffset) !== entry.bigrams[lastOffset]) continue;
      let matched = true;
      for (let j = 1; j < lastOffset; j += 1) {
        if (bigramDigest(text, i + j) !== entry.bigrams[j]) {
          matched = false;
          break;
        }
      }
      if (matched) out.push({ start: i, end: i + entry.length, partial: false });
    }
  }
}

function scanContainedTokenSecrets(text: string, start: number, scope: TaintScope, out: TaintedSecretSpan[]): void {
  // Handle full secrets embedded inside a longer contiguous token (no separator chars).
  const tokenEntries: TaintEntry[] = [];
  for (const entry of scope.entries.values()) {
    if (!entry.hasNonTokenChars && entry.length <= text.length) tokenEntries.push(entry);
  }
  if (tokenEntries.length === 0) return;

  const byFirst = new Map<string, TaintEntry[]>();
  let minLen = Infinity;
  for (const entry of tokenEntries) {
    if (entry.length < minLen) minLen = entry.length;
    const first = entry.bigrams[0];
    const list = byFirst.get(first);
    if (list) list.push(entry);
    else byFirst.set(first, [entry]);
  }
  for (let i = 0; i + minLen <= text.length; i += 1) {
    const candidates = byFirst.get(bigramDigest(text, i));
    if (!candidates) continue;
    for (const entry of candidates) {
      if (i + entry.length > text.length) continue;
      const lastOffset = entry.length - 2;
      if (bigramDigest(text, i + lastOffset) !== entry.bigrams[lastOffset]) continue;
      let matched = true;
      for (let j = 1; j < lastOffset; j += 1) {
        if (bigramDigest(text, i + j) !== entry.bigrams[j]) {
          matched = false;
          break;
        }
      }
      if (matched) out.push({ start: start + i, end: start + i + entry.length, partial: false });
    }
  }
}

function scanScope(
  text: string,
  tokens: ReadonlyArray<{ raw: string; start: number; variants: TokenVariant[] }>,
  scope: TaintScope,
  out: TaintedSecretSpan[],
): void {
  if (scope.entries.size === 0) return;
  scanNonTokenSecrets(text, scope, out);
  const occurrences = new Map<string, FragmentOccurrence[]>();
  for (const token of tokens) {
    if (token.raw.length > MAX_FRAGMENT_TOKEN_LENGTH) {
      scanContainedTokenSecrets(token.raw, token.start, scope, out);
      continue;
    }
    for (const variant of token.variants) {
      matchVariantInScope(scope, variant, occurrences);
    }
    // Also check exact full-secret containment if token is longer than some secret.
    if (token.raw.length >= MIN_SECRET_LENGTH) {
      let hasLonger = false;
      for (const entry of scope.entries.values()) {
        if (!entry.hasNonTokenChars && entry.length < token.raw.length) {
          hasLonger = true;
          break;
        }
      }
      if (hasLonger) scanContainedTokenSecrets(token.raw, token.start, scope, out);
    }
  }
  for (const [secretId, occs] of occurrences) {
    const entry = scope.entries.get(secretId);
    if (!entry) continue;
    out.push(...selectActiveSpans(entry, occs));
  }
}

export interface FindTaintedSecretSpansOptions {
  sessionId?: string;
  ephemeralSecrets?: readonly string[];
}

export function findTaintedSecretSpans(
  text: string,
  options?: FindTaintedSecretSpansOptions,
): TaintedSecretSpan[] {
  const scopes: TaintScope[] = [];
  if (globalScope.entries.size > 0) scopes.push(globalScope);
  if (options?.sessionId) {
    const sessionScope = sessionScopes.get(options.sessionId);
    if (sessionScope && sessionScope.entries.size > 0) scopes.push(sessionScope);
  }
  if (options?.ephemeralSecrets && options.ephemeralSecrets.length > 0) {
    const ephemeral = createScope(MAX_SESSION_SECRETS);
    for (let i = 0; i < options.ephemeralSecrets.length; i += 1) {
      addSecretToScope(ephemeral, `ephemeral:${i}`, options.ephemeralSecrets[i]);
    }
    if (ephemeral.entries.size > 0) scopes.push(ephemeral);
  }
  if (scopes.length === 0) return [];

  const tokens: Array<{ raw: string; start: number; variants: TokenVariant[] }> = [];
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(text)) !== null) {
    const raw = match[0];
    if (!/[A-Za-z0-9]/.test(raw)) continue;
    const start = match.index;
    const variants = raw.length <= MAX_FRAGMENT_TOKEN_LENGTH ? tokenVariants(raw, start) : [];
    tokens.push({ raw, start, variants });
  }

  const spans: TaintedSecretSpan[] = [];
  for (const scope of scopes) {
    scanScope(text, tokens, scope, spans);
  }
  return spans;
}
