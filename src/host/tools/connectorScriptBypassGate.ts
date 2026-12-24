// Once Mail, Calendar or Reminders access is refused, a script that drives the same app must not reach approval:
// macOS refuses it too (Mail, Reminders) or it slips past the refusal through a second permission (Calendar, whose
// connector uses EventKit). This file only recognizes such commands; it runs nothing and never prompts.
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  AUTOMATION_BUNDLE_IDS,
  CONNECTOR_SCRIPT_BLOCKED_CODE,
  type ConnectorScriptTarget as ScriptTarget,
} from '../../shared/constants/envAssist';
import { NATIVE_APP_NAMES } from '../connectors/native/appNames';
import { readPassiveAutomationStatus } from '../connectors/native/passiveAutomation';
import { EnvBlockedError } from '../permissions/envAssist/EnvBlockedError';
import { calendarAccess } from '../permissions/envAssist/probes/passiveProbes';
import { createShellPassiveBridge } from '../permissions/envAssist/probes/shellPassiveBridge';
import { resolveShellBridgeClientFromEnv } from '../permissions/envAssist/shellBridge/client';
import { CalendarAutoRecoveryFallbackParkError } from '../runtime/calendarAutoRecovery';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { isSensitiveCredentialPath } from '../sandbox/sensitivePaths';
import { parseShellCommand } from '../security/commandParse';
import { shellScript } from '../security/shellOptions';
import { evaluateToolSlotDataDirAccess } from '../security/slotDataDirGuard';
import { isAutomationDenialOverridden } from '../services/infra/devFaultLoader';
import { createLogger } from '../services/infra/logger';
import { readScript } from './appleScriptReader';
import { readProgram } from './programReader';
import { gather, HELD_BACKSLASH, quoteWord, releaseWord } from './scriptValues';
import { isBashToolName } from './toolNames';
import type { ToolExecutionResult } from './types';

const logger = createLogger('ConnectorScriptGate');

/** A script file larger than this is not read; the command then goes to approval as before. */
const MAX_SCRIPT_FILE_BYTES = 256 * 1024;
const MAX_NESTED_SCRIPTS = 4;
/** Shell segments read for one command, with those of the functions and scripts it runs. The rest goes to approval. */
const MAX_SEGMENTS = 10_000;
/** So many characters to read count as one more segment; following the values in a program takes longer. */
const SHELL_CHARS = 256;
const PROGRAM_CHARS = 64;
/** A short word takes as much work as this many characters more. */
const WORD_CHARS = 8;
const MAX_REMEMBERED_SESSIONS = 200;

const TARGETS: readonly ScriptTarget[] = ['mail', 'calendar', 'reminders'];
const BUNDLE_IDS: Readonly<Record<ScriptTarget, string>> = { ...AUTOMATION_BUNDLE_IDS, calendar: 'com.apple.iCal' };
const TARGET_BY_NAME = new Map(TARGETS.flatMap((target) =>
  [NATIVE_APP_NAMES[target].en, NATIVE_APP_NAMES[target].zh, BUNDLE_IDS[target]]
    .map((name) => [name.toLowerCase(), target] as const)));
const TARGET_BY_TOOL = new Map<string, ScriptTarget>([
  ['mail', 'mail'], ['mail_draft', 'mail'], ['mail_send', 'mail'],
  ['reminders', 'reminders'], ['reminders_create', 'reminders'], ['reminders_update', 'reminders'], ['reminders_delete', 'reminders'],
  ['calendar', 'calendar'], ['calendar_create_event', 'calendar'], ['calendar_update_event', 'calendar'], ['calendar_delete_event', 'calendar'],
]);

// ---------------------------------------------------------------------------
// Script text -> apps it controls
// ---------------------------------------------------------------------------

/** `Mail`, `mail.app`, `/System/Applications/Mail.app`, `Macintosh HD:...:Mail.app:` and bundle ids name the same app. */
function targetOfName(name: string): ScriptTarget | undefined {
  const last = name.trim().replace(/[/:]+$/, '').split(/[/:]/).at(-1) ?? '';
  return TARGET_BY_NAME.get(last.replace(/\.app$/i, '').toLowerCase());
}

