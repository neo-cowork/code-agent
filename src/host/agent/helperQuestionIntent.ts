import { ASK_USER_QUESTION_TOOL_NAMES } from '../../shared/constants/tools';

// Match negation with each request so a negative instruction does not mask a later positive one.
const ENGLISH_NEGATION = /\b(?:\w+n['’]t|cannot|do\s+not|never|not|without|no)\s+(?:need\s+to\s+)?(?:(?:ever|directly)\s+)?(?:(?:use|using|send|sending|show|showing)\s+(?:(?:a|the)\s+)?)?[`"']?/.source;
const CHINESE_NEGATION = /(?:不要|不需要?|没必要|用不着|(?<![特分])别|不用|无需|不必|禁止|不)\s*(?:直接\s*)?[「“`]?/.source;

const DIRECT_ASK_EN = /\bask(?:ing)?\s+(?:me|(?:the\s+)?user)\b/.source;
// Match the question verb and the addressee. Skip compounds such as 访问, the polite formula 请问 ("please tell me"), and possessives such as 我的.
const DIRECT_ASK_ZH = /(?:(?<![访探拜慰请])问(?:\s*(?:一下|下|问))?|询问)\s*(?:我(?![的们方])|用户(?![的们]))/.source;
// The recipient comes first: 向用户提一个简短的问题, 给我提出以下问题, 跟用户确认：「…？」. A description such as
// 关于语气的 needs a quantifier or demonstrative before it, so 提供/提醒 and 用户提出的问题 never reach the question noun.
const ZH_QUESTION_DETERMINER = /(?:(?:[一二两三四五六七八九十几数多0-9]+\s*)?个|一些|若干|任何|(?:以下|如下|下面|下列)的?|这(?:几个|个|些)?|那(?:个|些)?)\s*/.source;
const ZH_QUESTION_MODIFIER = `(?:(?:${ZH_QUESTION_DETERMINER}){1,2}(?:[^\\s，,。；;：:！!？?「“"]{1,10}?的\\s*)?)?(?:(?:简短|简单|具体|关键|重要|小)的?\\s*)?`;
const ZH_QUOTED_QUESTION = /[:：]?\s*[「“"『][^」”"』\n]*[？?]/.source;
const ADDRESS_QUESTION_ZH = `(?:向|对|给|跟)\\s*(?:我|用户)\\s*(?:提问|发问|询问(?!的)|${
  /(?:提出|提|问|发送|发出|发|抛出|抛|确认)(?:\s*一下)?\s*/.source
}(?:${ZH_QUESTION_MODIFIER}(?:问题|提问)|${ZH_QUOTED_QUESTION})|${/(?:提出|提|问|抛出|抛|确认)(?:\s*一下)?\s*[:：]/.source})`;
// The same request in English, with the recipient after the question: "put the following question to the user".
const QUESTION_TO_USER_EN = /(?<!\b(?:how|when|where|why|whether)\s+to\s+)\b(?:pose|put|send)\s+(?:(?:a|an|the|one|two|three|some|few|following|this|these|short|quick|brief|simple|single)\s+)*questions?\s+to\s+(?:me|(?:the\s+)?user)\b/.source;
const TOOL_NAME = /[`"'「“*]*ask_?user_?question\b[`"'」”*]*/.source;
// An instruction to use the tool, not a description of who uses it or when.
const TOOL_USE_EN = /(?<!\b(?:that|which|who|we|they|(?:how|when|where|why|whether)\s+to)\s+)\b(?:use|call|invoke|run)\s+(?:(?:the|a|an|your|this|that)\s+)?/.source;
const TOOL_USE_ZH = /(?:使用|调用|通过|借助|利用|用)\s*/.source;
// Work on the tool itself, such as its schema or tests, is not a request to ask.
const NOT_TOOL_WORK = /(?!['’]?s\b|\s*(?:tool\s+|工具\s*)?(?:tests?|specs?|schemas?|input|output|handlers?|implementation|module|file|types?|component|code|definitions?|description|registration|source|param(?:eter)?s?|fields?|的\s*(?:行为|逻辑|代码|实现|定义|参数|字段|测试|源码|接口|结构|输入|输出|返回)))/.source;
const QUESTION_TOOL = `(?:${TOOL_USE_EN}|${TOOL_USE_ZH})${TOOL_NAME}${NOT_TOOL_WORK}`;
// A step label such as "AskUserQuestion tool:" at the start of a line, list item or clause.
const QUESTION_TOOL_LABEL = `${/(?<=(?:^|[^\p{L}\p{N}_\s]|\n)\s*)/u.source}${TOOL_NAME}${/\s*(?:tool|工具)?\s*[:：]/.source}`;
const QUESTION_CARD_EN = /\b(?:send|show|use|present|display)\s+(?:me\s+)?(?:(?:a|the)\s+)?[`"']?question[\s-]+card\b/.source;
const QUESTION_CARD_ZH = /(?:发(?:送)?|弹出|展示|使用|用)\s*(?:给我\s*)?(?:[一这]?[张个]\s*)?提问卡/.source;
const CHOOSE = /(?:^|(?<=[，,。.!?！？：:；;\n]))\s*(?:请|先|再|然后)?\s*让\s*我\s*选/.source;

// ponytail: wording heuristics can still misread a task that describes the question tool's own behavior;
// a structured "needs the user's answer" spawn parameter would remove the guesswork.
const QUESTION_REQUEST = new RegExp(
  `(?<negated>${ENGLISH_NEGATION}|${CHINESE_NEGATION})?(?:${[
    DIRECT_ASK_EN, DIRECT_ASK_ZH, ADDRESS_QUESTION_ZH, QUESTION_TO_USER_EN, QUESTION_TOOL, QUESTION_TOOL_LABEL, QUESTION_CARD_EN, QUESTION_CARD_ZH, CHOOSE,
  ].join('|')})`,
  'giu',
);

function requestsQuestion(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  for (const match of text.matchAll(QUESTION_REQUEST)) {
    if (!match.groups?.negated) return true;
  }
  return false;
}

function isQuestionToolName(name: unknown): boolean {
  return typeof name === 'string'
    && ASK_USER_QUESTION_TOOL_NAMES.some(toolName => toolName.toLowerCase() === name.trim().toLowerCase());
}

/** A helper is asked to question the user by its task, its custom prompt, or a custom tool list naming the question tool. */
export function asksHelperToQuestionUser(helper: { task?: unknown; customPrompt?: unknown; customTools?: unknown }): boolean {
  return requestsQuestion(helper.task)
    || requestsQuestion(helper.customPrompt)
    || (Array.isArray(helper.customTools) && helper.customTools.some(isQuestionToolName));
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
