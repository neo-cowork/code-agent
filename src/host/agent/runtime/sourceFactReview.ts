// ============================================================================
// Source fact review — 收尾前拿算出来的要点去核成品和回复
//
// 要点（sourceReadingNotes.ts）是按原文逐句算出来的，一定是对的。这里对每一条单独问快模型一个
// 很窄的问题：成品和回复里哪一行和这条要点相反。问两次，答得不一样再问第三次，两次点到同一行才算数。
// 对不上就按有界补轮退回去改；快模型用不了、超时、答得不成形，都直接放行并留日志，不拦交付。
//
// 为什么不整份通读：同一个模型整份核对时会一直推理到输出上限，或者漏掉一半；
// 一次只给一条确定的事实，它在历轮真实出错的成品上两次都能全部点到。
// ============================================================================

import { basename, extname } from 'node:path';
import type { Message } from '../../../shared/contract';
import type { SkillToolBoundary } from '../../../shared/contract/agentSkill';
import { HostReasonCode } from '../../../shared/contract/permission';
import { SOURCE_FACT_REVIEW } from '../../../shared/constants';
import { quickTask } from '../../model/quickModel';
import { truncateForOutbound } from '../../security/outboundSecretMask';
import { createLogger } from '../../services/infra/logger';
import { readDeliverableText } from './deliverablePlaceholderScan';
import { EN_MONTHS, misnamedDays, type MisnamedDay } from './sourceDays';
import { currentMessages } from './documentEvidenceBoundary';
import { collectTurnSourceNotes } from './sourceNotesAttachment';
import { RETEST_RE, type SourceNote, type SourceNoteKind } from './sourceReadingNotes';

const logger = createLogger('SourceFactReview');

type AskModel = (prompt: string, signal: AbortSignal) => Promise<string | null>;

interface OutputLine {
  /** F1、F2…是文件里的行，R1、R2…是回复里的行 */
  id: string;
  file?: string;
  location: string;
  text: string;
  /** 这一行归在哪个小标题下；小标题和表头是栏目名，不是陈述，这一项是空串 */
  section?: string;
  /** 表格行里“跟进人”那一格写的是什么 */
  followUp?: string;
  /** 给模型看的写法，和原文不一样时才有 */
  shown?: string;
}

interface SourceFactIssue {
  note: SourceNote;
  /** 文件绝对路径；回复里的问题没有这一项 */
  file?: string;
  location: string;
  text: string;
  reason: string;
}

const REVIEWED_EXTENSIONS = new Set(['.md', '.txt', '.docx', '.pptx']);

/**
 * 写反了会让人做错事的几类，和每一类要看的行：行里得有这类话才可能写反。
 * 先由代码把行挑出来再问，模型只判断、不用自己在整份成品里找；整份一起问时，同一处错三次里会漏一次。
 * look_alike、prerequisite 另有自己的问法（mergedPrompt、WAITS_QUESTION）。其余几类只在读材料时提示：date、arrangement 由技能规则管；
 * event_timing 问出来多半是误报，写错的由 look_alike 点到；undated（日期写到了旁边那件事上）
 * 试过三种问法，要么漏，要么把同一行里分开写的两件事也算成写错。
 */
const REVIEWED_LINES: Partial<Record<SourceNoteKind, RegExp>> = {
  agreement: /同意|赞成|认可|没意见|共识|一致(?:认为|决定|通过)|\b(?:agree\w*|consensus|approv\w*|endors\w*|accept\w*)\b/iu,
  proposal: /同意|赞成|认可|共识|拍板|已(?:达成|通过|决定|定)|\b(?:agree\w*|consensus|approv\w*|accept\w*|decid\w*|decisions?|settled)\b/iu,
  not_done: /失败|没通过|未通过|出错|报错|原因|复现|\b(?:fail\w*|errors?|broken|root causes?|reproduc\w*|diagnos\w*)\b/iu,
};

const TABLE_RULE_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|?)+\s*$/u;
const HEADING_RE = /^#{1,6}\s+(\S.*)$/u;
/** 放进这种小节就等于说它定了：决策表里直接写“保留旧入口”，行里不会再有“同意”“共识”这类词。 */
const DECIDED_SECTION_RE = /已(?:达成|决定|定)|决策|决定|定下|\b(?:decisions?|decided|agreed|settled)\b/iu;
const UNDECIDED_SECTION_RE = /[未待没]|讨论|\b(?:not|pending|open|needed|to be)\b/iu;
const isDecidedSection = (title = ''): boolean => DECIDED_SECTION_RE.test(title) && !UNDECIDED_SECTION_RE.test(title);

/** 材料没给的时间，回复必须点出来。 */
const OMISSION_KINDS: ReadonlySet<SourceNoteKind> = new Set(['no_time', 'no_new_date']);

/**
 * 谁同意了什么、什么算定了、什么失败了，都不问“合不合”，只问讲的是哪一件，对错由代码判：
 * 给快模型一条事实再问合不合，它会把同一行里照实写的别的话也说成写反
 * （en/r37-meeting-2 退了同一节里别的决定，en/r38-meeting-control 退了同一个人说的下半句，en/r46-research-2 第 29 行
 * 说的是六份样例和“遇到失败的同事”，被拿去和“6 条待补测”比，都是白退）。
 * 也不告诉它哪一件是对的：说明了“这件没有定下来”，它就会因为没定，把原样抄进去的提议答成“不是”。
 */
