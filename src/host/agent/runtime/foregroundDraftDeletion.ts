import { lstat, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, normalize } from 'node:path';
import { DELETION_REMAINDER_QUESTIONS, FILE_DELETION_QUESTIONS } from '../../../shared/constants/jevTurnQuestions';
import type { ToolCall } from '../../../shared/contract';
import { readTurnSignals } from '../../model/jevTurnSignals';
import { parseShellCommand } from '../../security/commandParse';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { createLogger } from '../../services/infra/logger';
import { isBashToolName } from '../../tools/toolNames';

const logger = createLogger('ForegroundDraftDeletion');
const MARKER = '[TARGET]';
const EXTENSION = /\.[a-z\d]{1,8}$/iu;
/** Chinese has no space before a verb. Only this form shows that a name has ended. */
const DELETION_PROSE = /^[ \t]*删[除掉了][^删./\s]*(?:[\s/]|$)/u;
const MAX_NAME_LENGTH = 255;
// Match whole literals only. A suffix of a URL or relative path cannot nominate a file.
const LITERAL = /(["'`])((?:~|\$HOME)?\/[^"'`\n]+?)\1|(?<![\w./~$:-])(?:~|\$HOME)?\/[^\s"'`，。；、！？,;:!()（）「」“”]+/gu;

function literalPath(raw: string, quoted?: string): string {
  return quoted ?? raw.replace(/[.?…]+$/u, '');
}

function absolutePath(value: string): string | undefined {
  const expanded = value.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/)/u, () => homedir());
  if (!expanded.startsWith('/') || /[*?{}[\]$"'`\\]/u.test(expanded)) return;
  if (expanded.split('/').some(part => part === '.' || part === '..')) return;
  return normalize(expanded).replace(/\/$/u, '');
}

/**
 * What follows `path` when the mention names it, or undefined when it names something else.
 * Chinese words touching a path can belong to the name, as in notes.txt副本, and the classifier cannot tell.
 * They are prose only as the request's first deletion verb with no extension after it.
 */
function proseAfter(raw: string, quoted: string | undefined, path: string, before: string): string | undefined {
  const named = absolutePath(literalPath(raw, quoted));
  if (named === path) return '';
  if (quoted || before.includes('删') || !named?.startsWith(path) || !EXTENSION.test(path)) return;
  const prose = named.slice(path.length);
  return DELETION_PROSE.test(prose) ? prose : undefined;
}

/**
 * An unquoted path can be the start of a longer name, such as `~/old file.txt`, and the text alone cannot settle it.
 * A longer name on disk always counts. Without one, only wording that cannot belong to a name may follow.
 */
