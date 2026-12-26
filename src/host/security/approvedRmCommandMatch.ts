import path from 'node:path';
import { parseShellCommand } from './commandParse';
import { sanitizeEnvValue } from '../utils/sanitizeEnv';

const READ_ONLY_PROGRAMS = new Set(['test', '[', 'ls', 'stat', 'echo', 'printf', 'true', ':']);
const PATH_PROGRAMS = new Set(['test', '[', 'ls', 'stat']);
// GNU and macOS short flags that take no value. Exclude ls -I/-T/-w (GNU), -D (macOS),
// and stat -c (GNU), -f/-t (macOS), even when grouped with other flags.
const LS_NO_VALUE_FLAGS = /^-[ABCFGHLNOPQRSUWXZabcdefghiklmnopqrstuvxy]+$/;
const STAT_NO_VALUE_FLAGS = /^-[FLlnqrsx]+$/;
const FILE_TEST_OPERATORS = new Set(['-e', '-f', '-d', '-s', '-L', '-h', '-r']);
const TEST_OPERATORS = new Set(['!', ']', ...FILE_TEST_OPERATORS]);
const RM_PROGRAMS = new Set(['rm', '/bin/rm', '/usr/bin/rm']);
const RM_ALLOWED_FLAGS = new Set(['-f', '-v', '--force', '--verbose', '--']);
const WORD_SEPARATOR = /[ \t\n;&|()<>]/;

/**
 * printf words that mutate shell state: a leading `-v` stores output in a variable and a real `%n`
 * conversion writes the byte count into a variable — a `%` followed only by printf flag/width/
 * precision/length characters, then `n`. A literal trailing n like `exit=%s\n` is safe; `%%n`
 * stays refused. Shared with the approved-rm grant parser so both gates refuse the same shape.
 */
