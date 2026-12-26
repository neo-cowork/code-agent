// ============================================================================
// Is this turn about the agenda, and is it about anything else?
// ----------------------------------------------------------------------------
// Decided by what the words are, not by sentence shape. Every word an agenda question is
// normally made of is masked out; what is left over is the part that may ask for something else.
//   'only'  -> a complete agenda question and nothing after it; the caller may leave write tools out
//   'mixed' -> some clause asks about the agenda, whatever else the turn says
//   'date'  -> a bare day ("那周五呢？"), which means whatever the previous request meant
// Leaving write tools out needs proof that nothing else is asked, so 'only' is the narrow case:
// an unknown word, a bare day, a bare "明天下午的会议", or anything said after the question makes
// it 'mixed'. Words that are also commands ("安排", "更新", "do it") are masked only where they
// cannot be one.
// Only consulted once the chat has used the calendar (see nativeConnectorIntent.ts).
// ============================================================================

export type AgendaTurn = 'only' | 'mixed' | 'date';

const MAX_CLAUSE_CHARS = 120;

const TIME = [
  '大后天|大前天|今天|今日|明天|明日|后天|昨天|昨日|前天|今早|明早|今晚|明晚|昨晚',
  '(?:这个?|本|上{1,2}个?|下{1,2}个?)?(?:星期|周|礼拜)[一二三四五六日天末]',
  '(?:这个?|本|上{1,2}个?|下{1,2}个?)(?:星期|周|礼拜|月)|(?:这|近|未来|接下来)(?:的?[一两二三四五六七几]天)|接下来',
  '早上|早晨|上午|中午|下午|傍晚|晚上|夜里|全天|整天|月初|月底|年底',
  '元旦|除夕|春节|清明|五一|端午|中秋|国庆|圣诞节?',
  '\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]?|\\d{1,2}\\s*[号日]|\\d{1,3}\\s*天后',
  '[一二三四五六七八九十]{1,2}月[一二三四五六七八九十]{1,3}[日号]?|[一二三四五六七八九十]{1,3}[号日]|[一两二三四五六七八九十]{1,2}天后',
  "\\b(?:the\\s+day\\s+after\\s+tomorrow|today|tomorrow|tonight|yesterday|(?:this|next|last|the)\\s+(?:morning|afternoon|evening|week|weekend|month|few\\s+days)|(?:(?:this|next|last)\\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day|in\\s+(?:\\d{1,3}|a\\s+few|two|three|four|five|six|seven)\\s+days?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\s+\\d{1,2}(?:st|nd|rd|th)?|morning|afternoon|evening|weekend|christmas|new\\s+year(?:'s\\s+(?:eve|day))?)(?:'s)?\\b",
].join('|');
const CLOCK = '\\d{1,2}\\s*[点时:：]\\s*(?:\\d{1,2}\\s*分?|半|一刻)?|[一二三四五六七八九十两]{1,3}点半?|\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b';

