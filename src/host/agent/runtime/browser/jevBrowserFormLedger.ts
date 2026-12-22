// ============================================================================
// Jev browser form ledger — what this run typed, read back and saw sent
// ============================================================================
//
// Success for form data rests only on facts this run observed: the exact value
// read back from the field after typing, and an accepted request triggered by
// this run's click or Enter that carried that value. The task wording and the
// caller's claims are never evidence that a value was sent.

import type { JevCandidate } from '../../../services/infra/browser/jevBrowserSnapshotPrep';
import { fieldMatches, type JevFieldValue, type JevPageAssertion } from './jevBrowserAssertions';
import type { JevCommitEvidence, JevSentRequest } from '../../../services/infra/browser/jevSessionCommands';

interface TypedField extends JevFieldValue {
  key: string;
  readBack: boolean;
}

interface JevFormLedgerCheck {
  settled: boolean;
  /** Nothing contradicts success yet, but the form is not sent or the page has not moved: keep going. */
  waiting: boolean;
  unconfirmed: string[];
}

function isPageGoal(assertion: JevPageAssertion): boolean {
  return !assertion.precondition && assertion.kind !== 'form_value_equals';
}

const MAX_JSON_DEPTH = 8;

/** Live editable fields with a unique form key, as named form_value_equals candidates. */
export function liveFormFields(
  candidates: readonly JevCandidate[],
  formValues: Record<string, string>,
): JevFieldValue[] {
  return candidates.flatMap((candidate) => (
    candidate.formKey && typeof formValues[candidate.formKey] === 'string'
      ? [{ name: candidate.name, selector: candidate.targetRef.selector, value: formValues[candidate.formKey] }]
      : []
  ));
}

/**
 * Plain guidance for the main model once this run sent form data, so a handback never
 * leads to a second submit; undefined when no form data was involved.
 */
export function formResultOutput(
  status: string,
  reason: string | undefined,
  ledger: JevFormLedger,
  unconfirmed: unknown,
  plain: string,
): string | undefined {
  const values = ledger.submitted.map((field) => `${field.name} = ${field.value}`).join('; ');
  if (status === 'done_verified' && values) {
    return `The page confirms the goal. Typed, read back and sent: ${values}. `
      + 'The form is already sent; do not submit it again. Tell the user the outcome and these values in plain words.';
  }
  if (reason === 'form_unconfirmed' && Array.isArray(unconfirmed)) {
    return `The page shows the expected result, but this run could not confirm the form data (${unconfirmed.join('; ')}). `
      + 'Do not submit again. Check the current page and tell the user what it shows and what could not be confirmed.';
  }
  if (status !== 'done_verified' && values) {
    const sent = `Already sent by this run: ${values}. `
      + 'Do not send these again; check the current page and continue only with the remaining steps.';
    // needs_review text carries the approval / dialog / takeover route the main model must follow.
    return status === 'needs_review' ? `${plain} ${sent}` : `Stopped before the goal was confirmed. ${sent}`;
  }
  return undefined;
}

function collectJsonStrings(value: unknown, into: string[], depth = 0): void {
  if (depth > MAX_JSON_DEPTH) return;
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectJsonStrings(item, into, depth + 1));
  else if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectJsonStrings(item, into, depth + 1));
  }
}

/** Exact value in the query string, a urlencoded / JSON / multipart body, or the whole body. */
function requestCarries(request: JevSentRequest, value: string): boolean {
  const values: string[] = [];
  try {
    new URL(request.url).searchParams.forEach((item) => values.push(item));
  } catch {
    // Not an absolute URL: only the body can carry the value.
  }
  const body = request.body;
  if (body) {
    values.push(body);
    new URLSearchParams(body).forEach((item) => values.push(item));
    try {
      collectJsonStrings(JSON.parse(body), values);
    } catch {
      // Not JSON.
    }
    for (const part of body.matchAll(/\r\n\r\n([\s\S]*?)\r\n--/g)) values.push(part[1]);
  }
  return values.includes(value);
}

function requestedBy(assertions: readonly JevPageAssertion[], field: JevFieldValue): boolean {
  return assertions.some((assertion) => (
    !assertion.precondition
    && assertion.kind === 'form_value_equals'
    && assertion.needle === field.value
    && fieldMatches(assertion, field)
  ));
}

type RequestedField = Pick<JevFieldValue, 'name' | 'value'>;

function leadingLiteral(text: string): string {
  const quoted = /^(?:"([^"]*)"|“([^”]*)”|'([^']*)'|‘([^’]*)’|`([^`]*)`)/.exec(text);
  return quoted ? quoted.slice(1).find(value => value !== undefined) ?? '' : text.trim();
}

