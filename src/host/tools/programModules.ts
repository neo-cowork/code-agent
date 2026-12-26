// Puts a program together with the files of its own that it loads. A function of such a file counts only when something
// uses it, and what the file does when it is started itself is left out.
import type { ProgramCode, ProgramLanguage } from './programSyntax';

/** A converted program with the texts its `"0"`, `"1"` ... stand for. */
interface Program extends ProgramCode { strings: string[] }
interface Module { program: Program; folder: string }
/** Gives the file that a name stands for, seen from this folder; `undefined` when it is a package or cannot be read. */
type LoadModule = (name: string, folder: string) => (Module & { file: string }) | undefined;

const MAX_MODULES = 20;
const WORD = /[A-Za-z_$][\w$]*/g;
const PYTHON_IMPORT = /(?:^|(?<=[\n;{] ?))(?:from ([\w.]+) )?import ([^\n;]+)/g;
const SCRIPT_IMPORT = /(?:^|(?<=[\n;{}] ?))(import|export) ?([^\n;"=()]{0,1000}?) ?(?:\bfrom )?"(\d+)"/g;
const SCRIPT_REQUIRE = /(?:\b(?:const|let|var) )?(\{[^{}\n]{0,1000}\}|(?<![\w$])[\w$]+) ?= ?require ?\( ?"(\d+)" ?\)(?: ?\. ?([\w$]+))?/g;
const LOADS = /\b(?:require_relative|require|load|do) ?\(? ?"(\d+)"/g;
const STARTED_ITSELF = /\b(?:import\.meta\.(?:url|main)|require\.main|__name__|__FILE__|caller)\b/;
const FUNCTION = /^\s*(?:function\*? ?([\w$]+)|(?:(?:const|let|var) )?([\w$]+) ?= ?(?:function\b|lambda\b|(?:\([^()]*\)|[\w$]+) ?=>))/;
const CLASS = /^\s*(?:class [^{]*)?\{/;

/** `a, b as c`, `a, b: c` as pairs: the name outside, and the one used here. */
const namePairs = (names: string): Array<[string, string]> => names.replace(/[{}()]/g, '').split(',').flatMap((item) => {
  const [, name, own] = /^([\w$.]+|\*)(?: ?(?: as |:) ?([\w$]+))?$/.exec(item.trim().replace(/^type /, '')) ?? [];
  return name ? [[name, own ?? name] as [string, string]] : [];
});

/** Statements that stand in no bracket. */
function statements(code: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < code.length; at += 1) {
    const character = code[at];
    if ('({['.includes(character)) depth += 1;
    else if (')}]'.includes(character)) depth = Math.max(0, depth - 1);
    if (depth > 0) continue;
    const ends = character === '\n' || character === ';' || (character === '}' && !/^\s*(?:else|catch|finally|while)\b|^ ?[)\].,;(=?:|&+]/.test(code.slice(at + 1, at + 20)));
    if (!ends) continue;
    parts.push(code.slice(start, at + 1));
    start = at + 1;
  }
  return [...parts, code.slice(start)].filter((part) => part.trim() !== '');
}

/** The parts of a loaded file that run: its plain statements, and the functions that are named by them or in `wanted`. */
function usedPart(code: string, wanted: ReadonlySet<string>): string {
  const guards = new Set([...code.matchAll(/(?<![\w$])([\w$]+) ?= ?[^;\n]*/g)].filter(([text]) => STARTED_ITSELF.test(text)).map(([, name]) => name));
  const wordsOf = (text: string): string[] => text.match(WORD) ?? [];
  const isGuarded = (part: string): boolean => {
    const condition = /^\s*(?:if|unless) ?\(([^{\n]*)/.exec(part)?.[1] ?? /^([^{\n]*?) ?&& ?[\w$.]+ ?\(/.exec(part)?.[1] ?? /\) (?:if|unless) ([^;\n]*)/.exec(part)?.[1] ?? '';
    return STARTED_ITSELF.test(condition) || wordsOf(condition).some((word) => guards.has(word));
  };
  const seen = new Set(wanted);
  const partOf = (text: string, head = '') => {
    const [, first, second] = FUNCTION.exec(text) ?? [];
    return { text, head, name: first ?? second, words: text, isUsed: false };
  };
  const parts = statements(code).filter((part) => !isGuarded(part)).flatMap((part) => {
    const head = CLASS.exec(part)?.[0];
    if (!head) return [partOf(part)];
    // The functions of a class count one by one.
    const members = statements(part.slice(head.length, part.lastIndexOf('}')));
    const [, name] = /\bclass ([\w$]+)/.exec(head) ?? [];
    return name ? [{ text: '', head, name, words: head, isUsed: false }, ...members.map((text) => partOf(text, head))] : members.map((text) => partOf(text));
  });
  for (let isChanged = true; isChanged;) {
    isChanged = false;
    for (const part of parts) {
      if (part.isUsed || (part.name !== undefined && !seen.has(part.name))) continue;
      part.isUsed = true;
      isChanged = true;
      for (const word of wordsOf(part.words)) if (word !== part.name) seen.add(word);
    }
  }
  const used = parts.filter(({ isUsed }) => isUsed);
  return used.map(({ text, head }, index) => `${head && used[index - 1]?.head !== head ? `${head}\n` : ''}${text}${head && used[index + 1]?.head !== head ? '\n}' : ''}`).join('\n');
}

class Linker {
  readonly strings: string[] = [];
  readonly outside = new Map<string, string>();
  readonly whole: string[] = [];
  /** Loaded files in the order they run. */
  readonly parts: string[] = [];
  private readonly files = new Map<string, Map<string, string>>();

  constructor(private readonly language: ProgramLanguage, private readonly load: LoadModule) {}

  /** Takes a program in and gives its code, with the names of what it loads. `mark` keeps the names of a loaded file apart. */
  add({ program, folder }: Module, mark: string): { code: string; exports: Map<string, string> } {
    const from = this.strings.length;
    for (const text of program.strings) this.strings.push(text);
    this.whole.push(...program.whole);
    const exports = new Map<string, string>();
    const names = new Map<string, string>();
    const prefixes = new Map<string, Map<string, string>>();
    const textOf = (index: string) => program.strings[Number(index)] ?? '';
    const take = (loaded: Map<string, string> | undefined, pairs: Array<[string, string]>, into: Map<string, string>) => {
      for (const [name, own] of loaded ? pairs : []) {
        const real = loaded?.get(name);
        if (name === '*') for (const [key, value] of loaded ?? []) into.set(key, value);
        else if (real) into.set(own, real);
      }
    };
    let { code } = program;
    if (this.language === 'python') {
      code = code.replace(PYTHON_IMPORT, (whole, module: string | undefined, list: string) => {
        const pairs = namePairs(list);
        if (module) {
          const loaded = this.open(module.replaceAll('.', '/'), folder);
          take(loaded, pairs, names);
          return loaded ? '' : whole;
        }
        let isOwn = false;
        for (const [name, own] of pairs) {
          const loaded = this.open(name.replaceAll('.', '/'), folder);
          if (loaded) prefixes.set(own, loaded);
          isOwn ||= loaded !== undefined;
        }
        return isOwn ? '' : whole;
      });
    } else if (this.language === 'javascript') {
      code = code.replace(SCRIPT_IMPORT, (whole, kind: string, list: string, index: string) => {
        const loaded = /^(?:\.{0,2}\/|file:)/.test(textOf(index)) ? this.open(textOf(index), folder) : undefined;
        if (!loaded) return whole;
        const [, all] = /\* as ([\w$]+)/.exec(list) ?? [];
        const [first] = /^[\w$]+(?= ?(?:,|$))/.exec(list.replace(/^type /, '')) ?? [];
        if (kind === 'export') take(loaded, list.includes('*') ? [['*', '*']] : namePairs(list), exports);
        else take(loaded, namePairs(/\{([^}]*)\}/.exec(list)?.[1] ?? ''), names);
        if (all ?? first) prefixes.set(all ?? first ?? '', loaded);
        const main = loaded.get('default');
        if (first && main) names.set(first, main);
        return '';
      }).replace(SCRIPT_REQUIRE, (whole, target: string, index: string, field: string | undefined) => {
        const loaded = /^(?:\.{0,2}\/)/.test(textOf(index)) ? this.open(textOf(index), folder) : undefined;
        if (!loaded) return whole;
        const main = loaded.get(field ?? 'default');
        if (target.startsWith('{')) take(loaded, namePairs(target), names);
        else {
          if (!field) prefixes.set(target, loaded);
          if (main) names.set(target, main);
        }
        return '';
      });
      code = this.exported(code, exports);
    } else for (const [, index] of code.matchAll(LOADS)) this.open(textOf(index), folder);

    if (mark && this.language !== 'ruby' && this.language !== 'perl') {
      for (const part of statements(code)) {
        const [, named, assigned] = /^\s*(?:(?:function\*?|class) ([\w$]+)|(?:(?:const|let|var) )?([\w$]+) ?=(?!=))/.exec(part) ?? [];
        const name = named ?? assigned;
        if (name && !names.has(name)) names.set(name, `${name}_${mark}`);
      }
      for (const name of program.outside.keys()) if (!names.has(name)) names.set(name, `${name}_${mark}`);
      if (this.language === 'python') for (const [name, real] of names) exports.set(name, real);
      else for (const [name, own] of exports) exports.set(name, names.get(own) ?? own);
    }
    for (const [name, value] of program.outside) this.outside.set(names.get(name) ?? name, value);
    for (const [own, loaded] of prefixes) {
      code = code.replace(new RegExp(`(?<![\\w$.])${own.replace(/[$.]/g, '\\$&')} ?\\. ?([\\w$]+)`, 'g'), (whole, name: string) => loaded.get(name) ?? whole);
    }
    code = code.replace(/"(\d+)"|(?<![\w$.])[A-Za-z_$][\w$]*/g, (whole, index: string | undefined, at: number, all: string) => {
      if (index) return `"${Number(index) + from}"`;
      const isLabel = /^ ?:(?!:)/.test(all.slice(at + whole.length, at + whole.length + 3)) && /[{(,] ?$/.test(all.slice(Math.max(0, at - 2), at));
      return isLabel ? whole : names.get(whole) ?? whole;
    });
    return { code, exports };
  }

  /** `export function a`, `export default a`, `module.exports = { a }`, `exports.a = ...`: which name stands for what. */
  private exported(code: string, exports: Map<string, string>): string {
    return code
      .replace(/\b(?:export default|module\.exports ?=) (?=function ?\(|[({]|[\w$]+ ?=>)/g, 'default_export = ')
      .replace(/\bdefault_export = |\bexport default (?:function\*? |class )?([\w$]+)|\bmodule\.exports ?= ?([\w$]+)(?= ?(?:[;\n]|$))/g, (whole, first?: string, second?: string) => {
        exports.set('default', first ?? second ?? 'default_export');
        return whole.replace('export default ', '');
      })
      .replace(/(?:\bexport|\bdefault_export =) ?\{([^{}]*)\}/g, (whole, list: string) => {
        const isList = whole.startsWith('export');
        for (const [name, own] of namePairs(list)) {
          if (isList) exports.set(own, name);
          else exports.set(name, own);
        }
        return isList ? '' : whole;
      })
      .replace(/(?<![\w$.])(?:module\.)?exports\.([\w$]+) ?=(?!=)/g, (_whole, name: string) => {
        exports.set(name, name);
        return `${name} =`;
      })
      .replace(/\bexport (?=(?:function\*?|class|const|let|var) ([\w$]+))/g, (_whole, name: string) => {
        exports.set(name, name);
        return '';
      });
  }

  /** Reads a file the first time it is loaded, and gives the names it can be used by. */
  private open(name: string, folder: string): Map<string, string> | undefined {
    const module = this.load(name, folder);
    if (!module) return undefined;
    const known = this.files.get(module.file);
    if (known) return known;
    if (this.files.size >= MAX_MODULES) return undefined;
    const exports = new Map<string, string>();
    this.files.set(module.file, exports);
    const added = this.add(module, `m${this.files.size}`);
    for (const [key, value] of added.exports) exports.set(key, value);
    this.parts.push(added.code);
    return exports;
  }
}

/** One program out of a main file and what it loads. `loaded` is the part that came from other files. */
export function linkProgram(program: Program, language: ProgramLanguage, folder: string, load: LoadModule): Program & { loaded: string } {
  const linker = new Linker(language, load);
  const { code } = linker.add({ program, folder }, '');
  const { outside, strings, whole } = linker;
  const loaded = linker.parts.length > 0 ? usedPart(linker.parts.join('\n'), new Set(code.match(WORD))) : '';
  return { code: loaded ? `${loaded}\n${code}` : code, loaded, outside, strings, whole };
}
