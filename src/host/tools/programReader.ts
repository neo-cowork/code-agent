// Reads Python, Node, Ruby, Perl or Swift source far enough to say which commands it starts, which scripts it hands to
// macOS and which files it writes. Only what reaches one of those calls counts; other strings and comments are just text.
import { dirname } from 'node:path';
import { linkProgram } from './programModules';
import { toProgramCode, type ProgramLanguage } from './programSyntax';
import { compareMoments, isUnknown, type Moment, type Opening, ProgramValues, type Way } from './programValues';

export { UNKNOWN_IN_PROGRAM } from './programValues';
import { lexScript } from './scriptLexer';
import { contentOf, gather, type Value } from './scriptValues';

interface ProgramReading {
  /** The program without its strings and comments. */
  code: string;
  /** Names or bundle ids of the apps it opens through a scripting library. */
  apps: string[];
  scripts: string[];
  /** What it starts, in the order that happens; the last step is its end. */
  steps: Iterable<Step>;
  /** What it prints itself; `undefined` when that is not known. */
  prints?: () => string;
  strings: string[];
  /** The strings that an unknown value in any of these can be made of. */
  madeFrom: ProgramValues['madeFrom'];
}

interface Given {
  /** The list a program finds in `sys.argv`, `process.argv`, `ARGV`. */
  words: string[];
  /** The variables of the shell that starts it. */
  variable: (name: string) => string | undefined;
  /** Where it looks for files of its own. */
  folder: string;
  load: (name: string, folder: string) => { file: string; text: string } | undefined;
}

interface Step {
  /** Files written since the step before. Each says what is in it now, while later steps are taken too. */
  written: Array<{ path: string; read: () => string }>;
  /** Words, or one command line. */
  command?: string[] | string;
  /** What the program writes to that command. */
  input: string;
}

/** Text that goes into a file. Whatever is written to one opening of the file stays together. */
interface Write { path: string; text: string; moment: Moment; opened: Pick<Opening, 'id' | 'positions'>; isAppended: boolean; /** At some moment that is not known. */ isLoose: boolean }
/** Text that goes to a process, or to something that is open and has no path. */
interface Input { text: string; at: number; moment: Moment; isLoose: boolean; opened: Opening }
interface Start {
  command?: string[] | string;
  input: string;
  moment: Moment;
  positions: readonly number[];
  /** From the name of the call to its last bracket. */
  from: number;
  to: number;
  /** What it reads from, when that was opened before: `stdin=pipe`, `open2($out, $in, ...)`. */
  readsFrom: string[];
}

/** Does this process read that text? It does when the text goes to what its call gave, to what it reads from, or in a block of the call. */
function reads({ from, to, moment, readsFrom }: Start, { at, moment: written, isLoose, opened }: Input): boolean {
  const isSame = (turn: Moment | undefined) => !turn || moment.slice(0, -1).every((position, index) => position === turn[index]);
  return (from >= opened.from && from < opened.to && isSame(opened.turn)) || (((at > from && at < to) || readsFrom.includes(opened.id)) && isSame(isLoose ? undefined : written));
}

/** Puts the writes of a program between the commands it starts. */
function* takeSteps(starts: Start[], writes: Write[], values: ProgramValues): Generator<Step> {
  const byTime = (first: { moment: Moment }, second: { moment: Moment }) => compareMoments(first.moment, second.moment);
  const waiting = writes.sort(byTime).values();
  const files = new Map<string, Write[]>();
  let now: readonly number[] = [];
  const read = (parts: Write[], count: number): string => {
    const texts: string[] = [];
    let opened: string | undefined;
    let isGone = false;
    for (let index = count - 1; index >= 0; index -= 1) {
      const part = parts[index];
      // What was in the file is gone once it was opened again for sure.
      isGone ||= opened !== undefined && opened !== part.opened.id;
      if (isGone && !part.isLoose) continue;
      texts.push(part.text);
      if (!isGone) opened = part.isAppended || part.isLoose || !values.isCertain(part.opened.positions, now) ? undefined : part.opened.id;
    }
    return gather(texts.reverse());
  };
  let write = waiting.next().value;
  for (const { command, input, moment, positions } of starts.sort(byTime)) {
    const changed = new Map<string, Write[]>();
    for (; write && compareMoments(write.moment, moment) < 0; write = waiting.next().value) {
      const parts = files.get(write.path) ?? [];
      parts.push(write);
      files.set(write.path, parts);
      changed.set(write.path, parts);
    }
    now = positions;
    yield { command, input, written: [...changed].map(([path, parts]) => ({ path, read: read.bind(undefined, parts, parts.length) })) };
  }
}

