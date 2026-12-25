// Separates strings and comments from code in the languages a shell command can run scripts in.

export type ScriptLanguage = 'applescript' | 'javascript' | 'python' | 'ruby' | 'perl' | 'swift';

/** Code whose strings became `"0"`, `"1"` ..., whose comments became a space and whose gaps became one space or line end. */
export interface LexedScript { code: string; strings: string[] }

interface StringForm {
  close: string;
  /** Bracket that nests inside the string: `%q(a (b))`. */
  open?: string;
  escapes: 'all' | 'quote' | 'none';
  interpolates: boolean;
  /** A shell command in backticks, or a list of words. */
  gives?: 'shell' | 'words';
}

// An unclosed string or comment runs to the end, so no part of the text is read twice.
const C_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/y;
const COMMENT: Record<ScriptLanguage, RegExp> = {
  applescript: /\(\*[\s\S]*?(?:\*\)|$)|--[^\n]*|#[^\n]*/y,
  javascript: C_COMMENT,
  swift: C_COMMENT,
  python: /#[^\n]*/y,
  ruby: /#[^\n]*|(?<=^|\n)=begin\b[\s\S]*?(?:\n=end\b|$)/y,
  perl: /(?<!\$)#[^\n]*|(?<=^|\n)=[a-z]\w*[\s\S]*?(?:\n=cut\b|$)/y,
};
const HERE_DOCUMENT = '<<[~-]?(?<mark>["\'`]?)(?<name>[A-Za-z_]\\w*)\\k<mark>';
const STRING: Record<ScriptLanguage, RegExp> = {
  applescript: /(?<quote>")/y,
  javascript: /(?<quote>["'`])/y,
  swift: /(?<prefix>#{0,3})(?<quote>"""|")/y,
  python: /(?<!\w)(?<prefix>[rbuf]{0,2})(?<quote>"""|'''|"|')/iy,
  ruby: new RegExp(`(?<quote>["'\`])|(?:(?<![\\w)\\]"'] ?)|(?=%[qQwWx][({[<|!]))%(?<kind>[qQwWx]?)(?<bracket>[({[<|!])|${HERE_DOCUMENT}`, 'y'),
  perl: new RegExp(`(?<quote>["'\`])|(?<![\\w$@%&>-])(?<kind>q[qxw]?) ?(?<bracket>[({[<|!/'])|${HERE_DOCUMENT}`, 'y'),
};
const SLASH_PATTERN = /(?<=(?:^|[(,=:[!&|?{};~\n]|\breturn|\bif|\bwhen) ?)\/(?![*/ ])(?:\\.|\[(?:\\.|[^\]\\\n]){0,1000}\]|[^/\\\n[]){1,1000}\/[a-z]*/y;
const PATTERN: Partial<Record<ScriptLanguage, RegExp>> = {
  javascript: SLASH_PATTERN,
  ruby: SLASH_PATTERN,
  perl: /(?<![\w$@%&>-])(?:s|tr|y)\/(?:\\.|[^/\\\n])*\/(?:\\.|[^/\\\n])*\/\w*|(?:(?<![\w$@%&>-])(?:m|qr)|(?<=[~(,] ?))\/(?:\\.|[^/\\\n])+\/\w*/y,
};
const INTERPOLATION: Partial<Record<ScriptLanguage, RegExp>> = {
  javascript: /\$\{/y, ruby: /#\{/y, python: /\{/y, swift: /\\\(/y, perl: /\$(?:\{(?<braced>\w+)\}|(?<bare>[A-Za-z_]\w*(?:(?:->)?(?:\{\w+\}|\[-?\d+\])){0,5}))/y,
};
const TOKEN = /[\w$]+|[ \t\r]+|[\s\S]/y;
const PLAIN_TEXT = /[^\\"'`{}$#()[\]<>|!/]+/y;
const CLOSING: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '<': '>' };
const ESCAPED: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '\n': '' };

/** Strings in code in strings. Deeper than this, `${` is text. */
const MAX_NESTING = 20;

const matchAt = (pattern: RegExp | undefined, text: string, at: number): RegExpExecArray | null => {
  if (!pattern) return null;
  pattern.lastIndex = at;
  return pattern.exec(text);
};

class Lexer {
  readonly strings: string[] = [];
  private nesting = 0;

  constructor(private readonly language: ScriptLanguage) {}

  private literal(value: string): string {
    return `"${this.strings.push(value) - 1}"`;
  }

  /** Reads code up to `closer` outside any brackets, or to the end. */
  read(text: string, start = 0, closer = ''): { code: string; end: number } {
    const { language } = this;
    const out: string[] = [];
    let at = start;
    let depth = 0;
    let followsString = false;
    // A here-document's body starts on the next line, whatever else its own line holds.
    let lineEnd = -1;
    let afterBody = -1;
    while (at < text.length) {
      if (at === lineEnd) {
        out.push('\n');
        at = afterBody;
        lineEnd = -1;
        continue;
      }
      if (closer && depth === 0 && text[at] === closer) break;
      const comment = matchAt(COMMENT[language], text, at);
      const skipped = comment ?? (text[at] === '/' || language === 'perl' ? matchAt(PATTERN[language], text, at) : null);
      if (skipped) {
        out.push(comment ? ' ' : '$pattern');
        at += skipped[0].length;
        continue;
      }
      const opening = matchAt(STRING[language], text, at);
      if (opening?.groups) {
        // Python and Ruby join strings that stand next to each other.
        if (followsString && (language === 'python' || language === 'ruby')) out.push('+');
        followsString = true;
        at += opening[0].length;
        if (opening.groups.name) {
          if (lineEnd < 0) {
            const found = text.indexOf('\n', at);
            lineEnd = found < 0 ? text.length : found;
            afterBody = Math.min(text.length, lineEnd + 1);
          }
          const last = new RegExp(`^[ \\t]*${opening.groups.name}[ \\t]*;?$`, 'gm');
          last.lastIndex = afterBody;
          const end = last.exec(text);
          const body = text.slice(afterBody, end?.index ?? text.length);
          const isPlain = opening.groups.mark === "'";
          out.push(this.string(body, 0, { close: '', escapes: isPlain ? 'none' : 'all', interpolates: !isPlain, gives: opening.groups.mark === '`' ? 'shell' : undefined }).code);
          afterBody = end ? Math.min(text.length, last.lastIndex + 1) : text.length;
        } else {
          const { code, end } = this.string(text, at, this.form(opening.groups));
          out.push(code);
          at = end;
        }
        continue;
      }
      const [token] = matchAt(TOKEN, text, at) ?? [text[at]];
      if ('([{'.includes(token)) depth += 1;
      else if (')]}'.includes(token)) depth -= 1;
      if (token.trim() || (token === '\n' && depth <= 0)) followsString = false;
      out.push(token);
      at += token.length;
    }
    return { code: out.join(''), end: at };
  }

  private form({ quote, prefix = '', kind = '', bracket }: Record<string, string | undefined>): StringForm {
    if (bracket) {
      const isPlain = kind === 'q' || kind === 'w' || kind === 'qw';
      return {
        close: CLOSING[bracket] ?? bracket, open: CLOSING[bracket] ? bracket : undefined, escapes: isPlain ? 'quote' : 'all', interpolates: !isPlain,
        gives: kind.endsWith('x') ? 'shell' : /w$/i.test(kind) ? 'words' : undefined,
      };
    }
    const close = quote ?? '"';
    const isScripting = this.language === 'ruby' || this.language === 'perl';
    if (isScripting && close === "'") return { close, escapes: 'quote', interpolates: false };
    if (this.language === 'swift' && prefix) return { close: close + prefix, escapes: 'none', interpolates: false };
    if (this.language === 'python') return { close, escapes: /r/i.test(prefix) ? 'none' : 'all', interpolates: /f/i.test(prefix) };
    return {
      close, escapes: 'all', gives: isScripting && close === '`' ? 'shell' : undefined,
      interpolates: this.language === 'javascript' ? close === '`' : this.language !== 'applescript',
    };
  }

  /** Reads a string's content. What it interpolates stays code: `"a ${b}"` becomes `("0"+(b))`. */
  private string(text: string, start: number, form: StringForm): { code: string; end: number } {
    const parts: string[] = [];
    let value = '';
    let depth = 0;
    let at = start;
    while (at < text.length) {
      if (form.close && depth === 0 && text.startsWith(form.close, at)) {
        at += form.close.length;
        break;
      }
      const hole = form.interpolates && this.nesting < MAX_NESTING ? matchAt(INTERPOLATION[this.language], text, at) : null;
      if (hole && this.language === 'python' && text[at + 1] === '{') {
        value += '{';
        at += 2;
      } else if (hole) {
        this.nesting += 1;
        const name = hole.groups?.braced ?? hole.groups?.bare;
        const inner = name ? { code: `$${name}`, end: at + hole[0].length - 1 } : this.read(text, at + hole[0].length, this.language === 'swift' ? ')' : '}');
        const code = this.language === 'python' ? inner.code.replace(/(?:![rsa])?(?::[^:()[\]]*)?$|=$/, '') : inner.code;
        parts.push(this.literal(value), `(${code.trim() || '""'})`);
        value = '';
        at = inner.end + 1;
        this.nesting -= 1;
      } else if (text[at] === '\\') {
        const [read, length] = this.escaped(text, at, form);
        value += read;
        at += length;
      } else {
        const run = matchAt(PLAIN_TEXT, text, at)?.[0] ?? text[at];
        if (run === form.open) depth += 1;
        else if (form.open && run === form.close) depth -= 1;
        value += run;
        at += run.length;
        if (run === '}' && form.interpolates && this.language === 'python' && text[at] === '}') at += 1;
      }
    }
    if (form.gives === 'words') return { code: `[${value.split(/\s+/).filter(Boolean).map((word) => this.literal(word)).join(',')}]`, end: at };
    if (value || parts.length === 0) parts.push(this.literal(value));
    // A template can follow a tag: `String.raw` reads like a call.
    const code = parts.length > 1 || (this.language === 'javascript' && form.close === '`') ? `(${parts.join('+')})` : parts[0];
    return { code: form.gives === 'shell' ? `$shell(${code})` : code, end: at };
  }

  private escaped(text: string, at: number, { escapes, close }: StringForm): [string, number] {
    const next = text[at + 1] ?? '';
    if (escapes === 'none' || (escapes === 'quote' && next !== '\\' && next !== close)) return [`\\${next}`, 2];
    const point = this.language === 'applescript' ? null : matchAt(/u\{?([\da-f]{4,6})\}?|x([\da-f]{2})/iy, text, at + 1);
    if (point) return [String.fromCodePoint(Math.min(0x10FFFF, parseInt(point[1] ?? point[2], 16))), 1 + point[0].length];
    return [ESCAPED[next] ?? next, 2];
  }
}

/** One character per gap keeps patterns over the code linear. `¬` continues an AppleScript line. */
export const collapseGaps = (code: string): string =>
  code.replace(/[\s¬]+/g, (gap) => (gap.includes('\n') && !gap.includes('¬') ? '\n' : ' '));

/** Indents mean something in Python, so they can be kept. */
export function lexScript(text: string, language: ScriptLanguage, keepsGaps = false): LexedScript {
  const lexer = new Lexer(language);
  const { code } = lexer.read(text);
  return { code: keepsGaps ? code : collapseGaps(code), strings: lexer.strings };
}
