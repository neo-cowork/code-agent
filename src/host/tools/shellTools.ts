// What the text tools of a shell print, worked out from their words and their input. `undefined` means: not known here.
import path from 'node:path';

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1B', E: '\x1B', '\\': '\\', '"': '"', "'": "'" };
export const unescape = (text: string): string => text.replace(/\\(?:0?([0-7]{1,3})|x([\da-fA-F]{1,2})|([ntrabfveE\\"']))/g, (_whole, octal: string | undefined, hex: string | undefined, letter: string) => (
  octal ? String.fromCharCode(parseInt(octal, 8)) : hex ? String.fromCharCode(parseInt(hex, 16)) : ESCAPES[letter]));

/** `echo` and `%b` leave a backslash in front of a quote where it is; the format of `printf` does not. */
const unescapeWords = (text: string): string => unescape(text.replace(/\\([\\"'])/g, (pair: string, letter: string) => (letter === '\\' ? pair : `\\\\${letter}`)));

const splitLines = (text: string): string[] => text.split(/(?<=\n)/);

/** Options of `xargs` without a value, then one that takes the rest of the word or the next one, or only the rest. */
const XARGS_OPTIONS = /^-([0oprtx]*)(?:([EIJLnPRSsad])([\s\S]*)|([iel])(.*))?$/;
const ITEM_PIECE = /'([^'\n]*)'|"([^"\n]*)"|\\([\s\S])|([^ \t\n'"\\]+)|([ \t]*\n)|([ \t]+)|[\s\S]/g;

/** What `xargs` was told: what ends an item, how many go together, and which word they are put in place of. */
interface ItemRules { ends?: string; stop?: string; words: number; lines: number; hole?: string; isList: boolean }

export function readItemRules(args: string[]): { rules: ItemRules; command: string[] } {
  const rules: ItemRules = { words: Infinity, lines: Infinity, isList: false };
  const count = (text: string) => Math.max(1, Math.floor(Number(text)) || Infinity);
  let at = 0;
  for (; /^-./.test(args[at] ?? ''); at += 1) {
    if (args[at] === '--null') rules.ends = '\0';
    if (args[at].startsWith('--')) continue;
    const [, plain = '', letter = '', rest = '', optional, own] = XARGS_OPTIONS.exec(args[at]) ?? [];
    const value = letter ? rest || (args[at += 1] ?? '') : '';
    if (plain.includes('0')) rules.ends = '\0';
    if (letter === 'd') rules.ends = unescape(value);
    else if (letter === 'E') rules.stop = value || undefined;
    else if (letter === 'n') rules.words = count(value);
    else if (letter === 'L') rules.lines = count(value);
    else if (letter === 'I' || letter === 'J') Object.assign(rules, { hole: value, isList: letter === 'J' });
    else if (optional === 'i') Object.assign(rules, { hole: own || '{}', isList: false });
  }
  return { rules, command: args.slice(at) };
}

/** The items as `xargs` reads them: `undefined` ends a line, `null` the text. It takes off quotes and backslashes, unless it was told what ends an item. */
function* readItems(text: string, { ends, stop, hole, isList }: ItemRules): Generator<string | undefined | null> {
  const isFilled = hole !== undefined && !isList;
  if (ends !== undefined) {
    const items = text.split(ends);
    for (const [index, item] of items.entries()) if (item || (isFilled && index < items.length - 1)) yield* [item, undefined];
    yield null;
    return;
  }
  let word: string | undefined;
  for (const [piece, single, double, escaped, plain, line, blank] of text.matchAll(ITEM_PIECE)) {
    const part = single ?? double ?? escaped ?? plain;
    if (part !== undefined) word = `${word ?? ''}${part}`;
    else if (line === undefined && blank === undefined) return; // A quote that its line does not end: nothing more is started.
    else {
      if (word !== undefined && word === stop) break;
      if (word !== undefined) yield word;
      word = undefined;
      // Behind a blank a line goes on in the next one. With `-I` it does not, and a line of blanks is an empty item.
      if (line !== undefined && piece !== '\n' && isFilled) yield '';
      if (line !== undefined && (piece === '\n' || isFilled)) yield undefined;
    }
  }
  yield* word === undefined || word === stop ? [null] : [word, null];
}

/** The items for each command that `xargs` starts. With `-I` those of one line become one. */
export function* itemGroups(text: string, rules: ItemRules): Generator<string[]> {
  const isFilled = rules.hole !== undefined && !rules.isList;
  let group: string[] = [];
  let lines = 0;
  for (const item of readItems(text, rules)) {
    if (item || (item === '' && (!isFilled || group.length === 0))) group.push(item);
    else if (group.length > 0) lines += 1;
    if (item !== null && group.length < rules.words && lines < (isFilled ? 1 : rules.lines)) continue;
    if (group.length > 0) yield isFilled ? [group.join(' ')] : group;
    group = [];
    lines = 0;
  }
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

const CLASSES: Readonly<Record<string, string>> = { space: '\\s', blank: ' \\t', digit: '\\d', alpha: 'A-Za-z', alnum: 'A-Za-z0-9', upper: 'A-Z', lower: 'a-z', punct: '!-\\/:-@\\[-`{-~' };
/** A pattern that repeats something takes long on a long line, so only short lines are tried. */
const MAX_REPEATED_LINE = 1_000;
const escapeAll = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

interface Pattern { source: string; repeats: boolean }

/** A pattern of sed or grep in JavaScript form. Two repetitions, or one of a group, can take forever, so those stay unknown. */
function readPattern(source: string, kind: 'basic' | 'extended' | 'fixed'): Pattern | undefined {
  if (kind === 'fixed') return { source: escapeAll(source), repeats: false };
  let out = '';
  let repeats = 0;
  for (let at = 0; at < source.length; at += 1) {
    const character = source[at];
    if (character === '[') {
      const [set] = /^\[\^?\]?(?:\[:\w+:\]|[^\]])*\]/.exec(source.slice(at)) ?? [];
      if (!set) return undefined;
      const body = set.slice(1, -1).replace(/\\/g, '\\\\').replace(/\[:(\w+):\]/g, (_whole, name: string) => CLASSES[name] ?? '').replace(/^(\^?)\]/, '$1\\]').replace(/\[(?!:)/g, '\\[');
      out += `[${body}]`;
      at += set.length - 1;
      continue;
    }
    const isEscaped = character === '\\' && at + 1 < source.length;
    const letter = isEscaped ? source[at += 1] : character;
    const isGroup = /(?:^|[^\\])(?:\\\\)*\)$/.test(out.slice(-9));
    if ('(){}|+?'.includes(letter)) {
      const isSpecial = isEscaped === (kind === 'basic');
      if (isSpecial && '{+?'.includes(letter)) repeats += isGroup ? 2 : 1;
      out += isSpecial ? letter : `\\${letter}`;
    } else if (isEscaped) {
      if (/[1-9]/.test(letter)) return undefined;
      out += /[ntsSwWbB.*^$[\]\\]/.test(letter) ? `\\${letter}` : escapeAll(letter);
    } else {
      if (letter === '*' && out !== '' && out !== '^') repeats += isGroup ? 2 : 1;
      out += letter === '*' && (out === '' || out === '^') ? '\\*' : letter === '/' ? '\\/' : letter;
    }
  }
  return repeats > 1 ? undefined : { source: out, repeats: repeats > 0 };
}

function compile({ source }: Pattern, flags: string): RegExp | undefined {
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
}

const isTooLong = (lines: string[], pattern: Pattern): boolean => pattern.repeats && lines.some((line) => line.length > MAX_REPEATED_LINE);

/** A shell pattern, `*.txt`, in JavaScript form. */
export function globPattern(glob: string, isLazy = false): string {
  return [...glob.matchAll(/\\([\s\S])|(\[!?[^\]]+\])|([\s\S])/g)].map(([, escaped, set, character]) => (
    escaped ? escapeAll(escaped) : set ? `${set.replace(/^\[!/, '[^').replace(/\\/g, '\\\\')}`
      : character === '*' ? `[\\s\\S]*${isLazy ? '?' : ''}` : character === '?' ? '[\\s\\S]' : escapeAll(character))).join('');
}

/** Does a file name fit a shell pattern? Goes back to the last `*` only, so a pattern with many of them stays quick. */
export function matchesGlob(name: string, glob: string): boolean {
  const pieces = [...glob.matchAll(/\\([\s\S])|(\[!?[^\]]+\])|([\s\S])/g)].map(([piece, escaped, set]) => (
    escaped ? escaped : set ? new RegExp(`^${globPattern(set)}$`) : piece === '*' || piece === '?' ? { any: piece } : piece));
  let at = 0;
  let piece = 0;
  let back: { at: number; piece: number } | undefined;
  while (at < name.length) {
    const wanted = pieces[piece];
    if (typeof wanted === 'object' && 'any' in wanted && wanted.any === '*') {
      back = { at, piece };
      piece += 1;
    } else if (wanted !== undefined && (typeof wanted === 'string' ? wanted === name[at] : 'any' in wanted || wanted.test(name[at]))) {
      at += 1;
      piece += 1;
    } else if (back) {
      back.at += 1;
      ({ at } = back);
      piece = back.piece + 1;
    } else return false;
  }
  return pieces.slice(piece).every((rest) => typeof rest === 'object' && 'any' in rest && rest.any === '*');
}

