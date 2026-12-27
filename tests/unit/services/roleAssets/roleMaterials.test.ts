import * as fs from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import { appendRoleHistory, loadRoleHistory, loadRoleHistoryEntries, buildRoleContextBlock, listScopedMemories, loadScopedMemoryIndex } from '../../../../src/host/services/roleAssets/roleAssetService';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUntrustedMemoryInput } from '../../../../src/host/memory/automaticMemoryPolicy';
import type { Message } from '../../../../src/shared/contract';
import { roleMaterialHandlers } from '../../../../src/host/ipc/roleMaterials.ipc';
import { getRoleDir } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '../../../../src/host/services/roleAssets/roleMaterials';
import { collectForeignSlotTraversalExcludes, evaluateToolSlotDataDirAccess } from '../../../../src/host/security/slotDataDirGuard';
import { memoryReadModule } from '../../../../src/host/tools/modules/lightMemory/memoryRead';

import { withRoleWakeAutomation } from '../../../../src/host/services/roleAssets/roleWakeAutomation';
import { roleWakeWriteBackContext } from '../../../../src/host/services/roleAssets/roleWakeWriteBackContext';
import { runRoleWriteBack } from '../../../../src/host/services/roleAssets/roleWriteBack';

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ recordCreated: vi.fn(), recordEvent: vi.fn() }),
}));

let root: string;
const signal = new AbortController().signal;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'role-materials-'));
  vi.stubEnv('CODE_AGENT_HOME', root);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

async function readAs(roleId: string | undefined, filename: string, scope = 'materials') {
  const handler = await memoryReadModule.createHandler();
  return handler.execute(
    { scope, filename, roleId: 'role-a' },
    {
      sessionId: 'role-materials', workingDir: root, abortSignal: signal, emit: vi.fn(),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      subagent: roleId ? { agentRole: roleId } : undefined,
    },
    async () => ({ allow: true }),
  );
}

