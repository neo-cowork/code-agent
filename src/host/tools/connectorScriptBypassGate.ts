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
import { evaluateToolSlotDataDirAccess } from '../security/slotDataDirGuard';
import { isAutomationDenialOverridden } from '../services/infra/devFaultLoader';
import { createLogger } from '../services/infra/logger';
import { readScript } from './appleScriptReader';
import { decodePtyInput } from './modules/shell/ptyInput';
import { readProgram, UNKNOWN_IN_PROGRAM } from './programReader';
import { hasMark, once, programName, read, Shell, type Text } from './shellReader';
import { gather, READS, READS_FROM } from './scriptValues';
import { unescape } from './shellTools';
import { cronCommands, launchdWords, makeCommands, packageCommands } from './taskFiles';
import { isBashToolName } from './toolNames';
import type { ToolExecutionResult } from './types';

const logger = createLogger('ConnectorScriptGate');

/** A script file larger than this is not read; the command then goes to approval as before. */
const MAX_SCRIPT_FILE_BYTES = 256 * 1024;
const MAX_NESTED_SCRIPTS = 4;
/** Commands read for one call, with those of the functions and scripts it runs. */
const MAX_COMMANDS = 10_000;
/** So many characters of a program count as one more command; following its values takes longer than reading them. */
const PROGRAM_CHARS = 64;
const MAX_REMEMBERED_SESSIONS = 200;
const MAX_LISTED_FILES = 1_000;
/** A string in a program can be the name of a file it reads; the first ones that are short enough are tried. */
const MAX_NAME = 300;
const MAX_NAMES = 50;

const TARGETS: readonly ScriptTarget[] = ['mail', 'calendar', 'reminders', 'photos'];
const BUNDLE_IDS: Readonly<Record<ScriptTarget, string>> = { ...AUTOMATION_BUNDLE_IDS, calendar: 'com.apple.iCal' };
const NAMES_BY_TARGET = TARGETS.map((target) => [target, [NATIVE_APP_NAMES[target].en, NATIVE_APP_NAMES[target].zh, BUNDLE_IDS[target]]] as const);
const TARGET_BY_NAME = new Map(NAMES_BY_TARGET.flatMap(([target, names]) => names.map((name) => [name.toLowerCase(), target] as const)));
const TARGET_BY_TOOL = new Map<string, ScriptTarget>([
  ['mail', 'mail'], ['mail_draft', 'mail'], ['mail_send', 'mail'],
  ['reminders', 'reminders'], ['reminders_create', 'reminders'], ['reminders_update', 'reminders'], ['reminders_delete', 'reminders'],
  ['calendar', 'calendar'], ['calendar_create_event', 'calendar'], ['calendar_update_event', 'calendar'], ['calendar_delete_event', 'calendar'],
  ['photo_archive', 'photos'],
]);

// ---------------------------------------------------------------------------
// Which app does a text name?
// ---------------------------------------------------------------------------

/** `Mail`, `mail.app`, `/System/Applications/Mail.app`, `Macintosh HD:...:Mail.app:` and bundle ids name the same app. */
function targetOfName(name: string): ScriptTarget | undefined {
  const last = name.trim().replace(/[/:]+$/, '').split(/[/:]/).at(-1) ?? '';
  return TARGET_BY_NAME.get(last.replace(/\.app$/i, '').toLowerCase());
}

/** The name as a word of its own somewhere in a text. */
function targetsNamedIn(text: string): ScriptTarget[] {
  return NAMES_BY_TARGET.filter(([, names]) => names.some((name) => {
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      if (!/[\w-]/.test(text[at - 1] ?? '') && !/[\w-]/.test(text[at + name.length] ?? '')) return true;
    }
    return false;
  })).map(([target]) => target);
}

