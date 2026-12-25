// Follows a shell script without running it: variables, lists, functions, `$( )`, pipes and the files it writes. Every
// program it would start is handed to the caller with its words and input. A value that cannot be known here becomes a
// mark that remembers what it was made from.
import path from 'node:path';
import { gather, quoteWord } from './scriptValues';
import { shellScript } from '../security/shellOptions';
import { type Assignment, type Command, parseShell, type Redirect, type Variable, type Word } from './shellSyntax';
import { globPattern, matchesGlob, printed, readsInput, readSed, TEXT_TOOLS, toolOutput } from './shellTools';

/** Read only when it is needed: a file, or what a command prints. */
export type Text = string | (() => string);
export const read = (text: Text): string => (typeof text === 'string' ? text : text());

/** What an unknown value was made from: the words of the program that gives it, and the texts it could read. */
interface Origin { words: string[]; texts: Text[] }
const MARK = /\uE05D(\d+)\uE05E/g;
export const hasMark = (text: string): boolean => text.includes('\uE05D');

/** The file system as far as this command changes it, and what all its shells share. */
interface World {
  /** What is on disk; `undefined` when there is no such file, or none that may be read. */
  readStored(file: string): Text | undefined;
  isFolder(file: string): boolean;
  listFolder(folder: string): string[];
  variables: Readonly<Record<string, string>>;
  /** Work that is left. Below zero nothing more is read. */
  work: { left: number };
}
/** A program that is no part of the shell. Gives what it prints. */
type StartProgram = (words: string[], shell: Shell) => Text;

type Value = Text | Text[];
/** One way a file can have been filled; what is appended comes behind what was there. */
interface Written { text: Text; before?: Written }
interface State { values: Map<string, Value[]>; files: Map<string, Written[]>; cwd: string }

/** Different values a name, a word or a file can have, because branches or loops leave it open. */
const MAX_CHOICES = 20;
const MAX_ROUNDS = 2_000;
const MAX_CALLS = 16;
const MAX_LISTED = 200;
const MAX_BRACES = 10;
const MAX_PATH = 1_000;
const CLIPBOARD = '/dev/clipboard';
/** So many characters to read count as one more command. */
const CHARS = 256;
const MAX_CHANGED_CHARS = 10_000;

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const DECLARES = new Set(['export', 'declare', 'local', 'typeset', 'readonly']);
const SILENT = new Set([':', 'true', 'false', 'test', '[', 'wait', 'exit', 'return', 'break', 'continue', 'sleep', 'kill', 'chmod', 'touch', 'rm', 'mkdir', 'let', 'alias', 'umask', 'ulimit', 'shopt', 'setopt', 'hash', 'jobs']);
/** Programs that start the one behind them, with the options that take a word of their own. */
const WRAPPERS: Readonly<Record<string, RegExp | undefined>> = {
  sudo: /^-[ugphCrtTRDU]$/, doas: /^-[uC]$/, env: /^(?:-[uCP]|--unset|--chdir)$/, nice: /^-n$/, timeout: /^-[ks]$/, gtimeout: /^-[ks]$/, exec: /^-a$/,
  caffeinate: /^-[tw]$/, xcrun: /^--?(?:sdk|toolchain)$/, stdbuf: undefined, arch: undefined, command: undefined, builtin: undefined, nohup: undefined, setsid: undefined, uv: undefined, time: undefined,
};
const WRAPPER_WORD = /^(?:-.*|\d+(?:\.\d+)?[smhd]?|run)$/s;
const ENVIRONMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;

export const once = (make: () => string): (() => string) => {
  let text: string | undefined;
  return () => (text ??= make());
};
function join(texts: Text[], link = ''): Text {
  if (texts.length === 1) return texts[0];
  return texts.every((text) => typeof text === 'string') ? gather(texts, link) : once(() => gather(texts.map(read), link));
}
export const programName = (program: string): string => path.posix.basename(program);

/** What a command reads. Reading takes it away for the next one. */
class Input {
  /** Changes whenever something was read. */
  turn = 0;
  constructor(private left: Text) {}

  peek(): Text {
    return this.left;
  }

  take(): Text {
    const { left } = this;
    this.left = '';
    this.turn += 1;
    return left;
  }

  /** The next line, without its end; `undefined` when nothing is left. */
  line(end: string): string | undefined {
    const text = read(this.left);
    if (!text) return undefined;
    const at = end ? text.indexOf(end) : -1;
    this.left = at < 0 ? '' : text.slice(at + end.length);
    this.turn += 1;
    return at < 0 ? text : text.slice(0, at);
  }
}

/** What unknown values were made from, for the whole command. */
class Origins {
  private readonly all: Origin[] = [];
  private readonly known = new Map<string, string>();

  /** The same unknown thing gets the same mark, so a file that is written to an unknown path is found there again. */
  mark(origin: Origin, key?: string): string {
    const known = key === undefined ? undefined : this.known.get(key);
    if (known) return known;
    const mark = `\uE05D${this.all.push(origin) - 1}\uE05E`;
    if (key !== undefined) this.known.set(key, mark);
    return mark;
  }

  of(text: string): Origin[] {
    return [...text.matchAll(MARK)].flatMap(([, index]) => this.all[Number(index)] ?? []);
  }
}

/** Everything below runs in one shell process. A group in brackets, `$( )` and a pipe get their own. */
export class Shell {
  private input = new Input('');
  private output: (text: Text) => void = () => {};
  private readonly args: { zero: string } = { zero: '' };
  private oldCwd: string | undefined;
  private folders: string[] = [];
  private keepsRedirects = false;
  private isDry = false;
  private atExit = '';
  private channels: Array<{ file: string; body: Command }> = [];

  private constructor(
    private readonly world: World,
    private readonly start: StartProgram,
    private readonly origins: Origins,
    private readonly functions: Map<string, { body: Command; isCalled: boolean }>,
    private values: Map<string, Value[]>,
    /** Shared by all shells: they work on the same disk. */
    private readonly disk: { files: Map<string, Written[]>; moved: Array<{ from: string; to: string }>; folders: Set<string>; made: Text[] },
    public cwd: string,
    private depth: number,
    private isZsh: boolean,
  ) {}