// ---------------------------------------------------------------------------
// sed, grep, tr
// ---------------------------------------------------------------------------

type Address = number | '$' | RegExp;
interface Edit { from?: Address; to?: Address; isOther: boolean; act: 'd' | 'p' | { find: RegExp; put: string; all: boolean; prints: boolean } }
interface Sed { files: string[]; inPlace: boolean; edit?: (text: string) => string | undefined }

const DELIMITED = (mark: string): RegExp => new RegExp(`((?:\\\\[\\s\\S]|[^\\\\${escapeAll(mark)}])*)${escapeAll(mark)}`, 'y');

function readEdits(script: string, kind: 'basic' | 'extended', patterns: Pattern[]): Edit[] | undefined {
  const edits: Edit[] = [];
  let at = 0;
  const upTo = (mark: string): string | undefined => {
    const pattern = DELIMITED(mark);
    pattern.lastIndex = at;
    const found = pattern.exec(script);
    if (found) at = pattern.lastIndex;
    return found?.[1].replaceAll(`\\${mark}`, mark);
  };
  const pattern = (source: string | undefined, flags: string): RegExp | undefined => {
    const read = source ? readPattern(source, kind) : undefined;
    if (read) patterns.push(read);
    return read && compile(read, flags);
  };
  const address = (): Address | undefined | null => {
    const [digits] = /^\d+/.exec(script.slice(at, at + 9)) ?? [];
    if (digits) at += digits.length;
    if (digits) return Number(digits);
    if (script[at] === '$') return (at += 1) && '$';
    if (script[at] !== '/') return undefined;
    at += 1;
    return pattern(upTo('/'), '') ?? null;
  };
  while (at < script.length) {
    if (/[\s;]/.test(script[at])) {
      at += 1;
      continue;
    }
    const from = address();
    let to: Address | undefined | null;
    if (script[at] === ',') {
      at += 1;
      to = address() ?? null;
    }
    if (from === null || to === null) return undefined;
    const isOther = script[at] === '!';
    if (isOther) at += 1;
    const letter = script[at];
    at += 1;
    if (letter === 'd' || letter === 'p') edits.push({ from, to, isOther, act: letter });
    else if (letter === 's') {
      const mark = script[at];
      at += 1;
      const [find, put] = [upTo(mark), upTo(mark)];
      const [flags] = /^[gIip]*/.exec(script.slice(at, at + 9)) ?? [''];
      at += flags.length;
      const compiled = pattern(find, /i/i.test(flags) ? 'gi' : 'g');
      if (!compiled || put === undefined) return undefined;
      edits.push({ from, to, isOther, act: { find: compiled, put, all: flags.includes('g'), prints: flags.includes('p') } });
    } else return undefined;
    if (at < script.length && !/[\s;}]/.test(script[at])) return undefined;
  }
  return edits;
}