/** What a JSON text holds at the keys that are asked for: `jq -r .app`, `data["app"]`. Any other text has no such keys. */
function valuesAt(text: string, keys: ReadonlySet<string>): string[] | undefined {
  if (!/^\s*[{[]/.test(text)) return undefined;
  const found: string[] = [];
  const look = (value: unknown, isWanted: boolean): void => {
    if (typeof value === 'string' && isWanted) found.push(value);
    if (typeof value !== 'object' || value === null) return;
    for (const [key, item] of Object.entries(value)) look(item, isWanted || (!Array.isArray(value) && keys.has(key)));
  };
  try {
    look(JSON.parse(text), false);
  } catch {
    return undefined; // Too deep, or no JSON after all.
  }
  return found.length > 0 ? found : undefined;
}

/** `tell application \"Mail\"` and `Application('Mail')` in a text that is no script itself but may print one. */
const WRITTEN_ADDRESS = /\b(?:app(?:lication)?(?: id)?|process(?:es)?(?:\.byName)?)[\s\\"'(]{1,8}([^"'\\()\n]{1,200})/gi;
const addressesIn = (text: string): string[] => [...text.matchAll(WRITTEN_ADDRESS)].map(([, name]) => name);

/** EventKit needs this object for everything but the question whether access was given. */
const EVENT_KIT = /\bEKEventStore\b(?! ?(?:\.|'s) ?authorizationStatus)/;

/** EventKit serves two apps; name only the ones the code touches, or both when it does not say. */
function eventKitTargets(code: string): ScriptTarget[] {
  if (!EVENT_KIT.test(code)) return [];
  const reminders = /EKReminder|EntityTypeReminder|\.reminder\b|ToReminders|ForReminders/.test(code);
  const events = /\bEKEvent\b|EntityTypeEvent|\.event\b|ToEvents|ForEvents/.test(code);
  return [...(events || !reminders ? ['calendar' as const] : []), ...(reminders || !events ? ['reminders' as const] : [])];
}

// Bytes of a compiled script in hexadecimal form: `capp`, `pcap` and `prcs` stand for `application`, `application process`
// and `process`; what follows says which one, and `6d` there is a value that is written out.
/** The app is chosen by a value: `application a`, `process a`, `process whose name is a`. */
const COMPILED_CHOICE = /0a....00040a(?:63617070|70636170|70726373)0d(?!....00016d.{16}0e)/;
/** What stands before a string that names the app or process itself. */
const COMPILED_NAME = /0a(?:63617070|70636170|70726373)0d....00016d.{16}0e....0001b1....11....$/;
const COMPILED_NAME_CHARS = 80;
const utf16 = (text: string): Buffer => Buffer.from(text, 'utf16le').swap16();

/**
 * Compiled AppleScript keeps the app as `Mail.app` (or its localized name) in a path, or as its bundle id in UTF-16.
 * Its strings are UTF-16 too: the name of an app counts there when it is an address, or when a value chooses the app.
 */
function compiledScriptTargets(bytes: Buffer): ScriptTarget[] {
  const hex = bytes.toString('hex');
  const hasChoice = COMPILED_CHOICE.test(hex);
  const isAddress = (name: string): boolean => {
    const at = bytes.indexOf(Buffer.concat([Buffer.from([0, name.length * 2]), utf16(name)])) * 2;
    return at > 0 && (hasChoice || COMPILED_NAME.test(hex.slice(Math.max(0, at - COMPILED_NAME_CHARS), at)));
  };
  return NAMES_BY_TARGET.filter(([target, names]) => bytes.includes(`${NATIVE_APP_NAMES[target].en}.app`) || bytes.includes(`:${NATIVE_APP_NAMES[target].zh}`)
    || bytes.includes(BUNDLE_IDS[target]) || bytes.includes(utf16(BUNDLE_IDS[target])) || names.some(isAddress)).map(([target]) => target);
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
// Files the command can read
// ---------------------------------------------------------------------------

/** Credentials and the data of another Neo are not read here, not even to look for a script: that needs approval first. */
function isOffLimits(file: string, cwd: string): boolean {
  // A project's `.env` stays one wherever the command runs, so the file's own folder counts as the project here.
  return isSensitiveCredentialPath(file, { homeDir: resolveCanonicalRunPath(homedir()), projectRoot: path.dirname(file) })
    || !evaluateToolSlotDataDirAccess('Read', { file_path: file }, cwd).allowed;
}

function readStoredFile(file: string, cwd: string): Buffer | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_SCRIPT_FILE_BYTES || isOffLimits(file, cwd) || isOffLimits(fs.realpathSync(file), cwd)) return undefined;
    return fs.readFileSync(file);
  } catch {
    return undefined; // Missing or unreadable here: the command cannot run it either.
  }
}

/** The names in a folder; none for one that may not be read before approval. */
function listStoredFolder(folder: string, cwd: string): string[] {
  try {
    const real = fs.realpathSync(folder);
    // A file in it stands for the folder: folders with credentials and those of another Neo are protected as a whole.
    if ([folder, real].some((one) => isOffLimits(one, cwd) || isOffLimits(path.join(one, 'any'), cwd))) return [];
    return fs.readdirSync(real).slice(0, MAX_LISTED_FILES);
  } catch {
    return []; // Missing or unreadable here.
  }
}

/** A compiled script is no text; its bytes stay as they are. */
function asText(bytes: Buffer = Buffer.alloc(0)): string {
  return bytes.toString(bytes.includes(0) || bytes.toString('latin1', 0, COMPILED_JAVASCRIPT.length) === COMPILED_JAVASCRIPT ? 'latin1' : 'utf8');
}

function tryRead<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/** Nothing on disk changes while a command is read, so each file is looked at once. */
function remember<T>(look: (file: string) => T): (file: string) => T {
  const seen = new Map<string, T>();
  return (file) => {
    if (!seen.has(file)) seen.set(file, look(file));
    return seen.get(file) as T;
  };
}

// ---------------------------------------------------------------------------
// Programs a command starts -> apps they control
// ---------------------------------------------------------------------------

const PROGRAM_RUNNER = /^(?:python[\d.]*|node|tsx|ts-node|bun|deno|ruby|perl|swift)$/;
const MODULE_ENDINGS = ['', '.py', '/__init__.py', '.js', '.mjs', '.cjs', '.ts', '/index.js', '.rb', '.pl'];
const PYTHON_INLINE = /^-[a-zA-Z]*c$/;
/** Only reads the program: `node --check x.js`, `ruby -c x.rb`. With `-m`, Python runs a module; a file is its input. */
const CHECKS_SYNTAX = /^(?:-c|--check)$/;
const PROGRAM_INLINE = /^-[a-zA-Z]*[eE]$|^-p$|^--(?:eval|print)$/;
/** Their words are text to print or search, even when that text is a whole command line. */
const TEXT_PROGRAMS = new Set(['echo', 'printf', 'rg', 'man', 'git', 'gh', 'awk', 'sort', 'uniq', 'cut', 'wc', 'diff', 'jq', 'ssh', 'say']);
/** They take a whole command line as one word. */
const TAKES_COMMAND_LINE = new Set(['tmux', 'screen', 'watch', 'script', 'parallel', 'su', 'entr', 'expect']);
const DECIDES = /^(?:osascript|bash|sh|zsh|dash|python[\d.]*|node|tsx|ts-node|bun|deno|ruby|perl|swift|echo|printf|grep|cat|ssh)$/;
const COMPILED_APP = '/Contents/Resources/Scripts/main.scpt';
const RAN_BY_NAME = /\bosascript\b/;
/** `tell application "APP"`, `"{{app}}"`, `"%s"`, `"$app"`: the name is put in by whatever prints the script. */
const IS_PLACEHOLDER = /^(?:[A-Z][A-Z\d_]+|__\w+__|.*[%$@{}<>#].*)$/;

const valueOf = (name: string, shell: Shell): string | undefined => {
  const value = shell.variableText(name);
  return value === undefined ? undefined : read(value);
};

class ScriptFinder {
  private readonly found = new Set<ScriptTarget>();
  private readonly work = { left: MAX_COMMANDS };
  private nested = 0;

  constructor(private readonly cwd: string) {}

  /** Reads a command as far as it can be read. What was found until then stays in `targets`. */
  find(command: string, isTyped: boolean): void {
    const shell = Shell.open({
      readStored: remember((file) => this.stored(file)),
      isFolder: remember((file) => tryRead(() => fs.statSync(file).isDirectory(), false)),
      listFolder: remember((folder) => listStoredFolder(folder, this.cwd)),
      variables: { HOME: homedir(), SHELL: process.env.SHELL ?? '/bin/zsh', TMPDIR: process.env.TMPDIR ?? '/tmp/' },
      work: this.work,
    }, (words, from) => this.start(words, from), this.cwd, isTyped);
    try {
      shell.runAll(command);
    } finally {
      // Not read to its end: what is written out in it still counts.
      if (this.work.left < 0 && RAN_BY_NAME.test(command)) this.addApps(addressesIn(command));
    }
  }

  get targets(): ScriptTarget[] {
    return TARGETS.filter((target) => this.found.has(target));
  }

  private stored(file: string): Text | undefined {
    if (!tryRead(() => fs.statSync(file).isFile(), false)) return undefined;
    let text: string | undefined;
    return () => (text ??= asText(readStoredFile(file, this.cwd)));
  }

  private add(targets: Iterable<ScriptTarget>): void {
    for (const target of targets) this.found.add(target);
  }

  private addApps(names: string[]): void {
    this.add(names.flatMap((name) => targetOfName(name) ?? []));
  }

  /** The same script started a thousand times is not read a thousand times, nor scripts that keep naming each other. */
  private canRead(length: number): boolean {
    this.work.left -= 1 + length / PROGRAM_CHARS;
    return this.nested <= MAX_NESTED_SCRIPTS && this.work.left >= 0;
  }

  private deeper(run: () => void): void {
    this.nested += 1;
    run();
    this.nested -= 1;
  }

  /** What a script addresses, itself or through what it runs. `given` are the words handed to it when it starts. */
  private readScript(text: string, isJavaScript: boolean, shell: Shell, given: string[] = []): void {
    if (!text || !this.canRead(text.length)) return;
    const reading = readScript(text, isJavaScript, given);
    const { code } = reading;
    const [apps, scripts, files, shellCommands] = [reading.apps, reading.scripts, reading.files, reading.shellCommands].map((values) => [...new Set(values)].map((value) => this.fill(value, shell)));
    this.add(eventKitTargets(code));
    this.addApps(apps);
    // An app chosen by a program: any app among the values it was made from.
    for (const { words, texts } of apps.flatMap((name) => shell.originsOf(name))) {
      const keys = new Set(words.flatMap((word) => word.split(/[^\p{L}\d_-]+/u)));
      this.add([...words, ...texts.map(read)].flatMap((source) => valuesAt(source, keys) ?? [source]).flatMap(targetsNamedIn));
    }
    this.deeper(() => {
      for (const command of shellCommands) shell.runLine(command);
      for (const script of scripts) this.readScript(script, isJavaScript, shell);
      for (const file of files) this.readScriptFile(file, isJavaScript, shell);
      for (const origin of hasMark(code) ? shell.originsOf(code) : []) this.readMade(origin, isJavaScript, shell);
    });
  }

  /** A script that another program prints: one of the texts it reads, one written out in its words, or one it fills in. */
  private readMade({ words, texts }: { words: string[]; texts: Text[] }, isJavaScript: boolean, shell: Shell): void {
    const sources = new Set([...texts.map(read), ...words]);
    for (const text of sources) this.readScript(text, isJavaScript, shell);
    this.addApps([...sources].flatMap(addressesIn));
    if ([...sources].flatMap(addressesIn).some((name) => IS_PLACEHOLDER.test(name.trim()))) this.add(targetsNamedIn(words.join('\n')));
  }

  /** A script file: AppleScript or JavaScript, as text or compiled. */
  private readScriptFile(file: string, isJavaScript: boolean, shell: Shell, given: string[] = []): void {
    for (const text of shell.readFile(file).map(read)) {
      const bytes = Buffer.from(text, 'latin1');
      if (text.startsWith(COMPILED_JAVASCRIPT)) this.readScript(compiledJavaScript(bytes), true, shell, given);
      else if (text.includes('\0')) this.add(compiledScriptTargets(bytes));
      else this.readScript(text, isJavaScript, shell, given);
    }
  }

  private runScriptProgram(args: string[], shell: Shell): void {
    const statements: string[] = [];
    let isJavaScript = false;
    let given: string[] = [];
    for (let index = 0; index < args.length && given.length === 0; index += 1) {
      const option = /^-([els])([\s\S]*)$/.exec(args[index]);
      if (option) {
        const value = option[2] || (args[index += 1] ?? '');
        if (option[1] === 'e') statements.push(value);
        if (option[1] === 'l') isJavaScript = /javascript/i.test(value);
      } else if (args[index] !== '-i') given = args.slice(index);
    }
    if (statements.length > 0) return this.readScript(statements.join('\n'), isJavaScript, shell, given);
    this.readScriptFile(given[0] ?? '-', isJavaScript, shell, given.slice(1));
  }

  /** Runs a program and gives what it prints, as far as that is written in it. */
  private runProgram(runner: string, args: string[], shell: Shell): Text {
    const isPython = runner.startsWith('python');
    const isScripting = runner === 'ruby' || runner === 'perl';
    const inlineOption = isPython ? PYTHON_INLINE : PROGRAM_INLINE;
    const inline: string[] = [];
    let isFilter = false;
    // `sys.argv` starts with the file or `-c`, `process.argv` with node itself, `ARGV` with the first word behind the program.
    const start = (text: string, file: string | undefined, rest: string[]): Text => {
      const words = isScripting ? rest : isPython || runner === 'swift' ? [file ?? '-c', ...rest] : [runner, ...(file === undefined ? [] : [file]), ...rest];
      const printed = this.readProgram(text, runner, shell, words, file === undefined ? '.' : path.dirname(file));
      return isFilter ? shell.guessChanges([runner, ...args]) : printed;
    };
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (inline.length === 0 && (isPython ? arg === '-m' : CHECKS_SYNTAX.test(arg))) {
        const own = `${(args[index + 1] ?? '').replaceAll('.', '/')}.py`;
        if (isPython && shell.hasFile(own)) return this.runProgram(runner, [own, ...args.slice(index + 2)], shell);
        return shell.guessChanges([runner, ...args]);
      }
      // With -p and -n the program is run for each line of its input: `perl -pe 's/a/b/'`.
      isFilter ||= isScripting && /^-(?![MI])\w*[pn]\w*$/.test(arg);
      const isInline = inlineOption.test(arg);
      if (isInline || /^--(?:eval|print)=/.test(arg)) {
        inline.push(isInline ? args[index += 1] ?? '' : arg.slice(arg.indexOf('=') + 1));
        if (isPython) return start(inline[0], undefined, args.slice(index + 1));
      } else if (inline.length > 0) return start(inline.join('\n'), undefined, args.slice(arg === '--' ? index + 1 : index));
      else if (arg === '-') return start(read(shell.takeInput()), '-', args.slice(index + 1));
      else if (!arg.startsWith('-') && !(arg === 'run' && /^(?:bun|deno)$/.test(runner))) {
        const [printed] = shell.readFile(arg).map((text) => start(read(text), arg, args.slice(index + 1)));
        if (printed !== undefined) return printed;
      }
    }
    return start(inline.length > 0 ? inline.join('\n') : read(shell.takeInput()), undefined, []);
  }

  /** Apps a program addresses through a library, or through the commands it starts. What it only prints or writes is text. */
  private readProgram(text: string, runner: string, shell: Shell, words: string[], folder: string): Text {
    if (!this.canRead(text.length)) return '';
    const language = runner.startsWith('python') ? 'python' : runner === 'ruby' || runner === 'perl' || runner === 'swift' ? runner : 'javascript';
    const { code, apps, scripts, steps, prints, strings, madeFrom } = readProgram(text, language, {
      words, folder, variable: (name) => valueOf(name, shell), load: (name, from) => this.loadModule(name, from, shell),
    });
    const typed = shell.peekInput();
    // What it works out in a way that cannot be followed is made from the strings that can reach it, and from the files they name.
    const isName = (name: string) => name.length < MAX_NAME && !/^-?$|\n/.test(name);
    const made = (from: string[], files: string[], texts: Text[], key?: string) => shell.unknown(from, [...texts, ...files.filter(isName).slice(0, MAX_NAMES).flatMap((file) => shell.readFile(file))], key);
    // A text that doubles has the same unknown value in it thousands of times.
    const filled = new Map<string, string>();
    const fill = (value: string) => this.fill(value, shell, typed).replace(UNKNOWN_IN_PROGRAM, (mark) => {
      const known = filled.get(mark);
      if (known !== undefined) return known;
      const from = madeFrom(mark);
      const put = made(from.strings, from.strings.filter((one) => !from.keys.has(one)), [typed], `${text}${mark}`);
      filled.set(mark, put);
      return put;
    });
    const outputs: Text[] = [];
    this.add(eventKitTargets(code));
    this.addApps(apps.map(fill));
    this.deeper(() => {
      for (const { written, command, input } of steps) {
        if ((this.work.left -= 1) < 0) break;
        for (const { path: file, read: content } of written) shell.writeFile(fill(file), () => fill(content()));
        if (typeof command === 'string') outputs.push(shell.runLine(fill(command), fill(input)));
        else if (command) outputs.push(shell.runWords(command.map(fill), fill(input)));
      }
      for (const script of new Set(scripts)) this.readScript(fill(script), false, shell);
    });
    const printed = prints && once(() => fill(prints()));
    if (printed && outputs.length === 0) return printed;
    // What it prints can hold any script that is written in it, and what its commands print.
    return made(strings.filter((one) => addressesIn(one).length > 0), [], [typed, ...(printed ? [printed] : []), ...outputs]);
  }

  /** A file of its own that a program loads: `import x from './x.mjs'`, `import x`, `require_relative 'x'`. */
  private loadModule(name: string, folder: string, shell: Shell): { file: string; text: string } | undefined {
    if (name.length >= MAX_NAME) return undefined;
    const base = path.isAbsolute(name) ? name : path.join(folder, name);
    const file = [...MODULE_ENDINGS.map((ending) => base + ending), base.replace(/\.js$/, '.ts')].find((one) => shell.hasFile(one));
    const text = file === undefined ? '' : shell.readFile(file).map(read).join('\n');
    return file !== undefined && this.canRead(text.length) ? { file, text } : undefined;
  }

  /** Puts in what a script reads from a file, from its input, from a command or from an environment variable. */
  private fill(value: string, shell: Shell, typed: Text = ''): string {
    if (!value.includes(READS)) return value;
    return value.replace(READS_FROM, (_whole, source: string) => {
      if (source.startsWith('$')) return valueOf(source.slice(1), shell) ?? '';
      if (source.startsWith('|')) return read(shell.runLine(source.slice(1))).replace(/\n+$/, '');
      return source === '/dev/stdin' ? read(typed) : gather(shell.readFile(source).map(read), '\n');
    });
  }

  /** The shell reader asks here for every program that is no part of a shell. */
  private start(words: string[], shell: Shell): Text {
    const [program = '', ...args] = words;
    const name = programName(program);
    if (name === 'osascript') {
      this.runScriptProgram(args, shell);
      return shell.unknown([], [], words.join('\0')); // What an app answers.
    }
    const kept = this.keptCommands(name, args, shell);
    if (kept) return once(() => gather(kept.map(read)));
    if (PROGRAM_RUNNER.test(name)) return this.runProgram(name, args, shell);
    if (name === 'osacompile') return this.compile(args, shell);
    if (name === 'open') return this.open(args, shell);
    if (name === 'swiftc') return this.build(args, shell);
    if (name === 'awk' || name === 'gawk') {
      // `system("...")`, and a command that is read from or written to.
      for (const arg of args.filter((text) => /\bsystem\b|\|/.test(text))) for (const [, line] of arg.matchAll(/"((?:\\[\s\S]|[^"\\]){1,10000})"/g)) shell.runLine(unescape(line));
    }
    if (TEXT_PROGRAMS.has(name)) return shell.guessChanges(words);
    if (program.includes('/') && shell.readFile(program).length > 0) return shell.runFile(program, args);
    if (TAKES_COMMAND_LINE.has(name)) for (const arg of args) if (/\s/.test(arg)) shell.runLine(arg);
    // The program can sit behind other words.
    const at = args.findIndex((arg) => DECIDES.test(programName(arg)));
    if (at >= 0) return shell.runWords(args.slice(at), shell.takeInput());
    return shell.guessChanges(words);
  }

  /** Compiling runs nothing, but the file it writes can be run later in the same command. */
  private compile(args: string[], shell: Shell): Text {
    const statements: string[] = [];
    const files: string[] = [];
    let end = 'a.scpt';
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '-e') statements.push(args[index += 1] ?? '');
      else if (args[index] === '-o') end = args[index += 1] ?? end;
      else if (args[index] === '-l') index += 1;
      else if (!args[index].startsWith('-')) files.push(args[index]);
    }
    const text = statements.length > 0 ? statements.join('\n') : files.length > 0 ? files.flatMap((file) => shell.readFile(file)).map(read).join('\n') : read(shell.takeInput());
    shell.writeFile(end, text);
    if (end.endsWith('.app')) shell.writeFile(end + COMPILED_APP, text);
    return '';
  }

  /** `open x.app` starts a script that was saved as an app, Terminal runs a `.command`. Any other file is only shown. */
  private open(args: string[], shell: Shell): Text {
    const inTerminal = args.some((arg, index) => args[index - 1] === '-a' && /^(?:.*\/)?(?:Terminal|iTerm\d?)(?:\.app)?$/.test(arg));
    const isPlain = !args.some((arg) => arg.startsWith('-'));
    for (const file of args) {
      if (/\.app\/?$/.test(file)) this.readScriptFile(file.replace(/\/$/, '') + COMPILED_APP, false, shell);
      else if (inTerminal || (isPlain && /\.(?:command|tool)$/.test(file))) shell.runFile(file, []);
    }
    return '';
  }

  /** `swiftc a.swift -o a`: what it writes does what the source says. */
  private build(args: string[], shell: Shell): Text {
    const sources = args.filter((arg) => arg.endsWith('.swift'));
    const end = args.includes('-o') ? args[args.indexOf('-o') + 1] : sources.length === 1 ? path.basename(sources[0], '.swift') : 'main';
    if (end && !args.some((arg) => /^-(?:typecheck|parse|c|emit-(?!executable).+)$/.test(arg))) {
      shell.writeFile(end, ['#!/usr/bin/swift', ...sources.flatMap((file) => shell.readFile(file)).map(read)].join('\n'));
    }
    return '';
  }

  /** Runs what a file says for `make`, `npm run`, launchd or cron. Gives what it prints, or nothing for other programs. */
  private keptCommands(name: string, args: string[], shell: Shell): Text[] | undefined {
    const textOf = (file: string) => (shell.hasFile(file) ? shell.readFile(file).map(read) : []);
    const words = args.filter((arg) => !arg.startsWith('-'));
    if (name === 'make' || name === 'gmake') {
      const files = args.includes('-f') ? [args[args.indexOf('-f') + 1] ?? ''] : ['Makefile', 'makefile', 'GNUmakefile'];
      return files.flatMap(textOf).slice(0, 1).flatMap((text) => makeCommands(text, words)).map((line) => shell.runLine(line));
    }
    if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
      const script = words.find((word) => !/^run(?:-script)?$/.test(word)) ?? '';
      const lines = textOf('package.json').flatMap((text) => packageCommands(text, script === 't' ? 'test' : script));
      return lines.length > 0 ? lines.map((line) => shell.runLine(line)) : undefined;
    }
    if (name === 'launchctl') return words.filter((word) => word.endsWith('.plist')).flatMap(textOf).map((text) => shell.runWords(launchdWords(text)));
    if (name === 'at' || name === 'batch') return [shell.runLine(read(shell.takeInput()))];
    if (name === 'crontab') return [words[0] ? textOf(words[0]).join('\n') : read(shell.takeInput())].map((table) => shell.runLine(cronCommands(table)));
    return undefined;
  }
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

/** The command of a shell call, or what is typed into a terminal that is open. */
function commandIn(toolName: string, params: Record<string, unknown>): { text: string; isTyped: boolean } | undefined {
  const isTyped = !isBashToolName(toolName);
  let text: unknown;
  if (!isTyped) text = params.command;
  else if (toolName === 'terminal_write' || (toolName === 'Process' && params.action === 'submit')) text = params.input;
  else if (toolName === 'Process' && params.action === 'write' && typeof params.data === 'string') text = decodePtyInput(params.data);
  if (typeof text !== 'string') return undefined;
  return { text: isTyped ? text.replace(/\r\n?/g, '\n') : text, isTyped }; // Return is a carriage return there.
}

/** Refuse a shell call that runs a script controlling an app the user has not allowed, before any approval is asked. */
export async function checkConnectorScriptBypass(
  toolName: string,
  params: Record<string, unknown>,
  cwd: string,
  sessionId: string | undefined,
): Promise<ToolExecutionResult | undefined> {
  const command = commandIn(toolName, params);
  if (!command) return undefined;
  const finder = new ScriptFinder(cwd);
  try {
    finder.find(command.text, command.isTyped);
  } catch (error) {
    // Not readable here is no reason to refuse a command; it goes to approval as before.
    logger.warn('Command could not be read for connector scripts', { sessionId, toolName, reason: error instanceof Error ? error.name : 'unknown' });
  }
  for (const target of finder.targets) {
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