  static open(world: World, start: StartProgram, cwd: string, isZsh = false): Shell {
    return new Shell(world, start, new Origins(), new Map(), new Map(), { files: new Map(), moved: [], folders: new Set(), made: [] }, cwd, 0, isZsh);
  }

  // -------------------------------------------------------------------------
  // For the caller
  // -------------------------------------------------------------------------

  /** Runs a script in this shell, then every function that it only defines: it was written to be called. */
  runAll(script: string): void {
    this.runText(script);
    this.runText(this.atExit);
    this.values.delete('@');
    for (const [name, { isCalled }] of [...this.functions]) if (!isCalled) this.call(name, undefined);
  }

  /** Runs a command line as `sh -c` does, and gives what it prints. */
  runLine(line: string, input: Text = ''): Text {
    return this.apart((shell) => shell.runText(line), input);
  }

  /** Runs a program with these words. */
  runWords(words: string[], input: Text = ''): Text {
    return this.apart((shell) => shell.execute(words, new Map()), input);
  }

  runFile(file: string, words: string[]): Text {
    return this.apart((shell) => shell.runScript(file, words, false), this.input.take());
  }

  peekInput(): Text {
    return this.input.peek();
  }

  takeInput(): Text {
    return this.input.take();
  }

  /** Every way this file can be filled; none when there is no such file. */
  readFile(file: string): Text[] {
    const full = this.resolve(file);
    if (/^\/dev\/(?:stdin|fd\/0)$/.test(file) || file === '-') return [this.input.take()];
    const written = this.disk.files.get(full);
    if (written) return written.map(textOf);
    const moved = [...this.disk.moved].reverse().find(({ to }) => full.startsWith(`${to}/`));
    const stored = this.world.readStored(moved ? `${moved.from}${full.slice(moved.to.length)}` : full);
    if (stored !== undefined) return [stored];
    // Which file it is stays open, so it can be any of those this command wrote.
    if (hasMark(full) && this.disk.files.size > 0) return [this.unknown([], [...this.disk.files.values()].flatMap((files) => files.map(textOf)))];
    return this.disk.made.length > 0 ? [this.unknown([], this.disk.made)] : [];
  }

  hasFile(file: string): boolean {
    const full = this.resolve(file);
    return this.disk.files.has(full) || this.world.readStored(full) !== undefined;
  }

  writeFile(file: string, text: Text): void {
    this.disk.files.set(this.resolve(file), [{ text }]);
  }

  copyFile(from: string, to: string): void {
    const [source, end] = [this.resolve(from), this.resolve(to)];
    const known = this.disk.files.get(source);
    let isFolder = false;
    for (const [file, written] of known ? [] : [...this.disk.files]) {
      if (!file.startsWith(`${source}/`)) continue;
      isFolder = true;
      // No folder is copied into itself, and copying one back and forth ends with the work that is left.
      if (file.startsWith(`${end}/`) || !this.spend(1)) continue;
      this.disk.files.set(end + file.slice(source.length), written);
    }
    if (known) this.disk.files.set(end, known);
    else if (isFolder || this.world.isFolder(source)) {
      this.disk.moved.push({ from: source, to: end });
      this.disk.folders.add(end);
    } else {
      const texts = this.readFile(from);
      if (texts.length > 0) this.disk.files.set(end, texts.map((text) => ({ text })));
    }
  }

  /** A value nobody can know here, made from these words and texts. */
  unknown(words: string[], texts: Text[], key?: string): string {
    return this.origins.mark({ words, texts }, key);
  }

  originsOf(text: string): Origin[] {
    return this.origins.of(text);
  }

  /** What an unknown program prints: anything it can make from its words, its input and the files it is given. */
  guess(words: string[]): Text {
    const files = words.slice(1).filter((arg) => arg.length < MAX_PATH && !/^-|\n/.test(arg)).map((file) => this.resolve(file));
    const written = files.flatMap((file) => (this.writtenIn(file).length > 0 ? this.writtenIn(file) : [file]))
      .flatMap((file) => this.disk.files.get(file)?.map(textOf) ?? []);
    const others = files.flatMap((file) => (this.isWritten(file) ? [] : this.world.readStored(file) ?? (/\.\w+$/.test(file) ? this.disk.made : [])));
    const input = this.input.peek();
    return this.unknown(words, [input, ...written, ...others], input === '' && written.length === 0 && this.disk.made.length === 0 ? words.join('\0') : undefined);
  }

  /** The same for a program that may also have written files: one it was given (`sort -o`), or a new one (`gzip a`). */
  guessChanges(words: string[]): Text {
    const made = this.guess(words);
    if (words.slice(1).some((arg) => !arg.startsWith('-') && this.isWritten(this.resolve(arg)))) this.disk.made.push(made);
    for (const arg of words.slice(1)) {
      const file = arg.length < MAX_PATH && !/^-|\n/.test(arg) ? this.resolve(arg) : undefined;
      if (!file) continue;
      const stored = this.disk.files.has(file) ? undefined : this.world.readStored(file);
      const before = this.disk.files.get(file) ?? (stored === undefined ? [] : [{ text: stored }]);
      this.disk.files.set(file, [...before, { text: made }].slice(-MAX_CHOICES));
    }
    return made;
  }

  /** What a program finds in this environment variable. */
  variableText(name: string): Text | undefined {
    const values = this.scalars(this.lookup(name) ?? []);
    return values.length > 1 ? this.unknown([], values) : values[0];
  }

