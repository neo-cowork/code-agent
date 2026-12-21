import { ASK_USER_QUESTION_UNANSWERED_PREFIX } from '@shared/contract/askUserQuestion';

// A single explanation can echo the prefix, the refusal, or both together.
const prefix = ASK_USER_QUESTION_UNANSWERED_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Other tools and timeouts share the suffix. Require the question subject.
const refusal = /(?:当前运行环境没有可投递的交互界面，)?用户问题已按无头规则安全拒绝。?/;
const hostEcho = new RegExp(`(?:${prefix}\\s*)?${refusal.source}|${prefix}`, 'g');

export function localizeQuestionReasoning(text: string, label: string, decisionTimeout?: string): string {
  const localized = text
    .replace(/\bCLI mode,?\s+can(?:not|['’]t) interact\b/gi, label)
    .replace(hostEcho, label);
  return decisionTimeout
    ? localized.replace(/等待用户决定超时，已按无头规则安全拒绝。?/g, decisionTimeout)
    : localized;
}
