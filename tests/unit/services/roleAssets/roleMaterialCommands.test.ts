// A background command and a terminal session stay listed for every chat after the call that started them. When an
// expert started one, its command, output and log may repeat a private number from the expert's material. Only the chat
// that started it may read it, before and after the material is deleted and the application starts again.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { root, dataDir } = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'role-commands-')));
  process.env.CODE_AGENT_DATA_DIR = join(directory, 'project', '.app-data');
  process.env.CODE_AGENT_LOG_DIR = join(directory, 'project', '.app-data', 'logs');
  process.env.CODE_AGENT_HOME = join(directory, 'home');
  return { root: directory, dataDir: join(directory, 'project', '.app-data') };
});

// The CI machines cannot open a real terminal. A plain child process gives the same output, input and exit. For the
// terminal of the right rail, which is a login shell, it is one that repeats what is typed.
vi.mock('node-pty', async () => {
  const { spawn } = await import('node:child_process');
  return {
    spawn: (shell: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
      const [file, rest] = args.includes('-i') ? ['cat', []] : [shell, args];
      const child = spawn(file, rest, { ...options, detached: true });
      return {
        pid: child.pid,
        write: (data: string) => child.stdin.write(data),
        kill: () => child.kill(),
        onData: (listener: (data: string) => void) => {
          for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => listener(String(data)));
        },
        onExit: (listener: (event: { exitCode: number }) => void) => child.on('close', (code) => listener({ exitCode: code ?? 1 })),
      };
    },
  };
});

import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '../../../../src/host/services/roleAssets/roleMaterials';

const OWNER = 'Harbor Ops';
const OTHER = 'Quay';
/** From the expert's material. */
const PRIVATE_DOCK = 'Cedar-731';
/** From an ordinary file that every chat may know. */
const PUBLIC_DOCK = 'Birch-204';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const project = path.join(root, 'project');
const deleteAll = async (role: string) => {
  for (const material of await listRoleMaterials(role)) await deleteRoleMaterial(role, material.id);
};

type Reader = { role?: string; sessionId: string };
/** The expert in the chat where it works. */
const EXPERT: Reader = { role: OWNER, sessionId: 'harbor' };
/** An ordinary chat, and the same chat's other helper. */
const CHAT: Reader = { sessionId: 'plain' };
const OTHERS: [string, Reader][] = [
  ['another expert in a new chat', { role: OTHER, sessionId: 'quay' }],
  ['another expert that helps in the same chat', { role: OTHER, sessionId: 'harbor' }],
  ['an ordinary new chat', { sessionId: 'plain-2' }],
  ['the same expert in a new chat', { role: OWNER, sessionId: 'harbor-2' }],
];

/** Each start of the application has its own modules, and so its own list of running work. */
async function startApplication() {
  vi.resetModules();
  const { ToolExecutor } = await import('../../../../src/host/tools/toolExecutor');
  const executor = new ToolExecutor({ workingDirectory: project, requestPermission: async () => true });
  return async (reader: Reader, tool: string, params: Record<string, unknown>) => {
    const result = await executor.execute(tool, params, { agentRole: reader.role, sessionId: reader.sessionId });
    return { ok: result.success, text: result.output || result.error || '', all: JSON.stringify(result) };
  };
}
type Ask = Awaited<ReturnType<typeof startApplication>>;

type Mode = 'background' | 'terminal' | 'overdue';

/**
 * Checks a manifest for a dock and complains about it, like a script would. Terminal sessions wait for an answer. An
 * overdue command is an ordinary one that the application moves to the background when its time is up.
 */
async function check(ask: Ask, reader: Reader, dock: string, mode: Mode) {
  const command = `grep -c '${dock}' manifest.csv || echo 'manifest.csv does not list dock ${dock}' >&2`;
  const started = await ask(reader, 'Bash', {
    background: { command, run_in_background: true },
    terminal: { command: `${command}; cat`, pty: true },
    overdue: { command: `${command}; sleep 60`, timeout: 1000 },
  }[mode]);
  expect(started.ok, started.text).toBe(true);
  const id = /<(?:task|session)-id>([\w-]+)</.exec(started.text)![1]!;
  await vi.waitFor(async () => expect((await ask(reader, 'Process', { action: 'log', session_id: id })).text).toContain(`does not list dock ${dock}`), { timeout: 20_000, interval: 100 });
  return { id, started };
}

/** Every way a tool accepts the ID of running work. */
const requests = (id: string): [string, Record<string, unknown>][] => [
  ...['poll', 'log', 'output', 'kill'].map((action): [string, Record<string, unknown>] => ['Process', { action, session_id: id, block: false }]),
  ['Process', { action: 'write', session_id: id, data: 'x' }],
  ['Process', { action: 'submit', session_id: id, input: 'x' }],
  ['Process', { action: 'log', session_id: `../role-task-logs/${id}` }],
  ['Process', { action: 'log', session_id: `../tasks/${id}` }],
  ['task_output', { task_id: id, block: false }],
  ['kill_shell', { task_id: id }],
];