  resolve(file: string): string {
    const home = this.world.variables.HOME ?? '/';
    return file === '~' ? home : file.startsWith('~/') ? path.join(home, file.slice(2)) : path.resolve(this.cwd, file);
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------

  private spend(amount: number): boolean {
    this.world.work.left -= amount;
    return this.world.work.left >= 0;
  }

  private runText(script: string): void {
    if (this.depth <= MAX_CALLS && this.spend(1 + script.length / CHARS)) this.run(parseShell(script, this.isZsh));
  }

  /** Runs something in a shell of its own and gives what it prints. */
  private apart(run: (shell: Shell) => void, input?: Text, output?: (text: Text) => void): Text {
    const shell = new Shell(this.world, this.start, this.origins, new Map(this.functions), new Map(this.values), this.disk, this.cwd, this.depth + 1, this.isZsh);
    const texts: Text[] = [];
    shell.input = input === undefined ? this.input : new Input(input);
    shell.output = output ?? ((text) => { if (text !== '') texts.push(text); });
    shell.args.zero = this.args.zero;
    shell.oldCwd = this.oldCwd;
    if (this.depth <= MAX_CALLS) run(shell);
    if (shell.atExit) shell.runText(shell.atExit);
    for (const [name, { isCalled }] of shell.functions) if (isCalled && this.functions.has(name)) this.functions.set(name, { ...this.functions.get(name) as { body: Command }, isCalled });
    return texts.length === 0 ? '' : join(texts);
  }

  private run(command: Command): void {
    if (!this.spend(1)) return;
    if (command.redirects) this.redirected(command.redirects, () => this.runBody(command));
    else this.runBody(command);
  }

  private runBody(command: Command): void {
    if (command.kind === 'run') this.runSimple(command.sets, command.words);
    else if (command.kind === 'function') this.functions.set(command.name, { body: command.body, isCalled: false });
    else if (command.kind === 'group') {
      if (command.isApart) this.apart((shell) => shell.run(command.body), undefined, this.output);
      else this.run(command.body);
    } else if (command.kind === 'list') {
      for (const { command: item, isMaybe } of command.items) {
        if (isMaybe) this.choose([item], false);
        else this.run(item);
      }
    } else if (command.kind === 'pipe') {
      let text: Text | undefined;
      for (const [index, part] of command.commands.entries()) {
        const isLast = index === command.commands.length - 1;
        if (!isLast) text = this.apart((shell) => shell.run(part), text);
        else if (this.isZsh) this.withInput(text ?? '', () => this.run(part)); // The last one keeps its variables in zsh.
        else this.apart((shell) => shell.run(part), text, this.output);
      }
    } else if (command.kind === 'choice') {
      for (const test of command.tests) this.run(test);
      this.choose(command.branches, command.isComplete);
    } else this.loop(command);
  }

  private loop({ name, items, test, body }: Command & { kind: 'loop' }): void {
    if (test) {
      for (let round = 0; round < MAX_ROUNDS && this.world.work.left > 0; round += 1) {
        const { turn } = this.input;
        this.isDry = false;
        this.run(test);
        if (this.isDry) break;
        this.run(body);
        // What a round leaves behind is there in the next one, so two are enough when nothing new is read.
        if (round > 0 && this.input.turn === turn) break;
      }
      return;
    }
    const texts = items ? this.lines(items).flat() : this.listOf('@');
    for (const text of texts.slice(0, MAX_ROUNDS)) {
      if (this.world.work.left <= 0) break;
      if (name) this.values.set(name, [text]);
      this.run(body);
    }
  }

  /** Runs each branch from the same start; afterwards everything can be as any of them leaves it. */
  private choose(branches: Command[], isComplete: boolean): void {
    const save = (): State => ({ values: new Map(this.values), files: new Map(this.disk.files), cwd: this.cwd });
    const restore = ({ values, files, cwd }: State) => {
      this.values = new Map(values);
      this.disk.files.clear();
      for (const [file, written] of files) this.disk.files.set(file, written);
      this.cwd = cwd;
    };
    this.spend((this.values.size + this.disk.files.size) >> 5);
    const before = save();
    const ends = isComplete ? [] : [before];
    for (const branch of branches) {
      if (ends.length > (isComplete ? 0 : 1)) restore(before);
      this.run(branch);
      ends.push(save());
    }
    if (ends.length < 2) return;
    this.values = merge(ends.map(({ values }) => values), () => []);
    const files = merge(ends.map(({ files: written }) => written), (file) => {
      const stored = this.world.readStored(file);
      return stored === undefined ? [] : [{ text: stored }];
    });
    this.disk.files.clear();
    for (const [file, written] of files) this.disk.files.set(file, written);
  }

  private withInput(text: Text, run: () => void): void {
    const { input } = this;
    this.input = new Input(text);
    run();
    this.input = input;
  }

  private redirected(redirects: Redirect[], run: () => void): void {
    const { input, output } = this;
    let texts: Text[] | undefined;
    for (const { by, from, to } of redirects) {
      if (by === '<<<') texts = this.texts(to);
      else if (by === '<') {
        const files = from === '' || from === '0' ? this.texts(to).map(read) : [];
        if (files.length > 0 && files[0] !== '/dev/stdin') texts = files.flatMap((file) => this.readFile(file));
        if (texts?.length === 0) texts = [''];
      } else if (from === '' || from === '1' || from === '&') {
        const files = this.texts(to).map(read);
        if (files.some((file) => /^\/dev\/(?:stdout|tty|fd\/1)$/.test(file))) continue;
        const full = files.filter((file) => file && !file.startsWith('/dev/') || this.channels.some((one) => one.file === file)).map((file) => this.resolve(file));
        for (const file of full) if (by === '>') this.disk.files.set(file, [{ text: '' }]);
        this.output = (text) => {
          for (const file of full) this.append(file, text);
        };
      }
    }
    for (const text of texts ?? [undefined]) {
      if (text !== undefined) this.input = new Input(text);
      run();
    }
    if (!this.keepsRedirects) Object.assign(this, { input, output });
    this.keepsRedirects = false;
    this.drain();
  }

  /** `echo a > >(cat)`: what was written to such a place goes to its command. */
  private drain(): void {
    for (const { file, body } of this.channels.splice(0)) for (const text of this.readFile(file)) this.apart((shell) => shell.run(body), text, this.output);
  }

  private append(file: string, text: Text): void {
    const stored = this.disk.files.has(file) ? undefined : this.world.readStored(file);
    const before = this.disk.files.get(file) ?? [stored === undefined ? undefined : { text: stored }];
    this.disk.files.set(file, before.map((written) => ({ text, before: written })));
  }

  private runSimple(sets: Assignment[], words: Word[]): void {
    if (words.length === 0) {
      for (const set of sets) this.assign(set);
      return;
    }
    for (const line of this.lines(words)) {
      if (!this.spend(1)) return;
      const name = line.length > 0 ? read(line[0]) : '';
      const isLasting = line.length === 0 || DECLARES.has(name);
      const environment = new Map<string, Text>();
      for (const set of sets) {
        if (isLasting) this.assign(set);
        else if (set.value) environment.set(set.name, this.texts(set.value)[0] ?? '');
      }
      this.execute(line, environment);
    }
    if (this.channels.length > 0) this.drain();
  }

  private call(name: string, args: Text[] | undefined): void {
    const called = this.functions.get(name);
    if (!called || this.depth > MAX_CALLS) return;
    called.isCalled = true;
    const before = this.values.get('@');
    if (args) this.values.set('@', [args]);
    // A function runs in the same shell; only the count of open calls goes up.
    this.depth += 1;
    this.run(called.body);
    this.depth -= 1;
    if (before) this.values.set('@', before);
    else this.values.delete('@');
  }

  private execute(line: Text[], environment: Map<string, Text>): void {
    if (line.length === 0) return;
    const word = read(line[0]);
    const name = programName(word);
    const texts = line.slice(1);
    if (this.functions.has(word)) {
      const before = [...environment].map(([key]) => [key, this.values.get(key)] as const);
      for (const [key, value] of environment) this.values.set(key, [value]);
      this.call(word, texts);
      for (const [key, value] of before) if (value) this.values.set(key, value);
      return;
    }
    if (word === 'echo' || (word === 'printf' && read(texts[0] ?? '') !== '-v')) {
      if (texts.every((text) => typeof text === 'string')) this.output(toolOutput(name, texts, () => '', () => '') ?? '');
      else this.output(once(() => toolOutput(name, texts.map(read), () => '', () => '') ?? ''));
      return;
    }
    const args = texts.map(read);
    // Each word can name a file, so more files make a command more work.
    if (!this.spend(args.reduce((sum, arg) => sum + arg.length + (this.disk.files.size >> 2), 0) / CHARS)) return;
    if (name in WRAPPERS && !(name === 'command' && /^-[vV]/.test(args[0] ?? ''))) this.unwrap(name, args, environment);
    else if (!this.builtin(name, args, environment) && !this.changesFiles(name, args)) this.runProgram(name, [word, ...args], environment);
  }

  /** Starts what stands behind `sudo`, `env`, `timeout` ... */
  private unwrap(name: string, args: string[], environment: Map<string, Text>): void {
    const valued = WRAPPERS[name];
    let at = 0;
    for (; at < args.length; at += 1) {
      const set = name === 'env' || name === 'sudo' ? ENVIRONMENT.exec(args[at]) : null;
      if (set) environment.set(set[1], set[2]);
      else if (name === 'env' && /^(?:-S|--split-string)/.test(args[at])) return this.runText([args[at].replace(/^(?:-S|--split-string=?)/, ''), ...args.slice(at + 1)].join(' '));
      else if (valued?.test(args[at])) at += 1;
      else if (args[at] === '--') { at += 1; break; } else if (!WRAPPER_WORD.test(args[at])) break;
    }
    if (at < args.length) this.execute(args.slice(at), environment);
    else if (name === 'exec') this.keepsRedirects = true;
  }

  private runProgram(name: string, words: string[], environment: Map<string, Text>): void {
    const args = words.slice(1);
    if (environment.size > 0) {
      this.apart((shell) => {
        for (const [key, value] of environment) shell.values.set(key, [value]);
        shell.runProgram(name, words, new Map());
      }, undefined, this.output);
      return;
    }
    if (SHELLS.has(name)) return this.runShell(name, args);
    if (name === 'xargs') return this.runForItems(args);
    if (name === 'find' && args.some((arg) => /^-(?:exec|execdir|ok)$/.test(arg))) return this.runForFiles(args);
    if (!TEXT_TOOLS.has(name)) return this.output(this.start(words, this));
    // The files as they are now, not as a later command leaves them.
    const files = new Map(args.filter((arg) => !arg.startsWith('-') && arg.length < MAX_PATH).map((arg) => [arg, this.readFile(arg)]));
    const guess = this.guess(words);
    const input = readsInput(name, args) ? this.input.take() : '';
    this.output(once(() => toolOutput(name, args, () => read(input), (file) => gather((files.get(file) ?? []).map(read), '\n')) ?? read(guess)));
  }

  private runShell(name: string, args: string[]): void {
    const script = shellScript(args);
    const isZsh = name === 'zsh';
    const file = script && 'scriptIndex' in script ? script.scriptIndex : undefined;
    const isTyped = file === undefined || args.slice(0, file).some((arg) => /^-\w*s\w*$/.test(arg));
    this.apart((shell) => {
      shell.isZsh = isZsh;
      if (script && 'command' in script) {
        shell.args.zero = args[script.commandIndex + 1] ?? name;
        shell.values.set('@', [args.slice(script.commandIndex + 2)]);
        shell.runText(script.command);
      } else if (!isTyped) shell.runScript(args[file], args.slice(file + 1), true);
      else {
        if (file !== undefined) shell.values.set('@', [args.slice(file)]);
        shell.runText(read(this.input.take()));
      }
    }, undefined, this.output);
  }

  /** `bash x.sh`, or a script started by its path, whose first line names the program for it. */
  private runScript(file: string, args: string[], asShell: boolean): void {
    for (const text of this.readFile(file).map(read)) {
      if (!text || text.includes('\0')) continue;
      // A shell reads a file without a first line for another program itself.
      const [, interpreter = '', options = ''] = /^#!\s*(\S+)[ \t]*([^\n]*)/.exec(text) ?? [];
      const runner = [interpreter, ...options.split(/\s+/)].filter((word) => word && word !== '-S');
      if (programName(interpreter) === 'env') runner.shift();
      if (!asShell && runner.length > 0 && !SHELLS.has(programName(runner[0]))) {
        this.execute([...runner, file, ...args], new Map());
        continue;
      }
      if (runner.length > 0 && !asShell) this.isZsh = programName(runner[0]) === 'zsh';
      this.args.zero = file;
      this.values.set('@', [args]);
      this.runText(text);
    }
  }

  // -------------------------------------------------------------------------
  // Programs the shell knows
  // -------------------------------------------------------------------------

  private builtin(name: string, args: string[], environment: Map<string, Text>): boolean {
    const [first = ''] = args;
    const plain = args.filter((arg) => !/^-./.test(arg));
    if (name === 'cd' || name === 'pushd') {
      const to = first === '-' ? this.oldCwd ?? this.cwd : plain[0] ?? '~';
      if (name === 'pushd') this.folders.push(this.cwd);
      this.oldCwd = this.cwd;
      this.cwd = this.resolve(to);
    } else if (name === 'popd') this.cwd = this.folders.pop() ?? this.cwd;
    else if (name === 'pwd') this.output(`${this.cwd}\n`);
    else if (DECLARES.has(name)) {
      for (const arg of args) {
        const [, own, plus, value] = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/.exec(arg) ?? [];
        if (own) this.setValue(own, [value], plus === '+');
      }
    } else if (name === 'unset') for (const arg of plain) this.values.delete(arg);
    else if (name === 'set') {
      const from = args.indexOf('--');
      if (from >= 0 || (args.length > 0 && !/^[-+]/.test(first))) this.values.set('@', [args.slice(from + 1)]);
    } else if (name === 'shift') this.values.set('@', [this.listOf('@').slice(Number(first || 1) || 1)]);
    else if (name === 'read') this.readLine(args, environment.get('IFS'));
    else if (name === 'mapfile' || name === 'readarray') this.values.set(plain.at(-1) ?? 'MAPFILE', [read(this.input.take()).replace(/\n$/, '').split('\n')]);
    else if (name === 'eval') this.runText(args.join(' '));
    else if (name === 'trap') {
      if (args.some((arg) => arg === 'EXIT' || arg === '0')) this.atExit = first;
      else this.runText(first);
    } else if (name === 'pbcopy') this.writeFile(CLIPBOARD, this.input.take());
    else if (name === 'pbpaste') this.output(this.readFile(CLIPBOARD)[0] ?? this.unknown([], [], CLIPBOARD));
    else if (name === 'source' || name === '.') for (const text of this.readFile(first)) this.runText(read(text));
    else if (name === 'printenv') this.output(join([this.variableText(first) ?? '', '\n']));
    else if (name === 'printf') this.setValue(args[1] ?? '', [printed(args.slice(2))]);
    else if (name === 'command' || name === 'which' || name === 'type') this.output(`${plain.join('\n')}\n`);
    else if (name === 'mktemp' || name === 'uuidgen') {
      const folder = /^-\w*d/.test(first);
      const made = `${/\//.test(plain[0] ?? '') ? path.posix.dirname(plain[0]) : '/tmp'}/${this.unknown([], [])}`;
      if (folder) this.disk.folders.add(this.resolve(made));
      this.output(`${made}\n`);
    } else if (name === 'ls') {
      const isPlain = args.every((arg) => !/^-./.test(arg) || arg === '-1' || arg === '-t' || arg === '-1t') && plain.length > 0 && !plain.some((file) => this.isFolder(file));
      this.output(isPlain ? `${plain.join('\n')}\n` : this.unknown(['ls', ...args], [], `ls ${this.cwd} ${args.join('\0')}`));
    } else if (SILENT.has(name)) {
      if (name === 'mkdir') for (const folder of plain) this.disk.folders.add(this.resolve(folder));
    } else return false;
    return true;
  }

  private isFolder(file: string): boolean {
    const full = this.resolve(file);
    return this.disk.folders.has(full) || this.world.isFolder(full) || this.writtenIn(full).length > 0;
  }

  /** The files this command wrote in that folder. */
  private writtenIn(folder: string): string[] {
    return [...this.disk.files.keys()].slice(0, MAX_LISTED).filter((file) => file.startsWith(`${folder}/`));
  }

  private isWritten(full: string): boolean {
    return this.disk.files.has(full) || this.writtenIn(full).length > 0;
  }

  /** Programs whose only work is to write files. */
  private changesFiles(name: string, args: string[]): boolean {
    if (name === 'tee') {
      const text = this.input.take();
      const files = args.filter((arg) => !/^-./.test(arg)).map((file) => this.resolve(file));
      const adds = args.some((arg) => /^(?:-\w*a\w*|--append)$/.test(arg));
      for (const file of files) {
        if (!adds) this.disk.files.set(file, [{ text: '' }]);
        this.append(file, text);
      }
      this.output(text);
      return true;
    }
    if (name === 'sed') {
      const { files, inPlace, edit } = readSed(args);
      if (!inPlace) return false;
      for (const file of files) {
        const texts = this.readFile(file);
        const guess = this.unknown(['sed', ...args], texts);
        this.disk.files.set(this.resolve(file), texts.map((text) => ({ text: once(() => edit?.(read(text)) ?? guess) })));
      }
      return true;
    }
    if (name === 'dd') {
      const [from, to] = ['if=', 'of='].map((key) => args.find((arg) => arg.startsWith(key))?.slice(key.length));
      if (to) this.writeFiles(to, from ? this.readFile(from) : [this.input.take()]);
      return true;
    }
    if (!/^(?:cp|mv|ln|install|ditto|rsync|scp|gcp|gmv)$/.test(name)) return false;
    const operands: string[] = [];
    let folder: string | undefined;
    let isOver = false;
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (isOver || !/^-./.test(arg)) operands.push(arg);
      else if (arg === '--') isOver = true;
      else if (arg === '-t') folder = args[index += 1];
      else if (arg.startsWith('--target-directory=')) folder = arg.slice(arg.indexOf('=') + 1);
      else if (arg === '-S' || (name === 'install' && /^-[mogB]$/.test(arg)) || (name === 'rsync' && arg === '-e')) index += 1;
    }
    const to = folder ?? (operands.length > 1 ? operands.pop() : '.') ?? '.';
    const isInside = folder !== undefined || operands.length > 1 || (name !== 'ditto' && (to.endsWith('/') || this.isFolder(to)));
    for (const from of operands) {
      // `rsync a/ b` and `cp -R a/ b` copy what is in the folder.
      const end = isInside && !(from.endsWith('/') && name !== 'mv') ? path.posix.join(to, path.posix.basename(from)) : to;
      // A link is seen from the folder it is in.
      this.copyFile(name === 'ln' && !path.isAbsolute(from) ? path.join(path.dirname(this.resolve(end)), from) : from, end);
    }
    return true;
  }

