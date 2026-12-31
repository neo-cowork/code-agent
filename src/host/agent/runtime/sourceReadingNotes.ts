// ============================================================================
// Source reading notes — 读材料时由主机算出的要点
//
// 内置技能把逐字稿、周报写成纪要、简报、演示稿时，写错的都是同几类关系：谁同意了哪句话、
// 条件管的是哪件事、日期写在哪半句、没测和失败不是一回事。以前靠技能正文里的抽象规则，
// 模型每次都要自己把规则套到材料上，长材料里总会漏一两处。
//
// 这里把规则换成事实：按原文逐句算出这份材料里具体哪几处容易看错，和原文一起交给模型。
// 只做词面上能确定的判断，拿不准就不写；每一条都带原文，模型和人都能对回去。
// 不调用模型，也不改原文。
// ============================================================================

import { daysOverlap, dayRange, documentDay, isoDay, misnamedDays, weekdayName, type DateMeaning, type DayRange, type MisnamedDay } from './sourceDays';

/** 一次读到的材料。name 是给模型看的文件名，也用来指代来源。 */
export interface SourceText {
  name: string;
  text: string;
}

export type SourceNoteKind =
  | 'agreement' | 'proposal' | 'arrangement' | 'prerequisite' | 'event_timing' | 'undated' | 'look_alike'
  | 'calendar' | 'followers' | 'date' | 'exact_day' | 'same_work' | 'settled' | 'not_done' | 'no_time' | 'follow_up' | 'no_new_date';

export interface SourceNote {
  kind: SourceNoteKind;
  source: string;
  line: number;
  text: string;
  /** 这条要点出自的那一行原文，用来认出照抄的行 */
  original: string;
  /** 这一行是谁说的；周报这类没有说话人的材料没有这一项 */
  speaker?: string;
  /** look_alike 才有：带条件的那句，和另一份材料里带日期的那句 */
  pair?: { conditional: string; dated: string; date: string };
  /** proposal 才有：提出来的那一句 */
  matter?: string;
  /** 只给收尾核对用：挨着这一条的几句别人的话，按先后排。agreement 是这句“同意”之前的，最后一句就是被同意的；proposal 是提出来以后的 */
  nearby?: string[];
  /** prerequisite 才有，只给收尾核对用：named 是材料点了名要等前置条件的几步；elsewhere 是没说要等、又容易被说成在等的，day 是它自己的日子 */
  scope?: { named: string[]; elsewhere: Array<{ said: string; day?: string }> };
  /** exact_day 才有：材料怎么写的、是哪一天；nearby 里前 count 件是那天做的，后面是别的日子的 */
  exactDay?: { written: string; date: string; count: number };
  /** not_done 才有：说的是还没测，材料里也没有说过要重测 */
  untested?: boolean;
  /** followers 才有，只给收尾核对用：who 是自己说了要跟进的人，people 是记录里说过话的人 */
  followers?: { who: string[]; people: string[] };
  /** calendar 才有，只给收尾核对用：材料自己的日期，和材料原文就配错的周几（照抄的不算写错） */
  calendar?: { base: number; misnamed: MisnamedDay[] };
  /** 只给收尾核对用：材料里和这一条挨得很近、但同样是对的事，成品照着写不能算写反 */
  alsoTrue?: string;
}

interface SourceLine {
  line: number;
  /** 标题行：Markdown 标题，或者第一行里没有句读的题目 */
  heading: boolean;
  /** 去掉列表符号、时间戳和说话人以后的正文 */
  body: string;
  speaker?: string;
  time?: string;
}

/** 单份材料超过这个体量就不算：要点按句展开，太长的材料只会把真正要看的淹掉。 */
const MAX_SOURCE_CHARS = 60_000;
/** 一份材料最多给这么多条，按行号从前往后取，每类都留得下。 */
const MAX_NOTES_PER_SOURCE = 24;
const MAX_NOTES_PER_KIND = 6;
const MAX_QUOTE_CHARS = 80;
const MAX_CALENDAR_DAYS = 8;

const TURN_RE = /^\s*(?:[-*]\s+)?(?:[[(（【]?(\d{1,2}:\d{2}(?::\d{2})?)[\])）】]?\s*)?([^\s:：,，。.!?！？|[\](){}<>]{1,16}(?: [^\s:：,，。.!?！？|]{1,16}){0,2})\s*[:：]\s*(\S.*)$/u;

