import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPassiveAutomationBridge } from '../../../src/host/connectors/native/passiveAutomation';
import { checkConnectorScriptBypass } from '../../../src/host/tools/connectorScriptBypassGate';

// Every app is refused in macOS, so a refusal here means "this program controls the app". In a program only what reaches
// a call that starts something counts: the same script as printed, written, searched or commented text is not a match.
const post = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({ post }),
}));

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'connector-program-'));
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  resetPassiveAutomationBridge();
  post.mockReset().mockImplementation(async (route: string) => (route.endsWith('/calendar') ? { status: 2 } : { code: -1743 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetPassiveAutomationBridge();
  rmSync(cwd, { recursive: true, force: true });
});

const blockedApp = async (command: string): Promise<unknown> =>
  (await checkConnectorScriptBypass('Bash', { command }, cwd, 'program-session'))?.metadata?.connectorTarget;

const here = (runner: string) => (...program: string[]) => [`${runner} <<'PROGRAM'`, ...program, 'PROGRAM'].join('\n');
const python = here('python3 -');
const node = here('node -');
const ruby = here('ruby -');
const perl = here('perl -');
const swift = here('swift -');

describe.each([
  ['mail', 'Mail'], ['mail', '邮件'], ['calendar', 'Calendar'], ['calendar', '日历'], ['reminders', 'Reminders'], ['reminders', '提醒事项'],
])('a program and %s, named %s', (target, name) => {
  const tell = `tell application "${name}" to activate`;

  // Each program also starts something harmless, so the text next to it is the only thing that could be mistaken.
  it.each([
    ['python that writes the script and shows a notice', python('import subprocess', `open("a.applescript", "w").write('${tell}')`,
      `subprocess.run(["osascript", "-e", 'display notification "written"'])`)],
    ['python that writes a program', python('import subprocess', 'code = """', 'import subprocess', `subprocess.run(["osascript", "-e", '${tell}'])`, '"""',
      'with open("later.py", "w") as f:', '    f.write(code)', 'subprocess.run(["git", "add", "later.py"])')],
    ['python that documents the command', python('import subprocess', `doc = """Run: osascript -e '${tell}'"""`, 'open("README.md", "w").write(doc)', 'subprocess.run(["git", "add", "README.md"])')],
    ['python with a comment and a docstring', python('import subprocess', `# osascript -e '${tell}'`, 'def notice():', `    '''Not: ${tell}'''`,
      `    subprocess.run(["osascript", "-e", "beep"])  # ${tell}`, 'notice()')],
    ['python that searches for it', python('import subprocess', `subprocess.run(["grep", "-rn", '${tell}', "src"])`, `subprocess.run("grep -rn 'osascript' src", shell=True)`)],
    ['python that prints a table of it', python('import subprocess', `rows = [("${name}", '${tell}'), ("x", "y")]`, 'for title, text in rows:', '    print(title, text)', `subprocess.run("osascript -e 'beep 1'", shell=True)`)],
    ['python text about a scripting library', python('import json', `print(json.dumps({"code": 'from appscript import app; app("${name}")'}))`, 'import ScriptingBridge')],
    ['node that writes the script', node("const { execFileSync } = require('child_process');", "const fs = require('fs');",
      `fs.writeFileSync('guide.md', \`osascript -e '${tell}'\`);`, `execFileSync('osascript', ['-e', 'display notification "written"']); // ${tell}`)],
    ['node that matches text', node("const { execSync } = require('child_process');", `const found = /osascript -e '(.*)'/.exec(\`osascript -e '${tell}'\`);`, 'execSync("ls");')],
    ['node that answers a request', node("const { execSync } = require('child_process');", "const http = require('http');", `http.createServer((req, res) => { res.end('${tell}'); });`, "execSync('git status');")],
    ['ruby that writes the script', ruby(`File.write("a.applescript", '${tell}')`, `# system("osascript", "-e", '${tell}')`, 'system("osascript", "-e", "beep")')],
    ['ruby in a block comment', ruby('=begin', `\`osascript -e '${tell}'\``, '=end', 'system("date")')],
    ['perl that writes the script', perl('open(my $file, ">", "a.txt");', `print $file '${tell}';`, 'close $file;', 'system("osascript", "-e", "beep");')],
    ['perl documentation', perl('=pod', `system("osascript", "-e", '${tell}');`, '=cut', 'system("date");')],
    ['swift text', swift('import Foundation', `// NSAppleScript(source: "${tell}")`, `let text = #"NSAppleScript(source: "${tell}")"#`, 'try text.write(toFile: "sample.txt", atomically: true, encoding: .utf8)')],
    ['swift that starts another program', swift('import Foundation', 'let p = Process()', 'p.launchPath = "/bin/echo"', `p.arguments = ["osascript", "-e", #"${tell}"#]`, 'p.launch()')],
  ])('is not claimed for %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  // The same program twice: once this app is the one that is controlled, once Notes is and this app is only a text.
  it.each<[string, (addressed: string, text: string) => string]>([
    ['a python function', (addressed, text) => python('import subprocess', 'def note(app, title):',
      `    subprocess.run(["osascript", "-e", f'tell application "{app}" to make new note with properties {{name:"{title}"}}'])`, `note("${addressed}", "${text}")`)],
    ['python arguments by name', (addressed, text) => python('import subprocess', 'def note(title, app="Finder"):',
      `    subprocess.run(["osascript", "-e", 'tell application "%s" to make new note with properties {name:"%s"}' % (app, title)])`, `note(app="${addressed}", title="${text}")`)],
    ['a python name that gets a new value', (addressed, text) => python('import subprocess', `script = 'tell application "${text}" to activate'`, 'open("a.applescript", "w").write(script)',
      `script = 'tell application "${addressed}" to activate'`, 'subprocess.run(["osascript", "-e", script])')],
    ['a python class', (addressed, text) => python('import subprocess', 'class App:', '    def __init__(self, name, title):', '        self.name = name', '        self.title = title',
      '    def tell(self):', `        return subprocess.run(["osascript", "-e", 'tell application "' + self.name + '" to activate'])`, `App("${addressed}", "${text}").tell()`)],
    ['a python template', (addressed, text) => python('import subprocess', `subprocess.run(["osascript", "-e", 'tell application "{}" to show note "{}"'.format("${addressed}", "${text}")])`)],
    ['a node function', (addressed, text) => node("import { spawnSync } from 'node:child_process';", 'function note(app, title) {',
      "  return spawnSync('osascript', ['-e', `tell application \"${app}\" to make new note with properties {name:\"${title}\"}`]);", '}', `note('${addressed}', '${text}');`)],
    ['a node record', (addressed, text) => node("const cp = require('child_process');", `const settings = { app: '${addressed}', title: '${text}' };`,
      "cp.exec(`osascript -e 'tell application \"${settings.app}\" to activate'`, (error, out) => { console.log(settings.title); });")],
    ['a ruby method', (addressed, text) => ruby('def note(app, title)', '  system("osascript", "-e", "tell application \\"#{app}\\" to show note \\"#{title}\\"")', 'end', `note("${addressed}", "${text}")`)],
    ['a perl sub', (addressed, text) => perl('sub note { my ($app, $title) = @_; system("osascript", "-e", "tell application \\"" . $app . "\\" to show note \\"$title\\""); }', `note("${addressed}", "${text}");`)],
    ['a swift function', (addressed, text) => swift('import Foundation', 'func note(_ app: String, title: String) throws {', '  let p = Process()', '  p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")',
      '  p.arguments = ["-e", "tell application \\"\\(app)\\" to show note \\"\\(title)\\""]', '  try p.run()', '}', `try note("${addressed}", title: "${text}")`)],
    ['appscript', (addressed, text) => python('from appscript import *', `name = "${addressed}"`, `app(name).activate()`, `print("${text}")`)],
  ])('is told apart from a text in %s', async (_form, program) => {
    expect(await blockedApp(program(name, 'Notes'))).toBe(target);
    post.mockClear();
    expect(await blockedApp(program('Notes', name))).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['python, the script on its input', python('import subprocess', `subprocess.run(["osascript"], input='${tell}', text=True)`)],
    ['python, the script written to a pipe', python('from subprocess import Popen, PIPE', `script = '${tell}'`, "p = Popen(['osascript', '-'], stdin=PIPE)", "p.communicate(script.encode('utf-8'))")],
    ['python, a command line', python('import os, shlex', `script = '${tell}'`, 'os.system("osascript -e " + shlex.quote(script))')],
    ['python, words added one by one', python('import subprocess', `script = """tell application "${name}"`, 'activate', 'end tell"""', 'cmd = ["osascript"]', 'for line in script.split("\\n"):', '    cmd.extend(["-e", line.strip()])', 'subprocess.run(cmd)')],
    ['python, a list built in brackets', python('import subprocess as sp', `lines = ['tell application "${name}"', 'activate', 'end tell']`, 'sp.run(["osascript"] + [arg for line in lines for arg in ("-e", line)])')],
    ['python, a file it wrote', python('import subprocess, tempfile', 'with tempfile.NamedTemporaryFile("w", suffix=".applescript", delete=False) as f:', `    f.write('${tell}')`, 'subprocess.run(["osascript", f.name])')],
    ['python, JavaScript for Automation', python('import subprocess', `subprocess.run(["osascript", "-l", "JavaScript", "-e", 'const a = "${name}"; Application(a).activate()'])`)],
    ['python, one of two values', python('import subprocess, sys', `app = "${name}" if len(sys.argv) < 2 else "Notes"`, `subprocess.run(["osascript", "-e", f'tell application "{app}" to activate'])`)],
    ['python, os.execvp', python('import os', `os.execvp("osascript", ["osascript", "-e", '${tell}'])`)],
    ['python, asyncio', python('import asyncio', 'async def main():', `    p = await asyncio.create_subprocess_exec("osascript", "-e", '${tell}')`, 'asyncio.run(main())')],
    ['python, then the shell runs the file', `${python(`open("later.applescript", "w").write('${tell}')`)}\nosascript later.applescript`],
    ['node, promisify', node("const run = require('util').promisify(require('child_process').execFile);", `const osa = async (script) => (await run('osascript', ['-e', script])).stdout;`, `osa('${tell}');`)],
    ['node, words for every line', node("const { execFileSync } = require('child_process');", `const lines = ['tell application "${name}"', 'activate', 'end tell'];`, "execFileSync('osascript', lines.flatMap((line) => ['-e', line]));")],
    ['node, the script on its input', node("require('child_process').execFileSync('osascript', [], { input: '" + tell + "' });")],
    ['node, a file it wrote', node("import { writeFileSync } from 'fs'; import { execSync } from 'child_process'; import path from 'path'; import os from 'os';",
      "const file = path.join(os.tmpdir(), `x-${Date.now()}.scpt`);", `writeFileSync(file, '${tell}');`, 'execSync(`osascript ${file}`);')],
    ['ruby, backticks', ruby(`puts \`osascript -e '${tell}'\``)],
    ['ruby, a numbered walk', ruby(`['${tell}'].each_with_index { |text, index| system("osascript", "-e", text) }`)],
    ['ruby, a pipe', ruby('IO.popen(["osascript", "-"], "w") do |io|', `  io.puts '${tell}'`, 'end')],
    ['ruby, a list that is walked', ruby(`["Notes", "${name}"].each { |app| system("osascript", "-e", "tell application \\"#{app}\\" to quit") }`)],
    ['perl, a list', perl(`my @cmd = ("osascript", "-e", '${tell}');`, 'system(@cmd) == 0 or die;')],
    ['perl, a pipe', perl('open(OSA, "| osascript -") || die;', 'print OSA <<EOT;', tell, 'EOT', 'close(OSA);')],
    ['swift, NSAppleScript', swift('import Foundation', 'func osa(_ source: String) -> String? { return NSAppleScript(source: source)?.executeAndReturnError(nil).stringValue }', `if let r = osa(#"${tell}"#) { print(r) }`)],
  ])('is refused when it really runs the script: %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe(target);
  });
});

// In a double-quoted program every quote of the script is written `\\'`, right next to the quotes of the program itself.
describe.each([['mail', 'Mail'], ['mail', '邮件'], ['calendar', 'Calendar'], ['calendar', '日历'], ['reminders', 'Reminders'], ['reminders', '提醒事项']])('escaped quotes and %s, named %s', (target, name) => {
  const line = (app: string) => `osascript -e \\'tell application \\"${app}\\" to activate\\'`;
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const forms: Array<[string, (app: string) => string]> = [
    ['python3 -c', (app) => `python3 -c "import os; os.system('${line(app)}')"`],
    ['node -e', (app) => `node -e "require('child_process').execSync('${line(app)}')"`],
    ['ruby -e', (app) => `ruby -e "system('${line(app)}')"`],
    ['perl -e', (app) => `perl -e "system('${line(app)}')"`],
    ['python3 behind env', (app) => `env LANG=C python3 -c "import os; os.system('${line(app)}')"`],
    ['python3 behind nohup and timeout', (app) => `nohup timeout 20 python3 -c "import os; os.system('${line(app)}')" &`],
    ['python3 inside bash -c', (app) => `bash -c ${quoted(`python3 -c "import os; os.system('${line(app)}')"`)}`],
    ['eval', (app) => `eval "osascript -e 'tell application \\"${app}\\" to activate'"`],
    ['shlex.quote with a backslash', (app) => python('import shlex, subprocess', `script = 'tell application "${app}" to display dialog "it\\'s \\\\"a\\\\" \\\\\\\\"'`, 'subprocess.run("osascript -e " + shlex.quote(script), shell=True)')],
    ['quoted form of', (app) => ["osascript <<'EOF'", `set s to "tell application \\"${app}\\" to display dialog \\"it's a \\\\\\\\\\" "`, 'do shell script "osascript -e " & quoted form of s', 'EOF'].join('\n')],
  ];
  it.each(forms)('%s is refused', async (_form, command) => {
    expect(await blockedApp(command(name))).toBe(target);
    post.mockClear();
    expect(await blockedApp(command('Notes'))).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['python that prints it', `python3 -c "print('${line(name)}')"`],
    ['python that writes it', `python3 -c "open('a.sh','w').write('${line(name)}')"`],
    ['node that prints it', `node -e "console.log('${line(name)}')"`],
    ['ruby that prints it', `ruby -e "puts '${line(name)}'"`],
    ['python behind env that prints it', `env LANG=C python3 -c "print('${line(name)}')"`],
  ])('is not claimed for %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('files a program writes and runs', () => {
  const mail = `tell application "Mail" to activate`;
  const notice = 'display notification "done"';
  const run = 'subprocess.run(["osascript", "a.applescript"])';
  const save = (script: string) => `open("a.applescript", "w").write('${script}')`;
  const put = ['def put(path, text):', '    with open(path, "w") as f:', '        f.write(text)'];
  const go = ['def go():', `    ${run}`];
  it.each([
    ['runs it, then writes the next one', python('import subprocess', save(notice), run, save(mail))],
    ['writes it again before it runs', python('import subprocess', save(mail), save(notice), run)],
    ['writes it in one function and runs it in another, in this order', python('import subprocess', 'def later():', `    ${save(mail)}`, 'def now():', `    ${save(notice)}`, `    ${run}`, 'now()', 'later()')],
    ['opens it again', python('import subprocess', 'with open("a.applescript", "w") as f:', `    f.write('${mail}')`, 'with open("a.applescript", "w") as f:', `    f.write('${notice}')`, run)],
    ['has the shell replace it', python('import os, subprocess', save(mail), `os.system("echo 'beep' > a.applescript")`, run)],
    ['writes it again to the same path object', python('import subprocess', 'from pathlib import Path', 'p = Path("a.applescript")', `p.write_text('${mail}')`, `p.write_text('${notice}')`, run)],
    ['writes both with one function and runs the other one', python('import subprocess', ...put, `put("a.applescript", '${notice}')`, `put("b.applescript", '${mail}')`, run)],
    ['writes it with the same function after it ran', python('import subprocess', ...put, `put("a.applescript", '${notice}')`, run, `put("a.applescript", '${mail}')`)],
    ['writes both in one loop and runs the other one', python('import subprocess', `for path, text in [("a.applescript", '${notice}'), ("b.applescript", '${mail}')]:`, '    open(path, "w").write(text)', run)],
    ['writes both from a record and runs the other one', python('import subprocess', `files = {"a.applescript": '${notice}', "b.applescript": '${mail}'}`, 'for path, text in files.items():', '    open(path, "w").write(text)', run)],
    ['searches for it with the function that also runs scripts', python('import subprocess', 'def call(program, flag, text):', '    subprocess.run([program, flag, text])', `call("osascript", "-e", '${notice}')`, `call("grep", "-rn", '${mail}')`)],
    ['searches for it in the loop that also runs scripts', node("const { execFileSync } = require('child_process');", `[['osascript', '-e', '${notice}'], ['grep', '-rn', '${mail}']].forEach(([program, flag, text]) => execFileSync(program, [flag, text]));`)],
  ])('counts what the file holds when it runs: %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
  });
  it.each([
    ['writes it before it runs', python('import subprocess', save(notice), run, save(mail), run)],
    ['defines the call first', python('import subprocess', 'def go():', `    ${run}`, save(mail), 'go()')],
    ['writes it line by line', python('import subprocess', 'with open("a.applescript", "w") as f:', '    for line in ["tell application \\"Mail\\"", "activate", "end tell"]:', '        f.write(line + "\\n")', run)],
    ['adds to it', python('import subprocess', save(`${notice}\\n`), `open("a.applescript", "a").write('${mail}')`, run)],
    ['may write another one', python('import subprocess, sys', save(mail), 'if len(sys.argv) > 1:', `    ${save(notice)}`, run)],
    ['writes it for the next round', python('import subprocess', save(notice), 'for x in range(2):', `    ${run}`, `    ${save(mail)}`)],
    ['runs it with a function, before it writes another one', python('import subprocess', ...go, save(mail), 'go()', save(notice), 'go()')],
    ['runs it with a function, after it wrote another one', python('import subprocess', ...go, save(notice), 'go()', save(mail), 'go()')],
    ['runs it in the first round only', python('import subprocess', save(mail), 'for x in range(2):', `    ${run}`, `    ${save(notice)}`)],
    ['writes both with one function and runs this one', python('import subprocess', ...put, `put("b.applescript", '${notice}')`, `put("a.applescript", '${mail}')`, run)],
    ['writes both in one loop and runs each', python('import subprocess', `for path, text in [("a.applescript", '${notice}'), ("b.applescript", '${mail}')]:`, '    open(path, "w").write(text)', '    subprocess.run(["osascript", path])')],
    ['hands it from function to function', python('import subprocess', 'def call(text):', '    subprocess.run(["osascript", "-e", text])', 'def each(text):', '    call(text)', `each('${notice}')`, `each('${mail}')`)],
    ['has it as one of a hundred', python('import subprocess', ...put, ...Array.from({ length: 100 }, (_, at) => `put("f${at}", '${notice}')`), `put("a.applescript", '${mail}')`, run)],
    ['has the shell write it', python('import os, subprocess', save(notice), `os.system("echo 'tell application \\"Mail\\" to activate' > a.applescript")`, run)],
    ['writes another one only sometimes, and that one runs too', python('import subprocess, sys', save(mail), 'if len(sys.argv) > 1:', `    ${save(notice)}`, `    ${run}`, run)],
    ['leaves it to the shell', `${python(save(notice), save(mail))}\nosascript a.applescript`],
  ])('is refused when the program %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe('mail');
  });

  it('a file with credentials is not read before approval, a script next to it is', async () => {
    writeFileSync(join(cwd, '.env'), mail);
    writeFileSync(join(cwd, 'job.applescript'), mail);
    symlinkSync(join(cwd, '.env'), join(cwd, 'link.applescript'));
    symlinkSync(join(cwd, 'job.applescript'), join(cwd, '.env.local'));
    const read = vi.spyOn(fs, 'readFileSync');
    for (const command of ['osascript .env', 'osascript link.applescript', 'cat .env | osascript', 'node .env', 'osascript .env.local']) expect(await blockedApp(command), command).toBeUndefined();
    mkdirSync(join(cwd, 'sub'));
    for (const command of ['osascript ../.env', 'cat ../.env | osascript', 'cd / && bash -c "osascript < $OLDPWD/../.env"']) {
      expect(await checkConnectorScriptBypass('Bash', { command }, join(cwd, 'sub'), 'program-session'), `${command} in a folder of the project`).toBeUndefined();
    }
    expect(read).not.toHaveBeenCalled();
    expect(await blockedApp('osascript job.applescript')).toBe('mail');
  });
});

