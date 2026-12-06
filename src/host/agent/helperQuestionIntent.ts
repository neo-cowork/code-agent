// Match negation with each request so a negative instruction does not mask a later positive one.
const ENGLISH_NEGATION = /\b(?:don['’]t|do\s+not|never|not|without|no)\s+(?:(?:ever|directly)\s+)?(?:(?:use|using|send|sending|show|showing)\s+(?:(?:a|the)\s+)?)?[`"']?/.source;
const CHINESE_NEGATION = /(?:不要|别|不用|无需|不必|禁止)\s*(?:直接\s*)?(?:使用\s*)?[「“`]?/.source;
const ENGLISH_QUESTION = /\b(?:ask(?:ing)?\s+(?:me|the\s+user)|question[\s-]+card|ask_?user_?question)\b/.source;
const CHINESE_QUESTION = /问\s*我|向\s*(?:我|用户)\s*提问|提问卡|让\s*我\s*选/.source;
const QUESTION_REQUEST = new RegExp(
  `(?<negated>${ENGLISH_NEGATION}|${CHINESE_NEGATION})?(?:${ENGLISH_QUESTION}|${CHINESE_QUESTION})`,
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