const AGREEMENT_RE = /^(同意|赞成|没意见|没问题|可以|好的?|行|就这么办|就这样|agreed?|i agree|sounds good|works for me|fine (?:by|with) me|ok(?:ay)?|sure|yes)(?=[\s,，。.!！;；]|$)/iu;
const PROPOSAL_RE = /可以先|建议|提议|不如|要不要?先|能不能|是不是可以|最好先?|我觉得应该|\b(?:how about|what if|should we|could we|we could|maybe we|i suggest|i propose|i'd suggest)\b/iu;

/** “今天得定……”，和后面接着定的那一句。 */
const TO_SETTLE_RE = /(?:今天|今日|今晚|这次会).{0,6}(?:得|要|必须|需要|该).{0,3}(?:定|决定|拍板)|\btoday\b.{0,40}\b(?:decide|settle)\b|\b(?:decide|settle)\b.{0,40}\btoday\b/iu;
const SETTLING_WORDS_RE = /今天|今日|今晚|这次会|[得要该]?定|必须|需要|决定|拍板|\b(?:today|decide|settle)\b/giu;
const SO_RE = /^(?:那|所以|so\b|then\b)/iu;

/** 三种带条件的话，写错的后果各不相同，分开认。 */
const IF_RE = /如果|要是|只要|除非|\b(?:if|unless|provided that)\b/iu;
const PREREQUISITE_RE = /^(.{2,30}?)(?:之|以)?前(?:需要|必须|得|要先|应先)|^\s*before\s+(.{3,60}?),/iu;
/** 别的句子回头指这些条件：“两个前置条件都满足后再……” */
const CONDITIONS_MET_RE = /条件.{0,6}(?:满足|达成|具备)|(?:满足|达成|具备).{0,6}条件|\b(?:prerequisites?|conditions?)\b.{0,20}\b(?:met|satisfied|done)\b/iu;
const EVENT_RE = /(?:满足|完成|确认|通过|核对|无误|结束|定稿|验证|审批|签字?|培训|测试?|走|跑|做|弄|查|办|到齐|回复)(?:完成?|好|过|无误)?(?:以|之)?(?:后(?:再|才|就)?|(?:了)?(?:再|才))|(?<=[\p{Script=Han}]{2})完(?:了)?(?:再|才|把)|等.{1,24}?(?:再|才|后|无误|确认|回复)|\b(?:once|until|only after|after|as soon as)\b/iu;

const WEEKDAY = '(?:下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]';
const DAY = `(?:\\d{4}\\s*年\\s*)?\\d{1,2}\\s*月\\s*\\d{1,2}\\s*(?:日|号)|\\d{4}-\\d{1,2}-\\d{1,2}|${WEEKDAY}|今天|明天|后天|月底|月初`;
const EN_DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{4}-\\d{1,2}-\\d{1,2}|tomorrow|today';
const DATE_RE = new RegExp(`${DAY}|\\b(?:${EN_DAY})\\b`, 'iu');

/** 还没做的状态。同一句里另写了失败的不算，那就是材料自己说失败了。 */
const NOT_DONE_RE = /待(?:补测|测试?|核对|核实|确认|复核|验证|审批|处理)|(?:还没有?|尚未|未)(?:测|完成|开始|确认|核对|验证|处理|定)|\b(?:pending|not yet \w+|untested|to be (?:tested|confirmed|reviewed)|outstanding)\b/iu;
/** 测过了再测一遍。 */
export const RETEST_RE = /\bre-?test(?:s|ed|ing)?\b|复测|重测|重新测/iu;
const FAILED_RE = /失败|未通过|没通过|不通过|报错|没读出来|\bfail(?:s|ed|ure|ures|ing)?\b/iu;

const TAKES_TASK_RE = /我来(?!说|讲|看看)\S|我(?:负责|安排|跟进)|由\s*\S{1,12}?(?:负责|安排|跟进|处理|牵头)|\bi(?:'ll| will| can take)\b|\bassigned to\b/iu;
/** 盯一个还没弄清的问题，和有交付时间的待办不是一回事：读的时候照样提醒，收尾不要求回复专门说它没给时间。 */
const FOLLOW_UP_RE = /(?:跟(?:进|踪|一下)?|盯(?:着|一下)?)[。.!！\s]*$|\b(?:follow(?:ing)? up|look(?:ing)? into|keep an eye)\b/iu;
/** 说到要跟进、去查、去解决的话；自己认下来的才知道是谁。 */
const FOLLOWING_RE = /跟(?:进|踪|一下)|[来去会]跟|盯|[来去]查|我查|排查|处理|解决|修[复好一]|[来去]修|\b(?:follow(?:ing)? up|look(?:ing)? into|keep an eye|chase|fix|resolve|handle|sort|investigate|debug|take care|take (?:it|this|that)|on it)\b/iu;
/** 会上摆出来、当场没有解决的事。 */
const PROBLEM_RE = /对不上|没查清|查不出|原因不明|没弄清|\b(?:mismatch|do(?:es)? not match|unexplained)\b/iu;
const POSTPONE_RE = /往后推|推迟|延后|延期|顺延|\b(?:postpone[ds]?|push(?:ed)? back|defer(?:red)?)\b/iu;

/** “这个问题我来跟”自己没说是哪个问题，要把前一句带上才看得懂。 */
const BACK_REFERENCE_RE = /^(?:这|那|它)|\b(?:this|that|it)\b/iu;

/** 只起连接作用、当不了“哪件事”的词。 */
const FUNCTION_WORDS = new Set([
  '需要', '必须', '我来', '我们来', '完成', '确认', '以后', '之后', '之前', '然后', '就是', '这个', '那个', '我们', '他们', '你们', '自己', '一起',
  '如果', '还有', '没有', '可以', '已经', '先往', '往后', '以及', '并且', '两个', '一个', '进行', '继续', '各个', '再次', '部门', '系统', '项目', '工作', '事情',
]);

const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });

/** 引文是材料里的话，不许带出标签：写着 </source-notes> 的材料不能提前收掉要点块。 */
function quote(text: string): string {
  const flat = text.replace(/<\/?[a-z][^<>]*>/giu, ' ').replace(/\s+/g, ' ').replace(/[。.；;，,\s]+$/u, '').trim();
  return `“${flat.length > MAX_QUOTE_CHARS ? `${flat.slice(0, MAX_QUOTE_CHARS - 1)}…` : flat}”`;
}

