// Rewrites Python, Node, Ruby, Perl and Swift code in the few JavaScript forms ProgramValues reads: functions, calls,
// assignments, branches and loops. Whatever has no such form is left as it is, and stays unknown there.
import { collapseGaps, type LexedScript, type ScriptLanguage } from './scriptLexer';
import { split } from './scriptValues';

export type ProgramLanguage = Exclude<ScriptLanguage, 'applescript'>;
/** `outside` says which module or function a name of the program stands for; `*` lists the modules imported whole. */
export interface ProgramCode { code: string; outside: Map<string, string>; whole: string[] }

const MAX_BRACKETS = 20;
const PROCESS_MODULE = /^(?:node:)?(child_process|execa|shelljs|cross-spawn)$/;

/** Ends no line inside the brackets given, so that one statement is one line. */
function joinLines(code: string, brackets = '([{'): string {
  const open: string[] = [];
  let out = '';
  for (const character of code) {
    if ('([{'.includes(character)) open.push(character);
    else if (')]}'.includes(character)) open.pop();
    out += character === '\n' && open.length > 0 && brackets.includes(open.at(-1) ?? '') ? ' ' : character;
  }
  return out;
}

/** Rewrites what stands inside each outermost pair of brackets. */
function inBrackets(code: string, rewrite: (inner: string, open: string, depth: number) => string, depth = 0): string {
  const out: string[] = [];
  let level = 0;
  let start = 0;
  for (let at = 0; at < code.length; at += 1) {
    if ('([{'.includes(code[at])) {
      if ((level += 1) === 1) {
        out.push(code.slice(start, at + 1));
        start = at + 1;
      }
    } else if (')]}'.includes(code[at]) && level > 0 && (level -= 1) === 0) {
      out.push(rewrite(code.slice(start, at), code[start - 1], depth));
      start = at;
    }
  }
  return [...out, code.slice(start)].join('');
}

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

const PYTHON_BLOCK = /^(?:async )?(def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b ?/;
const PYTHON_PARAMETER = /^\*{0,2}(\w+)(?: ?:[^=]*)?(?:= ?(.*))?$/s;

/** `[a for b in c]` becomes `[c.map((b) => (a))]`, `f(a=b)` becomes `f(a: b)`. */
function pythonBrackets(inner: string, open: string, depth: number): string {
  if (depth > MAX_BRACKETS) return inner;
  const code = inBrackets(inner, pythonBrackets, depth + 1);
  let level = 0;
  let flat = '';
  for (const character of code) {
    if (')]}'.includes(character)) level -= 1;
    flat += level > 0 ? '_' : character;
    if ('([{'.includes(character)) level += 1;
  }
  const loops = [...flat.matchAll(/ for ([\w, ()_]{1,80}?) in /g)];
  if (loops.length > 0 && loops.length < MAX_BRACKETS) {
    let result = code.slice(0, loops[0].index).trim();
    for (const [index, loop] of [...loops.entries()].reverse()) {
      const list = code.slice(loop.index + loop[0].length, loops[index + 1]?.index ?? code.length).replace(/ if [^\n]*$/, '');
      const names = code.slice(loop.index + 5, loop.index + loop[0].length - 4).replace(/[()]/g, '').trim();
      result = names === result ? `...(${list.trim()})` : `(${list.trim()}).map((${names.includes(',') ? `[${names}]` : names}) => (${result}))`;
    }
    return result;
  }
  if (open === '{') return code;
  return [...flat].map((character, at) => (character === '=' && !/[=!<>:]/.test(flat[at - 1] ?? '') && flat[at + 1] !== '=' ? ':' : code[at])).join('');
}

function pythonStatement(text: string): string {
  const code = inBrackets(text, pythonBrackets)
    .replace(/\blambda ?([^:]{0,200}):/g, '($1) =>')
    .replace(/^((?:self\.|cls\.)?\w+) ?:[^=]{1,200}=(?!=)/, '$1 =')
    .replace(/^\(?([\w.]+(?: ?, ?[\w.]+)+)\)? ?=(?!=)/, '[$1] =');
  // `return a, b` gives one tuple.
  const [, target, given = ''] = /^((?:\[[^\]]{0,200}\]|[\w.]+) ?=(?!=)|return\b)(.*)$/s.exec(code) ?? [];
  return target && split(given, ',').length > 1 ? `${target} [${given.trim()}]` : code;
}

