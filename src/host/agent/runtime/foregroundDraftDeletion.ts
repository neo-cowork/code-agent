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
const ZH_LEAD = String.raw`(?:(?:请|先|帮我|帮忙|麻烦|在前台|用 ?Bash)\s*)*`;
const ZH_FILE = String.raw`(?:这个|那个|沙盒|主目录|桌面|上|里|的|临时|草稿|文件)*\s*`;
/** A whole sentence that only orders this deletion. Questions, reports, exceptions and alternatives do not fit. */
const PLAIN_ORDER = [
  String.raw`(?:(?:please|first|now)\s+)*(?:delete|remove)\s+(?:(?:the|my|this|that|old|temp|temporary|draft|file|at)\s+)*${TARGET}(?:\s+(?:first|now|please|for me))*`,
  String.raw`${ZH_LEAD}(?:删除|删掉)${ZH_FILE}${TARGET}`,
  String.raw`${ZH_LEAD}(?:[把将]${ZH_FILE})?${TARGET}\s*(?:删除|删掉)吧?`,
].map(order => new RegExp(`^${order}$`, 'iu'));

function localRejection(marked: string, clause: string) {
  const count = (text: string) => text.match(/删除|删掉|\b(?:delete|remove)\b/giu)?.length ?? 0;
  if (count(marked) > 1) return 'several deletions';
  // A parenthetical can separate a negation from its verb.
  if (!count(clause) || /不|别|勿|禁止|如果|是否|\b(?:no|not|never|if|without)\b|n['’]t/iu.test(marked)) {
    return 'not a deletion';
  }
  // A comma or newline can join bare filenames on either side of the marker.
  // Only separate a follow-up at a sentence boundary or explicit sequencing cue.
  const action = marked.split(/[。；！;!]|(?<=[？?])|\.(?=\s|$)|[,，\n]?\s*(?=\bthen\b|然后)/iu)
    .find(part => part.includes(MARKER)) ?? '';
  if (/\[OTHER\]|[,，、\n]|\b(?:and|or)\b|和|或|以及/iu.test(action.trim())) return 'several deletions';
  if (!PLAIN_ORDER.some(order => order.test(action.trim()))) return 'not a deletion';
}

function unbound(reason: string) {
  logger.info('Foreground deletion not bound', { reason });
  return undefined;
}

/** Paths stay on this machine. The classifier only sees which mention is the target. */
function markTarget(request: string, target: string): string {
  return request.replace(LITERAL, (raw, _quote: string | undefined, quoted: string | undefined, index: number) => {
    const prose = proseAfter(raw, quoted, target, request.slice(0, index));
    const ending = quoted ? '' : raw.slice(literalPath(raw).length);
    return (prose === undefined ? '[OTHER]' : MARKER + (prose && markTarget(prose, target))) + ending;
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
  if (deleteOther) return unbound('several deletions');
  if (deleteMarked === false) return unbound('not a deletion');
  const classified = deleteMarked === true && deleteOther === false;
  if (!classified) {
    const reason = localRejection(marked, clause);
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
