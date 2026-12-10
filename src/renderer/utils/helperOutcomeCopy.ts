import { AgentFailureCode, inferAgentFailureCode, isAgentFailureCode } from '@shared/contract/agentFailure';
import type { Translations } from '../i18n';
import { agentFailureCopy } from './agentFailureCopy';

/** One parallel helper's real outcome, as spawn_agent reports it in metadata.helperOutcomes. */
export interface HelperOutcome {
  name: string;
  success: boolean;
  failureCode?: string;
}

export function readHelperOutcomes(metadata: unknown): HelperOutcome[] | undefined {
  const raw = (metadata as { helperOutcomes?: unknown } | null | undefined)?.helperOutcomes;
  if (!Array.isArray(raw)) return undefined;
  const outcomes = raw.flatMap((entry): HelperOutcome[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { name, success, failureCode } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || typeof success !== 'boolean') return [];
    return [{ name: name.trim(), success, ...(typeof failureCode === 'string' ? { failureCode } : {}) }];
  });
  return outcomes.length > 0 ? outcomes : undefined;
}

function failureCodeFor(outcome: HelperOutcome): AgentFailureCode {
  return isAgentFailureCode(outcome.failureCode)
    ? outcome.failureCode
    : inferAgentFailureCode({ failureCode: outcome.failureCode, defaultCode: AgentFailureCode.Unknown });
}

function reasonFor(outcome: HelperOutcome, t: Translations): string {
  return agentFailureCopy(failureCodeFor(outcome), t) ?? t.toolStepHumanize.agentFailureReasons.unknown;
}

function isStepCap(outcome: HelperOutcome): boolean {
  return !outcome.success && failureCodeFor(outcome) === AgentFailureCode.StepCapReached;
}

function reasonsForSeveral(failed: HelperOutcome[], t: Translations): string {
  const h = t.toolStepHumanize.helperOutcome;
  return failed
    .map((outcome) => h.notDone
      .replace('{name}', outcome.name)
      .replace('{reason}', isStepCap(outcome) ? h.stepCapReasonBare : reasonFor(outcome, t)))
    .join(h.separator);
}

/** A helper that stopped at its step limit: which helper stopped, and what to ask for next in the same chat. */
export interface HelperStepCapCopy {
  /** States the step limit; names every helper that did not finish. */
  reason: string;
  /** The next step, to send as a normal new message in this chat. */
  nextStep: string;
}

/** Null unless a helper stopped at its step limit: other outcomes keep their existing copy. */
export function describeHelperStepCap(outcomes: HelperOutcome[], t: Translations): HelperStepCapCopy | null {
  const failed = outcomes.filter((outcome) => !outcome.success);
  if (!failed.some(isStepCap)) return null;
  const h = t.toolStepHumanize.helperOutcome;
  return {
    reason: failed.length === 1 ? h.stepCapReason.replace('{name}', () => failed[0].name) : reasonsForSeveral(failed, t),
    nextStep: h.stepCapNextStep,
  };
}

/** Row title: who finished and who did not, no reason (the reason line carries it once). */
export function describeHelperOutcomes(outcomes: HelperOutcome[], t: Translations): string | null {
  if (!outcomes.some((outcome) => !outcome.success)) return null;
  const h = t.toolStepHumanize.helperOutcome;
  return outcomes
    .map((outcome) => (outcome.success ? h.done : h.notDoneTitle).replace('{name}', outcome.name))
    .join(h.separator);
}

/**
 * The reason line: one bare reason for a single failed helper, name-attributed when several failed.
 * A helper that stopped at its step limit is followed by what to ask for next, once.
 */
export function describeHelperFailureReasons(outcomes: HelperOutcome[], t: Translations): string | null {
  const failed = outcomes.filter((outcome) => !outcome.success);
  if (failed.length === 0) return null;
  const stepCap = describeHelperStepCap(outcomes, t);
  if (stepCap) return `${stepCap.reason}${t.toolStepHumanize.helperOutcome.sentenceSeparator}${stepCap.nextStep}`;
  return failed.length === 1 ? reasonFor(failed[0], t) : reasonsForSeveral(failed, t);
}