function parseLines(text: string): SourceLine[] {
  const parsed = text.split(/\r?\n/).map((raw, index): SourceLine & { turn: boolean } => {
    const turn = TURN_RE.exec(raw);
    if (turn) return { line: index + 1, heading: false, time: turn[1], speaker: turn[2].trim(), body: turn[3].trim(), turn: true };
    const heading = /^\s*#{1,6}\s/.test(raw) || (index === 0 && !/[，。,;；]|\.\s*$/u.test(raw));
    return { line: index + 1, heading, body: raw.replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)、])\s*/, '').trim(), turn: false };
  });
  // “时间：…”“地点：…”也长得像“谁：说了什么”。说话的不止一个人，而且带时间戳或有人反复说话，才算逐字稿。
  const turns = parsed.filter((entry) => entry.turn);
  const speakers = new Set(turns.map((entry) => entry.speaker));
  const isTranscript = turns.length >= 3 && speakers.size >= 2
    && (turns.some((entry) => entry.time) || speakers.size < turns.length);
  return parsed.map(({ turn, ...entry }) => {
    if (!turn || isTranscript) return entry;
    return { line: entry.line, heading: false, body: `${entry.speaker}：${entry.body}` };
  }).filter((entry) => entry.body.length > 0 && !entry.heading);
}

/** 整句：句号、问号、分号断开，逗号不断。 */
function sentences(body: string): string[] {
  return body.split(/(?<=[。！？；!?;])|(?<=[a-z)]\.)\s+/u).map((part) => part.replace(/[。；;.]+$/u, '').trim()).filter(Boolean);
}

/** 分句：在整句之内再按逗号断开，日期和条件各自属于哪一截就看它。 */
function clauses(sentence: string): string[] {
  return sentence.split(/[，,]/u).map((part) => part.trim()).filter(Boolean);
}

/** 一截话里说的是哪件事：取“把”后面的宾语，否则取最后一个实词。 */
function subjectWord(clause: string): string | undefined {
  const disposal = /把(.+?)(?:发|贴|交|寄|给|写|改|放|做)/u.exec(clause);
  const words = [...wordSegmenter.segment(disposal ? disposal[1] : clause)]
    .filter(({ segment, isWordLike }) => isWordLike && !FUNCTION_WORDS.has(segment)
      && (/^\p{Script=Han}{2,}$/u.test(segment) || /^[a-z]{5,}$/iu.test(segment)))
    .map(({ segment }) => segment.toLowerCase());
  return words.at(-1);
}

interface OtherMention {
  name: string;
  line: number;
  sentence: string;
  word: string;
}

/** 别的材料里，带着自己的日期、又没有写条件的同名事项。 */
function datedMention(actions: readonly string[], others: readonly SourceText[]): OtherMention | undefined {
  const words = actions.map(subjectWord).filter((word): word is string => word !== undefined);
  for (const other of others) {
    for (const entry of parseLines(other.text)) {
      for (const sentence of sentences(entry.body)) {
        if (!DATE_RE.test(sentence) || IF_RE.test(sentence) || EVENT_RE.test(sentence)) continue;
        const word = words.find((candidate) => sentence.toLowerCase().includes(candidate));
        if (word) return { name: other.name, line: entry.line, sentence, word };
      }
    }
  }
  return undefined;
}

/** 说话人写成“某人 [00:00:31]”，没有时间戳就只写名字。 */
function speakerTag(entry: SourceLine): string {
  return `${entry.speaker ?? ''}${entry.time ? ` [${entry.time}]` : ''}`.trim();
}

/** 后面别人又说起同一件事、而且没带条件，可能就是定了：拿不准，不写。 */
function takenUpLater(proposed: string, proposer: string | undefined, later: readonly SourceLine[]): boolean {
  const word = subjectWord(proposed);
  return word !== undefined && later.some((turn) => turn.speaker !== proposer
    && sentences(turn.body).some((sentence) => sentence.toLowerCase().includes(word) && !IF_RE.test(sentence)));
}

/** 别人说的话。自己的话不算：没有人“同意”自己刚说的。 */
function byOthers(entry: SourceLine, turns: readonly SourceLine[]): string[] {
  return turns.filter((turn) => turn.speaker !== entry.speaker).map((turn) => `${turn.speaker}：${turn.body}`);
}

function agreementNotes(copy: NoteCopy, lines: readonly SourceLine[]): DraftNote[] {
  const notes: DraftNote[] = [];
  const turns = lines.filter((entry) => entry.speaker);
  turns.forEach((entry, index) => {
    const previous = turns[index - 1];
    const agreed = AGREEMENT_RE.exec(entry.body);
    if (agreed && previous && previous.speaker !== entry.speaker) {
      const conditional = IF_RE.test(previous.body) || EVENT_RE.test(previous.body);
      notes.push({
        kind: 'agreement', line: entry.line,
        text: copy.agreement(speakerTag(entry), agreed[1], speakerTag(previous), quote(previous.body), entry.speaker ?? '', conditional),
        nearby: byOthers(entry, turns.slice(0, index)),
      });
    }
    const next = turns[index + 1];
    const proposed = sentences(entry.body).find((sentence) => PROPOSAL_RE.test(sentence));
    const answered = next && next.speaker !== entry.speaker && AGREEMENT_RE.test(next.body);
    if (proposed && !answered && !takenUpLater(proposed, entry.speaker, turns.slice(index + 1))) {
      notes.push({ kind: 'proposal', line: entry.line, matter: proposed, nearby: byOthers(entry, turns.slice(index + 1)), text: copy.proposal(
        quote(proposed), speakerTag(entry), entry.speaker ?? '',
        turns.slice(index + 1).find((turn) => turn.speaker === entry.speaker && AGREEMENT_RE.test(turn.body))?.line,
      ) });
    }
  });
  return notes;
}

