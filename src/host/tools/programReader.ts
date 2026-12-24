// Reads Python, Node, Ruby, Perl or Swift source far enough to say which commands it starts, which scripts it hands to
// macOS and which files it writes. Only what reaches one of those calls counts; other strings and comments are just text.
import { toProgramCode, type ProgramLanguage } from './programSyntax';
import { compareMoments, isUnknown, type Moment, type Opening, ProgramValues, type Way } from './programValues';
import { lexScript } from './scriptLexer';
import type { Value } from './scriptValues';

interface ProgramReading {
  /** The program without its strings and comments. */
  code: string;
  /** Names or bundle ids of the apps it opens through a scripting library. */
  apps: string[];
  scripts: string[];
  /** What it starts, in the order that happens; the last step is its end. */
  steps: Iterable<Step>;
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
interface Write { path: string; text: string; moment: Moment; opened: Opening; isAppended: boolean; /** At some moment that is not known. */ isLoose: boolean }
interface Start { command?: string[] | string; input: string; moment: Moment; positions: readonly number[] }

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
    return texts.reverse().join('');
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

/** Which arguments of a call are the command. With `argv0` the program's name comes twice. */
interface Runner { calls: RegExp; from: number; to: number; argv0?: boolean }

const RUNNERS: Record<ProgramLanguage, Runner[]> = {
  python: [
    { calls: /^(?:subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\.(?:system|popen)|pty\.spawn)$/, from: 0, to: 1 },
    { calls: /^asyncio\.(?:subprocess\.)?create_subprocess_(?:exec|shell)$/, from: 0, to: Infinity },
    { calls: /^os\.(?:exec[lv]p?e?|posix_spawnp?)$/, from: 0, to: Infinity, argv0: true },
    { calls: /^os\.spawn[lv]p?e?$/, from: 1, to: Infinity, argv0: true },
  ],
  javascript: [
    { calls: /^(?:child_process|shelljs)\.exec(?:Sync)?$|^execa\.execaCommand(?:Sync)?$/, from: 0, to: 1 },
    { calls: /^child_process\.(?:execFile|spawn)(?:Sync)?$|^cross_spawn(?:\.\w+)?$|^execa(?:\.(?:execa|sync|execaSync))?$/, from: 0, to: 2 },
  ],
  ruby: [
    { calls: /^(?:(?:Kernel|Process)\.)?(?:system|exec|spawn)$|^\$shell$|^(?:Open3\.\w+|PTY\.spawn)$/, from: 0, to: Infinity },
    { calls: /^IO\.popen$/, from: 0, to: 1 },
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
const RUNS_SCRIPT = /(?:^|\.)(?:NSAppleScript|OSAScript|initWithSource\w*)$/;
const WRITES_FILE = /(?:^|\.)(?:writeFile|appendFile|outputFile)(?:Sync)?$|^(?:File|IO)\.(?:bin)?write$/;
const WRITES = /\.(?:write|write_text|write_bytes|writelines|puts|print|end|communicate)$/;
const CALL_NAME = /^(?:run|call|check_\w+|Popen|get\w*output|system|popen\w*|spawn\w*|exec\w*|posix_spawnp?|create_subprocess_\w+|\$shell|capture\w*|pipeline\w*|open[23]?|sync|launchedProcess|app|SBApplication|\w*[wW]ithBundleIdentifier_?|NSAppleScript|OSAScript|initWithSource\w*|(?:write|append|output)File(?:Sync)?|write\w*|binwrite|puts|print|end|communicate|createFile)$/;

export function readProgram(text: string, language: ProgramLanguage): ProgramReading {
  const lexed = lexScript(text, language, language === 'python');
  const { code, outside, whole } = toProgramCode(lexed, language);
  const values = new ProgramValues(code, lexed.strings, language === 'perl');
  // A name in an import is not used yet.
  const used = language === 'python' ? lexed.code.replace(/\bfrom [\w.]+ import (?:\([^)]*\)|[^\n;]*)/g, '') : lexed.code;
  const reading = { code: used, apps: [] as string[], scripts: [] as string[] };
  const writes: Write[] = [];
  const starts: Start[] = [];
  const atEnd = [code.length + 1];
  const inputs = new Set<string>();

  const write = (paths: string[], content: Value | undefined, at: number, way: Way | undefined, owner = '', ending = '') => {
    const text = `${content ? values.resolve(content).join('\n') : ''}${ending}`;
    // Not a path but something else that is open: it can be a command that reads its script.
    if (paths.every(isUnknown)) inputs.add(text);
    const opened = way && owner ? values.openedAt(owner, at, way) : { id: way?.moment.join() ?? '', positions: way?.positions ?? [], modes: [] };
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
      const input = [...(typed ? values.resolve(typed) : []), ...plain.flatMap((value) => values.option(value, 'input'))].join('\n');
      const given = plain.slice(runner.from, runner.to);
      const start = { input, moment: way?.moment ?? atEnd, positions: way?.positions ?? [at] };
      // One text is a whole command line; Perl marks a pipe in it: `open(P, "| cat")`.
      const lines = given.length === 1 ? values.resolve(given[0]) : [];
      for (const line of lines) starts.push({ ...start, command: line.replace(PERL_PIPE, '') });
      for (const words of lines.length > 0 ? [] : values.commands(given)) {
        if (PERL_PIPE.test(words[0] ?? '')) words.shift();
        if (runner.argv0) words.splice(1, 1);
        starts.push({ ...start, command: words });
      }
    } else if (names.some((full) => OPENS_APP.test(full))) {
      const app = labelled(/^(?:id|name|bundleIdentifier)$/) ?? args[0]?.value;
      if (app) for (const text of values.resolve(app)) reading.apps.push(text);
    } else if (RUNS_SCRIPT.test(called)) {
      const source = labelled(/^source$/) ?? args[0]?.value;
      if (source) for (const script of values.resolve(source)) reading.scripts.push(script);
    } else if (WRITES_FILE.test(called)) {
      if (args[0]) write(values.resolve(args[0].value), args[1]?.value, at, way);
    } else if (name === 'createFile') {
      const path = labelled(/^atPath$/);
      if (path) write(values.resolve(path), labelled(/^contents$/), at, way);
    } else if (name === 'print' && !owner) {
      const file = labelled(/^file$/);
      if (file) write(values.resolve(file), plain[0], at, way, file.code, '\n');
    } else if (WRITES.test(called) && !/std(?:out|err)$/i.test(owner)) {
      const target = labelled(/^(?:toFile|to)$/);
      const base = { code: owner, at };
      if (target) write(values.resolve(target), base, at, way);
      else if (name === 'communicate' || /\.stdin$/.test(owner)) {
        for (const text of values.resolve(labelled(INPUT_LABEL) ?? args[0]?.value ?? base)) inputs.add(text);
      } else write(values.resolve(base), args[0]?.value, at, way, owner, name === 'puts' ? '\n' : '');
    }
  };

  for (const match of code.matchAll(/(?<![\w$])([\w$]+) ?\(/g)) {
    const [, name] = match;
    if (!CALL_NAME.test(name) && !outside.has(name)) continue;
    const at = match.index;
    if (/\bfunction $/.test(code.slice(Math.max(0, at - 9), at))) continue;
    const owner = code[at - 1] === '.' ? values.ownerAt(at - 1) : '';
    const [first, ...rest] = [...(owner ? owner.split('.') : []), name];
    const called = [outside.get(first) ?? first, ...rest].join('.');
    const ways = values.waysTo(at);
    for (const way of ways.length > 0 ? ways : [undefined]) values.along(way, () => readCall(name, called, owner, at, at + match[0].length - 1, way));
  }
  const typed = [...inputs].filter(Boolean).join('\n');
  for (const start of starts) start.input = [start.input, typed].filter(Boolean).join('\n');
  starts.push({ input: '', moment: atEnd, positions: [code.length] });
  return { ...reading, steps: takeSteps(starts, writes, values) };
}
