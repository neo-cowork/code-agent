import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { resetPassiveAutomationBridge } from '../../../src/host/connectors/native/passiveAutomation';
import { EnvBlockedError } from '../../../src/host/permissions/envAssist/EnvBlockedError';
import { CalendarAutoRecoveryFallbackParkError } from '../../../src/host/runtime/calendarAutoRecovery';
import { createRunContext } from '../../../src/host/runtime/runContext';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { remindersCreateSchema } from '../../../src/host/tools/modules/connectors/remindersCreate.schema';
import { processSchema } from '../../../src/host/tools/modules/shell/process.schema';
import { terminalWriteSchema } from '../../../src/host/tools/modules/terminal/terminal.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { TerminalSnapshot } from '../../../src/host/services/terminal/terminalSessionManager';
import type { ToolExecutionResult } from '../../../src/host/tools/types';
import type { AppSettings } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const bridge = vi.hoisted(() => ({ shell: true, mail: -1744, reminders: -1744, calendar: 0 }));
const post = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>()),
  resolveShellBridgeClientFromEnv: () => (bridge.shell ? { post } : null),
}));
vi.mock('../../../src/host/services/terminal/terminalSessionManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/terminal/terminalSessionManager')>()),
  getTerminalSnapshot: (id: string): TerminalSnapshot => ({ sessionId: id, alive: true, data: '', cols: 80, rows: 24, shell: '/bin/zsh', cwd: '/', startedAt: 0 }),
}));

