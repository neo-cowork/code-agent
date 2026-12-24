import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    ['ruby, a pipe', ruby('IO.popen(["osascript", "-"], "w") do |io|', `  io.puts '${tell}'`, 'end')],
    ['ruby, a list that is walked', ruby(`["Notes", "${name}"].each { |app| system("osascript", "-e", "tell application \\"#{app}\\" to quit") }`)],
    ['perl, a list', perl(`my @cmd = ("osascript", "-e", '${tell}');`, 'system(@cmd) == 0 or die;')],
    ['perl, a pipe', perl('open(OSA, "| osascript -") || die;', 'print OSA <<EOT;', tell, 'EOT', 'close(OSA);')],
    ['swift, NSAppleScript', swift('import Foundation', 'func osa(_ source: String) -> String? { return NSAppleScript(source: source)?.executeAndReturnError(nil).stringValue }', `if let r = osa(#"${tell}"#) { print(r) }`)],
  ])('is refused when it really runs the script: %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe(target);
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
    ['a pattern with many sets', node(`const p = /${'[a-z]'.repeat(60)}`, 'x')],
    ['sums of sums', python(...Array.from({ length: 4_000 }, () => 'x = x + x'), 'import subprocess', 'subprocess.run(x)')],
    ['one long word', node('$x'.repeat(longest / 2 - 100))],
    ['open brackets', python('f('.repeat(longest / 2 - 100))],
  ])('ends for %s and goes to approval', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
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