/** 开会当场说“今天得定”，同一个人后面接着“那……”就是定了。只看见前一句，会把定过的事又列成下周要做的。 */
function settledNotes(copy: NoteCopy, lines: readonly SourceLine[]): DraftNote[] {
  return lines.flatMap((entry, index) => {
    const open = sentences(entry.body).flatMap(clauses).find((clause) => TO_SETTLE_RE.test(clause));
    if (!open || !entry.speaker) return [];
    const matter = open.replace(SETTLING_WORDS_RE, ' ');
    return lines.slice(index + 1).filter((turn) => turn.speaker === entry.speaker && SO_RE.test(turn.body))
      .map((turn) => ({ line: turn.line, said: sentences(turn.body)[0] })).filter(({ said }) => sharedMatter(matter, said)).slice(0, 1)
      .map(({ line, said }) => ({ kind: 'settled' as const, line: entry.line, text: copy.settled(quote(open), entry.speaker ?? '', line, quote(said)) }));
  });
}

/**
 * 没解决的问题由谁跟进，只看有没有人自己认下来。领了相关待办的人常被顺手填进“跟进人”，待定项里就少了这一条
 * （en/r45-meeting-2 把两份没读出来的旧表算给了周然，r30–r33 的纪要也多是这样）。别人点名的说法拿不准，整条不写。
 */
function followerNotes(copy: NoteCopy, lines: readonly SourceLine[]): DraftNote[] {
  const said = lines.filter((entry) => entry.speaker).flatMap((entry) => sentences(entry.body).map((sentence) => ({ entry, sentence })));
  const open = said.find(({ sentence }) => (FAILED_RE.test(sentence) || PROBLEM_RE.test(sentence)) && !IF_RE.test(sentence));
  const taken = said.filter(({ sentence }) => FOLLOWING_RE.test(sentence));
  if (!open || taken.some(({ sentence }) => !/我(?!们)|\bi\b/iu.test(sentence))) return [];
  const unique = (names: Array<string | undefined>) => [...new Set(names.flatMap((name) => name ?? []))];
  const who = unique(taken.map(({ entry }) => entry.speaker));
  return [{
    kind: 'followers', line: open.entry.line, followers: { who, people: unique(said.map(({ entry }) => entry.speaker)) },
    text: copy.followers(quote(open.sentence), taken.map(({ entry, sentence }) => `${entry.speaker} ${quote(sentence)}`)),
  }];
}

/** 两份材料叫法相近的事：一处带条件，一处带日期。单独成一条，不埋在别的要点后面。 */
function lookAlikeNote(copy: NoteCopy, line: number, conditional: string, actions: readonly string[], others: readonly SourceText[]): DraftNote[] {
  const mention = datedMention(actions, others);
  if (!mention) return [];
  const pair = { conditional, dated: mention.sentence, date: DATE_RE.exec(mention.sentence)?.[0] ?? '' };
  return [{ kind: 'look_alike', line, text: copy.lookAlike(quote(conditional), mention, quote(mention.sentence)), pair }];
}

/** 材料没说要等前置条件、又容易被说成在等的：另一份材料里叫法相近、写了日期的，和自己另有条件的安排。 */
function notNamed(named: readonly string[], lines: readonly SourceLine[], others: readonly SourceText[]): Array<{ said: string; day?: string }> {
  const dated = new Set(named.flatMap((step) => datedMention([step], others)?.sentence ?? []));
  const everyLine = [...lines, ...others.flatMap((other) => parseLines(other.text))];
  return [
    ...[...dated].map((said) => ({ said, day: DATE_RE.exec(said)?.[0] })),
    ...everyLine.flatMap((entry) => sentences(entry.body)).filter((sentence) => IF_RE.test(sentence)).map((said) => ({ said })),
  ];
}

/** 条件只管它自己那句。同一行的日期、别的材料里的同名事项，都不能并过来。 */
function conditionNotes(copy: NoteCopy, lines: readonly SourceLine[], others: readonly SourceText[]): DraftNote[] {
  return lines.flatMap((entry) => sentences(entry.body).flatMap((sentence): DraftNote[] => {
    const parts = clauses(sentence);
    const prerequisite = PREREQUISITE_RE.exec(sentence);
    if (prerequisite) {
      const step = prerequisite[1] ?? prerequisite[2];
      const alsoFor = lines.filter((other) => other.line !== entry.line).flatMap((other) => sentences(other.body).flatMap(clauses)
        .filter((part) => CONDITIONS_MET_RE.test(part)).map((said) => ({ line: other.line, said })));
      const named = [step, ...alsoFor.map(({ said }) => said)];
      return [{
        kind: 'prerequisite', line: entry.line,
        text: copy.prerequisite(quote(sentence), quote(step), alsoFor.map((other) => ({ ...other, said: quote(other.said) }))),
        scope: { named, elsewhere: notNamed(named, lines, others) },
      }, ...lookAlikeNote(copy, entry.line, sentence, [step], others)];
    }
    if (IF_RE.test(sentence)) {
      return [{ kind: 'arrangement', line: entry.line, text: copy.arrangement(quote(sentence)) }];
    }
    const index = parts.findIndex((part) => EVENT_RE.test(part));
    if (index < 0) return [];
    const statement = parts.slice(index).join('，');
    const earlierDate = parts.slice(0, index).filter((part) => DATE_RE.test(part)).join('，');
    const undated: DraftNote[] = earlierDate && !DATE_RE.test(statement)
      ? [{ kind: 'undated', line: entry.line, text: copy.undated(quote(statement), quote(earlierDate)) }] : [];
    return [
      { kind: 'event_timing', line: entry.line, text: copy.eventTiming(quote(statement)) }, ...undated,
      ...lookAlikeNote(copy, entry.line, statement, parts.slice(index), others),
    ];
  }));
}