  private writeFiles(file: string, texts: Text[]): void {
    this.disk.files.set(this.resolve(file), texts.map((text) => ({ text })));
  }

  private readLine(args: string[], separators: Text | undefined): void {
    const names: string[] = [];
    let end = '\n';
    let list: string | undefined;
    for (let index = 0; index < args.length; index += 1) {
      const [, letters, value] = /^-([a-zA-Z]*?)([dpnNtuka])$/.exec(args[index]) ? [args[index], '', args[index].at(-1)] : [];
      if (value === undefined && /^-d./.test(args[index])) end = args[index][2];
      else if (value !== undefined && letters !== undefined) {
        const word = args[index += 1] ?? '';
        if (value === 'd') end = word || '\0';
        if (value === 'a') list = word;
      } else if (!args[index].startsWith('-')) names.push(args[index].replace(/\?.*$/s, ''));
    }
    const isRaw = args.some((arg) => /^-\w*r/.test(arg));
    const next = this.input.line(end);
    this.isDry = next === undefined;
    const line = isRaw ? next ?? '' : (next ?? '').replace(/\\([\s\S])/g, '$1');
    const marks = separators === undefined ? ' \t\n' : read(separators);
    const isBlank = /^\s+$/.test(marks);
    const text = isBlank ? line.trim() : line;
    const pieces = marks === '' ? [text] : text.split(isBlank ? /\s+/ : new RegExp(`[${marks.replace(/[\\\]^-]/g, '\\$&')}]`));
    if (list) this.values.set(list, [pieces]);
    if (names.length === 0 && !list) this.values.set('REPLY', [line]);
    for (const [index, name] of names.entries()) {
      const isLast = index === names.length - 1;
      const from = isLast && index > 0 ? pieces.slice(index).join(isBlank ? ' ' : marks[0] ?? '') : pieces[index];
      this.values.set(name, [isLast && index === 0 ? text : from ?? '']);
    }
  }