const ARGUMENTS: Record<ProgramLanguage, RegExp> = {
  python: /\bsys\.argv\b/g, javascript: /\bprocess\.argv\b/g, ruby: /\bARGV\b/g, perl: /\bARGV\b|(?<== ?)shift\b(?=(?: ?\( ?\))? ?;)/g, swift: /\bCommandLine\.arguments\b/g,
};
const ENVIRONMENT = /\b(?:os\.environ|ENV)(?:\.(?:get|fetch))? ?[[({] ?"(\d+)"[^\])}]{0,200}[\])}]|\bos\.getenv ?\( ?"(\d+)"[^)]{0,200}\)|\b(?:process\.env\.|ENV\{ ?)(\w+)\b ?\}?/g;

/** Writes what the program was given into its code: `sys.argv[1]` becomes an item of a list that is set at the start. */
function withGiven(code: string, strings: string[], outside: Map<string, string>, language: ProgramLanguage, { words, variable }: Given): string {
  const literal = (text: string) => `"${strings.push(text) - 1}"`;
  const own = [...outside].find(([, name]) => name === 'sys.argv')?.[0];
  let isUsed = false;
  const read = (own ? code.replace(new RegExp(`(?<![\\w.$])${own}\\b`, 'g'), 'sys.argv') : code).replace(ARGUMENTS[language], (name) => {
    isUsed = true;
    return name.startsWith('shift') ? 'given_words[0]' : 'given_words';
  }).replace(ENVIRONMENT, (whole, first?: string, second?: string, bare?: string) => {
    const value = variable(bare ?? strings[Number(first ?? second)] ?? '');
    return value === undefined ? whole : literal(value);
  });
  return isUsed ? `given_words = [${words.map(literal).join(',')}];\n${read}` : read;
}

/** Which arguments of a call are the command. With `argv0` the program's name comes twice. */
interface Runner { calls: RegExp; from: number; to: number; argv0?: boolean; program?: string }