// 安排 / 会 / 约 / schedule are also verbs ("安排明天的会议", "schedule tomorrow's call"), so only noun positions count.
const NOUN = [
  '安排(?=没?有|了|是|变|改|更|多|满|表|怎)|(?<!(?:^|[，,、]|重新|再|帮我|给我|替我|请|能|可以|要|来|去|就|先|都|然后|顺便|麻烦|另外)\\s*)安排(?=$|[\\s，,、？?吗呢呀啊么嘛])',
  "行程(?!单)|日程|会议(?!室|纪要|记录|软件)|(?<=[有个场些么的啥几])会(?![议员计话])",
  "\\b(?:meetings?|appointments?|calls)\\b|(?:\\b(?:my|our|the)|'s)\\s+(?:schedule|agenda)\\b",
].join('|');
// Also how people propose a time ("周五下午开会行吗"), so on its own it never drops write tools.
const MEET = '开会(?!员)';
const ASK_MEET = '开(?:什么|哪些|几个)会|(?<=几点|几点钟|哪天|什么时候|跟谁|和谁)开会(?!员)';
// These two are too general on their own ("Is it free?"); they count only in a request that names a day.
const AVAILABILITY = '忙|空[闲档]?(?![调气间白])|时间|排得|满|紧(?![急张])|\\b(?:free|busy|available|full|(?:double[\\s-])?booked|(?<=\\b(?:my|our)\\s+(?:day|week|weekend|morning|afternoon|evening|schedule)\\s+)(?:open|clear)|have\\s+(?:any\\s+)?time)\\b';
const LOOSE = [
  '事[情儿]?|活动|约会|(?<=有)(?:什么|啥|哪些)?预?约(?!会)|(?<=什么|啥|哪些|几个|有|没有)预约|计划|约了谁|见谁|干嘛|干什么|干啥|做什么|做啥|有(?:什么|啥|哪些)(?=$|[\\s，,？?吗呢呀啊])',
  "\\b(?:events?|plans|(?<=have\\s+(?:an?\\s+)?)plan|planned|scheduled|anything|something|going\\s+on|happening|coming\\s+up|on\\s+for|(?<=\\bon\\s+(?:(?:my|the)\\s+)?)(?:plate|schedule|agenda)|what(?:'s|\\s+is)\\s+on|(?:i|we)\\s+have(?!\\s+to\\b)|look(?:s|ing)?(?:\\s+like)?|(?:my|our)\\s+(?:day|week)(?=\\s+(?:like|look)))\\b",
].join('|');
const ASK = [
  '什么时候|什么|啥|谁|哪些|哪几?[个天里儿]?|几[点个场]|有几|多少|多不多|有没有|没有(?=$|[？?])|是不是|是否|会不会|不(?=[忙空满紧])|怎么[样排]|干嘛|吗|么(?=$|[\\s，,？?])|嘛|呢',
  '看看|看(?:一下|下)?|查查|查(?:一下|询|看|下)?|列(?:一下|出|下)?|告诉我|说说|说(?:一下|一遍)|确认(?:一下|下)?',
  `\\b(?:what(?:'s)?|which|when(?:'s)?|how(?:'s)?|any(?:thing)?|whether|show|list|check|see|view|tell\\s+me|let\\s+me\\s+know|remind\\s+me\\s+(?:what|when|if))\\b|\\b(?:am|is|are|do|does|did|will)(?=\\s+(?:i|we|my|our|there|any|anything|${TIME})(?![a-z]))|\\b(?:is|does|will)\\s+it\\b`,
].join('|');
const FILLER = [
  '你好|您好|谢谢|(?:好的?|行|嗯|哦)(?=$|[\\s，,、呀啊])|最近|对了|另外|顺便|所以|然后|请问?|麻烦|帮我|帮忙|给我|跟我|想知道|想问|问(?:一下|下|我)?|(?:你|你能|能不能|能|可以)(?=再|帮|给|告诉|查|看|说|列|确认)',
  '那么?|这个?|那?个|刚才|刚刚|我们的?|咱们?的?|我的?|的|了|是|在|有|没有|还有?|都|也|又|再|重新|到底|究竟|现在|目前|一[下遍共]|第[一二三四五]个?|最[早晚后]|场|(?:需?要|得|必须)(?:开|参加|去|准备|处理)(?=$|[\\s，,吗呢的])|要|日子|比较|排了(?=什么|啥|哪些|几)|有些|(?<=有|有什么|有啥|没|没有)(?:更新|变[化动]?)|变(?=了)|(?:更新|取消|改|推迟)(?=了[吗没])|别的|其他的?|所有的?|全部|具体|来着|从|(?<=[一二三四五六日天末号点午上晚半分月早\\d]\\s*)[到至]|和|之间|左右|之前|之后|以后|前|后|[呀啊哈啦]',
  "\\b(?:i(?:'m)?|we(?:'re)?|my|our|me|you|the|an?|is|are|am|do(?!\\s+(?:it|this|that|them|so)\\b)|does|did|be|will|have(?!\\s+(?:to|it|them)\\b)|there|(?<=\\b(?:is|does|if)\\s+)it|that|this|on|in|at|for|during|of|from|to|between|and|or|if|so|then|also|actually|again|now|still|just|please|can\\s+you|could\\s+you|hi|hey|hello|neo|ok(?:ay)?|yes|thanks|thank\\s+you|well|first|next|last|left|like|day|week|all|many|much|else|time|important|urgent|early|late|big|new|other)\\b",
  "[\\s,，、'’]",
].join('|');