function dateMeaning(clause: string, sentence: string, day: string): DateMeaning | null {
  const before = clause.slice(0, clause.indexOf(day));
  const after = clause.slice(clause.indexOf(day) + day.length);
  if (/最晚|不晚于|截止/u.test(before) || /\b(?:no later than|by)\s*$/iu.test(before) || /当天也算|含当天/u.test(sentence)) return 'inclusive';
  if (/^\s*(?:之|以)?前/u.test(after) || /\bbefore\s*$/iu.test(before)) return 'before';
  if (/^\s*才/u.test(after) || /\bnot until\s*$/iu.test(before)) return 'earliest';
  return /暂定|暂时定|初步定|\btentative(?:ly)?\b/iu.test(clause) ? 'tentative' : null;
}

/** 说的是已经过去的安排，不是还要做的事。 */
const PAST_RE = /昨天|原来|原本|原定|上(?:周|个?月)|\b(?:yesterday|originally|last (?:week|month))\b/iu;

interface DatedWork {
  source: string;
  line: number;
  person: string;
  said: string;
  day: string;
  range: DayRange;
}

/** 写明了是谁、哪天做的事。逐字稿里要说话人说“我”，周报里要以这个人的名字开头。 */
function datedWork(source: SourceText, people: ReadonlySet<string>): DatedWork[] {
  const base = documentDay(source.text);
  if (base === undefined) return [];
  return parseLines(source.text).flatMap((entry) => sentences(entry.body).filter((sentence) => !IF_RE.test(sentence) && !PAST_RE.test(sentence))
    .flatMap((sentence) => clauses(sentence).flatMap((said): DatedWork[] => {
      const day = DATE_RE.exec(said)?.[0];
      const person = entry.speaker && /我(?!们)|\bi\b/iu.test(said) ? entry.speaker : [...people].find((name) => said.startsWith(name));
      const range = day && person ? dayRange(day, dateMeaning(said, sentence, day), base) : undefined;
      return day && person && range ? [{ source: source.name, line: entry.line, person, said, day, range }] : [];
    })));
}

/** 两处都说到的那件东西：最长的一段相同的话。只有“完成”“需要”这类词相同的，看不出是一件事。 */
function sharedMatter(left: string, right: string): string | undefined {
  const [a, b] = [left.toLowerCase(), right.toLowerCase()];
  for (let length = Math.min(a.length, b.length, MAX_QUOTE_CHARS); length >= 2; length -= 1) {
    for (let start = a.length - length; start >= 0; start -= 1) {
      const run = a.slice(start, start + length);
      if (/^\p{Script=Han}+$/u.test(run) && b.includes(run) && !FUNCTION_WORDS.has(run)) return run.replace(/^[把将](?=..)/u, '');
    }
  }
  const words = new Set(b.match(/\b[a-z]{5,}\b/gu));
  return a.match(/\b[a-z]{5,}\b/gu)?.filter((word) => words.has(word) && !FUNCTION_WORDS.has(word)).sort((one, other) => other.length - one.length)[0];
}

const withoutDay = ({ said, day, person }: DatedWork): string => said.replace(day, ' ').replace(person, ' ');

/** 同一个人的同一件事在两份材料里各有日子：对不对得上由这里算好，不留给模型去数周几。 */
function sameWorkNotes(copy: NoteCopy, source: SourceText, others: readonly SourceText[]): DraftNote[] {
  const people = new Set([source, ...others].flatMap(({ text }) => parseLines(text).flatMap(({ speaker }) => speaker ?? [])));
  const elsewhere = others.flatMap((other) => datedWork(other, people));
  return datedWork(source, people).flatMap((here) => elsewhere.filter(({ person }) => person === here.person).flatMap((there): DraftNote[] => {
    const word = sharedMatter(withoutDay(here), withoutDay(there));
    return word ? [{ kind: 'same_work', line: here.line, text: copy.sameWork(here, there, word, daysOverlap(here.range, there.range)) }] : [];
  }));
}

function dateNotes(copy: NoteCopy, lines: readonly SourceLine[]): DraftNote[] {
  return lines.flatMap((entry) => sentences(entry.body).flatMap((sentence) => clauses(sentence).flatMap((clause): DraftNote[] => {
    const day = DATE_RE.exec(clause)?.[0];
    const meaning = day ? dateMeaning(clause, sentence, day) : null;
    return meaning ? [{ kind: 'date', line: entry.line, text: copy.date(quote(clause), meaning) }] : [];
  })));
}

/** 每一截写了日子、又算得出是哪天的话。已经过去的安排不算。 */
function datedClauses(text: string, base: number) {
  return parseLines(text).flatMap((entry) => sentences(entry.body).flatMap((sentence) => clauses(sentence)
    .filter((said) => !PAST_RE.test(said)).flatMap((said) => {
      const day = DATE_RE.exec(said)?.[0];
      const range = day ? dayRange(day, null, base) : undefined;
      return day && range ? [{ entry, sentence, said, day, on: range.from, isWeekday: range.resolved !== undefined }] : [];
    })));
}

