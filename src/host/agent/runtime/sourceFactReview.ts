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
import { SOURCE_FACT_REVIEW } from '../../../shared/constants';
import { quickTask } from '../../model/quickModel';
import { createLogger } from '../../services/infra/logger';
import { readDeliverableText } from './deliverablePlaceholderScan';
import { EN_MONTHS } from './sourceDays';
import { collectTurnSourceNotes } from './sourceNotesAttachment';
import type { SourceNote, SourceNoteKind } from './sourceReadingNotes';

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
 * look_alike 另有自己的问法（mergedPrompt）。其余几类只在读材料时提示：date、arrangement 由技能规则管；
 * prerequisite、event_timing 问出来多半是误报，写错的由 look_alike 点到；undated（日期写到了旁边那件事上）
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

/** 要靠猜才说得通的不算写错。 */
const SPECULATIVE_REASON = /暗示|可能(?:让|被|会|使|误|导致)|容易|易(?:被|让|导致|产生|使)|没有?写全|未写全|漏写|遗漏|未提及|未体现|未包含|没有?列出|不够|更严格/u;

const CONTRADICTION_PROMPT = `<fact> 是从原材料里按原文算出来的一处事实，一定是对的。后面几行是从根据原材料写出来的文件（行号以 F 开头）和发给用户的回复（行号以 R 开头）里挑出来的。
逐行看它写的和 <fact> 合不合。
合：意思一样，翻译、概括、只写了一部分都算；照抄原文算；写明“材料没说”也算；说的是别的事、和 <fact> 无关也算。
不合：照这一行去理解，会得到和 <fact> 相反的结论，把人、对象、条件、日期、做没做完弄错了。要靠“暗示”“可能误解”才说得通的，算合。
每行都要答，格式固定，不要别的文字：
行号 | 抄这一行里说到它的那几个字 | 合 或 不合 | 不合时写哪里相反`;

/**
 * 谁同意了什么、什么算定了，都不问“合不合”，只问讲的是哪一件，对错由代码判：
 * 给快模型一条事实再问合不合，它会把同一行里照实写的别的话也说成写反
 * （en/r37-meeting-2 退了同一节里别的决定，en/r38-meeting-control 退了同一个人说的下半句，都是白退）。
 * 也不告诉它哪一件是对的：说明了“这件没有定下来”，它就会因为没定，把原样抄进去的提议答成“不是”。
 */
const MATTER_NAMES = ['甲', '乙', '丙', '丁', '戊', '己'];
const mattersPrompt = (matters: readonly string[], question: string, none: string) => `会上先后说到这几件事：
${matters.map((matter, index) => `${MATTER_NAMES[index]}：${matter}`).join('\n')}
${question}
换了说法、翻译成别的语言、只写了一部分，都算同一件；带条件和不带条件的是两件。不止一件就都写上。
每行都要答，格式固定，不要别的文字：
行号 | ${matters.map((_, index) => MATTER_NAMES[index]).join(' 或 ')} 或 ${none}`;
const ABOUT_QUESTION = '下面每一行讲的是其中哪一件？只看讲的是什么事。讲的是别的事，写“别的”。';
const SETTLED_QUESTION = '下面每一行，把其中哪一件说成已经有人同意、通过或者定下来了？只是说有人提出、还没定、没有人表态的，不算。一件都没有，写“没有”。';
const agreedQuestion = (who: string) => `下面每一行说${who}同意的是其中哪一件？名字写成拼音或英文也是同一个人。没有说${who}同意了什么，写“没说”。`;

