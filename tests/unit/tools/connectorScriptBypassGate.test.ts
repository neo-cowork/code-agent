import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