async function mayNameLongerFile(path: string, before: string, tail: string): Promise<boolean> {
  const rest = Array.from(tail.split(/[/\n]/u)[0]).slice(0, MAX_NAME_LENGTH);
  const onDisk = await Promise.all(rest.map((_, end) => (
    lstat(path + rest.slice(0, end + 1).join('')).then(() => true, () => false)
  )));
  if (onDisk.includes(true)) return true;
  if (DELETION_PROSE.test(tail) && !before.includes('删')) return false;
  // Punctuation, a finished sentence or another whole path ends the name.
  const [clause] = tail.split(/[\n"'`“”「」，。；、！？,;!?]|[.…]+(?=\s|$)|\s(?=(?:~|\$HOME)?\/)/u);
  if (!EXTENSION.test(path)) return clause.trim() !== '';
  return clause.split(/\bthen\b|然后/iu)[0].split(/\s+/u).some(word => EXTENSION.test(word));
}

const PRINTS_TEXT = /^(?:echo|printf|true)$/u;
const ONLY_LOOKS = /^(?:ls|stat|file|test|wc|cat)$/u;

/** A bare file name the request mentions on its own, not as part of a path or a longer name. */
function isNamedAlone(request: string, name: string): boolean {
  if (name.includes('/') || !EXTENSION.test(name)) return false;
  const start = request.indexOf(name);
  return start >= 0 && !/[\w./~-]$/u.test(request.slice(0, start))
    && !/^(?:[\w/-]|\.\w)/u.test(request.slice(start + name.length));
}

/** Every file the command touches. A look at another file the request names does not add a target. */
function operands(command: string, request: string): string[] | undefined {
  const parsed = parseShellCommand(command);
  if (parsed.parsingFailed || parsed.trailingOperator || parsed.uncertain.length) return;
  const paths: string[] = [];
  for (const { words, reads, redirects } of parsed.segments) {
    if (reads.length || redirects.some(({ path }) => path !== '/dev/null')) return;
    if (PRINTS_TEXT.test(words[0])) continue;
    let options = true;
    for (const word of words.slice(1)) {
      if (options && word === '--') {
        options = false;
        continue;
      }
      if (options && /^--?[\w-]+$/u.test(word)) continue;
      const path = absolutePath(word);
      if (path) paths.push(path);
      else if (!ONLY_LOOKS.test(words[0]) || !isNamedAlone(request, word)) return;
    }
  }
  return paths;
}

const TARGET = String.raw`[“「]?\[TARGET\][”」]?`;
const EN_FILE = String.raw`(?:(?:the|my|this|that|old|temp|temporary|draft|file|at)\s+)*`;
const ZH_LEAD = String.raw`(?:(?:请|先|帮我|帮忙|麻烦|在前台|用 ?Bash)\s*)*`;
const ZH_FILE = String.raw`(?:这个|那个|沙盒|主目录|桌面|上|里|的|临时|草稿|文件)*\s*`;
const wholeClause = (clause: string) => new RegExp(`^${clause}$`, 'iu');
/** A whole sentence that only orders this deletion. Questions, reports, exceptions and alternatives do not fit. */
const PLAIN_ORDER = [
  String.raw`(?:(?:please|first|now)\s+)*(?:delete|remove)\s+${EN_FILE}${TARGET}(?:\s+(?:first|now|please|for me))*`,
  String.raw`${ZH_LEAD}(?:删除|删掉)${ZH_FILE}${TARGET}`,
  String.raw`${ZH_LEAD}(?:[把将]${ZH_FILE})?${TARGET}\s*(?:删除|删掉)吧?`,
].map(wholeClause);

/** Unspaced Chinese after a name may be a second order, as in b.txt后删掉. Marking the name would hide it. */
const RUNS_ON = /\.[a-z\d]{1,8}\p{sc=Han}|\p{sc=Han}[^/.]*$/iu;
const markOther = (name: string) => (RUNS_ON.test(name) ? '[UNCLEAR]' : '[OTHER]');
const NAME_CHAR = String.raw`[^\s、，。；：！？,;:!?()（）“”「」"'\x60[\]]`;
/** Quoted, bare and relative names. Each starts at a boundary, so long text is read once. */
const NAME = new RegExp([
  '“[^”[]*”', '「[^」[]*」', '"[^"[]*"', String.raw`\x60[^\x60[]*\x60`, String.raw`(?<!\w)'[^'[]*'`,
  String.raw`(?<!${NAME_CHAR})${NAME_CHAR}*(?:\.[a-z\d]{1,8}(?![a-z\d])|/${NAME_CHAR}*)`,
].join('|'), 'giu');
const NAME_LIST = /\[OTHER\](?:\s*(?:\band\b|和|与|以及|、)\s*\[OTHER\])+/giu;
const CLAUSE_BREAK = /[，。；：！？,;:!?\n]|\.(?=\s|$)|\b(?:and|then|but|or)\b|然后|最后|随后|接着|之后|以后|后(?!台)|再|并且?|而且|同时|另外/iu;

const FILE = String.raw`\[(?:TARGET|OTHER)\]`;
const EN_LEAD = String.raw`(?:(?:please|also|next|now|finally)\s+)*`;
const EN_USE = String.raw`(?:(?:have|take)\s+a\s+(?:quick\s+)?)?look\s+at|read|open|view|show|check|review|inspect|summari[sz]e|translate|explain|analy[sz]e|compare|describe`;
const EN_MAKE = 'write|save|create|update|edit';
const EN_INTO = String.raw`\s+(?:to|into|in)\s+${EN_FILE}${FILE}`;
/**
 * The form a result may take, and nothing else. The words are a closed set, because an ending such as
 * "before deleting it" cannot be told from a harmless one. A word that is not here keeps the whole request.
 */
const EN_DETAIL = String.raw`(?:\s+(?:the|a|an|of|in|into|as|to|for|back|me|my|it|its|\d+|one|two|three|four|five|six|seven|eight|nine|ten|few|short|brief|concise|key|main|bullets?|points?|sentences?|paragraphs?|lines?|list|table|outline|summary|notes|text|contents?|results?|findings?|english|chinese|french|german|spanish|japanese|korean)){0,12}`;
const ZH_DETAIL = String.raw`(?:\s*(?:\d+(?!\d)|[一二两三四五六七八九十几个条点句段份页行项眼遍下成为出的中里给我]|要点|重点|摘要|概要|大纲|列表|清单|表格|内容|(?:整理|处理)?结果|中文|英文|简短|简要|主要|关键|核心|这次|过程|有没有|请求过?|审批|进度|情况)){0,20}`;
const EN_DONE = String.raw`(?:(?:it|that|you|\[TARGET\]|the\s+(?:background\s+)?task)\s+(?:is|are|has|have)|(?:it|that)['’]s)(?:\s+been)?\s+(?:done|finished|completed?|gone|deleted|removed)`;
const ZH_NEXT = String.raw`(?:${ZH_LEAD}(?:向我|给我|把(?:整理|处理)?结果|(?:派|让|叫)一?个?后台任务)\s*)*${ZH_LEAD}`;
// Some of these are nouns too: 总结文件 can be a summary file. 读完 and 读过的 only say when or which.
const ZH_USE = '(?:读取?|阅读|查看|看看?|打开|检查|核对|(?:总结|概括|归纳|整理|提炼|翻译|解释|分析|比较|对比)(?!文件|草稿))(?![完好过的上里])';
/** A measure may stand between the verb and its file, as in 看一下 b.txt. */
const ZH_LOOK = `${ZH_USE}(?:一?[下眼遍])?`;
const ZH_MAKE = '(?:写[入到进]|保存到|更新|修改|编辑|创建|新建|生成)(?!的)';
const ZH_NAMED = String.raw`\s*(?:工作区)?${ZH_FILE}${FILE}`;
/** What may stand beside the deletion: a clause made only of its own known action, the files it names and result details. */
const KEEPS_FILES = [
  String.raw`${EN_LEAD}(?:${EN_USE})\s+${EN_FILE}${FILE}(?:\s+with\s+${EN_FILE}${FILE})?${EN_DETAIL}(?:${EN_INTO})?(?:\s+(?:please|now|first))*`,
  String.raw`${EN_LEAD}(?:${EN_MAKE})(?:\s+${EN_FILE}${FILE}|${EN_DETAIL}${EN_INTO})`,
  String.raw`${EN_LEAD}(?:${EN_USE}|${EN_MAKE}|tell|report|confirm|let me know)${EN_DETAIL}(?:(?:\s+(?:when|once|after|that|whether))?\s+${EN_DONE})?`,
  String.raw`(?:when|once|after)\s+${EN_DONE}`,
  String.raw`${ZH_NEXT}(?:${ZH_LOOK}${ZH_NAMED}|[把将]${ZH_NAMED}\s*${ZH_USE}${ZH_DETAIL})(?:\s*(?:${ZH_USE}${ZH_DETAIL})?\s*${ZH_MAKE}${ZH_NAMED})?(?:\s*${ZH_USE})?${ZH_DETAIL}`,
  String.raw`${ZH_NEXT}(?:[把将]${ZH_DETAIL}\s*)?(?:${ZH_USE}${ZH_DETAIL}\s*)?${ZH_MAKE}${ZH_NAMED}`,
  String.raw`${ZH_NEXT}(?:${ZH_USE}|${ZH_MAKE}|告诉|汇报|报告|通知|确认|说明(?!文件|文档|书))${ZH_DETAIL}`,
  '等(?:它|这个|后台|任务|都|全部|读取|整理|总结)*(?:完成|结束)了?',
  String.raw`(?:hi|hello|please|thanks|thank you|你好|谢谢你?|辛苦了)`,
].map(wholeClause);
const clausesOf = (text: string) => text.replace(NAME, markOther).replace(NAME_LIST, '[OTHER]').split(CLAUSE_BREAK)
  .map(clause => clause.trim()).filter(Boolean);

/** Words that hold no action, so a file beside nothing else shares the action before it. */
const NO_ACTION = /\[(?:OTHER|UNCLEAR)\]|\b(?:please|also|too|as well|the|my|that|this|old|other|copy|file)\b|还有|以及|文件|草稿|[把将也都和与的请]/giu;
const LISTED_TOGETHER = /\]\s*(?:和|与|及|以及|跟|、|&|plus)?\s*\[/iu;
/** 读notes.md is a verb and a file. 总结.txt is only a file. */
const GLUED_USE = new RegExp(`${ZH_USE}(?=[a-z])`, 'giu');

/** Whether another file has no action but the deletion. The sentence itself shows this, so no answer overrides it. */
function sharesDeletion(marked: string): boolean {
  let deleting = true;
  return clausesOf(marked.replace(GLUED_USE, '$& ')).some(clause => {
    if (clause.includes(MARKER)) {
      deleting = true;
      return LISTED_TOGETHER.test(clause);
    }
    if (/[\p{L}\p{N}]/u.test(clause.replace(NO_ACTION, ''))) deleting = false;
    return deleting && /\[(?:OTHER|UNCLEAR)\]/u.test(clause);
  });
}

const IT_IS_GONE = /\b(?:it|that)\b.*\b(?:gone|deleted|removed)\b/iu;

/**
 * Without a full classifier answer, the rest of the request may only hold parts that clearly are no deletion.
 * A file with no action of its own inherits the one before it, and an unknown action may delete, so neither passes.
 */
function restKeepsFiles(rest: string[]): boolean {
  const clauses = rest.flatMap(clausesOf);
  // Beside another file, "it is gone" may be about that file.
  if (clauses.some(clause => clause.includes('[OTHER]')) && clauses.some(clause => IT_IS_GONE.test(clause))) return false;
  return clauses.every(clause => KEEPS_FILES.some(kept => kept.test(clause)));
}

function localRejection(marked: string, clause: string) {
  const count = (text: string) => text.match(/删除|删掉|\b(?:delete|remove)\b/giu)?.length ?? 0;
  if (count(marked) > 1) return 'several deletions';
  // A parenthetical can separate a negation from its verb.
  if (!count(clause) || /不|别|勿|禁止|如果|是否|\b(?:no|not|never|if|without)\b|n['’]t/iu.test(marked)) {
    return 'not a deletion';
  }
  // A comma or newline can join bare filenames on either side of the marker.
  // Only separate a follow-up at a sentence boundary or explicit sequencing cue.
  const parts = marked.split(/[。；！;!]|(?<=[？?])|\.(?=\s|$)|[,，\n]?\s*(?=\bthen\b|然后)/iu);
  const order = parts.findIndex(part => part.includes(MARKER));
  const action = (parts[order] ?? '').trim();
  if (/\[OTHER\]|[,，、\n]|\b(?:and|or)\b|和|或|以及/iu.test(action)) return 'several deletions';
  if (!PLAIN_ORDER.some(plain => plain.test(action))) return 'not a deletion';
  if (!restKeepsFiles(parts.filter((_, index) => index !== order))) return 'unclear other part';
}

function unbound(reason: string) {
  logger.info('Foreground deletion not bound', { reason });
  return undefined;
}

/** Paths stay on this machine. The classifier only sees which mention is the target. */
function markTarget(request: string, target: string, other = (_name: string) => '[OTHER]'): string {
  return request.replace(LITERAL, (raw, _quote: string | undefined, quoted: string | undefined, index: number) => {
    const prose = proseAfter(raw, quoted, target, request.slice(0, index));
    const ending = quoted ? '' : raw.slice(literalPath(raw).length);
    return (prose === undefined ? other(raw) : MARKER + (prose && markTarget(prose, target, other))) + ending;
  }).replaceAll(homedir(), '[HOME]');
}

/**
 * Narrowing a plan to one deletion leaves the rest of the message with the host.
 * Only an explicit no proves nothing is left. An unanswered question costs one report turn, not a dropped request.
 */
export async function asksBeyondDeletion(request: string, target: string): Promise<boolean> {
  const { otherWork } = await readTurnSignals('user', markTarget(request, target), DELETION_REMAINDER_QUESTIONS);
  logger.info('Rest of the request after a scoped deletion', {
    reason: otherWork === undefined ? 'unanswered' : otherWork ? 'remains' : 'none',
  });
  return otherWork !== false;
}

export async function foregroundDraftDeletion(request: string, calls: readonly ToolCall[]) {
  const call = calls[0];
  if (calls.length !== 1 || !isBashToolName(call.name) || typeof call.arguments.command !== 'string'
    || request.includes(MARKER)) return unbound('no shared path');
  const paths = operands(call.arguments.command, request);
  if (!paths) return unbound('conflicting target');
  if (!paths.length) return unbound('no shared path');

  const mentions = Array.from(request.matchAll(LITERAL), ({ 0: raw, 2: quoted, index }) => {
    const literal = literalPath(raw, quoted);
    const prose = (path: string) => proseAfter(raw, quoted, path, request.slice(0, index));
    const operand = paths.find(path => prose(path) !== undefined);
    const end = index + literal.length - ((operand && prose(operand)) ?? '').length;
    const path = operand ?? absolutePath(literal);
    return { literal, path, before: request.slice(0, index), tail: quoted ? '' : request.slice(end) };
  });
  const candidates = new Set(mentions.filter(({ literal }) => !literal.endsWith('/'))
    .map(({ path }) => path)
    .filter((path): path is string => !!path && paths.every(p => p === path || p === dirname(path))));
  if (!candidates.size) return unbound(mentions.length ? 'conflicting target' : 'no shared path');
  if (candidates.size !== 1) return unbound('conflicting target');
  const [target] = candidates;
  try {
    if (!(await stat(target)).isFile()) return unbound('conflicting target');
  } catch (error) {
    // A probe may precede file creation. Keep the existing absent-file handoff.
    // A folder probe cannot confirm an absent name that runs on after its extension.
    const unconfirmed = !paths.includes(target) && /\.[a-z\d]{1,8}\p{sc=Han}/iu.test(basename(target));
    if (unconfirmed || (error as NodeJS.ErrnoException).code !== 'ENOENT') return unbound('conflicting target');
  }
  for (const { path, before, tail } of mentions) {
    if (path === target && await mayNameLongerFile(target, before, tail)) return unbound('conflicting target');
  }

  const marked = markTarget(request, target);
  const clause = marked.split(/[，。；！？,;.!?\n]/u).find(part => part.includes(MARKER)) ?? '';
  const { deleteMarked, deleteOther } = await readTurnSignals('user', marked, FILE_DELETION_QUESTIONS);
  // One space or line break for a whole run, so a wall of blanks cannot slow the local rules.
  const local = markTarget(request, target, markOther).replace(/\s+/gu, blank => (blank.includes('\n') ? '\n' : ' '));
  if (deleteOther || sharesDeletion(local)) return unbound('several deletions');
  if (deleteMarked === false) return unbound('not a deletion');
  const classified = deleteMarked === true && deleteOther === false;
  if (!classified) {
    const reason = localRejection(local, clause);
    if (reason) return unbound(reason);
  }
  logger.info('Foreground deletion bound', { reason: classified ? 'classifier' : 'fallback' });

  const draft = /草稿|\bdraft\b/iu.test(clause);
  const english = resolveSessionTaskResultLocale() === 'en';
  const title = english ? (draft ? 'Delete draft' : 'Delete file') : (draft ? '删除草稿' : '删除文件');
  const named = english ? `Delete ${basename(target)}` : `删除 ${basename(target)}`;
  return {
    target,
    title: Array.from(named).length <= 24 ? named : title,
    shortName: title,
    plan: english
      ? `Delete only the ${draft ? 'draft' : 'file'} at "${target}". Stop if refused or unsuccessful. Verify that the file is gone.`
      : `只删除${draft ? '临时草稿' : '文件'}「${target}」。如被拒绝或删除失败就停止。核实文件已删除。`,
  };
}
