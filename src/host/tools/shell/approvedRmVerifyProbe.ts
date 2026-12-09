import path from 'node:path';
import { parseShellCommand } from '../../security/commandParse';
import { createLogger } from '../../services/infra/logger';
import { sanitizeEnvValue } from '../../utils/sanitizeEnv';

const logger = createLogger('ApprovedRmGrant');
/** Short on purpose: the check this covers runs right after the delete the user just approved. */
const VERIFY_WINDOW_MS = 5 * 60 * 1000;
const approvedRemovals = new Map<string, Map<string, number>>();

/** Remember the literal files a user-approved rm just got a grant for (in memory, per session). */
export function rememberApprovedRmTargets(sessionId: string | undefined, targets: readonly string[], now = Date.now()): void {
  const bucket = approvedRemovals.get(sessionId ?? '') ?? new Map<string, number>();
  for (const target of targets) bucket.set(path.resolve(target), now + VERIFY_WINDOW_MS);
  approvedRemovals.set(sessionId ?? '', bucket);
}

/** Compare only an already resolved path with a grant minted in this session. */
export function hasRecentApprovedRmTarget(sessionId: string, resolvedPath: string, now = Date.now()): boolean {
  return (approvedRemovals.get(sessionId)?.get(resolvedPath) ?? 0) > now;
}

const READ_ONLY_PROGRAMS = new Set(['test', '[', 'ls', 'stat', 'echo', 'printf', 'true', ':']);
const PATH_PROGRAMS = new Set(['test', '[', 'ls', 'stat']);
const TEST_OPERATORS = new Set(['!', ']', '-e', '-f', '-d', '-s', '-L', '-h', '-r']);

/**
 * printf words that mutate shell state: a leading `-v` stores output in a variable and a real `%n`
 * conversion writes the byte count into a variable — a `%` followed only by printf flag/width/
 * precision/length characters, then `n`. A literal trailing n like `exit=%s\n` is safe; `%%n`
 * stays refused. Shared with the approved-rm grant parser so both gates refuse the same shape.
 */
export const PRINTF_STATE_WRITE_WORD = /^-v|%[-+ #0'*.0-9$hljztLq]*n/;

const WORD_SEPARATOR = /[ \t\n;&|()<>]/;

function validatedChildHome(): string | undefined {
  const childHome = process.env.HOME ?? '';
  if (!path.isAbsolute(childHome) || sanitizeEnvValue(childHome) !== childHome || /[\r\n]/.test(childHome)) {
    return undefined;
  }
  return childHome;
}

/**
 * Inspect raw command quoting before parseShellCommand strips quotes and replace only bash-expanded
 * leading home prefixes with `marker`:
 *   - unquoted, unescaped `~/<subpath>` at word start
 *   - double-quoted `"$HOME/<subpath>"`, `"${HOME}/<subpath>"`, `"$HOME"/<subpath>`, `"${HOME}"/<subpath>`
 * Quoted `"~/..."` / `'~/...'`, escaped `\~/...`, unquoted/single-quoted `$HOME/...`, bare `~` or
 * `"$HOME"` / `"$HOME/"`, and any other `$` expansion remain untouched so downstream checks reject them.
 */
function markSafeHomePrefixes(command: string, marker: string): { source: string; usedMarker: boolean; rejected: boolean } {
  let source = '';
  let quote: "'" | '"' | undefined;
  let inComment = false;
  let atWordStart = true;
  let usedMarker = false;

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (inComment) {
      source += ch;
      if (ch === '\n') {
        inComment = false;
        atWordStart = true;
      }
      continue;
    }
    if (quote === "'") {
      source += ch;
      if (ch === "'") quote = undefined;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        source += ch + (command[index + 1] ?? '');
        index += 1;
        continue;
      }
      if (ch === '`' || (ch === '$' && command[index + 1] === '(')) {
        return { source, usedMarker, rejected: true };
      }
      source += ch;
      if (ch === '"') quote = undefined;
      continue;
    }
    if (ch === '#' && atWordStart) {
      inComment = true;
      source += ch;
      continue;
    }
    if (WORD_SEPARATOR.test(ch)) {
      source += ch;
      atWordStart = true;
      continue;
    }
    if (ch === '\\') {
      source += ch + (command[index + 1] ?? '');
      index += 1;
      atWordStart = false;
      continue;
    }
    if (ch === '`' || (ch === '$' && command[index + 1] === '(')) {
      return { source, usedMarker, rejected: true };
    }
    if (ch === "'") {
      quote = "'";
      source += ch;
      atWordStart = false;
      continue;
    }
    if (atWordStart && ch === '~' && command[index + 1] === '/') {
      const afterSlash = command[index + 2];
      if (afterSlash !== undefined && !WORD_SEPARATOR.test(afterSlash)) {
        source += `${marker}/`;
        usedMarker = true;
        index += 1;
        atWordStart = false;
        continue;
      }
    }
    if (atWordStart && ch === '"') {
      const innerMatch = /^"(?:\$HOME|\$\{HOME\})\//.exec(command.slice(index));
      if (innerMatch) {
        const afterSlash = command[index + innerMatch[0].length];
        const nextAfterQuote = command[index + innerMatch[0].length + 1];
        const bareHomeSlash = afterSlash === '"' && (nextAfterQuote === undefined || WORD_SEPARATOR.test(nextAfterQuote));
        if (afterSlash !== undefined && !bareHomeSlash) {
          source += `"${marker}/`;
          usedMarker = true;
          quote = '"';
          index += innerMatch[0].length - 1;
          atWordStart = false;
          continue;
        }
      }
      const splitMatch = /^"(?:\$HOME|\$\{HOME\})"\//.exec(command.slice(index));
      if (splitMatch) {
        const afterSlash = command[index + splitMatch[0].length];
        if (afterSlash !== undefined && !WORD_SEPARATOR.test(afterSlash)) {
          source += `"${marker}"/`;
          usedMarker = true;
          index += splitMatch[0].length - 1;
          atWordStart = false;
          continue;
        }
      }
      quote = '"';
      source += ch;
      atWordStart = false;
      continue;
    }
    if (ch === '"') {
      quote = '"';
      source += ch;
      atWordStart = false;
      continue;
    }
    source += ch;
    atWordStart = false;
  }

  return { source, usedMarker, rejected: quote !== undefined };
}