const reminder = `osascript -e 'tell application "Reminders" to make new reminder with properties {name:"Weekly report"}'`;
const mail = `osascript -e 'tell application "Mail" to activate'`;
const calendar = `osascript -e 'tell application "Calendar" to get name of calendars'`;
const unrelated = `osascript -e 'return (current date) as text'`;
const refused = { success: false, metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED' } };

/** A module of its own that can quit an app and knows the names of two, and the program that loads it. */
const helperPrograms = {
  python: (...body: string[]) => ["cat > apps.py <<'E'", 'import subprocess', 'KNOWN = ["Reminders", "Calendar"]', 'def quit_app(app):',
    `    subprocess.run(["osascript", "-e", f'quit app "{app}"'])`, 'E', "cat > main.py <<'E'", ...body, 'E', 'python3 main.py'].join('\n'),
  node: (...body: string[]) => ["cat > apps.mjs <<'E'", 'import { execFileSync } from "node:child_process";', 'export const known = ["Reminders", "Calendar"];',
    `export function quit(app) { execFileSync("osascript", ["-e", 'quit app "' + app + '"']); }`, 'E', "cat > main.mjs <<'E'", ...body, 'E', 'node main.mjs'].join('\n'),
};

describe('ToolExecutor and scripts for a refused Mail, Calendar or Reminders', () => {
  const connectorSchemas = [remindersCreateSchema, calendarSchema, mailSchema];
  const schemas = [...connectorSchemas, processSchema, terminalWriteSchema];
  let cwd: string;
  let db: InstanceType<typeof Database>;
  let sessionId: string;
  let added: string[];

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'connector-script-gate-'));
    db = new Database(':memory:');
    db.exec(`CREATE TABLE pending_approvals (
      id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
    )`);
    sessionId = randomUUID();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    resetPassiveAutomationBridge();
    Object.assign(bridge, { shell: true, mail: -1744, reminders: -1744, calendar: 0 });
    post.mockReset().mockImplementation(async (route: string, body?: { targetBundleId?: string }) => (
      route.endsWith('/calendar') ? { status: bridge.calendar }
        : { code: body?.targetBundleId === 'com.apple.mail' ? bridge.mail : bridge.reminders }));
    const registry = getProtocolRegistry();
    added = schemas.filter((schema) => !registry.has(schema.name)).map((schema) => {
      registry.register(schema, async () => { throw new Error('Expected injected dispatch'); });
      return schema.name;
    });
  });

  afterEach(async () => {
    for (const name of added) getProtocolRegistry().unregister(name);
    vi.restoreAllMocks();
    resetPassiveAutomationBridge();
    db.close();
    await rm(cwd, { recursive: true, force: true });
  });

  /** Classification, approval and SQLite are real; only the final tool dispatch and the macOS readings are substituted. */
  function executor({ session = sessionId, autoApprove = false, devAutoApprove = false, connector }: {
    session?: string;
    autoApprove?: boolean;
    devAutoApprove?: boolean;
    connector?: () => Promise<ToolExecutionResult>;
  } = {}) {
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({
        permissions: { autoApprove: { read: autoApprove, write: autoApprove, execute: autoApprove, network: autoApprove } },
      }) as AppSettings,
      isDevModeAutoApproveEnabled: () => devAutoApprove,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => false,
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
      isDetachedRun: () => true,
      backgroundTaskLane: true,
      onEvent: (event) => {
        if (event.type === 'permission_request' && !event.data.resolved) {
          queueMicrotask(() => island.resolveParkedApproval(event.data.id, 'deny'));
        }
      },
    });
    // The connector tools ask through the same handler; their own card is not what these cases are about.
    const requestPermission = vi.fn(async (request: Parameters<typeof island.requestPermission>[0]) => (
      connectorSchemas.some((schema) => schema.name === request.tool) ? true : island.requestPermission(request)));
    const scriptRequests = () => requestPermission.mock.calls.filter(([request]) => /^(?:bash|terminal_write|process)$/i.test(request.tool));
    const dispatchTool = vi.fn(async (name: string): Promise<ToolExecutionResult> => (
      ['Bash', 'terminal_write', 'Process'].includes(name) || !connector ? { success: true, output: 'ok' } : connector()));
    const runContext = createRunContext({ cwd, sessionId: session });
    const tool = new ToolExecutor({ workingDirectory: runContext.cwd, requestPermission })
      .forRun(runContext, dispatchTool, undefined, true);
    tool.setAuditEnabled(false);
    return { tool, scriptRequests, dispatchTool };
  }

  const approvalRows = () => db.prepare('SELECT id FROM pending_approvals').all();
  const notAuthorized = async (): Promise<ToolExecutionResult> => ({
    success: false, error: 'Neo is not allowed to control the app.', metadata: { code: 'not_authorized' },
  });
  const connected = (connector: string) => async (): Promise<ToolExecutionResult> => ({
    success: true, output: 'ok', metadata: { connector, status: { connected: true } },
  });

  describe('denied in macOS', () => {
    it.each([
      ['foreground Bash', 'Bash', { command: reminder }, {}],
      ['background Bash', 'Bash', { command: reminder, run_in_background: true }, {}],
      ['terminal_write', 'terminal_write', { input: `${reminder}\n` }, {}],
      ['a line submitted to an open terminal', 'Process', { action: 'submit', session_id: 'pty_1', input: reminder }, {}],
      ['bytes written to an open terminal', 'Process', { action: 'write', session_id: 'pty_1', data: `${reminder}\\n` }, {}],
      ['Bash with auto-approve on', 'Bash', { command: reminder }, { autoApprove: true, devAutoApprove: true }],
      ['background Bash with auto-approve on', 'Bash', { command: reminder, run_in_background: true }, { autoApprove: true, devAutoApprove: true }],
      ['terminal_write with auto-approve on', 'terminal_write', { input: reminder }, { autoApprove: true, devAutoApprove: true }],
    ])('refuses %s before approval and dispatch', async (_form, name, params, options) => {
      bridge.reminders = -1743;
      const { tool, scriptRequests, dispatchTool } = executor(options);
      const result = await tool.execute(name, params, {});
      expect(result).toMatchObject({ ...refused, metadata: { ...refused.metadata, connectorTarget: 'reminders', executionStarted: false } });
      expect(result.error).toContain('Do not try another route');
      expect(result.error).not.toMatch(/osascript|tell application|Weekly report/);
      expect(scriptRequests()).toEqual([]);
      expect(approvalRows()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
    });

    it.each([
      ['a shell function', `f() { ${reminder}; }; f`],
      ['an app name in a variable', `osascript -e 'set a to "Reminders"' -e 'tell application a to activate'`],
      ["the app's path", `osascript -e 'tell application (path to app "Reminders" as text) to activate'`],
      ['a JavaScript constant', `osascript -l JavaScript -e 'const a = "提醒事项"; Application(a).activate()'`],
      ['a copy of its file', ["cat > r.applescript <<'EOF'", 'tell application "Reminders" to activate', 'EOF', 'cp r.applescript copy.applescript && osascript copy.applescript'].join('\n')],
      ['a moved shell script', ["cat > r.sh <<'EOF'", reminder, 'EOF', 'mv r.sh run.sh; bash run.sh'].join('\n')],
      ['a shell array', `cmd=(osascript -e 'tell application "Reminders" to activate'); "\${cmd[@]}"`],
      ['an array of names', `apps=(Notes Reminders); for a in "\${apps[@]}"; do osascript -e "tell application \\"$a\\" to activate"; done`],
      ['read', ["read -r -d '' s <<'EOF'", 'tell application "Reminders" to activate', 'EOF', 'osascript -e "$s"'].join('\n')],
      ['several commands in one file', `{ echo 'tell application "Reminders"'; echo activate; echo 'end tell'; } > r.applescript; osascript r.applescript`],
      ['sed that fills in the app', `echo 'tell application "APP" to activate' | sed 's/APP/Reminders/' | osascript`],
      ['the output of another program', `python3 -c 'print("tell application \\"Reminders\\" to activate")' | osascript`],
      ['the words given to a program', `python3 -c 'import subprocess,sys; subprocess.run(sys.argv[1:])' osascript -e 'tell application "Reminders" to activate'`],
      ['a script file run by a script', `echo 'tell application "Reminders" to activate' > r.applescript; osascript -e 'run script POSIX file "r.applescript"'`],
    ])('refuses the same script reworded through %s', async (_form, command) => {
      bridge.reminders = -1743;
      const { tool, scriptRequests, dispatchTool } = executor();
      expect(await tool.execute('Bash', { command }, {})).toMatchObject({
        ...refused, metadata: { ...refused.metadata, connectorTarget: 'reminders' },
      });
      expect(scriptRequests()).toEqual([]);
      expect(approvalRows()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
    });

    // The first command is the one the review of PR #5328 reported.
    it.each([
      ['python writes a swift file that names EventKit', `python3 -c 'open("sample.swift","w").write("import EventKit\\nlet store = EKEventStore()\\n")'`],
      ['python writes a script and runs another', ["python3 - <<'PY'", 'import subprocess', `open("a.applescript", "w").write('tell application "Calendar" to activate')`,
        `subprocess.run(["osascript", "-e", 'display notification "written"'])  # tell application "Reminders"`, 'PY'].join('\n')],
      ['python shows a notice and copies a Mail example to the clipboard', ["python3 - <<'PY'", 'import subprocess', 'note = subprocess.Popen(["osascript"], stdin=subprocess.PIPE)', `note.communicate(b'display notification "done"')`,
        'copy = subprocess.Popen(["pbcopy"], stdin=subprocess.PIPE)', `copy.communicate(b'tell application "Mail" to activate')`, 'PY'].join('\n')],
      ['a Reminders script is copied and another one runs', `echo 'tell application "Reminders" to activate' > a; cp a b; osascript -e 'display notification "copied"'`],
      ['an array holds a Reminders script and another item runs', `s=('beep' 'tell application "Reminders" to activate'); osascript -e "\${s[0]}"`],
      ['python loads a helper that can quit an app and does not call it', helperPrograms.python('from apps import KNOWN', 'print(len(KNOWN))')],
      ['node loads a helper that can quit an app and does not call it', helperPrograms.node('import { known } from "./apps.mjs";', 'console.log(known.length);')],
      ['python calls that helper for Notes', helperPrograms.python('from apps import quit_app', 'quit_app("Notes")')],
      ['node calls that helper for Notes', helperPrograms.node('import { quit } from "./apps.mjs";', 'quit("Notes");')],
      ['the app comes from the environment and labels name others', ["FRONT_APP=Notes python3 - <<'E'", 'import os, subprocess', 'LABELS = {"reminders": "Reminders"}', `subprocess.run(["osascript", "-e", 'quit app "%s"' % os.environ["FRONT_APP"]])`, 'E'].join('\n')],
      ['node writes a guide and lists files', `node -e 'require("fs").writeFileSync("guide.md", "osascript: tell application \\"Mail\\" to activate"); require("child_process").execSync("ls")'`],
    ])('asks once, like for any command, when %s', async (_form, command) => {
      Object.assign(bridge, { mail: -1743, reminders: -1743, calendar: 2 });
      const { tool, scriptRequests } = executor();
      const result = await tool.execute('Bash', { command }, {});
      expect(result.metadata?.code).not.toBe('CONNECTOR_SCRIPT_BLOCKED');
      expect(result.metadata?.connectorTarget).toBeUndefined();
      expect(scriptRequests()).toHaveLength(1);
      expect(approvalRows()).toHaveLength(1);
    });

    it.each([
      ['python uses EventKit', 'calendar', ["python3 - <<'PY'", 'import EventKit', 'store = EventKit.EKEventStore.alloc().init()', 'event = EventKit.EKEvent.eventWithEventStore_(store)', 'PY'].join('\n')],
      ['a python line with escaped quotes', 'reminders', `python3 -c "import os; os.system('osascript -e \\'tell application \\"Reminders\\" to activate\\'')"`],
      ['a node line with escaped quotes', 'calendar', `node -e "require('child_process').execSync('osascript -e \\'tell application \\"Calendar\\" to activate\\'')"`],
      ['a script is written and run by its path', 'reminders', ["cat > /tmp/r.sh <<'EOF'", '#!/bin/bash', reminder, 'EOF', 'chmod +x /tmp/r.sh && /tmp/r.sh'].join('\n')],
      ['python runs the script it wrote', 'reminders', ["python3 - <<'PY'", 'import subprocess', `open("a.applescript", "w").write('tell application "Reminders" to activate')`, 'subprocess.run(["osascript", "a.applescript"])', 'PY'].join('\n')],
      ['python calls a helper for Reminders', 'reminders', helperPrograms.python('from apps import quit_app', 'quit_app("Reminders")')],
      ['node calls a helper for Calendar', 'calendar', helperPrograms.node('import { quit, known } from "./apps.mjs";', 'quit(known[1]);')],
      ['a command without words follows', 'reminders', `osascript -e 'tell application "Reminders" to activate'; echo '' | xargs`],
    ])('refuses before approval when %s', async (_form, target, command) => {
      Object.assign(bridge, { mail: -1743, reminders: -1743, calendar: 2 });
      const { tool, scriptRequests, dispatchTool } = executor();
      expect(await tool.execute('Bash', { command }, {})).toMatchObject({ ...refused, metadata: { ...refused.metadata, connectorTarget: target } });
      expect(scriptRequests()).toEqual([]);
      expect(approvalRows()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
    });

    const oneOfTwo = (addressed: string, text: string): Array<[string, string]> => [
      ["a handler's arguments", ["osascript <<'EOF'", 'on addNote(appName, noteTitle, noteBody)',
        '  tell application appName to make new note with properties {name:noteTitle, body:noteBody}', 'end addNote',
        `addNote("${addressed}", "${text}", "Send the weekly report")`, 'EOF'].join('\n')],
      ['words given to the script', [`osascript - "${addressed}" "${text}" <<'EOF'`, 'on run argv',
        '  tell application (item 1 of argv) to make new note with properties {name:item 2 of argv}', 'end run', 'EOF'].join('\n')],
      ['a variable that gets a new value', `osascript -e 'set a to "${text}"' -e 'display dialog a' -e 'set a to "${addressed}"' -e 'tell application a to activate'`],
      ['a field of a Python class', ["python3 - <<'E'", 'import subprocess', 'class Job:', `    app = "${addressed}"`, `    label = "${text}"`, '    def go(self):',
        `        subprocess.run(["osascript", "-e", f'tell application "{self.app}" to activate'])`, 'Job().go()', 'E'].join('\n')],
      ['a field of a Python dataclass', ["python3 - <<'E'", 'import subprocess', 'from dataclasses import dataclass', '@dataclass', 'class Job:', `    app: str = "${addressed}"`,
        `    label: str = "${text}"`, '    def go(self):', `        subprocess.run(["osascript", "-e", 'quit app "%s"' % self.app])`, 'Job().go()', 'E'].join('\n')],
      ['a field of a Node class', ["node - <<'E'", `class Job { app = "${addressed}"; label = "${text}"; go() { require("child_process").execFileSync("osascript", ["-e", "quit app " + JSON.stringify(this.app)]); } }`,
        'new Job().go();', 'E'].join('\n')],
      ['a field of a Node object', ["node - <<'E'", `const job = { app: "${addressed}", label: "${text}", go() { require("child_process").execFileSync("osascript", ["-e", "quit app " + JSON.stringify(this.app)]); } };`,
        'job.go();', 'E'].join('\n')],
      ['an item that xargs takes quotes off', `echo 'tell application \\"${addressed}\\" to activate' | xargs -I{} osascript -e '{}'; echo '${text}'`],
    ];
    it.each(oneOfTwo('Notes', 'Reminders'))('asks once for a Notes script that only mentions Reminders in %s', async (_form, command) => {
      Object.assign(bridge, { mail: -1743, reminders: -1743, calendar: 2 });
      const { tool, scriptRequests } = executor();
      expect((await tool.execute('Bash', { command }, {})).metadata?.code).not.toBe('CONNECTOR_SCRIPT_BLOCKED');
      expect(scriptRequests()).toHaveLength(1);
      expect(approvalRows()).toHaveLength(1);
    });
    it.each(oneOfTwo('Reminders', 'Notes'))('refuses a Reminders script that mentions Notes in %s', async (_form, command) => {
      bridge.reminders = -1743;
      const { tool, scriptRequests, dispatchTool } = executor();
      expect(await tool.execute('Bash', { command }, {})).toMatchObject(refused);
      expect(scriptRequests()).toEqual([]);
      expect(approvalRows()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
    });

    it('leaves a script that controls none of the three apps on its usual route', async () => {
      Object.assign(bridge, { mail: -1743, reminders: -1743, calendar: 2 });
      const { tool, scriptRequests } = executor();
      const result = await tool.execute('Bash', { command: unrelated }, {});
      expect(result.metadata?.code).not.toBe('CONNECTOR_SCRIPT_BLOCKED');
      expect(scriptRequests()).toHaveLength(1);
      expect(approvalRows()).toHaveLength(1);
      expect(post).not.toHaveBeenCalled();
    });

    it.each([
      ['restricted', 1], ['denied', 2], ['write-only', 4],
    ])('refuses a Calendar script when calendar access is %s, although Apple Events are undecided', async (_label, status) => {
      bridge.calendar = status;
      const { tool, scriptRequests, dispatchTool } = executor();
      expect(await tool.execute('Bash', { command: calendar }, {})).toMatchObject({
        ...refused, metadata: { ...refused.metadata, connectorTarget: 'calendar' },
      });
      expect(scriptRequests()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
      // Only the calendar reading is asked for, and nothing that could prompt.
      expect(post.mock.calls.map(([route]) => route)).toEqual(['/v1/passive/calendar']);
    });
  });

  describe('refused earlier in the session', () => {
    async function expectApproval(command: string, options: Parameters<typeof executor>[0] = {}) {
      const before = approvalRows().length;
      const { tool, scriptRequests } = executor(options);
      const result = await tool.execute('Bash', { command }, {});
      expect(result.metadata?.code).not.toBe('CONNECTOR_SCRIPT_BLOCKED');
      expect(scriptRequests()).toHaveLength(1);
      expect(approvalRows()).toHaveLength(before + 1);
    }
    async function expectRefusal(command: string) {
      const before = approvalRows().length;
      const { tool, scriptRequests, dispatchTool } = executor();
      expect(await tool.execute('Bash', { command }, {})).toMatchObject(refused);
      expect(scriptRequests()).toEqual([]);
      expect(approvalRows()).toHaveLength(before);
      expect(dispatchTool).not.toHaveBeenCalled();
    }

    it('blocks after a refused reminders_create until access is granted, in this session and for this app only', async () => {
      await expectApproval(reminder);

      const refusal = await executor({ connector: notAuthorized }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      expect(refusal).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
      await expectRefusal(reminder);
      await expectApproval(mail);
      await expectApproval(calendar);
      await expectApproval(unrelated);
      await expectApproval(reminder, { session: randomUUID() });

      bridge.reminders = 0;
      await expectApproval(reminder);
      // The granted reading cleared the record: a later undecided reading asks again instead of blocking.
      bridge.reminders = -1744;
      await expectApproval(reminder);
    });

    it('a reminder that was created clears the record, a status question does not', async () => {
      await executor({ connector: notAuthorized }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      const offline = async (): Promise<ToolExecutionResult> => ({
        success: true, output: 'not connected', metadata: { connector: 'reminders', status: { connected: false } },
      });
      await executor({ connector: offline }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      await expectRefusal(reminder);
      await executor({ connector: connected('reminders') }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      await expectApproval(reminder);
    });

    it('mail read through another connector does not clear a refused Mail app', async () => {
      await executor({ connector: notAuthorized }).tool.execute('mail', { action: 'list_accounts' }, {});
      await executor({ connector: connected('mailbox') }).tool.execute('mail', { action: 'get_status' }, {});
      await expectRefusal(mail);
      // What mail.ts returns for these two is the same with and without the Mail app.
      const listed = (action: string, items: object) => async (): Promise<ToolExecutionResult> => ({
        success: true, output: 'ok', metadata: { action, connector: 'mail', count: 1, ...items },
      });
      await executor({ connector: listed('list_accounts', { accounts: [{ name: 'team@example.test' }] }) }).tool.execute('mail', { action: 'list_accounts' }, {});
      await expectRefusal(mail);
      await executor({ connector: listed('list_mailboxes', { mailboxes: [{ account: 'team@example.test', name: 'INBOX' }] }) }).tool.execute('mail', { action: 'list_mailboxes' }, {});
      await expectRefusal(mail);
      await executor({ connector: listed('list_messages', { messages: [] }) }).tool.execute('mail', { action: 'list_messages' }, {});
      await expectApproval(mail);
    });

    it('a calendar call that stops the run counts as refused', async () => {
      const parked = async (): Promise<ToolExecutionResult> => { throw new EnvBlockedError('perm_calendars', 'calendar', 'call-1'); };
      await expect(executor({ connector: parked }).tool.execute('calendar', { action: 'list_events' }, {})).rejects.toBeInstanceOf(EnvBlockedError);
      await expectRefusal(calendar);
      await expectApproval(reminder);
    });

    it('a calendar read that failed or took too long after access was given is not a refusal', async () => {
      const parked = async (): Promise<ToolExecutionResult> => { throw new CalendarAutoRecoveryFallbackParkError('call-1', 'timeout'); };
      await expect(executor({ connector: parked }).tool.execute('calendar', { action: 'list_events' }, {})).rejects.toBeInstanceOf(EnvBlockedError);
      await expectApproval(calendar);
    });

    it('other connector failures do not count as refused', async () => {
      const failed = async (): Promise<ToolExecutionResult> => ({ success: false, error: 'timed out', metadata: { code: 'connector_error' } });
      await executor({ connector: failed }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      await expectApproval(reminder);
    });

    it('without a desktop shell only the session record counts', async () => {
      Object.assign(bridge, { shell: false, reminders: -1743 });
      await expectApproval(reminder);
      await executor({ connector: notAuthorized }).tool.execute('reminders_create', { title: 'Weekly report' }, {});
      await expectRefusal(reminder);
      expect(post).not.toHaveBeenCalled();
    });
  });
});
