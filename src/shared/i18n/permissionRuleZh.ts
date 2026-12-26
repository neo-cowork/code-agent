// 一句话权限规则的中文话术。英文复述在 src/renderer/i18n/nlRuleRestate.ts。
// 中文逐字节与迁出前的 permissionRuleTranslate.ts 相同。

import type { NlRuleBehavior } from '../permissionRuleTranslate';
import { TOOL_SPECIFIER_PATTERN, TOOL_SPECIFIER_TYPES } from '../permissionRuleSyntax';

export const NL_RULE_TEXT = {
  behavior: {
    allow: '直接做',
    ask: '先问我',
    deny: '永不',
    preapprove: '我说了才做',
    handback: '交回我亲手做',
  },
  behaviorPhrase: {
    allow: '直接执行，不再询问',
    ask: '先问你',
    deny: '一律禁止',
    preapprove: '只有你在这轮开头说了约定的话，才直接做；没说就先问你',
    handback: '停下来，把这一步交回给你亲自做（不算失败）',
  },
  unrecognizedReason: '这条我没法可靠识别。我能识别的是：具体的终端命令（比如 rm 开头的命令）、文件路径（比如 .env 文件）、或某个具体工具（比如发邮件）。可以照「删文件之前先问我」这样，用一句提到具体命令、文件或工具的话改写一下。',
  protectedReason: '这类操作我不会帮你设成自动放行。可以改成「先问我」或「永不」。',
  modelUnavailable: '现在没法翻译这句话（翻译服务暂时不可用）。已保存的规则不受影响，稍后再试。',
  parseError: '翻译返回的格式不对，请重试或换个说法。',
  conflictNote: (existingRule: string, effective: NlRuleBehavior): string => (
    `已有一条更严的规则 ${existingRule}，两条同时存在时更严的那条会生效，这里默认按「${NL_RULE_TEXT.behavior[effective]}」保存。`
  ),
} as const;

/** 工具 → 用户话术。带指定的七个核心工具 + 高频具名工具，其余回退「使用工具 X」。 */
const TOOL_ZH: Record<string, string> = {
  Bash: '用终端运行',
  Edit: '改动',
  Write: '写入',
  Read: '读取',
  Glob: '搜索文件',
  Grep: '搜索文件内容',
  ListDirectory: '列出',
  mail_send: '发邮件',
  mail_draft: '写邮件草稿',
  mail: '读邮件',
  WebFetch: '访问网页',
  WebSearch: '搜索网页',
};

function toolPhrase(toolName: string): string {
  return TOOL_ZH[toolName] ?? `使用工具 ${toolName}`;
}

type RuleNoun = '命令' | '文件';

/**
 * 通配模式 → 中文范围短语。
 * `rm *` → “rm 开头的命令”；`.env*` → “.env 开头的文件”；`src/**` → “src 下的文件”；
 * `*` → “任何命令”；其余 → “匹配 X 的命令”。
 * 只做这几类确定性变换，变不出人话的原样带出模式串，不瞎猜语义。
 */
function patternPhrase(pattern: string, noun: RuleNoun): string {
  if (pattern === '*' || pattern === '**') return `任何${noun}`;
  const hasGlob = /[*?[\]{}!]/.test(pattern);
  if (!hasGlob) return noun === '命令' ? `${pattern} 这条${noun}` : `${pattern} 这个${noun}`;
  const underDir = /^(.+\/)\*\*$/.exec(pattern)?.[1];
  if (underDir && !/[*?[\]{}!]/.test(underDir)) {
    return `${underDir.replace(/\/+$/, '')} 下的${noun}`;
  }
  const prefix = /^(.+)[*]$/.exec(pattern)?.[1];
  if (prefix && !/[*?[\]{}!]/.test(prefix)) {
    return `${prefix.replace(/[\s/]+$/, '')} 开头的${noun}`;
  }
  return `匹配 ${pattern} 的${noun}`;
}

/**
 * 规则串 → 范围短语（“用终端运行 rm 开头的命令时”），不含行为尾。
 * K2 的结构化复述（nlRuleRestate.describeNlRule）复用同一段，保证两代复述口径一致。
 */
export function ruleScopePhrase(rule: string): string {
  const match = TOOL_SPECIFIER_PATTERN.exec(rule);
  if (!match) {
    const specifierType = TOOL_SPECIFIER_TYPES[rule];
    const scope = specifierType === 'command' ? '任何命令' : specifierType === 'path' ? '任何文件' : '';
    return `${toolPhrase(rule)}${scope}时`;
  }
  const [, toolName, rawPattern] = match;
  const pattern = rawPattern.trim();
  const noun: RuleNoun = toolName === 'Bash' ? '命令' : '文件';
  return `${toolPhrase(toolName)} ${patternPhrase(pattern, noun)}时`;
}

/**
 * 规则串 → 人话复述（代码生成，不经过模型）。
 * describeRule('Bash(rm *)', 'ask') === '用终端运行 rm 开头的命令时 → 先问你'。
 * 裸工具名（无括号）按整工具面复述；不认识的形状原样带出规则串。
 */
export function describeRule(rule: string, behavior: NlRuleBehavior): string {
  return `${ruleScopePhrase(rule)} → ${NL_RULE_TEXT.behaviorPhrase[behavior]}`;
}