/**
 * True when `command` only checks (test / [ / ls / stat, plus echo/printf of text) files that the
 * user approved for deletion earlier in this session. A `for` loop is covered only when every list item is such a file. Redirects to files, expansions and any
 * other path stay on the normal approval path.
 */
export function isApprovedRmVerifyProbe(command: string, workingDirectory: string, sessionId: string | undefined, now = Date.now()): boolean {
  const bucket = approvedRemovals.get(sessionId ?? '');
  if (!bucket) return false;
  for (const [target, expiry] of bucket) if (expiry <= now) bucket.delete(target);
  if (bucket.size === 0) return false;
  let homeMarker = '__approved_rm_home__';
  while (command.includes(homeMarker)) homeMarker += '_';
  const marked = markSafeHomePrefixes(command, homeMarker);
  if (marked.rejected) return false;
  const childHome = marked.usedMarker ? validatedChildHome() : undefined;
  if (marked.usedMarker && !childHome) return false;
  const parsed = parseShellCommand(marked.source);
  if (parsed.parsingFailed || parsed.trailingOperator || parsed.uncertain.length > 0
    || parsed.writeTargets.length > 0 || parsed.segments.length === 0) return false;
  let pathOperands = 0;
  const markerPrefix = `${homeMarker}/`;
  // Only plain paths or raw-validated leading ~/, "$HOME/", "${HOME}/" spellings are compared with the approved files;
  // quoted "~" stays starting with '~' and `..` segments remain rejected because path.resolve folds symlinks.
  const resolveApprovedPath = (word: string): string | undefined => {
    if (word.startsWith(markerPrefix)) {
      if (!childHome) return undefined;
      const subpath = word.slice(markerPrefix.length);
      if (!subpath || /^\/+$/.test(subpath) || subpath.split('/').includes('..')) return undefined;
      const joined = path.join(childHome, subpath);
      if (joined.split('/').includes('..')) return undefined;
      return bucket.has(path.resolve(workingDirectory, joined)) ? joined : undefined;
    }
    if (word.includes(homeMarker) || word.startsWith('~') || word.split('/').includes('..')) return undefined;
    return bucket.has(path.resolve(workingDirectory, word)) ? word : undefined;
  };
  const approved = (word: string) => resolveApprovedPath(word) !== undefined;
  // `for f in <approved files>; do if [ -e "$f" ]; ...; fi; done`: the list is only approved files, so "$f" is too.
  const loopVars = new Set<string>();
  for (const segment of parsed.segments) {
    let words = segment.words;
    if (segment.redirects.length > 0 || segment.reads.length > 0) return false;
    if (words[0] === 'for') {
      const loopVar = words[1] ?? '';
      // Reject loop vars shadowing process.env (especially HOME). Also verify the expanded path
      // cannot word-split or glob if referenced unquoted in the loop body.
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(loopVar) || loopVar === 'HOME' || loopVar in process.env
        || words[2] !== 'in' || words.length < 4) return false;
      for (const word of words.slice(3)) {
        const expanded = resolveApprovedPath(word);
        if (!expanded || /[\s*?[\]{}\\$`]/.test(expanded) || /[\s*?[\]{}\\$`]/.test(word)) return false;
      }
      loopVars.add(loopVar);
      continue;
    }
    if (['do', 'done', 'then', 'else', 'fi'].includes(words[0] ?? '') && words.length === 1) continue;
    while (['if', 'then', 'else', 'do'].includes(words[0] ?? '')) words = words.slice(1);
    const [program = '', ...args] = words;
    if (!READ_ONLY_PROGRAMS.has(program)) return false;
    if (segment.terminator !== null && ![';', '\n', '&&', '||'].includes(segment.terminator)) return false;
    const isLoopVar = (word: string) => loopVars.has(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(word)?.[1] ?? '');
    const plain = (word: string) => word.replaceAll('${?}', '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => loopVars.has(name) ? '' : '$');
    if (args.some((word) => /[$`*?{}\\]/.test(plain(word)))) return false;
    if (args.some((word) => word.includes(homeMarker) && !approved(word))) return false;
    if (program === 'printf' && args.some((word) => PRINTF_STATE_WRITE_WORD.test(word))) return false;
    if (!PATH_PROGRAMS.has(program)) continue;
    if (program === '[' && args.at(-1) !== ']') return false;
    for (const word of args) {
      if (program === 'test' || program === '[' ? TEST_OPERATORS.has(word) : /^-[A-Za-z]+$/.test(word)) continue;
      if (!isLoopVar(word) && !approved(word)) return false;
      pathOperands += 1;
    }
  }
  if (pathOperands === 0) return false;
  logger.info(`APPROVED_RM_VERIFY_EXEMPTION ${JSON.stringify({ pathOperands, segments: parsed.segments.length })}`);
  return true;
}