/** `s/a(b)/\1&/`: the text that goes in for one match. */
const filled = (put: string, whole: string, groups: Array<string | undefined>): string => put.replace(/\\([\s\S])|&/g, (one, escaped: string | undefined) => (
  one === '&' ? whole : /\d/.test(escaped ?? '') ? (escaped === '0' ? whole : groups[Number(escaped) - 1] ?? '') : escaped === 'n' ? '\n' : escaped ?? ''));

/** Runs substitutions, `d` and `p`. Anything else sed can do gives no `edit`. */
export function readSed(args: string[]): Sed {
  const scripts: string[] = [];
  const files: string[] = [];
  let kind: 'basic' | 'extended' = 'basic';
  let isQuiet = false;
  let inPlace = false;
  let isKnown = true;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-e' || arg === '--expression') scripts.push(args[index += 1] ?? '');
    else if (/^-(?:i|I)|^--in-place/.test(arg)) {
      inPlace = true;
      if (/^-[iI]$/.test(arg) && /^(?:\.\w+)?$/.test(args[index + 1] ?? 'x')) index += 1; // The suffix of a copy that is kept.
    } else if (/^-[nEru]+$/.test(arg)) {
      isQuiet ||= arg.includes('n');
      if (/[Er]/.test(arg)) kind = 'extended';
    } else if (/^-./.test(arg)) isKnown = false;
    else files.push(arg);
  }
  if (scripts.length === 0) scripts.push(files.shift() ?? '');
  const patterns: Pattern[] = [];
  const edits = isKnown ? readEdits(scripts.join('\n'), kind, patterns) : undefined;
  if (!edits) return { files, inPlace };
  const edit = (text: string): string | undefined => {
    const lines = splitLines(text).filter(Boolean);
    if (patterns.some((pattern) => isTooLong(lines, pattern))) return undefined;
    const isAt = (address: Address, line: string, number: number) => (
      address === '$' ? number === lines.length : typeof address === 'number' ? number === address : address.test(line));
    const inside = new Set<Edit>();
    return lines.map((whole, index) => {
      const end = whole.endsWith('\n') ? '\n' : '';
      let line = end ? whole.slice(0, -1) : whole;
      let printed = '';
      for (const one of edits) {
        const { from, to, isOther, act } = one;
        let isMeant = from === undefined || inside.has(one) || isAt(from, line, index + 1);
        if (isMeant && to !== undefined) {
          const wasInside = inside.has(one);
          inside.add(one);
          if ((wasInside || typeof to === 'number') && (isAt(to, line, index + 1) || (typeof to === 'number' && index + 1 >= to))) inside.delete(one);
        }
        if (isOther) isMeant = !isMeant;
        if (!isMeant) continue;
        if (act === 'd') return printed;
        if (act === 'p') {
          printed += line + end;
          continue;
        }
        let count = 0;
        line = line.replace(act.find, (match, ...rest: unknown[]) => {
          count += 1;
          return act.all || count === 1 ? filled(act.put, match, rest.filter((group) => typeof group !== 'number').slice(0, -1) as string[]) : match;
        });
        if (act.prints && count > 0) printed += line + end;
      }
      return isQuiet ? printed : printed + line + end;
    }).join('');
  };
  return { files, inPlace, edit };
}

