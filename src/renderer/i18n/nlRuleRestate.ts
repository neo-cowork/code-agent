// ============================================================================
// 一句话权限规则的复述、行为档名与约定短语列表：按界面语言出文案。
// 中文一律转给 shared 里的唯一源（shared/nlRuleRestate、shared/permissionRuleTranslate），
// 逐字不变；这里只补英文。用户自己写的短语、规则里的命令与路径原样带出，不翻译。
// ============================================================================

import { NL_RULE_K2_TEXT, describeNlRule, type NlRuleRestateInput } from '@shared/nlRuleRestate';
import { NL_RULE_TEXT, type NlRuleBehavior } from '@shared/permissionRuleTranslate';
import { TOOL_SPECIFIER_PATTERN, TOOL_SPECIFIER_TYPES } from '@shared/permissionRuleSyntax';
import type { Language } from './index';

const BEHAVIOR_LABELS_EN: Record<NlRuleBehavior, string> = {
  allow: 'Do it',
  ask: 'Ask me first',
  deny: 'Never',
  preapprove: 'Only when I say so',
  handback: 'Hand back to me',
};

const BEHAVIOR_PHRASES_EN: Record<'allow' | 'ask' | 'deny', string> = {
  allow: 'do it without asking',
  ask: 'ask you first',
  deny: 'never allowed',
};

const RESTATEMENT_EN = {
  preapprove: (phrases: string): string => `do it without asking only when your message opens with ${phrases}; otherwise ask you first`,
  preapproveBashBackground: 'In background runs (scheduled tasks, roles working on their own), terminal commands still ask you first, even after the agreed phrase',
  handback: 'stop and hand this step back for you to do yourself; this does not count as a failure',
  scopeRole: (roleName: string): string => `applies only to ${roleName}`,
};

const GLOB_CHARS = /[*?[\]{}!]/;

/** Same pattern classes as the Chinese restatement: any / exact / under a folder / prefix / other. */
function targetPhraseEn(pattern: string, noun: 'command' | 'file'): string {
  if (pattern === '*' || pattern === '**') return `any ${noun}`;
  if (!GLOB_CHARS.test(pattern)) return `the ${noun} ${pattern}`;
  const underDir = /^(.+\/)\*\*$/.exec(pattern)?.[1];
  if (underDir && !GLOB_CHARS.test(underDir)) return `${noun}s under ${underDir.replace(/\/+$/, '')}`;
  const prefix = /^(.+)[*]$/.exec(pattern)?.[1];
  if (prefix && !GLOB_CHARS.test(prefix)) return `${noun}s that start with ${prefix.replace(/[\s/]+$/, '')}`;
  return `${noun}s matching ${pattern}`;
}

const TARGETED_TOOL_ACTIONS_EN: Record<string, string> = {
  Bash: 'running {target} in the terminal',
  Edit: 'changing {target}',
  Write: 'writing {target}',
  Read: 'reading {target}',
  Glob: 'searching for {target}',
  Grep: 'searching inside {target}',
  ListDirectory: 'listing {target}',
};

const NAMED_TOOL_ACTIONS_EN: Record<string, string> = {
  mail_send: 'sending email',
  mail_draft: 'drafting an email',
  mail: 'reading email',
  WebFetch: 'opening a web page',
  WebSearch: 'searching the web',
};

function ruleScopePhraseEn(rule: string): string {
  const match = TOOL_SPECIFIER_PATTERN.exec(rule);
  const toolName = match?.[1] ?? rule;
  const noun = toolName === 'Bash' ? 'command' : 'file';
  const specifierType = TOOL_SPECIFIER_TYPES[toolName];
  const target = match
    ? targetPhraseEn(match[2].trim(), noun)
    : specifierType ? `any ${noun}` : undefined;
  const targeted = Object.hasOwn(TARGETED_TOOL_ACTIONS_EN, toolName) ? TARGETED_TOOL_ACTIONS_EN[toolName] : undefined;
  if (targeted && target) return `When ${targeted.replace('{target}', () => target)}`;
  const named = Object.hasOwn(NAMED_TOOL_ACTIONS_EN, toolName) ? NAMED_TOOL_ACTIONS_EN[toolName] : `using the tool ${toolName}`;
  return `When ${named}${target ? ` (${target})` : ''}`;
}

function formatPhrasesEn(phrases: readonly string[]): string {
  return phrases.map((phrase) => `"${phrase}"`).join(' / ');
}

function describeNlRuleEn(entry: NlRuleRestateInput, roleNameFor?: (roleId: string) => string | undefined): string {
  const scopeTail = entry.roleId ? ` (${RESTATEMENT_EN.scopeRole(roleNameFor?.(entry.roleId) ?? entry.roleId)})` : '';
  const scope = ruleScopePhraseEn(entry.rule);
  if (entry.behavior === 'preapprove') {
    const toolName = TOOL_SPECIFIER_PATTERN.exec(entry.rule)?.[1] ?? entry.rule;
    const backgroundNote = toolName === 'Bash' ? `. ${RESTATEMENT_EN.preapproveBashBackground}` : '';
    return `${scope} → ${RESTATEMENT_EN.preapprove(formatPhrasesEn(entry.phrases ?? []))}${scopeTail}${backgroundNote}`;
  }
  if (entry.behavior === 'handback') return `${scope} → ${RESTATEMENT_EN.handback}${scopeTail}`;
  return `${scope} → ${BEHAVIOR_PHRASES_EN[entry.behavior]}${scopeTail}`;
}

/** 行为档名（下拉与已存规则徽标）。 */
export function nlRuleBehaviorLabel(behavior: NlRuleBehavior, language: Language): string {
  return language === 'en' ? BEHAVIOR_LABELS_EN[behavior] : NL_RULE_TEXT.behavior[behavior];
}

/** 约定短语列表：引号样式随界面语言，短语本身一字不动。 */
export function formatNlRulePhrases(phrases: readonly string[], language: Language): string {
  return language === 'en' ? formatPhrasesEn(phrases) : NL_RULE_K2_TEXT.phrasesList(phrases);
}

/** 规则条目 → 人话复述。 */
export function describeNlRuleForLanguage(
  entry: NlRuleRestateInput,
  roleNameFor: ((roleId: string) => string | undefined) | undefined,
  language: Language,
): string {
  return language === 'en' ? describeNlRuleEn(entry, roleNameFor) : describeNlRule(entry, roleNameFor);
}