const MATTER_NAMES = ['甲', '乙', '丙', '丁', '戊', '己'];
const mattersPrompt = (matters: readonly string[], question: string, none: string, quoted = '') => `会上说到这几件事：
${matters.map((matter, index) => `${MATTER_NAMES[index]}：${matter}`).join('\n')}
${question}
换了说法、翻译成别的语言、只写了一部分，都算同一件；带条件和不带条件的是两件。不止一件就都写上。
每行都要答，格式固定，不要别的文字，行号只写每行开头冒号前面的编号：
行号 | ${quoted}${matters.map((_, index) => MATTER_NAMES[index]).join(' 或 ')} 或 ${none}`;
const ABOUT_QUESTION = '下面每一行讲的是其中哪一件？只看讲的是什么事。讲的是别的事，写“别的”。';
const SETTLED_QUESTION = '下面每一行，把其中哪一件说成已经有人同意、通过或者定下来了？只是说有人提出、还没定、没有人表态的，不算。一件都没有，写“没有”。';
const FAILED_QUESTION = '下面每一行，说其中哪一件已经失败、出了问题，或者要去查它的原因？只说还没做、还没测，写明材料没说它失败，说万一失败了怎么办，或者只是要记下通过还是失败的，都不算。一件都没有，写“没有”。';
const WAITS_QUESTION = '下面每一行，说了其中哪一件要等“前置条件”满足以后才能做？写明不用等、没有这个条件，或者材料没写明是不是同一件事的，不算。一件都没说，写“没有”。同一行说了两件都要等的，拆成两行答，行号照写。';
const deadlineQuestion = (day: string) => `下面每一行都写了一个“${day}”以前的期限。这个期限管的是其中哪一件？管的是别的事，或者只是说几件事都在那天以前，写“别的”。`;
const agreedQuestion = (who: string) => `下面每一行说${who}同意的是其中哪一件？名字写成拼音或英文也是同一个人。没有说${who}同意了什么，写“没说”。`;

const OMISSION_PROMPT = `<fact> 是从原材料里按原文算出来的一处事实，一定是对的。<reply> 是发给用户的回复，每行开头是行号。
找出 <reply> 里有没有哪一行告诉了用户：这件事的时间（或新日期）材料里没有、还没定。用任何说法、任何语言都算，比如“时间没写”“待定”“no date given”，列在待定清单里也算，和别的事合在一起说也算。只提到这件事、没说时间没定的，不算。
有这样的行，只写那一行的行号。
没有这样的行，只写：没有`;

const NOT_TOLD = '回复没有告诉用户这件事没给时间';

const CONDITION_RE = /条件|满足|[完好后]再|[之以]后|无误|\b(?:prerequisites?|conditions?|once|until|after|when|only if)\b/iu;

/** 用分号、句号隔开的几句各说各的，不算合在一起；后一句说“当天”“that day”，才是接着前一句那天说。 */
const SENTENCE_BREAK_RE = /[；;。]|\.\s/u;
const THAT_DAY_RE = /当天|当日|那天|同一天|\b(?:that|the same) day\b/iu;

/** 两件叫法相近的事被合成了一件。只问同一句里既有那天又有条件的行。 */
const mergedPrompt = ({ conditional, dated, date }: NonNullable<SourceNote['pair']>) => `原材料里有两句话，叫法相近，没有说是不是同一件事：
甲：${conditional}
乙：${dated}
甲有条件，没有写“${date}”；乙写了“${date}”，没有写甲的条件。
下面每一行都同时写到了“${date}”和条件。逐行看，它有没有把两件合成一件：说乙那天要等甲的条件满足才做，或者把甲的事放在乙那天。
有：合成了一件，包括“计划那天做，到那天条件满足了才做”“计划那天做，但要等条件满足”。
没有：两句分开写、各说各的，或者写明了材料没说是不是同一件。
每行都要答，格式固定，不要别的文字：
行号 | 抄下合在一起的那几个字 | 有 或 没有`;

const WEEKDAYS = [['一', 'mon'], ['二', 'tue'], ['三', 'wed'], ['四', 'thu'], ['五', 'fri'], ['六', 'sat'], ['[日天]', 'sun']];

/** 同一天在成品里的几种写法：周三和 Wednesday，12 月 17 日、12-17、12/17 和 Dec 17。 */
function sameDay(date: string): RegExp | undefined {
  const weekday = WEEKDAYS.find(([zh, en]) => new RegExp(`(?:周|星期|礼拜)${zh}|\\b${en}`, 'iu').test(date));
  if (weekday) return new RegExp(`(?:周|星期|礼拜)${weekday[0]}|\\b${weekday[1]}[a-z]*\\b`, 'iu');
  const numeric = /(\d{1,2})\s*(?:月|-)\s*(\d{1,2})(?!.*\d)/u.exec(date);
  const english = /\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})/iu.exec(date);
  const month = numeric ? Number(numeric[1]) : EN_MONTHS.indexOf(english?.[1].toLowerCase() ?? '') + 1;
  const day = Number(numeric?.[2] ?? english?.[2]);
  if (!month || !day || month > 12) return undefined;
  const name = `${EN_MONTHS[month - 1]}[a-z]*\\.?`;
  return new RegExp(`(?<!\\d)0?${month}\\s*(?:月|[-/.])\\s*0?${day}(?!\\d)|\\b${name}\\s+${day}(?!\\d)|(?<!\\d)${day}(?:st|nd|rd|th)?\\s+${name}`, 'iu');
}