// "有什么重要的会议", "any important meetings": the asked-for thing is the agenda, whatever describes it.
const ASKED_NOUN = [
  '(?:什么|啥|哪些|几[个场]|多少|有没有)[^，,]{0,8}?(?:安排|事[情儿]?|会议?|活动|约会|预约|计划|行程|日程)',
  '有[^，,]{0,8}?(?:安排|会议?|活动|约会|预约|计划|行程|日程)(?=[吗么没])',
  '(?:看(?:看|一下|下)|查(?:查|一下|下))[^，,]{0,10}?(?:安排|行程|日程|会议)',
  "\\b(?:any|what|which|how\\s+many)(?:\\s+[\\w'-]+){0,2}\\s+(?:meetings?|appointments?|events?|calls|plans?)\\b",
].join('|');

/** Sentence and clause breaks; the colon in 3:30 is not one. */
const BREAK = '[.!?。！？;；\\n]|(?<!\\d)[:：]|[:：](?!\\d)';

const re = (source: string, flags = 'i'): RegExp => new RegExp(source, `${flags}u`);
const MEET_RE = re(MEET);
const TIME_RE = re(TIME);
const CLOCK_RE = re(CLOCK);
const NOUN_RE = re(`${NOUN}|${ASK_MEET}`);
const AVAILABILITY_RE = re(AVAILABILITY);
const LOOSE_RE = re(LOOSE);
const ASK_RE = re(ASK);
const ASKED_NOUN_RE = re(ASKED_NOUN, 'gi');
const AGENDA_WORDS_RE = re([TIME, CLOCK, NOUN, ASK_MEET, MEET, AVAILABILITY, LOOSE, ASK, FILLER].join('|'), 'gi');
// "大后天的安排" / "my meetings on Friday": a noun phrase with no question word. Verbs, 有 and clock
// times are left out on purpose: "明天有会" is a statement and "明天下午3点的会议" can answer "when?".
const NOUN_PHRASE_RE = re(
  `(?:${TIME}|(?:时间|会议)?(?<!(?:^|[，,、])\\s*)安排(?=$|[\\s呢呀啊])|行程(?!单)|会议|(?<=的)会|\\b(?:meetings|appointments|events)\\b|\\b(?:(?:my|our|the)\\s+)?(?:schedule|agenda)(?=$|\\s+(?:on|for)\\b)|我们?|那|的|和|到|至|所有|全部|[呢呀啊\\s,，、]|\\b(?:my|our|on|for|and|to|in)\\b)`, 'gi',
);
// "明天的安排" can only mean the whole day; "明天下午的会议" may answer "which one should I cancel?".
const WHOLE_DAY_RE = re('安排|行程|\\b(?:schedule|agenda)\\b');
const DATE_ONLY_RE = re(`(?:${TIME}|${CLOCK}|那么?|的|和|到|至|[呢呀啊\\s,，、]|\\b(?:what|how)\\s+about\\b|\\b(?:and|then|on|for|in)\\b)`, 'gi');
const THANKS_RE = re('谢谢|多谢|\\b(?:thanks|thank\\s+you|please)\\b|[\\s呀啊哈啦]', 'gi');
const DATE_ASK_RE = re('呢[呀啊]?$|\\b(?:what|how)\\s+about\\b');
/** Named targets that are never the agenda; shared with the connector follow-up carry. */
export const OTHER_TARGET_RE = /\b(?:file|folder|report|spreadsheet|document|code|function|website|image|video)\b|文件|文件夹|报告|表格|代码|函数|网页|图片|视频/iu;

