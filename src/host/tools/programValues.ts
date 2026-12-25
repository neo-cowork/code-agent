// Follows values in Python, Node, Ruby, Perl and Swift code that was rewritten in JavaScript syntax. A value the text does
// not settle becomes a mark: a script with an unknown title still shows its app, and an unknown path is still the same path.
import { type Block, contentOf, isInBrackets, quoteWord, READS, READS_FROM, ScriptValues, split, type Value } from './scriptValues';

interface Argument { label?: string; value: Value }

/** When something happens: its position, after the calls and the rounds of loops that lead to it. */
export type Moment = readonly number[];

/** One way through the program to a position. */
export interface Way {
  moment: Moment;
  /** The position, after those of the calls that lead to it. */
  positions: readonly number[];
  /** From the outside in: the call that led into each function, the round that each loop is in. */
  turns: ReadonlyArray<{ block: Block; chosen?: number; moment: Moment; positions: readonly number[] }>;
}
export interface Opening {
  /** Each round of a loop and each call of a function opens another one. */
  id: string;
  positions: readonly number[];
  modes: string[];
  /** The code that opens it, and the turn that this code is in; none when it is in a function this way does not lead through. */
  from: number;
  to: number;
  turn?: Moment;
}

const MARK = '\uFFFC';
export const UNKNOWN_IN_PROGRAM = /\uFFFC\d+\uFFFC/g;
export const isUnknown = (text: string): boolean => text.startsWith(MARK) && text.indexOf(MARK, 1) === text.length - 1;

const LABEL = /^([\w$]+) ?:(?!:)/;
const MAX_COMMANDS = 20;
const MAX_CALLS = 20;
const MAX_WAYS = 40;
const MAX_SOURCES = 200;
// Calls whose result says the same as their first argument, or is the path they were given.
const PASSES_ON = /^(?:str|String|list|tuple|sorted|Array|dedent|cleandoc|split|raw|from|Path|PurePath|Pathname|URL|open|openSync|createWriteStream|expanduser|abspath|realpath|expand_path|fsencode|Data)$/;
const QUOTES = /^(?:quote|escape|shellescape|shelljoin)$/;
const WRITES_JSON = /^(?:stringify|dumps)$/;
const PATH_MODULE = /(?:^|\.)path$|^posixpath$|^File$/;
/** `open(path).read()`, `readFileSync(path)`: what is in a file. */
const READS_FILE = /^(?:read|readlines|read_text|read_bytes|readFile|readFileSync|binread|contentsOfFile)$/;
/** `a["b"]`, `a.get("b")`, `os.getenv("B")`. */
const BEFORE_KEY = /(?:[\w$)\]] ?\[|(?:\. ?(?:get|fetch)|\bgetenv) ?\() ?$/;
/** What a process or a file is read or written through is the same thing under another name. */
const HANDLE = /^(?:std(?:in|out|err)|buffer|raw|fileHandleFor\w+)$/;
const STANDARD_INPUT = /(?:^|[.$])(?:stdin|STDIN)$/;
const PERL_FILE_MODE = /^[<>+|-]*(?::.*)?$/s;

/** Below zero when the first one comes first. */
export function compareMoments(first: Moment, second: Moment): number {
  const at = first.findIndex((position, index) => position !== second[index]);
  return at < 0 ? first.length - second.length : first[at] - (second[at] ?? -1);
}

/** The bracket that the last character closes. */
function openingBracket(text: string): number {
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    if (')]}'.includes(text[at])) depth += 1;
    else if ('([{'.includes(text[at]) && (depth -= 1) === 0) return at;
  }
  return -1;
}

export class ProgramValues extends ScriptValues {
  private readonly marks = new Map<string, string>();
  private readonly sources = new Map<string, Value>();

  constructor(code: string, strings: string[], private readonly isPerl: boolean) {
    super(code, strings, 'program');
  }

  /** Where the bracket that opens here closes. */
  endOf(open: number): number {
    return this.closeOf(open) ?? open;
  }

  /** The arguments of the call whose bracket opens here. */
  argumentsAt(open: number): Argument[] {
    const close = this.closeOf(open) ?? open;
    return split(this.code.slice(open + 1, close), ',').map((arg) => arg.trim()).filter(Boolean).map((arg) => {
      const label = LABEL.exec(arg);
      return { label: label?.[1], value: { code: label ? arg.slice(label[0].length) : arg, at: open } };
    });
  }

