// ============================================================================
// roleWorkComparison: do two new-role drafts describe the same recurring work?
//
// A word list cannot say what a draft is about: "audit" is an instruction in
// "Audit invoices" and the work itself in "Track the audit". Nothing is thrown
// away for looking generic. Each word is read by its position, and words that
// carry little on their own stay available as weaker evidence. Unknown phrasing
// therefore leans towards "same work", which is what a dismissal promises.
// ============================================================================
import type { RoleWakeProposal } from '../../../shared/contract/roleAssets';

export type NewRoleSuggestion = Pick<Extract<RoleWakeProposal, { kind: 'create_role' }>, 'title' | 'draft'>;

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const words = (list: string): ReadonlySet<string> => new Set(list.split(' '));

const UNIT = '(?:hour|day|week|month|quarter|year)s?';
const WEEKDAY = '(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?';
const DAY_PART = '(?:morning|afternoon|evening|night|noon|midday|midnight|dawn|dusk|lunchtime)s?';
const COUNT = '(?:\\d+|one|two|three|four|five|six)';

/** Phrases that can only be a schedule, whatever surrounds them. */
const SCHEDULE_PHRASES = [
  /\b\d{1,2}(?::\d{2}(?::\d{2})?(?:\s*[ap]\.?m)?|\s*[ap]\.?m)\b\.?/gu,
  /\bat\s+\d{1,2}\b/gu,
  new RegExp(`\\b(?:start|beginning|middle|end)\\s+of\\s+(?:(?:the|each|every)\\s+)*${UNIT}\\b|\\b(?:week|month|quarter|year)[\\s-]end\\b`, 'gu'),
  new RegExp(`\\b(?:every|each|per|once|twice|${COUNT}\\s+times?)\\b(?:\\s+(?:an?|every|each|per|other|first|second|third|last|${COUNT})\\b)*(?:\\s+(?:${UNIT}|${WEEKDAY}|${DAY_PART})\\b)*`, 'gu'),
  /\b(?:hourly|daily|nightly|weekly|bi-?weekly|fortnightly|monthly|quarterly|yearly|annually|everyday|regularly|periodically|routinely|basis|(?:weekday|weekend|workday)s?)\b/gu,
  /每?[隔逢]?[一二两三四五六\d]*个?(?:周|星期|礼拜|天|日|月|年|季度|小时)[一二两三四五六\d]+次/gu,
  /(?:每个?)?(?:周|星期|礼拜)[一二三四五六日天末1-7]|每隔?[一二两三四五六\d]*个?(?:工作日|周|星期|礼拜|天|日|月|年|季度|小时|早|晚)[初底末]?|隔周|定期|定时/gu,
  /凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|夜间|晚间/gu,
  /[零〇一二两三四五六七八九十\d]{1,3}[点时](?:钟|半|[零〇一二三四五六七八九十\d]{1,3}分?)?/gu,
];
const CALENDAR = new RegExp(`^(?:${WEEKDAY}|${DAY_PART})$`, 'u');
const TIME_UNIT = new RegExp(`^${UNIT}$`, 'u');

const JOINERS = words('and or to then 并 并且 和 及 以及 与 或 然后');
/** These join instructions, never two things to work on. */
const NEXT_INSTRUCTION = words('then 并 并且 然后');
const ARTICLES = words('the a an our your their all any this these');
const LINKING_WORDS = words('for of with on at by in from during before after about as into via who that which is are not still yet 的 了 在 对 把 将 为 从 向 给 等');
/** 5, 三条, 一批 */
const QUANTITY = /^(?:\d+|[一二两三四五六七八九十百千几]+\p{Script=Han})$/u;
const HAN_CHARACTER = /^\p{Script=Han}$/u;
const isFunctionWord = (word: string): boolean => JOINERS.has(word) || ARTICLES.has(word) || LINKING_WORDS.has(word);