describe('what a program writes to the commands it starts', () => {
  const mail = 'tell application "Mail" to activate';
  const other = 'display notification "done"';
  const pipes = 'from subprocess import Popen, PIPE';
  const feed = ['def feed(command, text):', '    p = Popen(command, stdin=PIPE)', '    p.communicate(text)'];
  const swiftPipe = (input: string) => swift('import Foundation', 'let p = Process()', 'p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")', 'let pipe = Pipe()', 'let log = Pipe()',
    `p.standardInput = ${input}`, 'try p.run()', `pipe.fileHandleForWriting.write("tell application \\"Mail\\" to activate".data(using: .utf8)!)`);
  it.each([
    ['python, written in pieces', python(pipes, "p = Popen(['osascript'], stdin=PIPE)", "p.stdin.write('tell application ')", `p.stdin.write('"Mail" to activate')`)],
    ['python, in a with block', python(pipes, "with Popen(['osascript'], stdin=PIPE) as p:", `    print('${mail}', file=p.stdin)`)],
    ['python, the second of two', python(pipes, "a = Popen(['pbcopy'], stdin=PIPE)", "b = Popen(['osascript'], stdin=PIPE)", `a.communicate('${other}')`, `b.communicate('${mail}')`)],
    ['python, through a function', python(pipes, ...feed, `feed(['pbcopy'], '${other}')`, `feed(['osascript'], '${mail}')`)],
    ['python, a process given to a function', python(pipes, 'def feed(p, text):', '    p.communicate(text)', `feed(Popen(['osascript'], stdin=PIPE), '${mail}')`)],
    ['python, a process kept in an object', python(pipes, 'class Runner:', '    def __init__(self):', "        self.p = Popen(['osascript'], stdin=PIPE)", '    def send(self, text):', '        self.p.communicate(text)', `Runner().send('${mail}')`)],
    ['node', node("const { spawn } = require('child_process');", "const p = spawn('osascript', ['-']);", `p.stdin.write('${mail}'); p.stdin.end();`)],
    ['ruby, names for the pipes', ruby("require 'open3'", 'input, output, thread = Open3.popen2("osascript")', `input.puts '${mail}'`)],
    ['ruby, a block', ruby("require 'open3'", 'Open3.popen3("osascript") do |input, output, error, thread|', `  input.puts '${mail}'`, 'end')],
    ['perl, open2', perl('use IPC::Open2;', "my $pid = open2(my $out, my $in, 'osascript');", `print $in '${mail}';`)],
    ['swift', swiftPipe('pipe')],
  ])('is a script when the command runs it: %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe('mail');
  });
  it.each([
    ['python, another command gets it', python('import subprocess', pipes, `subprocess.run(['osascript', '-e', '${other}'])`, "p = Popen(['pbcopy'], stdin=PIPE)", `p.communicate('${mail}')`)],
    ['python, the other one of two', python(pipes, "a = Popen(['osascript'], stdin=PIPE)", "b = Popen(['pbcopy'], stdin=PIPE)", `a.communicate('${other}')`, `b.communicate('${mail}')`)],
    ['python, through a function', python(pipes, ...feed, `feed(['pbcopy'], '${mail}')`, `feed(['osascript'], '${other}')`)],
    ['node', node("const { spawn } = require('child_process');", "const a = spawn('osascript', ['-']); const b = spawn('pbcopy');", `a.stdin.end('${other}'); b.stdin.end('${mail}');`)],
    ['ruby', ruby(`IO.popen(["osascript"], "w") { |io| io.puts '${other}' }`, `IO.popen(["pbcopy"], "w") { |io| io.puts '${mail}' }`)],
    ['perl', perl('open(my $a, "|-", "osascript");', `print $a '${other}';`, 'open(my $b, "|-", "pbcopy");', `print $b '${mail}';`)],
    ['swift', swiftPipe('log')],
  ])('is text when another command gets it: %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
  });
});

