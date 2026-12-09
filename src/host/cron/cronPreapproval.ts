import { createHash } from 'node:crypto';
import type { CronJobAction, CronJobDefinition } from '../../shared/contract/cron';
import {
  CRON_PREAPPROVAL_CHANGED,
  parseCronPreapprovalConfirmation,
  type CronPreapprovalPreview,
} from '../../shared/cronPreapproval';
import { getPolicyEngine, type PolicyRule } from '../permissions/policyEngine';
import { matchingPreapprovalPhrases } from '../permissions/preapprovalPhrases';

const CONSENT_KEY = 'preapprovedPrompt';
type PromptAction = { prompt: string; roleId?: string };
type StoredCronAction = Pick<CronJobDefinition, 'action' | 'metadata'>;

interface ConfirmedPrompt {
  fingerprint: string;
  rules: Array<{ id: string; phrases: string[] }>;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function fingerprint(action: PromptAction): string {
  return hash([action.prompt, action.roleId || null]);
}

function hasSamePrompt(action: PromptAction, previous?: CronJobAction): boolean {
  return previous?.type === 'agent' && fingerprint(action) === fingerprint(previous);
}

function confirmedRuleIds(action: PromptAction, metadata: Record<string, unknown> | undefined): string[] {
  const confirmed = metadata?.[CONSENT_KEY] as Partial<ConfirmedPrompt> | undefined;
  return confirmed?.fingerprint === fingerprint(action) && Array.isArray(confirmed.rules)
    ? confirmed.rules.flatMap((rule) => typeof rule?.id === 'string' && Array.isArray(rule.phrases)
      && rule.phrases.every((phrase) => typeof phrase === 'string' && action.prompt.includes(phrase))
      ? [rule.id] : [])
    : [];
}

function matchingRules(action: PromptAction, rules: readonly PolicyRule[]) {
  return rules.flatMap((rule) => {
    const nl = rule.userNlRule;
    if (!nl || !rule.id.startsWith('user-') || (nl.roleId && nl.roleId !== action.roleId)) return [];
    const phrases = [...new Set(matchingPreapprovalPhrases(rule, action.prompt))];
    return phrases.length ? [{ id: rule.id, rule: nl.rule, roleId: nl.roleId, phrases }] : [];
  }).sort((a, b) => a.id.localeCompare(b.id));
}

export function getCronPreapprovalReview(action: PromptAction, previous?: StoredCronAction | null) {
  const rules = matchingRules(action, getPolicyEngine().getRules());
  const confirmed: ConfirmedPrompt = {
    fingerprint: fingerprint(action),
    rules: rules.map(({ id, phrases }) => ({ id, phrases })),
  };
  const ruleIds = confirmedRuleIds(action, previous?.metadata);
  const samePrompt = hasSamePrompt(action, previous?.action);
  const checked = samePrompt
    ? rules.flatMap(({ id }, index) => (ruleIds.includes(id) ? [index] : []))
    : [];
  const preview: CronPreapprovalPreview = {
    confirmation: hash(confirmed),
    rules: rules.map(({ rule, roleId, phrases }) => ({ rule, roleId, phrases })),
    ...(checked.length ? { checked } : {}),
  };
  const alreadyReviewed = samePrompt && rules.every(({ id }) => ruleIds.includes(id));
  return { preview, confirmed, alreadyReviewed };
}

/** The ordinary job payload cannot create or replace consent. */
export function cronPreapprovalMetadata(
  action: CronJobAction,
  metadata: Record<string, unknown> | undefined,
  previous?: StoredCronAction,
  confirmation?: string | null,
): Record<string, unknown> | undefined {
  let confirmed: unknown = action.type === 'agent' && hasSamePrompt(action, previous?.action)
    ? previous?.metadata?.[CONSENT_KEY]
    : undefined;
  if (action.type === 'agent' && confirmation !== undefined) {
    const review = getCronPreapprovalReview(action);
    if (confirmation === null) {
      if (review.confirmed.rules.length) throw new Error(CRON_PREAPPROVAL_CHANGED);
      confirmed = undefined;
    } else {
      const parsed = parseCronPreapprovalConfirmation(confirmation, review.confirmed.rules.length);
      if (parsed?.hash !== review.preview.confirmation) {
        throw new Error(CRON_PREAPPROVAL_CHANGED);
      }
      const selectedRules = parsed.selectedIndices.map((index) => review.confirmed.rules[index]);
      confirmed = selectedRules.length
        ? { fingerprint: review.confirmed.fingerprint, rules: selectedRules }
        : undefined;
    }
  }
  if (confirmed) return { ...metadata, [CONSENT_KEY]: confirmed };
  if (!metadata || !Object.hasOwn(metadata, CONSENT_KEY)) return metadata;
  const { [CONSENT_KEY]: _consent, ...remaining } = metadata;
  return Object.keys(remaining).length ? remaining : undefined;
}

export function cronRunPreapproval(action: PromptAction, metadata: Record<string, unknown> | undefined) {
  const ruleIds = confirmedRuleIds(action, metadata);
  const matched = matchingRules(action, getPolicyEngine().getRules());
  return {
    cronPreapprovedRuleIds: ruleIds,
    initiatingUserText: matched.length === 0 || matched.some(({ id }) => ruleIds.includes(id))
      ? action.prompt
      : null,
  };
}