/** Instructions and job labels that fit any specialty. */
const GENERIC = /^(?:(?:track|review|check|monitor|followup|audit|inspect|screen)(?:ed|ing)?|handl(?:e|ed|ing)|manag(?:e|ed|ing)|verif(?:y|ied|ying)|overs(?:ee|aw|een|eeing)|role|owner|assistant|specialist|manager|coordinator|reviewer|analyst|agent|auditor|检查|核对|跟踪|追踪|核查|审核|复核|跟进|监控|负责|处理|管理|专员|角色|助手|助理|负责人|人员)$/u;

function singular(word: string): string {
  return word.replace(/(?<=[a-z]{2})ies$/u, 'y').replace(/(?<=ss|x|ch|sh)es$/u, '').replace(/(?<=[a-z]{2}[^siu])s$/u, '');
}

interface Field {
  /** The instruction without its schedule or function words. */
  text: string;
  /** No more than a lone instruction, e.g. "Review". */
  blank: boolean;
  /** Names nothing to work on. A shared "Check on Fridays" is not shared work. */
  vague: boolean;
  /** What the work is about. */
  objects: Set<string>;
  /** Words that open an instruction and may be verbs missing from GENERIC ("Reconcile invoices"). */
  openers: Set<string>;
  /** Weak evidence: recognised in a match, never counted as a difference. */
  hints: Set<string>;
  /**
   * Neighbouring characters of a Chinese word the segmenter does not know: it
   * splits 社媒 into 社 and 媒. Also weak evidence.
   */
  pairs: Set<string>;
}

