// ============================================================================
// Jev browser step assertions — rule extraction + page evidence (no model)
// ============================================================================

import { JEV_ASSERTION_KINDS } from '../../../../shared/constants/jevQuestions';
import { extractTaskUrls } from './taskUrlText';

type JevAssertionKind = typeof JEV_ASSERTION_KINDS[number];

export interface JevPageAssertion {
  id: string;
  kind: JevAssertionKind;
  needle: string;
  name?: string;
  selectorHint?: string;
  /** Self-extracted navigate-target url_includes. Does not participate in allMet. */
  precondition?: boolean;
}

export interface JevAssertionEvidence {
  url: string;
  title: string;
  headings: Array<{ text: string }>;
  elements: Array<{
    text: string;
    ariaLabel?: string | null;
    name?: string;
    placeholder?: string | null;
    role?: string | null;
    selectorHint?: string;
  }>;
  formValues: Record<string, string>;
  /** Live editable fields with a unique form key, for named form_value_equals checks. */
  fields?: readonly JevFieldValue[];
  /** Values this run typed, read back exactly and saw sent in an accepted request. */
  submittedFields?: readonly JevFieldValue[];
  downloads: Array<{ name: string; sha256: string }>;
}

export interface JevFieldValue {
  name: string;
  selector?: string;
  value: string;
}

const QUOTE_RE = /[“”«»『』「」]([^“”«»『』「」]{1,80})[“”«»『』「」]|"([^"]{1,80})"|'([^']{1,80})'|‘([^’]{1,80})’/g;
const PATH_RE = /(?:^|[\s,;:（(])(\/[\w\-./]+)(?=$|[\s,;:)）])/g;

function isAssertionKind(value: unknown): value is JevAssertionKind {
  return typeof value === 'string' && (JEV_ASSERTION_KINDS as readonly string[]).includes(value);
}

function needleRequired(kind: JevAssertionKind): boolean {
  return kind !== 'element_exists';
}

function hasElementExistsLocator(candidate: {
  name?: unknown;
  selectorHint?: unknown;
}): boolean {
  const selector = typeof candidate.selectorHint === 'string' ? candidate.selectorHint.trim() : '';
  if (selector) return true;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  return Boolean(name);
}

const FILL_VERB_RE = /填写|填入|填成|填|输入|fill|type|enter|input/gi;
const ACTION_VERB_RE = /点击|click|submit|填写|填入|填成|填|输入|fill|type|enter|input|提交|按|点/gi;
const COMPLETION_MARKER_RE = /直到|until\b/gi;

function lastMatchIndex(pattern: RegExp, text: string): number {
  pattern.lastIndex = 0;
  let last = -1;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match) {
    last = match.index;
    if (match[0].length === 0) pattern.lastIndex += 1;
    match = pattern.exec(text);
  }
  return last;
}

/** True when a completion marker sits between the nearest action verb and the quote. */
function completionOwnsQuote(prefix: string, verbPattern: RegExp): boolean {
  const verbAt = lastMatchIndex(verbPattern, prefix);
  if (verbAt < 0) return false;
  return lastMatchIndex(COMPLETION_MARKER_RE, prefix) > verbAt;
}

function quotedActionPrecondition(prefix: string): boolean {
  const actionAt = lastMatchIndex(ACTION_VERB_RE, prefix);
  if (actionAt < 0) return false;
  // 「填写完成后直到页面显示「报名成功」」: 直到 is closer than 填, so the quote is the goal.
  return lastMatchIndex(COMPLETION_MARKER_RE, prefix) < actionAt;
}

function quoteGovernedByFill(prefix: string): boolean {
  return lastMatchIndex(FILL_VERB_RE, prefix) >= 0 && !completionOwnsQuote(prefix, FILL_VERB_RE);
}

/** Quoted strings the user asked to type, even when they also appear after 直到. */
export function quotedFillNeedles(task: string): Set<string> {
  const needles = new Set<string>();
  QUOTE_RE.lastIndex = 0;
  let quoted: RegExpExecArray | null = QUOTE_RE.exec(task);
  while (quoted) {
    const fragment = (quoted[1] || quoted[2] || quoted[3] || quoted[4] || '').trim();
    const prefix = task.slice(Math.max(0, quoted.index - 20), quoted.index);
    if (fragment && quoteGovernedByFill(prefix)) needles.add(normalize(fragment));
    quoted = QUOTE_RE.exec(task);
  }
  return needles;
}

function normalize(value: unknown): string {
  return String(value ?? '').toLowerCase();
}

function includesInsensitive(hay: unknown, needle: unknown): boolean {
  return normalize(hay).includes(normalize(needle));
}

function traceDroppedAssertion(reason: string, index: number, kind: unknown): void {
  console.warn(`[jevBrowserAssertions] drop assertion: ${reason} index=${index} kind=${String(kind)}`);
}

