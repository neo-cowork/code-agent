// Follows the names in a script to the values that can reach them, position by position. It reads code whose strings
// became `"0"`, `"1"` ... and whose gaps became one space or line end: AppleScript, or anything written like JavaScript.

/** `program` is JavaScript syntax in which a value that stays unknown keeps its place in the text around it. */
type ScriptSyntax = 'applescript' | 'javascript' | 'program';

/** Code that may not run, may run again, or runs when it is called. Everything else runs once, in order. */
export interface Block {
  start: number;
  end: number;
  kind: 'branch' | 'loop' | 'handler';
  /** Branches of one `if` share a group; only one of them runs. */
  group: number;
  parent?: Block;
  calls: number[];
  /** The list whose items a loop goes through, one each round. */
  walks?: Value;
}
/** An expression and where it is evaluated. */
export interface Value {
  code: string;
  at: number;
  /** Which item of the list this gives is meant, or which field of the record. */
  item?: number | 'any' | { key: string };
  /** Added together they give this value; `code` is empty. */
  parts?: Value[];
  /** A list whose items were written in different places. */
  list?: Value[];
}
interface Assignment { at: number; value: Value; /** `x += 1`, `x.append(1)`: the value before it stays. */ adds: boolean; /** It may not happen. */ isLoose?: boolean }
interface Handler { block: Block; body: number; params: Param[] }
interface Param { label?: string; name: string; fallback: string }
/** Says what a call means when functions of several classes have the same name. */
interface Callees {
  /** A class without a constructor is made by the one of another class. */
  nameOf(called: string): string;
  /** Which of the functions that start here `owner.name()` calls. */
  pick(owner: string, at: number, starts: number[]): number[];
}

const OPERAND = /"\d+"|[\w$]+|\|[^|\n]{1,120}\|/y;
const JOINED_OPERAND = / ?& ?(?:quoted form of )?/y;
const CONTEXT_CHARS = 120;

