import type { PolicyRule } from './policyEngine';

export function matchingPreapprovalPhrases(rule: PolicyRule, text: string): string[] {
  if (rule.userNlRule?.behavior !== 'preapprove') return [];
  return (rule.userNlRule.phrases ?? []).map((phrase) => phrase.trim()).filter((phrase) => phrase && text.includes(phrase));
}