export const PRINTF_STATE_WRITE_WORD = /^-v|%[-+ #0'*.0-9$hljztLq]*n/;

function validatedChildHome(): string | undefined {
  const childHome = process.env.HOME ?? '';
  if (
    !path.isAbsolute(childHome)
    || sanitizeEnvValue(childHome) !== childHome
    || /[\r\n*?[\]]/.test(childHome)
  ) {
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

export function matchesApprovedPathsCommand(
  command: string,
  workingDirectory: string | undefined,
  allowedPaths: ReadonlySet<string>,
  options: { allowRm: boolean },
): { matched: boolean; pathOperands: number; segments: number } {
  let homeMarker = '__approved_rm_home__';
  while (command.includes(homeMarker)) homeMarker += '_';
  const marked = markSafeHomePrefixes(command, homeMarker);
  if (marked.rejected) return { matched: false, pathOperands: 0, segments: 0 };
  const childHome = marked.usedMarker ? validatedChildHome() : undefined;
  if (marked.usedMarker && !childHome) return { matched: false, pathOperands: 0, segments: 0 };
  const parsed = parseShellCommand(marked.source);
  if (parsed.parsingFailed || parsed.trailingOperator || parsed.uncertain.length > 0
    || parsed.writeTargets.length > 0 || parsed.segments.length === 0) {
    return { matched: false, pathOperands: 0, segments: 0 };
  }
  let matched = false;
  let pathOperands = 0;
  const markerPrefix = `${homeMarker}/`;
  // Only plain paths or raw-validated leading ~/, "$HOME/", "${HOME}/" spellings are compared with the approved files;
  // quoted "~" stays starting with '~', and `..` segments remain rejected because path.resolve folds `..` lexically
  // without resolving symlinks that bash traverses at runtime.
  const resolveApprovedPath = (word: string): string | undefined => {
    if (word.startsWith(markerPrefix)) {
      if (!childHome) return undefined;
      const subpath = word.slice(markerPrefix.length);
      if (!subpath || /^\/+$/.test(subpath) || subpath.split('/').includes('..')) return undefined;
      const joined = path.join(childHome, subpath);
      if (joined.split('/').includes('..')) return undefined;
      return allowedPaths.has(path.resolve(joined)) ? joined : undefined;
    }
    if (word.includes(homeMarker) || word.startsWith('~') || word.split('/').includes('..')) return undefined;
    if (!path.isAbsolute(word)) {
      if (!workingDirectory || !path.isAbsolute(workingDirectory)) return undefined;
      return allowedPaths.has(path.resolve(workingDirectory, word)) ? word : undefined;
    }
    return allowedPaths.has(path.resolve(word)) ? word : undefined;
  };
  const approved = (word: string) => resolveApprovedPath(word) !== undefined;
  // `for f in <approved files>; do if [ -e "$f" ]; ...; fi; done`: the list is only approved files, so "$f" is too.
  const loopVars = new Set<string>();
  const optionLikeVars = new Set<string>();
  for (const segment of parsed.segments) {
    let words = segment.words;
    if (segment.redirects.length > 0 || segment.reads.length > 0) return { matched: false, pathOperands: 0, segments: 0 };
    if (words[0] === 'for') {
      const loopVar = words[1] ?? '';
      // Reject loop vars shadowing process.env (especially HOME). Also verify the expanded path
      // cannot word-split or glob if referenced unquoted in the loop body.
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(loopVar) || loopVar === 'HOME' || loopVar in process.env
        || words[2] !== 'in' || words.length < 4) return { matched: false, pathOperands: 0, segments: 0 };
      for (const word of words.slice(3)) {
        const expanded = resolveApprovedPath(word);
        if (expanded?.startsWith('-')) optionLikeVars.add('${' + loopVar + '}');
        if (!expanded || /[\s*?[\]{}\\$`]/.test(expanded) || /[\s*?[\]{}\\$`]/.test(word)) {
          return { matched: false, pathOperands: 0, segments: 0 };
        }
      }
      loopVars.add(loopVar);
      continue;
    }
    if (['do', 'done', 'then', 'else', 'fi'].includes(words[0] ?? '') && words.length === 1) continue;
    while (['if', 'then', 'else', 'do'].includes(words[0] ?? '')) words = words.slice(1);
    const [program = '', ...args] = words;
    const isRm = options.allowRm && RM_PROGRAMS.has(program);
    if (!isRm && !READ_ONLY_PROGRAMS.has(program)) return { matched: false, pathOperands: 0, segments: 0 };
    if (segment.terminator !== null && ![';', '\n', '&&', '||'].includes(segment.terminator)) {
      return { matched: false, pathOperands: 0, segments: 0 };
    }
    const isLoopVar = (word: string) => loopVars.has(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(word)?.[1] ?? '');
    const plain = (word: string) => word.replaceAll('${?}', '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => loopVars.has(name) ? '' : '$');
    if (args.some((word) => /[$`*?{}\\]/.test(plain(word)))) return { matched: false, pathOperands: 0, segments: 0 };
    if (args.some((word) => word.includes(homeMarker) && !approved(word))) return { matched: false, pathOperands: 0, segments: 0 };
    if (program === 'printf' && args.some((word) => PRINTF_STATE_WRITE_WORD.test(word))) {
      return { matched: false, pathOperands: 0, segments: 0 };
    }
    if (isRm) {
      let dashDash = false;
      for (const word of args) {
        if (!dashDash && word === '--') { dashDash = true; continue; }
        if (!dashDash && RM_ALLOWED_FLAGS.has(word)) continue;
        if (!isLoopVar(word) && !approved(word)) return { matched: false, pathOperands: 0, segments: 0 };
        matched = true;
        pathOperands += 1;
      }
      continue;
    }
    if (!PATH_PROGRAMS.has(program)) continue;
    if (program === '[' && args.at(-1) !== ']') return { matched: false, pathOperands: 0, segments: 0 };
    if ((program === 'test' || program === '[') && !args.some((word) => FILE_TEST_OPERATORS.has(word))) {
      return { matched: false, pathOperands: 0, segments: 0 };
    }
    let segmentOperands = 0;
    for (const word of args) {
      if (program === 'test' || program === '[') {
        if (TEST_OPERATORS.has(word)) continue;
      } else {
        if (optionLikeVars.has(word)) return { matched: false, pathOperands: 0, segments: 0 };
        if (word.startsWith('-')) {
          if (program === 'ls' ? LS_NO_VALUE_FLAGS.test(word) : STAT_NO_VALUE_FLAGS.test(word)) continue;
          return { matched: false, pathOperands: 0, segments: 0 };
        }
      }
      if (!isLoopVar(word) && !approved(word)) return { matched: false, pathOperands: 0, segments: 0 };
      segmentOperands += 1;
    }
    if (segmentOperands === 0) return { matched: false, pathOperands: 0, segments: 0 };
    matched = true;
    pathOperands += segmentOperands;
  }
  return { matched, pathOperands, segments: parsed.segments.length };
}

/**
 * True when a shell command performs only deletion (`rm`) and/or read-only existence checks on the
 * exact `deletedPaths` settled for this task, with no other paths, writes, or commands.
 */
export function isApprovedRmTaskShellCommand(
  command: string,
  workingDirectory: string | undefined,
  deletedPaths: readonly string[],
): boolean {
  if (deletedPaths.length === 0) return false;
  const resolvedAllowed: string[] = [];
  for (const target of deletedPaths) {
    if (!path.isAbsolute(target)) {
      if (!workingDirectory || !path.isAbsolute(workingDirectory)) return false;
      resolvedAllowed.push(path.resolve(workingDirectory, target));
    } else {
      resolvedAllowed.push(path.resolve(target));
    }
  }
  const allowed = new Set(resolvedAllowed);
  return matchesApprovedPathsCommand(command, workingDirectory, allowed, { allowRm: true }).matched;
}