/** EventKit needs this object for everything but the question whether access was given. */
const EVENT_KIT = /\bEKEventStore\b(?! ?(?:\.|'s) ?authorizationStatus)/;

/** EventKit serves two apps; name only the ones the code touches, or both when it does not say. */
function eventKitTargets(code: string): ScriptTarget[] {
  if (!EVENT_KIT.test(code)) return [];
  const reminders = /EKReminder|EntityTypeReminder|\.reminder\b|ToReminders|ForReminders/.test(code);
  const events = /\bEKEvent\b|EntityTypeEvent|\.event\b|ToEvents|ForEvents/.test(code);
  return [...(events || !reminders ? ['calendar' as const] : []), ...(reminders || !events ? ['reminders' as const] : [])];
}

/** The same large script started a thousand times is not read a thousand times. */
function canRead(length: number, charsPerSegment: number, walk: ScriptWalk): boolean {
  walk.segmentsLeft.count -= Math.floor(length / charsPerSegment);
  return walk.depth <= MAX_NESTED_SCRIPTS && walk.segmentsLeft.count >= 0;
}

/** Apps a script addresses, itself or through what it runs. `given` are the words handed to it when it starts. */
function automationScriptTargets(text: string, javascript: boolean, walk: ScriptWalk, given: string[] = []): ScriptTarget[] {
  if (!canRead(text.length, PROGRAM_CHARS, walk)) return [];
  const { code, apps, scripts, shellCommands } = readScript(text, javascript, given);
  const nested = { ...walk, depth: walk.depth + 1 };
  for (const command of new Set(shellCommands)) walkCommand(command, nested);
  return [
    ...eventKitTargets(code),
    ...apps.flatMap((name) => targetOfName(name) ?? []),
    ...[...new Set(scripts)].flatMap((script) => automationScriptTargets(script, javascript, nested)),
  ];
}

const SCRIPT_RUNNER_NAME = /\bosascript\b/;

/** Apps a program addresses through a library, or through the commands it starts. What it only prints or writes is text. */
function programTargets(text: string, runner: string, walk: ScriptWalk): ScriptTarget[] {
  const language = runner.startsWith('python') ? 'python' : runner === 'node' ? 'javascript' : runner as 'ruby' | 'perl' | 'swift';
  if (!canRead(text.length, PROGRAM_CHARS, walk)) return [];
  const { code, apps, scripts, steps } = readProgram(text, language);
  const nested = { ...walk, depth: walk.depth + 1 };
  for (const { written, command, input } of steps) {
    if ((walk.segmentsLeft.count -= 1) < 0) break;
    for (const { path: file, read } of written) addWritten(walk, file, read);
    if (typeof command === 'string') walkCommand(command, nested, input);
    else if (command) walkWords(command, () => input, nested);
  }
  return [
    ...eventKitTargets(code),
    ...apps.flatMap((name) => targetOfName(name) ?? []),
    ...[...new Set(scripts)].flatMap((script) => automationScriptTargets(script, false, nested)),
  ];
}

/**
 * Compiled AppleScript keeps the app as `Mail.app` (or its localized name) in a path, or as its bundle id in UTF-16;
 * its plain strings are UTF-16 too, so a notification text does not match.
 */
function compiledScriptTargets(bytes: Buffer): ScriptTarget[] {
  const source = bytes.toString('latin1');
  return TARGETS.filter((target) => source.includes(`${NATIVE_APP_NAMES[target].en}.app`) || bytes.includes(`:${NATIVE_APP_NAMES[target].zh}`)
    || source.includes(BUNDLE_IDS[target]) || bytes.includes(Buffer.from(BUNDLE_IDS[target], 'utf16le').swap16()));
}

const COMPILED_JAVASCRIPT = 'JsOsa';

/** Compiled JavaScript keeps its source as one property list string: a type, a length, then ASCII or UTF-16 text. */
function compiledJavaScript(bytes: Buffer): string {
  const start = bytes.indexOf('Vscript') + 'Vscript'.length;
  const type = bytes[start] >> 4;
  if (type !== 5 && type !== 6) return bytes.toString('latin1', start);
  // A length that does not fit in half a byte follows as a number of 1, 2, 4 or 8 bytes.
  const size = 1 << (bytes[start + 1] & 3);
  const text = (bytes[start] & 15) === 15 ? start + 2 + size : start + 1;
  const length = text === start + 1 ? bytes[start] & 15 : bytes.readUIntBE(start + 2, Math.min(6, size));
  return type === 5 ? bytes.toString('latin1', text, text + length) : Buffer.from(bytes.subarray(text, text + length * 2)).swap16().toString('utf16le');
}

// ---------------------------------------------------------------------------
// Shell command -> scripts it runs
// ---------------------------------------------------------------------------

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PROGRAM_RUNNER = /^(?:python[\d.]*|node|ruby|perl|swift)$/;
const PYTHON_INLINE = /^-[a-zA-Z]*c$/;
/** Only reads the program: `node --check x.js`, `ruby -c x.rb`. With `-m`, Python runs a module; a file is its input. */
const CHECKS_SYNTAX = /^(?:-c|--check)$/;
const PROGRAM_INLINE = /^-[a-zA-Z]*[eE]$|^-p$|^--(?:eval|print)$/;
// Words that can precede a command, and launchers the shell parser leaves in place.
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);
const LAUNCHERS = new Set(['time', 'gtimeout', 'caffeinate', 'arch', 'uv', 'xcrun', 'stdbuf']);
const LAUNCHER_WORD = /^(?:-.*|\d+[smh]?|run|\w+=.*)$/s;
const KEEPS_OUTPUT = new Set(['sudo', 'command', 'builtin', 'nohup']);
// Their arguments are text to print or search, even when that text is a whole command line.
const PRINT_PROGRAMS = new Set(['echo', 'printf']);
const TEXT_PROGRAMS = new Set([...PRINT_PROGRAMS, 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'tee', 'head', 'tail', 'sed', 'awk', 'man', 'which', 'type']);
// Compiling runs nothing, but the file it writes can be run later in the same command.
const SCRIPT_COMPILER = 'osacompile';
// What follows runs on another machine.
const REMOTE_SHELL = 'ssh';
const HERE_DOCUMENT = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.+-]+))/;
const HERE_DOCUMENT_MARKER = '__neo_here_document_';
const HERE_STRING_MARKER = '__neo_here_string_';
const APPEND_MARKER = '__neo_append_';