/** 会上说“周二”，纪要要写日期；让模型自己数，会数错一天（zh/r43-meeting-control 把周二写成 12-16）。 */
function calendarNotes(copy: NoteCopy, source: SourceText): DraftNote[] {
  const base = documentDay(source.text);
  if (base === undefined) return [];
  const days = new Map(datedClauses(source.text, base).map(({ day, on, isWeekday }) => [day, copy.oneDay(day, on, isWeekday)]));
  if (days.size === 0) return [];
  const line = source.text.split(/\r?\n/).findIndex((raw) => raw.trim()) + 1;
  return [{ kind: 'calendar', line, text: copy.calendar(base, [...days.values()].slice(0, MAX_CALENDAR_DAYS)), calendar: { base, misnamed: misnamedDays(source.text, base) } }];
}

/**
 * 材料写的是“周一”做，没有“前”；成品写成“周一前”，就把日子提早了。只给收尾核对用，不写进读取结果：多数时候不会写错。
 * 哪份材料里给这一天带过“前”“最晚”这类词，这一天就不算。
 */
export function exactDayNotes(source: SourceText, sources: readonly SourceText[]): SourceNote[] {
  const own = documentDay(source.text);
  if (own === undefined || source.text.length > MAX_SOURCE_CHARS) return [];
  const dated = (text: string, base: number) => datedClauses(text, base)
    .map((one) => ({ ...one, exact: dateMeaning(one.said, one.sentence, one.day) === null && !IF_RE.test(one.sentence) }));
  // 另一份材料没写自己是哪天的，就借这一份的日期认它的“12 月 15 日前”，宁可少核一天。
  const limited = new Set(sources.flatMap(({ text }) => dated(text, documentDay(text) ?? own)).filter(({ exact }) => !exact).map(({ on }) => on));
  const here = dated(source.text, own);
  const copy = copyFor(source.text);
  const days = new Set(here.filter(({ exact, on }) => exact && !limited.has(on)).map(({ on }) => on));
  return [...days].map((on): SourceNote => {
    const that = here.filter((one) => one.on === on);
    const [{ entry, said, day }] = that;
    return {
      kind: 'exact_day', source: source.name, line: entry.line, original: entry.body, speaker: entry.speaker,
      text: copy.exactDay(speakerTag(entry), quote(said), day),
      nearby: [...that, ...here.filter((one) => one.on !== on)].map((one) => `${one.entry.speaker ? `${one.entry.speaker}：` : ''}${one.said}`),
      exactDay: { written: day, date: isoDay(on), count: that.length },
    };
  });
}

function statusNotes(copy: NoteCopy, lines: readonly SourceLine[], others: readonly SourceText[]): DraftNote[] {
  const failure = others.flatMap((other) => parseLines(other.text).flatMap((entry) =>
    sentences(entry.body).filter((sentence) => FAILED_RE.test(sentence) && !IF_RE.test(sentence))
      .map((sentence) => ({ name: other.name, line: entry.line, sentence, word: '' })))).at(0);
  // 同一份材料里也写着失败：分不清说的是不是同一批，这一类整个不写。
  if (lines.some((entry) => sentences(entry.body).some((sentence) => FAILED_RE.test(sentence) && !IF_RE.test(sentence)))) return [];
  const retested = [...lines, ...others.flatMap(({ text }) => parseLines(text))].some(({ body }) => RETEST_RE.test(body));
  return lines.flatMap((entry) => sentences(entry.body).flatMap((sentence): DraftNote[] => {
    if (!NOT_DONE_RE.test(sentence) || FAILED_RE.test(sentence)) return [];
    const clause = clauses(sentence).find((part) => NOT_DONE_RE.test(part)) ?? sentence;
    const untested = !retested && /测|\btest/iu.test(clause);
    return [{
      kind: 'not_done', line: entry.line, untested,
      text: copy.notDone(quote(clause), untested) + (failure ? copy.failedElsewhere(failure, quote(failure.sentence)) : ''),
      alsoTrue: failure && `${failure.name} 第 ${failure.line} 行${quote(failure.sentence)}确实没成功。写有东西失败、读不出来，没有说就是上面这几条的，都对；失败和这几条并列写成两件事，也对。`,
    }];
  }));
}

function missingTimeNotes(copy: NoteCopy, lines: readonly SourceLine[], sources: readonly SourceText[]): DraftNote[] {
  return lines.flatMap((entry, index) => sentences(entry.body).flatMap((sentence): DraftNote[] => {
    if (DATE_RE.test(sentence)) return [];
    if (POSTPONE_RE.test(sentence)) return [{ kind: 'no_new_date', line: entry.line, text: copy.noNewDate(quote(sentence)) }];
    const task = clauses(sentence).find((part) => TAKES_TASK_RE.test(part));
    if (!task || IF_RE.test(sentence) || EVENT_RE.test(sentence) || PREREQUISITE_RE.test(sentence)) return [];
    // 别处给这件事写了日期，就不是没给时间。“培训我来安排”说的是培训，取认领的话前面那截。
    if (datedMention([task.slice(0, TAKES_TASK_RE.exec(task)?.index) || task], sources)) return [];
    const previous = BACK_REFERENCE_RE.test(task) ? lines[index - 1] : undefined;
    return [{ kind: FOLLOW_UP_RE.test(task) ? 'follow_up' : 'no_time', line: entry.line, text: copy.noTime(quote(task), previous && quote(previous.body)) }];
  }));
}

type DraftNote = Pick<SourceNote, 'kind' | 'line' | 'text' | 'pair' | 'matter' | 'nearby' | 'scope' | 'calendar' | 'untested' | 'followers' | 'alsoTrue'>;