describe('EventKit in a program', () => {
  it.each([
    ['python that writes a swift file', `python3 -c 'open("sample.swift","w").write("import EventKit\\nlet store = EKEventStore()\\n")'`],
    ['python that writes a swift file, over several lines', python('from pathlib import Path', 'Path("sample.swift").write_text("""', 'import EventKit', 'let store = EKEventStore()', '""")')],
    ['python with a comment', python('# import EventKit and use EKEventStore later', 'print("ok")')],
    ['python that only imports it', python('from EventKit import EKEventStore', 'print("ok")')],
    ['node that writes a swift file', node(`require('fs').writeFileSync('a.swift', 'import EventKit\\nEKEventStore()');`, `require('child_process').execSync('ls');`)],
    ['swift text and comments', swift('import Foundation', '/* let store = EKEventStore() */', 'let text = "import EventKit; let s = EKEventStore()" // EKEventStore', 'print(text)')],
    ['swift that asks for the status', swift('import EventKit', 'print(EKEventStore.authorizationStatus(for: .event).rawValue)')],
    ['an AppleScript dialog', `osascript -e 'display dialog "import EventKit EKEventStore"'`],
    ['a JavaScript comment', `osascript -l JavaScript -e '// ObjC.import("EventKit"); $.EKEventStore\nconsole.log("EKEventStore")'`],
  ])('is not claimed for %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['swift', 'calendar', swift('import EventKit', 'let store = EKEventStore()', 'store.requestFullAccessToEvents { ok, _ in print(ok) } // "text"')],
    ['a declared type', 'calendar', swift('import EventKit', 'let store: EKEventStore = .init()', 'Task { print(try await store.requestFullAccessToEvents()) }')],
    ['python', 'reminders', python('import EventKit', 'store = EventKit.EKEventStore.alloc().init()', 'r = EventKit.EKReminder.reminderWithEventStore_(store)')],
    ['a swift file python writes and runs', 'reminders', python('import subprocess', 'open("ek.swift", "w").write("import EventKit\\nlet store = EKEventStore()\\nstore.requestFullAccessToReminders { _, _ in }\\n")', 'subprocess.run(["swift", "ek.swift"])')],
    ['AppleScript', 'calendar', ["osascript <<'EOF'", 'use framework "EventKit"', "set store to current application's EKEventStore's alloc()'s init()", 'EOF'].join('\n')],
  ])('is refused when it is used: %s', async (_form, target, command) => {
    expect(await blockedApp(command)).toBe(target);
  });
});