  /** Every way to get to a position, through the calls of its function and the rounds of its loops; none when they are too many. */
  waysTo(at: number, inside: readonly Block[] = []): Way[] {
    if (inside.length > MAX_CALLS) return [];
    const loops: Block[] = [];
    let scope = this.blockAt(at);
    for (; scope && scope.kind !== 'handler'; scope = this.outside(scope)) if (scope.kind === 'loop') loops.unshift(scope);
    let ways: Way[] = [];
    if (!scope) {
      ways.push({ moment: [], positions: [], turns: [] });
    } else {
      const entered = [...inside, scope];
      for (const call of scope.calls) {
        const caller = this.handlerAt(call);
        if (caller && entered.includes(caller)) continue; // It calls itself.
        const before = this.waysTo(call, entered);
        if (before.length === 0 || ways.length + before.length > MAX_WAYS) return [];
        for (const { moment, positions, turns } of before) {
          ways.push({ moment, positions, turns: scope.walks ? turns : [...turns, { block: scope, chosen: call, moment, positions }] });
        }
      }
      if (scope.walks) loops.unshift(scope); // `list.forEach((item) => ...)`
    }
    for (const block of loops) {
      const longer: Way[] = [];
      for (const { positions, ...way } of ways) {
        const rounds = this.along({ positions, ...way }, () => this.roundsOf(block));
        // What a round leaves behind is there in the next one, so a second round is enough when the items are not known.
        for (let round = 0; round < (rounds ?? 2); round += 1) {
          const moment = [...way.moment, block.start, round];
          longer.push({ moment, positions, turns: [...way.turns, { block, chosen: rounds === undefined ? undefined : round, moment, positions }] });
          if (longer.length > MAX_WAYS) return [];
        }
      }
      ways = longer;
    }
    return ways.map(({ moment, positions, turns }) => ({ moment: [...moment, at], positions: [...positions, at], turns }));
  }

  /** How many items a loop goes through, when that is known. */
  private roundsOf({ walks }: Block): number | undefined {
    const lists = walks ? this.follow({ ...walks, item: undefined }) : [];
    if (lists.some(({ code }) => this.text(code) !== undefined)) return undefined;
    return Math.max(0, ...lists.map((list) => this.pick(list, 'any').length)) || undefined;
  }

  /** Follows values as they are on one way through the program, or on any. */
  along<T>(way: Way | undefined, read: () => T): T {
    const before = this.chosen;
    this.chosen = new Map((way?.turns ?? []).flatMap(({ block, chosen }) => (chosen === undefined ? [] : [[block, chosen] as const])));
    const result = read();
    this.chosen = before;
    return result;
  }

  /** Does everything at the later positions run after this, with no branch or loop that could leave it out? */
  isCertain(positions: readonly number[], later: readonly number[]): boolean {
    return positions.every((at) => {
      for (let block = this.blockAt(at); block && block.kind !== 'handler'; block = this.outside(block)) {
        const { start, end } = block;
        if (!later.some((position) => position >= start && position < end)) return false;
      }
      return true;
    });
  }

  /** Where and how the file or process that an expression stands for was opened. */
  openedAt(owner: string, at: number, way: Way | undefined): Opening {
    let value: Value = { code: owner, at };
    for (let step = 0; step < MAX_CALLS && /^[\w$]+$/.test(value.code.trim()); step += 1) {
      const next = this.reaching(value.code.trim(), value.at, 0).map((one) => one.parts?.[0] ?? one).find(({ code }) => code);
      if (!next) break;
      value = next;
    }
    const from = value.at === at ? Math.max(0, this.code.lastIndexOf(owner, at)) : Math.max(value.at, this.code.indexOf(value.code, value.at));
    const turn = [...way?.turns ?? []].reverse().find(({ block }) => from >= block.start && from < block.end);
    return {
      // A name that nothing sets is opened by a call it is given to: `open2($out, $in, "cat")`.
      id: /^[\w$]+$/.test(value.code.trim()) ? value.code.trim() : [...turn?.moment ?? [], from].join(),
      positions: [...turn?.positions ?? [], from],
      modes: [...value.code.matchAll(/"\d+"/g)].flatMap(([literal]) => this.text(literal) ?? []),
      from, to: from + value.code.length, turn: turn?.moment ?? (!way || this.handlerAt(from) ? undefined : []),
    };
  }

  /** What a record in the arguments has under this name. */
  option(value: Value, key: string): string[] {
    return this.each(this.follow(value), (record) => this.each(this.fields(record), (one) => (one.key === key ? this.follow(one.value) : [])))
      .flatMap(({ code }) => this.text(code) ?? []);
  }

  /** The command lines these arguments can make together. Options, which are records, are no words. */
  commands(values: Value[]): string[][] {
    return this.words(values, 0);
  }

