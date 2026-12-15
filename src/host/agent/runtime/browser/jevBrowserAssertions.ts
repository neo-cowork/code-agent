// ============================================================================
// Jev browser step assertions — rule extraction + page evidence (no model)
// ============================================================================

import { JEV_ASSERTION_KINDS } from '../../../../shared/constants/jevQuestions';
import type { JevCandidate } from '../../../services/infra/browser/jevBrowserSnapshotPrep';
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
  fields?: readonly JevCandidate[];
  submitted?: ReadonlySet<JevPageAssertion>;
  downloads: Array<{ name: string; sha256: string }>;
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

interface RequestedFieldSpan {
  label: string;
  value: string;
  start: number;
  end: number;
}

const FILL_ASSIGNMENT_RE = /(?<!\b(?:not|never)\s+)(?<!n't\s+)\bfill\s+(?:the\s+)?(?:["“]([^"”\n]{1,80})["”]|['‘]([^'’\n]{1,80})['’]|((?:(?!\s+(?:and|then)\s+|\.(?:\s|$))[^"”'‘’=,;\n]){1,80}?))(?:\s+(?:(?:text|input)\s+)?field\b)?(?:\s+with\s+(?:exactly(?::|\s)\s*)?|\s*=\s*)(?:["“]([^"”\n]{1,160})["”]|['‘]([^'’\n]{1,160})['’]|([^"”\n]{1,160}?)(?=[,;\n—]|\s+—|\.(?:\s|$)|\s+(?:and|then)\s+|$))/gi;

const INTO_ASSIGNMENT_RE = /(?<!\b(?:not|never|press|hit)\s+)(?<!n't\s+)\b(?:type|enter)\s+(?:exactly(?::|\s)\s*)?(?:["“]([^"”\n]{1,160})["”]|['‘]([^'’\n]{1,160})['’]|(?!["“'‘])((?:(?!\s+(?:and|then)\s+|\.(?:\s|$))[^"”,;\n]){1,160}?))\s+into\s+(?:the\s+)?(?:["“]([^"”\n]{1,80})["”](?:\s+(?:(?:text|input)\s+)?field\b)?|['‘]([^'’\n]{1,80})['’](?:\s+(?:(?:text|input)\s+)?field\b)?|(?!["“'‘])((?:(?!\s+(?:and|then)\s+|\.(?:\s|$))[^"”,;\n—]){1,80}?)(?:\s+(?:(?:text|input)\s+)?field\b|(?=[,;\n—]|\s+—|\.(?:\s|$)|\s+(?:and|then)\s+|$)))/gi;

const GENERIC_LABEL_RE = /^(?:their|its|any|other|another|matching|corresponding)\b|\b(?:form|fields|inputs)\b$/i;
const GENERIC_VALUE_RE = /^(?:(?:those|these|each|every|any|anything|nothing)\b|(?:the|that)\s+values?$|values?$)/i;

function extractRequestedFields(task: string): RequestedFieldSpan[] {
  const spans: RequestedFieldSpan[] = [];
  const push = (
    rawLabel: string,
    rawValue: string,
    labelUnquoted: boolean,
    valueUnquoted: boolean,
    start: number,
    end: number,
  ) => {
    const label = normalize(rawLabel.trim());
    const value = rawValue.trim();
    if (!label || !value) return;
    if (labelUnquoted && GENERIC_LABEL_RE.test(label)) return;
    if (valueUnquoted && GENERIC_VALUE_RE.test(value)) return;
    spans.push({ label, value, start, end });
  };
  for (const match of task.matchAll(FILL_ASSIGNMENT_RE)) {
    const start = match.index ?? 0;
    push(
      match[1] ?? match[2] ?? match[3] ?? '',
      match[4] ?? match[5] ?? match[6] ?? '',
      match[3] !== undefined,
      match[6] !== undefined,
      start,
      start + match[0].length,
    );
  }
  for (const match of task.matchAll(INTO_ASSIGNMENT_RE)) {
    const start = match.index ?? 0;
    push(
      match[4] ?? match[5] ?? match[6] ?? '',
      match[1] ?? match[2] ?? match[3] ?? '',
      match[6] !== undefined,
      match[3] !== undefined,
      start,
      start + match[0].length,
    );
  }
  return spans.sort((left, right) => left.start - right.start);
}

/** Quoted strings the user asked to type, even when they also appear after 直到. */
export function quotedFillNeedles(task: string): Set<string> {
  const needles = new Set<string>();
  for (const span of extractRequestedFields(task)) needles.add(normalize(span.value));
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

export function sanitizeJevOverrides(override?: Array<JevPageAssertion | Record<string, unknown>>) {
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

  const requestedSpans = extractRequestedFields(task);
  QUOTE_RE.lastIndex = 0;
  let quoted: RegExpExecArray | null = QUOTE_RE.exec(task);
  while (quoted) {
    const fragment = quoted[1] || quoted[2] || quoted[3] || quoted[4] || '';
    const quoteStart = quoted.index;
    const quoteEnd = quoteStart + quoted[0].length;
    const prefix = task.slice(Math.max(0, quoteStart - 20), quoteStart);
    const inRequested = requestedSpans.some(span => quoteStart >= span.start && quoteEnd <= span.end);
    if (inRequested) add('element_text_includes', fragment, true);
    else if (/title|标题/i.test(prefix)) add('title_includes', fragment);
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
  receipt?: ReturnType<JevFormReadbacks['verify']>,
): { allMet: boolean; results: Array<JevPageAssertion & { met: boolean }> } {
  const observed = receipt ? { ...evidence, submitted: receipt.submitted } : evidence;
  const results = assertions.map((assertion) => ({
    ...assertion,
    met: matchAssertion(assertion, observed),
  }));
  const goal = results.filter((result) => !result.precondition);
  const completion = !receipt?.required || (
    goal.some(check => check.kind !== 'form_value_equals' && check.kind !== 'url_not_includes')
    && assertions.every(check => check.kind !== 'form_value_equals' || receipt.submitted.has(check))
  );
  return {
    allMet: completion && receipt?.valid !== false && goal.length > 0 && goal.every((result) => result.met),
    results,
  };
}

function matchesField(assertion: JevPageAssertion, field: JevCandidate): boolean {
  return (!assertion.selectorHint || field.targetRef.selector === assertion.selectorHint)
    && (!assertion.name || [field.name, field.formKey].some(name => normalize(name) === normalize(assertion.name)));
}

interface FormReadback {
  label: string;
  value: string;
  checks: JevPageAssertion[];
}

// Page innerText represents a description list as alternating label and value
// lines. Also handle a label and value on one line. Absence is not a conflict;
// any echo that differs is, even when another echo of the same label matches.
function contradictsReceipt(
  lines: string[],
  entry: { label: string; value: string },
  knownLabels: ReadonlySet<string>,
): boolean {
  const label = normalize(entry.label.trim());
  if (!label) return false;
  const echoes: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const prefix = normalize(line.slice(0, label.length));
    if (prefix !== label) continue;
    const tail = line.slice(label.length).trim();
    if (tail && !/^[:：]/.test(tail)) continue;
    const inline = tail.slice(1).trim();
    if (inline) {
      echoes.push(inline);
      continue;
    }
    const next = lines[index + 1];
    if (next && !knownLabels.has(normalize(next))) echoes.push(next);
  }
  return echoes.some(echo => echo !== entry.value);
}

/** Pending keys are local to one document. Only successful submissions carry them forward. */
export class JevFormReadbacks {
  private readonly pending = new Map<string, FormReadback>();
  private readonly submitted: FormReadback[] = [];
  private rejected = false;
  private incomplete = false;
  private required: boolean;
  private readonly requested: Array<{ label: string; value: string }>;

  constructor(task: string) {
    // Keep the action requirement independent of the model's choice of page checks.
    const intent = task.replace(/https?:\/\/\S+/gi, '').replace(QUOTE_RE, '');
    this.required = /\b(?:submit|register|sign up)\b|\bcomplete (?:the |this )?(?:[\w-]+ ){0,3}(?:registration|form)\b|提交|报名|注册/i.test(intent)
      || (/\b(?:fill|type|enter|input)\b|填|输入/i.test(intent)
        && /\b(?:form|registration|click|next)\b|表单|点击|下一步/i.test(intent));
    // Explicit "fill <label> with <value>" and "type/enter <value> into <label>"
    // instructions catch a skipped step or a wrong value echoed by input and receipt.
    this.requested = extractRequestedFields(task).map(({ label, value }) => ({ label, value }));
  }

  readBack(field: JevCandidate, typed: string, values: Record<string, string>, assertions: JevPageAssertion[]) {
    const key = field.formKey;
    if (!key || values[key] !== typed) {
      this.incomplete = true;
      return;
    }
    this.pending.set(key, {
      label: field.name, value: typed,
      checks: assertions.filter(a =>
        a.kind === 'form_value_equals' && a.needle === typed && matchesField(a, field)),
    });
  }

  navigate(kind: 'submitted' | 'rejected' | 'other', beforeClick: Record<string, string>) {
    if (kind === 'submitted' && (this.pending.size || this.incomplete)) this.required = true;
    this.rejected = kind === 'rejected';
    if (kind === 'other' && (this.pending.size || this.hasSubmissions)) this.incomplete = true;
    if (kind === 'other') this.submitted.length = 0;
    if (kind === 'submitted') {
      for (const [key, entry] of this.pending) {
        if (beforeClick[key] === entry.value) this.submitted.push(entry);
        else this.incomplete = true;
      }
    }
    this.pending.clear();
  }

  verify(visibleText: string) {
    const lines = visibleText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    // Requested pairs are checked against the page only for submit tasks, like the readback check below.
    const expected = this.required ? [...this.submitted, ...this.requested] : this.submitted;
    const knownLabels = new Set(expected.map(entry => normalize(entry.label.trim())).filter(Boolean));
    const conflict = expected.some(entry => contradictsReceipt(lines, entry, knownLabels));
    return {
      required: this.required,
      valid: !conflict && !this.rejected && (!this.required || (
        this.hasSubmissions && !this.incomplete && this.pending.size === 0
        && this.requested.every(({ label, value }) => {
          const readbacks = this.submitted.filter(entry => normalize(entry.label) === label);
          return readbacks.length > 0 && readbacks.every(entry => entry.value === value);
        })
      )),
      submitted: new Set(this.submitted.flatMap(entry => entry.checks)),
    };
  }

  get hasSubmissions(): boolean {
    return this.submitted.length > 0;
  }

  progress(reason?: string): string | undefined {
    if (!this.submitted.length || reason !== 'low_confidence') return undefined;
    return [
      `Read back and submitted ${this.submitted.length} field(s). Completion is unconfirmed.`,
      'Do not repeat submitted steps. Check the current page before continuing.',
      'If the final page confirms success, report the outcome and values even if the guided method stopped early.',
      'Otherwise describe the observed progress. Omit internal tool names and states.',
    ].join(' ');
  }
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
      // name is the targeting accessible name (label-for text, submit value). It is
      // not page copy: a field labeled 「姓名」 must not satisfy 「直到新页面出现「姓名」」.
      return includesInsensitive(evidence.title, assertion.needle)
        || evidence.headings.some(heading => includesInsensitive(heading.text, assertion.needle))
        || evidence.elements.some(element => includesInsensitive(element.text, assertion.needle));
    case 'form_value_equals':
      if (evidence.submitted?.has(assertion)) return true;
      if (evidence.fields && (assertion.name || assertion.selectorHint)) {
        return evidence.fields.some(field => field.formKey && matchesField(assertion, field)
          && evidence.formValues[field.formKey] === assertion.needle);
      }
      return Object.values(evidence.formValues).includes(assertion.needle);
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