const RUNNERS: Record<ProgramLanguage, Runner[]> = {
  python: [
    { calls: /^(?:subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\.(?:system|popen)|pty\.spawn)$/, from: 0, to: 1 },
    { calls: /^(?:sh|plumbum\.cmd)\.osascript$/, from: 0, to: Infinity, program: 'osascript' },
    { calls: /^asyncio\.(?:subprocess\.)?create_subprocess_(?:exec|shell)$/, from: 0, to: Infinity },
    { calls: /^os\.(?:exec[lv]p?e?|posix_spawnp?)$/, from: 0, to: Infinity, argv0: true },
    { calls: /^os\.spawn[lv]p?e?$/, from: 1, to: Infinity, argv0: true },
    // Text or a file that is run as a program of its own.
    { calls: /^(?:exec|eval)$/, from: 0, to: 1, program: 'python3 -c' },
    { calls: /^runpy\.run_path$/, from: 0, to: 1, program: 'python3' },
  ],
  javascript: [
    { calls: /^\$$/, from: 0, to: 1 }, // zx: $`...`
    { calls: /^(?:child_process|shelljs)\.exec(?:Sync)?$|^execa\.execaCommand(?:Sync)?$/, from: 0, to: 1 },
    { calls: /^eval$|^vm\.run(?:Script|In\w+)$/, from: 0, to: 1, program: 'node -e' },
    { calls: /^child_process\.(?:execFile|spawn)(?:Sync)?$|^cross_spawn(?:\.\w+)?$|^execa(?:\.(?:execa|sync|execaSync))?$/, from: 0, to: 2 },
  ],
  ruby: [
    { calls: /^(?:(?:Kernel|Process)\.)?(?:system|exec|spawn)$|^\$shell$|^(?:Open3\.\w+|PTY\.spawn)$/, from: 0, to: Infinity },
    { calls: /^IO\.popen$/, from: 0, to: 1 },
    { calls: /^eval$/, from: 0, to: 1, program: 'ruby -e' },
  ],
  perl: [
    { calls: /^(?:CORE\.)?(?:system|exec|\$shell)$/, from: 0, to: Infinity },
    { calls: /^(?:IPC\.Open2\.)?open2$/, from: 2, to: Infinity },
    { calls: /^(?:IPC\.Open3\.)?open3$/, from: 3, to: Infinity },
    { calls: /^popen$/, from: 0, to: Infinity },
  ],
  swift: [{ calls: /^Process\.(?:run|launchedProcess)$/, from: 0, to: Infinity }],
};
const COMMAND_LABEL = /^(?:args|arguments|launchPath)$/;
const APPEND_MODE = /^(?:a[+bt]{0,2}|[+]?>>.*)$/;
const PERL_PIPE = /^\s*\|-?|-?\|\s*$/;
const INPUT_LABEL = /^(?:input|stdin_data)$/;
const OPENS_APP = /^appscript\.app$|(?:^|\.)(?:SBApplication|applicationWithBundleIdentifier_?|initWithBundleIdentifier_?)$/;
const RUNS_SCRIPT = /(?:^|\.)(?:NSAppleScript|OSAScript|initWithSource\w*|runApple[sS]cript(?:Sync)?)$|^(?:applescript\.(?:run|AppleScript|execString)|osascript\.(?:run|osascript|execute))$/;
/** Copies and moves, as the shell command that does the same. */
const COPIES = /^(?:(?:shutil|os|fs|fs_extra|File|FileUtils|FileManager\.default|File\.Copy)\.)?(?:copy2?|copyfile|copytree|move|rename|renames|replace|symlink|copyFile(?:Sync)?|cpSync|renameSync|symlinkSync|cp|cp_r|mv|copyItem|moveItem)$/;
const PRINTS = /^(?:print|puts|say|printf|console\.(?:log|info)|(?:sys|process)\.stdout\.write|(?:STDOUT|stdout|\$stdout)\.(?:puts|print|write))$/;
const WRITES_FILE = /(?:^|\.)(?:writeFile|appendFile|outputFile)(?:Sync)?$|^(?:File|IO)\.(?:bin)?write$/;
const WRITES = /\.(?:write|write_text|write_bytes|writelines|puts|print|end|communicate)$/;
const CALL_NAME = /^(?:run|call|check_\w+|Popen|get\w*output|system|popen\w*|spawn\w*|exec\w*|posix_spawnp?|create_subprocess_\w+|\$shell|capture\w*|pipeline\w*|open[23]?|sync|launchedProcess|app|SBApplication|\w*[wW]ithBundleIdentifier_?|NSAppleScript|OSAScript|initWithSource\w*|(?:write|append|output)File(?:Sync)?|write\w*|binwrite|puts|print|end|communicate|createFile|\$|osascript|execute|execString|AppleScript|runApple[sS]cript(?:Sync)?|say|printf|log|info|copy\w*|cp\w*|mv|move\w*|rename\w*|replace|symlink(?:Sync)?)$/;
const RUNS_TEXT = /^(?:eval|run_path|run(?:Script|In\w+))$/;