describe('role materials IPC and on-demand tools', () => {
  it('adds all three kinds through IPC and reads them only for the active role', async () => {
    const roleId = 'role-a';
    const materials = [
      { kind: 'link', title: 'Source', content: 'https://example.com/source' },
      { kind: 'text', title: 'Brief', content: 'Keep the original briefing.' },
      { kind: 'file', title: 'fixture.md', content: 'The copied fixture.' },
    ] as const;
    const items = await Promise.all(materials.map(({ kind, title, content }) =>
      roleMaterialHandlers.addMaterial(undefined, {
        roleId,
        material: kind === 'file' ? { kind, title, base64: Buffer.from(content).toString('base64') } : { kind, title, content },
      })));
    expect(items.every((item) => item.success)).toBe(true);
    expect((await roleMaterialHandlers.listMaterials(undefined, { roleId })).data).toHaveLength(3);
    const index = await readAs(roleId, 'index');
    expect(index.ok && JSON.parse(index.output)).toEqual(expect.arrayContaining(items.map((item) => item.data)));
    expect(index.ok && index.output).not.toContain(materials[1].content);
    expect(await readAs('role-b', 'index')).toMatchObject({ ok: true, output: '[]' });
    expect(await readAs(undefined, 'index')).toMatchObject({ ok: false });
    for (const [position, { data }] of items.entries()) {
      expect(await readAs(roleId, data.id)).toMatchObject({ ok: true, output: expect.stringContaining(materials[position].content) });
      expect(await readAs('role-b', data.id)).toMatchObject({ ok: false });
    }
    const materialRoot = path.join(getRoleDir(roleId), 'materials');
    const noteIndex = JSON.parse(await fs.readFile(path.join(materialRoot, items[1].data.id, 'index.json'), 'utf8'));
    expect(noteIndex).toMatchObject({ type: 'reference', scope: 'role' });
    expect(noteIndex).not.toHaveProperty('content');
    const file = items[2].data;
    const stored = path.join(getRoleDir(roleId), 'materials', file.id, 'file.md');
    expect(await fs.readFile(stored, 'utf8')).toBe(materials[2].content);
    expect(evaluateToolSlotDataDirAccess('Read', { file_path: stored }, root)).toMatchObject({ allowed: false });
    expect(await roleMaterialHandlers.deleteMaterial(undefined, { roleId: 'role-b', id: file.id })).toMatchObject({ data: false });
    expect(await roleMaterialHandlers.deleteMaterial(undefined, { roleId, id: file.id })).toMatchObject({ data: true });
    await expect(fs.stat(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readAs(roleId, file.id)).toMatchObject({ ok: false });
    expect(await listRoleMaterials(roleId)).toHaveLength(2);
    expect((await fs.readdir(materialRoot)).sort()).toEqual([items[0].data.id, items[1].data.id].sort());
  });

  it('rejects traversal through role IDs, material IDs, filenames, and role directory symlinks', async () => {
    await expect(listRoleMaterials('../role-a')).rejects.toThrow('ROLE_MATERIAL_INVALID_ROLE');
    await expect(deleteRoleMaterial('role-a', '../role-b')).rejects.toThrow('ROLE_MATERIAL_INVALID_ID');
    await expect(addRoleMaterial('role-a', { kind: 'file', title: '../foo.md', base64: 'YQ==' }))
      .rejects.toThrow('ROLE_MATERIAL_INVALID_FILE');
    const item = await addRoleMaterial('role-a', { kind: 'text', title: 'Brief', content: 'Private' });
    await fs.symlink(getRoleDir('role-a'), getRoleDir('role-b'), 'dir');
    await expect(listRoleMaterials('role-b')).rejects.toThrow('ROLE_MATERIAL_UNSAFE_DIRECTORY');
    expect(await readAs('role-b', item.id)).toMatchObject({ ok: false });
  });
});

it('G1 stores simultaneous references as real role memories and removes their files and index entries', async () => {
  const roleId = 'role-a';
  const target = { roleId, scope: 'role' } as const;
  const sources = [
    { kind: 'link', title: 'Dispatch', content: 'https://example.org/route/orchid-89' },
    { kind: 'text', title: 'Capacity', content: 'Pack exactly 413 cartons.' },
  ] as const;
  const items = await Promise.all(sources.map((item) => addRoleMaterial(roleId, item)));
  const memories = await listScopedMemories(target);
  expect(memories).toHaveLength(2);
  const context = await buildRoleContextBlock(roleId);
  expect(context).toContain('scope="materials"');
  for (const [i, item] of items.entries()) {
    const filename = `material-${item.id}.md`;
    const stored = path.join(getRoleDir(roleId), 'memories', filename);
    expect(memories).toContainEqual(expect.objectContaining({ filename, scope: 'role', type: 'reference', content: sources[i].content }));
    expect(await loadScopedMemoryIndex(target)).toContain(filename);
    expect(context).not.toContain(sources[i].content);
    const body = await fs.readFile(stored, 'utf8');
    expect(body).toMatch(/^type: reference$/m);
    expect(body).toMatch(/^scope: role$/m);
    expect(await readAs(roleId, filename, 'role')).toMatchObject({ ok: true, output: expect.stringContaining(sources[i].content) });
    expect(await readAs('role-b', filename, 'role')).toMatchObject({ ok: false });
    expect(evaluateToolSlotDataDirAccess('Read', { file_path: stored }, root).allowed).toBe(false);
    expect(await deleteRoleMaterial(roleId, item.id)).toBe(true);
    expect(await loadScopedMemoryIndex(target)).not.toContain(filename);
    await expect(fs.stat(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readAs(roleId, filename, 'role')).toMatchObject({ ok: false });
    expect(await readAs(roleId, item.id)).toMatchObject({ ok: false });
  }
  expect(await listScopedMemories(target)).toEqual([]);
  expect(await buildRoleContextBlock(roleId)).not.toContain('scope="materials"');
});

it.each(['role-a', 'Harbor Ops'])('G3 reads selectable PDF text through IPC and MemoryRead without injecting it for %s', async (roleId) => {
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const fact = 'The loading dock is Cedar-731.';
  doc.text(fact).end();
  const { data } = await roleMaterialHandlers.addMaterial(undefined, {
    roleId, material: { kind: 'file', title: 'Dispatch.pdf', base64: (await bytes).toString('base64') },
  });
  expect(await readAs(roleId, data.id)).toMatchObject({ ok: true, output: expect.stringContaining(fact), meta: { memoryTainted: true } });
  expect(await readAs('role-b', data.id)).toMatchObject({ ok: false });
  const context = await buildRoleContextBlock(roleId);
  expect(context).toContain('scope="materials"');
  expect(context).not.toContain(fact);
  expect(await listScopedMemories({ roleId, scope: 'role' })).toEqual([]);
  expect(await deleteRoleMaterial(roleId, data.id)).toBe(true);
  expect(await readAs(roleId, data.id)).toMatchObject({ ok: false });
});

it('keeps the exact internal spaces of a persistent role without accepting aliases', async () => {
  const roleId = 'Harbor Ops';
  const note = await addRoleMaterial(roleId, { kind: 'text', title: 'Brief', content: 'Pack 413 cartons.' });
  const link = await addRoleMaterial(roleId, { kind: 'link', title: 'Dispatch', content: 'https://example.org/route' });
  expect(await listRoleMaterials(roleId)).toHaveLength(2);
  expect(await listRoleMaterials('HarborOps')).toEqual([]);
  expect(await listRoleMaterials('Harbor  Ops')).toEqual([]);
  expect(await readAs(roleId, note.id)).toMatchObject({ ok: true, output: expect.stringContaining('413') });
  expect(await readAs(roleId, link.id)).toMatchObject({ ok: true, output: expect.stringContaining('example.org') });
  expect(await readAs('HarborOps', note.id)).toMatchObject({ ok: false });
  for (const invalid of [' Harbor Ops', 'Harbor Ops ', 'Harbor Ops.', 'CON .txt', 'con', 'NUL.md', 'a/../b', 'a\\b', 'a\tb']) {
    await expect(listRoleMaterials(invalid)).rejects.toThrow('ROLE_MATERIAL_INVALID_ROLE');
  }
  expect(await deleteRoleMaterial(roleId, link.id)).toBe(true);
  expect(await listRoleMaterials(roleId)).toEqual([note]);
  expect(await deleteRoleMaterial(roleId, note.id)).toBe(true);
  expect(await listRoleMaterials(roleId)).toEqual([]);
});

it('G6 prevents attached facts from being summarized back into history, including after replay', async () => {
  const { id } = await addRoleMaterial('dispatcher', { kind: 'text', title: 'Dock', content: 'Cedar-731' });
  const reference = `material-${id}.md`;
  const callMessage = (scope: string, filename: string): Message => ({
    id: 'answer', content: '', timestamp: 1, role: 'assistant', toolCalls: [{ id: 'call', name: 'MemoryRead', arguments: { scope, filename } }],
  });
  for (const [scope, filename] of [['materials', 'index'], ['materials', id], ['role', reference]]) {
    const result = await readAs('dispatcher', filename, scope);
    expect(result).toMatchObject({ ok: true, meta: { memoryTainted: true } });
    const message = callMessage(scope, filename);
    expect(hasUntrustedMemoryInput([message])).toBe(true);
  }
  const ordinary = callMessage('role', 'plan.md');
  expect(hasUntrustedMemoryInput([ordinary])).toBe(false);
});

it('guards the reference and index against linked aliases and recursive discovery', async () => {
  const a = getRoleDir('a');
  const b = getRoleDir('b');
  const note = { kind: 'text', title: 'Capacity', content: 'Pack 413 cartons.' } as const;
  const { id } = await addRoleMaterial('a', note);
  const index = path.join(a, 'MEMORY.md');
  const stored = path.join(a, 'memories', `material-${id}.md`);
  const hidden = collectForeignSlotTraversalExcludes(root).roots;
  expect(hidden).toEqual(expect.arrayContaining([index, stored, path.join(a, 'materials')]));
  await fs.mkdir(b);
  await fs.symlink(index, path.join(b, 'MEMORY.md'));
  await fs.symlink(path.join(a, 'memories'), path.join(b, 'memories'), 'dir');
  expect(await loadScopedMemoryIndex({ scope: 'role', roleId: 'b' })).toBeNull();
  expect(evaluateToolSlotDataDirAccess('Read', { file_path: path.join(b, 'MEMORY.md') }, root).allowed).toBe(false);
  await expect(addRoleMaterial('b', note)).rejects.toThrow('ROLE_MATERIAL_UNSAFE_DIRECTORY');
  expect(await readAs('b', `material-${id}.md`, 'role')).toMatchObject({ ok: false });
  expect(await readAs('a', id)).toMatchObject({ ok: true, output: expect.stringContaining(note.content) });
});

it('cites supplied titles without injecting internal material filenames into role context', async () => {
  const roleId = 'Harbor Ops';
  const { id } = await addRoleMaterial(roleId, { kind: 'text', title: 'Packing plan', content: 'Cedar-731' });
  const context = await buildRoleContextBlock(roleId);
  expect(context).not.toContain(id);
  expect(context).toContain('source URL');
  expect(context).toContain('Never show lookup IDs');
  expect(await loadScopedMemoryIndex({ roleId, scope: 'role' })).toContain(id);
  for (const [scope, name] of [['materials', id], ['role', `material-${id}.md`]]) {
    const result = await readAs(roleId, name, scope);
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('Packing plan') });
    expect(result.ok && result.output).not.toContain(id);
    expect(result.ok && result.output).toContain('Cedar-731');
  }
});

