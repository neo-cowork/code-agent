// ============================================================================
// nlRuleRestate —— K2 两档新行为（我说了才做 / 交回我亲手做）的中文话术唯一源
// ----------------------------------------------------------------------------
// 与 K1 的 NL_RULE_TEXT 同一投放模式（cronHumanize 先例：host 生成话术 + renderer
// 展示共用一份，不进大 settings i18n 文件）。这里只放 K2 新增的：
// 结构化规则复述（describeNlRule，代码生成不经过模型）、handback 审批卡/收件箱/
// 通知文案、以及「我做完了」裁决回给模型的工具结果文案。
// ============================================================================

import { NL_RULE_TEXT, ruleScopePhrase, type NlRuleBehavior } from './permissionRuleTranslate';
import { TOOL_SPECIFIER_PATTERN } from './permissionRuleSyntax';
import {
  NL_RULE_K2_TEXT,
  formatNlRuleBashBackgroundNoteZh,
  formatNlRuleScopeTailZh,
} from './i18n/nlRuleRestate';

export { NL_RULE_K2_TEXT };

/** describeNlRule 的结构化输入：与 settings.permissions.nlRules 条目及草稿形状兼容。 */
export interface NlRuleRestateInput {
  behavior: NlRuleBehavior;
  rule: string;
  /** 只对该角色生效；缺省 = 所有人 */
  roleId?: string;
  /** preapprove 触发短语 */
  phrases?: readonly string[];
}

/**
 * 结构化条目 → 人话复述（代码生成）。范围段与 K1 describeRule 同源（ruleScopePhrase），
 * 行为段按 K2 语义展开；带角色范围时附「只对 X 生效」，preapprove 列出约定短语。
 */
export function describeNlRule(
  entry: NlRuleRestateInput,
  roleNameFor?: (roleId: string) => string | undefined,
): string {
  const scopeTail = entry.roleId
    ? formatNlRuleScopeTailZh(roleNameFor?.(entry.roleId) ?? entry.roleId)
    : '';
  if (entry.behavior === 'preapprove') {
    const phrases = entry.phrases && entry.phrases.length > 0 ? entry.phrases : [];
    const toolName = TOOL_SPECIFIER_PATTERN.exec(entry.rule)?.[1] ?? entry.rule;
    const backgroundNote = toolName === 'Bash' ? formatNlRuleBashBackgroundNoteZh() : '';
    return `${ruleScopePhrase(entry.rule)} → ${NL_RULE_K2_TEXT.restatement.preapprove(phrases)}${scopeTail}${backgroundNote}`;
  }
  if (entry.behavior === 'handback') {
    return `${ruleScopePhrase(entry.rule)} → ${NL_RULE_K2_TEXT.restatement.handback}${scopeTail}`;
  }
  return `${ruleScopePhrase(entry.rule)} → ${NL_RULE_TEXT.behaviorPhrase[entry.behavior]}${scopeTail}`;
}
