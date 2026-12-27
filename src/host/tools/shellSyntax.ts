// Reads a bash or zsh script into the commands it is made of. The shared parser in security/commandParse.ts gives a flat
// list of words without brackets, `$( )`, arrays or here-documents; to know what a script runs, all of these matter.
import { decodeAnsiCQuotedBody } from '../security/canonicalizeCommand';

export type Word = Part[];
type Part =
  | { kind: 'text'; text: string; isQuoted: boolean }
  | Variable
  /** `$( )` and backticks; without commands it is a calculation. */
  | { kind: 'output'; body?: Command; isQuoted: boolean }
  /** `<( )` and `>( )`. */
  | { kind: 'channel'; body: Command; isRead: boolean };
export interface Variable {
  kind: 'variable';
  name: string;
  isQuoted: boolean;
  /** `${a[1]}`, `${a[@]}`. */
  index?: Word;
  /** `${#a}` gives a length, `${!a}` the variable whose name is in `a`. */
  mark?: '#' | '!';
  /** `${a:-b}`, `${a//b/c}`, `${a[@]:1:2}`. */
  change?: { by: string; word: Word; to?: Word };
}
export interface Redirect {
  by: '<' | '>' | '>>' | '<<<';
  /** Empty when it is the usual one. `&` stands for output and errors. */
  from: string;
  to: Word;
}
export interface Assignment { name: string; index?: Word; value?: Word; items?: Word[]; adds: boolean }

export type Command = { redirects?: Redirect[] } & (
  | { kind: 'run'; sets: Assignment[]; words: Word[] }
  | { kind: 'pipe'; commands: Command[] }
  /** One after the other. After `||` a command may not run. */
  | { kind: 'list'; items: Array<{ command: Command; isMaybe: boolean }> }
  /** A group in round brackets keeps its variables and its folder to itself. */
  | { kind: 'group'; body: Command; isApart: boolean }
  /** One of the branches runs, or none when it is not `isComplete`. */
  | { kind: 'choice'; tests: Command[]; branches: Command[]; isComplete: boolean }
  | { kind: 'loop'; name?: string; items?: Word[]; test?: Command; body: Command }
  | { kind: 'function'; name: string; body: Command }
);

