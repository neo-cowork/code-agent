// ============================================================================
// permissionRuleTranslate —— 一句话权限规则翻译（N-PERM-NL-RULES-K1）共享层
// ----------------------------------------------------------------------------
// 设计基调 B2：模型只产结构化草稿（draft），人话复述由代码从草稿生成（describeRule），
// 例子由确定性匹配器验证（host 侧 validateDraft，见 permissions/permissionRuleDraft.ts）。
// 运行时判定仍是 policyEngine 的确定性规则，本模块不参与 evaluate。
//
// 文案放在本共享模块（cronHumanize.ts 先例：host 生成的用户话术 + renderer 展示共用
// 一份，不进大 settings i18n 文件）；renderer 周边静态文案在 renderer/i18n/permissionRuleNl.ts。
// ============================================================================

export {
  describeRule,
  NL_RULE_TEXT,
  ruleScopePhrase,
} from './i18n/permissionRuleZh';

/**
 * 行为档：allow/ask/deny 与用户规则三列表一一对应（engine 里 ask = prompt）；
 * preapprove/handback 是 K2 新增两档（只有我说了才做 / 交回我亲手做），落在
 * permissions.nlRules 结构化键里，不进三张旧表。
 */
export type NlRuleBehavior = 'allow' | 'ask' | 'deny' | 'preapprove' | 'handback';

/** 模型产出的草稿（翻译结果），未经确定性校验前的原始形状。 */
export interface PermissionRuleDraft {
  /** 工具名，须出自真实工具目录（MCP 工具为 mcp__server__tool） */
  tool: string;
  /** Tool(pattern) 的括号模式；只有接受 command/path 指定的工具才能带 */
  pattern?: string;
  behavior: NlRuleBehavior;
  /** hit = 会被这条规则命中；miss = 明确不会命中。用于确定性反证与确认卡示例 */
  examples: { hit: readonly string[]; miss: readonly string[] };
  /**
   * preapprove 触发短语（K2）：只有本轮发起话里出现其中一条才免询问直接做。
   * 模型从用户句子里逐字摘出（用户自己的用词），确定性校验见 permissionRuleDraft。
   */
  phrases?: readonly string[];
  /**
   * 角色范围（K2）：句子点名了某个角色时给出其 id；缺省 = 对所有人生效。
   * id 必须出自翻译时注入的角色目录（agentRegistry），确认卡上可改。
   */
  roleId?: string;
}

/** 与已保存规则的冲突：更严的那条会生效（policyEngine deny > ask > allow）。 */
export interface PermissionTranslateConflict {
  /** 已存在的更严规则原文 */
  existingRule: string;
  /** 该已存规则的行为档 */
  existingBehavior: NlRuleBehavior;
  /** 两条并存时实际生效的档（= 更严的那档），确认卡默认切到它 */
  effectiveBehavior: NlRuleBehavior;
}

/**
 * 翻译域通道的返回载荷。status：
 *  - ok           可翻译，rule/restatement/examples 就绪，等待用户确认
 *  - unrecognized 没法可靠识别（主观/模糊/对不上具体工具），不给确认按钮
 *  - protected    allow 会盖到受保护动作上，拒绝自动放行；只提供 ask/deny
 */
export interface PermissionTranslateResult {
  status: 'ok' | 'unrecognized' | 'protected';
  /** 模型原始草稿（证据留档用） */
  draft?: PermissionRuleDraft;
  /** 规范化后的规则串（status ok 时给出），如 Bash(rm *) */
  rule?: string;
  /** 生效行为档（ok 时为草稿档；有冲突时已被上调为更严档） */
  behavior?: NlRuleBehavior;
  /** 代码生成的人话复述（ok / protected 给出） */
  restatement?: string;
  /** K2：preapprove 触发短语（草稿校验通过时给出，确认卡列出） */
  phrases?: readonly string[];
  /** K2：句子点名角色时的 roleId（出自注入的角色目录，卡上可改） */
  roleId?: string;
  /** 面向用户的中文说明（unrecognized / protected / 冲突提示） */
  reasonText?: string;
  conflict?: PermissionTranslateConflict;
  /** 确认卡要展示的已验证示例 */
  examples?: { hit: readonly string[]; miss: readonly string[] };
}

/** 翻译器注入面：脚本可以用 GLM 直连实现替换默认 ModelRouter 通道。 */
export type TranslatorChatFn = (
  messages: Array<{ role: string; content: string }>,
) => Promise<string>;

/** 草稿 → 规范化规则串（带模式时 Tool(pattern)，否则裸工具名）。 */
export function buildRuleString(draft: Pick<PermissionRuleDraft, 'tool' | 'pattern'>): string {
  const pattern = draft.pattern?.trim();
  return pattern ? `${draft.tool}(${pattern})` : draft.tool;
}