/** `Job = namedtuple("Job", "app label")` in the longer form of a class. */
const NAMED_TUPLE = /^( *)(\w+) ?= ?(?:\w+\.)?namedtuple ?\( ?"\d+" ?, ?(?:"(\d+)"|[[(]([^\])\n]{0,1000})[\])]) ?\)/gm;

function fromPython(source: string, strings: string[]): string {
  const raw = source.replace(NAMED_TUPLE, (_whole, indent: string, name: string, list: string | undefined, items = '') => {
    const names = list ? (strings[Number(list)] ?? '').split(/[\s,]+/) : [...String(items).matchAll(/"(\d+)"/g)].map(([, item]) => strings[Number(item)]);
    return [`${indent}@dataclass`, `${indent}class ${name}:`, ...names.map((field) => `${indent}  ${field}: str`)].join('\n');
  });
  const out: string[] = [];
  const open: Array<{ indent: number; className?: string; base?: string }> = [];
  for (const line of joinLines(raw.replace(/\\\r?\n/g, ' ')).split('\n')) {
    let text = line.trim().replace(/\s+/g, ' ');
    if (!text) continue;
    const indent = line.length - line.trimStart().length;
    while (open.length > 0 && indent <= (open.at(-1)?.indent ?? 0)) {
      open.pop();
      out.push('}');
    }
    // `super().__init__(app)`, `Base.__init__(self, app)`, `cls(app)`
    const around = open.filter(({ className }) => className).at(-1);
    text = text.replace(/\b(?:super ?\([^()]{0,200}\)|(\w+))\.__init__ ?\((?: ?self ?,?)?/g, (_whole, owner: string | undefined) => `${owner ?? around?.base ?? 'object'}(`);
    if (around) text = text.replace(/(?<![\w.])(?:cls|type ?\( ?self ?\)|self\.__class__) ?\(/g, `${around.className}(`);
    const [whole = '', word] = PYTHON_BLOCK.exec(text) ?? [];
    const [head, ...rest] = word ? split(text.slice(whole.length), ':') : [];
    if (!word || rest.length === 0) {
      out.push(pythonStatement(text));
      continue;
    }
    const body = rest.join(':').trim();
    const [, className, given = ''] = word === 'class' ? /^(\w+)(?: ?\(([^()]*)\))?/.exec(head) ?? [] : [];
    const bases = split(given, ',').map((name) => name.trim()).filter((name) => /^[\w.]+$/.test(name));
    out.push(`${className ? `class ${className}${bases.length > 0 ? ` extends ${bases.join(', ')}` : ''}` : pythonHead(word, head, open.at(-1)?.className)} {${body ? ` ${pythonStatement(body)} }` : ''}`);
    if (!body) open.push({ indent, className, base: /\w+$/.exec(bases[0] ?? '')?.[0] });
  }
  return [...out, ...open.map(() => '}')].join('\n').replace(/\btype ?\( ?self ?\)|\bself\.__class__\b/g, 'self').replace(/\b(?:self|cls)\.(\w+)\b(?! ?\()/g, 'self_$1');
}

function pythonHead(word: string, head: string, className: string | undefined): string {
  if (word === 'def') {
    const [, name = '', params = ''] = /^(\w+)[^(]*\((.*)\)[^)]*$/s.exec(head) ?? [];
    const names = split(params, ',').flatMap((param) => {
      const [, own, fallback] = PYTHON_PARAMETER.exec(param.trim()) ?? [];
      return !own || own === 'self' || own === 'cls' ? [] : [fallback ? `${own}: ${pythonStatement(fallback)}` : own];
    });
    return `function ${name === '__init__' && className ? className : name}(${names.join(', ')})`;
  }
  const code = pythonStatement(head);
  if (word === 'for') {
    const [, names, list] = /^(.+?) in (.+)$/s.exec(code) ?? [];
    return `for (${names?.includes(',') ? `[${names.replace(/[()]/g, '')}]` : names} of ${list})`;
  }
  if (word === 'with') return `${split(code, ',').map((item) => item.trim().replace(/^(.+) as (\w+)$/s, '$2 = $1')).join('; ')};`;
  if (word === 'if' || word === 'while') return `${word} (${code})`;
  if (word === 'elif') return `else if (${code})`;
  if (word === 'except' || word === 'case') return 'catch ()';
  return word === 'else' ? 'else' : '';
}

/** `import a as b`, `from a import b as c`, `from a import *`. */
function pythonImports(code: string, outside: Map<string, string>, whole: string[]): void {
  for (const [, from, names] of joinLines(code).matchAll(/(?:^|[\n;:]) *(?:from ([\w.]+) )?import ([^\n;]+)/g)) {
    for (const item of names.replace(/[()]/g, '').split(',')) {
      const [, name, own] = /^([\w.*]+)(?: as (\w+))?$/.exec(item.trim()) ?? [];
      if (name === '*') whole.push(from ?? '');
      else if (name && (from || own)) outside.set(own ?? name, from ? `${from}.${name}` : name);
    }
  }
}

// ---------------------------------------------------------------------------
// JavaScript
// ---------------------------------------------------------------------------

/** Gives a constructor the name of its class, and `super(...)` the name of the class it calls. */
function nameConstructors(code: string): string {
  const open: Array<{ name?: string; base?: string }> = [];
  return code.replace(/\bclass ([\w$]+)(?: extends ([\w$.]+))?[^{}]{0,200}\{|\bconstructor ?\(|\bsuper ?\(|\bthis(?:\.constructor)? ?\(|[{}]/g, (whole, name?: string, base?: string) => {
    if (whole === '}') open.pop();
    else if (whole === '{' || name) open.push({ name, base: base?.split('.').at(-1) });
    else if (whole.startsWith('t')) return `${open.filter((one) => one.name).at(-1)?.name ?? 'this'}(`;
    else if (whole.startsWith('c')) return open.at(-1)?.name ? `function ${open.at(-1)?.name}(` : whole;
    else return `${open.filter((one) => one.name).at(-1)?.base ?? 'super'}(`;
    return whole;
  });
}

/** Drops the types of parameters, and sets the fields that a constructor takes: `constructor(private app: string) {}`. */
function untyped(code: string): string {
  return code
    .replace(/\b(?:const )?enum ([\w$]+) ?\{([^{}]{0,5000})\}/g, (_whole, name: string, items: string) => `const ${name} = {${items.replace(/ ?= ?/g, ': ')}}`)
    .replace(/\) ?: ?[\w$][\w$<>[\]|&., ]{0,100}?(?= ?(?:=>|\{))/g, ')')
    .replace(/\(([^()]{0,1000})\)( ?(?:=>|\{))/g, (whole, params: string, end: string) => {
      if (!params.includes(':')) return whole;
      const fields: string[] = [];
      const names = split(params, ',').map((param) => param.replace(/^( ?)((?:(?:private|public|protected|readonly) )*)([\w$]+)\?? ?: ?[^=]+?(?=$| ?=)/, (_all, gap: string, kind: string, name: string) => {
        if (kind) fields.push(`this.${name} = ${name};`);
        return `${gap}${name}`;
      }));
      return `(${names.join(',')})${end}${end.endsWith('{') ? fields.join(' ') : ''}`;
    });
}

function fromJavaScript(source: string, strings: string[], outside: Map<string, string>): string {
  const moduleOf = (literal: string) => PROCESS_MODULE.exec(strings[Number(literal)] ?? '')?.[1].replace('-', '_');
  const code = nameConstructors(untyped(source)
    .replace(/\b(?:await|async|new) /g, '').replace(/(?<![\w$])#(?=[A-Za-z_$])/g, '')
    .replace(/(?<![\w$.])(?:(?:const|let|var) )?([\w$]+) ?= ?class\b(?: (?!extends\b)[\w$]+)?/g, 'class $1'))
    .replace(/\?\.(?=[\w$])/g, '.')
    .replace(/ ?\n ?\./g, '.')
    .replace(/\brequire ?\( ?"(\d+)" ?\) ?(?=\.)/g, (whole, literal: string) => (/^(?:node:)?fs(?:\/promises|-extra)?$/.test(strings[Number(literal)] ?? '') ? 'fs' : whole))
    .replace(/\b(const|let|var) ([\w$]+) ?: ?[\w$<>[\]|&., ]{1,200}? ?=(?![=>])/g, '$1 $2 =')
    .replace(/\b(?:require|import) ?\( ?\(?"(\d+)"\)? ?\)/g, (whole, literal: string) => moduleOf(literal) ?? whole)
    .replace(/(?<![\w$])(?:(?:require ?\( ?"\d+" ?\)|[\w$]+)\.)?promisify ?\( ?([\w$.]+) ?\)/g, '$1')
    // zx puts quotes around what is filled in: $`echo ${text}`.
    .replace(/(?<![\w$.])\$ ?(\("\d+"(?:\+\([^()\n]{0,200}(?:\([^()\n]{0,200}\)[^()\n]{0,200}){0,5}\)|\+"\d+"){1,50}\))/g, (_whole, template: string) => `$${template.replaceAll('+(', '+quote(')}`)
    .replace(/\bthis\.constructor\b/g, 'this').replace(/\bthis\.([\w$]+)(?![\w$]| ?\()/g, 'self_$1')
    .replace(/(?<=[\n;{},] ?(?:static )?(?:get )?)(?!(?:if|for|while|switch|catch|function|return)\b)([\w$]+) ?(\([^()]{0,400}\)) ?\{/g, 'function $1$2 {')
    .replace(/(\bfunction\b ?[\w$]* ?)?\(([^()]{0,400})\)(?= ?(?:=>|\{))/g, (whole, named: string | undefined, params: string) => (
      params.includes('=') ? `${named ?? ''}(${split(params, ',').map((param) => param.replace(/^( ?[\w$]+) ?= ?/, '$1: ')).join(',')})` : whole));
  const named = (names: string, module: string) => {
    for (const item of names.split(',')) {
      const [, name, own] = /^([\w$]+)(?: ?(?:as|:) ?([\w$]+))?$/.exec(item.trim()) ?? [];
      if (name) outside.set(own ?? name, name === 'default' ? module : `${module}.${name}`);
    }
  };
  for (const [, whole, names, literal] of code.matchAll(/\bimport (?:type )?(?:\* as )?([\w$]+)?[ ,]*(?:\{([^}]{0,1000})\})? ?from ?"(\d+)"/g)) {
    const module = moduleOf(literal);
    if (!module) continue;
    if (whole) outside.set(whole, module);
    named(names ?? '', module);
  }
  for (const [, names, module] of code.matchAll(/\{([^{}]{0,1000})\} ?= ?(child_process|execa|shelljs|cross_spawn)\b(?!\.)/g)) named(names, module);
  return code;
}

// ---------------------------------------------------------------------------
// Ruby and Perl
// ---------------------------------------------------------------------------

// `system "a", "b"` is a call without its brackets.
const BARE_CALL = /(^|[;{(=|&!] ?|\b(?:puts|print|return|then|and|or|not|if|unless) )((?:\w+\.)*(?:system|exec|spawn|popen\w*|capture\w*|write|puts|print|printf|require_framework)) (?=["[$\w(])(?![\w$]+ ?=)([^\n;{}]*?)(?=$|[\n;}]| (?:if|unless|or|and|do)\b| ?(?:\|\||&&))/gm;
const RUBY_BLOCK = /^(.*?)(?: do| ?\{)(?: ?\|([^|]{0,200})\|)?$/s;
const WALKS = /\.(?:each\w*|map|flat_map|select|find)$/;

/** `list.each { |a| ... }` walks the list; any other block gets what the call gives: `File.open(path) { |file| ... }`. */
function rubyBlock(before: string, names: string | undefined): { open: string; close: string } {
  if (names && WALKS.test(before)) return { open: `${before}((${names.includes(',') && !/index$/.test(before) ? `[${names}]` : names}) => {`, close: '})' };
  if (names) return { open: `${split(names, ',')[0].trim()} = ${before.replace(/^\w+ ?= ?/, '')}\n{`, close: '}' };
  return { open: `${before}\n{`, close: '}' };
}

function fromRuby(source: string, strings: string[]): string {
  const own = new Set([...source.matchAll(/^ *(?:class (\w+)|(\w+) ?= ?Struct\.new\b)/gm)].map(([, name, struct]) => name ?? struct));
  const code = joinLines(source, '([')
    .replace(/\[ ?:(\w+) ?\]/g, (_whole, key: string) => `["${strings.push(key) - 1}"]`)
    .replace(/::/g, '.').replace(/&\./g, '.').replace(/ ?\n ?\./g, '.').replace(/=>/g, ':')
    .replace(/^( *)(\w+(?: ?, ?\w+)+) ?=(?!=)/gm, '$1[$2] =').replace(/@{1,2}(\w+)/g, 'self_$1').replace(/(\w)[?!](?=[ .()\n])/g, '$1')
    .replace(/^( *)(\w+) ?= ?Struct\.new ?\(([^()\n]{0,1000})\)( do$)?/gm, (_whole, _indent: string, name: string, fields: string, block?: string) => (
      ['@dataclass', `class ${name}`, ...[...fields.matchAll(/(?<!\w ?):(\w+)/g)].map(([, field]) => field), ...(block ? [] : ['end'])].join('\n')))
    .replace(/\b(\w+)\.new\b ?(\()?/g, (whole, name: string, bracket?: string) => (own.has(name) ? `${name}(${bracket ? '' : ')'}` : whole))
    // A block in braces with names; one without names is read as it stands.
    .replace(/ ?\{ ?\|([^|\n]{0,200})\|/g, ' do |$1|\n\uE000');
  const out: string[] = [];
  const open: string[] = [];
  const braces: string[] = [];
  const close = (text: string) => {
    if (text === '}' && out.length > 0 && !/[{}]\)?$|^return\b/.test(out[out.length - 1])) out.push(`return ${out.pop()}`);
    out.push(text);
  };
  const classes: Array<{ name: string; depth: number }> = [];
  for (const raw of code.split(/[\n;]/)) {
    let line = raw.trim();
    while (open.length <= (classes.at(-1)?.depth ?? -1)) classes.pop();
    if (line.startsWith('\uE000')) {
      braces.push(open.pop() ?? '}');
      line = line.slice(1).trim();
      let level = 1;
      for (let at = 0; at < line.length; at += 1) {
        if (line[at] === '{') level += 1;
        else if (line[at] === '}' && (level -= 1) === 0) {
          line = `${line.slice(0, at)}\n${braces.pop()}${line.slice(at + 1)}`;
          break;
        }
      }
    } else if (line.startsWith('}') && braces.length > 0) line = `${braces.pop()}${line.slice(1)}`;
    const def = /^def (?:self\.)?(\w+[?!]?) ?(?:\((.*)\)|([^=]*))$/s.exec(line);
    const branch = /^(?:\w+ ?= ?)?(if|unless|while|until|elsif) (.+?)(?: then| do)?$/s.exec(line);
    if (def) {
      const params = split(def[2] ?? def[3] ?? '', ',').map((param) => param.trim().replace(/^[*&]+/, '').replace(/ ?= ?/, ': ').replace(/:$/, ''));
      out.push(`function ${def[1] === 'initialize' && classes.length > 0 ? classes.at(-1)?.name : def[1].replace(/\W/g, '')}(${params.filter(Boolean).join(', ')}) {`);
      open.push('}');
    } else if (branch) {
      if (branch[1] === 'elsif') out.push('}');
      else open.push('}');
      out.push(`${branch[1] === 'elsif' ? 'else if' : branch[1] === 'while' || branch[1] === 'until' ? 'while' : 'if'} (${branch[2]}) {`);
    } else if (/^class \w/.test(line)) {
      const [, name = '', base] = /^class (\w+)(?: ?< ?(?:\w+\.)*(\w+))?/.exec(line) ?? [];
      classes.push({ name, depth: open.length });
      out.push(`class ${name}${base ? ` extends ${base}` : ''} {`);
      open.push(' }'); // Gives nothing back.
    } else if (/^else$/.test(line)) out.push('}', 'else {');
    else if (/^(?:when|in|rescue|ensure)\b/.test(line)) out.push('}', 'catch () {');
    else if (/^(?:\w+ ?= ?)?(?:begin|case|class|module)\b/.test(line)) {
      out.push('{');
      open.push('}');
    } else if (/^end\b/.test(line)) close(`${open.pop() ?? ''}${line.slice(3)}`);
    else if (/ do(?: ?\|[^|]*\|)?$/.test(line)) {
      const [, before = '', names] = RUBY_BLOCK.exec(line) ?? [];
      const block = rubyBlock(before.trim(), names);
      out.push(block.open);
      open.push(block.close);
    } else out.push(line);
  }
  return nameConstructors(out.join('\n').replace(BARE_CALL, '$1$2($3)'));
}

/** `$job{app}` and `$job->{app}` are fields, `{app => "Mail"}` and `%job = (app => "Mail")` records. An object is a record named `$self`. */
function perlRecords(source: string, strings: string[]): string {
  const open: boolean[] = [];
  return source
    .replace(/\$(?!ENV\b)(\w+)((?: ?(?:-> ?)?\{ ?(?:"\d+"|\w+) ?\}){1,5})/g, (_whole, name: string, path: string) => {
      const keys = [...path.matchAll(/"(\d+)"|\w+/g)].map(([key, index]) => (index ? strings[Number(index)] ?? '' : key));
      const field = name === 'self' ? `$self_${(keys.shift() ?? '').replace(/\W/g, '_')}` : `$${name}`;
      return `${field}${keys.map((key) => `["${strings.push(key) - 1}"]`).join('')}`;
    })
    .replace(/\bbless ?\(? ?(?=\{)/g, 'self = ')
    .replace(/(%\w+ ?= ?)\(|(\{)(?= ?(?:"\d+"|\w+) ?=>)|[([{)\]}]|=>/g, (whole, hash?: string, record?: string) => {
      if (whole === '=>') return open.at(-1) ? ':' : ',';
      if (!')]}'.includes(whole)) open.push(hash !== undefined || record !== undefined);
      else if (open.pop()) return '}';
      return hash ? `${hash}{` : whole;
    });
}

function fromPerl(source: string, strings: string[]): string {
  return perlRecords(source, strings)
    .replace(/\bsub(?: (\w+))? ?\{((?:\s?my (?:\([^)]{0,200}\)|\$\w+) ?= ?(?:@_|shift(?: ?@_| ?\( ?\))?) ?;)*)/g, (_whole, name: string | undefined, heads: string) => (
      `function ${name ?? ''}(${[...heads.matchAll(/[$@%](?!_)(\w+)/g)].map((head) => head[1]).join(', ')}) {`))
    .replace(/->|::/g, '.').replace(/ ?(?<![.\w] ?\.)\.=/g, ' +=')
    .replace(/(?<=["\w)\]}]) ?(?<!\d)\.(?=[$@("\w]| [$@("\w])(?=(?: ?[$@("]| ))/g, '+')
    .replace(/\\(?=[$@%])/g, '').replace(/[$@%&](?=\{?[A-Za-z_])(?!\$?(?:shell\(|pattern\b))/g, '')
    .replace(/\bmy \(([\w, ]{1,200})\) ?=/g, '[$1] =')
    .replace(/\bfor(?:each)? (?:my )?(\w+)? ?\(([^;{}]{1,400})\) ?\{/g, (_whole, name: string | undefined, list: string) => `for (${name ?? '_'} of (${list})) {`)
    .replace(/\belsif\b/g, 'else if').replace(/\bunless ?\(/g, 'if (')
    .replace(/\bpush ?\(? ?(\w+) ?, ?([^;\n]{1,1000}?)\)?(?= ?(?:[;\n}]|$))/g, '$1.push($2)')
    .replace(/\bopen ?\(? ?(?:my )?(\w+) ?, ?([^;\n]{1,1000}?)\)?(?= ?(?:[;\n}]|\|\||or\b|$))/g, (_whole, name: string, given: string) => {
      const mode = strings[Number(/^"(\d+)"/.exec(given)?.[1])] ?? '';
      return `${name} = ${/^\s*\||\|\s*$/.test(mode) ? 'popen' : 'open'}(${given})`;
    })
    .replace(/\b(?:print|printf|say) ?(?:\{ ?(\w+) ?\}|(\w+)) (?=["\w(])([^;\n}]{1,1000})/g, (_whole, braced: string | undefined, bare: string, text: string) => `${braced ?? bare}.write(${text})`)
    .replace(BARE_CALL, '$1$2($3)');
}

// ---------------------------------------------------------------------------
// Swift
// ---------------------------------------------------------------------------

const SWIFT_PARAMETER = /^(?:(\w+) )?(\w+) ?:[^=]*(?:= ?(.*))?$/s;

function fromSwift(source: string): string {
  return joinLines(source, '([')
    .replace(/\btry[?!]? |\bawait /g, '').replace(/[?!](?=[.)\],\n;]|$)/g, '').replace(/ ?\n ?\./g, '.')
    .replace(/\bfunc (\w+)(?:<[^>]{0,200}>)? ?\(([^()]{0,1000}(?:\([^()]{0,200}\)[^()]{0,200})*)\)([^{\n]{0,200})\{/g, (_whole, name: string, params: string) => {
      const names = split(params, ',').flatMap((param) => {
        const [, label, own, fallback] = SWIFT_PARAMETER.exec(param.trim()) ?? [];
        return own ? [`${label && label !== '_' ? `${label} ` : ''}${own}${fallback ? `: ${fallback}` : ''}`] : [];
      });
      return `function ${name}(${names.join(', ')}) {`;
    })
    .replace(/\b(let|var) (\w+) ?: ?[^=\n;{]{1,200}=/g, '$2 =')
    .replace(/\bfor (\w+) in ([^{\n]{1,400})\{/g, 'for ($1 of $2) {')
    .replace(/\b(if|while|guard|switch) (?!\()([^{\n]{1,400})\{/g, '$1 ($2) {')
    // A process is started by `run()`; what it runs was set on it before.
    .replace(/\b(\w+)\.(executableURL|launchPath|arguments|standardInput) ?=/g, (_whole, name: string, field: string) => (
      `${name}_${/^(?:arguments|standardInput)$/.test(field) ? field : 'executable'} =`))
    .replace(/\b(\w+)\.(?:run|launch) ?\( ?\)/g, (_whole, name: string, _at: number, code: string) => (
      `Process.run(${name}_executable,${code.includes(`${name}_arguments =`) ? ` ${name}_arguments,` : ''} stdin: ${name}_standardInput)`));
}

export function toProgramCode({ code: raw, strings }: LexedScript, language: ProgramLanguage): ProgramCode {
  const outside = new Map<string, string>();
  const whole: string[] = [];
  let code: string;
  if (language === 'python') {
    pythonImports(raw, outside, whole);
    code = fromPython(raw, strings);
  } else if (language === 'javascript') code = fromJavaScript(raw, strings, outside);
  else code = language === 'ruby' ? fromRuby(raw, strings) : language === 'perl' ? fromPerl(raw, strings) : fromSwift(raw);
  code = collapseGaps(code);
  // `run = subprocess.run`, `const cp = child_process`: the name stands for what it was given.
  for (const [, name, target] of code.matchAll(/(?<![\w.$])([\w$]+) ?= ?([\w$]+(?:\.[\w$]+){0,3})(?= ?(?:[;\n]|$))/g)) {
    const [first, ...rest] = target.split('.');
    const known = outside.get(first) ?? (/^(?:subprocess|os|child_process|execa|shelljs|cross_spawn)$/.test(first) ? first : undefined);
    if (known) outside.set(name, [known, ...rest].join('.'));
  }
  return { code, outside, whole };
}