type ShellSegment = ReturnType<typeof parseShellCommand>['segments'][number];

/** A list that only grows at its end, so a segment can keep the files as they were when it ran. */
interface WrittenFile { file: string; read: () => string; isAppended: boolean; before?: WrittenFile }

interface ScriptWalk {
  cwd: string;
  depth: number;
  variables: Map<string, string>;
  functions: Map<string, { body: ShellSegment[]; bodies: Map<string, string>; isCalled: boolean }>;
  /** Files this same command writes before it runs them; they are not on disk yet. */
  written: { last?: WrittenFile };
  /** Shell scripts already followed, so a script that calls itself ends the walk. */
  followed: Set<string>;
  /** Calls read before with the same words and variables: they run the same. */
  calls: Set<string>;
  segmentsLeft: { count: number };
  found: Set<ScriptTarget>;
}

/** The shell parser cannot structure a here-document, so hand it `< marker` and keep the body aside. */
function liftHereDocuments(command: string): { command: string; bodies: Map<string, string> } {
  const bodies = new Map<string, string>();
  const lines = command.split('\n');
  const kept: string[] = [];
  let quote: '' | '"' | "'" | '$' = '';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const opened: Array<{ marker: string; delimiter: string; stripTabs: boolean }> = [];
    let out = '';
    for (let at = 0; at < line.length; at += 1) {
      const character = line[at];
      if (character === '\\' && quote !== "'") {
        out += character + (line[at += 1] ?? '');
        continue;
      }
      if (quote) {
        if (character === (quote === '$' ? "'" : quote)) quote = '';
        else if (character === '\\') { // Between single quotes a backslash is a plain character.
          out += HELD_BACKSLASH;
          continue;
        }
      } else if (character === '"' || character === "'") {
        quote = character === "'" && line[at - 1] === '$' ? '$' : character;
      } else if (character === '#' && (at === 0 || /\s/.test(line[at - 1]))) {
        break;
      } else if (line.startsWith('<<<', at)) {
        out += `< ${HERE_STRING_MARKER}`;
        at += 2;
        while (/[ \t]/.test(line[at + 1] ?? '')) at += 1;
        continue;
      } else if (line.startsWith('>>', at)) { // The parser does not say which of the two it read.
        out += `> ${APPEND_MARKER}`;
        at += 1;
        while (/[ \t]/.test(line[at + 1] ?? '')) at += 1;
        continue;
      } else if (character === '<') {
        const here = HERE_DOCUMENT.exec(line.slice(at));
        if (here) {
          const marker = `${HERE_DOCUMENT_MARKER}${bodies.size + opened.length}__`;
          opened.push({ marker, delimiter: here[2] ?? here[3] ?? here[4], stripTabs: here[1] === '-' });
          out += `< ${marker}`;
          at += here[0].length - 1;
          continue;
        }
      }
      out += character;
    }
    kept.push(out);
    for (const { marker, delimiter, stripTabs } of opened) {
      const body: string[] = [];
      while (index + 1 < lines.length) {
        index += 1;
        const next = stripTabs ? lines[index].replace(/^\t+/, '') : lines[index];
        if (next === delimiter) break;
        body.push(next);
      }
      bodies.set(marker, body.join('\n'));
    }
  }
  return { command: kept.join('\n'), bodies };
}