export function readProgram(text: string, language: ProgramLanguage, given: Given): ProgramReading {
  const lexed = lexScript(text, language, language === 'python');
  const { code: ownCode, loaded, outside, strings: texts, whole } = linkProgram({ ...toProgramCode(lexed, language), strings: lexed.strings }, language, given.folder, (name, folder) => {
    const module = given.load(name, folder);
    if (!module) return undefined;
    const own = lexScript(module.text, language, language === 'python');
    return { file: module.file, folder: dirname(module.file), program: { ...toProgramCode(own, language), strings: own.strings } };
  });
  const code = withGiven(ownCode, texts, outside, language, given);
  const strings = [...texts];
  const values = new ProgramValues(code, texts, language);
  // A name in an import is not used yet.
  const used = [lexed.code, loaded].map((part) => (language === 'python' ? part.replace(/\bfrom [\w.]+ import (?:\([^)]*\)|[^\n;]*)/g, '') : part));
  // A class can be looked up by its name.
  const looked = [...code.matchAll(/\b(?:lookUpClass|NSClassFromString) ?\( ?"(\d+)"/g)].map(([, name]) => strings[Number(name)]);
  const reading = { code: [...used, ...looked].join('\n'), apps: [] as string[], scripts: [] as string[], strings, madeFrom: (mark: string) => values.madeFrom(mark) };
  const prints: Array<{ text: string; moment: Moment }> = [];
  const writes: Write[] = [];
  const starts: Start[] = [];
  const atEnd = [code.length + 1];
  const inputs: Input[] = [];

  const textOf = (content: Value | undefined, ending = '') => gather([gather(content ? values.resolve(content) : [], '\n'), ending]);
  const type = (text: string, owner: string, at: number, way: Way | undefined) => {
    const opened = values.openedAt(owner.replace(/\. ?(?:stdin|fileHandleForWriting)\b.*$/s, ''), at, way);
    inputs.push({ text, at, moment: way?.moment ?? [at], isLoose: !way, opened });
  };
  const write = (paths: string[], content: Value | undefined, at: number, way: Way | undefined, owner = '', ending = '') => {
    const text = textOf(content, ending);
    // A file with an unknown name, or something else that is open: it can be a command that reads its script.
    if (owner && paths.every(isUnknown)) type(text, owner, at, way);
    const opened = owner ? values.openedAt(owner, at, way) : { id: way?.moment.join() ?? '', positions: way?.positions ?? [], modes: [] };
    const isAppended = /append/.test(code.slice(at, at + 'append'.length)) || opened.modes.some((mode) => APPEND_MODE.test(mode));
    for (const path of new Set(paths)) writes.push({ path, text, moment: way?.moment ?? [-1], opened, isAppended, isLoose: !way });
  };

  /** Reads one call as it is on one way to it, or for all of them together when they are too many. */
  const readCall = (name: string, called: string, owner: string, at: number, open: number, way: Way | undefined) => {
    const names = [called, ...(owner ? [] : whole.map((module) => `${module}.${name}`))];
    const args = values.argumentsAt(open);
    const labelled = (label: RegExp) => args.find((arg) => arg.label && label.test(arg.label))?.value;
    const plain = args.filter(({ label }) => !label || COMMAND_LABEL.test(label)).map(({ value }) => value);

    const runner = RUNNERS[language].find(({ calls }) => names.some((full) => calls.test(full)));
    if (runner) {
      const typed = labelled(INPUT_LABEL);
      const opened = labelled(/^stdin$/);
      const stored = opened ? values.resolve(opened).filter((file) => !isUnknown(file)).map(contentOf) : [];
      const input = gather([...stored, ...(typed ? values.resolve(typed) : []), ...plain.flatMap((value) => values.option(value, 'input'))], '\n');
      const given = plain.slice(runner.from, runner.to);
      const readsFrom = [labelled(/^stdin$/), ...plain.slice(0, runner.from)].flatMap((value) => (value ? values.openedAt(value.code.trim().replace(/^my /, ''), at, way).id : []));
      const start = { input, moment: way?.moment ?? atEnd, positions: way?.positions ?? [at], from: at, to: values.endOf(open), readsFrom };
      // One text is a whole command line; Perl marks a pipe in it: `open(P, "| cat")`.
      const lines = given.length === 1 ? values.resolve(given[0]) : [];
      for (const line of lines) starts.push({ ...start, command: runner.program ? [...runner.program.split(' '), line] : language === 'perl' ? line.replace(PERL_PIPE, '') : line });
      for (const words of lines.length > 0 ? [] : values.commands(given)) {
        if (PERL_PIPE.test(words[0] ?? '')) words.shift();
        if (runner.argv0) words.splice(1, 1);
        starts.push({ ...start, command: runner.program ? [...runner.program.split(' '), ...words] : words });
      }
    } else if (names.some((full) => OPENS_APP.test(full))) {
      const app = labelled(/^(?:id|name|bundleIdentifier)$/) ?? args[0]?.value;
      if (app) for (const text of values.resolve(app)) reading.apps.push(text);
    } else if (RUNS_SCRIPT.test(called)) {
      const source = labelled(/^source$/) ?? args[0]?.value;
      if (source) for (const script of values.resolve(source)) reading.scripts.push(script);
    } else if (COPIES.test(called) && (name !== 'replace' || owner === 'os')) {
      const [from, to] = [labelled(/^(?:atPath|src|at)$/) ?? args[0]?.value, labelled(/^(?:toPath|dst|to)$/) ?? args[1]?.value].map((value) => (value ? values.resolve(value)[0] : undefined));
      if (from && to) starts.push({ command: ['cp', from, to], input: '', moment: way?.moment ?? atEnd, positions: way?.positions ?? [at], from: at, to: values.endOf(open), readsFrom: [] });
    } else if (WRITES_FILE.test(called)) {
      if (args[0]) write(values.resolve(args[0].value), args[1]?.value, at, way);
    } else if (name === 'createFile') {
      const path = labelled(/^atPath$/);
      if (path) write(values.resolve(path), labelled(/^contents$/), at, way);
    } else if (PRINTS.test(called) && !(name === 'print' && labelled(/^file$/))) {
      const texts = plain.map((value) => gather(values.resolve(value), '\n'));
      prints.push({ text: gather([gather(texts, ' '), name === 'write' || (name === 'print' && language !== 'python') ? '' : '\n']), moment: way?.moment ?? atEnd });
    } else if (name === 'print' && !owner) {
      const file = labelled(/^file$/);
      if (file) write(values.resolve(file), plain[0], at, way, file.code, '\n');
    } else if (WRITES.test(called) && !/std(?:out|err)$/i.test(owner)) {
      const target = labelled(/^(?:toFile|to)$/);
      const base = { code: owner, at };
      if (target) write(values.resolve(target), base, at, way);
      else if (name === 'communicate' || /\.stdin$/.test(owner)) type(textOf(labelled(INPUT_LABEL) ?? args[0]?.value, name === 'puts' ? '\n' : ''), owner, at, way);
      // `write_text` opens the file each time.
      else write(values.resolve(base), args[0]?.value, at, way, name.startsWith('write_') ? '' : owner, name === 'puts' ? '\n' : '');
    }
  };

  for (const match of code.matchAll(/(?<![\w$])([\w$]+) ?\(/g)) {
    const [, name] = match;
    if (!CALL_NAME.test(name) && !RUNS_TEXT.test(name) && !outside.has(name)) continue;
    const at = match.index;
    if (/\bfunction $/.test(code.slice(Math.max(0, at - 9), at))) continue;
    const owner = code[at - 1] === '.' ? values.ownerAt(at - 1) : '';
    const [first, ...rest] = [...(owner ? owner.split('.') : []), name];
    const called = [outside.get(first) ?? first, ...rest].join('.');
    const ways = values.waysTo(at);
    values.portion(() => {
      for (const way of ways.length > 0 ? ways : [undefined]) values.along(way, () => readCall(name, called, owner, at, at + match[0].length - 1, way));
    });
  }
  inputs.sort((first, second) => compareMoments(first.moment, second.moment));
  for (const start of starts) start.input = gather([start.input, ...inputs.filter((input) => reads(start, input)).map(({ text: typed }) => typed)]);
  starts.push({ input: '', moment: atEnd, positions: [code.length], from: code.length, to: code.length, readsFrom: [] });
  prints.sort((first, second) => compareMoments(first.moment, second.moment));
  return { ...reading, steps: takeSteps(starts, writes, values), prints: prints.length > 0 ? () => gather(prints.map(({ text: one }) => one)) : undefined };
}