  private words(values: Value[], depth: number): string[][] {
    let lines: string[][] = [[]];
    for (const value of depth > MAX_COMMANDS ? [] : values) {
      const ends = this.each(this.follow(value), (reached) => [reached]).flatMap((reached) => {
        const text = this.text(reached.code);
        if (text !== undefined) return [[text]];
        return reached.code.startsWith('{') ? [[]] : this.words(this.members(reached), depth + 1);
      });
      if (lines.length === 1 && ends.length === 1) {
        for (const word of ends[0]) lines[0].push(word); // A long list grows word by word.
      } else if (ends.length > 0) {
        const pairs = lines.flatMap((line) => ends.slice(0, MAX_COMMANDS).map((end) => [line, end] as const)).slice(0, MAX_COMMANDS);
        lines = pairs.map(([line, end]) => [...line, ...end]);
      }
    }
    return lines;
  }

  /** The same expression at the same place gets the same mark. One that means the same everywhere has no place. */
  private unknown(text: string, at: number, place: number | string = at): Value {
    const key = `${place} ${text}`;
    let mark = this.marks.get(key);
    if (!mark) {
      const name = `${MARK}${this.marks.size}${MARK}`;
      mark = this.known(name, 0).code;
      this.marks.set(key, mark);
      this.sources.set(name, { code: text, at, list: typeof place === 'string' ? [this.known(place, 0)] : undefined });
    }
    return { code: mark, at: 0 };
  }

  /**
   * The strings an unknown value can be made of: those in its expression, those its names were given, and the keys it
   * is asked for. A key can name what is meant in a file, but no file.
   */
  madeFrom(mark: string): { strings: string[]; keys: Set<string> } {
    const found = new Set<string>();
    const keys = new Set<string>();
    const seen = new Set<string>();
    const look = ({ code, at, parts = [], list = [] }: Value) => {
      for (const value of [...parts, ...list]) look(value);
      for (const { 0: name, index } of code.matchAll(/"\d+"|[A-Za-z_$][\w$]*/g)) {
        const text = this.text(name);
        const source = text === undefined ? undefined : this.sources.get(text);
        if (text !== undefined && !source) for (const one of [text, ...[...text.matchAll(READS_FROM)].map(([, file]) => file)]) found.add(one);
        if (text !== undefined && BEFORE_KEY.test(code.slice(Math.max(0, index - 20), index))) keys.add(text);
        const key = `${at} ${name}`;
        if (seen.size >= MAX_SOURCES || seen.has(key)) continue;
        seen.add(key);
        if (source) from(source);
        else if (text === undefined) for (const value of [...this.reaching(name, at, 0), ...this.returnsOf(name)]) look(value);
      }
    };
    const from = (source: Value) => {
      for (const { code } of source.list ?? []) keys.add(this.text(code) ?? '');
      look(source);
    };
    const source = this.sources.get(mark);
    if (source) from(source);
    return { strings: [...found], keys };
  }

  private returnsOf(name: string): Value[] {
    const handler = this.handlers.get(name);
    return handler ? this.returns(handler) : [];
  }

  protected override pick(list: Value, item: NonNullable<Value['item']>): Value[] {
    if (typeof item === 'object') return this.field([list], item.key, 0);
    if (this.text(list.code) !== undefined) return [list]; // The lines of a text, or a part of something unknown.
    return list.code.startsWith('{') ? this.fields(list).map(({ value }) => value) : super.pick(list, item);
  }

  protected override reaching(name: string, at: number, depth: number): Value[] {
    // A field of an object is set in one method and read in another.
    if (name.startsWith('self_')) return (this.assigned.get(name) ?? []).map(({ value }) => value);
    return super.reaching(name, at, depth);
  }