const programName = (program: string): string => path.posix.basename(program);

function once(read: () => string): () => string {
  let text: string | undefined;
  return () => (text ??= read());
}

function resolveFile(file: string, walk: ScriptWalk): string {
  return file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : path.resolve(walk.cwd, file);
}

function addWritten(walk: ScriptWalk, file: string, read: WrittenFile['read'], isAppended = false): void {
  walk.written.last = { file: resolveFile(file, walk), read, isAppended, before: walk.written.last };
}

/** Credentials and the data of another Neo are not read here, not even to look for a script: that needs approval first. */
function isOffLimits(file: string, walk: ScriptWalk): boolean {
  // A project's `.env` stays one wherever the command runs, so the file's own folder counts as the project here.
  return isSensitiveCredentialPath(file, { homeDir: resolveCanonicalRunPath(homedir()), projectRoot: path.dirname(file) })
    || !evaluateToolSlotDataDirAccess('Read', { file_path: file }, walk.cwd).allowed;
}

function readScriptFile(file: string, walk: ScriptWalk): Buffer | undefined {
  const resolved = resolveFile(file, walk);
  const added: WrittenFile[] = [];
  for (let written = walk.written.last; written; written = written.before) {
    if (written.file !== resolved) continue;
    added.unshift(written);
    if (!written.isAppended) break;
  }
  const before = added.length > 0 && !added[0].isAppended ? undefined : readStoredFile(resolved, walk);
  if (added.length === 0) return before;
  return Buffer.from(gather(function* texts() {
    yield before?.toString('utf8') ?? '';
    for (const { read } of added) yield read();
  }()), 'utf8');
}

function readStoredFile(resolved: string, walk: ScriptWalk): Buffer | undefined {
  try {
    const stat = fs.statSync(resolved);
    if (isOffLimits(resolved, walk) || isOffLimits(fs.realpathSync(resolved), walk)) return undefined;
    return stat.isFile() && stat.size <= MAX_SCRIPT_FILE_BYTES ? fs.readFileSync(resolved) : undefined;
  } catch {
    return undefined; // Missing or unreadable here: the command cannot run it either.
  }
}

function readScriptText(file: string, walk: ScriptWalk): string {
  return readScriptFile(file, walk)?.toString('utf8') ?? '';
}

function walkAppleScript(args: string[], stdin: () => string, walk: ScriptWalk): ScriptTarget[] {
  const statements: string[] = [];
  let javascript = false;
  let given: string[] = [];
  for (let index = 0; index < args.length && given.length === 0; index += 1) {
    const option = /^-([els])([\s\S]*)$/.exec(args[index]);
    if (option) {
      const value = option[2] || (args[index += 1] ?? '');
      if (option[1] === 'e') statements.push(value);
      if (option[1] === 'l') javascript = /javascript/i.test(value);
    } else if (args[index] !== '-i') {
      given = args.slice(index);
    }
  }
  if (statements.length > 0) return automationScriptTargets(statements.join('\n'), javascript, walk, given);
  const [file, ...words] = given;
  if (file === undefined || file === '-' || file === '/dev/stdin') return automationScriptTargets(stdin(), javascript, walk, words);
  const bytes = readScriptFile(file, walk);
  if (!bytes) return [];
  if (bytes.toString('latin1', 0, COMPILED_JAVASCRIPT.length) === COMPILED_JAVASCRIPT) return automationScriptTargets(compiledJavaScript(bytes), true, walk, words);
  return bytes.includes(0) ? compiledScriptTargets(bytes) : automationScriptTargets(bytes.toString('utf8'), javascript, walk, words);
}

