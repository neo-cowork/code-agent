// Reads Python, Node, Ruby, Perl or Swift source far enough to say which commands it starts, which scripts it hands to
// macOS and which files it writes. Only what reaches one of those calls counts; other strings and comments are just text.
import { toProgramCode, type ProgramLanguage } from './programSyntax';
import { isUnknown, ProgramValues } from './programValues';
import { lexScript } from './scriptLexer';
import type { Value } from './scriptValues';

interface ProgramReading {
  /** The program without its strings and comments. */
  code: string;
  /** Names or bundle ids of the apps it opens through a scripting library. */
  apps: string[];
  scripts: string[];
  /** Words, or one command line; and what the program writes to that command. */
  commands: Array<{ command: string[] | string; input: string }>;
  files: Map<string, string>;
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
  const reading: ProgramReading = { code: used, apps: [], scripts: [], commands: [], files: new Map() };
  let inputs: string[] = [];

  const write = (paths: string[], content: Value | undefined, separator: string) => {
    const written = content ? values.resolve(content).join('\n') : '';
    // Not a path but something else that is open: it can be a command that reads its script.
    if (paths.every(isUnknown)) inputs.push(written);
    for (const path of paths) reading.files.set(path, [reading.files.get(path), written].filter(Boolean).join(separator));
  };

  for (const match of code.matchAll(/(?<![\w$])([\w$]+) ?\(/g)) {
    const [, name] = match;
    if (!CALL_NAME.test(name) && !outside.has(name)) continue;
    const at = match.index;
    if (/\bfunction $/.test(code.slice(Math.max(0, at - 9), at))) continue;
    const owner = code[at - 1] === '.' ? values.ownerAt(at - 1) : '';
    const [first, ...rest] = [...(owner ? owner.split('.') : []), name];
    const called = [outside.get(first) ?? first, ...rest].join('.');
    const names = [called, ...(owner ? [] : whole.map((module) => `${module}.${name}`))];
    const args = values.argumentsAt(at + match[0].length - 1);
    const labelled = (label: RegExp) => args.find((arg) => arg.label && label.test(arg.label))?.value;
    const plain = args.filter(({ label }) => !label || COMMAND_LABEL.test(label)).map(({ value }) => value);

    const runner = RUNNERS[language].find(({ calls }) => names.some((full) => calls.test(full)));
    if (runner) {
      const typed = labelled(INPUT_LABEL);
      const input = [...(typed ? values.resolve(typed) : []), ...plain.flatMap((value) => values.option(value, 'input'))].join('\n');
      const given = plain.slice(runner.from, runner.to);
      // One text is a whole command line; Perl marks a pipe in it: `open(P, "| cat")`.
      const lines = given.length === 1 ? values.resolve(given[0]) : [];
      for (const line of lines) reading.commands.push({ command: line.replace(PERL_PIPE, ''), input });
      for (const words of lines.length > 0 ? [] : values.commands(given)) {
        if (PERL_PIPE.test(words[0] ?? '')) words.shift();
        if (runner.argv0) words.splice(1, 1);
        reading.commands.push({ command: words, input });
      }
      continue;
    }
    if (names.some((full) => OPENS_APP.test(full))) {
      const app = labelled(/^(?:id|name|bundleIdentifier)$/) ?? args[0]?.value;
      if (app) reading.apps = [...reading.apps, ...values.resolve(app)];
    } else if (RUNS_SCRIPT.test(called)) {
      const source = labelled(/^source$/) ?? args[0]?.value;
      if (source) reading.scripts = [...reading.scripts, ...values.resolve(source)];
    } else if (WRITES_FILE.test(called)) {
      if (args[0]) write(values.resolve(args[0].value), args[1]?.value, '\n');
    } else if (name === 'createFile') {
      const path = labelled(/^atPath$/);
      if (path) write(values.resolve(path), labelled(/^contents$/), '\n');
    } else if (name === 'print' && !owner) {
      const file = labelled(/^file$/);
      if (file) write(values.resolve(file), plain[0], '\n');
    } else if (WRITES.test(called) && !/std(?:out|err)$/i.test(owner)) {
      const target = labelled(/^(?:toFile|to)$/);
      const base = { code: owner, at };
      if (target) write(values.resolve(target), base, '\n');
      else if (name === 'communicate' || /\.stdin$/.test(owner)) inputs = [...inputs, ...values.resolve(labelled(INPUT_LABEL) ?? args[0]?.value ?? base)];
      else write(values.resolve(base), args[0]?.value, name === 'write' ? '' : '\n');
    }
  }
  for (const command of reading.commands) command.input = [command.input, ...inputs].filter(Boolean).join('\n');
  return reading;
}
