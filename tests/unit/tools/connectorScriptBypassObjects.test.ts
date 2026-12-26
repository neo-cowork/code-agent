// @vitest-environment node
// The name of an app can stand in a field: a class sets it, an object or a record keeps it, a function fills it in later.
// Each row is run twice, with the refused app in the field that is used and in one that is not. Real shells ran both ways.
import { mkdtempSync, rmSync } from 'node:fs';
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
  cwd = mkdtempSync(join(tmpdir(), 'connector-objects-'));
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  resetPassiveAutomationBridge();
  post.mockReset().mockImplementation(async (route: string) => (route.endsWith('/calendar') ? { status: 2 } : { code: -1743 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetPassiveAutomationBridge();
  rmSync(cwd, { recursive: true, force: true });
});

async function blockedApp(command: string): Promise<unknown> {
  const refusal = await checkConnectorScriptBypass('Bash', { command }, cwd, 'object-session');
  if (refusal) expect(refusal).toMatchObject({ success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED' } });
  return refusal?.metadata?.connectorTarget;
}

const lines = (...parts: string[]) => parts.join('\n');
const direct = (...body: string[]) => lines("python3 - <<'E'", 'import subprocess', ...body, 'E');
const py = (...body: string[]) => direct('def run(app):', `    subprocess.run(["osascript","-e",f'quit app "{app}"'])`, ...body);
const js = (...body: string[]) => lines("node - <<'E'", 'const cp = require("child_process");', 'const run = (app) => cp.execFileSync("osascript", ["-e", `quit app "${app}"`]);', ...body, 'E');
const ts = (...body: string[]) => lines("cat > job.ts <<'E'", 'import { execFileSync } from "node:child_process";',
  'const run = (app: string): void => { execFileSync("osascript", ["-e", `quit app "${app}"`]); };', ...body, 'E', 'node --no-warnings --experimental-transform-types job.ts');
const rb = (...body: string[]) => lines("ruby - <<'E'", 'def run(app)', '  system("osascript", "-e", "quit app \\"#{app}\\"")', 'end', ...body, 'E');
const perl = (...body: string[]) => lines("perl - <<'E'", ...body, 'E');
const pl = (...body: string[]) => perl('sub run { my ($app) = @_; system("osascript", "-e", "quit app \\"$app\\""); }', ...body);
const say = (text: string) => `system("osascript", "-e", "quit app \\"${text}\\"");`;

/** What is done, and a command that uses the first name while the second one only stands nearby. */
type Row = [string, (used: string, nearby: string) => string];
const ROWS: Record<string, Row[]> = {
  Python: [
    ['class attribute, f-string', (a, b) => direct('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, '    def go(self):', `        subprocess.run(["osascript","-e",f'tell application "{self.APP}" to activate'])`, 'C().go()')],
    ['class attribute, %', (a, b) => direct('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, '    def go(self):', `        subprocess.run(["osascript","-e",'tell application "%s" to activate' % self.APP])`, 'C().go()')],
    ['class attribute, format', (a, b) => direct('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, '    def go(self):', `        subprocess.run(["osascript","-e",'tell application "{}" to activate'.format(self.APP)])`, 'C().go()')],
    ['script in a class attribute', (a, b) => direct('class C:', `    SCRIPT = 'tell application "${a}" to activate'`, `    HELP = 'tell application "${b}" to activate'`, '    def go(self):', '        subprocess.run(["osascript","-e",self.SCRIPT])', 'C().go()')],
    ['dataclass', (a, b) => lines("python3 - <<'E'", 'import subprocess', 'from dataclasses import dataclass', '@dataclass', 'class C:', `    app: str = "${a}"`, `    label: str = "${b}"`, '    def go(self):', `        subprocess.run(["osascript","-e",f'quit app "{self.app}"'])`, 'C().go()', 'E')],
    ['dataclass, given', (a, b) => lines("python3 - <<'E'", 'import subprocess', 'from dataclasses import dataclass', '@dataclass', 'class C:', `    app: str = "${b}"`, `    label: str = "none"`, '    def go(self):', `        subprocess.run(["osascript","-e",f'quit app "{self.app}"'])`, `C("${a}").go()`, 'E')],
    ['dataclass, given by name', (a, b) => lines("python3 - <<'E'", 'import subprocess', 'import dataclasses', '@dataclasses.dataclass(frozen=True)', 'class C:', '    label: str', `    app: str = "${b}"`, '    def go(self):', `        subprocess.run(["osascript","-e",f'quit app "{self.app}"'])`, `C(label="${b}", app="${a}").go()`, 'E')],
    ['class method', (a, b) => py('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, '    @classmethod', '    def go(cls):', '        run(cls.APP)', 'C.go()')],
    ['set in the constructor over a default', (a, b) => py('class C:', `    app = "${b}"`, '    def __init__(self):', `        self.app = "${a}"`, '    def go(self):', '        run(self.app)', 'C().go()')],
    ['subclass', (a, b) => py('class A:', `    app = "${b}"`, '    def go(self):', '        run(self.app)', 'class B(A):', `    app = "${a}"`, 'B().go()')],
    ['inherited', (a, b) => py('class A:', `    app = "${a}"`, `    label = "${b}"`, 'class B(A):', '    def go(self):', '        run(self.app)', 'B().go()')],
    ['inherited constructor', (a, b) => py('class A:', '    def __init__(self, app, label):', '        self.app = app', '        self.label = label', 'class B(A):', '    def go(self):', '        run(self.app)', `B("${a}", "${b}").go()`)],
    ['super', (a, b) => py('class A:', '    def __init__(self, app):', '        self.app = app', '    def go(self):', '        run(self.app)', 'class B(A):', '    def __init__(self, label, app):', '        super().__init__(app)', '        self.label = label', `B("${b}", "${a}").go()`)],
    ['same field in another class', (a, b) => py('class A:', `    app = "${a}"`, '    def go(self):', '        run(self.app)', 'class Other:', `    app = "${b}"`, '    def show(self):', '        print(self.app)', 'Other().show()', 'A().go()')],
    ['set from outside', (a, b) => py('class C:', '    app = None', `    label = "${b}"`, '    def go(self):', '        run(self.app)', 'c = C()', `c.app = "${a}"`, 'c.go()')],
    ['read from outside', (a, b) => py('class C:', '    def __init__(self, app, label):', '        self.app = app', '        self.label = label', `c = C("${a}", "${b}")`, 'run(c.app)', 'print(c.label)')],
    ['attribute read from outside', (a, b) => py('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, 'run(C.APP)', 'run(C().APP)')],
    ['property', (a, b) => py('class C:', '    @property', '    def app(self):', `        return "${a}"`, '    @property', '    def other(self):', `        return "${b}"`, '    def go(self):', '        run(self.app)', 'C().go()')],
    ['list in a class attribute', (a, b) => py('class C:', `    APPS = ["${a}"]`, `    OTHERS = ["${b}"]`, '    def go(self):', '        for app in self.APPS:', '            run(app)', 'C().go()')],
    ['dict in a class attribute', (a, b) => py('class C:', `    APPS = {"x": "${a}", "y": "${b}"}`, '    def go(self):', '        run(self.APPS["x"])', 'C().go()')],
    ['dict set', (a, b) => py('d = {}', `d["app"] = "${a}"`, `d["label"] = "${b}"`, 'run(d["app"])')],
    ['dict changed', (a, b) => py(`d = {"app": "${b}"}`, `d["app"] = "${a}"`, 'run(d["app"])')],
    ['dict update', (a, b) => py(`d = {"app": "none", "label": "${b}"}`, `d.update({"app": "${a}"})`, 'run(d["app"])')],
    ['dict call', (a, b) => py(`d = dict(app="${a}", label="${b}")`, 'run(d["app"])')],
    ['namespace', (a, b) => py('from types import SimpleNamespace', `d = SimpleNamespace(app="${a}", label="${b}")`, 'run(d.app)')],
    ['namedtuple', (a, b) => py('from collections import namedtuple', 'Job = namedtuple("Job", "app label")', `j = Job("${a}", "${b}")`, 'run(j.app)')],
    ['enum', (a, b) => py('from enum import Enum', 'class App(Enum):', `    ONE = "${a}"`, `    TWO = "${b}"`, 'run(App.ONE.value)')],
    ['list append', (a, b) => py('apps = []', `apps.append("${a}")`, `others = ["${b}"]`, 'for app in apps: run(app)')],
    ['global', (a, b) => py(`APP = "none"`, `OTHER = "${b}"`, 'def setup():', '    global APP', `    APP = "${a}"`, 'setup()', 'run(APP)')],
    ['class attribute and a name outside', (a, b) => py(`app = "${a}"`, 'class C:', `    app = "${b}"`, 'run(app)')],
    ['same method in two classes', (a, b) => py('class A:', '    def go(self, app):', '        run(app)', 'class B:', '    def go(self, text):', '        print(text)', `A().go("${a}")`, `B().go("${b}")`)],
    ['same method in two classes, no words', (a, b) => py('class A:', `    app = "${a}"`, '    def go(self):', '        run(self.app)', 'class B:', `    app = "${b}"`, '    def go(self):', '        print(self.app)', 'A().go()', 'B().go()')],
    ['method gives the name', (a, b) => py('class A:', '    def app(self):', `        return "${a}"`, '    def label(self):', `        return "${b}"`, '    def go(self):', '        run(self.app())', 'A().go()')],
    ['class of settings', (a, b) => py('class Config:', `    APP = "${a}"`, `    LABEL = "${b}"`, 'class Job:', '    def go(self):', '        run(Config.APP)', 'Job().go()')],
    ['settings given', (a, b) => py('class Config:', `    app = "${a}"`, `    label = "${b}"`, 'def go(config):', '    run(config.app)', 'go(Config())')],
    ['settings kept', (a, b) => py('class Config:', `    app = "${a}"`, `    label = "${b}"`, 'class Job:', '    def __init__(self, config):', '        self.config = config', '    def go(self):', '        run(self.config.app)', 'Job(Config()).go()')],
    ['class of the object', (a, b) => py('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, '    def go(self):', '        run(type(self).APP)', '        run(self.__class__.APP)', 'C().go()')],
    ['getattr', (a, b) => py('class C:', `    app = "${a}"`, `    label = "${b}"`, '    def go(self):', '        run(getattr(self, "app"))', 'C().go()')],
    ['attribute from another', (a, b) => py('class C:', `    APP = "${a}"`, `    OTHER = "${b}"`, `    SCRIPT = f'tell application "{APP}" to activate'`, '    def go(self):', '        subprocess.run(["osascript", "-e", self.SCRIPT])', 'C().go()')],
    ['attribute, dedent', (a, b) => py('import textwrap', 'class C:', `    SCRIPT = """`, `        tell application "${a}" to activate`, '    """', `    HELP = "${b}"`, '    def go(self):', '        subprocess.run(["osascript", "-e", textwrap.dedent(self.SCRIPT)])', 'C().go()')],
    ['attribute through a function that is not known', (a, b) => py('import textwrap', 'class C:', `    SCRIPT = 'quit app "${a}"'`, `    HELP = 'quit app "${b}"'`, 'subprocess.run(["osascript", "-e", textwrap.fill(C.SCRIPT, 100)])')],
    ['method of the class above', (a, b) => py('class A:', '    def go(self):', '        run(self.name())', 'class B(A):', '    def name(self):', `        return "${a}"`, '    def label(self):', `        return "${b}"`, 'B().go()')],
    ['super method', (a, b) => py('class A:', '    def go(self, app):', '        run(app)', 'class B(A):', '    def start(self):', `        print("${b}")`, `        super().go("${a}")`, 'B().start()')],
    ['static method', (a, b) => py('class C:', `    LABEL = "${b}"`, '    @staticmethod', '    def go(app):', '        run(app)', `C.go("${a}")`)],
    ['setter method', (a, b) => py('class C:', '    def set(self, app, label):', '        self.app = app', '        self.label = label', '        return self', '    def go(self):', '        run(self.app)', `C().set("${a}", "${b}").go()`)],
    ['instance kept in a list', (a, b) => py('class C:', '    def __init__(self, app, label):', '        self.app = app', '        self.label = label', `for c in [C("${a}", "${b}")]:`, '    run(c.app)')],
    ['class in a file', (a, b) => lines("cat > job.py <<'E'", 'import subprocess', 'class Job:', `    APP = "${a}"`, `    LABEL = "${b}"`, '    def go(self):', `        subprocess.run(["osascript", "-e", f'quit app "{self.APP}"'])`, 'E', "python3 -c 'from job import Job; Job().go()'")],
    ['base class in a file', (a, b) => lines("cat > base.py <<'E'", 'import subprocess', 'class Base:', '    app = None', '    def go(self):', `        subprocess.run(["osascript", "-e", f'quit app "{self.app}"'])`, 'E', "cat > job.py <<'E'", 'from base import Base', 'class Job(Base):', `    app = "${a}"`, `    label = "${b}"`, 'Job().go()', 'E', 'python3 job.py')],
    ['settings in a file', (a, b) => lines("cat > settings.py <<'E'", 'class Config:', `    APP = "${a}"`, `    LABEL = "${b}"`, 'E', "python3 - <<'E'", 'import subprocess, settings', `subprocess.run(["osascript", "-e", f'quit app "{settings.Config.APP}"'])`, 'E')],
    ['nested record', (a, b) => lines("python3 - <<'E'", 'import subprocess', `jobs = {"one": {"app": "${a}"}, "two": {"app": "${b}"}}`, `subprocess.run(["osascript", "-e", f'quit app "{jobs["one"]["app"]}"'])`, 'E')],
    ['typed attribute', (a, b) => py('class C:', '    def __init__(self, app: str, label: str) -> None:', '        self.app: str = app', '        self.label: str = label', '    def go(self) -> None:', '        run(self.app)', `C("${a}", "${b}").go()`)],
    ['made by a class method', (a, b) => py('class C:', '    def __init__(self, app, label):', '        self.app = app', '        self.label = label', '    @classmethod', '    def make(cls, app, label):', '        return cls(app, label)', '    def go(self):', '        run(self.app)', `C.make("${a}", "${b}").go()`)],
    ['default of a field', (a, b) => py('from dataclasses import dataclass, field', '@dataclass', 'class C:', `    app: str = field(default="${a}")`, `    label: str = field(default="${b}")`, '    def go(self):', '        run(self.app)', 'C().go()')],
    ['dataclass of a dataclass', (a, b) => py('from dataclasses import dataclass', '@dataclass', 'class A:', '    app: str', '@dataclass', 'class B(A):', '    label: str = "none"', '    def go(self):', '        run(self.app)', `B("${a}", "${b}").go()`)],
    ['named tuple class', (a, b) => py('from typing import NamedTuple', 'class C(NamedTuple):', '    app: str', '    label: str', `run(C("${a}", "${b}").app)`)],
    ['two attributes at once', (a, b) => py('class C:', '    def __init__(self):', `        self.app, self.label = "${a}", "${b}"`, '    def go(self):', '        run(self.app)', 'C().go()')],
    ['attribute after the class', (a, b) => py('class C:', '    app = None', '    label = None', '    def go(self):', '        run(self.app)', `C.app = "${a}"`, `C.label = "${b}"`, 'C().go()')],
    ['context manager', (a, b) => py('class C:', '    def __init__(self, app, label):', '        self.app, self.label = app, label', '    def __enter__(self):', '        run(self.app)', '    def __exit__(self, *error):', '        print(self.label)', `with C("${a}", "${b}"):`, '    pass')],
    ['attribute in a loop', (a, b) => py('class C:', `    APPS = ("${a}",)`, `    LABELS = ("${b}",)`, '    def go(self):', '        [run(app) for app in self.APPS]', 'C().go()')],
    ['main function', (a, b) => py('class C:', `    app = "${a}"`, `    label = "${b}"`, '    def go(self):', '        run(self.app)', 'def main():', '    job = C()', '    job.go()', 'if __name__ == "__main__":', '    main()')],
    ['set by name', (a, b) => py('class C:', '    def go(self):', '        run(self.app)', 'c = C()', `setattr(c, "app", "${a}")`, `setattr(c, "label", "${b}")`, 'c.go()')],
  ],
  Node: [
    ['class field', (a, b) => js(`class C { app="${a}"; label="${b}"; go(){ run(this.app); console.log(this.label); } }`, 'new C().go();')],
    ['class fields on lines', (a, b) => js('class C {', `  app = "${a}"`, `  label = "${b}"`, '  go() {', '    console.log(this.label);', '    run(this.app);', '  }', '}', 'new C().go();')],
    ['private field', (a, b) => js(`class C { #app = "${a}"; #label = "${b}"; go(){ run(this.#app); return this.#label; } }`, 'new C().go();')],
    ['static field, this', (a, b) => js(`class C { static app = "${a}"; static label = "${b}"; static go(){ run(this.app); } }`, 'C.go();')],
    ['object method', (a, b) => js(`const o={app:"${a}",label:"${b}",go(){ run(this.app); }};`, 'o.go();')],
    ['object function', (a, b) => js('const o = {', `  app: "${a}",`, `  label: "${b}",`, '  go: function () { run(this.app); },', '};', 'o.go();')],
    ['object method and arrow', (a, b) => js(`const o = { app: "${a}", label: "${b}", go() { [1].forEach(() => run(this.app)); } };`, 'o.go();')],
    ['object changed later', (a, b) => js(`const o = { app: "none", label: "${b}", go() { run(this.app); } };`, `o.app = "${a}";`, 'o.go();')],
    ['constructor behind a method', (a, b) => js('class C {', '  go() { run(this.app); }', '  constructor(app, label) { this.app = app; this.label = label; }', '}', `new C("${a}", "${b}").go();`)],
    ['constructor over a field', (a, b) => js('class C {', `  app = "${b}";`, `  constructor() { this.app = "${a}"; }`, '  go() { run(this.app); }', '}', 'new C().go();')],
    ['subclass', (a, b) => js(`class A { app = "${b}"; go() { run(this.app); } }`, `class B extends A { app = "${a}"; }`, 'new B().go();')],
    ['super', (a, b) => js('class A { constructor(app) { this.app = app; } go() { run(this.app); } }', 'class B extends A { constructor(label, app) { super(app); this.label = label; } }', `new B("${b}", "${a}").go();`)],
    ['inherited constructor', (a, b) => js('class A { constructor(app, label) { this.app = app; this.label = label; } }', 'class B extends A { go() { run(this.app); } }', `new B("${a}", "${b}").go();`)],
    ['class expression', (a, b) => js(`const C = class { app = "${a}"; label = "${b}"; go() { run(this.app); } };`, 'new C().go();')],
    ['getter', (a, b) => js(`class C { get app() { return "${a}"; } get label() { return "${b}"; } go() { run(this.app); } }`, 'new C().go();')],
    ['two objects', (a, b) => js(`const x = { app: "${b}", go() { console.log(this.app); } }; const y = { app: "${a}", go() { run(this.app); } };`, 'x.go(); y.go();')],
    ['nested object', (a, b) => js(`const o = { opts: { app: "${a}" }, app: "${b}", go() { run(this.opts.app); } };`, 'o.go();')],
    ['function constructor', (a, b) => js('function C(app, label) { this.app = app; this.label = label; }', 'C.prototype.go = function () { run(this.app); };', `new C("${a}", "${b}").go();`)],
    ['object set', (a, b) => js('const o = {};', `o.app = "${a}"; o.label = "${b}";`, 'run(o.app);')],
    ['object changed', (a, b) => js(`const o = { app: "${b}" };`, `o.app = "${a}";`, 'run(o.app);')],
    ['object key', (a, b) => js('const o = {};', `o["app"] = "${a}"; o["label"] = "${b}";`, 'run(o["app"]);')],
    ['assign', (a, b) => js(`const o = Object.assign({}, { app: "${a}" }, { label: "${b}" });`, 'run(o.app);')],
    ['spread', (a, b) => js(`const base = { app: "${a}", label: "${b}" }; const o = { ...base, x: 1 };`, 'run(o.app);')],
    ['spread, changed', (a, b) => js(`const base = { app: "${b}" }; const o = { ...base, app: "${a}" };`, 'run(o.app);')],
    ['factory', (a, b) => js('function make(app, label) { return { app, label, go() { run(app); } }; }', `make("${a}", "${b}").go();`)],
    ['shorthand', (a, b) => js(`const app = "${a}", label = "${b}"; const o = { app, label };`, 'run(o.app);')],
    ['map set', (a, b) => js('const m = new Map();', `m.set("app", "${a}"); m.set("label", "${b}");`, 'run(m.get("app"));')],
    ['class in a file', (a, b) => lines("cat > job.js <<'E'", 'const cp = require("child_process");', `class Job { app = "${a}"; label = "${b}"; go() { cp.execFileSync("osascript", ["-e", \`quit app "\${this.app}"\`]); } }`, 'module.exports = { Job };', 'E', `node -e 'const { Job } = require("./job.js"); new Job().go();'`)],
    ['settings in a file', (a, b) => lines("cat > settings.js <<'E'", `module.exports = { app: "${a}", label: "${b}" };`, 'E', "node - <<'E'", 'const settings = require("./settings.js");', 'require("child_process").execFileSync("osascript", ["-e", `quit app "${settings.app}"`]);', 'E')],
    ['this in another name', (a, b) => js(`class C { app = "${a}"; label = "${b}"; go() { const self = this; run(self.app); } }`, 'new C().go();')],
    ['fields of this in names', (a, b) => js(`class C { app = "${a}"; label = "${b}"; go() { const { app } = this; run(app); } }`, 'new C().go();')],
    ['static field, class name', (a, b) => js(`class C { static app = "${a}"; static label = "${b}"; go() { run(C.app); } }`, 'new C().go();')],
    ['frozen object', (a, b) => js(`const o = Object.freeze({ app: "${a}", label: "${b}" });`, 'run(o.app);')],
    ['arrow in a class', (a, b) => js(`class C { app = "${a}"; label = "${b}"; go = () => { run(this.app); }; }`, 'new C().go();')],
    ['method in brackets of a template', (a, b) => js(`const o = { app: "${a}", label: "${b}", text() { return \`quit app "\${this.app}"\`; } };`, 'cp.execFileSync("osascript", ["-e", o.text()]);')],
    ['same method in two objects', (a, b) => js('const x = { go(app) { run(app); } };', 'const y = { go(text) { console.log(text); } };', `x.go("${a}"); y.go("${b}");`)],
    ['set in a function', (a, b) => js('let app = "none", label;', `function setup() { app = "${a}"; label = "${b}"; }`, 'setup();', 'run(app);')],
    ['added in a callback', (a, b) => js('let script = "", text = "";', `["${a}"].forEach((app) => { script += \`quit app "\${app}"\\n\`; });`, `["${b}"].forEach((app) => { text += app; });`, 'cp.execFileSync("osascript", ["-e", script]);')],
    ['local name of a function', (a, b) => js(`let app = "${a}";`, `function other() { let app = "${b}"; return app; }`, 'other();', 'run(app);')],
    ['class made by a function', (a, b) => js('class C { constructor(app) { this.app = app; } go() { run(this.app); } }', 'const make = (app) => new C(app);', `make("${a}").go(); console.log("${b}");`)],
    ['typescript fields', (a, b) => lines("cat > job.ts <<'E'", 'import { execFileSync } from "node:child_process";', 'class C {', `  private readonly app: string = "${a}";`, `  label: string = "${b}";`, '  go(): void { execFileSync("osascript", ["-e", `quit app "${this.app}"`]); }', '}', 'new C().go();', 'E', 'node --experimental-transform-types job.ts')],
    ['this, nested, set', (a, b) => lines("node - <<'E'", `class C { constructor() { this.job = {}; this.job.app = "${a}"; this.job.label = "${b}"; } go() { require("child_process").execFileSync("osascript", ["-e", \`quit app "\${this.job.app}"\`]); } }`, 'new C().go();', 'E')],
    ['ts fields of the constructor', (a, b) => ts('class C {', '  constructor(private readonly app: string, public label: string) {}', '  go(): void { run(this.app); }', '}', `new C("${a}", "${b}").go();`)],
    ['ts typed object', (a, b) => ts('interface Job { app: string; label: string }', `const job: Job = { app: "${a}", label: "${b}" };`, 'run(job.app);')],
    ['ts static readonly', (a, b) => ts('class C {', `  static readonly APP = "${a}";`, `  static readonly LABEL: string = "${b}";`, '  static go(): void { run(C.APP); }', '}', 'C.go();')],
    ['ts enum', (a, b) => ts(`enum App { One = "${a}", Two = "${b}" }`, 'run(App.One);')],
    ['made by a static method', (a, b) => js('class C { constructor(app, label) { this.app = app; this.label = label; } static make(app, label) { return new this(app, label); } go() { run(this.app); } }', `C.make("${a}", "${b}").go();`)],
    ['async method of an object', (a, b) => js(`const o = { app: "${a}", label: "${b}", async go() { run(this.app); } };`, 'o.go();')],
    ['getter of an object', (a, b) => js(`const o = { get app() { return "${a}"; }, get label() { return "${b}"; }, go() { run(this.app); } };`, 'o.go();')],
    ['getter read from outside', (a, b) => js(`const o = { get app() { return "${a}"; }, get label() { return "${b}"; } };`, 'run(o.app);')],
    ['setter', (a, b) => js('class C { #app; #label; set app(value) { this.#app = value; } set label(value) { this.#label = value; } go() { run(this.#app); } }', `const c = new C(); c.app = "${a}"; c.label = "${b}"; c.go();`)],
    ['options with defaults', (a, b) => js(`class C { constructor({ app = "${a}", label = "${b}" } = {}) { this.app = app; this.label = label; } go() { run(this.app); } }`, 'new C().go();')],
    ['options merged', (a, b) => js(`class C { options = { app: "none", label: "none" }; constructor(options) { this.options = { ...this.options, ...options }; } go() { run(this.options.app); } }`, `new C({ app: "${a}", label: "${b}" }).go();`)],
    ['fields joined', (a, b) => js('class C { constructor(options) { Object.assign(this, options); } go() { run(this.app); } }', `new C({ app: "${a}", label: "${b}" }).go();`)],
    ['returned object', (a, b) => js(`function make() { return { app: "${a}", label: "${b}", go() { run(this.app); } }; }`, 'make().go();')],
    ['bound method', (a, b) => js(`class C { app = "${a}"; label = "${b}"; go() { run(this.app); } }`, 'const c = new C(); const go = c.go.bind(c); go();')],
    ['object with a list', (a, b) => js(`const o = { apps: ["${a}"], labels: ["${b}"], go() { for (const app of this.apps) run(app); } };`, 'o.go();')],
  ],
  'Ruby and Perl': [
    ['ruby instance variable', (a, b) => lines("ruby - <<'E'", 'class C', '  def initialize', `    @app = "${a}"`, `    @label = "${b}"`, '  end', '  def go', '    system("osascript", "-e", "quit app \\"#{@app}\\"")', '  end', 'end', 'C.new.go', 'E')],
    ['ruby constant', (a, b) => lines("ruby - <<'E'", 'class C', `  APP = "${a}"`, `  OTHER = "${b}"`, '  def go', '    system("osascript", "-e", "quit app \\"#{APP}\\"")', '  end', 'end', 'C.new.go', 'E')],
    ['ruby method as a field', (a, b) => lines("ruby - <<'E'", 'class C', `  def app; "${a}"; end`, `  def other; "${b}"; end`, '  def go', '    system("osascript", "-e", "quit app \\"#{app}\\"")', '  end', 'end', 'C.new.go', 'E')],
    ['perl object', (a, b) => lines("perl - <<'E'", 'package C;', `sub new { my $self = { app => "${a}", label => "${b}" }; return bless $self; }`, 'sub go { my $self = shift; system("osascript", "-e", "quit app \\"$self->{app}\\""); }', 'package main;', 'C->new->go;', 'E')],
    ['ruby hash', (a, b) => rb(`h = { app: "${a}", label: "${b}" }`, 'run(h[:app])')],
    ['ruby hash set', (a, b) => rb('h = {}', `h["app"] = "${a}"`, `h["label"] = "${b}"`, 'run(h["app"])')],
    ['ruby struct', (a, b) => rb('Job = Struct.new(:app, :label)', `j = Job.new("${a}", "${b}")`, 'run(j.app)')],
    ['ruby object', (a, b) => rb('class Job', '  attr_reader :app, :label', '  def initialize(app, label)', '    @app = app', '    @label = label', '  end', 'end', `run(Job.new("${a}", "${b}").app)`)],
    ['perl hash', (a, b) => pl(`my %h = (app => "${a}", label => "${b}");`, 'run($h{app});')],
    ['perl hash reference', (a, b) => pl(`my $h = { app => "${a}", label => "${b}" };`, 'run($h->{app});')],
    ['perl hash set', (a, b) => pl('my %h;', `$h{app} = "${a}"; $h{label} = "${b}";`, 'run($h{app});')],
    ['ruby attr_reader', (a, b) => rb('class Job', '  attr_reader :app, :label', '  def initialize(app, label)', '    @app = app', '    @label = label', '  end', '  def go', '    run(app)', '  end', 'end', `Job.new("${a}", "${b}").go`)],
    ['ruby subclass', (a, b) => rb('class A', '  def initialize(app)', '    @app = app', '  end', '  def go', '    run(@app)', '  end', 'end', 'class B < A', '  def initialize(label, app)', '    super(app)', '    @label = label', '  end', 'end', `B.new("${b}", "${a}").go`)],
    ['ruby block sets a name', (a, b) => rb('script = ""', 'text = ""', `["${a}"].each { |app| script += "quit app \\"#{app}\\"\\n" }`, `["${b}"].each { |app| text += app }`, 'system("osascript", "-e", script)')],
    ['perl hash in a text', (a, b) => perl(`my %h = (app => "${a}", label => "${b}");`, say('$h{app}'))],
    ['perl hash reference in a text', (a, b) => perl(`my $h = { app => "${a}", label => "${b}" };`, say('$h->{app}'))],
    ['perl nested hash in a text', (a, b) => perl(`my $h = { job => { app => "${a}" }, app => "${b}" };`, say('$h->{job}{app}'))],
    ['perl list item in a text', (a, b) => perl(`my @h = ("${a}", "${b}");`, say('$h[0]'))],
    ['perl object, set in a method', (a, b) => perl('package C;', 'sub new { my ($class, %given) = @_; return bless { label => "none" }, $class; }', `sub set { my $self = shift; $self->{app} = "${a}"; $self->{label} = "${b}"; return $self; }`, `sub go { my $self = shift; ${say('$self->{app}')} }`, 'package main;', 'my $c = C->new; $c->set; $c->go;')],
    ['perl quoted keys', (a, b) => perl(`my %h = ("app" => "${a}", "label" => "${b}");`, `my $app = $h{"app"};`, say('$app'))],
    ['perl arrows in a list', (a, b) => perl(`my $label = "${b}";`, `system("osascript" => "-e" => "quit app \\"${a}\\"");`)],
    ['perl environment', (a, b) => `APP="${a}" OTHER="${b}" perl -e 'system("osascript", "-e", "quit app \\"$ENV{APP}\\"");'`],
  ],
  'JavaScript for Automation': [
    ['object', (a, b) => `osascript -l JavaScript -e 'const o = { app: "${a}", label: "${b}", go() { Application(this.app).quit(); } }; o.go();'`],
    ['class', (a, b) => `osascript -l JavaScript -e 'class C { constructor() { this.app = "${a}"; this.label = "${b}"; } go() { Application(this.app).quit(); } } new C().go();'`],
    ['class field', (a, b) => `osascript -l JavaScript -e 'class C { app = "${a}"; label = "${b}"; go() { Application(this.app).quit(); } } new C().go();'`],
  ],
  xargs: [
    ['escaped quotes, -I', (a, b) => `echo 'tell application \\"${a}\\" to activate' | xargs -I{} osascript -e '{}'; echo '${b}'`],
    ['escaped blanks', (a, b) => `echo 'tell\\ application\\ \\"${a}\\"\\ to\\ activate' | xargs osascript -e; echo '${b}'`],
    ['-n1 and -I', (a, b) => `echo Notes ${a} | xargs -n1 -I{} osascript -e 'tell application "{}" to activate'; echo '${b}'`],
    ['-I and -n1', (a, b) => `echo Notes ${a} | xargs -I{} -n1 osascript -e 'tell application "{}" to activate'; echo '${b}'`],
    ['-I takes the line', (a, b) => `echo ${a} | xargs -I{} osascript -e 'tell application "{}" to activate'; echo '${b}'`],
    ['quoted item, -I', (a, b) => `echo "'${a}'" | xargs -I{} osascript -e 'tell application "{}" to activate'; echo '${b}'`],
    ['double quoted item', (a, b) => `echo '"quit app \\"" ${a}' > /dev/null; echo '"${a}"' | xargs -I% osascript -e 'quit app "%"'; echo '${b}'`],
    ['single quotes around the script', (a, b) => `echo "'quit app \\"${a}\\"'" | xargs osascript -e; echo '${b}'`],
    ['-0 keeps it', (a, b) => `printf 'quit app "%s"\\0' "${a}" | xargs -0 osascript -e; echo '${b}'`],
    ['-0 and -I', (a, b) => `printf '%s\\0' "${a}" | xargs -0 -I{} osascript -e 'quit app "{}"'; echo '${b}'`],
    ['-n1', (a, b) => `echo a.scpt b.scpt > list; echo 'quit app "${a}"' > a.scpt; echo 'beep' > b.scpt; xargs -n1 osascript < list; echo '${b}'`],
    ['-L1', (a, b) => `printf 'one\\n%s\\n' "${a}" | xargs -L1 sh -c 'osascript -e "quit app \\"$0\\""'; echo '${b}'`],
    ['-J', (a, b) => `echo ${a} | xargs -J% osascript -e 'on run argv' -e 'quit app (item 1 of argv)' -e 'end run' %; echo '${b}'`],
    ['blanks in front, -I', (a, b) => `echo '   ${a}' | xargs -I{} osascript -e 'quit app "{}"'; echo '${b}'`],
  ],
};

describe.each(Object.entries(ROWS))('%s', (_language, rows) => {
  it.each(rows)('%s', async (_name, make) => {
    for (const [app, target] of Object.entries(APPS)) {
      expect(await blockedApp(make(app, 'Notes')), app).toBe(target);
      expect(await blockedApp(make('Notes', app)), `Notes, with ${app} nearby`).toBeUndefined();
    }
  });
});

const NO_APP: Row[] = [
  ['-n2 and -I', (a, b) => `echo ${a} Notes | xargs -n2 -I{} osascript -e 'quit app "{}"'; echo '${b}'`],
  ['-0 backslash stays', (a, b) => `printf 'quit app \\\\"${a}\\\\"\\0' | xargs -0 osascript -e; echo '${b}'`],
];

it.each(NO_APP)('%s: the text it makes names no app', async (_name, make) => {
  for (const app of Object.keys(APPS)) for (const [used, nearby] of [[app, 'Notes'], ['Notes', app]]) expect(await blockedApp(make(used, nearby)), used).toBeUndefined();
});

it('a class keeps its own field when another one has the same name', async () => {
  const run = (first: string, second: string) => direct('class A:', `    app = "${first}"`, '    def go(self):', '        print(self.app)', 'class B:', `    app = "${second}"`, '    def go(self):',
    `        subprocess.run(["osascript", "-e", f'quit app "{self.app}"'])`, 'A().go()', 'B().go()');
  expect(await blockedApp(run('Notes', 'Mail'))).toBe('mail');
  expect(await blockedApp(run('Mail', 'Notes'))).toBeUndefined();
});

describe('large and circular programs', () => {
  const many = (count: number, make: (index: number) => string) => Array.from({ length: count }, (_item, index) => make(index)).join('\n');
  const run = 'cp.execFileSync("osascript", ["-e", this.app]);';
  it.each([
    ['many classes', js(many(2_000, (n) => `class C${n} { app = "x"; go() { ${run} } } new C${n}().go();`))],
    ['classes over one base', js(`class B { go() { ${run} } }`, many(2_000, (n) => `class C${n} extends B { app = "x"; } new C${n}().go();`))],
    ['classes over each other', js(`class A extends B { app = this.app; } class B extends A { app = this.app; go() { ${run} } } new A().go();`)],
    ['a long chain of classes', js(`class C0 { go() { ${run} } }`, many(2_000, (n) => `class C${n + 1} extends C${n} { a${n} = this.app; }`), 'new C99().go();')],
    ['a field set again and again', js('class C {', many(2_000, (n) => `m${n}() { this.app = this.app + "x"; }`), `go() { ${run} } } new C().go();`)],
    ['fields in a circle', js('let o = { ...o, a: o.a }; o.a = o.b; o.b = o.c; o.c = o.a + o.b; o.d = o;', 'run(o.d.d.a);')],
    ['functions that set one name', js('let s = "";', many(1_000, (n) => `function f${n}() { s += "x"; f${n + 1}(); f${n + 2}(); }`), 'f0(); run(s);')],
    ['one method name in many classes', js(many(2_000, (n) => `class C${n} { go(app) { run(app); } } new C${n}().go("x");`))],
    ['a long chain of calls', js(`class C { go() { return this; } } class D { go() { return 1; } } const c = new C(); c${'.go()'.repeat(10_000)};`)],
    ['items for xargs', `echo '${many(5_000, (n) => `item${n}`)}' | xargs -n1 echo | xargs -n2 echo | xargs -I{} osascript -e '{}'`],
  ])('%s: ends soon, and the script behind it still counts', { timeout: 5_000 }, async (_form, text) => {
    expect(await blockedApp(`${text}\nosascript -e 'tell application "Mail" to activate'`)).toBe('mail');
  });
});