  protected override rest(text: string, at: number, depth: number): Value[] {
    const next = (code: string, item?: Value['item']) => this.follow({ code, at, item }, depth + 1);
    const kept = (values: Value[]) => (values.length > 0 ? values : [this.unknown(text, at)]);
    if (/^[\w$]+$/.test(text)) {
      const reached = this.reaching(text, at, depth + 1).filter(({ code, parts, list }) => code || parts || list);
      return reached.length > 0 ? kept(this.each(reached, (value) => this.follow(value, depth + 1))) : [this.unknown(text, at, this.scopeAt(at))];
    }
    const spread = /^(?:\.\.\.|\*{1,2}|\\)/.exec(text);
    if (spread) return next(text.slice(spread[0].length));
    const [template, ...filling] = split(text, '%');
    if (filling.length > 0) return kept(this.formatted(next(template), /%(?:\((\w+)\))?[-\d.]*[sdrif]/g, filling.join('%'), at, depth));
    const path = split(text, '/');
    if (path.length > 1) return kept(this.joined(path.map((code) => ({ code, at })), this.known('/', at), at, depth));

    const open = openingBracket(text);
    if (open > 0 && text.endsWith(')')) return kept(this.called(text.slice(0, open).trim(), split(text.slice(open + 1, -1), ',').map((arg) => arg.trim()).filter(Boolean), at, depth));
    if (open > 0 && text.endsWith(']')) {
      const owner = text.slice(0, open).trim();
      const index = text.slice(open + 1, -1).trim();
      if (this.isOutside(owner)) return [this.unknown(text, at, 0)];
      const key = this.text(index);
      if (key !== undefined) return kept(this.field(next(owner), key, depth));
      const [, from] = /^(\d+) ?(?::|\.\.)/.exec(index) ?? [];
      if (from !== undefined) return kept(this.from(next(owner), Number(from)));
      return kept(index.includes(':') ? next(owner) : next(owner, /^-?\d+$/.test(index) ? Number(index) : 'any'));
    }
    const field = /^(.+)\. ?([\w$]+)$/s.exec(text);
    if (!field || this.isOutside(field[1])) return [this.unknown(text, at, 0)];
    return kept(this.field(next(field[1]), field[2], depth));
  }

  /** A list without its first items. A text stays as it is. */
  private from(lists: Value[], first: number): Value[] {
    return lists.map((list) => (this.text(list.code) === undefined ? { code: '', at: list.at, list: this.members(list).slice(first) } : list));
  }

  /** A name nothing in this program sets: a module, or a class of one. */
  private isOutside(owner: string): boolean {
    const [, first] = /^([\w$]+)(?: ?\. ?[\w$]+)*$/.exec(owner) ?? [];
    return first !== undefined && !this.assigned.has(first);
  }

  private scopeAt(at: number): number {
    return this.handlerAt(at)?.start ?? -1;
  }

  /** A record's field. A text stands for the file or process it names, and so do that one's fields. */
  private field(owners: Value[], key: string, depth: number): Value[] {
    return this.each(owners, (owner) => {
      const text = this.text(owner.code);
      if (text === undefined) return this.each(this.fields(owner), (one) => (one.key === key ? this.follow(one.value, depth + 1) : []));
      // A field of something unknown remembers which one it is, and is told apart from the others.
      return [this.sources.has(text) && !HANDLE.test(key) ? this.unknown(owner.code, 0, key) : owner];
    });
  }

  private joined(values: Value[], link: Value, at: number, depth: number): Value[] {
    return this.follow({ code: '', at, parts: values.flatMap((value, index) => (index > 0 ? [link, value] : [value])) }, depth + 1);
  }

  /** `"{}".format(a)`, `"%s" % a`. */
  private formatted(templates: Value[], hole: RegExp, filling: string, at: number, depth: number): Value[] {
    const inner = isInBrackets(filling.trim()) || filling.trim().startsWith('[') ? filling.trim().slice(1, -1) : filling;
    const args = split(inner, ',').map((arg) => arg.trim());
    return this.each(templates, (template) => {
      const text = this.text(template.code);
      if (text === undefined) return [];
      const parts: Value[] = [];
      let end = 0;
      let used = 0;
      for (const match of text.matchAll(hole)) {
        const plain = (piece: string) => (hole.source.startsWith('%') ? piece : piece.replace(/\{\{|\}\}/g, ([brace]) => brace));
        parts.push(this.known(plain(text.slice(end, match.index)), at));
        end = match.index + match[0].length;
        if (/^(?:\{\{|\}\})$/.test(match[0])) {
          parts.push(this.known(match[0][0], at));
          continue;
        }
        const name = match[1] ?? '';
        const named = args.find((arg) => LABEL.exec(arg)?.[1] === name);
        const index = /^\d+$/.test(name) ? Number(name) : name ? args.length : used;
        if (!name) used += 1;
        const code = named ? named.slice(named.indexOf(':') + 1) : args[index];
        parts.push(code === undefined ? this.unknown(name, at) : { code, at });
      }
      return this.follow({ code: '', at, parts: [...parts, this.known(text.slice(end), at)] }, depth + 1);
    });
  }