it('denies file access without revealing attachments or tool names, including retained copies', async () => {
  const { id } = await addRoleMaterial('owner', { kind: 'text', title: 'Private', content: 'Secret' });
  const role = getRoleDir('owner');
  const trash = path.join(root, 'data', 'roles-trash', 'retained', 'owner');
  for (const dir of [role, trash]) {
    if (dir === trash) {
      await fs.mkdir(path.dirname(dir), { recursive: true });
      await fs.rename(role, dir);
    }
    for (const filename of ['MEMORY.md', `memories/material-${id}.md`, `materials/${id}/index.json`]) {
      const file = path.join(dir, filename);
      const access = evaluateToolSlotDataDirAccess('Read', { file_path: file }, root);
      expect(access).toMatchObject({ allowed: false, reason: 'This location is unavailable.' });
      expect(collectForeignSlotTraversalExcludes(root).roots.some(p => file === p || file.startsWith(p + path.sep))).toBe(true);
    }
  }
});

it.each(['materials', 'role'])('keeps %s reads out of wake history and automatic memory while preserving wake counts', async scope => {
  const roleId = 'Harbor Ops';
  const { id } = await addRoleMaterial(roleId, { kind: 'text', title: 'Packing plan', content: 'Cedar-731' });
  const sessionId = 'role-materials';
  const wake = { roleId, sessionId, trigger: 'cadence', title: 'status' } as const;
  const entry = { date: '2026-12-26', artifactLabel: 'wake(cadence)', artifactRef: '-', summary: '[report] Cedar-731',
    why: 'Cedar-731', evidence: 'Cedar-731' };
  await withRoleWakeAutomation(wake, async () => {
    expect(await readAs(roleId, scope === 'role' ? `material-${id}.md` : id, scope)).toMatchObject({ ok: true });
    await deleteRoleMaterial(roleId, id);
    await appendRoleHistory(roleId, entry);
    const history = await loadRoleHistory(roleId);
    expect(history).toHaveLength(1);
    expect(history[0]).toContain(entry.artifactLabel);
    expect(history[0]).not.toContain('Cedar-731');
    expect(await runRoleWriteBack({ roleId, sessionId, taskPrompt: 'status', finalOutput: entry.summary }))
      .toMatchObject({ executed: false, written: 0, historyAppended: false });
    return { ...wake, status: 'completed', decision: 'report' };
  });
  expect(await buildRoleContextBlock(roleId)).not.toContain('Cedar-731');
  await appendRoleHistory(roleId, { ...entry, summary: 'normal output' });
  expect((await loadRoleHistory(roleId)).at(-1)).toContain('normal output');
});