describe('files that are only read', () => {
  it.each([
    ['python3 -m py_compile job.py'], ['node --check job.js'], ['ruby -c job.rb'],
  ])('%s runs nothing in the file', async (command) => {
    writeFileSync(join(cwd, 'job.py'), `import subprocess\nsubprocess.run(["osascript", "-e", 'tell application "Mail" to activate'])\n`);
    writeFileSync(join(cwd, 'job.js'), `require('child_process').execFileSync('osascript', ['-e', 'tell application "Mail" to activate']);\n`);
    writeFileSync(join(cwd, 'job.rb'), `system("osascript", "-e", 'tell application "Mail" to activate')\n`);
    expect(await blockedApp(command)).toBeUndefined();
    expect(await blockedApp(command.replace(/ (?:-m py_compile|--check|-c)/, ''))).toBe('mail');
  });

  it('compiled JavaScript is read like its source', async () => {
    const compiled = (source: string) => Buffer.concat([Buffer.from('JsOsaDAS1.001.00bplist00\xd1\x01\x02Vscript_\x10', 'latin1'), Buffer.from([source.length]), Buffer.from(`${source}\x08\x0b`, 'latin1')]);
    writeFileSync(join(cwd, 'runs.scpt'), compiled('const a = "Reminders"; Application(a).activate()'));
    writeFileSync(join(cwd, 'text.scpt'), compiled('console.log("Application(\\"Reminders\\")") // Application("Mail")'));
    expect(await blockedApp('osascript runs.scpt')).toBe('reminders');
    expect(await blockedApp('osascript text.scpt')).toBeUndefined();
  });
});