function sanitizeOverrideAssertion(raw: unknown, index: number): JevPageAssertion | null {
  if (!raw || typeof raw !== 'object') {
    traceDroppedAssertion('not an object', index, undefined);
    return null;
  }
  const candidate = raw as {
    id?: unknown;
    kind?: unknown;
    needle?: unknown;
    name?: unknown;
    selectorHint?: unknown;
  };
  if (!isAssertionKind(candidate.kind)) {
    traceDroppedAssertion('kind not in whitelist', index, candidate.kind);
    return null;
  }
  const trimmedNeedle = typeof candidate.needle === 'string' ? candidate.needle.trim() : '';
  if (needleRequired(candidate.kind) && typeof candidate.needle !== 'string') {
    traceDroppedAssertion('needle missing', index, candidate.kind);
    return null;
  }
  if (needleRequired(candidate.kind) && !trimmedNeedle) {
    traceDroppedAssertion('needle empty', index, candidate.kind);
    return null;
  }
  if (candidate.kind === 'element_exists' && !hasElementExistsLocator(candidate)) {
    traceDroppedAssertion('element_exists without locator', index, candidate.kind);
    return null;
  }
  const assertion: JevPageAssertion = {
    id: typeof candidate.id === 'string' && candidate.id ? candidate.id : `a${index + 1}`,
    kind: candidate.kind,
    needle: trimmedNeedle,
  };
  if (typeof candidate.name === 'string') assertion.name = candidate.name;
  if (typeof candidate.selectorHint === 'string') assertion.selectorHint = candidate.selectorHint;
  return assertion;
}

