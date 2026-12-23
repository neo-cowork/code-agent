import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../../../shared/contract';
import { listTerminatorAfter, parseShellCommand, type ParsedShellCommand, type ShellExecution } from '../../../security/commandParse';
import { extractApprovedRmTargets } from '../../shell/sandboxEscalation';
import { isBashToolName } from '../../toolNames';
import { BACKGROUND_TASK_MAX_LEFTOVER_PATHS } from '../../../../shared/constants';
import { recordApprovedRmSettlementTargets, settleUnlocatedDelete, type UncertainDelete } from '../../../session/approvedRmSettlementTargets';

/** rm's own options never change which paths it names, and the approval parser admits only -f/-v. */
const RM_OPTION_WORDS = /(^|[\s;&|(])((?:\/usr)?(?:\/bin\/)?rm)((?:[ \t]+(?:-[A-Za-z]+|--[a-z]+(?:-[a-z]+)*(?:=[^\s;&|()]+)?))+)(?=[ \t])/g;

/**
 * The line a program prints for each path it tried and failed to delete, and only for those. Shell
 * utilities: GNU quotes the path ('…', or ‘…’ under a UTF-8 locale), BSD/macOS prints it bare, so the
 * bare form goes last. Node names the system call. Python names only the path, so its line counts only
 * for a path its own script passes to a delete call (see `scriptAnchors`).
 */
const FAILURE_LINES: ReadonlyArray<{ pattern: RegExp; read: (match: RegExpExecArray) => Failure }> = [
  {
    pattern: /^(?:\S*\/)?(rm|unlink|rmdir|find): (?:cannot remove|cannot unlink|failed to remove|cannot delete) ['‘](.+)['’]: ([^:]+)$/,
    read: ([, program, reported, reason]) => ({ program, reported, reason }),
  },
  {
    pattern: /^(?:\S*\/)?(find): -delete: (?:unlink|rmdir)\((.+)\): ([^:]+)$/,
    read: ([, program, reported, reason]) => ({ program, reported, reason }),
  },
  { pattern: /^(?:\S*\/)?(rm|unlink|rmdir): (.+): ([^:]+)$/, read: ([, program, reported, reason]) => ({ program, reported, reason }) },
  { pattern: /\bE[A-Z]+: ([^,]+), (?:unlink|rmdir|rm) '([^']+)'/, read: ([, reason, reported]) => ({ program: 'node', reported, reason }) },
  { pattern: /^\w+Error: \[Errno \d+\] ([^:]+): '(.+)'$/, read: ([, reason, reported]) => ({ program: 'python', reported, reason }) },
];
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);
const COMPOUND_OPENERS = new Set(['{', 'if', 'for', 'while', 'until']);
const COMPOUND_CLOSERS = new Set(['}', 'fi', 'done']);
const DIRECTORY_CHANGES = new Set(['cd', 'pushd', 'popd']);
const EXEC_FLAGS = new Set(['-exec', '-ok', '-execdir', '-okdir']);
const SCRIPT_FLAGS = new Set(['-c', '-e', '--eval', '-p', '--print']);
const PYTHON_DELETES = /\b(?:os\.(?:unlink|remove|rmdir|removedirs)|shutil\.rmtree)\s*\(\s*r?(['"])([^'"\n]+)\1|\bPath\s*\(\s*r?(['"])([^'"\n]+)\3\s*\)\s*\.\s*(?:unlink|rmdir)\s*\(/dg;
const NODE_DELETES = /\b(?:unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync)\s*\(\s*(['"`])([^'"`\n]+)\1/dg;
const NODE_DELETE_CALLS = /\b(?:unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync)\s*\(/g;
/** Every folder change of a script; the path is read only when it is one literal (`os.chdir('sub')`, `process.chdir('sub')`). */
const SCRIPT_CHDIRS = /\bf?chdir\s*\((?:\s*r?(['"`])([^'"`\n]+)\1\s*\))?/dg;
const DELETE_CALLS = /\b(?:unlink|rm|rmdir|remove|removedirs|rmtree)(?:Sync)?\s*\(/;

interface Failure {
  program: string;
  reported: string;
  reason: string;
}

/** A path the program was given; a reported path is accepted when it is that path or inside it. */
type Anchor = (candidate: string) => boolean;

/**
 * Where a program runs. `directory` is certain unless `possibleDirectories` is set: then the program ran in one of
 * those, a relative failure is recorded without naming a file, and `directory` only compares spellings.
 */
interface Place {
  directory: string | undefined;
  possibleDirectories?: string[];
  /** `possibleDirectories` may miss the real one: the folder was computed. */
  unlocated?: boolean;
}

/** One run of a delete program: where it ran and which paths it was handed (`any`: not knowable). */
interface DeleteInvocation extends Place {
  program: string;
  anchors: Anchor[] | 'any';
  bulk?: boolean;
  execution?: ShellExecution;
}

function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

function isFolder(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function accessError(target: string): string | undefined {
  try {
    accessSync(target, constants.W_OK);
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
}

/** Gone for certain; a path that cannot be read may still be there. */
function isGone(file: string): boolean {
  try {
    lstatSync(file);
    return false;
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
  }
}

/** The disk itself shows why deleting this file is refused: it is locked, or its folder takes no changes. */
function refusesDelete(file: string): boolean {
  return !isGone(file)
    && (accessError(file) === 'EPERM' || ['EPERM', 'EACCES'].includes(accessError(path.dirname(file)) ?? ''));
}

/**
 * The file a program reaches from `base`. `..` leaves the folder a link points to, not the one that holds
 * the link, so `link/../x` is walked on disk; a path that lands where it is spelled keeps its spelling.
 */
function realTarget(base: string, value: string): string {
  const spelled = path.resolve(base, value);
  const parts = value.split(path.sep);
  if (!parts.includes('..')) return spelled;
  const name = parts.pop() ?? '';
  let folder = path.isAbsolute(value) ? path.sep : realFolder(base);
  for (const part of parts) folder = realFolder(path.join(folder, part));
  const real = path.resolve(folder, name);
  return path.join(realFolder(path.dirname(spelled)), path.basename(spelled)) === real ? spelled : real;
}

/** `glob`: the shell expands this word (see `shellWords`); any other word is the path itself, brackets and all. */
function anchorFor(operand: string, directory: string | undefined, glob: string | undefined): Anchor | undefined {
  const literal = operand.replace(/^~(?=\/|$)/, () => homedir());
  if (/[$`]/.test(literal) || (!path.isAbsolute(literal) && !directory)) return undefined;
  if (glob) {
    // The folders up to the last `..` are walked on disk; neither they nor the working directory are part of the pattern.
    const parts = glob.split(path.sep);
    const start = parts.lastIndexOf('..') + 1;
    const lead = parts.slice(0, start).join(path.sep);
    if (/[*?[]/.test(lead)) return undefined;
    const root = start ? realTarget(directory ?? path.sep, lead) : directory ?? path.sep;
    const pattern = path.posix.normalize(parts.slice(start).join(path.sep));
    return (candidate) => {
      let relative = path.isAbsolute(pattern) ? candidate : path.relative(root, candidate);
      while (relative && relative !== path.dirname(relative)) {
        if (path.posix.matchesGlob(relative, pattern)) return true;
        relative = path.dirname(relative);
      }
      return false;
    };
  }
  const resolved = realTarget(directory ?? path.sep, literal);
  return (candidate) => candidate === resolved || candidate.startsWith(`${resolved}${path.sep}`);
}

interface ShellWord {
  value: string;
  /** Holds a glob character outside quotes; only such a word is expanded by the shell. */
  glob: string | undefined;
}

interface ShellSyntax {
  expansionOffsets: number[];
  firstOperator?: string;
}

/**
 * The command's words in order, each marked when it holds a glob character outside quotes:
 * `'report[1].csv'`, `"a*"` and `\*` reach the program as typed. A `-c`/`eval` script's own words
 * follow it, as the shell running it reads them.
 */
function shellWords(command: string, words: ShellWord[] = [], syntax?: ShellSyntax): ShellWord[] {
  let value = '';
  let started = false;
  let pattern = '';
  let glob = false;
  const literal = (char: string) => {
    value += char;
    pattern += /[*?[\]]/.test(char) ? `[${char}]` : char;
  };
  let script = false;
  let scriptNext = false;
  let quote: string | undefined;
  const end = () => {
    if (!started) return;
    words.push({ value, glob: glob ? pattern : undefined });
    pattern = '';
    if (script) shellWords(value, words);
    scriptNext = /^(?:-[A-Za-z]*c|eval)$/.test(value);
    value = '';
    started = false;
    glob = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    // A backslash-newline outside single quotes is a line continuation: the shell drops both.
    if (quote !== "'" && char === '\\' && command[index + 1] === '\n') {
      index += 1;
      continue;
    }
    if (quote) {
      if (quote === '"' && /[$`]/.test(char)) syntax?.expansionOffsets.push(index);
      if (char === quote) quote = undefined;
      else literal(quote === '"' && char === '\\' && /[$`"\\]/.test(command[index + 1] ?? '') ? command[++index] : char);
      continue;
    }
    if (!started && char === '#') {
      const newline = command.indexOf('\n', index);
      index = newline < 0 ? command.length : newline - 1;
      continue;
    }
    if (/[\s;&|()<>]/.test(char)) {
      if (syntax && /[;&|()<>\n]/.test(char)) syntax.firstOperator ??= char;
      end();
      continue;
    }
    if (!started) {
      started = true;
      script = scriptNext;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === '\\') literal(command[++index] ?? '');
    else {
      if (/[*?[]/.test(char)) glob = true;
      if (/[*?[$`{}]/.test(char) || (char === '~' && !value)) syntax?.expansionOffsets.push(index);
      value += char;
      pattern += char;
    }
  }
  end();
  return words;
}

/** Only a denied direct rm has no utility diagnostic. Keep approval parsing unchanged. */
function refusedLiteralRmTargets(command: string, cwd: string, result: ToolResult): string[] {
  if (result.success || !(result.metadata?.executionStarted === false || /^(?:Denied|Blocked):/i.test(result.error ?? ''))) return [];
  if (!command.includes('[') && !/[<>]/.test(command)) return [];
  const parsed = parseShellCommand(command);
  const [first] = parsed.segments;
  if (parsed.parsingFailed || !first || !['rm', '/bin/rm', '/usr/bin/rm'].includes(first.words[0])) return [];
  // Only the parser's leading argv can name targets. Redirects (including fd numbers)
  // can occur between operands. Mask potential expansions and compare by argv
  // position so even a redirect with the same spelling cannot supply an operand's quoting.
  const syntax: ShellSyntax = { expansionOffsets: [] };
  const typed = shellWords(command, [], syntax);
  // A descriptor duplication consumes words but adds no file to redirects or reads.
  const redirected = first.redirects.length || first.reads.length || syntax.firstOperator === '<' || syntax.firstOperator === '>';
  if (!redirected && first.words.some((value, i) => typed[i]?.value !== value)) return [];
  const { expansionOffsets } = syntax;
  let words = first.words;
  if (expansionOffsets.length) {
    const masked = command.split('');
    for (const offset of expansionOffsets) {
      if (redirected || /[*?[]/.test(command[offset])) masked[offset] = 'x';
    }
    const comparison = parseShellCommand(masked.join(''));
    const literal = comparison.segments[0]?.words;
    if (comparison.parsingFailed || literal?.length !== words.length) return [];
    words = words.filter((value, index) => value === literal[index]);
  }
  const endOptions = first.words[1] === '--';
  const operands = words.slice(endOptions ? 2 : 1);
  if (!redirected && !operands.some(value => value.includes('['))) return [];
  return operands.filter(value => value && (!value.startsWith('-') || endOptions) && (redirected || !/^~|[$`{}]/.test(value)))
    .map(value => path.resolve(cwd, value));
}

/** Operands of rm/unlink/rmdir; a variable operand (a loop's `"$f"`) can name anything. */
function operandAnchors(args: readonly string[], directory: string | undefined, globs: readonly (string | undefined)[]): Anchor[] | 'any' {
  const anchors: Anchor[] = [];
  let options = true;
  for (const [index, arg] of args.entries()) {
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-') && arg !== '-') continue;
    if (/[$`]/.test(arg)) return 'any';
    const anchor = anchorFor(arg, directory, globs[index]);
    if (anchor) anchors.push(anchor);
  }
  return anchors;
}

/** find's search roots (`.` when none is given); everything it reports lies under one of them. */
function findRootAnchors(args: readonly string[], directory: string | undefined, globs: readonly (string | undefined)[]): Anchor[] {
  const start = args.findIndex((arg) => !/^-[HLPEXdsx]+$/.test(arg));
  const rest = start < 0 ? [] : args.slice(start);
  const end = rest.findIndex((arg) => arg.startsWith('-') || arg === '(' || arg === '!');
  const roots = end < 0 ? rest : rest.slice(0, end);
  return (roots.length ? roots : ['.'])
    .map((root, index) => anchorFor(root, directory, roots.length ? globs[start + index] : undefined))
    .filter((anchor) => anchor !== undefined);
}

/**
 * The script with its comments and the insides of its string literals blanked, same length: a delete
 * or chdir call counts only where the script really makes one (`# os.unlink('x')` and
 * `print('os.unlink("x")')` make none), and the literal it passes is read back at the same position.
 */
function scriptCode(script: string, node: boolean): string {
  const [comments, quotes] = node ? [/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y, /['"`]/y] : [/#[^\n]*/y, /'''|"""|['"]/y];
  const at = (pattern: RegExp, index: number) => {
    pattern.lastIndex = index;
    return pattern.exec(script)?.[0];
  };
  let code = '';
  let index = 0;
  while (index < script.length) {
    const comment = at(comments, index);
    const quote = at(quotes, index);
    if (comment) {
      code += ' '.repeat(comment.length);
      index += comment.length;
    } else if (quote) {
      let end = index + quote.length;
      while (end < script.length && !script.startsWith(quote, end)) end += script[end] === '\\' ? 2 : 1;
      end = Math.min(end, script.length);
      code += quote + ' '.repeat(end - index - quote.length) + script.slice(end, end + quote.length);
      index = end + quote.length;
    } else {
      code += script[index];
      index += 1;
    }
  }
  return code;
}

/** The literal a call match passes (its first quoted group that took part), read from the original script. */
function callLiteral(script: string, call: RegExpExecArray): string | undefined {
  const span = call.indices?.[2] ?? call.indices?.[4];
  return span && script.slice(span[0], span[1]);
}

/** Literal paths an inline script passes to a delete call; a printed example never fails, so only a real failure line can match one. */
function scriptAnchors(script: string, deletes: readonly RegExpExecArray[], directory: string | undefined): Anchor[] {
  return deletes
    .map((call) => callLiteral(script, call))
    .filter((literal): literal is string => literal !== undefined)
    // A string literal of the script is never expanded: `os.unlink('report[1].csv')` names that file.
    .map((literal) => anchorFor(literal, directory, undefined))
    .filter((anchor) => anchor !== undefined);
}

/** A literal `cd` target from the running directory; anything that expands is unknown. */
function changeDirectory(from: string, target: string): string | undefined {
  const literal = target.replace(/^(?:~|\$\{HOME\})(?=\/|$)/, () => homedir());
  return /[$`*?{}[\]~]/.test(literal) ? undefined : path.resolve(from, literal);
}

/** The command word and operands of a shell command, past reserved words (`then cd`, `{ cd`) and `builtin`. */
function plainWords(execution: ShellExecution): string[] {
  let words = [execution.program, ...execution.args];
  while (words.length > 1 && (SHELL_KEYWORDS.has(words[0]) || words[0] === '{' || words[0] === 'builtin' || words[0] === 'command')) {
    words = words.slice(1);
  }
  return words;
}

/**
 * A simple command that changes directory: its command word is cd/pushd/popd. A word in an operand
 * (`report-cd.csv`) or a quoted argument (`echo 'cd'`) is no command word; a `-c`/`eval` script's own
 * commands are executions too.
 */
function changesDirectory(execution: ShellExecution): boolean {
  return DIRECTORY_CHANGES.has(path.posix.basename(plainWords(execution)[0]));
}

/** Folders a computed change may mean: the command's words, the strings of its script, home and the temp folder. */
function namedFolders(command: string, strings: readonly string[] = []): string[] {
  const words = shellWords(command).map(({ value }) => value.replace(/^\w+=/, ''));
  return [...strings, ...words].map((word) => word.replace(/^~(?=\/|$)/, () => homedir())).concat(homedir(), tmpdir());
}

/** One folder change: where it leads from a folder (`undefined`: computed), and whether it is sure to have happened. */
interface FolderChange {
  target: (from: string) => string | undefined;
  always: boolean;
}

/** Every folder a delete could run in: a change that surely happened replaces the candidates, any other adds to them. */
function foldersAfter(from: readonly string[], changes: readonly FolderChange[], named: readonly string[]): Pick<Place, 'unlocated'> & { possibleDirectories: string[] } {
  let folders = [...from];
  let unlocated = false;
  for (const { target, always } of changes) {
    const next = folders.flatMap((folder) => {
      const known = target(folder);
      if (known !== undefined) return [known];
      unlocated = true;
      return named.map((name) => realTarget(folder, name)).filter(isFolder);
    });
    folders = [...new Set(always ? next : [...folders, ...next])];
    if (folders.length > BACKGROUND_TASK_MAX_LEFTOVER_PATHS) {
      return { possibleDirectories: folders.slice(0, BACKGROUND_TASK_MAX_LEFTOVER_PATHS), unlocated: true };
    }
  }
  return { possibleDirectories: folders, unlocated };
}

/** The last segment that runs only if segment `start` succeeded: an `&&` chain with its pipelines, loops and groups. */
function guardedThrough({ segments }: ParsedShellCommand, start: number): number {
  let depth = 0;
  for (let index = start; index < segments.length; index += 1) {
    for (const word of segments[index].words) {
      if (COMPOUND_OPENERS.has(word)) depth += 1;
      else if (COMPOUND_CLOSERS.has(word)) depth -= 1;
      else if (!SHELL_KEYWORDS.has(word)) break;
    }
    if (depth === 0 && !['&&', '|', '|&'].includes(segments[index].terminator ?? '')) return index;
  }
  return segments.length - 1;
}

/** The segment each execution comes from: a `bash -c` segment holds several, a bare assignment none. */
function executionSegments({ segments }: ParsedShellCommand): number[] {
  return segments.flatMap(({ words }, index) =>
    parseShellCommand(words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(' ')).executions.map(() => index));
}

/**
 * Where each program of the command runs. Certain without any cd/pushd/popd, and for a program that only runs
 * once the command's opening `cd <dir>` worked (`cd reports && unlink x`). After `;`, a new line or `||` the
 * program runs even when that cd failed, and a cd behind a condition, in a pipeline, a subshell or `bash -c '…'`
 * may not have moved it: a path is never guessed between those folders.
 */
function executionPlaces(parsed: ParsedShellCommand, command: string, cwd: string, printed: string): Place[] {
  const changes = parsed.executions.filter(changesDirectory);
  if (changes.length === 0) return parsed.executions.map(() => ({ directory: cwd }));
  const from = executionSegments(parsed);
  const opening = parsed.segments[from[0]];
  // A list ending in `&` (`cd sub && true &`) runs in a background subshell: its cd never reaches the rest.
  const background = listTerminatorAfter(parsed.segments.map((segment) => segment.terminator), from[0] ?? 0) === '&';
  const opens = from.length === parsed.executions.length && changes.length === 1 && changes[0] === parsed.executions[0] && !parsed.parsingFailed && !background
    && opening?.words.length === 2 && opening.words[0] === 'cd' && opening.terminator !== '|' && opening.terminator !== '|&';
  const named = namedFolders(command);
  if (!opens) {
    const moves = changes.map(plainWords).filter(([program]) => program !== 'popd').map((words): FolderChange => ({
      target: (folder) => (words.length === 2 ? changeDirectory(folder, words[1]) : undefined), always: false,
    }));
    return parsed.executions.map(() => ({ directory: cwd, ...foldersAfter([cwd], moves, named) }));
  }
  const typed = opening.words[1];
  const moved = foldersAfter([cwd], [{ target: (folder) => changeDirectory(folder, typed), always: true }], named);
  // A cd that fails says so, unless its errors are sent elsewhere.
  const refused = printed.split('\n').some((line) => /(?:^|[\s:])cd:/.test(line) && (moved.unlocated || line.includes(path.posix.basename(typed))));
  const loose: Place = refused ? { directory: cwd, possibleDirectories: [cwd] }
    : { directory: cwd, ...moved, possibleDirectories: [...(opening.redirects.length ? [cwd] : []), ...moved.possibleDirectories] };
  const chained: Place = moved.unlocated ? { directory: cwd, ...moved } : { directory: moved.possibleDirectories[0] };
  const last = guardedThrough(parsed, from[0]);
  return from.map((segment) => (segment <= last ? chained : loose));
}

/** What follows a call's closing parenthesis (string contents are blanked, so every parenthesis is code). */
function afterCall(code: string, call: RegExpExecArray): string {
  let depth = 0;
  for (let index = code.indexOf('(', call.index); index >= 0 && index < code.length; index += 1) {
    if (code[index] === '(') depth += 1;
    else if (code[index] === ')' && --depth === 0) return code.slice(index + 1);
  }
  return '';
}

/** A Node statement that always lets the next one run: a complete declaration, print or earlier folder change. */
function isNodeSetupStep(step: string): boolean {
  const text = step.trim();
  const balanced = ['()', '[]', '{}'].every(([open, close]) => text.split(open).length === text.split(close).length);
  return !text || (balanced && /^(?:(?:const|let|var)\s|(?:console\.\w+|process\.chdir)\s*\().*[\w$)\]}'"`]$/.test(text));
}

/**
 * Whether a script's folder change always runs, and before any delete: a bare top-level statement in Python; in
 * Node only after setup steps, because a condition can guard the call from another line, a short circuit or a
 * function that never runs. A change that throws ends the script, so it leaves no delete failure behind.
 * Never infer the branch from a marker's state after the command finished.
 */
function alwaysChangesFolder(code: string, change: RegExpExecArray, node: boolean): boolean {
  const before = code.slice(0, change.index);
  if (DELETE_CALLS.test(before)) return false;
  if (node) {
    if (!/\bprocess\.$/.test(before)) return false;
    const steps = before.slice(0, -'process.'.length).split(/[;\n]/);
    return !steps.pop()?.trim() && steps.every(isNodeSetupStep);
  }
  const line = before.slice(before.lastIndexOf('\n') + 1);
  return /^(?:\S[^:]*;\s*)?os\.$/.test(line) && /^\s*(?:;|$)/.test(afterCall(code, change).split('\n', 1)[0]);
}

function inlineDelete(script: string, node: boolean, place: Place, command: string): DeleteInvocation[] {
  const code = scriptCode(script, node);
  const deletes = [...code.matchAll(node ? NODE_DELETES : PYTHON_DELETES)];
  const changes = [...code.matchAll(SCRIPT_CHDIRS)].map((change) => {
    const typed = callLiteral(script, change);
    const literal = typed !== undefined && !/[$`~]/.test(typed) ? typed : undefined;
    return { literal, target: (from: string) => (literal === undefined ? undefined : realTarget(from, literal)), always: alwaysChangesFolder(code, change, node) };
  });
  let where = place;
  if (changes.length && place.directory) {
    const strings = [...code.matchAll(/(['"`])( *)\1/g)].map((match) => script.slice(match.index + 1, match.index + 1 + match[2].length));
    const moved = foldersAfter(place.possibleDirectories ?? [place.directory], changes, namedFolders(command, strings));
    // Certain only after one literal change that always runs and lands where it is spelled.
    const [{ always, literal }] = changes;
    const spelled = path.resolve(place.directory, literal ?? '');
    const certain = !place.possibleDirectories && changes.length === 1 && always && literal !== undefined && moved.possibleDirectories[0] === spelled;
    where = certain ? { directory: spelled } : { directory: place.directory, ...moved, unlocated: moved.unlocated || place.unlocated };
  }
  const run = { ...where, program: node ? 'node' : 'python' };
  const invocations: DeleteInvocation[] = [{ ...run, anchors: scriptAnchors(script, deletes, where.directory) }];
  // Node names the failed delete call itself, so a computed operand (`files.forEach((f) => unlinkSync(f))`) is still
  // proven by its line. A Python line can come from any refused call and counts only for a literal operand.
  if (node && (code.match(NODE_DELETE_CALLS) ?? []).length > deletes.length) invocations.push({ ...run, anchors: 'any', bulk: true });
  return invocations;
}

/** Every run of a delete program in the command, read from the same parse the approval rules use. */
function deleteInvocations(command: string, cwd: string, printed: string): DeleteInvocation[] {
  const heredoc = /^\s*(?:\S*\/)?(python[\d.]*|node)\s+(?:-\s*)?<<\s*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n\3[ \t]*(?:\n([\s\S]*))?$/.exec(command);
  if (heredoc) {
    const [, program, , , tail, script, after = ''] = heredoc;
    // What follows on the opening line (`<<'PY'; echo "exit=$?"`) and after the closing word runs in the shell.
    const rest = [/^\s*(?:;|&&|\|\|)(.*)$/.exec(tail)?.[1] ?? '', after].join('\n').trim();
    return [...inlineDelete(script, program === 'node', { directory: cwd }, command), ...(rest ? deleteInvocations(rest, cwd, printed) : [])];
  }
  const parsed = parseShellCommand(command);
  const places = executionPlaces(parsed, command, cwd, printed);
  const typed = shellWords(command);
  let cursor = 0;
  const invocations: DeleteInvocation[] = [];
  for (const [position, execution] of parsed.executions.entries()) {
    const place = { ...(places[position] ?? { directory: undefined }), execution };
    const { directory } = place;
    let words = [execution.program, ...execution.args];
    // Quoting is per occurrence: each word is the next typed word of that value (`ls report[1].csv &&
    // unlink 'report[1].csv'` lists a pattern, then unlinks the file). A word the parse rewrote is read as typed.
    let globs = words.map((word) => {
      const index = typed.findIndex((candidate, at) => at >= cursor && candidate.value === word);
      if (index < 0) return undefined;
      cursor = index + 1;
      return typed[index].glob;
    });
    while (words.length > 1 && SHELL_KEYWORDS.has(words[0])) {
      words = words.slice(1);
      globs = globs.slice(1);
    }
    const program = path.posix.basename(words[0]);
    const args = words.slice(1);
    const argGlobs = globs.slice(1);
    if (program === 'rm' || program === 'unlink' || program === 'rmdir') {
      // xargs hands over paths read from stdin: they are not in the command.
      const stdin = execution.wrappers.some((wrapper) => path.posix.basename(wrapper) === 'xargs');
      if (stdin) {
        invocations.push({ ...place, program, bulk: true, anchors: 'any' });
      } else {
        // A wildcard elsewhere in the command must not hide an explicit directory operand.
        const literals = args.filter((arg, index) => !argGlobs[index] && !/[$`]/.test(arg));
        invocations.push({ ...place, program, anchors: operandAnchors(literals, directory, []) });
        if (literals.length !== args.length) {
          invocations.push({ ...place, program, bulk: true, anchors: operandAnchors(args, directory, argGlobs) });
        }
      }
    } else if (program === 'find') {
      const roots = findRootAnchors(args, directory, argGlobs);
      if (args.includes('-delete')) invocations.push({ ...place, program, anchors: roots, bulk: true });
      args.forEach((arg, index) => {
        const flag = args[index - 1] ?? '';
        if (!EXEC_FLAGS.has(flag) || !['rm', 'unlink', 'rmdir'].includes(path.posix.basename(arg))) return;
        // -execdir runs in each match's own directory and passes `./name`.
        const ran: Place = flag.endsWith('dir') ? { directory: undefined } : place;
        invocations.push({ ...ran, execution, program: path.posix.basename(arg), anchors: roots, bulk: true });
      });
    } else if (/^(?:python[\d.]*|node)$/.test(program)) {
      const script = args[args.findIndex((arg) => SCRIPT_FLAGS.has(arg)) + 1];
      const node = program === 'node';
      if (script && args.some((arg) => SCRIPT_FLAGS.has(arg))) {
        invocations.push(...inlineDelete(script, node, place, command));
      }
    }
  }
  return invocations;
}

/**
 * Paths the delete programs of this command reported they tried and could not remove (not the ones
 * they found missing). A line counts only for a program the command really runs (`cat rm.log` runs
 * none), only for a path that program was handed (a log line naming another file is not its failure),
 * and names a relative path only where the program's directory is certain; any other goes to `uncertain`.
 */
function reportedDeleteFailures(command: string, result: ToolResult, cwd: string, uncertain: UncertainDelete[]): string[] {
  const text = [result.output, result.error].filter((part): part is string => typeof part === 'string').join('\n');
  const invocations = deleteInvocations(command, cwd, text);
  if (invocations.length === 0) return [];
  const failures = text.split('\n').flatMap((raw): Failure[] => {
    const line = raw.replace(/^\[stderr\]:? /, '').trimEnd();
    for (const { pattern, read } of FAILURE_LINES) {
      const match = pattern.exec(line);
      if (match) return [read(match)];
    }
    return [];
  }).filter(({ reason }) => !/no such file or directory/i.test(reason));
  const reported: string[] = [];
  for (const failure of failures) {
    const absolute = path.isAbsolute(failure.reported);
    const handed = invocations.filter(({ directory, anchors }) => {
      if (!absolute && !directory) return false;
      const spelled = realTarget(directory ?? path.sep, failure.reported);
      return anchors === 'any' || anchors.some((anchor) => anchor(spelled));
    });
    // A bulk cleanup can deliberately leave directories and non-empty ancestors.
    // Never turn those diagnostics into a request to delete the whole folder.
    const ran = handed.filter(({ program, bulk }) => program === failure.program
      && !(bulk && /^(?:is a directory|directory not empty)$/i.test(failure.reason)));
    if (ran.length === 0) continue;
    const folders = absolute ? [path.sep] : ran.flatMap(({ directory, possibleDirectories }) => possibleDirectories ?? [directory ?? path.sep]);
    const files = [...new Set(folders.map((folder) => realTarget(folder, failure.reported)))];
    const certain = files.length === 1 && (absolute || ran.every(({ possibleDirectories }) => !possibleDirectories));
    // A retry repeats the spelling, and `link/../x` spells another file than the one that failed.
    if (certain && files[0] === path.resolve(folders[0], failure.reported)) {
      reported.push(files[0]);
      continue;
    }
    // The command went on to delete the same path without another failure (`rmdir cache; rm -rf cache`): one gone by now is that one.
    const tries = new Set(handed.slice(handed.indexOf(ran[0])).map(({ execution }) => execution)).size;
    const finished = tries > failures.filter((other) => other.reported === failure.reported).length;
    if (finished && files.some(isGone)) continue;
    const refusing = /permission denied|not permitted/i.test(failure.reason) ? files.filter(refusesDelete) : [];
    uncertain.push({ files: refusing.length ? refusing : files, ...(ran.some(({ unlocated }) => unlocated) ? { unlocated: command } : {}) });
  }
  return reported;
}

/**
 * Called when a tool call of the run ends; the settle-time check then judges the task by what is
 * still on disk. A path joins the run's settlement record only on evidence from this call:
 * - The delete program said it tried that path and failed (`rm: x: Permission denied`, GNU
 *   `unlink: cannot unlink 'x': …`, `find: -delete: unlink(./x): …`, Node `EPERM: …, unlink 'x'`, Python
 *   `PermissionError: … 'x'` for a path its script deletes), whatever the exit code and whatever the
 *   model reports later. A delete that never ran (a skipped `||` branch), a path only printed as text,
 *   or a link find did not follow prints no such line and is never recorded.
 * - A plain rm that never started (refused before approval, denied, blocked) prints nothing; its
 *   literal operands are the ones the approval parser reads from the command. Directories join only
 *   when the call failed: a successful call may recreate one (`rm -rf dist && npm run build`).
 * A call handed to a background task never ends here: it is sealed as a tool message without a tool_call_end.
 */
export function recordUnfinishedRmSettlementTargets(
  sessionId: string,
  runId: string | undefined,
  history: readonly Pick<Message, 'toolCalls'>[],
  result: ToolResult,
  runCwd: string,
): void {
  const isCall = (candidate: ToolCall) => candidate.id === result.toolCallId;
  const call = history.findLast((message) => message.toolCalls?.some(isCall))?.toolCalls?.find(isCall);
  const command = call?.arguments.command;
  if (!call || !isBashToolName(call.name) || typeof command !== 'string') return;
  if (!/\b(?:rm|unlink|rmdir|find|python[\d.]*|node)\b/.test(command)) return;
  const workdir = call.arguments.working_directory;
  const cwd = typeof workdir === 'string' && workdir.trim() ? path.resolve(runCwd, workdir) : runCwd;
  const uncertain: UncertainDelete[] = [];
  if (/\brm\b/.test(command)) {
    const normalized = command.replace(RM_OPTION_WORDS, '$1$2');
    const operands = extractApprovedRmTargets(normalized, cwd).targets ?? refusedLiteralRmTargets(normalized, cwd, result);
    const detours = new Map(shellWords(normalized).map(({ value }) => [path.resolve(cwd, value), realTarget(cwd, value)]));
    const targets = operands.filter((target) => (detours.get(target) ?? target) === target);
    if (result.success === false) {
      for (const target of operands.filter((operand) => !targets.includes(operand))) uncertain.push({ files: [detours.get(target) ?? target] });
    }
    if (targets.length) {
      recordApprovedRmSettlementTargets(sessionId, runId, targets, 'unfinished_rm', {
        includeDirectories: result.success === false,
      });
    }
  }
  const failed = reportedDeleteFailures(command, result, cwd, uncertain);
  // `success` alone is no proof: a trailing echo hides the script's exit code.
  if (result.success && !/\bE(?:rror|xception)\b|Error:|\bexit\w*\s*[=:]\s*[1-9]/i.test(`${result.output ?? ''}\n${result.error ?? ''}`)) {
    settleUnlocatedDelete(sessionId, runId, command);
  }
  if (failed.length || uncertain.length) {
    recordApprovedRmSettlementTargets(sessionId, runId, failed, 'delete_failure', { includeDirectories: true, uncertain });
  }
}