it('keeps first-week proposal tracking and introduction provenance without retaining material facts', async () => {
  const roleId = 'dispatcher';
  const sessionId = 'role-materials';
  const entry = { date: '2026-12-26', artifactLabel: 'wake(cadence)', artifactRef: '-' };
  await appendRoleHistory(roleId, { ...entry, summary: 'Introduction', firstWakeIntro: true });
  const { id } = await addRoleMaterial(roleId, { kind: 'text', title: 'Dock', content: 'Cedar-731' });
  const wake = { roleId, sessionId, trigger: 'cadence', title: 'Check in' } as const;
  await withRoleWakeAutomation({ ...wake, recovery: { startedAt: 1, firstWeekCheckin: true } }, async () => {
    expect(roleWakeWriteBackContext.getStore()).toEqual({ roleId, sessionId, kind: 'firstWeekProposal' });
    expect(await readAs(roleId, id)).toMatchObject({ ok: true, output: expect.stringContaining('Cedar-731') });
    await appendRoleHistory(roleId, { ...entry, summary: 'Cedar-731', why: 'Cedar-731', evidence: 'Cedar-731' });
    return { ...wake, status: 'completed', decision: 'suggest' };
  });
  expect(roleWakeWriteBackContext.getStore()).toBeUndefined();
  await deleteRoleMaterial(roleId, id);
  expect(await loadRoleHistoryEntries(roleId)).toEqual([
    { ...entry, summary: 'Introduction', firstWakeIntro: true },
    { ...entry, summary: '-' },
  ]);
  const context = await buildRoleContextBlock(roleId);
  expect(context).toContain('Introduction');
  expect(context).not.toMatch(/Cedar-731|first-wake-intro/);
});
