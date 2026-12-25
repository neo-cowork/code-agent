// Finds the classes of a converted program, and the objects that have functions of their own. In a method `self_app` is a
// field of the class or object around it, so what that one sets counts there, and what another one sets does not.
import type { Value } from './scriptValues';

interface Field { name: string; /** Where its name stands. */ at: number; from: number; to: number }
interface Shape {
  start: number;
  /** A class; an object has no name. */
  name?: string;
  bases: string[];
  fields: Field[];
  /** The fields are what its constructor takes: `@dataclass`. */
  isData: boolean;
  hasConstructor: boolean;
}

const CLASS = /\bclass ([\w$]+)(?:<[^{}\n]{0,200}>)?(?: ?extends ([\w$., ]{1,200}))?[^{}\n;]{0,200}\{/g;
const CLASS_FIELD = /^\s*(?:(?:static|public|private|protected|readonly|declare|override|accessor) )*([\w$]+)[?!]?(?: ?:(?!:)[^=\n]{1,200})?(?: ?=(?![=>]) ?|\s*$)/;
const RECORD_FIELD = /^\s*("\d+"|[\w$]+)\s*(?::(?!:) ?|$)/;
const DATA_CLASS = /@(?:\w+\.)?dataclass\b[^\n]*\n(?:@[^\n]*\n)*$/;
const DATA_BASE = /^(?:NamedTuple|BaseModel)$/;
/** An object stands where a value does, and a block does not. */
const BEFORE_OBJECT = /(?:[=(,:[?|&]|\b(?:return|default))\s*$/;
const MADE = /(?<![\w$.])([\w$]+) ?= ?(?:([\w$]+) ?\(|\{)/g;
export const SELF = /^(?:this|self|cls)$/;
const CONTEXT_CHARS = 200;
const HEAD_CHARS = 500;
const MAX_BASES = 20;
const MAX_CALLS = 200;

export class ProgramObjects {
  private readonly shapes: Shape[] = [];
  private readonly classes = new Map<string, number>();
  /** The classes and objects that a name can stand for. */
  private readonly made = new Map<string, Set<number>>();
  /** The class whose constructor makes a class that has none. */
  private readonly makers = new Map<string, string>();
  /** The class or object that each position is in, or -1. */
  private readonly around: Int32Array;
  private readonly families: number[] = [];
  /** Classes that something is made of, or read from, other than by those that take over from them. */
  private readonly used = new Set<number>();
  /** Where the arguments start for each call of a class. */
  private readonly calls = new Map<number, number[]>();
  private readonly members = new Map<number, number[]>();

  constructor(private readonly code: string) {
    this.around = new Int32Array(code.length + 1).fill(-1);
    if (!/\b(?:class|function)\b/.test(code)) return;
    const opens = new Map<number, Shape>();
    for (const { 0: head, 1: name, 2: bases = '', index } of code.matchAll(CLASS)) {
      const start = index + head.length - 1;
      const names = bases.split(',').map((base) => /[\w$]+(?= ?$)/.exec(base)?.[0] ?? '').filter((base) => base && base !== name);
      opens.set(start, { start, name, bases: names, fields: [], hasConstructor: false,
        isData: names.some((base) => DATA_BASE.test(base)) || DATA_CLASS.test(code.slice(Math.max(0, index - CONTEXT_CHARS), index)) });
    }
    const around: number[] = [];
    for (const { index } of code.matchAll(/\bfunction\b|[{}]/g)) {
      if (code[index] === '{') around.push(index);
      else if (code[index] === '}') around.pop();
      else {
        const start = around.at(-1);
        if (start === undefined || opens.has(start) || !BEFORE_OBJECT.test(code.slice(Math.max(0, start - 10), start))) continue;
        opens.set(start, { start, bases: [], fields: [], isData: false, hasConstructor: false });
      }
    }
    this.readShapes(opens);
    const starts = new Map([...this.shapes.entries()].map(([index, { start }]) => [start, index]));
    for (const { 0: whole, 1: name, 2: made, index } of code.matchAll(MADE)) {
      const shape = made ? this.classes.get(made) : starts.get(index + whole.length - 1);
      if (shape !== undefined) this.made.set(name, (this.made.get(name) ?? new Set()).add(shape));
    }
    for (const [name, index] of this.classes) {
      const from = this.chain(index).find((one) => this.shapes[one].hasConstructor);
      this.makers.set(name, this.shapes[from ?? index].name ?? name);
    }
    for (const index of this.shapes.keys()) this.families.push(index);
    for (const [index, { bases }] of this.shapes.entries()) {
      for (const base of bases) if (this.classes.has(base)) this.families[this.family(index)] = this.family(this.classes.get(base) ?? index);
    }
    for (const index of this.shapes.keys()) {
      const known = this.members.get(this.family(index));
      if (known) known.push(index);
      else this.members.set(this.family(index), [index]);
    }
    if (this.classes.size > 0) this.readUses();
  }

  private readUses(): void {
    const { code } = this;
    for (const { 0: name, 1: bracket, index: at } of code.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*(?![\w$])( ?\()?/g)) {
      const own = this.classes.get(bracket ? name.slice(0, -bracket.length) : name);
      if (own === undefined || /\b(?:class|function|extends)[\w$., ]* $/.test(code.slice(Math.max(0, at - CONTEXT_CHARS), at))) continue;
      if (this.family(this.at(at)) !== this.family(own)) this.used.add(own);
      const calls = this.calls.get(own) ?? [];
      if (bracket) this.calls.set(own, [...calls, at + name.length - 1].slice(-MAX_CALLS));
    }
  }

  /** Goes through the code once and notes for each position where it is, and what each class or object sets itself. */
  private readShapes(opens: ReadonlyMap<number, Shape>): void {
    const { code } = this;
    const open: Array<{ at: number; index: number; own?: Shape; from: number }> = [];
    for (let at = 0; at < code.length; at += 1) {
      const top = open.at(-1);
      this.around[at] = top?.index ?? -1;
      const character = code[at];
      if ('([{'.includes(character)) {
        const own = character === '{' ? opens.get(at) : undefined;
        if (own) {
          this.shapes.push(own);
          if (own.name) this.classes.set(own.name, this.shapes.length - 1);
        }
        open.push({ at, index: own ? this.shapes.length - 1 : top?.index ?? -1, own, from: at + 1 });
      } else if (')]}'.includes(character)) {
        if (top?.own) this.readField(top.own, top.from, at);
        open.pop();
        const next = open.at(-1);
        // A function ends with its bracket, a value goes on.
        if (character === '}' && top && next?.own && this.readFunction(next.own, next.from, top.at)) next.from = at + 1;
      } else if (top?.own && (top.own.name ? character === ';' || character === '\n' : character === ',')) {
        this.readField(top.own, top.from, at);
        top.from = at + 1;
      }
    }
  }

  private readField(shape: Shape, from: number, to: number): void {
    const text = this.code.slice(from, Math.min(to, from + HEAD_CHARS));
    const found = (shape.name ? CLASS_FIELD : RECORD_FIELD).exec(text);
    if (!found) return;
    const at = from + found[0].indexOf(found[1]);
    // `{ app }` is short for `{ app: app }`.
    const start = !shape.name && !found[0].includes(':') ? at : from + found[0].length;
    shape.fields.push({ name: found[1], at, from: start, to });
  }

  private readFunction(shape: Shape, from: number, to: number): boolean {
    const [, name] = /^\s*(?:(?:static|get) )*function ([\w$]*)/.exec(this.code.slice(from, Math.min(to, from + HEAD_CHARS))) ?? [];
    if (name && name === shape.name) shape.hasConstructor = true;
    return name !== undefined;
  }

  /** The class or object around a position. */
  at(position: number): number {
    return this.around[Math.min(position, this.around.length - 1)] ?? -1;
  }

  classNamed(name: string): number | undefined {
    return this.classes.get(name);
  }

  /** A name is a class, or something that was made of one, or an object. */
  madeBy(name: string): number[] {
    const own = this.classes.get(name);
    return own === undefined ? [...this.made.get(name) ?? []] : [own];
  }

  nameOf(called: string): string {
    return this.makers.get(called) ?? called;
  }

  pick(owner: string, at: number, starts: number[]): number[] {
    const [first = ''] = /^[\w$]+/.exec(owner) ?? [];
    const isSelf = SELF.test(first) && !owner.includes('.');
    const isAbove = first === 'super';
    if (!first) {
      const plain = starts.filter((start) => this.at(start) < 0);
      return plain.length > 0 ? plain : starts;
    }
    const meant = (isSelf || isAbove ? [this.at(at)] : this.madeBy(first)).flatMap((shape) => {
      // What a class calls on itself can come from one that takes over from it.
      if (isSelf) return starts.filter((start) => this.family(this.at(start)) === this.family(shape));
      return this.chain(shape).slice(isAbove ? 1 : 0).map((one) => starts.filter((start) => this.at(start) === one)).find((own) => own.length > 0) ?? [];
    });
    return meant.length > 0 ? meant : starts;
  }

  /** A class, then those it takes over from, the nearest first. */
  chain(index: number): number[] {
    const found = new Set([index]);
    for (const one of found) for (const base of found.size < MAX_BASES ? this.shapes[one]?.bases ?? [] : []) found.add(this.classes.get(base) ?? index);
    return [...found];
  }

  /** Classes that take over from each other share what is set on `self`. The number is the same for all of them. */
  family(index: number): number {
    let root = index;
    while (root >= 0 && this.families[root] !== root) root = this.families[root] = this.families[this.families[root]];
    return root;
  }

  /** The classes of a family that something is made of, or all of them when nothing is; or the one object. */
  relatives(index: number): number[] {
    const all = this.members.get(this.family(index)) ?? [];
    const used = all.filter((one) => this.used.has(one));
    return used.length > 0 ? used : all;
  }

  /** Where the arguments start for each call that makes something of a class. */
  callsOf(index: number): number[] {
    return this.calls.get(index) ?? [];
  }

  isData(index: number): boolean {
    return this.chain(index).some((one) => this.shapes[one].isData);
  }

  name(index: number): string | undefined {
    return this.shapes[index]?.name;
  }

  /** The names a constructor made of the fields takes, in their order. */
  fieldNames(index: number): string[] {
    return [...new Set(this.chain(index).reverse().flatMap((one) => this.shapes[one].fields.map(({ name }) => name)))];
  }

  /** What a class or object itself sets a field to. Before a position it is what the class has set until there. */
  field(index: number, name: string, before = Infinity): Value | undefined {
    const found = this.shapes[index]?.fields.filter((field) => field.name === name && field.at < before && field.to > field.from).at(-1);
    return found && { code: this.code.slice(found.from, found.to).trim(), at: found.from };
  }

  /** Where the names of all fields of classes stand. Nothing outside the class sees them without it. */
  *classFields(): Generator<{ name: string; at: number }> {
    for (const { name, fields } of this.shapes) if (name) yield* fields;
  }
}