// Task literals constrain the verdict, never supply evidence. Split at instruction
// boundaries outside quoted spans, preserving punctuation inside names and values.
function requestedFields(task: string): RequestedField[] {
  const fields: RequestedField[] = [];
  const boundary = /"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|`[^`\n]*`|[,;\n—]|\.(?=\s|$)|\s+(?:and|then)\s+|$/gi;
  let start = 0;
  for (const match of task.matchAll(boundary)) {
    if (/^["'“‘`]/.test(match[0])) continue;
    const clause = task.slice(start, match.index).trim();
    start = match.index + match[0].length;
    const action = /\b(fill|type|enter)\s+(.+)$/i.exec(clause);
    if (!action || /\b(?:not|never|press|hit|don't)\s+$/i.test(clause.slice(0, action.index))) continue;
    const fill = action[1].toLowerCase() === 'fill';
    const parts = action[2].split(fill ? /\s+with:?\s+/i : /\s+(?:into|in|for)\s+/i);
    if (parts.length !== 2) continue;
    const [label, literal] = fill ? parts : parts.reverse();
    const name = leadingLiteral(label.replace(/^the\s+/i, '').replace(/\s+(?:(?:text|input)\s+)?field$/i, ''));
    const value = leadingLiteral(literal.replace(/^exactly:?\s+/i, ''));
    if (name && value) fields.push({ name, value });
  }
  return fields;
}

// A receipt need not echo a field. If it does, every explicit echo must agree.
// innerText renders description lists as alternating label and value lines.
function receiptConflicts(lines: string[], field: JevFieldValue): boolean {
  return lines.some((line, index) => {
    const colon = line.search(/[:：\t]/);
    const label = colon < 0 ? line : line.slice(0, colon);
    if (!label || !fieldMatches({ name: label }, field)) return false;
    const inline = colon < 0 ? '' : line.slice(colon + 1).trim();
    const echo = inline || lines[index + 1];
    return echo !== undefined && echo !== field.value;
  });
}

export class JevFormLedger {
  private readonly requested: RequestedField[];

  constructor(task: string) {
    this.requested = requestedFields(task);
  }

  private readonly pending = new Map<string, TypedField>();
  private readonly sent: JevFieldValue[] = [];
  private readonly problems: string[] = [];
  /** Typed into a control with no unique form value (e.g. contenteditable): nothing to read back. */
  private unreadable = 0;
  private typedAny = false;
  // Transport evidence survives even a failed readback. It cannot certify the value.
  private carriedValue = false;

  get sentFormData(): boolean {
    return this.carriedValue;
  }
  private readonly unmetAfterTyping = new Set<string>();

  /** After a type action. Typing the same field again before sending replaces the entry. */
  typed(field: JevCandidate, value: string, formValues: Record<string, string> | undefined): void {
    this.typedAny = true;
    if (!field.formKey) {
      this.unreadable += 1;
      return;
    }
    this.pending.set(field.formKey, {
      key: field.formKey,
      name: field.name,
      selector: field.targetRef.selector,
      value,
      readBack: formValues?.[field.formKey] === value,
    });
  }

  /** After a click or Enter press: only an accepted request that carried the value sends it. */
  committed(commit: JevCommitEvidence): void {
    for (const [key, field] of this.pending) {
      const carried = commit.sent.some((request) => requestCarries(request, field.value));
      this.carriedValue ||= carried;
      if (!carried && !commit.leftDocument) continue;
      this.pending.delete(key);
      if (!field.readBack) this.problems.push(`${field.name}: did not read back the typed value`);
      else if (carried) this.sent.push(field);
      else this.problems.push(`${field.name}: the page changed before the value was sent`);
    }
  }

  get submitted(): readonly JevFieldValue[] {
    return this.sent;
  }

  /** Every evaluation: remember page checks seen false once this run started typing. */
  observe(results: ReadonlyArray<JevPageAssertion & { met: boolean }>): void {
    if (!this.typedAny) return;
    for (const result of results) if (isPageGoal(result) && !result.met) this.unmetAfterTyping.add(result.id);
  }

  /**
   * A readable typed value is settled once it was sent, or when it still sits in its
   * field and the caller asked for exactly that value (a fill-only goal). A value no
   * form_value_equals check asked for (or one that cannot be read back) is certified by
   * page checks alone, and page checks that were already true before typing and never
   * turned false say nothing about the form: one must have been seen false since typing.
   */
  check(formValues: Record<string, string>, assertions: readonly JevPageAssertion[], visibleText: string): JevFormLedgerCheck {
    const unconfirmed = [...this.problems];
    let waiting = false;
    for (const field of this.pending.values()) {
      if (!field.readBack) {
        unconfirmed.push(`${field.name}: did not read back the typed value`);
        continue;
      }
      const live = formValues[field.key] === field.value;
      if (live && requestedBy(assertions, field)) continue;
      if (live) waiting = true;
      else unconfirmed.push(`${field.name}: left the page without being seen sent`);
    }
    const pageOnly = this.unreadable > 0 || this.sent.some((field) => !requestedBy(assertions, field));
    const pageGoals = assertions.filter(isPageGoal);
    if (pageOnly && pageGoals.length > 0 && !pageGoals.some((assertion) => this.unmetAfterTyping.has(assertion.id))) {
      waiting = true;
    }
    if (waiting && !unconfirmed.length) return { settled: false, waiting: true, unconfirmed };
    const lines = visibleText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const field of this.sent) {
      if (receiptConflicts(lines, field)) unconfirmed.push(`${field.name}: conflicting receipt value`);
    }
    for (const requested of this.requested) {
      const matches = (field: JevFieldValue) => fieldMatches(requested, field) && field.value === requested.value;
      if (this.sent.some(matches)) continue;
      // Preserve explicit live-field checks for fill-only tasks. A page-only
      // assertion can never substitute for a missing accepted submission.
      const live = [...this.pending.values()].some(field => matches(field) && field.readBack
        && formValues[field.key] === field.value && requestedBy(assertions, field));
      if (!live) unconfirmed.push(`${requested.name}: requested value was not confirmed`);
    }
    return {
      settled: unconfirmed.length === 0,
      waiting: false,
      unconfirmed,
    };
  }
}