const leftover = (text: string, words: RegExp): string => text.replace(words, '');

const isAgendaTopic = (text: string, dated: boolean): boolean => (
  NOUN_RE.test(text) || (dated && (AVAILABILITY_RE.test(text) || LOOSE_RE.test(text)))
);

/** "明天下午有空吗，3点会议" / "Am I free on Friday? New meeting at 3pm": every word is known, yet it may be a request. */
function saysMoreAfterAsking(text: string): boolean {
  const clauses = text.split(/[，,]|然后|\b(?:and|then|also|plus)\b/iu);
  const asked = clauses.findIndex((clause) => ASK_RE.test(clause));
  return clauses.slice(asked + 1).some((clause) => !ASK_RE.test(clause) && !!leftover(clause, THANKS_RE));
}

function classifyWhole(request: string): AgendaTurn | null {
  const text = request.replace(re(`(?:${BREAK})+`, 'g'), '，').replace(/^[，\s]+|[，\s]+$/gu, '');
  const endsWithQuestionMark = /[?？]\s*$/u.test(request);
  const dated = TIME_RE.test(text);
  if (dated && !leftover(text, DATE_ONLY_RE)) return endsWithQuestionMark || DATE_ASK_RE.test(text) ? 'date' : null;
  if (dated && !CLOCK_RE.test(text) && !leftover(text, NOUN_PHRASE_RE)) {
    return WHOLE_DAY_RE.test(text) && !text.includes('，') ? 'only' : 'mixed';
  }
  if (leftover(text, AGENDA_WORDS_RE)) return null;
  const asks = ASK_RE.test(text);
  const onTopic = isAgendaTopic(text, dated);
  // "周五下午开会吗" / "明天下午3点的会？" may propose a time rather than look one up.
  const proposes = MEET_RE.test(text.replace(re(ASK_MEET, 'g'), ''));
  if (asks && onTopic && !proposes && !saysMoreAfterAsking(text)) return 'only';
  return (asks || endsWithQuestionMark) && (onTopic || (dated && proposes)) ? 'mixed' : null;
}

/** Known words from the end back to the last unknown one, e.g. "问我周五忙不忙" in "老板问我周五忙不忙". */
function closingWords(clause: string): string {
  const masked = clause.replace(AGENDA_WORDS_RE, (word) => ' '.repeat(word.length)).trimEnd();
  return clause.slice(masked.length);
}

function clauseAsksAgenda(clause: string): boolean {
  if (clause.length > MAX_CLAUSE_CHARS || OTHER_TARGET_RE.test(clause)) return false;
  const closing = closingWords(clause);
  if (ASK_RE.test(closing)
    && (isAgendaTopic(closing, closing === clause.trimEnd() || TIME_RE.test(closing)) || AVAILABILITY_RE.test(closing) || MEET_RE.test(closing))) return true;
  // The asked-for noun must close the clause: "昨天有什么会议结论" asks for the conclusion.
  return [...clause.matchAll(ASKED_NOUN_RE)].some((match) => !leftover(clause.slice(match.index + match[0].length), AGENDA_WORDS_RE));
}

export function classifyAgendaTurn(request: string): AgendaTurn | null {
  const whole = request.length <= MAX_CLAUSE_CHARS ? classifyWhole(request) : null;
  if (whole) return whole;
  if (!TIME_RE.test(request)) return null;
  return request.split(re(`${BREAK}|[,，]`)).some(clauseAsksAgenda) ? 'mixed' : null;
}