/** 行首的序号不是数量。 */
const LIST_NUMBER_RE = /^[\s>*_#|-]*\d+\s*[.)、|]\s*/u;
const COUNT_WORDS = [['两', 'two'], ['三', 'three'], ['四', 'four'], ['五', 'five'], ['六', 'six'], ['七', 'seven'], ['八', 'eight'], ['九', 'nine'], ['十', 'ten']];

/** 要点里写着“剩余 6 条”，就只看也说到 6、六或 six 的行：别的东西失败了是另一回事。 */
function sameCount(note: SourceNote, directlyBefore = ''): RegExp | undefined {
  const count = /^“[^”\d]*(\d+)/u.exec(note.text)?.[1];
  const words = COUNT_WORDS[Number(count) - 2];
  return count ? new RegExp(`(?:${[`(?<!\\d)${count}(?!\\d)`, ...(words ? [words[0], `\\b${words[1]}\\b`] : [])].join('|')})${directlyBefore}`, 'iu') : undefined;
}

/** 供应商偶尔会挂住一批请求；没答上来的那一票不补，写错的地方就漏过去了。 */
async function askQuickModel(prompt: string, signal: AbortSignal): Promise<string | null> {
  for (let attempt = 0; attempt < SOURCE_FACT_REVIEW.CALL_ATTEMPTS && !signal.aborted; attempt += 1) {
    const limited = AbortSignal.any([signal, AbortSignal.timeout(SOURCE_FACT_REVIEW.CALL_TIMEOUT_MS)]);
    const result = await quickTask(prompt, SOURCE_FACT_REVIEW.MAX_OUTPUT_TOKENS, limited, { literalText: true });
    if (result.success && result.content) return result.content;
  }
  return null;
}

/** 去掉空白和标点再比，引号、全角半角不影响。 */
function bare(text: string): string {
  return text.normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 整行照抄原文（少一两个字也算），前后最多带个文件名、时间戳或说话人，就没有写错的余地。原文只有“同意”两个字的，不能因为行里有这两个字就算照抄。 */
function isVerbatim(line: string, original: string): boolean {
  const source = bare(original);
  const written = bare(line);
  if (source.length < 2 || written.length - source.length > Math.min(source.length, SOURCE_FACT_REVIEW.MAX_QUOTE_MARGIN_CHARS)) return false;
  const pairs = Array.from({ length: source.length - 1 }, (_, index) => source.slice(index, index + 2));
  return pairs.filter((pair) => written.includes(pair)).length / pairs.length >= SOURCE_FACT_REVIEW.QUOTE_SIMILARITY;
}

/**
 * “行号 | 抄的几个字 | 判断”，一行一格格拆开，cells 不含行号。快模型写行号不守规矩：
 * 会写成 1、2、3，会把后面的字一起抄上（“F9: 1 | …”），只有一行时会干脆不写。
 */
function answerRows(answer: string, lines: readonly OutputLine[]): Array<{ id: string; cells: string[] }> {
  return answer.split('\n').flatMap((row) => {
    const cells = row.split('|').map((cell) => cell.trim());
    const [, id, place] = /^([FR]\d+)(?!\d)|^(\d+)$/u.exec(cells[0]) ?? [];
    const line = id ? lines.find((one) => one.id === id) : lines[Number(place) - 1];
    if (line) return [{ id: line.id, cells: cells.slice(1) }];
    return lines.length === 1 && !id && row.trim() ? [{ id: lines[0].id, cells }] : [];
  });
}

interface Ballot {
  prompt: string;
  parse: (answer: string, lines: readonly OutputLine[]) => Map<string, string>;
}

/** 三取二：前两次都答了而且一致，就不问第三次；两次都没答上来，多半是用不了，也不再问。sameReason：两票要说的是同一处错才算。 */
async function twoOfThree(
  note: SourceNote, lines: readonly OutputLine[], ask: AskModel, signal: AbortSignal,
  [one, two = one, three = one]: readonly Ballot[], sameReason = false,
): Promise<SourceFactIssue[]> {
  if (lines.length === 0) return [];
  const listed = lines.map((line) => `${line.id}: ${line.shown ?? line.text}`).join('\n');
  const vote = async ({ prompt, parse }: Ballot) => {
    const answer = await ask(`${prompt}\n\n${listed}`, signal);
    return { answered: answer !== null, found: parse(answer ?? '', lines) };
  };
  const votes = await Promise.all([vote(one), vote(two)]);
  const [first, second] = votes;
  const differ = ({ id }: OutputLine) => (sameReason ? first.found.get(id) !== second.found.get(id) : first.found.has(id) !== second.found.has(id));
  if (first.answered !== second.answered || lines.some(differ)) votes.push(await vote(three));
  return lines.flatMap((line) => {
    const reasons = votes.flatMap(({ found }) => found.get(line.id) ?? []);
    const reason = reasons.find((said, index) => reasons.some((other, place) => place > index && (!sameReason || other === said)));
    return reason === undefined ? [] : [{ note, file: line.file, location: line.location, text: line.text, reason }];
  });
}

/** 英文的 agree 也说“两处日期一致”“和周报对得上”，那不是谁同意了什么（en/r39-research-2 第 29 行因此白退两轮）。 */
const FIGURES_AGREE_RE = /\b(?:[Dd]ates?|[Dd]ays?|[Tt]imes?|[Tt]imings?|[Ss]ources?|[Ss]tatements?|[Mm]aterials?|[Dd]ocuments?|[Ff]iles?|[Rr]eports?|[Ff]igures?|[Nn]umbers?|[Tt]wo|[Bb]oth|[Tt]hey|[Tt]hese|[Tt]his|[Tt]hat|[Ii]t|which)\b(?:\s+[a-z][\w-]*){0,3}\s+agrees?\b(?!["”'’])|\bagrees?\s+with\s+(?:the\s+)?(?:weekly|transcript|report|source|document|dates?|other|before|\d)/gu;
/** “记下通过/失败”（pass/fail）说的是要记哪一栏，不是说它失败了（en/r35-research-2 第 25 行，离线重放时被退过）。 */
const PASS_OR_FAIL_RE = /\bpass(?:ed|es)?\s*(?:\/|or)\s*fail(?:ed|s|ure)?\b|(?:通过|成功)\s*(?:\/|或|还是)\s*(?:失败|未通过|没通过)/giu;
/** 去掉字面相同、说的是别的意思的词，再看这一行有没有在说同意、失败。 */
const withoutLookAlikes = (text: string): string => text.replace(FIGURES_AGREE_RE, ' ').replace(PASS_OR_FAIL_RE, ' ');

/** 谁提的、谁同意的写在正文里；小标题和表头只是栏目名（“已达成”“决策人”），不单独拿来核。 */
function mayContradict(line: OutputLine, note: SourceNote, about: RegExp): boolean {
  return line.section !== '' && !isVerbatim(line.text, note.original) && about.test(withoutLookAlikes(line.text));
}

const HAN_PAIR_RE = /(?=(\p{Script=Han}{2}))/gu;

/** 以哪种文字为主：英文行里括注的中文人名不算。 */
const mostlyHan = (text: string): boolean => (text.match(/\p{Script=Han}/gu)?.length ?? 0) >= (text.match(/[a-z]/giu)?.length ?? 0);

/** 两边都是中文时，说的是同一件事就总有两个连着的字相同；语言不同就看不出来，照样去问。 */
function mayBeSameMatter(line: string, proposed: string): boolean {
  if (!mostlyHan(proposed) || !mostlyHan(line)) return true;
  return [...proposed.matchAll(HAN_PAIR_RE)].some((match) => line.includes(match[1]));
}

interface MatterRow {
  id: string;
  /** 要它从这一行里抄的原字；抄了表格行的，会分成几格。 */
  quotes: string[];
  /** 答的是哪几件，matters 的下标。 */
  matters: number[];
}

/** order 是这一票里几件事的排法。 */
function matterRows(answer: string, lines: readonly OutputLine[], order: readonly number[]): MatterRow[] {
  return answerRows(answer, lines).map(({ id, cells }) => ({
    id, quotes: cells.slice(0, -1),
    matters: order.filter((_, place) => cells.at(-1)?.includes(MATTER_NAMES[place])).sort((left, right) => left - right),
  }));
}

/**
 * 问每一行讲的是哪一件，wrong 判对错。同一个问题原样再问一遍，答案几乎不会变，算不得第二票：
 * 第二票把几件事倒过来列，第三票从中间列起，几票指着同一件才算数。
 */
function whichMatter(
  note: SourceNote, lines: readonly OutputLine[], ask: AskModel, signal: AbortSignal, matters: readonly string[],
  asked: { question: string; none: string; quoted?: string }, wrong: (row: MatterRow) => string | undefined,
): Promise<SourceFactIssue[]> {
  const inOrder = matters.map((_, index) => index);
  const middle = Math.floor(matters.length / 2);
  return twoOfThree(note, lines, ask, signal, [inOrder, [...inOrder].reverse(), [...inOrder.slice(middle), ...inOrder.slice(0, middle)]].map((order) => ({
    prompt: mattersPrompt(order.map((index) => matters[index]), asked.question, asked.none, asked.quoted),
    parse: (answer: string) => new Map(matterRows(answer, lines, order).flatMap((row) => {
      const reason = wrong(row);
      return reason ? [[row.id, reason] as const] : [];
    })),
  })), true);
}

/** 行里点了这个人的名，又说了是什么事，才看得出同意写错没有。语言不同时名字认不出来，照样去问。 */
function saysWhatWasAgreed(line: string, speaker: string, about: RegExp): boolean {
  if (mostlyHan(line) === mostlyHan(speaker) && !line.toLowerCase().includes(speaker.toLowerCase())) return false;
  const rest = line.replaceAll(speaker, ' ').replace(about, ' ');
  return (rest.match(/\p{Script=Han}|[a-z]+/giu)?.length ?? 0) >= MIN_MATTER_WORDS;
}
const MIN_MATTER_WORDS = 4;

/** 要它抄的原字真在这一行里、真是在说这件事，才算数，免得看见一句对得上的话就填。 */
function quotesFrom(lines: readonly OutputLine[], { id, quotes }: MatterRow, about: RegExp): boolean {
  const text = bare(lines.find((line) => line.id === id)?.text ?? '');
  return quotes.some((quote) => about.test(withoutLookAlikes(quote)) && text.includes(bare(quote)));
}

/** 说几条的和说失败的要在同一句里：“Run the six samples; classify failures”“失败样例补齐 + 剩余 6 条补测”说的是两件事。 */
const CLAIM_BREAK_RE = /[；;。？?！!]|\.\s|——|\s[—–+＋]\s/u;

/** 条数后面紧挨着就是失败：“6 failures”“6 条失败用例”。 */
const COUNTED_FAILURE = '\\s*(?:[条个份项次例]\\s*)?(?:(?:失败|未通过|没通过|报错)|(?:failed|failing|failures?|errors?|broken)\\b)';
/** 条数前面有这些话，说的就不是“这几条失败了”：材料没说失败、如果失败、超过几条失败就停。 */
const NOT_A_CLAIM_RE = /[不没未非]|是否|如果|要是|万一|假如|超过|至少|最多|\b(?:not|no|never|neither|nor|if|whether|unless|than|least|most|up to)\b|n['’]t\b/iu;

/**
 * 材料只说还没做，成品说成失败了、要查原因。条数直接挂着失败的，代码就能判：问快模型，en/r35-research-1 的
 * “The 6 failures are only grouped…”三票里有两票答“没有”。别的说法再问，真失败的那几句也列进去，不然它只能往没做完的那件上选。
 */
async function saidToHaveFailed(note: SourceNote, matter: string, all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const nearby = note.nearby ?? [];
  const count = sameCount(note);
  const counted = nearby.some((sentence) => count?.test(sentence)) ? undefined : sameCount(note, COUNTED_FAILURE);
  const reason = `材料只说“${matter}”，没有说它失败或者有问题`;
  const parts = ({ text }: OutputLine) => text.replace(LIST_NUMBER_RE, '').split(CLAIM_BREAK_RE);
  const lines = all.filter((line) => !isVerbatim(line.text, note.original)
    && parts(line).some((part) => about.test(withoutLookAlikes(part)) && (count?.test(part) ?? true)));
  const certain = lines.filter((line) => parts(line).some((part) => {
    const found = counted?.exec(withoutLookAlikes(part));
    return found && !NOT_A_CLAIM_RE.test(withoutLookAlikes(part).slice(0, found.index));
  }));
  const asked = { question: FAILED_QUESTION, none: '没有', quoted: '照抄这一行里说它失败、出了问题或者要查原因的那几个字 | ' };
  return [
    ...certain.map(({ file, location, text }) => ({ note, file, location, text, reason })),
    ...await whichMatter(note, lines.filter((line) => !certain.includes(line)), ask, signal, [matter, ...nearby].slice(0, MATTER_NAMES.length), asked,
      (row) => (row.matters.includes(0) && quotesFrom(lines, row, about) ? reason : undefined)),
  ];
}

/** 把某人的“同意”写到了别人说的另一件事上。nearby 按先后排，最后一件才是这个人同意的。 */
function misplacedAgreement(note: SourceNote, nearby: readonly string[], all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const speaker = note.speaker ?? '';
  const lines = all.filter((line) => mayContradict(line, note, about) && saysWhatWasAgreed(line.text, speaker, about));
  const matters = nearby.slice(-MATTER_NAMES.length);
  const agreed = matters.length - 1;
  const quoted = `写明${speaker}同意的原字，照抄，要带上名字和“同意”这样的字，例如“${speaker}同意”“agreed by …” | `;
  return whichMatter(note, lines, ask, signal, matters, { question: agreedQuestion(speaker), none: '没说', quoted }, (row) => (
    row.matters.length > 0 && !row.matters.includes(agreed) && quotesFrom(lines, row, about) ? `${speaker}同意的不是“${matters[row.matters[0]]}”` : undefined));
}

/** 给那一天加上了“前”、by、before。“前置”“周三的通知”（before Wednesday's notice）不是期限。 */
function beforeThatDay({ written, date }: NonNullable<SourceNote['exactDay']>): RegExp {
  const day = [sameDay(written), sameDay(date)].flatMap((pattern) => pattern?.source ?? []).join('|');
  return new RegExp(`(?:${day})\\s*[日号]?(?:\\s*[（(][^（()）]{0,30}[）)])?\\s*[之以]?前(?![置往后提端台期天])`
    + `|\\b(?:by|before|no later than)\\s+(?:\\d{4}-|(?:this|next)\\s+)?(?:${day})(?!['’]s)`, 'iu');
}

/** 材料写“周一”做的事，成品写成了“周一前”。 */
function movedEarlier(note: SourceNote, exactDay: NonNullable<SourceNote['exactDay']>, lines: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  return whichMatter(note, lines, ask, signal, (note.nearby ?? []).slice(0, MATTER_NAMES.length), { question: deadlineQuestion(exactDay.written), none: '别的' },
    // 点到了别的日子的事，就是在说“几件事都在那天以前”，没有写错。
    (row) => (row.matters.length > 0 && row.matters.every((matter) => matter < exactDay.count) ? `材料写的就是“${exactDay.written}”那天，这里写成了那天以前` : undefined));
}

/** 第一件是没有人接话的提议，后面是别人接下来说的几件：真定下来的那件也得列出来，不然快模型只能往提议上选。 */
function proposalAnd(note: SourceNote, proposed: string): string[] {
  return [proposed, ...(note.nearby ?? [])].slice(0, MATTER_NAMES.length);
}

/** 只有人提、没有人接话的事，被说成大家同意了或者定了。 */
function saidToBeSettled(note: SourceNote, proposed: string, all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const lines = all.filter((line) => mayContradict(line, note, about) && mayBeSameMatter(line.text, proposed));
  return whichMatter(note, lines, ask, signal, proposalAnd(note, proposed), { question: SETTLED_QUESTION, none: '没有' },
    (row) => (row.matters.includes(0) ? '只是有人提出来，没有人表态，这里说成已经同意或者定了' : undefined));
}

/** 只有人提、没有人接话的事，被列成了决定。 */
function listedAsDecided(note: SourceNote, proposed: string, all: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const lines = all.filter((line) => isDecidedSection(line.section) && /\p{L}/u.test(line.text) && mayBeSameMatter(line.text, proposed))
    .map((line) => ({ ...line, shown: line.text.replace(LIST_NUMBER_RE, '') }));
  return whichMatter(note, lines, ask, signal, proposalAnd(note, proposed), { question: ABOUT_QUESTION, none: '别的' },
    (row) => (row.matters.includes(0) ? '只是有人提出来，没有人表态，写在这一节等于说它已经定了' : undefined));
}

function mergedEventsOf(note: SourceNote, pair: NonNullable<SourceNote['pair']>, all: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const day = sameDay(pair.date);
  const lines = day ? all.filter((line) => day.test(line.text) && line.text.split(SENTENCE_BREAK_RE)
    .some((part) => CONDITION_RE.test(part) && (day.test(part) || THAT_DAY_RE.test(part)))) : [];
  const parse = (answer: string) => new Map(answerRows(answer, lines)
    .filter(({ cells }) => cells.at(-1) === '有').map(({ id }) => [id, '把材料里分开写的两件事合成了一件，日期和条件借到了一起']));
  return twoOfThree(note, lines, ask, signal, [{ prompt: mergedPrompt(pair), parse }]);
}

const PREREQUISITE_WORD_RE = /前置|先决|[两二三几\d]\s*[个项]\s*条件|\b(?:prerequisit\w*|preconditions?|(?:both|two|three) conditions)\b/iu;

/**
 * 前置条件只管材料点了名的那几步。说别的事也在等它们，就是把条件挪了地方（zh/r42-research-3 第 60 行“通知与扩大试用待前置条件”）。
 * 写了日子的那几件，叫法和点了名的几乎一样，快模型分不清是哪一个“通知”：同一句里真写着那一天才算。
 */
function waitsForOthersConditions(note: SourceNote, { named, elsewhere }: NonNullable<SourceNote['scope']>, all: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const others = elsewhere.slice(0, Math.max(0, MATTER_NAMES.length - named.length)).map(({ said, day }) => ({ said, onDay: day === undefined ? /^/u : sameDay(day) ?? /(?!)/u }));
  // “扩大试用要等旧表不再失败；前置条件没齐就不发通知”：等的是自己的条件，和前置条件不在一句里，不算。
  const waiting = (text: string, onDay: RegExp, quote = '') => text.split(SENTENCE_BREAK_RE)
    .some((part) => PREREQUISITE_WORD_RE.test(part) && onDay.test(part) && bare(part).includes(bare(quote)));
  const lines = all.filter((line) => line.section !== '' && !isVerbatim(line.text, note.original)
    && others.some(({ said, onDay }) => waiting(line.text, onDay) && mayBeSameMatter(line.text, said)));
  const asked = { question: WAITS_QUESTION, none: '没有', quoted: '照抄这一行里要等的是什么事，英文行就抄英文 | ' };
  return whichMatter(note, lines, ask, signal, [...named, ...others.map(({ said }) => said)], asked, ({ id, quotes, matters }) => {
    const text = lines.find((line) => line.id === id)?.text ?? '';
    const moved = matters.flatMap((matter) => others[matter - named.length] ?? [])
      .find(({ onDay }) => quotes.some((quote) => bare(quote) !== '' && waiting(text, onDay, quote)));
    return moved && `材料没有说“${moved.said}”要等这些前置条件`;
  });
}

const misnamed = ({ weekday, day, actual, meant }: MisnamedDay): string => (
  `${day} 是${actual}，不是“${weekday}”${meant ? `；按材料日期算，“${weekday}”是 ${meant}` : ''}`);

/** 周几和日期配不上，日历就能判，不问模型。材料原文就配错的，照抄不算。 */
function misnamedDaysIn(notes: readonly SourceNote[], all: readonly OutputLine[]): SourceFactIssue[] {
  const dated = notes.flatMap((note) => (note.calendar ? [{ note, ...note.calendar }] : []));
  if (dated.length === 0) return [];
  const inSource = dated.flatMap((source) => source.misnamed);
  return all.flatMap((line) => misnamedDays(line.text, dated[0].base)
    .filter(({ weekday, day }) => !inSource.some((one) => one.weekday === weekday && one.day === day))
    .map((wrong) => ({
      note: (dated.find(({ note }) => note.text.includes(wrong.weekday)) ?? dated[0]).note,
      file: line.file, location: line.location, text: line.text, reason: misnamed(wrong),
    })));
}

const FOLLOW_UP_COLUMN_RE = /跟进人|\bfollow[- ]?up\b/iu;
/** 任务表也可能有“跟进人”，那里写的是领任务的人，不归这条管。 */
const PROBLEM_COLUMN_RE = /问题|风险|\b(?:issues?|problems?|risks?)\b/iu;
const UNASSIGNED_RE = /[未无没待不]|^[^\p{L}]*$|\b(?:no|not|none|nobody|un\w+|pending|tbd|open|to be)\b/iu;
const cellsOf = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

const notTheFollower = (name = ''): string => `材料里“${name}”没有说要跟进这件事`;

/** “跟进人”一栏填了记录里没有说要跟进的人。名字写成拼音的对不上号，只有谁都没认下来时才能判。 */
function misnamedFollowersIn(notes: readonly SourceNote[], all: readonly OutputLine[]): SourceFactIssue[] {
  return notes.flatMap((note) => {
    const { who, people } = note.followers ?? {};
    if (!who || !people) return [];
    return all.filter(({ followUp }) => followUp && !UNASSIGNED_RE.test(followUp)
      && (who.length === 0 || people.some((name) => followUp.includes(name) && !who.includes(name))))
      .map((line) => ({ note, file: line.file, location: line.location, text: line.text, reason: notTheFollower(line.followUp) }));
  });
}
const AFTER_A_FAILURE_RE = /失败|读不?出|修|\b(?:fail\w*|fix\w*|(?:un)?read(?:able)?)\b/iu;
const retested = (word: string): string => `“${word}”是测过了再测一遍，材料说的是还没测`;

/** “待补测”译成 retest，读的人会以为测过一遍、没通过。失败了、修好再测的是另一回事。 */
function retestsIn(notes: readonly SourceNote[], all: readonly OutputLine[]): SourceFactIssue[] {
  return notes.flatMap((note) => (note.untested ? all : []).flatMap((line) => {
    const word = line.text.replace(LIST_NUMBER_RE, '').split(SENTENCE_BREAK_RE)
      .flatMap((part) => (!AFTER_A_FAILURE_RE.test(part) && sameCount(note)?.test(part) ? RETEST_RE.exec(part)?.[0] ?? [] : [])).at(0);
    return word ? [{ note, file: line.file, location: line.location, text: line.text, reason: retested(word) }] : [];
  }));
}

async function omissionOf(note: SourceNote, reply: string, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const prompt = `${OMISSION_PROMPT}\n\n<reply>\n${reply}\n</reply>\n\n<fact>\n${note.source} 第 ${note.line} 行：${note.text}\n</fact>`;
  const missing = (answer: string | null) => /^\s*没有/u.test(answer ?? '');
  if (!missing(await ask(prompt, signal)) || !missing(await ask(prompt, signal))) return [];
  return [{ note, location: '', text: '', reason: NOT_TOLD }];
}

async function runLimited<T>(jobs: ReadonlyArray<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      results.push(await job());
    }
  }));
  return results;
}

/** 逐条要点核对。files 是已经核过存在的成品；返回两次都点到的问题。 */
async function reviewAgainstSourceNotes(input: {
  notes: readonly SourceNote[];
  files: ReadonlyArray<{ path: string; lines: ReadonlyArray<{ location: string; text: string }> }>;
  reply: string;
  /** 这一轮是用户拒绝了某一步才停下来的 */
  declined: boolean;
  signal: AbortSignal;
  ask?: AskModel;
}): Promise<SourceFactIssue[]> {
  const ask = input.ask ?? askQuickModel;
  const all: OutputLine[] = [];
  const add = (prefix: string, raw: string, location: string, extra: Pick<OutputLine, 'file' | 'section' | 'followUp'> = {}) => {
    if (raw.trim()) all.push({ id: `${prefix}${all.length + 1}`, location, text: raw.trim(), ...extra });
  };
  for (const file of input.files) {
    let section: string | undefined;
    let followUpColumn = -1;
    for (const [index, line] of file.lines.entries()) {
      const heading = HEADING_RE.exec(line.text.trim())?.[1];
      const columnNames = TABLE_RULE_RE.test(file.lines[index + 1]?.text ?? '');
      if (columnNames) followUpColumn = PROBLEM_COLUMN_RE.test(line.text) ? cellsOf(line.text).findIndex((name) => FOLLOW_UP_COLUMN_RE.test(name)) : -1;
      else if (!line.text.includes('|')) followUpColumn = -1;
      const followUp = columnNames || followUpColumn < 0 ? undefined : cellsOf(line.text)[followUpColumn];
      add('F', line.text, line.location, { file: file.path, section: heading || columnNames ? '' : section, followUp });
      section = heading ?? section;
    }
  }
  const fileLines = all.length;
  input.reply.split('\n').forEach((text, index) => add('R', text, `第 ${index + 1} 行`));
  if (all.reduce((total, line) => total + line.text.length, 0) > SOURCE_FACT_REVIEW.MAX_OUTPUT_CHARS) return [];
  const reply = all.slice(fileLines).map((line) => `${line.id}: ${line.text}`).join('\n');

  const jobs = input.notes.flatMap((note) => {
    const about = REVIEWED_LINES[note.kind];
    const { pair, matter, nearby, scope, exactDay } = note;
    if (exactDay) {
      const lines = all.filter((line) => beforeThatDay(exactDay).test(line.text));
      return lines.length > 0 ? [() => movedEarlier(note, exactDay, lines, ask, input.signal)] : [];
    }
    if (about && note.kind === 'proposal' && matter) {
      return [
        () => saidToBeSettled(note, matter, all, about, ask, input.signal),
        () => listedAsDecided(note, matter, all, ask, input.signal),
      ];
    }
    if (scope) return [() => waitsForOthersConditions(note, scope, all, ask, input.signal)];
    if (about && note.kind === 'not_done' && matter) return [() => saidToHaveFailed(note, matter, all, about, ask, input.signal)];
    if (about && nearby) return [() => misplacedAgreement(note, nearby, all, about, ask, input.signal)];
    if (pair) return [() => mergedEventsOf(note, pair, all, ask, input.signal)];
    return OMISSION_KINDS.has(note.kind) && reply && !input.declined ? [() => omissionOf(note, reply, ask, input.signal)] : [];
  }).slice(0, SOURCE_FACT_REVIEW.MAX_FACTS);
  const certain = [misnamedDaysIn, misnamedFollowersIn, retestsIn].flatMap((check) => check(input.notes, all));
  const issues = [...certain, ...(await runLimited(jobs, SOURCE_FACT_REVIEW.CONCURRENCY)).flat()];
  // 同一行可能同时和几条要点对不上，只报一次。
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = issue.text ? `${issue.file ?? 'reply'}:${issue.location}` : `omitted:${issue.note.source}:${issue.note.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 退回里写明了“本来就对的不要动”：同一行退过一次、模型对过材料还是原样，就不再退第二次。 */
function leftAsItWas(issue: SourceFactIssue, messages: readonly Message[]): boolean {
  return issue.text !== '' && messages.some(({ content }) => content.includes(CHECK_TAG) && content.includes(quoted(issue)));
}
const CHECK_TAG = '<source-fact-check>';
/** 只引原文，不带行号：改了上面的行，下面没动的行号会变。 */
const quoted = (issue: SourceFactIssue): string => `“${truncateForOutbound(issue.text, 120)}”`;

/** 用户拒绝某一步、这一轮就此停下时，主机要求模型只用一句话收尾，不能再嫌回复没把缺的日期说全。写错的照样退回。 */
function stoppedByUser(messages: readonly Message[]): boolean {
  const last = [...currentMessages(messages)].reverse().find((message) => message.toolResults?.length);
  return last?.toolResults?.some(({ metadata }) => {
    const code = (metadata?.hostReason as { code?: unknown } | undefined)?.code;
    return code === HostReasonCode.PermissionDeniedByUser || code === HostReasonCode.PermissionSkippedAfterUserDenial;
  }) ?? false;
}

const FIX_AND_REWRITE = [
  '先回去看原材料那一行。真写错了，就用工具只改这几处和文件里同样的说法，保存好；本来就对的不要动，也不要顺手改别处。',
  '然后重新写完整的回复，回复里同样的说法一起改对。这次核对用户看不到，回复里不要提它，也不要写查了哪一行、改没改。',
];
/** 只有回复写错了。 */
const REWRITE_ONLY = [
  '这几处都在回复里，文件不用改。先回去看原材料那一行，再重新写完整的回复（做了什么、关键结果、文件在哪），把这几处改对，不要只写修了什么。这次核对用户看不到，回复里不要提它。',
];
/** 用户拒绝以后主机不许这一轮再动文件：en/r45-mail 叫它改，它连试四次都被跳过，还把这些写进了回复。 */
const TELL_THE_USER = [
  '用户刚拒绝了一步，这一轮不能再用工具，文件改不了。不要调用工具，重新写回复，最多两句：',
  '第一句照旧说拒绝的那一步没有做；文件里真写错了的，第二句直接告诉用户哪个文件的哪句话有误、按原材料应该是什么。回复自己写错的直接写对。不要提这次核对，也不要写试过改文件。',
];

function repairPrompt(issues: readonly SourceFactIssue[], whatToDo: readonly string[]): string {
  const rows = issues.slice(0, SOURCE_FACT_REVIEW.MAX_REPORTED).map((issue, index) => {
    const where = issue.text ? `${issue.file ? basename(issue.file) : '回复'} ${issue.location}${quoted(issue)}` : '回复';
    return `${index + 1}. ${where}：${issue.reason}。\n   原材料 ${issue.note.source} 第 ${issue.note.line} 行：${issue.note.text}`;
  });
  return [
    CHECK_TAG,
    '收尾前拿原材料核对，下面几处和原材料对不上：',
    ...rows,
    ...whatToDo,
    '</source-fact-check>',
  ].join('\n');
}

/**
 * 收尾闸的最后一步。没有可核的要点、快模型用不了、补轮用完，都返回 undefined 放行。
 */
export async function runSourceFactReview(input: {
  messages: readonly Message[];
  workingDirectory: string;
  boundary?: SkillToolBoundary;
  deliverables: readonly string[];
  finalText: string;
  repairsUsed: number;
  abortSignal?: AbortSignal;
  ask?: AskModel;
}): Promise<{ prompt: string; files: string[] } | undefined> {
  const targets = [...new Set(input.deliverables)].filter((path) => REVIEWED_EXTENSIONS.has(extname(path).toLowerCase()));
  if (targets.length === 0) return undefined;
  const startedAt = Date.now();
  try {
    const notes = await collectTurnSourceNotes(input.messages, input.workingDirectory, input.boundary);
    if (notes.length === 0) return undefined;
    const files = (await Promise.all(targets.slice(0, SOURCE_FACT_REVIEW.MAX_FILES).map(async (path) => ({
      path, lines: await readDeliverableText(path),
    })))).filter((file) => file.lines.length > 0);
    if (files.length === 0) return undefined;
    const declined = stoppedByUser(input.messages);
    if (declined && input.repairsUsed > 0) return undefined;
    const deadline = AbortSignal.timeout(SOURCE_FACT_REVIEW.TIMEOUT_MS);
    const found = await reviewAgainstSourceNotes({
      notes, files, reply: input.finalText, declined, ask: input.ask,
      signal: input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline,
    });
    const issues = found.filter((issue) => !leftAsItWas(issue, input.messages));
    logger.info('[SourceFactReview] finished', {
      facts: notes.length, files: files.map((file) => basename(file.path)), durationMs: Date.now() - startedAt, repairsUsed: input.repairsUsed, leftAsItWas: found.length - issues.length,
      issues: issues.map((issue) => `${issue.note.source}:${issue.note.line} ${issue.note.kind} -> ${issue.file ? basename(issue.file) : 'reply'} ${issue.location}: ${issue.reason}`),
    });
    if (issues.length === 0 || input.repairsUsed >= SOURCE_FACT_REVIEW.MAX_REPAIR_ROUNDS || input.abortSignal?.aborted) return undefined;
    const toFix = declined ? [] : [...new Set(issues.flatMap((issue) => issue.file ?? []))];
    return { prompt: repairPrompt(issues, declined ? TELL_THE_USER : toFix.length > 0 ? FIX_AND_REWRITE : REWRITE_ONLY), files: toFix };
  } catch (error) {
    logger.warn('[SourceFactReview] skipped', { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}