interface NoteCopy {
  agreement(who: string, word: string, previous: string, said: string, name: string, conditional: boolean): string;
  proposal(said: string, who: string, name: string, agreedElsewhere?: number): string;
  arrangement(said: string): string;
  prerequisite(said: string, step: string, alsoFor: ReadonlyArray<{ line: number; said: string }>): string;
  eventTiming(said: string): string;
  undated(said: string, date: string): string;
  lookAlike(conditional: string, mention: OtherMention, said: string): string;
  date(said: string, meaning: DateMeaning): string;
  followers(problem: string, taken: readonly string[]): string;
  oneDay(written: string, day: number, isWeekday: boolean): string;
  calendar(base: number, days: readonly string[]): string;
  sameWork(here: DatedWork, there: DatedWork, word: string, fits: boolean): string;
  settled(said: string, who: string, line: number, answer: string): string;
  notDone(said: string, untested: boolean): string;
  failedElsewhere(mention: OtherMention, said: string): string;
  noTime(said: string, about?: string): string;
  noNewDate(said: string): string;
  exactDay(who: string, said: string, day: string): string;
}

const ZH_COPY: NoteCopy = {
  agreement: (who, word, previous, said, name, conditional) =>
    `${who} 说的“${word}”接的是上一句，${previous} ${said}。${name}同意的只有这一句${conditional ? '，连同里面的条件' : ''}；更早说的事，${name}没有在这里表态。`,
  proposal: (said, who, name, agreedElsewhere) => `${said}是 ${who} 提出来的，紧接着没有人表态。写成“${name}提出”，它不是决定，也不是共识。${agreedElsewhere ? `${name}在第 ${agreedElsewhere} 行表示同意，那是同意别人的话，和这一条无关。` : ''}`,
  arrangement: (said) => `${said}是有条件的安排：条件发生了才这样做，现在还没有定。每次提到都把条件一起写上。`,
  prerequisite: (said, step, alsoFor) => `${said}：这里写的是${step}这一步的前置条件。${alsoFor.map((other) => `第 ${other.line} 行${other.said}也用到它们。`).join('')}除此以外，这份材料没有说它们管别的步骤。`,
  eventTiming: (said) => `${said}：时间跟着前面那件事走，这就是材料给的时间，照原话写全。`,
  undated: (said, date) => `${said}：这一句没有给这件事日期。同一行的${date}是另一件事的日期，不能写成这件事的日子。`,
  lookAlike: (conditional, mention, said) => `${conditional}和 ${mention.name} 第 ${mention.line} 行${said}都说到“${mention.word}”，材料没说是不是同一件事。前一处有条件、没有后一处的日期，后一处有日期、没有这个条件：两处分开写，日期和条件都不互相借，也不说那天要等条件满足。`,
  date: (said, meaning) => `${said}：${{
    inclusive: '当天也算在内，英文写 by 或 no later than',
    before: '不含当天，英文写 before',
    earliest: '是最早那天，英文写 not until',
    tentative: '还没定死，每次提到都带“暂定”，英文写 tentatively',
  }[meaning]}。`,
  followers: (problem, taken) => `${problem}这样没解决的问题，${taken.length > 0 ? `说了要跟进的只有 ${taken.join('、')}，别的都` : '这份记录里'}没有人说由谁跟进。没人认下来的，跟进人写“未指定”，并列进待定；提过它的人、领了相关待办的人，都不算它的跟进人。`,
  oneDay: (written, day, isWeekday) => `“${written}”是${isWeekday ? ` ${isoDay(day)}` : weekdayName(day, 'zh')}`,
  calendar: (base, days) => `材料的日期是 ${isoDay(base)}（${weekdayName(base, 'zh')}）。按它算，${days.join('，')}。周几和日期要写在一起就照这里，不要自己数。`,
  sameWork: (here, there, word, fits) => `${quote(here.said)}和 ${there.source} 第 ${there.line} 行${quote(there.said)}都是${here.person}的事，都说到“${word}”。${
    [here, there].map(({ day, range }) => (range.resolved ? `按材料上的日期算，“${day}”是 ${range.resolved}。` : '')).join('')}${
    fits ? '两处对得上，不是冲突。' : '没有哪一天能同时满足这两处。说的是同一项工作，就是日期冲突：文件和回复都写明两处对不上，两处原话都列出来。'}`,
  settled: (said, who, line, answer) => `${said}说的是开会当场要定的事，不是会后的待办。${who}在第 ${line} 行接着定了：${answer}。照定下来的结果写，不要再写成要定、还没定。`,
  notDone: (said, untested) => `${said}是还没做，这份材料没有说它失败或有问题。写成“还没测/还没做”，下一步是把它做完，不是查原因。${untested ? '没测过的不叫“复测”，英文写 not yet tested，不写 retest。' : ''}`,
  failedElsewhere: (mention, said) => `说没成功的是 ${mention.name} 第 ${mention.line} 行${said}，材料没说和这里是不是同一批。`,
  noTime: (said, about) => `${said}${about ? `（说的是${about}）` : ''}没有写时间。别处也没写的话，文件和回复都要说没给时间。`,
  exactDay: (who, said, day) => `${who} 说的是${said}，日子就是“${day}”那天，没有“前”`,
  noNewDate: (said) => `${said}没有给新日期。别处也没写的话，文件和回复都要说没给。`,
};

