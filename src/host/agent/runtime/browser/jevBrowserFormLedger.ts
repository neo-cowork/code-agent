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
import type { JevCommitEvidence, JevSentRequest } from './jevBrowserHost';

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
    return `Stopped before the goal was confirmed (${reason ?? status}). Already sent by this run: ${values}. `
      + 'Do not send these again; check the current page and continue only with the remaining steps.';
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

export class JevFormLedger {
  private readonly pending = new Map<string, TypedField>();
  private readonly sent: JevFieldValue[] = [];
  private readonly problems: string[] = [];
  private typedAny = false;
  private readonly unmetAfterTyping = new Set<string>();

  /** After a type action. Typing the same field again before sending replaces the entry. */
  typed(field: JevCandidate, value: string, formValues: Record<string, string> | undefined): void {
    this.typedAny = true;
    const key = field.formKey ?? `#${field.targetRef.selector}`;
    this.pending.set(key, {
      key,
      name: field.name,
      selector: field.targetRef.selector,
      value,
      readBack: Boolean(field.formKey && formValues?.[field.formKey] === value),
    });
  }

  /** After a click or Enter press: only an accepted request that carried the value sends it. */
  committed(commit: JevCommitEvidence): void {
    for (const [key, field] of this.pending) {
      const carried = commit.sent.some((request) => requestCarries(request, field.value));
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
   * A typed value is settled once it was sent, or when it still sits in its field and
   * the caller asked for exactly that value (a fill-only goal). Page checks that were
   * already true before typing and never turned false say nothing about the form, so
   * one of them must have been seen false since typing began.
   */
  check(formValues: Record<string, string>, assertions: readonly JevPageAssertion[]): JevFormLedgerCheck {
    const unconfirmed = [...this.problems];
    const pageGoals = assertions.filter(isPageGoal);
    let waiting = this.typedAny && pageGoals.length > 0
      && !pageGoals.some((assertion) => this.unmetAfterTyping.has(assertion.id));
    for (const field of this.pending.values()) {
      if (!field.readBack) {
        unconfirmed.push(`${field.name}: did not read back the typed value`);
        continue;
      }
      const live = formValues[field.key] === field.value;
      const requested = assertions.some((assertion) => (
        !assertion.precondition
        && assertion.kind === 'form_value_equals'
        && assertion.needle === field.value
        && fieldMatches(assertion, field)
      ));
      if (live && requested) continue;
      if (live) waiting = true;
      else unconfirmed.push(`${field.name}: left the page without being seen sent`);
    }
    return {
      settled: !waiting && unconfirmed.length === 0,
      waiting: waiting && unconfirmed.length === 0,
      unconfirmed,
    };
  }
}
