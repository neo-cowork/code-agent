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
import { parseShellCommand } from '../security/commandParse';
import { shellScript } from '../security/shellOptions';
import { isAutomationDenialOverridden } from '../services/infra/devFaultLoader';
import { createLogger } from '../services/infra/logger';
import { isBashToolName } from './toolNames';
import type { ToolExecutionResult } from './types';

const logger = createLogger('ConnectorScriptGate');

/** A script file larger than this is not read; the command then goes to approval as before. */
const MAX_SCRIPT_FILE_BYTES = 256 * 1024;
const MAX_NESTED_SCRIPTS = 4;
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

// An unclosed string or comment runs to the end, so no part of the text is scanned twice.
const APPLESCRIPT_TOKEN = /\(\*[\s\S]*?(?:\*\)|$)|--[^\n]*|#[^\n]*|"((?:\\[\s\S]|[^"\\])*)(?:"|\\?$)/g;
const JAVASCRIPT_TOKEN = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"((?:\\[\s\S]|[^"\\])*)(?:"|\\?$)|'((?:\\[\s\S]|[^'\\])*)(?:'|\\?$)|`((?:\\[\s\S]|[^`\\])*)(?:`|\\?$)/g;
const CONTEXT_CHARS = 120;
const MAX_OPERAND_CHARS = 2_000;
/** Stands for a value nobody can read from the text, such as a handler's argument: it may be any string in the script. */
const ANY_STRING = '$any_string';

/**
 * How each language addresses an app, runs text as a script, and gives a value a name.
 * These read the text after its strings became `"0"`, `"1"` ..., so they never look inside a string or a comment.
 */
interface ScriptSyntax {
  token: RegExp;
  address: RegExp;
  runsScript: RegExp;
  runsShell: RegExp;
  assigns: RegExp[];
  receives: RegExp[];
}
const APPLESCRIPT: ScriptSyntax = {
  token: APPLESCRIPT_TOKEN,
  address: /(?:\bapp(?:lication)?(?:\s+id)?|(?:\b(?:tell|of|in)|'s)\s+(?:app(?:lication)?\s+)?process|\btell\s+\(?\s*(?:the\s+)?(?:\w+\s+)?(?:app(?:lication)?\s+)?process(?:es)?\s+whose\s+[\w ]{1,30}?\s*(?:\bis(?:\s+equal\s+to)?|\bequals|\bcontains|=))(?=[\s("|])\s*/gi,
  runsScript: /\brun\s+script\s+/gi,
  runsShell: /\bdo\s+shell\s+script\s+/gi,
  assigns: [
    /\bset\s+(?<name>\w+|\|[^|\n]{1,120}\||\{[^}\n]{0,200}\})\s+to\s+(?<value>[^\n]*)/gi,
    /\bproperty\s+(?<name>\w+|\|[^|\n]{1,120}\|)\s*:\s*(?<value>[^\n]*)/gi,
    /\bcopy\s+(?<value>[^\n]{1,200}?)\s+to\s+(?<name>\w+|\|[^|\n]{1,120}\|)/gi,
    /\brepeat\s+with\s+(?<name>\w+)\s+in\s+(?<value>[^\n]*)/gi,
  ],
  receives: [/\bon\s+(?<name>\w+(?:\s*[({][^)}\n]{0,200}|\s+\w+)?)/gi],
};
const JAVASCRIPT: ScriptSyntax = {
  token: JAVASCRIPT_TOKEN,
  address: /\bApplication\s*(?=\()|\b(?:applicationP|p)rocesses\s*(?:\.\s*(?:byName|whose)\s*(?=\()|(?=\[))/g,
  runsScript: /\b(?:eval|runScript)\s*(?=\()/g,
  runsShell: /\bdoShellScript\s*(?=\()/g,
  assigns: [
    /(?<![\w.$])(?<name>[\w$]+)\s*[:=](?![=>])\s*(?<value>[^;\n]*)/g,
    /(?<![\w.$])(?<name>[\w$]+)\s+(?:of|in)\s+(?<value>[^;\n]*)/g,
  ],
  receives: [/\bfunction\b\s*(?<name>[\w$]*\s*\([^)]*)/g, /\((?<name>[^()]*)\)\s*=>/g, /(?<![\w$])(?<name>[\w$]+)\s*=>/g],
};
// Answered without sending the app an event: `id of app "Mail"`, `application "Mail" is running`, `.running()`.
const QUESTION_BEFORE = /\b(?:id|name|version|running|frontmost)\s+of\s+\(?\s*$|\bpath\s+to\s+\(?\s*$/i;
const QUESTION_AFTER = /^\s*is\s+(?:not\s+)?running\b|^\s*\)?\s*\.\s*(?:(?:running|id|name|version)\s*\(|length\b)/i;
const STRING_OR_NAME = /"(\d+)"|[\w$]+|\|[^|\n]{1,120}\|/g;
const OPERAND = /"\d+"|[\w$]+|\|[^|\n]{1,120}\|/y;

const EVENT_KIT = /\b(?:import|from)\s+EventKit\b|\bimport\s*\(\s*["'`]EventKit|\bframework\s+["']EventKit|\bEKEventStore\b/;

/** EventKit serves two apps; name only the ones the text touches, or both when it does not say. */
function eventKitTargets(text: string): ScriptTarget[] {
  if (!EVENT_KIT.test(text)) return [];
  const reminders = /EKReminder|EntityTypeReminder|\.reminder\b|ToReminders|ForReminders/.test(text);
  const events = /\bEKEvent\b|EntityTypeEvent|\.event\b|ToEvents|ForEvents/.test(text);
  return [...(events || !reminders ? ['calendar' as const] : []), ...(reminders || !events ? ['reminders' as const] : [])];
}

const isQuestion = (text: string, start: number, end: number): boolean =>
  QUESTION_BEFORE.test(text.slice(Math.max(0, start - CONTEXT_CHARS), start)) || QUESTION_AFTER.test(text.slice(end, end + CONTEXT_CHARS));

/** The text with every string replaced by its number and every comment by a space. */
function liftStrings(text: string, token: RegExp): { code: string; strings: string[] } {
  const strings: string[] = [];
  let code = '';
  let end = 0;
  for (const match of text.matchAll(token)) {
    const literal = match[1] ?? match[2] ?? match[3];
    code += `${text.slice(end, match.index)}${literal === undefined ? ' ' : `"${strings.length}"`}`;
    if (literal !== undefined) {
      strings.push(literal.replace(/\\([\s\S])/g, (_whole, escaped: string) => ({ n: '\n', t: '\t' })[escaped] ?? escaped));
    }
    end = match.index + match[0].length;
  }
  // `¬` continues a line. One character per gap keeps the patterns above linear.
  code = `${code}${text.slice(end)}`.replace(/[\s¬]+/g, (gap) => (gap.includes('\n') && !gap.includes('¬') ? '\n' : ' '));
  return { code, strings };
}

/** What follows an address: one string or name, or everything between a pair of brackets. */
function operandAt(code: string, start: number): string {
  if (code[start] !== '(' && code[start] !== '[') {
    OPERAND.lastIndex = start;
    return OPERAND.exec(code)?.[0] ?? '';
  }
  const limit = Math.min(code.length, start + MAX_OPERAND_CHARS);
  let depth = 0;
  for (let at = start; at < limit; at += 1) {
    if (code[at] === '(' || code[at] === '[') depth += 1;
    else if ((code[at] === ')' || code[at] === ']') && (depth -= 1) === 0) return code.slice(start, at + 1);
  }
  return code.slice(start, limit);
}

/**
 * AppleScript or its JavaScript form. A name counts only where it is addressed: written there, held in a variable
 * that is addressed, or inside a script the text runs. `given` are the words handed to the script when it starts.
 */
function automationScriptTargets(text: string, javascript: boolean, walk: ScriptWalk, given: string[] = []): ScriptTarget[] {
  if (walk.depth > MAX_NESTED_SCRIPTS) return [];
  const syntax = javascript ? JAVASCRIPT : APPLESCRIPT;
  const { code, strings } = liftStrings(text, syntax.token);
  strings.push(...given);
  const values = new Map([[ANY_STRING, [strings.map((_, index) => `"${index}"`).join(' ')]]]);
  const learn = (names: string, value: string) => {
    for (const [name] of names.toLowerCase().matchAll(STRING_OR_NAME)) {
      const known = values.get(name);
      if (known) known.push(value);
      else values.set(name, [value]);
    }
  };
  for (const pattern of syntax.assigns) for (const { groups } of code.matchAll(pattern)) learn(groups?.name ?? '', groups?.value ?? '');
  for (const pattern of syntax.receives) for (const { groups } of code.matchAll(pattern)) learn(groups?.name ?? '', ANY_STRING);

  /** Every string the matches of `pattern` stand for, following each name once. */
  const stringsAfter = (pattern: RegExp): string[] => {
    const pending = [...code.matchAll(pattern)].flatMap((match) => {
      const start = match.index + match[0].length;
      const operand = operandAt(code, start);
      return pattern === syntax.address && isQuestion(code, match.index, start + operand.length) ? [] : operand;
    });
    const seen = new Set<string>();
    const found: string[] = [];
    // `pending` grows while it is read: a name adds the values it was given.
    for (const expression of pending) {
      for (const [token, index] of expression.toLowerCase().matchAll(STRING_OR_NAME)) {
        if (index !== undefined) found.push(strings[Number(index)]);
        else if (!seen.has(token)) for (const value of values.get(token) ?? []) pending.push(value);
        seen.add(token);
      }
    }
    return found;
  };

  const nested = { ...walk, depth: walk.depth + 1 };
  for (const command of stringsAfter(syntax.runsShell)) walkCommand(command, nested);
  return [
    ...eventKitTargets(text),
    ...stringsAfter(syntax.address).flatMap((name) => targetOfName(name) ?? []),
    ...stringsAfter(syntax.runsScript).flatMap((script) => automationScriptTargets(script, javascript, nested)),
  ];
}

const AUTOMATION_LIBRARY = /ScriptingBridge|\bSBApplication\b|\bappscript\b|NSAppleScript|\bOSAScript\b/;
const SCRIPT_RUNNER_NAME = /\bosascript\b/;
const STARTS_PROCESS = /subprocess|child_process|\bos\.(?:exec|spawn|posix_spawn)\w*|\b(?:exec|spawn|system|popen)\w*\s*\(|\bsystem\s+["'q]|\bProcess\b|`|%x|\bqx\b|\bopen3\b/i;
// The app sits in a string inside another language's string, so its quotes may be escaped.
const QUOTED_ADDRESS = /(?:\b(?:app(?:lication)?|process)(?:\s+id)?\s*\(?\s*(?:(?:id|name)\s*=\s*)?|\bprocesses\s*(?:\.\s*byName\s*\(|\[)\s*|undleIdentifier\w*\s*[(:]\s*@?)\\*["'`]([^"'`\\\n]{1,120})\\*["'`]/gi;

/** Addresses in text whose strings belong to another language, so they cannot be told apart from its code. */
function quotedTargets(text: string): ScriptTarget[] {
  return [...text.matchAll(QUOTED_ADDRESS)].flatMap((match) => {
    const end = match.index + match[0].length;
    return isQuestion(text, match.index, end) ? [] : targetOfName(match[1]) ?? [];
  });
}

/** Python, Node, Ruby, Perl or Swift source that starts an AppleScript or uses a scripting library. */
function programTargets(text: string, walk: ScriptWalk): ScriptTarget[] {
  const found = eventKitTargets(text);
  if (!AUTOMATION_LIBRARY.test(text) && !(SCRIPT_RUNNER_NAME.test(text) && STARTS_PROCESS.test(text))) return found;
  // The script itself is in the program's strings.
  const script = liftStrings(text, JAVASCRIPT_TOKEN).strings.join('\n');
  return [...found, ...quotedTargets(text), ...automationScriptTargets(script, false, walk)];
}

/**
 * Compiled AppleScript keeps the app as `Mail.app` (or its localized name) in a path, or as its bundle id in UTF-16;
 * its plain strings are UTF-16 too, so a notification text does not match. Compiled JavaScript keeps its source.
 */
function compiledScriptTargets(bytes: Buffer): ScriptTarget[] {
  const source = bytes.toString('latin1');
  const named = source.startsWith('JsOsa')
    ? [...source.matchAll(/\bApplication\s*\(\s*["'`]([^"'`]+)/g)].map((match) => targetOfName(match[1])) : [];
  return TARGETS.filter((target) => named.includes(target)
    || source.includes(`${NATIVE_APP_NAMES[target].en}.app`) || bytes.includes(`:${NATIVE_APP_NAMES[target].zh}`)
    || source.includes(BUNDLE_IDS[target]) || bytes.includes(Buffer.from(BUNDLE_IDS[target], 'utf16le').swap16()));
}

// ---------------------------------------------------------------------------
// Shell command -> scripts it runs
// ---------------------------------------------------------------------------

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PROGRAM_RUNNER = /^(?:python[\d.]*|node|ruby|perl|swift)$/;
const PYTHON_INLINE = /^-[a-zA-Z]*c$/;
const PROGRAM_INLINE = /^-[a-zA-Z]*[eE]$|^-p$|^--(?:eval|print)$/;
// Words that can precede a command, and launchers the shell parser leaves in place.
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);
const LAUNCHERS = new Set(['time', 'gtimeout', 'caffeinate', 'arch', 'uv', 'xcrun', 'stdbuf']);
const LAUNCHER_WORD = /^(?:-.*|\d+[smh]?|run|\w+=.*)$/s;
// Their arguments are text to print or search, even when that text is a whole command line.
const PRINT_PROGRAMS = new Set(['echo', 'printf']);
const TEXT_PROGRAMS = new Set([...PRINT_PROGRAMS, 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'tee', 'head', 'tail', 'sed', 'awk', 'man', 'which', 'type']);
// Compiling runs nothing, but the file it writes can be run later in the same command.
const SCRIPT_COMPILER = 'osacompile';
// What follows runs on another machine.
const REMOTE_SHELL = 'ssh';
const UNRESOLVED_VARIABLE = /\$\{/;
const HERE_DOCUMENT = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.+-]+))/;
const HERE_DOCUMENT_MARKER = '__neo_here_document_';
const HERE_STRING_MARKER = '__neo_here_string_';

interface ScriptWalk {
  cwd: string;
  depth: number;
  variables: Map<string, string>;
  /** The whole text being walked, for scripts that arrive through a variable this walk cannot follow. */
  source: string;
  /** Files this same command writes before it runs them; they are not on disk yet. */
  written: Map<string, () => string>;
  /** Shell scripts already followed, so a script that calls itself ends the walk. */
  followed: Set<string>;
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
      } else if (character === '"' || character === "'") {
        quote = character === "'" && line[at - 1] === '$' ? '$' : character;
      } else if (character === '#' && (at === 0 || /\s/.test(line[at - 1]))) {
        break;
      } else if (line.startsWith('<<<', at)) {
        out += `< ${HERE_STRING_MARKER}`;
        at += 2;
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
const quoteWord = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

function once(read: () => string): () => string {
  let text: string | undefined;
  return () => (text ??= read().slice(0, MAX_SCRIPT_FILE_BYTES));
}

function resolveFile(file: string, walk: ScriptWalk): string {
  return file.startsWith('~/') ? path.join(homedir(), file.slice(2)) : path.resolve(walk.cwd, file);
}

function readScriptFile(file: string, walk: ScriptWalk): Buffer | undefined {
  const resolved = resolveFile(file, walk);
  const written = walk.written.get(resolved);
  if (written) return Buffer.from(written(), 'utf8');
  try {
    const stat = fs.statSync(resolved);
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
  let file: string | undefined;
  for (let index = 0; index < args.length && file === undefined; index += 1) {
    const option = /^-([els])([\s\S]*)$/.exec(args[index]);
    if (option) {
      const value = option[2] || (args[index += 1] ?? '');
      if (option[1] === 'e') statements.push(value);
      if (option[1] === 'l') javascript = /javascript/i.test(value);
    } else if (args[index] !== '-i') {
      file = args[index];
    }
  }
  const unknown = args.some((arg) => UNRESOLVED_VARIABLE.test(arg)) ? quotedTargets(walk.source) : [];
  const read = (text: string) => [...unknown, ...automationScriptTargets(text, javascript, walk, args)];
  if (statements.length > 0) return read(statements.join('\n'));
  if (file === undefined || file === '-' || file === '/dev/stdin') return read(stdin());
  const bytes = readScriptFile(file, walk);
  if (!bytes) return unknown;
  return bytes.includes(0) ? compiledScriptTargets(bytes) : read(bytes.toString('utf8'));
}

function walkProgram(runner: string, args: string[], stdin: () => string, walk: ScriptWalk): ScriptTarget[] {
  const inlineOption = runner.startsWith('python') ? PYTHON_INLINE : PROGRAM_INLINE;
  const inline: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (inlineOption.test(arg)) inline.push(args[index += 1] ?? '');
    else if (/^--(?:eval|print)=/.test(arg)) inline.push(arg.slice(arg.indexOf('=') + 1));
    else if (!arg.startsWith('-') && inline.length === 0) {
      const file = readScriptFile(arg, walk);
      if (file) return programTargets(file.toString('utf8'), walk);
    }
  }
  return programTargets(inline.length > 0 ? inline.join('\n') : stdin(), walk);
}

/** `bash x.sh`, `source x.sh`, or a script run by its path, whose first line names the runner. */
function walkScriptFile(file: string, args: string[], walk: ScriptWalk, asShell: boolean): void {
  const resolved = resolveFile(file, walk);
  const text = readScriptText(file, walk);
  if (!text || text.includes('\0') || walk.followed.has(resolved)) return;
  const [, interpreter = '', options = ''] = /^#!\s*(\S+)[ \t]*([^\n]*)/.exec(text) ?? [];
  const runner = [interpreter, ...options.split(/\s+/)].filter((word) => word && word !== '-S');
  if (programName(interpreter) === 'env') runner.shift();
  const nested = { ...walk, depth: walk.depth + 1, source: text, followed: new Set([...walk.followed, resolved]) };
  if (asShell || SHELLS.has(programName(runner[0] ?? ''))) walkCommand(text, nested);
  else if (runner.length > 0) walkWords([...runner, resolved, ...args], () => '', nested);
}

/** Is this word the program that settles what the segment does? */
const decidesSegment = (word: string): boolean => {
  const name = programName(word);
  return SCRIPT_RUNNER_NAME.exec(name)?.[0] === name || name === REMOTE_SHELL || SHELLS.has(name) || TEXT_PROGRAMS.has(name) || PROGRAM_RUNNER.test(name);
};

function walkWords(words: string[], stdin: () => string, walk: ScriptWalk): void {
  if (walk.depth > MAX_NESTED_SCRIPTS) return;
  // `name() {` and `function name {` arrive as plain words. The body counts as run: it was written to be called.
  let start = words[0] === 'function' ? 2 : words[1] === '{' ? 1 : 0;
  while (start < words.length && SHELL_KEYWORDS.has(words[start])) start += 1;
  if (LAUNCHERS.has(programName(words[start] ?? ''))) {
    start += 1;
    while (start < words.length && LAUNCHER_WORD.test(words[start])) start += 1;
  }
  const command = words.slice(start);
  // The shared parser peels env, sudo, nohup, timeout, exec ... and says which word is the program.
  const { executions } = parseShellCommand(command.map(quoteWord).join(' '));
  const head = executions.at(0);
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

function walkCommand(source: string, walk: ScriptWalk): void {
  if (walk.depth > MAX_NESTED_SCRIPTS) return;
  const { command, bodies } = liftHereDocuments(source);
  const expand = (word: string) => word.replace(/\$\{(\w+)\}/g, (whole, name: string) =>
    walk.variables.get(name) ?? (name === 'HOME' ? homedir() : whole));
  let piped: (() => string) | undefined;
  for (const segment of parseShellCommand(command).segments) {
    const words = segment.words.map(expand);
    const [program = '', ...args] = words;
    const upstream = piped;
    // Later writes and `cd` must not change what this segment read.
    const now: ScriptWalk = { ...walk, written: new Map(walk.written) };
    const stdin = once(() => [
      ...segment.reads.map((read) => bodies.get(read.path) ?? (read.path.startsWith(HERE_STRING_MARKER)
        ? expand(read.path.slice(HERE_STRING_MARKER.length)) : readScriptText(expand(read.path), now))),
      upstream?.() ?? '',
    ].join('\n'));
    const assignments = words.filter((word) => word !== 'export').map((word) => /^(\w+)=([\s\S]*)$/.exec(word));
    if (assignments.length > 0 && assignments.every((assignment) => assignment !== null)) {
      for (const [, name, value] of assignments) walk.variables.set(name, value);
    } else if (program === 'for' && args[1] === 'in') {
      walk.variables.set(args[0], args.slice(2).find((item) => targetOfName(item)) ?? args[2] ?? '');
    } else if (program === 'cd' && args[0]) {
      walk.cwd = resolveFile(args[0], walk);
    } else if (words.length > 0) {
      walkWords(words, stdin, walk);
    }
    // What the segment hands on: the words it prints, or the text and files it passes through.
    const produced = once(() => [
      args.join('\n'), stdin(),
      ...(program === SCRIPT_COMPILER || (TEXT_PROGRAMS.has(program) && !PRINT_PROGRAMS.has(program)) ? args.map((arg) => readScriptText(arg, now)) : []),
    ].join('\n'));
    const outputs = [...segment.redirects.map((redirect) => redirect.path), ...(program === 'tee' ? args : []),
      ...(program === SCRIPT_COMPILER && args.includes('-o') ? [args[args.indexOf('-o') + 1] ?? ''] : [])];
    for (const output of outputs) walk.written.set(resolveFile(expand(output), now), produced);
    piped = segment.terminator === '|' || segment.terminator === '|&' ? produced : undefined;
  }
}

function findControlledApps(command: string, cwd: string): ScriptTarget[] {
  const found = new Set<ScriptTarget>();
  walkCommand(command, { cwd, depth: 0, source: command, variables: new Map(), written: new Map(), followed: new Set(), found });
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
  for (const target of findControlledApps(command, cwd)) {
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
    if (error instanceof EnvBlockedError && error.target === target) rememberRefusal(sessionId, target);
    throw error;
  }
  const { metadata } = result;
  if (!result.success) {
    if (metadata?.code === 'not_authorized') rememberRefusal(sessionId, target);
  } else if (metadata?.executionStarted === true && metadata.connector === target
    && (metadata.status as { connected?: boolean } | undefined)?.connected !== false) {
    // Mail can also be served by a directly connected mailbox, and a status reply can say "not connected".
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
