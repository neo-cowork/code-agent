// Reads AppleScript, or its JavaScript form, far enough to say which apps it addresses and what else it runs.
// A name is followed to the values that can reach it. What the text does not settle is unknown and never reported.

interface ScriptReading {
  /** Names, paths or bundle ids of the apps and processes the script addresses. */
  apps: string[];
  /** Scripts it runs from text. */
  scripts: string[];
  shellCommands: string[];
}

/** Code that may not run, may run again, or runs when it is called. Everything else runs once, in order. */
interface Block {
  start: number;
  end: number;
  kind: 'branch' | 'loop' | 'handler';
  /** Branches of one `if` share a group; only one of them runs. */
  group: number;
  parent?: Block;
  calls: number[];
}
/** An expression, where it is evaluated, and which item of the list it gives is meant. */
interface Value { code: string; at: number; item?: number | 'any' }
interface Assignment { at: number; value: Value }
interface Handler { block: Block; params: string[] }

// An unclosed string or comment runs to the end, so no part of the text is scanned twice.
const APPLESCRIPT_TOKEN = /\(\*[\s\S]*?(?:\*\)|$)|--[^\n]*|#[^\n]*|"((?:\\[\s\S]|[^"\\])*)(?:"|\\?$)/g;
const JAVASCRIPT_TOKEN = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"((?:\\[\s\S]|[^"\\])*)(?:"|\\?$)|'((?:\\[\s\S]|[^'\\])*)(?:'|\\?$)|`((?:\\[\s\S]|[^`\\])*)(?:`|\\?$)/g;

// The patterns below read text whose strings became `"0"`, `"1"` ... and whose gaps became one space or line end.
const APPLESCRIPT = {
  address: /(?:\bapp(?:lication)?(?: id)?|(?:\b(?:tell|of|in)|'s) (?:app(?:lication)? )?process|\btell \(? ?(?:the )?(?:\w+ )?(?:app(?:lication)? )?process(?:es)? whose [\w ]{1,30}? ?(?:\bis(?: equal to)?|\bequals|\bcontains|=))(?=[\s("|])\s?/gi,
  runsScript: /\brun script /gi,
  runsShell: /\bdo shell script /gi,
};
const JAVASCRIPT = {
  address: /\bApplication ?(?=\()|\b(?:applicationP|p)rocesses ?(?:\. ?(?:byName|whose) ?(?=\()|(?=\[))/g,
  runsScript: /\b(?:eval|runScript) ?(?=\()/g,
  runsShell: /\bdoShellScript ?(?=\()/g,
};
const OPERAND = /"\d+"|[\w$]+|\|[^|\n]{1,120}\|/y;
const JOINED_OPERAND = / ?& ?(?:quoted form of )?/y;
// Answered without sending the app an event: `id of app "Mail"`, `application "Mail" is running`, `.running()`.
const QUESTION_BEFORE = /\b(?:id|name|version|running|frontmost)\s+of\s+\(?\s*$|\bpath\s+to\s+\(?\s*$/i;
const QUESTION_AFTER = /^\s*is\s+(?:not\s+)?running\b|^\s*\)?\s*\.\s*(?:(?:running|id|name|version)\s*\(|length\b)/i;
const CONTEXT_CHARS = 120;

const NAME = '(\\w+|\\|[^|\\n]{1,120}\\|)';
const APPLESCRIPT_SET = new RegExp(`\\bset (?:${NAME}|\\{([^}\\n]{0,200})\\}) to `, 'gi');
const APPLESCRIPT_PROPERTY = new RegExp(`\\bproperty ${NAME} ?: ?`, 'gi');
const APPLESCRIPT_COPY = new RegExp(`\\bcopy ([^\\n]{1,200}?) to ${NAME}`, 'gi');
const APPLESCRIPT_WALK = /\brepeat with (\w+) in /gi;
const APPLESCRIPT_HANDLER = /^ ?(?:on|to) (\w+) ?(?:\(([^)]*)\)|\{([^}]*)\}|(\w+))? ?$/i;
const JAVASCRIPT_SET = /(?<![\w.$])([\w$]+) ?=(?![=>])\s?/g;
const JAVASCRIPT_WALK = /\bfor ?\((?:(?:const|let|var) )?([\w$]+) of /g;
const JAVASCRIPT_FUNCTION = /\bfunction\b ?([\w$]*) ?\(([^()]{0,400})\)\s?(?=\{)|(?:\(([^()]{0,400})\)|(?<![\w$])([\w$]+)) ?=>\s?/g;
const JAVASCRIPT_CONTROL = /\b(?:(if|for|while|switch|catch) ?\(|else\b\s?(?!if\b))/g;
const WALKS_LIST = /\. ?(?:forEach|map|flatMap|filter|some|every|find) ?\($/;

const ITEM = /^(?:text )?item (-?\w+) of (.+)$/is;
const NAMED_ITEM = /^(first|second|third|last|some) item of (.+)$/is;
const NAMED_ITEMS: Readonly<Record<string, number>> = { first: 0, second: 1, third: 2, last: -1 };
const SAME_APP = /^(?:(?:path to|(?:id|name) of) app(?:lication)?(?: id)?|POSIX path of|contents of) ?(.+)$/is;

const MAX_DEPTH = 40;
/** Work spent on following values in one script. After that the rest stays unknown; apps written out are still found. */
const MAX_STEPS = 50_000;
const MAX_JOINED = 20;
const MAX_EXPRESSION_CHARS = 1_000;

export const isQuestion = (text: string, start: number, end: number): boolean =>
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

/** The strings of a program in a language with C-like quotes. */
export const programStrings = (text: string): string[] => liftStrings(text, JAVASCRIPT_TOKEN).strings;

/** Splits at separators outside any brackets. */
function split(text: string, separators: string): string[] {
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

const isInBrackets = (text: string): boolean => {
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    else if (text[at] === ')' && (depth -= 1) === 0) return at === text.length - 1;
    if (depth === 0) return false;
  }
  return false;
};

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

const members = (list: string): string[] => (/^[[{]/.test(list) ? split(list.slice(1, -1), ',').map((member) => member.trim()) : []);

class ScriptValues {
  private readonly pairs = new Map<number, number>();
  private readonly blocks: Block[] = [];
  private readonly handlers = new Map<string, Handler>();
  private readonly assigned = new Map<string, Assignment[]>();
  private steps = MAX_STEPS;

  constructor(private readonly code: string, private readonly strings: string[], private readonly javascript: boolean, given: string[]) {
    const open: number[] = [];
    for (let at = 0; at < code.length; at += 1) {
      if ('([{'.includes(code[at])) open.push(at);
      else if (')]}'.includes(code[at])) {
        const start = open.pop();
        if (start !== undefined) this.pairs.set(start, at).set(at, start);
      }
    }
    const words = given.map((word) => `"${strings.push(word) - 1}"`);
    if (javascript) this.readJavaScript(words);
    else this.readAppleScript(words);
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
      const close = this.pairs.get(end);
      OPERAND.lastIndex = end;
      end = close !== undefined && close > end ? close + 1 : end + (OPERAND.exec(this.code)?.[0].length ?? 0);
      JOINED_OPERAND.lastIndex = end;
      const link = joined && end - start < MAX_EXPRESSION_CHARS ? JOINED_OPERAND.exec(this.code)?.[0].length ?? 0 : 0;
      if (link === 0) return this.code.slice(start, end);
      end += link;
    }
  }

  resolve(code: string, at: number): string[] {
    return this.follow({ code, at }).flatMap((value) => this.text(value.code) ?? []);
  }

  /** `flatMap` that ends when the work for this script is spent. */
  private each<T>(list: readonly T[], values: (item: T) => Value[]): Value[] {
    const found: Value[] = [];
    for (const item of list) {
      if (this.steps <= 0) break;
      for (const value of values(item)) found.push(value);
    }
    return found;
  }

  private known(text: string, at: number): Value {
    return { code: `"${this.strings.push(text) - 1}"`, at };
  }

  private text(code: string): string | undefined {
    const literal = /^"(\d+)"$/.exec(code);
    return literal ? this.strings[Number(literal[1])] : undefined;
  }

  /** Follows names, items and fields until a string, list or record is left. Gives nothing for what stays unknown. */
  private follow(value: Value, depth = 0): Value[] {
    const { at, item } = value;
    const text = unwrap(value.code);
    if (item === undefined && this.text(text) !== undefined) return [{ code: text, at }];
    if (depth > MAX_DEPTH || (this.steps -= 1) < 0) return [];
    const next = (code: string, pick?: Value['item']) => this.follow({ code, at, item: pick }, depth + 1);
    if (item !== undefined) {
      return this.each(next(text), (list) => {
        const all = members(list.code);
        const picked = item === 'any' ? all : all.slice(item).slice(0, 1);
        return this.each(picked, (code) => this.follow({ code, at: list.at }, depth + 1));
      });
    }
    if (/^[[{]/.test(text)) return [{ code: text, at }];

    const parts = split(text, this.javascript ? '+' : '&');
    if (parts.length > 1) {
      let joined = [''];
      for (const part of parts) {
        const ends = next(part).flatMap(({ code }) => this.text(code) ?? []);
        joined = joined.flatMap((head) => ends.map((end) => head + end)).slice(0, MAX_JOINED);
      }
      return joined.map((whole) => this.known(whole, at));
    }
    const choice = this.javascript ? split(text, '?:') : [];
    if (choice.length === 3) return [...next(choice[1]), ...next(choice[2])];

    const position = (word: string) => (/^-?\d+$/.test(word) ? Number(word) : undefined);
    const listItem = ITEM.exec(text);
    if (listItem) {
      const index = position(listItem[1]);
      return next(listItem[2], index === undefined ? 'any' : index > 0 ? index - 1 : index);
    }
    const namedItem = NAMED_ITEM.exec(text);
    if (namedItem) return next(namedItem[2], NAMED_ITEMS[namedItem[1].toLowerCase()] ?? 'any');
    const indexed = this.javascript ? /^(.+)\[(-?\w+)\]$/s.exec(text) : null;
    if (indexed) return next(indexed[1], position(indexed[2]) ?? 'any');
    const quoted = /^quoted form of (.+)$/is.exec(text);
    if (quoted) return next(quoted[1]).flatMap(({ code }) => this.text(code) ?? []).map((word) => this.known(`'${word.replaceAll("'", "'\\''")}'`, at));
    const sameApp = SAME_APP.exec(text);
    if (sameApp) return next(sameApp[1]);

    const field = this.javascript ? /^(?<record>.+)\. ?(?<key>[\w$]+)$/s.exec(text) : /^(?<key>\w+) of (?<record>.+)$/s.exec(text);
    if (field?.groups) {
      const { key, record } = field.groups;
      return this.each(next(record), ({ code, at: recordAt }) => this.each(members(code), (member) => {
        const [name, ...rest] = member.split(':');
        return rest.length > 0 && name.trim() === key ? this.follow({ code: rest.join(':'), at: recordAt }, depth + 1) : [];
      }));
    }
    if (!/^(?:[\w$]+|\|[^|]+\|)$/.test(text)) return [];
    return this.each(this.reaching(text.toLowerCase(), at, depth + 1), (reached) => this.follow(reached, depth + 1));
  }

  /** The values a name can have at a position: the last one set for certain, and any that a branch or loop may set after it. */
  private reaching(name: string, at: number, depth: number): Value[] {
    if (depth > MAX_DEPTH || (this.steps -= 1) < 0) return [];
    const scope = this.handlerAt(at);
    const found: Value[] = [];
    const collect = (from: number, to: number, reader: number, nextRound: boolean): number => {
      let settled = -1;
      for (const assignment of this.assigned.get(name) ?? []) {
        if (assignment.at < to || (settled >= 0 && assignment.at !== settled) || (this.steps -= 1) < 0) break;
        if (assignment.at >= from || this.handlerAt(assignment.at) !== scope) continue;
        if (!nextRound && this.isOtherBranch(assignment.at, reader)) continue;
        found.push(assignment.value);
        const block = this.blockAt(assignment.at);
        if (!block || (block.start <= reader && reader < block.end)) settled = assignment.at;
      }
      return settled;
    };
    const settled = collect(at, scope?.start ?? 0, at, false);
    for (let block = this.blockAt(at); block && block !== scope; block = this.outside(block)) {
      if (block.kind === 'loop' && settled < block.start) collect(block.end, at, block.start, true);
    }
    return settled >= 0 || !scope ? found : [...found, ...this.each(scope.calls, (call) => this.reaching(name, call, depth + 1))];
  }

  private blockAt(at: number): Block | undefined {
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

  private handlerAt(at: number): Block | undefined {
    let block = this.blockAt(at);
    while (block && block.kind !== 'handler') block = this.outside(block);
    return block;
  }

  private outside(block: Block): Block | undefined {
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

  private assign(name: string, at: number, value: Value): void {
    const key = name.trim().toLowerCase();
    const known = this.assigned.get(key);
    if (known) known.push({ at, value });
    else this.assigned.set(key, [{ at, value }]);
  }

  /** The expression that starts here, up to the end of its statement or of the brackets around it. */
  private expressionAt(start: number): string {
    let at = start;
    for (const limit = start + MAX_EXPRESSION_CHARS; at < this.code.length && at < limit; at += 1) {
      const close = this.pairs.get(at);
      if (close !== undefined && close > at) at = close;
      else if ('\n;,)]}'.includes(this.code[at])) break;
    }
    return this.code.slice(start, at);
  }

  private addHandler(name: string, block: Block, params: string[], given: string[]): void {
    for (const param of params) this.assign(param, block.start, { code: '', at: block.start }); // Hides an outer value of that name.
    if (name.toLowerCase() === 'run') block.calls.push(this.code.length);
    else if (name) this.handlers.set(name.toLowerCase(), { block, params });
    if (name.toLowerCase() === 'run' && params.length === 1) this.assign(params[0], block.start, { code: `{${given.join(',')}}`, at: block.start });
  }

  /** Every call gives a handler's parameters the arguments at their positions. */
  private readCalls(): void {
    for (const match of this.handlers.size > 0 ? this.code.matchAll(/([\w$]+) ?\(/g) : []) {
      const handler = this.handlers.get(match[1].toLowerCase());
      const open = match.index + match[0].length - 1;
      const close = this.pairs.get(open);
      const isDefinition = /(?:^|\n) ?(?:on|to) $|\bfunction $/i.test(this.code.slice(Math.max(0, match.index - 12), match.index));
      if (!handler || close === undefined || isDefinition) continue;
      handler.block.calls.push(match.index);
      const args = split(this.code.slice(open + 1, close), ',');
      handler.params.forEach((param, index) => this.assign(param, handler.block.start, { code: args[index] ?? '', at: match.index }));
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
        const params = split(args ?? words ?? word ?? '', ',').map((param) => param.trim()).filter(Boolean);
        this.addHandler(name, block, params, given);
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
      else split(match[2], ',').forEach((name, item) => this.assign(name, match.index, { ...value, item }));
    }
    for (const match of code.matchAll(APPLESCRIPT_PROPERTY)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index });
    for (const match of code.matchAll(APPLESCRIPT_COPY)) this.assign(match[2], match.index, { code: match[1], at: match.index });
    for (const match of code.matchAll(APPLESCRIPT_WALK)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index, item: 'any' });
  }

  private readJavaScript(given: string[]): void {
    const { code } = this;
    const bodyEnd = (start: number) => {
      const close = this.pairs.get(start);
      return code[start] === '{' ? close ?? code.length : start + this.expressionAt(start).length;
    };
    for (const match of code.matchAll(JAVASCRIPT_FUNCTION)) {
      const [whole, ownName, args, arrowArgs, arrowArg] = match;
      const before = code.slice(Math.max(0, match.index - CONTEXT_CHARS), match.index);
      const block = this.addBlock('handler', match.index, bodyEnd(match.index + whole.length));
      const params = split(args ?? arrowArgs ?? arrowArg ?? '', ',').map((param) => param.trim()).filter(Boolean);
      const name = ownName || (/([\w$]+) ?=\s?$/.exec(before)?.[1] ?? '');
      this.addHandler(name, block, params, given);
      if (name) continue;
      block.calls.push(match.index - 1); // Written where it is used.
      const walked = WALKS_LIST.exec(before);
      if (walked && params[0]) {
        const end = match.index - walked[0].length;
        const start = this.pairs.get(end - 1) ?? end - (/[\w$]+$/.exec(code.slice(Math.max(0, end - CONTEXT_CHARS), end))?.[0].length ?? 0);
        this.assign(params[0], block.start, { code: code.slice(start, end), at: match.index - 1, item: 'any' });
      }
    }
    const branches = new Map<number, number>();
    for (const match of code.matchAll(JAVASCRIPT_CONTROL)) {
      const head = match.index + match[0].length;
      const close = match[1] ? this.pairs.get(head - 1) ?? head : head - 1;
      const start = /\s/.test(code[close + 1] ?? '') ? close + 2 : close + 1;
      const follows = /\belse $/.test(code.slice(Math.max(0, match.index - 5), match.index)) ? match.index - 5 : match.index;
      const group = !match[1] || match[1] === 'if' ? branches.get(follows - 1) ?? branches.get(follows - 2) : undefined;
      const isLoop = match[1] === 'for' || match[1] === 'while';
      const block = this.addBlock(isLoop ? 'loop' : 'branch', match.index, bodyEnd(start), group);
      if (!isLoop) branches.set(block.end, block.group);
    }
    for (const match of code.matchAll(JAVASCRIPT_SET)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index });
    for (const match of code.matchAll(JAVASCRIPT_WALK)) this.assign(match[1], match.index, { code: this.expressionAt(match.index + match[0].length), at: match.index, item: 'any' });
  }
}

/** `given` are the words handed to the script when it starts. */
export function readScript(text: string, javascript: boolean, given: string[]): ScriptReading {
  const { code, strings } = liftStrings(text, javascript ? JAVASCRIPT_TOKEN : APPLESCRIPT_TOKEN);
  const syntax = javascript ? JAVASCRIPT : APPLESCRIPT;
  const values = new ScriptValues(code, strings, javascript, given);
  const after = (pattern: RegExp, isAddress: boolean) => [...code.matchAll(pattern)].flatMap((match) => {
    const start = match.index + match[0].length;
    const operand = values.operandAt(start, !isAddress);
    return isAddress && isQuestion(code, match.index, start + operand.length) ? [] : values.resolve(operand, start);
  });
  return { apps: after(syntax.address, true), scripts: after(syntax.runsScript, false), shellCommands: after(syntax.runsShell, false) };
}