export function stripUrlQuerySecrets(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = '';
    url.search = '';
    return `${url.origin}${url.pathname}`.replace(/\/$/, '') || url.origin;
  } catch {
    return raw.split(/[?#]/)[0];
  }
}

// url_equals 是精确匹配契约：只去 fragment，query 原样参与比较（?status=paid ≠ ?status=pending）。
// 送 Jev 的 state 脱敏仍走 stripUrlQuerySecrets，两者不得混用。
function stripUrlFragment(raw: string): string {
  const hashIndex = raw.indexOf('#');
  return hashIndex === -1 ? raw : raw.slice(0, hashIndex);
}

function looksLikePath(value: string): boolean {
  if (value.length < 2 || value.length > 80) return false;
  if (!value.startsWith('/')) return false;
  if (value === '/') return false;
  return /[a-z]/i.test(value);
}

function sameOriginAndPath(left: string, right: string): boolean {
  try {
    const a = new URL(stripUrlQuerySecrets(left));
    const b = new URL(stripUrlQuerySecrets(right));
    return a.origin.toLowerCase() === b.origin.toLowerCase()
      && a.pathname.replace(/\/$/, '').toLowerCase() === b.pathname.replace(/\/$/, '').toLowerCase();
  } catch {
    return stripUrlQuerySecrets(left).toLowerCase() === stripUrlQuerySecrets(right).toLowerCase();
  }
}

/** Caller checks that survive sanitizing; undefined when none were given or every one was dropped. */
export function sanitizeJevOverrides(
  override?: Array<JevPageAssertion | Record<string, unknown>>,
): JevPageAssertion[] | undefined {
  if (!override?.length) return undefined;
  const kept: JevPageAssertion[] = [];
  override.forEach((assertion, index) => {
    const sanitized = sanitizeOverrideAssertion(assertion, index);
    if (sanitized) kept.push(sanitized);
  });
  if (kept.length) return kept;
  console.warn(`[jevBrowserAssertions] dropped all ${override.length} assertions; extracting from task`);
  return undefined;
}

export function extractJevAssertions(
  task: string,
  override?: Array<JevPageAssertion | Record<string, unknown>>,
): JevPageAssertion[] {
  const explicit = sanitizeJevOverrides(override);
  if (explicit) return explicit;

  const found: JevPageAssertion[] = [];
  const byKey = new Map<string, JevPageAssertion>();
  const add = (kind: JevAssertionKind, needle: string, precondition = false) => {
    const trimmed = needle.trim();
    if (!trimmed) return;
    const key = `${kind}:${normalize(trimmed)}`;
    const existing = byKey.get(key);
    if (existing) {
      // 「填成「已保存」，直到页面显示「已保存」」: the later goal wins over the fill precondition.
      if (!precondition && existing.precondition) delete existing.precondition;
      return;
    }
    const assertion: JevPageAssertion = {
      id: `a${found.length + 1}`,
      kind,
      needle: trimmed,
      ...(precondition ? { precondition: true } : {}),
    };
    found.push(assertion);
    byKey.set(key, assertion);
  };

  const taskUrls = extractTaskUrls(task);
  const navigateTarget = taskUrls[0] ? stripUrlQuerySecrets(taskUrls[0]) : null;
  for (const match of taskUrls) {
    const needle = stripUrlQuerySecrets(match);
    const precondition = Boolean(navigateTarget && sameOriginAndPath(needle, navigateTarget));
    add('url_includes', needle, precondition);
  }

  QUOTE_RE.lastIndex = 0;
  let quoted: RegExpExecArray | null = QUOTE_RE.exec(task);
  while (quoted) {
    const fragment = quoted[1] || quoted[2] || quoted[3] || quoted[4] || '';
    const prefix = task.slice(Math.max(0, quoted.index - 20), quoted.index);
    if (/title|标题/i.test(prefix)) add('title_includes', fragment);
    else add('element_text_includes', fragment, quotedActionPrecondition(prefix));
    quoted = QUOTE_RE.exec(task);
  }

  PATH_RE.lastIndex = 0;
  let pathMatch: RegExpExecArray | null = PATH_RE.exec(task);
  while (pathMatch) {
    const path = pathMatch[1];
    const fromTaskUrl = pathMatch[0].startsWith('://') || taskUrls.some((url) => url.includes(path));
    if (looksLikePath(path) && !fromTaskUrl) add('url_includes', path);
    pathMatch = PATH_RE.exec(task);
  }

  return found;
}

export function evaluateJevAssertions(
  assertions: JevPageAssertion[],
  evidence: JevAssertionEvidence,
): { allMet: boolean; results: Array<JevPageAssertion & { met: boolean }> } {
  const results = assertions.map((assertion) => ({
    ...assertion,
    met: matchAssertion(assertion, evidence),
  }));
  const goal = results.filter((result) => !result.precondition);
  return {
    allMet: goal.length > 0 && goal.every((result) => result.met),
    results,
  };
}

function matchAssertion(assertion: JevPageAssertion, evidence: JevAssertionEvidence): boolean {
  switch (assertion.kind) {
    case 'url_includes':
      return includesInsensitive(evidence.url, assertion.needle);
    case 'url_equals':
      return normalize(stripUrlFragment(evidence.url)) === normalize(stripUrlFragment(assertion.needle));
    case 'url_not_includes':
      return !includesInsensitive(evidence.url, assertion.needle);
    case 'title_includes':
      return includesInsensitive(evidence.title, assertion.needle);
    case 'heading_includes':
      return evidence.headings.some((heading) => includesInsensitive(heading.text, assertion.needle));
    case 'element_text_includes':
      // Page copy: title, visible headings (the loop drops hidden ones) and control text.
      // name is the targeting accessible name (label-for text, submit value). It is
      // not page copy: a field labeled 「姓名」 must not satisfy 「直到新页面出现「姓名」」.
      return includesInsensitive(evidence.title, assertion.needle)
        || evidence.headings.some((heading) => includesInsensitive(heading.text, assertion.needle))
        || evidence.elements.some((element) => (
          includesInsensitive(element.text || '', assertion.needle)
          || includesInsensitive(element.ariaLabel || '', assertion.needle)
          || includesInsensitive(element.placeholder || '', assertion.needle)
        ));
    case 'form_value_equals': {
      // Exact value. A submitted form no longer has live inputs, so a value this run
      // read back and saw sent also counts; the caller's claim never does.
      const holds = (field: JevFieldValue) => field.value === assertion.needle && fieldMatches(assertion, field);
      if (evidence.submittedFields?.some(holds)) return true;
      if (assertion.name || assertion.selectorHint) return Boolean(evidence.fields?.some(holds));
      return Object.values(evidence.formValues).includes(assertion.needle);
    }
    case 'element_exists':
      // 只按 name（文本/aria-label）匹配：element.role 是页面显式 role= 属性，
      // 原生 button/input 恒为 null，role 相等条件生产恒不成立，已砍。
      return evidence.elements.some((element) => {
        if (assertion.selectorHint && element.selectorHint === assertion.selectorHint) return true;
        if (!assertion.name) return false;
        return includesInsensitive(element.name || '', assertion.name)
          || includesInsensitive(element.text || '', assertion.name)
          || includesInsensitive(element.ariaLabel || '', assertion.name);
      });
    case 'download_artifact_present':
      return evidence.downloads.some((artifact) => (
        includesInsensitive(artifact.name, assertion.needle)
        || normalize(artifact.sha256) === normalize(assertion.needle)
      ));
    default:
      return false;
  }
}

function collapsed(value: string): string {
  return normalize(value).replace(/\s+/g, ' ').trim();
}

/**
 * Headings whose text the page actually renders. CDP snapshot headings include
 * display:none nodes; innerText (with CSS text-transform) does not.
 */
export function visibleHeadings<T extends { text: string }>(headings: readonly T[], visibleText: string): T[] {
  const rendered = collapsed(visibleText);
  return headings.filter((heading) => {
    const text = collapsed(heading.text);
    return Boolean(text) && rendered.includes(text);
  });
}

function fieldLabel(value: string): string {
  return normalize(value).replace(/\s+/g, ' ').replace(/[\s*:：]+$/, '').trim();
}

/** name / selectorHint narrow a form_value_equals check to one field. */
export function fieldMatches(
  assertion: Pick<JevPageAssertion, 'name' | 'selectorHint'>,
  field: JevFieldValue,
): boolean {
  if (assertion.selectorHint && field.selector !== assertion.selectorHint) return false;
  return !assertion.name || fieldLabel(field.name) === fieldLabel(assertion.name);
}

export function pageFingerprint(evidence: JevAssertionEvidence, inViewNames: string[]): string {
  const form = Object.entries(evidence.formValues)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join(';');
  return [
    evidence.url,
    evidence.title,
    [...inViewNames].sort().join(','),
    form,
  ].join('|');
}
