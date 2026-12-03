import { createHash } from 'node:crypto';
import type { AgentAction, CronJobAction } from '../../shared/contract/cron';
import { CRON_PREAPPROVAL_CHANGED, type CronPreapprovalPreview } from '../../shared/cronPreapproval';
import { getPolicyEngine, type PolicyRule } from '../permissions/policyEngine';
import { matchingPreapprovalPhrases } from '../permissions/preapprovalPhrases';

const CONSENT_KEY = 'preapprovedPrompt';
type PromptAction = { prompt: string; roleId?: string };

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

export function needsCronPreapprovalReview(action: CronJobAction | undefined, previous?: CronJobAction): action is AgentAction {
  return action?.type === 'agent' && (previous?.type !== 'agent' || fingerprint(action) !== fingerprint(previous));
}

function matchingRules(action: PromptAction, rules: readonly PolicyRule[]) {
  return rules.flatMap((rule) => {
    const nl = rule.userNlRule;
    if (!nl || !rule.id.startsWith('user-') || (nl.roleId && nl.roleId !== action.roleId)) return [];
    const phrases = [...new Set(matchingPreapprovalPhrases(rule, action.prompt))];
    return phrases.length ? [{ id: rule.id, rule: nl.rule, roleId: nl.roleId, phrases }] : [];
  }).sort((a, b) => a.id.localeCompare(b.id));
}

export function getCronPreapprovalReview(action: PromptAction) {
  const rules = matchingRules(action, getPolicyEngine().getRules());
  const confirmed: ConfirmedPrompt = {
    fingerprint: fingerprint(action),
    rules: rules.map(({ id, phrases }) => ({ id, phrases })),
  };
  const preview: CronPreapprovalPreview = {
    confirmation: hash(confirmed),
    rules: rules.map(({ rule, roleId, phrases }) => ({ rule, roleId, phrases })),
  };
  return { preview, confirmed };
}

/** The ordinary job payload cannot create or replace consent. */
export function cronPreapprovalMetadata(
  action: CronJobAction,
  metadata: Record<string, unknown> | undefined,
  previous?: { action: CronJobAction; metadata?: Record<string, unknown> },
  confirmation?: string | null,
): Record<string, unknown> | undefined {
  let confirmed: unknown = action.type === 'agent' && !needsCronPreapprovalReview(action, previous?.action)
    ? previous?.metadata?.[CONSENT_KEY]
    : undefined;
  if (action.type === 'agent' && confirmation !== undefined) {
    const review = getCronPreapprovalReview(action);
    if (confirmation !== review.preview.confirmation && (confirmation !== null || review.confirmed.rules.length)) {
      throw new Error(CRON_PREAPPROVAL_CHANGED);
    }
    if (review.confirmed.rules.length) confirmed = review.confirmed;
  }
  if (confirmed) return { ...metadata, [CONSENT_KEY]: confirmed };
  if (!metadata || !Object.hasOwn(metadata, CONSENT_KEY)) return metadata;
  const { [CONSENT_KEY]: _consent, ...remaining } = metadata;
  return Object.keys(remaining).length ? remaining : undefined;
}

export function cronRunPreapproval(action: PromptAction, metadata: Record<string, unknown> | undefined) {
  const confirmed = metadata?.[CONSENT_KEY] as Partial<ConfirmedPrompt> | undefined;
  const ruleIds = confirmed?.fingerprint === fingerprint(action) && Array.isArray(confirmed.rules)
    ? confirmed.rules.flatMap((rule) => typeof rule?.id === 'string' && Array.isArray(rule.phrases)
      && rule.phrases.every((phrase) => typeof phrase === 'string' && action.prompt.includes(phrase))
      ? [rule.id] : [])
    : [];
  return {
    cronPreapprovedRuleIds: ruleIds,
    initiatingUserText: matchingRules(action, getPolicyEngine().getRules()).every(({ id }) => ruleIds.includes(id))
      ? action.prompt
      : null,
  };
}
