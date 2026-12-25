// Follows values in Python, Node, Ruby, Perl and Swift code that was rewritten in JavaScript syntax. A value the text does
// not settle becomes a mark: a script with an unknown title still shows its app, and an unknown path is still the same path.
import { ProgramObjects, SELF } from './programObjects';
import type { ProgramLanguage } from './programSyntax';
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
const MAX_PATH = 3;
// Calls whose result says the same as their first argument, or is the path they were given.
const PASSES_ON = /^(?:str|String|list|tuple|sorted|Array|dedent|cleandoc|split|raw|from|Path|PurePath|Pathname|URL|open|openSync|createWriteStream|freeze|seal|structuredClone|copy|deepcopy|expanduser|abspath|realpath|expand_path|fsencode|Data)$/;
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
/** A class, or something made of it: which one is meant. */
const OBJECT = /^\{object (\d+)\}$/;
const FIELD_SET = /(?<![\w.$\])])([\w$]+)(?: ?\. ?([\w$]+)| ?\[ ?"(\d+)" ?\]) ?=(?![=>]) ?/g;
const FIELD_GIVEN = /(?:(?<![\w.$\])])([\w$]+)\. ?set ?\(|\bsetattr ?\( ?([\w$]+) ?,) ?"(\d+)" ?, ?/g;
const FIELDS_JOINED = /(?:(?<![\w.$\])])([\w$]+)\. ?(?:update|merge) ?\(|\bObject\. ?assign ?\( ?([\w$]+) ?,)/g;
const NOTHING = /^(?:None|null|undefined|nil)?$/;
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
  /** The fields that lead from something unknown to an unknown field of it. */
  private readonly paths = new Map<string, string[]>();
  private readonly objects: ProgramObjects;
  /** Fields that are set through the name of a record or object: `job.app = "Mail"`. */
  private readonly fieldsSet = new Map<string, Array<{ owner: string; at: number; value: Value }>>();
  /** The blocks in which each field of `self` is set. */
  private readonly setIn = new Map<string, { count: number; blocks: Set<unknown> }>();
  private readonly joinedOwners = new Set<string>();
  /** Records whose fields an object takes over: `Object.assign(this, options)`. */
  private readonly takenOver: Value[] = [];
  private readonly fieldValues = new Map<string, Value[]>();
  private readonly isPerl: boolean;

  constructor(code: string, strings: string[], private readonly language: ProgramLanguage) {
    const objects = new ProgramObjects(language === 'perl' || language === 'swift' ? '' : code);
    super(code, strings, 'program', [], objects);
    this.objects = objects;
    this.isPerl = language === 'perl';
    const { steps } = this;
    this.hideClassFields();
    this.readOuterNames();
    this.readFieldsSet();
    this.steps = steps;
  }

  /** What a class sets has a name only in the class. */
  private hideClassFields(): void {
    const places = new Map<string, Set<number>>();
    for (const { name, at } of this.objects.classFields()) places.set(name, (places.get(name) ?? new Set()).add(at));
    for (const [name, hidden] of places) {
      const others = (this.assigned.get(name) ?? []).filter(({ at }) => !hidden.has(at));
      if (others.length > 0) this.assigned.set(name, others);
      else this.assigned.delete(name);
    }
  }

  /** A function can set a name of the code around it. That happens where it is called. */
  private readOuterNames(): void {
    const { code } = this;
    const shared = new Map<Block, Set<string>>();
    for (const { 1: names, index } of code.matchAll(/\b(?:global|nonlocal) ([\w, ]{1,200})/g)) {
      const block = this.handlerAt(index);
      if (block) shared.set(block, new Set([...shared.get(block) ?? [], ...names.split(',').map((name) => name.trim())]));
    }
    const named = new Set([...this.handlers.values()].flat().map(({ block }) => block));
    for (const [name, list] of this.assigned) {
      if (name.startsWith('self_')) continue;
      const owners = new Set(list.filter(({ at }) => at === this.handlerAt(at)?.start || /\b(?:const|let|var|my) $/.test(code.slice(Math.max(0, at - 6), at))).map(({ at }) => this.handlerAt(at)));
      const isOuter = (block: Block) => (this.language === 'python' ? shared.get(block)?.has(name) : !owners.has(block) && !(this.language === 'ruby' && named.has(block)));
      let count = 0;
      for (const { at, value, adds, isLoose } of list) {
        const block = this.handlerAt(at);
        if (!block || !isOuter(block)) continue;
        for (const call of block.calls) if ((count += 1) < MAX_SOURCES) list.push({ at: call, value, adds, isLoose: isLoose || this.blockAt(at) !== block });
      }
      if (count > 0) list.sort((a, b) => b.at - a.at);
    }
  }

  /** `job.app = "Mail"` sets the name `job.app`. */
  private readFieldsSet(): void {
    const { code } = this;
    const set = (owner: string, key: string, at: number, value: Value) => {
      this.assign(SELF.test(owner) ? `self_${key}` : `${owner}.${key}`, at, value);
      const known = this.fieldsSet.get(key);
      if (known) known.push({ owner, at, value });
      else this.fieldsSet.set(key, [{ owner, at, value }]);
    };
    const literal = (index: string) => this.text(`"${index}"`) ?? '';
    for (const { 0: whole, 1: owner, 2: name, 3: index, index: at } of code.matchAll(FIELD_SET)) {
      set(owner, name ?? literal(index), at, { code: this.expressionAt(at + whole.length), at });
    }
    for (const { 0: whole, 1: first, 2: second, 3: index, index: at } of code.matchAll(FIELD_GIVEN)) set(first ?? second, literal(index), at, { code: this.expressionAt(at + whole.length), at });
    for (const { 0: whole, 1: first, 2: second, index: at } of code.matchAll(FIELDS_JOINED)) {
      for (const { label, value } of this.argumentsAt(at + whole.indexOf('('))) {
        if (!label && !SELF.test(value.code) && SELF.test(first ?? second)) this.takenOver.push(value);
        for (const field of label ? [{ key: label, value }] : this.fields(value)) set(first ?? second, field.key, at, field.value);
      }
    }
  }

  /** What sets `job` sets the name `job.app` too. */
  private joinOwner(name: string, owner: string, key: string): void {
    const own = this.assigned.get(name);
    if (!own || this.joinedOwners.has(name)) return;
    this.joinedOwners.add(name);
    const known = (this.assigned.get(owner) ?? []).filter(({ adds }) => !adds);
    this.steps -= known.length >> 4;
    for (const { at, value, isLoose } of known) own.push({ at, value: value.code || value.parts || value.list ? { code: '', at: value.at, parts: [value], item: { key } } : value, adds: false, isLoose });
    own.sort((first, second) => second.at - first.at);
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
    const { chosen: before, followed } = this;
    this.followed = new Map();
    this.chosen = new Map((way?.turns ?? []).flatMap(({ block, chosen }) => (chosen === undefined ? [] : [[block, chosen] as const])));
    const result = read();
    this.chosen = before;
    this.followed = followed;
    return result;
  }

  /** Reads one call with half of the work that is left, so that one that takes long does not hide the others. */
  portion(read: () => void): void {
    const kept = this.steps >> 1;
    this.steps -= kept;
    read();
    this.steps += kept; // What it took beyond its half is missing from the rest.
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
        // Of an object only the field counts that is read.
        const [, field] = text === undefined && !this.isOutside(name) ? /^\. ?([\w$]+)(?![\w$]| ?\()/.exec(code.slice(index + name.length, index + name.length + 100)) ?? [] : [];
        const values = field && !seen.has(`${at} ${name}.${field}`) ? this.fieldAt(name, field, at, 0) : [];
        if (values.length > 0) {
          seen.add(`${at} ${name}.${field}`);
          for (const value of values) look(value);
          continue;
        }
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
    return this.each(this.handlersOf(name, 0, ''), (handler) => this.returns(handler));
  }

  protected override pick(list: Value, item: NonNullable<Value['item']>, depth = 0): Value[] {
    if (typeof item === 'object') return this.field([list], item.key, depth + 1);
    if (this.text(list.code) !== undefined) return [list]; // The lines of a text, or a part of something unknown.
    return list.code.startsWith('{') ? this.fields(list).map(({ value }) => value) : super.pick(list, item);
  }

  protected override reaching(name: string, at: number, depth: number): Value[] {
    const own = this.objects.at(at);
    // A field of an object is set in one method and read in another.
    if (name.startsWith('self_')) return this.valuesOf(own, name.slice('self_'.length));
    if (own < 0 || !this.objects.name(own)) return super.reaching(name, at, depth);
    // In the class itself its fields are plain names, for Ruby in its methods too.
    const isRuby = this.language === 'ruby';
    const field = isRuby || this.objects.at(this.handlerAt(at)?.start ?? 0) !== own ? this.objects.field(own, name, isRuby ? undefined : at) : undefined;
    if (field && field.at !== at) return [field];
    const found = super.reaching(name, at, depth);
    return found.length > 0 || !isRuby ? found : this.valuesOf(own, name);
  }

  /** The values a field can have in a class or object, whichever of its methods or names sets it. */
  private valuesOf(index: number, key: string): Value[] {
    const { objects } = this;
    const place = `${index} ${key}`;
    const known = this.fieldValues.get(place);
    this.steps -= (known?.length ?? 0) >> 2;
    if (known) return known;
    const family = objects.family(index);
    const isOwn = (at: number) => objects.family(objects.at(at)) === family;
    const found = (this.assigned.get(`self_${key}`) ?? []).filter(({ at }) => isOwn(at)).map(({ value }) => value);
    this.fieldValues.set(place, found);
    if (this.isPerl) for (const { at, value } of this.assigned.get('self') ?? []) if (value.code.startsWith('{')) found.push({ code: '', at, parts: [value], item: { key } });
    if (index < 0) return found;
    for (const value of this.takenOver) if (isOwn(value.at)) found.push({ code: '', at: value.at, parts: [value], item: { key } });
    for (const { owner, value } of this.fieldsSet.get(key) ?? []) if (objects.madeBy(owner).some((one) => objects.family(one) === family)) found.push(value);
    const taken = new Set<number>();
    for (const one of objects.relatives(index)) {
      if ((this.steps -= 1) < 0) break;
      const given = objects.isData(one) ? this.given(one, key) : undefined;
      found.push(...given?.flatMap((value) => value ?? []) ?? []);
      if (given && given.length > 0 && !given.includes(undefined)) continue; // The default is never used.
      for (const from of objects.chain(one)) {
        const value = objects.field(from, key);
        if (this.isSetAtStart(from, key) || taken.has(from)) break;
        if (value === undefined) continue;
        taken.add(from);
        if (!NOTHING.test(value.code)) found.push(value);
        break;
      }
    }
    // `@property def app(self)`, `get app()`: reading the field calls it.
    for (const getter of found.length === 0 ? this.handlers.get(key) ?? [] : []) if (isOwn(getter.block.start)) found.push(...this.returns(getter));
    return found;
  }

  /** Does the constructor always set the field? */
  private isSetAtStart(index: number, key: string): boolean {
    const makers = (this.handlers.get(this.objects.name(index) ?? '') ?? []).map(({ block }) => block);
    const set = this.assigned.get(`self_${key}`);
    if (makers.length === 0 || !set) return false;
    let known = this.setIn.get(key);
    if (known?.count !== set.length) this.setIn.set(key, known = { count: set.length, blocks: new Set(set.map(({ at }) => this.blockAt(at))) });
    return makers.some((block) => known.blocks.has(block));
  }

  /** What each call of a constructor made of the fields gives for one of them. */
  private given(index: number, key: string): Array<Value | undefined> {
    const place = this.objects.fieldNames(index).indexOf(key);
    return place < 0 ? [] : this.objects.callsOf(index).map((open) => {
      const args = this.argumentsAt(open);
      this.steps -= args.length;
      return args.find(({ label }) => label === key)?.value ?? args.filter(({ label }) => !label)[place]?.value;
    });
  }

  protected override rest(text: string, at: number, depth: number): Value[] {
    const next = (code: string, item?: Value['item']) => this.follow({ code, at, item }, depth + 1);
    const kept = (values: Value[]) => (values.length > 0 ? values : [this.unknown(text, at)]);
    if (/^[\w$]+$/.test(text)) {
      const object = SELF.test(text) ? this.objects.at(at) : this.assigned.has(text) ? -1 : this.objects.classNamed(text) ?? -1;
      if (object >= 0) return [{ code: `{object ${object}}`, at }];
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
      const key = this.text(index);
      if (this.isOutside(owner) && !this.assigned.has(`${owner}.${key}`)) return [this.unknown(text, at, 0)];
      if (key !== undefined) return kept(this.fieldAt(owner, key, at, depth));
      const [, from] = /^(\d+) ?(?::|\.\.)/.exec(index) ?? [];
      if (from !== undefined) return kept(this.from(next(owner), Number(from)));
      return kept(index.includes(':') ? next(owner) : next(owner, /^-?\d+$/.test(index) ? Number(index) : 'any'));
    }
    const field = /^(.+)\. ?([\w$]+)$/s.exec(text);
    if (!field || (this.isOutside(field[1]) && !this.assigned.has(`${field[1]}.${field[2]}`))) return [this.unknown(text, at, 0)];
    return kept(this.fieldAt(field[1].trim(), field[2], at, depth));
  }

  /** `job.app`: what was set by that name, or else the field of what the name stands for. */
  private fieldAt(owner: string, key: string, at: number, depth: number): Value[] {
    const name = `${owner}.${key}`;
    const isShared = owner.startsWith('self_');
    if (!isShared) this.joinOwner(name, owner, key);
    const set = this.assigned.has(name) ? this.each(this.reaching(name, at, depth + 1), (value) => this.follow(value, depth + 1)) : [];
    if (set.length > 0 && !isShared) return set;
    const found = [...set, ...this.field(this.follow({ code: owner, at }, depth + 1), key, depth)];
    // `{ get app() { ... } }`
    return found.length > 0 ? found : this.each(this.objects.madeBy(owner), (one) => this.each(this.valuesOf(one, key), (value) => this.follow(value, depth + 1)));
  }

  /** A list without its first items. A text stays as it is. */
  private from(lists: Value[], first: number): Value[] {
    return lists.map((list) => (this.text(list.code) === undefined ? { code: '', at: list.at, list: this.members(list).slice(first) } : list));
  }

  /** A name nothing in this program sets: a module, or a class of one. */
  private isOutside(owner: string): boolean {
    const [, first] = /^([\w$]+)(?: ?\. ?[\w$]+)*$/.exec(owner) ?? [];
    return first !== undefined && !this.assigned.has(first) && !first.startsWith('self_') && !SELF.test(first) && this.objects.classNamed(first) === undefined;
  }

  private scopeAt(at: number): number {
    return this.handlerAt(at)?.start ?? -1;
  }

  /** A record's field. A text stands for the file or process it names, and so do that one's fields. */
  private field(owners: Value[], key: string, depth: number): Value[] {
    return this.each(owners, (owner) => {
      const text = this.text(owner.code);
      const object = OBJECT.exec(owner.code)?.[1];
      if (object) return this.each(this.valuesOf(Number(object), key), (value) => this.follow(value, depth + 1));
      if (text === undefined) return this.fieldOf(owner, key, depth);
      // A field of something unknown remembers which one it is, and is told apart from the others.
      const path = this.paths.get(text) ?? [];
      if (!this.sources.has(text) || HANDLE.test(key) || path.includes(key) || path.length >= MAX_PATH) return [owner];
      const field = this.unknown(owner.code, 0, key);
      this.paths.set(this.text(field.code) ?? '', [...path, key]);
      return [field];
    });
  }

  /** The last field of that name counts, also when it comes from a record that is spread out. */
  private fieldOf(record: Value, key: string, depth: number): Value[] {
    for (const member of [...this.members(record)].reverse()) {
      if ((this.steps -= 1) < 0) break;
      const [, spread] = /^(?:\.\.\.|\*\*)(.+)$/s.exec(member.code) ?? [];
      const found = spread ? this.field(this.follow({ code: spread, at: member.at }, depth + 1), key, depth + 1)
        : this.each(this.fields({ code: `{${member.code}}`, at: member.at }), (one) => (one.key === key ? this.follow(one.value, depth + 1) : []));
      if (found.length > 0) return found;
    }
    return [];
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
    const made = owner ? undefined : this.objects.classNamed(name);
    if (made !== undefined) return [{ code: `{object ${made}}`, at }];
    if (/^(?:dict|SimpleNamespace)$/.test(name)) return [{ code: `{${args.map((arg) => (LABEL.test(arg) ? arg : `...${arg}`)).join(',')}}`, at }];
    if (name === 'assign' && owner === 'Object') return [{ code: `{${args.map((arg) => `...${arg}`).join(',')}}`, at }];
    const handlers = this.handlersOf(name, at, owner);
    if (handlers.length > 0) return this.each(handlers, (handler) => this.each(this.returns(handler), (value) => this.follow(value, depth + 1)));
    if (name === 'getattr' && !owner && args.length > 1) return this.fieldAt(args[0], next(args[1]).flatMap(({ code }) => this.text(code) ?? [])[0] ?? '', at, depth);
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
    if ((name === 'get' || name === 'fetch') && this.assigned.has(`${owner}.${this.text(first ?? '')}`)) return this.fieldAt(owner, this.text(first ?? '') ?? '', at, depth);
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
