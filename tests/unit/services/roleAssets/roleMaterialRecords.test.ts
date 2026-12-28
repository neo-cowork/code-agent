// The rejected run on the host side: the data directory lies inside the project, one role reads its materials,
// and the other role's file-change card is built from the same repository.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const quiet = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', () => ({ logger: quiet, createLogger: () => quiet }));

// The shared test setup replaces the platform paths; the audit file has to land in this test's data directory.
vi.mock('../../../../src/host/platform', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/host/platform')>();
  return { ...original, app: { ...original.app, getPath: () => process.env.CODE_AGENT_DATA_DIR ?? '' } };
});

import { resetAuditLogger } from '../../../../src/host/security/auditLogger';
import { captureWorkspacePatch } from '../../../../src/host/services/checkpoint/taskPatchService';
import {
  captureTurnDiff, captureWorkspaceMutationSnapshot, listWorkspacePathsChangedSince,
} from '../../../../src/host/services/checkpoint/turnDiffService';
import { observeMaterialRead } from '../../../../src/host/services/roleAssets/roleMaterialPrivacy';
import { addRoleMaterial, deleteRoleMaterial } from '../../../../src/host/services/roleAssets/roleMaterials';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';

const OWNER = '海港 物流';
const OTHER = '岸桥';
const PRIVATE = /orchid-89|413|Cedar-731|发运入口|装箱计划|到货说明/;

let repo: string;
let dataDir: string;
const items: Array<{ id: string }> = [];

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@test', ...args], { cwd: repo });

async function call(agentRole: string | undefined, tool: string, args: Record<string, unknown>) {
  const executor = new ToolExecutor({ workingDirectory: repo, requestPermission: async () => true });
  executor.setAuditEnabled(true);
  return executor.execute(tool, args, { agentRole, sessionId: `session-${agentRole ?? 'main'}` });
}

const readMaterial = (role: string, filename: string) => call(role, 'MemoryRead', { scope: 'materials', filename });

async function auditFile(): Promise<{ file: string; entries: Array<Record<string, unknown>>; text: string }> {
  const name = `${new Date().toISOString().split('T')[0]}.jsonl`;
  const file = path.join(dataDir, 'audit', name);
  const text = await fs.readFile(file, 'utf8');
  return { file, text, entries: text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>) };
}

beforeAll(async () => {
  repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'role-records-')));
  dataDir = path.join(repo, 'app-data');
  vi.stubEnv('CODE_AGENT_HOME', path.join(repo, 'home'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  git('init', '-q');
  await fs.writeFile(path.join(repo, 'notes.md'), 'draft\n');
  git('add', 'notes.md');
  git('commit', '-q', '-m', 'baseline');
  await fs.mkdir(path.join(dataDir, 'audit'), { recursive: true });
  resetAuditLogger();
  items.push(
    await addRoleMaterial(OWNER, { kind: 'link', title: '发运入口', content: 'https://example.org/willow/dispatch/orchid-89' }),
    await addRoleMaterial(OWNER, { kind: 'text', title: '装箱计划', content: '本次发运装箱数为 413 箱。' }),
    await addRoleMaterial(OWNER, { kind: 'file', title: '到货说明.md', base64: Buffer.from('Dock Cedar-731.').toString('base64') }),
  );
});

afterAll(async () => {
  resetAuditLogger();
  vi.unstubAllEnvs();
  await fs.rm(repo, { recursive: true, force: true });
});

