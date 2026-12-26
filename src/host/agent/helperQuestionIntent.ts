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
// Separate the recipient and action from the content. A message or confirmation
// needs evidence of a question in that sentence or an instruction to wait for a reply.
const RECIPIENT_AND_VERB = /(?:向|对|给|跟)\s*(?:我|用户)\s*(?<action>提问|发问|询问(?!的)|提出|提(?!供|醒)|问(?!好|候)|发送|发出|发(?!票|布|表)|抛出|抛|确认)\s*(?:一下|下(?!面|列))?\s*/.source;
const ADDRESSED_ACTION = new RegExp(`(?<negated>${CHINESE_NEGATION})?${RECIPIENT_AND_VERB}`, 'gu');
const QUESTION_NOUN = new RegExp(`^${ZH_QUESTION_MODIFIER}(?:问题|提问)`, 'u');
const WAIT_FOR_ANSWER = /(?<!不|不用|无需|不要|不必|别)(?:等待?|(?<!等)待|收到)\s*(?:用户|我)的?\s*(?:回答|回复|答复|回应|选择|确认)/;
const NEXT_ANSWER = new RegExp(`^[。；;]\\s*${WAIT_FOR_ANSWER.source}`);
const SENTENCE_END = /[。！!；;\n]/;
const CLOSING_QUOTE: Record<string, string> = { '「': '」', '『': '』', '“': '”', '"': '"' };
const QUOTED_QUESTION_CUE = /[？?]|是否|能否|可否|能不能|要不要|吗(?=$|[\s，,。；;！!])|呢(?=$|[\s，,])/;

/** The content of a quotation that opens the addressed content, so a full stop inside it does not end the message. An unclosed quotation runs to the end of its line. */
function openingQuotation(rest: string): { content: string; after: string } | undefined {
  const opening = /^(?:(?:[\p{L}\p{N}]{1,8}\s*)?[:：])?\s*([「『“"])/u.exec(rest);
  if (!opening) return undefined;
  const start = opening[0].length;
  let end = rest.indexOf(CLOSING_QUOTE[opening[1]], start);
  if (end < 0) end = rest.includes('\n', start) ? rest.indexOf('\n', start) : rest.length;
  return { content: rest.slice(start, end), after: rest.slice(end + 1) };
}

function waitsForAnswer(text: string): boolean {
  const sentence = text.split(SENTENCE_END, 1)[0];
  return WAIT_FOR_ANSWER.test(sentence) || NEXT_ANSWER.test(text.slice(sentence.length));
}

function asksRecipient(text: string): boolean {
  for (const match of text.matchAll(ADDRESSED_ACTION)) {
    if (!match.groups || match.groups.negated) continue;
    const action = match.groups.action;
    if (action === '提问' || action === '发问' || action === '询问') return true;

    const rest = text.slice(match.index + match[0].length);
    if (QUESTION_NOUN.test(rest)) return true;
    if (/^(?:的|(?:以下|如下|一个)?建议)/.test(rest)) continue;

    if (action === '问' && /^[:：]/.test(rest)) return true;
    // A quoted message is checked as a whole; a question after its closing quote is not part of it.
    const quotation = openingQuotation(rest);
    if (quotation) {
      if (QUOTED_QUESTION_CUE.test(quotation.content)
        || (!action.startsWith('发') && quotation.content.includes('还是'))
        || waitsForAnswer(quotation.after)) return true;
      continue;
    }
    const sentence = rest.split(SENTENCE_END, 1)[0];
    if (/[？?]|是否|能否|可否|要不要|吗(?:$|[，,」”"])/.test(sentence)
      || (!action.startsWith('发') && sentence.includes('还是'))
      || waitsForAnswer(rest)) return true;
  }
  return false;
}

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
    DIRECT_ASK_EN, DIRECT_ASK_ZH, QUESTION_TO_USER_EN, QUESTION_TOOL, QUESTION_TOOL_LABEL, QUESTION_CARD_EN, QUESTION_CARD_ZH, CHOOSE,
  ].join('|')})`,
  'giu',
);

function requestsQuestion(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  if (asksRecipient(text)) return true;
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
