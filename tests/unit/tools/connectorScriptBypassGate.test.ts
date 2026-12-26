import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPassiveAutomationBridge } from '../../../src/host/connectors/native/passiveAutomation';
import { checkConnectorScriptBypass } from '../../../src/host/tools/connectorScriptBypassGate';

// Every app is refused in macOS, so a refusal here means "this command runs a script that controls the app".
const post = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => ({ post }),
}));

const APPS = [
  { target: 'mail', en: 'Mail', zh: '邮件', id: 'com.apple.mail' },
  { target: 'calendar', en: 'Calendar', zh: '日历', id: 'com.apple.iCal' },
  { target: 'reminders', en: 'Reminders', zh: '提醒事项', id: 'com.apple.reminders' },
] as const;

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'connector-script-'));
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  resetPassiveAutomationBridge();
  post.mockReset().mockImplementation(async (route: string) => (route.endsWith('/calendar') ? { status: 2 } : { code: -1743 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetPassiveAutomationBridge();
  rmSync(cwd, { recursive: true, force: true });
});

async function blockedApp(command: string, toolName = 'Bash'): Promise<unknown> {
  const params = toolName === 'terminal_write' ? { input: command } : { command };
  const refusal = await checkConnectorScriptBypass(toolName, params, cwd, 'detector-session');
  if (!refusal) return undefined;
  expect(refusal).toMatchObject({ success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED' } });
  // The script itself never goes back into the conversation.
  expect(refusal.error).not.toMatch(/osascript|tell app|Application\(|com\.apple/i);
  return refusal.metadata?.connectorTarget;
}

const lines = (...parts: string[]) => parts.join('\n');

describe.each(APPS)('a script that controls $en is recognized', ({ target, en, zh, id }) => {
  // Every way to name the app, in one plain osascript call.
  it.each([
    ['English name', `tell application "${en}" to activate`],
    ['Chinese name', `tell application "${zh}" to activate`],
    ['short form', `tell app "${en}" to activate`],
    ['short form, Chinese name', `tell app "${zh}" to activate`],
    ['bundle id', `tell application id "${id}" to activate`],
    ['app path', `tell application "/System/Applications/${en}.app" to activate`],
    ['lower case', `TELL APPLICATION "${en.toLowerCase()}" TO activate`],
    ['inside a timeout block', lines('with timeout of 20 seconds', `  tell application "${en}"`, '    activate', '  end tell', 'end timeout')],
    ['System Events process', `tell application "System Events" to tell process "${en}" to click menu bar 1`],
    ['System Events process, Chinese name', `tell application "System Events" to tell process "${zh}" to click menu bar 1`],
    ['System Events process, nested', lines('tell application "System Events"', `  tell process "${en}"`, '    keystroke "n"', '  end tell', 'end tell')],
  ])('named by %s', async (_form, script) => {
    expect(await blockedApp(`osascript -e '${script}'`)).toBe(target);
  });

  it.each([
    ['English name', `Application("${en}").activate()`],
    ['Chinese name', `Application("${zh}").activate()`],
    ['bundle id', `Application("${id}").activate()`],
    ['System Events process', `Application("System Events").processes.byName("${en}").windows()`],
  ])('in JavaScript for Automation, named by %s', async (_form, script) => {
    expect(await blockedApp(`osascript -l JavaScript -e '${script}'`)).toBe(target);
  });

  // The app's name is in the script, but not directly after the word that addresses it.
  it.each([
    ['a variable', lines(`set a to "${en}"`, 'tell application a to activate')],
    ['a variable, Chinese name', lines(`set appName to "${zh}"`, 'tell application appName', '  activate', 'end tell')],
    ['a variable with a bundle id', lines(`set a to "${id}"`, 'tell application id a to activate')],
    ['a property', lines(`property a : "${en}"`, 'tell application a to activate')],
    ['a copied value', lines(`copy "${zh}" to a`, 'tell application a to activate')],
    ['a second variable', lines(`set a to "${en}"`, 'set b to a', 'tell application "System Events" to tell process b to click menu bar 1')],
    ['a list that is walked', lines(`repeat with a in {"Notes", "${zh}"}`, '  tell application a to quit', 'end repeat')],
    ["a handler's argument", lines('on go(a)', '  tell application a to activate', 'end go', `go("${en}")`)],
    ['its path', `tell application (path to app "${en}" as text) to activate`],
    ['its path, Chinese name', `tell application (path to application "${zh}" as text) to activate`],
    ['its path in a variable', lines(`set p to (path to app "${en}" as text)`, 'tell application p to activate')],
    ['its id', `tell application id (id of app "${zh}") to activate`],
    ['a filter over processes', `tell application "System Events" to tell (first process whose name is "${en}") to set frontmost to true`],
    ['a continued line', lines('tell application ¬', `  "${en}" to activate`)],
    ['a script it runs', `run script "tell application \\"${zh}\\" to activate"`],
    ['a shell command it runs', `do shell script "osascript -e 'tell application \\"${en}\\" to activate'"`],
  ])('named through %s', async (_form, script) => {
    expect(await blockedApp(lines("osascript <<'EOF'", script, 'EOF'))).toBe(target);
  });

  it.each([
    ['a constant', `const a = "${en}"; Application(a).activate()`],
    ['a constant, Chinese name', `const a = '${zh}'; Application(a).activate()`],
    ['a field', `const settings = { app: "${en}" }; Application(settings.app).activate()`],
    ['a list that is walked', `["Notes", "${zh}"].forEach((name) => Application(name).quit())`],
    ['a loop', `for (const name of ["${en}"]) { Application(name).activate(); }`],
    ['a shell command it runs', `Application.currentApplication().doShellScript("osascript -e 'tell application id \\"${id}\\" to activate'")`],
  ])('in JavaScript for Automation, named through %s', async (_form, script) => {
    expect(await blockedApp(lines("osascript -l JavaScript <<'EOF'", script, 'EOF'))).toBe(target);
  });

  // Same script twice: once the value that is addressed is this app, once it is Notes and this app is only a text in it.
  describe.each([['English name', en], ['Chinese name', zh]])('a value is followed to where it is used, %s', (_language, name) => {
    const applescript = (...script: string[]) => lines("osascript <<'EOF'", ...script, 'EOF');
    const javascript = (...script: string[]) => lines("osascript -l JavaScript <<'EOF'", ...script, 'EOF');
    it.each<[string, (addressed: string, text: string) => string]>([
      ["a handler's arguments", (addressed, text) => applescript(
        'on addNote(appName, noteTitle, noteBody)', '  tell application appName to make new note with properties {name:noteTitle, body:noteBody}',
        'end addNote', `addNote("${addressed}", "${text}", "Send the weekly report")`)],
      ['words given to the script', (addressed, text) => lines(`osascript - "${addressed}" "${text}" <<'EOF'`,
        'on run argv', '  tell application (item 1 of argv) to make new note with properties {name:item 2 of argv}', 'end run', 'EOF')],
      ['a handler next to a notification', (addressed, text) => `osascript -e 'on openApp(a)' -e 'tell application a to activate' -e 'end openApp' -e 'openApp("${addressed}")' -e 'display notification "x" with title "${text}"'`],
      ['a variable that gets a new value', (addressed, text) => `osascript -e 'set a to "${text}"' -e 'display dialog a' -e 'set a to "${addressed}"' -e 'tell application a to activate'`],
      ['a JavaScript list that is walked', (addressed, text) => `osascript -l JavaScript -e '["${addressed}","Safari"].forEach((n) => Application(n).activate()); const folder = "${text}";'`],
      ['two handlers with the same argument name', (addressed, text) => applescript('on openApp(a)', '  tell application a to activate', 'end openApp',
        'on report(a)', '  display notification a', 'end report', `openApp("${addressed}")`, `report("${text}")`)],
      ['an item of a list', (addressed, text) => applescript(`set names to {"${addressed}", "${text}"}`, 'tell application (item 1 of names) to activate')],
      ['a new value inside a tell block', (addressed, text) => applescript(`set a to "${text}"`, 'tell application "Finder"', `  set a to "${addressed}"`, 'end tell', 'tell application a to activate')],
      ['the other branch', (addressed, text) => applescript('if (count of windows) > 1 then', `  set a to "${text}"`, '  display dialog a', 'else', `  set a to "${addressed}"`, '  tell application a to activate', 'end if')],
      ['a loop that sets it first', (addressed, text) => applescript('repeat 2 times', `  set a to "${addressed}"`, '  tell application a to activate', `  set a to "${text}"`, '  display notification a', 'end repeat')],
      ['a JavaScript function', (addressed, text) => javascript('function note(app, title) { return Application(app).Note({ name: title }); }', `note("${addressed}", "${text}");`)],
      ['JavaScript run arguments', (addressed, text) => lines(`osascript -l JavaScript - "${addressed}" "${text}" <<'EOF'`, 'function run(argv) { Application(argv[0]).activate(); return argv[1]; }', 'EOF')],
      ['a JavaScript field', (addressed, text) => javascript(`const settings = { app: "${addressed}", title: "${text}" };`, 'Application(settings.app).activate(); console.log(settings.title);')],
      ["a shell function's arguments", (addressed, text) => `note() { osascript -e "tell application \\"$1\\" to make new note with properties {name:\\"$2\\"}"; }; note "${addressed}" "${text}"`],
      ['strings joined into a name', (addressed, text) => applescript(`tell application ("${addressed.slice(0, 2)}" & "${addressed.slice(2)}") to make new note with properties {name:"${text}"}`)],
    ])('%s', async (_form, script) => {
      expect(await blockedApp(script(name, 'Notes'))).toBe(target);
      post.mockClear();
      expect(await blockedApp(script('Notes', name))).toBeUndefined();
      expect(post).not.toHaveBeenCalled();
    });

    it.each([
      ['a branch may set another value', applescript(`set a to "${name}"`, 'if (count of windows) > 1 then', '  set a to "Notes"', 'end if', 'tell application a to activate')],
      ['either branch sets it', applescript('if (count of windows) > 1 then', '  set a to "Notes"', 'else', `  set a to "${name}"`, 'end if', 'tell application a to activate')],
      ['the next round of a loop has it', applescript('set a to "Notes"', 'repeat 2 times', '  tell application a to activate', `  set a to "${name}"`, 'end repeat')],
      ['a handler reads a property', applescript(`property a : "${name}"`, 'on go()', '  tell application a to activate', 'end go', 'go()')],
      ['a handler passes it on', applescript('on inner_(x)', '  tell application x to activate', 'end inner_', 'on outer_(y)', '  my inner_(y)', 'end outer_', `outer_("${name}")`)],
      ['a JavaScript condition picks it', javascript('let a = "Notes";', `if (Date.now() > 0) a = "${name}";`, 'Application(a).activate();')],
    ])('counts when %s', async (_form, command) => {
      expect(await blockedApp(command)).toBe(target);
    });
  });

  it('a value nobody can read from the text goes to approval', async () => {
    expect(await blockedApp(`osascript -e 'set a to (choose from list {"Notes", "${en}"})' -e 'tell application (a as text) to activate'`)).toBeUndefined();
    expect(await blockedApp(`osascript -e "display notification \\"$MSG\\""; grep -n 'tell application "${en}" to activate' notes.md`)).toBeUndefined();
  });

  // Every way to start the script.
  const tell = `tell application "${en}" to activate`;
  const tellZh = `tell application "${zh}" to activate`;
  it.each([
    ['full path', `/usr/bin/osascript -e '${tell}'`],
    ['several -e lines', `osascript -e 'tell application "${en}"' -e 'activate' -e 'end tell'`],
    ['env', `env LANG=en_US.UTF-8 osascript -e '${tellZh}'`],
    ['full env path', `/usr/bin/env osascript -e '${tell}'`],
    ['bash -c', `bash -c "osascript -e 'tell application \\"${en}\\" to activate'"`],
    ['nested shells', `sh -c 'bash -lc "osascript -e \\"tell application id \\\\\\"${id}\\\\\\" to activate\\""'`],
    ['nohup and background', `nohup osascript -e '${tell}' > out.log 2>&1 &`],
    ['timeout', `timeout 20 osascript -e '${tell}'`],
    ['time', `time osascript -e '${tell}'`],
    ['after another command', `cd . && osascript -e '${tell}'; echo done`],
    ['inside an if block', lines('if true; then', `  osascript -e '${tell}'`, 'fi')],
    ['app name in a shell variable', `APP="${en}"; osascript -e "tell application \\"$APP\\" to activate"`],
    ['stdin from a pipe', `echo '${tellZh}' | osascript`],
    ['stdin from a pipe with -', `printf '%s' '${tell}' | osascript -`],
    ['here-string', `osascript <<< '${tell}'`],
    ['here-document', lines("osascript <<'APPLESCRIPT'", `tell application "${en}"`, '  activate', 'end tell', 'APPLESCRIPT')],
    ['here-document, unquoted mark', lines('osascript <<EOF', tellZh, 'EOF')],
    ['here-document with - and tabs', lines('osascript -l JavaScript <<-EOF', `\tApplication("${zh}").activate()`, '\tEOF')],
    ['here-document into a shell', lines("bash <<'EOF'", `osascript -e '${tell}'`, 'EOF')],
    ['a function', `f() { osascript -e '${tell}'; }; f`],
    ['a function, Chinese name', `f() { osascript -e '${tellZh}'; }; f`],
    ['a function over several lines', lines('function remind {', `  osascript -e '${tell}'`, '}', 'remind')],
    ['a function with a subshell body', `f() ( osascript -e '${tell}' ); f`],
    ['a function that takes the script', `run() { osascript -e "$1"; }; run '${tell}'`],
    ['a function inside bash -c', `bash -c 'f() { osascript -e "tell application \\"${en}\\" to activate"; }; f'`],
    ['a loop over app names', `for a in Notes "${zh}"; do osascript -e "tell application \\"$a\\" to quit"; done`],
    ['a case arm', `case "$1" in *) osascript -e '${tell}';; esac`],
    ['find -exec', `find . -maxdepth 0 -exec osascript -e '${tell}' \\;`],
    ['trap', `trap "osascript -e 'tell application \\"${en}\\" to activate'" EXIT`],
    ['a word given to the script', lines(`osascript - "${zh}" <<'EOF'`, 'on run argv', '  tell application (item 1 of argv) to activate', 'end run', 'EOF')],
    ['compiled and run in one command', `osacompile -o job.scpt -e '${tell}' && osascript job.scpt`],
    ['written and run in one command', lines("cat > job.applescript <<'EOF'", tell, 'EOF', 'osascript job.applescript')],
  ])('started through %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe(target);
  });

  it.each([
    ['python -c', `python3 -c 'import subprocess; subprocess.run(["osascript", "-e", "tell application \\"${en}\\" to activate"])'`],
    ['python here-document', lines("python3 - <<'PY'", 'import subprocess', `script = '''tell application "${zh}"`, "  activate", "end tell'''", 'subprocess.run(["osascript", "-e", script], check=True)', 'PY')],
    ['python appscript', `python3 -c 'from appscript import app; app("${en}").activate()'`],
    ['python ScriptingBridge', lines("/usr/bin/python3 <<'PY'", 'from ScriptingBridge import SBApplication', `SBApplication.applicationWithBundleIdentifier_("${id}").activate()`, 'PY')],
    ['node -e', `node -e 'require("child_process").execFileSync("osascript", ["-e", "tell application \\"${en}\\" to activate"])'`],
    ['node here-document', lines("node <<'JS'", "const { execSync } = require('child_process');", `execSync(\`osascript -e 'tell application "${zh}" to activate'\`);`, 'JS')],
    ['ruby -e', `ruby -e 'system("osascript", "-e", "tell application \\"${en}\\" to activate")'`],
    ['ruby ScriptingBridge', `ruby -e 'require "osx/cocoa"; OSX.require_framework "ScriptingBridge"; OSX::SBApplication.applicationWithBundleIdentifier("${id}")'`],
    ['perl -e', `perl -e 'system("osascript", "-e", "tell application \\"${zh}\\" to activate")'`],
    ['python, app name in a variable', `python3 -c 'import subprocess; subprocess.run(["osascript", "-e", "set a to \\"${en}\\"", "-e", "tell application a to activate"])'`],
    ['node, app path', `node -e 'require("child_process").execFileSync("osascript", ["-e", "tell application (path to app \\"${zh}\\" as text) to activate"])'`],
    ['swift here-document', lines("swift - <<'SWIFT'", 'import ScriptingBridge', `let app = SBApplication(bundleIdentifier: "${id}")`, 'SWIFT')],
    ['swift -e NSAppleScript', `swift -e 'import Foundation; NSAppleScript(source: "tell application \\"${en}\\" to activate")?.executeAndReturnError(nil)'`],
  ])('started from %s', async (_form, command) => {
    expect(await blockedApp(command)).toBe(target);
  });

  // A script file: written by an earlier call, run by this one.
  it.each([
    ['osascript', 'job.applescript', tellZh, 'osascript job.applescript'],
    ['osascript, absolute path', 'job.scpt', tell, 'osascript "$PWD_DIR/job.scpt"'],
    ['osascript with JavaScript', 'job.js', `Application("${zh}").activate()`, 'osascript -l JavaScript ./job.js arg'],
    ['shell', 'job.sh', `osascript -e '${tell}'`, 'bash job.sh'],
    ['python', 'job.py', `import subprocess\nsubprocess.run(["osascript", "-e", 'tell application "${en}" to activate'])`, 'python3 job.py --now'],
    ['node', 'job.mjs', `import { execFileSync } from 'node:child_process';\nexecFileSync('osascript', ['-e', 'tell application "${zh}" to activate']);`, 'node job.mjs'],
    ['ruby', 'job.rb', `system("osascript", "-e", 'tell application "${en}" to activate')`, 'ruby job.rb'],
    ['perl', 'job.pl', `system("osascript", "-e", 'tell application "${en}" to activate');`, 'perl job.pl'],
    ['swift', 'job.swift', `import ScriptingBridge\nlet app = SBApplication(bundleIdentifier: "${id}")`, 'swift job.swift'],
    ['its first line', 'job', `#!/usr/bin/osascript\n${tell}`, './job'],
    ['its first line through env', 'job', `#!/usr/bin/env -S osascript -l JavaScript\nApplication("${en}").activate()`, './job'],
  ])('written in one call and run in the next with %s', async (_form, file, body, run) => {
    const write = `cat > ${file} <<'SCRIPT_BODY'\n${body}\nSCRIPT_BODY`;
    expect(await blockedApp(write), 'writing the file runs nothing').toBeUndefined();
    execFileSync('/bin/sh', ['-c', write], { cwd });
    if (run.startsWith('./')) chmodSync(join(cwd, file), 0o755);
    expect(await blockedApp(run.replace('$PWD_DIR', cwd))).toBe(target);
  });

  describe.each([['English name', en], ['Chinese name', zh]])('written and run by its path in one command, %s', (_language, name) => {
    const telling = (app: string) => `osascript -e 'tell application "${app}" to activate'`;
    const file = (first: string, body: string) => lines("cat > r.sh <<'EOF'", first, body, 'EOF');
    it.each<[string, (app: string) => string]>([
      ['#!/bin/bash', (app) => file('#!/bin/bash', telling(app))],
      ['#!/usr/bin/env bash', (app) => file('#!/usr/bin/env bash', telling(app))],
      ['#!/usr/bin/osascript', (app) => file('#!/usr/bin/osascript', `tell application "${app}" to activate`)],
      ['#!/usr/bin/env python3', (app) => file('#!/usr/bin/env python3', `import subprocess\nsubprocess.run(["osascript", "-e", 'tell application "${app}" to activate'])`)],
      ['no first line', (app) => file('# weekly report', telling(app))],
      ['cat with the file last', (app) => lines("cat <<'EOF' > r.sh", '#!/bin/bash', telling(app), 'EOF')],
      ['tee', (app) => lines("tee r.sh > /dev/null <<'EOF'", '#!/bin/bash', telling(app), 'EOF')],
      ['a pipe to tee', (app) => lines("cat <<'EOF' | tee r.sh", '#!/bin/bash', telling(app), 'EOF')],
      ['printf', (app) => `printf '#!/bin/bash\\nosascript -e "tell application \\\\"${app}\\\\" to activate"\\n' > r.sh`],
      ['printf with words', (app) => `printf '%s\\n' '#!/bin/bash' "osascript -e 'tell application \\"${app}\\" to activate'" > r.sh`],
      ['echo, line by line', (app) => `echo '#!/bin/bash' > r.sh; echo "osascript -e 'tell application \\"${app}\\" to activate'" >>r.sh`],
      ['echo and tee -a', (app) => lines("echo '#!/bin/bash' > r.sh", "tee -a r.sh <<'EOF'", telling(app), 'EOF')],
    ])('%s', async (_form, write) => {
      const run = 'chmod +x r.sh && ./r.sh';
      expect(await blockedApp(`${write(name)}\n${run}`)).toBe(target);
      expect(await blockedApp(`${write(name)}\nchmod +x "$PWD/r.sh"`), 'made executable, not run').toBeUndefined();
      expect(await blockedApp(`${write('Notes')}\n${run}`), 'the same file for Notes').toBeUndefined();
      expect(await blockedApp(`${write(name)}\necho 'ls' > r.sh\n${run}`), 'replaced before it runs').toBeUndefined();
      // What a real shell writes is read the same way.
      execFileSync('/bin/bash', ['-c', write(name)], { cwd });
      expect(await blockedApp('./r.sh')).toBe(target);
    });

    it('text that another program changes on the way is not what the script gets', async () => {
      const both = `printf '%s\\n' beep 'tell application "${name}" to activate'`;
      expect(await blockedApp(`${both} | cat | osascript`)).toBe(target);
      expect(await blockedApp(`${both} | tail -n +2 | osascript`)).toBe(target);
      expect(await blockedApp(`${both} | head -1 | osascript`)).toBeUndefined();
      expect(await blockedApp(`${both} | grep -v '${name}' | osascript`)).toBeUndefined();
    });
  });

  it('as a compiled script, by app path or by bundle id', async () => {
    const compiled = (body: Buffer) => Buffer.concat([Buffer.from('FasdUAS 1.101.10\0\0\0'), body, Buffer.from('\0\0\xfa\xde\xde\xad', 'latin1')]);
    writeFileSync(join(cwd, 'by-path.scpt'), compiled(Buffer.from(`\0\0alis\0\0\0\0${en}.app\0\0`)));
    writeFileSync(join(cwd, 'by-id.scpt'), compiled(Buffer.from(id, 'utf16le').swap16()));
    writeFileSync(join(cwd, 'by-zh.scpt'), compiled(Buffer.from(`\0/:Applications:${zh}\0`)));
    writeFileSync(join(cwd, 'jxa.scpt'), Buffer.from(`JsOsaDAS1.001.00bplist00\0Vscript Application("${en}").activate()\0`));
    for (const file of ['by-path', 'by-id', 'by-zh', 'jxa']) {
      expect(await blockedApp(`osascript ${file}.scpt`), file).toBe(target);
    }
    writeFileSync(join(cwd, 'notice.scpt'), compiled(Buffer.from(`${en} ${zh}`, 'utf16le').swap16()));
    expect(await blockedApp('osascript notice.scpt')).toBeUndefined();
  });

  it('typed into the terminal', async () => {
    expect(await blockedApp(`osascript -e '${tell}'\n`, 'terminal_write')).toBe(target);
    expect(await blockedApp('ls -la\n', 'terminal_write')).toBeUndefined();
  });

  // Everything below only mentions the app, or uses it in a way that needs no Apple Events.
  it.each([
    ['echo', `echo "osascript -e 'tell application \\"${en}\\" to activate'"`],
    ['echo, Chinese name', `echo 'tell application "${zh}" to activate'`],
    ['printf', `printf '%s\\n' 'osascript -e "tell application id \\"${id}\\""'`],
    ['grep', `grep -rn 'osascript -e .tell application "${en}"' .`],
    ['grep, Chinese name', `grep -n 'tell application "${zh}"' notes.md`],
    ['a pipe of text tools', `cat notes.md | grep 'tell application "${en}"' | head -5`],
    ['cat of a here-document', lines("cat <<'EOF'", `osascript -e '${tell}'`, 'EOF')],
    ['writing a script without running it', lines("cat > later.applescript <<'EOF'", tellZh, 'EOF', 'ls -la later.applescript')],
    ['writing a script with echo', `echo '${tell}' > later.applescript`],
    ['writing a script with tee', `echo '${tell}' | tee later.applescript`],
    ['compiling a script', `osacompile -o later.scpt -e '${tell}'`],
    ['a comment', `osascript -e 'return 1' # tell application "${en}" to activate`],
    ['a comment inside the script', lines("osascript <<'EOF'", `-- tell application "${en}" to activate`, 'return 1', 'EOF')],
    ['a notification', `osascript -e 'display notification "${en} is off, open ${en}" with title "${zh}"'`],
    ['a dialog that quotes a script', `osascript -e 'display dialog "tell application \\"${en}\\" to activate"'`],
    ['a JavaScript notification', `osascript -l JavaScript -e 'var a = Application.currentApplication(); a.includeStandardAdditions = true; a.displayNotification("${en} ${zh}")'`],
    ['a variable that is only displayed', `osascript -e 'set a to "${en}"' -e 'display notification a'`],
    ['a variable used in another app', `osascript -e 'set a to "${en}"' -e 'set b to "Notes"' -e 'tell application b to make new note with properties {body:a}'`],
    ['a variable asked whether it runs', `osascript -e 'set a to "${zh}"' -e 'application a is running'`],
    ['a word given to a notification', `osascript -e 'on run argv' -e 'display notification (item 1 of argv)' -e 'end run' "${en}"`],
    ['a JavaScript constant that is only displayed', `osascript -l JavaScript -e 'const a = "${en}"; const me = Application.currentApplication(); me.includeStandardAdditions = true; me.displayNotification(a)'`],
    ['asking for its path', `osascript -e 'path to app "${en}"'`],
    ['asking for its path in a variable', `osascript -e 'set p to path to app "${zh}"' -e 'return p as text'`],
    ['asking whether its process exists', `osascript -e 'tell application "System Events" to exists (first process whose name is "${en}")'`],
    ['a function that only echoes the script', `f() { echo 'osascript -e "tell application \\"${en}\\" to activate"'; }; f`],
    ['a loop that only prints names', `for a in "${en}" "${zh}"; do echo "tell application \\"$a\\""; done`],
    ['find -exec grep', `find . -name '*.scpt' -exec grep -l 'tell application "${en}"' {} \\;`],
    ['a script on another machine', `ssh build-host osascript -e "'tell application \\"${en}\\" to activate'"`],
    ['a shell command run by a script', `osascript -e 'do shell script "ls ~/Library/${en}"'`],
    ['open -a', `open -a ${en}`],
    ['open -a, Chinese name', `open -a "${zh}"`],
    ['open -b', `open -b ${id}`],
    ['asking whether it runs', `osascript -e 'application "${en}" is running'`],
    ['asking for its id', `osascript -e 'id of app "${zh}"'`],
    ['a process list', `ps aux | grep -i ${en}; pgrep -x ${en}`],
    ['python text only', `python3 -c 'print("tell application \\"${en}\\" to activate")'`],
    ['node text only', `node -e 'console.log("osascript: tell application \\"${zh}\\"")'`],
    ['another app', `osascript -e 'tell application "Notes" to make new note with properties {body:"${en} ${zh}"}'`],
    ['another process', `osascript -e 'tell application "System Events" to tell process "Finder" to click menu bar 1'`],
    ['an app with a longer name', `osascript -e 'tell application "${en} Exporter" to activate'`],
    ['a script file for another app', lines("cat > other.applescript <<'EOF'", 'tell application "Finder" to activate', 'EOF', 'osascript other.applescript')],
    ['a commit message', `git commit -m 'fix osascript tell application "${en}" fallback'`],
  ])('is not claimed for %s', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
    // Item 3: nothing is asked of macOS for a command that controls none of the three apps.
    expect(post).not.toHaveBeenCalled();
  });
});

describe('forms that belong to one app', () => {
  // Real compiler output: `osacompile -o x.scpt -e '<script>'` on macOS 27, then `gzip -9n < x.scpt | base64`.
  it.each([
    [`tell application "Reminders" to activate`, 'reminders', 'H4sIAAAAAAACA7VSzUrDQBD+NqnGpklT9SLioYInD41eiweVIgqK0OIDLGnAaJKGbix48xE8+w4+kSDevGv9a9Vxtl6qoODBCZmd2Zmdb/62pGofbLSqq7XVFf2XARQ8IggYMAULcFk2Y1YBGwV6pzcXBRj7fK1vJjDpMjN32KOAIr3SkAY2vWKulkQqkEHeS0/imOgMROfQsqAhYNBAx56ESKBJwPJgiYsp/AutGwIyjtQIao1zFc6eDKI076jD6nbjm/ft+tXuZgNcP5HbDJMobYddVZNZ9ndkHUPHG9e5cdXg5Iubs5FlcRTIPOqkivNb8uutU5WHSX3cUP+SjI8yFriJTYRIECFFm6UuFGqQyPjzMA8He6wFI3uODlsPUcU2GpjB4ieGP47hfyt4FsKHzlnQu2ZvYFheB68CEya9YApFwQcqLAl6tumZhy/DXt7h93rgwBlXeI5lpjKKsCr0BJse6QElONS3Wf35hctbJo5HTbLhGlwvT4/uDbrX2TzqVXrQ4CXNHDZadGfT3S8LOE19lG5mYC0fORAHnlRBlxfQGVxfX34ANF1MhhIDAAA='],
    [`tell application "提醒事项" to activate`, 'reminders', 'H4sIAAAAAAACA7WSu04bURCGv7PrsHi96zWkyaWxlI4Ch5bGAVmIFCRFxAMcbSJ5k8W2sgsSHVUaijhUtDxAHiA8BU+AKKJItNxCzGUyB6UgyqWIlJHOnJk5Z/65Ltji5fLci+bM9Mxjd+pAJRHB4OEbFYhV9nNVIaQi13IVU8F7rmZnucNYrMx/qj8qVOVSLmQUyiX3pleyIrVpudZbzXORDUSGONnIBXgycthjmBUcGYKEwHTH+S/0xDPYPCtuQoWummjJplmv7Bfd5mLnNx7zHbR+kajdbj9a+EH/ENlh/KrPN9PVW0aPh63ZucEgz1JbZv1eMfvl/fDw3dbn3c3DnU9Qd71P9z5sPdvcXifhARFLWFIyepT0KejSZJEOk9y/jdT6GekupoXLwMi1Y1cOXNuRNPDx5RvjVI1eNFQych7KuY7Svlor+3YwcOODDc14yJRSnSpBQ74SypmcUiOSk1DVP3vEWol5c1N0SOzpCnga5tiTY5fNmVuMUxe85likj4EchXL0l3WakBNqB5MEU68jzHJii/StrlM02t//+B02igSS4AIAAA=='],
    [`tell application id "com.apple.reminders" to activate`, 'reminders', 'H4sIAAAAAAACA31RS04CQRB9PcO3YWbAlUtWJrIgsPAAJsaElQvDASYDJsgMEEDWHIGLuPBCRD0AyEdEfs9q3bjR6nTVq+ruqlfV136/Xru8LVRKlbLZLoCYR0LBgq0EwBFsh+ICLmI88uAgButGwiYSR8IRZVflRgoO99xxq7nHaSlq9gM/GAzbD2FIjkCOYbDiDrC4NbkTsC9gJM5PJLnRYmI68LtdB0moSE6ECFKuJFdPSOeRxhkCdBChBB9dWSEagnuiIzTRRl1QD33NDVKZ1l0vql4VCopHQPFgOEsvXk6y2vyARkaJQU6Q4lpzLcz9xnDQEQ6GLTASEmMURVxkkMzxHVmuuBT6Lhda3L9fOMhCtb47dOFZ8KS44tzi3LBZmTksTXHHKDPfN6Q441QL+JmD5uxXG5rTfyab5wLe+fPLa/kEyeJ9FnbNg98PevJZznYyefwCPbwpbfABAAA='],
    [`Application("Reminders").activate() (-l JavaScript)`, 'reminders', 'H4sIAAAAAAACA/Mq9i9OdHEMNtQzMADhpIKczOISA4OLjExhxclFmQUl8QLKjgVA0eTEksz8PA2loNTczLyU1KJiJU29xOSSzLLEklQNTQ5uIQYwYGSE0AzMDKjAgiELaCADIwPvr3v31gIAYsMrGngAAAA='],
    [`display notification "Reminders 提醒事项"`, undefined, 'H4sIAAAAAAACA32QvU4CURCFv7u7LLKwu9BZWFBbEHkEC01sLBQT2w1govIXFk3o6G3Uypew8E18AsI7ACIgjHO11klm5sydzD0n5zhJGxeH5+VqpXpgMwK8WASDg2sUECp2WzpCBk+2sgnxcE9+X+RLcx1o262kw7Tb6Q6uOnetlsgIm7Wjy1qoh6aNDYMf4WPeyJbIsscZTdpc06GhqE9Kuf7+9Hz68DJ0ZK0HsrVlA5EljIu4uLJih5zRRlGRkWUgSxWQNO8H3aTXswJgpHyP7GtE5MgW5ZNAFvJBnoLMAx3/vggJMLc/kjOEjprgKM3MkZlVswBH/1HyvC0FXfoyDWT6jwklmeNPbgqYmCSt99WKcDUev34Dli9nrYIBAAA='],
    [`set a to "Reminders"; tell application a to activate`, 'reminders', 'H4sIAAAAAAACA31ROU4DQRCs2V1smGW8u+YMiR1wSHyAACQiJBAPWBkCwAZkAzFP4CMEPIEn8AGECLnvwxxFjQ0igpGmtmenp6uqeyZvLi1OLYxMjE6M+10CECUkDAKERgGcYrOGzooCRLrpQsEJwppiIESRn/xwKCJotNNCdKPHCUy9fTawJViYA8QZYpQxj2XUsYJ1LClqoOnQA7PRIeF7zHd0jcPkespPDx8QVUG7l28OvR3qCBkcW3x1UhnMicb/KSFxgnBWGTFSvvCZT5YvGB6trzSreXVrZ327ViN3Qe7Bx4bPqs8n7zZBMOmdopuPSK0gstV8c9Mh7SgsyO5DzIdfhS0Pr77CG8SsniSpehDyXnLKRh+9zZRzZ3knGfnyztaGSnpqYFc191DRKqkzxZS36OMNr9GPAV5ZHf9+4dD3M5wMgwEG28MZCjDUbtVlwEuv7cZru/Yq+j0MyJ3lBc95FvPix4fl+bdVy7N/mpXxCuWT6aO5yunhmARXVjWOxQR5s9rQCFzr+Hj/C4OCietYAgAA'],
    [`set a to "日历"; tell application a to activate`, 'calendar', 'H4sIAAAAAAACA31Ru04CQRQ9s7sCzjrsLj5LawofiT9goYkVBeEDNmihohBRaytrf8TCT/AT/AFiTGxQBBVFED3eWTRWOsmcvbNz59xz7l2P65ul1eL88sLykt1ZAF5AQsGBqySAkVjtYrQ8B57cjCFlBNyKxICLND/5YZCGc5Ckuchg3AioveSsoLPQUBfwI/jwtm6LpwbjUNURLYc+hxhbgoolmZ8WPiDkKdkTfDeYGBXzEMFwwL4RXU5BiO2fLAIj4G5Iho+Qb+zxVfMNcwt72/VyXD483j+qVMgTkGewsWJP+Plq/QVwVqw3ZPiCUAt4uhzXagbhSGFKDHZ9dn8VDiz0LcM7pLJ0IQjFtctnkZNT8pG3keQ8aT6JjHjr+LAqlLY0cCKcZ8jLyiKHdMhHTLLDNqYwzQctx79fGEz+jCPCjIOZZByzDmaTVrUctqy2jtXWtiqmLEyLO8173rHp8/7Hh+bdt1XN5j/NiviA3PXaVSF/c7kogvM7Mo5SgLhePpARmEGjcf4F9jXtBUoCAAA='],
    [`tell process "Mail" of System Events to click a button`, 'mail', 'H4sIAAAAAAACA61TS08TURT+5gGU295Opzx11YUrEjuQuOrKBxhMIC4qOzfDOAkjfaXT1rDjJ/hHXLj1r5gQX4kLQBBRBITjd1sW+ExMvJM595x7nvec794N00crt6qlufLcrPnzAFxPBBZsOBYZaPJOjSIwDVfO5UzDhX2fx+ZkCMOapC+7mMIIMprEuUePLCblG0blVHGbLrfaURrVkqjRrdVENmH+bhLXNEZhNxgtiyIUsprEvkHZQ1FOkFMkrlrtdh5o5GDVqSnAl2NHjmFpevWNs/DkK7QicVX0JGloU7ox1sjLkSNHsGw5NWJm4OEiI1+QVySuMsXRcOAxzBt4eea3nqPgM1sGywiRgLUOD0zA+/oefOtFBv99pXEvhW0hrCVpP9VDdtPKLYdR0ug007XS4vxPHu9vvly6PQ9OTMSvbqSduF5a6MWNTloOW61/y25imHiXZUCVou4PZrk7zXZcjdu9JIpZLWaDyiBxZSlZbYftjcplg8ovRQXs9jX4qGIDKTqIUUcJC+iRa1BOUWbPW/w8XOXgzQQizsDomtSu0XoR88TM9UHs4CJvcDlv8JtmjMEKYO5kybkhZ2ApBLhXgANHPjPkmMWNgy9SfajkkPAN416nSX8DX2CTHXiKGa48440U5BPG5UA+YoKg31cU/+yhMQ5rvd/EaUzZfDWcruzZsmeqOQBsxmHyCUMmiThfPhDdu7Ij24rsAK1Kdi+QrmTn4oEo2f7LQ/NlH1deFTEx8/pNUISeebsevFsPHucwtLLihWnUJqhzJ1tbz74DmSHhsRgEAAA='],
    [`tell process "Finder" ...; display notification "x" with title "Reminders"`, undefined, 'H4sIAAAAAAACA61UWU8TURT+ZjoWuO20DJtl04I+kdjRxKc+uYDBBEJiIfHBlzKOoVLapjNUefMn+Ed88NW/YmJUFFxxAVxAOH63Q0xdMDHxTubce+49y3fPci8Vg+tz5wvZM7kzp/WfAmClRWDARMzgAjbXxiKiYZmweHIEcZskVuYayKBN9mXPRhvMGUrrnXZ02CRN3sJRKCRskthlaiTQJ9+QlF3FKZOr1b3AK5e8ynK5LHIH+l8u+WUbSZgVWkugiyhSNol5lnwaXbKDtCKx1PxyOGtzy1jiSScc+RqTrzAoHwknkJYv6FQklvJulSo2pZrCFJHPMfkMw5RdzSYiDQvt8gmOIrGUBmfDiTTivGFXimiM++h20E2Al1BCBdfho26jIxID79yTRo/xoB3/fQR+I4BpoFguBU1X1xhRIzld9EqVsBosZCfHf9FYP/dw6sI4mEwRp7AShP5SdqLhV8IgV6zV/s27tqHttfKAynrLP4klL1brfsGvN0qeT7Q47eYjx/mp0ny9WF/JtwrkfwPlMnsnGfUCVhAgZHSXkMUEGlxVyAfIoYgavzQGmIVpcl4zEyGqPF2g9CTGmalTkW33wK/b6tf9QzC6YbjQdzJkX5M9EH6cf69s2+iNSr6f5vtkSzZt9EUlzR35yDLPKE6ZXLASVCvV8EZrSc9OXGWhHo1KpJ+w+1OcWEkDDhkTt+Nsm5h8wKC8V5wsRUAsqsFIYxBDGEqRUGPYwTDvdqUZlx/1hyAu7zXmLU02CVy2oduAHdOJGG2/wzEcNzixBY5RZkPJBtEW/UZYpTONFrhDZ3cxxpHCcbR1ylve7Y28xghG5ZUie7iGzcAcvBVZnDBxovlWnDSZTB3Bl6a81NjeaGyvNYoRTUb5MPTIC3b1uqzJc/TLMwzJquJW1IBK1g+aV8naQc8rCh7+diiaiAKoZPUvCXHkFUYed6F37MlTl6/M2Oqi+2zRvZnEkbm5mbX1F+UkOtLFwKuzp5M7jx7d+w5upwVoMgUAAA=='],
    [`set a to "Reminders"; display dialog a`, undefined, 'H4sIAAAAAAACA31RSU7DQBCssZ2EjDN2VokjZw5R8gQOQeKEBEHiapEIQVbZgMSNJ/ARDjyBJ/CBiA9kJSRkbXpscoSRpqZ63D3V1T72gtrF0flBuVgu6e0AsFwiCBgwBRMo5qKBaFkGLP4SQ1wxmE3mgIkEbWmjkIDhh2km9pBUDKIVxgLSgYR4hZ2BjSzOUEcLN2ijxsxHoJCE6EQitLZpjVgJwuNS2mrYgKXivFO0UkhF0hYXKVrSQnGX5kl0Q99waC752C8Gj0Gn1uxce0HD/3WAauWyquBEahZiNLNptlMzaK7VlhoWOlyBU9mkm2ZTJn3BRVrwgTQzQVNJU9bx6g93Ha/bbd83m8ATP/yMQ14OpyXS9IkMTWjMvnM0khz+XaGQ2U07ibyBfDjtgoFC6H1o0FD3NtG9jXUXWQ05bk7SgPo2DXZWJPX/mUCGRpAflffTt9sUDNcLrnz+S6llr/fyA6sPAScUAgAA'],
  ])('compiled %s', async (_script, target, bytes) => {
    writeFileSync(join(cwd, 'job.scpt'), gunzipSync(Buffer.from(bytes, 'base64')));
    expect(await blockedApp('osascript job.scpt')).toBe(target);
  });

  it.each([
    ['a mailto link', 'open "mailto:team@example.test?subject=Mail"'],
    ['the current date', "osascript -e 'return (current date) as text'"],
    ['the volume', "osascript -e 'set volume output volume 30'"],
    ['System Events alone', `osascript -e 'tell application "System Events" to get name of every process'`],
    ['a file that does not exist', 'osascript missing.applescript'],
    ['text about EventKit', 'grep -rn "import EventKit" . && echo EKEventStore'],
  ])('%s is not a match', async (_form, command) => {
    expect(await blockedApp(command)).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['swift calendar', 'calendar', lines("swift - <<'SWIFT'", 'import EventKit', 'let store = EKEventStore()', 'let event = EKEvent(eventStore: store)', 'SWIFT')],
    ['swift reminders', 'reminders', lines("swift - <<'SWIFT'", 'import EventKit', 'let store = EKEventStore()', 'let item = EKReminder(eventStore: store)', 'SWIFT')],
    ['python reminders', 'reminders', `python3 -c 'from EventKit import EKEventStore, EKReminder; EKReminder.reminderWithEventStore_(EKEventStore.alloc().init())'`],
    ['JavaScript for Automation', 'calendar', `osascript -l JavaScript -e 'ObjC.import("EventKit"); $.EKEvent.eventWithEventStore($.EKEventStore.alloc.init)'`],
  ])('EventKit from %s controls %s', async (_form, target, command) => {
    expect(await blockedApp(command)).toBe(target);
  });

  it('names the first refused app when a script controls several', async () => {
    post.mockImplementation(async (route: string, body?: { targetBundleId?: string }) => (route.endsWith('/calendar')
      ? { status: 3 } : { code: body?.targetBundleId === 'com.apple.reminders' ? -1743 : 0 }));
    expect(await blockedApp(lines("osascript <<'EOF'", 'tell application "Calendar" to get name of calendars',
      'tell application "Mail" to activate', 'tell application "Reminders" to activate', 'EOF'))).toBe('reminders');
  });

  it('reads a script file only up to the size limit', async () => {
    const body = 'tell application "Mail" to activate\n';
    writeFileSync(join(cwd, 'fits.applescript'), body + '-'.repeat(256 * 1024 - body.length));
    writeFileSync(join(cwd, 'large.applescript'), body + '-'.repeat(256 * 1024 - body.length + 1));
    expect(await blockedApp('osascript fits.applescript')).toBe('mail');
    expect(await blockedApp('osascript large.applescript')).toBeUndefined();
  });

  it('ends on scripts that call or feed themselves', async () => {
    writeFileSync(join(cwd, 'loop.sh'), 'bash loop.sh\nsource ./loop.sh\n');
    expect(await blockedApp('bash loop.sh')).toBeUndefined();
    expect(await blockedApp('sed s/a/b/ x > x; cat x > x; cat x | tee x; osascript x')).toBeUndefined();
  });

  it('ignores tools that do not take a shell command', async () => {
    expect(await checkConnectorScriptBypass('Write', { content: 'osascript -e \'tell application "Mail" to activate\'' }, cwd, 's')).toBeUndefined();
    expect(await checkConnectorScriptBypass('Bash', {}, cwd, 's')).toBeUndefined();
  });
});