function grepped(args: string[], input: () => string, read: (file: string) => string): string | undefined {
  const patterns: string[] = [];
  const files: string[] = [];
  let kind: 'basic' | 'extended' | 'fixed' = 'basic';
  let flags = '';
  let isOther = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-e') patterns.push(args[index += 1] ?? '');
    else if (/^-[viEFhas]+$/.test(arg)) {
      if (arg.includes('E')) kind = 'extended';
      if (arg.includes('F')) kind = 'fixed';
      if (arg.includes('i')) flags = 'i';
      isOther ||= arg.includes('v');
    } else if (/^-./.test(arg)) return undefined; // It prints names, numbers, counts or parts of lines.
    else files.push(arg);
  }
  if (patterns.length === 0) patterns.push(files.shift() ?? '');
  if (files.length > 1) return undefined;
  const found = patterns.flatMap((pattern) => pattern.split('\n')).map((source) => readPattern(source, kind));
  const lines = splitLines(files.length > 0 ? read(files[0]) : input()).filter(Boolean);
  const compiled = found.map((pattern) => (pattern && !isTooLong(lines, pattern) ? compile(pattern, flags) : undefined));
  if (compiled.includes(undefined)) return undefined;
  return lines.filter((line) => compiled.some((pattern) => pattern?.test(line.replace(/\n$/, ''))) !== isOther).join('');
}

/** `a-z\n` as single characters. */
function characters(set: string): string[] | undefined {
  const all = [...unescape(set.replaceAll('[:upper:]', 'A-Z').replaceAll('[:lower:]', 'a-z').replaceAll('[:space:]', ' \t\n\r'))];
  if (set.includes('[=') || /\[:\w+:\]/.test(all.join(''))) return undefined;
  const found: string[] = [];
  for (let at = 0; at < all.length; at += 1) {
    const [from, to] = [all[at].codePointAt(0) ?? 0, all[at + 2]?.codePointAt(0) ?? 0];
    if (all[at + 1] !== '-' || to < from || to - from > 0xFF) {
      found.push(all[at]);
      continue;
    }
    for (let point = from; point <= to; point += 1) found.push(String.fromCodePoint(point));
    at += 2;
  }
  return found;
}

function translated(args: string[], input: () => string): string | undefined {
  const [option] = args;
  const isDeleting = option === '-d';
  if (!isDeleting && option?.startsWith('-')) return undefined;
  const from = characters(args[isDeleting ? 1 : 0] ?? '');
  const to = isDeleting ? [] : characters(args[1] ?? '');
  if (!from || !to || (!isDeleting && to.length === 0)) return undefined;
  const pairs = new Map(from.map((character, index) => [character, isDeleting ? '' : to[Math.min(index, to.length - 1)]]));
  return [...input()].map((character) => pairs.get(character) ?? character).join('');
}

// ---------------------------------------------------------------------------
// All of them
// ---------------------------------------------------------------------------