function walkProgram(runner: string, args: string[], stdin: () => string, walk: ScriptWalk): ScriptTarget[] {
  const inlineOption = runner.startsWith('python') ? PYTHON_INLINE : PROGRAM_INLINE;
  const inline: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (inline.length === 0 && (runner.startsWith('python') ? arg === '-m' : CHECKS_SYNTAX.test(arg))) return [];
    if (inlineOption.test(arg)) inline.push(args[index += 1] ?? '');
    else if (/^--(?:eval|print)=/.test(arg)) inline.push(arg.slice(arg.indexOf('=') + 1));
    else if (!arg.startsWith('-') && inline.length === 0) {
      const file = readScriptFile(arg, walk);
      if (file) return programTargets(file.toString('utf8'), runner, walk);
    }
  }
  return programTargets(inline.length > 0 ? inline.join('\n') : stdin(), runner, walk);
}

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1B', E: '\x1B', '\\': '\\', '"': '"', "'": "'" };
const unescape = (text: string): string => text.replace(/\\(?:0?([0-7]{1,3})|x([\da-fA-F]{1,2})|([ntrabfveE\\"']))/g, (_whole, octal: string | undefined, hex: string | undefined, letter: string) => (
  octal ? String.fromCharCode(parseInt(octal, 8)) : hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[letter]));
const filesOf = (args: string[]): string[] => args.filter((arg) => !/^-./.test(arg));

/** `printf` uses its format again until no words are left. */
function* printfTexts([format = '', ...words]: string[]): Generator<string> {
  const pieces = format.split(/(%%|%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z])/);
  let used = 0;
  do {
    const before = used;
    for (const [index, piece] of pieces.entries()) {
      if (index % 2 === 0) yield unescape(piece);
      else if (piece === '%%') yield '%';
      else {
        const word = words[used] ?? '';
        used += 1;
        yield piece.endsWith('b') ? unescape(word) : word;
      }
    }
    if (used === before) return;
  } while (used < words.length);
}

/** What a program prints, where the command says it. What another one does with its input or its words is not known. */
function* printedTexts(name: string, args: string[], stdin: () => string, read: (file: string) => string): Generator<string> {
  if (name === 'echo') {
    const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg));
    const text = from < 0 ? '' : gather(args.slice(from), ' ');
    // `echo` of zsh and sh reads `\n` as a line end, the one of bash only with -e.
    yield args.slice(0, Math.max(0, from)).some((arg) => arg.includes('E')) ? text : unescape(text);
    if (!args.slice(0, Math.max(0, from)).some((arg) => arg.includes('n'))) yield '\n';
  } else if (name === 'printf') yield* printfTexts(args[0] === '--' ? args.slice(1) : args);
  else if (name === 'tee') yield stdin();
  else if (name === 'cat') {
    const files = filesOf(args);
    for (const file of files.length > 0 ? files : ['-']) yield file === '-' ? stdin() : read(file);
  } else if (name === 'head' || name === 'tail') {
    const [, sign = '', count = '10'] = /(?:^|\s)-(?:n ?|-lines=)?([+-]?)(\d+)(?=\s|$)/.exec(args.join(' ')) ?? [];
    const [file] = filesOf(args).filter((arg) => !/^[+-]?\d+$/.test(arg));
    const lines = (file === undefined ? stdin() : read(file)).split(/(?<=\n)/);
    const limit = Number(count);
    if (name === 'head') yield lines.slice(0, sign === '-' ? -limit : limit).join('');
    else yield lines.slice(sign === '+' ? limit - 1 : -limit).join('');
  } else if (name === SCRIPT_COMPILER) {
    // It keeps the script of its -e words, a file or its input.
    yield args.join('\n');
    for (const file of filesOf(args)) yield `\n${read(file)}`;
    yield `\n${stdin()}`;
  }
}

/** `bash x.sh`, `source x.sh`, or a script run by its path, whose first line names the runner. */
function walkScriptFile(file: string, args: string[], walk: ScriptWalk, asShell: boolean): void {
  const resolved = resolveFile(file, walk);
  const text = readScriptText(file, walk);
  if (!text || text.includes('\0') || walk.followed.has(resolved)) return;
  // A shell reads a file without a first line for another program itself.
  const [, interpreter = '', options = ''] = /^#!\s*(\S+)[ \t]*([^\n]*)/.exec(text) ?? [];
  const runner = [interpreter, ...options.split(/\s+/)].filter((word) => word && word !== '-S');
  if (programName(interpreter) === 'env') runner.shift();
  const nested = { ...walk, depth: walk.depth + 1, followed: new Set([...walk.followed, resolved]) };
  if (asShell || runner.length === 0 || SHELLS.has(programName(runner[0]))) walkCommand(text, nested);
  else walkWords([...runner, resolved, ...args], () => '', nested);
}

/** Is this word the program that settles what the segment does? */
const decidesSegment = (word: string): boolean => {
  const name = programName(word);
  return SCRIPT_RUNNER_NAME.exec(name)?.[0] === name || name === REMOTE_SHELL || SHELLS.has(name) || TEXT_PROGRAMS.has(name) || PROGRAM_RUNNER.test(name);
};