beforeAll(async () => {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(path.join(project, 'manifest.csv'), 'item,dock\nrope,Alder-118\n');
  await addRoleMaterial(OTHER, { kind: 'text', title: 'Hours', content: 'Open from 7 to 16' });
});

afterAll(async () => {
  for (const name of ['CODE_AGENT_LOG_DIR', 'CODE_AGENT_DATA_DIR', 'CODE_AGENT_HOME']) delete process.env[name];
  await fs.rm(root, { recursive: true, force: true });
});

describe('commands an expert leaves running', () => {
  beforeEach(async () => {
    await deleteAll(OWNER);
    await addRoleMaterial(OWNER, { kind: 'text', title: 'Arrival', content: `Loading dock ${PRIVATE_DOCK}` });
  });

  it.each<Mode>(['background', 'terminal', 'overdue'])('shows a %s command only to the chat that started it', { timeout: 120_000 }, async (mode) => {
    const ask = await startApplication();
    const own = await check(ask, EXPERT, PRIVATE_DOCK, mode);
    const plain = await check(ask, CHAT, PUBLIC_DOCK, mode);

    const refused = async (when: string, answer: Ask) => {
      for (const [who, reader] of OTHERS) {
        for (const params of [{ action: 'list' }, { action: 'output' }]) {
          const listed = await answer(reader, 'Process', params);
          expect(listed.all, `${when}: ${who} lists`).not.toContain(PRIVATE_DOCK);
          expect(listed.all, `${when}: ${who} lists`).not.toContain(own.id);
        }
        for (const [tool, params] of requests(own.id)) {
          const found = await answer(reader, tool, params);
          expect(found.all, `${when}: ${who} asks ${tool} ${JSON.stringify(params)}`).not.toContain(PRIVATE_DOCK);
          // The refusal must not confirm that the ID exists.
          const unknown = await answer(reader, tool, JSON.parse(JSON.stringify(params).replace(own.id, UNKNOWN_ID)) as Record<string, unknown>);
          expect(found.text.replaceAll(own.id, UNKNOWN_ID), `${when}: ${who} asks ${tool} ${JSON.stringify(params)}`).toBe(unknown.text);
          expect(found.ok).toBe(false);
        }
      }
    };
    await refused('before deletion', ask);

    // The chat that started the work keeps all of it. An expert without the Process tool opens the log that the receipt names.
    if (mode !== 'overdue') {
      const log = /<output-file>(.+)<\/output-file>/.exec(own.started.text)![1]!;
      expect((await ask(EXPERT, 'Read', { file_path: log })).text).toContain(`does not list dock ${PRIVATE_DOCK}`);
    }
    expect((await ask(EXPERT, 'Process', { action: 'list' })).text).toContain(own.id.slice(0, 8));
    expect((await ask(EXPERT, 'Process', { action: 'poll', session_id: own.id, block: false })).ok).toBe(true);
    expect((await ask({ sessionId: 'harbor' }, 'Process', { action: 'log', session_id: own.id })).text).toContain(PRIVATE_DOCK);
    // Ordinary work stays readable for every chat, also for an expert.
    if (mode !== 'overdue') expect(plain.started.text).toMatch(/<output-file>.+<\/output-file>/);
    const quay = OTHERS[0]![1];
    expect((await ask(quay, 'Process', { action: 'list' })).text).toContain(plain.id.slice(0, 8));
    expect((await ask(quay, 'Process', { action: 'log', session_id: plain.id })).text).toContain(`does not list dock ${PUBLIC_DOCK}`);

    await deleteAll(OWNER);
    await refused('after deletion', ask);
    expect((await ask(EXPERT, 'Process', { action: 'kill', session_id: own.id })).ok).toBe(true);
    expect((await ask(CHAT, 'Process', { action: 'kill', session_id: plain.id })).ok).toBe(true);

    const askAgain = await startApplication();
    await refused('after a restart', askAgain);
    expect((await askAgain(EXPERT, 'Process', { action: 'log', session_id: own.id })).text).toContain(`does not list dock ${PRIVATE_DOCK}`);
    if (mode !== 'overdue') {
      const log = /<output-file>(.+)<\/output-file>/.exec(own.started.text)![1]!;
      expect((await askAgain(EXPERT, 'Read', { file_path: log })).text).toContain(`does not list dock ${PRIVATE_DOCK}`);
      for (const [who, reader] of OTHERS) expect((await askAgain(reader, 'Read', { file_path: log })).all, who).not.toContain(PRIVATE_DOCK);
    }
    if (mode === 'terminal') expect((await askAgain(quay, 'Process', { action: 'log', session_id: plain.id })).text).toContain(PUBLIC_DOCK);
  });

  it('shows the terminal an expert typed into only to its chat', { timeout: 60_000 }, async () => {
    const ask = await startApplication();
    for (const [reader, dock] of [[EXPERT, PRIVATE_DOCK], [CHAT, PUBLIC_DOCK]] as const) {
      expect((await ask(reader, 'terminal_open', {})).ok).toBe(true);
      expect((await ask(reader, 'terminal_write', { input: `grep ${dock} manifest.csv` })).ok).toBe(true);
      await vi.waitFor(async () => expect((await ask(reader, 'terminal_read', {})).text).toMatch(new RegExp(`\\[Neo\\] grep ${dock} manifest.csv\\s+grep ${dock} manifest.csv`)));
    }
    try {
      for (const [who, reader] of OTHERS) {
        const listed = await ask(reader, 'terminal_list', {});
        expect(listed.text, who).toContain('- plain');
        expect(listed.text, who).not.toContain('- harbor');
        for (const [tool, params] of [['terminal_read', {}], ['terminal_wait', { timeout_ms: 300, quiet_ms: 100 }], ['terminal_write', { input: 'date' }]] as const) {
          const found = await ask(reader, tool, { ...params, session_id: EXPERT.sessionId });
          expect(found.all, `${who} asks ${tool}`).not.toContain(PRIVATE_DOCK);
          expect(found.text, `${who} asks ${tool}`).toBe((await ask(reader, tool, { ...params, session_id: 'no-such-chat' })).text);
          expect(found.ok).toBe(false);
        }
        expect((await ask(reader, 'terminal_read', { session_id: CHAT.sessionId })).text, who).toContain(PUBLIC_DOCK);
      }
      expect((await ask({ sessionId: EXPERT.sessionId }, 'terminal_read', {})).text).toContain(PRIVATE_DOCK);
    } finally {
      const { reapTerminalSessions } = await import('../../../../src/host/services/terminal/terminalSessionManager');
      await reapTerminalSessions();
    }
  });

  it('opens a saved log only for the expert that started the command', { timeout: 120_000 }, async () => {
    const ask = await startApplication();
    const own = await check(ask, EXPERT, PRIVATE_DOCK, 'background');
    const plain = await check(ask, CHAT, PUBLIC_DOCK, 'background');
    const log = /"outputFile":"([^"]+)"/.exec(own.started.all)![1]!;
    const logs = path.dirname(log);
    const folder = path.relative(project, logs);
    expect(await fs.readFile(log, 'utf8')).toContain(PRIVATE_DOCK);

    const search = async (when: string) => {
      const quay = OTHERS[0]![1];
      for (const [, reader] of OTHERS) expect((await ask(reader, 'Read', { file_path: log })).all, when).not.toContain(PRIVATE_DOCK);
      expect((await ask(EXPERT, 'Read', { file_path: log })).text, when).toContain(`dock ${PRIVATE_DOCK}`);
      for (const reader of [quay, EXPERT]) {
        for (const [tool, params] of [
          ['Read', { file_path: log.replace('.log', '.json') }],
          ['Read', { file_path: logs }],
          ['Write', { file_path: log, content: 'x' }],
          ['Grep', { pattern: PRIVATE_DOCK, path: logs }],
          ['ListDirectory', { path: logs }],
          ['Bash', { command: `cat '${log}'` }],
          ['Bash', { command: `cat .app-data/*/${own.id}.log` }],
          ['Bash', { command: `cd ${folder} && cat *.log` }],
        ] as [string, Record<string, unknown>][]) {
          const found = await ask(reader, tool, params);
          expect(found.ok, `${when}: ${tool} ${JSON.stringify(params)}`).toBe(false);
          // Refused before it runs, so also on a machine without a sandbox.
          expect(found.text, `${when}: ${tool} ${JSON.stringify(params)}`).toContain('This location is unavailable.');
          expect(found.all.replaceAll(JSON.stringify(params), ''), `${when}: ${tool} ${JSON.stringify(params)}`).not.toContain(`dock ${PRIVATE_DOCK}`);
        }
      }
      for (const tool of ['Grep', 'Glob']) {
        const found = await ask(quay, tool, { pattern: tool === 'Grep' ? PRIVATE_DOCK : '**/*.log', path: project });
        expect(found.all, `${when}: ${tool} from above`).not.toContain(own.id);
      }
      expect((await ask(quay, 'Read', { file_path: path.join(dataDir, 'tasks', `${plain.id}.log`) })).text).toContain(PUBLIC_DOCK);
    };
    await search('before deletion');
    await deleteAll(OWNER);
    await search('after deletion');
    await deleteAll(OTHER);
    // The sandbox keeps the log out of a search from the folder above. Without one, that search does not start.
    const above = await ask(OTHERS[0]![1], 'Bash', { command: `grep -rl 'does not list dock' .app-data` });
    const sandboxed = above.all.includes('"sandboxed":true');
    expect(above.text).toContain(sandboxed ? `${plain.id}.log` : 'This location is unavailable.');
    expect(above.text).not.toContain(own.id);
  });
});