  private runForItems(args: string[]): void {
    let at = 0;
    let hole: string | undefined;
    let count = Infinity;
    let end: string | undefined;
    for (; at < args.length && /^-./.test(args[at]); at += 1) {
      const [, letter, value] = /^-([IiJ])(.*)$/s.exec(args[at]) ?? [];
      if (letter) hole = value || (letter === 'i' ? '{}' : args[at += 1]);
      else if (/^-[nL]/.test(args[at])) count = Math.max(1, Math.floor(Number(args[at].slice(2) || args[at += 1])) || Infinity);
      else if (args[at] === '-0' || args[at] === '--null') end = '\0';
      else if (args[at] === '-d') end = printed([args[at += 1] ?? '']);
      else if (/^-[PEsRSa]$/.test(args[at])) at += 1;
    }
    const words = args.slice(at);
    const text = read(this.input.take());
    const items = (end ?? hole) !== undefined ? text.split(end ?? '\n').map((item) => item.trim())
      : [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, double, single, bare]) => double ?? single ?? bare);
    const filled = items.filter(Boolean).slice(0, MAX_ROUNDS);
    if (hole) for (const item of filled) this.execute(words.map((word) => word.replaceAll(hole, item)), new Map());
    else for (let from = 0; from < Math.max(1, filled.length) && this.spend(1); from += count) this.execute([...words, ...filled.slice(from, from + count)], new Map());
  }

  private runForFiles(args: string[]): void {
    const from = args.findIndex((arg) => /^-(?:exec|execdir|ok)$/.test(arg)) + 1;
    const length = args.slice(from).findIndex((arg) => arg === ';' || arg === '+');
    const words = args.slice(from, length < 0 ? undefined : from + length);
    const pattern = args[args.findIndex((arg) => /^-i?name$/.test(arg)) + 1];
    const folder = args[0]?.startsWith('-') ? '.' : args[0] ?? '.';
    const files = pattern && args.some((arg) => /^-i?name$/.test(arg)) ? this.matching(`${folder.replace(/\/$/, '')}/${pattern}`) : [];
    for (const file of files.length > 0 ? files : [`${folder}/${this.unknown([], [], `find ${folder}`)}`]) {
      this.execute(words.map((word) => word.replaceAll('{}', file)), new Map());
    }
  }

  // -------------------------------------------------------------------------
  // Words
  // -------------------------------------------------------------------------

  /** Every line these words can make together. */
  private product(words: Text[][][]): Text[][] {
    let lines: Text[][] = [[]];
    for (const choices of words) {
      if (lines.length === 1 && choices.length === 1) for (const field of choices[0]) lines[0].push(field);
      else lines = lines.slice(0, MAX_CHOICES).flatMap((line) => choices.map((fields) => [...line, ...fields])).slice(0, MAX_CHOICES);
    }
    return lines;
  }

  private lines(words: Word[]): Text[][] {
    return this.product(words.flatMap(expandBraces).map((word) => this.fields(word)));
  }

  /** What a word can be as one text: after `=`, `<<<` or `>` nothing is split. */
  private texts(word: Word): Text[] {
    return this.fields(word, false).map((fields) => (fields.length === 0 ? '' : join(fields, ' ')));
  }

  /** The words one word becomes: none for an unset variable, many for a list. */
  private fields(word: Word, splits = true): Text[][] {
    let lines: Text[][] = [[]];
    for (const part of word) {
      const choices = part.kind === 'text' ? [[part.text]]
        : part.kind === 'variable' ? this.variable(part, splits)
          : part.kind === 'channel' ? [[this.channel(part.body, part.isRead)]] : [this.printedBy(part.body, splits && !part.isQuoted)];
      for (const [text] of choices) if (typeof text === 'string') this.spend(text.length / CHARS);
      lines = (choices.length === 1 ? lines : lines.slice(0, MAX_CHOICES)).flatMap((line) => choices.map(([first, ...rest]) => (
        first === undefined ? line : [...line.slice(0, -1), line.length > 0 ? join([line[line.length - 1], first]) : first, ...rest]))).slice(0, MAX_CHOICES);
    }
    const [head] = word;
    if (head?.kind === 'text' && !head.isQuoted && /^~(?:\/|$)/.test(head.text)) lines = lines.map(([first, ...rest]) => [this.resolve(read(first)), ...rest]);
    if (!splits) return lines;
    if (!word.some((part) => part.kind === 'channel' || part.isQuoted)) lines = lines.map((line) => line.filter((field) => field !== ''));
    return word.some((part) => part.kind === 'text' && !part.isQuoted && /[*?[]/.test(part.text))
      ? lines.map((line) => line.flatMap((field) => {
        const files = /[*?[]/.test(read(field)) ? this.matching(read(field)) : [];
        return files.length > 0 ? files : [field];
      })) : lines;
  }

  private matching(pattern: string): string[] {
    const folder = pattern.slice(0, pattern.lastIndexOf('/') + 1);
    if (this.world.work.left < 0 || /[*?[]/.test(folder) || pattern.length > MAX_PATH) return [];
    const full = this.resolve(folder || '.');
    const names = new Set(this.world.listFolder(full));
    for (const file of this.disk.files.keys()) if (path.dirname(file) === full) names.add(path.basename(file));
    if (!this.spend((names.size + this.disk.files.size) >> 5)) return [];
    const glob = pattern.slice(folder.length);
    return [...names].filter((one) => !one.startsWith('.') && matchesGlob(one, glob)).sort().slice(0, MAX_LISTED).map((one) => folder + one);
  }

  private channel(body: Command, isRead: boolean): string {
    const file = `/dev/fd/${this.unknown([], [])}`;
    if (isRead) this.disk.files.set(file, [{ text: this.apart((shell) => shell.run(body)) }]);
    else this.channels.push({ file, body });
    return file;
  }

  private printedBy(body: Command | undefined, splits: boolean): Text[] {
    if (!body) return [this.unknown([], [], 'calculation')];
    const isFile = body.kind === 'run' && body.words.length === 0 && body.sets.length === 0 && body.redirects?.[0]?.by === '<';
    const text = isFile ? join(this.texts(body.redirects?.[0]?.to ?? []).flatMap((file) => this.readFile(read(file))).slice(0, 1))
      : this.apart((shell) => shell.run(body), undefined);
    const trimmed = text === undefined ? '' : typeof text === 'string' ? text.replace(/\n+$/, '') : once(() => read(text).replace(/\n+$/, ''));
    return splits ? read(trimmed).split(/\s+/) : [trimmed];
  }

  /** The items of a list that is certain; `$1` ... of a function nobody calls are unknown. */
  private listOf(name: string): Text[] {
    const value = this.values.get(name)?.[0];
    return Array.isArray(value) ? value : value === undefined ? [] : [value];
  }

  private setValue(name: string, value: Value[], adds = false): void {
    const before = adds ? this.values.get(name) ?? [] : [];
    const choices = before.length === 0 ? value : before.flatMap((old) => value.map((added): Value => (
      Array.isArray(old) || Array.isArray(added) ? [...(Array.isArray(old) ? old : [old]), ...(Array.isArray(added) ? added : [added])] : join([old, added]))));
    this.values.set(name, choices.slice(0, MAX_CHOICES));
  }

  private assign({ name, index, value, items, adds }: Assignment): void {
    if (items) {
      const list = this.lines(items)[0] ?? [];
      const keyed = list.map((item) => /^\[([^\]]+)\]=([\s\S]*)$/.exec(read(item)));
      for (const pair of keyed) if (pair) this.values.set(`${name}[${pair[1]}]`, [pair[2]]);
      this.setValue(name, [keyed.length > 0 && keyed.every(Boolean) ? keyed.map((pair) => pair?.[2] ?? '') : list], adds);
      return;
    }
    const texts = this.texts(value ?? []);
    if (!index) return this.setValue(name, texts, adds);
    const at = read(this.texts(index)[0] ?? '');
    this.values.set(`${name}[${at}]`, texts);
    const list = [...this.listOf(name)];
    const place = /^\d+$/.test(at) ? Number(at) - Number(this.isZsh) : list.length;
    if (place >= 0 && place < MAX_ROUNDS) {
      while (list.length < place) list.push('');
      list[place] = join(texts, '\n');
    }
    this.values.set(name, [list]);
  }

  /** All values of a variable, and whether this script set it. */
  private lookup(name: string): Value[] | undefined {
    const { variables } = this.world;
    if (name === '*') return this.values.get('@');
    if (name === '0') return [this.args.zero];
    if (/^\d$/.test(name)) return this.values.get('@')?.map((list) => (Array.isArray(list) ? list : [list])[Number(name) - 1] ?? '');
    if (name === '#') return [String(this.listOf('@').length)];
    if (name === '?' || name === '-') return ['0'];
    if (name === 'PWD') return [this.cwd];
    if (name === 'OLDPWD') return [this.oldCwd ?? this.cwd];
    return this.values.get(name) ?? (Object.hasOwn(variables, name) ? [variables[name]] : undefined);
  }

  private variable({ name, isQuoted, index, mark, change }: Variable, splits: boolean): Text[][] {
    const own = index ? this.texts(index).map(read)[0] ?? '' : name === '@' || name === '*' ? name : undefined;
    const isWhole = own === '@' || own === '*';
    let values = this.lookup(name);
    if (mark === '!' && !isWhole) values = this.lookup(read(join(this.scalars(values ?? [])))) ?? undefined;
    if (values === undefined && name === '@') values = [[]];
    const isSet = values !== undefined;
    let found: Value[] = values ?? [this.unknown([], [], name === 'RANDOM' ? undefined : `$${name}`)];
    if (isWhole) {
      found = found.map((value) => (Array.isArray(value) ? value : [value]));
      if (mark === '!') found = found.map((value) => (value as Text[]).map((_item, at) => String(at + Number(this.isZsh))));
    } else if (own !== undefined) found = this.item(name, own, found);
    else if (!this.isZsh || mark || change) found = found.map((value) => (Array.isArray(value) ? value[0] ?? '' : value));
    if (mark === '#') return [[Array.isArray(found[0]) ? String(found[0].length) : String(read(found[0] ?? '').length)]];
    if (change) found = this.changed(found, change, isSet, name);
    return found.map((value): Text[] => {
      if (Array.isArray(value)) {
        if (own === '*' && isQuoted) return [join(value, ' ')];
        return isQuoted || this.isZsh ? value : value.flatMap((item) => read(item).split(/\s+/));
      }
      return isQuoted || !splits || this.isZsh ? [value] : read(value).split(/\s+/);
    });
  }

  private scalars(values: Value[]): Text[] {
    return values.map((value) => (Array.isArray(value) ? value[0] ?? '' : value));
  }

  private item(name: string, own: string, values: Value[]): Value[] {
    const named = this.values.get(`${name}[${own}]`);
    if (named) return named;
    const known = this.values.get(own)?.[0];
    const place = /^-?\d+$/.test(own) ? own : typeof known === 'string' ? known : '';
    return values.flatMap((value): Value[] => {
      const list = Array.isArray(value) ? value : [value];
      if (!/^-?\d+$/.test(place)) return list.slice(0, MAX_CHOICES); // Any of them.
      const at = Number(place);
      return [list.at(at < 0 ? at : at - Number(this.isZsh)) ?? ''];
    });
  }

  /** `${a:-b}`, `${a%.*}`, `${a//b/c}`, `${a:1:2}` ... */
  private changed(values: Value[], { by, word, to }: NonNullable<Variable['change']>, isSet: boolean, name: string): Value[] {
    if (/^:?[-=]$/.test(by)) {
      const isEmpty = values.every((value) => value === '');
      if (isSet && !(by.startsWith(':') && isEmpty)) return values;
      const texts = this.texts(word);
      if (by.endsWith('=')) this.setValue(name, texts);
      return [...texts, ...(isSet ? [] : values)];
    }
    if (/^:?\+$/.test(by)) return isSet ? this.texts(word) : [...this.texts(word), ''];
    if (/^:?\?$/.test(by)) return values;
    const given = read(this.texts(word)[0] ?? '');
    if (by === ':') {
      const [from, length] = [Number(given), to ? Number(read(this.texts(to)[0] ?? '')) : undefined];
      if (Number.isNaN(from) || Number.isNaN(length)) return values;
      const cut = <T extends string | Text[]>(all: T, start: number): T => all.slice(start, length === undefined ? undefined : length < 0 ? length : (start < 0 ? all.length + start : start) + length) as T;
      return values.map((value) => (Array.isArray(value) ? cut(value, name === '@' && from > 0 ? from - 1 : from) : cut(read(value), from)));
    }
    const put = to ? read(this.texts(to)[0] ?? '') : '';
    return values.map((value): Value => (Array.isArray(value) ? value.map((item) => this.changedText(read(item), by, given, put)) : this.changedText(read(value), by, given, put)));
  }

  private changedText(text: string, by: string, given: string, put: string): string {
    if (by === '^^') return text.toUpperCase();
    if (by === ',,') return text.toLowerCase();
    if (by === '@') return given.includes('Q') ? quoteWord(text) : text;
    if (by === '^' || by === ',') return text.slice(0, 1)[by === '^' ? 'toUpperCase' : 'toLowerCase']() + text.slice(1);
    if (by === '//' && !/[*?[\\]/.test(given)) return given ? gather(text.split(given), put) : text;
    if (text.length > (given.includes('*') ? MAX_PATH : MAX_CHANGED_CHARS) || (given.match(/\*/g)?.length ?? 0) > 1) return this.unknown([given, put], [text]);
    const isLong = by === '##' || by === '%%' || by.startsWith('/');
    const glob = globPattern(given, !isLong);
    if (by.startsWith('%')) return new RegExp(`^([\\s\\S]*${isLong ? '?' : ''})${glob}$`).exec(text)?.[1] ?? text;
    const pattern = new RegExp(by === '/%' ? `${glob}$` : by === '/' || by === '//' ? glob : `^${glob}`, by === '//' ? 'g' : '');
    return text.replace(pattern, () => put);
  }
}

function textOf(written: Written): Text {
  if (!written.before) return written.text;
  return once(() => {
    const texts: Text[] = [];
    for (let one: Written | undefined = written; one; one = one.before) texts.push(one.text);
    return gather((function* all() { for (const text of texts.reverse()) yield read(text); })());
  });
}

/** Everything a name can have after any of these states. */
function merge<T>(states: Array<Map<string, T[]>>, missing: (key: string) => T[]): Map<string, T[]> {
  const merged = new Map<string, T[]>();
  for (const key of new Set(states.flatMap((state) => [...state.keys()]))) {
    const [first, ...rest] = states.map((state) => state.get(key));
    merged.set(key, first && rest.every((other) => other === first) ? first : [...new Set([first, ...rest].flatMap((values) => values ?? missing(key)))].slice(0, MAX_CHOICES));
  }
  return merged;
}

/** `a.{txt,md}` stands for two words. */
function expandBraces(word: Word, depth = 0): Word[] {
  for (const [index, part] of depth < MAX_BRACES ? word.entries() : []) {
    const found = part.kind === 'text' && !part.isQuoted ? /\{([^{}]*,[^{}]*)\}/.exec(part.text) : null;
    if (!found || part.kind !== 'text') continue;
    const [before, after] = [part.text.slice(0, found.index), part.text.slice(found.index + found[0].length)];
    const ends = expandBraces([{ ...part, text: after }, ...word.slice(index + 1)], depth + 1);
    return found[1].split(',').slice(0, MAX_CHOICES)
      .flatMap((option) => ends.map((end): Word => [...word.slice(0, index), { ...part, text: before + option }, ...end])).slice(0, MAX_CHOICES);
  }
  return [word];
}