function walkWords(words: string[], stdin: () => string, walk: ScriptWalk): void {
  if (!canRead(words.reduce((sum, word) => sum + word.length + WORD_CHARS, 0), SHELL_CHARS, walk)) return;
  let start = 0;
  if (LAUNCHERS.has(programName(words[start] ?? ''))) {
    start += 1;
    while (start < words.length && LAUNCHER_WORD.test(words[start])) start += 1;
  }
  const command = words.slice(start);
  // The shared parser peels env, sudo, nohup, timeout, exec ... and says which word is the program.
  const executions = parseShellCommand(command.map(quoteWord).join(' ')).executions
    .map((execution) => ({ ...execution, program: releaseWord(execution.program), args: execution.args.map(releaseWord) }));
  const head = executions.at(0);
  // `eval` and `env -S` read their words as a command line once more.
  const readAgain = head?.wrappers.includes('eval') ? command.indexOf('eval') : head?.wrappers.includes('env') ? command.indexOf('-S') : -1;
  if (readAgain >= 0) return walkCommand(command.slice(readAgain + 1).join(' '), { ...walk, depth: walk.depth + 1 }, stdin());
  if (head && TEXT_PROGRAMS.has(programName(head.program))) return;
  if (!executions.some(({ program }) => decidesSegment(program))) {
    // The program can sit behind other words: `find . -exec ...`, `case x in x) ...`, `coproc ...`.
    const at = command.findIndex(decidesSegment);
    if (at > 0) return walkWords(command.slice(at), stdin, walk);
  }
  const shellAt = command.findIndex((word) => SHELLS.has(programName(word)));
  const runsShell = !head || [head.program, ...executions.flatMap(({ wrappers }) => wrappers)].some((word) => SHELLS.has(programName(word)));
  if (shellAt >= 0 && runsShell) {
    const args = command.slice(shellAt + 1);
    const script = shellScript(args);
    const nested = { ...walk, depth: walk.depth + 1 };
    if (script && 'command' in script) walkCommand(script.command, nested);
    else if (script && 'scriptIndex' in script) walkScriptFile(args[script.scriptIndex], [], walk, true);
    else walkCommand(stdin(), nested);
    return;
  }
  for (const { program, args } of executions) {
    const name = programName(program);
    const targets = name === 'osascript' ? walkAppleScript(args, stdin, walk)
      : PROGRAM_RUNNER.test(name) ? walkProgram(name, args, stdin, walk) : [];
    for (const target of targets) walk.found.add(target);
    if (name === 'trap' && args[0]) walkCommand(args[0], { ...walk, depth: walk.depth + 1 });
    else if ((name === 'source' || name === '.') && args[0]) walkScriptFile(args[0], [], walk, true);
    else if (program.includes('/')) walkScriptFile(program, args, walk, false);
  }
}

/** `name() {` and `function name {` arrive as plain words: how many of them come before the body, or 0. */
const definitionWords = ([first, second, third]: string[]): number =>
  (first === 'function' && third === '{' ? 2 : second === '{' && !SHELL_KEYWORDS.has(first) ? 1 : 0);

/** The segments up to the `}` that closes a function body. zsh also closes it at the end of a command: `f() { exit 1 }`. */
function bodyLength(segments: ShellSegment[]): number {
  let depth = 0;
  for (const [index, { words }] of segments.entries()) {
    depth += words.slice(0, 3).filter((word) => word === '{').length - (words[0] === '}' || words.at(-1) === '}' ? 1 : 0);
    if (depth <= 0) return index + 1;
  }
  return segments.length;
}

function walkCommand(source: string, walk: ScriptWalk, input = ''): void {
  if (!canRead(source.length, SHELL_CHARS, walk)) return;
  const { command, bodies } = liftHereDocuments(source);
  walkSegments(parseShellCommand(command).segments, bodies, walk, input);
}

/** Runs a function's body with the words of one call as `$1`, `$2` ... */
function walkCall(name: string, args: string[], walk: ScriptWalk): void {
  const called = walk.functions.get(name);
  if (!called || walk.depth > MAX_NESTED_SCRIPTS) return;
  called.isCalled = true;
  const variables = new Map([...walk.variables, ...args.map((arg, index) => [String(index + 1), arg] as const)]);
  const call = JSON.stringify([name, walk.depth, walk.cwd, ...variables]);
  walk.segmentsLeft.count -= call.length >> 12;
  if (walk.calls.has(call)) return;
  walk.calls.add(call);
  walkSegments(called.body, called.bodies, { ...walk, depth: walk.depth + 1, variables });
}