describe('a role reads its materials while the data directory lies inside the project', () => {
  it('keeps the audit entry but none of the material, its title or the index', async () => {
    const outputs = [await readMaterial(OWNER, 'index')];
    for (const item of items) outputs.push(await readMaterial(OWNER, item.id));
    // The read itself is unchanged: the role still gets every fact.
    expect(outputs.map((result) => result.success)).toEqual([true, true, true, true]);
    expect(outputs.map((result) => result.output).join('\n')).toMatch(/orchid-89[\s\S]*413[\s\S]*Cedar-731/);
    // A mixed-up ID is refused; the refusal must not put the index into the audit either.
    expect((await readMaterial(OWNER, items[0].id.slice(0, 24) + items[1].id.slice(24))).success).toBe(false);

    await vi.waitFor(async () => expect((await auditFile()).entries).toHaveLength(5));
    const { entries, text } = await auditFile();
    expect(text).not.toMatch(PRIVATE);
    expect(entries.map((entry) => entry.success)).toEqual([true, true, true, true, false]);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        eventType: 'tool_usage', toolName: 'MemoryRead', sessionId: `session-${OWNER}`,
        input: { scope: 'materials', filename: expect.any(String) }, duration: expect.any(Number),
      });
    }
    expect(entries[1].output).toMatch(/^\[role conversation text omitted: \d+ characters\]$/);
    expect(entries[4].error).toBe('ROLE_MATERIAL_UNAVAILABLE');
  });

  it('omits what a role writes about a material, and keeps the file it wrote', async () => {
    const before = (await auditFile()).entries.length;
    await call(OWNER, 'Write', { file_path: path.join(repo, 'handover.md'), content: 'Dock Cedar-731, 413 cartons' });
    await vi.waitFor(async () => expect((await auditFile()).entries.length).toBeGreaterThan(before));
    const { entries, text } = await auditFile();
    expect(text).not.toMatch(PRIVATE);
    expect(entries.at(-1)).toMatchObject({
      toolName: 'Write',
      input: { file_path: expect.stringContaining('handover.md'), content: '[role conversation text omitted: 27 characters]' },
    });
  });

  it('marks the call that delegated to a role, and not a parallel call', async () => {
    const [delegated, parallel] = await Promise.all([
      observeMaterialRead(async () => {
        const inner = await observeMaterialRead(() => readMaterial(OWNER, items[0].id));
        return inner.read;
      }),
      observeMaterialRead(() => call(undefined, 'Read', { file_path: path.join(repo, 'notes.md') })),
    ]);
    expect(delegated).toEqual({ value: true, read: true });
    expect(parallel.read).toBe(false);
  });

  it('omits the answer from the audit entry of an ordinary chat’s call that made a role read', async () => {
    const executor = new ToolExecutor({
      workingDirectory: repo,
      requestPermission: async () => true,
      dispatchTool: () => readMaterial(OWNER, items[0].id),
    });
    executor.setAuditEnabled(true);
    const result = await executor.execute('Read', { file_path: path.join(repo, 'notes.md') }, { sessionId: 'session-delegating' });
    expect(result.output).toContain('orchid-89');
    await vi.waitFor(async () => expect((await auditFile()).entries.at(-1)).toMatchObject({ sessionId: 'session-delegating' }));
    const { entries, text } = await auditFile();
    expect(entries.at(-1)?.output).toMatch(/^\[role conversation text omitted: \d+ characters\]$/);
    expect(text).not.toMatch(PRIVATE);
  });

  it('leaves an ordinary chat’s audit output as it was', async () => {
    await call(undefined, 'Read', { file_path: path.join(repo, 'notes.md') });
    await vi.waitFor(async () => expect((await auditFile()).entries.at(-1)).toMatchObject({
      toolName: 'Read', sessionId: 'session-main', output: expect.stringContaining('draft'),
    }));
  });

  it.each(['before', 'after'])('shows the other role only its own file, %s the materials are deleted', async (moment) => {
    if (moment === 'after') for (const item of items) await deleteRoleMaterial(OWNER, item.id);
    const snapshot = await captureWorkspaceMutationSnapshot(repo);
    expect([...snapshot.keys()].filter((file) => file.startsWith(dataDir))).toEqual([]);

    // The owner works in parallel: the audit file and the material folder change during the other role's turn.
    await readMaterial(OWNER, 'index');
    await fs.appendFile((await auditFile()).file, '{"output":"orchid-89 413 Cedar-731"}\n');
    await fs.writeFile(path.join(repo, 'notes.md'), `berth list ${moment}\n`);

    const changed = await listWorkspacePathsChangedSince(repo, snapshot);
    expect(changed).toEqual([path.join(repo, 'notes.md')]);
    // Even a path handed in directly, as earlier versions stored it, never becomes a card.
    const diff = await captureTurnDiff(repo, 'turn-other', [...changed, (await auditFile()).file, 'app-data/roles']);
    expect(diff?.files.map((file) => file.filePath)).toEqual([path.join(repo, 'notes.md')]);
    expect(diff?.files[0]).toMatchObject({ newText: `berth list ${moment}\n`, isNewFile: false });
    expect(JSON.stringify(diff)).not.toMatch(PRIVATE);
  });

  it('keeps private files out of a discarded task’s patch and the user’s new file in it', async () => {
    await fs.writeFile(path.join(repo, 'berths.txt'), 'Berth 9\n');
    const patchFile = await captureWorkspacePatch(repo, 'task-1', 'cancel');
    const patch = await fs.readFile(patchFile ?? '', 'utf8');
    expect(patch).toContain('+Berth 9');
    expect(patch).not.toContain('app-data/');
  });

  it('recognizes the data directory of another running copy, and only that directory', async () => {
    const other = path.join(repo, 'runs', 'en', 'profile');
    const files = [
      path.join(other, 'code-agent.db'), path.join(other, 'audit', 'day.jsonl'), path.join(other, 'work', 'user.md'),
      path.join(repo, 'runs', 'en', 'berths.md'), path.join(repo, 'code-agent.db'),
    ];
    for (const file of files) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'orchid-89\n');
    }
    const changed = [...(await captureWorkspaceMutationSnapshot(repo)).keys()];
    expect(changed.filter((file) => files.includes(file)).sort()).toEqual([files[4], files[3], files[2]]);
    expect((await captureTurnDiff(repo, 'turn-copy', files))?.files.map((file) => file.filePath)).toEqual(files.slice(2));
  });

  it('still diffs the user’s files in a repository that lies inside the data directory', async () => {
    const inner = path.join(dataDir, 'worktrees', 'task');
    await fs.mkdir(inner, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: inner });
    await fs.writeFile(path.join(inner, 'result.md'), 'kept\n');
    const diff = await captureTurnDiff(inner, 'turn-inner', [path.join(inner, 'result.md')]);
    expect(diff?.files.map((file) => file.newText)).toEqual(['kept\n']);
  });

  it('gives the other role no route to the owner’s material', async () => {
    expect(await readMaterial(OTHER, items[0].id)).toMatchObject({ success: false, error: 'Role material unavailable.' });
  });
});
