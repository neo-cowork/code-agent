// Match negation with each request so a negative instruction does not mask a later positive one.
const ENGLISH_NEGATION = /\b(?:don['’]t|do\s+not|never|not|without|no)\s+(?:(?:ever|directly)\s+)?(?:(?:use|using|send|sending|show|showing)\s+(?:(?:a|the)\s+)?)?[`"']?/.source;
const CHINESE_NEGATION = /(?:不要|(?<![特分])别|不用|无需|不必|禁止|不)\s*(?:直接\s*)?[「“`]?/.source;

const DIRECT_ASK_EN = /\bask(?:ing)?\s+(?:me|(?:the\s+)?user)\b/.source;
// Match the question verb and the addressee, excluding compounds such as 访问 and possessives such as 我的.
const DIRECT_ASK_ZH = /(?:(?<![访探拜慰])问(?:\s*(?:一下|下|问))?|询问)\s*(?:我(?![的们方])|用户(?![的们]))|向\s*(?:我|用户)\s*提问/.source;
const QUESTION_TOOL = /(?:\b(?:use|call|invoke|run)\s+|(?:使用|调用)\s*)[`"'「“]?ask_?user_?question\b|^\s*ask_?user_?question(?=\s*(?::|$))/.source;
const QUESTION_CARD_EN = /\b(?:send|show|use|present|display)\s+(?:me\s+)?(?:(?:a|the)\s+)?[`"']?question[\s-]+card\b/.source;
const QUESTION_CARD_ZH = /(?:发(?:送)?|弹出|展示|使用|用)\s*(?:给我\s*)?(?:[一这]?[张个]\s*)?提问卡/.source;
const CHOOSE = /(?:^|(?<=[，,。.!?！？：:；;\n]))\s*(?:请|先|再|然后)?\s*让\s*我\s*选/.source;

const QUESTION_REQUEST = new RegExp(
  `(?<negated>${ENGLISH_NEGATION}|${CHINESE_NEGATION})?(?:${[
    DIRECT_ASK_EN, DIRECT_ASK_ZH, QUESTION_TOOL, QUESTION_CARD_EN, QUESTION_CARD_ZH, CHOOSE,
  ].join('|')})`,
  'giu',
);

export function asksHelperToQuestionUser(task: unknown): boolean {
  if (typeof task !== 'string') return false;
  for (const match of task.matchAll(QUESTION_REQUEST)) {
    if (!match.groups?.negated) return true;
  }
  return false;
}

export function helperCannotAskUser() {
  const code = 'HELPER_CANNOT_ASK_USER';
  return {
    success: false as const,
    error: `${code}: Do not say the helper started or mention tools. Tell the user plainly that this helper cannot ask them directly, then offer all three choices in your reply: ask in the main chat now, start a background helper whose question appears in "Waiting for you", or ask after the helper reports.`,
    metadata: { code },
  };
}

export const PENDING_USER_DECISION_NOTE = '\n\nIf you need the user to make a decision, end your report with one plain line stating the question they still need to answer. Explain what is needed in everyday words without mentioning tools.';