const OMISSION_PROMPT = `<fact> 是从原材料里按原文算出来的一处事实，一定是对的。<reply> 是发给用户的回复，每行开头是行号。
找出 <reply> 里有没有哪一行告诉了用户：这件事的时间（或新日期）材料里没有、还没定。用任何说法、任何语言都算，比如“时间没写”“待定”“no date given”，列在待定清单里也算，和别的事合在一起说也算。只提到这件事、没说时间没定的，不算。
有这样的行，只写那一行的行号。
没有这样的行，只写：没有`;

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
function sameCount(note: SourceNote): RegExp | undefined {
  const count = /^“[^”\d]*(\d+)/u.exec(note.text)?.[1];
  const words = COUNT_WORDS[Number(count) - 2];
  return count ? new RegExp([`(?<!\\d)${count}(?!\\d)`, ...(words ? [words[0], `\\b${words[1]}\\b`] : [])].join('|'), 'iu') : undefined;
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

/** 一次只问一条事实。只给“6 条还没测”，快模型会把另外两份真读不出来的表也当成写错，所以带上这一条的 alsoTrue。 */
function factBlock(note: SourceNote): string {
  const known = note.alsoTrue ? `\n材料里这一处也是对的，照它写的算合：\n- ${note.alsoTrue}` : '';
  return `<fact>\n${note.source} 第 ${note.line} 行：${note.text}\n</fact>${known}`;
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

/** “行号 | 抄的几个字 | 判断”，一行一格格拆开。 */
function verdictRows(answer: string): string[][] {
  return answer.split('\n').map((row) => row.split('|').map((cell) => cell.trim())).filter((cells) => cells.length >= 2);
}

function parseContradictions(answer: string): Map<string, string> {
  const hits = new Map<string, string>();
  for (const cells of verdictRows(answer)) {
    const verdict = cells.lastIndexOf('不合');
    const reason = cells.slice(verdict + 1).join('，');
    if (verdict >= 1 && reason && !SPECULATIVE_REASON.test(reason)) hits.set(cells[0], reason);
  }
  return hits;
}

/** 三取二：前两次都答了而且一致，就不问第三次；两次都没答上来，多半是用不了，也不再问。 */
async function twoOfThree(
  note: SourceNote, lines: readonly OutputLine[], ask: AskModel, signal: AbortSignal,
  prompt: string, parse: (answer: string) => Map<string, string>,
): Promise<SourceFactIssue[]> {
  if (lines.length === 0) return [];
  const full = `${prompt}\n\n${lines.map((line) => `${line.id}: ${line.shown ?? line.text}`).join('\n')}`;
  const vote = async () => {
    const answer = await ask(full, signal);
    return { answered: answer !== null, found: parse(answer ?? '') };
  };
  const votes = await Promise.all([vote(), vote()]);
  const [first, second] = votes;
  if (first.answered !== second.answered || lines.some(({ id }) => first.found.has(id) !== second.found.has(id))) votes.push(await vote());
  return lines.flatMap((line) => {
    const reasons = votes.flatMap(({ found }) => found.get(line.id) ?? []);
    return reasons.length >= 2 ? [{ note, file: line.file, location: line.location, text: line.text, reason: reasons[0] }] : [];
  });
}

/** 谁提的、谁同意的写在正文里；小标题和表头只是栏目名（“已达成”“决策人”），不单独拿来核。 */
function mayContradict(line: OutputLine, note: SourceNote, about: RegExp): boolean {
  if (isVerbatim(line.text, note.original) || !about.test(line.text)) return false;
  return note.kind === 'not_done' ? (sameCount(note)?.test(line.text.replace(LIST_NUMBER_RE, '')) ?? true) : line.section !== '';
}

const HAN_PAIR_RE = /(?=(\p{Script=Han}{2}))/gu;

/** 以哪种文字为主：英文行里括注的中文人名不算。 */
const mostlyHan = (text: string): boolean => (text.match(/\p{Script=Han}/gu)?.length ?? 0) >= (text.match(/[a-z]/giu)?.length ?? 0);

/** 两边都是中文时，说的是同一件事就总有两个连着的字相同；语言不同就看不出来，照样去问。 */
function mayBeSameMatter(line: string, proposed: string): boolean {
  if (!mostlyHan(proposed) || !mostlyHan(line)) return true;
  return [...proposed.matchAll(HAN_PAIR_RE)].some((match) => line.includes(match[1]));
}

function contradictionsOf(note: SourceNote, all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const lines = all.filter((line) => mayContradict(line, note, about));
  return twoOfThree(note, lines, ask, signal, `${CONTRADICTION_PROMPT}\n\n${factBlock(note)}`, parseContradictions);
}

/** 每一行答的是哪几件，写成 matters 的下标。只有一行时，快模型有时只写“甲”，不写行号。 */
function matterRows(answer: string, lines: readonly OutputLine[]): Array<{ id: string; matters: number[] }> {
  const rows = lines.length === 1 && !answer.includes('|') ? [[lines[0].id, answer]] : verdictRows(answer);
  return rows.map(([id, named]) => ({ id, matters: MATTER_NAMES.flatMap((name, index) => (named.includes(name) ? [index] : [])) }));
}

/** 行里点了这个人的名，又说了是什么事，才看得出同意写错没有。语言不同时名字认不出来，照样去问。 */
function saysWhatWasAgreed(line: string, speaker: string, about: RegExp): boolean {
  if (mostlyHan(line) === mostlyHan(speaker) && !line.toLowerCase().includes(speaker.toLowerCase())) return false;
  const rest = line.replaceAll(speaker, ' ').replace(about, ' ');
  return (rest.match(/\p{Script=Han}|[a-z]+/giu)?.length ?? 0) >= MIN_MATTER_WORDS;
}
const MIN_MATTER_WORDS = 4;

/** 把某人的“同意”写到了别人说的另一件事上。nearby 按先后排，最后一件才是这个人同意的。 */
function misplacedAgreement(note: SourceNote, nearby: readonly string[], all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const speaker = note.speaker ?? '';
  const lines = all.filter((line) => mayContradict(line, note, about) && saysWhatWasAgreed(line.text, speaker, about));
  const matters = nearby.slice(-MATTER_NAMES.length);
  const agreed = matters.length - 1;
  return twoOfThree(note, lines, ask, signal, mattersPrompt(matters, agreedQuestion(speaker), '没说'), (answer) => new Map(matterRows(answer, lines)
    .filter((row) => row.matters.length > 0 && !row.matters.includes(agreed))
    .map((row) => [row.id, `${speaker}同意的不是“${matters[row.matters[0]]}”`])));
}

/** 第一件是没有人接话的提议，后面是别人接下来说的几件：真定下来的那件也得列出来，不然快模型只能往提议上选。 */
function proposalAnd(note: SourceNote, proposed: string): string[] {
  return [proposed, ...(note.nearby ?? [])].slice(0, MATTER_NAMES.length);
}

/** 只有人提、没有人接话的事，被说成大家同意了或者定了。 */
function saidToBeSettled(note: SourceNote, proposed: string, all: readonly OutputLine[], about: RegExp, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const lines = all.filter((line) => mayContradict(line, note, about) && mayBeSameMatter(line.text, proposed));
  return twoOfThree(note, lines, ask, signal, mattersPrompt(proposalAnd(note, proposed), SETTLED_QUESTION, '没有'), (answer) => new Map(matterRows(answer, lines)
    .filter((row) => row.matters.includes(0)).map((row) => [row.id, '只是有人提出来，没有人表态，这里说成已经同意或者定了'])));
}

/** 只有人提、没有人接话的事，被列成了决定。 */
function listedAsDecided(note: SourceNote, proposed: string, all: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const lines = all.filter((line) => isDecidedSection(line.section) && /\p{L}/u.test(line.text) && mayBeSameMatter(line.text, proposed))
    .map((line) => ({ ...line, shown: line.text.replace(LIST_NUMBER_RE, '') }));
  return twoOfThree(note, lines, ask, signal, mattersPrompt(proposalAnd(note, proposed), ABOUT_QUESTION, '别的'), (answer) => new Map(matterRows(answer, lines)
    .filter((row) => row.matters.includes(0)).map((row) => [row.id, '只是有人提出来，没有人表态，写在这一节等于说它已经定了'])));
}

function mergedEventsOf(note: SourceNote, pair: NonNullable<SourceNote['pair']>, all: readonly OutputLine[], ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const day = sameDay(pair.date);
  const lines = day ? all.filter((line) => day.test(line.text) && line.text.split(SENTENCE_BREAK_RE)
    .some((part) => CONDITION_RE.test(part) && (day.test(part) || THAT_DAY_RE.test(part)))) : [];
  return twoOfThree(note, lines, ask, signal, mergedPrompt(pair), (answer) => new Map(verdictRows(answer)
    .filter((cells) => cells.at(-1) === '有').map((cells) => [cells[0], '把材料里分开写的两件事合成了一件，日期和条件借到了一起'])));
}

async function omissionOf(note: SourceNote, reply: string, ask: AskModel, signal: AbortSignal): Promise<SourceFactIssue[]> {
  const prompt = `${OMISSION_PROMPT}\n\n<reply>\n${reply}\n</reply>\n\n${factBlock(note)}`;
  const missing = (answer: string | null) => /^\s*没有/u.test(answer ?? '');
  if (!missing(await ask(prompt, signal)) || !missing(await ask(prompt, signal))) return [];
  return [{ note, location: '', text: '', reason: '回复没有告诉用户这件事没给时间' }];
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
  signal: AbortSignal;
  ask?: AskModel;
}): Promise<SourceFactIssue[]> {
  const ask = input.ask ?? askQuickModel;
  const all: OutputLine[] = [];
  const add = (prefix: string, raw: string, location: string, extra: Pick<OutputLine, 'file' | 'section'> = {}) => {
    if (raw.trim()) all.push({ id: `${prefix}${all.length + 1}`, location, text: raw.trim(), ...extra });
  };
  for (const file of input.files) {
    let section: string | undefined;
    for (const [index, line] of file.lines.entries()) {
      const heading = HEADING_RE.exec(line.text.trim())?.[1];
      const columnNames = TABLE_RULE_RE.test(file.lines[index + 1]?.text ?? '');
      add('F', line.text, line.location, { file: file.path, section: heading || columnNames ? '' : section });
      section = heading ?? section;
    }
  }
  const fileLines = all.length;
  input.reply.split('\n').forEach((text, index) => add('R', text, `第 ${index + 1} 行`));
  if (all.reduce((total, line) => total + line.text.length, 0) > SOURCE_FACT_REVIEW.MAX_OUTPUT_CHARS) return [];
  const reply = all.slice(fileLines).map((line) => `${line.id}: ${line.text}`).join('\n');

  const jobs = input.notes.flatMap((note) => {
    const about = REVIEWED_LINES[note.kind];
    const { pair, matter, nearby } = note;
    if (about && note.kind === 'proposal' && matter) {
      return [
        () => saidToBeSettled(note, matter, all, about, ask, input.signal),
        () => listedAsDecided(note, matter, all, ask, input.signal),
      ];
    }
    if (about && nearby) return [() => misplacedAgreement(note, nearby, all, about, ask, input.signal)];
    if (about) return [() => contradictionsOf(note, all, about, ask, input.signal)];
    if (pair) return [() => mergedEventsOf(note, pair, all, ask, input.signal)];
    return OMISSION_KINDS.has(note.kind) && reply ? [() => omissionOf(note, reply, ask, input.signal)] : [];
  }).slice(0, SOURCE_FACT_REVIEW.MAX_FACTS);
  const issues = (await runLimited(jobs, SOURCE_FACT_REVIEW.CONCURRENCY)).flat();
  // 同一行可能同时和几条要点对不上，只报一次。
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = issue.text ? `${issue.file ?? 'reply'}:${issue.location}` : `omitted:${issue.note.source}:${issue.note.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function repairPrompt(issues: readonly SourceFactIssue[]): string {
  const rows = issues.slice(0, SOURCE_FACT_REVIEW.MAX_REPORTED).map((issue, index) => {
    const where = issue.text
      ? `${issue.file ? basename(issue.file) : '回复'} ${issue.location}“${issue.text.slice(0, 120)}”`
      : '回复';
    return `${index + 1}. ${where}：${issue.reason}。\n   原材料 ${issue.note.source} 第 ${issue.note.line} 行：${issue.note.text}`;
  });
  return [
    '<source-fact-check>',
    '收尾前拿原材料核对，下面几处和原材料对不上：',
    ...rows,
    '先回去看原材料那一行。真写错了，就用工具只改这几处和文件里同样的说法，保存好；本来就对的不要动，也不要顺手改别处。',
    '然后重新写完整的回复，回复里同样的说法一起改对。这次核对用户看不到，回复里不要提它，也不要写查了哪一行、改没改。',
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
    const deadline = AbortSignal.timeout(SOURCE_FACT_REVIEW.TIMEOUT_MS);
    const issues = await reviewAgainstSourceNotes({
      notes, files, reply: input.finalText, ask: input.ask,
      signal: input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline,
    });
    logger.info('[SourceFactReview] finished', {
      facts: notes.length, files: files.map((file) => basename(file.path)), durationMs: Date.now() - startedAt, repairsUsed: input.repairsUsed,
      issues: issues.map((issue) => `${issue.note.source}:${issue.note.line} ${issue.note.kind} -> ${issue.file ? basename(issue.file) : 'reply'} ${issue.location}: ${issue.reason}`),
    });
    if (issues.length === 0 || input.repairsUsed >= SOURCE_FACT_REVIEW.MAX_REPAIR_ROUNDS || input.abortSignal?.aborted) return undefined;
    return { prompt: repairPrompt(issues), files: [...new Set(issues.flatMap((issue) => (issue.file ? [issue.file] : [])))] };
  } catch (error) {
    logger.warn('[SourceFactReview] skipped', { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}