const NAME = '(\\w+|\\|[^|\\n]{1,120}\\|)';
const APPLESCRIPT_SET = new RegExp(`\\bset (?:${NAME}|\\{([^}\\n]{0,200})\\}) to `, 'gi');
const APPLESCRIPT_PROPERTY = new RegExp(`\\bproperty ${NAME} ?: ?`, 'gi');
const APPLESCRIPT_COPY = new RegExp(`\\bcopy ([^\\n]{1,200}?) to ${NAME}`, 'gi');
const APPLESCRIPT_WALK = /\brepeat with (\w+) in /gi;
const APPLESCRIPT_HANDLER = /^ ?(?:on|to) (\w+) ?(?:\(([^)]*)\)|\{([^}]*)\}|(\w+))? ?$/i;
const JAVASCRIPT_SET = /(?<![\w.$])([\w$]+|\[[\w$,:="[\]{} ]{1,200}\]|\{[\w$,:="[\]{} ]{1,200}\}) ?=(?![=>])\s?/g;
const JAVASCRIPT_ADD = /(?<![\w.$])([\w$]+) ?(?:\+= ?|\. ?(append|push|extend) ?(?=\())/g;
const JAVASCRIPT_WALK = /\bfor ?\((?:(?:const|let|var) )?([\w$]+|\[[\w$,:="[\]{} ]{1,200}\]|\{[\w$,:="[\]{} ]{1,200}\}) of /g;
const JAVASCRIPT_FUNCTION = /\bfunction\b ?([\w$]*) ?\(([^()]{0,400})\)\s?(?=\{)|(?:\(([^()]{0,400})\)|(?<![\w$])([\w$]+)) ?=>\s?/g;
const JAVASCRIPT_CONTROL = /\b(?:(if|for|while|switch|catch) ?\(|else\b\s?(?!if\b))/g;
const WALKS_LIST = /\. ?(?:forEach|map|flatMap|filter|some|every|find|each\w*|flat_map|select) ?\($/;
const PARAMETER = /^(?:([\w$]+) )?([\w$]+) ?(?::(.*))?$/s;
const LABEL = /^([\w$]+) ?:(?!:)/;

const ITEM = /^(?:text )?item (-?\w+) of (.+)$/is;
const NAMED_ITEM = /^(first|second|third|last|some) item of (.+)$/is;
const NAMED_ITEMS: Readonly<Record<string, number>> = { first: 0, second: 1, third: 2, last: -1 };
const SAME_APP = /^(?:(?:path to|(?:id|name) of) app(?:lication)?(?: id)?|POSIX path of|contents of|(?:POSIX )?file|alias)(?![\w$]) ?(.+)$/is;
const APPLESCRIPT_READS = /^(?:read(?: (?:POSIX )?file| alias)?|(do shell script)|(system attribute))(?![\w$]) ?(.+)$/is;
const APPLESCRIPT_CALL = /^(?:my )?(\w+) ?\(.*\)$/is;

const MAX_DEPTH = 40;
/** Work spent on following values in one script. After that the rest stays unknown; apps written out are still found. */
const MAX_STEPS = 50_000;
const MAX_JOINED = 20;
const MAX_ITEMS = 2_000;
const MAX_EXPRESSION_CHARS = 1_000;
/** Longer than any script that is read. */
const MAX_TEXT_CHARS = 256 * 1024;

/** Splits at separators outside any brackets. */
export function split(text: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    if ('([{'.includes(text[at])) depth += 1;
    else if (')]}'.includes(text[at])) depth -= 1;
    else if (depth === 0 && separators.includes(text[at])) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, text.slice(start)];
}

/** The two values between which `a ? b : c`, `b if a else c`, `b || c` or `b or c` chooses. */
function choices(text: string): string[] {
  let depth = 0;
  let level = '';
  for (const character of text) {
    if (')]}'.includes(character)) depth -= 1;
    level += depth > 0 ? '_' : character;
    if ('([{'.includes(character)) depth += 1;
  }
  const between = (first: string, second: string, from: number): string[] | undefined => {
    const start = level.indexOf(first, from);
    const end = start < 0 ? -1 : level.indexOf(second, start + first.length);
    if (end < 0) return undefined;
    return [first === ' if ' ? text.slice(0, start) : text.slice(start + first.length, end), text.slice(end + second.length)];
  };
  const question = level.search(/(?<!\?)\?(?![?.])/);
  const chosen = between(' if ', ' else ', 0) ?? (question < 0 ? undefined : between('?', ':', question));
  if (chosen) return chosen;
  const either = /\|\||\?\?|\bor\b/.exec(level);
  return either ? [text.slice(0, either.index), text.slice(either.index + either[0].length)] : [];
}

/** Where the bracket closes that the text starts with, or -1. */
function closing(text: string): number {
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    if ('([{'.includes(text[at])) depth += 1;
    else if (')]}'.includes(text[at]) && (depth -= 1) === 0) return at;
    if (depth === 0) return -1;
  }
  return -1;
}

export const isInBrackets = (text: string): boolean => text.startsWith('(') && closing(text) === text.length - 1;

/** Puts texts together, but reads no more of them than fit into the longest text that is looked at. */
export function gather(texts: Iterable<string>, link = ''): string {
  let all = '';
  let isFirst = true;
  for (const text of texts) {
    all += isFirst ? text : `${link}${text}`;
    isFirst = false;
    if (all.length >= MAX_TEXT_CHARS) return all.slice(0, MAX_TEXT_CHARS);
  }
  return all;
}

/** One word of a shell command line. */
export const quoteWord = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** Stands around a file whose content is meant, or around `|` and a command whose output is meant. */
export const READS = '\uFFFB';
export const READS_FROM = /\uFFFB([^\uFFFB]*)\uFFFB/g;
export const contentOf = (source: string): string => `${READS}${source}${READS}`;

/** Drops brackets and coercions around an expression: `(a as text)`. */
function unwrap(expression: string): string {
  let text = expression.trim();
  for (;;) {
    const bare = text.replace(/ as [\w ]+$/i, '').trim();
    const inner = isInBrackets(bare) ? bare.slice(1, -1).trim() : bare;
    if (inner === text) return text;
    text = inner;
  }
}

const listed = (names: string): string[] => split(names, ',').map((name) => name.trim()).filter(Boolean);

export class ScriptValues {
  /** Where the bracket at a position opens or closes, and where the expression ends that a position is in; -1 for none. */
  private readonly pairs: Int32Array;
  private readonly ends: Int32Array;
  private readonly blocks: Block[] = [];
  protected readonly handlers = new Map<string, Handler[]>();
  protected readonly assigned = new Map<string, Assignment[]>();
  protected steps = MAX_STEPS;
  /** Functions written as the argument of a `map`, by their text. */
  protected readonly mappers = new Map<string, Handler>();
  /** Where the expression starts that ends at a dot. */
  private readonly owners = new Map<number, number>();
  private readonly returned = new Map<Handler, Value[]>();
  /** While one way through a program is followed: the call that led into a function, the round that a loop is in. */
  protected chosen: ReadonlyMap<Block, number> = new Map();
  /** What expressions gave on that way, and how deep it was looked for. */
  protected followed = new Map<string, { depth: number; values: Value[] }>();

  constructor(protected readonly code: string, private readonly strings: string[], private readonly syntax: ScriptSyntax, given: string[] = [], private readonly callees?: Callees) {
    const open: number[] = [];
    this.pairs = new Int32Array(code.length).fill(-1);
    for (let at = 0; at < code.length; at += 1) {
      if ('([{'.includes(code[at])) open.push(at);
      else if (')]}'.includes(code[at])) {
        const start = open.pop();
        if (start === undefined) continue;
        this.pairs[start] = at;
        this.pairs[at] = start;
      }
    }
    this.ends = new Int32Array(code.length + 1).fill(code.length);
    for (let at = code.length - 1; at >= 0; at -= 1) {
      if ('\n;,)]}'.includes(code[at])) this.ends[at] = at;
      else this.ends[at] = this.ends[Math.max(this.pairs[at], at) + 1];
    }
    const words = given.map((word) => `"${strings.push(word) - 1}"`);
    if (syntax === 'applescript') this.readAppleScript(words);
    else this.readJavaScript(words);
    this.readCalls();
    this.blocks.sort((a, b) => a.start - b.start || b.end - a.end);
    const around: Block[] = [];
    for (const block of this.blocks) {
      while (around.length > 0 && (around.at(-1)?.end ?? 0) <= block.start) around.pop();
      block.parent = around.at(-1);
      around.push(block);
    }
    for (const list of this.assigned.values()) list.sort((a, b) => b.at - a.at);
  }

  /** What an address or a run command is followed by: a string, a name or brackets, and with `joined` what is added to it. */
  operandAt(start: number, joined = false): string {
    let end = start;
    for (;;) {
      const close = this.closeOf(end);
      OPERAND.lastIndex = end;
      end = close !== undefined ? close + 1 : end + (OPERAND.exec(this.code)?.[0].length ?? 0);
      JOINED_OPERAND.lastIndex = end;
      const link = joined && end - start < MAX_EXPRESSION_CHARS ? JOINED_OPERAND.exec(this.code)?.[0].length ?? 0 : 0;
      if (link === 0) return this.code.slice(start, end);
      end += link;
    }
  }

  protected closeOf(open: number): number | undefined {
    const close = this.pairs[open] ?? -1;
    return close > open ? close : undefined;
  }

  /** What a method is called on: the expression before the dot that ends here. */
  ownerAt(end: number): string {
    let start = end;
    for (;;) {
      while (this.code[start - 1] === ' ') start -= 1;
      const open = this.pairs[start - 1] ?? -1;
      if (open >= 0 && open < start) start = open;
      while (start > 0 && /[\w$"]/.test(this.code[start - 1])) start -= 1;
      if (this.code[start - 1] !== '.') break;
      start -= 1;
      const known = this.owners.get(start);
      if (known === undefined) continue;
      start = known;
      break;
    }
    this.owners.set(end, start);
    return this.code.slice(start, end).trim();
  }

  resolve(value: Value): string[] {
    return this.follow(value).flatMap(({ code }) => this.text(code) ?? []);
  }

  /** `flatMap` that ends when the work for this script is spent. */
  protected each<T>(list: readonly T[], values: (item: T) => Value[]): Value[] {
    const found: Value[] = [];
    for (const item of list) {
      if (this.steps <= 0) break;
      for (const value of values(item)) found.push(value);
    }
    return found;
  }

  protected known(text: string, at: number): Value {
    this.steps -= text.length >> 9; // A long text takes as much work as many short ones.
    return { code: `"${this.strings.push(text) - 1}"`, at };
  }

  protected text(code: string): string | undefined {
    const literal = /^"(\d+)"$/.exec(code);
    return literal ? this.strings[Number(literal[1])] : undefined;
  }

  protected members({ code, at, list }: Value): Value[] {
    if (list) return list;
    return /^[[{]/.test(code) ? listed(code.slice(1, -1)).map((member) => ({ code: member, at })) : [];
  }

  /** The fields of a record: `{app: "Mail"}`. A name in quotes is a name too, and `{app}` is short for `{app: app}`. */
  protected fields(record: Value): Array<{ key: string; value: Value }> {
    if (record.list || !record.code.startsWith('{')) return [];
    return this.members(record).flatMap(({ code, at }) => {
      const [name, ...rest] = code.split(':');
      if (rest.length === 0) return this.syntax !== 'applescript' && /^[\w$]+$/.test(name) ? [{ key: name, value: { code: name, at } }] : [];
      return [{ key: this.text(name.trim()) ?? name.trim(), value: { code: rest.join(':'), at } }];
    });
  }

  /** Follows names, items and fields until a string, list or record is left. Gives nothing for what stays unknown. */
  protected follow(value: Value, depth = 0): Value[] {
    const { at, item } = value;
    if (value.list && item === undefined) return [value];
    const text = unwrap(value.code);
    if (item === undefined && !value.parts && this.text(text) !== undefined) return [{ code: text, at }];
    // A long expression takes as much work as many short ones.
    if (depth > MAX_DEPTH || (this.steps -= 1 + (text.length >> 9)) < 0) return [];
    if (item !== undefined) {
      return this.each(this.follow({ ...value, item: undefined }, depth + 1), (list) => this.each(this.pick(list, item, depth), (picked) => this.follow(picked, depth + 1)));
    }
    if (!value.parts && /^[[{]/.test(text) && closing(text) === text.length - 1) return [{ code: text, at }];
    if (value.parts || text.length > MAX_EXPRESSION_CHARS) return this.evaluate(value, text, depth);
    // The same expression is often met again. What was found with more steps left to go is complete here too.
    const place = `${at} ${text}`;
    const known = this.followed.get(place);
    if (known && known.depth <= depth) {
      this.steps -= known.values.length >> 3;
      return known.values;
    }
    const values = this.distinct(this.evaluate(value, text, depth));
    if (this.steps > 0) this.followed.set(place, { depth, values });
    return values;
  }

  /** The same text can come from several sides. */
  private distinct(values: Value[]): Value[] {
    if (values.length < 2) return values;
    this.steps -= values.length >> 2;
    return [...new Map(values.map((value) => [value.list || value.parts ? value : this.text(value.code) ?? `${value.at} ${value.code}`, value])).values()];
  }

  private evaluate(value: Value, text: string, depth: number): Value[] {
    const { at } = value;
    const items = value.parts || this.syntax !== 'program' ? [] : listed(text);
    if (items.length > 1) return [{ code: '', at, list: items.map((code) => ({ code, at })) }]; // `("a", "b")`
    const choice = value.parts || this.syntax === 'applescript' ? [] : choices(text);
    if (choice.length > 0) return this.each(choice, (code) => this.follow({ code, at }, depth + 1));
    const parts = value.parts ?? split(text, this.syntax === 'applescript' ? '&' : '+').map((code) => ({ code, at }));
    if (!value.parts && parts.length === 1) return this.rest(text, at, depth);
    let joined: Value[] | undefined;
    for (const [index, part] of parts.entries()) {
      const ends = this.follow(part, depth + 1);
      const pairs = joined?.flatMap((head) => ends.slice(0, MAX_JOINED).map((end) => [head, end] as const)).slice(0, MAX_JOINED);
      // From the second sum on the list is new, so a long one can grow item by item.
      const own = index > 1 && joined?.length === 1 && ends.length === 1 ? joined[0].list : undefined;
      if (own) for (const added of this.items(ends[0]).slice(0, MAX_ITEMS - own.length)) own.push(added);
      else joined = pairs ? this.each(pairs, ([head, end]) => [this.add(head, end)]) : ends;
    }
    return joined ?? [];
  }

  /** Text goes behind text; anything else becomes a list, or goes to the end of one. */
  private add(head: Value, end: Value): Value {
    const [first, last] = [this.text(head.code), this.text(end.code)];
    if (first !== undefined && last !== undefined) return this.known(gather([first, last]), head.at);
    const items = this.items(head);
    this.steps -= items.length >> 6;
    return { code: '', at: head.at, list: [...items, ...this.items(end).slice(0, MAX_ITEMS - items.length)] };
  }

  private items(side: Value): Value[] {
    return this.text(side.code) === undefined ? this.members(side) : [side];
  }

  protected pick(list: Value, item: NonNullable<Value['item']>, _depth = 0): Value[] {
    if (typeof item === 'object') return this.fields(list).filter(({ key }) => key === item.key).map(({ value }) => value);
    const all = this.members(list);
    return item === 'any' ? all : all.slice(item).slice(0, 1);
  }

  /** An expression that is no string, list, choice or sum. */
  protected rest(text: string, at: number, depth: number): Value[] {
    const next = (code: string, item?: Value['item']) => this.follow({ code, at, item }, depth + 1);
    const position = (word: string) => (/^-?\d+$/.test(word) ? Number(word) : undefined);
    const isJavaScript = this.syntax === 'javascript';
    const listItem = ITEM.exec(text);
    if (listItem) {
      const index = position(listItem[1]);
      return next(listItem[2], index === undefined ? 'any' : index > 0 ? index - 1 : index);
    }
    const namedItem = NAMED_ITEM.exec(text);
    if (namedItem) return next(namedItem[2], NAMED_ITEMS[namedItem[1].toLowerCase()] ?? 'any');
    const indexed = isJavaScript ? /^(.+)\[(-?\w+)\]$/s.exec(text) : null;
    if (indexed) return next(indexed[1], position(indexed[2]) ?? 'any');
    const quoted = /^quoted form of (.+)$/is.exec(text);
    if (quoted) return next(quoted[1]).flatMap(({ code }) => this.text(code) ?? []).map((word) => this.known(quoteWord(word), at));
    const sameApp = SAME_APP.exec(text);
    if (sameApp) return next(sameApp[1]);
    const reads = isJavaScript ? null : APPLESCRIPT_READS.exec(text);
    if (reads) return next(reads[3]).flatMap(({ code }) => this.text(code) ?? []).map((source) => this.known(contentOf(`${reads[1] ? '|' : reads[2] ? '$' : ''}${source}`), at));
    const called = isJavaScript ? [] : this.handlersOf(APPLESCRIPT_CALL.exec(text)?.[1] ?? '');
    if (called.length > 0) return this.each(this.returns(called[0]), (value) => this.follow(value, depth + 1));

    const field = isJavaScript ? /^(?<record>.+)\. ?(?<key>[\w$]+)$/s.exec(text) : /^(?<key>\w+) of (?<record>.+)$/s.exec(text);
    if (field?.groups) {
      const { key, record } = field.groups;
      return this.each(next(record), (found) => this.each(this.fields(found), (one) => (one.key === key ? this.follow(one.value, depth + 1) : [])));
    }
    if (!/^(?:[\w$]+|\|[^|]+\|)$/.test(text)) return [];
    return this.each(this.reaching(text, at, depth + 1), (reached) => this.follow(reached, depth + 1));
  }

  /** The values a name can have at a position: the last one set for certain, and any that a branch or loop may set after it. */
  protected reaching(name: string, at: number, depth: number): Value[] {
    if (depth > MAX_DEPTH || (this.steps -= 1) < 0) return [];
    const scope = this.handlerAt(at);
    const caller = scope && !scope.walks ? this.chosen.get(scope) : undefined;
    const found: Assignment[] = [];
    const collect = (from: number, to: number, reader: number, nextRound: boolean): number => {
      let settled = -1;
      for (const assignment of this.assigned.get(this.key(name)) ?? []) {
        if (assignment.at < to || (settled >= 0 && assignment.at !== settled) || (this.steps -= 1) < 0) break;
        if (assignment.at >= from || this.handlerAt(assignment.at) !== scope) continue;
        if (!nextRound && this.isOtherBranch(assignment.at, reader)) continue;
        if (caller !== undefined && assignment.at === scope?.start && assignment.value.at !== caller && assignment.value.at !== scope.start) continue;
        found.push(assignment);
        const block = this.blockAt(assignment.at);
        if (!assignment.adds && !assignment.isLoose && (!block || (block.start <= reader && reader < block.end))) settled = assignment.at;
      }
      return settled;
    };
    const settled = collect(at, scope?.start ?? 0, at, false);
    for (let block = this.blockAt(at); block && block !== scope; block = this.outside(block)) {
      if (block.kind === 'loop' && settled < block.start) collect(block.end, at, block.start, true);
    }
    let outer = settled < 0 && scope ? this.each(caller === undefined ? scope.calls : [caller], (call) => this.reaching(name, call, depth + 1)) : [];
    // A function that is called from elsewhere still knows the names around it.
    if (outer.length === 0 && settled < 0 && scope && this.syntax !== 'applescript') outer = this.reaching(name, scope.start - 1, depth + 1);
    const bases = [...this.each(found.filter(({ adds }) => !adds), (assignment) => this.inRound(assignment, depth)), ...outer];
    const added = found.filter(({ adds }) => adds).sort((a, b) => a.at - b.at).map(({ value }) => value);
    if (added.length === 0) return bases;
    return (bases.length > 0 ? bases : [{ code: '[]', at }]).map((base) => ({ code: '', at, parts: [base, ...added] }));
  }

  /** What a loop gives a name: the item of its round when that is chosen, or else any item. */
  private inRound({ at, value }: Assignment, depth: number): Value[] {
    const block = this.chosen.size > 0 ? this.blockAt(at) : undefined;
    const round = block?.walks && block.start === at ? this.chosen.get(block) : undefined;
    if (round === undefined) return [value];
    const pick = (list: Value): Value[] => (list.item !== 'any' ? [list] : this.each(this.follow({ ...list, item: undefined }, depth + 1), (one) => (
      this.text(one.code) === undefined ? this.pick(one, 'any').slice(round, round + 1) : [one])));
    return value.parts ? this.each(value.parts, pick).map((part) => ({ ...value, parts: [part] })) : pick(value);
  }

  /** What a handler gives back: what it returns, or else what its last statement or its expression gives. */
  protected returns(handler: Handler): Value[] {
    const known = this.returned.get(handler);
    if (known) return known;
    const { block, body } = handler;
    const text = this.code.slice(body, block.end);
    this.steps -= text.length >> 8;
    const isScript = this.syntax === 'applescript';
    const found = isScript || text.startsWith('{') ? [...text.matchAll(isScript ? /\breturn (?=\S)/gi : /\breturn\b ?/g)]
      .map((match) => ({ code: this.expressionAt(body + match.index + match[0].length), at: body + match.index }))
      .filter(({ at }) => this.handlerAt(at) === block) : [{ code: text, at: body }];
    if (found.length === 0) {
      const last = /[;\n{]([^;\n]+)\s?$/.exec(text.slice(-MAX_EXPRESSION_CHARS));
      if (last) found.push({ code: last[1], at: block.end - 1 });
    }
    this.returned.set(handler, found);
    return found;
  }

  private key(name: string): string {
    return this.syntax === 'program' ? name.trim() : name.trim().toLowerCase();
  }

  protected blockAt(at: number): Block | undefined {
    let low = 0;
    let high = this.blocks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.blocks[middle].start <= at) low = middle + 1;
      else high = middle;
    }
    let block: Block | undefined = this.blocks[low - 1];
    while (block && block.end <= at) block = this.outside(block);
    return block;
  }

  protected handlerAt(at: number): Block | undefined {
    let block = this.blockAt(at);
    while (block && block.kind !== 'handler') block = this.outside(block);
    return block;
  }

  protected outside(block: Block): Block | undefined {
    this.steps -= 1;
    return this.steps > 0 ? block.parent : undefined;
  }

  private isOtherBranch(at: number, reader: number): boolean {
    for (let block = this.blockAt(at); block; block = this.outside(block)) {
      for (let other = this.blockAt(reader); block.kind === 'branch' && other; other = this.outside(other)) {
        if (other !== block && other.group === block.group) return true;
      }
    }
    return false;
  }

  private addBlock(kind: Block['kind'], start: number, end: number, group = this.blocks.length + 1): Block {
    const block: Block = { kind, start, end, group, calls: [] };
    this.blocks.push(block);
    return block;
  }

  /** Gives a name a value. The names in `[a, b]` get its items, those in `{app, label: b, c = "x"}` its fields. */
  protected assign(name: string, at: number, value: Value, adds = false): void {
    if (/^[[{]/.test(name)) {
      for (const [index, one] of listed(name.slice(1, closing(name))).entries()) {
        const isList = name.startsWith('[');
        const [target, ...fallback] = split(one, '=');
        const [, key, own = isList ? target.trim() : key] = (isList ? undefined : /^ ?([\w$]+)(?: ?: ?(.+))?/s.exec(target)) ?? [];
        if (!own || !/^[\w$[{]/.test(own)) continue;
        const item = isList ? index : { key };
        this.assign(own.trim(), at, value.code || value.parts || value.list ? { code: '', at: value.at, parts: [value], item } : value);
        if (fallback.length > 0) this.assign(own.trim(), at, { code: fallback.join('='), at });
      }
      return;
    }
    const key = this.key(name);
    const known = this.assigned.get(key);
    if (known) known.push({ at, value, adds });
    else this.assigned.set(key, [{ at, value, adds }]);
  }

  /** `set {a, b} to x`: each name gets the item at its position. */
  private assignItems(names: string, at: number, value: Value): void {
    listed(names).forEach((name, item) => this.assign(name, at, { code: '', at: value.at, parts: [value], item }));
  }

  /** The expression that starts here, up to the end of its statement or of the brackets around it. */
  protected expressionAt(start: number): string {
    return this.code.slice(start, this.ends[Math.min(start, this.code.length)]);
  }

  private addHandler(name: string, block: Block, body: number, params: string[], given: string[]): Handler {
    const handler = { block, body, params: params.map((param) => {
      if (/^[[{]/.test(param)) return { label: undefined, name: param, fallback: param.slice(closing(param) + 1).replace(/^ ?=/, '') };
      const [, label, own = param, fallback = ''] = PARAMETER.exec(param) ?? [];
      return { label, name: own, fallback };
    }) };
    const runsFirst = this.syntax !== 'program' && name.toLowerCase() === 'run';
    for (const param of handler.params) this.assign(param.name, block.start, { code: '', at: block.start }); // Hides an outer value of that name.
    if (runsFirst) block.calls.push(this.code.length);
    else if (name) this.handlers.set(this.key(name), [...this.handlers.get(this.key(name))?.slice(1 - MAX_JOINED) ?? [], handler]);
    if (runsFirst && params.length === 1) this.assign(params[0], block.start, { code: `{${given.join(',')}}`, at: block.start });
    return handler;
  }

  /** The functions that a call by this name can start. It stands at this position, or its owner is known. */
  protected handlersOf(called: string, at = 0, owner?: string): Handler[] {
    const all = this.handlers.get(this.key(this.callees?.nameOf(called) ?? called)) ?? [];
    if (all.length < 2 || !this.callees) return all.slice(-1);
    const starts = this.callees.pick(owner ?? (this.code[at - 1] === '.' ? this.ownerAt(at - 1) : ''), at, all.map(({ block }) => block.start));
    return all.filter(({ block }) => starts.includes(block.start));
  }

  /** Every call gives a handler's parameters the arguments at their positions, or the ones that carry their names. */
  private readCalls(): void {
    for (const match of this.handlers.size > 0 ? this.code.matchAll(/(?<![\w$])([\w$]+) ?\(/g) : []) {
      if (!this.handlers.has(this.key(this.callees?.nameOf(match[1]) ?? match[1]))) continue;
      const open = match.index + match[0].length - 1;
      const close = this.closeOf(open);
      const isDefinition = /(?:^|\n) ?(?:on|to) $|\bfunction $/i.test(this.code.slice(Math.max(0, match.index - 12), match.index));
      if (close === undefined || isDefinition) continue;
      const args = listed(this.code.slice(open + 1, Math.min(close, open + MAX_EXPRESSION_CHARS)));
      const placed = this.syntax === 'program' ? args.filter((arg) => !LABEL.test(arg)) : args;
      for (const { block, params } of this.handlersOf(match[1], match.index)) {
        block.calls.push(match.index);
        params.forEach(({ label, name, fallback }, index) => {
          const named = placed.length === args.length ? undefined : args.find((arg) => {
            const given = LABEL.exec(arg)?.[1];
            return given !== undefined && (given === label || given === name);
          });
          this.assign(name, block.start, { code: named?.slice(named.indexOf(':') + 1) ?? placed[index] ?? fallback, at: match.index });
        });
      }
    }
    for (const { block, params } of this.syntax === 'program' ? [...this.handlers.values()].flat() : []) {
      if (block.calls.length > 0) continue;
      block.calls.push(this.code.length); // Defined but not called here: it was written to be called.
      for (const { name, fallback } of params) this.assign(name, block.start, { code: fallback, at: this.code.length });
    }
  }

  private readAppleScript(given: string[]): void {
    const { code } = this;
    const open: Array<Block | undefined> = [];
    let at = 0;
    for (const line of code.split('\n')) {
      const close = () => {
        const block = open.pop();
        if (block) block.end = at;
        return block;
      };
      const handler = APPLESCRIPT_HANDLER.exec(line);
      const lastTell = line.replace(/\([^()]*\)/g, '').split(/\btell\b/i);
      if (/^ ?end\b/i.test(line)) close();
      else if (/^ ?else\b/i.test(line)) open.push(this.addBlock('branch', at, code.length, close()?.group));
      else if (/^ ?on error\b/i.test(line)) {
        close();
        open.push(this.addBlock('branch', at, code.length));
      } else if (handler) {
        const block = this.addBlock('handler', at, code.length);
        open.push(block);
        const [, name, args, words, word] = handler;
        const params = listed(args ?? words ?? word ?? '');
        this.addHandler(name, block, block.start, params, given);
        if (words !== undefined) params.forEach((param, index) => this.assign(param, block.start, { code: given[index] ?? '', at }));
      } else if (/^ ?repeat\b/i.test(line)) open.push(this.addBlock('loop', at, code.length));
      else if (/^ ?if\b.* then ?$/i.test(line)) open.push(this.addBlock('branch', at, code.length));
      else if (/^ ?if\b.* then /i.test(line)) this.addBlock('branch', at, at + line.length);
      else if (/^ ?(?:try|script|with|considering|ignoring|using terms from)\b/i.test(line)
        || (/^ ?tell\b/i.test(line) && !/ to /i.test(lastTell.at(-1) ?? ''))) open.push(undefined);
      at += line.length + 1;
    }
    for (const match of code.matchAll(APPLESCRIPT_SET)) {
      const value = { code: this.expressionAt(match.index + match[0].length), at: match.index };
      if (match[1]) this.assign(match[1], match.index, value);
      else this.assignItems(match[2], match.index, value);
    }
    for (const match of code.matchAll(APPLESCRIPT_PROPERTY)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index });
    for (const match of code.matchAll(APPLESCRIPT_COPY)) this.assign(match[2], match.index, { code: match[1], at: match.index });
    for (const match of code.matchAll(APPLESCRIPT_WALK)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index, item: 'any' });
  }

  private readJavaScript(given: string[]): void {
    const { code } = this;
    const bodyEnd = (start: number) => {
      return code[start] === '{' ? this.closeOf(start) ?? code.length : start + this.expressionAt(start).length;
    };
    for (const match of code.matchAll(JAVASCRIPT_FUNCTION)) {
      const [whole, ownName, args, arrowArgs, arrowArg] = match;
      const before = code.slice(Math.max(0, match.index - CONTEXT_CHARS), match.index);
      const body = match.index + whole.length;
      const block = this.addBlock('handler', match.index, bodyEnd(body));
      const params = listed(args ?? arrowArgs ?? arrowArg ?? '');
      const name = ownName || (/([\w$]+) ?=\s?$/.exec(before)?.[1] ?? '');
      const handler = this.addHandler(name, block, body, params, given);
      if (name) continue;
      if (/\bmap ?\($/i.test(before) || /flat_?map ?\($/i.test(before)) {
        this.mappers.set(code.slice(match.index, Math.min(code[body] === '{' ? block.end + 1 : block.end, match.index + MAX_EXPRESSION_CHARS)).trim(), handler);
      }
      block.calls.push(match.index - 1); // Written where it is used.
      const walked = WALKS_LIST.exec(before);
      if (walked && params[0]) {
        const end = match.index - walked[0].length;
        const item: Value = { code: this.ownerAt(end), at: match.index - 1, item: 'any' };
        block.walks = item;
        this.assign(params[0], block.start, item);
      }
    }
    const branches = new Map<number, number>();
    const loops = new Map<number, Block>();
    for (const match of code.matchAll(JAVASCRIPT_CONTROL)) {
      const head = match.index + match[0].length;
      const close = match[1] ? this.closeOf(head - 1) ?? head : head - 1;
      const start = /\s/.test(code[close + 1] ?? '') ? close + 2 : close + 1;
      const follows = /\belse $/.test(code.slice(Math.max(0, match.index - 5), match.index)) ? match.index - 5 : match.index;
      const group = !match[1] || match[1] === 'if' ? branches.get(follows - 1) ?? branches.get(follows - 2) : undefined;
      const isLoop = match[1] === 'for' || match[1] === 'while';
      const block = this.addBlock(isLoop ? 'loop' : 'branch', match.index, bodyEnd(start), group);
      if (isLoop) loops.set(match.index, block);
      else branches.set(block.end, block.group);
    }
    const valueAfter = (match: RegExpExecArray): Value => ({ code: this.expressionAt(match.index + match[0].length), at: match.index });
    for (const match of code.matchAll(JAVASCRIPT_SET)) this.assign(match[1], match.index, valueAfter(match));
    for (const match of code.matchAll(JAVASCRIPT_ADD)) {
      const value = valueAfter(match);
      // `push(a, b)` adds the items, `extend(list)` what is in the list.
      const items = match[2] && match[2] !== 'extend' ? `[${value.code.slice(1, closing(value.code))}]` : value.code;
      this.assign(match[1], match.index, { ...value, code: items }, true);
    }
    for (const match of code.matchAll(JAVASCRIPT_WALK)) {
      const item: Value = { ...valueAfter(match), item: 'any' };
      const loop = loops.get(match.index);
      if (loop) loop.walks = item;
      this.assign(match[1], match.index, item);
    }
  }
}