function walkSegments(segments: ShellSegment[], bodies: Map<string, string>, walk: ScriptWalk, input = ''): void {
  const expand = (word: string) => {
    let room = MAX_SCRIPT_FILE_BYTES;
    return releaseWord(word).replace(/\$\{(\w+)\}/g, (whole, name: string) => {
      const value = walk.variables.get(name) ?? (name === 'HOME' ? homedir() : whole);
      room -= value.length;
      return room >= 0 && canRead(value.length, SHELL_CHARS, walk) ? value : whole;
    });
  };
  let piped: (() => string) | undefined = () => input;
  for (let index = 0; index < segments.length; index += 1) {
    if ((walk.segmentsLeft.count -= 1) < 0) return;
    const segment = segments[index];
    const defined = definitionWords(segment.words);
    if (defined > 0) {
      const length = bodyLength(segments.slice(index));
      const body = [{ ...segment, words: segment.words.slice(defined + 1) }, ...segments.slice(index + 1, index + length)];
      walk.functions.set(segment.words[defined - 1], { body, bodies, isCalled: false });
      index += length - 1;
      continue;
    }
    const words = segment.words.slice(Math.max(0, segment.words.findIndex((word) => !SHELL_KEYWORDS.has(word)))).map(expand);
    const [program = '', ...args] = words;
    const upstream = piped;
    // Later writes and `cd` must not change what this segment read.
    const now: ScriptWalk = { ...walk, written: { last: walk.written.last } };
    const stdin = once(() => gather(function* texts() {
      for (const { path: read } of segment.reads) {
        yield bodies.get(read) ?? (read.startsWith(HERE_STRING_MARKER) ? expand(read.slice(HERE_STRING_MARKER.length)) : readScriptText(expand(read), now));
      }
      if (segment.reads.length === 0) yield upstream?.() ?? '';
    }()));
    const assignments = words.filter((word) => word !== 'export').map((word) => /^(\w+)=([\s\S]*)$/.exec(word));
    if (assignments.length > 0 && assignments.every((assignment) => assignment !== null)) {
      for (const [, name, value] of assignments) walk.variables.set(name, value);
    } else if (program === 'for' && args[1] === 'in') {
      walk.variables.set(args[0], args.slice(2).find((item) => targetOfName(item)) ?? args[2] ?? '');
    } else if (program === 'cd' && args[0]) {
      walk.cwd = resolveFile(args[0], walk);
    } else if (walk.functions.has(program)) {
      walkCall(program, args, walk);
    } else if (words.length > 0) {
      walkWords(words, stdin, walk);
    }
    const [printer = '', ...given] = words.slice(Math.max(0, words.findIndex((word) => !KEEPS_OUTPUT.has(word))));
    const produced = once(() => gather(printedTexts(programName(printer), given, stdin, (file) => readScriptText(file, now))));
    for (const { path: file } of segment.redirects) {
      const isAppended = file.startsWith(APPEND_MARKER);
      addWritten(walk, expand(isAppended ? file.slice(APPEND_MARKER.length) : file), produced, isAppended);
    }
    if (programName(printer) === 'tee') for (const file of filesOf(given)) addWritten(walk, file, stdin, given.some((arg) => /^(?:-\w*a\w*|--append)$/.test(arg)));
    if (program === SCRIPT_COMPILER && args.includes('-o')) addWritten(walk, args[args.indexOf('-o') + 1] ?? '', produced);
    piped = segment.terminator === '|' || segment.terminator === '|&' ? produced : undefined;
  }
}

function findControlledApps(command: string, cwd: string): ScriptTarget[] {
  const found = new Set<ScriptTarget>();
  const walk: ScriptWalk = { cwd, depth: 0, variables: new Map(), functions: new Map(), written: {}, followed: new Set(), calls: new Set(), segmentsLeft: { count: MAX_SEGMENTS }, found };
  walkCommand(command, walk);
  // Defined but not called here: it was written to be called, and a terminal can do that next.
  for (const [name, { isCalled }] of [...walk.functions]) if (!isCalled) walkCall(name, [], walk);
  return TARGETS.filter((target) => found.has(target));
}

// ---------------------------------------------------------------------------
// Is the app refused?
// ---------------------------------------------------------------------------

/** Session -> apps whose connector was refused there. Chat, background tasks and sub-agents share the session id. */
const refusedInSession = new Map<string, Set<ScriptTarget>>();

function rememberRefusal(sessionId: string, target: ScriptTarget): void {
  const targets = refusedInSession.get(sessionId) ?? new Set<ScriptTarget>();
  refusedInSession.delete(sessionId);
  refusedInSession.set(sessionId, targets.add(target));
  const [oldest] = refusedInSession.keys();
  if (refusedInSession.size > MAX_REMEMBERED_SESSIONS && oldest !== undefined) refusedInSession.delete(oldest);
}