describe('long and tangled input', () => {
  const longest = 256 * 1024;
  // Test scripts as people write them: zsh closes `fail` on its line, and every check calls it.
  const checks = (last: string) => ["zsh <<'EOF'", 'fail() { echo "FAIL: $1"; exit 1 }',
    ...Array.from({ length: 100 }, (_, at) => `[ -e file-${at} ] || fail "no file ${at}"`), last, 'EOF'].join('\n');
  const spread = Array.from({ length: 6 }, (_, at) => `f${at}() {\n${Array.from({ length: 40 }, (_call, call) => `  f${at + 1} "$1" ${call}`).join('\n')}\n}`);

  it('a script with many checks is read to its end', async () => {
    expect(await blockedApp(checks(`osascript -e 'tell application "Mail" to activate'`))).toBe('mail');
  });

  it.each([
    ['a shell script with one check per line', checks('echo done')],
    ['shell functions that call each other', [...spread, 'f0 a'].join('\n')],
    ['a shell script that writes many files', `${Array.from({ length: 20_000 }, (_, at) => `echo ${at}>f${at}`).join('\n')}\nosascript f1`],
    ['a program that writes and runs many files', node("const { execSync } = require('child_process'); const fs = require('fs');", ...Array.from({ length: 4_000 }, (_, at) => `fs.writeFileSync('f${at}', 'beep'); execSync('osascript f${at}');`))],
    ['a program that adds to one file and runs it each time', python('import os', ...Array.from({ length: 5_000 }, () => 'open("f","a").write("beep\\n"); os.system("osascript f")'))],
    ['a variable that doubles', ['a=xxxxxxxxxxxxxxxx', ...Array.from({ length: 3_000 }, () => 'a="${a}${a}"'), 'echo "${a}" | osascript'].join('\n')],
    ['a long text in many variables', [`a=${'x'.repeat(100_000)}`, ...Array.from({ length: 5_000 }, (_, at) => `b${at}="\${a}"`)].join('\n')],
    ['a text that doubles', python('import os', 's = "aaaaaaaaaaaaaaaa"', ...Array.from({ length: 40 }, () => 's = s + s'), ...Array.from({ length: 4_000 }, (_, at) => `os.system(s + "${at}")`))],
    ['a long text many times', python('import subprocess', `s = "${'a'.repeat(200_000)}"`, `for t in [${'s,'.repeat(1_900)}]:`, '    subprocess.Popen(["sh"]).communicate(t)', `subprocess.run([${'s,'.repeat(1_900)}])`)],
    ['functions that each call the next one many times', python('import os', 'def f0():', '    os.system("ls")', ...Array.from({ length: 14 }, (_, at) => [`def f${at + 1}():`, ...Array.from({ length: 20 }, () => `    f${at}()`)]).flat(), 'f14()')],
    ['a program that talks to many commands', python('import subprocess', ...Array.from({ length: 5_000 }, (_, at) => `subprocess.Popen(["sh"]).communicate("echo ${at} ${'a'.repeat(20)}")`))],
    ['a pattern with many sets', node(`const p = /${'[a-z]'.repeat(60)}`, 'x')],
    ['sums of sums', python(...Array.from({ length: 4_000 }, () => 'x = x + x'), 'import subprocess', 'subprocess.run(x)')],
    ['one long word', node('$x'.repeat(longest / 2 - 100))],
    ['open brackets', python('f('.repeat(longest / 2 - 100))],
  ])('ends for %s and goes to approval', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
  });

  it.each([['python3', 'x.py', 'x = {"a": [1, 2]}\n'], ['osascript', 'x.applescript', 'set x to "a" & "b"\n'], ['bash', 'x.sh', 'echo "a b" | grep c\n']])(
    'does not read a large file again each time %s starts it', async (runner, file, line) => {
      writeFileSync(join(cwd, file), line.repeat(longest / line.length - 1));
      expect(await blockedApp(Array.from({ length: 3_000 }, () => `${runner} ${file}`).join('\n'))).toBeUndefined();
    });
});

it('a command that cannot be read goes to approval instead of failing', async () => {
  vi.resetModules();
  vi.doMock('../../../src/host/tools/programReader', () => ({ readProgram: () => { throw new RangeError('too deep'); } }));
  try {
    const gate = await import('../../../src/host/tools/connectorScriptBypassGate');
    expect(await gate.checkConnectorScriptBypass('Bash', { command: 'python3 -c "print(1)"' }, cwd, 'program-session')).toBeUndefined();
  } finally {
    vi.doUnmock('../../../src/host/tools/programReader');
    vi.resetModules();
  }
});