/** `printf` uses its format again until no words are left. */
export function printed([format = '', ...words]: string[]): string {
  const pieces = format.split(/(%%|%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z])/);
  const texts: string[] = [];
  let used = 0;
  do {
    const before = used;
    for (const [index, piece] of pieces.entries()) {
      if (index % 2 === 0) texts.push(unescape(piece));
      else if (piece === '%%') texts.push('%');
      else {
        const word = words[used] ?? '';
        used += 1;
        texts.push(piece.endsWith('b') ? unescapeWords(word) : piece.endsWith('q') ? `'${word.replaceAll("'", "'\\''")}'` : word);
      }
    }
    if (used === before) break;
  } while (used < words.length);
  return texts.join('');
}

function echoed(args: string[]): string {
  const from = args.findIndex((arg) => !/^-[neE]+$/.test(arg));
  const options = args.slice(0, from < 0 ? args.length : from).join('');
  const text = from < 0 ? '' : args.slice(from).join(' ');
  // `echo` of zsh and sh reads `\n` as a line end, the one of bash only with -e.
  return `${options.includes('E') ? text : unescapeWords(text)}${options.includes('n') ? '' : '\n'}`;
}

const filesOf = (args: string[]): string[] => args.filter((arg) => !/^-./.test(arg));

function cutLines(name: string, args: string[], input: () => string, read: (file: string) => string): string {
  const [, sign = '', count = '10'] = /(?:^|\s)-(?:n ?|-lines=)?([+-]?)(\d+)(?=\s|$)/.exec(args.join(' ')) ?? [];
  const [file] = filesOf(args).filter((arg) => !/^[+-]?\d+$/.test(arg));
  const lines = splitLines(file === undefined || file === '-' ? input() : read(file)).filter(Boolean);
  const limit = Number(count);
  if (name === 'head') return lines.slice(0, sign === '-' ? -limit : limit).join('');
  return (sign === '+' ? lines.slice(Math.max(0, limit - 1)) : limit === 0 ? [] : lines.slice(-limit)).join('');
}

/** Programs that only turn text into other text, in a way that is worked out here. */
export const TEXT_TOOLS: ReadonlySet<string> = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'tr', 'sed', 'base64', 'basename', 'dirname', 'realpath', 'readlink']);

/** What a tool prints. Anything else may print whatever can be made of its words and its input. */
export function toolOutput(name: string, args: string[], input: () => string, read: (file: string) => string): string | undefined {
  const files = filesOf(args);
  if (name === 'echo') return echoed(args);
  if (name === 'printf') return printed(args[0] === '--' ? args.slice(1) : args);
  if (name === 'cat') return args.some((arg) => /^-[^u]/.test(arg)) ? undefined : (files.length > 0 ? files : ['-']).map((file) => (file === '-' ? input() : read(file))).join('');
  if (name === 'head' || name === 'tail') return /-c|-f/.test(args.join(' ')) ? undefined : cutLines(name, args, input, read);
  if (name === 'grep' || name === 'egrep' || name === 'fgrep') return grepped([...(name === 'egrep' ? ['-E'] : name === 'fgrep' ? ['-F'] : []), ...args], input, read);
  if (name === 'tr') return translated(args, input);
  if (name === 'sed') {
    const sed = readSed(args);
    return sed.inPlace ? '' : sed.edit?.(sed.files.length > 0 ? sed.files.map(read).join('') : input());
  }
  if (name === 'base64') {
    if (!args.some((arg) => /^(?:-d|-D|--decode)$/.test(arg))) return undefined;
    const from = args.indexOf('-i') < 0 ? files[0] : args[args.indexOf('-i') + 1];
    return Buffer.from(from === undefined ? input() : read(from), 'base64').toString('utf8');
  }
  if (name === 'basename') return `${path.posix.basename(args[0] ?? '', args[1])}\n`;
  if (name === 'dirname') return `${path.posix.dirname(args[0] ?? '')}\n`;
  if (name === 'realpath' || name === 'readlink') return `${files[0] ?? ''}\n`;
  return undefined;
}

/** These read their input only when no file is named. */
export const readsInput = (name: string, args: string[]): boolean => {
  const files = filesOf(args);
  if (files.includes('-')) return true;
  if (/^(?:tr|tee)$/.test(name)) return true;
  if (/^(?:sed|e?grep|fgrep|awk)$/.test(name)) return files.length + Number(args.some((arg) => arg === '-e' || arg === '-f')) < 2;
  return /^(?:cat|head|tail|base64|sort|uniq|cut|rev|tac|nl|fold|fmt|jq|perl|pbcopy)$/.test(name) && files.filter((file) => !/^[+-]?\d+$/.test(file)).length === 0;
};