const EMPTY: Command = { kind: 'list', items: [] };
const NAME = /[A-Za-z_]\w*/y;
const PARAMETER = /[A-Za-z_]\w*|\d+|[@*#?$!-]/y;
const ASSIGNMENT = /([A-Za-z_]\w*)(\[[^\]\n]{0,200}\])?(\+?)=/y;
const PLAIN = /[^\\'"`$ \t\r\n;&|<>()]+/y;
const PLAIN_IN_QUOTES = /[^\\"`$]+/y;
const BARE_WORD = /[^\s;&|<>()"'`$\\]+(?=[\s;&|<>()]|$)/y;
const FUNCTION_HEAD = /([^\s;&|<>()"'`$\\=]+)[ \t]*\([ \t]*\)/y;
const REDIRECT = /(\d*|&)(<<<|<<-?|<>|<&|<|>>|>\||>&|>)/y;
const CHANGE = /:?[-=?+]|\/\/|\/[#%]?|##?|%%?|\^\^?|,,?|@|:/y;
const MAX_DEPTH = 100;

interface HereDocument { redirect: Redirect; mark: string; isPlain: boolean; stripsTabs: boolean }

class Parser {
  private at = 0;
  private waiting: HereDocument[] = [];
  private depth = 0;
  private braces = 0;
  /** A `{` without its `}`: in zsh it can stand behind the last word, `f() { exit 1 }`. */
  isOpen = false;

  constructor(private readonly text: string, private readonly closesLikeZsh: boolean) {}

  private match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at;
    return pattern.exec(this.text);
  }

  private take(text: string): boolean {
    if (!this.text.startsWith(text, this.at)) return false;
    this.at += text.length;
    return true;
  }

  private skipBlanks(): void {
    for (;;) {
      const character = this.text[this.at];
      if (character === ' ' || character === '\t' || character === '\r') this.at += 1;
      else if (character === '\\' && this.text[this.at + 1] === '\n') this.at += 2;
      else if (character === '#') {
        const end = this.text.indexOf('\n', this.at);
        this.at = end < 0 ? this.text.length : end;
      } else return;
    }
  }

  private skipLines(): void {
    for (;;) {
      this.skipBlanks();
      if (this.text[this.at] === '\n') this.endLine();
      else if (this.text[this.at] === ';' && this.text[this.at + 1] !== ';') this.at += 1;
      else return;
    }
  }

  /** The bodies of here-documents start on the line after the one that opens them. */
  private endLine(): void {
    this.at += 1;
    for (const { redirect, mark, isPlain, stripsTabs } of this.waiting.splice(0)) {
      const lines: string[] = [];
      while (this.at < this.text.length) {
        const end = this.text.indexOf('\n', this.at);
        const whole = this.text.slice(this.at, end < 0 ? this.text.length : end);
        const line = stripsTabs ? whole.replace(/^\t+/, '') : whole;
        this.at = end < 0 ? this.text.length : end + 1;
        if (line === mark) break;
        lines.push(`${line}\n`);
      }
      const body = lines.join('');
      redirect.to = isPlain ? [{ kind: 'text', text: body, isQuoted: true }] : new Parser(body, false).document();
    }
  }

  /** Text in which only `$`, backticks and backslashes mean something. */
  private document(): Word {
    const parts: Word = [];
    while (this.at < this.text.length) this.quoted(parts, '\\$`');
    return parts;
  }

  /** A reserved word that stands here, without taking it. */
  private reserved(): string | undefined {
    return this.match(BARE_WORD)?.[0];
  }

  private takeWord(word: string): boolean {
    this.skipLines();
    return this.reserved() === word && this.take(word);
  }

  script(): Command {
    const parts: Command[] = [];
    while (this.at < this.text.length) {
      parts.push(this.list([]));
      this.at += 1; // A bracket nobody opened.
    }
    return parts.length === 1 ? parts[0] : { kind: 'list', items: parts.map((command) => ({ command, isMaybe: false })) };
  }

  private list(ends: readonly string[]): Command {
    if (this.depth > MAX_DEPTH) throw new RangeError('shell script nested too deeply');
    this.depth += 1;
    const items: Array<{ command: Command; isMaybe: boolean }> = [];
    let isMaybe = false;
    for (;;) {
      this.skipLines();
      if (this.at >= this.text.length || this.text[this.at] === ')' || this.text.startsWith(';;', this.at)) break;
      if (ends.includes(this.reserved() ?? '')) break;
      const start = this.at;
      items.push({ command: this.pipeline(), isMaybe });
      this.skipBlanks();
      isMaybe = this.take('||');
      if (!isMaybe && !this.take('&&') && this.text[this.at] === '&') this.at += 1;
      if (this.at === start) this.at += 1;
    }
    this.depth -= 1;
    return items.length === 1 && !items[0].isMaybe ? items[0].command : { kind: 'list', items };
  }

  private pipeline(): Command {
    const commands = [this.command()];
    for (;;) {
      this.skipBlanks();
      if (this.text[this.at] !== '|' || this.text[this.at + 1] === '|') break;
      this.at += this.text[this.at + 1] === '&' ? 2 : 1;
      this.skipLines();
      commands.push(this.command());
    }
    return commands.length === 1 ? commands[0] : { kind: 'pipe', commands };
  }

  private command(): Command {
    this.skipBlanks();
    const word = this.reserved();
    if (word === '!' || word === 'time' || word === 'coproc') {
      this.at += word.length;
      return this.command();
    }
    const command = this.compound(word);
    if (!command) return this.simple();
    const redirects: Redirect[] = [];
    for (this.skipBlanks(); this.redirect(redirects); this.skipBlanks());
    return redirects.length > 0 ? { ...command, redirects } : command;
  }

  private compound(word: string | undefined): Command | undefined {
    if (this.text.startsWith('((', this.at)) {
      this.skipCalculation();
      return EMPTY;
    }
    if (this.take('(')) {
      const body = this.list([]);
      this.take(')');
      return { kind: 'group', body, isApart: true };
    }
    if (word === '{') return this.braced();
    if (word === 'if') return this.condition();
    if (word === 'for' || word === 'select') return this.walk(word);
    if (word === 'while' || word === 'until') {
      this.at += word.length;
      const test = this.list(['do', '{']);
      return { kind: 'loop', test, body: this.loopBody() };
    }
    if (word === 'case') return this.selection();
    if (word === '[[') return this.test();
    const isNamed = word === 'function';
    if (isNamed) {
      this.at += word.length;
      this.skipBlanks();
    }
    const head = this.match(FUNCTION_HEAD) ?? (isNamed ? this.match(BARE_WORD) : null);
    if (!head) return undefined;
    this.at += head[0].length;
    this.skipLines();
    return { kind: 'function', name: head[1] ?? head[0], body: this.command() };
  }

  private braced(): Command {
    this.at += 1;
    this.braces += 1;
    const body = this.list(['}']);
    this.braces -= 1;
    if (this.reserved() !== '}') this.isOpen = true;
    else this.at += 1;
    return { kind: 'group', body, isApart: false };
  }

  private condition(): Command {
    const tests: Command[] = [];
    const branches: Command[] = [];
    this.at += 'if'.length;
    for (;;) {
      tests.push(this.list(['then']));
      this.takeWord('then');
      branches.push(this.list(['elif', 'else', 'fi']));
      if (!this.takeWord('elif')) break;
    }
    const isComplete = this.takeWord('else');
    if (isComplete) branches.push(this.list(['fi']));
    this.takeWord('fi');
    return { kind: 'choice', tests, branches, isComplete };
  }

  private walk(word: string): Command {
    this.at += word.length;
    this.skipBlanks();
    if (this.text.startsWith('((', this.at)) {
      const [name] = /[A-Za-z_]\w*/.exec(this.skipCalculation()) ?? [];
      return { kind: 'loop', name, items: name ? [[{ kind: 'output', isQuoted: true }]] : [], body: this.loopBody() };
    }
    const name = this.match(NAME)?.[0] ?? '';
    this.at += name.length;
    let items: Word[] | undefined;
    if (this.takeWord('in')) {
      items = [];
      for (this.skipBlanks(); !this.isAtEnd(); this.skipBlanks()) {
        const start = this.at;
        items.push(this.word());
        if (this.at === start) this.at += 1; // `<` or `>`, which do not belong here.
      }
    }
    return { kind: 'loop', name, items, body: this.loopBody() };
  }

  private loopBody(): Command {
    this.skipLines();
    if (this.reserved() === '{') return this.braced();
    this.takeWord('do');
    const body = this.list(['done']);
    this.takeWord('done');
    return body;
  }

  private selection(): Command {
    const branches: Command[] = [];
    let isComplete = false;
    this.at += 'case'.length;
    this.skipBlanks();
    const subject = this.word();
    this.takeWord('in');
    for (;;) {
      this.skipLines();
      if (this.at >= this.text.length || this.reserved() === 'esac') break;
      this.take('(');
      const start = this.at;
      while (this.at < this.text.length && this.text[this.at] !== ')') {
        const before = this.at;
        this.word();
        this.skipBlanks();
        if (this.at === before) this.at += 1;
      }
      isComplete ||= this.text.slice(start, this.at).split('|').some((pattern) => pattern.trim() === '*');
      this.take(')');
      branches.push(this.list(['esac']));
      if (!this.take(';;&')) this.take(';;');
      this.take('&');
    }
    this.takeWord('esac');
    return { kind: 'choice', tests: [{ kind: 'run', sets: [], words: [[{ kind: 'text', text: ':', isQuoted: true }], subject] }], branches, isComplete };
  }

  /** `[[ a < b && c ]]`: its signs mean something else, but `$( )` in it still runs. */
  private test(): Command {
    const words: Word[] = [];
    while (this.at < this.text.length) {
      this.skipBlanks();
      if (this.reserved() === ']]') {
        this.at += 2;
        break;
      }
      const start = this.at;
      const word = this.word();
      if (this.at === start) this.at += 1;
      else words.push(word);
    }
    return { kind: 'run', sets: [], words: [[{ kind: 'text', text: ':', isQuoted: true }], ...words] };
  }

  private isAtEnd(): boolean {
    return this.at >= this.text.length || '\n;&|)('.includes(this.text[this.at]);
  }

  private simple(): Command {
    const sets: Assignment[] = [];
    const words: Word[] = [];
    const redirects: Redirect[] = [];
    for (;;) {
      this.skipBlanks();
      if (this.redirect(redirects)) continue;
      if (this.isAtEnd() || (this.closesLikeZsh && this.braces > 0 && this.reserved() === '}')) break;
      const start = this.at;
      const assignment = this.assignment(words.length === 0);
      if (assignment) sets.push(assignment);
      else words.push(this.word());
      if (this.at === start) this.at += 1;
    }
    return { kind: 'run', sets, words, ...(redirects.length > 0 ? { redirects } : {}) };
  }

  /** `a=b` before a command. A list, `a=(b c)`, can also follow `declare` or `local`. */
  private assignment(isFirst: boolean): Assignment | undefined {
    const found = this.match(ASSIGNMENT);
    if (!found) return undefined;
    const [whole, name, index, plus] = found;
    const isList = this.text[this.at + whole.length] === '(';
    if (!isFirst && !isList) return undefined;
    this.at += whole.length;
    const set = { name, index: index ? new Parser(index.slice(1, -1), false).document() : undefined, adds: plus === '+' };
    if (!isList) return { ...set, value: this.word() };
    this.at += 1;
    const items: Word[] = [];
    for (;;) {
      this.skipLines();
      if (this.at >= this.text.length || this.text[this.at] === ')') break;
      const start = this.at;
      items.push(this.word());
      if (this.at === start) this.at += 1;
    }
    this.at += 1;
    return { ...set, items };
  }

  private redirect(redirects: Redirect[]): boolean {
    const found = this.match(REDIRECT);
    // `<(` and `>(` start a word.
    if (!found || (this.text[this.at + found[0].length] === '(' && /^[<>]$/.test(found[0]))) return false;
    const [whole, from, by] = found;
    this.at += whole.length;
    this.skipBlanks();
    if (by === '<<' || by === '<<-') {
      const start = this.at;
      const mark = this.word().map((part) => (part.kind === 'text' ? part.text : '')).join('');
      const redirect: Redirect = { by: '<<<', from, to: [] };
      this.waiting.push({ redirect, mark, isPlain: /['"\\]/.test(this.text.slice(start, this.at)), stripsTabs: by === '<<-' });
      redirects.push(redirect);
      return true;
    }
    const to = this.word();
    const [first] = to;
    const isCopy = by === '>&' || by === '<&';
    if (isCopy && first?.kind === 'text' && /^(?:\d+|-)$/.test(first.text)) {
      // `>&2` sends the output away; `2>&1` and the like change nothing here.
      if (by === '>&' && (from === '' || from === '1') && first.text !== '1') redirects.push({ by: '>', from, to: [{ kind: 'text', text: '/dev/null', isQuoted: true }] });
      return true;
    }
    const end = by === '<<<' ? [{ kind: 'text', text: '\n', isQuoted: true } as const] : [];
    redirects.push({ by: by === '<<<' ? by : by.startsWith('<') ? '<' : by === '>>' ? by : '>', from: by === '>&' ? '&' : from, to: [...to, ...end] });
    return true;
  }

  /** `((a + 1))`, with everything up to its last bracket. */
  private skipCalculation(): string {
    const start = this.at;
    let depth = 0;
    for (; this.at < this.text.length; this.at += 1) {
      if (this.text[this.at] === '(') depth += 1;
      else if (this.text[this.at] === ')' && (depth -= 1) === 0) break;
    }
    this.at += 1;
    return this.text.slice(start, this.at);
  }

  private word(closer = ''): Word {
    const parts: Word = [];
    const add = (text: string, isQuoted: boolean) => {
      const last = parts.at(-1);
      if (last?.kind === 'text' && last.isQuoted === isQuoted) last.text += text;
      else parts.push({ kind: 'text', text, isQuoted });
    };
    while (this.at < this.text.length) {
      const character = this.text[this.at];
      if (closer.includes(character)) break;
      if (character === '\\') {
        const next = this.text[this.at + 1] ?? '';
        this.at += 2;
        if (next !== '\n') add(next, true);
      } else if (character === "'") {
        const end = this.text.indexOf("'", this.at + 1);
        add(this.text.slice(this.at + 1, end < 0 ? this.text.length : end), true);
        this.at = end < 0 ? this.text.length : end + 1;
      } else if (character === '"' || this.text.startsWith('$"', this.at)) {
        this.at += character === '"' ? 1 : 2;
        const start = parts.length;
        while (this.at < this.text.length && this.text[this.at] !== '"') this.quoted(parts, '\\"$`');
        this.at += 1;
        if (parts.length === start) parts.push({ kind: 'text', text: '', isQuoted: true });
      } else if (this.text.startsWith("$'", this.at)) {
        let end = this.at + 2;
        while (end < this.text.length && this.text[end] !== "'") end += this.text[end] === '\\' ? 2 : 1;
        add(decodeAnsiCQuotedBody(this.text.slice(this.at + 2, end)).text, true);
        this.at = end + 1;
      } else if (character === '$' || character === '`') {
        parts.push(this.expansion(false));
      } else if ((character === '<' || character === '>') && this.text[this.at + 1] === '(') {
        this.at += 2;
        const body = this.list([]);
        this.at += 1;
        parts.push({ kind: 'channel', body, isRead: character === '<' });
      } else if (closer) {
        add(character, false);
        this.at += 1;
      } else {
        const run = this.match(PLAIN)?.[0];
        if (!run) break;
        add(run, false);
        this.at += run.length;
      }
    }
    return parts;
  }

  /** One piece of text between double quotes, or of a here-document. */
  private quoted(parts: Word, escaped: string): void {
    const character = this.text[this.at];
    let text = this.match(PLAIN_IN_QUOTES)?.[0] ?? '';
    if (text) this.at += text.length;
    else if (character === '$' || character === '`') {
      parts.push(this.expansion(true));
      return;
    } else if (character === '\\') {
      const next = this.text[this.at + 1] ?? '';
      text = next === '\n' ? '' : escaped.includes(next) ? next : `\\${next}`;
      this.at += 2;
    } else {
      text = character; // A quote in a here-document.
      this.at += 1;
    }
    const last = parts.at(-1);
    if (last?.kind === 'text' && last.isQuoted) last.text += text;
    else parts.push({ kind: 'text', text, isQuoted: true });
  }

  private expansion(isQuoted: boolean): Part {
    if (this.take('`')) {
      const start = this.at;
      while (this.at < this.text.length && this.text[this.at] !== '`') this.at += this.text[this.at] === '\\' ? 2 : 1;
      const inner = this.text.slice(start, this.at).replace(isQuoted ? /\\([\\`$"])/g : /\\([\\`$])/g, '$1');
      this.at += 1;
      return { kind: 'output', body: this.nested(inner), isQuoted };
    }
    this.at += 1;
    if (this.text.startsWith('((', this.at)) {
      const start = this.at;
      if (this.skipCalculation().endsWith('))')) return { kind: 'output', isQuoted };
      this.at = start; // `$( (a) | b )` without the space.
    }
    if (this.take('(')) {
      const waiting = this.waiting.splice(0);
      const braces = this.braces;
      this.braces = 0;
      const body = this.list([]);
      this.take(')');
      this.braces = braces;
      this.waiting = [...waiting, ...this.waiting];
      return { kind: 'output', body, isQuoted };
    }
    if (this.take('{')) return this.parameter(isQuoted);
    const name = this.match(PARAMETER)?.[0];
    if (!name) return { kind: 'text', text: '$', isQuoted };
    // `$10` is `$1` and a zero.
    const taken = /^\d/.test(name) ? name[0] : name;
    this.at += taken.length;
    return { kind: 'variable', name: taken, isQuoted };
  }

  private nested(text: string): Command {
    if (this.depth > MAX_DEPTH) throw new RangeError('shell script nested too deeply');
    const parser = new Parser(text, this.closesLikeZsh);
    parser.depth = this.depth + 1;
    return parser.script();
  }

  /** `${...}` after its opening bracket. */
  private parameter(isQuoted: boolean): Part {
    const mark = /[#!]/.test(this.text[this.at]) && !/[}:]/.test(this.text[this.at + 1] ?? '}') ? this.text[this.at] as '#' | '!' : undefined;
    if (mark) this.at += 1;
    const name = this.match(PARAMETER)?.[0] ?? '';
    this.at += name.length;
    let index: Word | undefined;
    if (this.take('[')) {
      index = this.word(']');
      this.at += 1;
    }
    const by = this.match(CHANGE)?.[0];
    let change: Variable['change'];
    if (by) {
      this.at += by.length;
      const word = this.word(by.startsWith('/') ? '/}' : by === ':' ? ':}' : '}');
      const to = this.text[this.at] === '/' || this.text[this.at] === ':' ? this.changeEnd() : undefined;
      change = { by, word, to };
    }
    while (this.at < this.text.length && this.text[this.at] !== '}') this.at += 1;
    this.at += 1;
    return { kind: 'variable', name, isQuoted, index, mark, change };
  }

  private changeEnd(): Word {
    this.at += 1;
    return this.word('}');
  }
}

/** What stands in a script. A part that cannot be read is left out; nested too deeply, it throws. */
export function parseShell(text: string, isZsh = false): Command {
  const parser = new Parser(text, isZsh);
  const script = parser.script();
  return parser.isOpen && !isZsh ? new Parser(text, true).script() : script;
}