function readField(raw: string): Field {
  let source = raw.normalize('NFKC').toLowerCase();
  for (const phrase of SCHEDULE_PHRASES) source = source.replace(phrase, ' ');
  source = source.replace(/['’](?:s\b)?/gu, '').replace(/\bfollow(?:s|ed|ing)?[\s-]+ups?\b/gu, 'followup');

  const objects = new Set<string>();
  const openers = new Set<string>();
  const hints = new Set<string>();
  const pairs = new Set<string>();
  const text: string[] = [];
  for (const clause of source.split(/[^\p{L}\p{N}\p{M}\s-]+/u)) {
    const tokens = Array.from(segmenter.segment(clause)).filter((part) => part.isWordLike).map((part) => part.segment);
    let opening = true; // an instruction can start here
    let named = false; // this clause already has something to work on
    let afterVerb = false;
    let afterNoun = false;
    let nextInstruction = false;
    tokens.forEach((token, index) => {
      if (isFunctionWord(token)) {
        opening = JOINERS.has(token);
        nextInstruction = NEXT_INSTRUCTION.has(token);
        afterVerb = afterNoun = false;
        return;
      }
      const word = singular(token);
      if (CALENDAR.test(token)) {
        if (afterVerb) text.push(word);
        return;
      }
      text.push(word);
      const next = tokens[index + 1];
      const leadsOn = next !== undefined && !isFunctionWord(next);
      const plural = word !== token;
      if (leadsOn && HAN_CHARACTER.test(token) && HAN_CHARACTER.test(next) && clause.includes(token + next)) pairs.add(token + next);
      const verb = opening && GENERIC.test(word) && (!named || !plural || leadsOn);
      if (verb) {
        opening = word === '负责';
        afterVerb = true;
        afterNoun = false;
        return;
      }
      const weak = GENERIC.test(word)
        ? /(?:ing|ed)$/u.test(word) || (afterNoun && !plural)
        : word.length === 1 || QUANTITY.test(word) || (TIME_UNIT.test(token) && !afterVerb);
      if (weak) hints.add(word);
      else if (opening && (!named || nextInstruction) && !GENERIC.test(word)
        && (leadsOn || (next !== undefined && (ARTICLES.has(next) || (!plural && LINKING_WORDS.has(next)))))) openers.add(word);
      else objects.add(word);
      named = true;
      opening = afterVerb = nextInstruction = false;
      afterNoun = !GENERIC.test(word);
    });
  }
  const vague = objects.size + openers.size + hints.size === 0;
  return { text: text.join(' '), blank: vague && text.length < 2, vague, objects, openers, hints, pairs };
}

interface RoleWork {
  duty: Field;
  routine: Field;
  /** What tells this job apart. */
  subjects: ReadonlySet<string>;
  /** Subjects plus every weaker word that may restate another job's subject. */
  mentions: ReadonlySet<string>;
  pairs: ReadonlySet<string>;
  /** A subject the title and routine name together, beyond the duty. */
  ownTopic?: string;
  titleSubjects: ReadonlySet<string>;
}

/** An opener is a verb if the text names something else to work on. */
function subjectsOf(fields: readonly Field[], name?: Field): Set<string> {
  const subjects = new Set(fields.flatMap((field) => [...field.objects]));
  const concrete = [...subjects].some((word) => !GENERIC.test(word));
  for (const opener of fields.flatMap((field) => [...field.openers])) {
    if (!concrete || name?.objects.has(opener) || name?.openers.has(opener)) subjects.add(opener);
  }
  return subjects.size ? subjects : new Set(fields.flatMap((field) => [...field.hints]));
}

export function readRoleWork({ title, draft }: NewRoleSuggestion): RoleWork {
  const duty = readField(draft.responsibilities);
  const routine = readField(draft.initialRoutine);
  const name = readField(draft.name);
  const heading = readField(title);
  const titleSubjects = subjectsOf([heading]);
  let subjects = subjectsOf([duty, routine], name);
  // "Review" and "Check weekly" name no work, so the heading has to.
  if (!subjects.size) subjects = subjectsOf([heading, name]);
  const [topic, ...others] = subjectsOf([routine]);
  const dutyWords = subjectsOf([duty]);
  return {
    duty,
    routine,
    subjects,
    mentions: new Set([...subjects, ...[duty, routine].flatMap((field) => [...field.openers, ...field.hints])]),
    pairs: new Set([...duty.pairs, ...routine.pairs]),
    titleSubjects,
    ...(topic && !others.length && titleSubjects.has(topic) && !dutyWords.has(topic) ? { ownTopic: topic } : {}),
  };
}

/** Two shared words are not enough: "vendor invoice summary" and "vendor contract summary" are two jobs. */
function restates(smaller: RoleWork, larger: RoleWork): boolean {
  const size = smaller.subjects.size;
  if (!size || size > larger.subjects.size) return false;
  const named = [...smaller.subjects].filter((word) => larger.mentions.has(word)).length;
  if (named === size) return true;
  const shared = named + sharedCompounds(smaller, larger);
  return shared >= 3 && 2 * shared >= size;
}

/** Overlapping pairs belong to one word, and characters already compared as subjects do not count twice. */
function sharedCompounds(work: RoleWork, other: RoleWork): number {
  const shared = [...work.pairs].filter((pair) => other.pairs.has(pair) && ![...pair].some((character) => work.subjects.has(character)));
  return shared.filter((pair) => !shared.some((earlier) => earlier !== pair && earlier[1] === pair[0])).length;
}

/** The title and routine both name a job the other proposal never mentions. */
function isSeparateJob(work: RoleWork, other: RoleWork): boolean {
  return work.ownTopic !== undefined && other.subjects.size === 1
    && ![...work.titleSubjects, work.ownTopic].some((word) => other.mentions.has(word));
}

/**
 * Compare a new suggestion with one that was dismissed or is still pending.
 * A dismissal also covers a draft that keeps either field. Pending cards may
 * share a duty while proposing different routines.
 */
export function isSameRoleWork(candidate: RoleWork, previous: RoleWork, dismissed: boolean): boolean {
  const sameDuty = candidate.duty.text === previous.duty.text;
  const sameRoutine = candidate.routine.text === previous.routine.text;
  if (sameDuty && sameRoutine && !(candidate.duty.blank && candidate.routine.blank)) return true;
  if (dismissed && sameRoutine && !candidate.routine.vague) return true;
  const keptDuty = dismissed && sameDuty && !candidate.duty.vague;
  if (keptDuty && !candidate.routine.vague && !previous.routine.vague) return true;
  if (isSeparateJob(candidate, previous) || (!dismissed && isSeparateJob(previous, candidate))) return false;
  return keptDuty || restates(candidate, previous) || restates(previous, candidate);
}
