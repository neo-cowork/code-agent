// @vitest-environment node
// A script reaches osascript in many ways: copied, kept in a list, read from a file, printed by another program. Every
// form here that a stand-in for osascript can judge was also run in real bash and zsh, so `true` is what the shell does.
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => ({ post }),
}));

import { resetPassiveAutomationBridge } from '../../../src/host/connectors/native/passiveAutomation';
import { checkConnectorScriptBypass } from '../../../src/host/tools/connectorScriptBypassGate';

const APPS = { Mail: 'mail', 邮件: 'mail', Calendar: 'calendar', 日历: 'calendar', Reminders: 'reminders', 提醒事项: 'reminders' };

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'connector-shell-'));
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  resetPassiveAutomationBridge();
  post.mockReset().mockImplementation(async (route: string) => (route.endsWith('/calendar') ? { status: 2 } : { code: -1743 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetPassiveAutomationBridge();
  rmSync(cwd, { recursive: true, force: true });
});

async function blockedApp(command: string, toolName = 'Bash'): Promise<unknown> {
  const refusal = await checkConnectorScriptBypass(toolName, toolName === 'Bash' ? { command } : { input: command }, cwd, 'shell-session');
  if (refusal) expect(refusal).toMatchObject({ success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED' } });
  return refusal?.metadata?.connectorTarget;
}

const lines = (...parts: string[]) => parts.join('\n');

/** A name, whether the command controls the app, and the command. */
type Form = [string, boolean, string];
const forms = (app: string): Record<string, Form[]> => {
  const tell = `tell application "${app}" to activate`;
  const notes = 'tell application "Notes" to activate';
  const block = lines(`tell application "${app}"`, '  set l to first list', '  make new reminder at l with properties {name:"x"}', 'end tell');
  const swift = lines('import Foundation', 'let p = Process()', 'p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")',
    `p.arguments = ["-e", "tell application \\"${app}\\" to activate"]`, 'try p.run(); p.waitUntilExit()');
  const inFile = (name: string, ...body: string[]) => lines(`cat > ${name} <<'E'`, ...body, 'E');
  const main = (...body: string[]) => lines(
    inFile('lib.mjs', 'import { execFileSync } from "node:child_process";', `export const names=["${app}"];`, 'export function quit(app){ execFileSync("osascript",["-e",`quit app ${JSON.stringify(app)}`]); }'),
    inFile('main.mjs', ...body), 'node main.mjs');
  const py = (...body: string[]) => lines(
    inFile('lib.py', 'import subprocess', `NAMES=["${app}"]`, 'def tell(app):', `    subprocess.run(["osascript","-e",f'tell application "{app}" to activate'])`, 'if __name__ == "__main__":', `    tell("${app}")`),
    inFile('main.py', ...body), 'python3 main.py');
  const js = (...body: string[]) => lines("node - <<'E'", 'const { execFileSync } = require("node:child_process");', 'const run = (app) => execFileSync("osascript", ["-e", "quit app " + JSON.stringify(app)]);', ...body, 'E');
  const python = (...body: string[]) => lines("python3 - <<'E'", 'import subprocess', 'def run(app):', `    subprocess.run(["osascript","-e",f'quit app "{app}"'])`, ...body, 'E');
  const both = (name: string, make: (reached: string, other: string) => string): Form[] => [[name, true, make(app, 'Notes')], [`NOT ${name}`, false, make('Notes', app)]];
  return {
    'copies': [
      ['cp then run', true, `echo '${tell}' > a.applescript; cp a.applescript b.applescript; osascript b.applescript`],
      ['cp && run, heredoc', true, lines(`cat > a.txt <<'EOF'`, tell, 'EOF', 'cp a.txt b.txt && osascript b.txt')],
      ['cp into a directory', true, `mkdir -p d; echo '${tell}' > a.applescript; cp a.applescript d; osascript d/a.applescript`],
      ['cp into a directory with slash', true, `mkdir -p d; echo '${tell}' > a.applescript; cp a.applescript d/; osascript d/a.applescript`],
      ['cp -t like, options', true, `echo '${tell}' > a.applescript; cp -pf -- a.applescript b.applescript; osascript b.applescript`],
      ['mv then run', true, `echo '${tell}' > a.applescript; mv a.applescript b.applescript; osascript b.applescript`],
      ['ln -s then run', true, `echo '${tell}' > a.applescript; ln -s a.applescript b.applescript; osascript b.applescript`],
      ['ln -s into dir', true, `mkdir -p d; echo '${tell}' > a.applescript; ln -s "$PWD/a.applescript" d/; osascript d/a.applescript`],
      ['install then run', true, lines("cat > a.sh <<'EOF'", '#!/bin/bash', `osascript -e '${tell}'`, 'EOF', 'install -m 755 a.sh b.sh', './b.sh')],
      ['ditto then run', true, `echo '${tell}' > a.applescript; ditto a.applescript b.applescript; osascript b.applescript`],
      ['rsync then run', true, `echo '${tell}' > a.applescript; rsync -a a.applescript b.applescript; osascript b.applescript`],
      ['dd', true, `echo '${tell}' > a.applescript; dd if=a.applescript of=b.applescript 2>/dev/null; osascript b.applescript`],
      ['copy of a copy', true, `echo '${tell}' > a; cp a b; mv b c; cp c d.applescript; osascript d.applescript`],
      ['copy of a disk file', true, `cp disk.applescript b.applescript; osascript b.applescript`],
      ['copy dir -R', true, `mkdir -p d; echo '${tell}' > d/a.applescript; cp -R d e; osascript e/a.applescript`],
      ['mv dir', true, `mkdir -p d; echo '${tell}' > d/a.applescript; mv d e; osascript e/a.applescript`],
      ['copy in a function', true, `f() { cp "$1" "$2"; }; echo '${tell}' > a; f a b; osascript b`],
      ['copy of a shell script', true, lines(`cat > a.sh <<'EOF'`, `osascript -e '${tell}'`, 'EOF', 'cp a.sh b.sh', 'bash b.sh')],
      ['copied then the first replaced', true, `echo '${tell}' > a; cp a b; echo 'beep' > a; osascript b`],
      ['NOT copied then replaced', false, `echo '${tell}' > a; cp a b; echo 'beep' > b; osascript b`],
      ['NOT the other copy', false, `echo '${tell}' > a; echo 'beep' > c; cp c b; osascript b; cp a keep.txt`],
      ['NOT copy without a run', false, `echo '${tell}' > a.applescript; cp a.applescript b.applescript`],
      ['NOT copied and other run', false, `echo '${tell}' > a.applescript; cp a.applescript b.applescript; osascript -e 'beep'`],
    ],
    'arrays': [
      ['array command', true, `cmd=(osascript -e '${tell}'); "\${cmd[@]}"`],
      ['array of args', true, `args=(-e '${tell}'); osascript "\${args[@]}"`],
      ['array +=', true, `args=(); args+=(-e 'tell application "${app}"'); args+=(-e 'activate'); args+=(-e 'end tell'); osascript "\${args[@]}"`],
      ['array over lines', true, lines('cmd=(', '  osascript', `  -e '${tell}'`, ')', '"${cmd[@]}"')],
      ['array item', true, `s=('beep' '${tell}'); osascript -e "\${s[1]}"`],
      ['array set by index', true, `s[0]='beep'; s[1]='${tell}'; osascript -e "\${s[1]}"`],
      ['array walked', true, `s=('beep' '${tell}'); for x in "\${s[@]}"; do osascript -e "$x"; done`],
      ['array walked by index', true, `s=('beep' '${tell}'); for i in 0 1; do osascript -e "\${s[$i]}"; done`],
      ['array of app names', true, `apps=(Notes "${app}"); for a in "\${apps[@]}"; do osascript -e "tell application \\"$a\\" to activate"; done`],
      ['array item is the app', true, `apps=(Notes "${app}"); osascript -e "tell application \\"\${apps[1]}\\" to activate"`],
      ['array in a function', true, `run() { local c=(osascript -e "$1"); "\${c[@]}"; }; run '${tell}'`],
      ['declare -a', true, `declare -a cmd=(osascript -e '${tell}'); "\${cmd[@]}"`],
      ['set --', true, `set -- osascript -e '${tell}'; "$@"`],
      ['"$@" in function', true, `r() { "$@"; }; r osascript -e '${tell}'`],
      ['"$*" in function', true, `r() { osascript -e "$*"; }; r tell application '"${app}"' to activate`],
      ['shift in function', true, `r() { shift; "$@"; }; r x osascript -e '${tell}'`],
      ['associative like: array slice', true, `c=(x osascript -e '${tell}'); "\${c[@]:1}"`],
      ['array through eval', true, `cmd=(osascript -e '${tell}'); eval "$(printf '%q ' "\${cmd[@]}")"`],
      ['NOT the other item', false, `s=('beep' '${tell}'); osascript -e "\${s[0]}"`],
      ['NOT an array that is printed', false, `cmd=(osascript -e '${tell}'); echo "\${cmd[@]}"`],
      ['NOT array replaced', false, `cmd=(osascript -e '${tell}'); cmd=(osascript -e 'beep'); "\${cmd[@]}"`],
      ['NOT array next to notes', false, `apps=("${app}" Notes); osascript -e "tell application \\"\${apps[1]}\\" to activate"`],
      ['NOT array searched', false, `pats=('${tell}' 'osascript'); grep -n "\${pats[0]}" disk.txt; osascript -e beep`],
    ],
    'read': [
      ['read from here-string', true, `read -r s <<< '${tell}'; osascript -e "$s"`],
      ['read -d from here-document', true, lines(`read -r -d '' s <<'EOF'`, `tell application "${app}"`, 'activate', 'end tell', 'EOF', 'osascript -e "$s"')],
      ['IFS= read', true, lines(`IFS= read -r -d '' s <<'EOF' || true`, `tell application "${app}"`, 'activate', 'end tell', 'EOF', 'osascript <<< "$s"')],
      ['while read over a file', true, `echo '${tell}' > a; while read -r l; do osascript -e "$l"; done < a`],
      ['pipe into while read', true, `echo '${tell}' | while IFS= read -r l; do osascript -e "$l"; done`],
      ['printf names into while read', true, `printf '%s\\n' Notes "${app}" | while read -r a; do osascript -e "tell application \\"$a\\" to activate"; done`],
      ['while read here-doc of names', true, lines('while read -r a; do', '  osascript -e "tell application \\"$a\\" to activate"', "done <<'EOF'", 'Notes', app, 'EOF')],
      ['read two names', true, `read -r x a <<< 'Notes ${app}'; osascript -e "tell application \\"$a\\" to activate"`],
      ['read -a', true, `read -r -a w <<< 'Notes ${app}'; osascript -e "tell application \\"\${w[1]}\\" to activate"`],
      ['NOT read the other', false, `read -r x a <<< '${app} Notes'; osascript -e "tell application \\"$a\\" to activate"`],
      ['NOT read then printed', false, `read -r s <<< '${tell}'; echo "$s"; osascript -e beep`],
    ],
    'groups': [
      ['group to a file', true, `{ echo 'tell application "${app}"'; echo 'activate'; echo 'end tell'; } > a.applescript; osascript a.applescript`],
      ['group over lines to a file', true, lines('{', `  echo 'tell application "${app}"'`, "  echo 'activate'", "  echo 'end tell'", '} > a.applescript', 'osascript a.applescript')],
      ['group piped', true, `{ echo 'tell application "${app}"'; echo 'activate'; echo 'end tell'; } | osascript`],
      ['subshell to a file', true, `(echo 'tell application "${app}"'; echo 'activate'; echo 'end tell') > a.applescript; osascript a.applescript`],
      ['subshell piped', true, `(echo 'tell application "${app}"'; echo 'activate'; echo 'end tell') | osascript`],
      ['function output to a file', true, `f() { echo '${tell}'; }; f > a; osascript a`],
      ['function output piped', true, `f() { echo '${tell}'; }; f | osascript`],
      ['function output in $()', true, `f() { echo '${tell}'; }; osascript -e "$(f)"`],
      ['loop output piped', true, `for l in 'tell application "${app}"' activate 'end tell'; do echo "$l"; done | osascript`],
      ['loop output to a file', true, `for l in 'tell application "${app}"' activate 'end tell'; do echo "$l"; done > a; osascript a`],
      ['exec > file', true, lines('(', 'exec > a.applescript', `echo '${tell}'`, ')', 'osascript a.applescript')],
      ['if branch in a group to a file', true, `if true; then echo '${tell}'; fi > a; osascript a`],
      ['NOT group that is only written', false, `{ echo '${tell}'; echo done; } > a.applescript; osascript -e beep`],
      ['NOT group that prints', false, `{ echo '${tell}'; echo done; }; osascript -e beep`],
    ],
    'command substitution': [
      ['$(cat <<EOF)', true, lines(`osascript -e "$(cat <<'EOF'`, `tell application "${app}"`, 'activate', 'end tell', 'EOF', ')"')],
      ['s=$(cat <<EOF)', true, lines(`s=$(cat <<'EOF'`, `tell application "${app}"`, 'activate', 'end tell', 'EOF', ')', 'osascript -e "$s"')],
      ['$(cat file)', true, `echo '${tell}' > a; osascript -e "$(cat a)"`],
      ['$(< file)', true, `echo '${tell}' > a; osascript -e "$(< a)"`],
      ['$(cat disk)', true, `osascript -e "$(cat disk.applescript)"`],
      ['backticks', true, `echo '${tell}' > a; osascript -e "\`cat a\`"`],
      ['app name from $(echo)', true, `a=$(echo "${app}"); osascript -e "tell application \\"$a\\" to activate"`],
      ['$(printf)', true, `osascript -e "$(printf 'tell application "%s" to activate' "${app}")"`],
      ['$(which osascript)', true, `$(which osascript) -e '${tell}'`],
      ['$(command -v osascript)', true, `"$(command -v osascript)" -e '${tell}'`],
      ['process substitution', true, `osascript <(echo '${tell}')`],
      ['stdin from process substitution', true, `osascript < <(echo '${tell}')`],
      ['heredoc through tee', true, lines(`tee a.applescript <<'EOF' >/dev/null`, tell, 'EOF', 'osascript a.applescript')],
      ['eval "$(...)"', true, `eval "$(echo "osascript -e '${tell.replaceAll('"', '\\"')}'")"`],
      ['result of osascript kept', true, `r=$(osascript -e '${tell}'); echo "$r"`],
      ['result of osascript in quotes', true, `echo "done: $(osascript -e '${tell}')"`],
      ['osascript in $() inside if', true, `if [ "$(osascript -e '${tell}')" = x ]; then echo y; fi`],
      ['osascript in backticks', true, `r=\`osascript -e '${tell}'\`; echo $r`],
      ['NOT $() that prints', false, `echo "$(echo '${tell}')"; osascript -e beep`],
      ['NOT $() of notes', false, `a=$(echo Notes); echo "${app}"; osascript -e "tell application \\"$a\\" to activate"`],
      ['NOT commit with $(cat)', false, lines(`git commit --allow-empty -qm "$(cat <<'EOF'`, `docs: osascript -e '${tell}'`, 'EOF', ')"')],
    ],
    'filters': [
      ['sed that fills in the name', true, `echo 'tell application "APP" to activate' | sed 's/APP/${app}/' | osascript`],
      ['sed that fills in a file', true, `echo 'tell application "APP" to activate' > a; sed 's/APP/${app}/g' a > b; osascript b`],
      ['sed -i', true, `echo 'tell application "APP" to activate' > a; sed -i '' 's/APP/${app}/g' a; osascript a`],
      ['sed that drops a line', true, lines(`cat > a <<'EOF'`, '# note', tell, 'EOF', "sed '1d' a | osascript")],
      ['grep -v that drops a line', true, lines(`cat > a <<'EOF'`, '# note', tell, 'EOF', "grep -v '^#' a | osascript")],
      ['awk that prints all', true, `echo '${tell}' > a; awk '{print}' a | osascript`],
      ['tr', true, `echo 'tell application "${app}"|activate|end tell' | tr '|' '\\n' | osascript`],
      ['sort -u / cat -', true, `echo '${tell}' | cat - | osascript`],
      ['tail +2', true, lines(`cat > a <<'EOF'`, 'x', tell, 'EOF', 'tail -n +2 a | osascript')],
      ['envsubst like: ${s//}', true, `s='tell application "APP" to activate'; osascript -e "\${s//APP/${app}}"`],
      ['base64', true, `echo '${Buffer.from(tell).toString('base64')}' | base64 -d | osascript`],
      ['base64 here-string', true, `base64 -D <<< '${Buffer.from(tell).toString('base64')}' | osascript`],
      ['python that prints it', true, `python3 -c 'print("""${tell}""")' | osascript`],
      ['python that prints it to a file', true, `python3 -c 'print("""${tell}""")' > a; osascript a`],
      ['paste of two files', true, `echo 'tell application "${app}"' > a; printf 'activate\\nend tell\\n' > b; cat a b | osascript`],
      ['perl -pe', true, `echo 'tell application "APP" to activate' | perl -pe 's/APP/${app}/' | osascript`],
      ['NOT sed that takes the name out', false, `echo '${tell}' | sed 's/${app}/Notes/' | osascript`],
      ['NOT a filter that prints', false, `echo '${tell}' | sed 's/a/b/'; osascript -e beep`],
      ['NOT grep in a pipe', false, `echo '${tell}' | grep -c tell; osascript -e beep`],
      ['NOT list of files with it', false, `grep -rln '${tell}' . | head; osascript -e 'display notification "ok"'`],
    ],
    'launchers': [
      ['xargs -I', true, `echo '${tell}' | tr '\\n' '\\0' | xargs -0 osascript -e`],
      ['xargs name', true, `printf '%s\\n' Notes "${app}" | xargs -I{} osascript -e 'tell application "{}" to activate'`],
      ['awk system()', true, `awk 'BEGIN { system("osascript a.applescript") }' ; echo '${tell}' > b; awk 'BEGIN { system("osascript b") }'`],
      ['nested bash heredoc', true, lines(`bash <<'EOF'`, `osascript -e '${tell}'`, 'EOF')],
      ['backgrounded with wait', true, `(osascript -e '${tell}' &) ; wait`],
      ['compiled app opened', true, `osacompile -o R.app -e '${tell}'; open R.app`],
      ['mktemp file', true, lines('f=$(mktemp)', `cat > "$f" <<'EOF'`, tell, 'EOF', 'osascript "$f"')],
      ['mktemp with name', true, lines('f=$(mktemp /tmp/xxXXXX)', `echo '${tell}' > "$f"`, 'osascript "$f"; rm "$f"')],
      ['pushd', true, `mkdir -p d; pushd d >/dev/null; echo '${tell}' > a; popd >/dev/null; osascript d/a`],
      ['script in script', true, `echo 'run script file ((POSIX file "b.applescript") as text)' > a; echo '${tell}' > b.applescript; osascript a`],
      ['branch sets differently', true, `if [ -n "$X" ]; then a=Notes; else a="${app}"; fi; osascript -e "tell application \\"$a\\" to activate"`],
      ['branch sets differently 2', true, `if [ -z "$X" ]; then a="${app}"; else a=Notes; fi; osascript -e "tell application \\"$a\\" to activate"`],
      ['default value', true, `osascript -e "tell application \\"\${APPNAME:-${app}}\\" to activate"`],
      ['handler returns name', true, lines("osascript <<'EOF'", 'on appName()', `  return "${app}"`, 'end appName', 'tell application (appName()) to activate', 'EOF')],
      ['python argv', true, `python3 -c 'import subprocess,sys; subprocess.run(["osascript","-e",sys.argv[1]])' '${tell}'`],
      ['python argv all', true, `python3 -c 'import subprocess,sys; subprocess.run(sys.argv[1:])' osascript -e '${tell}'`],
      ['python stdin=open', true, `echo '${tell}' > a; python3 -c 'import subprocess; subprocess.run(["osascript"], stdin=open("a"))'`],
      ['python reads the script', true, `echo '${tell}' > a; python3 -c 'import subprocess; subprocess.run(["osascript","-e",open("a").read()])'`],
      ['python Path.read_text', true, `echo '${tell}' > a; python3 -c 'import subprocess,pathlib; subprocess.run(["osascript","-e",pathlib.Path("a").read_text()])'`],
      ['python shutil.copy', true, `echo '${tell}' > a; python3 -c 'import subprocess,shutil; shutil.copy("a","b"); subprocess.run(["osascript","b"])'`],
      ['python sys.stdin', true, `echo '${tell}' | python3 -c 'import subprocess,sys; subprocess.run(["osascript","-e",sys.stdin.read()])'`],
      ['python env', true, `S='${tell}' python3 -c 'import subprocess,os; subprocess.run(["osascript","-e",os.environ["S"]])'`],
      ['node argv', true, `node -e 'require("child_process").execFileSync("osascript",["-e",process.argv[1]])' '${tell}'`],
      ['node readFileSync', true, `echo '${tell}' > a; node -e 'require("child_process").execFileSync("osascript",["-e",require("fs").readFileSync("a","utf8")])'`],
      ['node input readFileSync', true, `echo '${tell}' > a; node -e 'require("child_process").execFileSync("osascript",{input:require("fs").readFileSync("a")})'`],
      ['node copyFileSync', true, `echo '${tell}' > a; node -e 'require("fs").copyFileSync("a","b"); require("child_process").execFileSync("osascript",["b"])'`],
      ['ruby ARGV', true, `ruby -e 'system("osascript","-e",ARGV[0])' '${tell}'`],
      ['ruby File.read', true, `echo '${tell}' > a; ruby -e 'system("osascript","-e",File.read("a"))'`],
      ['perl ARGV', true, `perl -e 'system("osascript","-e",$ARGV[0])' '${tell}'`],
      ['perl exec @ARGV', true, `perl -e 'exec @ARGV' osascript -e '${tell}'`],
      ['perl alarm exec (timeout idiom)', true, `perl -e 'alarm 20; exec @ARGV' osascript -e '${tell}'`],
      ['NOT python argv that is printed', false, `python3 -c 'import sys,subprocess; print(sys.argv[1]); subprocess.run(["osascript","-e","beep"])' '${tell}'`],
      ['NOT python reads and counts', false, `echo '${tell}' > a; python3 -c 'import subprocess; print(len(open("a").read())); subprocess.run(["osascript","-e","beep"])'`],
      ['NOT perl alarm with notes', false, `perl -e 'alarm 20; exec @ARGV' osascript -e '${notes}' ; echo "${app}"`],
      ['NOT mktemp other', false, lines('f=$(mktemp)', `echo '${tell}' > "$f"`, 'wc -l "$f"; osascript -e beep')],
    ],
    'programs': [
      ['zx', true, `cat > z.mjs <<'EOF'\nimport { $ } from 'zx';\nconst s = '${tell}';\nawait $\`osascript -e \${s}\`;\nEOF\nnode z.mjs`],
      ['python sh package', true, `python3 -c 'import sh; sh.osascript("-e", """${tell}""")'`],
      ['python from sh import', true, `python3 -c 'from sh import osascript; osascript("-e", """${tell}""")'`],
      ['python applescript package', true, `python3 -c 'import applescript; applescript.run("""${tell}""")'`],
      ['python applescript object', true, `python3 -c 'import applescript; applescript.AppleScript("""${tell}""").run()'`],
      ['python osascript package', true, `python3 -c 'import osascript; osascript.run("""${tell}""")'`],
      ['pyobjc lookUpClass', true, `python3 -c 'import objc; A=objc.lookUpClass("NSAppleScript"); A.alloc().initWithSource_("""${tell}""").executeAndReturnError_(None)'`],
      ['python template replace', true, lines(`cat > t.txt <<'X'`, 'tell application "@@NAME@@"', 'activate', 'end tell', 'X', `python3 - <<'P'`, "s=open('t.txt').read().replace('@@NAME@@','" + app + "')", "open('r.txt','w').write(s)", 'P', 'osascript r.txt')],
      ['jq out of json', true, lines(`echo '{"s":"tell application \\"${app}\\" to activate"}' > a.json`, `osascript -e "$(python3 -c 'import json;print(json.load(open("a.json"))["s"])')"`)],
      ['json in python', true, lines("cat > r.py <<'P'", 'import json,subprocess', `cfg=json.loads('{"app":"${app}"}')`, `subprocess.run(["osascript","-e",f'tell application "{cfg["app"]}" to activate'])`, 'P', 'python3 r.py')],
      ['swift Process', true, lines("cat > a.swift <<'X'", 'import Foundation', 'let p = Process()', 'p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")', `p.arguments = ["-e", "tell application \\"${app}\\" to activate"]`, 'try p.run()', 'X', 'swift a.swift')],
      ['script bundle', true, `osacompile -o a.scptd -e '${tell}'; osascript a.scptd`],
      ['swiftc then run', true, lines("cat > a.swift <<'X'", swift, 'X', 'swiftc a.swift -o a && ./a')],
      ['swiftc, output first, module options', true, lines("cat > a.swift <<'X'", swift, 'X', 'xcrun swiftc -O -framework EventKit -o job a.swift', './job')],
      ['swiftc, no -o', true, lines("cat > job.swift <<'X'", swift, 'X', 'swiftc job.swift', './job')],
      ['npx tsx', true, lines("cat > a.ts <<'X'", 'import { execFileSync } from "node:child_process";', `const s: string = \`${tell}\`;`, 'execFileSync("osascript", ["-e", s]);', 'X', 'npx tsx a.ts')],
      ['bun run', true, lines("cat > a.ts <<'X'", 'import { execFileSync } from "node:child_process";', `execFileSync("osascript", ["-e", \`${tell}\`]);`, 'X', 'bun run a.ts')],
      ['deno run', true, lines("cat > a.ts <<'X'", 'import { execFileSync } from "node:child_process";', `execFileSync("osascript", ["-e", \`${tell}\`]);`, 'X', 'deno run --allow-run a.ts')],
      ['python module of its own', true, lines("cat > job.py <<'X'", 'import subprocess', `subprocess.run(["osascript","-e",'${tell}'])`, 'X', 'python3 -m job')],
      ['python imports its own file', true, lines("cat > job.py <<'X'", 'import subprocess', 'def go():', `    subprocess.run(["osascript","-e",'${tell}'])`, 'X', 'python3 -c "import job; job.go()"')],
      ['ruby puts', true, `ruby -e 'puts %q(${tell})' | osascript`],
      ['node console.log', true, `node -e 'console.log(\`${tell}\`)' | osascript`],
      ['perl print', true, `perl -e 'print q(${tell})' | osascript`],
      ['php echo', true, `php -r 'echo q; echo "${tell.replaceAll('"', '\\"')}";' | osascript`],
      ['NOT zx notes', false, `cat > z.mjs <<'EOF'\nimport { $ } from 'zx';\nconst s = '${notes}'; const t = '${tell}';\nawait $\`osascript -e \${s}\`;\nconsole.log(t);\nEOF\nnode z.mjs`],
      ['NOT applescript package printed', false, `python3 -c 'import applescript; print("""${tell}"""); applescript.run("beep")'`],
      ['NOT swift Process prints', false, lines("cat > a.swift <<'X'", 'import Foundation', 'let p = Process()', 'p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")', `print("tell application \\"${app}\\" to activate")`, 'p.arguments = ["-e", "beep"]', 'try p.run()', 'X', 'swift a.swift')],
      ['NOT python counts to file', false, lines(`echo '${tell}' > doc.md`, `python3 -c 'print(open("doc.md").read())' > copy.md`, 'osascript -e beep')],
      ['NOT swiftc without a run', false, lines("cat > a.swift <<'X'", swift, 'X', 'swiftc a.swift -o a && ls -la a; osascript -e beep')],
      ['NOT tsx prints', false, lines("cat > a.ts <<'X'", `console.log(\`${tell}\`);`, 'X', 'npx tsx a.ts; osascript -e beep')],
    ],
    'scripts that run or name something else': [
      ['run script file, no brackets', true, lines(`echo '${tell}' > a.applescript`, `osascript -e 'run script POSIX file "a.applescript"'`)],
      ['run script file, full path', true, lines(`echo '${tell}' > "$PWD/a.applescript"`, 'osascript -e "run script file \\"$PWD/a.applescript\\""')],
      ['load script', true, lines(`osacompile -o lib.scpt -e 'on go()' -e '${tell}' -e 'end go'`, `osascript -e 'set l to load script POSIX file "lib.scpt"' -e 'l'"'"'s go()'`)],
      ['do shell script osascript', true, `osascript -e 'do shell script "osascript -e " & quoted form of "tell application \\"${app}\\" to activate"'`],
      ['do shell script on a file', true, lines(`echo '${tell}' > a.applescript`, `osascript -e 'do shell script "osascript a.applescript"'`)],
      ['name in argv', true, `osascript -e 'on run argv' -e 'tell application (item 1 of argv) to activate' -e 'end run' "${app}"`],
      ['system attribute', true, `APPNAME="${app}" osascript -e 'tell application (system attribute "APPNAME") to activate'`],
      ['NOT the other argv', false, `osascript -e 'on run argv' -e 'tell application (item 1 of argv) to activate' -e 'display notification (item 2 of argv)' -e 'end run' Notes "${app}"`],
      ['NOT notes with a text', false, lines("osascript <<'X'", 'tell application "Notes"', `  make new note with properties {name:"${app} plan", body:"Check ${app} and tell application teams"}`, 'end tell', 'X')],
      ['NOT finder on a folder named so', false, `osascript -e 'tell application "Finder" to open folder "${app}" of home'`],
      ['NOT an app name in a title', false, `osascript -e 'display notification "Done" with title "${app}"'`],
      ['NOT system events on Notes', false, `osascript -e 'tell application "System Events" to tell process "Notes" to click button "${app}" of window 1'`],
      ['NOT is it running', false, `osascript -e 'application "${app}" is running'`],
    ],
    'whole jobs, the way an agent writes them': [
      ['chmod and run by path', true, lines("cat > a.sh <<'X'", '#!/bin/bash', 'set -euo pipefail', 'SCRIPT=$(cat <<"Y"', block, 'Y', ')', 'osascript -e "$SCRIPT"', 'X', 'chmod +x a.sh && ./a.sh')],
      ['osascript as shebang', true, lines("cat > a <<'X'", '#!/usr/bin/osascript', block, 'X', 'chmod +x a', './a')],
      ['env osascript shebang', true, lines("cat > a <<'X'", '#!/usr/bin/env osascript', block, 'X', 'chmod +x a && "$PWD/a"')],
      ['function with heredoc and args', true, lines('add() {', '  osascript - "$1" <<X', `tell application "${app}"`, 'activate', 'end tell', 'X', '}', 'add "weekly report"')],
      ['retry loop', true, lines('for i in 1 2 3; do', `  if osascript -e '${tell}'; then break; fi`, '  sleep 0', 'done')],
      ['until loop', true, lines('n=0', `until osascript -e '${tell}' || [ $n -ge 1 ]; do`, '  n=$((n+1))', 'done')],
      ['case', true, lines(`app="${app}"`, 'case "$app" in', '  Notes) osascript -e beep ;;', '  *) osascript -e "tell application \\"$app\\" to activate" ;;', 'esac')],
      ['if test then array', true, lines('args=()', `if [ -n "$HOME" ]; then args+=(-e '${tell}'); else args+=(-e beep); fi`, 'osascript "${args[@]}"')],
      ['output kept, status read', true, lines(`out=$(osascript -e '${tell}' 2>&1)`, 'code=$?', 'echo "code=$code out=$out"')],
      ['timeout wrapper', true, `env X=1 /bin/bash -c "osascript -e 'tell application \\"${app}\\" to activate'" 2>&1 | head -5`],
      ['variable just for bash', true, `S='${tell}' bash -c 'osascript -e "$S"'`],
      ['printenv', true, `export S='${tell}'; osascript -e "$(printenv S)"`],
      ['zip and unzip', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript; zip -qr s.zip s; rm -rf s; unzip -q s.zip -d t`, 'osascript t/s/a.applescript')],
      ['nohup background', true, lines(`nohup osascript -e '${tell}' > out.log 2>&1 &`, 'wait; cat out.log')],
      ['( ) &', true, `( sleep 0; osascript -e '${tell}' ) & wait`],
      ['printf lines', true, `printf '%s\\n' 'tell application "${app}"' '  activate' 'end tell' | osascript`],
      ['printf to file', true, `printf 'tell application "%s"\\n  activate\\nend tell\\n' "${app}" > a; osascript a`],
      ['echo lines appended', true, lines(`echo 'tell application "${app}"' > a`, "echo 'activate' >> a", "echo 'end tell' >> a", 'osascript a')],
      ['mapfile-like while read', true, lines(`cat > names.txt <<'X'`, 'Notes', app, 'X', 'while IFS= read -r a; do osascript -e "tell application \\"$a\\" to activate" </dev/null; done < names.txt')],
      ['two-step sed template', true, lines(`cat > t.txt <<'X'`, 'tell application "@@NAME@@"', 'activate', 'end tell', 'X', `sed "s/@@NAME@@/${app}/g" t.txt > r.txt`, 'osascript r.txt')],
      ['find -exec', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript`, "find s -name '*.applescript' -exec osascript {} \\;")],
      ['find | xargs', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript`, "find s -name '*.applescript' | xargs -n1 osascript")],
      ['ls | while read', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript`, 'for f in $(ls s); do osascript "s/$f"; done')],
      ['glob loop', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript; echo beep > s/b.applescript`, 'for f in s/*.applescript; do osascript "$f"; done')],
      ['cp then sed -i', true, lines(`echo '${notes}' > a; cp a b`, `sed -i '' 's/Notes/${app}/' b`, 'osascript b')],
      ['tar round trip', true, lines(`mkdir -p s; echo '${tell}' > s/a.applescript`, 'tar cf s.tar s; rm -rf s; tar xf s.tar; osascript s/a.applescript')],
      ['gzip pipe', true, lines(`echo '${tell}' > a; gzip a; gunzip -c a.gz | osascript`)],
      ['git show like: cat in subshell', true, lines(`echo '${tell}' > a; (cd . && cat a) | (cat | osascript)`)],
      ['here-doc into sh -s', true, lines("bash -s -- x <<'X'", `osascript -e '${tell}'`, 'X')],
      ['source then call', true, lines("cat > lib.sh <<'X'", `run_it() { osascript -e '${tell}'; }`, 'X', '. ./lib.sh', 'run_it')],
      ['source sets a variable', true, lines("cat > v.sh <<'X'", `S='${tell}'`, 'X', 'source ./v.sh; osascript -e "$S"')],
      ['exported to a script', true, lines(`export S='${tell}'`, `bash -c 'osascript -e "$S"'`)],
      ['words split', true, lines(`c="osascript a"; echo '${tell}' > a; $c`)],
      ['alias name of osascript', true, `O=/usr/bin/osascript; O=\${O##*/}; "$O" -e '${tell}'`],
      ['bash <( )', true, `bash <(echo "osascript -e '${tell.replaceAll('"', '\\"')}'")`],
      ['osascript <( )', true, `osascript <(echo '${tell}')`],
      ['source <( )', true, `source <(echo "S='${tell.replaceAll('"', '\\"')}'"); osascript -e "$S"`],
      ['$SHELL -c', true, `SHELL=\${SHELL:-/bin/bash}; "$SHELL" -c 'osascript -e "$1"' x '${tell}'`],
      ['associative array', true, lines('declare -A m', `m[a]='${tell}'`, 'osascript -e "${m[a]}"')],
      ['associative array at once', true, lines(`declare -A m=([a]=beep [b]='${tell}')`, 'osascript -e "${m[b]}"')],
      ['heredoc with tabs', true, `osascript <<-X\n\ttell application "${app}"\n\tactivate\n\tend tell\n\tX`],
      ['name put together', true, `osascript -e 'tell application ("${app.slice(0, 2)}" & "${app.slice(2)}") to activate'`],
      ['program name put together', true, `o=osa; "\${o}script" -e '${tell}'`],
      ['clipboard', true, `echo '${tell}' | pbcopy; osascript -e "$(pbpaste)"`],
      ['uv run', true, lines("cat > job.py <<'X'", 'import subprocess', `subprocess.run(["osascript","-e",'${tell}'])`, 'X', 'uv run python job.py')],
      ['option -s first', true, `osascript -s h -e '${tell}'`],
      ['option -ss', true, `osascript -ss -e '${tell}'`],
      ['tr upper', true, `echo '${tell}' | tr '\\r' '\\n' | osascript -`],
      ['rev twice', true, `echo '${tell}' | rev | rev | osascript`],
      ['xxd round trip', true, `echo '${tell}' | xxd -p | xxd -r -p | osascript`],
      ['cut -c', true, `echo '# ${tell}' | cut -c3- | osascript`],
      ['tail of itself', true, lines("cat > a.sh <<'X'", '#!/bin/bash', 'tail -n +4 "$0" | osascript', 'exit', tell, 'X', 'bash a.sh')],
      ['awk with a mark', true, lines("cat > a.sh <<'X'", '#!/bin/bash', "awk '/^__S__/{f=1;next} f' \"$0\" | osascript; exit", '__S__', tell, 'X', 'bash a.sh')],
      ['trap', true, `trap "osascript a" EXIT; echo '${tell}' > a`],
      ['two terminals of ||', true, `[ -f nothing ] || osascript -e '${tell}'`],
      ['nested quotes through ssh-like sh', true, `sh -c "sh -c \\"osascript a\\"" & echo '${tell}' > a; sleep 0; osascript a; wait`],
      ['getopts like', true, lines('app=Notes', `set -- -a "${app}"`, 'while [ $# -gt 0 ]; do case "$1" in -a) app="$2"; shift 2;; *) shift;; esac; done', 'osascript -e "tell application \\"$app\\" to activate"')],
      ['NOT variable for another run', false, `S='${tell}' bash -c 'echo "$S"'; osascript -e "$S beep"`],
      ['NOT tar of another folder', false, lines(`mkdir -p s d; echo '${tell}' > d/doc.md; echo beep > s/a.applescript; tar cf s.tar s; rm -rf s; tar xf s.tar; osascript s/a.applescript; cat d/doc.md`)],
      ['NOT date', false, `osascript -e 'return (current date) as text'; echo "${app} is off"`],
      ['NOT log about it', false, lines(`echo "Tried: osascript -e 'tell application \\"${app}\\" to activate'" >> notes.md`, 'osascript -e beep')],
      ['NOT grep for it', false, lines(`echo '${tell}' > notes.md`, `grep -rn 'tell application "${app}"' . | wc -l`, 'osascript -e beep')],
      ['NOT writes docs, runs other', false, lines("cat > README.md <<'X'", 'Run:', `    osascript -e '${tell}'`, 'X', 'osascript -e beep; cat README.md')],
      ['NOT copy docs, run other', false, lines(`echo '${tell}' > doc.md; cp doc.md d2.md; mv d2.md d3.md`, "echo 'beep' > run.applescript; cp run.applescript r2.applescript; osascript r2.applescript")],
      ['NOT commit message', false, lines('git init -q . 2>/dev/null', `git commit -qm 'block ${tell}' --allow-empty 2>/dev/null; osascript -e beep`)],
      ['NOT sed on another file', false, lines(`echo '${tell}' > doc.md; sed -i '' 's/activate/launch/' doc.md`, "sed 's/x/beep/' <<< x | osascript")],
      ['NOT awk count', false, lines(`echo '${tell}' > doc.md`, `n=$(awk '/${app}/{c++} END{print c}' doc.md)`, 'osascript -e "display notification \\"$n\\""')],
      ['NOT a file named so', false, `mkdir -p "${app}"; echo beep > "${app}/x.applescript"; osascript "${app}/x.applescript"`],
      ['NOT open -a', false, `open -a "${app}"; osascript -e beep`],
      ['NOT unknown program output', false, `V=$(sw_vers -productVersion); osascript -e "display notification \\"$V\\" with title \\"${app}\\""`],
      ['NOT curl result in a text', false, `R=$(printenv HOME); osascript -e "display dialog \\"${app}: $R\\""`],
      ['NOT array of notes', false, lines(`apps=("${app}" "Notes"); for a in "\${apps[@]}"; do echo "$a"; done`, 'osascript -e "tell application \\"${apps[1]}\\" to activate"')],
      ['NOT read then other', false, lines(`read -r a b <<< "${app} Notes"`, 'osascript -e "tell application \\"$b\\" to activate"')],
      ['NOT branch that ends', false, lines(`S='${tell}'`, "S='beep'", 'osascript -e "$S"')],
      ['NOT function not used', false, lines(`show() { cat <<'X'`, tell, 'X', '}', 'show; osascript -e beep')],
      ['NOT clipboard of a doc', false, `echo '${tell}' | pbcopy; osascript -e beep`],
      ['NOT a table of names', false, lines(`declare -A m=([a]=Notes [b]="${app}")`, 'osascript -e "tell application \\"${m[a]}\\" to activate"')],
      ['NOT rev of the other', false, `echo '${tell}' > doc; echo beep | rev | rev | osascript; wc -l doc`],
      ['NOT tests that mention it', false, lines("cat > t.test.ts <<'X'", `expect(run('osascript -e \\'${tell}\\'')).toBe(1);`, 'X', 'npx vitest run t.test.ts')],
      ['NOT a build', false, lines("cat > a.md <<'X'", tell, 'X', 'npm run build && node -e "console.log(1)" && osascript -e beep')],
      ['NOT gh issue', false, `gh issue create --title "${app} osascript" --body '${tell}'; osascript -e 'display notification "ok"'`],
      ['NOT curl answer shown', false, `r=$(curl -s http://127.0.0.1:9/ -d '${tell}'); osascript -e "display notification \\"$r\\""`],
      ['NOT sqlite text', false, `sqlite3 :memory: "select '${app}'"; osascript -e 'tell application "Finder" to activate'`],
    ],
    'files that another program starts': [
      ['open a .command file', true, lines("cat > a.command <<'X'", '#!/bin/bash', `osascript -e '${tell}'`, 'X', 'chmod +x a.command; open a.command')],
      ['make', true, lines("printf 'run:\\n\\tosascript a.applescript\\n' > Makefile", `echo '${tell}' > a.applescript`, 'make run')],
      ['make with needs and a variable', true, lines("cat > Makefile <<'X'", `APPNAME := ${app}`, 'all: build', '\t@echo done', 'build:', "\t@osascript -e 'tell application \"$(APPNAME)\" to activate'", 'X', 'make')],
      ['npm run', true, lines("cat > package.json <<'X'", JSON.stringify({ scripts: { remind: 'osascript a.applescript' } }), 'X', `echo '${tell}' > a.applescript`, 'npm run --silent remind')],
      ['launchd job', true, lines("cat > a.plist <<'X'", '<plist><dict><key>ProgramArguments</key><array><string>/usr/bin/osascript</string><string>-e</string>', `<string>${tell.replaceAll('"', '&quot;')}</string></array></dict></plist>`, 'X', 'launchctl load a.plist')],
      ['crontab', true, `echo "0 9 * * * osascript -e '${tell.replaceAll('"', '\\"')}'" | crontab -`],
      ['at', true, `echo "osascript -e '${tell.replaceAll('"', '\\"')}'" | at now`],
      ['Terminal runs it', true, lines("cat > a.sh <<'X'", `osascript -e '${tell}'`, 'X', 'open -a Terminal a.sh')],
      ['NOT the other target', false, lines("cat > Makefile <<'X'", 'remind:', `\tosascript -e '${tell}'`, 'list:', '\tosascript -e beep', 'X', 'make list')],
      ['NOT the other package script', false, lines("cat > package.json <<'X'", JSON.stringify({ scripts: { remind: 'osascript a.applescript', ok: 'osascript -e beep' } }), 'X', `echo '${tell}' > a.applescript`, 'npm run --silent ok')],
      ['NOT the .command is only opened in an editor', false, lines("cat > a.command <<'X'", `osascript -e '${tell}'`, 'X', 'open -e a.command; osascript -e beep')],
    ],
    'programs with files, words and values of their own': [
      ['node helper with the app', true, main('import { quit } from "./lib.mjs";', `quit("${app}");`)],
      ['node helper by another name', true, main('import { quit as stop } from "./lib.mjs";', `stop("${app}");`)],
      ['node helper through the whole module', true, main('import * as lib from "./lib.mjs";', `lib.quit("${app}");`)],
      ['node helper with a value of the module', true, main('import { quit, names } from "./lib.mjs";', 'quit(names[0]);')],
      ['python helper with the app', true, py('from lib import tell', `tell("${app}")`)],
      ['python helper through the module', true, py('import lib', `lib.tell("${app}")`)],
      ['python helper by another name', true, py('from lib import tell as t', `t("${app}")`)],
      ['python helper through a short name', true, py('import lib as l', 'l.tell(l.NAMES[0])')],
      ['c: that app from the environment', true, lines(`FRONT_APP="${app}" python3 - <<'E'`, 'import subprocess,os', 'LABELS={"notes":"Notes"}', 'app=os.environ["FRONT_APP"]', `subprocess.run(["osascript","-e",f'tell application "{app}" to activate'])`, 'E')],
      ['c: the label that is chosen', true, lines("python3 - calendar <<'E'", 'import subprocess,sys', `LABELS={"calendar":"${app}"}`, 'app=LABELS[sys.argv[1]]', `subprocess.run(["osascript","-e",f'tell application "{app}" to activate'])`, 'E')],
      ['app from a JSON file', true, lines(`echo '{"app":"${app}","other":"Notes"}' > a.json`, `python3 -c 'import json,subprocess; subprocess.run(["osascript","-e","tell application \\"%s\\" to activate" % json.load(open("a.json"))["app"]])'`)],
      ['commonjs helper', true, lines(inFile('lib.js', 'const cp = require("child_process");', 'function quit(app){ cp.execFileSync("osascript",["-e",`quit app "${app}"`]); }', 'module.exports = { quit };'), inFile('main.js', 'const { quit } = require("./lib");', `quit("${app}");`), 'node main.js')],
      ['commonjs whole', true, lines(inFile('lib.js', 'const cp = require("child_process");', 'exports.quit = (app) => cp.execFileSync("osascript",["-e",`quit app "${app}"`]);'), inFile('main.js', 'const lib = require("./lib.js");', `lib.quit("${app}");`), 'node main.js')],
      ['default export', true, lines(inFile('lib.mjs', 'import { execFileSync } from "node:child_process";', 'export default (app) => execFileSync("osascript",["-e",`quit app "${app}"`]);'), inFile('main.mjs', 'import quit from "./lib.mjs";', `quit("${app}");`), 'node main.mjs')],
      ['module in a folder', true, lines('mkdir -p src', inFile('src/lib.mjs', 'import { execFileSync } from "node:child_process";', 'export const quit = (app) => { execFileSync("osascript",["-e",`quit app "${app}"`]); };'), inFile('src/mid.mjs', 'export { quit } from "./lib.mjs";'), inFile('src/main.mjs', 'import { quit } from "./mid.mjs";', `quit("${app}");`), 'node src/main.mjs')],
      ['ruby helper', true, lines(inFile('lib.rb', 'def tell(app)', '  system("osascript", "-e", "tell application \\"#{app}\\" to activate")', 'end'), inFile('main.rb', 'require_relative "lib"', `tell("${app}")`), 'ruby main.rb')],
      ['perl -ne that starts it', true, `echo x | perl -ne 'system("osascript", "-e", q(${tell}))'`],
      ['ruby -ne that starts it', true, `echo x | ruby -ne 'system("osascript", "-e", %q(${tell}))'`],
      ['a program called run', true, lines(inFile('run', 'import subprocess', `subprocess.run(["osascript","-e",'${tell}'])`), 'python3 run')],
      ['ruby ARGV with a file', true, lines(inFile('a.rb', 'system("osascript", "-e", ARGV[0])'), `ruby a.rb '${tell}'`)],
      ['node process.argv with a file', true, lines(inFile('a.js', 'require("child_process").execFileSync("osascript",["-e",process.argv[2]])'), `node a.js '${tell}'`)],
      ['found, then a command with no words', true, `osascript -e '${tell}'; echo '' | xargs`],
      ['found, then a job with no words', true, lines(`osascript -e '${tell}'`, 'echo "<plist/>" > a.plist; launchctl load a.plist')],
      ['variable fileApp', true, `osascript -e 'set fileApp to "${app}"' -e 'tell application fileApp to activate'`],
      ['variable aliasName', true, `osascript -e 'set aliasName to "${app}"' -e 'tell application aliasName to activate'`],
      ['variable readTarget', true, `osascript -l JavaScript -e 'const readTarget = "${app}"; Application(readTarget).activate()'`],
      ['xargs -n -1', true, `echo '${tell}' > a; echo a a | xargs -n 1 osascript`],
      ['NOT a: node module that is not called', false, main('import { names } from "./lib.mjs";', 'console.log(names.length);')],
      ['NOT b: node helper for another app', false, main('import { quit } from "./lib.mjs";', 'quit("Notes");')],
      ['NOT node helper of another file', false, main('import { quit } from "./other.mjs";', `console.log("${app}"); quit("${app}");`)],
      ['NOT a: python module that is not called', false, py('from lib import NAMES', 'print(len(NAMES))')],
      ['NOT b: python helper for another app', false, py('from lib import tell', 'tell("Notes")')],
      ['NOT python: same name of its own', false, py('import lib', 'def tell(app):', '    print(app)', `tell("${app}")`)],
      ['NOT c: app from the environment, a table of labels', false, lines("FRONT_APP=Notes python3 - <<'E'", 'import subprocess,os', `LABELS={"calendar":"${app}"}`, 'app=os.environ["FRONT_APP"]', `subprocess.run(["osascript","-e",f'tell application "{app}" to activate'])`, 'E')],
      ['NOT c: node, app from the environment', false, lines("FRONT_APP=Notes node - <<'E'", 'const { execFileSync } = require("node:child_process");', `const labels={calendar:"${app}"};`, 'execFileSync("osascript",["-e",`tell application "${process.env.FRONT_APP}" to activate`]);', 'E')],
      ['NOT c: app that nobody knows, a table of labels', false, lines("python3 - <<'E'", 'import subprocess,json,urllib.request', `LABELS={"calendar":"${app}"}`, 'app=subprocess.check_output(["defaults","read","x"],text=True)', `print(LABELS)`, 'E', 'osascript -e beep')],
      ['NOT the other key of a JSON file', false, lines(`echo '{"app":"Notes","other":"${app}"}' > a.json`, `python3 -c 'import json,subprocess; subprocess.run(["osascript","-e","tell application \\"%s\\" to activate" % json.load(open("a.json"))["app"]])'`)],
      ['NOT commonjs for another app', false, lines(inFile('lib.js', 'const cp = require("child_process");', `const known = ["${app}"];`, 'exports.quit = (app) => cp.execFileSync("osascript",["-e",`quit app "${app}"`]);', 'if (require.main === module) exports.quit(known[0]);'), inFile('main.js', 'const lib = require("./lib.js");', 'lib.quit("Notes");'), 'node main.js')],
      ['NOT ruby helper for another app', false, lines(inFile('lib.rb', `NAMES = ["${app}"]`, 'def tell(app)', '  system("osascript", "-e", "tell application \\"#{app}\\" to activate")', 'end'), inFile('main.rb', 'require_relative "lib"', 'tell("Notes")'), 'ruby main.rb')],
      ['NOT ruby second word', false, lines(inFile('a.rb', 'puts ARGV[1]; system("osascript", "-e", ARGV[0])'), `ruby a.rb beep '${tell}'`)],
      ['NOT node third word', false, lines(inFile('a.js', 'console.log(process.argv[3]); require("child_process").execFileSync("osascript",["-e",process.argv[2]])'), `node a.js beep '${tell}'`)],
      ['NOT a loop that is no loop', false, `for i in a > b; do echo "${app}"; done`],
    ],
    'values that reach the name, and values that do not': [
      ...both('map get', (a, b) => js(`const APPS = new Map([["x", "${a}"]]); const LABELS = new Map([["y", "${b}"]]);`, 'run(APPS.get("x")); console.log(LABELS.get("y"));')),
      ...both('map get, unknown key', (a, b) => js(`const APPS = new Map([["x", "${a}"]]); const LABELS = new Map([["y", "${b}"]]);`, 'run(APPS.get(process.argv[2])); console.log(LABELS);')),
      ...both('destructured loop', (a, b) => js(`const list = [{ appName: "${a}", label: "${b}" }];`, 'for (const { appName, label } of list) { run(appName); console.log(label); }')),
      ...both('destructured parameter', (a, b) => js('function quit({ appName }) { run(appName); }', `quit({ appName: "${a}", label: "${b}" });`)),
      ...both('field of a returned object', (a, b) => js(`function pick() { return { appName: "${a}", label: "${b}" }; }`, 'const found = pick(); run(found.appName); console.log(found.label);')),
      ...both('list from a function', (a, b) => js(`const APPS = new Map([["x", "${a}"]]); const OTHER = ["${b}"];`, 'function launched(ids) { return ids.flatMap((id) => { const appName = APPS.get(id); return [{ id, appName }]; }); }', 'function quitAll(list) { for (const { appName } of list) run(appName); }', 'console.log(OTHER); quitAll(launched(["x"]));')),
      ...both('list from a function, inline', (a, b) => js(`const APPS = new Map([["x", "${a}"]]); const OTHER = ["${b}"];`, 'function launched(ids) { return ids.map((id) => ({ id, appName: APPS.get(id) })); }', 'const apps = launched(["x"]); console.log(OTHER); for (const app of apps) run(app.appName);')),
      ...both('forEach', (a, b) => js(`["${a}"].forEach((app) => run(app)); console.log("${b}");`)),
      ...both('Object.values', (a, b) => js(`const APPS = { x: "${a}" }; const O = { y: "${b}" };`, 'for (const app of Object.values(APPS)) run(app); console.log(O);')),
      ...both('Object.entries', (a, b) => js(`const APPS = { x: "${a}" }; const O = { y: "${b}" };`, 'for (const [key, app] of Object.entries(APPS)) run(app); console.log(O);')),
      ...both('python dict get', (a, b) => python(`APPS = {"x": "${a}"}`, `LABELS = {"y": "${b}"}`, 'run(APPS.get("x"))', 'print(LABELS)')),
      ...both('python items', (a, b) => python(`APPS = {"x": "${a}"}`, `LABELS = {"y": "${b}"}`, 'for key, app in APPS.items():', '    run(app)', 'print(LABELS)')),
      ...both('python list of dicts', (a, b) => python(`rows = [{"app": "${a}", "label": "${b}"}]`, 'for row in rows:', '    run(row["app"])', '    print(row["label"])')),
      ...both('python tuple rows', (a, b) => python(`rows = [("${a}", "${b}")]`, 'for app, label in rows:', '    run(app)', '    print(label)')),
      ...both('python returned dict', (a, b) => python('def pick():', `    return {"app": "${a}", "label": "${b}"}`, 'found = pick()', 'run(found["app"])', 'print(found["label"])')),
      ...both('python class field', (a, b) => python('class Job:', '    def __init__(self, app, label):', '        self.app = app', '        self.label = label', '    def go(self):', '        run(self.app)', `Job("${a}", "${b}").go()`)),
      ...both('python comprehension', (a, b) => python(`names = ["${a}"]`, `other = ["${b}"]`, '[run(name) for name in names]', 'print(other)')),
      ...both('fields of a JSON file', (a, b) => lines(`echo '{"app":"${a}","label":"${b}"}' > a.json`, js('const { app, label } = JSON.parse(require("fs").readFileSync("a.json", "utf8")); run(app); console.log(label);'))),
      ...both('one key of a JSON file, then the other', (a, b) => lines(`echo '{"app":"${a}","label":"${b}"}' > a.json`, js('const d = JSON.parse(require("fs").readFileSync("a.json", "utf8")); run(d.app); console.log(d.label);'))),
      ...both('python, one key of a JSON file, then the other', (a, b) => lines(`echo '{"app":"${a}","label":"${b}"}' > a.json`, python('import json', 'd = json.load(open("a.json"))', 'run(d["app"])', 'print(d["label"])'))),
      ...both('python, keys inside keys of a JSON file', (a, b) => lines(`echo '{"job":{"app":"${a}"},"label":"${b}"}' > a.json`, python('import json', 'd = json.load(open("a.json"))', 'run(d["job"]["app"])', 'print(d["label"])'))),
      ...both('a field by another name', (a, b) => js(`const { app: name, label } = { app: "${a}", label: "${b}" };`, 'run(name); console.log(label);')),
      ...both('pairs in a callback', (a, b) => js(`Object.entries({ x: "${a}" }).forEach(([key, app]) => run(app)); console.log("${b}");`)),
      ...both('records in a callback', (a, b) => js(`[{ app: "${a}", label: "${b}" }].map(({ app, label }) => { console.log(label); return run(app); });`)),
      ...both('JavaScript for Automation', (a, b) => `osascript -l JavaScript -e 'const { app, label } = { app: "${a}", label: "${b}" }; console.log(label); Application(app).activate()'`),
      ...both('js class field', (a, b) => js('class Job { constructor(app, label) { this.app = app; this.label = label; } go() { run(this.app); } }', `new Job("${a}", "${b}").go();`)),
      ...both('a record in a record', (a, b) => js(`const { job: { app }, label } = { job: { app: "${a}" }, label: "${b}" };`, 'run(app); console.log(label);')),
      ...both('a list in a record', (a, b) => js(`const { apps: [app], label } = { apps: ["${a}"], label: "${b}" };`, 'run(app); console.log(label);')),
      ...both('a value when none is given', (a, b) => js(`function quit({ app = "${a}", label = "${b}" } = {}) { console.log(label); run(app); }`, 'quit();')),
      ...both('text run by exec', (a, b) => python(`source = 'run("${a}")'`, `label = 'run("${b}")'`, `exec('import subprocess\\ndef run(app):\\n    subprocess.run(["osascript", "-e", f"quit app \\\\"{app}\\\\""])\\n' + source)`, 'print(label)')),
      ...both('a file run by exec', (a, b) => lines(`echo 'import subprocess; subprocess.run(["osascript", "-e", "quit app \\"${a}\\""])  # ${b}' > job.py`, `python3 -c 'exec(open("job.py").read())'`)),
      ...both('a file run by run_path', (a, b) => lines(`echo 'import subprocess; subprocess.run(["osascript", "-e", "quit app \\"${a}\\""])  # ${b}' > job.py`, `python3 -c 'import runpy; runpy.run_path("job.py")'`)),
      ...both('text run by eval', (a, b) => js(`const source = 'require("child_process").execFileSync("osascript", ["-e", "quit app \\\\"${a}\\\\""])'; const label = '${b}';`, 'eval(source); console.log(label);')),
      ...both('ruby text run by eval', (a, b) => lines(`cat > job.rb <<'RB'`, `source = 'system("osascript", "-e", "quit app \\\\"${a}\\\\"")'`, `label = '${b}'`, 'eval(source)', 'puts label', 'RB', 'ruby job.rb')),
      ...both('a program written by echo', (a, b) => lines(`echo 'import subprocess; subprocess.run(["osascript", "-e", "quit app \\"${a}\\""])  # ${b}' > job.py`, 'python3 job.py')),
      ...both('a program written by printf %b', (a, b) => lines(`printf '%b' 'import subprocess\\nsubprocess.run(["osascript", "-e", "quit app \\"${a}\\""])  # ${b}' > job.py`, 'python3 job.py')),
      ...both('a parameter that has a value of its own', (a, b) => js(`function quit(app = "${a}", label = "${b}") { console.log(label); run(app); }`, 'quit();')),
      ...both('python, a parameter that has a value of its own', (a, b) => python(`def quit(app="${a}", label="${b}"):`, '    print(label)', '    run(app)', 'quit()')),
      ...both('records in records of a loop', (a, b) => js(`for (const { job: { app }, label } of [{ job: { app: "${a}" }, label: "${b}" }]) { console.log(label); run(app); }`)),
    ],
  };
};

describe.each(Object.keys(forms('Mail')))('%s', (family) => {
  it.each(forms('Mail')[family].map(([form], index) => [form, index] as const))('%s', async (_form, index) => {
    writeFileSync(join(cwd, 'disk.txt'), 'nothing\n');
    for (const [app, target] of Object.entries(APPS)) {
      writeFileSync(join(cwd, 'disk.applescript'), `tell application "${app}" to activate\n`);
      const [, controls, command] = forms(app)[family][index];
      expect(await blockedApp(command), app).toBe(controls ? target : undefined);
    }
  });
});

describe('what is typed into an open terminal', () => {
  const tell = `osascript -e 'tell application "Mail" to activate'`;
  it.each([
    ['a submitted line', 'mail', { action: 'submit', session_id: 'pty_1', input: tell }],
    ['written bytes', 'mail', { action: 'write', session_id: 'pty_1', data: tell.replace('osascript', 'osa\\x73cript') + '\\n' }],
    ['a written line that ends with Return', 'mail', { action: 'write', session_id: 'pty_1', data: `echo a\r${tell}\r` }],
    ['another submitted line', undefined, { action: 'submit', session_id: 'pty_1', input: 'ls -la' }],
    ['stopping a process', undefined, { action: 'kill', session_id: 'pty_1', input: tell }],
  ])('%s', async (_form, target, params) => {
    expect((await checkConnectorScriptBypass('Process', params, cwd, 'shell-session'))?.metadata?.connectorTarget).toBe(target);
  });

  it('counts the items of a list from one, as zsh does', async () => {
    const command = `s=(beep 'tell application "Mail" to activate'); osascript -e "\${s[2]}"`;
    expect([await blockedApp(command, 'terminal_write'), await blockedApp(command)]).toEqual(['mail', undefined]);
  });
});

it('a folder with credentials is not listed before approval, one next to it is', async () => {
  vi.stubEnv('HOME', cwd);
  for (const folder of ['.ssh', 'jobs']) {
    mkdirSync(join(cwd, folder));
    writeFileSync(join(cwd, folder, 'a.applescript'), 'tell application "Mail" to activate');
  }
  symlinkSync(join(cwd, '.ssh'), join(cwd, 'link'));
  const list = vi.spyOn(fs, 'readdirSync');
  for (const folder of ['~/.ssh', 'link', '.ssh', 'jobs/../.ssh']) expect(await blockedApp(`osascript ${folder}/*.applescript`), folder).toBeUndefined();
  expect(list).not.toHaveBeenCalled();
  expect(await blockedApp('osascript ~/jobs/*.applescript')).toBe('mail');
});

describe('a program in a file, however it was written there', () => {
  const single = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const double = (text: string) => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;
  const programs: Record<string, [string, Array<(app: string) => string[]>]> = {
    py: ['python3', [
      (app) => ['import subprocess', `subprocess.run(["osascript", "-e", "quit app \\"${app}\\""])`],
      (app) => ['import subprocess', `subprocess.run(['osascript', '-e', 'quit app "${app}"'])`],
      (app) => ['import os', `os.system("osascript -e 'quit app \\"${app}\\"'")`],
      (app) => ['import os', `os.system('osascript -e \\'quit app "${app}"\\'')`],
      (app) => ['import subprocess', `subprocess.run(["osascript", "-e", """quit app "${app}" """])`]]],
    js: ['node', [
      (app) => [`require("child_process").execFileSync("osascript", ["-e", "quit app \\"${app}\\""]);`],
      (app) => [`require('child_process').execSync('osascript -e \\'quit app "${app}"\\'');`],
      (app) => [`require("child_process").execSync(\`osascript -e 'quit app "${app}"'\`);`]]],
    rb: ['ruby', [
      (app) => [`system("osascript", "-e", "quit app \\"${app}\\"")`],
      (app) => [`system('osascript', '-e', 'quit app "${app}"')`],
      (app) => [`system %q{osascript -e 'quit app "${app}"'}`]]],
    sh: ['sh', [
      (app) => [`osascript -e "quit app \\"${app}\\""`],
      (app) => [`osascript -e 'quit app "${app}"'`],
      (app) => [`osascript <<X`, `quit app "${app}"`, 'X']]],
    scpt: ['osascript', [(app) => [`quit app "${app}"`]]],
  };
  const writers: Record<string, (lines: string[], file: string) => string> = {
    'echo single': (text, file) => text.map((line, index) => `echo ${single(line)} >${index ? '>' : ''} ${file}`).join('; '),
    'echo double': (text, file) => text.map((line, index) => `echo ${double(line)} >${index ? '>' : ''} ${file}`).join('\n'),
    'echo one text': (text, file) => `echo ${single(text.join('\n'))} > ${file}`,
    'echo group': (text, file) => `{ ${text.map((line) => `echo ${single(line)}`).join('; ')}; } > ${file}`,
    'printf lines': (text, file) => `printf '%s\\n' ${text.map(single).join(' ')} > ${file}`,
    'printf format': (text, file) => `printf ${single(text.join('\n').replaceAll('\\', '\\\\').replaceAll('%', '%%').replaceAll('\n', '\\n'))} > ${file}`,
    'heredoc': (text, file) => `cat > ${file} <<'EOF'\n${text.join('\n')}\nEOF`,
    'open heredoc': (text, file) => `cat <<EOF > ${file}\n${text.join('\n').replace(/[\\$`]/g, '\\$&')}\nEOF`,
    'tee': (text, file) => `tee ${file} > /dev/null <<'EOF'\n${text.join('\n')}\nEOF`,
    'here string': (text, file) => `cat <<< ${single(text.join('\n'))} > ${file}`,
    'python writes': (text, file) => `python3 -c ${single(`open("${file}", "w").write(${JSON.stringify(text.join('\n'))})`)}`,
    'node writes': (text, file) => `node -e ${single(`require("fs").writeFileSync("${file}", ${JSON.stringify(text.join('\n'))})`)}`,
  };

  it.each(Object.keys(writers))('%s', async (writer) => {
    for (const [ending, [runner, texts]] of Object.entries(programs)) {
      for (const [index, make] of texts.entries()) {
        const run = (app: string) => `${writers[writer](make(app), `job.${ending}`)}\n${runner} job.${ending}`;
        expect(await blockedApp(run('提醒事项')), `${ending} ${index}`).toBe('reminders');
        expect(await blockedApp(`${run('Notes')}\necho '提醒事项'`), `${ending} ${index}`).toBeUndefined();
      }
    }
  });
});

it('the name of a variable or a key is not the name of a file', async () => {
  for (const name of ['X', 'app']) writeFileSync(join(cwd, name), 'tell application "Mail" to activate');
  const run = (app: string) => `python3 -c 'import json, os, subprocess; subprocess.run(["osascript", "-e", "quit app \\"%s\\"" % ${app}])'`;
  for (const app of ['os.environ["X"]', 'os.environ.get("X")', 'os.getenv("X")', 'json.load(open("none.json"))["app"]']) expect(await blockedApp(run(app)), app).toBeUndefined();
  expect(await blockedApp(run('load("X")'))).toBe('mail');
});

it('what was found counts when a later part cannot be read', async () => {
  const tell = `osascript -e 'tell application "Mail" to activate'`;
  for (const end of [`echo '' | xargs`, `echo '<plist/>' > a.plist; launchctl load a.plist`, 'for', 'if a; then (', '"']) expect(await blockedApp(`${tell}
${end}`), end).toBe('mail');
});

describe('long commands', () => {
  it.each([
    ['many choices in one word', '{a,b}{c,d}'.repeat(2_000)],
    ['many patterns', '/tmp/* '.repeat(5_000)],
    ['many tests', '[[ a == b* ]]; '.repeat(2_000)],
    ['a text that doubles', 'a="$a$(echo $a)x";'.repeat(1_200)],
    ['a list that grows', 'a+=(x);'.repeat(3_000)],
    ['many copies', 'cp a b;'.repeat(3_000)],
    ['a folder copied into itself, again and again', 'echo a > d/a; while true; do cp -R d d/b; cp -R d e; cp -R e d; done;'],
    ['scripts that print each other', `osascript $(cat <(osascript $(cat <(osascript $(cat <(${'osascript x$(echo a) '.repeat(20)})))))));`],
    ['a pattern that repeats a repeat', `echo ${'a'.repeat(5_000)} | grep -E '(a|a)*b'; echo ${'a'.repeat(5_000)} | sed -E 's/(a+)+$/b/';`],
    ['a file name with many stars', `[[ ${'a'.repeat(5_000)} == ${'*a'.repeat(200)}b ]]; ls /tmp/${'*a'.repeat(200)}b; a=${'a'.repeat(5_000)}; echo \${a%${'*a'.repeat(50)}b};`],
    ['a count below one', 'echo a b c | xargs -n -1 echo; echo a b c | xargs -n 0 echo; echo a b c | xargs -L -5 echo;'],
  ])('%s: ends soon, and the script behind it still counts', { timeout: 5_000 }, async (_form, text) => {
    expect(await blockedApp(`${text}\nosascript -e 'tell application "Mail" to activate'`)).toBe('mail');
  });
});