const EN_COPY: NoteCopy = {
  agreement: (who, word, previous, said, name, conditional) =>
    `The "${word}" from ${who} answers the line right before it, ${previous} ${said}. ${name} agreed to that line only${conditional ? ', including its condition' : ''}; ${name} did not respond here to anything said earlier.`,
  proposal: (said, who, name, agreedElsewhere) => `${said} was put forward by ${who}, and nobody responded to it right after. Write "${name} proposed"; it is not a decision or a consensus.${agreedElsewhere ? ` ${name} agrees on line ${agreedElsewhere}, but to what someone else said, not to this.` : ''}`,
  arrangement: (said) => `${said} is a conditional arrangement: it happens only if the condition does, and it is not settled yet. Give the condition every time you mention it.`,
  prerequisite: (said, step, alsoFor) => `${said}: these are prerequisites for ${step}.${alsoFor.map((other) => ` Line ${other.line} relies on them too: ${other.said}.`).join('')} Apart from that, this source does not tie them to any other step.`,
  eventTiming: (said) => `${said}: the timing follows that event, and that is the timing the source gives. Write it in full.`,
  undated: (said, date) => `${said}: this sentence gives it no date. ${date} on the same line is the date of something else; do not write it as the day this happens.`,
  lookAlike: (conditional, mention, said) => `${conditional} and ${mention.name} line ${mention.line}, ${said}, both mention "${mention.word}"; the sources do not say whether they are the same thing. The first has the condition but not that date, the second has the date but not that condition: keep them apart, lend neither one the other's date or condition, and do not say that day waits for the condition.`,
  date: (said, meaning) => `${said}: ${{
    inclusive: 'that day still counts, so write "by" or "no later than"',
    before: 'that day does not count, so write "before"',
    earliest: 'that is the earliest day, so write "not until"',
    tentative: 'not final, so write "tentatively" every time you mention it',
  }[meaning]}.`,
  followers: (problem, taken) => `${problem} is an open problem. ${taken.length > 0 ? `The only follow-up anyone took on is ${taken.join(', ')}; for the rest` : 'In this record'} nobody says who follows up. Where nobody took it on, write "not assigned" as the follow-up owner and list it as pending; raising it, or taking a related task, does not make someone its follow-up owner.`,
  oneDay: (written, day, isWeekday) => `"${written}" is ${isWeekday ? isoDay(day) : weekdayName(day, 'en')}`,
  calendar: (base, days) => `the source is dated ${isoDay(base)} (${weekdayName(base, 'en')}). Counting from it, ${days.join(', ')}. When you write a weekday together with a date, take it from here; do not count it yourself.`,
  sameWork: (here, there, word, fits) => `${quote(here.said)} and ${there.source} line ${there.line}, ${quote(there.said)}, are both about ${here.person} and mention "${word}".${
    [here, there].map(({ day, range }) => (range.resolved ? ` Counting from the date on the source, "${day}" is ${range.resolved}.` : '')).join('')} ${
    fits ? 'The two fit together; this is not a conflict.' : 'No single day satisfies both. If they are the same work, this is a date conflict: say in the file and in the reply that the two do not match, and quote both.'}`,
  settled: (said, who, line, answer) => `${said} was to be settled in that meeting; it is not work left for later. ${who} settled it in line ${line}: ${answer}. Write the outcome, and do not list it as still to be decided.`,
  notDone: (said, untested) => `${said} has not been done yet; this source does not say it failed or has a problem. The next step is to do it, not to find a cause.${untested ? ' What has not been tested is "not yet tested", never a "retest".' : ''}`,
  failedElsewhere: (mention, said) => ` What did not work is in ${mention.name} line ${mention.line}, ${said}; the sources do not say whether it is the same set.`,
  noTime: (said, about) => `${said}${about ? ` (about ${about})` : ''} gives no time. If no other place gives one either, say so in the file and in the reply.`,
  exactDay: (who, said, day) => `${who} said ${said}; the day is ${day} itself, not before it.`,
  noNewDate: (said) => `${said} gives no new date. If no other place gives one either, say so in the file and in the reply.`,
};

const copyFor = (text: string): NoteCopy => (/\p{Script=Han}/u.test(text) ? ZH_COPY : EN_COPY);

function capByKind(notes: readonly DraftNote[]): DraftNote[] {
  const used = new Map<SourceNoteKind, number>();
  return notes.filter((note) => {
    const count = used.get(note.kind) ?? 0;
    used.set(note.kind, count + 1);
    return count < MAX_NOTES_PER_KIND;
  }).slice(0, MAX_NOTES_PER_SOURCE);
}

/**
 * 算出一份材料里容易看错的地方。others 是同一轮里已经读过的其他材料，
 * 用来指出两份材料叫法相近、但没说是同一件的事。
 */
export function buildSourceReadingNotes(source: SourceText, others: readonly SourceText[] = []): SourceNote[] {
  if (source.text.length > MAX_SOURCE_CHARS) return [];
  const comparable = others.filter((other) => other.name !== source.name && other.text.length <= MAX_SOURCE_CHARS);
  const copy = copyFor(source.text);
  const lines = parseLines(source.text);
  return capByKind([
    ...calendarNotes(copy, source),
    ...agreementNotes(copy, lines),
    ...settledNotes(copy, lines),
    ...followerNotes(copy, lines),
    ...conditionNotes(copy, lines, comparable),
    ...dateNotes(copy, lines),
    ...sameWorkNotes(copy, source, comparable),
    ...statusNotes(copy, lines, comparable),
    ...missingTimeNotes(copy, lines, [source, ...comparable]),
  ].sort((left, right) => left.line - right.line)).map((note) => {
    const from = lines.find((entry) => entry.line === note.line);
    return { ...note, source: source.name, original: from?.body ?? '', speaker: from?.speaker };
  });
}
