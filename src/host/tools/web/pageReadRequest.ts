// Can one static read of the linked page answer this request?
//
// Decide by the kind of request and leave the thing asked about open:
//   1. mask words the user only mentions, so they are never instructions;
//   2. distinguish labels for the link from requests about other pages;
//   3. refuse actions and other non-static work using the original wording;
//   4. require a question or reading request, not just a link or description.
// Do not list what users may ask about. A missed refusal stays contained: the
// host binds web_fetch to this one URL, and the turn rule hands anything
// beyond the static text to delegate_task.
import { needsMoreThanStaticText } from './beyondOnePageRead';
import { resolvePageReferent, type PageReferent } from './pageReadReferent';

/** Longer text is pasted material rather than a question about a page. */
const MAX_REQUEST_LENGTH = 400;
const END = '，。,!?！？；;：:\\n';
const SENTENCE_END = /[。!！；;\n]|\.(?=\s|$)|(?<=[？?])/;
const parts = (text: string, separator: RegExp) => text.split(separator).map(part => part.trim()).filter(Boolean);

// ---- 1. Mentions: replaced by "#" ------------------------------------------

const ZH_WORD = '(?:字眼|字样|字|词语|词组|词|短语|说法)';
const ZH_COUNT = '两二三四五六七八';
const MENTIONS: RegExp[] = [
  /“[^”@]*”|"[^"@]*"|「[^」@]*」|『[^』@]*』|《[^》@]*》|`[^`@]*`|(?<!\w)[‘'][^’'@]*[’'](?!\w)/g,
  // X 这两个字 / X 这个词: a lookup verb or the count shows where X starts.
  new RegExp(`(?<=有没有|有无|是否有|提到|提及|出现过?|包含|含有|写着|写了|搜|找) ?[^${END}@#]{1,12}? ?(?=这[一几\\d${ZH_COUNT}]*个?${ZH_WORD}|一词|字样)`, 'g'),
  ...[...ZH_COUNT].map((count, i) => new RegExp(`[^\\s${END}@#]{${Math.max(2, i + 1)}}(?=这?${count}个?字)`, 'g')),
  new RegExp(`[^\\s${END}@#]{2} ?(?=这几?个?${ZH_WORD}|一词|字样)`, 'g'),
  /(?<=\b(?:the|these|those|any) (?:exact )?(?:words?|phrases?|terms?|strings?|expression):? )(?!(?:and|then|or|on|in|of|from|at|for)\b)[^\s,.;:!?@#]+/g,
  // The topic of a passage: 提到 X 的那句话, 关于 X 的说明, the sentence about X.
  new RegExp(`(?<=提到|提及|谈到|说到|讲到|写到|涉及)(?!的)[^${END}@#]{1,16}?(?=的?[那这哪]?[一几两三]?(?:句|段|部分|内容|地方|文字|章节|处)|了?吗|[${END}]|$|并|然后|再)`, 'g'),
  new RegExp(`(?<=关于|有关)(?!我们|什么|哪|谁)[^${END}@#]{1,16}?(?=的)|(?<=对)[^${END}@#]{1,12}?(?=的(?:看法|评价|态度|观点|意见|批评))`, 'g'),
  /(?<=\b(?:says?|said|talks?|writes?|wrote|sentence|paragraph|line|part|section|passage|bit)(?: anything| something)? (?:about|on|regarding) |\bmention(?:s|ed|ing)? )(?!@)[^,.;:!?@#\n]+?(?=$|[,.;:!?\n]| (?:and|then|on|in|from|of|at)\b)/g,
];
/** "Don't click anything" / 不要点击 rules an action out, so it is no instruction. */
const RULED_OUT: RegExp[] = [
  new RegExp(`(?:不要|不用|无需|不必|不需要|请勿|(?<=^|[${END} 请你但也先就])别)[^@${END}.]*`, 'g'),
  new RegExp(`\\b(?:do not|don't|dont|never|without|no need to)\\b[^@${END}.]*`, 'g'),
];
const PAGE_RULED_OUT = [
  /(?:不要|不用|无需|不必|别|请勿|不)(?:再|去|帮我)?(?:打开|读取?|访问|抓取?|加载|进入?|看)(?=[ @它这该那网页链，。,.]|$)/,
  /(?:不要|不用|无需|不必|别|请勿|不)(?:再|去|帮我)?(?:联网|上网)|离线(?:回答|分析|解释|处理)/,
  /\b(?:do not|don't|dont|never|without)\s+(?:open|read|fetch|visit|load|access|brows|go(?:ing)? to)\w*\s+(?:@|it\b|(?:the|this|that) (?:page|link|url|site))/,
  /\b(?:do not|don't|dont|never|without|no need to)\s+(?:(?:go(?:ing)?|look(?:ing)?|search(?:ing)?) online|(?:use|using|access|accessing|search|searching|browse|browsing) (?:the )?(?:internet|web))\b|\b(?:stay|keep it|answer|explain|analy[sz]e) offline\b/,
];
// A question about how the user can do work is not a request to do it for them.
const ASKS_FOR_METHOD = /\bhow (?:to|(?:do|can|should|could|would) (?:i|we))\b|(?:我|我们)(?:要|该|应该|可以|能)?(?:怎么|如何|怎样)|^(?:怎么|如何|怎样)/;

// ---- 2. Clauses, second steps and requests to act --------------------------

const COURTESY = /(^|[，。,!?！？；;\n»›]\s*|\.\s+)(?:(?:hi|hello|hey|ok|okay|please|kindly|so|well|just|now|also|and|then|but|can you|could you|would you|will you|(?:i|we) (?:want|need|would like)(?: you)? to|i'd like(?: you)? to|let's|let me|help me(?: to)?|go ahead and|try to|quickly|use web_?fetch to)[\s,]+|(?:你好|您好|请问|想问|请教|一下|请(?![求假])|你|直接|先|去(?![年除掉])|并且?(?![购发列非不])|最后|赶紧|我?想要?(?![知了])|我要|我需要|用 ?web_?fetch)\s*)+/g;
/** 帮我 / 能不能 asks Neo to act, so the verb behind it is an instruction even in a question. */
const ZH_ASKS_NEO = /(?:(?:请(?![求假问教])|麻烦|劳驾)?你?(?:帮我|替我|帮忙)|(?<=^|[，。,!?！？；;\n])(?:请(?![求假问教])|麻烦你?|你?(?:能不能|能否|可否|可不可以|可以|能(?![量源力]))))+/g;
const ZH_AND = /(?<![合归兼一])并且?(?![购列非不行未]|发(?![给到送布邮]))/g;
const ZH_THEN = /(?<!不|一)(?:然后|接着|随后|之后再?|顺便|再(?![次版生见度]))，*/g;
/** What 帮我 or a second step may ask for. An unlisted step stays on the existing route. */
const ZH_STEP_READS = /^[»›]*(?:打开|访问|进入?|点开)?[^@]{0,6}[@#]$|打开[@#]|瞅|瞧|瞄|贴|念|什么|啥|哪|谁|几|多少|怎么|如何|是否|有没有|[吗呢]|看|读|引用|摘|抄|总结|概括|归纳|提炼|提取|获取|翻译|译|解释|说|讲|告诉|列|找|给出|分析|评价|描述|梳理|数|统计|对照|比较|核对|查(?=.*[@它这该其文页])/;

const EN_ASKING = "what|what's|whats|which|who|who's|whose|whom|when|where|why|how|is|are|was|were|does|do|did|has|have|had|can|could|should|will|would|must|may|whether|if";
const EN_READING = 'read|quote|cite|extract|summari[sz]e|sum|recap|outline|translate|explain|describe|tell|give|list|find|get|fetch|identify|name|count|paraphrase|rephrase|rewrite|simplify|transcribe|analy[sz]e|review|look|skim|scan|compare|highlight|locate|pick|pull|copy|walk|break|point|state|say|answer|clarify|define|interpret|evaluate|assess|critique|know|let|understand|show(?! me @$)|check(?! @$)|see(?! @)|note|include|return|report|determine|work|figure|sort|group|rank|calculate|tldr|gist|summary';
const EN_QUESTION = new RegExp(`^(?:${EN_ASKING})\\b`);
/** "and <verb> the ..." where the verb is not a way of reading, e.g. "and frobnicate it". */
const EN_STEP = new RegExp(String.raw`\b(?:and|then) (?:(?:then|also|please|just|finally|go) )*(?!(?:${EN_ASKING}|${EN_READING})\b|(?:in|on|of|for|from|to|at|by|with|about|as|all|both|not|than|over|under|between|into|before|during|while|because|since|then|also|that|perhaps|maybe)\b|[\w'-]+(?:s|ed|ing)\b)[a-z][a-z'-]*(?: (?:up|out|down|back|off))? (?:the|it|its|my|me|us|an?|them|this|these|those|your|@|#)(?=\W|$)`);

/** Chinese verbs are matched without spaces, with "»" and "›" marking 帮我 and 然后. */
function markChinese(text: string): string {
  return text.replace(/(?<=[\u4e00-\u9fa5])(?<!的) (?=[\u4e00-\u9fa5])/g, '，')
    .replace(/ ?([\u4e00-\u9fa5@#，。！？；：]) ?/g, '$1')
    .replace(/(?<![发传寄转送推抄列])给我/g, '，').replace(ZH_ASKS_NEO, '，»')
    .replace(ZH_AND, '，').replace(ZH_THEN, '，›').replace(COURTESY, '$1');
}

// ---- 3. The open side: a question or a reading request about the page ------

const ZH_READS = /看看|看一?下|贴|念|瞅|瞧|瞄|看(?= ?[@完懂])|读|阅|引用|摘|抄|总结|概括|归纳|提炼|提取|获取|翻[译成]|译[成为]|解释|说明|介绍|讲讲|讲一下|说说|说一下|告诉|列(?=[出给成举]|一下)|找出|找一下|找到|给出|分析|解读|评价|点评|复述|描述|梳理|简述|数一?[数下]|统计|查一下|查看|核对|知道|了解/;
const ASKS: RegExp[] = [
  /什么|啥|哪|谁|几|多少|多[长久大高远深重宽快]|怎么|怎样|如何|为何|是否|有没有|有无|[吗呢](?=$|[？?])|干嘛|([\u4e00-\u9fa5])[不没]\1/,
  ZH_READS,
  /^@ ?(?:这个?(?:网页|页面|文章))?的[^，。]+$/,
  // "@ 标题", "@ 第一段原文": a short phrase after the link, unless it comments on it.
  /^@ ?(?!谢|多谢|感谢|打开|访问|[太很好真不没已是在有又还都也坏挂])[\u4e00-\u9fa5\d#]{2,8}$/,
  new RegExp(`(?:^|[:(] ?|\\b(?:and|then|to|so|but) )(?:${EN_ASKING}|${EN_READING})\\b(?! @$)`),
  new RegExp(`@ (?:[-–—] ?)?(?:what|what's|which|who|whose|when|where|why|how|${EN_READING})\\b`),
  /\b(?:curious|wonder(?:ed|ing)?|i (?:need|want) the|i'd like (?:the|an? (?:\w+ )?(?:summary|overview|recap|list|translation)))\b/,
  /\b(?:write|draft|make|create)\b[^,.;]*\b(?:summary|overview|recap|outline|abstract|translation|table|list|bullet points?)\b/,
  /\b(?:turn|convert|put)\b[^,.;]*\bin(?:to)? (?:an? )?(?:\w+ )?(?:table|list|bullet|sentence|paragraph)/,
  /^the \S.* (?:of|on|from|in|at) @$/, /^(?!\w+ (?:an?|the|me|my|some|all|it)\b)[\w' &-]+ of @$/,
  /^(?:read|look at|check out|skim|scan|fetch|review|describe|explain|translate|outline|recap|analy[sz]e|summari[sz]e|understand|tldr) @$/,
];
const ONLY_OPENS = /^(?:open|visit|go to|check|see|show me|打开|访问|进入|看)? ?[@#]? ?$/;
/** A clause that only hands over the link, so another clause must ask. */
const HANDS_OVER = [
  /^(?:[\w' ]{0,24}\b(?:open|visit|go to|browse|check|see|here is|here's|this is|regarding|about|on|in|from|at|for|this|the|link|page|article|site|website|url|post|blog|sent me|shared|found|reading|looking at|saw|using|based on|according to) ?:? ?)?@ ?(?:first|now|now and)?$/,
  /^(?:[^@]{0,8}?(?:打开|访问|进入|去|到|这是|这个|这篇|该|有个|在看|在读|看到|收到|发来|发给我|分享|链接|网址|网页|页面|文章|在|从|关于|针对|根据|参考))?[：:]? ?@ ?(?:上|里|中|这个?(?:页面|网页|链接|文章|网站))?$/,
];

const withoutQuestionMark = (clause: string) => clause.replace(/[？?]+$/, '').trim();

function asks(clause: string): boolean {
  const words = withoutQuestionMark(clause);
  return ASKS.some(signal => signal.test(words)) || (/[？?]$/.test(clause) && !ONLY_OPENS.test(words));
}

// The clause with the link must ask, continue the clause that asks ("Tell me
// the title, author and date of @"), or hand the link over to one that does.
// Elsewhere the link is incidental ("I deployed @, how do I set up SSL?").
function asksAboutPage(sentences: string[]): boolean {
  const split = sentences.map(sentence => parts(sentence, /[，,]/));
  const clauses = split.find(sentence => sentence.some(clause => clause.includes('@')));
  if (!clauses) return false;
  const at = clauses.findIndex(clause => clause.includes('@'));
  return asks(clauses[at]) || (at > 0 && asks(clauses[at - 1]))
    || (clauses[at].startsWith('@') && clauses.slice(at + 1).some(clause => ZH_READS.test(clause)))
    || (HANDS_OVER.some(form => form.test(withoutQuestionMark(clauses[at]))) && split.flat().some(asks));
}

/**
 * Classify a reading request by its referent. Undefined means the message
 * does not ask for a static read, not that the page label was ambiguous.
 *
 * @param request the user's message with its only link replaced by "@"
 * @param atSiteRoot whether that URL has no path beyond `/`
 */
export function pageRequestKind(request: string, atSiteRoot: boolean): PageReferent | undefined {
  if (request.length > MAX_REQUEST_LENGTH) return;
  // A link inside pasted markup such as <attachment> is material, not a request.
  if (/<([a-z][\w-]*)\b[^>]*>[^]*@[^]*<\/\1/i.test(request)) return;
  const bare = request.toLowerCase().replace(/[“"「『《(（] ?@ ?[”"」』》)）]/g, ' @ ');
  const plain = MENTIONS.reduce((text, mention) => text.replace(mention, ' # '), bare)
    .replace(/’/g, "'").replace(/\btl;dr\b/g, 'tldr').replace(/[»›]/g, ' ')
    .replace(/\s*\n\s*/g, '\n').replace(/[^\S\n]+/g, ' ').trim();
  if (PAGE_RULED_OUT.some(form => form.test(plain))) return;
  const text = RULED_OUT.reduce((value, form) => value.replace(form, ' # '), plain)
    .replace(/ +/g, ' ').replace(COURTESY, '$1').trim();
  const referent = resolvePageReferent(text, atSiteRoot);
  if (referent.kind === 'other-pages' && ASKS_FOR_METHOD.test(text)) return;
  const zh = markChinese(text);
  const steps = parts(zh, /[，。,!?！？；;\n]/).filter(clause => /^[»›]/.test(clause));
  if (steps.some(step => !ZH_STEP_READS.test(step)) || EN_STEP.test(text)) return;
  const sentences = parts(text, SENTENCE_END);
  const instructions = sentences.filter(sentence => !EN_QUESTION.test(sentence));
  if (needsMoreThanStaticText(text, zh, instructions)) return;
  if (!asksAboutPage(sentences) && !asksAboutPage(parts(referent.question, SENTENCE_END))) return;
  return referent.kind;
}