  private called(callee: string, args: string[], at: number, depth: number): Value[] {
    const next = (code: string) => this.follow({ code, at }, depth + 1);
    const name = /[\w$]+$/.exec(callee)?.[0] ?? '';
    const owner = callee.slice(0, callee.length - name.length).replace(/ ?\. ?$/, '');
    const handler = this.handlers.get(name);
    if (handler) return this.each(this.returns(handler), (value) => this.follow(value, depth + 1));
    const first = args[0]?.replace(LABEL, '').trim();
    if (READS_FILE.test(name)) {
      if (STANDARD_INPUT.test(owner) || (first === '0' && !this.isPerl)) return [this.known(contentOf('/dev/stdin'), at)];
      const files = owner && !name.startsWith('readFile') && !this.isOutside(owner) ? next(owner) : first === undefined ? [] : next(first);
      return this.each(files, ({ code }) => (this.text(code) === undefined ? [] : [this.known(contentOf(this.text(code) ?? ''), at)]));
    }
    if ((name === 'slice' || name === 'drop') && owner && /^\d+$/.test(first ?? '')) return this.from(next(owner), Number(first));
    if (name === 'join' && first !== undefined) {
      if (owner ? PATH_MODULE.test(owner) : !this.isPerl) return this.joined(args.map((code) => ({ code, at })), this.known('/', at), at, depth);
      // `", ".join(list)`, `list.join(", ")`, `join(", ", list)`.
      const owners = owner ? next(owner) : [];
      const [lists, links] = !owner ? [next(`[${args.slice(1).join(',')}]`), next(first)]
        : owners.some(({ code }) => this.text(code) === undefined) ? [owners, next(first)] : [next(first), owners];
      return this.each(lists, (list) => (this.text(list.code) === undefined
        ? this.joined(this.flat(list, depth), links[0] ?? this.known('', at), at, depth) : [list]));
    }
    if (/^flat_?map$|^map$/i.test(name) && owner) {
      const mapper = this.mappers.get(args.join(',')) ?? this.mappers.get(args.join(', '));
      if (mapper) return this.each(this.returns(mapper), (value) => this.follow(value, depth + 1));
    }
    if (/^(?:entries|items|values)$/.test(name)) {
      return this.each(next(owner === 'Object' ? first ?? '' : owner), (record) => [{ code: '', at, list: this.fields(record).map(({ key, value }) => (
        name === 'values' ? value : { code: '', at, list: [this.known(key, at), value] })) }]);
    }
    if ((QUOTES.test(name) || WRITES_JSON.test(name)) && first !== undefined && (!owner || this.isOutside(owner))) {
      return next(first).flatMap(({ code }) => {
        const text = this.text(code);
        return text === undefined ? [] : [this.known(QUOTES.test(name) ? quoteWord(text) : JSON.stringify(text), at)];
      });
    }
    if (PASSES_ON.test(name) && first !== undefined && (!owner || this.isOutside(owner))) {
      const given = next(first);
      // Perl names the mode first: `open(my $file, ">", $path)`.
      const isMode = this.isPerl && args.length > 1 && given.some(({ code }) => PERL_FILE_MODE.test(this.text(code) ?? 'path'));
      return isMode ? next(args[1]) : given;
    }
    if (!owner || this.isOutside(owner)) return [];
    const owners = next(owner);
    if (name === 'format') return this.formatted(owners, /\{\{|\}\}|\{(\w*)(?:![rsa])?(?::[^{}]*)?\}/g, args.join(','), at, depth);
    if (name === 'concat') return this.follow({ code: '', at, parts: [...owners, ...args.map((code) => ({ code, at }))] }, depth + 1);
    if ((name === 'get' || name === 'fetch') && first !== undefined) return this.field(owners, this.text(first) ?? '', depth);
    if (/^(?:replace(?:All)?|gsub|sub)$/.test(name) && args.length > 1) {
      const wanted = next(first ?? '').map(({ code }) => this.text(code) ?? '').find((text) => text && !isUnknown(text));
      return this.each(owners, (value) => {
        const text = this.text(value.code);
        if (text?.includes(READS)) return [this.unknown([value.code, ...args].join(','), at)]; // What is in the file is not read yet.
        return text === undefined || wanted === undefined ? [value]
          : this.joined(text.split(wanted, MAX_COMMANDS).map((piece) => this.known(piece, at)), { code: args[1], at }, at, depth);
      });
    }
    return owners; // `.strip()`, `.encode()`, `.split()`: the same text, a list with the same items.
  }

  /** The items of a list, with the lists among them opened. */
  private flat(list: Value, depth: number): Value[] {
    return this.members(list).flatMap((member) => {
      const reached = this.follow(member, depth + 1);
      const inner = reached.length === 1 && this.text(reached[0].code) === undefined ? reached[0] : undefined;
      return inner && depth < MAX_COMMANDS ? this.flat(inner, depth + 1) : [member];
    });
  }
}