async function readAccess(target: ScriptTarget): Promise<string> {
  if (isAutomationDenialOverridden(target)) return 'denied';
  if (target !== 'calendar') return readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS[target]);
  const client = resolveShellBridgeClientFromEnv();
  return calendarAccess(client ? createShellPassiveBridge(client) : null);
}

async function refusalReason(target: ScriptTarget, sessionId: string | undefined): Promise<'denied' | 'refused_in_session' | undefined> {
  const access = await readAccess(target);
  if (access === 'denied' || access === 'restricted' || access === 'write_only') return 'denied';
  if (!sessionId || !refusedInSession.get(sessionId)?.has(target)) return undefined;
  if (access !== 'granted') return 'refused_in_session';
  refusedInSession.get(sessionId)?.delete(target);
  return undefined;
}

function commandText(toolName: string, params: Record<string, unknown>): string | undefined {
  const text = isBashToolName(toolName) ? params.command : toolName === 'terminal_write' ? params.input : undefined;
  return typeof text === 'string' ? text : undefined;
}

/** Refuse a shell call that runs a script controlling an app the user has not allowed, before any approval is asked. */
export async function checkConnectorScriptBypass(
  toolName: string,
  params: Record<string, unknown>,
  cwd: string,
  sessionId: string | undefined,
): Promise<ToolExecutionResult | undefined> {
  const command = commandText(toolName, params);
  if (command === undefined) return undefined;
  let targets: ScriptTarget[] = [];
  try {
    targets = findControlledApps(command, cwd);
  } catch (error) {
    // Not readable here is no reason to refuse a command; it goes to approval as before.
    logger.warn('Command could not be read for connector scripts', { sessionId, toolName, reason: error instanceof Error ? error.name : 'unknown' });
  }
  for (const target of targets) {
    const reason = await refusalReason(target, sessionId);
    if (!reason) continue;
    logger.warn('Connector script refused', { sessionId, toolName, target, reason });
    const app = NATIVE_APP_NAMES[target].en;
    return {
      success: false,
      error: `${app} is off for Neo: access was not allowed, and a script that controls ${app} is refused too, so this command was not run. `
        + 'Do not try another route. Say in one plain sentence which part was not done.',
      metadata: { code: CONNECTOR_SCRIPT_BLOCKED_CODE, connectorTarget: target },
    };
  }
  return undefined;
}

/** Mail answers these from a directly connected mailbox too, without a sign of which one it was. */
const ANSWERED_WITHOUT_MAIL = new Set<unknown>(['list_accounts', 'list_mailboxes']);

/** Follow one tool call: a refused connector is remembered for the session, a working one clears that. */
export async function trackConnectorAccess(
  toolName: string,
  sessionId: string | undefined,
  call: Promise<ToolExecutionResult>,
): Promise<ToolExecutionResult> {
  const target = TARGET_BY_TOOL.get(toolName);
  if (!target || !sessionId) return call;
  let result: ToolExecutionResult;
  try {
    result = await call;
  } catch (error) {
    // The other error only says that asking for the calendar again failed or took too long.
    if (error instanceof EnvBlockedError && error.target === target && !(error instanceof CalendarAutoRecoveryFallbackParkError)) rememberRefusal(sessionId, target);
    throw error;
  }
  const { metadata } = result;
  if (!result.success) {
    if (metadata?.code === 'not_authorized') rememberRefusal(sessionId, target);
  } else if (metadata?.executionStarted === true && metadata.connector === target
    && (metadata.status as { connected?: boolean } | undefined)?.connected !== false
    && !(target === 'mail' && ANSWERED_WITHOUT_MAIL.has(metadata.action))) {
    // A status reply can say "not connected".
    refusedInSession.get(sessionId)?.delete(target);
  }
  return result;
}

type NoticedResult = Pick<ToolExecutionResult, 'error' | 'metadata'>;

/**
 * Publishing the permission card replaces a failed result with the card's own guidance. Call this first and the
 * returned function afterwards, so the refusal's code and its "no other route" sentence stay next to that guidance.
 */
export function holdConnectorScriptRefusal(...results: Array<NoticedResult | undefined>): () => void {
  const held = results.flatMap((result) => (result?.metadata?.code === CONNECTOR_SCRIPT_BLOCKED_CODE
    ? [{ result, error: result.error, connectorTarget: result.metadata.connectorTarget }] : []));
  return () => {
    for (const { result, error, connectorTarget } of held) {
      if (!result.metadata?.envAssist) continue;
      result.error = [result.error, error].filter(Boolean).join(' ');
      result.metadata = { ...result.metadata, code: CONNECTOR_SCRIPT_BLOCKED_CODE, connectorTarget };
    }
  };
}
